import { Hono } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  charityRegulatorSchema,
  spaceSlugSchema,
  validateCharityNumber,
} from '@kist-cms/shared';
import type { KistDb } from '../db/index.js';
import { spaceMembers, spaces, users } from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import { toAuthUserDto } from '../types.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import {
  clearSessionCookie,
  createSession,
  extractRequestMeta,
  getSessionCookie,
  isHttpsRequest,
  revokeSession,
  setSessionCookie,
  validateSession,
} from '../auth/session.js';
import {
  assertCsrfValid,
  assertOriginAllowedIfPresent,
} from '../auth/csrf.js';
import {
  getPublicEmailDriverStatus,
  isMagicLinkEnabled,
  type EmailTransport,
} from '../auth/email.js';
import { consumeMagicLink, requestMagicLink } from '../auth/magic-link.js';
import {
  OAUTH_STATE_COOKIE_NAME,
  OAUTH_STATE_TTL_SECONDS,
  completeGoogleOAuth,
  isGoogleOAuthConfigured,
  startGoogleOAuth,
  timingSafeEqualStrings,
  type GoogleOAuthClient,
} from '../auth/google-oauth.js';
import { getClientIp, type RateLimiter } from '../auth/rate-limit.js';
import { requireAuth } from '../auth/rbac.js';
import {
  handleSitesAuthorize,
  handleSitesHandoff,
  handleSitesStatus,
  isKistSitesSsoConfigured,
} from '../auth/sites-handoff.js';
import { getUserSpaces } from '../tenancy/bootstrap.js';
import { AppError, parseJsonBody } from '../errors.js';
import { noNulBytes } from '../utils/request-validation.js';

export const KIST_SETUP_LOCK_ID = 742019382;

const setupSchema = z.object({
  name: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .refine(noNulBytes, 'Must not contain NUL bytes'),
  email: z
    .string()
    .trim()
    .email()
    .refine(noNulBytes, 'Must not contain NUL bytes'),
  password: z
    .string()
    .min(8)
    .max(128)
    .refine(noNulBytes, 'Must not contain NUL bytes'),
  spaceName: z
    .string()
    .trim()
    .min(2)
    .max(140)
    .refine(noNulBytes, 'Must not contain NUL bytes')
    .optional(),
  spaceSlug: spaceSlugSchema.optional(),
  charityNumber: z
    .string()
    .trim()
    .max(64)
    .refine(noNulBytes, 'Must not contain NUL bytes')
    .optional(),
  regulator: charityRegulatorSchema.optional(),
});

const loginSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .refine(noNulBytes, 'Must not contain NUL bytes'),
  password: z
    .string()
    .min(1)
    .max(128)
    .refine(noNulBytes, 'Must not contain NUL bytes'),
});

const magicLinkRequestSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .refine(noNulBytes, 'Must not contain NUL bytes'),
});

const magicLinkVerifySchema = z.object({
  token: z
    .string()
    .min(1)
    .max(256)
    .refine(noNulBytes, 'Must not contain NUL bytes'),
});

export function createAuthRoutes(deps: {
  db: KistDb;
  env: Env;
  email: EmailTransport;
  rateLimiter: RateLimiter;
  googleOAuthClient: GoogleOAuthClient;
}) {
  const { db, env, email, rateLimiter, googleOAuthClient } = deps;
  const app = new Hono<AppEnv>();

  // GET /api/auth/status
  app.get('/status', async (c) => {
    const [countRows, rawToken] = await Promise.all([
      db.select({ count: sql<number>`count(*)::int` }).from(users),
      Promise.resolve(getSessionCookie(c)),
    ]);

    const needsSetup = (countRows[0]?.count ?? 0) === 0;
    const validated = rawToken ? await validateSession(db, rawToken) : null;

    if (validated?.refreshed && rawToken) {
      setSessionCookie(c, rawToken, env);
    }

    const userDto = validated ? toAuthUserDto(validated.user) : null;
    const userSpaces = validated ? await getUserSpaces(db, validated.user) : [];

    return c.json({
      needsSetup,
      mode: env.KIST_MODE,
      defaultSpaceSlug: env.DEFAULT_SPACE_SLUG,
      providers: {
        password: true,
        magicLink: isMagicLinkEnabled(env),
        google: isGoogleOAuthConfigured(env),
      },
      emailDriver: getPublicEmailDriverStatus(env),
      kistSitesEnabled: isKistSitesSsoConfigured(env),
      user: userDto,
      spaces: userSpaces,
    });
  });

  // POST /api/auth/setup
  app.post('/setup', async (c) => {
    const body = await parseJsonBody(c, setupSchema);

    let normalizedCharityNumber: string | null = body.charityNumber ?? null;
    if (body.regulator && body.charityNumber) {
      const check = validateCharityNumber(body.regulator, body.charityNumber);
      if (!check.valid) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          check.error ?? 'Invalid charity registration number',
        );
      }
      normalizedCharityNumber = check.normalized;
    }

    const passwordHash = await hashPassword(body.password);
    const normalizedEmail = body.email.toLowerCase();

    const createdUser = await db.transaction(async (tx) => {
      await tx.execute(
        sql`SELECT pg_advisory_xact_lock(${KIST_SETUP_LOCK_ID})`,
      );

      const countRows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users);
      if ((countRows[0]?.count ?? 0) > 0) {
        throw new AppError(
          409,
          'SETUP_ALREADY_COMPLETED',
          'Initial setup has already been completed',
        );
      }

      const now = new Date();
      const isSuperAdmin = env.KIST_MODE === 'multi-tenant';

      const insertedUsers = await tx
        .insert(users)
        .values({
          email: normalizedEmail,
          name: body.name,
          passwordHash,
          isSuperAdmin,
          emailVerifiedAt: now,
        })
        .returning();

      const user = insertedUsers[0]!;

      if (env.KIST_MODE === 'single-tenant') {
        const existingSpaces = await tx
          .select()
          .from(spaces)
          .orderBy(asc(spaces.createdAt))
          .limit(1);

        let spaceId: string;
        if (existingSpaces[0]) {
          spaceId = existingSpaces[0].id;
          if (
            body.spaceName ||
            body.spaceSlug ||
            normalizedCharityNumber ||
            body.regulator
          ) {
            await tx
              .update(spaces)
              .set({
                ...(body.spaceName ? { name: body.spaceName } : {}),
                ...(body.spaceSlug ? { slug: body.spaceSlug } : {}),
                ...(normalizedCharityNumber
                  ? { charityNumber: normalizedCharityNumber }
                  : {}),
                ...(body.regulator ? { regulator: body.regulator } : {}),
                updatedAt: now,
              })
              .where(eq(spaces.id, spaceId));
          }
        } else {
          const insertedSpaces = await tx
            .insert(spaces)
            .values({
              slug: body.spaceSlug ?? env.DEFAULT_SPACE_SLUG,
              name: body.spaceName ?? env.DEFAULT_SPACE_NAME,
              charityNumber: normalizedCharityNumber,
              regulator: body.regulator ?? null,
              defaultLocale: 'en-GB',
              locales: ['en-GB'],
              status: 'active',
            })
            .returning();
          spaceId = insertedSpaces[0]!.id;
        }

        await tx
          .insert(spaceMembers)
          .values({
            spaceId,
            userId: user.id,
            role: 'admin',
          })
          .onConflictDoNothing();
      }

      return user;
    });

    const session = await createSession(
      db,
      createdUser.id,
      extractRequestMeta(c),
    );
    setSessionCookie(c, session.rawToken, env);

    const userSpaces = await getUserSpaces(db, createdUser);
    return c.json(
      {
        user: toAuthUserDto(createdUser),
        spaces: userSpaces,
      },
      201,
    );
  });

  // POST /api/auth/login
  app.post('/login', async (c) => {
    assertOriginAllowedIfPresent(c, env);

    const ip = getClientIp(c, env.TRUST_PROXY_HOPS);
    const ipKey = `login:ip:${ip}`;
    rateLimiter.assertNotLimited(ipKey, 20);

    const body = await parseJsonBody(c, loginSchema);
    const normalizedEmail = body.email.toLowerCase();
    const emailKey = `login:email:${normalizedEmail}`;
    rateLimiter.assertNotLimited(emailKey, 10);

    const rows = await db
      .select()
      .from(users)
      .where(eq(users.email, normalizedEmail))
      .limit(1);

    const user = rows[0];
    const valid = await verifyPassword(body.password, user?.passwordHash);
    if (!user || !valid) {
      rateLimiter.record(ipKey, 15 * 60 * 1000);
      rateLimiter.record(emailKey, 15 * 60 * 1000);
      throw new AppError(
        401,
        'INVALID_CREDENTIALS',
        'Invalid email address or password',
      );
    }

    // Clear per-email failed-attempt counter on valid sign-in; intentionally keep ipKey
    // so an attacker cannot reset IP-level password-spray tracking via their own account.
    rateLimiter.clear(emailKey);

    const session = await createSession(db, user.id, extractRequestMeta(c));
    setSessionCookie(c, session.rawToken, env);

    const userSpaces = await getUserSpaces(db, user);
    return c.json({
      user: toAuthUserDto(user),
      spaces: userSpaces,
    });
  });

  // POST /api/auth/logout
  app.post('/logout', async (c) => {
    const rawToken = getSessionCookie(c);
    if (rawToken) {
      assertCsrfValid(c, env);
      await revokeSession(db, rawToken, false);
    }
    clearSessionCookie(c, env);
    return c.json({ ok: true });
  });

  // GET /api/auth/me
  app.get('/me', requireAuth(db, env), async (c) => {
    const user = c.get('user')!;
    const userSpaces = await getUserSpaces(db, user);
    return c.json({
      user: toAuthUserDto(user),
      spaces: userSpaces,
    });
  });

  // GET /api/auth/sites-status
  app.get('/sites-status', requireAuth(db, env), (c) =>
    handleSitesStatus(c, { db, env }),
  );

  // GET /api/auth/sites-authorize (OAuth2-style browser authorize redirect for Kist Sites)
  app.get('/sites-authorize', (c) =>
    handleSitesAuthorize(c, { db, env }),
  );

  // POST /api/auth/sites-handoff
  app.post('/sites-handoff', requireAuth(db, env), (c) =>
    handleSitesHandoff(c, { db, env }),
  );

  // POST /api/auth/magic-link/request
  app.post('/magic-link/request', async (c) => {
    if (!isMagicLinkEnabled(env)) {
      throw new AppError(
        501,
        'MAGIC_LINK_DISABLED',
        'Magic link sign-in is not enabled on this server',
      );
    }

    const ip = getClientIp(c, env.TRUST_PROXY_HOPS);
    rateLimiter.assertAllowed(`magic:ip:${ip}`, 10, 15 * 60 * 1000);

    const body = await parseJsonBody(c, magicLinkRequestSchema);
    const normalizedEmail = body.email.toLowerCase();

    const emailLimit = rateLimiter.consume(
      `magic:email:${normalizedEmail}`,
      5,
      15 * 60 * 1000,
    );

    if (emailLimit.allowed) {
      await requestMagicLink({
        db,
        env,
        emailTransport: email,
        email: normalizedEmail,
      });
    }

    return c.json({
      ok: true,
      message:
        'If an account exists for that email, a sign-in link has been sent.',
    });
  });

  // POST /api/auth/magic-link/verify
  app.post('/magic-link/verify', async (c) => {
    if (!isMagicLinkEnabled(env)) {
      throw new AppError(
        501,
        'MAGIC_LINK_DISABLED',
        'Magic link sign-in is not enabled on this server',
      );
    }

    assertOriginAllowedIfPresent(c, env);

    const body = await parseJsonBody(c, magicLinkVerifySchema);
    const user = await consumeMagicLink(db, body.token);

    const session = await createSession(db, user.id, extractRequestMeta(c));
    setSessionCookie(c, session.rawToken, env);
    const userSpaces = await getUserSpaces(db, user);

    return c.json({
      user: toAuthUserDto(user),
      spaces: userSpaces,
    });
  });

  // GET /api/auth/magic-link/verify?token=...
  app.get('/magic-link/verify', async (c) => {
    if (!isMagicLinkEnabled(env)) {
      throw new AppError(
        501,
        'MAGIC_LINK_DISABLED',
        'Magic link sign-in is not enabled on this server',
      );
    }

    const token = c.req.query('token') ?? '';
    const user = await consumeMagicLink(db, token);

    const session = await createSession(db, user.id, extractRequestMeta(c));
    setSessionCookie(c, session.rawToken, env);

    const wantsJson =
      c.req.query('format') === 'json' ||
      (c.req.header('accept') ?? '').includes('application/json');

    if (wantsJson) {
      const userSpaces = await getUserSpaces(db, user);
      return c.json({
        user: toAuthUserDto(user),
        spaces: userSpaces,
      });
    }

    c.header('Cache-Control', 'no-store');
    return c.redirect('/', 302);
  });

  // GET /api/auth/google/start
  app.get('/google/start', async (c) => {
    const redirectTo = c.req.query('redirectTo');
    const { authorizationUrl, state } = await startGoogleOAuth({
      db,
      env,
      redirectTo,
    });
    setCookie(c, OAUTH_STATE_COOKIE_NAME, state, {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/api/auth/google/callback',
      maxAge: OAUTH_STATE_TTL_SECONDS,
      secure: isHttpsRequest(c, env),
    });
    c.header('Cache-Control', 'no-store');
    return c.redirect(authorizationUrl, 302);
  });

  // GET /api/auth/google/callback
  app.get('/google/callback', async (c) => {
    if (!isGoogleOAuthConfigured(env)) {
      throw new AppError(
        501,
        'OAUTH_NOT_CONFIGURED',
        'Google OAuth is not configured',
      );
    }

    const cookieState = getCookie(c, OAUTH_STATE_COOKIE_NAME);
    setCookie(c, OAUTH_STATE_COOKIE_NAME, '', {
      httpOnly: true,
      sameSite: 'Lax',
      path: '/api/auth/google/callback',
      maxAge: 0,
      secure: isHttpsRequest(c, env),
    });

    const wantsJson = (c.req.header('accept') ?? '').includes(
      'application/json',
    );
    const oauthError = c.req.query('error');
    if (oauthError) {
      if (wantsJson) {
        throw new AppError(
          400,
          'OAUTH_DENIED',
          `Google sign-in was cancelled or denied (${oauthError})`,
        );
      }
      c.header('Cache-Control', 'no-store');
      return c.redirect('/login?error=oauth_denied', 302);
    }

    const code = c.req.query('code');
    const state = c.req.query('state');
    if (!code || !state) {
      throw new AppError(
        400,
        'OAUTH_INVALID_CALLBACK',
        'Missing code or state parameter in OAuth callback',
      );
    }

    // Bind OAuth state to the initiating browser (OAuth 2.0 Login CSRF defense)
    // Verify before consuming oauth_states or exchanging authorization code.
    if (!cookieState || !timingSafeEqualStrings(cookieState, state)) {
      throw new AppError(
        400,
        'OAUTH_INVALID_STATE',
        'Invalid or missing OAuth state cookie',
      );
    }

    const { user, redirectTo } = await completeGoogleOAuth({
      db,
      env,
      client: googleOAuthClient,
      code,
      state,
    });

    if (!user) {
      if (wantsJson) {
        throw new AppError(
          403,
          'OAUTH_ACCOUNT_NOT_FOUND',
          'No Kist account exists for this Google email address. Ask an administrator for an invite.',
        );
      }
      c.header('Cache-Control', 'no-store');
      return c.redirect('/login?error=account_not_found', 302);
    }

    const session = await createSession(db, user.id, extractRequestMeta(c));
    setSessionCookie(c, session.rawToken, env);

    c.header('Cache-Control', 'no-store');
    return c.redirect(redirectTo, 302);
  });

  return app;
}
