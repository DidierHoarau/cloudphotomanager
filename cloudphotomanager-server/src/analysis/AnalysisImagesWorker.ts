import { parentPort, workerData } from "worker_threads";
import {
  AnalysisImagesEngineClassify,
  AnalysisImagesEngineConfig,
  AnalysisImagesEngineEnsurePipeline,
  AnalysisImagesEngineInit,
} from "./AnalysisImagesEngine";

export interface AnalysisImagesWorkerRequest {
  type: "classify";
  id: number;
  imagePath: string;
}

export type AnalysisImagesWorkerResponse =
  | { type: "result"; id: number; labels: { label: string; score: number }[] }
  | { type: "error"; id: number; message: string; modelError: boolean };

function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

// Pure message handler, extracted so it can be unit-tested without threads.
// A model-acquisition failure is reported as `modelError: true` so the client
// opens the enrichment circuit; a per-image inference failure is generic.
export async function AnalysisImagesWorkerHandleMessage(
  request: AnalysisImagesWorkerRequest,
): Promise<AnalysisImagesWorkerResponse> {
  const id = request.id;
  try {
    await AnalysisImagesEngineEnsurePipeline();
  } catch (err) {
    return { type: "error", id, message: errorMessage(err), modelError: true };
  }
  try {
    const labels = await AnalysisImagesEngineClassify(request.imagePath);
    return { type: "result", id, labels };
  } catch (err) {
    return { type: "error", id, message: errorMessage(err), modelError: false };
  }
}

// Only runs when this module is loaded as a worker entry (parentPort is null
// in the main thread and in tests, so importing it starts nothing).
if (parentPort) {
  const port = parentPort;
  const config = workerData as AnalysisImagesEngineConfig | undefined;
  if (config) {
    AnalysisImagesEngineInit(config);
  }
  // The client serializes requests; chain handlers defensively anyway so only
  // one inference runs at a time.
  let tail: Promise<void> = Promise.resolve();
  port.on("message", (request: AnalysisImagesWorkerRequest) => {
    tail = tail.then(async () => {
      const response = await AnalysisImagesWorkerHandleMessage(request);
      port.postMessage(response);
    });
  });
}
