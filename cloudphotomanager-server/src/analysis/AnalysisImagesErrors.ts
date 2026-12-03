// Thrown when the model itself cannot be acquired (download, mirror endpoint,
// local model directory, or a classification worker that cannot start). The
// caller distinguishes it from a per-image inference error: only acquisition
// failures open the enrichment circuit.
export class AnalysisImagesModelError extends Error {
  constructor(message: string, cause?: unknown) {
    super(message);
    this.name = "AnalysisImagesModelError";
    this.cause = cause;
  }
}

export function AnalysisImagesIsModelError(err: unknown): boolean {
  let current: unknown = err;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (current instanceof AnalysisImagesModelError) {
      return true;
    }
    current = current.cause;
  }
  return false;
}
