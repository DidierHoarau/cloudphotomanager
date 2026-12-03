import * as fs from "fs-extra";
import * as os from "os";
import * as path from "path";
import { Span } from "@opentelemetry/sdk-trace";
import { StandardLogger, StandardTracer } from "@devopsplaybook.io/otel-utils";
import {
  SqlDbUtilsExecSQL,
  SqlDbUtilsInit,
  SqlDbUtilsSetOTel,
} from "@devopsplaybook.io/common-utils";
import { OTelSetTracer, OTelTracer } from "../OTelContext";
import { File } from "../model/File";
import {
  FileDataAdd,
  FileDataDelete,
  FileDataUpdateKeywords,
  FileDataUpdatePlace,
} from "../files/FileData";
import {
  DUPLICATES_MAX_GROUPS,
  DUPLICATES_MAX_ROWS,
  SEARCH_LABELS_MAX,
  SEARCH_MAX_RESULTS,
  SEARCH_PLACES_MAX,
  SearchDataAggregateByGeoGrid,
  SearchDataCountFiles,
  SearchDataListAccountDuplicates,
  SearchDataListAccountLabels,
  SearchDataListAccountPlaces,
  SearchDataListFiles,
  SearchSortNormalize,
} from "./SearchData";

describe("SearchData limits", () => {
  let span: Span;
  let dataDir: string;
  const sqlDir = path.resolve(__dirname, "../../sql");

  interface FileRow {
    id: string;
    folderId: string;
    hash: string;
    dateMedia: string;
    filename?: string;
    keywords?: string;
    size?: number;
    place?: {
      country?: string;
      countryCode?: string;
      region?: string;
      city?: string;
    };
  }

  function insertFiles(accountId: string, rows: FileRow[]): void {
    const batchSize = 500;
    for (let start = 0; start < rows.length; start += batchSize) {
      const batch = rows.slice(start, start + batchSize);
      const placeholders = batch
        .map(() => "(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .join(", ");
      const params: any[] = [];
      for (const row of batch) {
        params.push(
          row.id,
          `cloud/${row.id}`,
          accountId,
          row.filename ?? `${row.id}.jpg`,
          row.folderId,
          row.hash,
          row.dateMedia,
          row.dateMedia,
          row.dateMedia,
          JSON.stringify(row.size !== undefined ? { size: row.size } : {}),
          "{}",
          row.keywords ?? null,
          row.place?.country ?? null,
          row.place?.countryCode ?? null,
          row.place?.region ?? null,
          row.place?.city ?? null,
          row.place ? "ok" : null,
        );
      }
      SqlDbUtilsExecSQL(
        span,
        "INSERT INTO files (id, idCloud, accountId, filename, folderId, hash, dateUpdated, dateSync, dateMedia, info, metadata, keywords, placeCountry, placeCountryCode, placeRegion, placeCity, placeStatus) " +
          `VALUES ${placeholders}`,
        params,
      );
    }
  }

  function insertFolders(
    accountId: string,
    rows: { id: string; folderpath: string }[],
  ): void {
    for (const row of rows) {
      SqlDbUtilsExecSQL(
        span,
        "INSERT INTO folders (id, idCloud, accountId, folderpath, dateSync, dateUpdated, info) VALUES (?, ?, ?, ?, ?, ?, ?)",
        [
          row.id,
          `cloud/${row.folderpath}`,
          accountId,
          row.folderpath,
          new Date().toISOString(),
          new Date().toISOString(),
          "{}",
        ],
      );
    }
  }

  beforeAll(async () => {
    const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), "cpm-search-spec-"));
    dataDir = path.join(baseDir, "data");

    const tracer = new StandardTracer({
      SERVICE_ID: "cloudphotomanager-server-test",
      VERSION: "0.0.0",
    });
    OTelSetTracer(tracer);
    SqlDbUtilsSetOTel(tracer, new StandardLogger());
    span = OTelTracer().startSpan("SearchData.spec");

    await fs.ensureDir(dataDir);
    await SqlDbUtilsInit(span, { DATA_DIR: dataDir }, sqlDir);
  });

  it("caps search results and keeps a deterministic order", async () => {
    const accountId = "account-search-cap";
    const dateMedia = "2024-03-01T10:00:00.000Z";
    const rows: FileRow[] = [];
    for (let index = 0; index < SEARCH_MAX_RESULTS + 25; index++) {
      rows.push({
        id: `cap-${String(index).padStart(5, "0")}`,
        folderId: "folder-search-cap",
        hash: `hash-cap-${index}`,
        dateMedia,
      });
    }
    insertFiles(accountId, rows);

    const files = await SearchDataListFiles(span, accountId, {});
    expect(files).toHaveLength(SEARCH_MAX_RESULTS);
    expect(new Set(files.map((file) => file.id)).size).toBe(
      SEARCH_MAX_RESULTS,
    );
    // dateMedia identical for every row: the id tiebreaker decides.
    expect(files[0].id).toBe(
      `cap-${String(SEARCH_MAX_RESULTS + 24).padStart(5, "0")}`,
    );
  });

  it("filters search results to the permitted folders", async () => {
    const accountId = "account-search-filter";
    const dateMedia = "2024-03-01T10:00:00.000Z";
    insertFiles(accountId, [
      { id: "filter-a", folderId: "folder-p", hash: "h1", dateMedia },
      { id: "filter-b", folderId: "folder-p", hash: "h2", dateMedia },
      { id: "filter-c", folderId: "folder-q", hash: "h3", dateMedia },
    ]);

    const permitted = await SearchDataListFiles(span, accountId, {}, [
      "folder-p",
    ]);
    expect(permitted.map((file) => file.id).sort()).toEqual([
      "filter-a",
      "filter-b",
    ]);

    const unfiltered = await SearchDataListFiles(span, accountId, {}, null);
    expect(unfiltered).toHaveLength(3);

    const none = await SearchDataListFiles(span, accountId, {}, []);
    expect(none).toHaveLength(0);
  });

  it("caps duplicate groups while keeping rows complete per group", async () => {
    const accountId = "account-duplicates-groups";
    const dateMedia = "2024-03-01T10:00:00.000Z";
    const rows: FileRow[] = [];
    const groupCount = DUPLICATES_MAX_GROUPS + 20;
    for (let group = 0; group < groupCount; group++) {
      const hash = `group-hash-${String(group).padStart(4, "0")}`;
      for (let member = 0; member < 2; member++) {
        rows.push({
          id: `grp-${group}-${member}`,
          folderId: "folder-dups",
          hash,
          dateMedia,
        });
      }
    }
    // A unique-hash file must never show up as a duplicate.
    rows.push({
      id: "grp-unique",
      folderId: "folder-dups",
      hash: "unique-hash",
      dateMedia,
    });
    insertFiles(accountId, rows);

    const duplicates = await SearchDataListAccountDuplicates(
      span,
      accountId,
      null,
    );
    expect(duplicates).toHaveLength(DUPLICATES_MAX_GROUPS);
    const totalFiles = duplicates.reduce(
      (sum, duplicate) => sum + duplicate.files.length,
      0,
    );
    expect(totalFiles).toBe(DUPLICATES_MAX_GROUPS * 2);
    // Deterministic ordering by hash.
    expect(duplicates[0].hash).toBe("group-hash-0000");
    expect(duplicates[duplicates.length - 1].hash).toBe(
      `group-hash-${String(DUPLICATES_MAX_GROUPS - 1).padStart(4, "0")}`,
    );
    expect(
      duplicates.some((duplicate) => duplicate.hash === "unique-hash"),
    ).toBe(false);
  });

  it("caps duplicate rows across groups", async () => {
    const accountId = "account-duplicates-rows";
    const dateMedia = "2024-03-01T10:00:00.000Z";
    const rows: FileRow[] = [];
    const membersPerGroup = 21;
    // 500 groups x 21 = 10500 rows > DUPLICATES_MAX_ROWS (10000), while the
    // group count itself stays under the group cap.
    const groupCount = DUPLICATES_MAX_GROUPS;
    for (let group = 0; group < groupCount; group++) {
      const hash = `rows-hash-${String(group).padStart(4, "0")}`;
      for (let member = 0; member < membersPerGroup; member++) {
        rows.push({
          id: `dup-${String(group).padStart(4, "0")}-${String(member).padStart(2, "0")}`,
          folderId: "folder-dups-rows",
          hash,
          dateMedia,
        });
      }
    }
    insertFiles(accountId, rows);

    const duplicates = await SearchDataListAccountDuplicates(
      span,
      accountId,
      null,
    );
    const totalFiles = duplicates.reduce(
      (sum, duplicate) => sum + duplicate.files.length,
      0,
    );
    expect(duplicates.length).toBeLessThanOrEqual(DUPLICATES_MAX_GROUPS);
    expect(totalFiles).toBeLessThanOrEqual(DUPLICATES_MAX_ROWS);
    // The row cap is what kicks in here (groups fit under the group cap).
    expect(totalFiles).toBe(DUPLICATES_MAX_ROWS);
  }, 60000);

  it("restricts duplicates to the permitted folders", async () => {
    const accountId = "account-duplicates-filter";
    const dateMedia = "2024-03-01T10:00:00.000Z";
    insertFiles(accountId, [
      // Pair fully inside the permitted folder.
      { id: "df-a1", folderId: "folder-p", hash: "hash-a", dateMedia },
      { id: "df-a2", folderId: "folder-p", hash: "hash-a", dateMedia },
      // Pair split across permitted and non-permitted folders: only one
      // visible member, so it is not a duplicate for this user.
      { id: "df-b1", folderId: "folder-p", hash: "hash-b", dateMedia },
      { id: "df-b2", folderId: "folder-q", hash: "hash-b", dateMedia },
      // Pair fully outside the permitted folder.
      { id: "df-c1", folderId: "folder-q", hash: "hash-c", dateMedia },
      { id: "df-c2", folderId: "folder-q", hash: "hash-c", dateMedia },
    ]);

    const filtered = await SearchDataListAccountDuplicates(span, accountId, [
      "folder-p",
    ]);
    expect(filtered.map((duplicate) => duplicate.hash)).toEqual(["hash-a"]);
    expect(filtered[0].files.map((file) => file.id).sort()).toEqual([
      "df-a1",
      "df-a2",
    ]);

    const unfiltered = await SearchDataListAccountDuplicates(
      span,
      accountId,
      null,
    );
    expect(unfiltered.map((duplicate) => duplicate.hash).sort()).toEqual([
      "hash-a",
      "hash-b",
      "hash-c",
    ]);

    const none = await SearchDataListAccountDuplicates(span, accountId, []);
    expect(none).toEqual([]);
  });

  it("excludes trashed files and supports favoriteOnly across search, duplicates and the geo grid", async () => {
    const accountId = "account-curation-filter";
    const dateMedia = "2024-04-01T10:00:00.000Z";
    insertFiles(accountId, [
      { id: "cur-fav", folderId: "folder-p", hash: "hash-fav", dateMedia },
      { id: "cur-plain", folderId: "folder-p", hash: "hash-plain", dateMedia },
      { id: "cur-keep1", folderId: "folder-p", hash: "hash-keep", dateMedia },
      { id: "cur-keep2", folderId: "folder-p", hash: "hash-keep", dateMedia },
      // One member of this pair is trashed: the survivor alone must not
      // surface as a duplicate group.
      { id: "cur-trash", folderId: "folder-p", hash: "hash-dup", dateMedia },
      { id: "cur-survivor", folderId: "folder-p", hash: "hash-dup", dateMedia },
      // A fully trashed pair disappears entirely.
      { id: "cur-gone1", folderId: "folder-p", hash: "hash-gone", dateMedia },
      { id: "cur-gone2", folderId: "folder-p", hash: "hash-gone", dateMedia },
    ]);
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET favorite = 1 WHERE id = 'cur-fav'",
    );
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET trashed = 1, dateTrashed = ? WHERE id IN ('cur-trash', 'cur-gone1', 'cur-gone2')",
      [new Date().toISOString()],
    );
    // GPS info: cur-fav stays visible, cur-trash is trashed and must drop
    // out of the geo grid aggregation.
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET info = ? WHERE id = 'cur-fav'",
      [
        JSON.stringify({
          exif: { GPSInfo: { GPSLatitudeDecimal: 1.5, GPSLongitudeDecimal: 2.5 } },
        }),
      ],
    );
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET info = ? WHERE id = 'cur-trash'",
      [
        JSON.stringify({
          exif: { GPSInfo: { GPSLatitudeDecimal: 5.5, GPSLongitudeDecimal: 6.5 } },
        }),
      ],
    );

    const search = await SearchDataListFiles(span, accountId, {});
    expect(search.map((file) => file.id).sort()).toEqual([
      "cur-fav",
      "cur-keep1",
      "cur-keep2",
      "cur-plain",
      "cur-survivor",
    ]);
    expect(search.find((file) => file.id === "cur-fav").favorite).toBe(1);

    const favorites = await SearchDataListFiles(span, accountId, {
      favoriteOnly: true,
    });
    expect(favorites.map((file) => file.id)).toEqual(["cur-fav"]);

    const duplicates = await SearchDataListAccountDuplicates(
      span,
      accountId,
      null,
    );
    expect(duplicates.map((duplicate) => duplicate.hash)).toEqual([
      "hash-keep",
    ]);

    const grid = await SearchDataAggregateByGeoGrid(span, accountId, {
      bbox: { minLat: 0, maxLat: 10, minLon: 0, maxLon: 10 },
      gridRows: 10,
      gridCols: 10,
    });
    expect(grid.cells).toHaveLength(1);
    expect(grid.cells[0].count).toBe(1);
    expect(grid.cells[0].centerLat).toBeCloseTo(1.5);
    expect(grid.cells[0].centerLon).toBeCloseTo(2.5);
  });

  it("filters search results by media type, ignoring unknown values", async () => {
    const accountId = "account-search-mediatype";
    const dateMedia = "2024-05-01T10:00:00.000Z";
    insertFiles(accountId, [
      { id: "mt-jpg", folderId: "folder-mt", hash: "h1", dateMedia, filename: "photo.jpg" },
      { id: "mt-png", folderId: "folder-mt", hash: "h2", dateMedia, filename: "drawing.PNG" },
      { id: "mt-mp4", folderId: "folder-mt", hash: "h3", dateMedia, filename: "clip.mp4" },
      { id: "mt-dng", folderId: "folder-mt", hash: "h4", dateMedia, filename: "shot.dng" },
      { id: "mt-txt", folderId: "folder-mt", hash: "h5", dateMedia, filename: "notes.txt" },
    ]);

    const images = await SearchDataListFiles(span, accountId, {
      mediaTypes: ["image"],
    });
    expect(images.map((file) => file.id).sort()).toEqual([
      "mt-jpg",
      "mt-png",
    ]);

    const videos = await SearchDataListFiles(span, accountId, {
      mediaTypes: ["video"],
    });
    expect(videos.map((file) => file.id)).toEqual(["mt-mp4"]);

    const raw = await SearchDataListFiles(span, accountId, {
      mediaTypes: ["imageRaw"],
    });
    expect(raw.map((file) => file.id)).toEqual(["mt-dng"]);

    const combined = await SearchDataListFiles(span, accountId, {
      mediaTypes: ["video", "imageRaw"],
    });
    expect(combined.map((file) => file.id).sort()).toEqual([
      "mt-dng",
      "mt-mp4",
    ]);

    // Unknown values are ignored: no extension matched means no results for
    // this selection rather than an error or an unfiltered listing.
    const invalid = await SearchDataListFiles(span, accountId, {
      mediaTypes: ["document", "audio"],
    });
    expect(invalid).toHaveLength(0);
  });

  it("filters search results by folder subtree, permission and existence", async () => {
    const accountId = "account-search-folderfacet";
    const dateMedia = "2024-05-02T10:00:00.000Z";
    insertFolders(accountId, [
      { id: "folder-root", folderpath: "/root" },
      { id: "folder-child", folderpath: "/root/child" },
      { id: "folder-other", folderpath: "/other" },
    ]);
    insertFiles(accountId, [
      { id: "ff-root", folderId: "folder-root", hash: "h1", dateMedia },
      { id: "ff-child", folderId: "folder-child", hash: "h2", dateMedia },
      { id: "ff-other", folderId: "folder-other", hash: "h3", dateMedia },
    ]);

    const subtree = await SearchDataListFiles(span, accountId, {
      folderId: "folder-root",
    });
    expect(subtree.map((file) => file.id).sort()).toEqual([
      "ff-child",
      "ff-root",
    ]);

    const single = await SearchDataListFiles(span, accountId, {
      folderId: "folder-child",
    });
    expect(single.map((file) => file.id)).toEqual(["ff-child"]);

    // A folder outside the permitted list returns no results.
    const restricted = await SearchDataListFiles(
      span,
      accountId,
      { folderId: "folder-other" },
      ["folder-root", "folder-child"],
    );
    expect(restricted).toHaveLength(0);

    const permitted = await SearchDataListFiles(
      span,
      accountId,
      { folderId: "folder-child" },
      ["folder-root", "folder-child"],
    );
    expect(permitted.map((file) => file.id)).toEqual(["ff-child"]);

    // An unknown folder id returns no results.
    const unknown = await SearchDataListFiles(span, accountId, {
      folderId: "folder-does-not-exist",
    });
    expect(unknown).toHaveLength(0);
  });

  it("matches % and _ in folder names literally in the folder facet", async () => {
    const accountId = "account-search-folder-wildcard";
    const dateMedia = "2024-05-02T11:00:00.000Z";
    insertFolders(accountId, [
      { id: "folder-percent", folderpath: "/100%_done" },
      { id: "folder-percent-child", folderpath: "/100%_done/sub_1" },
      { id: "folder-underscore", folderpath: "/100x_done" },
    ]);
    insertFiles(accountId, [
      { id: "wp-percent", folderId: "folder-percent", hash: "h1", dateMedia },
      {
        id: "wp-percent-child",
        folderId: "folder-percent-child",
        hash: "h2",
        dateMedia,
      },
      {
        id: "wp-underscore",
        folderId: "folder-underscore",
        hash: "h3",
        dateMedia,
      },
    ]);

    const percent = await SearchDataListFiles(span, accountId, {
      folderId: "folder-percent",
    });
    expect(percent.map((file) => file.id).sort()).toEqual([
      "wp-percent",
      "wp-percent-child",
    ]);

    // The sibling that differs only at the "_" position stays out.
    const underscore = await SearchDataListFiles(span, accountId, {
      folderId: "folder-underscore",
    });
    expect(underscore.map((file) => file.id)).toEqual(["wp-underscore"]);
  });

  it("filters search results by hasLocation and outtakesOnly", async () => {
    const accountId = "account-search-location";
    const dateMedia = "2024-05-03T10:00:00.000Z";
    insertFiles(accountId, [
      { id: "loc-gps", folderId: "folder-loc", hash: "h1", dateMedia },
      { id: "loc-nogps", folderId: "folder-loc", hash: "h2", dateMedia },
      { id: "loc-outtake", folderId: "folder-loc", hash: "h3", dateMedia, filename: "pic-outtake.jpg" },
      { id: "loc-keep", folderId: "folder-loc", hash: "h4", dateMedia, filename: "pic.jpg" },
    ]);
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET info = ? WHERE id = 'loc-gps'",
      [
        JSON.stringify({
          exif: { GPSInfo: { GPSLatitudeDecimal: 10.5, GPSLongitudeDecimal: -20.5 } },
        }),
      ],
    );

    const located = await SearchDataListFiles(span, accountId, {
      hasLocation: true,
    });
    expect(located.map((file) => file.id)).toEqual(["loc-gps"]);

    const outtakes = await SearchDataListFiles(span, accountId, {
      outtakesOnly: true,
    });
    expect(outtakes.map((file) => file.id)).toEqual(["loc-outtake"]);

    const combined = await SearchDataListFiles(span, accountId, {
      hasLocation: true,
      outtakesOnly: true,
    });
    expect(combined).toHaveLength(0);
  });

  it("lists account labels with counts, ordering and scoping", async () => {
    const accountId = "account-search-labels";
    const dateMedia = "2024-05-04T10:00:00.000Z";
    insertFolders(accountId, [
      { id: "labels-p", folderpath: "/labels-p" },
      { id: "labels-q", folderpath: "/labels-q" },
    ]);
    insertFiles(accountId, [
      {
        id: "lab-1",
        folderId: "labels-p",
        hash: "h1",
        dateMedia,
        filename: "beach1.jpg",
        keywords: "beach1.jpg sand beach summer",
      },
      {
        id: "lab-2",
        folderId: "labels-p",
        hash: "h2",
        dateMedia,
        filename: "beach2.jpg",
        keywords: "beach2.jpg beach sand",
      },
      {
        id: "lab-3",
        folderId: "labels-q",
        hash: "h3",
        dateMedia,
        filename: "mountain.jpg",
        keywords: "mountain.jpg mountain beach",
      },
      {
        id: "lab-4",
        folderId: "labels-p",
        hash: "h4",
        dateMedia,
        filename: "numbers.jpg",
        keywords: "numbers.jpg 2024 42 dog",
      },
      // Trashed files must not contribute labels.
      {
        id: "lab-5",
        folderId: "labels-p",
        hash: "h5",
        dateMedia,
        filename: "gone.jpg",
        keywords: "gone.jpg beach",
      },
    ]);
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET trashed = 1, dateTrashed = ? WHERE id = 'lab-5'",
      [new Date().toISOString()],
    );

    const labels = await SearchDataListAccountLabels(span, accountId, null);
    expect(labels).toEqual([
      { label: "beach", count: 3 },
      { label: "sand", count: 2 },
      { label: "dog", count: 1 },
      { label: "mountain", count: 1 },
      { label: "summer", count: 1 },
    ]);

    // Folder permission scoping.
    const scoped = await SearchDataListAccountLabels(span, accountId, [
      "labels-q",
    ]);
    expect(scoped).toEqual([
      { label: "beach", count: 1 },
      { label: "mountain", count: 1 },
    ]);

    const none = await SearchDataListAccountLabels(span, accountId, []);
    expect(none).toEqual([]);
  });

  it("caps the label list to SEARCH_LABELS_MAX sorted by count then label", async () => {
    const accountId = "account-search-labels-cap";
    const dateMedia = "2024-05-05T10:00:00.000Z";
    const rows: FileRow[] = [];
    for (let index = 0; index < SEARCH_LABELS_MAX + 10; index++) {
      rows.push({
        id: `caplab-${String(index).padStart(4, "0")}`,
        folderId: "labels-cap",
        hash: `hcap-${index}`,
        dateMedia,
        filename: `file${index}.jpg`,
        keywords: `file${index}.jpg label${String(index).padStart(4, "0")}`,
      });
    }
    insertFiles(accountId, rows);

    const labels = await SearchDataListAccountLabels(span, accountId, null);
    expect(labels).toHaveLength(SEARCH_LABELS_MAX);
    // All counts equal: the alphabetical tiebreaker decides.
    expect(labels[0].label).toBe("label0000");
    expect(labels[labels.length - 1].label).toBe(
      `label${String(SEARCH_LABELS_MAX - 1).padStart(4, "0")}`,
    );
  });

  it("treats the date range as inclusive, including same-day ranges", async () => {
    const accountId = "account-search-dates";
    const gps = {
      exif: { GPSInfo: { GPSLatitudeDecimal: 48.1, GPSLongitudeDecimal: 2.1 } },
    };
    const rows: FileRow[] = [
      { id: "dt-before", folderId: "f", hash: "h0", dateMedia: "2024-02-29T23:59:59.000Z" },
      { id: "dt-start", folderId: "f", hash: "h1", dateMedia: "2024-03-01T00:00:00.000Z" },
      { id: "dt-mid", folderId: "f", hash: "h2", dateMedia: "2024-03-01T10:00:00.000Z" },
      { id: "dt-end", folderId: "f", hash: "h3", dateMedia: "2024-03-01T23:59:59.999Z" },
      { id: "dt-after", folderId: "f", hash: "h4", dateMedia: "2024-03-02T00:00:00.000Z" },
    ];
    insertFiles(accountId, rows);
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET info = ? WHERE accountId = ?",
      [JSON.stringify(gps), accountId],
    );

    const sameDay = {
      dateFrom: "2024-03-01T00:00:00.000Z",
      dateTo: "2024-03-01T23:59:59.999Z",
    };
    const files = await SearchDataListFiles(span, accountId, sameDay);
    expect(files.map((file) => file.id).sort()).toEqual([
      "dt-end",
      "dt-mid",
      "dt-start",
    ]);
    expect(await SearchDataCountFiles(span, accountId, sameDay)).toBe(3);

    const grid = await SearchDataAggregateByGeoGrid(span, accountId, {
      bbox: { minLat: 48, maxLat: 49, minLon: 2, maxLon: 3 },
      gridRows: 2,
      gridCols: 2,
      filters: sameDay,
    });
    expect(grid.cells.reduce((total, cell) => total + cell.count, 0)).toBe(3);
  });

  it("sorts deterministically on every whitelisted key", async () => {
    const accountId = "account-search-sort";
    insertFiles(accountId, [
      { id: "s1", folderId: "f", hash: "h1", dateMedia: "2024-01-01T10:00:00.000Z", filename: "b.jpg", size: 300 },
      { id: "s2", folderId: "f", hash: "h2", dateMedia: "2024-01-02T10:00:00.000Z", filename: "A.jpg", size: 200 },
      { id: "s3", folderId: "f", hash: "h3", dateMedia: "2024-01-02T10:00:00.000Z", filename: "c.jpg" },
      { id: "s4", folderId: "f", hash: "h4", dateMedia: "2024-01-03T10:00:00.000Z", filename: "a.jpg", size: 100 },
    ]);
    const ids = async (sort: string) =>
      (
        await SearchDataListFiles(span, accountId, {}, null, { sort })
      ).map((file) => file.id);

    expect(await ids("date_desc")).toEqual(["s4", "s3", "s2", "s1"]);
    expect(await ids("date_asc")).toEqual(["s1", "s2", "s3", "s4"]);
    expect(await ids("filename_asc")).toEqual(["s2", "s4", "s1", "s3"]);
    expect(await ids("filename_desc")).toEqual(["s3", "s1", "s4", "s2"]);
    expect(await ids("size_asc")).toEqual(["s4", "s2", "s1", "s3"]);
    expect(await ids("size_desc")).toEqual(["s1", "s2", "s4", "s3"]);
    // Unknown keys fall back to the default date_desc order.
    expect(await ids("nonsense")).toEqual(["s4", "s3", "s2", "s1"]);
    expect(SearchSortNormalize("size_asc")).toBe("size_asc");
  }, 30000);

  it("paginates with limit/offset without gaps or duplicates", async () => {
    const accountId = "account-search-pagination";
    const rows: FileRow[] = [];
    for (let index = 0; index < 25; index++) {
      rows.push({
        id: `page-${String(index).padStart(3, "0")}`,
        folderId: "f",
        hash: `h${index}`,
        dateMedia: `2024-04-${String(index + 1).padStart(2, "0")}T10:00:00.000Z`,
      });
    }
    insertFiles(accountId, rows);

    const paged: string[] = [];
    for (let offset = 0; offset < 30; offset += 10) {
      const page = await SearchDataListFiles(span, accountId, {}, null, {
        limit: 10,
        offset,
      });
      paged.push(...page.map((file) => file.id));
    }
    expect(paged).toHaveLength(25);
    expect(new Set(paged).size).toBe(25);
    // date_desc: newest first.
    expect(paged[0]).toBe("page-024");
    expect(paged[24]).toBe("page-000");
    expect(await SearchDataCountFiles(span, accountId, {})).toBe(25);
  });

  it("filters by exact place, matches places in keywords and lists account places", async () => {
    const accountId = "account-search-places";
    insertFolders(accountId, [
      { id: "places-p", folderpath: "/places-p" },
      { id: "places-q", folderpath: "/places-q" },
    ]);
    insertFiles(accountId, [
      {
        id: "pl-rennes1",
        folderId: "places-p",
        hash: "h1",
        dateMedia: "2024-06-01T10:00:00.000Z",
        filename: "beach.jpg",
        keywords: "beach.jpg beach",
        place: { country: "France", countryCode: "FR", region: "Bretagne", city: "Rennes" },
      },
      {
        id: "pl-rennes2",
        folderId: "places-p",
        hash: "h2",
        dateMedia: "2024-06-02T10:00:00.000Z",
        place: { country: "France", countryCode: "FR", region: "Bretagne", city: "Rennes" },
      },
      {
        id: "pl-paris",
        folderId: "places-q",
        hash: "h3",
        dateMedia: "2024-06-03T10:00:00.000Z",
        place: { country: "France", countryCode: "FR", region: "Ile-de-France", city: "Paris" },
      },
      {
        id: "pl-none",
        folderId: "places-p",
        hash: "h4",
        dateMedia: "2024-06-04T10:00:00.000Z",
      },
      {
        id: "pl-trashed",
        folderId: "places-p",
        hash: "h5",
        dateMedia: "2024-06-05T10:00:00.000Z",
        place: { country: "France", countryCode: "FR", region: "Bretagne", city: "Rennes" },
      },
    ]);
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET trashed = 1, dateTrashed = ? WHERE id = 'pl-trashed'",
      [new Date().toISOString()],
    );

    const exact = await SearchDataListFiles(span, accountId, {
      placeCountry: "France",
      placeRegion: "Bretagne",
      placeCity: "Rennes",
    });
    expect(exact.map((file) => file.id).sort()).toEqual([
      "pl-rennes1",
      "pl-rennes2",
    ]);

    // Free-text search also matches the place columns.
    const keywordPlace = await SearchDataListFiles(span, accountId, {
      keywords: "Rennes",
    });
    expect(keywordPlace.map((file) => file.id).sort()).toEqual([
      "pl-rennes1",
      "pl-rennes2",
    ]);

    // Folder permission scoping applies to the place filter too.
    const scoped = await SearchDataListFiles(
      span,
      accountId,
      { placeCity: "Rennes" },
      ["places-q"],
    );
    expect(scoped).toHaveLength(0);

    const places = await SearchDataListAccountPlaces(span, accountId, null);
    expect(places).toEqual([
      {
        country: "France",
        countryCode: "FR",
        region: "Bretagne",
        city: "Rennes",
        label: "Rennes, Bretagne, France",
        count: 2,
      },
      {
        country: "France",
        countryCode: "FR",
        region: "Ile-de-France",
        city: "Paris",
        label: "Paris, Ile-de-France, France",
        count: 1,
      },
    ]);

    const scopedPlaces = await SearchDataListAccountPlaces(span, accountId, [
      "places-q",
    ]);
    expect(scopedPlaces.map((place) => place.city)).toEqual(["Paris"]);
    expect(SEARCH_PLACES_MAX).toBe(500);
  }, 30000);

  it("exposes the dominant place label per geo grid cell", async () => {
    const accountId = "account-search-grid-places";
    insertFiles(accountId, [
      {
        id: "gp-1",
        folderId: "f",
        hash: "h1",
        dateMedia: "2024-07-01T10:00:00.000Z",
        place: { country: "France", countryCode: "FR", region: "Bretagne", city: "Rennes" },
      },
      {
        id: "gp-2",
        folderId: "f",
        hash: "h2",
        dateMedia: "2024-07-02T10:00:00.000Z",
        place: { country: "France", countryCode: "FR", region: "Bretagne", city: "Rennes" },
      },
      {
        id: "gp-3",
        folderId: "f",
        hash: "h3",
        dateMedia: "2024-07-03T10:00:00.000Z",
        place: { country: "France", countryCode: "FR", region: "Ile-de-France", city: "Paris" },
      },
      {
        id: "gp-4",
        folderId: "f",
        hash: "h4",
        dateMedia: "2024-07-04T10:00:00.000Z",
      },
    ]);
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET info = ? WHERE id IN ('gp-1', 'gp-2', 'gp-3', 'gp-4')",
      [
        JSON.stringify({
          exif: {
            GPSInfo: { GPSLatitudeDecimal: 48.1, GPSLongitudeDecimal: 2.1 },
          },
        }),
      ],
    );

    const grid = await SearchDataAggregateByGeoGrid(span, accountId, {
      bbox: { minLat: 48, maxLat: 49, minLon: 2, maxLon: 3 },
      gridRows: 2,
      gridCols: 2,
    });
    expect(grid.cells).toHaveLength(1);
    expect(grid.cells[0].count).toBe(4);
    expect(grid.cells[0].placeLabel).toBe("Rennes, Bretagne, France");

    // A cell whose files have no place keeps a null label.
    const accountNoPlace = "account-search-grid-noplace";
    insertFiles(accountNoPlace, [
      { id: "gnp-1", folderId: "f", hash: "h1", dateMedia: "2024-07-01T10:00:00.000Z" },
    ]);
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET info = ? WHERE id = 'gnp-1'",
      [
        JSON.stringify({
          exif: {
            GPSInfo: { GPSLatitudeDecimal: 48.1, GPSLongitudeDecimal: 2.1 },
          },
        }),
      ],
    );
    const noPlaceGrid = await SearchDataAggregateByGeoGrid(span, accountNoPlace, {
      bbox: { minLat: 48, maxLat: 49, minLon: 2, maxLon: 3 },
      gridRows: 2,
      gridCols: 2,
    });
    expect(noPlaceGrid.cells[0].placeLabel).toBeNull();
  }, 30000);

  it("free-text search keeps the previous LIKE semantics through FTS5", async () => {
    const accountId = "account-search-fts-equiv";
    const dateMedia = "2024-08-01T10:00:00.000Z";
    insertFiles(accountId, [
      {
        id: "ft-beach",
        folderId: "f",
        hash: "h1",
        dateMedia,
        filename: "Beach.jpg",
        keywords: "beach.jpg beach brittany coast",
        place: { country: "France", countryCode: "FR", region: "Bretagne", city: "Rennes" },
      },
      {
        id: "ft-mountain",
        folderId: "f",
        hash: "h2",
        dateMedia,
        filename: "Mountain.jpg",
        keywords: "mountain.jpg mountain coast",
      },
      {
        id: "ft-place",
        folderId: "f",
        hash: "h3",
        dateMedia,
        filename: "Rennes.jpg",
        place: { country: "France", countryCode: "FR", region: "Bretagne", city: "Rennes" },
      },
      {
        id: "ft-trashed",
        folderId: "f",
        hash: "h4",
        dateMedia,
        filename: "Gone.jpg",
        keywords: "gone.jpg beach brittany",
      },
    ]);
    SqlDbUtilsExecSQL(
      span,
      "UPDATE files SET trashed = 1, dateTrashed = ? WHERE id = 'ft-trashed'",
      [new Date().toISOString()],
    );

    const ids = async (keywords: string) =>
      (await SearchDataListFiles(span, accountId, { keywords }))
        .map((file) => file.id)
        .sort();

    // FTS path (3+ char tokens, no wildcards): mid-word, prefix and
    // case-insensitive place matching.
    expect(await ids("ittan")).toEqual(["ft-beach"]);
    expect(await ids("bea")).toEqual(["ft-beach"]);
    expect(await ids("REN")).toEqual(["ft-beach", "ft-place"]);
    // Multi-token AND.
    expect(await ids("britt coast")).toEqual(["ft-beach"]);
    // A 2-char token keeps the LIKE fallback.
    expect(await ids("be")).toEqual(["ft-beach"]);
    // A wildcard-bearing token keeps the LIKE fallback too.
    expect(await ids("a%b")).toEqual(["ft-beach"]);
    // Trashed rows never match.
    expect(await ids("britt")).toEqual(["ft-beach"]);

    // Counts use the same conditions as the listing.
    expect(await SearchDataCountFiles(span, accountId, { keywords: "britt" })).toBe(1);
    expect(await SearchDataCountFiles(span, accountId, { keywords: "coast" })).toBe(2);
    expect(await SearchDataCountFiles(span, accountId, { keywords: "be" })).toBe(1);
  }, 30000);

  it("keeps the FTS index current through the FileData write paths", async () => {
    const accountId = "account-search-fts-maint";
    const file = new File(accountId, "folder-maint", "sunset.jpg");
    file.idCloud = `cloud/${accountId}/sunset.jpg`;
    file.dateSync = new Date("2024-08-02T10:00:00.000Z");
    file.dateUpdated = new Date("2024-08-02T10:00:00.000Z");
    file.dateMedia = new Date("2024-08-02T10:00:00.000Z");
    file.hash = "hash-maint";
    file.info = {};
    file.metadata = {};
    await FileDataAdd(span, file);

    const ids = async (keywords: string) =>
      (await SearchDataListFiles(span, accountId, { keywords })).map(
        (found) => found.id,
      );

    expect(await ids("sunset")).toEqual([]);

    file.keywords = "sunset.jpg sunset brittany";
    await FileDataUpdateKeywords(span, file);
    expect(await ids("britt")).toEqual([file.id]);

    file.keywords = "sunset.jpg golden hour";
    await FileDataUpdateKeywords(span, file);
    expect(await ids("britt")).toEqual([]);
    expect(await ids("golden")).toEqual([file.id]);

    file.placeCountry = "France";
    file.placeCountryCode = "FR";
    file.placeRegion = "Bretagne";
    file.placeCity = "Rennes";
    file.placeStatus = "ok";
    await FileDataUpdatePlace(span, file);
    expect(await ids("Rennes")).toEqual([file.id]);

    await FileDataDelete(span, file.id, accountId);
    expect(await ids("golden")).toEqual([]);
    expect(await ids("Rennes")).toEqual([]);
  }, 30000);

  it("resolves every duplicate file folder through a single folder map", async () => {
    const accountId = "account-search-dups-map";
    const dateMedia = "2024-08-03T10:00:00.000Z";
    insertFolders(accountId, [
      { id: "map-folder-p", folderpath: "/map-p" },
      { id: "map-folder-q", folderpath: "/map-q" },
    ]);
    insertFiles(accountId, [
      { id: "map-1", folderId: "map-folder-p", hash: "hash-map", dateMedia },
      { id: "map-2", folderId: "map-folder-q", hash: "hash-map", dateMedia },
      // Folder id with no folder row: the previous _.find returned undefined.
      { id: "map-3", folderId: "map-folder-missing", hash: "hash-map", dateMedia },
    ]);

    const duplicates = await SearchDataListAccountDuplicates(
      span,
      accountId,
      null,
    );
    expect(duplicates).toHaveLength(1);
    const group = duplicates[0];
    expect(group.files.map((file) => file.id).sort()).toEqual([
      "map-1",
      "map-2",
      "map-3",
    ]);
    expect(group.folders).toHaveLength(group.files.length);
    group.files.forEach((file, index) => {
      const folder = group.folders[index];
      if (file.folderId === "map-folder-missing") {
        expect(folder).toBeUndefined();
      } else {
        expect(folder.id).toBe(file.folderId);
        expect(folder.accountId).toBe(accountId);
      }
    });
  });
});
