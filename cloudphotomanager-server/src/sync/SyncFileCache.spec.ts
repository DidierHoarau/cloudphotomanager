import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { Span } from "@opentelemetry/sdk-trace";
import { StandardLogger, StandardTracer } from "@devopsplaybook.io/otel-utils";
import {
  SqlDbUtilsExecSQL,
  SqlDbUtilsInit,
  SqlDbUtilsQuerySQL,
  SqlDbUtilsSetOTel,
} from "@devopsplaybook.io/common-utils";
import sharp from "sharp";
import { OTelSetTracer, OTelTracer } from "../OTelContext";
import type { Config } from "../Config";
import { ThumbnailNotAvailableError } from "../accounts/oneDrive/OneDriveFileOperations";
import { SystemCommand } from "../SystemCommand";
import { AccountDefinition } from "../model/AccountDefinition";
import { File } from "../model/File";
import { Folder } from "../model/Folder";
import { SyncQueueItemPriority } from "../model/SyncQueueItemPriority";

jest.mock("uuid", () => ({
  v4: () => "uuid-" + Math.random().toString(36).slice(2, 12),
}));

// exifr leaks a FileHandle when parsing the test images, which crashes the
// jest worker at exit; EXIF extraction is not under test here.
jest.mock("exifr", () => ({
  parse: jest.fn().mockResolvedValue(null),
}));

// Avoid loading the heavy transformers.js dependency of AnalysisImages.
jest.mock("../analysis/AnalysisImages", () => ({
  AnalysisImagesGetLabels: jest.fn().mockResolvedValue([]),
  AnalysisImagesInit: jest.fn(),
  AnalysisImagesIsModelError: jest.fn(() => false),
}));

// Resolver functions for the promises that hold queue ops in flight during
// the tests; released in afterAll so no timer/handle survives the run and
// the jest worker can exit cleanly.
const mockPendingHolds: (() => void)[] = [];
function mockHoldPromise(): Promise<void> {
  return new Promise<void>((resolve) => {
    mockPendingHolds.push(resolve);
  });
}

// Folder re-syncs triggered for missing-in-cloud files must not actually run
// (and must not complete), so the queue row stays observable in assertions.
jest.mock("./SyncInventory", () => ({
  SyncInventorySyncFolder: jest.fn(() => mockHoldPromise()),
}));

// The persistent-failure webhook is asserted as a mock: delivery is covered
// end-to-end by SyncNotifications.spec.ts.
jest.mock("./SyncNotifications", () => ({
  SyncNotificationsInit: jest.fn(),
  SyncNotificationsNotifyPersistentFailure: jest.fn(),
}));

type QueueRow = any;

describe("SyncFileCache poison-file retry loop", () => {
  let span: Span;
  let config: Config;
  let dataDir: string;
  let tmpDir: string;
  let rootPath: string;
  const sqlDir = path.resolve(__dirname, "../../sql");

  let syncFileCache: typeof import("./SyncFileCache");
  let syncQueue: typeof import("./SyncQueue");
  let syncFailures: typeof import("./SyncFailures");
  let fileData: typeof import("../files/FileData");
  let folderData: typeof import("../folders/FolderData");
  let accountData: typeof import("../accounts/AccountData");
  let accountFactory: typeof import("../accounts/AccountFactory");

  function queueRows(): QueueRow[] {
    return SqlDbUtilsQuerySQL(span, "SELECT * FROM sync_queue");
  }

  function rowsForFile(fileId: string): QueueRow[] {
    return queueRows().filter((row) => row.fileIds.includes(fileId));
  }

  async function waitUntil(
    description: string,
    check: () => boolean,
    timeoutMs = 20000,
  ): Promise<void> {
    const start = Date.now();
    while (!check()) {
      if (Date.now() - start > timeoutMs) {
        throw new Error(`Timed out waiting for: ${description}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
  }

  async function waitForQueueDrain(
    opId: string,
    functionName: string,
  ): Promise<void> {
    // Queue rows are stored with the function name appended to the base id.
    await waitUntil(`queue op ${opId} processed`, () =>
      queueRows().every((row) => row.id !== `${opId}:${functionName}`),
    );
  }

  async function createAccount(name: string): Promise<AccountDefinition> {
    const accountDefinition = new AccountDefinition();
    accountDefinition.name = name;
    accountDefinition.rootpath = rootPath;
    accountDefinition.info = { type: "localDrive" };
    accountDefinition.infoPrivate = {};
    await accountData.AccountDataAdd(span, accountDefinition);
    return accountDefinition;
  }

  async function createFolder(
    accountId: string,
    folderpath: string,
  ): Promise<Folder> {
    const folder = new Folder(accountId, folderpath);
    folder.idCloud = path.join(rootPath, folderpath.replace(/^\//, ""));
    folder.dateSync = new Date();
    folder.dateUpdated = new Date();
    await fs.ensureDir(folder.idCloud);
    await folderData.FolderDataAdd(span, folder);
    return folder;
  }

  async function createImageFile(
    accountId: string,
    folder: Folder,
    filename: string,
    valid: boolean,
  ): Promise<File> {
    const file = new File(accountId, folder.id, filename);
    file.idCloud = path.join(folder.idCloud, filename);
    file.hash = "test-hash";
    file.dateSync = new Date();
    file.dateUpdated = new Date();
    file.dateMedia = new Date();
    if (valid) {
      await sharp({
        create: {
          width: 8,
          height: 8,
          channels: 3,
          background: { r: 120, g: 80, b: 40 },
        },
      })
        .jpeg()
        .toFile(file.idCloud);
    } else {
      await fs.writeFile(file.idCloud, "this is not a valid image");
    }
    await fileData.FileDataAdd(span, file);
    return file;
  }

  async function createTruncatedImageFile(
    accountId: string,
    folder: Folder,
    filename: string,
  ): Promise<File> {
    const file = new File(accountId, folder.id, filename);
    file.idCloud = path.join(folder.idCloud, filename);
    file.hash = "test-hash";
    file.dateSync = new Date();
    file.dateUpdated = new Date();
    file.dateMedia = new Date();
    const jpeg = await sharp({
      create: {
        width: 600,
        height: 600,
        channels: 3,
        background: { r: 120, g: 80, b: 40 },
      },
    })
      .jpeg()
      .toBuffer();
    // Cut the entropy-coded scan data so libvips reports a premature end.
    await fs.writeFile(
      file.idCloud,
      jpeg.subarray(0, Math.floor(jpeg.length / 2)),
    );
    await fileData.FileDataAdd(span, file);
    return file;
  }

  async function createVideoFile(
    accountId: string,
    folder: Folder,
    filename: string,
  ): Promise<File> {
    const file = new File(accountId, folder.id, filename);
    file.idCloud = path.join(folder.idCloud, filename);
    file.hash = "test-hash";
    file.dateSync = new Date();
    file.dateUpdated = new Date();
    file.dateMedia = new Date();
    await fs.writeFile(file.idCloud, "not a real video");
    await fileData.FileDataAdd(span, file);
    return file;
  }

  function queueFileSyncOp(
    accountId: string,
    file: File,
    functionName: string,
  ): void {
    syncQueue.SyncQueueQueueItem(
      accountId,
      `test-op:${file.id}`,
      { fileId: file.id },
      functionName,
      SyncQueueItemPriority.NORMAL,
      [file.id],
    );
  }

  beforeAll(async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpm-sync-spec-"));
    dataDir = path.join(baseDir, "data");
    tmpDir = path.join(baseDir, "tmp");
    rootPath = path.join(baseDir, "cloud");
    // Set before the dynamic imports below: SyncQueue and SyncFailures read
    // DATA_DIR at module load time.
    process.env.DATA_DIR = dataDir;

    const tracer = new StandardTracer({
      SERVICE_ID: "cloudphotomanager-server-test",
      VERSION: "0.0.0",
    });
    OTelSetTracer(tracer);
    SqlDbUtilsSetOTel(tracer, new StandardLogger());
    span = OTelTracer().startSpan("SyncFileCache.spec");

    await fs.ensureDir(dataDir);
    await fs.ensureDir(tmpDir);
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);

    syncQueue = await import("./SyncQueue");
    syncFailures = await import("./SyncFailures");
    syncFileCache = await import("./SyncFileCache");
    fileData = await import("../files/FileData");
    folderData = await import("../folders/FolderData");
    accountData = await import("../accounts/AccountData");
    accountFactory = await import("../accounts/AccountFactory");

    config = {
      DATA_DIR: dataDir,
      TMP_DIR: tmpDir,
      TOOLS_DIR: path.join(baseDir, "tools"),
      IMAGE_CLASSIFICATION_ENABLED: false,
      VIDEO_PREVIEW_WIDTH: 900,
    } as unknown as Config;

    await syncFailures.SyncFailuresInit(span);
    await syncQueue.SyncQueueInit(span);
    await syncFileCache.SyncFileCacheInit(span, config);
    await fileData.FileDataInit(span, config);
    await folderData.FolderDataInit(span);
  });

  // Release every held queue op so its pending race/pool timers are cleared
  // and no handle keeps the jest worker alive after the suite finishes.
  afterAll(async () => {
    for (const release of mockPendingHolds.splice(0)) {
      release();
    }
    await new Promise((resolve) => setTimeout(resolve, 500));
  });

  it("records a SyncFailure and increments syncFailCount when a sync handler fails", async () => {
    const accountDefinition = await createAccount("acct-fail");
    const folder = await createFolder(accountDefinition.id, "photos-fail");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "remote.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest
      .spyOn(account, "downloadFile")
      .mockRejectedValue(new Error("Download failed"));

    queueFileSyncOp(accountDefinition.id, file, "syncPhotoFromFull");
    await waitForQueueDrain(`test-op:${file.id}`, "syncPhotoFromFull");

    const failure = syncFailures
      .SyncFailuresList()
      .find(
        (f) =>
          f.functionName === "syncPhotoFromFull" &&
          f.fileIds.includes(file.id),
      );
    expect(failure).toBeDefined();
    expect(failure.kind).toBe("error");
    expect(failure.errorMessage).toContain("syncPhotoFromFull Failed");
    expect(failure.errorMessage).toContain("Download failed");
    expect(failure.filePath).toBe("photos-fail/remote.jpg");
    expect(failure.accountName).toBe("acct-fail");
    expect(failure.humanCause).toBeTruthy();
    expect(failure.suggestedAction).toBeTruthy();

    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncFailCount).toBe(1);
    expect(updated.lastSyncError).toContain("syncPhotoFromFull Failed");
    expect(updated.lastSyncAttempt).toBeTruthy();
  });

  it("notifies the persistent-failure webhook exactly once at the retry cap", async () => {
    const syncNotifications = await import("./SyncNotifications");
    const notifyMock =
      syncNotifications.SyncNotificationsNotifyPersistentFailure as jest.Mock;
    notifyMock.mockClear();

    const accountDefinition = await createAccount("acct-webhook");
    const folder = await createFolder(accountDefinition.id, "photos-webhook");
    const file = await createVideoFile(accountDefinition.id, folder, "broken.mov");
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest
      .spyOn(account, "downloadFile")
      .mockRejectedValue(new Error("Error getting Video Width"));

    // Five consecutive failures reach the cap: notify once, on the 5th only.
    for (let i = 1; i <= 5; i++) {
      syncQueue.SyncQueueQueueItem(
        accountDefinition.id,
        `test-op-fail-${i}:${file.id}`,
        { fileId: file.id },
        "syncVideoFromFull",
        SyncQueueItemPriority.NORMAL,
        [file.id],
      );
      await waitForQueueDrain(`test-op-fail-${i}:${file.id}`, "syncVideoFromFull");
    }
    await waitUntil("webhook notified at the cap", () => notifyMock.mock.calls.length >= 1);

    const payload = notifyMock.mock.calls[0][0];
    expect(payload.fileId).toBe(file.id);
    expect(payload.operation).toBe("syncVideoFromFull");
    expect(payload.consecutiveFailures).toBe(5);
    expect(payload.errorMessage).toContain("Error getting Video Width");
    expect(payload.likelyCause).toContain("Video preview");
    expect(payload.suggestedAction).toBeTruthy();

    // A 6th failure is past the cap: no second notification.
    syncQueue.SyncQueueQueueItem(
      accountDefinition.id,
      `test-op-fail-6:${file.id}`,
      { fileId: file.id },
      "syncVideoFromFull",
      SyncQueueItemPriority.NORMAL,
      [file.id],
    );
    await waitForQueueDrain(`test-op-fail-6:${file.id}`, "syncVideoFromFull");
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(notifyMock).toHaveBeenCalledTimes(1);

    // A success resets the streak: a new streak of 5 failures notifies again.
    await fileData.FileDataRecordSyncSuccess(span, file.id);
    for (let i = 7; i <= 11; i++) {
      syncQueue.SyncQueueQueueItem(
        accountDefinition.id,
        `test-op-fail-${i}:${file.id}`,
        { fileId: file.id },
        "syncVideoFromFull",
        SyncQueueItemPriority.NORMAL,
        [file.id],
      );
      await waitForQueueDrain(`test-op-fail-${i}:${file.id}`, "syncVideoFromFull");
    }
    await waitUntil("webhook notified after reset", () => notifyMock.mock.calls.length >= 2);
    expect(notifyMock).toHaveBeenCalledTimes(2);
    expect(notifyMock.mock.calls[1][0].consecutiveFailures).toBe(5);
  }, 30000);

  it("records a failure without filePath when the file row is gone", async () => {
    const accountDefinition = await createAccount("acct-missing-file");
    syncQueue.SyncQueueQueueItem(
      accountDefinition.id,
      "test-op:missing-file",
      { fileId: "no-such-file" },
      "fileDelete",
      SyncQueueItemPriority.NORMAL,
      ["no-such-file"],
    );
    await waitForQueueDrain("test-op:missing-file", "fileDelete");

    const failure = syncFailures
      .SyncFailuresList()
      .find(
        (f) =>
          f.functionName === "fileDelete" &&
          f.fileIds.includes("no-such-file"),
      );
    expect(failure).toBeDefined();
    expect(failure.kind).toBe("error");
    expect(failure.errorMessage).toContain("no-such-file");
    expect(failure.filePath).toBeUndefined();
    expect(failure.accountName).toBe("acct-missing-file");
  });

  it("skips the cache check when the file row disappeared before the check ran", async () => {
    const accountDefinition = await createAccount("acct-check-async-gone");
    const queueBefore = queueRows().length;

    // Routes call this after queueing; the row can be deleted in between.
    await expect(
      syncFileCache.SyncFileCacheCheckAsync(
        accountDefinition.id,
        "no-such-file-for-check-async",
      ),
    ).resolves.toBeUndefined();

    expect(queueRows().length).toBe(queueBefore);
  });

  it("records a failure with the bare filename when the folder row is gone", async () => {
    const accountDefinition = await createAccount("acct-missing-folder");
    const folder = await createFolder(
      accountDefinition.id,
      "photos-missing-folder",
    );
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "orphan.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest.spyOn(account, "deleteFile").mockRejectedValue(
      new Error("Delete failed"),
    );
    SqlDbUtilsExecSQL(span, "DELETE FROM folders WHERE id = ?", [folder.id]);

    syncQueue.SyncQueueQueueItem(
      accountDefinition.id,
      `test-op:${file.id}`,
      { fileId: file.id },
      "fileDelete",
      SyncQueueItemPriority.NORMAL,
      [file.id],
    );
    await waitForQueueDrain(`test-op:${file.id}`, "fileDelete");

    const failure = syncFailures
      .SyncFailuresList()
      .find(
        (f) =>
          f.functionName === "fileDelete" && f.fileIds.includes(file.id),
      );
    expect(failure).toBeDefined();
    expect(failure.errorMessage).toContain("Delete failed");
    expect(failure.filePath).toBe("orphan.jpg");
    expect(failure.accountName).toBe("acct-missing-folder");
  });

  it("resets the failure counter after a successful sync", async () => {
    const accountDefinition = await createAccount("acct-ok");
    const folder = await createFolder(accountDefinition.id, "photos-ok");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "valid.jpg",
      true,
    );
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET syncFailCount = 3, lastSyncError = 'older failure' WHERE id = ?",
      [file.id],
    );

    queueFileSyncOp(accountDefinition.id, file, "syncPhotoFromFull");
    await waitForQueueDrain(`test-op:${file.id}`, "syncPhotoFromFull");

    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncFailCount).toBe(0);
    expect(updated.lastSyncError).toBeNull();
    const cacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      file.id,
    );
    expect(fs.existsSync(path.join(cacheDir, "thumbnail.webp"))).toBe(true);
    expect(fs.existsSync(path.join(cacheDir, "preview.webp"))).toBe(true);
  });

  it("marks a file gone when the cloud download fails with 404 and queues a folder re-sync", async () => {
    const accountDefinition = await createAccount("acct-404");
    const folder = await createFolder(accountDefinition.id, "photos-404");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "missing.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    const notFoundError = new Error(
      "Request failed with status code 404",
    ) as Error & { response?: { status: number } };
    notFoundError.response = { status: 404 };
    jest.spyOn(account, "downloadFile").mockRejectedValue(notFoundError);

    queueFileSyncOp(accountDefinition.id, file, "syncPhotoFromFull");
    await waitForQueueDrain(`test-op:${file.id}`, "syncPhotoFromFull");

    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncGone).toBe(1);
    expect(updated.syncFailCount).toBe(0);
    expect(updated.lastSyncError).toContain("404");

    const failure = syncFailures
      .SyncFailuresList()
      .find(
        (f) =>
          f.functionName === "syncPhotoFromFull" &&
          f.fileIds.includes(file.id),
      );
    expect(failure).toBeDefined();
    expect(failure.errorMessage).toContain("404");
    expect(failure.errorMessage).toContain("marked as gone");

    const folderResyncRows = queueRows().filter(
      (row) => row.functionName === "SyncInventorySyncFolder",
    );
    expect(folderResyncRows).toHaveLength(1);
    expect(JSON.parse(folderResyncRows[0].data).folderId).toBe(folder.id);

    // A gone file must not be re-queued by subsequent cache checks.
    const reloaded = await fileData.FileDataGet(span, file.id);
    await syncFileCache.SyncFileCacheCheckFile(span, account, reloaded);
    expect(rowsForFile(file.id)).toHaveLength(0);
  });

  // New tests below are placed before the mock-held in-flight tests: those
  // hold NORMAL pool slots until afterAll, and queued ops behind them would
  // stall until the holds are released.
  it("completes syncPhotoFromFull on a corrupt image and writes a corrupt marker", async () => {
    const accountDefinition = await createAccount("acct-corrupt");
    const folder = await createFolder(accountDefinition.id, "photos-corrupt");
    const file = await createTruncatedImageFile(
      accountDefinition.id,
      folder,
      "corrupt.jpg",
    );

    queueFileSyncOp(accountDefinition.id, file, "syncPhotoFromFull");
    await waitForQueueDrain(`test-op:${file.id}`, "syncPhotoFromFull");

    const cacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      file.id,
    );
    expect(fs.existsSync(path.join(cacheDir, "corrupt.marker"))).toBe(true);
    expect(fs.existsSync(path.join(cacheDir, "thumbnail.webp"))).toBe(false);
    expect(fs.existsSync(path.join(cacheDir, "preview.webp"))).toBe(false);

    // The op completed normally: no failure recorded, no counter churn, and
    // the EXIF saved by FileDataUpdateInfo is kept.
    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncFailCount).toBe(0);
    expect(updated.lastSyncError).toBeNull();

    const failure = syncFailures
      .SyncFailuresList()
      .find(
        (f) =>
          f.functionName === "syncPhotoFromFull" && f.fileIds.includes(file.id),
      );
    expect(failure).toBeUndefined();
  }, 20000);

  it("skips cache checks for files with a corrupt marker", async () => {
    const accountDefinition = await createAccount("acct-marker");
    const folder = await createFolder(accountDefinition.id, "photos-marker");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "marked.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    const cacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      file.id,
    );
    await fs.ensureDir(cacheDir);
    await fs.writeFile(
      path.join(cacheDir, "corrupt.marker"),
      "VipsJpeg: premature end of JPEG image",
    );

    await syncFileCache.SyncFileCacheCheckFile(span, account, file);

    expect(rowsForFile(file.id)).toHaveLength(0);
  });

  it("checks every file in a folder and queues missing previews before resolving", async () => {
    const accountDefinition = await createAccount("acct-folder-check");
    const folder = await createFolder(accountDefinition.id, "photos-folder-check");
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest.spyOn(account, "getCapabilities").mockReturnValue({
      downloadFileOriginal: true,
      downloadPhotoThumbnail: true,
      downloadPhotoPreview: true,
      downloadVideoThumbnail: true,
      downloadVideoPreview: true,
    });
    let releaseDownloads: () => void = () => undefined;
    const downloadGate = new Promise<void>((resolve) => {
      releaseDownloads = resolve;
    });
    jest.spyOn(account, "downloadFile").mockImplementation(() => downloadGate);
    jest
      .spyOn(account, "downloadThumbnail")
      .mockImplementation(() => downloadGate);

    const missingCacheFile = await createImageFile(
      accountDefinition.id,
      folder,
      "missing-cache.jpg",
      true,
    );
    const emptyCacheFile = await createImageFile(
      accountDefinition.id,
      folder,
      "empty-cache.jpg",
      true,
    );
    const corruptFile = await createImageFile(
      accountDefinition.id,
      folder,
      "corrupt-folder.jpg",
      true,
    );
    const emptyCacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      emptyCacheFile.id,
    );
    await fs.ensureDir(emptyCacheDir);
    const corruptCacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      corruptFile.id,
    );
    await fs.ensureDir(corruptCacheDir);
    await fs.writeFile(
      path.join(corruptCacheDir, "corrupt.marker"),
      "VipsJpeg: premature end of JPEG image",
    );

    try {
      await syncFileCache.SyncFileCacheCheckFolder(span, account, folder);

      const missingCacheRows = rowsForFile(missingCacheFile.id);
      expect(
        missingCacheRows.some((row) => row.functionName === "syncThumbnail"),
      ).toBe(true);
      expect(
        missingCacheRows.some((row) => row.functionName === "syncPhotoFromFull"),
      ).toBe(true);

      const emptyCacheRows = rowsForFile(emptyCacheFile.id);
      expect(
        emptyCacheRows.some((row) => row.functionName === "syncThumbnail"),
      ).toBe(true);
      expect(
        emptyCacheRows.some((row) => row.functionName === "syncPhotoFromFull"),
      ).toBe(true);

      expect(rowsForFile(corruptFile.id)).toHaveLength(0);
    } finally {
      releaseDownloads();
    }

    await waitUntil(
      "folder check queue ops drained",
      () =>
        rowsForFile(missingCacheFile.id).length === 0 &&
        rowsForFile(emptyCacheFile.id).length === 0,
    );
  }, 20000);

  it("clears a gone tombstone after a successful sync", async () => {
    const accountDefinition = await createAccount("acct-gone-ok");
    const folder = await createFolder(accountDefinition.id, "photos-gone-ok");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "alive.jpg",
      true,
    );
    SqlDbUtilsExecSQL(span, "UPDATE files SET syncGone = 1 WHERE id = ?", [
      file.id,
    ]);

    queueFileSyncOp(accountDefinition.id, file, "syncPhotoFromFull");
    await waitForQueueDrain(`test-op:${file.id}`, "syncPhotoFromFull");

    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncGone).toBe(0);
  });

  it("records a SyncFailure when syncThumbnail fails", async () => {
    const accountDefinition = await createAccount("acct-thumb");
    const folder = await createFolder(accountDefinition.id, "photos-thumb");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "thumb.jpg",
      true,
    );

    queueFileSyncOp(accountDefinition.id, file, "syncThumbnail");
    await waitForQueueDrain(`test-op:${file.id}`, "syncThumbnail");

    const failure = syncFailures
      .SyncFailuresList()
      .find(
        (f) => f.functionName === "syncThumbnail" && f.fileIds.includes(file.id),
      );
    expect(failure).toBeDefined();
    expect(failure.kind).toBe("error");

    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncFailCount).toBe(1);

    expect(
      queueRows().some(
        (row) =>
          row.functionName === "SyncInventorySyncFolder" &&
          JSON.parse(row.data).folderId === folder.id,
      ),
    ).toBe(false);
  });

  it("falls back to a full-file download when the cloud thumbnail is unavailable", async () => {
    const accountDefinition = await createAccount("acct-thumb-fallback");
    const folder = await createFolder(
      accountDefinition.id,
      "photos-thumb-fallback",
    );
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "fallback.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest
      .spyOn(account, "downloadThumbnail")
      .mockRejectedValue(new ThumbnailNotAvailableError(file.idCloud, 406));

    queueFileSyncOp(accountDefinition.id, file, "syncThumbnail");
    await waitForQueueDrain(`test-op:${file.id}`, "syncThumbnail");

    const cacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      file.id,
    );
    expect(fs.existsSync(path.join(cacheDir, "thumbnail.webp"))).toBe(true);
    const failure = syncFailures
      .SyncFailuresList()
      .find(
        (f) =>
          f.functionName === "syncThumbnail" && f.fileIds.includes(file.id),
      );
    expect(failure).toBeUndefined();
    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncFailCount).toBe(0);
    expect(updated.lastSyncError).toBeNull();
  }, 20000);

  it("skips a video cleanly when the cloud thumbnail is unavailable", async () => {
    const accountDefinition = await createAccount("acct-video-thumb");
    const folder = await createFolder(
      accountDefinition.id,
      "photos-video-thumb",
    );
    const file = await createVideoFile(accountDefinition.id, folder, "clip.mp4");
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest
      .spyOn(account, "downloadThumbnail")
      .mockRejectedValue(new ThumbnailNotAvailableError(file.idCloud, 406));

    queueFileSyncOp(accountDefinition.id, file, "syncThumbnail");
    await waitForQueueDrain(`test-op:${file.id}`, "syncThumbnail");

    const failure = syncFailures
      .SyncFailuresList()
      .find(
        (f) =>
          f.functionName === "syncThumbnail" && f.fileIds.includes(file.id),
      );
    expect(failure).toBeUndefined();
    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncFailCount).toBe(0);
    const cacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      file.id,
    );
    expect(fs.existsSync(path.join(cacheDir, "thumbnail.webp"))).toBe(false);
  }, 20000);

  it("probes the downloaded bytes and converts HEIC content through the raw tool", async () => {
    const accountDefinition = await createAccount("acct-heic-probe");
    const folder = await createFolder(accountDefinition.id, "photos-heic-probe");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "mvimg.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest
      .spyOn(account, "downloadThumbnail")
      .mockRejectedValue(new ThumbnailNotAvailableError(file.idCloud, 406));
    // HEIC content hidden behind a .jpg extension (Samsung MVIMG pattern).
    const heicBytes = Buffer.alloc(12);
    heicBytes.writeUInt32BE(0x18, 0);
    heicBytes.write("ftypheic", 4, "ascii");
    jest
      .spyOn(account, "downloadFile")
      .mockImplementation(async (_span, _file, destFolder, destName) => {
        await fs.writeFile(path.join(destFolder, destName), heicBytes);
      });
    const executeFileMock = jest
      .spyOn(SystemCommand, "executeFile")
      .mockImplementation(async (_binary, args) => {
        const jpeg = await sharp({
          create: {
            width: 8,
            height: 8,
            channels: 3,
            background: { r: 1, g: 2, b: 3 },
          },
        })
          .jpeg()
          .toBuffer();
        await fs.writeFile(args[1], jpeg);
        return "";
      });

    try {
      await syncFileCache.syncThumbnail(account, file);

      expect(executeFileMock).toHaveBeenCalledTimes(1);
      expect(executeFileMock.mock.calls[0][0]).toContain(
        "tools-image-convert-raw.sh",
      );
      const cacheDir = await fileData.FileDataGetFileCacheDir(
        span,
        accountDefinition.id,
        file.id,
      );
      expect(fs.existsSync(path.join(cacheDir, "thumbnail.webp"))).toBe(true);
    } finally {
      executeFileMock.mockRestore();
    }
  }, 20000);

  it("does not run the raw conversion for JPEG content behind a non-HEIC name", async () => {
    const accountDefinition = await createAccount("acct-jpeg-probe");
    const folder = await createFolder(accountDefinition.id, "photos-jpeg-probe");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "plain.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest
      .spyOn(account, "downloadThumbnail")
      .mockRejectedValue(new ThumbnailNotAvailableError(file.idCloud, 406));
    jest
      .spyOn(account, "downloadFile")
      .mockImplementation(async (_span, sourceFile, destFolder, destName) => {
        await fs.copy(sourceFile.idCloud, path.join(destFolder, destName));
      });
    const executeFileMock = jest
      .spyOn(SystemCommand, "executeFile")
      .mockResolvedValue("");

    try {
      await syncFileCache.syncThumbnail(account, file);

      expect(executeFileMock).not.toHaveBeenCalled();
      const cacheDir = await fileData.FileDataGetFileCacheDir(
        span,
        accountDefinition.id,
        file.id,
      );
      expect(fs.existsSync(path.join(cacheDir, "thumbnail.webp"))).toBe(true);
    } finally {
      executeFileMock.mockRestore();
    }
  }, 20000);

  it("forwards the provided AbortSignal to downloadFile and downloadThumbnail", async () => {
    const accountDefinition = await createAccount("acct-forward-signal");
    const folder = await createFolder(
      accountDefinition.id,
      "photos-forward-signal",
    );
    const photoFile = await createImageFile(
      accountDefinition.id,
      folder,
      "signal-photo.jpg",
      true,
    );
    const thumbnailFile = await createImageFile(
      accountDefinition.id,
      folder,
      "signal-thumb.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    const controller = new AbortController();

    const downloadFileSpy = jest
      .spyOn(account, "downloadFile")
      .mockRejectedValue(new Error("stop photo download"));
    await expect(
      syncFileCache.syncPhotoFromFull(account, photoFile, controller.signal),
    ).rejects.toThrow("syncPhotoFromFull Failed");
    expect(downloadFileSpy).toHaveBeenCalledTimes(1);
    expect(downloadFileSpy.mock.calls[0][4]).toBe(controller.signal);

    const downloadThumbnailSpy = jest
      .spyOn(account, "downloadThumbnail")
      .mockRejectedValue(new Error("stop thumbnail download"));
    await expect(
      syncFileCache.syncThumbnail(
        account,
        thumbnailFile,
        controller.signal,
      ),
    ).rejects.toThrow("syncThumbnail Failed");
    expect(downloadThumbnailSpy).toHaveBeenCalledTimes(1);
    expect(downloadThumbnailSpy.mock.calls[0][4]).toBe(controller.signal);
  }, 20000);

  // Shell-injection regression tests: a hostile filename must reach the
  // tools scripts as literal argv, never through a shell. The payload lives
  // in the last dot segment because that is what feeds the tmp file name;
  // ${IFS} keeps it a valid single filename while still expanding to a space
  // under sh.
  it("passes a hostile video filename to the tools script as literal argv", async () => {
    const accountDefinition = await createAccount("acct-hostile-video");
    const folder = await createFolder(
      accountDefinition.id,
      "photos-hostile-video",
    );
    const hostileName = "clip.mp4$(touch${IFS}cpm-sentinel-video)";
    const file = await createVideoFile(
      accountDefinition.id,
      folder,
      hostileName,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    const capturePath = path.join(tmpDir, "hostile-video-argv.txt");
    await fs.ensureDir(config.TOOLS_DIR);
    await fs.writeFile(
      path.join(config.TOOLS_DIR, "tools-video-process.sh"),
      `#!/bin/sh\nprintf '%s\\n' "$@" >> "${capturePath}"\nprintf 'fake-video' > "$2"\n`,
    );
    await fs.chmod(
      path.join(config.TOOLS_DIR, "tools-video-process.sh"),
      0o755,
    );
    const sentinelPath = path.resolve("cpm-sentinel-video");

    await syncFileCache.syncVideoFromFull(account, file);

    // The script received one literal argument per line: the dollar sign and
    // parentheses of the tmp file name were not expanded by any shell.
    const argv = (await fs.readFile(capturePath, "utf8"))
      .split("\n")
      .filter((line) => line.length > 0);
    const tmpArg = argv[0];
    expect(tmpArg).toContain(`${config.TMP_DIR}/cache/${accountDefinition.id}/`);
    expect(tmpArg).toMatch(/\/tmp\.mp4\$\(touch\$\{IFS\}cpm-sentinel-video\)$/);
    expect(argv).toEqual([tmpArg, `${tmpArg}.mp4`, "900"]);

    const sentinelExists = fs.existsSync(sentinelPath);
    if (sentinelExists) {
      await fs.remove(sentinelPath);
    }
    expect(sentinelExists).toBe(false);

    const cacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      file.id,
    );
    expect(fs.existsSync(path.join(cacheDir, "preview.mp4"))).toBe(true);
  }, 20000);

  it("generates a thumbnail for a metacharacter filename without invoking a shell", async () => {
    const accountDefinition = await createAccount("acct-hostile-thumb");
    const folder = await createFolder(
      accountDefinition.id,
      "photos-hostile-thumb",
    );
    const hostileName = "sunset.jpg$(touch${IFS}cpm-sentinel-thumb)";
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      hostileName,
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest
      .spyOn(account, "downloadThumbnail")
      .mockImplementation(
        async (
          _span,
          _file,
          destinationFolderpath: string,
          destinationFilename: string,
        ) => {
          const jpeg = await sharp({
            create: {
              width: 8,
              height: 8,
              channels: 3,
              background: { r: 10, g: 200, b: 30 },
            },
          })
            .jpeg()
            .toBuffer();
          await fs.writeFile(
            path.join(destinationFolderpath, destinationFilename),
            jpeg,
          );
        },
      );
    const sentinelPath = path.resolve("cpm-sentinel-thumb");

    await syncFileCache.syncThumbnail(account, file);

    const cacheDir = await fileData.FileDataGetFileCacheDir(
      span,
      accountDefinition.id,
      file.id,
    );
    expect(fs.existsSync(path.join(cacheDir, "thumbnail.webp"))).toBe(true);
    const sentinelExists = fs.existsSync(sentinelPath);
    if (sentinelExists) {
      await fs.remove(sentinelPath);
    }
    expect(sentinelExists).toBe(false);
  }, 20000);

  // D5 span-leak audit: every span started by the fixed helpers must be
  // ended when the helper returns, including early-return paths.
  it("ends every span it starts across the fixed sync/queue/folder helpers", async () => {
    const accountDefinition = await createAccount("acct-span-audit");
    const folder = await createFolder(
      accountDefinition.id,
      "photos-span-audit",
    );

    const tracer = OTelTracer() as unknown as {
      startSpan: (...args: any[]) => Span;
    };
    const originalStartSpan = tracer.startSpan.bind(tracer);
    const trackedSpans: Span[] = [];
    tracer.startSpan = (...args: any[]) => {
      const createdSpan = originalStartSpan(...args);
      trackedSpans.push(createdSpan);
      return createdSpan;
    };

    try {
      await folderData.FolderDataGet(span, folder.id);
      await folderData.FolderDataGet(span, "no-such-folder");
      await folderData.FolderDataGetParent(span, folder.id);
      syncQueue.SyncQueueGetCounts();
      syncQueue.SyncQueueGetBatchWaitingCount();
      syncQueue.SyncQueueGetQueue();
      syncQueue.SyncQueueRemoveItem("no-such-queue-item");
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    } finally {
      delete (tracer as unknown as { startSpan?: unknown }).startSpan;
    }

    expect(trackedSpans.length).toBeGreaterThan(0);
    const openSpans = trackedSpans.filter(
      (tracked) => !(tracked as unknown as { ended: boolean }).ended,
    );
    expect(openSpans).toEqual([]);
  });

  it("skips auto re-queueing for files past the retry cap", async () => {
    const accountDefinition = await createAccount("acct-cap");
    const folder = await createFolder(accountDefinition.id, "photos-cap");
    const cappedFile = await createImageFile(
      accountDefinition.id,
      folder,
      "capped.jpg",
      true,
    );
    SqlDbUtilsExecSQL(span, "UPDATE files SET syncFailCount = 5 WHERE id = ?", [
      cappedFile.id,
    ]);
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    const file = await fileData.FileDataGet(span, cappedFile.id);
    expect(file.syncFailCount).toBe(5);

    await syncFileCache.SyncFileCacheCheckFile(span, account, file);

    expect(rowsForFile(cappedFile.id)).toHaveLength(0);
  });

  it("still queues work for files below the retry cap", async () => {
    const accountDefinition = await createAccount("acct-below");
    const folder = await createFolder(accountDefinition.id, "photos-below");
    const pendingFile = await createImageFile(
      accountDefinition.id,
      folder,
      "pending.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    // Hold the download in flight so the queue op stays ACTIVE; released in
    // afterAll so the pending op timers clear and the jest worker can exit.
    jest.spyOn(account, "downloadFile").mockImplementation(mockHoldPromise);

    await syncFileCache.SyncFileCacheCheckFile(span, account, pendingFile);

    // Let the queue dispatch and handler start before the test ends, so no
    // log output lands after the test has finished.
    await waitUntil("pending op dispatched", () =>
      rowsForFile(pendingFile.id).some((row) => row.status === "ACTIVE"),
    );
    await new Promise((resolve) => setTimeout(resolve, 250));

    const rows = rowsForFile(pendingFile.id);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((row) => row.functionName === "syncPhotoFromFull")).toBe(
      true,
    );
  });

  it("queues syncPhotoFromFull even when another op for the same file is in flight", async () => {
    const accountDefinition = await createAccount("acct-dedup");
    const folder = await createFolder(accountDefinition.id, "photos-dedup");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "dedup.jpg",
      true,
    );
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    // Hold the thumbnail op in flight so its queue row stays observable;
    // released in afterAll like the other held ops.
    jest.spyOn(account, "downloadThumbnail").mockImplementation(mockHoldPromise);

    syncQueue.SyncQueueQueueItem(
      accountDefinition.id,
      file.id,
      { fileId: file.id },
      "syncThumbnail",
      SyncQueueItemPriority.NORMAL,
      [file.id],
    );
    await waitUntil("thumbnail op dispatched", () =>
      rowsForFile(file.id).some((row) => row.status === "ACTIVE"),
    );

    // A different operation on the same file must not be blocked by the
    // in-flight one.
    await syncFileCache.SyncFileCacheCheckFile(span, account, file);

    const rows = rowsForFile(file.id);
    expect(rows.some((row) => row.functionName === "syncThumbnail")).toBe(true);
    expect(rows.some((row) => row.functionName === "syncPhotoFromFull")).toBe(
      true,
    );
  });

  it("daily check skips capped files but queues others", async () => {
    const accountDefinition = await createAccount("acct-daily");
    const folder = await createFolder(accountDefinition.id, "photos-daily");
    const cappedFile = await createImageFile(
      accountDefinition.id,
      folder,
      "daily-capped.jpg",
      true,
    );
    const pendingFile = await createImageFile(
      accountDefinition.id,
      folder,
      "daily-pending.jpg",
      true,
    );
    SqlDbUtilsExecSQL(span, "UPDATE files SET syncFailCount = 5 WHERE id = ?", [
      cappedFile.id,
    ]);
    const account =
      await accountFactory.AccountFactoryGetAccountImplementation(
        accountDefinition.id,
      );
    jest.spyOn(account, "downloadFile").mockImplementation(mockHoldPromise);

    await syncFileCache.SyncFileCacheCheckAndQueueMissingThumbnailsAndPreviews(
      span,
      accountDefinition.id,
    );

    // Let the queue dispatch and handler start before the test ends, so no
    // log output lands after the test has finished.
    await waitUntil("daily pending op dispatched", () =>
      rowsForFile(pendingFile.id).some((row) => row.status === "ACTIVE"),
    );
    await new Promise((resolve) => setTimeout(resolve, 250));

    expect(rowsForFile(cappedFile.id)).toHaveLength(0);
    const rowsForPending = rowsForFile(pendingFile.id);
    expect(rowsForPending.length).toBeGreaterThan(0);
  });

  it("keeps the file healthy and searchable when keyword classification fails", async () => {
    const enrichmentRuntime = await import("./EnrichmentRuntime");
    const analysisImages = await import("../analysis/AnalysisImages");
    enrichmentRuntime.EnrichmentRuntimeInit({
      ...config,
      IMAGE_CLASSIFICATION_ENABLED: true,
    } as unknown as Config);
    (config as any).IMAGE_CLASSIFICATION_ENABLED = true;
    (analysisImages.AnalysisImagesGetLabels as jest.Mock).mockRejectedValueOnce(
      new Error("Unauthorized access to file"),
    );

    const accountDefinition = await createAccount("acct-enrich-fail");
    const folder = await createFolder(accountDefinition.id, "photos-enrich-fail");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "Sunset.Beach.JPG",
      true,
    );

    // INTERACTIVE pool: NORMAL/BATCH slots may still be held by the earlier
    // poison-file tests until afterAll releases them.
    syncQueue.SyncQueueQueueItem(
      accountDefinition.id,
      `test-op-enrich:${file.id}`,
      { fileId: file.id },
      "syncPhotoKeyWords",
      SyncQueueItemPriority.INTERACTIVE,
      [file.id],
    );
    await waitForQueueDrain(`test-op-enrich:${file.id}`, "syncPhotoKeyWords");

    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.syncFailCount).toBe(0);
    expect(updated.lastSyncError).toBeNull();
    expect(updated.keywords).toBe("sunset.beach.jpg");
    expect(updated.enrichmentStatus).toBe("failed");
    expect(updated.lastEnrichmentError).toContain(
      "Unauthorized access to file",
    );
    expect(updated.enrichmentFailCount).toBe(1);

    // Enrichment failures never reach the sync-failure list or webhook path.
    expect(
      syncFailures
        .SyncFailuresList()
        .find(
          (failure) =>
            failure.functionName === "syncPhotoKeyWords" &&
            failure.fileIds.includes(file.id),
        ),
    ).toBeUndefined();
  }, 30000);

  it("adds labels and records an ok enrichment status on success", async () => {
    const enrichmentRuntime = await import("./EnrichmentRuntime");
    const analysisImages = await import("../analysis/AnalysisImages");
    enrichmentRuntime.EnrichmentRuntimeInit({
      ...config,
      IMAGE_CLASSIFICATION_ENABLED: true,
    } as unknown as Config);
    (config as any).IMAGE_CLASSIFICATION_ENABLED = true;
    (
      analysisImages.AnalysisImagesGetLabels as jest.Mock
    ).mockResolvedValueOnce([
      { label: "golden retriever", score: 0.91 },
      { label: "dog", score: 0.75 },
    ]);

    const accountDefinition = await createAccount("acct-enrich-ok");
    const folder = await createFolder(accountDefinition.id, "photos-enrich-ok");
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "Dog.png",
      true,
    );

    // INTERACTIVE pool: NORMAL/BATCH slots may still be held by the earlier
    // poison-file tests until afterAll releases them.
    syncQueue.SyncQueueQueueItem(
      accountDefinition.id,
      `test-op-enrich:${file.id}`,
      { fileId: file.id },
      "syncPhotoKeyWords",
      SyncQueueItemPriority.INTERACTIVE,
      [file.id],
    );
    await waitForQueueDrain(`test-op-enrich:${file.id}`, "syncPhotoKeyWords");

    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.enrichmentStatus).toBe("ok");
    expect(updated.lastEnrichmentError).toBeNull();
    expect(updated.keywords).toContain("dog.png");
    expect(updated.keywords).toContain("golden retriever");
    expect(updated.syncFailCount).toBe(0);
    expect(updated.lastSyncError).toBeNull();
  }, 30000);

  it("keeps filename keywords and marks enrichment disabled when classification is off", async () => {
    const enrichmentRuntime = await import("./EnrichmentRuntime");
    enrichmentRuntime.EnrichmentRuntimeInit({
      ...config,
      IMAGE_CLASSIFICATION_ENABLED: false,
    } as unknown as Config);
    (config as any).IMAGE_CLASSIFICATION_ENABLED = false;

    const accountDefinition = await createAccount("acct-enrich-disabled");
    const folder = await createFolder(
      accountDefinition.id,
      "photos-enrich-disabled",
    );
    const file = await createImageFile(
      accountDefinition.id,
      folder,
      "Lake.jpeg",
      true,
    );

    // INTERACTIVE pool: NORMAL/BATCH slots may still be held by the earlier
    // poison-file tests until afterAll releases them.
    syncQueue.SyncQueueQueueItem(
      accountDefinition.id,
      `test-op-enrich:${file.id}`,
      { fileId: file.id },
      "syncPhotoKeyWords",
      SyncQueueItemPriority.INTERACTIVE,
      [file.id],
    );
    await waitForQueueDrain(`test-op-enrich:${file.id}`, "syncPhotoKeyWords");

    const updated = await fileData.FileDataGet(span, file.id);
    expect(updated.enrichmentStatus).toBe("disabled");
    expect(updated.keywords).toBe("lake.jpeg");
    expect(updated.syncFailCount).toBe(0);
  }, 30000);
});
