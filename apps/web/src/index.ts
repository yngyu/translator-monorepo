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

app.post("/api/jobs", async (c) => {
  const body = await c.req.parseBody();
  const file = body["file"];
  const form = (body["form"] as "polite" | "plain") || "polite";
  const splitShortLines = body["splitShortLines"] !== "false";
  const pages = typeof body["pages"] === "string" ? body["pages"].trim() : "";

  if (!file || typeof file === "string") {
    return c.json({ error: "PDF file is required" }, 400);
  }

  const arrayBuffer = await file.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);

  const job = await jobManager.createJob(file.name, buffer, {
    targetLang: "ja",
    form,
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
<html lang="ja">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>PLaMo PDF Translator</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <link rel="stylesheet" href="https://cdnjs.cloudflare.com/ajax/libs/font-awesome/6.4.0/css/all.min.css">
</head>
<body class="bg-slate-50 text-slate-800 min-h-screen">
  <div class="max-w-4xl mx-auto px-4 py-10">
    <header class="mb-10 text-center">
      <div class="inline-flex items-center justify-center p-3 bg-indigo-100 text-indigo-600 rounded-2xl mb-4 shadow-sm">
        <i class="fa-solid fa-file-pdf text-3xl"></i>
      </div>
      <h1 class="text-3xl font-extrabold tracking-tight text-slate-900">PLaMo PDF 翻訳</h1>
      <p class="text-slate-500 mt-2 text-sm">
        BabelDOC レイアウト維持エンジン ＋ PLaMo-3-Translate（日本語PDF / 見開き対訳PDF 同時生成）
      </p>
    </header>

    <div class="bg-white rounded-2xl shadow-sm border border-slate-200 p-8 mb-10">
      <form id="upload-form" class="space-y-6">
        <div id="drop-zone" class="border-2 border-dashed border-slate-300 hover:border-indigo-400 rounded-xl p-8 text-center cursor-pointer transition-colors bg-slate-50 hover:bg-indigo-50/30">
          <input type="file" id="file-input" accept=".pdf" class="hidden" required>
          <div class="flex flex-col items-center pointer-events-none">
            <i class="fa-solid fa-cloud-arrow-up text-4xl text-slate-400 mb-3"></i>
            <p class="text-sm font-semibold text-slate-700" id="file-name-display">
              PDFファイルをドラッグ＆ドロップ、またはクリックして選択
            </p>
          </div>
        </div>

        <div class="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div class="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <label class="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-2">文体</label>
            <div class="flex space-x-4">
              <label class="inline-flex items-center cursor-pointer">
                <input type="radio" name="form" value="polite" class="text-indigo-600" checked>
                <span class="ml-2 text-sm text-slate-700">です・ます</span>
              </label>
              <label class="inline-flex items-center cursor-pointer">
                <input type="radio" name="form" value="plain" class="text-indigo-600">
                <span class="ml-2 text-sm text-slate-700">だ・である</span>
              </label>
            </div>
          </div>

          <div class="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <label class="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-2">レイアウト</label>
            <label class="inline-flex items-center cursor-pointer mt-1">
              <input type="checkbox" id="split-short-lines" class="rounded text-indigo-600" checked>
              <span class="ml-2 text-sm text-slate-700">短い行の改行を維持</span>
            </label>
          </div>

          <div class="bg-slate-50 p-4 rounded-xl border border-slate-200">
            <label class="block text-xs font-semibold text-slate-600 uppercase tracking-wider mb-2">ページ指定 (任意)</label>
            <input type="text" id="pages-input" placeholder="例: 1-5, 8 (空欄で全ページ)"
              class="w-full px-3 py-1.5 text-sm bg-white border border-slate-300 rounded-lg focus:outline-none focus:ring-2 focus:ring-indigo-500">
          </div>
        </div>

        <button type="submit" id="submit-btn" class="w-full py-3.5 px-4 bg-indigo-600 hover:bg-indigo-700 text-white font-medium rounded-xl shadow-sm transition-all flex items-center justify-center space-x-2">
          <i class="fa-solid fa-wand-magic-sparkles"></i>
          <span>翻訳タスクを開始</span>
        </button>
      </form>
    </div>

    <div class="bg-white rounded-2xl shadow-sm border border-slate-200 p-8">
      <h2 class="text-lg font-bold text-slate-900 mb-6">タスク一覧 (自動更新)</h2>
      <div class="divide-y divide-slate-100" id="jobs-list">
        <p class="text-slate-400 text-sm text-center py-4">読み込み中...</p>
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
        fileNameDisplay.classList.add('text-indigo-600', 'font-bold');
      }
    });

    dropZone.addEventListener('dragover', (e) => { e.preventDefault(); dropZone.classList.add('border-indigo-500'); });
    dropZone.addEventListener('dragleave', () => dropZone.classList.remove('border-indigo-500'));
    dropZone.addEventListener('drop', (e) => {
      e.preventDefault();
      dropZone.classList.remove('border-indigo-500');
      if (e.dataTransfer.files.length > 0) {
        fileInput.files = e.dataTransfer.files;
        fileNameDisplay.textContent = e.dataTransfer.files[0].name;
        fileNameDisplay.classList.add('text-indigo-600', 'font-bold');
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
          fileNameDisplay.classList.remove('text-indigo-600', 'font-bold');
          updateJobs();
        } else {
          alert('開始に失敗しました');
        }
      } catch (err) {
        alert('エラーが発生しました: ' + err);
      } finally {
        btn.disabled = false;
        btn.innerHTML = '<i class="fa-solid fa-wand-magic-sparkles"></i> 翻訳タスクを開始';
      }
    });

    async function updateJobs() {
      try {
        const res = await fetch('/api/jobs');
        if (!res.ok) return;
        const jobs = await res.json();
        if (jobs.length === 0) {
          jobsList.innerHTML = '<p class="text-slate-400 text-sm text-center py-4">タスクはありません</p>';
          return;
        }

        jobsList.innerHTML = jobs.map(job => {
          const dateStr = (job.createdAt || '').substring(0, 16).replace('T', ' ');
          const pagesNote = job.options?.pages ? ' • p.' + job.options.pages : '';
          let badge = '';
          if (job.status === 'completed') {
            badge =
              '<a href="/api/jobs/' + job.id + '/download/mono" class="px-3 py-1.5 rounded-lg text-xs font-medium bg-indigo-600 text-white hover:bg-indigo-700"><i class="fa-solid fa-file-pdf mr-1"></i>日本語PDF</a>' +
              '<a href="/api/jobs/' + job.id + '/download/dual" class="px-3 py-1.5 rounded-lg text-xs font-medium bg-slate-100 text-slate-700 hover:bg-slate-200"><i class="fa-solid fa-book-open mr-1"></i>対訳PDF</a>';
          } else if (job.status === 'failed') {
            badge = '<span class="px-2.5 py-1 rounded-full text-xs bg-rose-100 text-rose-800" title="' + (job.errorMessage || '') + '"><i class="fa-solid fa-triangle-exclamation"></i> 失敗</span>';
          } else {
            badge = '<span class="px-2.5 py-1 rounded-full text-xs bg-amber-100 text-amber-800 animate-pulse"><i class="fa-solid fa-spinner fa-spin"></i> ' + (job.stage || job.status) + '</span>';
          }

          return '<div class="py-4 flex items-center justify-between hover:bg-slate-50 px-3 rounded-lg">' +
            '<div><p class="text-sm font-semibold text-indigo-600">' + job.filename + '</p>' +
            '<p class="text-xs text-slate-400">' + dateStr + pagesNote + (job.errorMessage ? ' • ' + job.errorMessage : '') + '</p></div>' +
            '<div class="flex items-center space-x-2">' + badge + '</div></div>';
        }).join('');
      } catch (e) {
        console.error(e);
      }
    }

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
