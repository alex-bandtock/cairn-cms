/**
 * Opaque-box test lifecycle helpers: admin/super-admin authentication bootstrap,
 * ephemeral API key provisioning, LIFO cleanup registry, dev console magic-link log
 * reader, and async polling utility.
 */

import fs from 'node:fs';
import assert from 'node:assert/strict';
import { getConfig } from './config.mjs';
import {
  createAdminClient,
  assertStatus,
  extractId,
  extractApiKeySecret,
} from './http-client.mjs';
import { uniqueSlug } from './fixtures.mjs';

/**
 * Authenticate an Admin client against a Cairn instance using strictly public auth endpoints:
 * `GET /api/auth/status` -> `POST /api/auth/setup` (if `needsSetup`) else `POST /api/auth/login`
 * -> `GET /api/auth/me`.
 *
 * @param {string} [baseUrl]
 * @param {{ email?: string, password?: string, name?: string, spaceSlug?: string }} [creds]
 */
export async function ensureAuthenticatedAdmin(baseUrl, creds = {}) {
  const cfg = getConfig();
  const targetUrl = baseUrl || cfg.baseUrl;
  const email = creds.email || cfg.adminEmail;
  const password = creds.password || cfg.adminPassword;
  const name = creds.name || cfg.adminName;
  const preferredSpaceSlug = creds.spaceSlug || cfg.spaceSlug;

  const client = createAdminClient(targetUrl);

  const statusRes = await client.get('/api/auth/status');
  assertStatus(statusRes, 200, 'GET /api/auth/status');
  const statusBody = statusRes.json || {};
  const mode = statusBody.mode || 'single-tenant';

  if (statusBody.needsSetup === true) {
    const setupRes = await client.post('/api/auth/setup', {
      json: { email, password, name },
    });
    assertStatus(setupRes, [200, 201], 'POST /api/auth/setup');
  } else {
    const loginRes = await client.post('/api/auth/login', {
      json: { email, password },
    });
    assertStatus(loginRes, 200, `POST /api/auth/login (${email})`);
  }

  const meRes = await client.get('/api/auth/me');
  assertStatus(meRes, 200, 'GET /api/auth/me after authentication');

  const user = meRes.json?.user || meRes.json;
  const spaces = Array.isArray(meRes.json?.spaces) ? meRes.json.spaces : [];
  const defaultSpace =
    spaces.find((s) => s.slug === preferredSpaceSlug) || spaces[0] || null;

  assert.ok(user && typeof user.email === 'string', 'Authenticated /api/auth/me must return user');

  return {
    client,
    user,
    spaces,
    defaultSpace,
    mode,
  };
}

/**
 * Authenticate a Super-Admin client against the `CAIRN_MODE=multi-tenant` instance.
 * Asserts the instance reports `mode === 'multi-tenant'` and the user holds super-admin privileges.
 *
 * @param {string} [multiTenantUrl]
 * @param {{ email?: string, password?: string, name?: string }} [creds]
 */
export async function ensureMultiTenantSuperAdmin(multiTenantUrl, creds = {}) {
  const cfg = getConfig();
  const targetUrl = multiTenantUrl || cfg.multiTenantUrl || cfg.baseUrl;
  const email = creds.email || cfg.superAdminEmail;
  const password = creds.password || cfg.superAdminPassword;
  const name = creds.name || 'Cairn Super Admin';

  const client = createAdminClient(targetUrl);

  const statusRes = await client.get('/api/auth/status');
  assertStatus(statusRes, 200, 'GET /api/auth/status (multi-tenant)');
  const statusBody = statusRes.json || {};
  assert.equal(
    statusBody.mode,
    'multi-tenant',
    `Expected multi-tenant instance at ${targetUrl}, got mode='${statusBody.mode}'`
  );

  if (statusBody.needsSetup === true) {
    const setupRes = await client.post('/api/auth/setup', {
      json: { email, password, name },
    });
    assertStatus(setupRes, [200, 201], 'POST /api/auth/setup (super-admin)');
  } else {
    const loginRes = await client.post('/api/auth/login', {
      json: { email, password },
    });
    assertStatus(loginRes, 200, `POST /api/auth/login (super-admin ${email})`);
  }

  const meRes = await client.get('/api/auth/me');
  assertStatus(meRes, 200, 'GET /api/auth/me (super-admin)');
  const user = meRes.json?.user || meRes.json;
  const spaces = Array.isArray(meRes.json?.spaces) ? meRes.json.spaces : [];

  const isSuper = user?.isSuperAdmin === true || user?.role === 'super_admin';
  assert.ok(
    isSuper,
    `Expected super-admin user at ${targetUrl}, got user=${JSON.stringify(user)}`
  );

  return {
    client,
    user,
    spaces,
    mode: statusBody.mode,
  };
}

/**
 * Provision a pair of ephemeral Delivery + Preview API keys for `spaceSlug`,
 * returning both secrets, their IDs, and an idempotent `cleanup()` function.
 *
 * @param {ReturnType<typeof createAdminClient>} adminClient
 * @param {string} spaceSlug
 * @param {string} [prefix='e2e']
 */
export async function createEphemeralApiKeys(adminClient, spaceSlug, prefix = 'e2e') {
  const basePath = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/api-keys`;

  const deliveryRes = await adminClient.post(basePath, {
    json: { name: `${uniqueSlug(`${prefix}-delivery`)}`, type: 'delivery' },
  });
  assertStatus(deliveryRes, [200, 201], 'Create ephemeral delivery API key');
  const deliveryKey = extractApiKeySecret(deliveryRes.json);
  const deliveryKeyId = extractId(deliveryRes.json);
  assert.ok(deliveryKey, `Missing plain delivery key secret in response: ${deliveryRes.rawText}`);
  assert.ok(deliveryKeyId, `Missing delivery key id in response: ${deliveryRes.rawText}`);

  const previewRes = await adminClient.post(basePath, {
    json: { name: `${uniqueSlug(`${prefix}-preview`)}`, type: 'preview' },
  });
  assertStatus(previewRes, [200, 201], 'Create ephemeral preview API key');
  const previewKey = extractApiKeySecret(previewRes.json);
  const previewKeyId = extractId(previewRes.json);
  assert.ok(previewKey, `Missing plain preview key secret in response: ${previewRes.rawText}`);
  assert.ok(previewKeyId, `Missing preview key id in response: ${previewRes.rawText}`);

  async function cleanup() {
    if (getConfig().skipCleanup) return;
    for (const id of [previewKeyId, deliveryKeyId]) {
      try {
        await adminClient.delete(`${basePath}/${encodeURIComponent(id)}`);
      } catch {
        // Ignore teardown failures on already-deleted resources
      }
    }
  }

  return {
    deliveryKey,
    deliveryKeyId,
    previewKey,
    previewKeyId,
    cleanup,
  };
}

/**
 * LIFO cleanup registry for `after()` / `finally` hooks.
 * Respects `CAIRN_SKIP_CLEANUP=true` and isolates teardown errors so primary failures remain visible.
 */
export function createCleanupRegistry() {
  /** @type {Array<{ fn: () => Promise<void> | void, label: string }>} */
  const stack = [];

  return {
    add(fn, label = 'cleanup') {
      if (typeof fn !== 'function') {
        throw new TypeError('cleanupRegistry.add expects a function');
      }
      stack.push({ fn, label });
    },
    async runAll() {
      if (getConfig().skipCleanup) {
        stack.length = 0;
        return;
      }
      while (stack.length > 0) {
        const { fn, label } = stack.pop();
        try {
          await fn();
        } catch (err) {
          console.warn(`[e2e cleanup warning] ${label}: ${err?.message || err}`);
        }
      }
    },
  };
}

/**
 * Return the current byte size of a server log file (0 if missing) to use as `sinceOffset`.
 * @param {string} logPath
 * @returns {number}
 */
export function getLogFileSize(logPath) {
  if (!logPath || !fs.existsSync(logPath)) return 0;
  try {
    return fs.statSync(logPath).size;
  } catch {
    return 0;
  }
}

/**
 * Opaque-box reader for dev console magic-link tokens emitted by `EMAIL_DRIVER=console`.
 * Reads newly appended log bytes from `sinceOffset` and extracts the latest verification token.
 *
 * @param {string} logPath
 * @param {number} [sinceOffset=0]
 * @returns {{ token: string | null, nextOffset: number, matchedLine: string | null }}
 */
export function readMagicLinkTokenFromLogs(logPath, sinceOffset = 0) {
  if (!logPath || !fs.existsSync(logPath)) {
    return { token: null, nextOffset: sinceOffset, matchedLine: null };
  }

  const stats = fs.statSync(logPath);
  const start = Math.max(0, Math.min(sinceOffset, stats.size));
  const length = stats.size - start;
  if (length <= 0) {
    return { token: null, nextOffset: stats.size, matchedLine: null };
  }

  const fd = fs.openSync(logPath, 'r');
  let chunkText = '';
  try {
    const buf = Buffer.alloc(length);
    fs.readSync(fd, buf, 0, length, start);
    chunkText = buf.toString('utf8');
  } finally {
    fs.closeSync(fd);
  }

  const lines = chunkText.split(/\r?\n/).reverse();
  const patterns = [
    /(?:magic|verify)[^\s"'`]*[?&]token=([A-Za-z0-9._~-]{12,})/i,
    /[?&]token=([A-Za-z0-9._~-]{12,})/,
    /magic[_ -]?link[^A-Za-z0-9]{1,20}token[=:\s"']+([A-Za-z0-9._~-]{12,})/i,
  ];

  for (const line of lines) {
    for (const pat of patterns) {
      const m = pat.exec(line);
      if (m && m[1]) {
        return { token: m[1], nextOffset: stats.size, matchedLine: line };
      }
    }
  }

  return { token: null, nextOffset: stats.size, matchedLine: null };
}

/**
 * Poll an async predicate function until it returns a truthy value or `timeoutMs` elapses.
 *
 * @template T
 * @param {() => Promise<T> | T} fn
 * @param {{ timeoutMs?: number, intervalMs?: number, label?: string }} [opts]
 * @returns {Promise<T>}
 */
export async function pollUntil(fn, opts = {}) {
  const { timeoutMs = 15000, intervalMs = 200, label = 'condition' } = opts;
  const deadline = Date.now() + timeoutMs;
  let lastError = null;

  while (Date.now() < deadline) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (err) {
      lastError = err;
    }
    const remaining = deadline - Date.now();
    if (remaining <= 0) break;
    await new Promise((r) => setTimeout(r, Math.min(intervalMs, remaining)));
  }

  const errNote = lastError ? ` Last error: ${lastError?.message || lastError}` : '';
  throw new Error(`pollUntil(${label}) timed out after ${timeoutMs}ms.${errNote}`);
}
