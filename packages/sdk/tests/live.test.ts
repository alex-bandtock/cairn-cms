import { spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  CairnApiError,
  createCairnClient,
  renderRichTextToHtml,
  type CairnAsset,
  type CairnEntry,
  type RichTextDocument,
} from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');
const apiDistDir = path.join(repoRoot, 'apps/api/dist');

const DELIVERY_KEY = 'crn_live_sdk_live_test_delivery_key_0001';
const PREVIEW_KEY = 'crn_prev_sdk_live_test_preview_key_0001';

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('Failed to obtain ephemeral port')));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

function getBasePgUrl(): URL {
  const raw = process.env.DATABASE_URL ?? 'postgresql://cairn:cairn@127.0.0.1:5432/cairn';
  return new URL(raw);
}

async function runNodeScript(scriptPath: string, env: NodeJS.ProcessEnv): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    const child = spawn(process.execPath, [scriptPath], {
      cwd: repoRoot,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stderr = '';
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code === 0) {
        resolve();
      } else {
        reject(new Error(`Script ${scriptPath} exited with ${code}: ${stderr}`));
      }
    });
  });
}

async function waitForHealthz(baseUrl: string, timeoutMs = 15_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/healthz`);
      if (res.ok) return;
    } catch {
      // Server still starting
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error(`Timed out waiting for ${baseUrl}/healthz`);
}

describe('SDK Live Integration against real seeded M2 API + PG16', () => {
  const dbName = `cairn_test_sdk_${process.pid}_${Date.now()}`;
  let uploadDir = '';
  let apiBaseUrl = '';
  let apiProcess: ChildProcess | null = null;
  let adminPgUrl = '';
  let testDbUrl = '';

  beforeAll(async () => {
    const basePg = getBasePgUrl();
    const adminUrl = new URL(basePg.toString());
    adminUrl.pathname = '/postgres';
    adminPgUrl = adminUrl.toString();

    const dbUrl = new URL(basePg.toString());
    dbUrl.pathname = `/${dbName}`;
    testDbUrl = dbUrl.toString();

    // Load pg from apps/api without adding any runtime dependency to packages/sdk
    const apiRequire = createRequire(path.join(repoRoot, 'apps/api/package.json'));
    const { Client } = apiRequire('pg') as {
      Client: new (config: { connectionString: string }) => {
        connect(): Promise<void>;
        query(sql: string): Promise<unknown>;
        end(): Promise<void>;
      };
    };

    const adminClient = new Client({ connectionString: adminPgUrl });
    await adminClient.connect();
    try {
      await adminClient.query(`CREATE DATABASE "${dbName}"`);
    } finally {
      await adminClient.end();
    }

    uploadDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-sdk-uploads-'));
    const port = await getFreePort();
    apiBaseUrl = `http://127.0.0.1:${port}`;

    const sharedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: testDbUrl,
      APP_URL: apiBaseUrl,
      CAIRN_MODE: 'single-tenant',
      STORAGE_DRIVER: 'local',
      UPLOAD_DIR: uploadDir,
      AUTO_MIGRATE: 'true',
      INTERNAL_SCHEDULER_ENABLED: 'false',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      CRON_SECRET: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      SEED_DELIVERY_KEY: DELIVERY_KEY,
      SEED_PREVIEW_KEY: PREVIEW_KEY,
    };

    // Migrate and seed Forth Community Pantry into the isolated test database
    await runNodeScript(path.join(apiDistDir, 'db/seed.js'), sharedEnv);

    // Boot compiled API server
    apiProcess = spawn(process.execPath, [path.join(apiDistDir, 'index.js')], {
      cwd: repoRoot,
      env: sharedEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    await waitForHealthz(apiBaseUrl);
  });

  afterAll(async () => {
    if (apiProcess && !apiProcess.killed) {
      await new Promise<void>((resolve) => {
        const proc = apiProcess!;
        const timer = setTimeout(() => {
          proc.kill('SIGKILL');
          resolve();
        }, 5_000);
        proc.once('exit', () => {
          clearTimeout(timer);
          resolve();
        });
        proc.kill('SIGTERM');
      });
    }

    if (uploadDir) {
      await rm(uploadDir, { recursive: true, force: true });
    }

    if (adminPgUrl) {
      const apiRequire = createRequire(path.join(repoRoot, 'apps/api/package.json'));
      const { Client } = apiRequire('pg') as {
        Client: new (config: { connectionString: string }) => {
          connect(): Promise<void>;
          query(sql: string): Promise<unknown>;
          end(): Promise<void>;
        };
      };
      const adminClient = new Client({ connectionString: adminPgUrl });
      await adminClient.connect();
      try {
        await adminClient.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`,
        );
        await adminClient.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      } finally {
        await adminClient.end();
      }
    }
  });

  it('fetches content types, singleton org_profile, hydrated news stories, localized Gaelic events, filters, FTS, preview drafts, and live WebP media', async () => {
    const client = createCairnClient({
      baseUrl: apiBaseUrl,
      space: 'forth-community-pantry',
      apiKey: DELIVERY_KEY,
    });

    // 1. All 7 UK Charity Blueprints
    const contentTypes = await client.getContentTypes();
    const apiIds = contentTypes.map((ct) => ct.apiId).sort();
    expect(apiIds).toEqual([
      'event',
      'fundraising_appeal',
      'news_story',
      'org_profile',
      'policy_document',
      'support_service',
      'team_member',
    ]);

    const singleCt = await client.getContentType('org_profile');
    expect(singleCt?.isSingleton).toBe(true);
    expect(await client.getContentType('does_not_exist')).toBeNull();

    // 2. Singleton org_profile with hydrated logo asset
    const org = await client.getSingleton<{
      name: string;
      charityNumber: string;
      logo: CairnAsset;
      about: RichTextDocument;
    }>('org_profile', { include: 1 });
    expect(org).not.toBeNull();
    expect(org!.fields.name).toBe('Forth Community Pantry');
    expect(org!.fields.charityNumber).toBe('SC049812');
    expect(org!.fields.logo.url).toMatch(/^\/api\/media\/forth-community-pantry\//);
    expect(renderRichTextToHtml(org!.fields.about)).toContain('<p>');

    // 3. Depth-2 hydration on news_story (story -> author -> photo)
    const stories = await client.getEntries<{
      title: string;
      slug: string;
      author: CairnEntry<{ fullName: string; photo: CairnAsset }>;
      featuredImage: CairnAsset;
    }>('news_story', { include: 2, order: '-fields.publishDate' });
    expect(stories.total).toBe(2);
    const flagship = stories.items.find(
      (s) => s.fields.slug === '5000-pantry-baskets-shared-in-leith',
    );
    expect(flagship).toBeDefined();
    expect(flagship!.fields.title).toBe('5,000 Pantry Baskets Shared Across Leith');
    expect(flagship!.fields.author.fields.fullName).toBe('Morag MacLeod');
    expect(flagship!.fields.author.fields.photo.url).toMatch(/^\/api\/media\//);

    // 4. Scottish Gaelic localization + Delivery hides draft AGM
    const gdEvents = await client.getEntries<{ title: string; slug: string }>('event', {
      locale: 'gd',
      order: 'fields.startDate',
    });
    expect(gdEvents.total).toBe(2);
    expect(gdEvents.items.some((e) => e.fields.slug === 'spring-agm-2027-draft')).toBe(false);
    expect(gdEvents.items[0]!.fields.title).toContain('Lìte');

    // Draft event returns null (404) in Delivery mode
    expect(await client.getEntryBySlug('event', 'spring-agm-2027-draft')).toBeNull();

    // Delivery key attempting preview=true throws 403 PREVIEW_KEY_REQUIRED
    await expect(client.getEntries('event', { preview: true })).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof CairnApiError && err.status === 403 && err.code === 'PREVIEW_KEY_REQUIRED',
    );

    // 5. Preview client via withPreview() returns draft AGM + v2 preview story headline
    const previewClient = client.withPreview(PREVIEW_KEY);
    const previewEvents = await previewClient.getEntries<{ title: string; slug: string }>('event', {
      order: 'fields.startDate',
    });
    expect(previewEvents.total).toBe(3);
    expect(previewEvents.items.some((e) => e.fields.slug === 'spring-agm-2027-draft')).toBe(true);

    const previewStory = await previewClient.getEntryBySlug<{ title: string }>(
      'news_story',
      '5000-pantry-baskets-shared-in-leith',
    );
    expect(previewStory?.fields.title).toBe(
      'Over 5,500 Pantry Baskets Shared Across Leith (Preview Update)',
    );

    // 6. Filters, sorting, pagination & full-text search
    const filteredEvents = await client.getEntries<{ category: string }>('event', {
      filters: { category: 'community' },
      order: 'fields.startDate',
      limit: 1,
    });
    expect(filteredEvents.items).toHaveLength(1);
    expect(filteredEvents.items[0]!.fields.category).toBe('community');

    const ftsResults = await client.getEntries({ q: 'Gaelic' });
    expect(ftsResults.total).toBeGreaterThanOrEqual(1);

    // 7. Assets + live sharp WebP image transform fetch
    const assets = await client.getAssets({ mimeType: 'image/*' });
    expect(assets.total).toBeGreaterThanOrEqual(10);

    const logoAsset = await client.getAsset(org!.fields.logo.sys.id);
    expect(logoAsset?.sys.mimeType).toBe('image/png');

    const webpUrl = client.getImageUrl(logoAsset!, { width: 320, format: 'webp', quality: 80 });
    const imgRes = await fetch(webpUrl);
    expect(imgRes.status).toBe(200);
    expect(imgRes.headers.get('content-type')).toBe('image/webp');
  });
});
