/**
 * Centralized environment configuration & repo path utilities for Cairn CMS E2E tests.
 *
 * Strictly opaque-box: reads only standard environment variables and filesystem paths
 * outside `apps/` / `packages/` source internals.
 */

import path from 'node:path';
import { randomBytes } from 'node:crypto';

const DEFAULT_REPO_ROOT = path.resolve(import.meta.dirname, '../../..');
const DEFAULT_RUN_ID = `e2e-${Date.now().toString(36)}-${randomBytes(3).toString('hex')}`;

/**
 * Normalize an HTTP(S) base URL by trimming whitespace and removing trailing slashes.
 * @param {string | undefined | null} url
 * @returns {string}
 */
export function normalizeBaseUrl(url) {
  if (!url || typeof url !== 'string') return '';
  return url.trim().replace(/\/+$/, '');
}

/**
 * Parse a boolean environment variable.
 * @param {string | undefined} raw
 * @param {boolean} fallback
 * @returns {boolean}
 */
function parseBool(raw, fallback = false) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const v = String(raw).trim().toLowerCase();
  if (v === '1' || v === 'true' || v === 'yes' || v === 'on') return true;
  if (v === '0' || v === 'false' || v === 'no' || v === 'off') return false;
  return fallback;
}

/**
 * Parse an integer environment variable with bounds.
 * @param {string | undefined} raw
 * @param {number} fallback
 * @param {number} min
 * @returns {number}
 */
function parseIntEnv(raw, fallback, min = 0) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  const n = Number.parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(n) || n < min) return fallback;
  return n;
}

/**
 * Return the current frozen E2E configuration derived from `process.env`.
 * Supports all documented env vars and aliases from TEST_INFRA.md.
 */
export function getConfig() {
  const env = process.env;
  const repoRoot = path.resolve(env.CAIRN_REPO_ROOT || DEFAULT_REPO_ROOT);

  return Object.freeze({
    baseUrl: normalizeBaseUrl(env.CAIRN_BASE_URL || 'http://127.0.0.1:3000'),
    multiTenantUrl: normalizeBaseUrl(env.CAIRN_MULTI_TENANT_URL || ''),
    webhookTestUrl: normalizeBaseUrl(
      env.CAIRN_WEBHOOK_TEST_URL || env.CAIRN_WEBHOOK_BASE_URL || ''
    ),
    cronSecret: (env.CAIRN_CRON_SECRET || '').trim(),
    serverLogPath: (env.CAIRN_SERVER_LOG_PATH || env.CAIRN_API_LOG_FILE || '').trim(),
    adminEmail: (env.CAIRN_ADMIN_EMAIL || 'admin@forthpantry.org.uk').trim(),
    adminPassword: env.CAIRN_ADMIN_PASSWORD || 'CairnTestPass123!',
    adminName: (env.CAIRN_ADMIN_NAME || 'Forth Pantry Admin').trim(),
    superAdminEmail: (env.CAIRN_SUPER_ADMIN_EMAIL || 'superadmin@cairn.scot').trim(),
    superAdminPassword: env.CAIRN_SUPER_ADMIN_PASSWORD || 'CairnSuperPass123!',
    spaceSlug: (env.CAIRN_SPACE_SLUG || 'forth-community-pantry').trim(),
    astroUrl: normalizeBaseUrl(env.CAIRN_ASTRO_URL || 'http://127.0.0.1:4321'),
    databaseUrl: (env.CAIRN_DATABASE_URL || '').trim(),
    webhookHost: (env.CAIRN_WEBHOOK_HOST || '127.0.0.1').trim(),
    webhookPort: parseIntEnv(env.CAIRN_WEBHOOK_PORT, 0, 0),
    webhookAllowLocal: parseBool(env.CAIRN_WEBHOOK_ALLOW_LOCAL, false),
    repoRoot,
    runId: (env.CAIRN_RUN_ID || DEFAULT_RUN_ID).trim().toLowerCase(),
    httpTimeoutMs: parseIntEnv(env.CAIRN_HTTP_TIMEOUT_MS, 15000, 500),
    dockerImage: (env.CAIRN_DOCKER_IMAGE || 'cairn-cms:e2e-test').trim(),
    chromeExecutable: (
      env.CAIRN_CHROME_EXECUTABLE ||
      env.PLAYWRIGHT_EXECUTABLE_PATH ||
      env.CHROME_EXECUTABLE ||
      ''
    ).trim(),
    expectSpa: parseBool(env.CAIRN_EXPECT_SPA, false),
    skipCleanup: parseBool(env.CAIRN_SKIP_CLEANUP, false),
    skipDocker: parseBool(env.CAIRN_SKIP_DOCKER, false),
    skipAstroBuild: parseBool(env.CAIRN_SKIP_ASTRO_BUILD, false),
    skipPlaywright: parseBool(env.CAIRN_SKIP_PLAYWRIGHT, false),
  });
}

/**
 * Resolve path segments relative to the Cairn CMS repository root.
 * @param {...string} segments
 * @returns {string}
 */
export function resolveRepoPath(...segments) {
  return path.resolve(getConfig().repoRoot, ...segments);
}
