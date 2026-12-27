import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import http from 'node:http';
import { createRequire } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliRoot = path.resolve(__dirname, '..');
const repoRoot = path.resolve(cliRoot, '../..');
const cliBin = path.join(cliRoot, 'dist/cli.js');
const sdkDistTypes = path.resolve(cliRoot, '../sdk/dist/index.d.ts');
const tscBin = path.resolve(cliRoot, 'node_modules/.bin/tsc');

async function runBin(
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [cliBin, ...args], {
      cwd: options.cwd ?? cliRoot,
      env: { PATH: process.env.PATH, ...options.env },
    });
    return { exitCode: 0, stdout, stderr };
  } catch (err) {
    const e = err as { code?: number; stdout?: string; stderr?: string };
    return {
      exitCode: typeof e.code === 'number' ? e.code : 1,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
    };
  }
}

function getFreePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const addr = server.address();
      if (!addr || typeof addr === 'string') {
        server.close(() => reject(new Error('No free port')));
        return;
      }
      const { port } = addr;
      server.close(() => resolve(port));
    });
  });
}

describe('cairn typegen CLI (mock server + live M2 API)', () => {
  let mockServer: http.Server;
  let mockUrl = '';
  let lastAuthHeader = '';

  beforeAll(async () => {
    mockServer = http.createServer((req, res) => {
      lastAuthHeader = req.headers.authorization ?? '';
      const url = new URL(req.url ?? '/', 'http://127.0.0.1');

      if (url.pathname === '/api/v1/spaces/unauth/content-types') {
        res.writeHead(401, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Invalid API key' } }));
        return;
      }
      if (url.pathname === '/api/v1/spaces/forbidden/content-types') {
        res.writeHead(403, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Wrong space' } }));
        return;
      }
      if (url.pathname === '/api/v1/spaces/missing/content-types') {
        res.writeHead(404, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'SPACE_NOT_FOUND', message: 'No such space' } }));
        return;
      }
      if (url.pathname === '/api/v1/spaces/quota/content-types') {
        res.writeHead(429, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'QUOTA_EXCEEDED', message: 'Quota reached' } }));
        return;
      }
      if (url.pathname === '/api/v1/spaces/boom/content-types') {
        res.writeHead(500, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Server error' } }));
        return;
      }
      if (url.pathname === '/api/v1/spaces/bad-json/content-types') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end('{not valid json');
        return;
      }
      if (url.pathname === '/api/v1/spaces/bad-shape/content-types') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(JSON.stringify({ wrong: true }));
        return;
      }
      if (url.pathname === '/api/v1/spaces/null-field/content-types') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            items: [{ apiId: 'test', name: 12345, fields: [null] }],
          }),
        );
        return;
      }
      if (url.pathname === '/api/v1/spaces/nonstring-meta/content-types') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            items: [
              {
                apiId: 'odd_meta',
                name: 12345,
                description: { not: 'a string' },
                fields: [
                  {
                    id: 'title',
                    name: 999,
                    helpText: ['not', 'a', 'string'],
                    type: 'short_text',
                    required: true,
                  },
                ],
              },
            ],
          }),
        );
        return;
      }
      if (url.pathname === '/api/v1/spaces/demo-charity/content-types') {
        res.writeHead(200, { 'content-type': 'application/json' });
        res.end(
          JSON.stringify({
            sys: { type: 'Array', space: 'demo-charity' },
            total: 1,
            items: [
              {
                id: 'ct-1',
                apiId: 'news_story',
                name: 'News & Stories',
                description: null,
                icon: null,
                isSingleton: false,
                displayField: 'title',
                blueprintId: 'news_story',
                fields: [
                  { id: 'title', name: 'Headline', type: 'short_text', required: true, localized: true, unique: false },
                  { id: 'body', name: 'Body', type: 'rich_text', required: true, localized: true, unique: false },
                ],
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          }),
        );
        return;
      }

      res.writeHead(404, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found' } }));
    });

    await new Promise<void>((resolve) => {
      mockServer.listen(0, '127.0.0.1', () => {
        const addr = mockServer.address() as net.AddressInfo;
        mockUrl = `http://127.0.0.1:${addr.port}`;
        resolve();
      });
    });
  });

  afterAll(async () => {
    await new Promise<void>((resolve) => mockServer.close(() => resolve()));
  });

  it('builds dist/cli.js with #!/usr/bin/env node on line 1 and executable permissions', async () => {
    const content = await readFile(cliBin, 'utf8');
    expect(content.split('\n')[0]).toBe('#!/usr/bin/env node');
    const info = await stat(cliBin);
    expect(info.mode & 0o111).not.toBe(0);
  });

  it('enforces strict precedence (CLI flags > env vars > cairn.config.json > defaults) and supports --token alias', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-typegen-prec-'));
    try {
      await writeFile(
        path.join(tmpDir, 'cairn.config.json'),
        JSON.stringify({
          url: 'http://127.0.0.1:1',
          space: 'config-space',
          typesOut: './from-config.ts',
        }),
        'utf8',
      );

      // Env overrides config; CLI --token and --out override env
      const res = await runBin(
        ['typegen', '--token', 'crn_live_flag_secret_0001', '--out', './from-flag.ts'],
        {
          cwd: tmpDir,
          env: {
            CAIRN_URL: mockUrl,
            CAIRN_SPACE: 'demo-charity',
            CAIRN_API_KEY: 'crn_live_env_secret_0002',
            CAIRN_TYPES_OUT: './from-env.ts',
          },
        },
      );

      expect(res.exitCode).toBe(0);
      expect(res.stdout).toContain('Generated ./from-flag.ts (1 content types, 2 fields).');
      expect(lastAuthHeader).toBe('Bearer crn_live_flag_secret_0001');

      const generated = await readFile(path.join(tmpDir, 'from-flag.ts'), 'utf8');
      expect(generated).toContain('export interface NewsStoryFields');
      expect(generated).toContain('body: RichTextDocument;');
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns clear non-zero errors on invalid flags, HTTP 401/403/404/429/500, malformed JSON, unreachable host, and never leaks secrets', async () => {
    const secretKey = 'crn_live_super_secret_do_not_echo_9999';
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-typegen-err-'));

    try {
      const unknownCmd = await runBin(['bogus'], { cwd: tmpDir });
      expect(unknownCmd.exitCode).toBe(1);
      expect(unknownCmd.stderr).toContain('Unknown command');

      const unknownFlag = await runBin(['typegen', '--nope'], { cwd: tmpDir });
      expect(unknownFlag.exitCode).toBe(1);

      const conflict = await runBin(
        ['typegen', '--key', secretKey, '--token', 'crn_live_other_key_1234'],
        { cwd: tmpDir },
      );
      expect(conflict.exitCode).toBe(1);
      expect(conflict.stderr).toContain('Conflicting --key and --token');
      expect(conflict.stderr).not.toContain(secretKey);

      const missingArgs = await runBin(['typegen'], { cwd: tmpDir });
      expect(missingArgs.exitCode).toBe(1);
      expect(missingArgs.stderr).toContain('--url');
      expect(missingArgs.stderr).toContain('--space');
      expect(missingArgs.stderr).toContain('--key');

      const missingCfg = await runBin(['typegen', '--config', './does-not-exist.json'], {
        cwd: tmpDir,
      });
      expect(missingCfg.exitCode).toBe(1);
      expect(missingCfg.stderr).toContain('does-not-exist.json');

      for (const [space, expected] of [
        ['unauth', 'HTTP 401'],
        ['forbidden', 'HTTP 403'],
        ['missing', 'HTTP 404'],
        ['quota', 'HTTP 429'],
        ['boom', 'HTTP 500'],
        ['bad-json', 'Malformed JSON'],
        ['bad-shape', 'Invalid content-types response'],
        ['null-field', 'Invalid content-types response'],
      ] as const) {
        const res = await runBin(
          ['typegen', '--url', mockUrl, '--space', space, '--key', secretKey],
          { cwd: tmpDir },
        );
        expect(res.exitCode, `space=${space} should fail`).toBe(1);
        expect(res.stderr).toContain(expected);
        expect(res.stderr).not.toContain('TypeError');
        expect(res.stderr).not.toContain(secretKey);
      }

      const nonStringMetaOut = path.join(tmpDir, 'nonstring-meta.ts');
      const nonStringRes = await runBin(
        [
          'typegen',
          '--url',
          mockUrl,
          '--space',
          'nonstring-meta',
          '--key',
          secretKey,
          '--out',
          nonStringMetaOut,
        ],
        { cwd: tmpDir },
      );
      expect(nonStringRes.exitCode, nonStringRes.stderr).toBe(0);
      const nonStringCode = await readFile(nonStringMetaOut, 'utf8');
      expect(nonStringCode).toContain('export interface OddMetaFields');
      expect(nonStringCode).toContain('title: string;');

      const deadPort = await getFreePort();
      const unreachable = await runBin(
        ['typegen', '--url', `http://127.0.0.1:${deadPort}`, '--space', 'demo', '--key', secretKey],
        { cwd: tmpDir },
      );
      expect(unreachable.exitCode).toBe(1);
      expect(unreachable.stderr).toContain('Failed to reach Cairn API');
      expect(unreachable.stderr).not.toContain(secretKey);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('runs live cairn typegen against real seeded M2 API (Forth Community Pantry) and passes tsc --noEmit --strict', async () => {
    const dbName = `cairn_test_cli_${process.pid}_${Date.now()}`;
    const basePg = new URL(process.env.DATABASE_URL ?? 'postgresql://cairn:cairn@127.0.0.1:5432/cairn');
    const adminUrl = new URL(basePg.toString());
    adminUrl.pathname = '/postgres';
    const testDbUrl = new URL(basePg.toString());
    testDbUrl.pathname = `/${dbName}`;

    const apiRequire = createRequire(path.join(repoRoot, 'apps/api/package.json'));
    const { Client } = apiRequire('pg') as {
      Client: new (config: { connectionString: string }) => {
        connect(): Promise<void>;
        query(sql: string): Promise<unknown>;
        end(): Promise<void>;
      };
    };

    const adminClient = new Client({ connectionString: adminUrl.toString() });
    await adminClient.connect();
    await adminClient.query(`CREATE DATABASE "${dbName}"`);
    await adminClient.end();

    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-cli-live-'));
    const uploadDir = path.join(tmpDir, 'uploads');
    const port = await getFreePort();
    const apiBaseUrl = `http://127.0.0.1:${port}`;
    const deliveryKey = 'crn_live_cli_live_test_delivery_key_001';
    const previewKey = 'crn_prev_cli_live_test_preview_key_001';

    const sharedEnv: NodeJS.ProcessEnv = {
      ...process.env,
      NODE_ENV: 'test',
      HOST: '127.0.0.1',
      PORT: String(port),
      DATABASE_URL: testDbUrl.toString(),
      APP_URL: apiBaseUrl,
      CAIRN_MODE: 'single-tenant',
      STORAGE_DRIVER: 'local',
      UPLOAD_DIR: uploadDir,
      AUTO_MIGRATE: 'true',
      INTERNAL_SCHEDULER_ENABLED: 'false',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      CRON_SECRET: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
      SEED_DELIVERY_KEY: deliveryKey,
      SEED_PREVIEW_KEY: previewKey,
    };

    let apiProc: ChildProcess | null = null;
    try {
      // Seed isolated DB
      await execFileAsync(process.execPath, [path.join(repoRoot, 'apps/api/dist/db/seed.js')], {
        cwd: repoRoot,
        env: sharedEnv,
      });

      // Boot API
      apiProc = spawn(process.execPath, [path.join(repoRoot, 'apps/api/dist/index.js')], {
        cwd: repoRoot,
        env: sharedEnv,
        stdio: ['ignore', 'pipe', 'pipe'],
      });

      const deadline = Date.now() + 15_000;
      while (Date.now() < deadline) {
        try {
          const r = await fetch(`${apiBaseUrl}/healthz`);
          if (r.ok) break;
        } catch {
          // Wait
        }
        await new Promise((r) => setTimeout(r, 150));
      }

      // Run compiled CLI directly against live API
      const outFile = path.join(tmpDir, 'generated/cairn.types.ts');
      const res = await runBin(
        [
          'typegen',
          '--url',
          apiBaseUrl,
          '--space',
          'forth-community-pantry',
          '--key',
          deliveryKey,
          '--out',
          outFile,
        ],
        { cwd: tmpDir },
      );

      expect(res.exitCode, res.stderr).toBe(0);
      expect(res.stdout).toContain('7 content types');

      const generated = await readFile(outFile, 'utf8');
      for (const iface of [
        'EventFields',
        'FundraisingAppealFields',
        'NewsStoryFields',
        'OrgProfileFields',
        'PolicyDocumentFields',
        'SupportServiceFields',
        'TeamMemberFields',
      ]) {
        expect(generated).toContain(`export interface ${iface}`);
      }
      expect(generated).toContain('export type CairnSingletonId = "org_profile";');
      expect(generated).toContain('targetAmountGbp: number;');
      expect(generated).toContain('author?: CairnEntry<TeamMemberFields> | null;');

      // Compile with tsc --noEmit --strict
      const tsconfigPath = path.join(tmpDir, 'tsconfig.json');
      await writeFile(
        tsconfigPath,
        JSON.stringify({
          compilerOptions: {
            target: 'ES2022',
            module: 'ESNext',
            moduleResolution: 'bundler',
            strict: true,
            noUnusedLocals: true,
            noUnusedParameters: true,
            noEmit: true,
            skipLibCheck: true,
            paths: { '@cairn-cms/sdk': [sdkDistTypes] },
          },
          files: [outFile],
        }),
        'utf8',
      );
      await execFileAsync(tscBin, ['-p', tsconfigPath]);
    } finally {
      if (apiProc && !apiProc.killed) {
        await new Promise<void>((resolve) => {
          const p = apiProc!;
          const t = setTimeout(() => {
            p.kill('SIGKILL');
            resolve();
          }, 5_000);
          p.once('exit', () => {
            clearTimeout(t);
            resolve();
          });
          p.kill('SIGTERM');
        });
      }
      await rm(tmpDir, { recursive: true, force: true });

      const cleanupClient = new Client({ connectionString: adminUrl.toString() });
      await cleanupClient.connect();
      try {
        await cleanupClient.query(
          `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '${dbName}' AND pid <> pg_backend_pid()`,
        );
        await cleanupClient.query(`DROP DATABASE IF EXISTS "${dbName}"`);
      } finally {
        await cleanupClient.end();
      }
    }
  });
});
