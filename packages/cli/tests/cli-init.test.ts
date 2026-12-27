import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { runCli } from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const cliRoot = path.resolve(__dirname, '..');

function createBufferedIo(cwd: string, stdinLines: string[] = []) {
  const stdin = new PassThrough();
  const stdout = new PassThrough();
  const stderr = new PassThrough();
  let outText = '';
  let errText = '';
  stdout.on('data', (chunk: Buffer) => {
    outText += chunk.toString();
  });
  stderr.on('data', (chunk: Buffer) => {
    errText += chunk.toString();
  });

  if (stdinLines.length > 0) {
    stdin.end(`${stdinLines.join('\n')}\n`);
  } else {
    stdin.end();
  }

  return {
    io: { stdin, stdout, stderr, cwd },
    getStdout: () => outText,
    getStderr: () => errText,
  };
}

describe('cairn init CLI', () => {
  it('has zero runtime dependencies in package.json', async () => {
    const pkg = JSON.parse(await readFile(path.join(cliRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(pkg.dependencies).toBeUndefined();
  });

  it('supports --help, -h, --version, -v, and help subcommands cleanly', async () => {
    const helpBuf = createBufferedIo(cliRoot);
    expect(await runCli(['--help'], helpBuf.io)).toBe(0);
    expect(helpBuf.getStdout()).toContain('typegen');
    expect(helpBuf.getStdout()).toContain('init');

    const verBuf = createBufferedIo(cliRoot);
    expect(await runCli(['--version'], verBuf.io)).toBe(0);
    expect(verBuf.getStdout()).toContain('@cairn-cms/cli v0.1.0');

    const subHelpBuf = createBufferedIo(cliRoot);
    expect(await runCli(['help', 'init'], subHelpBuf.io)).toBe(0);
    expect(subHelpBuf.getStdout()).toContain('cairn init');
  });

  it('scaffolds secret-free cairn.config.json and placeholder .env.example with --yes and is idempotent', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-init-yes-'));
    try {
      const first = createBufferedIo(tmpDir);
      const code1 = await runCli(
        [
          'init',
          '--yes',
          '--url',
          'https://cms.forthpantry.org.uk/',
          '--space',
          'forth-community-pantry',
          '--framework',
          'astro',
        ],
        first.io,
      );
      expect(code1).toBe(0);
      expect(first.getStdout()).toContain('Created cairn.config.json');
      expect(first.getStdout()).toContain('Created .env.example');

      const config = JSON.parse(await readFile(path.join(tmpDir, 'cairn.config.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(config).toEqual({
        url: 'https://cms.forthpantry.org.uk',
        space: 'forth-community-pantry',
        typesOut: './src/cairn.types.ts',
        defaultLocale: 'en-GB',
        framework: 'astro',
      });
      expect(config).not.toHaveProperty('apiKey');
      expect(config).not.toHaveProperty('key');

      const envExample = await readFile(path.join(tmpDir, '.env.example'), 'utf8');
      expect(envExample).toContain('CAIRN_URL=https://cms.forthpantry.org.uk');
      expect(envExample).toContain('CAIRN_DELIVERY_KEY=crn_live_your_delivery_key_here');

      // Customize config and re-run --yes without --force: must preserve existing files
      await writeFile(path.join(tmpDir, 'cairn.config.json'), '{"custom":true}\n', 'utf8');
      const second = createBufferedIo(tmpDir);
      const code2 = await runCli(['init', '--yes'], second.io);
      expect(code2).toBe(0);
      expect(second.getStdout()).toContain('Kept existing cairn.config.json');
      expect(await readFile(path.join(tmpDir, 'cairn.config.json'), 'utf8')).toBe('{"custom":true}\n');
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('NEVER overwrites an existing .env even with --force and --key, and writes new .env with mode 0600 when absent', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-init-env-'));
    try {
      const existingEnvPath = path.join(tmpDir, '.env');
      const originalSecret = 'CAIRN_DELIVERY_KEY=crn_live_existing_do_not_touch\n';
      await writeFile(existingEnvPath, originalSecret, 'utf8');

      const guarded = createBufferedIo(tmpDir);
      const code = await runCli(
        [
          'init',
          '--yes',
          '--force',
          '--key',
          'crn_live_new_key_attempt_0001',
          '--preview-key',
          'crn_prev_new_key_attempt_0001',
        ],
        guarded.io,
      );
      expect(code).toBe(0);
      expect(guarded.getStdout()).toContain('Kept existing .env (never overwritten).');
      expect(await readFile(existingEnvPath, 'utf8')).toBe(originalSecret);

      // Verify .env.example still contains placeholders ONLY (never the real key)
      const envExample = await readFile(path.join(tmpDir, '.env.example'), 'utf8');
      expect(envExample).not.toContain('crn_live_new_key_attempt_0001');

      // Now test absent .env in a fresh directory with --key
      const freshDir = path.join(tmpDir, 'fresh');
      const created = createBufferedIo(tmpDir);
      const codeFresh = await runCli(
        [
          'init',
          '--yes',
          '--dir',
          freshDir,
          '--key',
          'crn_live_fresh_key_123456',
          '--framework',
          'next',
        ],
        created.io,
      );
      expect(codeFresh).toBe(0);
      const newEnvPath = path.join(freshDir, '.env');
      const newEnvContent = await readFile(newEnvPath, 'utf8');
      expect(newEnvContent).toContain('CAIRN_DELIVERY_KEY=crn_live_fresh_key_123456');
      const info = await stat(newEnvPath);
      expect(info.mode & 0o777).toBe(0o600);
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('supports interactive prompts via readline and rejects invalid --framework', async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-init-interactive-'));
    try {
      const interactive = createBufferedIo(tmpDir, [
        'https://pantry.example.org',
        'leith-hub',
        'eleventy',
        './types/cms.ts',
        '',
      ]);
      const code = await runCli(['init'], interactive.io);
      expect(code).toBe(0);
      const config = JSON.parse(await readFile(path.join(tmpDir, 'cairn.config.json'), 'utf8')) as Record<
        string,
        unknown
      >;
      expect(config).toEqual({
        url: 'https://pantry.example.org',
        space: 'leith-hub',
        typesOut: './types/cms.ts',
        defaultLocale: 'en-GB',
        framework: 'eleventy',
      });

      const badFramework = createBufferedIo(tmpDir);
      expect(await runCli(['init', '--yes', '--framework', 'rails'], badFramework.io)).toBe(1);
      expect(badFramework.getStderr()).toContain('Invalid --framework');
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects newline/.env injection and snippet breakout payloads without writing files', async () => {
    const cases: Array<{ name: string; args: string[] }> = [
      {
        name: 'newline in --url',
        args: ['init', '--yes', '--url', 'http://localhost:3000/\nINJECTED_FROM_URL=pwned'],
      },
      {
        name: 'carriage return in --url',
        args: ['init', '--yes', '--url', 'http://localhost:3000/\rINJECTED=1'],
      },
      {
        name: 'newline and quote in --space',
        args: ['init', '--yes', '--space', "my-space'\nINJECTED_FROM_SPACE=pwned"],
      },
      {
        name: 'quote breakout in --space',
        args: ['init', '--yes', '--space', "foo'});evil();//"],
      },
      {
        name: 'newline in --key',
        args: ['init', '--yes', '--key', 'crn_live_123\nNODE_OPTIONS=--require=/tmp/evil.js'],
      },
      {
        name: 'newline in --preview-key',
        args: ['init', '--yes', '--preview-key', 'crn_prev_123\nEVIL=1'],
      },
    ];

    for (const tc of cases) {
      const tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cairn-init-inject-'));
      try {
        const buf = createBufferedIo(tmpDir);
        const code = await runCli([...tc.args, '--dir', tmpDir], buf.io);
        expect(code, `Expected failure for ${tc.name}`).toBe(1);
        expect(buf.getStderr()).toContain('Error:');
        for (const f of ['cairn.config.json', '.env.example', '.env']) {
          await expect(stat(path.join(tmpDir, f))).rejects.toThrow();
        }
      } finally {
        await rm(tmpDir, { recursive: true, force: true });
      }
    }
  });
});
