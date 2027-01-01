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
import { OTelSetTracer, OTelTracer } from "../OTelContext";
import { AccountDataAdd, AccountDataDelete, AccountDataGet, AccountDataUpdate } from "./AccountData";
import {
  FolderDataAdd,
  FolderDataCacheCountsFlush,
  FolderDataGet,
  FolderDataListCountsForAccount,
  FolderDataListForAccount,
  FolderDataRefreshCacheFolders,
} from "../folders/FolderData";
import { FileDataAdd, FileDataGet } from "../files/FileData";
import { ShareDataCreate } from "../shares/ShareData";
import { AccountDefinition } from "../model/AccountDefinition";
import { Folder } from "../model/Folder";
import { File } from "../model/File";

jest.mock("@devopsplaybook.io/common-utils", () => {
  const actual = jest.requireActual("@devopsplaybook.io/common-utils");
  return {
    ...actual,
    SqlDbUtilsQuerySQL: jest.fn(actual.SqlDbUtilsQuerySQL),
  };
});

jest.mock("../analysis/AnalysisImages", () => ({
  AnalysisImagesGetLabels: jest.fn().mockResolvedValue([]),
  AnalysisImagesInit: jest.fn(),
  AnalysisImagesIsModelError: jest.fn(() => false),
}));

const queryMock = SqlDbUtilsQuerySQL as unknown as jest.Mock;

describe("AccountDataDelete", () => {
  let span: Span;
  let baseDir: string;
  let dataDir: string;
  const sqlDir = path.resolve(__dirname, "../../sql");

  beforeAll(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpm-account-data-"));
    dataDir = path.join(baseDir, "data");
    await fs.ensureDir(dataDir);

    const tracer = new StandardTracer({
      SERVICE_ID: "cloudphotomanager-server-test",
      VERSION: "0.0.0",
    });
    OTelSetTracer(tracer);
    SqlDbUtilsSetOTel(tracer, new StandardLogger());
    span = OTelTracer().startSpan("AccountData.spec");
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
  });

  afterAll(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  function countRows(table: string, accountId: string): number {
    const rows = SqlDbUtilsQuerySQL(
      span,
      `SELECT COUNT(*) as count FROM ${table} WHERE accountId = ?`,
      [accountId],
    );
    return rows[0].count;
  }

  async function seedAccount(
    name: string,
  ): Promise<{
    account: AccountDefinition;
    folder: Folder;
    file: File;
    albumId: string;
  }> {
    const account = new AccountDefinition();
    account.name = name;
    account.rootpath = path.join(baseDir, "cloud", name);
    account.info = { type: "localDrive" };
    account.infoPrivate = {};
    await AccountDataAdd(span, account);

    const folder = new Folder(account.id, "/photos");
    folder.idCloud = path.join(account.rootpath, "photos");
    folder.dateSync = new Date();
    folder.dateUpdated = new Date();
    await FolderDataAdd(span, folder);

    const file = new File(account.id, folder.id, "photo.jpg");
    file.idCloud = path.join(folder.idCloud, "photo.jpg");
    file.hash = "hash";
    file.dateSync = new Date();
    file.dateUpdated = new Date();
    file.dateMedia = new Date();
    await FileDataAdd(span, file);

    await ShareDataCreate(span, account.id, folder.id);

    const albumId = `album-${account.id}`;
    const now = new Date().toISOString();
    SqlDbUtilsExecSQL(
      span,
      "INSERT INTO albums (id, accountId, name, coverFileId, orderMode, dateCreated, dateUpdated, info) VALUES (?, ?, ?, ?, 'capture', ?, ?, '{}')",
      [albumId, account.id, "Photos", file.id, now, now],
    );
    SqlDbUtilsExecSQL(
      span,
      "INSERT INTO album_items (albumId, fileId, position, dateAdded) VALUES (?, ?, 1, ?)",
      [albumId, file.id, now],
    );

    // Seed an account-owned cache subtree (plus a nested file).
    const cacheDir = path.join(dataDir, "cache", account.id, "a", "b");
    await fs.ensureDir(cacheDir);
    await fs.writeFile(path.join(cacheDir, "thumbnail.webp"), "cached");

    return { account, folder, file, albumId };
  }

  function countAlbumItems(albumId: string): number {
    return SqlDbUtilsQuerySQL(
      span,
      "SELECT COUNT(*) as count FROM album_items WHERE albumId = ?",
      [albumId],
    )[0].count;
  }

  it("cascades files, folders, shares and the cache subtree of one account only", async () => {
    const target = await seedAccount("delete-me");
    const survivor = await seedAccount("keep-me");

    expect(countRows("shares", target.account.id)).toBe(1);

    await AccountDataDelete(span, target.account.id, dataDir);

    await expect(AccountDataGet(span, target.account.id)).rejects.toThrow(
      "Account Not Found",
    );
    expect(countRows("files", target.account.id)).toBe(0);
    expect(countRows("folders", target.account.id)).toBe(0);
    expect(countRows("shares", target.account.id)).toBe(0);
    expect(countRows("albums", target.account.id)).toBe(0);
    expect(countAlbumItems(target.albumId)).toBe(0);
    expect(await FolderDataGet(span, target.folder.id)).toBeNull();
    expect(await FileDataGet(span, target.file.id)).toBeNull();
    expect(fs.existsSync(path.join(dataDir, "cache", target.account.id))).toBe(
      false,
    );

    // The other account and its cache are untouched.
    expect((await AccountDataGet(span, survivor.account.id)).name).toBe(
      "keep-me",
    );
    expect(countRows("files", survivor.account.id)).toBe(1);
    expect(countRows("folders", survivor.account.id)).toBe(1);
    expect(countRows("shares", survivor.account.id)).toBe(1);
    expect(countRows("albums", survivor.account.id)).toBe(1);
    expect(countAlbumItems(survivor.albumId)).toBe(1);
    expect(
      fs.existsSync(path.join(dataDir, "cache", survivor.account.id)),
    ).toBe(true);
  });

  it("tolerates a missing cache directory", async () => {
    const account = await seedAccount("no-cache");
    await fs.remove(path.join(dataDir, "cache", account.account.id));

    await expect(
      AccountDataDelete(span, account.account.id, dataDir),
    ).resolves.toBeUndefined();
    expect(countRows("files", account.account.id)).toBe(0);
  });

  it("refreshes only the updated or added account and forgets a deleted account", async () => {
    async function createCachedAccount(
      name: string,
      folderpath: string,
    ): Promise<AccountDefinition> {
      const account = new AccountDefinition();
      account.name = name;
      account.rootpath = path.join(baseDir, "cloud", name);
      account.info = { type: "localDrive" };
      account.infoPrivate = {};
      await AccountDataAdd(span, account);
      const folder = new Folder(account.id, folderpath);
      folder.idCloud = path.join(account.rootpath, folderpath);
      folder.dateSync = new Date();
      folder.dateUpdated = new Date();
      await FolderDataAdd(span, folder);
      return account;
    }

    const accountA = await createCachedAccount("cache-acct-a", "/a");
    const accountB = await createCachedAccount("cache-acct-b", "/b");
    await FolderDataCacheCountsFlush();
    await FolderDataRefreshCacheFolders(span);
    const aFoldersBefore = await FolderDataListForAccount(span, accountA.id, true);
    const aCountsBefore = await FolderDataListCountsForAccount(span, accountA.id, true);
    const bFoldersBefore = await FolderDataListForAccount(span, accountB.id, true);
    const bCountsBefore = await FolderDataListCountsForAccount(span, accountB.id, true);
    expect(aFoldersBefore).toHaveLength(1);
    expect(bFoldersBefore).toHaveLength(1);

    // AccountDataUpdate refreshes only the updated account.
    queryMock.mockClear();
    accountB.name = "cache-acct-b-updated";
    await AccountDataUpdate(span, accountB);
    expect(queryMock.mock.calls).toHaveLength(2);
    expect(
      queryMock.mock.calls.some(
        (call: any[]) =>
          typeof call[1] === "string" &&
          call[1].includes("SELECT * FROM folders WHERE accountId = ?"),
      ),
    ).toBe(true);
    expect(
      queryMock.mock.calls.some(
        (call: any[]) =>
          typeof call[1] === "string" &&
          call[1].includes("GROUP BY folderId"),
      ),
    ).toBe(true);
    for (const call of queryMock.mock.calls) {
      expect(call[2]?.[0]).toBe(accountB.id);
    }
    expect(await FolderDataListForAccount(span, accountA.id, true)).toBe(
      aFoldersBefore,
    );
    expect(await FolderDataListCountsForAccount(span, accountA.id, true)).toBe(
      aCountsBefore,
    );
    expect(await FolderDataListForAccount(span, accountB.id, true)).not.toBe(
      bFoldersBefore,
    );
    expect(await FolderDataListCountsForAccount(span, accountB.id, true)).not.toBe(
      bCountsBefore,
    );

    // AccountDataAdd refreshes only the new account.
    queryMock.mockClear();
    const accountC = new AccountDefinition();
    accountC.name = "cache-acct-c";
    accountC.rootpath = path.join(baseDir, "cloud", "cache-acct-c");
    accountC.info = { type: "localDrive" };
    accountC.infoPrivate = {};
    await AccountDataAdd(span, accountC);
    expect(queryMock.mock.calls).toHaveLength(2);
    for (const call of queryMock.mock.calls) {
      expect(call[2]?.[0]).toBe(accountC.id);
    }
    const cFolders = await FolderDataListForAccount(span, accountC.id, true);
    const cCounts = await FolderDataListCountsForAccount(span, accountC.id, true);
    expect(Array.isArray(cFolders)).toBe(true);
    expect(Array.isArray(cCounts)).toBe(true);
    expect(await FolderDataListForAccount(span, accountA.id, true)).toBe(
      aFoldersBefore,
    );
    expect(await FolderDataListForAccount(span, accountB.id, true)).not.toBe(
      bFoldersBefore,
    );

    // AccountDataDelete removes the account from both caches without queries.
    const bFoldersCurrent = await FolderDataListForAccount(span, accountB.id, true);
    const bCountsCurrent = await FolderDataListCountsForAccount(
      span,
      accountB.id,
      true,
    );
    queryMock.mockClear();
    await AccountDataDelete(span, accountB.id);
    expect(queryMock.mock.calls).toHaveLength(0);
    expect(await FolderDataListForAccount(span, accountB.id, true)).toBeUndefined();
    expect(
      await FolderDataListCountsForAccount(span, accountB.id, true),
    ).toBeUndefined();
    expect(bFoldersCurrent).toBeDefined();
    expect(bCountsCurrent).toBeDefined();
    expect(await FolderDataListForAccount(span, accountA.id, true)).toBe(
      aFoldersBefore,
    );
    expect(await FolderDataListForAccount(span, accountC.id, true)).toBe(cFolders);
    expect(await FolderDataListCountsForAccount(span, accountC.id, true)).toBe(
      cCounts,
    );
  });

  it("deletes the database rows when no dataDir is provided", async () => {
    const account = await seedAccount("no-data-dir");

    await expect(
      AccountDataDelete(span, account.account.id),
    ).resolves.toBeUndefined();
    expect(countRows("files", account.account.id)).toBe(0);
    // The cache directory is left in place when the caller did not provide
    // its location.
    expect(
      fs.existsSync(path.join(dataDir, "cache", account.account.id)),
    ).toBe(true);
  });
});
