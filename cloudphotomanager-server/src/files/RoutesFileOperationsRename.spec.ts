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

describe("RoutesFileOperationsRename", () => {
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
    `/api/accounts/${accountId}/files/batch/operations/fileRename`;

  beforeAll(async () => {
    ctx = await routeSpecSetup();
    accountA = await routeSpecCreateAccount(ctx, "acct-rename-a");
    accountB = await routeSpecCreateAccount(ctx, "acct-rename-b");
    folderP = await routeSpecCreateFolder(ctx, accountA.id, "/p");
    folderB = await routeSpecCreateFolder(ctx, accountB.id, "/b");
    fileA1 = await routeSpecCreateFile(ctx, accountA.id, folderP, "a1.jpg");
    fileA2 = await routeSpecCreateFile(ctx, accountA.id, folderP, "a2.jpg");
    fileB = await routeSpecCreateFile(ctx, accountB.id, folderB, "b.jpg");

    const admin = await routeSpecAddUser(ctx, {
      name: "admin-rename",
      password: "pw",
      isAdmin: true,
    });
    const user = await routeSpecAddUser(ctx, {
      name: "user-rename",
      password: "pw",
      grants: [{ folderId: folderP.id, scope: "ro" }],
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
      payload: { fileIdNames: [{ id: fileA1.id, filename: "new.jpg" }] },
    });
    expect(anonymous.statusCode).toBe(403);

    const nonAdmin = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenUser),
      payload: { fileIdNames: [{ id: fileA1.id, filename: "new.jpg" }] },
    });
    expect(nonAdmin.statusCode).toBe(403);
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("returns 400 (not 500) for missing or malformed bodies", async () => {
    const cases: any[] = [
      {},
      { fileIdNames: "nope" },
      { fileIdNames: {} },
      { fileIdNames: [] },
      { fileIdNames: [null] },
      { fileIdNames: ["nope"] },
      { fileIdNames: [{ filename: "new.jpg" }] },
      { fileIdNames: [{ id: "", filename: "new.jpg" }] },
      { fileIdNames: [{ id: 42, filename: "new.jpg" }] },
      { fileIdNames: [{ id: fileA1.id, filename: "a/b.jpg" }] },
      { fileIdNames: [{ id: fileA1.id, filename: "" }] },
      { fileIdNames: [{ id: fileA1.id, filename: 42 }] },
      {
        fileIdNames: Array.from({ length: 501 }, (_, i) => ({
          id: `file-${i}`,
          filename: `new-${i}.jpg`,
        })),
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

  it("rejects unknown ids and ids from another account", async () => {
    const unknown = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { fileIdNames: [{ id: "no-such-file", filename: "new.jpg" }] },
    });
    expect(unknown.statusCode).toBe(404);

    const foreign = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { fileIdNames: [{ id: fileB.id, filename: "new.jpg" }] },
    });
    expect(foreign.statusCode).toBe(403);
    expect(queueItemMock).not.toHaveBeenCalled();
  });

  it("enqueues a rename per file when the request is valid", async () => {
    const res = await ctx.fastify.inject({
      method: "POST",
      url: url(accountA.id),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: {
        fileIdNames: [
          { id: fileA1.id, filename: "renamed-1.jpg" },
          { id: fileA2.id, filename: "renamed-2.jpg" },
        ],
      },
    });
    expect(res.statusCode).toBe(201);
    expect(queueItemMock).toHaveBeenCalledTimes(2);
    expect(queueItemMock).toHaveBeenCalledWith(
      accountA.id,
      `fileRename:${accountA.id}:${fileA1.id}`,
      { fileId: fileA1.id, filename: "renamed-1.jpg" },
      "fileRename",
      expect.anything(),
      [fileA1.id],
    );
    expect(queueItemMock).toHaveBeenCalledWith(
      accountA.id,
      `fileRename:${accountA.id}:${fileA2.id}`,
      { fileId: fileA2.id, filename: "renamed-2.jpg" },
      "fileRename",
      expect.anything(),
      [fileA2.id],
    );
  });
});
