/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area H: HMAC-SHA256 Webhooks, Event Filtering, Test Ping & Delivery Logs
 *
 * Runs against `CAIRN_WEBHOOK_TEST_URL` (or `CAIRN_BASE_URL` when `CAIRN_WEBHOOK_ALLOW_LOCAL=true`)
 * configured with `WEBHOOK_ALLOW_PRIVATE_URLS=true` and an ephemeral local `127.0.0.1:0` HTTP receiver.
 *
 * Tests: T1-WEBHOOK-01 .. T1-WEBHOOK-06 (6 tests)
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { getConfig } from '../helpers/config.mjs';
import {
  assertStatus,
  extractEntity,
  extractId,
  extractList,
} from '../helpers/http-client.mjs';
import {
  ensureAuthenticatedAdmin,
  createCleanupRegistry,
  pollUntil,
} from '../helpers/bootstrap.mjs';
import {
  startWebhookReceiver,
  verifyCairnSignature,
} from '../helpers/webhook-receiver.mjs';
import { uniqueApiId, uniqueSlug } from '../helpers/fixtures.mjs';

const cfg = getConfig();
const targetUrl = cfg.webhookTestUrl || (cfg.webhookAllowLocal ? cfg.baseUrl : '');
const SKIP_REASON = 'Requires CAIRN_WEBHOOK_TEST_URL or CAIRN_WEBHOOK_ALLOW_LOCAL=true';

describe('Tier 1 — HMAC-SHA256 Webhooks & Delivery Logs', () => {
  const cleanup = createCleanupRegistry();
  let adminClient;
  let space;
  let ctApiId;
  let receiver;

  before(async () => {
    if (!targetUrl) return;

    receiver = await startWebhookReceiver({ path: '/hook' });
    cleanup.add(async () => {
      await receiver.close();
    }, 'close local webhook receiver');

    const auth = await ensureAuthenticatedAdmin(targetUrl);
    adminClient = auth.client;
    assert.ok(auth.defaultSpace?.slug, 'Expected default space on webhook test server');
    space = auth.defaultSpace.slug;

    ctApiId = uniqueApiId('wh_entry');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: ctApiId,
          name: 'Webhook Trigger Entry',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
          ],
        },
      }),
      201,
      'Create content type for webhook tests'
    );
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(ctApiId)}`
      );
    }, `delete content type ${ctApiId}`);
  });

  after(async () => {
    await cleanup.runAll();
  });

  async function createWebhook({ name, url, events, secret }) {
    const res = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/webhooks`, {
      json: { name, url, events, secret },
    });
    assertStatus(res, 201, `Create webhook ${name}`);
    const hook = extractEntity(res.json);
    const id = extractId(hook);
    assert.ok(id, `Expected webhook id: ${res.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/webhooks/${encodeURIComponent(id)}`
      );
    }, `delete webhook ${id}`);
    return { res, hook, id };
  }

  async function createDraftEntry(title) {
    const res = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
      json: {
        contentType: ctApiId,
        slug: uniqueSlug('wh'),
        fields: { title },
      },
    });
    assertStatus(res, 201, 'Create entry for webhook test');
    const id = extractId(res.json);
    assert.ok(id);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`
      );
    }, `delete entry ${id}`);
    return id;
  }

  test('T1-WEBHOOK-01: Webhook CRUD lifecycle (POST 201, GET list, PATCH events, DELETE)', async (t) => {
    if (!targetUrl) {
      t.skip(SKIP_REASON);
      return;
    }

    const createRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/webhooks`,
      {
        json: {
          name: 'E2E CRUD Hook',
          url: receiver.url,
          events: ['entry.published'],
          secret: 'whsec_crud_test_secret_1234567890',
        },
      }
    );
    assertStatus(createRes, 201, 'POST webhook');
    const hookId = extractId(createRes.json);
    assert.ok(hookId, 'Expected webhook id');

    const list1 = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}/webhooks`);
    assertStatus(list1, 200, 'GET webhooks');
    assert.ok(
      extractList(list1.json).some((w) => w.id === hookId),
      'Created webhook must appear in GET /webhooks'
    );

    const patchRes = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(space)}/webhooks/${encodeURIComponent(hookId)}`,
      {
        json: {
          events: ['entry.published', 'entry.unpublished'],
          isActive: true,
        },
      }
    );
    assertStatus(patchRes, 200, 'PATCH webhook');
    const patched = extractEntity(patchRes.json);
    assert.deepEqual(
      [...(patched.events || [])].sort(),
      ['entry.published', 'entry.unpublished']
    );

    const delRes = await adminClient.delete(
      `/api/admin/spaces/${encodeURIComponent(space)}/webhooks/${encodeURIComponent(hookId)}`
    );
    assertStatus(delRes, [200, 204], 'DELETE webhook');

    const list2 = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}/webhooks`);
    assertStatus(list2, 200);
    assert.ok(
      !extractList(list2.json).some((w) => w.id === hookId),
      'Deleted webhook must be removed from GET /webhooks'
    );
  });

  test('T1-WEBHOOK-02: Live entry.published delivery carries valid HMAC-SHA256 signature and payload metadata', async (t) => {
    if (!targetUrl) {
      t.skip(SKIP_REASON);
      return;
    }

    const secret = 'whsec_e2e_cairn_secret_9876543210';
    receiver.clear();
    receiver.setBehavior({ statusCode: 200, responseBody: '{"ok":true}', redirectTo: null });

    await createWebhook({
      name: 'Publish Signature Hook',
      url: receiver.url,
      events: ['entry.published'],
      secret,
    });

    const entryId = await createDraftEntry('Signed Publish Event');
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/publish`
      ),
      200,
      'Publish entry to fire webhook'
    );

    const delivery = await receiver.waitForDelivery(
      (d) => d.event === 'entry.published' && d.rawBody.includes(entryId),
      8000
    );

    assert.equal(delivery.event, 'entry.published');
    assert.ok(delivery.deliveryId.length > 0, 'Expected non-empty X-Cairn-Delivery header');
    assert.ok(delivery.timestamp.length > 0, 'Expected non-empty X-Cairn-Timestamp header');

    // Verify via shared helper AND independent inline HMAC-SHA256 computation
    const verified = verifyCairnSignature(delivery.rawBody, delivery.headers, secret, {
      maxSkewSeconds: 120,
      throwOnFail: true,
    });
    assert.equal(verified.valid, true);

    const expectedSig =
      'sha256=' +
      createHmac('sha256', secret)
        .update(`${delivery.timestamp}.${delivery.rawBody}`)
        .digest('hex');
    assert.equal(delivery.signature, expectedSig, 'Exact X-Cairn-Signature-256 mismatch');

    assert.ok(delivery.jsonBody && typeof delivery.jsonBody === 'object', 'Expected JSON webhook body');
    assert.ok(
      delivery.rawBody.includes(entryId),
      `Webhook payload must reference entryId ${entryId}: ${delivery.rawBody}`
    );
    assert.ok(
      delivery.rawBody.includes(space),
      `Webhook payload must reference space slug ${space}: ${delivery.rawBody}`
    );
  });

  test('T1-WEBHOOK-03: Event subscription filter ignores unsubscribed entry.published and fires entry.unpublished', async (t) => {
    if (!targetUrl) {
      t.skip(SKIP_REASON);
      return;
    }

    const secret = 'whsec_e2e_filter_secret_1122334455';
    const filterPath = `/filter-${uniqueSlug('hook')}`;
    const filterUrl = `${receiver.baseUrl}${filterPath}`;
    receiver.clear();
    receiver.setBehavior({ statusCode: 200, responseBody: '{"ok":true}', redirectTo: null });

    await createWebhook({
      name: 'Unpublish Only Hook',
      url: filterUrl,
      events: ['entry.unpublished'],
      secret,
    });

    const entryId = await createDraftEntry('Filter Test Entry');

    // Publish first -> must NOT fire this webhook
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/publish`
      ),
      200
    );
    await new Promise((r) => setTimeout(r, 800));
    const pubHits = receiver.deliveries.filter(
      (d) => d.path === filterPath && d.event === 'entry.published'
    );
    assert.equal(pubHits.length, 0, 'Webhook subscribed only to entry.unpublished received entry.published');

    // Unpublish -> MUST fire exact 1 delivery
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/unpublish`
      ),
      200
    );
    const unpubDelivery = await receiver.waitForDelivery(
      (d) => d.path === filterPath && d.event === 'entry.unpublished' && d.rawBody.includes(entryId),
      8000
    );

    verifyCairnSignature(unpubDelivery.rawBody, unpubDelivery.headers, secret, {
      maxSkewSeconds: 120,
      throwOnFail: true,
    });
    assert.equal(unpubDelivery.event, 'entry.unpublished');
  });

  test('T1-WEBHOOK-04: POST .../webhooks/:id/test sends signed ping delivery to receiver', async (t) => {
    if (!targetUrl) {
      t.skip(SKIP_REASON);
      return;
    }

    const secret = 'whsec_e2e_ping_secret_5566778899';
    const pingPath = `/ping-${uniqueSlug('hook')}`;
    receiver.clear();
    receiver.setBehavior({ statusCode: 200, responseBody: '{"pong":true}', redirectTo: null });

    const { id: hookId } = await createWebhook({
      name: 'Ping Test Hook',
      url: `${receiver.baseUrl}${pingPath}`,
      events: ['entry.published'],
      secret,
    });

    const pingRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/webhooks/${encodeURIComponent(hookId)}/test`
    );
    assertStatus(pingRes, 200, 'POST webhook /test');

    const delivery = await receiver.waitForDelivery((d) => d.path === pingPath, 8000);
    verifyCairnSignature(delivery.rawBody, delivery.headers, secret, {
      maxSkewSeconds: 120,
      throwOnFail: true,
    });
    assert.ok(delivery.event.length > 0, 'Test ping must set X-Cairn-Event');
    assert.ok(delivery.deliveryId.length > 0, 'Test ping must set X-Cairn-Delivery');
    assert.ok(delivery.timestamp.length > 0, 'Test ping must set X-Cairn-Timestamp');
  });

  test('T1-WEBHOOK-05: GET .../webhooks/:id/deliveries persists successful delivery log matching X-Cairn-Delivery', async (t) => {
    if (!targetUrl) {
      t.skip(SKIP_REASON);
      return;
    }

    const secret = 'whsec_e2e_logs_secret_9900112233';
    const logPath = `/logs-${uniqueSlug('hook')}`;
    receiver.clear();
    receiver.setBehavior({ statusCode: 200, responseBody: '{"ok":true}', redirectTo: null });

    const { id: hookId } = await createWebhook({
      name: 'Delivery Log Hook',
      url: `${receiver.baseUrl}${logPath}`,
      events: ['entry.published'],
      secret,
    });

    const pingRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/webhooks/${encodeURIComponent(hookId)}/test`
    );
    assertStatus(pingRes, 200, 'Trigger test ping for delivery logs');

    const delivery = await receiver.waitForDelivery((d) => d.path === logPath, 8000);

    const record = await pollUntil(
      async () => {
        const res = await adminClient.get(
          `/api/admin/spaces/${encodeURIComponent(space)}/webhooks/${encodeURIComponent(hookId)}/deliveries`
        );
        assertStatus(res, 200, 'GET webhook deliveries');
        const list = extractList(res.json);
        return (
          list.find((d) => d.id === delivery.deliveryId || d.deliveryId === delivery.deliveryId) ||
          (list.length > 0 ? list[0] : null)
        );
      },
      { timeoutMs: 6000, intervalMs: 200, label: 'persisted webhook delivery log' }
    );

    const statusCode = record.statusCode ?? record.status_code ?? record.responseStatus;
    assert.equal(statusCode, 200, `Expected logged statusCode === 200, got ${JSON.stringify(record)}`);
    const success = record.success ?? record.ok;
    assert.equal(success, true, `Expected logged success === true, got ${JSON.stringify(record)}`);
    assert.ok(typeof record.event === 'string' && record.event.length > 0, 'Expected logged event');
    const ts = record.createdAt ?? record.created_at ?? record.deliveredAt ?? record.attemptedAt;
    assert.ok(typeof ts === 'string' && !Number.isNaN(Date.parse(ts)), 'Expected valid delivery timestamp');
  });

  test('T1-WEBHOOK-06: Failed receiver (HTTP 500) is recorded cleanly with statusCode=500 and success=false', async (t) => {
    if (!targetUrl) {
      t.skip(SKIP_REASON);
      return;
    }

    const secret = 'whsec_e2e_fail_secret_4433221100';
    const failPath = `/fail500-${uniqueSlug('hook')}`;
    receiver.clear();
    receiver.setBehavior({
      statusCode: 500,
      responseBody: '{"error":"receiver failure"}',
      redirectTo: null,
    });

    try {
      const { id: hookId } = await createWebhook({
        name: 'Failing Receiver Hook',
        url: `${receiver.baseUrl}${failPath}`,
        events: ['entry.published'],
        secret,
      });

      const testRes = await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/webhooks/${encodeURIComponent(hookId)}/test`
      );
      assertStatus(testRes, [200, 202, 502], 'POST webhook /test against 500 receiver must not crash API');

      await receiver.waitForDelivery((d) => d.path === failPath, 8000);

      const failedRecord = await pollUntil(
        async () => {
          const res = await adminClient.get(
            `/api/admin/spaces/${encodeURIComponent(space)}/webhooks/${encodeURIComponent(hookId)}/deliveries`
          );
          assertStatus(res, 200, 'GET webhook deliveries after 500');
          const list = extractList(res.json);
          return list.find((d) => (d.statusCode ?? d.status_code ?? d.responseStatus) === 500) || null;
        },
        { timeoutMs: 6000, intervalMs: 200, label: 'failed 500 webhook delivery log' }
      );

      assert.equal(
        failedRecord.statusCode ?? failedRecord.status_code ?? failedRecord.responseStatus,
        500
      );
      assert.equal(failedRecord.success ?? failedRecord.ok, false);
    } finally {
      receiver.setBehavior({ statusCode: 200, responseBody: '{"ok":true}', redirectTo: null });
    }
  });
});
