import crypto from 'node:crypto';
import { and, eq, gt, lte } from 'drizzle-orm';
import type { CairnDb } from '../db/index.js';
import {
  oauthAccounts,
  oauthStates,
  sessions,
  users,
  type UserRow,
} from '../db/schema.js';
import type { Env } from '../config/env.js';
import { generateSecureToken } from './session.js';
import { AppError } from '../errors.js';

export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000; // 10 minutes
export const OAUTH_STATE_TTL_SECONDS = Math.floor(OAUTH_STATE_TTL_MS / 1000);
export const OAUTH_STATE_COOKIE_NAME = 'cairn_oauth_state';

export function timingSafeEqualStrings(a: string, b: string): boolean {
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

export interface GoogleTokenResponse {
  access_token: string;
  token_type?: string;
  id_token?: string;
  expires_in?: number;
}

export interface GoogleUserInfo {
  sub: string;
  email: string;
  email_verified: boolean;
  name?: string;
  picture?: string;
}

export interface GoogleOAuthClient {
  exchangeCode(params: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    clientId: string;
    clientSecret: string;
  }): Promise<GoogleTokenResponse>;
  fetchUserInfo(accessToken: string): Promise<GoogleUserInfo>;
}

export function isGoogleOAuthConfigured(env: Env): boolean {
  return Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
}

export function sanitizeRedirectPath(raw: string | undefined | null): string {
  if (!raw || typeof raw !== 'string') {
    return '/';
  }
  // Reject ASCII control characters and backslashes
  if (/[\x00-\x1f\x7f\\]/.test(raw)) {
    return '/';
  }
  if (!raw.startsWith('/') || raw.startsWith('//')) {
    return '/';
  }
  try {
    const parsed = new URL(raw, 'http://cairn.local');
    // Re-check pathname AFTER WHATWG dot-segment normalization (blocks /.//evil.com, /..//evil.com, etc.)
    if (
      parsed.origin !== 'http://cairn.local' ||
      !parsed.pathname.startsWith('/') ||
      parsed.pathname.startsWith('//')
    ) {
      return '/';
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
}

export function computePkceChallenge(codeVerifier: string): string {
  return crypto
    .createHash('sha256')
    .update(codeVerifier, 'utf8')
    .digest('base64url');
}

export function createDefaultGoogleOAuthClient(): GoogleOAuthClient {
  return {
    async exchangeCode({
      code,
      codeVerifier,
      redirectUri,
      clientId,
      clientSecret,
    }) {
      const body = new URLSearchParams({
        grant_type: 'authorization_code',
        code,
        code_verifier: codeVerifier,
        redirect_uri: redirectUri,
        client_id: clientId,
        client_secret: clientSecret,
      });

      const res = await fetch('https://oauth2.googleapis.com/token', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body,
        signal: AbortSignal.timeout(10_000),
      });

      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new AppError(
          502,
          'OAUTH_TOKEN_EXCHANGE_FAILED',
          `Google token exchange failed (${res.status})`,
          text ? text.slice(0, 200) : undefined,
        );
      }

      const data = (await res.json()) as Partial<GoogleTokenResponse>;
      if (!data.access_token) {
        throw new AppError(
          502,
          'OAUTH_TOKEN_EXCHANGE_FAILED',
          'Google token response did not include an access_token',
        );
      }
      return data as GoogleTokenResponse;
    },

    async fetchUserInfo(accessToken: string) {
      const res = await fetch(
        'https://openidconnect.googleapis.com/v1/userinfo',
        {
          headers: { Authorization: `Bearer ${accessToken}` },
          signal: AbortSignal.timeout(10_000),
        },
      );

      if (!res.ok) {
        throw new AppError(
          502,
          'OAUTH_TOKEN_EXCHANGE_FAILED',
          `Failed to fetch Google user profile (${res.status})`,
        );
      }

      return (await res.json()) as GoogleUserInfo;
    },
  };
}

export async function startGoogleOAuth(params: {
  db: CairnDb;
  env: Env;
  redirectTo?: string | null;
}): Promise<{ authorizationUrl: string; state: string }> {
  if (!isGoogleOAuthConfigured(params.env)) {
    throw new AppError(
      501,
      'OAUTH_NOT_CONFIGURED',
      'Google OAuth is not configured',
    );
  }

  const codeVerifier = generateSecureToken(32);
  const codeChallenge = computePkceChallenge(codeVerifier);
  const state = generateSecureToken(24);
  const safeRedirect = sanitizeRedirectPath(params.redirectTo);
  const now = new Date();
  const expiresAt = new Date(now.getTime() + OAUTH_STATE_TTL_MS);

  // Prune expired OAuth states
  await params.db.delete(oauthStates).where(lte(oauthStates.expiresAt, now));

  await params.db.insert(oauthStates).values({
    state,
    codeVerifier,
    redirectTo: safeRedirect,
    expiresAt,
  });

  const redirectUri = `${params.env.APP_URL}/api/auth/google/callback`;
  const authUrl = new URL('https://accounts.google.com/o/oauth2/v2/auth');
  authUrl.searchParams.set('client_id', params.env.GOOGLE_CLIENT_ID!);
  authUrl.searchParams.set('redirect_uri', redirectUri);
  authUrl.searchParams.set('response_type', 'code');
  authUrl.searchParams.set('scope', 'openid email profile');
  authUrl.searchParams.set('state', state);
  authUrl.searchParams.set('code_challenge', codeChallenge);
  authUrl.searchParams.set('code_challenge_method', 'S256');
  authUrl.searchParams.set('prompt', 'select_account');

  return { authorizationUrl: authUrl.toString(), state };
}

export async function completeGoogleOAuth(params: {
  db: CairnDb;
  env: Env;
  client: GoogleOAuthClient;
  code: string;
  state: string;
}): Promise<{ user: UserRow | null; redirectTo: string }> {
  if (!isGoogleOAuthConfigured(params.env)) {
    throw new AppError(
      501,
      'OAUTH_NOT_CONFIGURED',
      'Google OAuth is not configured',
    );
  }

  const now = new Date();
  // Atomically consume PKCE state (single-use)
  const consumed = await params.db
    .delete(oauthStates)
    .where(and(eq(oauthStates.state, params.state), gt(oauthStates.expiresAt, now)))
    .returning();

  const stateRow = consumed[0];
  if (!stateRow) {
    throw new AppError(
      400,
      'OAUTH_INVALID_STATE',
      'Invalid or expired OAuth state parameter',
    );
  }

  const redirectUri = `${params.env.APP_URL}/api/auth/google/callback`;
  let tokenRes: GoogleTokenResponse;
  try {
    tokenRes = await params.client.exchangeCode({
      code: params.code,
      codeVerifier: stateRow.codeVerifier,
      redirectUri,
      clientId: params.env.GOOGLE_CLIENT_ID!,
      clientSecret: params.env.GOOGLE_CLIENT_SECRET!,
    });
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      502,
      'OAUTH_TOKEN_EXCHANGE_FAILED',
      'Google token exchange failed',
    );
  }

  let profile: GoogleUserInfo;
  try {
    profile = await params.client.fetchUserInfo(tokenRes.access_token);
  } catch (err) {
    if (err instanceof AppError) throw err;
    throw new AppError(
      502,
      'OAUTH_TOKEN_EXCHANGE_FAILED',
      'Failed to fetch Google user profile',
    );
  }

  if (!profile.email_verified || !profile.sub || !profile.email) {
    throw new AppError(
      403,
      'OAUTH_EMAIL_UNVERIFIED',
      'Google account must have a verified email address',
    );
  }

  const normalizedEmail = profile.email.trim().toLowerCase();

  // 1. Check existing linked OAuth account
  const linkedRows = await params.db
    .select({ user: users })
    .from(oauthAccounts)
    .innerJoin(users, eq(oauthAccounts.userId, users.id))
    .where(
      and(
        eq(oauthAccounts.provider, 'google'),
        eq(oauthAccounts.providerAccountId, profile.sub),
      ),
    )
    .limit(1);

  if (linkedRows[0]) {
    return {
      user: linkedRows[0].user,
      redirectTo: sanitizeRedirectPath(stateRow.redirectTo),
    };
  }

  // 2. Link to existing invited/registered user by verified email (never auto-register).
  // Atomically neutralize any unverified squatter password & pre-existing sessions
  // when transitioning an unverified account (emailVerifiedAt === null) to verified.
  const linkedUser = await params.db.transaction(async (tx) => {
    const existingUsers = await tx
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .for('update')
      .limit(1);

    const existingUser = existingUsers[0];
    if (!existingUser) {
      return null;
    }

    await tx
      .insert(oauthAccounts)
      .values({
        userId: existingUser.id,
        provider: 'google',
        providerAccountId: profile.sub,
        email: normalizedEmail,
      })
      .onConflictDoNothing();

    const wasUnverified = existingUser.emailVerifiedAt === null;
    if (wasUnverified) {
      await tx.delete(sessions).where(eq(sessions.userId, existingUser.id));
    }

    const updated = await tx
      .update(users)
      .set({
        emailVerifiedAt: existingUser.emailVerifiedAt ?? now,
        ...(wasUnverified ? { passwordHash: null } : {}),
        avatarUrl: existingUser.avatarUrl ?? profile.picture ?? null,
        updatedAt: now,
      })
      .where(eq(users.id, existingUser.id))
      .returning();

    return updated[0] ?? existingUser;
  });

  return {
    user: linkedUser,
    redirectTo: sanitizeRedirectPath(stateRow.redirectTo),
  };
}
