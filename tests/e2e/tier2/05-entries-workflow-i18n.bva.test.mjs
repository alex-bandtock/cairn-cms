/**
 * Tier 2 BVA & Security E2E Tests — Area 5: Entries, Workflow, WCAG Publish, Cron & i18n
 * Test IDs: T2-ENTRY-01 .. T2-ENTRY-07 (7 tests)
 *
 * Opaque-box contract: verifies field schema validation failures, WCAG missing
 * alt-text publish rejection (422) with BOTH recovery paths (altText & isDecorative),
 * cron secret rejection (401), invalid schedule timestamps, invalid revision rollback,
 * invalid locale configs & queries, and exact string-length boundaries.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  createDeliveryClient,
  assertStatus,
  assertErrorEnvelope,
  assertDeliveryCollectionEnvelope,
  assertNoInternalLeak,
  extractEntity,
  extractId,
} from '../helpers/http-client.mjs';
import {
  createValidPngBuffer,
  uniqueApiId,
  uniqueSlug,
} from '../helpers/fixtures.mjs';
import {
  ensureAuthenticatedAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

describe('Tier 2 BVA & Security — 05 Entries, Workflow, WCAG & i18n', () => {
  const cfg = getConfig();
  const cleanup = createCleanupRegistry();
  let adminClient;
  let spaceSlug;
  let spaceBase;
  let validationCtApiId;

  /**
   * Enforce that an invalid entry payload is rejected with 400 or 422 either immediately
   * on draft creation OR upon publish (never accepted through publish!).
   */
  async function assertEntryPayloadRejected(fields, label) {
    const createRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: validationCtApiId, fields },
    });

    if (createRes.status === 400 || createRes.status === 422) {
      assertErrorEnvelope(createRes, [400, 422]);
      return;
    }

    assertStatus(
      createRes,
      [200, 201],
      `${label}: expected 400/422 rejection on create (or 201 draft rejected on publish)`
    );
    const id = extractId(createRes.json);
    assert.ok(id, `${label}: missing entry id on created draft`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(id)}`);
    }, `delete rejected-publish draft ${id}`);

    const pubRes = await adminClient.post(
      `${spaceBase}/entries/${encodeURIComponent(id)}/publish`
    );
    assertErrorEnvelope(pubRes, [400, 422]);
  }

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    spaceSlug = auth.defaultSpace?.slug || cfg.spaceSlug;
    spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;

    validationCtApiId = uniqueApiId('entry_bva');
    const ctRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: validationCtApiId,
        name: 'Entry Validation BVA',
        fields: [
          {
            id: 'title',
            name: 'Title',
            type: 'short_text',
            required: true,
            validations: { maxLength: 50 },
          },
          {
            id: 'summary',
            name: 'Summary',
            type: 'long_text',
            required: false,
          },
          {
            id: 'count',
            name: 'Count',
            type: 'number',
            required: false,
            validations: { min: 1, max: 100 },
          },
          {
            id: 'statusEnum',
            name: 'Status',
            type: 'select',
            required: false,
            validations: {
              options: [
                { value: 'open', label: 'Open' },
                { value: 'closed', label: 'Closed' },
              ],
            },
          },
          {
            id: 'slug',
            name: 'Slug',
            type: 'slug',
            required: false,
          },
          {
            id: 'contactUrl',
            name: 'Contact URL',
            type: 'url_email',
            required: false,
          },
        ],
      },
    });
    assertStatus(ctRes, [200, 201], 'Create validation content type');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(validationCtApiId)}`);
    }, `delete CT ${validationCtApiId}`);
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('T2-ENTRY-01: Schema validation rejects missing required, out-of-range number, invalid enum, slug, and url_email', async () => {
    const invalidPayloads = [
      { label: 'missing required title', fields: { count: 10 } },
      { label: 'number below min (0)', fields: { title: 'Valid Title', count: 0 } },
      { label: 'number above max (101)', fields: { title: 'Valid Title', count: 101 } },
      { label: 'non-numeric number ("NaN")', fields: { title: 'Valid Title', count: 'NaN' } },
      { label: 'invalid select enum', fields: { title: 'Valid Title', statusEnum: 'invalid' } },
      { label: 'invalid slug with spaces', fields: { title: 'Valid Title', slug: 'Has Spaces!' } },
      { label: 'invalid url_email', fields: { title: 'Valid Title', contactUrl: 'not-a-url' } },
    ];

    for (const tc of invalidPayloads) {
      await assertEntryPayloadRejected(tc.fields, tc.label);
    }
  });

  test('T2-ENTRY-02: WCAG missing alt-text blocks publish with 422 and BOTH recovery paths (altText & isDecorative) succeed', async () => {
    const wcagCtApiId = uniqueApiId('wcag_pub');
    const ctRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: wcagCtApiId,
        name: 'WCAG Publish Check',
        fields: [
          { id: 'title', name: 'Title', type: 'short_text', required: true },
          {
            id: 'photo',
            name: 'Photo',
            type: 'media',
            required: true,
            validations: { requireAltText: true },
          },
        ],
      },
    });
    assertStatus(ctRes, [200, 201], 'Create WCAG content type');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(wcagCtApiId)}`);
    }, `delete WCAG CT ${wcagCtApiId}`);

    // Upload Asset 1 & Asset 2 WITHOUT altText (isDecorative: false)
    const up1 = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: createValidPngBuffer(120, 90),
      filename: `${uniqueSlug('wcag-a1')}.png`,
      mimeType: 'image/png',
      fields: { title: 'Missing Alt Asset 1', altText: '', isDecorative: 'false' },
    });
    assertStatus(up1, [200, 201], 'Upload asset 1 without alt text');
    const asset1Id = extractId(up1.json);
    assert.ok(asset1Id, `Missing asset 1 id: ${up1.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/assets/${encodeURIComponent(asset1Id)}`);
    }, `delete asset 1 ${asset1Id}`);

    const up2 = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: createValidPngBuffer(120, 90),
      filename: `${uniqueSlug('wcag-a2')}.png`,
      mimeType: 'image/png',
      fields: { title: 'Missing Alt Asset 2', altText: '', isDecorative: 'false' },
    });
    assertStatus(up2, [200, 201], 'Upload asset 2 without alt text');
    const asset2Id = extractId(up2.json);
    assert.ok(asset2Id, `Missing asset 2 id: ${up2.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/assets/${encodeURIComponent(asset2Id)}`);
    }, `delete asset 2 ${asset2Id}`);

    // --- Recovery Path 1: Add descriptive altText ---
    const e1Res = await adminClient.post(`${spaceBase}/entries`, {
      json: {
        contentType: wcagCtApiId,
        fields: { title: 'Entry Missing Alt #1', photo: { _type: 'asset', id: asset1Id } },
      },
    });
    assertStatus(e1Res, [200, 201], 'Create entry 1 referencing asset 1');
    const entry1Id = extractId(e1Res.json);
    assert.ok(entry1Id, `Missing entry 1 id: ${e1Res.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entry1Id)}`);
    }, `delete entry 1 ${entry1Id}`);

    const pub1Blocked = await adminClient.post(
      `${spaceBase}/entries/${encodeURIComponent(entry1Id)}/publish`
    );
    assertErrorEnvelope(pub1Blocked, 422);

    const fixAltRes = await adminClient.patch(
      `${spaceBase}/assets/${encodeURIComponent(asset1Id)}`,
      { json: { altText: 'Volunteers in Edinburgh' } }
    );
    assertStatus(fixAltRes, 200, 'Patch asset 1 with altText');

    const pub1Ok = await adminClient.post(
      `${spaceBase}/entries/${encodeURIComponent(entry1Id)}/publish`
    );
    assertStatus(pub1Ok, 200, 'Publish entry 1 after adding altText');
    const pub1Entity = extractEntity(pub1Ok.json, ['entry', 'item', 'data']);
    assert.equal(pub1Entity?.status, 'published', 'Entry 1 status must become published');

    // --- Recovery Path 2: Mark asset as isDecorative: true ---
    const e2Res = await adminClient.post(`${spaceBase}/entries`, {
      json: {
        contentType: wcagCtApiId,
        fields: { title: 'Entry Missing Alt #2', photo: { _type: 'asset', id: asset2Id } },
      },
    });
    assertStatus(e2Res, [200, 201], 'Create entry 2 referencing asset 2');
    const entry2Id = extractId(e2Res.json);
    assert.ok(entry2Id, `Missing entry 2 id: ${e2Res.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entry2Id)}`);
    }, `delete entry 2 ${entry2Id}`);

    const pub2Blocked = await adminClient.post(
      `${spaceBase}/entries/${encodeURIComponent(entry2Id)}/publish`
    );
    assertErrorEnvelope(pub2Blocked, 422);

    const fixDecoRes = await adminClient.patch(
      `${spaceBase}/assets/${encodeURIComponent(asset2Id)}`,
      { json: { isDecorative: true } }
    );
    assertStatus(fixDecoRes, 200, 'Patch asset 2 with isDecorative=true');

    const pub2Ok = await adminClient.post(
      `${spaceBase}/entries/${encodeURIComponent(entry2Id)}/publish`
    );
    assertStatus(pub2Ok, 200, 'Publish entry 2 after setting isDecorative=true');
    const pub2Entity = extractEntity(pub2Ok.json, ['entry', 'item', 'data']);
    assert.equal(pub2Entity?.status, 'published', 'Entry 2 status must become published');
  });

  test('T2-ENTRY-03: Missing and invalid cron secrets all return 401 JSON error envelope', async () => {
    const anon = createAdminClient(cfg.baseUrl, { csrfMode: 'none' });

    const noAuth = await anon.post('/api/internal/cron/publish-scheduled');
    assertErrorEnvelope(noAuth, 401);

    const wrongBearer = await anon.post('/api/internal/cron/publish-scheduled', {
      headers: { Authorization: 'Bearer wrong_secret_e2e_invalid' },
    });
    assertErrorEnvelope(wrongBearer, 401);

    const wrongHeader = await anon.post('/api/internal/cron/publish-scheduled', {
      headers: { 'X-Cairn-Cron-Secret': 'wrong_secret_e2e_invalid' },
    });
    assertErrorEnvelope(wrongHeader, 401);

    const emptyBearer = await anon.post('/api/internal/cron/publish-scheduled', {
      headers: { Authorization: 'Bearer ' },
    });
    assertErrorEnvelope(emptyBearer, 401);
  });

  test('T2-ENTRY-04: Malformed and inverted schedule timestamps rejected with 400 or 422', async () => {
    const entryRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: validationCtApiId, fields: { title: 'Schedule BVA Entry' } },
    });
    assertStatus(entryRes, [200, 201], 'Create entry for schedule BVA');
    const entryId = extractId(entryRes.json);
    assert.ok(entryId, `Missing entry id: ${entryRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryId)}`);
    }, `delete schedule entry ${entryId}`);

    const badTs = await adminClient.post(
      `${spaceBase}/entries/${encodeURIComponent(entryId)}/schedule`,
      { json: { scheduledPublishAt: 'not-a-timestamp' } }
    );
    assertErrorEnvelope(badTs, [400, 422]);

    const invertedTs = await adminClient.post(
      `${spaceBase}/entries/${encodeURIComponent(entryId)}/schedule`,
      {
        json: {
          scheduledPublishAt: '2027-06-01T12:00:00Z',
          scheduledUnpublishAt: '2027-05-01T12:00:00Z',
        },
      }
    );
    assertErrorEnvelope(invertedTs, [400, 422]);
  });

  test('T2-ENTRY-05: Rollback to nonexistent or invalid revision versions returns 400/404 and leaves entry intact', async () => {
    const originalTitle = 'Immutable Title Before Bad Rollback';
    const entryRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: validationCtApiId, fields: { title: originalTitle } },
    });
    assertStatus(entryRes, [200, 201], 'Create entry for rollback BVA');
    const entryId = extractId(entryRes.json);
    assert.ok(entryId, `Missing entry id: ${entryRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryId)}`);
    }, `delete rollback entry ${entryId}`);

    for (const badVersion of ['99999', '0', '-1', 'abc']) {
      const rbRes = await adminClient.post(
        `${spaceBase}/entries/${encodeURIComponent(entryId)}/revisions/${encodeURIComponent(badVersion)}/rollback`
      );
      assertErrorEnvelope(rbRes, [400, 404]);
    }

    const checkRes = await adminClient.get(`${spaceBase}/entries/${encodeURIComponent(entryId)}`);
    assertStatus(checkRes, 200, 'Re-fetch entry after failed rollbacks');
    const entity = extractEntity(checkRes.json, ['entry', 'item', 'data']);
    const titleVal =
      typeof entity?.fields?.title === 'object'
        ? Object.values(entity.fields.title)[0]
        : entity?.fields?.title;
    assert.equal(titleVal, originalTitle, 'Entry fields must remain unchanged after failed rollbacks');
  });

  test('T2-ENTRY-06: Invalid space locale configs rejected (400/422) and invalid Delivery locales never 500', async () => {
    const emptyLocales = await adminClient.patch(spaceBase, { json: { locales: [] } });
    assertErrorEnvelope(emptyLocales, [400, 422]);

    const invalidLocaleTag = await adminClient.patch(spaceBase, {
      json: { locales: ['not_valid_locale_12345'] },
    });
    assertErrorEnvelope(invalidLocaleTag, [400, 422]);

    const mismatchDefault = await adminClient.patch(spaceBase, {
      json: { defaultLocale: 'xx-NOT-IN-LOCALES' },
    });
    assertErrorEnvelope(mismatchDefault, [400, 422]);

    const keys = await createEphemeralApiKeys(adminClient, spaceSlug, 'locale-bva');
    cleanup.add(keys.cleanup, 'cleanup locale-bva api keys');
    const delivery = createDeliveryClient(cfg.baseUrl, keys.deliveryKey);

    for (const weirdLocale of ['zz-ZZ', '../../etc/passwd']) {
      const res = await delivery.getEntries(spaceSlug, { locale: weirdLocale });
      assertStatus(res, [200, 400], `Delivery locale='${weirdLocale}' must never 500`);
      if (res.status === 400) {
        assertErrorEnvelope(res, 400);
      } else {
        assertDeliveryCollectionEnvelope(res, { space: spaceSlug });
        assertNoInternalLeak(res);
      }
      assert.ok(!res.rawText.includes('root:x:0:0'), 'Locale query must never leak file contents');
    }
  });

  test('T2-ENTRY-07: Boundary string lengths (exact maxLength=50 vs 51), empty optional field, and nonexistent contentType', async () => {
    // Exact boundary length = 50 -> accepted & publishable
    const exactTitle = 'a'.repeat(50);
    const okRes = await adminClient.post(`${spaceBase}/entries`, {
      json: {
        contentType: validationCtApiId,
        fields: { title: exactTitle, summary: '' },
      },
    });
    assertStatus(okRes, [200, 201], 'Exact maxLength=50 and empty optional long_text must be accepted');
    const okId = extractId(okRes.json);
    assert.ok(okId, `Missing entry id for exact maxLength: ${okRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(okId)}`);
    }, `delete maxLength=50 entry ${okId}`);

    const pubExact = await adminClient.post(
      `${spaceBase}/entries/${encodeURIComponent(okId)}/publish`
    );
    assertStatus(pubExact, 200, 'Exact maxLength=50 entry must publish cleanly');

    // Over boundary length = 51 -> rejected
    const overTitle = 'a'.repeat(51);
    await assertEntryPayloadRejected({ title: overTitle }, 'maxLength + 1 (51 chars)');

    // Nonexistent contentType -> 400 or 404 (never 500)
    const missingCtRes = await adminClient.post(`${spaceBase}/entries`, {
      json: {
        contentType: 'nonexistent_content_type_e2e_999',
        fields: { title: 'Orphan Entry' },
      },
    });
    assertErrorEnvelope(missingCtRes, [400, 404]);
  });
});
