// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createPinia, setActivePinia } from "pinia";
import axios from "axios";

import { EventBus, EventTypes } from "../services/EventBus";
import { SyncStore } from "../stores/SyncStore";

// Minimal WebSocket stand-in: the store only assigns handlers and reads
// `new WebSocket(url)`, so a plain object that records instances is enough.
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];
  url: string;
  onopen: ((event: any) => void) | null = null;
  onmessage: ((event: any) => void) | null = null;
  onerror: ((event: any) => void) | null = null;
  onclose: ((event: any) => void) | null = null;
  closed = false;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  close() {
    this.closed = true;
  }
}

function emitOpen(ws: FakeWebSocket) {
  ws.onopen?.({});
}
function emitMessage(ws: FakeWebSocket, msg: any) {
  ws.onmessage?.({ data: JSON.stringify(msg) });
}
function emitClose(ws: FakeWebSocket, code: number) {
  ws.onclose?.({ code });
}

describe("SyncStore pending ids", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-01-01T00:00:00Z"));
    FakeWebSocket.instances = [];
    (globalThis as any).WebSocket = FakeWebSocket;
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    delete (globalThis as any).WebSocket;
  });

  it("dedupes pending ids and stamps each with its timestamp", () => {
    const store = SyncStore();
    store.markFilesAsPending(["a", "a", "b"]);

    expect(store.pendingFileIds).toEqual(["a", "b"]);
    expect(store._pendingAt.a).toBe(Date.now());
    expect(store._pendingAt.b).toBe(Date.now());
    expect(store.isFileProcessing("a")).toBe(true);
    expect(store.isFileProcessing("b")).toBe(true);
  });

  it("expires pending ids once the sweep passes the TTL", () => {
    const store = SyncStore();
    store.markFilesAsPending(["a"]);
    expect(store.pendingFileIds).toEqual(["a"]);

    vi.advanceTimersByTime(65_000);

    expect(store.pendingFileIds).toEqual([]);
    expect(store._pendingAt.a).toBeUndefined();
    expect(store.isFileProcessing("a")).toBe(false);
  });

  it("removes completed ids and their timestamps on operation_complete", async () => {
    const store = SyncStore();
    await store.monitor();
    const ws = FakeWebSocket.instances[0];
    store.markFilesAsPending(["a", "b"]);

    emitMessage(ws, {
      type: "operation_complete",
      operationName: "fileDelete",
      fileIds: ["a"],
      priority: 0,
    });

    expect(store.pendingFileIds).toEqual(["b"]);
    expect(store._pendingAt.a).toBeUndefined();
    expect(store._pendingAt.b).toBe(Date.now());
  });

  it("clearFilesAsPending drops a failed operation's ids", () => {
    const store = SyncStore();
    store.markFilesAsPending(["a", "b"]);

    store.clearFilesAsPending(["a"]);

    expect(store.pendingFileIds).toEqual(["b"]);
    expect(store._pendingAt.a).toBeUndefined();
    expect(store._pendingAt.b).toBe(Date.now());
  });

  it("clears pending ids when the socket reopens after a reconnect", async () => {
    const store = SyncStore();
    await store.monitor();
    const first = FakeWebSocket.instances[0];
    store.markFilesAsPending(["a"]);

    emitClose(first, 1006);
    await vi.advanceTimersByTimeAsync(1000);

    const second = FakeWebSocket.instances[1];
    expect(second).toBeTruthy();
    emitOpen(second);

    expect(store.wsConnected).toBe(true);
    expect(store.pendingFileIds).toEqual([]);
    expect(store._pendingAt).toEqual({});
  });

  it("stops reconnecting when the server closes with code 1008", async () => {
    const store = SyncStore();
    await store.monitor();
    const ws = FakeWebSocket.instances[0];

    emitClose(ws, 1008);

    expect(store.monitoring).toBe(false);
    expect(store.wsConnected).toBe(false);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(FakeWebSocket.instances.length).toBe(1);
  });

  it("disconnect cancels a scheduled reconnect and clears pending ids", async () => {
    const store = SyncStore();
    await store.monitor();
    const ws = FakeWebSocket.instances[0];
    store.markFilesAsPending(["a"]);

    emitClose(ws, 1006);
    store.disconnect();
    await vi.advanceTimersByTimeAsync(120_000);

    expect(FakeWebSocket.instances.length).toBe(1);
    expect(store.monitoring).toBe(false);
    expect(store.wsConnected).toBe(false);
    expect(store.pendingFileIds).toEqual([]);
  });
});

describe("SyncStore fetchFailures", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reports failures by default", async () => {
    const emitSpy = vi.spyOn(EventBus, "emit");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(axios, "get").mockRejectedValue(new Error("network down"));

    await SyncStore().fetchFailures();

    expect(emitSpy).toHaveBeenCalledWith(
      EventTypes.ALERT_MESSAGE,
      expect.objectContaining({ type: "error", text: "network down" }),
    );
    logSpy.mockRestore();
  });

  it("stays silent for background polls", async () => {
    const emitSpy = vi.spyOn(EventBus, "emit");
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    vi.spyOn(axios, "get").mockRejectedValue(new Error("network down"));

    await SyncStore().fetchFailures({ background: true });

    expect(emitSpy).not.toHaveBeenCalledWith(
      EventTypes.ALERT_MESSAGE,
      expect.anything(),
    );
    logSpy.mockRestore();
  });

  it("stores failure items and count on success", async () => {
    vi.spyOn(axios, "get").mockResolvedValue({
      data: { items: [{ id: "f1" }], count: 4 },
    });

    const store = SyncStore();
    await store.fetchFailures({ background: true });

    expect(store.failures).toEqual([{ id: "f1" }]);
    expect(store.failuresCount).toBe(4);
  });
});
