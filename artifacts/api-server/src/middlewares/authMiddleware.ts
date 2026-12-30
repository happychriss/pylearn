import * as oidc from "openid-client";
import { type Request, type Response, type NextFunction } from "express";
import {
  clearSession,
  deleteSession,
  getOidcConfig,
  getSessionId,
  getSession,
  updateSession,
  type SessionData,
} from "../lib/auth";
import "../types/express.d";

const REFRESH_RETRY_MS = 60_000;
/** Refreshes running or tried recently, so that one hanging contact with Google is not repeated per request. */
const recentRefreshes = new Map<string, number>();

/**
 * Renew the Google token in the background. The app itself never uses the token, it only shows
 * that the login is still valid. So nobody waits for Google, and only a clear "no longer valid"
 * ends the session: Google being unreachable for a moment must not log the teacher out.
 */
function refreshInBackground(sid: string, session: SessionData, refreshToken: string): void {
  const now = Date.now();
  if (now - (recentRefreshes.get(sid) ?? 0) < REFRESH_RETRY_MS) return;
  if (recentRefreshes.size > 100) recentRefreshes.clear();
  recentRefreshes.set(sid, now);
  void (async () => {
    try {
      const config = await getOidcConfig();
      const tokens = await oidc.refreshTokenGrant(config, refreshToken);
      const expiresIn = tokens.expiresIn();
      await updateSession(sid, {
        ...session,
        access_token: tokens.access_token,
        refresh_token: tokens.refresh_token ?? refreshToken,
        expires_at: expiresIn ? Math.floor(Date.now() / 1000) + expiresIn : session.expires_at,
      });
    } catch (err) {
      if ((err as { error?: unknown } | null)?.error === "invalid_grant") {
        console.warn("[auth] login no longer valid at Google, session ended");
        await deleteSession(sid).catch(() => {});
      } else {
        console.error("[auth] could not renew the login, trying again later:", err);
      }
    }
  })();
}

export async function authMiddleware(
  req: Request,
  res: Response,
  next: NextFunction,
) {
  req.isAuthenticated = function (this: Request) {
    return this.user != null;
  } as Request["isAuthenticated"];

  const sid = getSessionId(req);
  if (!sid) {
    next();
    return;
  }

  try {
    const session = await getSession(sid);
    if (!session?.user?.id) {
      await clearSession(res, sid);
      next();
      return;
    }

    if (session.expires_at && Date.now() / 1000 > session.expires_at) {
      if (!session.refresh_token) {
        await clearSession(res, sid);
        next();
        return;
      }
      refreshInBackground(sid, session, session.refresh_token);
    }

    req.user = session.user;
  } catch (err) {
    // The database did not answer, so nobody knows whether this login is valid. Do not clear the
    // cookie and do not go on as "not logged in": the browser would throw the whole class out.
    console.error("[auth] session check failed:", err);
    res.status(503).json({ error: "The server cannot check your login right now. Please try again." });
    return;
  }
  next();
}
