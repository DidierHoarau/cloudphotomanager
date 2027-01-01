import { StandardMeter, StandardTracer } from "@devopsplaybook.io/otel-utils";
import { StandardTracerFastifyRegisterHooks } from "@devopsplaybook.io/otel-utils-fastify";
import type { FastifyCookieOptions } from "@fastify/cookie";
import cookie from "@fastify/cookie";
import cors from "@fastify/cors";
import fastifyWebsocket from "@fastify/websocket";
import Fastify from "fastify";
import { watchFile } from "fs-extra";
import * as path from "path";
import { AnalysisImagesInit } from "./analysis/AnalysisImages";
import { AnalysisRoutes } from "./analysis/AnalysisRoutes";
import { SearchRoutes } from "./analysis/SearchRoutes";
import { MemoriesRoutes } from "./analysis/MemoriesRoutes";
import { Config } from "./Config";
import { CorsPolicyOriginsParse } from "./CorsPolicy";
import { FileDataInit } from "./files/FileData";
import { FileRoutes } from "./files/FileRoutes";
import { RoutesFileOperationsDelete } from "./files/RoutesFileOperationsDelete";
import { RoutesFileOperationsDownload } from "./files/RoutesFileOperationsDownload";
import { RoutesFileOperationsFavorite } from "./files/RoutesFileOperationsFavorite";
import { RoutesFileOperationsFolderMove } from "./files/RoutesFileOperationsFolderMove";
import { RoutesFileOperationsRebuildCache } from "./files/RoutesFileOperationsRebuildCache";
import { RoutesFileOperationsRename } from "./files/RoutesFileOperationsRename";
import { TrashRoutes } from "./files/TrashRoutes";
import { FolderDataInit } from "./folders/FolderData";
import { SchedulerInit } from "./sync/Scheduler";
import { ShareRoutes, ShareRoutesPublic } from "./shares/ShareRoutes";
import { ShareDataInit } from "./shares/ShareData";
import { ShareManagementRoutes } from "./shares/ShareManagementRoutes";
import { AlbumRoutes } from "./albums/AlbumRoutes";
import { SyncFileCacheInit } from "./sync/SyncFileCache";
import { SyncNotificationsInit } from "./sync/SyncNotifications";
import { SyncRoutes } from "./sync/SyncRoutes";
import { SyncEnrichmentRoutes } from "./sync/SyncEnrichmentRoutes";
import { EnrichmentRuntimeInit } from "./sync/EnrichmentRuntime";
import { AuthInit } from "./users/Auth";
import { LoginCodesMount } from "./users/LoginCodes";
import { UserRoutes } from "./users/UserRoutes";
import { MediaSigningInit } from "./media/MediaSigning";
import { MediaRoutes } from "./media/MediaRoutes";
import {
  OTelLogger,
  OTelSetMeter,
  OTelSetTracer,
  OTelTracer,
} from "./OTelContext";
import { AccountRoutes } from "./accounts/AccountRoutes";
import { FolderRoutes } from "./folders/FolderRoutes";
import { TimelineRoutes } from "./folders/TimelineRoutes";
import { SyncQueueInit } from "./sync/SyncQueue";
import { SyncFailuresInit } from "./sync/SyncFailures";
import { SyncFailureRoutes } from "./sync/SyncFailureRoutes";
import {
  SqlDbUtilsSetOTel,
  SqlDbUtilsInit,
} from "@devopsplaybook.io/common-utils";

const logger = OTelLogger().createModuleLogger("App");

logger.info("====== Starting CloudPhotoManager Server ======");

Promise.resolve().then(async () => {
  //
  const config = new Config();
  await config.reload();
  watchFile(config.CONFIG_FILE, () => {
    logger.info(`Config updated: ${config.CONFIG_FILE}`);
    config.reload();
    EnrichmentRuntimeInit(config);
  });

  OTelSetTracer(new StandardTracer(config));
  OTelSetMeter(new StandardMeter(config));
  OTelLogger().initOTel(config);
  SqlDbUtilsSetOTel(OTelTracer(), OTelLogger());

  const span = OTelTracer().startSpan("init");

  EnrichmentRuntimeInit(config);
  await SqlDbUtilsInit(span, config, path.resolve(__dirname, "../sql"));
  await SyncQueueInit(span);
  await SyncFailuresInit(span);
  await SyncFileCacheInit(span, config);
  SyncNotificationsInit(span, config);
  await AuthInit(span, config);
  ShareDataInit(span, config);
  MediaSigningInit(span, config);
  await FileDataInit(span, config);
  await FolderDataInit(span);
  await SchedulerInit(span, config);
  await AnalysisImagesInit(span, config);

  span.end();

  // API

  // Only the bundled nginx (same container, loopback) may set
  // X-Forwarded-For; client-supplied values stay untrusted.
  const fastify = Fastify({ trustProxy: "loopback" });

  fastify.register(fastifyWebsocket);

  // CORS is disabled by default (the bundled web is same-origin). Only an
  // explicit origin allowlist enables it; "*" is rejected because requests
  // carry credentials.
  const corsOrigins = CorsPolicyOriginsParse(config.CORS_POLICY_ORIGIN);
  if (corsOrigins.length > 0) {
    fastify.register(cors, {
      origin: corsOrigins,
      methods: "GET,PUT,POST,DELETE",
      credentials: true,
    });
  } else if (String(config.CORS_POLICY_ORIGIN || "").trim().length > 0) {
    logger.warn("CORS_POLICY_ORIGIN wildcard ignored; CORS disabled");
  }
  fastify.register(cookie, {
    secret: config.JWT_KEY,
    parseOptions: {},
  } as FastifyCookieOptions);

  StandardTracerFastifyRegisterHooks(fastify, OTelTracer(), OTelLogger(), {
    // Media URLs carry signatures and public share URLs carry a token; keep
    // both out of the spans.
    ignoreList: ["GET-/api/status", "GET-/api/media", "GET-/api/share"],
  });

  fastify.register(new UserRoutes(config).getRoutes, {
    prefix: "/api/users",
  });

  // Cross-device "login with a code". Read at boot: enabling/disabling needs a
  // restart; when off the routes do not exist at all. The approved poll
  // response sets the same httpOnly session cookie as the password login.
  await LoginCodesMount(fastify, config);

  fastify.register(new AccountRoutes(config.DATA_DIR).getRoutes, {
    prefix: "/api/accounts",
  });

  fastify.register(new FileRoutes(config).getRoutes, {
    prefix: "/api/files",
  });

  fastify.register(new FolderRoutes().getRoutes, {
    prefix: "/api/accounts/:accountId/folders",
  });

  fastify.register(new RoutesFileOperationsDelete().getRoutes, {
    prefix: "/api/accounts/:accountId/files/batch/operations/fileDelete",
  });

  fastify.register(new RoutesFileOperationsFavorite().getRoutes, {
    prefix: "/api/accounts/:accountId/files/batch/operations/fileFavorite",
  });

  fastify.register(new TrashRoutes(config).getRoutes, {
    prefix: "/api/accounts/:accountId/trash",
  });

  fastify.register(new TimelineRoutes().getRoutes, {
    prefix: "/api/accounts/:accountId/timeline",
  });

  fastify.register(new RoutesFileOperationsFolderMove().getRoutes, {
    prefix: "/api/accounts/:accountId/files/batch/operations/folderMove",
  });

  fastify.register(new RoutesFileOperationsRename().getRoutes, {
    prefix: "/api/accounts/:accountId/files/batch/operations/fileRename",
  });

  fastify.register(new RoutesFileOperationsRebuildCache().getRoutes, {
    prefix: "/api/accounts/:accountId/files/batch/operations/fileCacheRebuild",
  });

  fastify.register(new RoutesFileOperationsDownload().getRoutes, {
    prefix: "/api/accounts/:accountId/files/batch/operations/fileDownload",
  });

  fastify.register(new ShareRoutes().getRoutes, {
    prefix: "/api/accounts/:accountId/folders/:folderId/share",
  });

  fastify.register(new ShareRoutesPublic().getRoutes, {
    prefix: "/api/share",
  });

  fastify.register(new AlbumRoutes().getRoutes, {
    prefix: "/api/accounts/:accountId/albums",
  });

  fastify.register(new ShareManagementRoutes().getRoutes, {
    prefix: "/api/shares",
  });

  fastify.register(new SearchRoutes().getRoutes, {
    prefix: "/api/accounts/:accountId/files/search",
  });

  fastify.register(new MemoriesRoutes().getRoutes, {
    prefix: "/api/accounts/:accountId/memories",
  });

  fastify.register(new AnalysisRoutes().getRoutes, {
    prefix: "/api/accounts/:accountId/analysis",
  });

  fastify.register(new SyncRoutes().getRoutes, {
    prefix: "/api/sync",
  });

  fastify.register(new SyncFailureRoutes().getRoutes, {
    prefix: "/api/sync/failures",
  });

  fastify.register(new SyncEnrichmentRoutes().getRoutes, {
    prefix: "/api/sync",
  });

  fastify.register(new MediaRoutes(config).getRoutes, {
    prefix: "/api/media",
  });

  fastify.get("/api/status", async () => {
    return { started: true };
  });

  fastify.listen({ port: config.API_PORT, host: "0.0.0.0" }, (err) => {
    if (err) {
      process.exit(1);
    }
    logger.info("API Listening");
  });
});
