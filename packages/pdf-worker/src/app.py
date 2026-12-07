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
from babeldoc.progress_monitor import ProgressMonitor
from fastapi import FastAPI, HTTPException
from pydantic import BaseModel

from pdf_links import preserve_pdf_links_and_toc
from translator import PlamoTranslator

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
MAX_RETAINED_FINISHED_JOBS = 200


def _openai_base_url(url: str) -> str:
    trimmed = url.rstrip("/")
    return trimmed if trimmed.endswith("/v1") else f"{trimmed}/v1"


def _prune_finished_jobs_locked() -> None:
    finished_ids = [jid for jid, st in _jobs.items() if st.get("status") in ("completed", "failed")]
    excess = len(finished_ids) - MAX_RETAINED_FINISHED_JOBS
    if excess > 0:
        for jid in finished_ids[:excess]:
            _jobs.pop(jid, None)

STAGE_LABELS: dict[str, tuple[str, str]] = {
    "Parse PDF and Create Intermediate Representation": ("PDF解析中", "p"),
    "DetectScannedFile": ("スキャン判定中", "p"),
    "Parse Page Layout": ("レイアウト解析中", "p"),
    "Parse Table": ("表解析中", "p"),
    "Parse Paragraphs": ("段落解析中", "p"),
    "Parse Formulas and Styles": ("数式・書式解析中", "p"),
    "Automatic Term Extraction": ("用語抽出中", "ブロック"),
    "Translate Paragraphs": ("翻訳中", "ブロック"),
    "Typesetting": ("組版中", "p"),
    "Add Fonts": ("フォント追加中", "p"),
    "Generate drawing instructions": ("PDF生成中", "p"),
    "Subset font": ("フォント最適化中", ""),
    "Save PDF": ("PDF保存中", ""),
}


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
    stage_current: int = 0
    stage_total: int = 0
    stage_unit: str = ""
    mono_pdf: str | None = None
    dual_pdf: str | None = None
    warning: str | None = None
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

        _update_job(
            job_id,
            status="running",
            stage="準備中",
            progress_percent=0,
            stage_current=0,
            stage_total=0,
            stage_unit="",
        )

        translator = PlamoTranslator(
            lang_in=req.lang_in,
            lang_out=req.lang_out,
            base_url=_openai_base_url(LLAMA_API_URL),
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

        def _on_progress(**kwargs):
            event_type = kwargs.get("type")
            if event_type not in ("progress_start", "progress_update", "progress_end"):
                return
            raw_stage = kwargs.get("stage") or ""
            label, unit = STAGE_LABELS.get(raw_stage, (raw_stage or "処理中", ""))
            current = int(kwargs.get("stage_current") or 0)
            total = int(kwargs.get("stage_total") or 0)
            overall = int(round(min(max(float(kwargs.get("overall_progress") or 0.0), 0.0), 99.0)))
            _update_job(
                job_id,
                status="running",
                stage=label,
                progress_percent=overall,
                stage_current=current,
                stage_total=total,
                stage_unit=unit,
            )

        with ProgressMonitor(
            high_level.get_translation_stage(config),
            progress_change_callback=_on_progress,
            report_interval=0.3,
        ) as pm:
            result = high_level.do_translate(pm, config)

        mono_out = output_dir / "output_mono.pdf"
        dual_out = output_dir / "output_dual.pdf"

        def _cleanup_babeldoc_outputs() -> None:
            keep_paths = {p.resolve() for p in (input_path, mono_out, dual_out)}
            output_dir_resolved = output_dir.resolve()
            for attr in (
                "no_watermark_mono_pdf_path",
                "mono_pdf_path",
                "no_watermark_dual_pdf_path",
                "dual_pdf_path",
            ):
                src = getattr(result, attr, None)
                if not src:
                    continue
                src_path = Path(src).resolve()
                if src_path in keep_paths or src_path.parent != output_dir_resolved:
                    continue
                try:
                    src_path.unlink(missing_ok=True)
                except OSError as exc:
                    logger.warning("Job %s: failed to remove duplicate output %s: %s", job_id, src_path, exc)

        if translator.total_calls > 0 and translator.api_failure_count >= translator.total_calls:
            _cleanup_babeldoc_outputs()
            raise RuntimeError(
                f"すべての翻訳ブロック ({translator.api_failure_count}件) のAPI呼び出しに失敗しました: "
                f"{translator.last_error or 'unknown error'}"
            )

        warning_msg: str | None = None
        if translator.api_failure_count > 0:
            warning_msg = (
                f"{translator.api_failure_count}/{translator.total_calls}ブロックの翻訳に失敗し、"
                "原文のまま出力しました"
            )
            logger.warning("Job %s completed with partial failures: %s", job_id, warning_msg)

        _update_job(
            job_id,
            stage="リンク・目次復元中",
            progress_percent=99,
            stage_current=0,
            stage_total=0,
            stage_unit="",
        )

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
            _cleanup_babeldoc_outputs()
            raise RuntimeError("BabelDOC finished without producing any output PDF files")

        # Remove BabelDOC's duplicate output PDFs now that output_mono.pdf / output_dual.pdf are finalized
        _cleanup_babeldoc_outputs()

        _update_job(
            job_id,
            status="completed",
            stage="completed",
            progress_percent=100,
            mono_pdf=str(mono_out) if mono_out.exists() else None,
            dual_pdf=str(dual_out) if dual_out.exists() else None,
            warning=warning_msg,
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
            return JobStatusResponse(**dict(existing))
        state = {
            "job_id": req.job_id,
            "status": "queued",
            "stage": "待機中",
            "progress_percent": 0,
            "stage_current": 0,
            "stage_total": 0,
            "stage_unit": "",
            "mono_pdf": None,
            "dual_pdf": None,
            "warning": None,
            "error": None,
        }
        _jobs[req.job_id] = state
        _prune_finished_jobs_locked()
        snapshot = dict(state)

    _executor.submit(_run_translation, req)
    return JobStatusResponse(**snapshot)


@app.get("/jobs/{job_id}", response_model=JobStatusResponse)
def get_job_status(job_id: str):
    with _jobs_lock:
        state = _jobs.get(job_id)
        snapshot = dict(state) if state else None
    if not snapshot:
        raise HTTPException(status_code=404, detail="Job not found")
    return JobStatusResponse(**snapshot)


@app.delete("/jobs/{job_id}")
def delete_job_status(job_id: str):
    with _jobs_lock:
        state = _jobs.get(job_id)
        if not state:
            return {"status": "not_found", "job_id": job_id}
        if state.get("status") in ("queued", "running"):
            raise HTTPException(status_code=409, detail="Cannot delete a running job")
        _jobs.pop(job_id, None)
    return {"status": "deleted", "job_id": job_id}
