import { SqlDbUtilsExecSQL } from "@devopsplaybook.io/common-utils";
import { routeSpecSetup, RouteSpecContext } from "../specTestUtils/RouteSpecHarness";

jest.mock("../analysis/AnalysisImages", () => ({
  AnalysisImagesGetLabels: jest.fn().mockResolvedValue([]),
  AnalysisImagesInit: jest.fn(),
  AnalysisImagesIsModelError: jest.fn(() => false),
}));

describe("UserRoutes bootstrap", () => {
  let ctx: RouteSpecContext;

  beforeAll(async () => {
    ctx = await routeSpecSetup();
  });

  afterAll(async () => {
    ctx.config.SETUP_TOKEN = "";
    await ctx.fastify.close();
  });

  // Simulates a fresh instance without re-initialising the SQLite handle.
  function clearUsers(): void {
    SqlDbUtilsExecSQL(ctx.span, "DELETE FROM users_permissions");
    SqlDbUtilsExecSQL(ctx.span, "DELETE FROM users");
  }

  it("creates exactly one admin when two bootstrap requests race", async () => {
    clearUsers();
    const post = (name: string) =>
      ctx.fastify.inject({
        method: "POST",
        url: "/api/users/",
        payload: { name, password: `pw-${name}` },
      });

    const [first, second] = await Promise.all([
      post("race-one"),
      post("race-two"),
    ]);
    const statuses = [first.statusCode, second.statusCode].sort();
    expect(statuses).toEqual([201, 403]);

    const users = await ctx.userData.UserDataList(ctx.span);
    expect(users).toHaveLength(1);
    const adminCount =
      await ctx.userPermissionData.UserPermissionDataCountAdmins(ctx.span);
    expect(adminCount).toBe(1);
  });

  it("requires the setup token when SETUP_TOKEN is configured", async () => {
    clearUsers();
    ctx.config.SETUP_TOKEN = "setup-secret";
    try {
      const payload = { name: "guarded", password: "pw-guarded" };

      const missing = await ctx.fastify.inject({
        method: "POST",
        url: "/api/users/",
        payload,
      });
      expect(missing.statusCode).toBe(403);

      const wrong = await ctx.fastify.inject({
        method: "POST",
        url: "/api/users/",
        headers: { "x-setup-token": "not-the-token" },
        payload,
      });
      expect(wrong.statusCode).toBe(403);
      expect(await ctx.userData.UserDataList(ctx.span)).toHaveLength(0);

      const allowed = await ctx.fastify.inject({
        method: "POST",
        url: "/api/users/",
        headers: { "x-setup-token": "setup-secret" },
        payload,
      });
      expect(allowed.statusCode).toBe(201);
      const users = await ctx.userData.UserDataList(ctx.span);
      expect(users).toHaveLength(1);
      expect(
        await ctx.userPermissionData.UserPermissionDataCountAdmins(ctx.span),
      ).toBe(1);

      // Once claimed, an anonymous request can no longer create an admin.
      const afterClaim = await ctx.fastify.inject({
        method: "POST",
        url: "/api/users/",
        headers: { "x-setup-token": "setup-secret" },
        payload: { name: "second", password: "pw-second" },
      });
      expect(afterClaim.statusCode).toBe(403);
    } finally {
      ctx.config.SETUP_TOKEN = "";
    }
  });
});
