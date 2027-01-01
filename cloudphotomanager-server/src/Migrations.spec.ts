import { Span } from "@opentelemetry/sdk-trace";
import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { StandardLogger, StandardTracer } from "@devopsplaybook.io/otel-utils";
import {
  LOGIN_CODES_DDL_SQLITE,
  SqlDbUtilsExecSQL,
  SqlDbUtilsGetDatabase,
  SqlDbUtilsInit,
  SqlDbUtilsQuerySQL,
  SqlDbUtilsSetOTel,
} from "@devopsplaybook.io/common-utils";

// The real migration directory shipped with the server.
const realSqlDir = path.resolve(__dirname, "../sql");

const NEW_INDEXES = [
  "files_accountId_hash",
  "folders_accountId_folderpath_unique",
  "files_accountId_folderId",
];

function dbVersion(): number | null {
  const rows = SqlDbUtilsQuerySQL(
    undefined,
    "SELECT MAX(CAST(value AS INTEGER)) as maxVersion FROM metadata WHERE type='db_version'",
  );
  if (rows.length === 0 || rows[0].maxVersion === null) {
    return null;
  }
  return Number(rows[0].maxVersion);
}

function existingIndexes(): string[] {
  return SqlDbUtilsQuerySQL(
    undefined,
    `SELECT name FROM sqlite_master WHERE type='index' AND name IN (${NEW_INDEXES.map(() => "?").join(", ")})`,
    NEW_INDEXES,
  ).map((row) => row.name);
}

function closeCurrentDb(): void {
  const db = SqlDbUtilsGetDatabase() as unknown as
    | { close: () => void }
    | undefined;
  try {
    db?.close();
  } catch {
    // already closed
  }
}

describe("SQL migrations", () => {
  let tracer: StandardTracer;
  let span: Span;
  let baseDir: string;
  let dataDir: string;
  let sqlDir: string;

  beforeEach(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpm-migrations-spec-"));
    dataDir = path.join(baseDir, "data");
    sqlDir = path.join(baseDir, "sql");
    await fs.ensureDir(dataDir);
    await fs.ensureDir(sqlDir);
    tracer = new StandardTracer({
      SERVICE_ID: "cloudphotomanager-server-test",
      VERSION: "0.0.0",
    });
    SqlDbUtilsSetOTel(tracer, new StandardLogger());
    span = tracer.startSpan("Migrations.spec");
  });

  afterEach(async () => {
    closeCurrentDb();
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it("migrates a pre-init-0007 database at boot and stays idempotent", async () => {
    // Simulate the existing production DB: every migration except 0007+.
    const files = (await fs.readdir(realSqlDir))
      .filter((name) => {
        const match = /^init-(\d+)\.sql$/.exec(name);
        return match !== null && Number(match[1]) < 7;
      })
      .sort();
    for (const name of files) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(6);
    expect(existingIndexes()).toEqual([]);

    // Boot with init-0007.sql, init-0008.sql and init-0009.sql present: the
    // three indexes, the shares table and the favorite/trash columns are
    // created once.
    await fs.copy(
      path.join(realSqlDir, "init-0007.sql"),
      path.join(sqlDir, "init-0007.sql"),
    );
    await fs.copy(
      path.join(realSqlDir, "init-0008.sql"),
      path.join(sqlDir, "init-0008.sql"),
    );
    await fs.copy(
      path.join(realSqlDir, "init-0009.sql"),
      path.join(sqlDir, "init-0009.sql"),
    );
    await fs.copy(
      path.join(realSqlDir, "init-0010.sql"),
      path.join(sqlDir, "init-0010.sql"),
    );
    await fs.copy(
      path.join(realSqlDir, "init-0011.sql"),
      path.join(sqlDir, "init-0011.sql"),
    );
    await fs.copy(
      path.join(realSqlDir, "init-0012.sql"),
      path.join(sqlDir, "init-0012.sql"),
    );
    closeCurrentDb();
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(12);
    expect(existingIndexes().sort()).toEqual([...NEW_INDEXES].sort());
    const trashColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('files') WHERE name IN ('favorite', 'trashed', 'dateTrashed')",
    ).map((row) => row.name);
    expect(trashColumns.sort()).toEqual(["dateTrashed", "favorite", "trashed"]);
    const userColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('users') WHERE name = 'tokenVersion'",
    ).map((row) => row.name);
    expect(userColumns).toEqual(["tokenVersion"]);
    const queueColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('sync_queue') WHERE name = 'dateStarted'",
    ).map((row) => row.name);
    expect(queueColumns).toEqual(["dateStarted"]);

    // A third boot re-applies nothing (idempotent re-run).
    const appliedLogBefore = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM metadata WHERE type='db_version'",
    );
    closeCurrentDb();
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(12);
    expect(existingIndexes().sort()).toEqual([...NEW_INDEXES].sort());
    const appliedLogAfter = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM metadata WHERE type='db_version'",
    );
    expect(appliedLogAfter[0].count).toBe(appliedLogBefore[0].count);
  });

  it("creates the init-0007 indexes on a fresh install", async () => {
    const files = (await fs.readdir(realSqlDir)).filter((name) =>
      /^init-\d+\.sql$/.test(name),
    );
    for (const name of files.sort()) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(21);
    expect(existingIndexes().sort()).toEqual([...NEW_INDEXES].sort());
    const ftsTables = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM sqlite_master WHERE type='table' AND name = 'files_fts'",
    ).map((row) => row.name);
    expect(ftsTables).toEqual(["files_fts"]);
    const ftsTriggers = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM sqlite_master WHERE type='trigger' " +
        "AND name IN ('files_fts_ai', 'files_fts_ad', 'files_fts_au') ORDER BY name",
    ).map((row) => row.name);
    expect(ftsTriggers).toEqual([
      "files_fts_ad",
      "files_fts_ai",
      "files_fts_au",
    ]);
    const enrichmentColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('files') WHERE name IN ('enrichmentStatus', 'lastEnrichmentError', 'lastEnrichmentAttempt', 'enrichmentFailCount')",
    ).map((row) => row.name);
    expect(enrichmentColumns.sort()).toEqual([
      "enrichmentFailCount",
      "enrichmentStatus",
      "lastEnrichmentAttempt",
      "lastEnrichmentError",
    ]);
    const placeColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('files') WHERE name IN " +
        "('placeCountry', 'placeCountryCode', 'placeRegion', 'placeCity', 'placeStatus')",
    )
      .map((row) => row.name)
      .sort();
    expect(placeColumns).toEqual([
      "placeCity",
      "placeCountry",
      "placeCountryCode",
      "placeRegion",
      "placeStatus",
    ]);
    const placeIndexes = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN " +
        "('files_accountId_placeStatus', 'files_accountId_place') ORDER BY name",
    ).map((row) => row.name);
    expect(placeIndexes).toEqual([
      "files_accountId_place",
      "files_accountId_placeStatus",
    ]);
    const geoColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_xinfo('files') WHERE name IN ('geoLat', 'geoLon') ORDER BY name",
    ).map((row) => row.name);
    expect(geoColumns).toEqual(["geoLat", "geoLon"]);
    const geoIndexes = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM sqlite_master WHERE type='index' AND name = 'files_accountId_geo'",
    ).map((row) => row.name);
    expect(geoIndexes).toEqual(["files_accountId_geo"]);
    const ignoreColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('duplicate_ignores')",
    ).map((row) => row.name);
    expect(ignoreColumns.sort()).toEqual([
      "accountId",
      "dateIgnored",
      "hash",
      "info",
      "userId",
    ]);
    const ignorePk = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('duplicate_ignores') WHERE pk > 0 ORDER BY pk",
    ).map((row) => row.name);
    expect(ignorePk).toEqual(["accountId", "hash"]);
    const ignoreIndex = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM sqlite_master WHERE type='index' AND name = 'duplicate_ignores_accountId_dateIgnored'",
    );
    expect(ignoreIndex.length).toBe(1);

    const albumColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('albums') ORDER BY name",
    ).map((row) => row.name);
    expect(albumColumns).toEqual([
      "accountId",
      "coverFileId",
      "dateCreated",
      "dateUpdated",
      "id",
      "info",
      "name",
      "orderMode",
      "ownerUserId",
    ]);
    const albumItemColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('album_items') ORDER BY name",
    ).map((row) => row.name);
    expect(albumItemColumns).toEqual([
      "albumId",
      "dateAdded",
      "fileId",
      "position",
    ]);
    const albumItemPk = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('album_items') WHERE pk > 0 ORDER BY pk",
    ).map((row) => row.name);
    expect(albumItemPk).toEqual(["albumId", "fileId"]);
    const shareColumns = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM pragma_table_info('shares') WHERE name IN " +
        "('scope', 'albumId', 'fileId', 'lastAccessDate', 'ownerUserId', 'tokenMode') ORDER BY name",
    ).map((row) => row.name);
    expect(shareColumns).toEqual([
      "albumId",
      "fileId",
      "lastAccessDate",
      "ownerUserId",
      "scope",
      "tokenMode",
    ]);
    const shareDefaults = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name, dflt_value FROM pragma_table_info('shares') WHERE name IN ('scope', 'tokenMode') ORDER BY name",
    );
    expect(shareDefaults).toEqual([
      { name: "scope", dflt_value: "'folder'" },
      { name: "tokenMode", dflt_value: "'random'" },
    ]);
    const newIndexes = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN " +
        "('albums_account', 'album_items_album', 'album_items_file', 'shares_account') ORDER BY name",
    ).map((row) => row.name);
    expect(newIndexes).toEqual([
      "album_items_album",
      "album_items_file",
      "albums_account",
      "shares_account",
    ]);
  });

  it("init-0012 dedupes duplicate folders, repoints references and adds the unique index", async () => {
    // Boot at 0011, then seed the legacy state init-0012 has to repair.
    const files = (await fs.readdir(realSqlDir))
      .filter((name) => {
        const match = /^init-(\d+)\.sql$/.exec(name);
        return match !== null && Number(match[1]) < 12;
      })
      .sort();
    for (const name of files) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(11);

    const accountId = "account-dedupe";
    SqlDbUtilsExecSQL(
      undefined,
      "INSERT INTO accounts (id, name, rootpath, info, infoPrivate) VALUES (?, ?, ?, ?, ?)",
      [accountId, "Test", "/", "{}", "{}"],
    );
    // Two rows for the same (accountId, folderpath): the canonical one keeps
    // the lowest rowid (inserted first).
    const canonicalId = "folder-canonical";
    const duplicateId = "folder-duplicate";
    for (const [folderId, idCloud] of [
      [canonicalId, "/cloud/2023"],
      [duplicateId, "/cloud/2023-legacy"],
    ]) {
      SqlDbUtilsExecSQL(
        undefined,
        "INSERT INTO folders (id, idCloud, accountId, folderpath, dateSync, dateUpdated, info) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
          folderId,
          idCloud,
          accountId,
          "/2023",
          new Date().toISOString(),
          new Date().toISOString(),
          "{}",
        ],
      );
    }
    // One file under each duplicate folder id, a share on the duplicate and a
    // permission grant on the duplicate: all must be repointed.
    for (const [fileId, folderId] of [
      ["file-canonical", canonicalId],
      ["file-duplicate", duplicateId],
    ]) {
      SqlDbUtilsExecSQL(
        undefined,
        "INSERT INTO files (id, idCloud, accountId, folderId, filename, dateSync, dateUpdated, dateMedia, hash, info, metadata) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        [
          fileId,
          `/cloud/2023/${fileId}.jpg`,
          accountId,
          folderId,
          `${fileId}.jpg`,
          new Date().toISOString(),
          new Date().toISOString(),
          new Date().toISOString(),
          "hash",
          "{}",
          "{}",
        ],
      );
    }
    SqlDbUtilsExecSQL(
      undefined,
      "INSERT INTO shares (id, accountId, folderId, tokenHash, dateCreated, info) VALUES (?, ?, ?, ?, ?, ?)",
      [
        "share-dedupe",
        accountId,
        duplicateId,
        "tokenhash",
        new Date().toISOString(),
        "{}",
      ],
    );
    SqlDbUtilsExecSQL(
      undefined,
      "INSERT INTO users_permissions (id, userId, info) VALUES (?, ?, ?)",
      [
        "perm-dedupe",
        "user-dedupe",
        JSON.stringify({
          isAdmin: false,
          folders: [
            { folderId: canonicalId, scope: "read" },
            { folderId: duplicateId, scope: "write" },
          ],
        }),
      ],
    );

    // Apply init-0012: duplicates are merged onto the canonical row.
    closeCurrentDb();
    await fs.copy(
      path.join(realSqlDir, "init-0012.sql"),
      path.join(sqlDir, "init-0012.sql"),
    );
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(12);
    expect(existingIndexes().sort()).toEqual([...NEW_INDEXES].sort());

    const folderRows = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT id FROM folders WHERE accountId = ?",
      [accountId],
    );
    expect(folderRows.map((row) => row.id)).toEqual([canonicalId]);
    const fileFolders = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT id, folderId FROM files WHERE accountId = ? ORDER BY id",
      [accountId],
    );
    expect(fileFolders).toEqual([
      { id: "file-canonical", folderId: canonicalId },
      { id: "file-duplicate", folderId: canonicalId },
    ]);
    const shareFolders = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT folderId FROM shares WHERE id = ?",
      ["share-dedupe"],
    );
    expect(shareFolders[0].folderId).toBe(canonicalId);
    const permRows = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT info FROM users_permissions WHERE id = ?",
      ["perm-dedupe"],
    );
    const permInfo = JSON.parse(permRows[0].info);
    expect(permInfo.folders).toEqual([
      { folderId: canonicalId, scope: "read" },
      { folderId: canonicalId, scope: "write" },
    ]);

    // Re-boot: the migration does not run again and nothing is lost.
    const folderCountBefore = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM folders",
    );
    closeCurrentDb();
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(12);
    const folderCountAfter = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM folders",
    );
    expect(folderCountAfter[0].count).toBe(folderCountBefore[0].count);
  });

  it("init-0013 moves legacy enrichment failures off the media counters and backfills filename keywords", async () => {
    // Boot at 0012, then seed the legacy state init-0013 has to repair.
    const files = (await fs.readdir(realSqlDir))
      .filter((name) => {
        const match = /^init-(\d+)\.sql$/.exec(name);
        return match !== null && Number(match[1]) < 13;
      })
      .sort();
    for (const name of files) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(12);

    const insertFile =
      "INSERT INTO files (id, idCloud, accountId, folderId, filename, dateSync, dateUpdated, dateMedia, hash, info, metadata, keywords, syncFailCount, lastSyncError, lastSyncAttempt) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
    const now = new Date().toISOString();
    // Legacy enrichment failure: retry cap reached, no keywords persisted.
    SqlDbUtilsExecSQL(undefined, insertFile, [
      "file-legacy-failed",
      "/cloud/legacy/Beach.JPG",
      "acct-enrichment",
      "folder-1",
      "Beach.JPG",
      now,
      now,
      now,
      "hash",
      "{}",
      "{}",
      null,
      5,
      "syncPhotoKeyWords Failed: Unauthorized access to file",
      now,
    ]);
    // Successful enrichment: keywords already persisted.
    SqlDbUtilsExecSQL(undefined, insertFile, [
      "file-already-ok",
      "/cloud/ok/Dog.png",
      "acct-enrichment",
      "folder-1",
      "Dog.png",
      now,
      now,
      now,
      "hash",
      "{}",
      "{}",
      "dog golden retriever",
      0,
      null,
      null,
    ]);
    // Never attempted image: pending after the migration, filename backfilled.
    SqlDbUtilsExecSQL(undefined, insertFile, [
      "file-pending",
      "/cloud/new/New.PNG",
      "acct-enrichment",
      "folder-1",
      "New.PNG",
      now,
      now,
      now,
      "hash",
      "{}",
      "{}",
      null,
      0,
      null,
      null,
    ]);
    // Videos are not enrichment targets.
    SqlDbUtilsExecSQL(undefined, insertFile, [
      "file-video",
      "/cloud/video/Clip.MP4",
      "acct-enrichment",
      "folder-1",
      "Clip.MP4",
      now,
      now,
      now,
      "hash",
      "{}",
      "{}",
      null,
      0,
      null,
      null,
    ]);

    closeCurrentDb();
    await fs.copy(
      path.join(realSqlDir, "init-0013.sql"),
      path.join(sqlDir, "init-0013.sql"),
    );
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(13);

    const rows = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT id, keywords, syncFailCount, lastSyncError, enrichmentStatus, lastEnrichmentError, enrichmentFailCount " +
        "FROM files WHERE accountId = ? ORDER BY id",
      ["acct-enrichment"],
    );
    const byId = new Map(rows.map((row) => [row.id, row]));

    const failed = byId.get("file-legacy-failed");
    expect(failed.enrichmentStatus).toBe("failed");
    expect(failed.lastEnrichmentError).toContain("syncPhotoKeyWords Failed");
    expect(failed.enrichmentFailCount).toBe(5);
    expect(failed.syncFailCount).toBe(0);
    expect(failed.lastSyncError).toBeNull();
    expect(failed.keywords).toBe("beach.jpg");

    expect(byId.get("file-already-ok").enrichmentStatus).toBe("ok");
    expect(byId.get("file-already-ok").keywords).toBe("dog golden retriever");

    const pending = byId.get("file-pending");
    expect(pending.enrichmentStatus).toBe("pending");
    expect(pending.keywords).toBe("new.png");

    const video = byId.get("file-video");
    expect(video.enrichmentStatus).toBeNull();
    expect(video.keywords).toBeNull();

    // Re-boot: the migration does not run again.
    const appliedLogBefore = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM metadata WHERE type='db_version'",
    );
    closeCurrentDb();
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(13);
    const appliedLogAfter = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM metadata WHERE type='db_version'",
    );
    expect(appliedLogAfter[0].count).toBe(appliedLogBefore[0].count);
  });

  it("init-0014 persists duplicate ignores across a re-init", async () => {
    const files = (await fs.readdir(realSqlDir)).filter((name) =>
      /^init-\d+\.sql$/.test(name),
    );
    for (const name of files.sort()) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(21);

    SqlDbUtilsExecSQL(
      undefined,
      "INSERT INTO duplicate_ignores (accountId, hash, dateIgnored, userId, info) VALUES (?, ?, ?, ?, ?)",
      ["acct-ignore", "hash-ignore", new Date().toISOString(), "user-1", "{}"],
    );
    // Repeated insert of the same key is a no-op (composite primary key).
    SqlDbUtilsExecSQL(
      undefined,
      "INSERT INTO duplicate_ignores (accountId, hash, dateIgnored, userId, info) VALUES (?, ?, ?, ?, ?) " +
        "ON CONFLICT (accountId, hash) DO NOTHING",
      ["acct-ignore", "hash-ignore", new Date().toISOString(), "user-1", "{}"],
    );

    const appliedLogBefore = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM metadata WHERE type='db_version'",
    );
    closeCurrentDb();
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(21);

    const rows = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT hash FROM duplicate_ignores WHERE accountId = ?",
      ["acct-ignore"],
    );
    expect(rows.map((row) => row.hash)).toEqual(["hash-ignore"]);
    // The migration did not run a second time.
    const appliedLogAfter = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM metadata WHERE type='db_version'",
    );
    expect(appliedLogAfter[0].count).toBe(appliedLogBefore[0].count);
  });

  it("init-0017 creates the login-code table and ships the library DDL verbatim", async () => {
    const files = (await fs.readdir(realSqlDir)).filter((name) =>
      /^init-\d+\.sql$/.test(name),
    );
    for (const name of files.sort()) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(21);

    const tables = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM sqlite_master WHERE type='table' AND name='users_login_codes'",
    ).map((row) => row.name);
    expect(tables).toEqual(["users_login_codes"]);

    const indexes = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT name FROM sqlite_master WHERE type='index' AND name IN " +
        "('users_login_codes_code_hash', 'users_login_codes_status_expires', " +
        "'users_login_codes_previous_code_hash', 'users_login_codes_created_at') ORDER BY name",
    ).map((row) => row.name);
    expect(indexes).toEqual([
      "users_login_codes_code_hash",
      "users_login_codes_created_at",
      "users_login_codes_previous_code_hash",
      "users_login_codes_status_expires",
    ]);

    const migration = fs.readFileSync(
      path.join(realSqlDir, "init-0017.sql"),
      "utf8",
    );
    expect(migration).toContain(LOGIN_CODES_DDL_SQLITE);
  });

  it("init-0019 adds the rotation-grace index to a database that predates it", async () => {
    // Simulate a deployment recorded at 0018 whose login-code table was built by
    // the previous DDL, i.e. without the previousCodeHash index.
    const files = (await fs.readdir(realSqlDir)).filter((name) => {
      const match = /^init-(\d+)\.sql$/.exec(name);
      return match !== null && Number(match[1]) < 19;
    });
    for (const name of files.sort()) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(18);
    SqlDbUtilsExecSQL(
      undefined,
      'DROP INDEX IF EXISTS "users_login_codes_previous_code_hash"',
    );
    expect(
      SqlDbUtilsQuerySQL(
        undefined,
        "SELECT name FROM sqlite_master WHERE type='index' AND name='users_login_codes_previous_code_hash'",
      ),
    ).toEqual([]);

    closeCurrentDb();
    await fs.copy(
      path.join(realSqlDir, "init-0019.sql"),
      path.join(sqlDir, "init-0019.sql"),
    );
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(19);
    expect(
      SqlDbUtilsQuerySQL(
        undefined,
        "SELECT name FROM sqlite_master WHERE type='index' AND name='users_login_codes_previous_code_hash'",
      ).map((row) => row.name),
    ).toEqual(["users_login_codes_previous_code_hash"]);
    // Additive: the indexes the previous DDL created are untouched.
    expect(
      SqlDbUtilsQuerySQL(
        undefined,
        "SELECT name FROM sqlite_master WHERE type='index' AND name IN " +
          "('users_login_codes_code_hash', 'users_login_codes_status_expires') ORDER BY name",
      ).map((row) => row.name),
    ).toEqual([
      "users_login_codes_code_hash",
      "users_login_codes_status_expires",
    ]);
  });

  it("init-0020 adds the cleanup index to a database that predates it", async () => {
    // Simulate a deployment recorded at 0019 whose login-code table was built by
    // the 2.18.x DDL, i.e. without the createdAt index.
    const files = (await fs.readdir(realSqlDir)).filter((name) => {
      const match = /^init-(\d+)\.sql$/.exec(name);
      return match !== null && Number(match[1]) < 20;
    });
    for (const name of files.sort()) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(19);
    SqlDbUtilsExecSQL(
      undefined,
      'DROP INDEX IF EXISTS "users_login_codes_created_at"',
    );
    expect(
      SqlDbUtilsQuerySQL(
        undefined,
        "SELECT name FROM sqlite_master WHERE type='index' AND name='users_login_codes_created_at'",
      ),
    ).toEqual([]);

    closeCurrentDb();
    await fs.copy(
      path.join(realSqlDir, "init-0020.sql"),
      path.join(sqlDir, "init-0020.sql"),
    );
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(20);
    expect(
      SqlDbUtilsQuerySQL(
        undefined,
        "SELECT name FROM sqlite_master WHERE type='index' AND name='users_login_codes_created_at'",
      ).map((row) => row.name),
    ).toEqual(["users_login_codes_created_at"]);
    // Additive: the indexes the previous DDL created are untouched.
    expect(
      SqlDbUtilsQuerySQL(
        undefined,
        "SELECT name FROM sqlite_master WHERE type='index' AND name IN " +
          "('users_login_codes_code_hash', 'users_login_codes_status_expires', " +
          "'users_login_codes_previous_code_hash') ORDER BY name",
      ).map((row) => row.name),
    ).toEqual([
      "users_login_codes_code_hash",
      "users_login_codes_previous_code_hash",
      "users_login_codes_status_expires",
    ]);
  });

  it("init-0021 adds geo generated columns and index to a database that predates it", async () => {
    const files = (await fs.readdir(realSqlDir)).filter((name) => {
      const match = /^init-(\d+)\.sql$/.exec(name);
      return match !== null && Number(match[1]) < 21;
    });
    for (const name of files.sort()) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(20);

    const now = new Date().toISOString();
    const insertFile =
      "INSERT INTO files " +
      "(id, idCloud, accountId, folderId, filename, dateSync, dateUpdated, dateMedia, hash, info, metadata) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
    const seed = (id: string, info: string) => {
      SqlDbUtilsExecSQL(undefined, insertFile, [
        id,
        `/cloud/geo/${id}`,
        "acct-geo",
        "folder-1",
        `${id}.jpg`,
        now,
        now,
        now,
        `hash-${id}`,
        info,
        "{}",
      ]);
    };
    seed(
      "geo-decimal",
      JSON.stringify({
        exif: { GPSInfo: { GPSLatitudeDecimal: 12.5, GPSLongitudeDecimal: -45.25 } },
      }),
    );
    seed(
      "geo-dms",
      JSON.stringify({
        exif: {
          GPSInfo: {
            GPSLatitude: [48, 51, 24],
            GPSLatitudeRef: "N",
            GPSLongitude: [2, 21, 7],
            GPSLongitudeRef: "E",
          },
        },
      }),
    );
    seed(
      "geo-dms-sw",
      JSON.stringify({
        exif: {
          GPSInfo: {
            GPSLatitude: [33, 52, 8],
            GPSLatitudeRef: "S",
            GPSLongitude: [151, 12, 34],
            GPSLongitudeRef: "W",
          },
        },
      }),
    );
    seed("geo-missing", JSON.stringify({ exif: {} }));
    seed(
      "geo-partial",
      JSON.stringify({
        exif: { GPSInfo: { GPSLatitudeDecimal: 10 } },
      }),
    );
    seed("geo-malformed", "{not json");
    seed("geo-empty", "");
    seed("geo-json-null", "null");

    closeCurrentDb();
    await fs.copy(
      path.join(realSqlDir, "init-0021.sql"),
      path.join(sqlDir, "init-0021.sql"),
    );
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(21);

    const rows = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT id, geoLat, geoLon FROM files ORDER BY id",
    );
    const byId = new Map(rows.map((row: any) => [row.id, row]));
    expect(byId.get("geo-decimal").geoLat).toBeCloseTo(12.5);
    expect(byId.get("geo-decimal").geoLon).toBeCloseTo(-45.25);
    expect(byId.get("geo-dms").geoLat).toBeCloseTo(48 + 51 / 60 + 24 / 3600);
    expect(byId.get("geo-dms").geoLon).toBeCloseTo(2 + 21 / 60 + 7 / 3600);
    expect(byId.get("geo-dms-sw").geoLat).toBeCloseTo(
      -(33 + 52 / 60 + 8 / 3600),
    );
    expect(byId.get("geo-dms-sw").geoLon).toBeCloseTo(
      -(151 + 12 / 60 + 34 / 3600),
    );
    for (const id of [
      "geo-missing",
      "geo-partial",
      "geo-malformed",
      "geo-empty",
      "geo-json-null",
    ]) {
      expect(byId.get(id).geoLat).toBeNull();
      expect(byId.get(id).geoLon).toBeNull();
    }

    expect(
      SqlDbUtilsQuerySQL(
        undefined,
        "SELECT name FROM sqlite_master WHERE type='index' AND name='files_accountId_geo'",
      ).map((row) => row.name),
    ).toEqual(["files_accountId_geo"]);

    const planRows = SqlDbUtilsQuerySQL(
      undefined,
      "EXPLAIN QUERY PLAN SELECT id FROM files WHERE accountId = ? AND geoLat BETWEEN ? AND ? AND geoLon BETWEEN ? AND ?",
      ["acct-geo", -90, 90, -180, 180],
    );
    const detail = planRows.map((row: any) => row.detail).join(" | ");
    expect(detail).toContain("files_accountId_geo");

    const appliedLogBefore = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM metadata WHERE type='db_version'",
    );
    closeCurrentDb();
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(21);
    const appliedLogAfter = SqlDbUtilsQuerySQL(
      undefined,
      "SELECT COUNT(*) as count FROM metadata WHERE type='db_version'",
    );
    expect(appliedLogAfter[0].count).toBe(appliedLogBefore[0].count);
  });

  it("init-0018 builds the FTS index over existing rows and keeps it in sync", async () => {
    // Boot at 0017 without the FTS migration, then seed rows the rebuild has
    // to pick up.
    const files = (await fs.readdir(realSqlDir))
      .filter((name) => {
        const match = /^init-(\d+)\.sql$/.exec(name);
        return match !== null && Number(match[1]) < 18;
      })
      .sort();
    for (const name of files) {
      await fs.copy(path.join(realSqlDir, name), path.join(sqlDir, name));
    }
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(17);

    const now = new Date().toISOString();
    const insertFile =
      "INSERT INTO files " +
      "(id, idCloud, accountId, folderId, filename, dateSync, dateUpdated, dateMedia, hash, info, metadata, " +
      "keywords, placeCountry, placeCountryCode, placeRegion, placeCity, placeStatus) " +
      "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
    SqlDbUtilsExecSQL(undefined, insertFile, [
      "file-fts-beach",
      "/cloud/fts/Beach.jpg",
      "acct-fts",
      "folder-1",
      "Beach.jpg",
      now,
      now,
      now,
      "hash-1",
      "{}",
      "{}",
      "beach.jpg sand beach brittany",
      "France",
      "FR",
      "Bretagne",
      "Rennes",
      "ok",
    ]);
    SqlDbUtilsExecSQL(undefined, insertFile, [
      "file-fts-mountain",
      "/cloud/fts/Mountain.jpg",
      "acct-fts",
      "folder-1",
      "Mountain.jpg",
      now,
      now,
      now,
      "hash-2",
      "{}",
      "{}",
      "mountain.jpg mountain",
      null,
      null,
      null,
      null,
      null,
    ]);

    closeCurrentDb();
    await fs.copy(
      path.join(realSqlDir, "init-0018.sql"),
      path.join(sqlDir, "init-0018.sql"),
    );
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    expect(dbVersion()).toBe(18);

    const searchFts = (query: string): string[] =>
      SqlDbUtilsQuerySQL(
        undefined,
        "SELECT id FROM files WHERE rowid IN " +
          "(SELECT rowid FROM files_fts WHERE files_fts MATCH ?) ORDER BY id",
        [query],
      ).map((row) => row.id);

    // Substring, mid-word and case-insensitive matching over the rebuilt index.
    expect(searchFts('"britt"')).toEqual(["file-fts-beach"]);
    expect(searchFts('"ittan"')).toEqual(["file-fts-beach"]);
    expect(searchFts('"REN"')).toEqual(["file-fts-beach"]);

    // Raw UPDATE / DELETE prove the maintenance triggers keep the index current.
    SqlDbUtilsExecSQL(
      undefined,
      "UPDATE files SET keywords = 'cruise.jpg cruise normandy' WHERE id = 'file-fts-beach'",
    );
    expect(searchFts('"britt"')).toEqual([]);
    expect(searchFts('"norman"')).toEqual(["file-fts-beach"]);
    SqlDbUtilsExecSQL(
      undefined,
      "DELETE FROM files WHERE id = 'file-fts-mountain'",
    );
    expect(searchFts('"mounta"')).toEqual([]);
  });
});
