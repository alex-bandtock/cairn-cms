import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { hashPassword, verifyPassword } from '../src/auth/password.js';
import { magicLinks, oauthAccounts, oauthStates } from '../src/db/schema.js';
import {
  sanitizeRedirectPath,
  type GoogleOAuthClient,
} from '../src/auth/google-oauth.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';

describe('BE-07, BE-08, BE-09: Auth, Sessions, CSRF, Magic Links & Google OAuth PKCE', () => {
  let ctx: TestContext;

  beforeEach(async () => {
    ctx = await createTestContext();
    await resetDatabase(ctx.pool);
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it('hashes and verifies passwords with Node crypto.scrypt format', async () => {
    const hash = await hashPassword('HighlandPantry!2026');
    expect(hash).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{128}$/);
    expect(await verifyPassword('HighlandPantry!2026', hash)).toBe(true);
    expect(await verifyPassword('WrongPassword', hash)).toBe(false);
    expect(await verifyPassword('anything', null)).toBe(false);
  });

  it('sanitizes OAuth redirect paths against dot-segment, backslash, control-char, and protocol-relative open redirects', () => {
    for (const unsafe of [
      '/.//evil.com',
      '/..//evil.com',
      '/a/..//evil.com',
      '/%2e%2e//evil.com',
      '/\\evil.com',
      '//evil.com',
      'https://evil.com',
      '/\t/evil.com',
      '/entries\r\nSet-Cookie: a=b',
      '',
      null,
      undefined,
    ]) {
      expect(sanitizeRedirectPath(unsafe), `unsafe input: ${String(unsafe)}`).toBe('/');
    }

    expect(sanitizeRedirectPath('/entries?status=draft#top')).toBe(
      '/entries?status=draft#top',
    );
    expect(sanitizeRedirectPath('/spaces/forth/entries')).toBe(
      '/spaces/forth/entries',
    );
  });

  it('completes one-time setup, login, me, CSRF enforcement, and logout revocation', async () => {
    const before = await ctx.client.json('/api/auth/status');
    expect(before.status).toBe(200);
    expect(before.data.needsSetup).toBe(true);
    expect(before.data.providers).toEqual({
      password: true,
      magicLink: true,
      google: false,
    });

    // Setup first admin
    const setupRes = await ctx.client.json('/api/auth/setup', {
      method: 'POST',
      json: {
        name: 'Morag MacLeod',
        email: 'morag@forthpantry.org.uk',
        password: 'CorrectHorseBattery2026!',
        spaceName: 'Forth Community Pantry',
        spaceSlug: 'forth-community-pantry',
        charityNumber: 'SC049812',
        regulator: 'oscr',
      },
    });
    expect(setupRes.status).toBe(201);
    expect(setupRes.data.user.email).toBe('morag@forthpantry.org.uk');
    expect(setupRes.data.spaces[0].slug).toBe('forth-community-pantry');
    expect(setupRes.res.headers.get('set-cookie')).toContain('HttpOnly');
    expect(setupRes.res.headers.get('set-cookie')).toContain('SameSite=Lax');

    // Second setup attempt must fail with 409
    const secondSetup = await ctx.client.json('/api/auth/setup', {
      method: 'POST',
      json: {
        name: 'Intruder',
        email: 'intruder@example.com',
        password: 'AnotherPassword123!',
      },
    });
    expect(secondSetup.status).toBe(409);
    expect(secondSetup.data.error.code).toBe('SETUP_ALREADY_COMPLETED');

    // Authenticated /api/auth/me works
    const me = await ctx.client.json('/api/auth/me');
    expect(me.status).toBe(200);
    expect(me.data.user.email).toBe('morag@forthpantry.org.uk');

    // Cookie-authenticated state-changing admin route WITHOUT CSRF or Origin fails 403
    const noCsrf = await ctx.client.json(
      '/api/admin/spaces/forth-community-pantry',
      {
        method: 'PATCH',
        csrf: false,
        json: { name: 'Blocked Rename' },
      },
    );
    expect(noCsrf.status).toBe(403);
    expect(noCsrf.data.error.code).toBe('CSRF_VALIDATION_FAILED');

    // Evil Origin header fails 403 even with X-Cairn-CSRF: 1
    const evilOrigin = await ctx.client.json(
      '/api/admin/spaces/forth-community-pantry',
      {
        method: 'PATCH',
        headers: { origin: 'https://evil.example.com' },
        json: { name: 'Evil Rename' },
      },
    );
    expect(evilOrigin.status).toBe(403);
    expect(evilOrigin.data.error.code).toBe('CSRF_VALIDATION_FAILED');

    // Spoofing X-Forwarded-Host + X-Forwarded-Proto MUST NOT bypass CSRF Origin check
    const xfhSpoof = await ctx.client.json(
      '/api/admin/spaces/forth-community-pantry',
      {
        method: 'PATCH',
        headers: {
          origin: 'https://evil.example',
          'x-forwarded-host': 'evil.example',
          'x-forwarded-proto': 'https',
        },
        json: { name: 'XFH Spoof Rename' },
      },
    );
    expect(xfhSpoof.status).toBe(403);
    expect(xfhSpoof.data.error.code).toBe('CSRF_VALIDATION_FAILED');

    // Cross-origin Login CSRF on POST /api/auth/login is blocked when Origin is present
    const crossOriginLogin = await ctx.client.json('/api/auth/login', {
      method: 'POST',
      csrf: false,
      sendCookies: false,
      headers: { origin: 'https://evil.example' },
      json: {
        email: 'morag@forthpantry.org.uk',
        password: 'CorrectHorseBattery2026!',
      },
    });
    expect(crossOriginLogin.status).toBe(403);
    expect(crossOriginLogin.data.error.code).toBe('CSRF_VALIDATION_FAILED');

    // Matching Origin without X-Cairn-CSRF succeeds
    const validOrigin = await ctx.client.json(
      '/api/admin/spaces/forth-community-pantry',
      {
        method: 'PATCH',
        csrf: false,
        headers: { origin: 'http://localhost:3000' },
        json: { name: 'Forth Community Pantry Edinburgh' },
      },
    );
    expect(validOrigin.status).toBe(200);
    expect(validOrigin.data.space.name).toBe('Forth Community Pantry Edinburgh');

    // Capture raw cookie before logout to test DB session revocation
    const sessionToken = ctx.client.getCookie('cairn_session');
    expect(sessionToken).toBeTruthy();

    const logoutRes = await ctx.client.json('/api/auth/logout', {
      method: 'POST',
    });
    expect(logoutRes.status).toBe(200);

    // Replaying revoked cookie must return 401
    const replayRes = await ctx.client.json('/api/auth/me', {
      headers: { cookie: `cairn_session=${sessionToken}` },
      sendCookies: false,
    });
    expect(replayRes.status).toBe(401);

    // Re-login with wrong password -> 401
    const badLogin = await ctx.client.json('/api/auth/login', {
      method: 'POST',
      json: { email: 'morag@forthpantry.org.uk', password: 'WrongPassword' },
    });
    expect(badLogin.status).toBe(401);
    expect(badLogin.data.error.code).toBe('INVALID_CREDENTIALS');

    // Re-login with correct password -> 200
    const goodLogin = await ctx.client.json('/api/auth/login', {
      method: 'POST',
      json: {
        email: 'morag@forthpantry.org.uk',
        password: 'CorrectHorseBattery2026!',
      },
    });
    expect(goodLogin.status).toBe(200);
    expect(goodLogin.data.user.email).toBe('morag@forthpantry.org.uk');
  });

  it('handles magic link request (anti-enumeration), atomic verify, replay rejection, and expiry', async () => {
    await ctx.client.json('/api/auth/setup', {
      method: 'POST',
      json: {
        name: 'Catriona',
        email: 'catriona@forthpantry.org.uk',
        password: 'StrongPassword123!',
      },
    });

    // Unknown email still returns 200 and sends 0 emails
    const unknownReq = await ctx.client.json('/api/auth/magic-link/request', {
      method: 'POST',
      json: { email: 'nobody@example.com' },
    });
    expect(unknownReq.status).toBe(200);
    expect(ctx.email.sent).toHaveLength(0);

    // Known email returns 200 and sends link captured by spy
    const knownReq = await ctx.client.json('/api/auth/magic-link/request', {
      method: 'POST',
      json: { email: 'catriona@forthpantry.org.uk' },
    });
    expect(knownReq.status).toBe(200);
    expect(ctx.email.sent).toHaveLength(1);
    const rawToken = ctx.email.sent[0]!.metadata?.token;
    expect(rawToken).toBeTruthy();

    // Fresh unauthenticated client verifies magic link
    const guest = ctx.createClient();

    // Cross-origin POST /api/auth/magic-link/verify with evil Origin is blocked (Login CSRF)
    const crossOriginVerify = await guest.json('/api/auth/magic-link/verify', {
      method: 'POST',
      csrf: false,
      headers: { origin: 'https://evil.example' },
      json: { token: rawToken },
    });
    expect(crossOriginVerify.status).toBe(403);
    expect(crossOriginVerify.data.error.code).toBe('CSRF_VALIDATION_FAILED');

    // Valid verification without Origin (non-browser) or with same-origin succeeds
    const verifyRes = await guest.json('/api/auth/magic-link/verify', {
      method: 'POST',
      json: { token: rawToken },
    });
    expect(verifyRes.status).toBe(200);
    expect(verifyRes.data.user.email).toBe('catriona@forthpantry.org.uk');
    expect(guest.getCookie('cairn_session')).toBeTruthy();

    // Replaying same token must fail 401
    const replay = await guest.json('/api/auth/magic-link/verify', {
      method: 'POST',
      json: { token: rawToken },
    });
    expect(replay.status).toBe(401);
    expect(replay.data.error.code).toBe('INVALID_OR_EXPIRED_TOKEN');

    // Request another link, expire it in DB, confirm rejection
    ctx.email.clear();
    await ctx.client.json('/api/auth/magic-link/request', {
      method: 'POST',
      json: { email: 'catriona@forthpantry.org.uk' },
    });
    const secondToken = ctx.email.sent[0]!.metadata?.token!;
    await ctx.db
      .update(magicLinks)
      .set({ expiresAt: new Date(Date.now() - 60_000) })
      .where(eq(magicLinks.email, 'catriona@forthpantry.org.uk'));

    const expiredRes = await guest.json('/api/auth/magic-link/verify', {
      method: 'POST',
      json: { token: secondToken },
    });
    expect(expiredRes.status).toBe(401);
  });

  it('returns 501 when Google OAuth is unconfigured, and completes PKCE S256 when configured', async () => {
    // Unconfigured check on default ctx
    const unconfiguredStart = await ctx.client.json('/api/auth/google/start');
    expect(unconfiguredStart.status).toBe(501);
    expect(unconfiguredStart.data.error.code).toBe('OAUTH_NOT_CONFIGURED');

    // Create Google OAuth configured context with injectable OAuth client
    let nextProfile = {
      sub: 'google-sub-12345',
      email: 'morag@forthpantry.org.uk',
      email_verified: true,
      name: 'Morag MacLeod',
      picture: 'https://example.com/avatar.png',
    };
    const exchangedVerifiers: string[] = [];

    const mockGoogleClient: GoogleOAuthClient = {
      async exchangeCode({ codeVerifier }) {
        exchangedVerifiers.push(codeVerifier);
        return { access_token: 'mock-google-access-token' };
      },
      async fetchUserInfo() {
        return nextProfile;
      },
    };

    const oauthCtx = await createTestContext({
      envOverrides: {
        GOOGLE_CLIENT_ID: 'test-google-client-id',
        GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
      },
      googleOAuthClient: mockGoogleClient,
    });

    try {
      const status = await oauthCtx.client.json('/api/auth/status');
      expect(status.data.providers.google).toBe(true);

      // Create existing user via setup
      await oauthCtx.client.json('/api/auth/setup', {
        method: 'POST',
        json: {
          name: 'Morag MacLeod',
          email: 'morag@forthpantry.org.uk',
          password: 'StrongPassword123!',
        },
      });

      const guest = oauthCtx.createClient();

      // Start OAuth with unsafe dot-segment redirect -> sanitized to '/'
      const startRes = await guest.request(
        '/api/auth/google/start?redirectTo=/.//evil.com',
      );
      expect(startRes.status).toBe(302);
      const location = new URL(startRes.headers.get('location')!);
      expect(location.origin).toBe('https://accounts.google.com');
      expect(location.searchParams.get('code_challenge_method')).toBe('S256');
      const state = location.searchParams.get('state')!;
      expect(state).toBeTruthy();

      // Verify state cookie is bound to initiating browser with strict attributes
      const startSetCookie = startRes.headers.get('set-cookie') ?? '';
      expect(startSetCookie).toContain(`cairn_oauth_state=${state}`);
      expect(startSetCookie).toContain('HttpOnly');
      expect(startSetCookie).toContain('SameSite=Lax');
      expect(startSetCookie).toContain('Path=/api/auth/google/callback');
      expect(guest.getCookie('cairn_oauth_state')).toBe(state);

      const storedStates = await oauthCtx.db
        .select()
        .from(oauthStates)
        .where(eq(oauthStates.state, state));
      expect(storedStates).toHaveLength(1);
      expect(storedStates[0]!.redirectTo).toBe('/');

      // OAuth Login CSRF defense: victim browser without state cookie is rejected 400
      // AND does not consume oauth_states or exchange the authorization code
      const victimWithoutCookie = oauthCtx.createClient();
      const missingCookieCb = await victimWithoutCookie.json(
        `/api/auth/google/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
        { headers: { accept: 'application/json' } },
      );
      expect(missingCookieCb.status).toBe(400);
      expect(missingCookieCb.data.error.code).toBe('OAUTH_INVALID_STATE');
      expect(exchangedVerifiers).toHaveLength(0);

      // Mismatched state cookie is also rejected 400 without consuming state
      const mismatchedCookieCb = await victimWithoutCookie.json(
        `/api/auth/google/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
        {
          headers: {
            accept: 'application/json',
            cookie: 'cairn_oauth_state=wrong-state-value',
          },
          sendCookies: false,
        },
      );
      expect(mismatchedCookieCb.status).toBe(400);
      expect(mismatchedCookieCb.data.error.code).toBe('OAUTH_INVALID_STATE');
      expect(exchangedVerifiers).toHaveLength(0);

      // Complete callback from initiating browser (carries cairn_oauth_state cookie)
      const cbRes = await guest.request(
        `/api/auth/google/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
      );
      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.get('location')).toBe('/');
      expect(guest.getCookie('cairn_session')).toBeTruthy();
      // State cookie cleared after callback
      expect(guest.getCookie('cairn_oauth_state')).toBeUndefined();
      expect(exchangedVerifiers).toEqual([storedStates[0]!.codeVerifier]);

      // Verify oauth_accounts linked
      const linked = await oauthCtx.db.select().from(oauthAccounts);
      expect(linked).toHaveLength(1);
      expect(linked[0]!.providerAccountId).toBe('google-sub-12345');

      // Replaying state even with matching cookie explicitly supplied must fail 400 (single-use DB state)
      const replayCb = await guest.json(
        `/api/auth/google/callback?code=auth-code-1&state=${encodeURIComponent(state)}`,
        {
          headers: {
            accept: 'application/json',
            cookie: `cairn_oauth_state=${state}`,
          },
          sendCookies: false,
        },
      );
      expect(replayCb.status).toBe(400);
      expect(replayCb.data.error.code).toBe('OAUTH_INVALID_STATE');

      // Unverified email rejected 403
      nextProfile = {
        ...nextProfile,
        sub: 'unverified-sub',
        email_verified: false,
      };
      const start2 = await guest.request('/api/auth/google/start');
      const state2 = new URL(start2.headers.get('location')!).searchParams.get(
        'state',
      )!;
      const unverifiedCb = await guest.json(
        `/api/auth/google/callback?code=c2&state=${encodeURIComponent(state2)}`,
        { headers: { accept: 'application/json' } },
      );
      expect(unverifiedCb.status).toBe(403);
      expect(unverifiedCb.data.error.code).toBe('OAUTH_EMAIL_UNVERIFIED');

      // Unknown verified email rejected 403 without auto-creating user
      nextProfile = {
        sub: 'stranger-sub',
        email: 'stranger@example.com',
        email_verified: true,
        name: 'Stranger',
        picture: '',
      };
      const start3 = await guest.request('/api/auth/google/start');
      const state3 = new URL(start3.headers.get('location')!).searchParams.get(
        'state',
      )!;
      const unknownCb = await guest.json(
        `/api/auth/google/callback?code=c3&state=${encodeURIComponent(state3)}`,
        { headers: { accept: 'application/json' } },
      );
      expect(unknownCb.status).toBe(403);
      expect(unknownCb.data.error.code).toBe('OAUTH_ACCOUNT_NOT_FOUND');
    } finally {
      await oauthCtx.dispose();
    }
  });

  it('allows repeated valid logins while rate-limiting brute-force failures with 429', async () => {
    const setupRes = await ctx.client.json('/api/auth/setup', {
      method: 'POST',
      json: {
        name: 'Rate Limit Admin',
        email: 'ratelimit@forthpantry.org.uk',
        password: 'ValidPassword2026!',
        spaceName: 'Rate Limit Pantry',
        spaceSlug: 'rate-limit-pantry',
      },
    });
    expect(setupRes.status).toBe(201);

    // 15 consecutive valid logins must all return 200
    for (let i = 0; i < 15; i += 1) {
      const okLogin = await ctx.client.json('/api/auth/login', {
        method: 'POST',
        json: {
          email: 'ratelimit@forthpantry.org.uk',
          password: 'ValidPassword2026!',
        },
      });
      expect(okLogin.status, `valid login #${i + 1}`).toBe(200);
    }

    // 10 consecutive failed logins return 401; the 11th triggers 429 RATE_LIMITED
    for (let i = 0; i < 10; i += 1) {
      const badLogin = await ctx.client.json('/api/auth/login', {
        method: 'POST',
        json: {
          email: 'ratelimit@forthpantry.org.uk',
          password: 'WrongPassword2026!',
        },
      });
      expect(badLogin.status, `failed login #${i + 1}`).toBe(401);
      expect(badLogin.data.error.code).toBe('INVALID_CREDENTIALS');
    }

    const blockedLogin = await ctx.client.json('/api/auth/login', {
      method: 'POST',
      json: {
        email: 'ratelimit@forthpantry.org.uk',
        password: 'ValidPassword2026!',
      },
    });
    expect(blockedLogin.status).toBe(429);
    expect(blockedLogin.data.error.code).toBe('RATE_LIMITED');
  });
});
