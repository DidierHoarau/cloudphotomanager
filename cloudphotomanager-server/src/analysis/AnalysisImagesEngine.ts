import { env, pipeline } from "@huggingface/transformers";
import * as path from "path";

// Runs inside the classification worker_threads isolate: it owns the ONNX
// pipeline and nothing else, so its memory is bounded by the worker's
// resourceLimits and released by terminating the worker.

export interface AnalysisImagesEngineConfig {
  model: string;
  modelPath: string;
  cacheDir: string;
  hfEndpoint: string;
}

// Ask the pipeline for only the top-K labels to avoid retaining a long result
// array (some models default to the full label space). Callers only use
// results with score > 0.5, so a small top_k is plenty.
const TOP_K_LABELS = 5;

let engineConfig: AnalysisImagesEngineConfig | null = null;
let pipe: any = null;
let pipePromise: Promise<any> | null = null;

export function AnalysisImagesEngineInit(config: AnalysisImagesEngineConfig): void {
  engineConfig = config;
}

// Single-flight pipeline initialization: concurrent callers share one Promise
// instead of each racing to load the model (which previously could double-load
// on the first burst of parallel requests).
export async function AnalysisImagesEngineEnsurePipeline(): Promise<void> {
  if (pipe) return;
  if (!engineConfig) {
    throw new Error("Image classification engine is not initialized");
  }
  if (!pipePromise) {
    const model = resolveModelSource();
    env.cacheDir = engineConfig.cacheDir || undefined;
    env.allowLocalModels = true;
    if (engineConfig.modelPath) {
      // No network at runtime when an operator ships the model with the image.
      env.allowRemoteModels = false;
    } else {
      env.allowRemoteModels = true;
      if (engineConfig.hfEndpoint) {
        env.remoteHost = engineConfig.hfEndpoint;
      }
    }
    pipePromise = pipeline("image-classification", model)
      .then((p) => {
        pipe = p;
        return p;
      })
      .catch((err) => {
        pipePromise = null;
        throw new Error(
          `Image classification model "${model}" could not be loaded: ${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      });
  }
  await pipePromise;
}

export async function AnalysisImagesEngineClassify(
  imagePath: string,
): Promise<{ label: string; score: number }[]> {
  if (!pipe) {
    throw new Error("Image classification pipeline is not initialized");
  }
  const raw = (await pipe(imagePath, { top_k: TOP_K_LABELS })) as {
    label: string;
    score: number;
  }[];

  // Copy out only the fields the caller uses so nothing in the returned array
  // keeps a reference to the pipeline's internal objects.
  const results: { label: string; score: number }[] = [];
  if (Array.isArray(raw)) {
    const max = Math.min(raw.length, TOP_K_LABELS);
    for (let i = 0; i < max; i++) {
      results.push({ label: raw[i].label, score: raw[i].score });
    }
  }
  return results;
}

export async function AnalysisImagesEngineDispose(): Promise<void> {
  const p: any = pipe;
  pipe = null;
  pipePromise = null;
  if (p && typeof p.dispose === "function") {
    try {
      await p.dispose();
    } catch {
      // best-effort release
    }
  }
}

function resolveModelSource(): string {
  if (engineConfig?.modelPath) {
    return path.resolve(engineConfig.modelPath);
  }
  return engineConfig.model;
}
