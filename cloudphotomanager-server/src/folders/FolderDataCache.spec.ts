import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { Span } from "@opentelemetry/sdk-trace";
import { StandardLogger, StandardTracer } from "@devopsplaybook.io/otel-utils";
import {
  SqlDbUtilsInit,
  SqlDbUtilsQuerySQL,
  SqlDbUtilsSetOTel,
} from "@devopsplaybook.io/common-utils";
import { OTelSetTracer, OTelTracer } from "../OTelContext";
import { Folder } from "../model/Folder";

jest.mock("@devopsplaybook.io/common-utils", () => {
  const actual = jest.requireActual("@devopsplaybook.io/common-utils");
  return {
    ...actual,
    SqlDbUtilsQuerySQL: jest.fn(actual.SqlDbUtilsQuerySQL),
  };
});

const queryMock = SqlDbUtilsQuerySQL as unknown as jest.Mock;

describe("FolderData per-account cache refresh", () => {
  const sqlDir = path.resolve(__dirname, "../../sql");
  const accountA = "cache-isolation-a";
  const accountB = "cache-isolation-b";
  let span: Span;
  let baseDir: string;
  let folderData: typeof import("./FolderData");

  function makeFolder(accountId: string, folderpath: string): Folder {
    const folder = new Folder(accountId, folderpath);
    folder.idCloud = `/cloud${folderpath}`;
    folder.dateSync = new Date();
    folder.dateUpdated = new Date();
    return folder;
  }

  beforeAll(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpm-folder-cache-"));
    const dataDir = path.join(baseDir, "data");
    await fs.ensureDir(dataDir);
    const tracer = new StandardTracer({
      SERVICE_ID: "cloudphotomanager-server-test",
      VERSION: "0.0.0",
    });
    OTelSetTracer(tracer);
    SqlDbUtilsSetOTel(tracer, new StandardLogger());
    span = OTelTracer().startSpan("FolderDataCache.spec");
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
    folderData = await import("./FolderData");
    await folderData.FolderDataAdd(span, makeFolder(accountA, "/a"));
    await folderData.FolderDataAdd(span, makeFolder(accountB, "/b"));
    await folderData.FolderDataCacheCountsFlush();
  });

  afterAll(async () => {
    await fs.remove(baseDir);
  });

  it("refreshes only the dirty account and leaves other cached arrays untouched", async () => {
    const aFoldersBefore = await folderData.FolderDataListForAccount(
      span,
      accountA,
      true,
    );
    const aCountsBefore = await folderData.FolderDataListCountsForAccount(
      span,
      accountA,
      true,
    );
    const bFoldersBefore = await folderData.FolderDataListForAccount(
      span,
      accountB,
      true,
    );
    const bCountsBefore = await folderData.FolderDataListCountsForAccount(
      span,
      accountB,
      true,
    );
    expect(aFoldersBefore).toHaveLength(1);
    expect(bFoldersBefore).toHaveLength(1);

    await folderData.FolderDataAdd(span, makeFolder(accountA, "/a/new"));
    queryMock.mockClear();
    await folderData.FolderDataCacheCountsFlush();

    expect(queryMock.mock.calls).toHaveLength(2);
    const folderListQueries = queryMock.mock.calls.filter(
      (call: any[]) =>
        typeof call[1] === "string" &&
        call[1].includes("SELECT * FROM folders WHERE accountId = ?"),
    );
    const countQueries = queryMock.mock.calls.filter(
      (call: any[]) =>
        typeof call[1] === "string" && call[1].includes("GROUP BY folderId"),
    );
    expect(folderListQueries).toHaveLength(1);
    expect(countQueries).toHaveLength(1);
    for (const call of queryMock.mock.calls) {
      expect(call[2]?.[0]).toBe(accountA);
    }

    const aFoldersAfter = await folderData.FolderDataListForAccount(
      span,
      accountA,
      true,
    );
    const aCountsAfter = await folderData.FolderDataListCountsForAccount(
      span,
      accountA,
      true,
    );
    expect(aFoldersAfter).not.toBe(aFoldersBefore);
    expect(aFoldersAfter.map((folder: any) => folder.folderpath).sort()).toEqual(
      ["/a", "/a/new"],
    );
    expect(aCountsAfter).not.toBe(aCountsBefore);
    expect(await folderData.FolderDataListForAccount(span, accountB, true)).toBe(
      bFoldersBefore,
    );
    expect(
      await folderData.FolderDataListCountsForAccount(span, accountB, true),
    ).toBe(bCountsBefore);
  });

  it("coalesces counts refresh for only the dirty account", async () => {
    const aFoldersBefore = await folderData.FolderDataListForAccount(
      span,
      accountA,
      true,
    );
    const aCountsBefore = await folderData.FolderDataListCountsForAccount(
      span,
      accountA,
      true,
    );
    const bFoldersBefore = await folderData.FolderDataListForAccount(
      span,
      accountB,
      true,
    );
    const bCountsBefore = await folderData.FolderDataListCountsForAccount(
      span,
      accountB,
      true,
    );

    queryMock.mockClear();
    folderData.FolderDataCacheCountsMarkDirty(accountA);
    folderData.FolderDataCacheCountsMarkDirty(accountA);
    await folderData.FolderDataCacheCountsFlush();

    expect(queryMock.mock.calls).toHaveLength(1);
    expect(queryMock.mock.calls[0][1]).toContain("GROUP BY folderId");
    expect(queryMock.mock.calls[0][2]?.[0]).toBe(accountA);
    expect(
      await folderData.FolderDataListCountsForAccount(span, accountA, true),
    ).not.toBe(aCountsBefore);
    expect(await folderData.FolderDataListForAccount(span, accountA, true)).toBe(
      aFoldersBefore,
    );
    expect(await folderData.FolderDataListForAccount(span, accountB, true)).toBe(
      bFoldersBefore,
    );
    expect(
      await folderData.FolderDataListCountsForAccount(span, accountB, true),
    ).toBe(bCountsBefore);
  });
});
