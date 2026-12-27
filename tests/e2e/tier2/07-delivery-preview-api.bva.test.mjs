/**
 * Tier 2 BVA & Security E2E Tests — Area 7: Delivery & Preview REST API Security & BVA
 * Test IDs: T2-DELIVERY-01 .. T2-DELIVERY-07 (7 tests)
 *
 * Opaque-box contract: verifies missing/invalid/revoked API keys (401), strict
 * Delivery key blocking on `?preview=1` across all endpoints (403), cross-space
 * API key isolation (403), circular reference `A -> B -> A` termination (< 2000ms),
 * SQL injection resistance in filters & sort, boundary pagination/include params,
 * and nonexistent/invalid ID/slug 400/404 handling.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { getConfig } from '../helpers/config.mjs';
import {
  createDeliveryClient,
  assertStatus,
  assertErrorEnvelope,
  assertDeliveryCollectionEnvelope,
  assertNoInternalLeak,
  extractId,
  extractApiKeySecret,
} from '../helpers/http-client.mjs';
import {
  createValidPngBuffer,
  uniqueApiId,
  uniqueSlug,
} from '../helpers/fixtures.mjs';
import {
  ensureAuthenticatedAdmin,
  ensureMultiTenantSuperAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

function resolveMultiTenantUrl(cfg, primaryMode) {
  if (cfg.multiTenantUrl) return cfg.multiTenantUrl;
  if (primaryMode === 'multi-tenant') return cfg.baseUrl;
  return '';
}

describe('Tier 2 BVA & Security — 07 Delivery & Preview API', () => {
  const cfg = getConfig();
  const cleanup = createCleanupRegistry();
  let adminClient;
  let spaceSlug;
  let spaceBase;
  let primaryMode;
  let keys;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    spaceSlug = auth.defaultSpace?.slug || cfg.spaceSlug;
    spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;
    primaryMode = auth.mode;

    keys = await createEphemeralApiKeys(adminClient, spaceSlug, 't2-del');
    cleanup.add(keys.cleanup, 'cleanup delivery/preview keys');
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('T2-DELIVERY-01: Missing, invalid Bearer, invalid query token, and revoked API key all return 401', async () => {
    // (a) No key
    const noKeyClient = createDeliveryClient(cfg.baseUrl, '', { authMode: 'none' });
    const noKeyRes = await noKeyClient.getEntries(spaceSlug);
    assertErrorEnvelope(noKeyRes, 401);

    // (b) Invalid Bearer key
    const badBearerClient = createDeliveryClient(cfg.baseUrl, 'cairn_fake_invalid_key', {
      authMode: 'bearer',
    });
    const badBearerRes = await badBearerClient.getEntries(spaceSlug);
    assertErrorEnvelope(badBearerRes, 401);

    // (c) Invalid ?access_token= key
    const badQueryClient = createDeliveryClient(cfg.baseUrl, 'cairn_fake_invalid_key', {
      authMode: 'query',
    });
    const badQueryRes = await badQueryClient.getEntries(spaceSlug);
    assertErrorEnvelope(badQueryRes, 401);

    // (d) Newly created Delivery key -> works -> revoked -> immediately 401
    const createKeyRes = await adminClient.post(`${spaceBase}/api-keys`, {
      json: { name: uniqueSlug('revoke-key'), type: 'delivery' },
    });
    assertStatus(createKeyRes, [200, 201], 'Create temporary delivery key for revocation test');
    const tempKeySecret = extractApiKeySecret(createKeyRes.json);
    const tempKeyId = extractId(createKeyRes.json);
    assert.ok(tempKeySecret && tempKeyId, `Missing secret/id on created key: ${createKeyRes.rawText}`);

    const tempClient = createDeliveryClient(cfg.baseUrl, tempKeySecret);
    const beforeRevoke = await tempClient.getEntries(spaceSlug);
    assertStatus(beforeRevoke, 200, 'Key must work prior to revocation');

    const revokeRes = await adminClient.delete(
      `${spaceBase}/api-keys/${encodeURIComponent(tempKeyId)}`
    );
    assertStatus(revokeRes, [200, 204], 'Revoke delivery API key');

    const afterRevoke = await tempClient.getEntries(spaceSlug);
    assertErrorEnvelope(afterRevoke, 401);
  });

  test('T2-DELIVERY-02: Delivery key is strictly blocked with 403 on ?preview=1 across /entries, /entries/:id, and /singletons/:apiId', async () => {
    // Seed a draft regular entry and a draft singleton entry
    const ctApiId = uniqueApiId('prev_guard');
    const ctRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: ctApiId,
        name: 'Preview Guard CT',
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertStatus(ctRes, [200, 201], 'Create CT for preview guard');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(ctApiId)}`);
    }, `delete CT ${ctApiId}`);

    const secretDraftText = `TopSecretDraft-${uniqueSlug('val')}`;
    const draftRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: secretDraftText } },
    });
    assertStatus(draftRes, [200, 201], 'Create draft entry');
    const draftId = extractId(draftRes.json);
    assert.ok(draftId, `Missing draft id: ${draftRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(draftId)}`);
    }, `delete draft ${draftId}`);

    const singletonApiId = uniqueApiId('prev_sing');
    const singCtRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: singletonApiId,
        name: 'Preview Guard Singleton',
        isSingleton: true,
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertStatus(singCtRes, [200, 201], 'Create singleton CT for preview guard');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(singletonApiId)}`);
    }, `delete singleton CT ${singletonApiId}`);

    const singEntryRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: singletonApiId, fields: { title: `${secretDraftText}-singleton` } },
    });
    assertStatus(singEntryRes, [200, 201], 'Create draft singleton entry');
    const singEntryId = extractId(singEntryRes.json);
    cleanup.add(async () => {
      if (singEntryId) {
        await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(singEntryId)}`);
      }
    }, `delete draft singleton ${singEntryId}`);

    // Valid Delivery key MUST get 403 on ALL THREE preview=1 endpoints
    const deliveryClient = createDeliveryClient(cfg.baseUrl, keys.deliveryKey);

    const resList = await deliveryClient.getEntries(spaceSlug, { preview: '1' });
    assertErrorEnvelope(resList, 403);
    assert.equal(resList.rawText.includes(secretDraftText), false, 'Must not leak draft content');

    const resById = await deliveryClient.getEntry(spaceSlug, draftId, { preview: '1' });
    assertErrorEnvelope(resById, 403);
    assert.equal(resById.rawText.includes(secretDraftText), false, 'Must not leak draft entry');

    const resSingleton = await deliveryClient.getSingleton(spaceSlug, singletonApiId, {
      preview: '1',
    });
    assertErrorEnvelope(resSingleton, 403);
    assert.equal(
      resSingleton.rawText.includes(secretDraftText),
      false,
      'Must not leak draft singleton'
    );
  });

  test('T2-DELIVERY-03: Cross-space Delivery and Preview API keys are isolated (401/403)', async (t) => {
    const mtUrl = resolveMultiTenantUrl(cfg, primaryMode);
    if (!mtUrl) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const superAuth = await ensureMultiTenantSuperAdmin(mtUrl);
    const superClient = superAuth.client;

    const slugA = uniqueSlug('key-iso-a');
    const slugB = uniqueSlug('key-iso-b');

    assertStatus(
      await superClient.post('/api/admin/super/spaces', {
        json: { name: 'Key Isolation Space A', slug: slugA },
      }),
      [200, 201],
      'Create Space A'
    );
    assertStatus(
      await superClient.post('/api/admin/super/spaces', {
        json: { name: 'Key Isolation Space B', slug: slugB },
      }),
      [200, 201],
      'Create Space B'
    );

    const keysA = await createEphemeralApiKeys(superClient, slugA, 'iso-a');
    cleanup.add(keysA.cleanup, 'cleanup Space A keys');

    // Seed published content and asset in Space B
    const bBase = `/api/admin/spaces/${encodeURIComponent(slugB)}`;
    const ctB = uniqueApiId('iso_b');
    assertStatus(
      await superClient.post(`${bBase}/content-types`, {
        json: {
          apiId: ctB,
          name: 'Space B Public Type',
          fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
        },
      }),
      [200, 201],
      'Create Space B CT'
    );
    const secretB = `SpaceBPublished-${uniqueSlug('val')}`;
    const eB = await superClient.post(`${bBase}/entries`, {
      json: { contentType: ctB, fields: { title: secretB } },
    });
    assertStatus(eB, [200, 201], 'Create Space B entry');
    const eBId = extractId(eB.json);
    assertStatus(
      await superClient.post(`${bBase}/entries/${encodeURIComponent(eBId)}/publish`),
      200,
      'Publish Space B entry'
    );
    assertStatus(
      await superClient.upload(`${bBase}/assets`, {
        buffer: createValidPngBuffer(32, 32),
        filename: `${uniqueSlug('iso-b')}.png`,
        mimeType: 'image/png',
        fields: { altText: 'Space B Asset' },
      }),
      [200, 201],
      'Upload Space B asset'
    );

    const deliveryA = createDeliveryClient(mtUrl, keysA.deliveryKey);
    const previewA = createDeliveryClient(mtUrl, keysA.previewKey);

    const probes = [
      () => deliveryA.getEntries(slugB),
      () => deliveryA.getAssets(slugB),
      () => previewA.getEntries(slugB, { preview: '1' }),
      () => previewA.getAssets(slugB),
    ];

    for (const run of probes) {
      const res = await run();
      assertErrorEnvelope(res, [401, 403]);
      assert.equal(res.rawText.includes(secretB), false, 'Cross-space API key must not leak Space B data');
    }
  });

  test('T2-DELIVERY-04: Circular reference A -> B -> A with include=2 terminates cleanly (< 2000ms)', async () => {
    const ctApiId = uniqueApiId('cycle_node');
    const ctRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: ctApiId,
        name: 'Circular Reference Node',
        fields: [
          { id: 'title', name: 'Title', type: 'short_text', required: true },
          { id: 'ref', name: 'Related Node', type: 'reference', required: false },
        ],
      },
    });
    assertStatus(ctRes, [200, 201], 'Create circular ref CT');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(ctApiId)}`);
    }, `delete cycle CT ${ctApiId}`);

    const aRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: 'Cycle Node A' } },
    });
    assertStatus(aRes, [200, 201], 'Create Entry A');
    const entryAId = extractId(aRes.json);
    assert.ok(entryAId, 'Missing Entry A id');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryAId)}`);
    }, `delete Entry A ${entryAId}`);

    const bRes = await adminClient.post(`${spaceBase}/entries`, {
      json: {
        contentType: ctApiId,
        fields: { title: 'Cycle Node B', ref: { _type: 'entry', id: entryAId } },
      },
    });
    assertStatus(bRes, [200, 201], 'Create Entry B referencing A');
    const entryBId = extractId(bRes.json);
    assert.ok(entryBId, 'Missing Entry B id');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryBId)}`);
    }, `delete Entry B ${entryBId}`);

    // Complete cycle A -> B -> A and publish both
    assertStatus(
      await adminClient.patch(`${spaceBase}/entries/${encodeURIComponent(entryAId)}`, {
        json: { fields: { title: 'Cycle Node A', ref: { _type: 'entry', id: entryBId } } },
      }),
      200,
      'Patch Entry A to reference Entry B'
    );
    assertStatus(
      await adminClient.post(`${spaceBase}/entries/${encodeURIComponent(entryAId)}/publish`),
      200,
      'Publish Entry A'
    );
    assertStatus(
      await adminClient.post(`${spaceBase}/entries/${encodeURIComponent(entryBId)}/publish`),
      200,
      'Publish Entry B'
    );

    const delivery = createDeliveryClient(cfg.baseUrl, keys.deliveryKey);

    const singleRes = await delivery.getEntry(spaceSlug, entryAId, { include: '2' });
    assertStatus(singleRes, 200, 'Circular single entry include=2 must return 200');
    assert.ok(
      singleRes.durationMs < 2000,
      `Circular include=2 took ${singleRes.durationMs}ms (must be < 2000ms)`
    );
    assert.ok(singleRes.json && typeof singleRes.json === 'object', 'Valid JSON response required');
    const includedEntries = singleRes.json.includes?.entries || {};
    assert.ok(
      Boolean(includedEntries[entryBId] || includedEntries[entryAId]),
      `Expected includes.entries to contain B (${entryBId}) or A (${entryAId}), got ${JSON.stringify(singleRes.json.includes)}`
    );

    const listRes = await delivery.getEntries(spaceSlug, {
      content_type: ctApiId,
      include: '2',
    });
    assertDeliveryCollectionEnvelope(listRes, { space: spaceSlug, preview: false });
    assert.ok(
      listRes.durationMs < 2000,
      `Circular list include=2 took ${listRes.durationMs}ms (must be < 2000ms)`
    );
  });

  test('T2-DELIVERY-05: SQL injection probes in filter & sort params never 500, leak rows, or sleep', async () => {
    const ctApiId = uniqueApiId('sqli_target');
    assertStatus(
      await adminClient.post(`${spaceBase}/content-types`, {
        json: {
          apiId: ctApiId,
          name: 'SQLi Guard Target',
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true },
            { id: 'priority', name: 'Priority', type: 'number', required: false },
          ],
        },
      }),
      [200, 201],
      'Create SQLi target CT'
    );
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(ctApiId)}`);
    }, `delete SQLi CT ${ctApiId}`);

    const sentinelTitle = `SafeCharityRecord-${uniqueSlug('sqli')}`;
    const eRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: sentinelTitle, priority: 10 } },
    });
    assertStatus(eRes, [200, 201], 'Create sentinel entry');
    const entryId = extractId(eRes.json);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryId)}`);
    }, `delete sentinel entry ${entryId}`);
    assertStatus(
      await adminClient.post(`${spaceBase}/entries/${encodeURIComponent(entryId)}/publish`),
      200,
      'Publish sentinel entry'
    );

    const delivery = createDeliveryClient(cfg.baseUrl, keys.deliveryKey);

    // (a) fields.title[eq]=' OR 1=1-- -> 400 OR 200 with 0 leaked rows
    const probeA = await delivery.getEntries(spaceSlug, {
      content_type: ctApiId,
      'fields.title[eq]': "' OR 1=1--",
    });
    assertStatus(probeA, [200, 400], 'SQLi probe A must never 500');
    assertNoInternalLeak(probeA);
    if (probeA.status === 200) {
      assertDeliveryCollectionEnvelope(probeA, { space: spaceSlug });
      assert.equal(probeA.json.items.length, 0, "SQLi ' OR 1=1-- must return 0 leaked items");
    } else {
      assertErrorEnvelope(probeA, 400);
    }

    // (b) Malicious filter key name
    const probeB = await delivery.getEntries(spaceSlug, {
      "fields.title'; DROP TABLE entries;--": 'x',
    });
    assertStatus(probeB, [200, 400], 'SQLi probe B must never 500');
    assertNoInternalLeak(probeB);
    if (probeB.status === 400) assertErrorEnvelope(probeB, 400);

    // (c) Malicious order clause
    const probeC = await delivery.getEntries(spaceSlug, {
      order: 'fields.title;DROP TABLE entries--',
    });
    assertStatus(probeC, [200, 400], 'SQLi probe C must never 500');
    assertNoInternalLeak(probeC);
    if (probeC.status === 400) assertErrorEnvelope(probeC, 400);

    // (d) pg_sleep timing attack -> must NOT sleep 5s
    const probeD = await delivery.getEntries(spaceSlug, {
      content_type: ctApiId,
      'fields.priority[eq]': '1;SELECT pg_sleep(5)--',
    });
    assertStatus(probeD, [200, 400], 'SQLi probe D (pg_sleep) must never 500');
    assertNoInternalLeak(probeD);
    assert.ok(
      probeD.durationMs < 2000,
      `pg_sleep probe took ${probeD.durationMs}ms (must be < 2000ms)`
    );
    if (probeD.status === 400) assertErrorEnvelope(probeD, 400);

    // Follow-up normal query proves `entries` table is completely intact
    const verifyRes = await delivery.getEntries(spaceSlug, { content_type: ctApiId });
    assertDeliveryCollectionEnvelope(verifyRes, { space: spaceSlug });
    const found = verifyRes.json.items.find((i) => i.sys?.id === entryId);
    assert.ok(found, 'Sentinel entry must still exist after SQLi probes');
  });

  test('T2-DELIVERY-06: Malformed & boundary limit, skip, and include params never 500 and clamp/reject safely', async () => {
    const delivery = createDeliveryClient(cfg.baseUrl, keys.deliveryKey);

    const resHugeLimit = await delivery.getEntries(spaceSlug, { limit: '99999' });
    assertStatus(resHugeLimit, [200, 400], 'limit=99999 must never 500');
    if (resHugeLimit.status === 400) {
      assertErrorEnvelope(resHugeLimit, 400);
    } else {
      assertDeliveryCollectionEnvelope(resHugeLimit, { space: spaceSlug });
      assert.ok(
        resHugeLimit.json.limit <= 200,
        `limit=99999 must be clamped <= 200, got ${resHugeLimit.json.limit}`
      );
    }

    const boundaryQueries = [
      { label: 'limit=abc', query: { limit: 'abc' } },
      { label: 'limit=-5', query: { limit: '-5' } },
      { label: 'skip=-10', query: { skip: '-10' } },
      { label: 'skip=abc', query: { skip: 'abc' } },
      { label: 'include=99', query: { include: '99' } },
      { label: 'include=-1', query: { include: '-1' } },
    ];

    for (const tc of boundaryQueries) {
      const res = await delivery.getEntries(spaceSlug, tc.query);
      assertStatus(res, [200, 400], `${tc.label} must never 500`);
      if (res.status === 400) {
        assertErrorEnvelope(res, 400);
      } else {
        assertDeliveryCollectionEnvelope(res, { space: spaceSlug });
        assert.ok(res.json.skip >= 0, `${tc.label}: skip must be >= 0`);
        assert.ok(res.json.limit >= 1 && res.json.limit <= 200, `${tc.label}: limit must be 1..200`);
      }
    }
  });

  test('T2-DELIVERY-07: Nonexistent or malformed entry IDs, slugs, singletons, and content types return 400/404', async () => {
    const delivery = createDeliveryClient(cfg.baseUrl, keys.deliveryKey);

    const probes = [
      () => delivery.getEntry(spaceSlug, 'not-a-uuid'),
      () => delivery.getEntry(spaceSlug, '00000000-0000-4000-8000-000000000000'),
      () => delivery.getEntryBySlug(spaceSlug, 'event', 'no-such-slug-e2e-999'),
      () => delivery.getSingleton(spaceSlug, 'nonexistent_singleton_e2e'),
      () => delivery.getContentType(spaceSlug, 'nonexistent_type_e2e'),
    ];

    for (const run of probes) {
      const res = await run();
      assertErrorEnvelope(res, [400, 404]);
    }
  });
});
