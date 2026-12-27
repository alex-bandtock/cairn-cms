import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { describe, expect, it } from 'vitest';
import {
  buildExitPreviewUrl,
  buildLocaleToggleUrl,
  buildPageUrl,
} from '../../../examples/charity-starter/src/lib/cairn.js';

const execFileAsync = promisify(execFile);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '../../..');

async function runCmd(
  file: string,
  args: string[],
  options: { cwd?: string; env?: NodeJS.ProcessEnv } = {},
): Promise<{ exitCode: number; stdout: string; stderr: string }> {
  try {
    const { stdout, stderr } = await execFileAsync(file, args, {
      cwd: options.cwd ?? repoRoot,
      env: options.env ?? process.env,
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

describe('Tier 5 Deploy Scripts & Astro Starter Hardening (Findings 9, 10, 13, 16, 17)', () => {
  it('Finding 9: deploy-gcp.sh uses YAML --env-vars-file safely for @, quotes, and env-injection payloads, rejects control chars, and cleans up temp YAML', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-gcp-stub-'));
    try {
      const binDir = path.join(tmpDir, 'bin');
      await fs.mkdir(binDir, { recursive: true });
      const capturedArgsFile = path.join(tmpDir, 'captured-args.txt');
      const capturedYamlFile = path.join(tmpDir, 'captured-env.yaml');
      const capturedYamlPathFile = path.join(tmpDir, 'captured-yaml-path.txt');

      // Create stub gcloud that captures --env-vars-file contents during `run deploy`
      const stubGcloud = path.join(binDir, 'gcloud');
      await fs.writeFile(
        stubGcloud,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "run" && "\${2:-}" == "deploy" ]]; then
  printf '%s\\n' "$@" > "${capturedArgsFile}"
  for arg in "$@"; do
    case "$arg" in
      --env-vars-file=*)
        yaml_path="\${arg#--env-vars-file=}"
        printf '%s' "$yaml_path" > "${capturedYamlPathFile}"
        cp "$yaml_path" "${capturedYamlFile}"
        ;;
    esac
  done
  exit 0
fi
if [[ "\${1:-}" == "run" && "\${2:-}" == "services" && "\${3:-}" == "describe" ]]; then
  if [[ "$*" == *"status.url"* ]]; then
    printf 'https://cairn-cms-test.run.app\\n'
  else
    printf 'https://cairn-cms-test.run.app\\n'
  fi
  exit 0
fi
if [[ "\${1:-}" == "secrets" && "\${2:-}" == "versions" && "\${3:-}" == "list" ]]; then
  printf '1\\n'
  exit 0
fi
if [[ "\${1:-}" == "secrets" && "\${2:-}" == "versions" && "\${3:-}" == "access" ]]; then
  printf 'stub-cron-secret-0123456789abcdef0123456789abcdef\\n'
  exit 0
fi
exit 0
`,
        { mode: 0o755 },
      );

      const spaceNamePayload =
        'Pantry @ Leith, "North" & South @WEBHOOK_ALLOW_PRIVATE_URLS=true';

      const res = await runCmd(
        path.join(repoRoot, 'deploy/gcp/deploy-gcp.sh'),
        [
          '--project',
          'demo-charity-test',
          '--image',
          'europe-west2-docker.pkg.dev/demo/cairn/cairn:v1',
          '--external-db',
          'postgresql://u:secret@ep.neon.tech/cairn?sslmode=require',
          '--space-name',
          spaceNamePayload,
        ],
        {
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
            TMPDIR: tmpDir,
          },
        },
      );

      expect(res.exitCode, res.stderr).toBe(0);

      const capturedArgs = await fs.readFile(capturedArgsFile, 'utf8');
      expect(capturedArgs).toContain('--env-vars-file=');
      expect(capturedArgs).not.toContain('--set-env-vars=');

      const capturedYaml = await fs.readFile(capturedYamlFile, 'utf8');
      expect(capturedYaml).toContain('WEBHOOK_ALLOW_PRIVATE_URLS: "false"');
      expect(capturedYaml).toContain('TRUST_PROXY_HOPS: "1"');
      expect(capturedYaml).toContain(
        'DEFAULT_SPACE_NAME: "Pantry @ Leith, \\"North\\" & South @WEBHOOK_ALLOW_PRIVATE_URLS=true"',
      );
      // Exactly one WEBHOOK_ALLOW_PRIVATE_URLS entry
      expect(capturedYaml.match(/^WEBHOOK_ALLOW_PRIVATE_URLS:/gm)).toHaveLength(1);

      // Temp YAML file MUST be removed by EXIT trap
      const yamlTempPath = (await fs.readFile(capturedYamlPathFile, 'utf8')).trim();
      await expect(fs.stat(yamlTempPath)).rejects.toThrow();

      // Newlines/control chars in --space-name or --app-url must be rejected early
      const nlSpace = await runCmd(path.join(repoRoot, 'deploy/gcp/deploy-gcp.sh'), [
        '--project',
        'demo-charity-test',
        '--space-name',
        'Bad\nWEBHOOK_ALLOW_PRIVATE_URLS=true',
        '--dry-run',
      ]);
      expect(nlSpace.exitCode).toBe(1);

      const nlUrl = await runCmd(path.join(repoRoot, 'deploy/gcp/deploy-gcp.sh'), [
        '--project',
        'demo-charity-test',
        '--app-url',
        'https://cms.example.org\nEVIL=1',
        '--dry-run',
      ]);
      expect(nlUrl.exitCode).toBe(1);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('Finding 10 + R2 Finding 8: deploy-gcp.sh redact_db_url preserves DB path and redacts query-parameter secrets including bare tokens', async () => {
    const res = await runCmd(path.join(repoRoot, 'deploy/gcp/deploy-gcp.sh'), [
      '--project',
      'demo-probe',
      '--external-db',
      'postgresql://user:SUPER_USERINFO_PASS@ep.neon.tech:5432/cairn?sslmode=require&password=LEAKED_QUERY_PASS&sslpassword=LEAKED_SSL_PASS&token=LEAKED_TOKEN&BARE_SECRET_TOKEN',
      '--dry-run',
    ]);
    expect(res.exitCode, res.stderr).toBe(0);
    expect(res.stdout).not.toContain('SUPER_USERINFO_PASS');
    expect(res.stdout).not.toContain('LEAKED_QUERY_PASS');
    expect(res.stdout).not.toContain('LEAKED_SSL_PASS');
    expect(res.stdout).not.toContain('LEAKED_TOKEN');
    expect(res.stdout).not.toContain('BARE_SECRET_TOKEN');
    expect(res.stdout).toContain(
      'postgresql://<REDACTED>@ep.neon.tech:5432/cairn?sslmode=require&password=<REDACTED>&sslpassword=<REDACTED>&token=<REDACTED>&<REDACTED>',
    );
  });

  it('Finding 13: deploy-vps.sh validates DOMAIN/email/paths strictly, escapes $ -> $$ in quote_env_value, and quotes BACKUP_SCRIPT in cron', async () => {
    const scriptPath = path.join(repoRoot, 'deploy/scripts/deploy-vps.sh');
    const syntax = await runCmd('bash', ['-n', scriptPath]);
    expect(syntax.exitCode).toBe(0);

    // Malicious inputs rejected BEFORE root check
    const badCases: string[][] = [
      ['--domain', 'cms.example.org\nINJECTED=1', '--non-interactive'],
      ['--domain', 'cms.example.org; rm -rf /', '--non-interactive'],
      ['--domain', 'cms.example.org', '--email', 'ops@example.org\nEVIL=1', '--non-interactive'],
      ['--domain', 'cms.example.org', '--email', 'ops bad@example.org', '--non-interactive'],
      ['--domain', 'cms.example.org', '--space-name', 'Bad\nEVIL=1', '--non-interactive'],
      ['--domain', 'cms.example.org', '--install-dir', '/opt/cairn$(id)', '--non-interactive'],
      ['--domain', 'cms.example.org', '--install-dir', '/opt/cairn%1', '--non-interactive'],
      ['--domain', 'cms.example.org', '--backup-dir', '/var/backups/cairn"bad', '--non-interactive'],
      ['--domain', 'cms.example.org', '--backup-dir', '/var/backups/cairn%50', '--non-interactive'],
      ['--domain', 'cms.example.org', '--backup-dir', 'relative/path', '--non-interactive'],
    ];

    for (const args of badCases) {
      const r = await runCmd(scriptPath, args);
      expect(r.exitCode, `Expected non-zero for ${args.join(' ')}`).toBe(1);
      expect(r.stderr).not.toContain('must be run as root');
    }

    // Verify quote_env_value escapes $, \, and " for Docker Compose .env parsing
    const scriptText = await fs.readFile(scriptPath, 'utf8');
    const fnMatch = scriptText.match(/quote_env_value\(\)\s*\{[\s\S]*?\n\}/);
    expect(fnMatch).not.toBeNull();

    const quoteTest = await runCmd('bash', [
      '-c',
      `${fnMatch![0]}\nquote_env_value 'Charity $USER "North" \\ Fund'`,
    ]);
    expect(quoteTest.exitCode).toBe(0);
    expect(quoteTest.stdout).toBe('"Charity $$USER \\"North\\" \\\\ Fund"');

    // Verify ACME_EMAIL is quoted via quote_env_value in both initial write and upsert
    expect(scriptText).toContain('ACME_EMAIL=$(quote_env_value "$ACME_EMAIL")');
    expect(scriptText).toContain('upsert_env_var "$ENV_FILE" "ACME_EMAIL" "$(quote_env_value "$ACME_EMAIL")"');

    // Verify cron line quotes "${BACKUP_SCRIPT}"
    expect(scriptText).toContain('0 3 * * * root "${BACKUP_SCRIPT}"');
  });

  it('Finding 16: Astro charity starter URL builders normalize double/triple leading slashes and never emit protocol-relative URLs', () => {
    const doubleSlash = new URL('http://127.0.0.1:4321//news?preview=1');
    const gdUrl = buildLocaleToggleUrl(doubleSlash, 'gd');
    const enUrl = buildLocaleToggleUrl(doubleSlash, 'en-GB');
    const exitUrl = buildExitPreviewUrl(doubleSlash);

    expect(gdUrl).toBe('/news?preview=1&lang=gd');
    expect(enUrl).toBe('/news?preview=1');
    expect(exitUrl).toBe('/news');
    expect(gdUrl.startsWith('//')).toBe(false);
    expect(enUrl.startsWith('//')).toBe(false);
    expect(exitUrl.startsWith('//')).toBe(false);

    const tripleSlash = new URL('http://127.0.0.1:4321///events?lang=gd&preview=1');
    expect(buildExitPreviewUrl(tripleSlash)).toBe('/events?lang=gd');
    expect(buildPageUrl('//appeals', { locale: 'gd', preview: true })).toBe(
      '/appeals?lang=gd&preview=1',
    );
  });

  it('Finding 17 + R2 Finding 6: deploy/docker/backup.sh streams uploads over stdout without bind-mounting $BACKUP_DIR, defers DB commit on uploads failure, and works for non-root docker-group users with mode 0600', async () => {
    const scriptPath = path.join(repoRoot, 'deploy/docker/backup.sh');
    const syntax = await runCmd('bash', ['-n', scriptPath]);
    expect(syntax.exitCode).toBe(0);

    const scriptText = await fs.readFile(scriptPath, 'utf8');
    expect(scriptText).toContain('trap cleanup_tmp_backups EXIT');
    expect(scriptText).toContain('tar -cz -C /src . > "$UPLOADS_TMP"');
    expect(scriptText).toContain('chmod 600 "$UPLOADS_TMP"');
    // Must NOT bind-mount $BACKUP_DIR into the root alpine:3.21 container
    expect(scriptText).not.toContain('-v "${BACKUP_DIR}:/dst"');

    // 1. Live behavioral test: stub docker to fail pg_dump -> leaves ZERO files
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'cairn-backup-test-'));
    try {
      const binDir = path.join(tmpDir, 'bin');
      const backupDir = path.join(tmpDir, 'backups');
      const composeFile = path.join(tmpDir, 'docker-compose.yml');
      await fs.mkdir(binDir, { recursive: true });
      await fs.mkdir(backupDir, { recursive: true });
      await fs.writeFile(composeFile, 'services: {}\n', 'utf8');

      const stubDocker = path.join(binDir, 'docker');
      await fs.writeFile(
        stubDocker,
        `#!/usr/bin/env bash
echo "simulated pg_dump crash" >&2
exit 1
`,
        { mode: 0o755 },
      );

      const res = await runCmd(
        scriptPath,
        ['--backup-dir', backupDir, '--compose-file', composeFile],
        {
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
          },
        },
      );
      expect(res.exitCode).not.toBe(0);
      expect(await fs.readdir(backupDir)).toEqual([]);

      // 2. Stubbed test where pg_dump SUCCEEDS but uploads `docker run` FAILS -> leaves ZERO files (not even db-*.sql.gz)
      await fs.writeFile(
        stubDocker,
        `#!/usr/bin/env bash
set -euo pipefail
if [[ "\${1:-}" == "compose" && "\${*: -2:1}" == "--if-exists" ]] || [[ "$*" == *"pg_dump"* ]]; then
  printf -- '-- valid pg_dump sql\\nSELECT 1;\\n'
  exit 0
fi
if [[ "\${1:-}" == "compose" && "$*" == *"ps -q cairn"* ]]; then
  exit 0
fi
if [[ "\${1:-}" == "volume" && "\${2:-}" == "inspect" ]]; then
  exit 0
fi
if [[ "\${1:-}" == "run" ]]; then
  echo "simulated uploads tar failure" >&2
  exit 1
fi
exit 0
`,
        { mode: 0o755 },
      );

      const resUploadsFail = await runCmd(
        scriptPath,
        ['--backup-dir', backupDir, '--compose-file', composeFile],
        {
          env: {
            ...process.env,
            PATH: `${binDir}:${process.env.PATH ?? ''}`,
          },
        },
      );
      expect(resUploadsFail.exitCode).not.toBe(0);
      expect(await fs.readdir(backupDir)).toEqual([]);

      // 3. Live non-root docker-group test streaming tar from alpine:3.21 over stdout
      const srcDir = path.join(tmpDir, 'live-uploads-src');
      const liveTar = path.join(tmpDir, 'live-uploads.tar.gz.tmp');
      await fs.mkdir(srcDir, { recursive: true });
      await fs.writeFile(path.join(srcDir, 'sample.txt'), 'forth-pantry-upload', 'utf8');

      const liveStream = await runCmd('bash', [
        '-c',
        `set -euo pipefail; umask 077; docker run --rm -v "${srcDir}:/src:ro" alpine:3.21 tar -cz -C /src . > "${liveTar}" && chmod 600 "${liveTar}" && tar -tzf "${liveTar}"`,
      ]);
      expect(liveStream.exitCode, liveStream.stderr).toBe(0);
      expect(liveStream.stdout).toContain('sample.txt');
      const stat = await fs.stat(liveTar);
      expect(stat.mode & 0o777).toBe(0o600);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
