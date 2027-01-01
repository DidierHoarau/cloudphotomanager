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

describe("RoutesFileOperationsFolderMove", () => {
  let ctx: RouteSpecContext;
  let accountA: any;
  let accountB: any;
  let folderP: any;
  let folderB: any;
  let fileA1: any;
  let fileA2: any;
  let fileB: any;
  let tokenAdmin: string;
  let tokenUser: string;

  const url = (accountId: string) =>
    `/api/accounts/${accountId}/files/batch/operations/folderMove`;

  beforeAll(async () => {
    ctx = await routeSpecSetup();
    accountA = await routeSpecCreateAccount(ctx, "acct-move-a");
    accountB = await routeSpecCreateAccount(ctx, "acct-move-b");
    folderP = await routeSpecCreateFolder(ctx, accountA.id, "/p");
    await routeSpecCreateFolder(ctx, accountA.id, "/q");
    folderB = await routeSpecCreateFolder(ctx, accountB.id, "/b");
    fileA1 = await routeSpecCreateFile(ctx, accountA.id, folderP, "a1.jpg");
    fileA2 = await routeSpecCreateFile(ctx, accountA.id, folderP, "a2.jpg");
    fileB = await routeSpecCreateFile(ctx, accountB.id, folderB, "b.jpg");

    const admin = await routeSpecAddUser(ctx, {
      name: "admin-move",
      password: "pw",
      isAdmin: true,
    });
    const user = await routeSpecAddUser(ctx, {
      name: "user-move",
      password: "pw",
      grants: [{ folderId: folderP.id, scope: "ro_recursive" }],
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

  it("rejects unauthenticated and non-admin callers", async () => {
    const anonymous = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      payload: { folderpath: "/q", fileIdList: [fileA1.id] },
    });
    expect(anonymous.statusCode).toBe(403);

    const nonAdmin = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenUser),
      payload: { folderpath: "/q", fileIdList: [fileA1.id] },
    });
    expect(nonAdmin.statusCode).toBe(403);
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("returns 400 (not 500) for missing or malformed bodies", async () => {
    const cases: any[] = [
      {},
      { fileIdList: "nope", folderpath: "/q" },
      { fileIdList: {}, folderpath: "/q" },
      { fileIdList: [], folderpath: "/q" },
      { fileIdList: [42], folderpath: "/q" },
      { fileIdList: [fileA1.id, null], folderpath: "/q" },
      { fileIdList: [fileA1.id] },
      { fileIdList: [fileA1.id], folderpath: 42 },
      { fileIdList: [fileA1.id], folderpath: "q" },
      { fileIdList: [fileA1.id], folderpath: "/p/../q" },
      {
        fileIdList: Array.from({ length: 501 }, (_, i) => `file-${i}`),
        folderpath: "/q",
      },
    ];
    for (const body of cases) {
      const res = await ctx.fastify.inject({
        method: "POST",
        url: url(accountA.id),
        headers: routeSpecAuthHeaders(tokenAdmin),
        payload: body,
      });
      expect(res.statusCode).toBe(400);
    }
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("rejects unknown ids, foreign files and unknown destinations", async () => {
    const unknown = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { folderpath: "/q", fileIdList: ["no-such-file"] },
    });
    expect(unknown.statusCode).toBe(404);

    const foreign = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { folderpath: "/q", fileIdList: [fileB.id] },
    });
    expect(foreign.statusCode).toBe(403);

    const missingDestination = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { folderpath: "/no-such-folder", fileIdList: [fileA1.id] },
    });
    expect(missingDestination.statusCode).toBe(400);
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("enqueues a move per file when the request is valid", async () => {
    const res = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { folderpath: "/q", fileIdList: [fileA1.id, fileA2.id] },
    });
    expect(res.statusCode).toBe(201);
    expect(queueItemMock).toHaveBeenCalledTimes(2);
    expect(queueItemMock).toHaveBeenCalledWith(
      accountA.id,
      `folderMove:${accountA.id}:${fileA1.id}:/q`,
      { fileId: fileA1.id, folderpath: "/q" },
      "folderMove",
      expect.anything(),
      [fileA1.id],
    );
    expect(queueItemMock).toHaveBeenCalledWith(
      accountA.id,
      `folderMove:${accountA.id}:${fileA2.id}:/q`,
      { fileId: fileA2.id, folderpath: "/q" },
      "folderMove",
      expect.anything(),
      [fileA2.id],
    );
  });
});
