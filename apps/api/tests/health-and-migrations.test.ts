import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseEnv } from '../src/config/env.js';
import { buildPoolConfig } from '../src/db/index.js';
import { runMigrations } from '../src/db/migrate.js';
import { createTestContext, type TestContext } from './helpers/test-context.js';

const EXPECTED_TABLES = [
  'api_keys',
  'api_usage_monthly',
  'assets',
  'audit_logs',
  'content_types',
  'entries',
  'entry_revisions',
  'magic_links',
  'oauth_accounts',
  'oauth_states',
  'sessions',
  'space_invites',
  'space_members',
  'space_requests',
  'spaces',
  'users',
  'webhook_deliveries',
  'webhooks',
];

describe('BE-01 & BE-02: Health, Env, Migrations & SPA Static Serving', () => {
  let ctx: TestContext | null = null;
  let spaDir: string | null = null;

  afterEach(async () => {
    if (ctx) {
      await ctx.dispose();
      ctx = null;
    }
    if (spaDir) {
      await fs.rm(spaDir, { recursive: true, force: true });
      spaDir = null;
    }
  });

  it('parses boolean env strings safely (false stays false) and parses Cloud SQL Unix socket URLs', () => {
    const env = parseEnv({
      NODE_ENV: 'test',
      AUTO_MIGRATE: 'false',
      INTERNAL_SCHEDULER_ENABLED: 'false',
      S3_FORCE_PATH_STYLE: 'false',
      WEBHOOK_ALLOW_PRIVATE_URLS: 'false',
    });

    expect(env.AUTO_MIGRATE).toBe(false);
    expect(env.INTERNAL_SCHEDULER_ENABLED).toBe(false);
    expect(env.S3_FORCE_PATH_STYLE).toBe(false);
    expect(env.WEBHOOK_ALLOW_PRIVATE_URLS).toBe(false);

    const socketCfg = buildPoolConfig(
      'postgresql://cairn:s3cr%23t@localhost/cairn?host=/cloudsql/my-proj:europe-west2:cairn-pg',
    );
    expect(socketCfg.host).toBe('/cloudsql/my-proj:europe-west2:cairn-pg');
    expect(socketCfg.user).toBe('cairn');
    expect(socketCfg.password).toBe('s3cr#t');
    expect(socketCfg.database).toBe('cairn');

    // Canonical libpq / Google Cloud SQL empty-host Unix socket URI
    const emptyHostSocketCfg = buildPoolConfig(
      'postgresql://cairn:s3cr%23t@/cairn?host=/cloudsql/my-proj:europe-west2:cairn-pg',
    );
    expect(emptyHostSocketCfg.host).toBe('/cloudsql/my-proj:europe-west2:cairn-pg');
    expect(emptyHostSocketCfg.user).toBe('cairn');
    expect(emptyHostSocketCfg.password).toBe('s3cr#t');
    expect(emptyHostSocketCfg.database).toBe('cairn');

    // Encoded database name over empty-host Unix socket URI
    const encodedDbSocketCfg = buildPoolConfig(
      'postgresql://cairn:s3cr%23t@/cairn%20db?host=/cloudsql/my-proj:europe-west2:cairn-pg',
    );
    expect(encodedDbSocketCfg.host).toBe('/cloudsql/my-proj:europe-west2:cairn-pg');
    expect(encodedDbSocketCfg.database).toBe('cairn db');

    // Empty-host Cloud SQL Unix socket URI with explicit port (with credentials)
    const emptyHostWithPortCfg = buildPoolConfig(
      'postgresql://cairn:pass@:5433/cairn?host=/cloudsql/proj:europe-west2:inst',
    );
    expect(emptyHostWithPortCfg.host).toBe('/cloudsql/proj:europe-west2:inst');
    expect(emptyHostWithPortCfg.port).toBe(5433);
    expect(emptyHostWithPortCfg.user).toBe('cairn');
    expect(emptyHostWithPortCfg.password).toBe('pass');
    expect(emptyHostWithPortCfg.database).toBe('cairn');

    // Empty-host Cloud SQL Unix socket URI with explicit port (without credentials)
    const noUserWithPortCfg = buildPoolConfig(
      'postgresql://:5433/cairn?host=/cloudsql/proj:europe-west2:inst',
    );
    expect(noUserWithPortCfg.host).toBe('/cloudsql/proj:europe-west2:inst');
    expect(noUserWithPortCfg.port).toBe(5433);
    expect(noUserWithPortCfg.user).toBe('');
    expect(noUserWithPortCfg.password).toBe('');
    expect(noUserWithPortCfg.database).toBe('cairn');
  });

  it('has all 18 PostgreSQL 16 tables and supports idempotent advisory-lock migrations', async () => {
    ctx = await createTestContext();

    // Re-running migrations must be safe and idempotent
    await expect(runMigrations(ctx.pool)).resolves.toBeUndefined();

    const result = await ctx.pool.query<{ table_name: string }>(
      `SELECT table_name
       FROM information_schema.tables
       WHERE table_schema = 'public' AND table_type = 'BASE TABLE'
       ORDER BY table_name ASC`,
    );

    const tableNames = result.rows.map((r) => r.table_name);
    for (const expected of EXPECTED_TABLES) {
      expect(tableNames, `Missing table ${expected}`).toContain(expected);
    }
  });

  it('serves /healthz without DB hit and /readyz reflecting DB health (200 vs 503)', async () => {
    let dbHealthy = true;
    ctx = await createTestContext({
      checkDbHealth: async () => dbHealthy,
    });

    const health = await ctx.client.json('/healthz');
    expect(health.status).toBe(200);
    expect(health.data).toMatchObject({
      status: 'ok',
      mode: 'single-tenant',
    });

    const readyOk = await ctx.client.json('/readyz');
    expect(readyOk.status).toBe(200);
    expect(readyOk.data).toEqual({ status: 'ready', db: 'ok' });

    dbHealthy = false;
    // /healthz MUST still return 200 even if DB is unhealthy
    const healthStillOk = await ctx.client.json('/healthz');
    expect(healthStillOk.status).toBe(200);

    const readyFail = await ctx.client.json('/readyz');
    expect(readyFail.status).toBe(503);
    expect(readyFail.data).toEqual({ status: 'not_ready', db: 'error' });
  });

  it('serves built SPA from ADMIN_DIST_DIR, blocks symlink escapes, and returns JSON 404 for unknown /api/*', async () => {
    spaDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-spa-test-'));
    const outsideDir = await fs.mkdtemp(
      path.join(os.tmpdir(), 'cairn-spa-outside-'),
    );
    try {
      await fs.mkdir(path.join(spaDir, 'assets'), { recursive: true });
      await fs.writeFile(
        path.join(spaDir, 'index.html'),
        '<!doctype html><html><body>Cairn Studio</body></html>',
      );
      await fs.writeFile(
        path.join(spaDir, 'assets', 'app.js'),
        'console.log("cairn");',
      );
      const outsideSecret = path.join(outsideDir, 'secret.txt');
      await fs.writeFile(outsideSecret, 'TOP_SECRET_OUTSIDE_DATA');
      await fs.symlink(outsideSecret, path.join(spaDir, 'sym-leak.txt'));

      ctx = await createTestContext({
        envOverrides: { ADMIN_DIST_DIR: spaDir },
      });

      // SPA client-side route serves index.html
      const spaRes = await ctx.client.request('/spaces/forth/entries');
      expect(spaRes.status).toBe(200);
      expect(spaRes.headers.get('content-type')).toContain('text/html');
      expect(await spaRes.text()).toContain('Cairn Studio');

      // Static asset serves with immutable cache control
      const assetRes = await ctx.client.request('/assets/app.js');
      expect(assetRes.status).toBe(200);
      expect(assetRes.headers.get('content-type')).toContain('text/javascript');
      expect(assetRes.headers.get('cache-control')).toContain('immutable');

      // Symlink pointing outside ADMIN_DIST_DIR must NOT leak outside content
      const symRes = await ctx.client.request('/sym-leak.txt');
      const symText = await symRes.text();
      expect(symText).not.toContain('TOP_SECRET_OUTSIDE_DATA');
      expect(symText).toContain('Cairn Studio');

      // Unknown /api/* route MUST return JSON 404 (never SPA HTML)
      const api404 = await ctx.client.json('/api/does-not-exist');
      expect(api404.status).toBe(404);
      expect(api404.data.error.code).toBe('NOT_FOUND');
    } finally {
      await fs.rm(outsideDir, { recursive: true, force: true });
    }
  });

  it('rejects >1 MiB JSON bodies on /api/* with 413 PAYLOAD_TOO_LARGE (Content-Length & chunked) while keeping /healthz and normal payloads working', async () => {
    ctx = await createTestContext();

    const oversizedPayload = JSON.stringify({
      email: 'a@b.co',
      password: 'x'.repeat(1_200_000),
    });

    // 1. Explicit Content-Length > 1 MiB -> 413 PAYLOAD_TOO_LARGE
    const clRes = await ctx.app.request('http://localhost:3000/api/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'content-length': String(Buffer.byteLength(oversizedPayload, 'utf8')),
      },
      body: oversizedPayload,
    });
    expect(clRes.status).toBe(413);
    const clJson = (await clRes.json()) as {
      error: { code: string; message: string };
    };
    expect(clJson.error.code).toBe('PAYLOAD_TOO_LARGE');

    // 2. Chunked / streamed body without Content-Length (> 1 MiB) -> 413 PAYLOAD_TOO_LARGE
    const chunkBytes = new TextEncoder().encode(oversizedPayload);
    const chunkSize = 64 * 1024;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let offset = 0; offset < chunkBytes.length; offset += chunkSize) {
          controller.enqueue(chunkBytes.subarray(offset, offset + chunkSize));
        }
        controller.close();
      },
    });
    const reqInit: RequestInit & { duplex: 'half' } = {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'transfer-encoding': 'chunked',
      },
      body: stream,
      duplex: 'half',
    };
    const chunkedRes = await ctx.app.request(
      'http://localhost:3000/api/auth/login',
      reqInit,
    );
    expect(chunkedRes.status).toBe(413);
    const chunkedJson = (await chunkedRes.json()) as {
      error: { code: string; message: string };
    };
    expect(chunkedJson.error.code).toBe('PAYLOAD_TOO_LARGE');

    // 3. Oversized Content-Length on GET /api/* (where Fetch Request.body is null) -> 413 PAYLOAD_TOO_LARGE
    const getOversizedRes = await ctx.app.request(
      'http://localhost:3000/api/auth/status',
      {
        method: 'GET',
        headers: {
          'content-length': String(1_048_577),
        },
      },
    );
    expect(getOversizedRes.status).toBe(413);
    expect(getOversizedRes.headers.get('connection')).toBe('close');
    const getOversizedJson = (await getOversizedRes.json()) as {
      error: { code: string; message: string };
    };
    expect(getOversizedJson.error.code).toBe('PAYLOAD_TOO_LARGE');

    // 4. /healthz remains 200 ok
    const health = await ctx.client.json('/healthz');
    expect(health.status).toBe(200);
    expect(health.data.status).toBe('ok');

    // 5. Normal JSON payload under 1 MiB still reaches route handler normally
    const normalRes = await ctx.client.json('/api/auth/login', {
      method: 'POST',
      json: { email: 'nonexistent@example.org', password: 'WrongPassword123!' },
    });
    expect(normalRes.status).toBe(401);
    expect(normalRes.data.error.code).toBe('INVALID_CREDENTIALS');
  });
});

