import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import {
  JobCheckpoint,
  TranslationOptions,
  LlamaClient,
  packBatch,
  formatBatchPrompt,
  unpackBatchResponse,
} from "@translator/core";
import { parsePdfToPages, markdownToTypst } from "@translator/pdf-engine";

export class JobManager {
  private storageDir: string;
  private client: LlamaClient;
  private jobs: Map<string, JobCheckpoint> = new Map();
  private runningJobs: Set<string> = new Set();

  constructor(storageDir: string, client: LlamaClient) {
    this.storageDir = storageDir;
    this.client = client;
  }

  async init(): Promise<void> {
    await fs.mkdir(this.storageDir, { recursive: true });
    await this.loadExistingJobs();
    // Pod 再起動時に未完了のタスクがあれば自動再開
    this.resumeIncompleteJobs();
  }

  private async loadExistingJobs(): Promise<void> {
    try {
      const entries = await fs.readdir(this.storageDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const statePath = path.join(this.storageDir, entry.name, "state.json");
          try {
            const raw = await fs.readFile(statePath, "utf-8");
            const job = JSON.parse(raw) as JobCheckpoint;
            this.jobs.set(job.id, job);
          } catch {
            // Ignore incomplete or corrupt job folders
          }
        }
      }
    } catch (err) {
      console.warn("[JobManager] Failed to read storage directory:", err);
    }
  }

  private resumeIncompleteJobs(): void {
    for (const job of this.jobs.values()) {
      if (job.status === "translating" || job.status === "parsing") {
        console.log(`[JobManager] Detected interrupted job ${job.id} (${job.filename}). Resuming from checkpoint...`);
        this.processJob(job.id).catch((err) => {
          console.error(`[JobManager] Error resuming job ${job.id}:`, err);
        });
      }
    }
  }

  getJob(id: string): JobCheckpoint | undefined {
    return this.jobs.get(id);
  }

  listJobs(): JobCheckpoint[] {
    return Array.from(this.jobs.values()).sort(
      (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()
    );
  }

  async createJob(filename: string, fileBuffer: Buffer, options: TranslationOptions): Promise<JobCheckpoint> {
    const id = crypto.randomUUID();
    const jobDir = path.join(this.storageDir, id);
    await fs.mkdir(jobDir, { recursive: true });

    const inputPdfPath = path.join(jobDir, "input.pdf");
    await fs.writeFile(inputPdfPath, fileBuffer);

    const now = new Date().toISOString();
    const job: JobCheckpoint = {
      id,
      filename,
      status: "pending",
      createdAt: now,
      updatedAt: now,
      options,
      totalPages: 0,
      currentPage: 0,
      totalBlocks: 0,
      translatedBlocks: 0,
      progressPercent: 0,
      pages: [],
    };

    this.jobs.set(id, job);
    await this.saveJobState(job);

    // 非同期でパイプラインを開始
    this.processJob(id).catch((err) => {
      console.error(`[JobManager] Job ${id} processing error:`, err);
    });

    return job;
  }

  private async saveJobState(job: JobCheckpoint): Promise<void> {
    job.updatedAt = new Date().toISOString();
    const statePath = path.join(this.storageDir, job.id, "state.json");
    await fs.writeFile(statePath, JSON.stringify(job, null, 2), "utf-8");
  }

  async processJob(jobId: string): Promise<void> {
    if (this.runningJobs.has(jobId)) return;
    this.runningJobs.add(jobId);

    const job = this.jobs.get(jobId);
    if (!job) {
      this.runningJobs.delete(jobId);
      return;
    }

    const jobDir = path.join(this.storageDir, jobId);
    const inputPdfPath = path.join(jobDir, "input.pdf");

    try {
      // 1. Parsing (未パースの場合のみ)
      if (job.pages.length === 0) {
        job.status = "parsing";
        await this.saveJobState(job);

        const pdfBuffer = await fs.readFile(inputPdfPath);
        const parsedPages = await parsePdfToPages(pdfBuffer);

        job.totalPages = parsedPages.length;
        job.pages = parsedPages.map((p) => ({
          pageNumber: p.pageNumber,
          blocks: p.blocks,
        }));

        let totalTranslatable = 0;
        for (const p of job.pages) {
          for (const b of p.blocks) {
            if (b.isTranslatable) totalTranslatable++;
          }
        }
        job.totalBlocks = Math.max(1, totalTranslatable);
      }

      // 2. Translating (中断された箇所から再開)
      job.status = "translating";
      await this.saveJobState(job);

      for (const page of job.pages) {
        job.currentPage = page.pageNumber;

        // まだ翻訳されていないブロックのみを抽出
        const uncompletedBlocks = page.blocks.filter((b) => b.isTranslatable && !b.translated);

        if (uncompletedBlocks.length > 0) {
          const batches = packBatch(
            uncompletedBlocks.map((b) => ({ id: b.id, text: b.original })),
            1200
          );

          for (const batch of batches) {
            const promptText = formatBatchPrompt(batch);
            const translatedRaw = await this.client.translate(promptText, job.options);

            const parts = unpackBatchResponse(translatedRaw, batch.length);
            if (parts) {
              for (let i = 0; i < batch.length; i++) {
                const block = page.blocks.find((b) => b.id === batch[i].id);
                if (block) block.translated = parts[i];
              }
            } else {
              // 分割不整合時は1ブロックずつフォールバック
              for (const item of batch) {
                const block = page.blocks.find((b) => b.id === item.id);
                if (block) {
                  block.translated = await this.client.translate(block.original, job.options);
                }
              }
            }
          }
        }

        // ページごとの翻訳ブロック数を集計
        let doneCount = 0;
        for (const p of job.pages) {
          for (const b of p.blocks) {
            if (b.isTranslatable && b.translated) doneCount++;
          }
        }
        job.translatedBlocks = doneCount;
        job.progressPercent = Math.round((doneCount / job.totalBlocks) * 100);

        // ★ Checkpoint: ページ完了ごとにディスクへ保存 (Pod 再起動対策)
        await this.saveJobState(job);
      }

      // 3. Rendering Markdown & Typst
      job.status = "rendering";
      await this.saveJobState(job);

      const renderBilingual = job.options.bilingual ?? false;
      const fullMarkdown = this.renderFullMarkdown(job, renderBilingual);
      const outMdPath = path.join(jobDir, "output.md");
      await fs.writeFile(outMdPath, fullMarkdown, "utf-8");

      const typstSource = markdownToTypst(fullMarkdown, path.parse(job.filename).name);
      const outTypPath = path.join(jobDir, "output.typ");
      await fs.writeFile(outTypPath, typstSource, "utf-8");

      job.status = "completed";
      job.progressPercent = 100;
      await this.saveJobState(job);
      console.log(`[JobManager] Job ${jobId} successfully completed.`);
    } catch (err: any) {
      console.error(`[JobManager] Job ${jobId} failed:`, err);
      job.status = "failed";
      job.errorMessage = err?.message || String(err);
      await this.saveJobState(job);
    } finally {
      this.runningJobs.delete(jobId);
    }
  }

  private renderFullMarkdown(job: JobCheckpoint, bilingual: boolean): string {
    const pageOutputs: string[] = [];

    for (const page of job.pages) {
      const blockOutputs: string[] = [];
      for (const b of page.blocks) {
        const text = b.translated || b.original;
        if (b.prefix) {
          blockOutputs.push(`${b.prefix}${text}`);
        } else if (b.isTranslatable && bilingual) {
          blockOutputs.push(`${text}\n\n> *${b.original}*`);
        } else {
          blockOutputs.push(text);
        }
      }
      pageOutputs.push(blockOutputs.join("\n\n"));
    }

    return pageOutputs.join("\n\n---\n\n");
  }
}
