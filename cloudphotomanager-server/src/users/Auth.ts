import { Span } from "@opentelemetry/sdk-trace";
import * as jwt from "jsonwebtoken";
import * as path from "path";
import { v4 as uuidv4 } from "uuid";
import { Config } from "../Config";
import { User } from "../model/User";
import { UserSession } from "../model/UserSession";
import { OTelLogger, OTelTracer } from "../OTelContext";
import {
  SqlDbUtilsExecSQL,
  SqlDbUtilsQuerySQL,
} from "@devopsplaybook.io/common-utils";
import { UserDataGet } from "./UserData";
import { UserPermissionDataGetForUser } from "./UserPermissionData";

const logger = OTelLogger().createModuleLogger(path.basename(__filename));
let config: Config;

export async function AuthInit(context: Span, configIn: Config) {
  config = configIn;
  const span = OTelTracer().startSpan("Auth_init", context);
  try {
    const authKeyRaw = await SqlDbUtilsQuerySQL(
      span,
      "SELECT * FROM metadata WHERE type='auth_token'",
    );
    if (authKeyRaw.length == 0) {
      configIn.JWT_KEY = uuidv4();
      await SqlDbUtilsExecSQL(
        span,
        "INSERT INTO metadata (type, value, dateCreated) VALUES ('auth_token', ?, ?)",
        [configIn.JWT_KEY, new Date().toISOString()],
      );
    } else {
      configIn.JWT_KEY = authKeyRaw[0].value;
    }
  } finally {
    span.end();
  }
}

export async function AuthGenerateJWT(
  context: Span,
  user: User,
): Promise<string> {
  const span = OTelTracer().startSpan("Auth_generateJWT", context);
  try {
    const userPermission = await UserPermissionDataGetForUser(span, user.id);
    return jwt.sign(
      {
        exp: Math.floor(Date.now() / 1000) + config.JWT_VALIDITY_DURATION,
        userId: user.id,
        userName: user.name,
        tokenVersion: user.tokenVersion ?? 0,
        permissions: { isAdmin: userPermission.info.isAdmin },
      },
      config.JWT_KEY,
    );
  } finally {
    span.end();
  }
}

// Resolves the raw JWT from the Authorization header (API clients) or from
// the signed httpOnly session cookie (web app). Both the legacy `token` cookie
// and the `__Host-token` cookie are accepted so sessions survive a change of
// the Secure setting.
interface AuthCookieToken {
  token: string;
  cookieName: string;
}

export function AuthCookieNames(): string[] {
  return ["__Host-token", "token"];
}

function AuthRequestCookieGet(req: any): AuthCookieToken | undefined {
  for (const cookieName of AuthCookieNames()) {
    try {
      const signedToken = req.cookies?.[cookieName];
      if (signedToken && typeof req.unsignCookie === "function") {
        const unsigned = req.unsignCookie(signedToken);
        if (unsigned?.valid) {
          return { token: unsigned.value, cookieName };
        }
      }
    } catch {
      return undefined;
    }
  }
  return undefined;
}

function AuthRequestTokenGet(req: any): string | undefined {
  if (req.headers?.authorization) {
    return req.headers.authorization.split(" ")[1];
  }
  return AuthRequestCookieGet(req)?.token;
}

export async function AuthGetUserSession(req: any): Promise<UserSession> {
  const userSession: UserSession = { isAuthenticated: false };

  const token = AuthRequestTokenGet(req);
  if (!token) {
    return userSession;
  }

  let info: jwt.JwtPayload;
  try {
    info = jwt.verify(token, config.JWT_KEY) as jwt.JwtPayload;
  } catch (err) {
    logger.debug("Invalid or expired session token", err);
    return userSession;
  }
  if (!info.userId) {
    return userSession;
  }

  const span = OTelTracer().startSpan("Auth_getUserSession");
  try {
    // The user row and the live permissions are reloaded on every request: a
    // deleted user, a demoted admin or a revoked token version must lose
    // access at the next request instead of when the JWT expires.
    const user = await UserDataGet(span, info.userId);
    if (!user) {
      return userSession;
    }
    const tokenVersion = Number(info.tokenVersion ?? 0);
    if (tokenVersion !== (user.tokenVersion ?? 0)) {
      return userSession;
    }
    const userPermission = await UserPermissionDataGetForUser(span, user.id);
    userSession.userId = user.id;
    userSession.userName = user.name;
    userSession.permissions = {
      isAdmin: userPermission?.info?.isAdmin === true,
    };
    userSession.tokenVersion = tokenVersion;
    userSession.tokenExp = typeof info.exp === "number" ? info.exp : undefined;
    userSession.isAuthenticated = true;
    return userSession;
  } finally {
    span.end();
  }
}
 
// Validates a WebSocket upgrade request with the same credentials as the
// REST API (Authorization header win, else signed session cookie). The web
// app relies on the cookie sent with the same-origin handshake; tokens are
// no longer accepted from the query string.
export async function AuthValidateWsRequest(req: any): Promise<UserSession> {
  return AuthGetUserSession(req);
}

export function AuthIsAdmin(userSession: UserSession): boolean {
  if (userSession.permissions && userSession.permissions.isAdmin) {
    return true;
  }
  return false;
}

// Session cookie: not readable by JavaScript (httpOnly) so a XSS cannot
// exfiltrate the session; lax same-site keeps the SPA same-origin flows;
// maxAge (seconds, like JWT_VALIDITY_DURATION) makes the cookie persistent
// across browser restarts and aligned with the JWT validity. `secure` is set
// whenever the session travels over TLS (see COOKIE_SECURE).
export function AuthCookieSecure(req: any): boolean {
  const setting = String(config?.COOKIE_SECURE || "auto").toLowerCase();
  if (setting === "true") {
    return true;
  }
  if (setting === "false") {
    return false;
  }
  // "auto": the cookie is Secure when Fastify saw the request over HTTPS
  // (trustProxy:"loopback" makes req.protocol honour the bundled proxy).
  return req?.protocol === "https";
}

export function AuthSessionCookieName(secure: boolean): string {
  // The __Host- prefix hardens the cookie (no Domain, Path=/, Secure); it is
  // only usable while the cookie is Secure.
  return secure ? "__Host-token" : "token";
}

export function AuthSessionCookieOptions(secure: boolean) {
  return {
    path: "/",
    signed: true,
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    maxAge: config.JWT_VALIDITY_DURATION,
  };
}

// Sliding renewal for browser sessions: when a cookie-authenticated request
// carries a token older than half of JWT_VALIDITY_DURATION, re-issue a fresh
// JWT and refresh the persistent cookie so an actively used session never
// expires. Authorization-header clients are left untouched (they re-POST
// /session for fresh tokens).
export async function AuthRenewSessionIfDue(
  context: Span,
  req: any,
  res: any,
): Promise<void> {
  if (req.headers?.authorization) {
    return;
  }
  const cookieToken = AuthRequestCookieGet(req);
  if (!cookieToken) {
    return;
  }
  const token = cookieToken.token;
  let info: jwt.JwtPayload;
  try {
    info = jwt.verify(token, config.JWT_KEY) as jwt.JwtPayload;
  } catch {
    return;
  }
  // jsonwebtoken stamps `iat` at signing time; renew once the token is older
  // than half of its validity.
  if (!info.iat || !info.userId) {
    return;
  }
  const ageSeconds = Math.floor(Date.now() / 1000) - info.iat;
  if (ageSeconds < config.JWT_VALIDITY_DURATION / 2) {
    return;
  }
  const user = await UserDataGet(context, info.userId);
  if (!user) {
    return;
  }
  // A token that was revoked (logout, password/permission change) must never
  // be traded for a fresh one.
  if (Number(info.tokenVersion ?? 0) !== (user.tokenVersion ?? 0)) {
    return;
  }
  // Re-issue under the same cookie name so the browser does not end up with
  // two session cookies; a __Host- cookie stays Secure regardless of config.
  const secure =
    AuthCookieSecure(req) || cookieToken.cookieName === "__Host-token";
  const freshToken = await AuthGenerateJWT(context, user);
  (res as any).setCookie(
    AuthSessionCookieName(secure),
    freshToken,
    AuthSessionCookieOptions(secure),
  );
}
