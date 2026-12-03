import { Span } from "@opentelemetry/sdk-trace";
import * as cron from "node-cron";
import { AccountDataList } from "../accounts/AccountData";
import { AccountFactoryGetAccountImplementation } from "../accounts/AccountFactory";
import { Config } from "../Config";
import {
  FileDataDeleteNoFolder,
  FileDataGetCount,
  FileDataListExpiredTrash,
} from "../files/FileData";
import {
  FolderDataAdd,
  FolderDataGet,
  FolderDataGetCount,
  FolderDataGetNewestSync,
  FolderDataGetNewstUpdate,
  FolderDataGetOlderThan,
  FolderDataGetOldestSync,
  FolderDataListForAccount,
} from "../folders/FolderData";
import { AccountDefinition } from "../model/AccountDefinition";
import { Folder } from "../model/Folder";
import { SyncQueueItemPriority } from "../model/SyncQueueItemPriority";
import { TimeoutWait } from "@devopsplaybook.io/common-utils";
import { SyncEventHistoryGetRecent } from "./SyncEventHistory";
import {
  SyncFileCacheCleanUp,
  SyncFileCacheCheckAndQueueMissingThumbnailsAndPreviews,
} from "./SyncFileCache";
import { SyncQueueGetCounts, SyncQueueQueueItem } from "./SyncQueue";
import { OTelLogger, OTelMeter, OTelTracer } from "../OTelContext";
import { PlaceBackfillRun } from "../geo/PlaceBackfill";

const logger = OTelLogger().createModuleLogger("Scheduler");

let config: Config;

const OUTDATED_AGE = 7 * 24 * 3600 * 1000;
const FOLDERS_SYNC_SAMPLE_SIZE = 10;
let SOURCE_FETCH_FREQUENCY_DYNAMIC = 30 * 60 * 1000;

export async function SchedulerInit(context: Span, configIn: Config) {
  const span = OTelTracer().startSpan("Scheduler_init", context);
  config = configIn;

  // Prime count metrics at startup so gauges do not stay at 0 until the first full sync cycle.
  await SchedulerUpdateStats(span).catch((err) => {
    logger.error("Failed to initialize scheduler stats", err, span);
  });

  OTelMeter().createObservableGauge(
    "photos.files.counts",
    (observableResult) => {
      observableResult.observe(stats.nbFiles, { type: "files" });
      observableResult.observe(stats.nbFolders, { type: "folders" });
    },
    "Number of files",
  );
  OTelMeter().createObservableGauge(
    "photos.queue.counts",
    (observableResult) => {
      const syncCounts = SyncQueueGetCounts();
      syncCounts.forEach((syncCount) => {
        observableResult.observe(syncCount.count, { type: syncCount.type });
      });
    },
    "Size of the queue",
  );

  // Periodically refresh metric stats so gauges stay current between sync cycles.
  cron.schedule(config.CRON_METRIC_REFRESH, async () => {
    const cronSpan = OTelTracer().startSpan("SchedulerCronMetricRefresh");
    try {
      await SchedulerUpdateStats(cronSpan);
    } catch (err) {
      logger.error("Cron CRON_METRIC_REFRESH error", err, cronSpan);
    } finally {
      cronSpan.end();
    }
  });

  // Daily trash purge: permanently delete (cloud fileDelete) the files that
  // have been in the Trash longer than the retention window. Runs even when
  // background sync is disabled so trashed files never live forever.
  cron.schedule(config.CRON_TRASH_PURGE, async () => {
    const cronSpan = OTelTracer().startSpan("SchedulerCronTrashPurge");
    try {
      await SchedulerPurgeExpiredTrash(cronSpan);
    } catch (err) {
      logger.error("Cron CRON_TRASH_PURGE error", err, cronSpan);
    } finally {
      cronSpan.end();
    }
  });

  // Reverse-geocoding backfill: progressive place names for existing rows.
  // Kept outside the AUTO_SYNC guard so maintenance still runs on read-only
  // deployments, and started in the background so boot is not blocked.
  if (config.PLACE_BACKFILL_ENABLED) {
    cron.schedule(config.CRON_PLACE_BACKFILL, async () => {
      const cronSpan = OTelTracer().startSpan("SchedulerCronPlaceBackfill");
      try {
        await SchedulerRunPlaceBackfill(cronSpan);
      } catch (err) {
        logger.error("Cron CRON_PLACE_BACKFILL error", err, cronSpan);
      } finally {
        cronSpan.end();
      }
    });
    setImmediate(() => {
      const backfillSpan = OTelTracer().startSpan("SchedulerPlaceBackfill");
      SchedulerRunPlaceBackfill(backfillSpan)
        .catch((err) => {
          logger.error("Initial place backfill error", err, backfillSpan);
        })
        .finally(() => backfillSpan.end());
    });
  }

  if (config.AUTO_SYNC === false) {
    logger.info(
      "Automatic background sync disabled (AUTO_SYNC=N): scheduled sync and deep scan are not started",
      span,
    );
    span.end();
    return;
  }

  // Daily deep scan: refresh all folders, clean the cache and queue missing
  // thumbnails/previews.
  cron.schedule(config.CRON_SCAN_DEEP, async () => {
    const cronSpan = OTelTracer().startSpan("SchedulerCronScanDeep");
    try {
      await SchedulerRunDeepScan(cronSpan);
    } catch (err) {
      logger.error("Cron CRON_SCAN_DEEP error", err, cronSpan);
    } finally {
      cronSpan.end();
    }
  });

  SchedulerStartSchedule();
  span.end();
}

export async function SchedulerStartAccountSync(
  context: Span,
  accountDefinition: AccountDefinition,
) {
  const span = OTelTracer().startSpan("Scheduler_startAccountSync", context);
  const accountId = accountDefinition.id;
  const account = await AccountFactoryGetAccountImplementation(accountId);

  // Clean File without folders
  await FileDataDeleteNoFolder(span, accountId);

  // Ensure root folder
  const rootFolderCloud = await account.getFolderByPath(span, "/");
  const rootFolderKnown = await FolderDataGet(span, rootFolderCloud.id);
  if (!rootFolderKnown) {
    rootFolderCloud.dateSync = new Date(0);
    const storedRoot = await FolderDataAdd(span, rootFolderCloud);
    SyncQueueQueueItem(
      accountId,
      storedRoot.id,
      { folderId: storedRoot.id },
      "SyncInventorySyncFolder",
      SyncQueueItemPriority.NORMAL,
    );
  }

  const foldersToSync = await SchedulerCollectFoldersToSync(span, accountId);

  // Queue deduplicated folders
  for (const folder of foldersToSync.values()) {
    SyncQueueQueueItem(
      accountId,
      folder.id,
      { folderId: folder.id },
      "SyncInventorySyncFolder",
      SyncQueueItemPriority.NORMAL,
    );
  }

  span.end();
}

// Private Functions

async function SchedulerStartSchedule() {
  SOURCE_FETCH_FREQUENCY_DYNAMIC = config.SOURCE_FETCH_FREQUENCY;

  while (true) {
    const span = OTelTracer().startSpan("SchedulerStartSchedule");

    try {
      const accountDefinitions = await AccountDataList(span);
      for (const accountDefinition of accountDefinitions) {
        logger.info(`Start Sync of Account ${accountDefinition.name}`, span);
        await SchedulerStartAccountSync(span, accountDefinition).catch(
          (err) => {
            logger.error("Error Synchronizing Account", err, span);
          },
        );
      }

      const lastUpdates = await SyncEventHistoryGetRecent();
      if (
        lastUpdates.length === 0 ||
        lastUpdates[0].date <
          new Date(Date.now() - SOURCE_FETCH_FREQUENCY_DYNAMIC)
      ) {
        SOURCE_FETCH_FREQUENCY_DYNAMIC = Math.min(
          SOURCE_FETCH_FREQUENCY_DYNAMIC + config.SOURCE_FETCH_FREQUENCY,
          config.SOURCE_FETCH_FREQUENCY *
            config.SOURCE_FETCH_FREQUENCY_DYNAMIC_MAX_FACTOR,
        );
      } else {
        SOURCE_FETCH_FREQUENCY_DYNAMIC = config.SOURCE_FETCH_FREQUENCY;
      }
      logger.info(
        `Next Sync in ${SOURCE_FETCH_FREQUENCY_DYNAMIC / 60000} minutes`,
        span,
      );
      await SchedulerUpdateStats(span);
    } catch (err) {
      logger.error("Scheduler loop error", err, span);
    } finally {
      span.end();
    }

    await TimeoutWait(SOURCE_FETCH_FREQUENCY_DYNAMIC);
  }
}

// Guards against a manual run and the daily cron overlapping.
let deepScanRunning = false;

async function SchedulerRunDeepScan(context: Span) {
  if (deepScanRunning) {
    logger.info("Deep scan already running, skipping this run", context);
    return;
  }
  deepScanRunning = true;
  const span = OTelTracer().startSpan("SchedulerRunDeepScan", context);
  try {
    const accountDefinitions = await AccountDataList(span);
    for (const accountDefinition of accountDefinitions) {
      logger.info(`Deep scan for account ${accountDefinition.name}`, span);
      try {
        const account = await AccountFactoryGetAccountImplementation(
          accountDefinition.id,
        );

        // Clear the on-disk cache of stale entries
        await SyncFileCacheCleanUp(span, account);

        // Queue a sync for every known folder (deep scan)
        const folders = await FolderDataListForAccount(
          span,
          accountDefinition.id,
        );
        for (const folder of folders) {
          SyncQueueQueueItem(
            accountDefinition.id,
            folder.id,
            { folderId: folder.id },
            "SyncInventorySyncFolder",
            SyncQueueItemPriority.NORMAL,
          );
        }

        // Queue regeneration for any missing thumbnails and previews
        await SyncFileCacheCheckAndQueueMissingThumbnailsAndPreviews(
          span,
          accountDefinition.id,
        );
      } catch (err) {
        logger.error(
          `Error running deep scan for account ${accountDefinition.name}`,
          err,
          span,
        );
      }
    }
  } finally {
    deepScanRunning = false;
    span.end();
  }
}

async function SchedulerUpdateStats(context: Span) {
  const span = OTelTracer().startSpan("SchedulerUpdateStats", context);
  stats.nbFolders = await FolderDataGetCount(span);
  stats.nbFiles = await FileDataGetCount(span);
  span.end();
}

// Enqueues the cloud fileDelete operation for every file whose trash
// retention window has expired.
export async function SchedulerPurgeExpiredTrash(context: Span) {
  const span = OTelTracer().startSpan("SchedulerPurgeExpiredTrash", context);
  const cutoff = new Date(
    Date.now() - config.TRASH_RETENTION_DAYS * 24 * 3600 * 1000,
  ).toISOString();
  const expiredFiles = await FileDataListExpiredTrash(span, cutoff);
  for (const expiredFile of expiredFiles) {
    const fileId = expiredFile.id;
    logger.info(
      `Purging expired trash file ${expiredFile.accountId}: ${expiredFile.filename}`,
      span,
    );
    SyncQueueQueueItem(
      expiredFile.accountId,
      `fileDelete:${expiredFile.accountId}:${fileId}`,
      { fileId },
      "fileDelete",
      SyncQueueItemPriority.NORMAL,
      [fileId],
    );
  }
  span.end();
}

async function SchedulerCollectFoldersToSync(context: Span, accountId: string) {
  const [
    newestSyncedFolders,
    oldestSyncedFolders,
    outdatedFolders,
    newestUpdatedFolders,
  ] = await Promise.all([
    FolderDataGetNewestSync(context, accountId, FOLDERS_SYNC_SAMPLE_SIZE),
    FolderDataGetOldestSync(context, accountId, FOLDERS_SYNC_SAMPLE_SIZE),
    FolderDataGetOlderThan(
      context,
      accountId,
      new Date(Date.now() - OUTDATED_AGE),
    ),
    FolderDataGetNewstUpdate(context, accountId, FOLDERS_SYNC_SAMPLE_SIZE),
  ]);

  const foldersById = new Map<string, Folder>();
  for (const folder of newestSyncedFolders) {
    foldersById.set(folder.id, folder);
  }
  for (const folder of oldestSyncedFolders) {
    foldersById.set(folder.id, folder);
  }
  for (const folder of outdatedFolders) {
    foldersById.set(folder.id, folder);
  }
  for (const folder of newestUpdatedFolders) {
    foldersById.set(folder.id, folder);
  }

  return foldersById;
}

const stats = {
  nbFiles: 0,
  nbFolders: 0,
};

// Guards against the boot drain and the daily cron overlapping.
let placeBackfillRunning = false;

async function SchedulerRunPlaceBackfill(context: Span) {
  if (placeBackfillRunning) {
    logger.info("Place backfill already running, skipping this run", context);
    return;
  }
  placeBackfillRunning = true;
  try {
    const result = await PlaceBackfillRun(context, {
      batchSize: config.PLACE_BACKFILL_BATCH_SIZE,
    });
    logger.info(
      `Place backfill finished: ${result.processed} rows across ${result.accounts} account(s)`,
      context,
    );
  } finally {
    placeBackfillRunning = false;
  }
}
