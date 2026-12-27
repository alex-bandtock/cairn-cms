import { describe, expect, it, vi } from 'vitest';
import type { Pool } from 'pg';
import { parseEnv, type Env } from '../../src/config/env.js';
import { deprovisionKistSiteForSpace } from '../../src/tenancy/sites-provision.js';
import { createApp } from '../../src/app.js';
import type { KistDb } from '../../src/db/index.js';
import {
  assets,
  auditLogs,
  sessions,
  spaces,
  type SpaceRow,
  type UserRow,
} from '../../src/db/schema.js';
import type { StorageAdapter } from '../../src/media/storage/types.js';

const TEST_PROVISION_SECRET = 'prov-secret-0123456789abcdef0123456789abcdef';

function makeEnv(overrides: Record<string, string | undefined> = {}): Env {
  return parseEnv({
    NODE_ENV: 'test',
    KIST_MODE: 'multi-tenant',
    APP_URL: 'https://cms.kistcms.org.uk',
    ...overrides,
  });
}

function makeSpace(overrides: Partial<SpaceRow> = {}): SpaceRow {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: '11111111-1111-4111-8111-111111111111',
    slug: 'forth-community-pantry',
    name: 'Forth Community Pantry',
    charityNumber: 'SC049812',
    regulator: 'oscr',
    previewUrl: null,
    defaultLocale: 'en-GB',
    locales: ['en-GB'],
    status: 'active',
    quotaMaxEntries: 1000,
    quotaMaxStorageBytes: 500 * 1024 * 1024,
    quotaMaxApiRequestsMonthly: 100_000,
    storageUsedBytes: 2048,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function makeUser(overrides: Partial<UserRow> = {}): UserRow {
  const now = new Date('2026-01-01T00:00:00.000Z');
  return {
    id: '22222222-2222-4222-8222-222222222222',
    email: 'super@kistcms.org.uk',
    name: 'Super Admin',
    passwordHash: 'scrypt$fake',
    isSuperAdmin: true,
    avatarUrl: null,
    emailVerifiedAt: now,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function createStubStorage(): StorageAdapter & {
  delete: ReturnType<typeof vi.fn>;
} {
  return {
    driver: 'local',
    put: vi.fn(),
    get: vi.fn(),
    delete: vi.fn().mockResolvedValue(undefined),
    exists: vi.fn(),
  } as unknown as StorageAdapter & { delete: ReturnType<typeof vi.fn> };
}

function createMockSuperDeleteDb(state: {
  sessionUser: UserRow | null;
  spaceList: SpaceRow[];
  assetRows: Array<{ spaceId: string; storageKey: string }>;
  insertedAuditLogs: Array<Record<string, unknown>>;
}): KistDb {
  const futureExpiry = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
  const recentCreated = new Date(Date.now() - 60_000);

  const selectImpl = () => ({
    from: (table: unknown) => {
      const resolveRows = () => {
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
          return [...state.spaceList];
        }
        if (table === assets) {
          return state.assetRows.map((a) => ({ storageKey: a.storageKey }));
        }
        return [];
      };

      const chain = {
        innerJoin: () => chain,
        where: () => chain,
        orderBy: () => chain,
        limit: () => Promise.resolve(resolveRows()),
        then: (
          onFulfilled?: (val: unknown) => unknown,
          onRejected?: (err: unknown) => unknown,
        ) => Promise.resolve(resolveRows()).then(onFulfilled, onRejected),
      };
      return chain;
    },
  });

  const deleteImpl = (table: unknown) => ({
    where: () => ({
      returning: async () => {
        if (table === spaces) {
          const removed = state.spaceList.splice(0, 1);
          return removed;
        }
        return [];
      },
    }),
  });

  const insertImpl = (table: unknown) => ({
    values: async (vals: Record<string, unknown>) => {
      if (table === auditLogs) {
        state.insertedAuditLogs.push(vals);
      }
      return [];
    },
  });

  const tx = {
    select: selectImpl,
    delete: deleteImpl,
    insert: insertImpl,
  };

  const mockDb = {
    select: selectImpl,
    delete: deleteImpl,
    insert: insertImpl,
    transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx),
  };

  return mockDb as unknown as KistDb;
}

describe('deprovisionKistSiteForSpace helper', () => {
  it('skips deprovisioning when KIST_SITES_URL or KIST_SITES_PROVISION_SECRET is unset', async () => {
    const fetchMock = vi.fn();
    const res = await deprovisionKistSiteForSpace({
      env: makeEnv(),
      space: makeSpace(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res).toEqual({ deprovisioned: false, skipped: true });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sends Bearer-authenticated DELETE /api/v1/provision/:spaceSlug', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const res = await deprovisionKistSiteForSpace({
      env: makeEnv({
        KIST_SITES_URL: 'https://sites.kistcms.org.uk/',
        KIST_SITES_PROVISION_SECRET: TEST_PROVISION_SECRET,
      }),
      space: makeSpace({ slug: 'edinburgh-food-hub' }),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res).toEqual({ deprovisioned: true, status: 200 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://sites.kistcms.org.uk/api/v1/provision/edinburgh-food-hub');
    expect(init.method).toBe('DELETE');
    expect(init.headers).toEqual({
      Authorization: `Bearer ${TEST_PROVISION_SECRET}`,
    });
  });

  it('treats HTTP 404 as notHosted without logging an error', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ error: 'Site not found' }), { status: 404 }),
    );

    const res = await deprovisionKistSiteForSpace({
      env: makeEnv({
        KIST_SITES_URL: 'https://sites.kistcms.org.uk',
        KIST_SITES_PROVISION_SECRET: TEST_PROVISION_SECRET,
      }),
      space: makeSpace(),
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    expect(res).toEqual({ deprovisioned: false, notHosted: true, status: 404 });
    expect(errorSpy).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('is non-fatal when Kist Sites returns HTTP 500 or network rejects', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const env = makeEnv({
      KIST_SITES_URL: 'https://sites.kistcms.org.uk',
      KIST_SITES_PROVISION_SECRET: TEST_PROVISION_SECRET,
    });

    const res500 = await deprovisionKistSiteForSpace({
      env,
      space: makeSpace(),
      fetchImpl: vi
        .fn()
        .mockResolvedValue(new Response('Internal error', { status: 500 })) as unknown as typeof fetch,
    });
    expect(res500).toEqual({ deprovisioned: false, status: 500, error: 'HTTP 500' });

    const resNetwork = await deprovisionKistSiteForSpace({
      env,
      space: makeSpace(),
      fetchImpl: vi
        .fn()
        .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch,
    });
    expect(resNetwork).toEqual({ deprovisioned: false, error: 'ECONNREFUSED' });
    expect(errorSpy).toHaveBeenCalledTimes(2);
    errorSpy.mockRestore();
  });
});

describe('DELETE /api/admin/super/spaces/:spaceId', () => {
  const spaceId = '11111111-1111-4111-8111-111111111111';

  it('rejects requests in single-tenant mode', async () => {
    const app = createApp({
      db: createMockSuperDeleteDb({
        sessionUser: makeUser(),
        spaceList: [makeSpace()],
        assetRows: [],
        insertedAuditLogs: [],
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeEnv({ KIST_MODE: 'single-tenant' }),
      storage: createStubStorage(),
    });

    const res = await app.request(`/api/admin/super/spaces/${spaceId}`, {
      method: 'DELETE',
      headers: { Cookie: 'kist_session=valid-test-token', 'X-Kist-CSRF': '1' },
    });
    expect(res.status).toBe(403);
  });

  it('returns 401 when unauthenticated', async () => {
    const app = createApp({
      db: createMockSuperDeleteDb({
        sessionUser: null,
        spaceList: [makeSpace()],
        assetRows: [],
        insertedAuditLogs: [],
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeEnv(),
      storage: createStubStorage(),
    });

    const res = await app.request(`/api/admin/super/spaces/${spaceId}`, {
      method: 'DELETE',
      headers: { 'X-Kist-CSRF': '1' },
    });
    expect(res.status).toBe(401);
  });

  it('returns 403 for non-super-admin users', async () => {
    const app = createApp({
      db: createMockSuperDeleteDb({
        sessionUser: makeUser({ isSuperAdmin: false }),
        spaceList: [makeSpace()],
        assetRows: [],
        insertedAuditLogs: [],
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeEnv(),
      storage: createStubStorage(),
    });

    const res = await app.request(`/api/admin/super/spaces/${spaceId}`, {
      method: 'DELETE',
      headers: { Cookie: 'kist_session=valid-test-token', 'X-Kist-CSRF': '1' },
    });
    expect(res.status).toBe(403);
    const body = (await res.json()) as { error: { code: string } };
    expect(body.error.code).toBe('FORBIDDEN');
  });

  it('returns 404 SPACE_NOT_FOUND for invalid UUID or unknown space', async () => {
    const app = createApp({
      db: createMockSuperDeleteDb({
        sessionUser: makeUser(),
        spaceList: [],
        assetRows: [],
        insertedAuditLogs: [],
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeEnv(),
      storage: createStubStorage(),
    });

    const invalidRes = await app.request('/api/admin/super/spaces/not-a-uuid', {
      method: 'DELETE',
      headers: { Cookie: 'kist_session=valid-test-token', 'X-Kist-CSRF': '1' },
    });
    expect(invalidRes.status).toBe(404);
    expect(((await invalidRes.json()) as { error: { code: string } }).error.code).toBe(
      'SPACE_NOT_FOUND',
    );

    const missingRes = await app.request(`/api/admin/super/spaces/${spaceId}`, {
      method: 'DELETE',
      headers: { Cookie: 'kist_session=valid-test-token', 'X-Kist-CSRF': '1' },
    });
    expect(missingRes.status).toBe(404);
    expect(((await missingRes.json()) as { error: { code: string } }).error.code).toBe(
      'SPACE_NOT_FOUND',
    );
  });

  it('deletes the space, cleans up media blobs, writes audit log, and deprovisions Kist Site', async () => {
    const space = makeSpace();
    const superUser = makeUser();
    const insertedAuditLogs: Array<Record<string, unknown>> = [];
    const storage = createStubStorage();
    const deprovisionMock = vi.fn().mockResolvedValue({ deprovisioned: true, status: 200 });

    const app = createApp({
      db: createMockSuperDeleteDb({
        sessionUser: superUser,
        spaceList: [space],
        assetRows: [
          { spaceId: space.id, storageKey: `spaces/${space.id}/a.png` },
          { spaceId: space.id, storageKey: `spaces/${space.id}/b.jpg` },
        ],
        insertedAuditLogs,
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeEnv(),
      storage,
      deprovisionKistSite: deprovisionMock,
    });

    const res = await app.request(`/api/admin/super/spaces/${space.id}`, {
      method: 'DELETE',
      headers: { Cookie: 'kist_session=valid-test-token', 'X-Kist-CSRF': '1' },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted: true,
      id: space.id,
      slug: space.slug,
      kistSiteDeprovisioned: true,
    });

    expect(storage.delete).toHaveBeenCalledTimes(2);
    expect(storage.delete).toHaveBeenCalledWith(`spaces/${space.id}/a.png`);
    expect(storage.delete).toHaveBeenCalledWith(`spaces/${space.id}/b.jpg`);

    expect(deprovisionMock).toHaveBeenCalledTimes(1);
    expect(deprovisionMock).toHaveBeenCalledWith(
      expect.objectContaining({
        space: expect.objectContaining({ id: space.id, slug: space.slug }),
      }),
    );

    expect(insertedAuditLogs).toHaveLength(1);
    expect(insertedAuditLogs[0]).toEqual({
      spaceId: null,
      actorUserId: superUser.id,
      action: 'super.space.deleted',
      targetType: 'space',
      targetId: space.id,
      metadata: {
        slug: space.slug,
        name: space.name,
        deletedAssetCount: 2,
      },
    });
  });

  it('still succeeds if storage cleanup or Kist Sites deprovisioning fails', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    const space = makeSpace();
    const storage = createStubStorage();
    storage.delete.mockRejectedValueOnce(new Error('storage offline'));
    const deprovisionMock = vi.fn().mockRejectedValue(new Error('sites timeout'));

    const app = createApp({
      db: createMockSuperDeleteDb({
        sessionUser: makeUser(),
        spaceList: [space],
        assetRows: [{ spaceId: space.id, storageKey: `spaces/${space.id}/a.png` }],
        insertedAuditLogs: [],
      }),
      pool: { query: vi.fn() } as unknown as Pool,
      env: makeEnv(),
      storage,
      deprovisionKistSite: deprovisionMock,
    });

    const res = await app.request(`/api/admin/super/spaces/${space.id}`, {
      method: 'DELETE',
      headers: { Cookie: 'kist_session=valid-test-token', 'X-Kist-CSRF': '1' },
    });

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      deleted: true,
      id: space.id,
      slug: space.slug,
      kistSiteDeprovisioned: false,
    });

    expect(warnSpy).toHaveBeenCalledTimes(1);
    expect(errorSpy).toHaveBeenCalledTimes(1);
    warnSpy.mockRestore();
    errorSpy.mockRestore();
  });
});
