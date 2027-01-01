// Shared bounds for batch file operations: every per-id operation does a
// synchronous DB round-trip, so lists are validated and capped before any
// lookup, mutation or queueing.
export const MAX_BATCH_ITEMS = 500;

export type BatchFileIdListResult =
  | { fileIdList: string[] }
  | { error: string };

export function BatchFileIdListValidate(value: unknown): BatchFileIdListResult {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: "Missing parameter: fileIdList" };
  }
  if (value.length > MAX_BATCH_ITEMS) {
    return { error: `Too many files (max ${MAX_BATCH_ITEMS})` };
  }
  if (value.some((id) => typeof id !== "string" || id.length === 0)) {
    return { error: "Invalid parameter: fileIdList" };
  }
  return { fileIdList: value as string[] };
}

export interface BatchFileIdName {
  id: string;
  filename: unknown;
}

export type BatchFileIdNamesResult =
  | { fileIdNames: BatchFileIdName[] }
  | { error: string };

export function BatchFileIdNamesValidate(
  value: unknown,
): BatchFileIdNamesResult {
  if (!Array.isArray(value) || value.length === 0) {
    return { error: "Missing parameter: fileIdNames" };
  }
  if (value.length > MAX_BATCH_ITEMS) {
    return { error: `Too many files (max ${MAX_BATCH_ITEMS})` };
  }
  for (const entry of value) {
    if (
      !entry ||
      typeof entry !== "object" ||
      typeof entry.id !== "string" ||
      entry.id.length === 0
    ) {
      return { error: "Missing parameter: id" };
    }
  }
  return { fileIdNames: value as BatchFileIdName[] };
}
