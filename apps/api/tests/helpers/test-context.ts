import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Pool } from 'pg';
import { createDb, type CairnDb } from '../../src/db/index.js';
import { parseEnv, type Env } from '../../src/config/env.js';
import { createApp } from '../../src/app.js';
import { LocalStorageAdapter } from '../../src/media/storage/local.js';
import type { StorageAdapter } from '../../src/media/storage/types.js';
import type { EmailMessage, EmailTransport } from '../../src/auth/email.js';
import type { GoogleOAuthClient } from '../../src/auth/google-oauth.js';
import { createRateLimiter, type RateLimiter } from '../../src/auth/rate-limit.js';
import {
  createWebhookService,
  type WebhookService,
} from '../../src/webhooks/dispatcher.js';
import type { DnsLookupFn } from '../../src/webhooks/ssrf.js';
import { DEFAULT_TEST_DB_URL } from '../setup/global-setup.js';

export function getTestDatabaseUrl(): string {
  return process.env.TEST_DATABASE_URL ?? DEFAULT_TEST_DB_URL;
}

export async function resetDatabase(pool: Pool): Promise<void> {
  await pool.query(`
    TRUNCATE TABLE
      audit_logs,
      api_usage_monthly,
      webhook_deliveries,
      webhooks,
      api_keys,
      assets,
      entry_revisions,
      entries,
      content_types,
      space_requests,
      space_invites,
      space_members,
      spaces,
      oauth_states,
      oauth_accounts,
      magic_links,
      sessions,
      users
    RESTART IDENTITY CASCADE;
  `);
}

export interface SpyEmailTransport extends EmailTransport {
  sent: EmailMessage[];
  clear(): void;
}

export function createSpyEmailTransport(): SpyEmailTransport {
  const sent: EmailMessage[] = [];
  return {
    driver: 'console',
    sent,
    async send(message) {
      sent.push(message);
    },
    clear() {
      sent.length = 0;
    },
  };
}

export class TestClient {
  private readonly app: ReturnType<typeof createApp>;
  private cookies = new Map<string, string>();
  private readonly baseUrl: string;

  constructor(app: ReturnType<typeof createApp>, baseUrl = 'http://localhost:3000') {
    this.app = app;
    this.baseUrl = baseUrl.replace(/\/+$/, '');
  }

  getCookie(name: string): string | undefined {
    return this.cookies.get(name);
  }

  clearCookies(): void {
    this.cookies.clear();
  }

  private captureCookies(res: Response): void {
    const getSetCookie = (
      res.headers as unknown as { getSetCookie?: () => string[] }
    ).getSetCookie;
    const setCookies = getSetCookie
      ? getSetCookie.call(res.headers)
      : res.headers.get('set-cookie')
        ? [res.headers.get('set-cookie')!]
        : [];

    for (const raw of setCookies) {
      const firstPart = raw.split(';')[0] ?? '';
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx === -1) continue;
      const name = firstPart.slice(0, eqIdx).trim();
      const val = firstPart.slice(eqIdx + 1).trim();
      if (!val || /max-age=0/i.test(raw)) {
        this.cookies.delete(name);
      } else {
        this.cookies.set(name, val);
      }
    }
  }

  private buildCookieHeader(): string | undefined {
    if (this.cookies.size === 0) return undefined;
    return Array.from(this.cookies.entries())
      .map(([k, v]) => `${k}=${v}`)
      .join('; ');
  }

  async request(
    reqPath: string,
    options: {
      method?: string;
      json?: unknown;
      body?: BodyInit;
      headers?: Record<string, string>;
      csrf?: boolean;
      sendCookies?: boolean;
    } = {},
  ): Promise<Response> {
    const method = (options.method ?? 'GET').toUpperCase();
    const headers = new Headers(options.headers);
    const mutating = ['POST', 'PUT', 'PATCH', 'DELETE'].includes(method);

    if (options.sendCookies !== false) {
      const cookieHeader = this.buildCookieHeader();
      if (cookieHeader && !headers.has('cookie')) {
        headers.set('cookie', cookieHeader);
      }
    }

    if (mutating && options.csrf !== false && !headers.has('x-cairn-csrf')) {
      headers.set('x-cairn-csrf', '1');
    }

    let body = options.body;
    if (options.json !== undefined) {
      headers.set('content-type', 'application/json');
      body = JSON.stringify(options.json);
    }

    const url = reqPath.startsWith('http')
      ? reqPath
      : `${this.baseUrl}${reqPath.startsWith('/') ? reqPath : `/${reqPath}`}`;

    const res = await this.app.request(url, {
      method,
      headers,
      ...(body !== undefined ? { body } : {}),
    });

    this.captureCookies(res);
    return res;
  }

  async json<T = any>(
    reqPath: string,
    options?: Parameters<TestClient['request']>[1],
  ): Promise<{ status: number; data: T; res: Response }> {
    const res = await this.request(reqPath, options);
    const data = (await res.json()) as T;
    return { status: res.status, data, res };
  }
}

export interface TestContext {
  db: CairnDb;
  pool: Pool;
  env: Env;
  storage: StorageAdapter;
  email: SpyEmailTransport;
  webhookService: WebhookService;
  app: ReturnType<typeof createApp>;
  client: TestClient;
  uploadDir: string;
  createClient: () => TestClient;
  dispose: () => Promise<void>;
}

export async function createTestContext(options?: {
  envOverrides?: Record<string, string | undefined>;
  storage?: StorageAdapter;
  googleOAuthClient?: GoogleOAuthClient;
  checkDbHealth?: () => Promise<boolean>;
  rateLimiter?: RateLimiter;
  webhookDnsLookup?: DnsLookupFn;
  webhookTimeoutMs?: number;
}): Promise<TestContext> {
  const uploadDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-api-test-'));
  const databaseUrl = getTestDatabaseUrl();

  const env = parseEnv({
    NODE_ENV: 'test',
    DATABASE_URL: databaseUrl,
    APP_URL: 'http://localhost:3000',
    CAIRN_MODE: 'single-tenant',
    STORAGE_DRIVER: 'local',
    UPLOAD_DIR: uploadDir,
    AUTO_MIGRATE: 'false',
    INTERNAL_SCHEDULER_ENABLED: 'false',
    EMAIL_DRIVER: 'console',
    SESSION_SECRET: 'test-session-secret-0123456789abcdef0123456789',
    CRON_SECRET: 'test-cron-secret-0123456789abcdef0123456789ab',
    ...options?.envOverrides,
  });

  const { pool, db, checkHealth, close } = createDb(databaseUrl);
  const storage = options?.storage ?? new LocalStorageAdapter({ rootDir: uploadDir });
  const email = createSpyEmailTransport();
  const rateLimiter = options?.rateLimiter ?? createRateLimiter();
  const webhookService = createWebhookService({
    db,
    env,
    dnsLookup: options?.webhookDnsLookup,
    timeoutMs: options?.webhookTimeoutMs,
  });

  const app = createApp({
    db,
    pool,
    env,
    storage,
    email,
    rateLimiter,
    webhookService,
    googleOAuthClient: options?.googleOAuthClient,
    checkDbHealth: options?.checkDbHealth ?? checkHealth,
  });

  const createClient = () => new TestClient(app, env.APP_URL);

  return {
    db,
    pool,
    env,
    storage,
    email,
    webhookService,
    app,
    client: createClient(),
    uploadDir,
    createClient,
    async dispose() {
      await webhookService.waitForPending();
      await close();
      await fs.rm(uploadDir, { recursive: true, force: true });
    },
  };
}
