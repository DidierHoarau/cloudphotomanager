import {
  SearchListingCacheGet,
  SearchListingCacheInvalidate,
  SearchListingCacheReset,
} from "./SearchListingCache";

describe("SearchListingCache", () => {
  let now: number;

  beforeEach(() => {
    SearchListingCacheReset();
    now = 1_000_000;
    jest.spyOn(Date, "now").mockImplementation(() => now);
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it("reuses the cached value within the TTL", async () => {
    const compute = jest
      .fn()
      .mockResolvedValue([{ label: "beach", count: 1 }]);
    const first = await SearchListingCacheGet("acct|labels|*", compute);
    now += 30_000;
    const second = await SearchListingCacheGet("acct|labels|*", compute);
    expect(compute).toHaveBeenCalledTimes(1);
    expect(second).toEqual(first);
  });

  it("recomputes after an invalidation", async () => {
    const compute = jest
      .fn()
      .mockResolvedValueOnce([{ label: "beach", count: 1 }])
      .mockResolvedValueOnce([{ label: "beach", count: 2 }]);
    await SearchListingCacheGet("acct|labels|*", compute);
    SearchListingCacheInvalidate();
    const refreshed = await SearchListingCacheGet("acct|labels|*", compute);
    expect(compute).toHaveBeenCalledTimes(2);
    expect(refreshed).toEqual([{ label: "beach", count: 2 }]);
  });

  it("recomputes once the TTL has expired", async () => {
    const compute = jest.fn().mockResolvedValue([{ label: "beach" }]);
    await SearchListingCacheGet("acct|labels|*", compute);
    now += 60_001;
    await SearchListingCacheGet("acct|labels|*", compute);
    expect(compute).toHaveBeenCalledTimes(2);
  });

  it("returns copies so callers cannot corrupt the cache", async () => {
    const compute = jest
      .fn()
      .mockResolvedValue([{ label: "beach", count: 1 }]);
    const first = await SearchListingCacheGet<
      { label: string; count: number }[]
    >("acct|labels|*", compute);
    first[0].label = "mutated";
    first.push({ label: "extra", count: 9 });
    const second = await SearchListingCacheGet<
      { label: string; count: number }[]
    >("acct|labels|*", compute);
    expect(second).toEqual([{ label: "beach", count: 1 }]);
  });

  it("caches distinct keys independently", async () => {
    const computeA = jest.fn().mockResolvedValue([{ label: "a" }]);
    const computeB = jest.fn().mockResolvedValue([{ label: "b" }]);
    await SearchListingCacheGet("acct|labels|*", computeA);
    await SearchListingCacheGet("acct|labels|[\"folder\"]", computeB);
    const a = await SearchListingCacheGet("acct|labels|*", computeA);
    const b = await SearchListingCacheGet("acct|labels|[\"folder\"]", computeB);
    expect(computeA).toHaveBeenCalledTimes(1);
    expect(computeB).toHaveBeenCalledTimes(1);
    expect(a).toEqual([{ label: "a" }]);
    expect(b).toEqual([{ label: "b" }]);
  });
});
