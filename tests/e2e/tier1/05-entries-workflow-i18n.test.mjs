/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area E: Entries Workflow, Draft/Live Isolation, Revisions, Scheduling & Localization
 *
 * Tests: T1-ENTRY-01 .. T1-ENTRY-08 (8 tests)
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  createDeliveryClient,
  assertStatus,
  assertErrorEnvelope,
  extractEntity,
  extractId,
  extractList,
} from '../helpers/http-client.mjs';
import {
  ensureAuthenticatedAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';
import { uniqueApiId, uniqueSlug } from '../helpers/fixtures.mjs';

const cfg = getConfig();

describe('Tier 1 — Entries Workflow, Revisions, Scheduling & Localization', () => {
  const cleanup = createCleanupRegistry();
  let adminClient;
  let space;
  let deliveryClient;
  let previewClient;
  let plainCtApiId;
  let locCtApiId;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    assert.ok(auth.defaultSpace?.slug, 'Expected default space');
    space = auth.defaultSpace.slug;

    // Ensure space supports en-GB, gd, cy for i18n tests and restore on teardown
    const spaceRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}`);
    assertStatus(spaceRes, 200);
    const origSpace = extractEntity(spaceRes.json);
    const origLocales = Array.isArray(origSpace.locales) ? origSpace.locales : ['en-GB'];
    const origDefault = origSpace.defaultLocale ?? origSpace.default_locale ?? 'en-GB';

    assertStatus(
      await adminClient.patch(`/api/admin/spaces/${encodeURIComponent(space)}`, {
        json: { locales: ['en-GB', 'gd', 'cy'], defaultLocale: 'en-GB' },
      }),
      200,
      'Enable en-GB, gd, cy locales for entry i18n tests'
    );
    cleanup.add(async () => {
      await adminClient.patch(`/api/admin/spaces/${encodeURIComponent(space)}`, {
        json: { locales: origLocales, defaultLocale: origDefault },
      });
    }, 'restore original space locales');

    const keys = await createEphemeralApiKeys(adminClient, space, 't1-entry');
    cleanup.add(keys.cleanup, 'cleanup ephemeral API keys');
    deliveryClient = createDeliveryClient(cfg.baseUrl, keys.deliveryKey, { authMode: 'bearer' });
    previewClient = createDeliveryClient(cfg.baseUrl, keys.previewKey, { authMode: 'bearer' });

    // Non-localized content type for workflow/revision/cron tests
    plainCtApiId = uniqueApiId('wf_plain');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: plainCtApiId,
          name: 'Workflow Test Article',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
            { id: 'summary', name: 'Summary', type: 'long_text', required: false, localized: false },
          ],
        },
      }),
      201,
      'Create non-localized workflow content type'
    );
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(plainCtApiId)}`
      );
    }, `delete content type ${plainCtApiId}`);

    // Localized content type for en-GB / gd / cy fallback tests
    locCtApiId = uniqueApiId('wf_i18n');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: locCtApiId,
          name: 'Bilingual Charity Notice',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: false, localized: true },
            { id: 'note', name: 'Note', type: 'long_text', required: false, localized: true },
          ],
        },
      }),
      201,
      'Create localized content type'
    );
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(locCtApiId)}`
      );
    }, `delete content type ${locCtApiId}`);
  });

  after(async () => {
    await cleanup.runAll();
  });

  /**
   * Helper to create an entry and register cleanup.
   */
  async function createEntry(contentType, fields, slugPrefix = 'entry') {
    const res = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
      json: {
        contentType,
        slug: uniqueSlug(slugPrefix),
        fields,
      },
    });
    assertStatus(res, 201, `Create entry (${contentType})`);
    const entity = extractEntity(res.json);
    const id = extractId(entity);
    assert.ok(id, `Expected entry id: ${res.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`
      );
    }, `delete entry ${id}`);
    return { res, entity, id };
  }

  test('T1-ENTRY-01: Creating draft entry starts at status=draft, version=1, publishedAt=null, hidden from Delivery API', async () => {
    const { entity, id } = await createEntry(
      plainCtApiId,
      { title: 'Initial Draft Title', summary: 'Not published yet' },
      'draft'
    );

    assert.equal(entity.status, 'draft');
    assert.equal(entity.version, 1);
    assert.equal(entity.publishedAt ?? entity.published_at ?? null, null);
    assert.equal(entity.fields?.title, 'Initial Draft Title');
    assert.equal(entity.fields?.summary, 'Not published yet');

    const adminGet = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`
    );
    assertStatus(adminGet, 200, 'Admin GET draft entry');
    assert.equal(extractEntity(adminGet.json).fields?.title, 'Initial Draft Title');

    const deliveryGet = await deliveryClient.getEntry(space, id);
    assertErrorEnvelope(deliveryGet, 404);
  });

  test('T1-ENTRY-02: Strict fields vs published_fields isolation between Delivery and Preview APIs', async () => {
    const { id } = await createEntry(plainCtApiId, { title: 'Live V1' }, 'iso');

    // 1. Publish Live V1
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200,
      'Publish V1'
    );

    // 2. Delivery returns Live V1
    const del1 = await deliveryClient.getEntry(space, id);
    assertStatus(del1, 200, 'Delivery GET after V1 publish');
    assert.equal((del1.json?.item || del1.json)?.fields?.title, 'Live V1');

    // 3. PATCH working draft to Draft V2
    const patchRes = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`,
      { json: { fields: { title: 'Draft V2' } } }
    );
    assertStatus(patchRes, 200, 'PATCH working draft to Draft V2');
    const patched = extractEntity(patchRes.json);
    assert.ok(patched.version >= 2, `Expected version >= 2 after PATCH, got ${patched.version}`);

    // 4. Delivery MUST still serve Live V1
    const del2 = await deliveryClient.getEntry(space, id);
    assertStatus(del2, 200, 'Delivery GET while Draft V2 is unpublished');
    assert.equal(
      (del2.json?.item || del2.json)?.fields?.title,
      'Live V1',
      'Delivery API must NOT leak unpublished draft edits'
    );

    // 5. Preview (?preview=1) serves Draft V2
    const prev = await previewClient.getEntry(space, id, { preview: 1 });
    assertStatus(prev, 200, 'Preview GET with Draft V2');
    assert.equal(
      (prev.json?.item || prev.json)?.fields?.title,
      'Draft V2',
      'Preview API must serve latest draft fields'
    );

    // 6. Re-publish & confirm Delivery now serves Draft V2
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200,
      'Re-publish V2'
    );

    const del3 = await deliveryClient.getEntry(space, id);
    assertStatus(del3, 200, 'Delivery GET after V2 re-publish');
    assert.equal((del3.json?.item || del3.json)?.fields?.title, 'Draft V2');
  });

  test('T1-ENTRY-03: Unpublish returns entry to draft (404 Delivery, 200 Preview) and Archive hides from Delivery', async () => {
    const { id } = await createEntry(plainCtApiId, { title: 'Lifecycle Entry' }, 'lifecycle');

    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200
    );

    // 1. Unpublish
    const unpubRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/unpublish`
    );
    assertStatus(unpubRes, 200, 'POST unpublish');
    assert.equal(extractEntity(unpubRes.json).status, 'draft');

    assertErrorEnvelope(await deliveryClient.getEntry(space, id), 404);
    assertStatus(await previewClient.getEntry(space, id, { preview: 1 }), 200, 'Preview GET unpublished');

    // 2. Re-publish then Archive
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200
    );

    const archiveRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/archive`
    );
    assertStatus(archiveRes, 200, 'POST archive');
    assert.equal(extractEntity(archiveRes.json).status, 'archived');

    assertErrorEnvelope(await deliveryClient.getEntry(space, id), 404);
  });

  test('T1-ENTRY-04: Automatic revision snapshots and non-destructive one-click rollback', async () => {
    const { id } = await createEntry(plainCtApiId, { title: 'Rev 1' }, 'rev');

    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200
    );
    assertStatus(
      await adminClient.patch(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`,
        { json: { fields: { title: 'Rev 2' } } }
      ),
      200
    );
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200
    );
    assertStatus(
      await adminClient.patch(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`,
        { json: { fields: { title: 'Rev 3' } } }
      ),
      200
    );

    const revBeforeRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/revisions`
    );
    assertStatus(revBeforeRes, 200, 'GET revisions');
    const revsBefore = extractList(revBeforeRes.json);
    assert.ok(revsBefore.length >= 3, `Expected >= 3 revisions, got ${revsBefore.length}`);

    const versions = new Set(revsBefore.map((r) => r.version));
    assert.ok(versions.has(1), 'Expected revision version 1');
    assert.ok(versions.has(2), 'Expected revision version 2');
    assert.ok(versions.has(3), 'Expected revision version 3');

    const titles = new Set(revsBefore.map((r) => r.fields?.title).filter(Boolean));
    assert.ok(
      titles.size >= 2,
      `Expected distinct revision snapshots, got titles=${JSON.stringify([...titles])}`
    );

    const maxVersionBefore = Math.max(...revsBefore.map((r) => Number(r.version) || 0));

    // Rollback to version 1
    const rollbackRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/revisions/1/rollback`
    );
    assertStatus(rollbackRes, 200, 'POST rollback to version 1');
    const rolled = extractEntity(rollbackRes.json);
    assert.equal(rolled.fields?.title, 'Rev 1', 'Rollback must restore Rev 1 fields');
    assert.ok(
      rolled.version > maxVersionBefore,
      `Expected version to increment past ${maxVersionBefore}, got ${rolled.version}`
    );

    // Non-destructive history check
    const revAfterRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/revisions`
    );
    assertStatus(revAfterRes, 200);
    const revsAfter = extractList(revAfterRes.json);
    assert.ok(
      revsAfter.length > revsBefore.length,
      `Expected revision count to grow after rollback (before=${revsBefore.length}, after=${revsAfter.length})`
    );
  });

  test('T1-ENTRY-05: Scheduled publish via POST /api/internal/cron/publish-scheduled (Authorization: Bearer)', async () => {
    assert.ok(
      cfg.cronSecret,
      'CAIRN_CRON_SECRET env var must be set to run scheduled cron tests'
    );

    const { id } = await createEntry(plainCtApiId, { title: 'Scheduled Publish Item' }, 'sched-pub');
    const pastIso = new Date(Date.now() - 5000).toISOString();

    const schedRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/schedule`,
      { json: { scheduledPublishAt: pastIso } }
    );
    assertStatus(schedRes, 200, 'POST schedule publish');

    const cronClient = createAdminClient(cfg.baseUrl, { csrfMode: 'none' });
    const cronRes = await cronClient.post('/api/internal/cron/publish-scheduled', {
      headers: { Authorization: `Bearer ${cfg.cronSecret}` },
    });
    assertStatus(cronRes, 200, 'POST /api/internal/cron/publish-scheduled (Bearer)');

    assert.ok(
      typeof cronRes.json?.published === 'number' && cronRes.json.published >= 1,
      `Expected cron published >= 1, got ${cronRes.rawText}`
    );
    assert.equal(typeof cronRes.json?.unpublished, 'number', 'Expected numeric unpublished');
    assert.ok(
      typeof cronRes.json?.processedAt === 'string' && !Number.isNaN(Date.parse(cronRes.json.processedAt)),
      `Expected valid ISO processedAt, got ${JSON.stringify(cronRes.json?.processedAt)}`
    );

    const adminCheck = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`
    );
    assertStatus(adminCheck, 200);
    assert.equal(extractEntity(adminCheck.json).status, 'published');

    const deliveryCheck = await deliveryClient.getEntry(space, id);
    assertStatus(deliveryCheck, 200, 'Delivery GET after scheduled publish');
    assert.equal((deliveryCheck.json?.item || deliveryCheck.json)?.fields?.title, 'Scheduled Publish Item');
  });

  test('T1-ENTRY-06: Scheduled unpublish via POST /api/internal/cron/publish-scheduled (X-Cairn-Cron-Secret)', async () => {
    assert.ok(
      cfg.cronSecret,
      'CAIRN_CRON_SECRET env var must be set to run scheduled cron tests'
    );

    const { id } = await createEntry(plainCtApiId, { title: 'Scheduled Unpublish Item' }, 'sched-unpub');
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200
    );
    assertStatus(await deliveryClient.getEntry(space, id), 200, 'Published before scheduled unpublish');

    const pastIso = new Date(Date.now() - 5000).toISOString();
    const schedRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/schedule`,
      { json: { scheduledUnpublishAt: pastIso } }
    );
    assertStatus(schedRes, 200, 'POST schedule unpublish');

    const cronClient = createAdminClient(cfg.baseUrl, { csrfMode: 'none' });
    const cronRes = await cronClient.post('/api/internal/cron/publish-scheduled', {
      headers: { 'X-Cairn-Cron-Secret': cfg.cronSecret },
    });
    assertStatus(cronRes, 200, 'POST /api/internal/cron/publish-scheduled (X-Cairn-Cron-Secret)');

    assert.ok(
      typeof cronRes.json?.unpublished === 'number' && cronRes.json.unpublished >= 1,
      `Expected cron unpublished >= 1, got ${cronRes.rawText}`
    );
    assert.ok(
      typeof cronRes.json?.processedAt === 'string' && !Number.isNaN(Date.parse(cronRes.json.processedAt)),
      'Expected valid ISO processedAt'
    );

    const deliveryAfter = await deliveryClient.getEntry(space, id);
    assertErrorEnvelope(deliveryAfter, 404);
  });

  test('T1-ENTRY-07: Localization en-GB, gd, cy enforces requested -> defaultLocale -> firstAvailable fallback', async () => {
    const { id } = await createEntry(
      locCtApiId,
      {
        title: { 'en-GB': 'Community Pantry', gd: 'Banca Bidhe' },
        note: { gd: 'Gaelic only note' },
      },
      'i18n-fallback'
    );

    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200
    );

    // ?locale=en-GB -> title from en-GB, note falls back to firstAvailable (gd)
    const enRes = await deliveryClient.getEntry(space, id, { locale: 'en-GB' });
    assertStatus(enRes, 200, 'Delivery GET ?locale=en-GB');
    const enItem = enRes.json?.item || enRes.json;
    assert.equal(enItem.fields?.title, 'Community Pantry');
    assert.equal(enItem.fields?.note, 'Gaelic only note');

    // ?locale=gd -> title & note directly from gd
    const gdRes = await deliveryClient.getEntry(space, id, { locale: 'gd' });
    assertStatus(gdRes, 200, 'Delivery GET ?locale=gd');
    const gdItem = gdRes.json?.item || gdRes.json;
    assert.equal(gdItem.fields?.title, 'Banca Bidhe');
    assert.equal(gdItem.fields?.note, 'Gaelic only note');

    // ?locale=cy -> title falls back to defaultLocale (en-GB), note falls back to firstAvailable (gd)
    const cyRes = await deliveryClient.getEntry(space, id, { locale: 'cy' });
    assertStatus(cyRes, 200, 'Delivery GET ?locale=cy');
    const cyItem = cyRes.json?.item || cyRes.json;
    assert.equal(cyItem.fields?.title, 'Community Pantry');
    assert.equal(cyItem.fields?.note, 'Gaelic only note');
  });

  test('T1-ENTRY-08: Wildcard ?locale=* returns full locale map for all localized fields', async () => {
    const { id } = await createEntry(
      locCtApiId,
      {
        title: { 'en-GB': 'Community Pantry', gd: 'Banca Bidhe' },
        note: { gd: 'Gaelic only note' },
      },
      'i18n-wildcard'
    );

    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
      ),
      200
    );

    const res = await deliveryClient.getEntry(space, id, { locale: '*' });
    assertStatus(res, 200, 'Delivery GET ?locale=*');
    const item = res.json?.item || res.json;

    assert.deepEqual(item.fields?.title, {
      'en-GB': 'Community Pantry',
      gd: 'Banca Bidhe',
    });
    assert.deepEqual(item.fields?.note, {
      gd: 'Gaelic only note',
    });
  });
});
