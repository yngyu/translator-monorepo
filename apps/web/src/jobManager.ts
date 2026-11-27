import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { JobCheckpoint, TranslationOptions } from "@translator/core";

interface WorkerJobStatus {
  job_id: string;
  status: "queued" | "running" | "completed" | "failed";
  stage: string;
  progress_percent: number;
  mono_pdf: string | null;
  dual_pdf: string | null;
  error: string | null;
}

export class JobManager {
  private storageDir: string;
  private workerUrl: string;
  private jobs: Map<string, JobCheckpoint> = new Map();
  private runningJobs: Set<string> = new Set();

  constructor(storageDir: string, workerUrl: string) {
    this.storageDir = storageDir;
    this.workerUrl = workerUrl.replace(/\/+$/, "");
  }

  async init(): Promise<void> {
    await fs.mkdir(this.storageDir, { recursive: true });
    await this.loadExistingJobs();
    // Pod 再起動時に未完了のタスクがあれば自動再開 (BabelDOC の翻訳キャッシュが再利用される)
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
      if (
        job.status === "pending" ||
        job.status === "parsing" ||
        job.status === "translating" ||
        job.status === "rendering"
      ) {
        console.log(
          `[JobManager] Detected interrupted job ${job.id} (${job.filename}). Resuming via pdf-worker...`
        );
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

  async createJob(
    filename: string,
    fileBuffer: Buffer,
    options: TranslationOptions
  ): Promise<JobCheckpoint> {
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
      stage: "queued",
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

  private async waitForWorkerReady(maxAttempts = 30): Promise<void> {
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const res = await fetch(`${this.workerUrl}/health`);
        if (res.ok) {
          const data = (await res.json()) as { model_ready?: boolean };
          if (data.model_ready) return;
        }
      } catch {
        // Sidecar may still be starting up
      }
      await new Promise((r) => setTimeout(r, 2000));
    }
    throw new Error(`pdf-worker at ${this.workerUrl} did not become ready in time`);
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
      job.status = "translating";
      job.stage = "waiting_worker";
      await this.saveJobState(job);

      await this.waitForWorkerReady();

      const enqueueRes = await fetch(`${this.workerUrl}/translate`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          job_id: jobId,
          input_path: inputPdfPath,
          output_dir: jobDir,
          lang_in: "en",
          lang_out: job.options.targetLang || "ja",
          form: job.options.form || "polite",
          split_short_lines: job.options.splitShortLines ?? true,
          pages: job.options.pages || null,
        }),
      });

      if (!enqueueRes.ok) {
        const errText = await enqueueRes.text();
        throw new Error(`pdf-worker rejected job (${enqueueRes.status}): ${errText}`);
      }

      // Poll pdf-worker until completed or failed
      while (true) {
        await new Promise((r) => setTimeout(r, 2000));
        const statusRes = await fetch(`${this.workerUrl}/jobs/${jobId}`);
        if (!statusRes.ok) {
          throw new Error(`Failed to fetch worker job status (${statusRes.status})`);
        }
        const workerState = (await statusRes.json()) as WorkerJobStatus;

        job.stage = workerState.stage;
        job.progressPercent = workerState.progress_percent;

        if (workerState.status === "completed") {
          job.status = "completed";
          job.progressPercent = 100;
          job.monoPdfPath = workerState.mono_pdf || undefined;
          job.dualPdfPath = workerState.dual_pdf || undefined;
          await this.saveJobState(job);
          console.log(`[JobManager] Job ${jobId} completed via BabelDOC worker.`);
          break;
        }

        if (workerState.status === "failed") {
          throw new Error(workerState.error || "Unknown error in pdf-worker");
        }

        await this.saveJobState(job);
      }
    } catch (err: any) {
      console.error(`[JobManager] Job ${jobId} failed:`, err);
      job.status = "failed";
      job.stage = "failed";
      job.errorMessage = err?.message || String(err);
      await this.saveJobState(job);
    } finally {
      this.runningJobs.delete(jobId);
    }
  }
}
