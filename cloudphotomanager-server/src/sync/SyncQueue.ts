import * as fs from "fs-extra";
import * as path from "path";
import { Account } from "../model/Account";
import { SyncQueueItem } from "../model/SyncQueueItem";
import { SyncQueueItemStatus } from "../model/SyncQueueItemStatus";
import { SyncQueueItemPriority } from "../model/SyncQueueItemPriority";
import { PromisePool } from "../utils-std-ts/PromisePool";
import { OTelLogger, OTelTracer } from "../OTelContext";
import { Span } from "@opentelemetry/sdk-trace";
import { AccountFactoryGetAccountImplementation } from "../accounts/AccountFactory";
import {
  FolderDataAdd,
  FolderDataGet,
  FolderDataGetByPath,
  FolderDataGetParent,
} from "../folders/FolderData";
import { SyncInventorySyncFolder } from "./SyncInventory";
import {
  syncVideoFromFull,
  syncPhotoFromFull,
  syncPhotoKeyWords,
  syncThumbnail,
  syncThumbnailFromVideoPreview,
  SyncFileCacheCheckFile,
  SyncFileCacheMoveFileCacheDir,
  SyncFileCacheRemoveFile,
} from "./SyncFileCache";
import { SYNC_FAIL_MAX_AUTO_RETRY } from "./SyncRetryCap";
import { SyncNotificationsNotifyPersistentFailure } from "./SyncNotifications";
import { SyncErrorDescribeHumanCause } from "./SyncErrorCatalog";
import { FileDataGet, FileDataReKey, FileDataUpdateKeywords, FileDataRecordSyncFailure, FileDataRecordSyncSuccess, FileDataMarkSyncGone } from "../files/FileData";
import { AccountDataGet } from "../accounts/AccountData";
import {
  SqlDbUtilsExecSQL,
  SqlDbUtilsGetDatabase,
  SqlDbUtilsQuerySQL,
} from "@devopsplaybook.io/common-utils";
import {
  MoveConflictError,
  SyncFailuresAdd,
  SyncFailuresGetCount,
} from "./SyncFailures";
import { DetectMoveConflict } from "./SyncMoveConflict";

const MAX_PARALLEL_SYNC = 3;
const LEGACY_QUEUE_FILE_PATH = path.join(
  process.env.DATA_DIR || "/data",
  "sync-queue.json",
);
const BROADCAST_DEBOUNCE_MS = 500;
const QUEUE_ITEMS_BROADCAST_LIMIT = 200;

// Per-priority hard cap on how long a single dispatched item is allowed to
// run. If a handler hangs (e.g., a cloud API never resolves), Promise.race
// below ensures the finally block still runs so the DB row is cleared and
// the pool slot is freed. Values are intentionally generous to avoid
// aborting legitimate long-running syncs.
const ITEM_PROCESS_TIMEOUTS: Record<number, number> = {
  [SyncQueueItemPriority.INTERACTIVE]: 5 * 60 * 1000,
  [SyncQueueItemPriority.NORMAL]: 30 * 60 * 1000,
  [SyncQueueItemPriority.BATCH]: 4 * 3600 * 1000,
};
const DEFAULT_ITEM_PROCESS_TIMEOUT = 30 * 60 * 1000;
// Overridable through SyncQueueInit for tests; production uses the constants.
let itemProcessTimeouts: Record<number, number> = { ...ITEM_PROCESS_TIMEOUTS };
let defaultItemProcessTimeout = DEFAULT_ITEM_PROCESS_TIMEOUT;
// How long the queue waits for an aborted handler to settle (killed child
// process, cancelled request) before recording the failure and freeing the
// slot anyway.
const ITEM_ABORT_SETTLE_GRACE = 5 * 1000;
const STUCK_ACTIVE_SWEEP_INTERVAL = 5 * 60 * 1000;
// Extra grace on top of the longest per-item timeout before the sweeper
// considers an ACTIVE row orphaned.
const STUCK_ACTIVE_BUFFER = 30 * 60 * 1000;

const logger = OTelLogger().createModuleLogger("SyncQueue");

const RECORDABLE_OPS = new Set<string>([
  "fileDelete",
  "folderMove",
  "fileRename",
  "fileCacheRebuild",
  "syncPhotoFromFull",
  "syncThumbnail",
  "syncVideoFromFull",
  "syncPhotoKeyWords",
  "syncThumbnailFromVideoPreview",
]);

// Folder syncs run constantly in the background (scheduler and deep scan), so
// only a user-triggered (INTERACTIVE) folder refresh is worth surfacing as a
// failed action — otherwise a broken provider would flood the failure list.
const FOLDER_SYNC_OPS = new Set<string>(["SyncInventorySyncFolder"]);

// Thumbnail/preview sync ops whose per-file failure count drives the
// poison-file retry cap (see SyncFileCache SYNC_FAIL_MAX_AUTO_RETRY).
// syncPhotoKeyWords is intentionally absent: keyword enrichment is
// best-effort and must never increment the media retry counter or fire the
// persistent-failure webhook.
const FILE_CACHE_OPS = new Set<string>([
  "syncPhotoFromFull",
  "syncThumbnail",
  "syncVideoFromFull",
  "syncThumbnailFromVideoPreview",
]);

type QueueFunction = (
  account: Account,
  data: any,
  priority: SyncQueueItemPriority,
  signal?: AbortSignal,
) => Promise<void>;

const functionRegistry = new Map<string, QueueFunction>();
const promisePoolInteractive = new PromisePool(MAX_PARALLEL_SYNC, 3600 * 1000);
const promisePoolNormal = new PromisePool(MAX_PARALLEL_SYNC, 3600 * 1000);
const promisePoolBatch = new PromisePool(1, 5 * 3600 * 1000);

type BroadcastFn = (message: any) => void;
let broadcastFn: BroadcastFn | null = null;
// Idle safety timeout: the processor parks on a wake signal when the pools are
// full or nothing is dispatchable, and rechecks at least this often.
const QUEUE_WAKE_TIMEOUT_MS = 30_000;

let queueProcessorRunning = false;
// Resolver for the pending idle wait, set while the processor is parked.
let queueProcessorWake: (() => void) | null = null;

// Arms the parked processor so it re-dispatches as soon as a slot or an item
// becomes available.
function wakeQueueProcessor(): void {
  const wake = queueProcessorWake;
  queueProcessorWake = null;
  if (wake) {
    wake();
  }
}

function waitForQueueProcessorWake(timeoutMs: number): Promise<void> {
  return new Promise((resolve) => {
    let handle: NodeJS.Timeout | null = setTimeout(() => {
      queueProcessorWake = null;
      handle = null;
      resolve();
    }, timeoutMs);
    handle.unref?.();
    queueProcessorWake = () => {
      if (handle) {
        clearTimeout(handle);
        handle = null;
      }
      resolve();
    };
  });
}

// O(1) set of fileIds currently referenced by any queue row (waiting or
// active). Kept in sync with the DB through enqueue/dequeue paths so the
// websocket broadcast never has to scan the full table.
const queuedFileIdRefCount = new Map<string, number>();

let broadcastTimer: NodeJS.Timeout | null = null;
let broadcastPending = false;

export interface SyncQueueInitOptions {
  itemProcessTimeouts?: Record<number, number>;
}

export async function SyncQueueInit(
  context: Span,
  options: SyncQueueInitOptions = {},
): Promise<void> {
  const span = OTelTracer().startSpan("SyncQueueInit", context);

  if (options.itemProcessTimeouts) {
    itemProcessTimeouts = { ...options.itemProcessTimeouts };
    const values = Object.values(itemProcessTimeouts);
    if (values.length > 0) {
      defaultItemProcessTimeout = Math.max(...values);
    }
  }

  // Register all sync functions. Handlers receive slim payloads (IDs) and
  // reload the full File/Folder from the DB at dispatch time so queue rows
  // stay small. The AbortSignal lets a timed-out item cancel its work
  // (including child processes).
  SyncQueueRegisterFunction(
    "SyncInventorySyncFolder",
    async (account, data, priority, signal) => {
      const loadSpan = OTelTracer().startSpan("SyncQueueLoadFolder");
      const folder = await FolderDataGet(loadSpan, data.folderId);
      loadSpan.end();
      if (!folder) {
        logger.info(
          `Folder ${data.folderId} not found, skipping SyncInventorySyncFolder`,
        );
        return;
      }
      await SyncInventorySyncFolder(account, folder, priority, signal);
    },
  );
  SyncQueueRegisterFunction(
    "syncVideoFromFull",
    async (account, data, priority, signal) => {
      const loadSpan = OTelTracer().startSpan("SyncQueueLoadFile");
      const file = await FileDataGet(loadSpan, data.fileId);
      loadSpan.end();
      if (!file) {
        logger.info(
          `File ${data.fileId} not found, skipping syncVideoFromFull`,
        );
        return;
      }
      await syncVideoFromFull(account, file, signal);
    },
  );
  SyncQueueRegisterFunction(
    "syncPhotoFromFull",
    async (account, data, priority, signal) => {
      const loadSpan = OTelTracer().startSpan("SyncQueueLoadFile");
      const file = await FileDataGet(loadSpan, data.fileId);
      loadSpan.end();
      if (!file) {
        logger.info(
          `File ${data.fileId} not found, skipping syncPhotoFromFull`,
        );
        return;
      }
      await syncPhotoFromFull(account, file, signal);
    },
  );
  SyncQueueRegisterFunction(
    "syncPhotoKeyWords",
    async (account, data, priority, signal) => {
      const loadSpan = OTelTracer().startSpan("SyncQueueLoadFile");
      const file = await FileDataGet(loadSpan, data.fileId);
      loadSpan.end();
      if (!file) {
        logger.info(
          `File ${data.fileId} not found, skipping syncPhotoKeyWords`,
        );
        return;
      }
      await syncPhotoKeyWords(account, file, signal);
    },
  );
  SyncQueueRegisterFunction(
    "syncThumbnail",
    async (account, data, priority, signal) => {
      const loadSpan = OTelTracer().startSpan("SyncQueueLoadFile");
      const file = await FileDataGet(loadSpan, data.fileId);
      loadSpan.end();
      if (!file) {
        logger.info(`File ${data.fileId} not found, skipping syncThumbnail`);
        return;
      }
      await syncThumbnail(account, file, signal);
    },
  );
  SyncQueueRegisterFunction(
    "syncThumbnailFromVideoPreview",
    async (account, data, priority, signal) => {
      const loadSpan = OTelTracer().startSpan("SyncQueueLoadFile");
      const file = await FileDataGet(loadSpan, data.fileId);
      loadSpan.end();
      if (!file) {
        logger.info(
          `File ${data.fileId} not found, skipping syncThumbnailFromVideoPreview`,
        );
        return;
      }
      await syncThumbnailFromVideoPreview(account, file, signal);
    },
  );
  // Individual file operations already use slim payloads
  SyncQueueRegisterFunction("fileDelete", fileDeleteOperation);
  SyncQueueRegisterFunction("folderMove", folderMoveOperation);
  SyncQueueRegisterFunction("fileRename", fileRenameOperation);
  SyncQueueRegisterFunction("fileCacheRebuild", fileCacheRebuildOperation);

  // One-time migration of the legacy JSON-file queue into the DB.
  if (await fs.pathExists(LEGACY_QUEUE_FILE_PATH)) {
    try {
      const legacy = await fs.readJSON(LEGACY_QUEUE_FILE_PATH);
      const now = new Date().toISOString();
      for (const item of legacy) {
        const slimData = slimLegacyData(item.functionName, item.data);
        SqlDbUtilsExecSQL(
          span,
          "INSERT OR IGNORE INTO sync_queue " +
            "(id, accountId, functionName, priority, status, data, fileIds, dateCreated) " +
            "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
          [
            item.id,
            item.accountId,
            item.functionName,
            item.priority,
            SyncQueueItemStatus.WAITING,
            JSON.stringify(slimData),
            JSON.stringify(item.fileIds || []),
            now,
          ],
        );
      }
      await fs.remove(LEGACY_QUEUE_FILE_PATH);
      logger.info(
        `Migrated ${legacy.length} legacy queue items into DB; sync-queue.json removed`,
        span,
      );
    } catch (err) {
      logger.error("Error migrating legacy sync-queue.json", err, span);
      await fs.remove(LEGACY_QUEUE_FILE_PATH).catch(() => {
        /* ignore */
      });
    }
  }

  // Crash recovery: any rows stuck in ACTIVE at startup must be retried.
  SqlDbUtilsExecSQL(
    span,
    "UPDATE sync_queue SET status = ?, dateStarted = NULL WHERE status = ?",
    [SyncQueueItemStatus.WAITING, SyncQueueItemStatus.ACTIVE],
  );

  // Rebuild the in-memory fileId ref-count from persisted rows.
  queuedFileIdRefCount.clear();
  const rows = SqlDbUtilsQuerySQL(
    span,
    "SELECT fileIds FROM sync_queue WHERE fileIds IS NOT NULL AND fileIds != '[]'",
  );
  for (const row of rows) {
    const ids = safeParseStringArray(row.fileIds);
    for (const fid of ids) incrementFileIdRef(fid);
  }

  processQueue();
  startStuckActiveSweeper();

  span.end();
}

export function SyncQueueGetCounts(): any[] {
  // No span context: these read-only helpers run on every broadcast and an
  // inline span would never be ended by the caller.
  const rows = SqlDbUtilsQuerySQL(
    undefined,
    "SELECT status, COUNT(*) as c FROM sync_queue GROUP BY status",
  );
  let active = 0;
  let waiting = 0;
  for (const row of rows) {
    if (row.status === SyncQueueItemStatus.ACTIVE) active = row.c;
    else if (row.status === SyncQueueItemStatus.WAITING) waiting = row.c;
  }
  return [
    { type: SyncQueueItemStatus.ACTIVE, count: active },
    { type: SyncQueueItemStatus.WAITING, count: waiting },
  ];
}

export function SyncQueueGetBatchWaitingCount(): number {
  const rows = SqlDbUtilsQuerySQL(
    undefined,
    "SELECT COUNT(*) as c FROM sync_queue WHERE priority = ? AND status = ?",
    [SyncQueueItemPriority.BATCH, SyncQueueItemStatus.WAITING],
  );
  return rows.length > 0 ? rows[0].c : 0;
}

export function SyncQueueGetProcessingFileIds(): string[] {
  return Array.from(queuedFileIdRefCount.keys());
}

export function SyncQueueGetQueue(): any[] {
  const rows = SqlDbUtilsQuerySQL(
    undefined,
    "SELECT id, accountId, functionName, priority, status, data, fileIds " +
      "FROM sync_queue " +
      "ORDER BY CASE WHEN status = 'ACTIVE' THEN 0 ELSE 1 END, " +
      "priority ASC, dateCreated ASC LIMIT ?",
    [QUEUE_ITEMS_BROADCAST_LIMIT],
  );
  return rows.map((row: any) => {
    const item = rowToItem(row);
    return {
      id: item.id,
      accountId: item.accountId,
      functionName: item.functionName,
      priority: item.priority,
      status: item.status,
      folderId: item.data?.folderId || null,
      fileIds: item.fileIds || [],
      label: resolveItemLabel(item),
    };
  });
}

// Kept as no-ops for backward compatibility
export function SyncQueueSetBlockingOperationStart() {
  // no-op: operations now go through the queue
}

export function SyncQueueSetBlockingOperationEnd() {
  // no-op: operations now go through the queue
}

export function SyncQueueRegisterBroadcast(fn: BroadcastFn): void {
  broadcastFn = fn;
}

export function SyncQueueRemoveItem(id: string): void {
  const span = OTelTracer().startSpan("SyncQueueRemoveItem");
  const existing = SqlDbUtilsQuerySQL(
    span,
    "SELECT fileIds FROM sync_queue WHERE id = ?",
    [id],
  );
  if (existing.length === 0) {
    span.end();
    return;
  }
  SqlDbUtilsExecSQL(span, "DELETE FROM sync_queue WHERE id = ?", [id]);
  for (const fid of safeParseStringArray(existing[0].fileIds)) {
    decrementFileIdRef(fid);
  }
  scheduleBroadcastQueueUpdate();
  span.end();
}

export function SyncQueueQueueItem(
  accountId: string,
  id: string,
  data: any,
  functionName: string,
  priority: SyncQueueItemPriority,
  fileIds?: string[],
): void {
  const span = OTelTracer().startSpan("SyncQueueQueueItem");
  // The row id includes the function name so several distinct operations on
  // the same file/folder can be queued at once, while duplicate requests for
  // the same operation still coalesce.
  const rowId = `${id}:${functionName}`;
  const existing = SqlDbUtilsQuerySQL(
    span,
    "SELECT priority, status FROM sync_queue WHERE id = ? LIMIT 1",
    [rowId],
  );
  if (existing.length > 0) {
    // Dedupe: keep the single row, but let a more urgent request elevate a
    // still-waiting duplicate instead of being silently dropped.
    if (
      existing[0].status === SyncQueueItemStatus.WAITING &&
      Number(existing[0].priority) > priority
    ) {
      SqlDbUtilsExecSQL(
        span,
        "UPDATE sync_queue SET priority = ? WHERE id = ? AND status = ?",
        [priority, rowId, SyncQueueItemStatus.WAITING],
      );
      scheduleBroadcastQueueUpdate();
      wakeQueueProcessor();
    }
    span.end();
    return;
  }

  const fileIdsArr = fileIds || [];
  SqlDbUtilsExecSQL(
    span,
    "INSERT OR IGNORE INTO sync_queue " +
      "(id, accountId, functionName, priority, status, data, fileIds, dateCreated) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?)",
    [
      rowId,
      accountId,
      functionName,
      priority,
      SyncQueueItemStatus.WAITING,
      JSON.stringify(data ?? {}),
      JSON.stringify(fileIdsArr),
      new Date().toISOString(),
    ],
  );

  for (const fid of fileIdsArr) incrementFileIdRef(fid);

  scheduleBroadcastQueueUpdate();
  span.end();

  processQueue();
}

// Bulk variant used by the enrichment repair action: enqueues one item per
// file in chunks so a library-wide repair does not issue one round trip per
// row. Duplicate rows coalesce like SyncQueueQueueItem.
const QUEUE_BULK_CHUNK_SIZE = 100;

export function SyncQueueQueueFileItemsBulk(
  functionName: string,
  items: { id: string; accountId: string }[],
  priority: SyncQueueItemPriority,
): number {
  if (!items || items.length === 0) {
    return 0;
  }
  const span = OTelTracer().startSpan("SyncQueueQueueFileItemsBulk");
  let queued = 0;
  let elevated = false;
  const now = new Date().toISOString();
  try {
    for (let offset = 0; offset < items.length; offset += QUEUE_BULK_CHUNK_SIZE) {
      const chunk = items.slice(offset, offset + QUEUE_BULK_CHUNK_SIZE);
      const rowIds = chunk.map((item) => `${item.id}:${functionName}`);
      const existingRows: { id: string; priority: number; status: string }[] =
        SqlDbUtilsQuerySQL(
          span,
          `SELECT id, priority, status FROM sync_queue WHERE id IN (${rowIds.map(() => "?").join(", ")})`,
          rowIds,
        );
      const existing = new Set(existingRows.map((row) => row.id));
      // Same dedupe rule as SyncQueueQueueItem: elevate waiting duplicates
      // instead of silently dropping a more urgent request.
      const elevateIds = existingRows
        .filter(
          (row) =>
            row.status === SyncQueueItemStatus.WAITING &&
            Number(row.priority) > priority,
        )
        .map((row) => row.id);
      if (elevateIds.length > 0) {
        SqlDbUtilsExecSQL(
          span,
          "UPDATE sync_queue SET priority = ? WHERE status = ? " +
            `AND id IN (${elevateIds.map(() => "?").join(", ")})`,
          [priority, SyncQueueItemStatus.WAITING, ...elevateIds],
        );
        elevated = true;
      }
      const missing = chunk.filter(
        (_item, index) => !existing.has(rowIds[index]),
      );
      if (missing.length === 0) {
        continue;
      }
      const values = missing.map(() => "(?, ?, ?, ?, ?, ?, ?, ?)").join(", ");
      const params: any[] = [];
      for (const item of missing) {
        params.push(
          `${item.id}:${functionName}`,
          item.accountId,
          functionName,
          priority,
          SyncQueueItemStatus.WAITING,
          JSON.stringify({ fileId: item.id }),
          JSON.stringify([item.id]),
          now,
        );
      }
      SqlDbUtilsExecSQL(
        span,
        "INSERT OR IGNORE INTO sync_queue " +
          "(id, accountId, functionName, priority, status, data, fileIds, dateCreated) " +
          `VALUES ${values}`,
        params,
      );
      for (const item of missing) {
        incrementFileIdRef(item.id);
      }
      queued += missing.length;
    }
  } finally {
    if (queued > 0 || elevated) {
      scheduleBroadcastQueueUpdate();
      wakeQueueProcessor();
      processQueue();
    }
    span.end();
  }
  return queued;
}

// Private Functions

async function processQueue(): Promise<void> {
  if (queueProcessorRunning) {
    // A caller just added work (or freed a slot): arm the parked processor so
    // it re-dispatches immediately instead of waiting for the safety timeout.
    wakeQueueProcessor();
    return;
  }

  queueProcessorRunning = true;

  try {
    while (true) {
      const dispatched = dispatchNextBatch();

      if (dispatched > 0) {
        // Keep filling free slots before parking.
        continue;
      }

      const waitingRow = SqlDbUtilsQuerySQL(
        undefined,
        "SELECT 1 FROM sync_queue WHERE status = ? LIMIT 1",
        [SyncQueueItemStatus.WAITING],
      );
      if (waitingRow.length === 0) {
        break;
      }
      // Pools are full or nothing is dispatchable right now. Park until an
      // item completes (wake) or the safety timeout fires, instead of polling
      // the DB every second.
      await waitForQueueProcessorWake(QUEUE_WAKE_TIMEOUT_MS);
    }
  } finally {
    queueProcessorRunning = false;
  }
}

function dispatchNextBatch(): number {
  let dispatched = 0;
  const priorities: {
    pool: PromisePool;
    priority: SyncQueueItemPriority;
  }[] = [
    {
      pool: promisePoolInteractive,
      priority: SyncQueueItemPriority.INTERACTIVE,
    },
    { pool: promisePoolNormal, priority: SyncQueueItemPriority.NORMAL },
    { pool: promisePoolBatch, priority: SyncQueueItemPriority.BATCH },
  ];

  for (const { pool, priority } of priorities) {
    if (pool.getAvailableSlots() <= 0) continue;

    const span = OTelTracer().startSpan("SyncQueueDispatchNext");
    const rows = SqlDbUtilsQuerySQL(
      span,
      "SELECT * FROM sync_queue WHERE status = ? AND priority = ? " +
        "ORDER BY dateCreated ASC LIMIT 1",
      [SyncQueueItemStatus.WAITING, priority],
    );
    if (rows.length === 0) {
      span.end();
      continue;
    }
    const item = rowToItem(rows[0]);
    const dateStarted = new Date().toISOString();
    SqlDbUtilsExecSQL(
      span,
      "UPDATE sync_queue SET status = ?, dateStarted = ? WHERE id = ?",
      [SyncQueueItemStatus.ACTIVE, dateStarted, item.id],
    );
    item.dateStarted = dateStarted;
    span.end();

    dispatchItem(pool, item);
    dispatched++;
  }

  if (dispatched > 0) {
    scheduleBroadcastQueueUpdate();
  }

  return dispatched;
}

function dispatchItem(pool: PromisePool, item: SyncQueueItem): void {
  const fn = functionRegistry.get(item.functionName);
  if (!fn) {
    logger.error(`Function ${item.functionName} not registered in queue`);
    const span = OTelTracer().startSpan("SyncQueueDropUnknown");
    deleteQueueItem(item);
    span.end();
    scheduleBroadcastQueueUpdate();
    return;
  }

  const itemProcess = async () => {
    const timeoutMs =
      itemProcessTimeouts[item.priority] ?? defaultItemProcessTimeout;
    const controller = new AbortController();
    let timeoutHandle: NodeJS.Timeout | null = null;
    let timedOut = false;
    try {
      const work = (async () => {
        const account = await AccountFactoryGetAccountImplementation(
          item.accountId,
        );
        await fn(account, item.data, item.priority, controller.signal);
      })();
      const timeout = new Promise<never>((_, reject) => {
        timeoutHandle = setTimeout(() => {
          timedOut = true;
          const err = new Error(
            `Sync queue item ${item.id} (${item.functionName}) timed out after ${timeoutMs}ms`,
          );
          // Cancel the handler's work: aborted requests and SystemCommand
          // child processes are killed by the signal handlers.
          controller.abort(err);
          reject(err);
        }, timeoutMs);
      });
      try {
        await Promise.race([work, timeout]);
      } catch (err) {
        if (timedOut) {
          // Give the aborted handler a bounded chance to settle (kill the
          // child process, release handles) before the slot is freed.
          await waitForSettlement(work, ITEM_ABORT_SETTLE_GRACE);
        }
        throw err;
      }
      if (FILE_CACHE_OPS.has(item.functionName)) {
        const successSpan = OTelTracer().startSpan("SyncQueueFileSyncSuccess");
        try {
          for (const fid of item.fileIds || []) {
            await FileDataRecordSyncSuccess(successSpan, fid);
          }
        } catch (resetErr) {
          logger.error("Error resetting file sync failure count", resetErr);
        } finally {
          successSpan.end();
        }
      }
    } catch (err) {
      logger.error("Error Processing Queue Item", err);
      const errorMessage = buildErrorMessage(err);
      const missingInCloud = isMissingInCloudError(err);
      const displayMessage = missingInCloud
        ? `${errorMessage} (marked as gone, will not be retried until the folder sync finds it again)`
        : errorMessage;
      if (shouldRecordFailure(item)) {
        try {
          if (err instanceof MoveConflictError) {
            SyncFailuresAdd({
              accountId: item.accountId,
              functionName: item.functionName,
              kind: "conflict",
              priority: item.priority,
              data: item.data,
              fileIds: item.fileIds || [],
              errorMessage: err.message,
              conflict: err.conflict,
            });
          } else {
            const { filePath, accountName } = await resolveFailureContext(item);
            SyncFailuresAdd({
              accountId: item.accountId,
              functionName: item.functionName,
              kind: "error",
              priority: item.priority,
              data: item.data,
              fileIds: item.fileIds || [],
              errorMessage: displayMessage,
              filePath,
              accountName,
            });
          }
        } catch (addErr) {
          logger.error("Error recording sync failure", addErr);
        }
      }
      if (FILE_CACHE_OPS.has(item.functionName)) {
        const failSpan = OTelTracer().startSpan("SyncQueueFileSyncFailure");
        try {
          if (missingInCloud) {
            // The cloud account reports the item as gone (404 / ItemNotFound):
            // tombstone it so it is not retried on every cycle. The folder
            // re-sync below remains the reconciliation/cleanup authority.
            for (const fid of item.fileIds || []) {
              await FileDataMarkSyncGone(failSpan, fid, displayMessage);
            }
            await queueFolderResyncForMissingFiles(
              failSpan,
              item.accountId,
              item.fileIds || [],
            );
          } else {
            let cappedFileId: string | null = null;
            let cappedCount = 0;
            for (const fid of item.fileIds || []) {
              const count = await FileDataRecordSyncFailure(
                failSpan,
                fid,
                errorMessage,
              );
              if (count === SYNC_FAIL_MAX_AUTO_RETRY && !cappedFileId) {
                cappedFileId = fid;
                cappedCount = count;
              }
            }
            if (cappedFileId) {
              notifyPersistentFailure(item, cappedFileId, cappedCount, errorMessage);
            }
          }
        } catch (failErr) {
          logger.error("Error recording file sync failure", failErr);
        } finally {
          failSpan.end();
        }
      }
    } finally {
      if (timeoutHandle) clearTimeout(timeoutHandle);
      // Cleanup: cancel anything still listening (idempotent after a timeout).
      controller.abort();
      const span = OTelTracer().startSpan("SyncQueueItemComplete");
      try {
        if (deleteQueueItem(item)) {
          broadcastOperationComplete(
            item.functionName,
            item.fileIds || [],
            item.priority,
          );
        }
      } finally {
        span.end();
      }
      scheduleBroadcastQueueUpdate();
      // A slot just freed up: arm the parked processor and ensure it runs even
      // if it had already exited.
      wakeQueueProcessor();
      processQueue();
    }
  };

  pool.add(itemProcess);
}

// Deletes the item only if it is still the same ACTIVE run (same start
// time). This makes the completion and sweeper paths idempotent: whichever
// wins removes the row and decrements the file ref-counts exactly once.
function deleteQueueItem(item: SyncQueueItem): boolean {
  const result = SqlDbUtilsGetDatabase()
    .prepare(
      "DELETE FROM sync_queue WHERE id = ? AND status = ? AND dateStarted IS ?",
    )
    .run(item.id, SyncQueueItemStatus.ACTIVE, item.dateStarted ?? null);
  if (result.changes <= 0) {
    return false;
  }
  for (const fid of item.fileIds || []) {
    decrementFileIdRef(fid);
  }
  return true;
}

function waitForSettlement(
  work: Promise<void>,
  graceMs: number,
): Promise<void> {
  return new Promise<void>((resolve) => {
    const handle = setTimeout(resolve, graceMs);
    handle.unref?.();
    const done = () => {
      clearTimeout(handle);
      resolve();
    };
    work.then(done, done);
  });
}

function buildErrorMessage(err: unknown): string {
  let message = err instanceof Error ? err.message : String(err);
  let cause: unknown = err instanceof Error ? err.cause : undefined;
  const seen = new Set<unknown>();
  while (cause instanceof Error && !seen.has(cause)) {
    seen.add(cause);
    if (cause.message && !message.includes(cause.message)) {
      message += `: ${cause.message}`;
    }
    cause = cause.cause;
  }
  return message;
}

// File operations are always recorded; folder syncs only when the user asked
// for them, so the notification centre shows a failed manual refresh without
// collecting every background cycle.
function shouldRecordFailure(item: SyncQueueItem): boolean {
  if (RECORDABLE_OPS.has(item.functionName)) {
    return true;
  }
  return (
    FOLDER_SYNC_OPS.has(item.functionName) &&
    item.priority === SyncQueueItemPriority.INTERACTIVE
  );
}

// Best-effort enrichment of error-kind failure records with the cloud path of
// the first impacted file and the account display name, so failure cards in
// the web UI show which file and account are at the origin of the issue.
// Lookups must never prevent the failure itself from being recorded.
async function resolveFailureContext(
  item: SyncQueueItem,
): Promise<{ filePath?: string; accountName?: string; filename?: string }> {
  const details: {
    filePath?: string;
    accountName?: string;
    filename?: string;
  } = {};
  const span = OTelTracer().startSpan("SyncQueueResolveFailureContext");
  try {
    const fileId =
      item.fileIds && item.fileIds.length > 0 ? item.fileIds[0] : null;
    if (fileId) {
      try {
        const file = await FileDataGet(span, fileId);
        if (file) {
          details.filename = file.filename;
          const folder = await FolderDataGet(span, file.folderId);
          details.filePath = folder
            ? `${folder.folderpath ? `${folder.folderpath}/` : ""}${file.filename}`
            : file.filename;
        }
      } catch (err) {
        logger.error("Error resolving file path for sync failure", err);
      }
    } else if (item.data?.folderId) {
      try {
        const folder = await FolderDataGet(span, item.data.folderId);
        if (folder) {
          details.filePath = folder.folderpath || "/";
        }
      } catch (err) {
        logger.error("Error resolving folder path for sync failure", err);
      }
    }
    try {
      const account = await AccountDataGet(span, item.accountId);
      details.accountName = account.name;
    } catch (err) {
      logger.error("Error resolving account name for sync failure", err);
    }
  } finally {
    span.end();
  }
  return details;
}

// Out-of-band notification when a file reaches the sync retry cap: fires once
// per failure streak (the count is reset on success or manual retry), so no
// extra deduplication is needed. Never throws into the queue error path.
function notifyPersistentFailure(
  item: SyncQueueItem,
  fileId: string,
  consecutiveFailures: number,
  errorMessage: string,
): void {
  try {
    const described = SyncErrorDescribeHumanCause(
      errorMessage,
      item.functionName,
    );
    resolveFailureContext(item)
      .then(({ filePath, accountName, filename }) => {
        SyncNotificationsNotifyPersistentFailure({
          accountId: item.accountId,
          accountName,
          fileId,
          filename,
          filePath,
          operation: item.functionName,
          consecutiveFailures,
          errorMessage,
          likelyCause: described?.cause,
          suggestedAction: described?.action,
        });
      })
      .catch((err) => {
        logger.error("Error resolving persistent failure context", err);
      });
    logger.warn(
      `File ${fileId} reached the sync retry cap (${consecutiveFailures} consecutive failures)`,
    );
  } catch (err) {
    logger.error("Error notifying persistent sync failure", err);
  }
}

function isMissingInCloudError(err: unknown): boolean {
  let current: unknown = err;
  const seen = new Set<unknown>();
  while (current instanceof Error && !seen.has(current)) {
    seen.add(current);
    if (current.name === "ItemNotFoundError") {
      return true;
    }
    const response = (current as { response?: { status?: number } }).response;
    if (response?.status === 404) {
      return true;
    }
    current = current.cause;
  }
  return false;
}

async function queueFolderResyncForMissingFiles(
  context: Span,
  accountId: string,
  fileIds: string[],
): Promise<void> {
  for (const fileId of fileIds) {
    const file = await FileDataGet(context, fileId);
    if (!file) {
      continue;
    }
    const folder = await FolderDataGet(context, file.folderId);
    if (!folder) {
      continue;
    }
    logger.warn(
      `File ${fileId} (${file.filename}) not found in cloud, queueing folder re-sync ${folder.folderpath}`,
    );
    SyncQueueQueueItem(
      accountId,
      folder.id,
      { folderId: folder.id },
      "SyncInventorySyncFolder",
      SyncQueueItemPriority.NORMAL,
    );
  }
}

let stuckActiveSweeperStarted = false;

function startStuckActiveSweeper(): void {
  if (stuckActiveSweeperStarted) return;
  stuckActiveSweeperStarted = true;
  const sweeperTimer = setInterval(() => {
    SyncQueueSweepStuckActive();
  }, STUCK_ACTIVE_SWEEP_INTERVAL);
  // The sweeper must not keep the process alive on its own (the HTTP server
  // and scheduler do); this also allows test workers to exit cleanly.
  sweeperTimer.unref();
}

// Exported for tests and for a manual sweep. An ACTIVE row is orphaned only
// when it started (dateStarted, or dateCreated for legacy rows) longer ago
// than the longest per-item timeout plus a grace buffer: a batch item that
// waited hours in the queue before starting must not be swept mid-flight.
export function SyncQueueSweepStuckActive(): number {
  const span = OTelTracer().startSpan("SyncQueueSweepStuckActive");
  let swept = 0;
  try {
    const maxTimeoutMs = Math.max(
      ...Object.values(itemProcessTimeouts),
      defaultItemProcessTimeout,
    );
    const cutoff = new Date(
      Date.now() - (maxTimeoutMs + STUCK_ACTIVE_BUFFER),
    ).toISOString();
    const stuck = SqlDbUtilsQuerySQL(
      span,
      "SELECT id, fileIds, COALESCE(dateStarted, dateCreated) AS effectiveStart " +
        "FROM sync_queue WHERE status = ? " +
        "AND COALESCE(dateStarted, dateCreated) < ?",
      [SyncQueueItemStatus.ACTIVE, cutoff],
    );
    if (stuck.length === 0) {
      return 0;
    }
    logger.info(
      `Sweeping ${stuck.length} stuck ACTIVE sync_queue rows started before ${cutoff}`,
    );
    const statement = SqlDbUtilsGetDatabase().prepare(
      "DELETE FROM sync_queue WHERE id = ? AND status = ? " +
        "AND COALESCE(dateStarted, dateCreated) = ?",
    );
    for (const row of stuck) {
      const result = statement.run(
        row.id,
        SyncQueueItemStatus.ACTIVE,
        row.effectiveStart,
      );
      if (result.changes > 0) {
        swept++;
        for (const fid of safeParseStringArray(row.fileIds)) {
          decrementFileIdRef(fid);
        }
      }
    }
    scheduleBroadcastQueueUpdate();
    wakeQueueProcessor();
    processQueue();
    return swept;
  } catch (err) {
    logger.error("Error in stuck-active sweeper", err);
    return swept;
  } finally {
    span.end();
  }
}

function scheduleBroadcastQueueUpdate(): void {
  if (!broadcastFn) return;
  if (broadcastTimer) {
    broadcastPending = true;
    return;
  }
  emitBroadcastQueueUpdate();
  broadcastTimer = setTimeout(() => {
    broadcastTimer = null;
    if (broadcastPending) {
      broadcastPending = false;
      scheduleBroadcastQueueUpdate();
    }
  }, BROADCAST_DEBOUNCE_MS);
}

function emitBroadcastQueueUpdate(): void {
  if (!broadcastFn) return;
  const counts = SyncQueueGetCounts();
  const items = SyncQueueGetQueue();
  const totalItems = counts.reduce((sum, c) => sum + (c.count || 0), 0);
  broadcastFn({
    type: "queue_update",
    counts,
    processingFileIds: SyncQueueGetProcessingFileIds(),
    items,
    totalItems,
    truncated: items.length < totalItems,
    failuresCount: SyncFailuresGetCount(),
  });
}

function broadcastOperationComplete(
  operationName: string,
  fileIds: string[],
  priority: SyncQueueItemPriority,
): void {
  if (!broadcastFn) return;
  broadcastFn({
    type: "operation_complete",
    operationName,
    fileIds,
    priority,
  });
}

// Exported wrapper so synchronous operations that bypass the queue (trash,
// restore, favorite) can notify connected sessions through the same
// operation_complete websocket message as queued operations.
export function SyncQueueBroadcastOperationComplete(
  operationName: string,
  fileIds: string[],
  priority: SyncQueueItemPriority = SyncQueueItemPriority.INTERACTIVE,
): void {
  broadcastOperationComplete(operationName, fileIds, priority);
}

export function SyncQueueRegisterFunction(
  functionName: string,
  fn: QueueFunction,
): void {
  functionRegistry.set(functionName, fn);
}

function rowToItem(row: any): SyncQueueItem {
  let data: unknown;
  try {
    data = row.data ? JSON.parse(row.data) : {};
  } catch {
    data = {};
  }
  return {
    id: row.id,
    accountId: row.accountId,
    functionName: row.functionName,
    priority: row.priority,
    status: row.status,
    dateStarted: row.dateStarted ?? undefined,
    data: data as any,
    fileIds: safeParseStringArray(row.fileIds),
  };
}

function safeParseStringArray(raw: unknown): string[] {
  if (!raw) return [];
  if (Array.isArray(raw)) return raw.filter((v) => typeof v === "string");
  if (typeof raw !== "string") return [];
  try {
    const parsed = JSON.parse(raw);
    if (Array.isArray(parsed)) {
      return parsed.filter((v) => typeof v === "string");
    }
  } catch {
    /* ignore */
  }
  return [];
}

function incrementFileIdRef(fileId: string): void {
  if (!fileId) return;
  const current = queuedFileIdRefCount.get(fileId) || 0;
  queuedFileIdRefCount.set(fileId, current + 1);
}

function decrementFileIdRef(fileId: string): void {
  if (!fileId) return;
  const current = queuedFileIdRefCount.get(fileId) || 0;
  if (current <= 1) {
    queuedFileIdRefCount.delete(fileId);
  } else {
    queuedFileIdRefCount.set(fileId, current - 1);
  }
}

function resolveItemLabel(item: SyncQueueItem): string | null {
  const d = item.data;
  if (!d) return null;
  if (d.fileId) {
    if (item.functionName === "fileDelete") {
      return `Delete: ${d.fileId}`;
    }
    if (item.functionName === "folderMove") {
      const dest = d.folderpath ? ` → ${d.folderpath}` : "";
      return `Move: ${d.fileId}${dest}`;
    }
    if (item.functionName === "fileRename") {
      return `Rename: ${d.filename || d.fileId}`;
    }
    if (item.functionName === "fileCacheRebuild") {
      return `Rebuild cache: ${d.fileId}`;
    }
    return `${item.functionName}: ${d.fileId}`;
  }
  if (d.folderId) {
    return `Folder: ${d.folderId}`;
  }
  // Legacy payloads may still contain the full File/Folder object.
  if (d.id) {
    return d.name || d.filename || d.folderpath || d.id;
  }
  return null;
}

function slimLegacyData(
  functionName: string,
  data: any,
): any {
  if (!data || typeof data !== "object") return data;
  // Folder-based sync functions
  if (functionName === "SyncInventorySyncFolder") {
    if (data.folderId) return { folderId: data.folderId };
    if (data.id) return { folderId: data.id };
    return data;
  }
  // File-based sync functions
  if (
    functionName === "syncVideoFromFull" ||
    functionName === "syncPhotoFromFull" ||
    functionName === "syncPhotoKeyWords" ||
    functionName === "syncThumbnail" ||
    functionName === "syncThumbnailFromVideoPreview"
  ) {
    if (data.fileId) return { fileId: data.fileId };
    if (data.id) return { fileId: data.id };
    return data;
  }
  // fileDelete / folderMove / fileRename / fileCacheRebuild already use fileId
  return data;
}

// Individual file operation implementations

async function fileDeleteOperation(
  account: Account,
  data: any,
  _priority?: SyncQueueItemPriority,
  signal?: AbortSignal,
): Promise<void> {
  const spanSubProcess = OTelTracer().startSpan("fileDeleteOperation");
  try {
    const file = await FileDataGet(spanSubProcess, data.fileId as string);
    if (!file) {
      throw new Error(`File ${data.fileId} not found`);
    }
    logger.info(
      `Delete file: ${account.getAccountDefinition().id}: ${file.id} ${file.filename}`,
      spanSubProcess,
    );
    const folderId = file.folderId;
    await account.deleteFile(spanSubProcess, file, signal);
    const folder = await FolderDataGet(spanSubProcess, folderId);
    if (folder) {
      SyncQueueQueueItem(
        account.getAccountDefinition().id,
        folder.id,
        { folderId: folder.id },
        "SyncInventorySyncFolder",
        SyncQueueItemPriority.INTERACTIVE,
      );
    }
  } finally {
    spanSubProcess.end();
  }
}

export async function folderMoveOperation(
  account: Account,
  data: any,
  _priority?: SyncQueueItemPriority,
  signal?: AbortSignal,
): Promise<void> {
  const spanSubProcess = OTelTracer().startSpan("folderMoveOperation");
  try {
    const file = await FileDataGet(spanSubProcess, data.fileId as string);
    if (!file) {
      throw new Error(`File ${data.fileId} not found`);
    }
    const initialFolderId = file.folderId;
    logger.info(
      `Moving file: ${account.getAccountDefinition().id}: ${file.id} ${file.filename} to ${data.folderpath}`,
      spanSubProcess,
    );

    // Pre-check for a name conflict in the target folder.
    const preConflict = await DetectMoveConflict(
      spanSubProcess,
      account,
      file,
      data.folderpath,
      signal,
    );
    if (preConflict) {
      throw preConflict;
    }

    try {
      await account.moveFile(spanSubProcess, file, data.folderpath, signal);
    } catch (moveErr) {
      // Local pre-check may miss conflicts when the target folder or its
      // file listing is stale. Re-run the full detection (which also refreshes
      // the target folder and falls back to a cloud listing) so a name
      // collision becomes an actionable MoveConflictError instead of a
      // generic error.
      const postConflict = await DetectMoveConflict(
        spanSubProcess,
        account,
        file,
        data.folderpath,
        signal,
      );
      if (postConflict) {
        throw postConflict;
      }
      throw moveErr;
    }

    // Re-key the local row before any folder sync is queued: the source
    // folder sync would otherwise delete the row at its old path. Curation
    // state survives; only the id, folderId and filename change.
    let targetFolderDb = await FolderDataGetByPath(
      spanSubProcess,
      account.getAccountDefinition().id,
      data.folderpath,
    );
    if (!targetFolderDb) {
      const targetFolderCloud = await account.getFolderByPath(
        spanSubProcess,
        data.folderpath,
        signal,
      );
      if (targetFolderCloud) {
        // New folder — persist it so SyncInventorySyncFolder can run on it
        targetFolderCloud.dateSync = new Date(0);
        targetFolderDb = await FolderDataAdd(spanSubProcess, targetFolderCloud);
      }
    }
    if (targetFolderDb) {
      const newFileId = await FileDataReKey(
        spanSubProcess,
        file.id,
        targetFolderDb.id,
        file.filename,
      );
      await SyncFileCacheMoveFileCacheDir(
        spanSubProcess,
        account.getAccountDefinition().id,
        file.id,
        newFileId,
      );
    }

    // Re-sync the source folder
    const initialFolder = await FolderDataGet(spanSubProcess, initialFolderId);
    if (initialFolder) {
      SyncQueueQueueItem(
        account.getAccountDefinition().id,
        initialFolder.id,
        { folderId: initialFolder.id },
        "SyncInventorySyncFolder",
        SyncQueueItemPriority.INTERACTIVE,
      );
    }

    // Re-sync the target folder and its parent so the parent discovers the
    // new child.
    if (targetFolderDb) {
      SyncQueueQueueItem(
        account.getAccountDefinition().id,
        targetFolderDb.id,
        { folderId: targetFolderDb.id },
        "SyncInventorySyncFolder",
        SyncQueueItemPriority.INTERACTIVE,
      );
      // Queue the parent of the target folder so it picks up the new subfolder
      const targetParent = await FolderDataGetParent(
        spanSubProcess,
        targetFolderDb.id,
      );
      if (targetParent) {
        SyncQueueQueueItem(
          account.getAccountDefinition().id,
          targetParent.id,
          { folderId: targetParent.id },
          "SyncInventorySyncFolder",
          SyncQueueItemPriority.INTERACTIVE,
        );
      }
    }
  } finally {
    spanSubProcess.end();
  }
}

export async function fileRenameOperation(
  account: Account,
  data: any,
  _priority?: SyncQueueItemPriority,
  signal?: AbortSignal,
): Promise<void> {
  const spanSubProcess = OTelTracer().startSpan("fileRenameOperation");
  try {
    const file = await FileDataGet(spanSubProcess, data.fileId as string);
    if (!file) {
      throw new Error(`File ${data.fileId} not found`);
    }
    logger.info(
      `Rename file: ${account.getAccountDefinition().id}: ${file.id} ${file.filename} to ${data.filename}`,
      spanSubProcess,
    );
    await account.renameFile(spanSubProcess, file, data.filename, signal);
    const newFileId = await FileDataReKey(
      spanSubProcess,
      file.id,
      file.folderId,
      data.filename,
    );
    await SyncFileCacheMoveFileCacheDir(
      spanSubProcess,
      account.getAccountDefinition().id,
      file.id,
      newFileId,
    );
    const folder = await FolderDataGet(spanSubProcess, file.folderId);
    if (folder) {
      SyncQueueQueueItem(
        account.getAccountDefinition().id,
        folder.id,
        { folderId: folder.id },
        "SyncInventorySyncFolder",
        SyncQueueItemPriority.INTERACTIVE,
      );
    }
  } finally {
    spanSubProcess.end();
  }
}

async function fileCacheRebuildOperation(
  account: Account,
  data: any,
  _priority?: SyncQueueItemPriority,
  _signal?: AbortSignal,
): Promise<void> {
  const spanSubProcess = OTelTracer().startSpan("fileCacheRebuildOperation");
  try {
    const file = await FileDataGet(spanSubProcess, data.fileId as string);
    if (!file) {
      throw new Error(`File ${data.fileId} not found`);
    }
    logger.info(
      `Rebuild cache: ${account.getAccountDefinition().id}: ${file.id} ${file.filename}`,
      spanSubProcess,
    );
    await SyncFileCacheRemoveFile(spanSubProcess, account, file);
    // Reset keywords so syncPhotoKeyWords is re-queued to re-extract EXIF
    file.keywords = null;
    await FileDataUpdateKeywords(spanSubProcess, file);
    // A manual rebuild is an explicit user action: reset the failure count
    // so the file is not blocked by the poison-file retry cap.
    await FileDataRecordSyncSuccess(spanSubProcess, file.id);
    await SyncFileCacheCheckFile(spanSubProcess, account, file);
  } finally {
    spanSubProcess.end();
  }
}
