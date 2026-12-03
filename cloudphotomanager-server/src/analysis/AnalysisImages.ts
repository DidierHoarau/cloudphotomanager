import * as path from "path";
import { Span } from "@opentelemetry/sdk-trace";
import { OTelTracer } from "../OTelContext";
import { Config } from "../Config";
import {
  AnalysisImagesIsModelError,
  AnalysisImagesModelError,
} from "./AnalysisImagesErrors";
import { AnalysisImagesWorkerClient } from "./AnalysisImagesWorkerClient";

export { AnalysisImagesIsModelError, AnalysisImagesModelError };

// Thin public wrapper: classification runs in a worker_threads isolate (see
// AnalysisImagesWorkerClient) so a burst of images never blocks the API event
// loop. This module only keeps the config and the client, and preserves the
// exact public API used by App.ts and SyncFileCache.ts.

let config: Config | null = null;
let client: AnalysisImagesWorkerClient | null = null;

export async function AnalysisImagesInit(
  context: Span,
  inConfig: Config,
): Promise<void> {
  const span = OTelTracer().startSpan("AnalysisImagesInit", context);
  config = inConfig;
  if (client) {
    await client.dispose();
  }
  // Configure only: no worker is spawned and no model is loaded at boot.
  client = new AnalysisImagesWorkerClient();
  client.configure({
    model: config.IMAGE_CLASSIFICATION_MODEL,
    modelPath: config.IMAGE_CLASSIFICATION_MODEL_PATH,
    cacheDir: resolveCacheDir(config),
    hfEndpoint: config.IMAGE_CLASSIFICATION_HF_ENDPOINT,
  });
  span.end();
}

export async function AnalysisImagesGetLabels(
  context: Span,
  imagePath: string,
): Promise<{ label: string; score: number }[]> {
  const span = OTelTracer().startSpan("AnalysisImagesGetLabels", context);
  if (!config || !config.IMAGE_CLASSIFICATION_ENABLED) {
    span.end();
    return [];
  }
  try {
    return client ? await client.classify(imagePath) : [];
  } catch (err) {
    if (err instanceof Error) {
      span.recordException(err);
    }
    throw err;
  } finally {
    span.end();
  }
}

function resolveCacheDir(inConfig: Config): string {
  if (inConfig.IMAGE_CLASSIFICATION_CACHE_DIR) {
    return inConfig.IMAGE_CLASSIFICATION_CACHE_DIR;
  }
  if (inConfig.DATA_DIR) {
    return path.join(inConfig.DATA_DIR, "models");
  }
  return "";
}
