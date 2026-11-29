import logging
import os
import shutil
import threading
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Literal

from babeldoc.docvision.doclayout import DocLayoutModel
from babeldoc.format.pdf import high_level
from babeldoc.format.pdf.translation_config import TranslationConfig, WatermarkOutputMode
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from pdf_worker.pdf_links import preserve_pdf_links_and_toc
from pdf_worker.translator import PlamoTranslator

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")
logger = logging.getLogger("pdf_worker")

LLAMA_API_URL = os.environ.get("LLAMA_API_URL", "").rstrip("/")
LLAMA_API_KEY = os.environ.get("LLAMA_API_KEY", "")
LLAMA_MODEL = os.environ.get("LLAMA_MODEL", "plamo-3-translate")
WORKER_QPS = int(os.environ.get("WORKER_QPS", "2"))

_layout_model = None
_executor = ThreadPoolExecutor(max_workers=1)
_jobs_lock = threading.Lock()
_jobs: dict[str, dict] = {}


class TranslateRequest(BaseModel):
    job_id: str
    input_path: str
    output_dir: str
    lang_in: str = "en"
    lang_out: str = "ja"
    form: Literal["polite", "plain"] = "polite"
    split_short_lines: bool = True
    short_line_split_factor: float = 0.95
    pages: str | None = None
    ignore_cache: bool = False


class JobStatusResponse(BaseModel):
    job_id: str
    status: Literal["queued", "running", "completed", "failed"]
    stage: str = ""
    progress_percent: int = 0
    mono_pdf: str | None = None
    dual_pdf: str | None = None
    error: str | None = None


@asynccontextmanager
async def lifespan(_app: FastAPI):
    global _layout_model
    if not LLAMA_API_URL:
        logger.warning("LLAMA_API_URL is not set! Translation requests will fail until it is configured.")
    logger.info("Initializing BabelDOC and loading DocLayout-YOLO ONNX model...")
    high_level.init()
    _layout_model = DocLayoutModel.load_onnx()
    logger.info("BabelDOC pdf-worker ready.")
    yield
    _executor.shutdown(wait=False)


app = FastAPI(title="BabelDOC PDF Worker", lifespan=lifespan)


def _update_job(job_id: str, **kwargs):
    with _jobs_lock:
        if job_id in _jobs:
            _jobs[job_id].update(kwargs)


def _run_translation(req: TranslateRequest):
    job_id = req.job_id
    try:
        if not LLAMA_API_URL:
            raise RuntimeError("LLAMA_API_URL environment variable is not configured on pdf-worker")

        input_path = Path(req.input_path)
        output_dir = Path(req.output_dir)
        if not input_path.exists():
            raise FileNotFoundError(f"Input PDF not found: {input_path}")
        output_dir.mkdir(parents=True, exist_ok=True)

        _update_job(job_id, status="running", stage="translating", progress_percent=10)

        translator = PlamoTranslator(
            lang_in=req.lang_in,
            lang_out=req.lang_out,
            base_url=f"{LLAMA_API_URL}/v1",
            api_key=LLAMA_API_KEY,
            model=LLAMA_MODEL,
            form=req.form,
            ignore_cache=req.ignore_cache,
        )

        pages_arg = req.pages.strip() if req.pages and req.pages.strip() else None
        config = TranslationConfig(
            translator=translator,
            input_file=input_path,
            lang_in=req.lang_in,
            lang_out=req.lang_out,
            doc_layout_model=_layout_model,
            pages=pages_arg,
            output_dir=output_dir,
            only_include_translated_page=bool(pages_arg),
            auto_extract_glossary=False,
            disable_rich_text_translate=True,
            split_short_lines=req.split_short_lines,
            short_line_split_factor=req.short_line_split_factor,
            watermark_output_mode=WatermarkOutputMode.NoWatermark,
            pool_max_workers=1,
            qps=WORKER_QPS,
            use_rich_pbar=False,
        )

        result = high_level.translate(config)

        mono_out = output_dir / "output_mono.pdf"
        dual_out = output_dir / "output_dual.pdf"

        mono_src = getattr(result, "no_watermark_mono_pdf_path", None) or getattr(result, "mono_pdf_path", None)
        dual_src = getattr(result, "no_watermark_dual_pdf_path", None) or getattr(result, "dual_pdf_path", None)

        if mono_src and Path(mono_src).exists():
            shutil.copy2(mono_src, mono_out)
            try:
                preserve_pdf_links_and_toc(input_path, mono_out, is_dual=False, pages=pages_arg)
            except Exception as exc:
                logger.warning("Job %s: failed to preserve links/TOC in mono PDF: %s", job_id, exc)
        if dual_src and Path(dual_src).exists():
            shutil.copy2(dual_src, dual_out)
            try:
                preserve_pdf_links_and_toc(input_path, dual_out, is_dual=True, pages=pages_arg)
            except Exception as exc:
                logger.warning("Job %s: failed to preserve links/TOC in dual PDF: %s", job_id, exc)

        if not mono_out.exists() and not dual_out.exists():
            raise RuntimeError("BabelDOC finished without producing any output PDF files")

        _update_job(
            job_id,
            status="completed",
            stage="completed",
            progress_percent=100,
            mono_pdf=str(mono_out) if mono_out.exists() else None,
            dual_pdf=str(dual_out) if dual_out.exists() else None,
        )
        logger.info("Job %s completed successfully.", job_id)
    except Exception as exc:
        logger.exception("Job %s failed: %s", job_id, exc)
        _update_job(job_id, status="failed", stage="failed", error=str(exc))


@app.get("/health")
def health():
    return {
        "status": "ok",
        "model_ready": _layout_model is not None,
        "llama_configured": bool(LLAMA_API_URL),
    }


@app.post("/translate", status_code=202, response_model=JobStatusResponse)
def enqueue_translation(req: TranslateRequest):
    with _jobs_lock:
        existing = _jobs.get(req.job_id)
        if existing and existing["status"] in ("queued", "running"):
            return JobStatusResponse(**existing)
        state = {
            "job_id": req.job_id,
            "status": "queued",
            "stage": "queued",
            "progress_percent": 0,
            "mono_pdf": None,
            "dual_pdf": None,
            "error": None,
        }
        _jobs[req.job_id] = state

    _executor.submit(_run_translation, req)
    return JobStatusResponse(**state)


@app.get("/jobs/{job_id}", response_model=JobStatusResponse)
def get_job_status(job_id: str):
    with _jobs_lock:
        state = _jobs.get(job_id)
    if not state:
        raise HTTPException(status_code=404, detail="Job not found")
    return JobStatusResponse(**state)
