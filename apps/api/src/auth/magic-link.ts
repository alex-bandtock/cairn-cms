import { and, eq, gt, isNull, lte } from 'drizzle-orm';
import type { CairnDb } from '../db/index.js';
import { magicLinks, sessions, users, type UserRow } from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { EmailTransport } from './email.js';
import { generateSecureToken, sha256Hex } from './session.js';
import { AppError } from '../errors.js';

export const MAGIC_LINK_TTL_MS = 15 * 60 * 1000; // 15 minutes

export async function requestMagicLink(params: {
  db: CairnDb;
  env: Env;
  emailTransport: EmailTransport;
  email: string;
}): Promise<void> {
  const normalizedEmail = params.email.trim().toLowerCase();

  const existing = await params.db
    .select({ id: users.id, email: users.email, name: users.name })
    .from(users)
    .where(eq(users.email, normalizedEmail))
    .limit(1);

  const user = existing[0];
  if (!user) {
    // Do NOT create user, do NOT create token, do NOT send email
    return;
  }

  const now = new Date();
  const expiresAt = new Date(now.getTime() + MAGIC_LINK_TTL_MS);
  const rawToken = generateSecureToken(32);
  const tokenHash = sha256Hex(rawToken);

  // Clean up expired magic links for this email
  await params.db
    .delete(magicLinks)
    .where(
      and(
        eq(magicLinks.email, normalizedEmail),
        lte(magicLinks.expiresAt, now),
      ),
    );

  await params.db.insert(magicLinks).values({
    email: normalizedEmail,
    tokenHash,
    expiresAt,
  });

  const magicUrl = `${params.env.APP_URL}/auth/magic?token=${encodeURIComponent(rawToken)}`;

  await params.emailTransport.send({
    to: normalizedEmail,
    subject: 'Sign in to Cairn CMS',
    url: magicUrl,
    text: `Hello ${user.name},\n\nUse this single-use link to sign in to Cairn CMS (valid for 15 minutes):\n\n${magicUrl}\n\nIf you did not request this link, you can safely ignore this email.`,
    html: `<p>Hello ${escapeHtml(user.name)},</p><p>Use this single-use link to sign in to Cairn CMS (valid for 15 minutes):</p><p><a href="${escapeHtml(magicUrl)}">Sign in to Cairn CMS</a></p><p>If you did not request this link, you can safely ignore this email.</p>`,
    metadata: { kind: 'magic_link', token: rawToken },
  });
}

export async function consumeMagicLink(
  db: CairnDb,
  rawToken: string,
): Promise<UserRow> {
  if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
    throw new AppError(400, 'INVALID_TOKEN', 'Invalid magic link token');
  }

  const tokenHash = sha256Hex(rawToken);
  const now = new Date();

  return db.transaction(async (tx) => {
    const consumed = await tx
      .update(magicLinks)
      .set({ consumedAt: now })
      .where(
        and(
          eq(magicLinks.tokenHash, tokenHash),
          isNull(magicLinks.consumedAt),
          gt(magicLinks.expiresAt, now),
        ),
      )
      .returning({ id: magicLinks.id, email: magicLinks.email });

    const row = consumed[0];
    if (!row) {
      throw new AppError(
        401,
        'INVALID_OR_EXPIRED_TOKEN',
        'This sign-in link is invalid, expired, or has already been used',
      );
    }

    const existingUsers = await tx
      .select()
      .from(users)
      .where(eq(users.email, row.email))
      .for('update')
      .limit(1);

    const existingUser = existingUsers[0];
    if (!existingUser) {
      throw new AppError(
        401,
        'ACCOUNT_NOT_FOUND',
        'No account found for this sign-in link',
      );
    }

    const wasUnverified = existingUser.emailVerifiedAt === null;
    if (wasUnverified) {
      await tx.delete(sessions).where(eq(sessions.userId, existingUser.id));
    }

    const updatedUsers = await tx
      .update(users)
      .set({
        emailVerifiedAt: existingUser.emailVerifiedAt ?? now,
        ...(wasUnverified ? { passwordHash: null } : {}),
        updatedAt: now,
      })
      .where(eq(users.id, existingUser.id))
      .returning();

    const user = updatedUsers[0];
    if (!user) {
      throw new AppError(
        401,
        'ACCOUNT_NOT_FOUND',
        'No account found for this sign-in link',
      );
    }

    return user;
  });
}

function escapeHtml(input: string): string {
  return input
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
