import crypto from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { WEBHOOK_EVENTS } from '@kist-cms/shared';
import { parseEnv, type Env } from '../../src/config/env.js';
import {
  KIST_SITES_ACTOR_TTL_SECONDS,
  KIST_SITES_HANDOFF_TTL_SECONDS,
  createKistSitesHandoffPayload,
  signKistSitesActorHeader,
  signKistSitesHandoffToken,
  verifyKistSitesActorHeader,
  type KistSitesHandoffPayload,
} from '../../src/auth/sites-handoff.js';
import { provisionKistSiteForSpace } from '../../src/tenancy/sites-provision.js';
import { createApp } from '../../src/app.js';
import type { KistDb } from '../../src/db/index.js';
import {
  sessions,
  spaceMembers,
  spaces,
  users,
  type SpaceRow,
  type UserRow,
} from '../../src/db/schema.js';
import type { StorageAdapter } from '../../src/media/storage/types.js';

const TEST_SSO_SECRET = 'sso-secret-0123456789abcdef0123456789abcdef';
const TEST_PROVISION_SECRET = 'prov-secret-0123456789abcdef0123456789abcdef';

function makeBaseEnv(overrides: Record<string, string | undefined> = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    APP_URL: 'https://cms.kistcms.org.uk',
    ...overrides,
  });
}

function makeSpaceRow(overrides: Partial<SpaceRow> = {}): SpaceRow {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'forth-community-pantry',
    name: 'Forth Community Pantry',
    charityNumber: 'SC049812',
    regulator: 'OSCR',
    previewUrl: null,
    defaultLocale: 'en-GB',
    locales: ['en-GB'],
    status: 'active',
    quotaMaxEntries: 1000,
    quotaMaxStorageBytes: 500 * 1024 * 1024,
    quotaMaxApiRequestsMonthly: 100_000,
    storageUsedBytes: 0,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeUserRow(overrides: Partial<UserRow> = {}): UserRow {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'admin@forthpantry.org.uk',
    name: 'Site Admin',
    passwordHash: 'scrypt$fake',
    isSuperAdmin: false,
    avatarUrl: null,
    googleSub: null,
    emailVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createStubStorage(): StorageAdapter {
  return {
    driver: 'local',
    put: vi.fn(),
    get: vi.fn(),
    delete: vi.fn(),
    exists: vi.fn(),
  } as unknown as StorageAdapter;
}

/**
 * Lightweight mock KistDb that answers the exact Drizzle select/from chains used by:
 * - GET /api/auth/status (users count, sessions + users join, spaces / spaceMembers)
 * - requireAuth (sessions + users join)
 * - findSpaceByIdentifier (spaces)
 * - handleSitesHandoff (spaceMembers / getUserSpaces)
 */
function createMockAuthDb(state: {
  sessionUser: UserRow | null;
  spaceList: SpaceRow[];
  memberships: Array<{ spaceId: string; userId: string; role: string }>;
}): KistDb {
  const futureExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const recentCreated = new Date(Date.now() - 60_000);

  const mockDb = {
    select: (fields?: Record<string, unknown>) => ({
      from: (table: unknown) => {
        const resolveRows = () => {
          if (table === users) {
            if (fields && 'count' in fields) {
              return [{ count: 1 }];
            }
            return state.sessionUser ? [state.sessionUser] : [];
          }
          if (table === sessions) {
            if (!state.sessionUser) return [];
            return [
              {
                session: {
                  id: '33333333-3333-4333-8333-333333333333',
                  userId: state.sessionUser.id,
                  lastSeenAt: new Date(),
                  expiresAt: futureExpiry,
                  createdAt: recentCreated,
                },
                user: state.sessionUser,
              },
            ];
          }
          if (table === spaces) {
            return state.spaceList;
          }
          if (table === spaceMembers) {
            if (fields && 'space' in fields) {
              return state.memberships
                .filter((m) => !state.sessionUser || m.userId === state.sessionUser.id)
                .map((m) => ({
                  role: m.role,
                  space: state.spaceList.find((s) => s.id === m.spaceId)!,
                }))
                .filter((row) => Boolean(row.space));
            }
            return state.memberships
              .filter((m) => !state.sessionUser || m.userId === state.sessionUser.id)
              .map((m) => ({ role: m.role }));
          }
          return [];
        };

        const chain = {
          innerJoin: () => chain,
          where: () => chain,
          groupBy: () => chain,
          orderBy: () => chain,
          limit: () => Promise.resolve(resolveRows()),
          then: (
            onFulfilled?: (val: unknown) => unknown,
            onRejected?: (err: unknown) => unknown,
          ) => Promise.resolve(resolveRows()).then(onFulfilled, onRejected),
        };
        return chain;
      },
    }),
  };

  return mockDb as unknown as KistDb;
}

describe('Env config: optional Kist Sites variables', () => {
  it('treats Kist Sites env vars as optional and undefined when omitted', () => {
    const env = parseEnv({ NODE_ENV: 'test' });
    expect(env.KIST_SITES_URL).toBeUndefined();
    expect(env.KIST_SITES_SSO_SECRET).toBeUndefined();
    expect(env.KIST_SITES_PROVISION_SECRET).toBeUndefined();
  });

  it('treats empty or whitespace-only strings as undefined', () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      KIST_SITES_URL: '   ',
      KIST_SITES_SSO_SECRET: '',
      KIST_SITES_PROVISION_SECRET: '  ',
    });
    expect(env.KIST_SITES_URL).toBeUndefined();
    expect(env.KIST_SITES_SSO_SECRET).toBeUndefined();
    expect(env.KIST_SITES_PROVISION_SECRET).toBeUndefined();
  });

  it('accepts valid http/https KIST_SITES_URL and strips trailing slashes', () => {
    const httpsEnv = parseEnv({
      NODE_ENV: 'test',
      KIST_SITES_URL: 'https://sites.kistcms.org.uk///',
      KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
      KIST_SITES_PROVISION_SECRET: TEST_PROVISION_SECRET,
    });
    expect(httpsEnv.KIST_SITES_URL).toBe('https://sites.kistcms.org.uk');
    expect(httpsEnv.KIST_SITES_SSO_SECRET).toBe(TEST_SSO_SECRET);
    expect(httpsEnv.KIST_SITES_PROVISION_SECRET).toBe(TEST_PROVISION_SECRET);

    const httpEnv = parseEnv({
      NODE_ENV: 'test',
      KIST_SITES_URL: 'http://localhost:4321/',
    });
    expect(httpEnv.KIST_SITES_URL).toBe('http://localhost:4321');
  });

  it('rejects invalid URLs and non-http(s) protocols for KIST_SITES_URL', () => {
    expect(() =>
      parseEnv({ NODE_ENV: 'test', KIST_SITES_URL: 'javascript:alert(1)' }),
    ).toThrow();
    expect(() =>
      parseEnv({ NODE_ENV: 'test', KIST_SITES_URL: 'ftp://sites.example.org' }),
    ).toThrow();
    expect(() =>
      parseEnv({ NODE_ENV: 'test', KIST_SITES_URL: 'not-a-valid-url' }),
    ).toThrow();
  });

  it('enforces minimum 32-character length on secrets when provided', () => {
    expect(() =>
      parseEnv({ NODE_ENV: 'test', KIST_SITES_SSO_SECRET: 'too-short-secret' }),
    ).toThrow();
    expect(() =>
      parseEnv({
        NODE_ENV: 'test',
        KIST_SITES_PROVISION_SECRET: 'x'.repeat(31),
      }),
    ).toThrow();

    const valid32 = 'a'.repeat(32);
    const env = parseEnv({
      NODE_ENV: 'test',
      KIST_SITES_SSO_SECRET: valid32,
      KIST_SITES_PROVISION_SECRET: valid32,
    });
    expect(env.KIST_SITES_SSO_SECRET).toBe(valid32);
    expect(env.KIST_SITES_PROVISION_SECRET).toBe(valid32);
  });
});

describe('Kist Sites SSO Handoff token & endpoints', () => {
  it('signs verifiable HMAC-SHA256 tokens with 60s TTL and UUID jti', () => {
    const nowMs = 1_760_000_000_500;
    const payload = createKistSitesHandoffPayload({
      userId: 'user-1',
      email: 'admin@charity.org.uk',
      spaceId: 'space-1',
      spaceSlug: 'forth-community-pantry',
      role: 'admin',
      nowMs,
    });

    expect(payload.iat).toBe(1_760_000_000);
    expect(payload.exp).toBe(payload.iat + KIST_SITES_HANDOFF_TTL_SECONDS);
    expect(payload.exp - payload.iat).toBe(60);
    expect(payload.jti).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );

    const token = signKistSitesHandoffToken(payload, TEST_SSO_SECRET);
    const parts = token.split('.');
    expect(parts).toHaveLength(2);

    const [encodedPayload, providedSig] = parts as [string, string];
    const expectedSig = crypto
      .createHmac('sha256', TEST_SSO_SECRET)
      .update(encodedPayload, 'utf8')
      .digest('base64url');
    expect(providedSig).toBe(expectedSig);

    const decoded = JSON.parse(
      Buffer.from(encodedPayload, 'base64url').toString('utf8'),
    ) as KistSitesHandoffPayload;
    expect(decoded).toEqual(payload);
  });

  it('exposes kistSitesEnabled in GET /api/auth/status based on configuration', async () => {
    const space = makeSpaceRow();
    const user = makeUserRow();
    const db = createMockAuthDb({
      sessionUser: user,
      spaceList: [space],
      memberships: [{ spaceId: space.id, userId: user.id, role: 'admin' }],
    });
    const pool = { query: vi.fn() } as unknown as Pool;

    const appDisabled = createApp({
      db,
      pool,
      env: makeBaseEnv(),
      storage: createStubStorage(),
    });
    const resDisabled = await appDisabled.request('/api/auth/status');
    expect(resDisabled.status).toBe(200);
    const bodyDisabled = (await resDisabled.json()) as {
      kistSitesEnabled: boolean;
    };
    expect(bodyDisabled.kistSitesEnabled).toBe(false);

    const appEnabled = createApp({
      db,
      pool,
      env: makeBaseEnv({
        KIST_SITES_URL: 'https://sites.kistcms.org.uk/',
        KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
      }),
      storage: createStubStorage(),
    });
    const resEnabled = await appEnabled.request('/api/auth/status');
    expect(resEnabled.status).toBe(200);
    const bodyEnabled = (await resEnabled.json()) as {
      kistSitesEnabled: boolean;
    };
    expect(bodyEnabled.kistSitesEnabled).toBe(true);
  });

  for (const endpoint of ['/api/v1/auth/sites-handoff', '/api/auth/sites-handoff']) {
    describe(`POST ${endpoint}`, () => {
      it('returns 401 when unauthenticated', async () => {
        const space = makeSpaceRow();
        const app = createApp({
          db: createMockAuthDb({
            sessionUser: null,
            spaceList: [space],
            memberships: [],
          }),
          pool: { query: vi.fn() } as unknown as Pool,
          env: makeBaseEnv({
            KIST_SITES_URL: 'https://sites.kistcms.org.uk',
            KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
          }),
          storage: createStubStorage(),
        });

        const res = await app.request(endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'X-Kist-CSRF': '1' },
          body: JSON.stringify({ spaceSlug: space.slug }),
        });
        expect(res.status).toBe(401);
      });

      it('returns 501 NOT_CONFIGURED when Kist Sites env vars are unset', async () => {
        const space = makeSpaceRow();
        const user = makeUserRow();
        const app = createApp({
          db: createMockAuthDb({
            sessionUser: user,
            spaceList: [space],
            memberships: [{ spaceId: space.id, userId: user.id, role: 'admin' }],
          }),
          pool: { query: vi.fn() } as unknown as Pool,
          env: makeBaseEnv(),
          storage: createStubStorage(),
        });

        const res = await app.request(endpoint, {
          method: 'POST',
          headers: {
            Cookie: 'kist_session=valid-test-token',
            'Content-Type': 'application/json',
            'X-Kist-CSRF': '1',
          },
          body: JSON.stringify({ spaceSlug: space.slug }),
        });
        expect(res.status).toBe(501);
        const body = (await res.json()) as {
          error: { code: string; message: string };
        };
        expect(body.error.code).toBe('NOT_CONFIGURED');
      });

      it('rejects reviewer and non-members with 403 FORBIDDEN', async () => {
        const space = makeSpaceRow();
        for (const role of ['reviewer', null] as const) {
          const user = makeUserRow({ isSuperAdmin: false });
          const app = createApp({
            db: createMockAuthDb({
              sessionUser: user,
              spaceList: [space],
              memberships: role
                ? [{ spaceId: space.id, userId: user.id, role }]
                : [],
            }),
            pool: { query: vi.fn() } as unknown as Pool,
            env: makeBaseEnv({
              KIST_SITES_URL: 'https://sites.kistcms.org.uk',
              KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
            }),
            storage: createStubStorage(),
          });

          const res = await app.request(endpoint, {
            method: 'POST',
            headers: {
              Cookie: 'kist_session=valid-test-token',
              'Content-Type': 'application/json',
              'X-Kist-CSRF': '1',
            },
            body: JSON.stringify({ spaceSlug: space.slug }),
          });
          expect(res.status).toBe(403);
          const body = (await res.json()) as { error: { code: string } };
          expect(body.error.code).toBe('FORBIDDEN');
        }
      });

      it('returns 200 with a valid signed handoff URL for space editor', async () => {
        const space = makeSpaceRow();
        const user = makeUserRow({ isSuperAdmin: false });
        const app = createApp({
          db: createMockAuthDb({
            sessionUser: user,
            spaceList: [space],
            memberships: [{ spaceId: space.id, userId: user.id, role: 'editor' }],
          }),
          pool: { query: vi.fn() } as unknown as Pool,
          env: makeBaseEnv({
            KIST_SITES_URL: 'https://sites.kistcms.org.uk',
            KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
          }),
          storage: createStubStorage(),
        });

        const res = await app.request(endpoint, {
          method: 'POST',
          headers: {
            Cookie: 'kist_session=valid-test-token',
            'Content-Type': 'application/json',
            'X-Kist-CSRF': '1',
          },
          body: JSON.stringify({ spaceSlug: space.slug }),
        });
        expect(res.status).toBe(200);
        const body = (await res.json()) as { url: string; expiresAt: string };
        const token = new URL(body.url).searchParams.get('token')!;
        const [encoded] = token.split('.') as [string, string];
        const payload = JSON.parse(
          Buffer.from(encoded, 'base64url').toString('utf8'),
        ) as KistSitesHandoffPayload;
        expect(payload.role).toBe('editor');
      });

      it('returns 200 with a valid signed handoff URL for space admin and super_admin', async () => {
        const space = makeSpaceRow();

        for (const isSuperAdmin of [false, true]) {
          const user = makeUserRow({ isSuperAdmin });
          const app = createApp({
            db: createMockAuthDb({
              sessionUser: user,
              spaceList: [space],
              memberships: isSuperAdmin
                ? []
                : [{ spaceId: space.id, userId: user.id, role: 'admin' }],
            }),
            pool: { query: vi.fn() } as unknown as Pool,
            env: makeBaseEnv({
              KIST_SITES_URL: 'https://sites.kistcms.org.uk/',
              KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
            }),
            storage: createStubStorage(),
          });

          const res = await app.request(endpoint, {
            method: 'POST',
            headers: {
              Cookie: 'kist_session=valid-test-token',
              'Content-Type': 'application/json',
              'X-Kist-CSRF': '1',
            },
            body: JSON.stringify({ spaceSlug: space.slug }),
          });
          expect(res.status).toBe(200);
          expect(res.headers.get('cache-control')).toBe('no-store');

          const body = (await res.json()) as { url: string; expiresAt: string };
          expect(body.url.startsWith('https://sites.kistcms.org.uk/auth/handoff?token=')).toBe(
            true,
          );
          expect(Number.isNaN(Date.parse(body.expiresAt))).toBe(false);

          const parsedUrl = new URL(body.url);
          const token = parsedUrl.searchParams.get('token')!;
          const [encoded, sig] = token.split('.') as [string, string];
          const expectedSig = crypto
            .createHmac('sha256', TEST_SSO_SECRET)
            .update(encoded, 'utf8')
            .digest('base64url');
          expect(sig).toBe(expectedSig);

          const payload = JSON.parse(
            Buffer.from(encoded, 'base64url').toString('utf8'),
          ) as KistSitesHandoffPayload;
          expect(payload.userId).toBe(user.id);
          expect(payload.email).toBe(user.email);
          expect(payload.spaceId).toBe(space.id);
          expect(payload.spaceSlug).toBe(space.slug);
          expect(payload.role).toBe(isSuperAdmin ? 'super_admin' : 'admin');
          expect(payload.exp - payload.iat).toBe(60);
        }
      });

      it('returns 403 CSRF_VALIDATION_FAILED when X-Kist-CSRF is omitted and Origin is cross-origin', async () => {
        const space = makeSpaceRow();
        const user = makeUserRow();
        const app = createApp({
          db: createMockAuthDb({
            sessionUser: user,
            spaceList: [space],
            memberships: [{ spaceId: space.id, userId: user.id, role: 'admin' }],
          }),
          pool: { query: vi.fn() } as unknown as Pool,
          env: makeBaseEnv({
            KIST_SITES_URL: 'https://sites.kistcms.org.uk',
            KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
          }),
          storage: createStubStorage(),
        });

        const res = await app.request(endpoint, {
          method: 'POST',
          headers: {
            Cookie: 'kist_session=valid-test-token',
            'Content-Type': 'application/json',
            Origin: 'https://evil.example',
          },
          body: JSON.stringify({ spaceSlug: space.slug }),
        });
        expect(res.status).toBe(403);
        const body = (await res.json()) as { error: { code: string } };
        expect(body.error.code).toBe('CSRF_VALIDATION_FAILED');
      });

      it('rejects space admin on a suspended space with 403 SPACE_SUSPENDED while allowing super_admin', async () => {
        const suspendedSpace = makeSpaceRow({ status: 'suspended' });
        const spaceAdmin = makeUserRow({ isSuperAdmin: false });
        const adminApp = createApp({
          db: createMockAuthDb({
            sessionUser: spaceAdmin,
            spaceList: [suspendedSpace],
            memberships: [
              { spaceId: suspendedSpace.id, userId: spaceAdmin.id, role: 'admin' },
            ],
          }),
          pool: { query: vi.fn() } as unknown as Pool,
          env: makeBaseEnv({
            KIST_SITES_URL: 'https://sites.kistcms.org.uk',
            KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
          }),
          storage: createStubStorage(),
        });

        const adminRes = await adminApp.request(endpoint, {
          method: 'POST',
          headers: {
            Cookie: 'kist_session=valid-test-token',
            'Content-Type': 'application/json',
            'X-Kist-CSRF': '1',
          },
          body: JSON.stringify({ spaceSlug: suspendedSpace.slug }),
        });
        expect(adminRes.status).toBe(403);
        const adminBody = (await adminRes.json()) as { error: { code: string } };
        expect(adminBody.error.code).toBe('SPACE_SUSPENDED');

        const superAdmin = makeUserRow({ isSuperAdmin: true });
        const superApp = createApp({
          db: createMockAuthDb({
            sessionUser: superAdmin,
            spaceList: [suspendedSpace],
            memberships: [],
          }),
          pool: { query: vi.fn() } as unknown as Pool,
          env: makeBaseEnv({
            KIST_SITES_URL: 'https://sites.kistcms.org.uk',
            KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
          }),
          storage: createStubStorage(),
        });

        const superRes = await superApp.request(endpoint, {
          method: 'POST',
          headers: {
            Cookie: 'kist_session=valid-test-token',
            'Content-Type': 'application/json',
            'X-Kist-CSRF': '1',
          },
          body: JSON.stringify({ spaceSlug: suspendedSpace.slug }),
        });
        expect(superRes.status).toBe(200);
        expect(superRes.headers.get('cache-control')).toBe('no-store');
      });

      it('selects active admin space when spaceSlug/spaceId is omitted and returns 403 SPACE_SUSPENDED if all admin spaces are suspended', async () => {
        const suspendedSpace = makeSpaceRow({
          id: '11111111-1111-4111-8111-111111111111',
          slug: 'suspended-charity',
          status: 'suspended',
        });
        const activeSpace = makeSpaceRow({
          id: '44444444-4444-4444-8444-444444444444',
          slug: 'active-charity',
          status: 'active',
        });
        const user = makeUserRow({ isSuperAdmin: false });

        const mixedApp = createApp({
          db: createMockAuthDb({
            sessionUser: user,
            spaceList: [suspendedSpace, activeSpace],
            memberships: [
              { spaceId: suspendedSpace.id, userId: user.id, role: 'admin' },
              { spaceId: activeSpace.id, userId: user.id, role: 'admin' },
            ],
          }),
          pool: { query: vi.fn() } as unknown as Pool,
          env: makeBaseEnv({
            KIST_SITES_URL: 'https://sites.kistcms.org.uk',
            KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
          }),
          storage: createStubStorage(),
        });

        const mixedRes = await mixedApp.request(endpoint, {
          method: 'POST',
          headers: {
            Cookie: 'kist_session=valid-test-token',
            'Content-Type': 'application/json',
            'X-Kist-CSRF': '1',
          },
          body: JSON.stringify({}),
        });
        expect(mixedRes.status).toBe(200);
        expect(mixedRes.headers.get('cache-control')).toBe('no-store');
        const mixedBody = (await mixedRes.json()) as { url: string };
        const token = new URL(mixedBody.url).searchParams.get('token')!;
        const [encoded] = token.split('.') as [string, string];
        const payload = JSON.parse(
          Buffer.from(encoded, 'base64url').toString('utf8'),
        ) as KistSitesHandoffPayload;
        expect(payload.spaceId).toBe(activeSpace.id);
        expect(payload.spaceSlug).toBe(activeSpace.slug);

        const onlySuspendedApp = createApp({
          db: createMockAuthDb({
            sessionUser: user,
            spaceList: [suspendedSpace],
            memberships: [
              { spaceId: suspendedSpace.id, userId: user.id, role: 'admin' },
            ],
          }),
          pool: { query: vi.fn() } as unknown as Pool,
          env: makeBaseEnv({
            KIST_SITES_URL: 'https://sites.kistcms.org.uk',
            KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
          }),
          storage: createStubStorage(),
        });

        const onlySuspendedRes = await onlySuspendedApp.request(endpoint, {
          method: 'POST',
          headers: {
            Cookie: 'kist_session=valid-test-token',
            'Content-Type': 'application/json',
            'X-Kist-CSRF': '1',
          },
          body: JSON.stringify({}),
        });
        expect(onlySuspendedRes.status).toBe(403);
        const suspendedBody = (await onlySuspendedRes.json()) as {
          error: { code: string };
        };
        expect(suspendedBody.error.code).toBe('SPACE_SUSPENDED');
      });
    });
  }
});

describe('Post-approval Kist Sites provisioning helper', () => {
  it('skips provisioning when KIST_SITES_URL or KIST_SITES_PROVISION_SECRET is unset', async () => {
    const fetchMock = vi.fn();
    const createApiKeyMock = vi.fn();
    const insertWebhookMock = vi.fn();

    const result = await provisionKistSiteForSpace({
      db: {} as KistDb,
      env: makeBaseEnv(),
      space: makeSpaceRow(),
      actorUserId: 'actor-1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      createApiKeyImpl: createApiKeyMock as unknown as typeof import('../../src/delivery/api-keys.js').createApiKey,
      insertWebhookImpl: insertWebhookMock,
    });

    expect(result).toEqual({ provisioned: false, skipped: true });
    expect(createApiKeyMock).not.toHaveBeenCalled();
    expect(insertWebhookMock).not.toHaveBeenCalled();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('creates delivery+preview keys, inserts webhook, and POSTs Bearer-authenticated payload', async () => {
    const space = makeSpaceRow({ slug: 'edinburgh-food-hub' });
    const createApiKeyMock = vi
      .fn()
      .mockResolvedValueOnce({
        apiKey: { id: 'key-1', type: 'delivery' },
        key: 'crn_live_delivery_secret_value',
      })
      .mockResolvedValueOnce({
        apiKey: { id: 'key-2', type: 'preview' },
        key: 'crn_prev_preview_secret_value',
      });
    const insertWebhookMock = vi.fn().mockResolvedValue(undefined);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ status: 'provisioned' }), {
        status: 201,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const env = makeBaseEnv({
      APP_URL: 'https://cms.kistcms.org.uk/',
      KIST_SITES_URL: 'https://sites.kistcms.org.uk/',
      KIST_SITES_PROVISION_SECRET: TEST_PROVISION_SECRET,
    });

    const result = await provisionKistSiteForSpace({
      db: {} as KistDb,
      env,
      space,
      actorUserId: 'actor-1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      createApiKeyImpl: createApiKeyMock as unknown as typeof import('../../src/delivery/api-keys.js').createApiKey,
      insertWebhookImpl: insertWebhookMock,
    });

    expect(result).toEqual({ provisioned: true, status: 201 });

    expect(createApiKeyMock).toHaveBeenCalledTimes(2);
    expect(createApiKeyMock).toHaveBeenNthCalledWith(
      1,
      expect.anything(),
      space,
      { name: 'Kist Sites Delivery', type: 'delivery' },
      'actor-1',
    );
    expect(createApiKeyMock).toHaveBeenNthCalledWith(
      2,
      expect.anything(),
      space,
      { name: 'Kist Sites Preview', type: 'preview' },
      'actor-1',
    );

    expect(insertWebhookMock).toHaveBeenCalledTimes(1);
    const insertedWebhook = insertWebhookMock.mock.calls[0]![0] as {
      spaceId: string;
      url: string;
      signingSecret: string;
      events: string[];
      createdBy: string | null;
    };
    expect(insertedWebhook.spaceId).toBe(space.id);
    expect(insertedWebhook.url).toBe('https://sites.kistcms.org.uk/_webhooks/kist');
    expect(insertedWebhook.signingSecret.startsWith('whsec_')).toBe(true);
    expect(insertedWebhook.events).toEqual([...WEBHOOK_EVENTS]);
    expect(insertedWebhook.createdBy).toBe('actor-1');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [fetchUrl, fetchInit] = fetchMock.mock.calls[0] as [
      string,
      RequestInit,
    ];
    expect(fetchUrl).toBe('https://sites.kistcms.org.uk/api/v1/provision');
    expect(fetchInit.method).toBe('POST');
    expect(fetchInit.headers).toEqual({
      'Content-Type': 'application/json',
      Authorization: `Bearer ${TEST_PROVISION_SECRET}`,
    });
    expect(JSON.parse(String(fetchInit.body))).toEqual({
      subdomain: 'edinburgh-food-hub',
      kistBaseUrl: 'https://cms.kistcms.org.uk',
      kistSpaceSlug: 'edinburgh-food-hub',
      deliveryKey: 'crn_live_delivery_secret_value',
      previewKey: 'crn_prev_preview_secret_value',
      webhookSecret: insertedWebhook.signingSecret,
    });
  });

  it('is strictly non-fatal when Kist Sites returns HTTP 500 or network rejects', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const space = makeSpaceRow();
    const env = makeBaseEnv({
      KIST_SITES_URL: 'https://sites.kistcms.org.uk',
      KIST_SITES_PROVISION_SECRET: TEST_PROVISION_SECRET,
    });

    const createApiKeyMock = vi.fn().mockResolvedValue({
      apiKey: { id: 'k' },
      key: 'crn_live_test',
    });
    const insertWebhookMock = vi.fn().mockResolvedValue(undefined);

    const res500 = await provisionKistSiteForSpace({
      db: {} as KistDb,
      env,
      space,
      actorUserId: 'actor-1',
      fetchImpl: vi
        .fn()
        .mockResolvedValue(new Response('Internal error', { status: 500 })) as unknown as typeof fetch,
      createApiKeyImpl: createApiKeyMock as unknown as typeof import('../../src/delivery/api-keys.js').createApiKey,
      insertWebhookImpl: insertWebhookMock,
    });
    expect(res500).toEqual({
      provisioned: false,
      status: 500,
      error: 'HTTP 500',
    });

    const resNetwork = await provisionKistSiteForSpace({
      db: {} as KistDb,
      env,
      space,
      actorUserId: 'actor-1',
      fetchImpl: vi
        .fn()
        .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch,
      createApiKeyImpl: createApiKeyMock as unknown as typeof import('../../src/delivery/api-keys.js').createApiKey,
      insertWebhookImpl: insertWebhookMock,
    });
    expect(resNetwork).toEqual({
      provisioned: false,
      error: 'ECONNREFUSED',
    });

    expect(errorSpy).toHaveBeenCalledTimes(2);
  });
});

describe('Delegated X-Kist-Sites-Actor authentication', () => {
  it('verifies valid 30s HMAC actor headers and rejects expired, tampered, future, or cross-space headers', () => {
    const now = 1_800_000_000;
    const payload = {
      userId: '22222222-2222-4222-8222-222222222222',
      email: 'editor@forthpantry.org.uk',
      spaceSlug: 'forth-community-pantry',
      role: 'editor' as const,
      iat: now,
      exp: now + KIST_SITES_ACTOR_TTL_SECONDS,
    };

    const header = signKistSitesActorHeader(payload, TEST_SSO_SECRET);
    expect(
      verifyKistSitesActorHeader(header, TEST_SSO_SECRET, 'forth-community-pantry', now + 5),
    ).toEqual(payload);

    // Expired
    expect(
      verifyKistSitesActorHeader(header, TEST_SSO_SECRET, 'forth-community-pantry', now + 31),
    ).toBeNull();

    // Cross-space mismatch
    expect(
      verifyKistSitesActorHeader(header, TEST_SSO_SECRET, 'other-charity', now + 5),
    ).toBeNull();

    // Wrong secret / tampered
    expect(
      verifyKistSitesActorHeader(header, 'wrong-secret-0123456789abcdef0123456789', 'forth-community-pantry', now + 5),
    ).toBeNull();
    expect(
      verifyKistSitesActorHeader(`${header}x`, TEST_SSO_SECRET, 'forth-community-pantry', now + 5),
    ).toBeNull();

    // Too-long TTL (> 60s)
    const longHeader = signKistSitesActorHeader(
      { ...payload, exp: now + 120 },
      TEST_SSO_SECRET,
    );
    expect(
      verifyKistSitesActorHeader(longHeader, TEST_SSO_SECRET, 'forth-community-pantry', now + 5),
    ).toBeNull();
  });

  it('authenticates delegated actor requests on /api/admin/spaces/:space/content-types without cookie or CSRF', async () => {
    const space = makeSpaceRow();
    const user = makeUserRow({ isSuperAdmin: false });
    const app = createApp({
      db: createMockAuthDb({
        sessionUser: user,
        spaceList: [space],
        memberships: [{ spaceId: space.id, userId: user.id, role: 'editor' }],
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeBaseEnv({
        KIST_SITES_URL: 'https://sites.kistcms.org.uk',
        KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
      }),
      storage: createStubStorage(),
    });

    const now = Math.floor(Date.now() / 1000);
    const actorHeader = signKistSitesActorHeader(
      {
        userId: user.id,
        email: user.email,
        spaceSlug: space.slug,
        role: 'editor',
        iat: now,
        exp: now + 30,
      },
      TEST_SSO_SECRET,
    );

    const okRes = await app.request(`/api/admin/spaces/${space.slug}/content-types`, {
      headers: { 'X-Kist-Sites-Actor': actorHeader },
    });
    expect(okRes.status).toBe(200);

    // Cross-space reuse rejected with 401
    const crossRes = await app.request('/api/admin/spaces/other-charity/content-types', {
      headers: { 'X-Kist-Sites-Actor': actorHeader },
    });
    expect(crossRes.status).toBe(401);
  });
});

describe('OAuth2-style GET /api/auth/sites-authorize', () => {
  it('redirects unauthenticated browser requests to /login?next=... preserving state', async () => {
    const app = createApp({
      db: createMockAuthDb({
        sessionUser: null,
        spaceList: [],
        memberships: [],
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeBaseEnv({
        KIST_SITES_URL: 'https://sites.kistcms.org.uk',
        KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
      }),
      storage: createStubStorage(),
    });

    const res = await app.request('/api/auth/sites-authorize?state=abc_123-xyz');
    expect(res.status).toBe(302);
    expect(res.headers.get('cache-control')).toContain('no-store');
    expect(res.headers.get('location')).toBe(
      `/login?next=${encodeURIComponent('/api/auth/sites-authorize?state=abc_123-xyz')}`,
    );
  });

  it('redirects authenticated admin or editor to Kist Sites /auth/handoff with signed token and echoed state', async () => {
    for (const role of ['admin', 'editor'] as const) {
      const user = makeUserRow({ id: `u-${role}`, email: `${role}@forthpantry.org.uk` });
      const space = makeSpaceRow({ slug: 'forth-community-pantry' });
      const app = createApp({
        db: createMockAuthDb({
          sessionUser: user,
          spaceList: [space],
          memberships: [{ spaceId: space.id, userId: user.id, role }],
        }),
        pool: { query: vi.fn() } as unknown as Pool,
        env: makeBaseEnv({
          KIST_SITES_URL: 'https://sites.kistcms.org.uk',
          KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
        }),
        storage: createStubStorage(),
      });

      const res = await app.request('/api/auth/sites-authorize?state=oauth-state-999', {
        headers: { Cookie: 'kist_session=valid-test-token' },
      });
      expect(res.status).toBe(302);
      expect(res.headers.get('cache-control')).toContain('no-store');
      const location = res.headers.get('location') ?? '';
      const redirectUrl = new URL(location);
      expect(redirectUrl.origin).toBe('https://sites.kistcms.org.uk');
      expect(redirectUrl.pathname).toBe('/auth/handoff');
      expect(redirectUrl.searchParams.get('state')).toBe('oauth-state-999');

      const token = redirectUrl.searchParams.get('token') ?? '';
      const [encoded, sig] = token.split('.');
      expect(encoded).toBeTruthy();
      expect(sig).toBeTruthy();
      const expectedSig = crypto
        .createHmac('sha256', TEST_SSO_SECRET)
        .update(encoded!, 'utf8')
        .digest('base64url');
      expect(sig).toBe(expectedSig);
      const parsed = JSON.parse(Buffer.from(encoded!, 'base64url').toString('utf8')) as {
        userId: string;
        spaceSlug: string;
        role: string;
      };
      expect(parsed.userId).toBe(user.id);
      expect(parsed.spaceSlug).toBe(space.slug);
      expect(parsed.role).toBe(role);
    }
  });

  it('redirects authenticated reviewer with no eligible space to Kist Sites /?authError=no_access', async () => {
    const user = makeUserRow({ id: 'u-reviewer', email: 'reviewer@forthpantry.org.uk' });
    const space = makeSpaceRow({ slug: 'forth-community-pantry' });
    const app = createApp({
      db: createMockAuthDb({
        sessionUser: user,
        spaceList: [space],
        memberships: [{ spaceId: space.id, userId: user.id, role: 'reviewer' }],
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeBaseEnv({
        KIST_SITES_URL: 'https://sites.kistcms.org.uk',
        KIST_SITES_SSO_SECRET: TEST_SSO_SECRET,
      }),
      storage: createStubStorage(),
    });

    const res = await app.request('/api/auth/sites-authorize?state=rev-state', {
      headers: { Cookie: 'kist_session=valid-test-token' },
    });
    expect(res.status).toBe(302);
    expect(res.headers.get('location')).toBe('https://sites.kistcms.org.uk/?authError=no_access');
  });
});


