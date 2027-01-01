// Shared bounded/retrying helpers for the OneDrive Graph API.
//
// Every Graph request is bounded by a timeout, honours the caller's AbortSignal
// and retries transient provider/throttling errors with exponential backoff so
// a timed-out sync queue item cannot leave an HTTP request alive to apply a
// cloud side effect later and collide with the retry.
import axios, { AxiosResponse } from "axios";

export const GRAPH_REQUEST_TIMEOUT_MS = 30_000;
export const GRAPH_MAX_ATTEMPTS = 3;
export const GRAPH_RETRY_BACKOFF_MS = 500;
export const GRAPH_RETRYABLE_STATUSES = [429, 500, 502, 503, 504];
const GRAPH_RETRYABLE_STATUS_SET = new Set(GRAPH_RETRYABLE_STATUSES);

export function graphErrorStatus(err: unknown): number | undefined {
  return (err as { response?: { status?: number } })?.response?.status;
}

export function isRetryableGraphError(
  err: unknown,
  retryableStatuses: Set<number> = GRAPH_RETRYABLE_STATUS_SET,
): boolean {
  const status = graphErrorStatus(err);
  // No HTTP response means a network/transport failure: worth a retry.
  return status === undefined || retryableStatuses.has(status);
}

export function abortError(signal: AbortSignal): Error {
  const reason = (signal as { reason?: unknown }).reason;
  if (reason instanceof Error) {
    return reason;
  }
  return new Error("The operation was aborted");
}

export function waitForRetry(
  ms: number,
  signal?: AbortSignal,
): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const handle = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    const onAbort = () => {
      clearTimeout(handle);
      reject(abortError(signal));
    };
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export interface GraphRequestOptions {
  method: "GET" | "POST" | "PATCH" | "DELETE";
  url: string;
  headers?: Record<string, string>;
  token?: string;
  data?: any;
  signal?: AbortSignal;
  maxAttempts?: number;
  retryableStatuses?: number[];
  retryBaseDelayMs?: number;
}

export async function graphRequest<T = any>(
  options: GraphRequestOptions,
): Promise<AxiosResponse<T>> {
  const maxAttempts = options.maxAttempts ?? GRAPH_MAX_ATTEMPTS;
  const retryBaseDelayMs = options.retryBaseDelayMs ?? GRAPH_RETRY_BACKOFF_MS;
  const retryableStatuses = options.retryableStatuses
    ? new Set(options.retryableStatuses)
    : GRAPH_RETRYABLE_STATUS_SET;
  const headers: Record<string, string> = { ...options.headers };
  if (options.token) {
    headers.Authorization = `Bearer ${options.token}`;
  }
  const config = {
    headers,
    timeout: GRAPH_REQUEST_TIMEOUT_MS,
    signal: options.signal,
  };
  const send = (): Promise<AxiosResponse<T>> => {
    switch (options.method) {
      case "GET":
        return axios.get(options.url, config);
      case "POST":
        return axios.post(options.url, options.data, config);
      case "PATCH":
        return axios.patch(options.url, options.data, config);
      case "DELETE":
        return axios.delete(options.url, config);
      default:
        throw new Error(`Unsupported Graph method: ${options.method}`);
    }
  };
  let attempt = 0;
  for (;;) {
    if (options.signal?.aborted) {
      throw abortError(options.signal);
    }
    attempt += 1;
    try {
      return await send();
    } catch (err) {
      if (options.signal?.aborted) {
        throw err;
      }
      if (
        attempt >= maxAttempts ||
        !isRetryableGraphError(err, retryableStatuses)
      ) {
        throw err;
      }
      await waitForRetry(
        retryBaseDelayMs * 2 ** (attempt - 1),
        options.signal,
      );
    }
  }
}

// Bounded, retrying GET for the Graph JSON API.
export async function graphGetJson<T = any>(
  url: string,
  token: string,
  signal?: AbortSignal,
): Promise<T> {
  const response = await graphRequest<T>({
    method: "GET",
    url,
    token,
    signal,
  });
  return response.data as T;
}
