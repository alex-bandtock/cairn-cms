import crypto from 'node:crypto';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { and, eq, gt, lte } from 'drizzle-orm';
import type { CairnDb } from '../db/index.js';
import { sessions, users, type UserRow } from '../db/schema.js';
import type { Env } from '../config/env.js';

export const SESSION_COOKIE_NAME = 'cairn_session';
export const SESSION_TTL_MS = 14 * 24 * 60 * 60 * 1000; // 14 days
export const SESSION_TTL_SECONDS = Math.floor(SESSION_TTL_MS / 1000);
export const SESSION_TOUCH_INTERVAL_MS = 60 * 60 * 1000; // 1 hour

export function generateSecureToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

export function sha256Hex(value: string): string {
  return crypto.createHash('sha256').update(value, 'utf8').digest('hex');
}

export interface SessionMeta {
  ipAddress?: string | null;
  userAgent?: string | null;
}

export async function createSession(
  db: CairnDb,
  userId: string,
  meta: SessionMeta = {},
): Promise<{ rawToken: string; sessionId: string; expiresAt: Date }> {
  const rawToken = generateSecureToken(32);
  const sessionId = sha256Hex(rawToken);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);

  // Opportunistically clean up expired sessions for this user
  await db
    .delete(sessions)
    .where(and(eq(sessions.userId, userId), lte(sessions.expiresAt, now)));

  await db.insert(sessions).values({
    id: sessionId,
    userId,
    expiresAt,
    ipAddress: meta.ipAddress ?? null,
    userAgent: meta.userAgent ?? null,
    lastSeenAt: now,
  });

  return { rawToken, sessionId, expiresAt };
}

export interface ValidatedSession {
  sessionId: string;
  user: UserRow;
  refreshed: boolean;
}

export async function validateSession(
  db: CairnDb,
  rawToken: string | undefined | null,
): Promise<ValidatedSession | null> {
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
    return null;
  }

  const sessionId = sha256Hex(rawToken);
  const now = new Date();

  const rows = await db
    .select({
      session: sessions,
      user: users,
    })
    .from(sessions)
    .innerJoin(users, eq(sessions.userId, users.id))
    .where(and(eq(sessions.id, sessionId), gt(sessions.expiresAt, now)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    return null;
  }

  let refreshed = false;
  if (now.getTime() - row.session.lastSeenAt.getTime() >= SESSION_TOUCH_INTERVAL_MS) {
    const nextExpiry = new Date(now.getTime() + SESSION_TTL_MS);
    await db
      .update(sessions)
      .set({ lastSeenAt: now, expiresAt: nextExpiry })
      .where(eq(sessions.id, sessionId));
    refreshed = true;
  }

  return {
    sessionId,
    user: row.user,
    refreshed,
  };
}

export async function revokeSession(
  db: CairnDb,
  rawTokenOrSessionId: string,
  isHashed = false,
): Promise<void> {
  const sessionId = isHashed
    ? rawTokenOrSessionId
    : sha256Hex(rawTokenOrSessionId);
  await db.delete(sessions).where(eq(sessions.id, sessionId));
}

export function isHttpsRequest(c: Context, env: Env): boolean {
  if (env.APP_URL.startsWith('https://')) return true;
  const forwarded = c.req
    .header('x-forwarded-proto')
    ?.split(',')[0]
    ?.trim()
    .toLowerCase();
  if (forwarded === 'https') return true;
  try {
    return new URL(c.req.url).protocol === 'https:';
  } catch {
    return false;
  }
}

export function getSessionCookie(c: Context): string | undefined {
  return getCookie(c, SESSION_COOKIE_NAME);
}

export function setSessionCookie(c: Context, rawToken: string, env: Env): void {
  setCookie(c, SESSION_COOKIE_NAME, rawToken, {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: SESSION_TTL_SECONDS,
    secure: isHttpsRequest(c, env),
  });
}

export function clearSessionCookie(c: Context, env: Env): void {
  setCookie(c, SESSION_COOKIE_NAME, '', {
    httpOnly: true,
    sameSite: 'Lax',
    path: '/',
    maxAge: 0,
    secure: isHttpsRequest(c, env),
  });
}

export function extractRequestMeta(c: Context): SessionMeta {
  const forwarded = c.req.header('x-forwarded-for');
  const ipAddress =
    forwarded?.split(',')[0]?.trim() ||
    c.req.header('x-real-ip')?.trim() ||
    null;
  const userAgent = c.req.header('user-agent')?.slice(0, 500) ?? null;
  return { ipAddress, userAgent };
}
