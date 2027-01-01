import { OTelRequestSpan } from "@devopsplaybook.io/otel-utils-fastify";
import { FastifyInstance } from "fastify";
import * as crypto from "crypto";
import { Config } from "../Config";
import { User } from "../model/User";
import { UserPermission } from "../model/UserPermission";
import {
  AuthCookieSecure,
  AuthGenerateJWT,
  AuthGetUserSession,
  AuthIsAdmin,
  AuthRenewSessionIfDue,
  AuthSessionCookieName,
  AuthSessionCookieOptions,
} from "./Auth";
import {
  UserDataAddFirstStatement,
  UserDataAddStatement,
  UserDataBumpTokenVersion,
  UserDataDeleteStatement,
  UserDataGet,
  UserDataGetByName,
  UserDataList,
  UserDataUpdate,
} from "./UserData";
import {
  UserPasswordCheckPassword,
  UserPasswordDummyCheckPassword,
  UserPasswordSetPassword,
} from "./UserPassword";
import { UserPasswordValidate } from "./UserPasswordPolicy";
import {
  UserPermissionDataCountAdmins,
  UserPermissionDataDeleteForUserStatement,
  UserPermissionDataGetForUser,
  UserPermissionDataUpdateForUser,
  UserPermissionDataUpdateForUserStatement,
} from "./UserPermissionData";
import { UserPermissionInfoValidate } from "./UserPermissionValidation";
import {
  LoginThrottleCheck,
  LoginThrottleFail,
  LoginThrottleSuccess,
} from "./LoginThrottle";
import { LOGIN_CODE_COOKIE_SENTINEL } from "./LoginCodes";
import { SyncRoutesCloseUserSockets } from "../sync/SyncRoutes";
import { SqlDbUtilsGetDatabase } from "@devopsplaybook.io/common-utils";
import { OTelLogger } from "../OTelContext";

const logger = OTelLogger().createModuleLogger("UserRoutes");

const LOGIN_MAX_ATTEMPTS = 20;
const PASSWORD_CHANGE_MAX_ATTEMPTS = 10;

// Length-checked constant-time comparison of the bootstrap setup token.
function UserSetupTokenMatches(
  expectedToken: string,
  headerValue: string | string[] | undefined,
): boolean {
  const provided = Array.isArray(headerValue) ? headerValue[0] : headerValue;
  if (!provided) {
    return false;
  }
  const expected = Buffer.from(expectedToken);
  const received = Buffer.from(provided);
  if (expected.length !== received.length) {
    return false;
  }
  return crypto.timingSafeEqual(expected, received);
}

export class UserRoutes {
  //
  constructor(private readonly config: Config) {
    // Fastify invokes getRoutes detached (as a plugin): bind so the handlers
    // can reach the instance config.
    this.getRoutes = this.getRoutes.bind(this);
  }

  public async getRoutes(fastify: FastifyInstance): Promise<void> {
    //
    fastify.get("/status/initialization", async (req, res) => {
      const span = OTelRequestSpan(req);
      if ((await UserDataList(span)).length === 0) {
        res.status(200).send({ initialized: false });
      } else {
        res.status(200).send({ initialized: true });
      }
    });

    fastify.post<{
      Body: {
        name: string;
        password: string;
      };
    }>("/session", async (req, res) => {
      const span = OTelRequestSpan(req);
      const secure = AuthCookieSecure(req);
      let user: User;
      // From token
      const userSession = await AuthGetUserSession(req);
      if (userSession.isAuthenticated) {
        user = await UserDataGet(span, userSession.userId);
        const token = await AuthGenerateJWT(span, user);
        (res as any).setCookie(
          AuthSessionCookieName(secure),
          token,
          AuthSessionCookieOptions(secure),
        );
        // Do not echo the token when the session came from the httpOnly
        // cookie: a script calling this endpoint would otherwise be able to
        // read a usable bearer token back out. API clients using the
        // Authorization header keep receiving it.
        if (req.headers?.authorization) {
          return res.status(201).send({ success: true, token });
        }
        return res.status(201).send({ success: true });
      }

      // From User/Pass
      const name = req.body?.name;
      const password = req.body?.password;
      if (!name) {
        return res.status(400).send({ error: "Missing: Name" });
      }
      if (!password) {
        return res.status(400).send({ error: "Missing: Password" });
      }
      // Throttle keyed by IP + lowercased name: a single account cannot be
      // brute-forced even when the attacker rotates IPs partially, and a
      // shared IP does not lock out other users.
      const throttleKey = `login:${req.ip || "unknown"}:${name.toLowerCase()}`;
      const throttle = LoginThrottleCheck(throttleKey, LOGIN_MAX_ATTEMPTS);
      if (!throttle.allowed) {
        logger.warn(
          `Login throttled for ${name} from ${req.ip || "unknown"}`,
          span,
        );
        res.header("Retry-After", String(throttle.retryAfterSeconds));
        return res.status(429).send({ error: "Too Many Attempts" });
      }
      user = await UserDataGetByName(span, name);
      if (!user) {
        // Compare against a dummy hash so an unknown user costs the same
        // bcrypt work as a known one (no timing-based username enumeration).
        await UserPasswordDummyCheckPassword(password);
        LoginThrottleFail(throttleKey, LOGIN_MAX_ATTEMPTS);
        logger.warn(
          `Login failed for unknown user ${name} from ${req.ip || "unknown"}`,
          span,
        );
        return res.status(403).send({ error: "Authentication Failed" });
      } else if (await UserPasswordCheckPassword(span, user, password)) {
        LoginThrottleSuccess(throttleKey);
        const token = await AuthGenerateJWT(span, user);
        (res as any).setCookie(
          AuthSessionCookieName(secure),
          token,
          AuthSessionCookieOptions(secure),
        );
        // Mirror the cookie-reissue branch above: only API clients that
        // authenticated with an Authorization header receive the JWT in the
        // body; cookie clients get a non-secret placeholder so a script
        // cannot read a usable bearer token back out.
        if (req.headers?.authorization) {
          return res.status(201).send({ success: true, token });
        }
        return res
          .status(201)
          .send({ success: true, token: LOGIN_CODE_COOKIE_SENTINEL });
      } else {
        LoginThrottleFail(throttleKey, LOGIN_MAX_ATTEMPTS);
        logger.warn(
          `Login failed for ${name} from ${req.ip || "unknown"}`,
          span,
        );
        return res.status(403).send({ error: "Authentication Failed" });
      }
    });

    // Current session info (cookie or Authorization header). Used by the web
    // app to know who is logged in and whether the user is an admin.
    fastify.get("/session", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!userSession.isAuthenticated) {
        return res.status(403).send({ error: "Access Denied" });
      }
      // Sliding renewal: refresh the persistent cookie when the token is due.
      await AuthRenewSessionIfDue(span, req, res);
      return res.status(200).send({
        isAuthenticated: true,
        userId: userSession.userId,
        userName: userSession.userName,
        permissions: userSession.permissions,
      });
    });

    // Clears the session cookie and revokes every token issued to the user:
    // a copied JWT stops working as soon as the logout has been processed.
    fastify.post("/logout", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (userSession.isAuthenticated) {
        await UserDataBumpTokenVersion(span, userSession.userId);
        SyncRoutesCloseUserSockets(userSession.userId);
      }
      (res as any).clearCookie("token", { path: "/" });
      (res as any).clearCookie("__Host-token", { path: "/", secure: true });
      return res.status(200).send({});
    });

    fastify.get("/", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      res.status(201).send({ users: await UserDataList(span) });
    });

    fastify.post<{
      Body: {
        name: string;
        password: string;
      };
    }>("/", async (req, res) => {
      const span = OTelRequestSpan(req);
      const isInitialized = (await UserDataList(span)).length > 0;
      const userSession = await AuthGetUserSession(req);
      const isAdmin = AuthIsAdmin(userSession);
      if (isInitialized && !isAdmin) {
        return res.status(403).send({ error: "Access Denied" });
      }
      const name = req.body?.name;
      const password = req.body?.password;
      const newUser = new User();
      if (!name) {
        return res.status(400).send({ error: "Missing: Name" });
      }
      if (!password) {
        return res.status(400).send({ error: "Missing: Password" });
      }
      const passwordError = UserPasswordValidate(password);
      if (passwordError) {
        return res.status(400).send({ error: passwordError });
      }
      newUser.name = name;
      await UserPasswordSetPassword(span, newUser, password);

      if (isInitialized) {
        // Admin creating a regular user.
        if (await UserDataGetByName(span, newUser.name)) {
          return res.status(400).send({ error: "Username Already Exists" });
        }
        const userPermission = new UserPermission();
        userPermission.userId = newUser.id;
        userPermission.info.isAdmin = false;
        // The user and its permission row must be created atomically.
        const apply = SqlDbUtilsGetDatabase().transaction(() => {
          UserDataAddStatement(span, newUser);
          UserPermissionDataUpdateForUserStatement(
            span,
            newUser.id,
            userPermission,
          );
        });
        apply();
        return res.status(201).send({});
      }

      // Bootstrap of the first user (the admin). An optional setup token
      // must match before an unclaimed instance can be claimed.
      if (this.config.SETUP_TOKEN) {
        if (
          !UserSetupTokenMatches(
            this.config.SETUP_TOKEN,
            req.headers?.["x-setup-token"],
          )
        ) {
          return res.status(403).send({ error: "Access Denied" });
        }
      }
      const userPermission = new UserPermission();
      userPermission.userId = newUser.id;
      userPermission.info.isAdmin = true;
      // Conditional insert: the row is only written when the users table is
      // still empty, inside an IMMEDIATE transaction so two concurrent
      // bootstrap requests cannot both create an admin.
      let created = false;
      const applyFirst = SqlDbUtilsGetDatabase().transaction(() => {
        created = UserDataAddFirstStatement(span, newUser);
        if (created) {
          UserPermissionDataUpdateForUserStatement(
            span,
            newUser.id,
            userPermission,
          );
        }
      });
      applyFirst.immediate();
      if (!created) {
        return res
          .status(403)
          .send({ error: "Initialization already completed" });
      }
      return res.status(201).send({});
    });

    fastify.delete<{
      Params: {
        userId: string;
      };
    }>("/:userId", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      if (req.params.userId === userSession.userId) {
        return res
          .status(403)
          .send({ error: "Cannot delete the current user" });
      }
      const target = await UserDataGet(span, req.params.userId);
      if (!target) {
        return res.status(404).send({ error: "Not Found" });
      }
      const targetPermission = await UserPermissionDataGetForUser(
        span,
        req.params.userId,
      );
      if (
        targetPermission?.info?.isAdmin === true &&
        (await UserPermissionDataCountAdmins(span)) <= 1
      ) {
        return res.status(403).send({ error: "Cannot delete the last admin" });
      }
      // The user and its permission row must be deleted atomically.
      const applyDelete = SqlDbUtilsGetDatabase().transaction(() => {
        UserDataDeleteStatement(span, req.params.userId);
        UserPermissionDataDeleteForUserStatement(span, req.params.userId);
      });
      applyDelete();
      SyncRoutesCloseUserSockets(req.params.userId);
      res.status(202).send({});
    });

    fastify.put<{
      Body: {
        password: string;
        passwordOld: string;
      };
    }>("/password", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!userSession.isAuthenticated) {
        return res.status(403).send({ error: "Access Denied" });
      }
      const throttleKey = `password:${userSession.userId}`;
      const throttle = LoginThrottleCheck(
        throttleKey,
        PASSWORD_CHANGE_MAX_ATTEMPTS,
      );
      if (!throttle.allowed) {
        res.header("Retry-After", String(throttle.retryAfterSeconds));
        return res.status(429).send({ error: "Too Many Attempts" });
      }
      const user = await UserDataGet(span, userSession.userId);
      if (!user) {
        return res.status(404).send({ error: "Not Found" });
      }
      const newPassword = req.body?.password;
      const oldPassword = req.body?.passwordOld;
      if (!newPassword) {
        return res.status(400).send({ error: "Missing: Password" });
      }
      const passwordError = UserPasswordValidate(newPassword);
      if (passwordError) {
        return res.status(400).send({ error: passwordError });
      }
      if (!(await UserPasswordCheckPassword(span, user, oldPassword))) {
        LoginThrottleFail(throttleKey, PASSWORD_CHANGE_MAX_ATTEMPTS);
        return res.status(403).send({ error: "Old Password Wrong" });
      }
      await UserPasswordSetPassword(span, user, newPassword);
      await UserDataUpdate(span, user);
      LoginThrottleSuccess(throttleKey);
      // Changing the password revokes every existing session, then the
      // caller gets a fresh credential so it stays logged in.
      await UserDataBumpTokenVersion(span, user.id);
      SyncRoutesCloseUserSockets(user.id);
      const refreshed = await UserDataGet(span, user.id);
      const token = await AuthGenerateJWT(span, refreshed);
      const secure = AuthCookieSecure(req);
      (res as any).setCookie(
        AuthSessionCookieName(secure),
        token,
        AuthSessionCookieOptions(secure),
      );
      if (req.headers?.authorization) {
        return res.status(201).send({ token });
      }
      return res.status(201).send({});
    });

    fastify.get<{
      Params: {
        userId: string;
      };
    }>("/:userId/permissions", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      if (!(await UserDataGet(span, req.params.userId))) {
        return res.status(404).send({ error: "Not Found" });
      }
      res
        .status(200)
        .send(await UserPermissionDataGetForUser(span, req.params.userId));
    });

    fastify.put<{
      Params: {
        userId: string;
      };
      Body: {
        info: any;
      };
    }>("/:userId/permissions", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!AuthIsAdmin(userSession)) {
        return res.status(403).send({ error: "Access Denied" });
      }
      if (!(await UserDataGet(span, req.params.userId))) {
        return res.status(404).send({ error: "Not Found" });
      }
      const validation = await UserPermissionInfoValidate(span, req.body?.info);
      if (!validation.info) {
        return res.status(400).send({ error: validation.error });
      }
      const currentPermission = await UserPermissionDataGetForUser(
        span,
        req.params.userId,
      );
      if (
        currentPermission?.info?.isAdmin === true &&
        validation.info.isAdmin === false &&
        (await UserPermissionDataCountAdmins(span)) <= 1
      ) {
        return res
          .status(403)
          .send({ error: "Cannot demote the last admin" });
      }
      const permissions = await UserPermissionDataGetForUser(
        span,
        req.params.userId,
      );
      permissions.info = validation.info;
      await UserPermissionDataUpdateForUser(
        span,
        req.params.userId,
        permissions,
      );
      // A permission change revokes the target's sessions so a demoted admin
      // or a user whose grants were removed cannot keep the old context.
      await UserDataBumpTokenVersion(span, req.params.userId);
      SyncRoutesCloseUserSockets(req.params.userId);
      if (req.params.userId === userSession.userId) {
        const refreshed = await UserDataGet(span, userSession.userId);
        const token = await AuthGenerateJWT(span, refreshed);
        const secure = AuthCookieSecure(req);
        (res as any).setCookie(
          AuthSessionCookieName(secure),
          token,
          AuthSessionCookieOptions(secure),
        );
        if (req.headers?.authorization) {
          return res.status(201).send({ token });
        }
      }
      res.status(201).send({});
    });

    fastify.get("/access/validate", async (req, res) => {
      const span = OTelRequestSpan(req);
      const userSession = await AuthGetUserSession(req);
      if (!userSession.isAuthenticated) {
        return res.status(403).send({ error: "Access Denied" });
      }
      // Sliding renewal: the web auth middleware calls this endpoint on every
      // navigation, so an actively used session keeps rolling forward.
      await AuthRenewSessionIfDue(span, req, res);
      res.status(200).send({});
    });
  }
}
