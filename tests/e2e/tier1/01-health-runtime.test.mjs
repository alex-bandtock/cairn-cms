/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area A: Health, Runtime, OpenAPI & Multi-Tenant Mode Reflection
 *
 * Tests: T1-HEALTH-01 .. T1-HEALTH-06 (6 tests)
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  createDeliveryClient,
  assertStatus,
  assertErrorEnvelope,
  assertNoInternalLeak,
} from '../helpers/http-client.mjs';

const cfg = getConfig();

/**
 * Normalize OpenAPI path parameter names (`{space}`, `{spaceSlug}`, etc.) to `{}`
 * so canonical route structures are verified accurately regardless of parameter naming.
 * @param {string} p
 */
function normalizeOpenApiPath(p) {
  return String(p)
    .replace(/\/+$/, '')
    .replace(/\{[^}]+\}/g, '{}');
}

describe('Tier 1 — Health, Runtime & OpenAPI', () => {
  test('T1-HEALTH-01: GET /healthz returns ok status, single-tenant mode, version, and fast latency', async () => {
    const client = createAdminClient(cfg.baseUrl);
    const res = await client.get('/healthz');

    assertStatus(res, 200, 'GET /healthz');
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    assert.ok(ct.includes('application/json'), `Expected JSON content-type, got '${ct}'`);
    assert.ok(res.json && typeof res.json === 'object', 'Expected JSON object body');
    assert.equal(res.json.status, 'ok', 'Expected healthz status === "ok"');
    assert.equal(res.json.mode, 'single-tenant', 'Expected primary instance mode === "single-tenant"');
    assert.ok(
      typeof res.json.version === 'string' && res.json.version.trim().length > 0,
      `Expected non-empty string version, got ${JSON.stringify(res.json.version)}`
    );
    assert.ok(
      res.durationMs < 1000,
      `Expected /healthz latency < 1000ms (no DB hit), took ${res.durationMs}ms`
    );
    assertNoInternalLeak(res);
  });

  test('T1-HEALTH-02: GET /readyz confirms PostgreSQL readiness', async () => {
    const client = createAdminClient(cfg.baseUrl);
    const res = await client.get('/readyz');

    assertStatus(res, 200, 'GET /readyz');
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    assert.ok(ct.includes('application/json'), `Expected JSON content-type, got '${ct}'`);
    assert.ok(res.json && typeof res.json === 'object', 'Expected JSON object body');
    assert.equal(res.json.status, 'ready', 'Expected readyz status === "ready"');
    assert.equal(res.json.db, 'ok', 'Expected readyz db === "ok"');
    assertNoInternalLeak(res);
  });

  test('T1-HEALTH-03: Unknown /api/* routes always return JSON 404 error envelope (never HTML)', async () => {
    const client = createAdminClient(cfg.baseUrl);

    const getRes = await client.get('/api/does-not-exist-e2e');
    assertErrorEnvelope(getRes, 404);
    assert.ok(
      !(getRes.headers.get('content-type') || '').toLowerCase().includes('text/html'),
      'Unknown GET /api/* must never return text/html'
    );

    const postRes = await client.post('/api/v1/unknown-route', { json: {} });
    assertErrorEnvelope(postRes, 404);
    assert.ok(
      !(postRes.headers.get('content-type') || '').toLowerCase().includes('text/html'),
      'Unknown POST /api/* must never return text/html'
    );
  });

  test('T1-HEALTH-04: Non-API routes serve Admin Studio SPA index.html when mounted', async (t) => {
    const client = createAdminClient(cfg.baseUrl);
    const routes = ['/', '/content-types', '/entries/nonexistent-client-route'];

    const rootRes = await client.get('/', { headers: { Accept: 'text/html' } });
    const rootCt = (rootRes.headers.get('content-type') || '').toLowerCase();

    if (!cfg.expectSpa && rootRes.status === 404 && !rootCt.includes('text/html')) {
      t.skip(
        'ADMIN_DIST_DIR SPA is not mounted (CAIRN_EXPECT_SPA=false); set CAIRN_EXPECT_SPA=true once M3 Studio is built'
      );
      return;
    }

    for (const route of routes) {
      const res = route === '/' ? rootRes : await client.get(route, { headers: { Accept: 'text/html' } });
      assertStatus(res, 200, `SPA route GET ${route}`);
      const ct = (res.headers.get('content-type') || '').toLowerCase();
      assert.ok(
        ct.includes('text/html'),
        `Expected text/html for SPA route ${route}, got '${ct}'`
      );
      assert.match(res.rawText, /<!doctype html>/i, `SPA route ${route} must return HTML5 doctype`);
      assert.ok(
        /<div\s+id=[\x22\x27]root[\x22\x27]/i.test(res.rawText) ||
          /<script[^>]+type=[\x22\x27]module[\x22\x27]/i.test(res.rawText),
        `SPA route ${route} must include #root mount or Vite module script`
      );
    }
  });

  test('T1-HEALTH-05: GET /api/v1/openapi.json publishes valid OpenAPI 3.1 contract for all Delivery routes', async () => {
    const delivery = createDeliveryClient(cfg.baseUrl, '', { authMode: 'none' });
    const res = await delivery.getOpenApi();

    assertStatus(res, 200, 'GET /api/v1/openapi.json');
    const ct = (res.headers.get('content-type') || '').toLowerCase();
    assert.ok(ct.includes('application/json'), `Expected JSON content-type, got '${ct}'`);

    const doc = res.json;
    assert.ok(doc && typeof doc === 'object', 'Expected OpenAPI JSON object');
    assert.ok(
      typeof doc.openapi === 'string' && doc.openapi.startsWith('3.1'),
      `Expected OpenAPI 3.1.x, got ${JSON.stringify(doc.openapi)}`
    );
    assert.ok(
      typeof doc.info?.title === 'string' && doc.info.title.trim().length > 0,
      `Expected non-empty info.title, got ${JSON.stringify(doc.info)}`
    );
    assert.ok(doc.paths && typeof doc.paths === 'object', 'Expected OpenAPI paths object');

    const normalizedPaths = new Set(Object.keys(doc.paths).map(normalizeOpenApiPath));
    const expectedPaths = [
      '/api/v1/spaces/{}/entries',
      '/api/v1/spaces/{}/entries/{}',
      '/api/v1/spaces/{}/by-slug/{}/{}',
      '/api/v1/spaces/{}/singletons/{}',
      '/api/v1/spaces/{}/content-types',
      '/api/v1/spaces/{}/assets',
    ];

    for (const expected of expectedPaths) {
      assert.ok(
        normalizedPaths.has(expected),
        `OpenAPI paths missing canonical Delivery route matching '${expected}'. Present paths: ${[...normalizedPaths].join(', ')}`
      );
    }

    const securitySchemes = doc.components?.securitySchemes;
    assert.ok(
      securitySchemes && typeof securitySchemes === 'object' && Object.keys(securitySchemes).length > 0,
      'Expected non-empty components.securitySchemes in OpenAPI spec'
    );
  });

  test('T1-HEALTH-06: Multi-tenant instance reflects mode="multi-tenant" on /healthz and ready on /readyz', async (t) => {
    let targetUrl = cfg.multiTenantUrl;
    if (!targetUrl) {
      const probe = await createAdminClient(cfg.baseUrl).get('/healthz');
      if (probe.status === 200 && probe.json?.mode === 'multi-tenant') {
        targetUrl = cfg.baseUrl;
      } else {
        t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
        return;
      }
    }

    const mtClient = createAdminClient(targetUrl);

    const healthRes = await mtClient.get('/healthz');
    assertStatus(healthRes, 200, 'Multi-tenant GET /healthz');
    assert.equal(healthRes.json?.status, 'ok');
    assert.equal(healthRes.json?.mode, 'multi-tenant');
    assert.ok(
      typeof healthRes.json?.version === 'string' && healthRes.json.version.trim().length > 0,
      'Expected non-empty version on multi-tenant /healthz'
    );

    const readyRes = await mtClient.get('/readyz');
    assertStatus(readyRes, 200, 'Multi-tenant GET /readyz');
    assert.equal(readyRes.json?.status, 'ready');
    assert.equal(readyRes.json?.db, 'ok');
  });
});
