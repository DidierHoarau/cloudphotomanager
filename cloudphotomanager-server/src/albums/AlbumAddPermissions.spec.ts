import { SqlDbUtilsQuerySQL } from "@devopsplaybook.io/common-utils";
import {
  routeSpecAddUser,
  routeSpecAuthHeaders,
  routeSpecCreateAccount,
  routeSpecCreateFile,
  routeSpecCreateFolder,
  routeSpecSetup,
  routeSpecTokenFor,
  RouteSpecContext,
} from "../specTestUtils/RouteSpecHarness";

jest.mock("@devopsplaybook.io/common-utils", () => {
  const actual = jest.requireActual("@devopsplaybook.io/common-utils");
  return {
    ...actual,
    SqlDbUtilsQuerySQL: jest.fn(actual.SqlDbUtilsQuerySQL),
  };
});

const queryMock = SqlDbUtilsQuerySQL as unknown as jest.Mock;

function queryCallsMatching(fragment: string): any[] {
  return queryMock.mock.calls.filter(
    (call: any[]) =>
      typeof call[1] === "string" && call[1].includes(fragment),
  );
}

describe("Album add permissions query count", () => {
  let ctx: RouteSpecContext;
  let accountId: string;
  let token: string;
  let albumFive: string;
  let albumFifty: string;
  const fileIds: string[] = [];

  beforeAll(async () => {
    ctx = await routeSpecSetup();
    const account = await routeSpecCreateAccount(ctx, "acct-album-perm");
    accountId = account.id;
    const folderOne = await routeSpecCreateFolder(
      ctx,
      accountId,
      "/batch/one",
    );
    const folderTwo = await routeSpecCreateFolder(
      ctx,
      accountId,
      "/batch/two",
    );
    for (let index = 0; index < 50; index++) {
      const folder = index % 2 === 0 ? folderOne : folderTwo;
      const file = await routeSpecCreateFile(
        ctx,
        accountId,
        folder,
        `batch-${String(index).padStart(2, "0")}.jpg`,
      );
      fileIds.push(file.id);
    }
    const user = await routeSpecAddUser(ctx, {
      name: "album-batch-user",
      password: "pw",
      grants: [
        { folderId: folderOne.id, scope: "ro" },
        { folderId: folderTwo.id, scope: "ro" },
      ],
    });
    token = await routeSpecTokenFor(ctx, user);

    const createAlbum = async (name: string) => {
      const res = await ctx.fastify.inject({
        method: "POST",
        url: `/api/accounts/${accountId}/albums`,
        headers: routeSpecAuthHeaders(token),
        payload: { name },
      });
      expect(res.statusCode).toBe(201);
      return res.json().id as string;
    };
    albumFive = await createAlbum("Five");
    albumFifty = await createAlbum("Fifty");
  }, 60000);

  afterAll(async () => {
    await ctx.fastify.close();
  });

  async function addItems(albumId: string, ids: string[]): Promise<number> {
    queryMock.mockClear();
    const res = await ctx.fastify.inject({
      method: "POST",
      url: `/api/accounts/${accountId}/albums/${albumId}/items`,
      headers: routeSpecAuthHeaders(token),
      payload: { fileIds: ids },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().added).toBe(ids.length);
    return queryMock.mock.calls.length;
  }

  it("batches file and folder lookups and keeps the query count constant from 5 to 50 files", async () => {
    const fiveCount = await addItems(albumFive, fileIds.slice(0, 5));

    expect(queryCallsMatching("SELECT * FROM files WHERE id = ?")).toHaveLength(
      0,
    );
    expect(
      queryCallsMatching("SELECT * FROM folders WHERE id = ?"),
    ).toHaveLength(0);
    expect(queryCallsMatching("SELECT * FROM files WHERE id IN")).toHaveLength(1);
    const batchFileQueries = queryMock.mock.calls.filter(
      (call: any[]) =>
        typeof call[1] === "string" &&
        call[1].includes("SELECT * FROM files WHERE id IN (SELECT value FROM json_each(?))"),
    );
    expect(batchFileQueries).toHaveLength(1);

    const fiftyCount = await addItems(albumFifty, fileIds);
    expect(queryCallsMatching("SELECT * FROM files WHERE id = ?")).toHaveLength(
      0,
    );
    expect(
      queryCallsMatching("SELECT * FROM folders WHERE id = ?"),
    ).toHaveLength(0);
    expect(fiftyCount).toBe(fiveCount);
  });
});
