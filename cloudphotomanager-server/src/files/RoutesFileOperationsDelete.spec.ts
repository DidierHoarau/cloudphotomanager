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

describe("RoutesFileOperationsDelete", () => {
  let ctx: RouteSpecContext;
  let accountA: any;
  let fileA: any;
  let tokenAdmin: string;

  beforeAll(async () => {
    ctx = await routeSpecSetup();
    accountA = await routeSpecCreateAccount(ctx, "acct-del-op");
    const folderA = await routeSpecCreateFolder(ctx, accountA.id, "/p");
    fileA = await routeSpecCreateFile(ctx, accountA.id, folderA, "a.jpg");
    const admin = await routeSpecAddUser(ctx, {
      name: "admin-del",
      password: "pw",
      isAdmin: true,
    });
    tokenAdmin = await routeSpecTokenFor(ctx, admin);
  });

  afterAll(async () => {
    await ctx.fastify.close();
  });

  const url = () =>
    `/api/accounts/${accountA.id}/files/batch/operations/fileDelete`;

  it("returns 400 (not 500) when the body is missing", async () => {
    const res = await ctx.fastify.inject({
      method: "POST",
      url: url(),
      headers: routeSpecAuthHeaders(tokenAdmin),
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toContain("fileIdList");
  });

  it("rejects empty, non-array, mixed or oversized lists with 400", async () => {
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
  });

  it("moves the files to the trash for an admin", async () => {
    const res = await ctx.fastify.inject({
      method: "POST",
      url: url(),
      headers: routeSpecAuthHeaders(tokenAdmin),
      payload: { fileIdList: [fileA.id] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ trashed: 1 });

    const stored = await ctx.fileData.FileDataGet(ctx.span, fileA.id);
    expect(stored.trashed).toBe(1);
  });
});
