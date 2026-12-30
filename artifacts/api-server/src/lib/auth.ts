import * as client from "openid-client";
import crypto from "crypto";
import { type Request, type Response } from "express";
import { db, sessionsTable } from "@workspace/db";
import { eq, lt } from "drizzle-orm";
import type { AuthUser } from "@workspace/api-zod";

export const ISSUER_URL = process.env.ISSUER_URL ?? "https://accounts.google.com";
export const SESSION_COOKIE = "sid";
export const STUDENT_SESSION_COOKIE = "sid_student";
// Ten and a half days: a login must not run out in the middle of the same lesson a week
// (or two) later, so it is no whole number of days.
export const SESSION_TTL = 10.5 * 24 * 60 * 60 * 1000;

export interface SessionData {
  user: AuthUser;
  access_token: string;
  refresh_token?: string;
  expires_at?: number;
}

let oidcConfig: client.Configuration | null = null;

export async function getOidcConfig(): Promise<client.Configuration> {
  if (!oidcConfig) {
    oidcConfig = await client.discovery(
      new URL(ISSUER_URL),
      process.env.GOOGLE_CLIENT_ID!,
      process.env.GOOGLE_CLIENT_SECRET!,
    );
  }
  return oidcConfig;
}

export async function createSession(data: SessionData): Promise<string> {
  const sid = crypto.randomBytes(32).toString("hex");
  await db.insert(sessionsTable).values({
    sid,
    sess: data as unknown as Record<string, unknown>,
    expire: new Date(Date.now() + SESSION_TTL),
  });
  return sid;
}

export async function getSession(sid: string): Promise<SessionData | null> {
  const [row] = await db
    .select()
    .from(sessionsTable)
    .where(eq(sessionsTable.sid, sid));

  if (!row || row.expire < new Date()) {
    if (row) await deleteSession(sid);
    return null;
  }

  return row.sess as unknown as SessionData;
}

export async function updateSession(
  sid: string,
  data: SessionData,
): Promise<void> {
  await db
    .update(sessionsTable)
    .set({
      sess: data as unknown as Record<string, unknown>,
      expire: new Date(Date.now() + SESSION_TTL),
    })
    .where(eq(sessionsTable.sid, sid));
}

export async function deleteSession(sid: string): Promise<void> {
  await db.delete(sessionsTable).where(eq(sessionsTable.sid, sid));
}

/** Delete all sessions whose expiry has passed. Run periodically so the table
 *  doesn't accumulate dead rows (expired sessions are only otherwise removed
 *  lazily, on the next access of that exact sid). */
export async function cleanupExpiredSessions(): Promise<void> {
  await db.delete(sessionsTable).where(lt(sessionsTable.expire, new Date()));
}

export async function clearSession(
  res: Response,
  sid?: string,
): Promise<void> {
  if (sid) await deleteSession(sid);
  // Clear both cookie names — we don't know which one was used, and clearing
  // a cookie that doesn't exist is harmless. This prevents stale sid_student
  // cookies from leaving students permanently stuck as unauthenticated.
  res.clearCookie(SESSION_COOKIE, { path: "/" });
  res.clearCookie(STUDENT_SESSION_COOKIE, { path: "/" });
}

/**
 * Get the session ID from the request.
 * Checks X-Session-Type header to determine which cookie to use:
 * - "student" → use sid_student cookie
 * - "admin" or unset → try sid cookie first, fall back to sid_student
 *   (fallback handles browser-initiated requests like <img> tags that
 *    cannot send custom headers — students only have sid_student)
 */
export function getSessionId(req: Request): string | undefined {
  const authHeader = req.headers["authorization"];
  if (authHeader?.startsWith("Bearer ")) {
    return authHeader.slice(7);
  }

  const sessionType = req.headers["x-session-type"] as string | undefined;
  if (sessionType === "student") {
    return req.cookies?.[STUDENT_SESSION_COOKIE];
  }
  return req.cookies?.[SESSION_COOKIE] ?? req.cookies?.[STUDENT_SESSION_COOKIE];
}
