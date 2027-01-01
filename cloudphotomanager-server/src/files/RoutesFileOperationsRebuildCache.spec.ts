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

jest.mock("../analysis/AnalysisImages", () => ({
  AnalysisImagesGetLabels: jest.fn().mockResolvedValue([]),
  AnalysisImagesInit: jest.fn(),
  AnalysisImagesIsModelError: jest.fn(() => false),
}));

jest.mock("../sync/SyncQueue", () => ({
  ...jest.requireActual("../sync/SyncQueue"),
  SyncQueueQueueItem: jest.fn(),
}));

import { SyncQueueQueueItem } from "../sync/SyncQueue";

const queueItemMock = SyncQueueQueueItem as unknown as jest.Mock;

describe("RoutesFileOperationsRebuildCache", () => {
  let ctx: RouteSpecContext;
  let accountA: any;
  let accountB: any;
  let fileA: any;
  let fileB: any;
  let tokenAdmin: string;
  let tokenUser: string;

  beforeAll(async () => {
    ctx = await routeSpecSetup();
    accountA = await routeSpecCreateAccount(ctx, "acct-cache-a");
    accountB = await routeSpecCreateAccount(ctx, "acct-cache-b");
    const folderA = await routeSpecCreateFolder(ctx, accountA.id, "/p");
    const folderB = await routeSpecCreateFolder(ctx, accountB.id, "/p");
    fileA = await routeSpecCreateFile(ctx, accountA.id, folderA, "a.jpg");
    fileB = await routeSpecCreateFile(ctx, accountB.id, folderB, "b.jpg");

    const admin = await routeSpecAddUser(ctx, {
      name: "admin-cache",
      password: "pw",
      isAdmin: true,
    });
    const user = await routeSpecAddUser(ctx, {
      name: "user-cache",
      password: "pw",
      grants: [],
    });
    tokenAdmin = await routeSpecTokenFor(ctx, admin);
    tokenUser = await routeSpecTokenFor(ctx, user);
  });

  afterAll(async () => {
    await ctx.fastify.close();
  });

  beforeEach(() => {
    queueItemMock.mockClear();
  });

  const url = () =>
    `/api/accounts/${accountA.id}/files/batch/operations/fileCacheRebuild`;

  it("rejects unauthenticated and non-admin callers", async () => {
    const anonymous = await ctx.fastify.inject({
      method: "POST",
      url: url(),
      payload: { fileIdList: [fileA.id] },
    });
    expect(anonymous.statusCode).toBe(403);

    const nonAdmin = await ctx.fastify.inject({
      method: "POST",
      url: url(),
      headers: routeSpecAuthHeaders(tokenUser),
      payload: { fileIdList: [fileA.id] },
    });
    expect(nonAdmin.statusCode).toBe(403);
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("rejects a missing body with 400 instead of failing", async () => {
    const noBody = await ctx.fastify.inject({
      method: "POST",
      url: url(),
      headers: routeSpecAuthHeaders(tokenAdmin),
    });
    expect(noBody.statusCode).toBe(400);
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("rejects non-array, empty, mixed or oversized lists with 400", async () => {
    for (const fileIdList of [
      [],
      "nope",
      42,
      {},
      [fileA.id, 42],
      Array.from({ length: 501 }, (_, i) => `file-${i}`),
    ]) {
      const res = await ctx.fastify.inject({
        method: "POST",
        url: url(),
        headers: routeSpecAuthHeaders(tokenAdmin),
        payload: { fileIdList },
      });
      expect(res.statusCode).toBe(400);
    }
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("rejects unknown ids and ids from another account", async () => {
    const unknown = await ctx.fastify.inject({
      method: "POST",
      url: url(),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { fileIdList: ["no-such-file"] },
    });
    expect(unknown.statusCode).toBe(404);

    const foreign = await ctx.fastify.inject({
      method: "POST",
      url: url(),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { fileIdList: [fileB.id] },
    });
    expect(foreign.statusCode).toBe(403);
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("enqueues a rebuild per valid file", async () => {
    const res = await ctx.fastify.inject({
      method: "POST",
      url: url(),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { fileIdList: [fileA.id] },
    });
    expect(res.statusCode).toBe(202);
    expect(queueItemMock).toHaveBeenCalledTimes(1);
    expect(queueItemMock).toHaveBeenCalledWith(
      accountA.id,
      `fileCacheRebuild:${accountA.id}:${fileA.id}`,
      { fileId: fileA.id },
      "fileCacheRebuild",
      expect.anything(),
      [fileA.id],
    );
  });
});
