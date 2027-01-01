// @vitest-environment jsdom
import { createPinia, setActivePinia } from "pinia";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  post: vi.fn(),
}));

vi.mock("axios", () => ({
  default: { post: mocks.post },
}));

vi.mock("../services/AuthService", () => ({
  AuthService: { getAuthHeader: vi.fn(async () => ({ Authorization: "x" })) },
}));

import { EventBus, EventTypes } from "../services/EventBus";
import { FileDeleteStore } from "../stores/FileDeleteStore";
import { SyncStore } from "../stores/SyncStore";

describe("FileDeleteStore", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.post.mockReset();
  });

  it("builds the confirmation message for one or many files", () => {
    const store = FileDeleteStore();

    store.requestDelete("a1", [{ id: "1", filename: "cat.jpg" }]);
    expect(store.confirmMessage).toBe(
      "Move the file to Trash? (Restorable for 30 days)\nFile: cat.jpg",
    );

    store.requestDelete("a1", [
      { id: "1", filename: "cat.jpg" },
      { id: "2", filename: "dog.jpg" },
    ]);
    expect(store.confirmMessage).toBe(
      "Move the 2 selected files to Trash? (Restorable for 30 days)",
    );

    store.cancelDelete();
    expect(store.confirmMessage).toBe("");
  });

  it("ignores invalid delete requests", async () => {
    const store = FileDeleteStore();
    store.requestDelete("", [{ id: "1" }]);
    expect(store.pending).toBeNull();
    store.requestDelete("a1", []);
    expect(store.pending).toBeNull();
    await expect(
      store.deleteFiles({ accountId: "", fileIds: ["1"], serverUrl: "/api" }),
    ).resolves.toBe(false);
    await expect(
      store.deleteFiles({ accountId: "a1", fileIds: [], serverUrl: "/api" }),
    ).resolves.toBe(false);
    expect(mocks.post).not.toHaveBeenCalled();
  });

  it("posts a batch delete, marks sync state, and emits an alert", async () => {
    const store = FileDeleteStore();
    const sync = SyncStore();
    const emitSpy = vi.spyOn(EventBus, "emit");
    mocks.post.mockResolvedValue({ data: {} });

    store.requestDelete("a1", [
      { id: "1", filename: "cat.jpg" },
      { id: "2", filename: "dog.jpg" },
    ]);
    const result = await store.confirmPending({ serverUrl: "/api" });

    expect(result).toBe(true);
    expect(store.pending).toBeNull();
    expect(mocks.post).toHaveBeenCalledWith(
      "/api/accounts/a1/files/batch/operations/fileDelete",
      { fileIdList: ["1", "2"] },
      { Authorization: "x" },
    );
    expect(sync.pendingFileIds).toEqual(["1", "2"]);
    expect(sync.countTotal).toBe(1);
    expect(emitSpy).toHaveBeenCalledWith(EventTypes.ALERT_MESSAGE, {
      text: "Moved to Trash",
    });
    sync.clearFilesAsPending(["1", "2"]);
    emitSpy.mockRestore();
  });

  it("clears pending ids and reports errors when the request fails", async () => {
    const store = FileDeleteStore();
    const sync = SyncStore();
    const emitSpy = vi.spyOn(EventBus, "emit");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const error = new Error("boom");
    mocks.post.mockRejectedValue(error);

    const result = await store.deleteFiles({
      accountId: "a1",
      fileIds: ["1"],
      serverUrl: "/api",
    });

    expect(result).toBe(false);
    expect(sync.pendingFileIds).toEqual([]);
    expect(emitSpy).toHaveBeenCalledWith(
      EventTypes.ALERT_MESSAGE,
      expect.objectContaining({ type: "error", text: "boom" }),
    );
    logSpy.mockRestore();
    emitSpy.mockRestore();
  });

  it("returns false when there is no pending delete", async () => {
    const store = FileDeleteStore();
    await expect(store.confirmPending({ serverUrl: "/api" })).resolves.toBe(
      false,
    );
    expect(mocks.post).not.toHaveBeenCalled();
  });
});
