// Process-wide TTL cache for the search listing endpoints (labels, places).
//
// Invalidation is a single global epoch rather than per-account: several write
// helpers receive only file ids (no accountId), so per-account invalidation
// could silently miss them. Callers namespace the key with the account id and
// the permission-scope signature, so cached values never cross accounts; the
// coarse epoch only costs an extra recompute after a write. The TTL is the
// backstop for writes that bypass the instrumented helpers.
//
// No imports: usable from every data layer without creating import cycles.

const TTL_MS = 60_000;

let version = 0;

interface SearchListingCacheEntry {
  value: any;
  version: number;
  expiresAt: number;
}

const entries = new Map<string, SearchListingCacheEntry>();

// Called by every write path that can change labels/places. Clearing the map
// bounds its size: entries from an older epoch can never be reused anyway.
export function SearchListingCacheInvalidate(): void {
  version += 1;
  entries.clear();
}

// Test hook: start from an empty cache.
export function SearchListingCacheReset(): void {
  version += 1;
  entries.clear();
}

export async function SearchListingCacheGet<T>(
  key: string,
  compute: () => Promise<T>,
): Promise<T> {
  const cached = entries.get(key);
  if (
    cached &&
    cached.version === version &&
    Date.now() < cached.expiresAt
  ) {
    return copyValue(cached.value);
  }
  const startVersion = version;
  const value = await compute();
  // A write that landed during the computation may have changed the result:
  // return it but do not cache it under the new epoch.
  if (startVersion === version) {
    entries.set(key, {
      value,
      version,
      expiresAt: Date.now() + TTL_MS,
    });
  }
  return copyValue(value);
}

// Shallow-copy array items so callers cannot corrupt the cached value.
function copyValue<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) =>
      item !== null && typeof item === "object" ? { ...item } : item,
    ) as unknown as T;
  }
  return value;
}
