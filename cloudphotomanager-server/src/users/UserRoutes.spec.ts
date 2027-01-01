import { LOGIN_CODE_COOKIE_SENTINEL } from "./LoginCodes";
import {
  routeSpecAuthHeaders,
  routeSpecAddUser,
  routeSpecCookieFromResponse,
  routeSpecSetup,
  routeSpecSignedCookieFor,
  routeSpecTokenFor,
  routeSpecTokenForWithAge,
  RouteSpecContext,
} from "../specTestUtils/RouteSpecHarness";

jest.mock("../analysis/AnalysisImages", () => ({
  AnalysisImagesGetLabels: jest.fn().mockResolvedValue([]),
  AnalysisImagesInit: jest.fn(),
  AnalysisImagesIsModelError: jest.fn(() => false),
}));

describe("UserRoutes", () => {
  let ctx: RouteSpecContext;

  beforeAll(async () => {
    ctx = await routeSpecSetup();
  });

  afterAll(async () => {
    await ctx.fastify.close();
  });

  it("reports initialization state", async () => {
    const res = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/status/initialization",
    });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ initialized: false });
  });

  it("bootstraps the first user as admin", async () => {
    const res = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/",
      payload: { name: "bootstrap", password: "pw-bootstrap" },
    });
    expect(res.statusCode).toBe(201);

    const user = await ctx.userData.UserDataGetByName(ctx.span, "bootstrap");
    expect(user).toBeTruthy();
    const permission =
      await ctx.userPermissionData.UserPermissionDataGetForUser(
        ctx.span,
        user.id,
      );
    expect(permission.info.isAdmin).toBe(true);

    const init = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/status/initialization",
    });
    expect(init.json()).toEqual({ initialized: true });
  });

  it("logs in with name/password and sets a signed httpOnly cookie", async () => {
    await routeSpecAddUser(ctx, { name: "alice", password: "pw-alice" });
    const res = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      payload: { name: "alice", password: "pw-alice" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.success).toBe(true);
    // The body never carries the JWT for cookie clients: only the non-secret
    // placeholder already used by the login-with-code flow.
    expect(body.token).toBe(LOGIN_CODE_COOKIE_SENTINEL);
    expect(body.token.split(".")).toHaveLength(1);

    const setCookie = ([] as string[]).concat(
      res.headers["set-cookie"] as any,
    )[0];
    expect(setCookie).toContain("token=");
    expect(setCookie.toLowerCase()).toContain("httponly");
    expect(setCookie.toLowerCase()).toContain("samesite=lax");
    expect(setCookie).toContain("Path=/");
    // The cookie is persistent (not a browser-session cookie): its Max-Age
    // matches the JWT validity so it survives a browser restart.
    expect(setCookie).toContain("Max-Age=3600");
    // The signed cookie holds the real three-segment JWT.
    const rawCookieValue = decodeURIComponent(
      setCookie.split(";")[0].slice("token=".length),
    );
    const unsigned = (ctx.fastify as any).unsignCookie(rawCookieValue);
    expect(unsigned.valid).toBe(true);
    expect(String(unsigned.value).split(".")).toHaveLength(3);
  });

  it("echoes a three-segment JWT on password login with an Authorization header", async () => {
    await routeSpecAddUser(ctx, {
      name: "header-login",
      password: "pw-header-login",
    });
    const res = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      headers: routeSpecAuthHeaders("stale-header-token"),
      payload: { name: "header-login", password: "pw-header-login" },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.token).not.toBe(LOGIN_CODE_COOKIE_SENTINEL);
    expect(body.token.split(".")).toHaveLength(3);
  });

  it("rejects an unknown user or a wrong password", async () => {
    const unknown = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      payload: { name: "nobody", password: "pw" },
    });
    expect(unknown.statusCode).toBe(403);

    const wrongPassword = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      payload: { name: "alice", password: "pw-wrong" },
    });
    expect(wrongPassword.statusCode).toBe(403);
  });

  it("authenticates from the signed cookie without echoing a token", async () => {
    const login = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      payload: { name: "alice", password: "pw-alice" },
    });
    const cookie = routeSpecCookieFromResponse(login);

    const res = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      headers: { cookie },
    });
    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.success).toBe(true);
    // A script must not be able to read a usable bearer token back out of a
    // cookie-based session.
    expect(body.token).toBeUndefined();
  });

  it("returns session info and echoes the token for header sessions", async () => {
    const alice = await ctx.userData.UserDataGetByName(ctx.span, "alice");
    const token = await routeSpecTokenFor(ctx, alice);

    const unauth = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/session",
    });
    expect(unauth.statusCode).toBe(403);

    const res = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/session",
      headers: routeSpecAuthHeaders(token),
    });
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.isAuthenticated).toBe(true);
    expect(body.userId).toBe(alice.id);
    expect(body.userName).toBe("alice");
    expect(body.permissions).toEqual({ isAdmin: false });

    const refreshed = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      headers: routeSpecAuthHeaders(token),
    });
    expect(refreshed.statusCode).toBe(201);
    expect(refreshed.json().token).toBeTruthy();
  });

  it("clears the session cookie on logout", async () => {
    const res = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/logout",
    });
    expect(res.statusCode).toBe(200);
    const setCookies = ([] as string[]).concat(
      res.headers["set-cookie"] as any,
    );
    expect(setCookies.some((c) => c.startsWith("token="))).toBe(true);
    expect(setCookies.some((c) => c.startsWith("__Host-token="))).toBe(true);
    expect(setCookies[0]).toContain("Expires=");
  });

  it("sets a Secure __Host- session cookie when COOKIE_SECURE is true", async () => {
    // A dedicated user: logging out bumps the token version, which would
    // invalidate later renewal tests that mint tokens for "alice".
    await routeSpecAddUser(ctx, {
      name: "secure-cookie",
      password: "pw-secure-cookie",
    });
    ctx.config.COOKIE_SECURE = "true";
    try {
      const login = await ctx.fastify.inject({
        method: "POST",
        url: "/api/users/session",
        payload: { name: "secure-cookie", password: "pw-secure-cookie" },
      });
      expect(login.statusCode).toBe(201);
      const setCookies = ([] as string[]).concat(
        login.headers["set-cookie"] as any,
      );
      expect(setCookies).toHaveLength(1);
      expect(setCookies[0]).toContain("__Host-token=");
      expect(setCookies[0]).toContain("Secure");
      expect(setCookies[0].toLowerCase()).toContain("httponly");
      expect(setCookies[0].toLowerCase()).toContain("samesite=lax");
      expect(setCookies[0]).toContain("Path=/");

      const logout = await ctx.fastify.inject({
        method: "POST",
        url: "/api/users/logout",
        headers: { cookie: setCookies[0].split(";")[0] },
      });
      const cleared = ([] as string[]).concat(
        logout.headers["set-cookie"] as any,
      );
      expect(cleared.some((c) => c.startsWith("token="))).toBe(true);
      expect(cleared.some((c) => c.startsWith("__Host-token="))).toBe(true);
    } finally {
      ctx.config.COOKIE_SECURE = "auto";
    }
  });

  it("validates access from header and cookie credentials", async () => {
    const denied = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/access/validate",
    });
    expect(denied.statusCode).toBe(403);

    const alice = await ctx.userData.UserDataGetByName(ctx.span, "alice");
    const token = await routeSpecTokenFor(ctx, alice);
    const allowed = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/access/validate",
      headers: routeSpecAuthHeaders(token),
    });
    expect(allowed.statusCode).toBe(200);

    const login = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      payload: { name: "alice", password: "pw-alice" },
    });
    const cookie = routeSpecCookieFromResponse(login);
    const allowedFromCookie = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/access/validate",
      headers: { cookie },
    });
    expect(allowedFromCookie.statusCode).toBe(200);
  });

  it("renews the session cookie when a GET /session token is older than half its validity", async () => {
    const alice = await ctx.userData.UserDataGetByName(ctx.span, "alice");
    const agedToken = routeSpecTokenForWithAge(
      ctx,
      alice,
      2000, // older than JWT_VALIDITY_DURATION / 2 (1800s)
    );
    const agedCookie = routeSpecSignedCookieFor(ctx, agedToken);

    const res = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/session",
      headers: { cookie: agedCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().isAuthenticated).toBe(true);

    const setCookie = ([] as string[]).concat(
      res.headers["set-cookie"] as any,
    )[0];
    expect(setCookie).toContain("token=");
    expect(setCookie).toContain("Max-Age=3600");

    // The renewed cookie carries a fresh, valid token.
    const renewedCookie = setCookie.split(";")[0];
    const followUp = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/session",
      headers: { cookie: renewedCookie },
    });
    expect(followUp.statusCode).toBe(200);
    expect(followUp.json().userName).toBe("alice");
  });

  it("does not renew a fresh cookie session", async () => {
    const login = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      payload: { name: "alice", password: "pw-alice" },
    });
    const freshCookie = routeSpecCookieFromResponse(login);

    const res = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/session",
      headers: { cookie: freshCookie },
    });
    expect(res.statusCode).toBe(200);
    expect(res.headers["set-cookie"]).toBeUndefined();
  });

  it("renews the session cookie on access validation and leaves header clients untouched", async () => {
    const alice = await ctx.userData.UserDataGetByName(ctx.span, "alice");
    const agedToken = routeSpecTokenForWithAge(ctx, alice, 2000);
    const agedCookie = routeSpecSignedCookieFor(ctx, agedToken);

    const renewed = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/access/validate",
      headers: { cookie: agedCookie },
    });
    expect(renewed.statusCode).toBe(200);
    const setCookie = ([] as string[]).concat(
      renewed.headers["set-cookie"] as any,
    )[0];
    expect(setCookie).toContain("token=");
    expect(setCookie).toContain("Max-Age=3600");

    // Authorization-header (API) clients never get a Set-Cookie.
    const fromHeader = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/access/validate",
      headers: routeSpecAuthHeaders(agedToken),
    });
    expect(fromHeader.statusCode).toBe(200);
    expect(fromHeader.headers["set-cookie"]).toBeUndefined();

    const headerSession = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/session",
      headers: routeSpecAuthHeaders(agedToken),
    });
    expect(headerSession.statusCode).toBe(200);
    expect(headerSession.headers["set-cookie"]).toBeUndefined();
  });

  it("changes the password of the authenticated user (A3 regression)", async () => {
    const alice = await ctx.userData.UserDataGetByName(ctx.span, "alice");
    const token = await routeSpecTokenFor(ctx, alice);

    const wrongOld = await ctx.fastify.inject({
      method: "PUT",
      url: "/api/users/password",
      headers: routeSpecAuthHeaders(token),
      payload: { password: "pw-alice2", passwordOld: "pw-nope" },
    });
    expect(wrongOld.statusCode).toBe(403);
    expect(wrongOld.json().error).toBe("Old Password Wrong");

    const changed = await ctx.fastify.inject({
      method: "PUT",
      url: "/api/users/password",
      headers: routeSpecAuthHeaders(token),
      payload: { password: "pw-alice2", passwordOld: "pw-alice" },
    });
    expect(changed.statusCode).toBe(201);

    const oldPassword = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      payload: { name: "alice", password: "pw-alice" },
    });
    expect(oldPassword.statusCode).toBe(403);

    const newPassword = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      payload: { name: "alice", password: "pw-alice2" },
    });
    expect(newPassword.statusCode).toBe(201);
  });

  it("restricts user administration to admins", async () => {
    const alice = await ctx.userData.UserDataGetByName(ctx.span, "alice");
    const aliceToken = await routeSpecTokenFor(ctx, alice);
    const admin = await routeSpecAddUser(ctx, {
      name: "admin",
      password: "pw-admin",
      isAdmin: true,
    });
    const adminToken = await routeSpecTokenFor(ctx, admin);

    const listDenied = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/",
      headers: routeSpecAuthHeaders(aliceToken),
    });
    expect(listDenied.statusCode).toBe(403);

    const listAllowed = await ctx.fastify.inject({
      method: "GET",
      url: "/api/users/",
      headers: routeSpecAuthHeaders(adminToken),
    });
    expect(listAllowed.statusCode).toBe(201);
    const names = listAllowed.json().users.map((u: any) => u.name);
    expect(names).toContain("alice");
    expect(names).toContain("admin");

    const createDenied = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/",
      headers: routeSpecAuthHeaders(aliceToken),
      payload: { name: "denied-user", password: "pw" },
    });
    expect(createDenied.statusCode).toBe(403);

    const createAllowed = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/",
      headers: routeSpecAuthHeaders(adminToken),
      payload: { name: "bob", password: "pw-bob-1234" },
    });
    expect(createAllowed.statusCode).toBe(201);

    const createDuplicate = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/",
      headers: routeSpecAuthHeaders(adminToken),
      payload: { name: "bob", password: "pw-bob-1234" },
    });
    expect(createDuplicate.statusCode).toBe(400);

    const deleteDenied = await ctx.fastify.inject({
      method: "DELETE",
      url: `/api/users/${alice.id}`,
      headers: routeSpecAuthHeaders(aliceToken),
    });
    expect(deleteDenied.statusCode).toBe(403);

    const deleteMissing = await ctx.fastify.inject({
      method: "DELETE",
      url: "/api/users/no-such-user",
      headers: routeSpecAuthHeaders(adminToken),
    });
    expect(deleteMissing.statusCode).toBe(404);

    const bob = await ctx.userData.UserDataGetByName(ctx.span, "bob");
    const deleteAllowed = await ctx.fastify.inject({
      method: "DELETE",
      url: `/api/users/${bob.id}`,
      headers: routeSpecAuthHeaders(adminToken),
    });
    expect(deleteAllowed.statusCode).toBe(202);
    expect(await ctx.userData.UserDataGet(ctx.span, bob.id)).toBeNull();
    const bobPermission =
      await ctx.userPermissionData.UserPermissionDataGetForUser(
        ctx.span,
        bob.id,
      );
    expect(bobPermission.info.isAdmin).toBe(false);
    expect(bobPermission.info.folders).toEqual([]);
  });

  it("restricts permission management to admins", async () => {
    const alice = await ctx.userData.UserDataGetByName(ctx.span, "alice");
    const aliceToken = await routeSpecTokenFor(ctx, alice);
    const admin = await ctx.userData.UserDataGetByName(ctx.span, "admin");
    const adminToken = await routeSpecTokenFor(ctx, admin);

    const denied = await ctx.fastify.inject({
      method: "GET",
      url: `/api/users/${alice.id}/permissions`,
      headers: routeSpecAuthHeaders(aliceToken),
    });
    expect(denied.statusCode).toBe(403);

    const allowed = await ctx.fastify.inject({
      method: "GET",
      url: `/api/users/${alice.id}/permissions`,
      headers: routeSpecAuthHeaders(adminToken),
    });
    expect(allowed.statusCode).toBe(200);
    expect(allowed.json().info.isAdmin).toBe(false);
  });

  it("keys the login throttle on the trusted client IP and the user name", async () => {
    const attempt = (name: string, forwardedFor = "203.0.113.10") =>
      ctx.fastify.inject({
        method: "POST",
        url: "/api/users/session",
        headers: { "x-forwarded-for": forwardedFor },
        payload: { name, password: "pw-wrong" },
      });

    // LOGIN_MAX_ATTEMPTS (20) failures are allowed; the next one is throttled.
    for (let i = 0; i < 20; i++) {
      const res = await attempt("throttle-target");
      expect(res.statusCode).toBe(403);
    }
    const throttled = await attempt("throttle-target");
    expect(throttled.statusCode).toBe(429);

    // A different client IP gets its own bucket.
    const otherIp = await attempt("throttle-target", "203.0.113.11");
    expect(otherIp.statusCode).toBe(403);

    // The user name is part of the key and compared case-insensitively.
    const sameIpOtherCase = await attempt("Throttle-Target");
    expect(sameIpOtherCase.statusCode).toBe(429);
    const sameIpOtherUser = await attempt("throttle-other");
    expect(sameIpOtherUser.statusCode).toBe(403);

    // X-Forwarded-For from an untrusted peer is ignored: this request must
    // not share the exhausted 203.0.113.10 bucket.
    const spoofed = await ctx.fastify.inject({
      method: "POST",
      url: "/api/users/session",
      remoteAddress: "198.51.100.7",
      headers: { "x-forwarded-for": "203.0.113.10" },
      payload: { name: "throttle-target", password: "pw-wrong" },
    });
    expect(spoofed.statusCode).toBe(403);
  });

  it(
    "resets the login throttle after a successful login",
    async () => {
      await routeSpecAddUser(ctx, {
        name: "throttle-reset-user",
        password: "pw-reset-1234",
      });
      const attempt = (password: string) =>
        ctx.fastify.inject({
          method: "POST",
          url: "/api/users/session",
          headers: { "x-forwarded-for": "198.51.100.30" },
          payload: { name: "throttle-reset-user", password },
        });

      // 19 failures stay below LOGIN_MAX_ATTEMPTS (20).
      for (let i = 0; i < 19; i++) {
        expect((await attempt("pw-wrong")).statusCode).toBe(403);
      }
      const ok = await attempt("pw-reset-1234");
      expect(ok.statusCode).toBe(201);
      expect(ok.json().token).toBe(LOGIN_CODE_COOKIE_SENTINEL);

      // The success cleared the bucket: 19 more failures are still 403, not
      // throttled.
      for (let i = 0; i < 19; i++) {
        expect((await attempt("pw-wrong")).statusCode).toBe(403);
      }
    },
    30000,
  );

  it("throttles repeated wrong old passwords on password change and resets on success", async () => {
    const user = await routeSpecAddUser(ctx, {
      name: "pwchange-throttle",
      password: "pw-old-1234",
    });
    let token = await routeSpecTokenFor(ctx, user);
    const change = (passwordOld: string, password: string) =>
      ctx.fastify.inject({
        method: "PUT",
        url: "/api/users/password",
        headers: routeSpecAuthHeaders(token),
        payload: { password, passwordOld },
      });

    // 9 failures stay below PASSWORD_CHANGE_MAX_ATTEMPTS (10).
    for (let i = 0; i < 9; i++) {
      const wrong = await change("pw-nope", "pw-new-1234");
      expect(wrong.statusCode).toBe(403);
      expect(wrong.json().error).toBe("Old Password Wrong");
    }

    const changed = await change("pw-old-1234", "pw-new-1234");
    expect(changed.statusCode).toBe(201);
    // Authorization-header clients receive the refreshed JWT.
    expect(changed.json().token.split(".")).toHaveLength(3);
    token = changed.json().token;

    // The success reset the bucket: another wrong old password is 403, not
    // throttled.
    const wrongAfter = await change("pw-old-1234", "pw-other-1234");
    expect(wrongAfter.statusCode).toBe(403);
    expect(wrongAfter.json().error).toBe("Old Password Wrong");
  });
});
