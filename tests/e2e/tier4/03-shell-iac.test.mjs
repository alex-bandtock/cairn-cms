/**
 * Tier 4 — Pillar 3: Shell Scripts, Docker Compose, Caddyfile & GCP Terraform IaC Validation
 *
 * Strictly opaque-box verification:
 *   1. `bash -n`, bash shebang & strict-mode checks on backup.sh, deploy-vps.sh, deploy-gcp.sh.
 *   2. `--help` on deploy-vps.sh and deploy-gcp.sh.
 *   3. `deploy-gcp.sh --dry-run` (default single-tenant / europe-west2 / Cloud SQL PG16 /
 *      GCS / Secret Manager / Cloud Run 512Mi / Cloud Scheduler; `--mode multi-tenant`;
 *      `--external-db` skipping Cloud SQL; invalid `--mode invalid-mode` non-zero exit).
 *   4. `docker compose config --quiet` on deploy/docker/docker-compose.yml & docker-compose.dev.yml
 *      plus deploy/docker/Caddyfile presence & reverse_proxy/security-header verification.
 *   5. `validateTerraformDir(deploy/gcp/terraform)` structural HCL & opportunistic CLI check.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import { resolveRepoPath } from '../helpers/config.mjs';
import {
  runCommand,
  bashSyntaxCheck,
  dockerComposeConfigCheck,
  validateTerraformDir,
} from '../helpers/process-utils.mjs';

describe('Tier 4 — Pillar 3: Shell Scripts, Docker Compose, Caddy & GCP Terraform IaC', () => {
  const shellScripts = [
    'deploy/docker/backup.sh',
    'deploy/scripts/deploy-vps.sh',
    'deploy/gcp/deploy-gcp.sh',
  ];

  test('1. Shell scripts pass `bash -n`, start with bash shebang, and enable strict mode', async () => {
    for (const relPath of shellScripts) {
      const absPath = resolveRepoPath(relPath);
      assert.ok(fs.existsSync(absPath), `Required shell script missing: ${relPath}`);
      const content = fs.readFileSync(absPath, 'utf8');
      assert.ok(content.trim().length > 0, `Shell script must not be empty: ${relPath}`);

      assert.match(
        content.split('\n')[0] || '',
        /^#!\/(?:usr\/bin\/env\s+bash|bin\/bash)\b/,
        `${relPath} must start with a bash shebang`
      );
      assert.match(
        content,
        /^\s*set\s+-[a-zA-Z]*e/m,
        `${relPath} must enable strict mode (e.g. set -euo pipefail)`
      );

      const syntax = await bashSyntaxCheck(absPath);
      assert.equal(
        syntax.ok,
        true,
        `bash -n failed for ${relPath} (exit ${syntax.code}): ${syntax.stderr}`
      );
    }
  });

  test('2. `deploy-vps.sh --help` and `deploy-gcp.sh --help` exit 0 and document flags', async () => {
    const vpsScript = resolveRepoPath('deploy/scripts/deploy-vps.sh');
    const vpsHelp = await runCommand('bash', [vpsScript, '--help'], { timeoutMs: 15000 });
    assert.equal(
      vpsHelp.code,
      0,
      `deploy-vps.sh --help failed (exit ${vpsHelp.code}): ${vpsHelp.stderr}`
    );
    const vpsOut = `${vpsHelp.stdout}\n${vpsHelp.stderr}`;
    assert.match(
      vpsOut,
      /usage|options|--non-interactive/i,
      `deploy-vps.sh --help must document usage/options, got: ${vpsOut.slice(0, 400)}`
    );

    const gcpScript = resolveRepoPath('deploy/gcp/deploy-gcp.sh');
    const gcpHelp = await runCommand('bash', [gcpScript, '--help'], { timeoutMs: 15000 });
    assert.equal(
      gcpHelp.code,
      0,
      `deploy-gcp.sh --help failed (exit ${gcpHelp.code}): ${gcpHelp.stderr}`
    );
    const gcpOut = `${gcpHelp.stdout}\n${gcpHelp.stderr}`;
    assert.match(gcpOut, /europe-west2/i, 'deploy-gcp.sh --help must document europe-west2 default');
    assert.match(gcpOut, /--mode/i, 'deploy-gcp.sh --help must document --mode');
    assert.match(gcpOut, /--external-db/i, 'deploy-gcp.sh --help must document --external-db');
    assert.match(gcpOut, /--dry-run/i, 'deploy-gcp.sh --help must document --dry-run');
  });

  test('3. `deploy-gcp.sh --dry-run` validates single-tenant, multi-tenant, external-db & rejects invalid mode', async () => {
    const gcpScript = resolveRepoPath('deploy/gcp/deploy-gcp.sh');

    // Default single-tenant dry-run
    const defaultRun = await runCommand(
      'bash',
      [gcpScript, '--dry-run', '--project', 'e2e-test-charity'],
      { timeoutMs: 20000 }
    );
    assert.equal(
      defaultRun.code,
      0,
      `deploy-gcp.sh --dry-run default failed (exit ${defaultRun.code}):\n${defaultRun.stdout}\n${defaultRun.stderr}`
    );
    const defOut = `${defaultRun.stdout}\n${defaultRun.stderr}`;
    assert.match(defOut, /single-tenant/i, 'Default GCP dry-run must target single-tenant mode');
    assert.match(defOut, /europe-west2/i, 'Default GCP dry-run must target europe-west2 region');
    assert.match(
      defOut,
      /db-f1-micro|POSTGRES_16/i,
      'Default GCP dry-run must provision Cloud SQL PG16 (db-f1-micro)'
    );
    assert.match(
      defOut,
      /gcloud\s+(?:beta\s+)?sql\s+instances\s+create|sql\s+instances\s+create/i,
      'Default GCP dry-run must explicitly plan Cloud SQL instance creation (gcloud sql instances create)'
    );
    assert.match(defOut, /storage|buckets|gs:\/\//i, 'Default GCP dry-run must configure GCS bucket');
    assert.match(defOut, /secrets/i, 'Default GCP dry-run must configure Secret Manager');
    assert.match(defOut, /512Mi/i, 'Default GCP dry-run must configure Cloud Run 512Mi memory');
    assert.match(
      defOut,
      /\/api\/internal\/cron\/publish-scheduled/i,
      'Default GCP dry-run must configure Cloud Scheduler for /api/internal/cron/publish-scheduled'
    );

    // Multi-tenant dry-run
    const mtRun = await runCommand(
      'bash',
      [gcpScript, '--dry-run', '--project', 'e2e-test-charity', '--mode', 'multi-tenant'],
      { timeoutMs: 20000 }
    );
    assert.equal(
      mtRun.code,
      0,
      `deploy-gcp.sh --dry-run --mode multi-tenant failed (exit ${mtRun.code}):\n${mtRun.stderr}`
    );
    assert.match(
      `${mtRun.stdout}\n${mtRun.stderr}`,
      /multi-tenant/i,
      'Multi-tenant dry-run output must confirm multi-tenant mode'
    );

    // External DB dry-run (must skip Cloud SQL instance creation)
    const extDbUrl = 'postgres://user:pass@ep-cool.eu-west-2.aws.neon.tech/cairn?sslmode=require';
    const extRun = await runCommand(
      'bash',
      [gcpScript, '--dry-run', '--project', 'e2e-test-charity', '--external-db', extDbUrl],
      { timeoutMs: 20000 }
    );
    assert.equal(
      extRun.code,
      0,
      `deploy-gcp.sh --dry-run --external-db failed (exit ${extRun.code}):\n${extRun.stderr}`
    );
    const extOut = `${extRun.stdout}\n${extRun.stderr}`;
    assert.doesNotMatch(
      extOut,
      /gcloud\s+(?:beta\s+)?sql\s+instances\s+create|sql\s+instances\s+create/i,
      'External DB dry-run must NOT schedule Cloud SQL instance creation'
    );

    // Invalid mode MUST fail with non-zero exit code
    const badModeRun = await runCommand(
      'bash',
      [gcpScript, '--dry-run', '--project', 'e2e-test-charity', '--mode', 'invalid-mode'],
      { timeoutMs: 15000 }
    );
    assert.notEqual(
      badModeRun.code,
      0,
      'deploy-gcp.sh must reject --mode invalid-mode with a non-zero exit code'
    );
  });

  test('4. Docker Compose manifests validate cleanly and Caddyfile configures reverse proxy + headers', async () => {
    const prodCompose = resolveRepoPath('deploy/docker/docker-compose.yml');
    const dummyEnv = {
      POSTGRES_PASSWORD: 'e2e_dummy_password_1234',
      SESSION_SECRET: '0123456789abcdef0123456789abcdef',
      CRON_SECRET: 'fedcba9876543210fedcba9876543210',
      DOMAIN: 'cms.charity.org.uk',
      APP_URL: 'https://cms.charity.org.uk',
    };

    const prodCheck = await dockerComposeConfigCheck(prodCompose, dummyEnv);
    assert.equal(
      prodCheck.ok,
      true,
      `docker compose config failed for deploy/docker/docker-compose.yml:\n${prodCheck.stderr}`
    );

    const renderedProd = await runCommand(
      'docker',
      ['compose', '-f', prodCompose, 'config'],
      { env: dummyEnv, timeoutMs: 30000 }
    );
    assert.equal(renderedProd.code, 0, 'Render production docker-compose config');
    assert.match(
      renderedProd.stdout,
      /CAIRN_MODE:\s*(?:"single-tenant"|'single-tenant'|single-tenant)/i,
      'Production docker-compose.yml must default CAIRN_MODE to single-tenant'
    );

    const devCompose = resolveRepoPath('docker-compose.dev.yml');
    const devCheck = await dockerComposeConfigCheck(devCompose);
    assert.equal(
      devCheck.ok,
      true,
      `docker compose config failed for docker-compose.dev.yml:\n${devCheck.stderr}`
    );
    const renderedDev = await runCommand('docker', ['compose', '-f', devCompose, 'config'], {
      timeoutMs: 30000,
    });
    assert.match(
      renderedDev.stdout,
      /postgres:16-alpine/i,
      'docker-compose.dev.yml must configure postgres:16-alpine'
    );

    // Caddyfile presence & configuration check
    const caddyPath = resolveRepoPath('deploy/docker/Caddyfile');
    assert.ok(fs.existsSync(caddyPath), 'deploy/docker/Caddyfile must exist');
    const caddyText = fs.readFileSync(caddyPath, 'utf8');
    assert.ok(caddyText.trim().length > 0, 'deploy/docker/Caddyfile must be non-empty');
    assert.match(caddyText, /reverse_proxy/i, 'Caddyfile must configure reverse_proxy');
    assert.match(
      caddyText,
      /header|Strict-Transport-Security|X-Content-Type-Options|X-Frame-Options/i,
      'Caddyfile must configure security headers'
    );
  });

  test('5. GCP Terraform directory (`deploy/gcp/terraform`) passes structural HCL & resource checks', async () => {
    const tfDir = resolveRepoPath('deploy/gcp/terraform');
    const result = await validateTerraformDir(tfDir);

    assert.deepEqual(
      result.missingFiles,
      [],
      `Missing required Terraform files in ${tfDir}: ${result.missingFiles.join(', ')}`
    );
    assert.deepEqual(
      result.balanceErrors,
      [],
      `HCL syntax/delimiter balance errors: ${result.balanceErrors.join('; ')}`
    );
    assert.deepEqual(
      result.missingChecks,
      [],
      `Missing required GCP Terraform constructs: ${result.missingChecks.join('; ')}`
    );
    assert.equal(result.ok, true, 'validateTerraformDir must report ok === true');

    if (result.terraformCliAvailable) {
      assert.equal(
        result.terraformCliResult?.fmtOk,
        true,
        `terraform fmt -check failed:\n${result.terraformCliResult?.fmtStdout}\n${result.terraformCliResult?.fmtStderr}`
      );
    }
  });
});
