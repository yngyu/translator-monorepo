import fs from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { JobCheckpoint, TranslationOptions } from "./types.js";

interface WorkerJobStatus {
  job_id: string;
  status: "queued" | "running" | "completed" | "failed";
  stage: string;
  progress_percent: number;
  stage_current?: number;
  stage_total?: number;
  stage_unit?: string;
  mono_pdf: string | null;
  dual_pdf: string | null;
  warning?: string | null;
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
    // Automatically resume any incomplete jobs after a Pod restart (reusing BabelDOC's translation cache)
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

  async deleteJob(id: string): Promise<"deleted" | "not_found" | "running"> {
    const job = this.jobs.get(id);
    if (!job) return "not_found";
    if (this.runningJobs.has(id)) return "running";

    // Remove from in-memory map first so concurrent requests don't read a half-deleted directory
    this.jobs.delete(id);
    const jobDir = path.join(this.storageDir, job.id);
    try {
      await fs.rm(jobDir, { recursive: true, force: true });
    } catch (err) {
      this.jobs.set(id, job);
      throw err;
    }

    // Best-effort cleanup on pdf-worker in-memory job map
    fetch(`${this.workerUrl}/jobs/${encodeURIComponent(job.id)}`, {
      method: "DELETE",
      signal: AbortSignal.timeout(3000),
    }).catch(() => {});

    return "deleted";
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
      progressPercent: 0,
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
    const jobDir = path.join(this.storageDir, job.id);
    const statePath = path.join(jobDir, "state.json");
    const tmpPath = path.join(jobDir, `state.json.${process.pid}.${Date.now()}.tmp`);
    await fs.writeFile(tmpPath, JSON.stringify(job, null, 2), "utf-8");
    await fs.rename(tmpPath, statePath);
  }

  private async waitForWorkerReady(maxAttempts = 90): Promise<void> {
    for (let i = 0; i < maxAttempts; i++) {
      try {
        const res = await fetch(`${this.workerUrl}/health`, {
          signal: AbortSignal.timeout(3000),
        });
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

  private async enqueueWorkerJob(jobId: string, inputPdfPath: string, jobDir: string, job: JobCheckpoint): Promise<void> {
    const enqueueRes = await fetch(`${this.workerUrl}/translate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.timeout(15000),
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
      job.warningMessage = undefined;
      job.errorMessage = undefined;
      await this.saveJobState(job);

      await this.waitForWorkerReady();
      await this.enqueueWorkerJob(jobId, inputPdfPath, jobDir, job);

      // Poll pdf-worker until completed or failed
      let consecutivePollErrors = 0;
      let workerRestartRetries = 0;
      const maxPollErrors = 5;
      const maxWorkerRestartRetries = 2;

      while (true) {
        await new Promise((r) => setTimeout(r, 2000));

        let statusRes: Response;
        try {
          statusRes = await fetch(`${this.workerUrl}/jobs/${encodeURIComponent(jobId)}`, {
            signal: AbortSignal.timeout(10000),
          });
        } catch (err) {
          consecutivePollErrors++;
          if (consecutivePollErrors >= maxPollErrors) {
            throw new Error(`Lost connection to pdf-worker while polling job status: ${err}`);
          }
          console.warn(
            `[JobManager] Transient poll error for job ${jobId} (${consecutivePollErrors}/${maxPollErrors}):`,
            err
          );
          continue;
        }

        if (statusRes.status === 404) {
          if (workerRestartRetries < maxWorkerRestartRetries) {
            workerRestartRetries++;
            console.warn(
              `[JobManager] pdf-worker returned 404 for job ${jobId} (likely restarted). Re-enqueueing (${workerRestartRetries}/${maxWorkerRestartRetries})...`
            );
            job.stage = "waiting_worker";
            await this.saveJobState(job);
            await this.waitForWorkerReady();
            await this.enqueueWorkerJob(jobId, inputPdfPath, jobDir, job);
            consecutivePollErrors = 0;
            continue;
          }
          throw new Error("pdf-worker lost track of job (404) after retries");
        }

        if (!statusRes.ok) {
          consecutivePollErrors++;
          if (consecutivePollErrors >= maxPollErrors) {
            throw new Error(`Failed to fetch worker job status (${statusRes.status})`);
          }
          continue;
        }

        consecutivePollErrors = 0;
        const workerState = (await statusRes.json()) as WorkerJobStatus;

        const nextStage = workerState.stage;
        const nextPct = workerState.progress_percent;
        const nextCurrent = workerState.stage_current ?? 0;
        const nextTotal = workerState.stage_total ?? 0;
        const nextUnit = workerState.stage_unit ?? "";

        const changed =
          job.stage !== nextStage ||
          job.progressPercent !== nextPct ||
          job.stageCurrent !== nextCurrent ||
          job.stageTotal !== nextTotal ||
          job.stageUnit !== nextUnit;

        job.stage = nextStage;
        job.progressPercent = nextPct;
        job.stageCurrent = nextCurrent;
        job.stageTotal = nextTotal;
        job.stageUnit = nextUnit;

        if (workerState.status === "completed") {
          job.status = "completed";
          job.progressPercent = 100;
          job.stageCurrent = 0;
          job.stageTotal = 0;
          job.stageUnit = "";
          job.monoPdfPath = workerState.mono_pdf || undefined;
          job.dualPdfPath = workerState.dual_pdf || undefined;
          job.warningMessage = workerState.warning || undefined;
          await this.saveJobState(job);
          console.log(`[JobManager] Job ${jobId} completed via BabelDOC worker.`);
          break;
        }

        if (workerState.status === "failed") {
          throw new Error(workerState.error || "Unknown error in pdf-worker");
        }

        if (changed) {
          await this.saveJobState(job);
        }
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
