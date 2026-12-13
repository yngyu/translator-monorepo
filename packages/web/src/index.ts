import { Hono } from "hono";
import { serve } from "@hono/node-server";
import path from "node:path";
import fs from "node:fs/promises";
import dotenv from "dotenv";
import { JobManager } from "./jobManager.js";

dotenv.config();

const app = new Hono();

const PDF_WORKER_URL = (process.env.PDF_WORKER_URL || "http://127.0.0.1:8001").replace(/\/+$/, "");
const PORT = parseInt(process.env.PORT || "3000", 10);
const STORAGE_DIR = path.resolve(process.env.STORAGE_DIR || "storage/jobs");
const MAX_PDF_BYTES = parseInt(process.env.MAX_PDF_BYTES || String(100 * 1024 * 1024), 10);

function isValidPagesSpec(pages: string): boolean {
  const parts = pages.split(",").map((p) => p.trim());
  if (parts.length === 0 || parts.some((p) => !p)) return false;
  return parts.every((part) => {
    if (/^\d+$/.test(part)) return parseInt(part, 10) >= 1;
    const m = part.match(/^(\d*)-(\d*)$/);
    if (!m) return false;
    const [, start, end] = m;
    if (!start && !end) return false;
    if (start && parseInt(start, 10) < 1) return false;
    if (end && parseInt(end, 10) < 1) return false;
    if (start && end && parseInt(start, 10) > parseInt(end, 10)) return false;
    return true;
  });
}

const jobManager = new JobManager(STORAGE_DIR, PDF_WORKER_URL);
await jobManager.init();

// API Endpoints
app.get("/health", async (c) => {
  let workerOk = false;
  try {
    const res = await fetch(`${PDF_WORKER_URL}/health`, { signal: AbortSignal.timeout(2000) });
    workerOk = res.ok;
  } catch {
    workerOk = false;
  }
  return c.json({ status: "ok", worker: workerOk ? "ok" : "unreachable" });
});

app.get("/api/jobs", (c) => {
  return c.json(jobManager.listJobs());
});

app.get("/api/jobs/:id", (c) => {
  const job = jobManager.getJob(c.req.param("id"));
  if (!job) return c.json({ error: "Job not found" }, 404);
  return c.json(job);
});

app.delete("/api/jobs/:id", async (c) => {
  const jobId = c.req.param("id");
  const result = await jobManager.deleteJob(jobId);
  if (result === "not_found") {
    return c.json({ error: "Job not found" }, 404);
  }
  if (result === "running") {
    return c.json({ error: "Cannot delete a running job" }, 409);
  }
  return c.json({ status: "deleted", id: jobId });
});

app.post("/api/jobs", async (c) => {
  const body = await c.req.parseBody();
  const file = body["file"];
  const rawForm = typeof body["form"] === "string" && body["form"] ? body["form"] : "polite";
  const splitShortLines = body["splitShortLines"] !== "false";
  const pages = typeof body["pages"] === "string" ? body["pages"].trim() : "";

  if (!file || typeof file === "string") {
    return c.json({ error: "PDFファイルを選択してください" }, 400);
  }
  if (rawForm !== "polite" && rawForm !== "plain") {
    return c.json({ error: "文体(form)は 'polite' または 'plain' を指定してください" }, 400);
  }
  if (pages && !isValidPagesSpec(pages)) {
    return c.json({ error: "ページ指定の形式が不正です（例: 1-5, 8）" }, 400);
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  if (buffer.length === 0) {
    return c.json({ error: "ファイルが空です" }, 400);
  }
  if (buffer.length > MAX_PDF_BYTES) {
    const maxMb = Math.round(MAX_PDF_BYTES / (1024 * 1024));
    return c.json({ error: `ファイルサイズが上限 (${maxMb}MB) を超えています` }, 413);
  }
  if (!buffer.subarray(0, 1024).includes(Buffer.from("%PDF-"))) {
    return c.json({ error: "有効なPDFファイルではありません" }, 400);
  }

  const job = await jobManager.createJob(file.name, buffer, {
    targetLang: "ja",
    form: rawForm,
    splitShortLines,
    pages: pages || undefined,
  });

  return c.json(job, 201);
});

app.get("/api/jobs/:id/download/mono", async (c) => {
  const jobId = c.req.param("id");
  const job = jobManager.getJob(jobId);
  if (!job) return c.text("Job not found", 404);

  const pdfPath = job.monoPdfPath || path.join(STORAGE_DIR, jobId, "output_mono.pdf");
  try {
    const content = await fs.readFile(pdfPath);
    const baseName = encodeURIComponent(`ja_${path.parse(job.filename).name}.pdf`);
    c.header("Content-Disposition", `attachment; filename*=UTF-8''${baseName}`);
    c.header("Content-Type", "application/pdf");
    return c.body(content);
  } catch {
    return c.text("Monolingual PDF not ready", 404);
  }
});

app.get("/api/jobs/:id/download/dual", async (c) => {
  const jobId = c.req.param("id");
  const job = jobManager.getJob(jobId);
  if (!job) return c.text("Job not found", 404);

  const pdfPath = job.dualPdfPath || path.join(STORAGE_DIR, jobId, "output_dual.pdf");
  try {
    const content = await fs.readFile(pdfPath);
    const baseName = encodeURIComponent(`ja_dual_${path.parse(job.filename).name}.pdf`);
    c.header("Content-Disposition", `attachment; filename*=UTF-8''${baseName}`);
    c.header("Content-Type", "application/pdf");
    return c.body(content);
  } catch {
    return c.text("Dual-language PDF not ready", 404);
  }
});

// Front-End Web UI
app.get("/", (c) => {
  const html = `<!DOCTYPE html>
<html lang="ja" class="dark">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <meta name="color-scheme" content="dark">
  <title>PLaMo PDF Translator</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
  <style>
    :root { color-scheme: dark; }
  </style>
</head>
<body class="bg-slate-950 text-slate-100 min-h-screen antialiased">
  <div class="max-w-4xl mx-auto px-4 py-10">
    <header class="mb-10 text-center">
      <div class="inline-flex items-center justify-center p-3 bg-indigo-500/15 text-indigo-400 border border-indigo-500/25 rounded-2xl mb-4 shadow-sm">
        <i class="fa-solid fa-file-pdf text-3xl"></i>
      </div>
      <h1 class="text-3xl font-extrabold tracking-tight text-slate-50">PLaMo PDF 翻訳</h1>
      <p class="text-slate-400 mt-2 text-sm">
        BabelDOC レイアウト維持エンジン ＋ PLaMo-3-Translate（日本語PDF / 見開き対訳PDF 同時生成）
      </p>
    </header>

    <div class="bg-slate-900 rounded-2xl shadow-lg shadow-black/20 border border-slate-800 p-8 mb-10">
      <form id="upload-form" class="space-y-6">
        <div id="drop-zone" class="border-2 border-dashed border-slate-700 hover:border-indigo-400 rounded-xl p-8 text-center cursor-pointer transition-colors bg-slate-950/60 hover:bg-indigo-500/10">
          <input type="file" id="file-input" accept=".pdf" class="hidden">
          <div class="flex flex-col items-center pointer-events-none">
            <i class="fa-solid fa-cloud-arrow-up text-4xl text-slate-500 mb-3"></i>
            <p class="text-sm font-semibold text-slate-300" id="file-name-display">
              PDFファイルをドラッグ＆ドロップ、またはクリックして選択
            </p>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div class="bg-slate-950/60 p-4 rounded-xl border border-slate-800">
            <label class="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">文体</label>
            <div class="flex space-x-4">
              <label class="inline-flex items-center cursor-pointer">
                <input type="radio" name="form" value="polite" class="accent-indigo-500" checked>
                <span class="ml-2 text-sm text-slate-200">です・ます</span>
              </label>
              <label class="inline-flex items-center cursor-pointer">
                <input type="radio" name="form" value="plain" class="accent-indigo-500">
                <span class="ml-2 text-sm text-slate-200">だ・である</span>
              </label>
            </div>
          </div>

          <div class="bg-slate-950/60 p-4 rounded-xl border border-slate-800">
            <label class="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">レイアウト</label>
            <label class="inline-flex items-center cursor-pointer mt-1">
              <input type="checkbox" id="split-short-lines" class="rounded accent-indigo-500" checked>
              <span class="ml-2 text-sm text-slate-200">短い行の改行を維持</span>
            </label>
          </div>

          <div class="bg-slate-950/60 p-4 rounded-xl border border-slate-800">
            <label class="block text-xs font-semibold text-slate-400 uppercase tracking-wider mb-2">ページ指定 (任意)</label>
            <input type="text" id="pages-input" placeholder="例: 1-5, 8 (空欄で全ページ)"
              class="w-full px-3 py-1.5 text-sm bg-slate-900 text-slate-100 placeholder-slate-500 border border-slate-700 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-indigo-500">
          </div>
        </div>

        <button type="submit" id="submit-btn" class="w-full py-3.5 px-4 bg-indigo-600 hover:bg-indigo-500 disabled:opacity-60 disabled:cursor-not-allowed text-white font-medium rounded-xl shadow-sm transition-all flex items-center justify-center space-x-2">
          <i class="fa-solid fa-wand-magic-sparkles"></i>
          <span>翻訳タスクを開始</span>
        </button>
      </form>
    </div>

    <div class="bg-slate-900 rounded-2xl shadow-lg shadow-black/20 border border-slate-800 p-8">
      <h2 class="text-lg font-bold text-slate-100 mb-6">タスク一覧 (自動更新)</h2>
      <div class="divide-y divide-slate-800" id="jobs-list">
        <p class="text-slate-500 text-sm text-center py-4">読み込み中...</p>
      </div>
    </div>
  </div>

  <script>
    const dropZone = document.getElementById('drop-zone');
    const fileInput = document.getElementById('file-input');
    const fileNameDisplay = document.getElementById('file-name-display');
    const form = document.getElementById('upload-form');
    const jobsList = document.getElementById('jobs-list');

    dropZone.addEventListener('click', () => fileInput.click());
    fileInput.addEventListener('change', () => {
      if (fileInput.files.length > 0) {
        fileNameDisplay.textContent = fileInput.files[0].name;
        fileNameDisplay.classList.remove('text-slate-300');
        fileNameDisplay.classList.add('text-indigo-400', 'font-bold');
      }
    });

    dropZone.addEventListener('dragover', (e) => {
      e.preventDefault();
      dropZone.classList.add('border-indigo-400', 'bg-indigo-500/10');
    });
    dropZone.addEventListener('dragleave', () => {
      dropZone.classList.remove('border-indigo-400', 'bg-indigo-500/10');
    });
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('border-indigo-400', 'bg-indigo-500/10');
      if (e.dataTransfer.files.length > 0) {
        const dropped = e.dataTransfer.files[0];
        if (!dropped.name.toLowerCase().endsWith('.pdf') && dropped.type !== 'application/pdf') {
          alert('PDFファイルのみ選択できます');
          return;
        }
        fileInput.files = e.dataTransfer.files;
        fileNameDisplay.textContent = dropped.name;
        fileNameDisplay.classList.remove('text-slate-300');
        fileNameDisplay.classList.add('text-indigo-400', 'font-bold');
      }
    });

    form.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!fileInput.files.length) return alert('PDFを選択してください');

      const formData = new FormData();
      formData.append('file', fileInput.files[0]);
      formData.append('form', document.querySelector('input[name="form"]:checked').value);
      formData.append('splitShortLines', String(document.getElementById('split-short-lines').checked));
      const pagesVal = document.getElementById('pages-input').value.trim();
      if (pagesVal) formData.append('pages', pagesVal);

      const btn = document.getElementById('submit-btn');
      btn.disabled = true;
      btn.innerHTML = '<i class="fa-solid fa-spinner fa-spin"></i> アップロード中...';

      try {
        const res = await fetch('/api/jobs', { method: 'POST', body: formData });
        if (res.ok) {
          fileInput.value = '';
          fileNameDisplay.textContent = 'PDFファイルをドラッグ＆ドロップ、またはクリックして選択';
          fileNameDisplay.classList.remove('text-indigo-400', 'font-bold');
          fileNameDisplay.classList.add('text-slate-300');
          updateJobs();
        } else {
          const data = await res.json().catch(() => ({}));
          alert('開始に失敗しました: ' + (data.error || res.status));
        }
      } catch (err) {
        alert('エラーが発生しました: ' + err);
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> 翻訳タスクを開始';
      }
    });

    function escapeHtml(str) {
      return String(str ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
    }

    function formatDate(iso) {
      if (!iso) return '';
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return String(iso);
      return d.toLocaleString('ja-JP', {
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
      });
    }

    let lastJobsHtml = '';

    async function updateJobs() {
      try {
        const res = await fetch('/api/jobs');
        if (!res.ok) return;
        const jobs = await res.json();
        if (jobs.length === 0) {
          const emptyHtml = '<p class="text-slate-500 text-sm text-center py-4">タスクはありません</p>';
          if (lastJobsHtml !== emptyHtml) {
            jobsList.innerHTML = emptyHtml;
            lastJobsHtml = emptyHtml;
          }
          return;
        }

        const nextHtml = jobs.map(job => {
          const safeId = escapeHtml(job.id);
          const safeUrlId = encodeURIComponent(job.id || '');
          const safeFilename = escapeHtml(job.filename);
          const dateStr = escapeHtml(formatDate(job.createdAt));
          const pagesNote = job.options?.pages ? ' • p.' + escapeHtml(job.options.pages) : '';
          const errNote = job.errorMessage ? ' • ' + escapeHtml(job.errorMessage) : '';
          const warnHtml = job.warningMessage
            ? '<p class="text-xs text-amber-400 mt-1"><i class="fa-solid fa-circle-exclamation mr-1"></i>' + escapeHtml(job.warningMessage) + '</p>'
            : '';

          let badge = '';
          let progressBar = '';
          if (job.status === 'completed') {
            badge =
              '<a href="/api/jobs/' + safeUrlId + '/download/mono" class="px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-500 transition-colors"><i class="fa-solid fa-file-pdf mr-1"></i>日本語PDF</a>' +
              '<a href="/api/jobs/' + safeUrlId + '/download/dual" class="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200 border border-slate-700 hover:bg-slate-700 transition-colors"><i class="fa-solid fa-book-open mr-1"></i>対訳PDF</a>' +
              '<button type="button" data-delete-id="' + safeId + '" class="px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-400 hover:bg-rose-500/15 hover:text-rose-300 transition-colors" title="ジョブとファイルを削除"><i class="fa-solid fa-trash-can pointer-events-none"></i></button>';
          } else if (job.status === 'failed') {
            badge =
              '<span class="px-2.5 py-1 rounded-full text-xs bg-rose-500/15 text-rose-300 border border-rose-500/30" title="' + escapeHtml(job.errorMessage || '') + '"><i class="fa-solid fa-triangle-exclamation"></i> 失敗</span>' +
              '<button type="button" data-delete-id="' + safeId + '" class="px-2.5 py-1.5 rounded-lg text-xs font-medium text-rose-400 hover:bg-rose-500/15 hover:text-rose-300 transition-colors" title="ジョブとファイルを削除"><i class="fa-solid fa-trash-can pointer-events-none"></i></button>';
          } else {
            const rawStageLabel = job.stage === 'waiting_worker' ? 'ワーカー待機中' : (job.stage === 'queued' ? '待機中' : (job.stage || job.status));
            const stageLabel = escapeHtml(rawStageLabel);
            const countText = job.stageTotal > 0 ? ' ' + Number(job.stageCurrent || 0) + '/' + Number(job.stageTotal) + escapeHtml(job.stageUnit || '') : '';
            const pct = Math.min(Math.max(Number(job.progressPercent || 0), 0), 100);
            const pctText = pct > 0 ? ' (' + pct + '%)' : '';
            badge = '<span class="px-2.5 py-1 rounded-full text-xs bg-amber-500/15 text-amber-300 border border-amber-500/30 whitespace-nowrap"><i class="fa-solid fa-spinner fa-spin mr-1"></i>' + stageLabel + countText + pctText + '</span>';
            progressBar = '<div class="mt-2 w-full bg-slate-800 rounded-full h-1.5 overflow-hidden"><div class="bg-indigo-500 h-1.5 rounded-full transition-all duration-300" style="width:' + pct + '%"></div></div>';
          }

          return '<div class="py-4 hover:bg-slate-800/50 px-3 rounded-lg transition-colors">' +
            '<div class="flex items-center justify-between gap-4">' +
            '<div class="min-w-0 flex-1"><p class="text-sm font-semibold text-indigo-400 truncate">' + safeFilename + '</p>' +
            '<p class="text-xs text-slate-400">' + dateStr + pagesNote + errNote + '</p>' + warnHtml + '</div>' +
            '<div class="flex items-center space-x-2 shrink-0">' + badge + '</div></div>' +
            progressBar + '</div>';
        }).join('');

        if (nextHtml !== lastJobsHtml) {
          jobsList.innerHTML = nextHtml;
          lastJobsHtml = nextHtml;
        }
      } catch (e) {
        console.error(e);
      }
    }

    async function deleteJob(jobId) {
      if (!confirm('このジョブと関連ファイル（翻訳前・翻訳済みPDF）を削除しますか？')) return;
      try {
        const res = await fetch('/api/jobs/' + encodeURIComponent(jobId), { method: 'DELETE' });
        if (res.ok) {
          updateJobs();
        } else {
          const data = await res.json().catch(() => ({}));
          alert('削除に失敗しました: ' + (data.error || res.status));
        }
      } catch (err) {
        alert('削除エラー: ' + err);
      }
    }

    jobsList.addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-delete-id]');
      if (btn) deleteJob(btn.dataset.deleteId);
    });

    updateJobs();
    setInterval(updateJobs, 3000);
  </script>
</body>
</html>`;
  return c.html(html);
});

console.log(`[Server] Translator Web Server listening on http://0.0.0.0:${PORT} (worker: ${PDF_WORKER_URL})`);
serve({
  fetch: app.fetch,
  port: PORT,
});
