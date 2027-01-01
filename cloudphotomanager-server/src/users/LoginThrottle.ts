// Dependency-free throttle for credential endpoints. The agent configuration
// assumes a single server process per deployment, so an in-memory map is
// enough. The map is LRU-bounded (a flood of distinct keys cannot grow it
// without limit), expired windows are pruned incrementally, and a key that
// keeps failing backs off exponentially.
interface ThrottleBucket {
  count: number;
  resetAt: number;
  strikes: number;
}

const buckets = new Map<string, ThrottleBucket>();
const MAX_TRACKED_KEYS = 10_000;
const PRUNE_BATCH = 32;
const MAX_STRIKES = 6;
const MAX_BACKOFF_SECONDS = 900;

export interface LoginThrottleResult {
  allowed: boolean;
  retryAfterSeconds: number;
}

// Drops expired windows from the oldest entries only (bounded work per call
// instead of a full O(n) scan once the map is large).
function pruneExpired(now: number): void {
  let inspected = 0;
  for (const [key, bucket] of buckets) {
    if (inspected >= PRUNE_BATCH) {
      return;
    }
    inspected++;
    if (bucket.resetAt <= now) {
      buckets.delete(key);
    }
  }
}

// Keeps the map under the hard cap by evicting the least recently used keys.
function evictOverflow(): void {
  while (buckets.size > MAX_TRACKED_KEYS) {
    const oldest = buckets.keys().next().value;
    if (oldest === undefined) {
      return;
    }
    buckets.delete(oldest);
  }
}

// Counts one attempt for `key` and reports whether it is still within the
// limit. `windowSeconds` is the base window size; repeated failures extend
// the window exponentially up to MAX_BACKOFF_SECONDS.
export function LoginThrottleHit(
  key: string,
  limit: number,
  windowSeconds = 60,
): LoginThrottleResult {
  const now = Date.now();
  pruneExpired(now);
  // Re-inserting moves the key to the end of the Map: the iteration order is
  // the LRU order.
  let bucket = buckets.get(key);
  if (bucket && bucket.resetAt > now) {
    buckets.delete(key);
  } else {
    bucket = { count: 0, resetAt: now + windowSeconds * 1000, strikes: 0 };
  }
  buckets.set(key, bucket);
  bucket.count++;
  if (bucket.count > limit) {
    bucket.strikes = Math.min(bucket.strikes + 1, MAX_STRIKES);
    const backoffMs =
      windowSeconds * 1000 * Math.pow(2, bucket.strikes);
    bucket.resetAt = Math.max(
      bucket.resetAt,
      now + Math.min(backoffMs, MAX_BACKOFF_SECONDS * 1000),
    );
    evictOverflow();
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
  evictOverflow();
  return { allowed: true, retryAfterSeconds: 0 };
}

// Test helper: number of tracked windows (used to assert the hard bound).
export function LoginThrottleSize(): number {
  return buckets.size;
}

// Test helper: clears all windows so specs do not leak state into each other.
export function LoginThrottleReset(): void {
  buckets.clear();
}

// Returns the active bucket for `key`, moving it to the end of the Map (LRU
// order) and creating it when absent.
function bucketTouch(
  key: string,
  now: number,
  windowSeconds: number,
): ThrottleBucket {
  let bucket = buckets.get(key);
  if (bucket && bucket.resetAt > now) {
    buckets.delete(key);
  } else {
    bucket = { count: 0, resetAt: now + windowSeconds * 1000, strikes: 0 };
  }
  buckets.set(key, bucket);
  return bucket;
}

// Reports whether an attempt for `key` is allowed without recording it: a
// blocked key gets its backoff extended (same exponential schedule as
// LoginThrottleHit) so repeated blocked probes keep it locked.
export function LoginThrottleCheck(
  key: string,
  limit: number,
  windowSeconds = 60,
): LoginThrottleResult {
  const now = Date.now();
  pruneExpired(now);
  const bucket = buckets.get(key);
  if (!bucket || bucket.resetAt <= now) {
    if (bucket) {
      buckets.delete(key);
    }
    return { allowed: true, retryAfterSeconds: 0 };
  }
  buckets.delete(key);
  buckets.set(key, bucket);
  if (bucket.count >= limit) {
    bucket.strikes = Math.min(bucket.strikes + 1, MAX_STRIKES);
    const backoffMs = windowSeconds * 1000 * Math.pow(2, bucket.strikes);
    bucket.resetAt = Math.max(
      bucket.resetAt,
      now + Math.min(backoffMs, MAX_BACKOFF_SECONDS * 1000),
    );
    return {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
  return { allowed: true, retryAfterSeconds: 0 };
}

// Records one failed attempt for `key`. Only credential failures call this, so
// successful logins never count against the window.
export function LoginThrottleFail(
  key: string,
  limit: number,
  windowSeconds = 60,
): LoginThrottleResult {
  const now = Date.now();
  pruneExpired(now);
  const bucket = bucketTouch(key, now, windowSeconds);
  bucket.count++;
  let result: LoginThrottleResult = { allowed: true, retryAfterSeconds: 0 };
  if (bucket.count > limit) {
    bucket.strikes = Math.min(bucket.strikes + 1, MAX_STRIKES);
    const backoffMs = windowSeconds * 1000 * Math.pow(2, bucket.strikes);
    bucket.resetAt = Math.max(
      bucket.resetAt,
      now + Math.min(backoffMs, MAX_BACKOFF_SECONDS * 1000),
    );
    result = {
      allowed: false,
      retryAfterSeconds: Math.max(1, Math.ceil((bucket.resetAt - now) / 1000)),
    };
  }
  evictOverflow();
  return result;
}

// Clears the failures recorded for `key` (called after a successful
// authentication or password update).
export function LoginThrottleSuccess(key: string): void {
  buckets.delete(key);
}
