/**
 * Tier 4 — Pillar 2: Production Container (`Dockerfile`) Build, Size & Live Smoke
 *
 * Strictly opaque-box container verification:
 *   1. Build root production `Dockerfile` (`dockerBuildImage`).
 *   2. Inspect built image: log exact MB, warn if > 150 MB, hard assert <= 220 MB,
 *      verify non-root `Config.User` and `/healthz` `Config.Healthcheck`.
 *   3. Boot container on `PORT=8080` against isolated `postgres:16-alpine` bridge network
 *      (`AUTO_MIGRATE=true`): verify `/healthz` (200), `/readyz` (200), `/` Admin Studio SPA HTML,
 *      `/api/unknown-e2e` JSON 404 (never SPA HTML).
 *   4. Verify live Alpine `sharp` WebP transform (`640x480` PNG -> `?fm=webp&w=320`,
 *      `parseWebpInfo()` proves `isWebp && width === 320`).
 *   5. Verify graceful `SIGTERM` (`docker stop -t 10`): `< 10000ms`, exit code `0` or `143`,
 *      strictly NOT `137` (SIGKILL).
 *   6. Unconditional `after()` container + network cleanup.
 */

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { getConfig } from '../helpers/config.mjs';
import { assertStatus, extractId } from '../helpers/http-client.mjs';
import { createValidPngBuffer, parseWebpInfo } from '../helpers/fixtures.mjs';
import {
  runCommand,
  dockerBuildImage,
  dockerInspectImage,
  dockerCreateNetwork,
  dockerStartPostgres,
  dockerStartCairn,
  dockerStopAndInspect,
  dockerCleanup,
} from '../helpers/process-utils.mjs';
import { ensureAuthenticatedAdmin, pollUntil } from '../helpers/bootstrap.mjs';

async function readDockerLogsTail(containerName, lines = 80) {
  const res = await runCommand('docker', ['logs', '--tail', String(lines), containerName], {
    timeoutMs: 10000,
  }).catch(() => ({ stdout: '', stderr: '' }));
  return `${res.stdout || ''}${res.stderr || ''}`.trim();
}

const cfg = getConfig();

describe(
  'Tier 4 — Pillar 2: Production Dockerfile Build, Size & Live PORT=8080 Smoke',
  { skip: cfg.skipDocker ? 'Skipped via CAIRN_SKIP_DOCKER=1' : false },
  () => {
    const runTag = `t4dk${randomBytes(4).toString('hex')}`;
    const imageTag = cfg.dockerImage || 'cairn-cms:e2e-test';
    const netName = `cairn-e2e-net-${runTag}`;
    const pgName = `cairn-e2e-pg-${runTag}`;
    const appName = `cairn-e2e-app-${runTag}`;

    const dockerAdminCreds = {
      email: `docker.admin.${runTag}@cairn-e2e.org.uk`,
      password: `DockerSmokePass2026!${runTag}`,
      name: 'Docker Smoke Admin',
    };

    let containerBaseUrl = '';

    after(async () => {
      await dockerCleanup({
        containers: [appName, pgName],
        networks: [netName],
      });
    });

    test('1. Build production multi-stage Dockerfile cleanly', async () => {
      const buildRes = await dockerBuildImage(imageTag, cfg.repoRoot, { timeoutMs: 600000 });
      assert.equal(
        buildRes.ok,
        true,
        `Production Dockerfile build failed (exit ${buildRes.code}):\n${buildRes.stderr.slice(-1500)}`
      );
    });

    test('2. Inspect image size (warn > 150 MB, hard cap <= 220 MB), non-root User & Healthcheck', async () => {
      const info = await dockerInspectImage(imageTag);

      console.log(
        `[docker-production] Built image ${imageTag}: ${info.sizeMB} MB (${info.sizeBytes} bytes)`
      );
      if (info.sizeMB > 150) {
        console.warn(
          `[docker-production WARNING] Image size ${info.sizeMB} MB exceeds 150 MB soft target (~100-130 MB ideal)`
        );
      }

      assert.ok(info.sizeMB > 0, `Image size must be > 0 MB, got ${info.sizeMB}`);
      assert.ok(
        info.sizeMB <= 220,
        `Production Docker image ${imageTag} is ${info.sizeMB} MB, exceeding hard 220 MB cap`
      );

      // Non-root user check
      const user = String(info.user || '').trim();
      assert.ok(
        user.length > 0 && user !== 'root' && user !== '0' && user !== '0:0',
        `Production container must run as non-root user, got Config.User='${user}'`
      );

      // Healthcheck metadata check
      assert.ok(
        info.healthcheck && Array.isArray(info.healthcheck.Test) && info.healthcheck.Test.length > 0,
        `Production image must define HEALTHCHECK, got ${JSON.stringify(info.healthcheck)}`
      );
      const hcText = info.healthcheck.Test.join(' ');
      assert.match(
        hcText,
        /healthz/i,
        `Docker HEALTHCHECK must target /healthz, got: ${hcText}`
      );
    });

    test('3. Boot live container on PORT=8080 against isolated PG16 and verify /healthz, /readyz, SPA & JSON 404', async () => {
      await dockerCreateNetwork(netName);
      const pg = await dockerStartPostgres({
        name: pgName,
        network: netName,
        readyTimeoutMs: 45000,
      });

      const app = await dockerStartCairn({
        name: appName,
        image: imageTag,
        network: netName,
        containerPort: 8080,
        hostPort: 0,
        env: {
          PORT: '8080',
          HOST: '0.0.0.0',
          NODE_ENV: 'production',
          CAIRN_MODE: 'single-tenant',
          AUTO_MIGRATE: 'true',
          DATABASE_URL: pg.databaseUrl,
          SESSION_SECRET: randomBytes(32).toString('hex'),
          CRON_SECRET: randomBytes(32).toString('hex'),
          ADMIN_EMAIL: dockerAdminCreds.email,
          ADMIN_PASSWORD: dockerAdminCreds.password,
          ADMIN_NAME: dockerAdminCreds.name,
        },
      });
      containerBaseUrl = app.baseUrl;

      // Poll /healthz until container is up (max 30s); fail fast with container logs if it exits early
      let healthResult;
      try {
        healthResult = await pollUntil(
          async () => {
            const stateRes = await runCommand(
              'docker',
              ['inspect', '--format', '{{.State.Running}} {{.State.ExitCode}}', appName],
              { timeoutMs: 5000 }
            );
            if (stateRes.code === 0) {
              const [isRunning, exitCode] = stateRes.stdout.trim().split(/\s+/);
              if (isRunning === 'false') {
                const logs = await readDockerLogsTail(appName, 80);
                return { exitedEarly: true, exitCode, logs };
              }
            }

            const resp = await fetch(`${containerBaseUrl}/healthz`, {
              signal: AbortSignal.timeout(3000),
            });
            if (resp.status !== 200) return null;
            return { exitedEarly: false, body: await resp.json() };
          },
          { timeoutMs: 30000, intervalMs: 350, label: 'container GET /healthz' }
        );
      } catch (err) {
        const logs = await readDockerLogsTail(appName, 80);
        assert.fail(
          `Container ${appName} failed to pass /healthz: ${err?.message || err}\n--- docker logs --tail 80 ${appName} ---\n${logs || '(no logs captured)'}`
        );
      }

      if (healthResult.exitedEarly) {
        assert.fail(
          `Container ${appName} exited early (exitCode=${healthResult.exitCode}) before /healthz became ready.\n--- docker logs --tail 80 ${appName} ---\n${healthResult.logs || '(no logs captured)'}`
        );
      }

      const healthBody = healthResult.body;
      assert.equal(healthBody.status, 'ok', 'Container /healthz must return status: "ok"');
      assert.equal(
        healthBody.mode,
        'single-tenant',
        'Container /healthz must report mode: "single-tenant"'
      );

      // Verify /readyz with live PG16 auto-migrated DB
      const readyResp = await fetch(`${containerBaseUrl}/readyz`, {
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(readyResp.status, 200, 'Container /readyz must return 200');
      const readyJson = await readyResp.json();
      assert.equal(readyJson.status, 'ready', 'Container /readyz must report status: "ready"');
      assert.equal(readyJson.db, 'ok', 'Container /readyz must report db: "ok"');

      // Verify `/` serves Admin Studio SPA HTML
      const spaResp = await fetch(`${containerBaseUrl}/`, {
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(spaResp.status, 200, 'Container GET / must serve Admin Studio SPA');
      const spaCt = (spaResp.headers.get('content-type') || '').toLowerCase();
      assert.ok(spaCt.includes('text/html'), `Expected text/html for /, got '${spaCt}'`);
      const spaHtml = await spaResp.text();
      assert.match(spaHtml, /<html\b/i, 'Admin Studio SPA HTML must contain <html');
      assert.match(
        spaHtml,
        /id=(?:"root"|'root')|<script\s+type=(?:"module"|'module')/i,
        'Admin Studio SPA HTML must contain root mount or module script'
      );

      // Verify unknown `/api/*` returns JSON 404 (never SPA HTML fallback)
      const api404Resp = await fetch(`${containerBaseUrl}/api/unknown-e2e-endpoint`, {
        signal: AbortSignal.timeout(10000),
      });
      assert.equal(api404Resp.status, 404, 'Unknown /api/* path must return 404');
      const api404Ct = (api404Resp.headers.get('content-type') || '').toLowerCase();
      assert.ok(
        api404Ct.includes('application/json'),
        `Unknown /api/* path must return application/json, got '${api404Ct}'`
      );
      const api404Text = await api404Resp.text();
      assert.doesNotMatch(api404Text, /<!doctype html|<html\b/i, 'Unknown /api/* must never return HTML');
    });

    test('4. Live Alpine sharp WebP resize (640x480 PNG -> ?fm=webp&w=320)', async () => {
      assert.ok(containerBaseUrl, 'Container must be running before sharp WebP test');

      const auth = await ensureAuthenticatedAdmin(containerBaseUrl, dockerAdminCreds);
      const spaceSlug = auth.defaultSpace?.slug || cfg.spaceSlug;
      assert.ok(spaceSlug, 'Docker container must auto-bootstrap a default space');

      const pngBuf = createValidPngBuffer(640, 480, [43, 91, 68]);
      const uploadRes = await auth.client.upload(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets`,
        {
          buffer: pngBuf,
          filename: `docker-sharp-${runTag}.png`,
          mimeType: 'image/png',
          fields: {
            title: 'Alpine Sharp WebP Test',
            altText: 'Highland moss test image inside Alpine production container',
          },
        }
      );
      assertStatus(uploadRes, [200, 201], 'Upload 640x480 PNG to production Docker container');
      const assetId = extractId(uploadRes.json);
      assert.ok(assetId, `Uploaded asset missing id: ${uploadRes.rawText}`);

      const webpUrl = `${containerBaseUrl}/api/media/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(assetId)}?fm=webp&w=320`;
      const webpResp = await fetch(webpUrl, { signal: AbortSignal.timeout(15000) });
      assert.equal(webpResp.status, 200, `Live Alpine sharp WebP request failed (${webpUrl})`);
      const ct = (webpResp.headers.get('content-type') || '').toLowerCase();
      assert.ok(ct.includes('image/webp'), `Expected image/webp Content-Type, got '${ct}'`);

      const webpBuf = Buffer.from(await webpResp.arrayBuffer());
      const info = parseWebpInfo(webpBuf);
      assert.equal(info.isWebp, true, 'Alpine sharp output must have valid RIFF....WEBP magic bytes');
      assert.equal(
        info.width,
        320,
        `Expected Alpine sharp resized width === 320, got ${info.width}`
      );
    });

    test('5. Graceful SIGTERM shutdown completes < 10s with exit code 0 or 143 (strictly NOT 137)', async () => {
      const stop = await dockerStopAndInspect(appName, 10);
      assert.ok(
        stop.durationMs < 10000,
        `Graceful SIGTERM shutdown took ${stop.durationMs}ms (expected < 10000ms). Logs:\n${stop.logs}`
      );
      assert.notEqual(
        stop.exitCode,
        137,
        `Container was force-killed with SIGKILL (exit 137) instead of graceful SIGTERM shutdown. Logs:\n${stop.logs}`
      );
      assert.ok(
        stop.exitCode === 0 || stop.exitCode === 143,
        `Expected graceful SIGTERM exit code 0 or 143, got ${stop.exitCode}. Logs:\n${stop.logs}`
      );
    });
  }
);
