import * as fs from "fs";
import * as path from "path";
import { Worker } from "worker_threads";
import { OTelLogger } from "../OTelContext";
import { AnalysisImagesModelError } from "./AnalysisImagesErrors";
import type { AnalysisImagesEngineConfig } from "./AnalysisImagesEngine";
import type { AnalysisImagesWorkerResponse } from "./AnalysisImagesWorker";

const logger = OTelLogger().createModuleLogger("AnalysisImagesWorker");

// Memory tunables preserved from the previous in-process implementation:
// - Release the ~hundreds-of-MB model after a short idle window and check
//   frequently so memory is actually returned between bursts of activity.
// - Bound the number of queued requests so a classification burst cannot grow
//   the queue without limit; an overflowed request keeps its filename keywords.
const IDLE_RELEASE_MS = 10 * 60 * 1000; // 10 minutes
const RELEASE_CHECK_INTERVAL_MS = 60 * 1000; // 1 minute
const MAX_PENDING_REQUESTS = 32;
const REQUEST_TIMEOUT_MS = 120 * 1000;
const DEFAULT_WORKER_HEAP_MB = 256;

export type AnalysisImagesLabels = { label: string; score: number }[];

// Minimal surface of worker_threads.Worker used here, so tests can inject a
// fake without spawning a real thread.
export interface AnalysisImagesWorkerLike {
  postMessage(message: unknown): void;
  terminate(): unknown;
  ref?(): unknown;
  unref?(): unknown;
  on(event: string, listener: (...args: any[]) => void): unknown;
}

export interface AnalysisImagesWorkerClientOptions {
  workerFactory?: () => AnalysisImagesWorkerLike;
  idleReleaseMs?: number;
  releaseCheckIntervalMs?: number;
  maxPending?: number;
  requestTimeoutMs?: number;
}

interface PendingRequest {
  resolve: (labels: AnalysisImagesLabels) => void;
  reject: (err: unknown) => void;
  timer: NodeJS.Timeout;
}

export class AnalysisImagesWorkerClient {
  private engineConfig: AnalysisImagesEngineConfig | null = null;
  private worker: AnalysisImagesWorkerLike | null = null;
  private queueTail: Promise<void> = Promise.resolve();
  private queued = 0;
  private nextId = 1;
  private lastCompletedAt: number | null = null;
  private releaseTimer: NodeJS.Timeout | null = null;
  private readonly pending = new Map<number, PendingRequest>();

  private readonly workerFactory?: () => AnalysisImagesWorkerLike;
  private readonly idleReleaseMs: number;
  private readonly releaseCheckIntervalMs: number;
  private readonly maxPending: number;
  private readonly requestTimeoutMs: number;

  constructor(options: AnalysisImagesWorkerClientOptions = {}) {
    this.workerFactory = options.workerFactory;
    this.idleReleaseMs = options.idleReleaseMs ?? IDLE_RELEASE_MS;
    this.releaseCheckIntervalMs =
      options.releaseCheckIntervalMs ?? RELEASE_CHECK_INTERVAL_MS;
    this.maxPending = options.maxPending ?? MAX_PENDING_REQUESTS;
    this.requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS;
  }

  configure(engineConfig: AnalysisImagesEngineConfig): void {
    this.engineConfig = engineConfig;
  }

  async classify(imagePath: string): Promise<AnalysisImagesLabels> {
    // Resolve with no labels (keeping the file's filename keywords and not
    // marking it failed) when the queue is saturated.
    if (this.queued >= this.maxPending) {
      logger.warn(
        `Image classification queue full (${this.queued} pending), skipping ${imagePath}`,
      );
      return [];
    }

    // Serialize calls so at most one inference (and one image's decoded pixels
    // and activation tensors) is in memory at a time.
    this.queued++;
    const prev = this.queueTail;
    let release!: () => void;
    this.queueTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    try {
      await prev;
      if (!this.engineConfig) {
        return [];
      }
      return await this.runOne(imagePath);
    } finally {
      this.queued--;
      release();
    }
  }

  async dispose(): Promise<void> {
    if (this.releaseTimer) {
      clearInterval(this.releaseTimer);
      this.releaseTimer = null;
    }
    const pendings = Array.from(this.pending.values());
    this.pending.clear();
    for (const p of pendings) {
      clearTimeout(p.timer);
      p.reject(new AnalysisImagesModelError("Image classification client disposed"));
    }
    const w = this.worker;
    this.worker = null;
    this.lastCompletedAt = null;
    if (w) {
      try {
        await Promise.resolve(w.terminate());
      } catch {
        // ignore: dispose never throws
      }
    }
  }

  private runOne(imagePath: string): Promise<AnalysisImagesLabels> {
    let worker: AnalysisImagesWorkerLike;
    try {
      worker = this.ensureWorker();
    } catch (err) {
      return Promise.reject(toModelError(err, "could not start"));
    }

    const id = this.nextId++;
    return new Promise<AnalysisImagesLabels>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        const err = new AnalysisImagesModelError(
          `Image classification timed out after ${this.requestTimeoutMs} ms`,
        );
        this.handleWorkerFailure(err);
        reject(err);
      }, this.requestTimeoutMs);
      if (typeof (timer as any).unref === "function") {
        (timer as any).unref();
      }
      this.pending.set(id, { resolve, reject, timer });

      // Keep the process alive while the response is awaited; the worker is
      // unref()ed again when it is idle so it never blocks shutdown.
      worker.ref?.();
      try {
        worker.postMessage({ type: "classify", id, imagePath });
      } catch (err) {
        this.pending.delete(id);
        clearTimeout(timer);
        const modelErr = toModelError(err, "could not be reached");
        this.handleWorkerFailure(modelErr);
        reject(modelErr);
      }
    });
  }

  private ensureWorker(): AnalysisImagesWorkerLike {
    if (this.worker) {
      return this.worker;
    }
    const w = this.spawnWorker();
    w.on("message", (message: AnalysisImagesWorkerResponse) =>
      this.handleMessage(message),
    );
    w.on("error", (err: unknown) => this.handleWorkerFailure(err));
    w.on("exit", (code: number) => {
      if (this.worker === w) {
        this.handleWorkerFailure(new Error(`worker exited with code ${code}`));
      }
    });
    this.worker = w;
    this.lastCompletedAt = null;
    this.scheduleReleaseCheck();
    return w;
  }

  private spawnWorker(): AnalysisImagesWorkerLike {
    if (this.workerFactory) {
      return this.workerFactory();
    }
    const heapMb =
      Number(process.env.IMAGE_CLASSIFICATION_WORKER_HEAP_MB) ||
      DEFAULT_WORKER_HEAP_MB;
    const resourceLimits = { maxOldGenerationSizeMb: heapMb };
    const workerData = this.engineConfig;

    const jsPath = path.join(__dirname, "AnalysisImagesWorker.js");
    if (fs.existsSync(jsPath)) {
      return new Worker(jsPath, { workerData, resourceLimits });
    }
    // Dev runs from source via tsx: the compiled .js does not exist yet.
    const tsPath = path.join(__dirname, "AnalysisImagesWorker.ts");
    if (fs.existsSync(tsPath)) {
      return new Worker(tsPath, {
        workerData,
        resourceLimits,
        execArgv: ["--import", "tsx"],
      });
    }
    throw new AnalysisImagesModelError(
      `Image classification worker entry not found (${jsPath})`,
    );
  }

  private handleMessage(message: AnalysisImagesWorkerResponse): void {
    if (!message || typeof message.id !== "number") {
      return;
    }
    const pending = this.pending.get(message.id);
    if (!pending) {
      return;
    }
    this.pending.delete(message.id);
    clearTimeout(pending.timer);
    this.lastCompletedAt = Date.now();

    if (message.type === "error") {
      const err = message.modelError
        ? new AnalysisImagesModelError(message.message)
        : new Error(message.message);
      pending.reject(err);
      if (message.modelError) {
        // The model could not be loaded: drop the isolate so the next call
        // starts from a clean worker.
        this.handleWorkerFailure(err);
        return;
      }
    } else {
      pending.resolve(message.labels ?? []);
    }
    this.maybeUnref();
  }

  private handleWorkerFailure(cause: unknown): void {
    const err = toModelError(cause, "worker failed");
    const pendings = Array.from(this.pending.values());
    this.pending.clear();
    for (const p of pendings) {
      clearTimeout(p.timer);
      p.reject(err);
    }
    this.terminateWorker();
  }

  private terminateWorker(): void {
    const w = this.worker;
    this.worker = null;
    this.lastCompletedAt = null;
    if (!w) {
      return;
    }
    try {
      const result = w.terminate();
      if (result && typeof (result as any).then === "function") {
        (result as any).catch(() => {
          // ignore
        });
      }
    } catch {
      // ignore
    }
  }

  private maybeUnref(): void {
    if (this.pending.size === 0 && this.worker) {
      this.worker.unref?.();
    }
  }

  private scheduleReleaseCheck(): void {
    if (this.releaseTimer) {
      return;
    }
    this.releaseTimer = setInterval(
      () => this.checkIdle(),
      this.releaseCheckIntervalMs,
    );
    // Do not keep the event loop alive for this housekeeping timer.
    if (typeof (this.releaseTimer as any).unref === "function") {
      (this.releaseTimer as any).unref();
    }
  }

  private checkIdle(): void {
    if (!this.worker || this.pending.size > 0) {
      return;
    }
    if (
      this.lastCompletedAt === null ||
      Date.now() - this.lastCompletedAt < this.idleReleaseMs
    ) {
      return;
    }
    // Terminating the whole isolate also releases the native ONNX allocations,
    // which an in-process pipeline.dispose() cannot.
    logger.info("Releasing idle image-classification worker");
    this.terminateWorker();
  }
}

function toModelError(cause: unknown, context: string): AnalysisImagesModelError {
  if (cause instanceof AnalysisImagesModelError) {
    return cause;
  }
  const message = cause instanceof Error ? cause.message : String(cause);
  return new AnalysisImagesModelError(
    `Image classification worker ${context}: ${message}`,
    cause,
  );
}
