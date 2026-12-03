import {
  AnalysisImagesWorkerClient,
  AnalysisImagesWorkerLike,
} from "./AnalysisImagesWorkerClient";
import { AnalysisImagesModelError } from "./AnalysisImagesErrors";

interface FakeWorker extends AnalysisImagesWorkerLike {
  sent: any[];
  terminated: boolean;
  emit(event: string, ...args: any[]): void;
}

function createFakeWorker(): FakeWorker {
  const listeners: Record<string, ((...args: any[]) => void)[]> = {};
  const worker: any = {
    sent: [],
    terminated: false,
    postMessage(message: unknown) {
      worker.sent.push(message);
    },
    terminate() {
      worker.terminated = true;
      return Promise.resolve(0);
    },
    ref() {},
    unref() {},
    on(event: string, listener: (...args: any[]) => void) {
      (listeners[event] ||= []).push(listener);
    },
    removeAllListeners() {
      for (const key of Object.keys(listeners)) {
        listeners[key] = [];
      }
    },
    emit(event: string, ...args: any[]) {
      (listeners[event] || []).slice().forEach((fn) => fn(...args));
    },
  };
  return worker;
}

// Drain microtasks only (works with fake timers too).
async function flushMicrotasks(): Promise<void> {
  for (let i = 0; i < 10; i++) {
    await Promise.resolve();
  }
}

const CONFIG = {
  model: "Xenova/efficientnet-b0",
  modelPath: "",
  cacheDir: "/tmp/models",
  hfEndpoint: "",
};

describe("AnalysisImagesWorkerClient", () => {
  let client: AnalysisImagesWorkerClient | null = null;

  afterEach(async () => {
    if (client) {
      await client.dispose();
      client = null;
    }
    jest.useRealTimers();
  });

  it("spawns one worker on first use and posts a single request", async () => {
    const worker = createFakeWorker();
    const factory = jest.fn(() => worker);
    client = new AnalysisImagesWorkerClient({ workerFactory: factory });
    client.configure(CONFIG);

    const promise = client.classify("/tmp/a.jpg");
    await flushMicrotasks();

    expect(factory).toHaveBeenCalledTimes(1);
    expect(worker.sent).toHaveLength(1);
    expect(worker.sent[0]).toMatchObject({
      type: "classify",
      imagePath: "/tmp/a.jpg",
    });

    worker.emit("message", {
      type: "result",
      id: worker.sent[0].id,
      labels: [{ label: "dog", score: 0.9 }],
    });

    await expect(promise).resolves.toEqual([{ label: "dog", score: 0.9 }]);
  });

  it("serializes concurrent calls so only one inference is in flight", async () => {
    const worker = createFakeWorker();
    client = new AnalysisImagesWorkerClient({ workerFactory: () => worker });
    client.configure(CONFIG);

    const first = client.classify("/tmp/a.jpg");
    const second = client.classify("/tmp/b.jpg");
    await flushMicrotasks();

    expect(worker.sent).toHaveLength(1);
    expect(worker.sent[0].imagePath).toBe("/tmp/a.jpg");

    worker.emit("message", {
      type: "result",
      id: worker.sent[0].id,
      labels: [{ label: "a", score: 1 }],
    });
    await flushMicrotasks();

    expect(worker.sent).toHaveLength(2);
    expect(worker.sent[1].imagePath).toBe("/tmp/b.jpg");

    worker.emit("message", {
      type: "result",
      id: worker.sent[1].id,
      labels: [{ label: "b", score: 1 }],
    });

    await expect(first).resolves.toEqual([{ label: "a", score: 1 }]);
    await expect(second).resolves.toEqual([{ label: "b", score: 1 }]);
  });

  it("resolves with no labels when the queue is saturated", async () => {
    const worker = createFakeWorker();
    client = new AnalysisImagesWorkerClient({
      workerFactory: () => worker,
      maxPending: 1,
    });
    client.configure(CONFIG);

    const inFlight = client.classify("/tmp/a.jpg");
    const overflowed = await client.classify("/tmp/b.jpg");

    expect(overflowed).toEqual([]);
    await flushMicrotasks();
    expect(worker.sent).toHaveLength(1);

    worker.emit("message", {
      type: "result",
      id: worker.sent[0].id,
      labels: [],
    });
    await inFlight;
  });

  it("rejects with a model error and drops the worker on a model failure", async () => {
    const worker = createFakeWorker();
    client = new AnalysisImagesWorkerClient({ workerFactory: () => worker });
    client.configure(CONFIG);

    const promise = client.classify("/tmp/a.jpg");
    await flushMicrotasks();

    worker.emit("message", {
      type: "error",
      id: worker.sent[0].id,
      message: "model unavailable",
      modelError: true,
    });

    await expect(promise).rejects.toBeInstanceOf(AnalysisImagesModelError);
    expect(worker.terminated).toBe(true);
  });

  it("rejects with a generic error on an inference failure", async () => {
    const worker = createFakeWorker();
    client = new AnalysisImagesWorkerClient({ workerFactory: () => worker });
    client.configure(CONFIG);

    const promise = client.classify("/tmp/a.jpg");
    await flushMicrotasks();

    worker.emit("message", {
      type: "error",
      id: worker.sent[0].id,
      message: "bad image",
      modelError: false,
    });

    const err = await promise.catch((e) => e);
    expect(err).toBeInstanceOf(Error);
    expect(err).not.toBeInstanceOf(AnalysisImagesModelError);
    expect(worker.terminated).toBe(false);
  });

  it("rejects with a model error when the worker cannot be spawned, then respawns", async () => {
    const worker = createFakeWorker();
    const factory = jest
      .fn()
      .mockImplementationOnce(() => {
        throw new Error("spawn failed");
      })
      .mockImplementation(() => worker);
    client = new AnalysisImagesWorkerClient({ workerFactory: factory });
    client.configure(CONFIG);

    await expect(client.classify("/tmp/a.jpg")).rejects.toBeInstanceOf(
      AnalysisImagesModelError,
    );

    const promise = client.classify("/tmp/a.jpg");
    await flushMicrotasks();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(worker.sent).toHaveLength(1);

    worker.emit("message", {
      type: "result",
      id: worker.sent[0].id,
      labels: [],
    });
    await expect(promise).resolves.toEqual([]);
  });

  it("rejects pending work with a model error when the worker crashes", async () => {
    const worker = createFakeWorker();
    client = new AnalysisImagesWorkerClient({ workerFactory: () => worker });
    client.configure(CONFIG);

    const promise = client.classify("/tmp/a.jpg");
    await flushMicrotasks();

    worker.emit("error", new Error("worker crashed"));

    await expect(promise).rejects.toBeInstanceOf(AnalysisImagesModelError);
    expect(worker.terminated).toBe(true);
  });

  it("terminates an idle worker after the idle window and respawns on next use", async () => {
    jest.useFakeTimers();
    let worker = createFakeWorker();
    const factory = jest.fn(() => worker);
    client = new AnalysisImagesWorkerClient({
      workerFactory: factory,
      idleReleaseMs: 1000,
      releaseCheckIntervalMs: 1000,
    });
    client.configure(CONFIG);

    const promise = client.classify("/tmp/a.jpg");
    await flushMicrotasks();
    worker.emit("message", {
      type: "result",
      id: worker.sent[0].id,
      labels: [],
    });
    await promise;
    expect(worker.terminated).toBe(false);

    jest.advanceTimersByTime(1000);
    expect(worker.terminated).toBe(true);

    worker = createFakeWorker();
    const next = client.classify("/tmp/b.jpg");
    await flushMicrotasks();
    expect(factory).toHaveBeenCalledTimes(2);
    expect(worker.sent).toHaveLength(1);

    worker.emit("message", {
      type: "result",
      id: worker.sent[0].id,
      labels: [],
    });
    await next;
  });

  it("does not terminate the worker while a request is in flight", async () => {
    jest.useFakeTimers();
    const worker = createFakeWorker();
    client = new AnalysisImagesWorkerClient({
      workerFactory: () => worker,
      idleReleaseMs: 1000,
      releaseCheckIntervalMs: 1000,
    });
    client.configure(CONFIG);

    const promise = client.classify("/tmp/a.jpg");
    await flushMicrotasks();

    jest.advanceTimersByTime(5000);
    expect(worker.terminated).toBe(false);

    worker.emit("message", {
      type: "result",
      id: worker.sent[0].id,
      labels: [],
    });
    await promise;
  });
});
