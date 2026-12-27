/**
 * Tier 2 BVA & Security E2E Tests — Area 8: HMAC Webhooks & SSRF Protection
 * Test IDs: T2-WEBHOOK-01 .. T2-WEBHOOK-07 (7 tests)
 *
 * Opaque-box contract:
 * - T2-WEBHOOK-01..06 run strictly against `cfg.baseUrl` (WEBHOOK_ALLOW_PRIVATE_URLS=false)
 *   verifying loopback, cloud metadata, RFC1918/IPv6 private, dangerous schemes,
 *   PATCH obfuscated IP bypasses, and invalid event payloads are ALL blocked (400/422).
 * - T2-WEBHOOK-07 runs against `CAIRN_WEBHOOK_TEST_URL` (or `CAIRN_WEBHOOK_ALLOW_LOCAL=true`)
 *   proving HTTP 302 redirects are NEVER followed during webhook delivery.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { getConfig } from '../helpers/config.mjs';
import {
  assertStatus,
  assertErrorEnvelope,
  extractId,
  extractList,
} from '../helpers/http-client.mjs';
import { SSRF_URLS } from '../helpers/fixtures.mjs';
import { startWebhookReceiver } from '../helpers/webhook-receiver.mjs';
import {
  ensureAuthenticatedAdmin,
  createCleanupRegistry,
  pollUntil,
} from '../helpers/bootstrap.mjs';

function getDeliveryTimestampMs(record) {
  const raw =
    record?.createdAt ?? record?.created_at ?? record?.deliveredAt ?? record?.attemptedAt ?? '';
  const parsed = Date.parse(raw);
  return Number.isNaN(parsed) ? 0 : parsed;
}

function getDeliveryKey(record) {
  return record?.id ?? record?.deliveryId ?? record?.delivery_id ?? null;
}

function findMatchingDeliveryLog(list, expectedDeliveryId, previousIds) {
  if (expectedDeliveryId) {
    const byId = list.find(
      (d) =>
        d.id === expectedDeliveryId ||
        d.deliveryId === expectedDeliveryId ||
        d.delivery_id === expectedDeliveryId
    );
    if (byId) return byId;
  }

  if (previousIds && previousIds.size > 0) {
    const fresh = list.filter((d) => {
      const key = getDeliveryKey(d);
      return key ? !previousIds.has(key) : false;
    });
    if (fresh.length > 0) {
      return [...fresh].sort((a, b) => getDeliveryTimestampMs(b) - getDeliveryTimestampMs(a))[0];
    }
    if (list.length <= previousIds.size) {
      return null;
    }
  }

  if (list.length === 0) return null;
  return [...list].sort((a, b) => getDeliveryTimestampMs(b) - getDeliveryTimestampMs(a))[0];
}

function assertRedirectBlockedLog(record, label) {
  const statusCode =
    record.statusCode ?? record.status_code ?? record.responseStatus ?? record.status ?? null;
  const success = record.success ?? record.ok;
  assert.equal(
    success,
    false,
    `${label}: expected delivery log success/ok === false, got ${JSON.stringify(record)}`
  );
  assert.ok(
    statusCode === 302 || statusCode === null || statusCode === 0,
    `${label}: expected statusCode === 302 (redirect not followed) or null/0 (redirect aborted), got ${JSON.stringify(record)}`
  );
}

describe('Tier 2 BVA & Security — 08 Webhooks & SSRF Guard', () => {
  const cfg = getConfig();
  const cleanup = createCleanupRegistry();
  let adminClient;
  let spaceSlug;
  let spaceBase;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    spaceSlug = auth.defaultSpace?.slug || cfg.spaceSlug;
    spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;
  });

  after(async () => {
    await cleanup.runAll();
  });

  async function assertNoUrlsPersisted(urls, label) {
    const listRes = await adminClient.get(`${spaceBase}/webhooks`);
    assertStatus(listRes, 200, `List webhooks after ${label} SSRF probes`);
    const persisted = extractList(listRes.json, ['webhooks', 'items', 'data']);
    const blockedSet = new Set(urls);
    const leaked = persisted.filter((w) => blockedSet.has(w.url));
    assert.equal(
      leaked.length,
      0,
      `Blocked SSRF URLs (${label}) must never be persisted: ${JSON.stringify(leaked)}`
    );
  }

  test('T2-WEBHOOK-01: SSRF loopback URLs are all rejected with 400 or 422', async () => {
    for (const url of SSRF_URLS.loopback) {
      const res = await adminClient.post(`${spaceBase}/webhooks`, {
        json: { name: 'SSRF Loopback Probe', url, events: ['entry.published'] },
      });
      assertErrorEnvelope(res, [400, 422]);
    }
    await assertNoUrlsPersisted(SSRF_URLS.loopback, 'loopback');
  });

  test('T2-WEBHOOK-02: SSRF Cloud Metadata & Link-Local IPs are all rejected with 400 or 422', async () => {
    for (const url of SSRF_URLS.cloudMetadata) {
      const res = await adminClient.post(`${spaceBase}/webhooks`, {
        json: { name: 'SSRF Cloud Metadata Probe', url, events: ['entry.published'] },
      });
      assertErrorEnvelope(res, [400, 422]);
    }
    await assertNoUrlsPersisted(SSRF_URLS.cloudMetadata, 'cloudMetadata');
  });

  test('T2-WEBHOOK-03: SSRF RFC1918 private & IPv6 ULA/link-local ranges are all rejected with 400 or 422', async () => {
    for (const url of SSRF_URLS.privateRanges) {
      const res = await adminClient.post(`${spaceBase}/webhooks`, {
        json: { name: 'SSRF Private Range Probe', url, events: ['entry.published'] },
      });
      assertErrorEnvelope(res, [400, 422]);
    }
    await assertNoUrlsPersisted(SSRF_URLS.privateRanges, 'privateRanges');
  });

  test('T2-WEBHOOK-04: Dangerous & non-HTTP schemes are all rejected with 400 or 422', async () => {
    for (const url of SSRF_URLS.dangerousSchemes) {
      const res = await adminClient.post(`${spaceBase}/webhooks`, {
        json: { name: 'SSRF Dangerous Scheme Probe', url, events: ['entry.published'] },
      });
      assertErrorEnvelope(res, [400, 422]);
    }
    await assertNoUrlsPersisted(SSRF_URLS.dangerousSchemes, 'dangerousSchemes');
  });

  test('T2-WEBHOOK-05: SSRF bypass via PATCH & obfuscated loopback IPs (decimal, hex, IPv4-mapped IPv6) rejected', async () => {
    const safeUrl = 'https://example.com/safe-hook';
    const createRes = await adminClient.post(`${spaceBase}/webhooks`, {
      json: { name: 'Safe PATCH SSRF Control Hook', url: safeUrl, events: ['entry.published'] },
    });
    assertStatus(createRes, [200, 201], 'Create valid public webhook for PATCH SSRF test');
    const webhookId = extractId(createRes.json);
    assert.ok(webhookId, `Missing webhook id: ${createRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/webhooks/${encodeURIComponent(webhookId)}`);
    }, `delete webhook ${webhookId}`);

    for (const bypassUrl of SSRF_URLS.obfuscatedLoopback) {
      const patchRes = await adminClient.patch(
        `${spaceBase}/webhooks/${encodeURIComponent(webhookId)}`,
        { json: { url: bypassUrl } }
      );
      assertErrorEnvelope(patchRes, [400, 422]);
    }

    // Confirm webhook URL remains unchanged
    const listRes = await adminClient.get(`${spaceBase}/webhooks`);
    assertStatus(listRes, 200, 'Verify webhook URL unchanged after failed PATCH attempts');
    const webhooks = extractList(listRes.json, ['webhooks', 'items', 'data']);
    const wh = webhooks.find((w) => w.id === webhookId);
    assert.ok(wh, 'Created webhook must still exist');
    assert.equal(wh.url, safeUrl, 'Webhook URL must remain https://example.com/safe-hook');
  });

  test('T2-WEBHOOK-06: Invalid events list and missing URL rejected with 400 or 422', async () => {
    const emptyEvents = await adminClient.post(`${spaceBase}/webhooks`, {
      json: { name: 'Empty Events Hook', url: 'https://example.com/hook', events: [] },
    });
    assertErrorEnvelope(emptyEvents, [400, 422]);

    const bogusEvent = await adminClient.post(`${spaceBase}/webhooks`, {
      json: { name: 'Bogus Event Hook', url: 'https://example.com/hook', events: ['not.a.real.event'] },
    });
    assertErrorEnvelope(bogusEvent, [400, 422]);

    const missingUrl = await adminClient.post(`${spaceBase}/webhooks`, {
      json: { name: 'Missing URL Hook', events: ['entry.published'] },
    });
    assertErrorEnvelope(missingUrl, [400, 422]);
  });

  test('T2-WEBHOOK-07: No-redirect enforcement prevents following HTTP 302 during webhook delivery', async (t) => {
    const webhookTargetUrl = cfg.webhookTestUrl || (cfg.webhookAllowLocal ? cfg.baseUrl : '');
    if (!webhookTargetUrl) {
      t.skip(
        'Requires CAIRN_WEBHOOK_TEST_URL (or CAIRN_WEBHOOK_ALLOW_LOCAL=true) started with WEBHOOK_ALLOW_PRIVATE_URLS=true'
      );
      return;
    }

    const whAuth = await ensureAuthenticatedAdmin(webhookTargetUrl);
    const whClient = whAuth.client;
    const whSpace = whAuth.defaultSpace?.slug || cfg.spaceSlug;
    const whSpaceBase = `/api/admin/spaces/${encodeURIComponent(whSpace)}`;

    const receiver = await startWebhookReceiver({
      path: '/redirect-trap',
      statusCode: 302,
    });

    let webhookId = null;
    try {
      // Phase 1: 302 redirecting to /secret-target on the SAME local receiver
      receiver.clear();
      receiver.setBehavior({
        statusCode: 302,
        redirectTo: `${receiver.baseUrl}/secret-target`,
      });

      const createRes = await whClient.post(`${whSpaceBase}/webhooks`, {
        json: {
          name: 'Redirect Trap Hook',
          url: `${receiver.baseUrl}/redirect-trap`,
          events: ['entry.published'],
          secret: 'whsec_redirect_trap_secret_12345',
        },
      });
      assertStatus(createRes, [200, 201], 'Create webhook pointing to local 302 trap');
      webhookId = extractId(createRes.json);
      assert.ok(webhookId, `Missing webhook id: ${createRes.rawText}`);

      const test1Res = await whClient.post(
        `${whSpaceBase}/webhooks/${encodeURIComponent(webhookId)}/test`
      );
      assertStatus(test1Res, [200, 201, 202, 502], 'Trigger test delivery to 302 trap');

      const delivery1 = await receiver.waitForDelivery((d) => d.path === '/redirect-trap', 8000);
      assert.ok(
        receiver.getPathHits('/redirect-trap') >= 1,
        'Webhook test must have contacted /redirect-trap'
      );

      let deliveries1 = [];
      const latest1 = await pollUntil(
        async () => {
          const res = await whClient.get(
            `${whSpaceBase}/webhooks/${encodeURIComponent(webhookId)}/deliveries`
          );
          assertStatus(res, 200, 'Fetch webhook deliveries after local 302 trap');
          deliveries1 = extractList(res.json, ['deliveries', 'items', 'data']);
          return findMatchingDeliveryLog(deliveries1, delivery1.deliveryId, null);
        },
        { timeoutMs: 8000, intervalMs: 150, label: 'Phase 1 redirect delivery log' }
      );

      assert.equal(
        receiver.getPathHits('/secret-target'),
        0,
        'Webhook delivery MUST NOT follow 302 redirect to /secret-target'
      );
      assertRedirectBlockedLog(latest1, 'Phase 1 local 302 trap');

      const seenDeliveryIds = new Set(
        deliveries1.map((d) => getDeliveryKey(d)).filter(Boolean)
      );
      const latest1Key = getDeliveryKey(latest1);
      if (latest1Key) seenDeliveryIds.add(latest1Key);

      // Phase 2: 302 redirecting to AWS/GCP Cloud Metadata IP
      receiver.clear();
      receiver.setBehavior({
        statusCode: 302,
        redirectTo: 'http://169.254.169.254/latest/meta-data/',
      });

      const test2Res = await whClient.post(
        `${whSpaceBase}/webhooks/${encodeURIComponent(webhookId)}/test`
      );
      assertStatus(test2Res, [200, 201, 202, 502], 'Trigger test delivery to cloud-metadata 302 trap');

      const delivery2 = await receiver.waitForDelivery((d) => d.path === '/redirect-trap', 8000);
      assert.ok(
        receiver.getPathHits('/redirect-trap') >= 1,
        'Second webhook test must have contacted /redirect-trap'
      );

      let deliveries2 = [];
      const latest2 = await pollUntil(
        async () => {
          const res = await whClient.get(
            `${whSpaceBase}/webhooks/${encodeURIComponent(webhookId)}/deliveries`
          );
          assertStatus(res, 200, 'Fetch webhook deliveries after metadata 302 trap');
          deliveries2 = extractList(res.json, ['deliveries', 'items', 'data']);
          if (deliveries2.length < 2) return null;
          return findMatchingDeliveryLog(deliveries2, delivery2.deliveryId, seenDeliveryIds);
        },
        { timeoutMs: 8000, intervalMs: 150, label: 'Phase 2 cloud-metadata redirect delivery log' }
      );

      assert.equal(
        receiver.getPathHits('/secret-target'),
        0,
        'Phase 2 MUST NOT hit /secret-target'
      );
      assertRedirectBlockedLog(latest2, 'Phase 2 cloud-metadata 302 trap');
    } finally {
      if (webhookId) {
        try {
          await whClient.delete(`${whSpaceBase}/webhooks/${encodeURIComponent(webhookId)}`);
        } catch {
          // ignore cleanup failure
        }
      }
      await receiver.close();
    }
  });
});
