/**
 * Tier 2 BVA & Security E2E Tests — Area 1: Health, Runtime & Error Handling
 * Test IDs: T2-HEALTH-01 .. T2-HEALTH-05 (5 tests)
 *
 * Opaque-box contract: verifies malformed JSON handling, unsupported HTTP methods,
 * path-traversal & unknown `/api/*` JSON 404 boundaries, empty bodies, and oversized
 * JSON payloads without crashing or leaking internal details.
 */

import { describe, test, before } from 'node:test';
import assert from 'node:assert/strict';

import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  createDeliveryClient,
  assertStatus,
  assertErrorEnvelope,
  assertNoInternalLeak,
} from '../helpers/http-client.mjs';
import { ensureAuthenticatedAdmin } from '../helpers/bootstrap.mjs';

describe('Tier 2 BVA & Security — 01 Health & Runtime', () => {
  const cfg = getConfig();
  let adminClient;
  let spaceSlug;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    spaceSlug = auth.defaultSpace?.slug || cfg.spaceSlug;
  });

  test('T2-HEALTH-01: Malformed JSON bodies return 400 JSON error envelope (never 500)', async () => {
    const anon = createAdminClient(cfg.baseUrl);
    const loginRes = await anon.post('/api/auth/login', {
      headers: { 'Content-Type': 'application/json' },
      body: '{broken: json',
    });
    assertErrorEnvelope(loginRes, 400);

    const entryRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries`,
      {
        headers: { 'Content-Type': 'application/json' },
        body: '{broken: json',
      }
    );
    assertErrorEnvelope(entryRes, 400);
  });

  test('T2-HEALTH-02: Unsupported HTTP methods on health/OpenAPI return 404/405 and server stays healthy', async () => {
    const anon = createAdminClient(cfg.baseUrl);

    const delHealth = await anon.delete('/healthz');
    assertStatus(delHealth, [404, 405], 'DELETE /healthz must return 404 or 405');
    assertNoInternalLeak(delHealth);

    const postReady = await anon.post('/readyz', { json: {} });
    assertStatus(postReady, [404, 405], 'POST /readyz must return 404 or 405');
    assertNoInternalLeak(postReady);

    const putOpenApi = await anon.put('/api/v1/openapi.json', { json: {} });
    assertStatus(putOpenApi, [404, 405], 'PUT /api/v1/openapi.json must return 404 or 405');
    assertNoInternalLeak(putOpenApi);

    const healthCheck = await anon.get('/healthz');
    assertStatus(healthCheck, 200, 'GET /healthz after unsupported method probes');
    assert.equal(healthCheck.json?.status, 'ok');
  });

  test('T2-HEALTH-03: Encoded path traversal & unknown /api/* paths return JSON error (never HTML or 500)', async () => {
    const deliveryAnon = createDeliveryClient(cfg.baseUrl, '', { authMode: 'none' });
    const unknownSpaceRes = await deliveryAnon.getRaw(
      '/api/v1/spaces/nonexistent-space-999/entries'
    );
    assertErrorEnvelope(unknownSpaceRes, [400, 401, 404]);
    assert.ok(!unknownSpaceRes.rawText.includes('root:x:0:0'), 'Must not leak /etc/passwd');
    assert.ok(!/<!doctype html>/i.test(unknownSpaceRes.rawText), 'Must never return HTML');

    const anon = createAdminClient(cfg.baseUrl);
    for (const traversalPath of [
      '/api/%2e%2e%2fetc%2fpasswd',
      '/api/v1/%2e%2e%2f%2e%2e%2fetc%2fpasswd',
    ]) {
      const traversalRes = await anon.get(traversalPath);
      assertErrorEnvelope(traversalRes, [400, 401, 404]);
      assert.ok(
        !traversalRes.rawText.includes('root:x:0:0'),
        `Traversal ${traversalPath} must not leak /etc/passwd`
      );
      assert.ok(
        !/<!doctype html>/i.test(traversalRes.rawText),
        `Traversal ${traversalPath} must never return HTML`
      );
    }

    const unknownAdminRes = await adminClient.get('/api/admin/unknown/resource');
    assertErrorEnvelope(unknownAdminRes, [400, 401, 404]);
    assert.ok(!/<!doctype html>/i.test(unknownAdminRes.rawText), 'Unknown /api/admin/* must never return HTML');
  });

  test('T2-HEALTH-04: Empty request bodies on JSON endpoints return 400 or 422 JSON error envelope', async () => {
    const anon = createAdminClient(cfg.baseUrl);
    const emptyLoginRes = await anon.post('/api/auth/login', {
      headers: { 'Content-Type': 'application/json' },
      body: '',
    });
    assertErrorEnvelope(emptyLoginRes, [400, 422]);

    const emptyCtRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types`,
      { json: {} }
    );
    assertErrorEnvelope(emptyCtRes, [400, 422]);
  });

  test('T2-HEALTH-05: Oversized JSON payload (~2 MB) is rejected cleanly without crashing server', async () => {
    const anon = createAdminClient(cfg.baseUrl);
    const oversizedBody = JSON.stringify({
      email: 'a@b.co',
      password: 'x'.repeat(2 * 1024 * 1024),
    });

    const res = await anon.post('/api/auth/login', {
      headers: { 'Content-Type': 'application/json' },
      body: oversizedBody,
      timeoutMs: 20000,
    });
    assertErrorEnvelope(res, [400, 401, 413]);

    const healthRes = await anon.get('/healthz');
    assertStatus(healthRes, 200, 'Server must remain healthy after oversized JSON payload');
    assert.equal(healthRes.json?.status, 'ok');
  });
});
