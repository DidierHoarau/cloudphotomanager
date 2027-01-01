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

jest.mock("@devopsplaybook.io/common-utils", () => {
  const actual = jest.requireActual("@devopsplaybook.io/common-utils");
  return {
    ...actual,
    SqlDbUtilsQuerySQL: jest.fn(actual.SqlDbUtilsQuerySQL),
    SqlDbUtilsExecSQL: jest.fn(actual.SqlDbUtilsExecSQL),
  };
});

import {
  AlbumDataItemsMove,
  AlbumDataItemsOrderedIds,
  AlbumDataSetOrderModeManual,
} from "./AlbumData";

const queryMock = SqlDbUtilsQuerySQL as unknown as jest.Mock;
const execMock = SqlDbUtilsExecSQL as unknown as jest.Mock;

function execCallsMatching(fragment: string): any[] {
  return execMock.mock.calls.filter(
    (call: any[]) => typeof call[1] === "string" && call[1].includes(fragment),
  );
}

describe("AlbumData ordering", () => {
  let span: Span;
  let baseDir: string;
  let dataDir: string;
  const sqlDir = path.resolve(__dirname, "../../sql");

  interface SeedItem {
    id: string;
    folderId?: string;
    position: number;
    dateMedia?: string;
    trashed?: number;
  }

  function seedAlbum(
    albumId: string,
    accountId: string,
    orderMode: "capture" | "manual",
    items: SeedItem[],
  ): void {
    const now = new Date().toISOString();
    SqlDbUtilsExecSQL(
      span,
      "INSERT INTO albums (id, accountId, name, coverFileId, orderMode, dateCreated, dateUpdated, info) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, '{}')",
      [albumId, accountId, `Album ${albumId}`, null, orderMode, now, now],
    );
    for (const item of items) {
      const folderId = item.folderId ?? "folder-allowed";
      SqlDbUtilsExecSQL(
        span,
        "INSERT INTO files (id, idCloud, accountId, folderId, filename, dateSync, dateUpdated, dateMedia, hash, info, metadata, trashed) " +
          "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}', '{}', ?)",
        [
          item.id,
          `/cloud/${item.id}`,
          accountId,
          folderId,
          `${item.id}.jpg`,
          now,
          now,
          item.dateMedia ?? "2024-01-01T00:00:00.000Z",
          `hash-${item.id}`,
          item.trashed ?? 0,
        ],
      );
      SqlDbUtilsExecSQL(
        span,
        "INSERT INTO album_items (albumId, fileId, position, dateAdded) VALUES (?, ?, ?, ?)",
        [albumId, item.id, item.position, now],
      );
    }
  }

  async function positionsFor(
    albumId: string,
  ): Promise<{ fileId: string; position: number }[]> {
    const rows = await SqlDbUtilsQuerySQL(
      span,
      "SELECT fileId, position FROM album_items WHERE albumId = ? ORDER BY fileId",
      [albumId],
    );
    return rows.map((row: any) => ({
      fileId: row.fileId,
      position: Number(row.position),
    }));
  }

  beforeAll(async () => {
    baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpm-albumdata-spec-"));
    dataDir = path.join(baseDir, "data");
    const tracer = new StandardTracer({
      SERVICE_ID: "cloudphotomanager-server-test",
      VERSION: "0.0.0",
    });
    OTelSetTracer(tracer);
    SqlDbUtilsSetOTel(tracer, new StandardLogger());
    span = OTelTracer().startSpan("AlbumData.spec");
    await fs.ensureDir(dataDir);
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
  });

  afterAll(() => {
    fs.rmSync(baseDir, { recursive: true, force: true });
  });

  it("moves items earlier and later in a manual album", async () => {
    const accountId = "acct-manual";
    const albumId = "album-manual";
    seedAlbum(albumId, accountId, "manual", [
      { id: "m-a", position: 1 },
      { id: "m-b", position: 2 },
      { id: "m-c", position: 3 },
      { id: "m-d", position: 4 },
    ]);

    expect(
      await AlbumDataItemsMove(
        span,
        albumId,
        accountId,
        "manual",
        "m-a",
        "earlier",
        null,
      ),
    ).toBe(false);
    expect(
      await AlbumDataItemsMove(
        span,
        albumId,
        accountId,
        "manual",
        "m-d",
        "later",
        null,
      ),
    ).toBe(false);
    expect(
      await AlbumDataItemsOrderedIds(
        span,
        albumId,
        accountId,
        "manual",
        null,
      ),
    ).toEqual(["m-a", "m-b", "m-c", "m-d"]);

    expect(
      await AlbumDataItemsMove(
        span,
        albumId,
        accountId,
        "manual",
        "m-b",
        "earlier",
        null,
      ),
    ).toBe(true);
    expect(
      await AlbumDataItemsOrderedIds(
        span,
        albumId,
        accountId,
        "manual",
        null,
      ),
    ).toEqual(["m-b", "m-a", "m-c", "m-d"]);

    expect(
      await AlbumDataItemsMove(
        span,
        albumId,
        accountId,
        "manual",
        "m-d",
        "earlier",
        null,
      ),
    ).toBe(true);
    expect(
      await AlbumDataItemsOrderedIds(
        span,
        albumId,
        accountId,
        "manual",
        null,
      ),
    ).toEqual(["m-b", "m-a", "m-d", "m-c"]);

    expect(
      await AlbumDataItemsMove(
        span,
        albumId,
        accountId,
        "manual",
        "m-b",
        "later",
        null,
      ),
    ).toBe(true);
    expect(
      await AlbumDataItemsOrderedIds(
        span,
        albumId,
        accountId,
        "manual",
        null,
      ),
    ).toEqual(["m-a", "m-b", "m-d", "m-c"]);

    expect(
      await AlbumDataItemsMove(
        span,
        albumId,
        accountId,
        "manual",
        "m-d",
        "later",
        null,
      ),
    ).toBe(true);
    expect(
      await AlbumDataItemsOrderedIds(
        span,
        albumId,
        accountId,
        "manual",
        null,
      ),
    ).toEqual(["m-a", "m-b", "m-c", "m-d"]);
    expect(await positionsFor(albumId)).toEqual([
      { fileId: "m-a", position: 1 },
      { fileId: "m-b", position: 2 },
      { fileId: "m-c", position: 3 },
      { fileId: "m-d", position: 4 },
    ]);
  });

  it("switches a capture-mode album to manual on a move and renumbers visible items", async () => {
    const accountId = "acct-capture";
    const earlierAlbum = "album-capture-earlier";
    seedAlbum(earlierAlbum, accountId, "capture", [
      { id: "c1-oldest", position: 99, dateMedia: "2024-01-01T00:00:00.000Z" },
      { id: "c1-newest", position: 1, dateMedia: "2024-03-01T00:00:00.000Z" },
      { id: "c1-middle", position: 50, dateMedia: "2024-02-01T00:00:00.000Z" },
    ]);
    // Capture order (newest first): newest, middle, oldest.
    expect(
      await AlbumDataItemsMove(
        span,
        earlierAlbum,
        accountId,
        "capture",
        "c1-oldest",
        "earlier",
        null,
      ),
    ).toBe(true);
    expect(
      await AlbumDataItemsOrderedIds(
        span,
        earlierAlbum,
        accountId,
        "manual",
        null,
      ),
    ).toEqual(["c1-newest", "c1-oldest", "c1-middle"]);
    expect(await positionsFor(earlierAlbum)).toEqual([
      { fileId: "c1-middle", position: 3 },
      { fileId: "c1-newest", position: 1 },
      { fileId: "c1-oldest", position: 2 },
    ]);
    const albumRows = await SqlDbUtilsQuerySQL(
      span,
      "SELECT orderMode FROM albums WHERE id = ?",
      [earlierAlbum],
    );
    expect(albumRows[0].orderMode).toBe("manual");

    const laterAlbum = "album-capture-later";
    seedAlbum(laterAlbum, accountId, "capture", [
      { id: "c2-oldest", position: 3, dateMedia: "2024-01-01T00:00:00.000Z" },
      { id: "c2-newest", position: 1, dateMedia: "2024-03-01T00:00:00.000Z" },
      { id: "c2-middle", position: 2, dateMedia: "2024-02-01T00:00:00.000Z" },
    ]);
    expect(
      await AlbumDataItemsMove(
        span,
        laterAlbum,
        accountId,
        "capture",
        "c2-newest",
        "later",
        null,
      ),
    ).toBe(true);
    expect(
      await AlbumDataItemsOrderedIds(
        span,
        laterAlbum,
        accountId,
        "manual",
        null,
      ),
    ).toEqual(["c2-middle", "c2-newest", "c2-oldest"]);
    expect(await positionsFor(laterAlbum)).toEqual([
      { fileId: "c2-middle", position: 1 },
      { fileId: "c2-newest", position: 2 },
      { fileId: "c2-oldest", position: 3 },
    ]);
  });

  it("ignores trashed and out-of-grant items and keeps their positions", async () => {
    const accountId = "acct-gaps";
    const albumId = "album-gaps";
    seedAlbum(albumId, accountId, "manual", [
      { id: "v1", position: 10 },
      { id: "t1", position: 20, trashed: 1 },
      { id: "u1", position: 30, folderId: "folder-other" },
      { id: "v2", position: 40 },
    ]);

    expect(
      await AlbumDataItemsMove(
        span,
        albumId,
        accountId,
        "manual",
        "v1",
        "later",
        ["folder-allowed"],
      ),
    ).toBe(true);
    expect(
      await AlbumDataItemsOrderedIds(
        span,
        albumId,
        accountId,
        "manual",
        ["folder-allowed"],
      ),
    ).toEqual(["v2", "v1"]);
    expect(await positionsFor(albumId)).toEqual([
      { fileId: "t1", position: 20 },
      { fileId: "u1", position: 30 },
      { fileId: "v1", position: 2 },
      { fileId: "v2", position: 1 },
    ]);
  });

  it("updates a dense manual move with one album_items statement", async () => {
    const accountId = "acct-stmt-manual";
    const albumId = "album-stmt-manual";
    const items: SeedItem[] = [];
    for (let index = 0; index < 200; index++) {
      items.push({
        id: `stmt-${String(index).padStart(3, "0")}`,
        position: index + 1,
      });
    }
    seedAlbum(albumId, accountId, "manual", items);

    queryMock.mockClear();
    execMock.mockClear();
    const moved = await AlbumDataItemsMove(
      span,
      albumId,
      accountId,
      "manual",
      "stmt-000",
      "later",
      null,
    );
    expect(moved).toBe(true);
    expect(execCallsMatching("UPDATE album_items")).toHaveLength(1);
    expect(execCallsMatching("UPDATE albums")).toHaveLength(1);
    expect(execCallsMatching("UPDATE album_items")[0][1]).toContain(
      "CASE fileId",
    );
    expect(queryMock.mock.calls).toHaveLength(1);
  });

  it("normalizes a capture-mode album with one album_items statement per move and switch", async () => {
    const accountId = "acct-stmt-capture";
    const albumId = "album-stmt-capture";
    const items: SeedItem[] = [];
    for (let index = 0; index < 200; index++) {
      items.push({
        id: `cap-${String(index).padStart(3, "0")}`,
        position: 200 - index,
        dateMedia: new Date(
          Date.UTC(2024, 0, 1) + index * 60_000,
        ).toISOString(),
      });
    }
    seedAlbum(albumId, accountId, "capture", items);

    queryMock.mockClear();
    execMock.mockClear();
    const moved = await AlbumDataItemsMove(
      span,
      albumId,
      accountId,
      "capture",
      "cap-000",
      "earlier",
      null,
    );
    expect(moved).toBe(true);
    expect(execCallsMatching("UPDATE album_items")).toHaveLength(1);
    expect(execCallsMatching("UPDATE albums")).toHaveLength(1);
    expect(execCallsMatching("UPDATE album_items")[0][1]).toContain(
      "json_each",
    );
    // One loader query for the visible rows.
    expect(queryMock.mock.calls).toHaveLength(1);
  });

  it("sets an album to manual with one album_items statement", async () => {
    const accountId = "acct-stmt-mode";
    const albumId = "album-stmt-mode";
    const items: SeedItem[] = [];
    for (let index = 0; index < 200; index++) {
      items.push({
        id: `mode-${String(index).padStart(3, "0")}`,
        position: 1,
        dateMedia: new Date(
          Date.UTC(2024, 1, 1) + index * 60_000,
        ).toISOString(),
      });
    }
    seedAlbum(albumId, accountId, "capture", items);

    execMock.mockClear();
    await AlbumDataSetOrderModeManual(span, albumId);
    expect(execCallsMatching("UPDATE album_items")).toHaveLength(1);
    expect(execCallsMatching("UPDATE albums")).toHaveLength(1);
    const ordered = await AlbumDataItemsOrderedIds(
      span,
      albumId,
      accountId,
      "manual",
      null,
    );
    expect(ordered[0]).toBe("mode-199");
    expect(await positionsFor(albumId)).toEqual(
      Array.from({ length: 200 }, (_, index) => ({
        fileId: `mode-${String(index).padStart(3, "0")}`,
        position: 200 - index,
      })),
    );
  });
});
