import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getCached: vi.fn(),
  request: vi.fn(),
  invalidate: vi.fn(),
}));

vi.mock("../services/DuplicateCountService", () => ({
  DuplicateCountService: mocks,
}));

import { DuplicateCountsStore } from "../stores/DuplicateCountsStore";

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("DuplicateCountsStore", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.getCached.mockReset();
    mocks.request.mockReset();
    mocks.invalidate.mockReset();
  });

  it("merges cached duplicate counts and only requests missing ids", async () => {
    const store = DuplicateCountsStore();
    mocks.getCached.mockImplementation((accountId: string, id: string) => {
      if (id === "cached") return 4;
      if (id === "single") return 1;
      return undefined;
    });
    mocks.request.mockResolvedValue({ missing: 2 });

    await store.scheduleLoad({
      accountId: "a1",
      folderId: "f1",
      files: [
        { id: "cached" },
        { id: "single" },
        { id: "missing" },
        { id: "" },
        null,
      ],
    });

    expect(mocks.request).toHaveBeenCalledWith("a1", ["missing"]);
    expect(store.counts).toEqual({ cached: 4, missing: 2 });
  });

  it("skips network calls when there are no files or all are cached", async () => {
    const store = DuplicateCountsStore();
    await store.scheduleLoad({ accountId: "", folderId: "f", files: [{}] });
    await store.scheduleLoad({ accountId: "a", folderId: "f", files: [] });
    expect(mocks.request).not.toHaveBeenCalled();

    mocks.getCached.mockReturnValue(1);
    await store.scheduleLoad({
      accountId: "a",
      folderId: "f",
      files: [{ id: "x" }],
    });
    expect(mocks.request).not.toHaveBeenCalled();
  });

  it("resets when context changes and ignores stale responses", async () => {
    const store = DuplicateCountsStore();
    mocks.getCached.mockReturnValue(undefined);
    const pending = deferred<Record<string, number>>();
    mocks.request.mockReturnValue(pending.promise);

    const load = store.scheduleLoad({
      accountId: "a1",
      folderId: "f1",
      files: [{ id: "x" }],
    });
    store.resetFor("a2", "f2");
    pending.resolve({ x: 3 });
    await load;

    expect(store.counts).toEqual({});
    expect(store.accountId).toBe("a2");
    expect(store.folderId).toBe("f2");
  });

  it("ignores a response when the store moved to another folder", async () => {
    const store = DuplicateCountsStore();
    mocks.getCached.mockReturnValue(undefined);
    const first = deferred<Record<string, number>>();
    mocks.request.mockReturnValueOnce(first.promise);

    const load = store.scheduleLoad({
      accountId: "a1",
      folderId: "f1",
      files: [{ id: "x" }],
    });
    // Switching context without an explicit reset should still reset before load.
    mocks.request.mockResolvedValueOnce({ y: 2 });
    await store.scheduleLoad({
      accountId: "a2",
      folderId: "f2",
      files: [{ id: "y" }],
    });
    first.resolve({ x: 5 });
    await load;

    expect(store.accountId).toBe("a2");
    expect(store.counts).toEqual({ y: 2 });
  });

  it("refresh invalidates, replaces fetched counts, and drops missing ids", async () => {
    const store = DuplicateCountsStore();
    store.accountId = "a1";
    store.folderId = "f1";
    store.counts = { old: 2, keep: 3 };
    mocks.request.mockResolvedValue({ keep: 4, added: 2 });

    await store.refresh({
      accountId: "a1",
      folderId: "f1",
      fileIds: ["old", "keep", "added"],
    });

    expect(mocks.invalidate).toHaveBeenCalledWith("a1", [
      "old",
      "keep",
      "added",
    ]);
    expect(store.counts).toEqual({ keep: 4, added: 2 });
  });

  it("refresh ignores other contexts and empty input; removeFiles deletes ids", async () => {
    const store = DuplicateCountsStore();
    store.accountId = "a1";
    store.folderId = "f1";
    store.counts = { a: 2, b: 3 };

    await store.refresh({ accountId: "other", folderId: "f1", fileIds: ["a"] });
    await store.refresh({ accountId: "a1", folderId: "other", fileIds: ["a"] });
    await store.refresh({ accountId: "a1", folderId: "f1", fileIds: [] });
    expect(mocks.request).not.toHaveBeenCalled();

    store.removeFiles(["a"]);
    expect(store.counts).toEqual({ b: 3 });
    store.removeFiles(new Set(["b"]));
    expect(store.counts).toEqual({});
    store.removeFiles(["missing"]);
    expect(store.counts).toEqual({});
  });

  it("refresh ignores stale responses after a reset", async () => {
    const store = DuplicateCountsStore();
    store.accountId = "a1";
    store.folderId = "f1";
    const pending = deferred<Record<string, number>>();
    mocks.request.mockReturnValue(pending.promise);

    const refresh = store.refresh({
      accountId: "a1",
      folderId: "f1",
      fileIds: ["a"],
    });
    store.resetFor("a1", "f1");
    pending.resolve({ a: 5 });
    await refresh;

    expect(store.counts).toEqual({});
  });
});
