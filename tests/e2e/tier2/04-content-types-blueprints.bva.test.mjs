/**
 * Tier 2 BVA & Security E2E Tests — Area 4: Content Types & UK Charity Blueprints
 * Test IDs: T2-CT-01 .. T2-CT-06 (6 tests)
 *
 * Opaque-box contract: verifies invalid `apiId` formats, unknown field types &
 * duplicate/invalid field keys, singleton second-entry rejection, duplicate `apiId`
 * conflict (409), invalid select options & unknown blueprint ID (404), and
 * nonexistent / in-use Content Type deletion behavior.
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
import { uniqueApiId } from '../helpers/fixtures.mjs';
import {
  ensureAuthenticatedAdmin,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

describe('Tier 2 BVA & Security — 04 Content Types & Blueprints', () => {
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

  test('T2-CT-01: Invalid Content Type apiId formats are all rejected with 400 or 422', async () => {
    const badApiIds = [
      '',
      '123start',
      'Bad Space',
      'UpperCase',
      '../traversal',
      'a'.repeat(100),
    ];

    for (const apiId of badApiIds) {
      const res = await adminClient.post(`${spaceBase}/content-types`, {
        json: {
          apiId,
          name: 'Invalid ApiId Type',
          fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
        },
      });
      assertErrorEnvelope(res, [400, 422]);
    }
  });

  test('T2-CT-02: Unknown field type, duplicate field keys, and invalid field key rejected (400/422)', async () => {
    // (a) Unknown field type
    const unknownTypeRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: uniqueApiId('bad_ftype'),
        name: 'Unknown Field Type',
        fields: [{ id: 'widget', name: 'Widget', type: 'unknown_widget' }],
      },
    });
    assertErrorEnvelope(unknownTypeRes, [400, 422]);

    // (b) Duplicate field keys
    const dupKeyRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: uniqueApiId('dup_fkey'),
        name: 'Duplicate Field Keys',
        fields: [
          { id: 'title', name: 'Title 1', type: 'short_text' },
          { id: 'title', name: 'Title 2', type: 'long_text' },
        ],
      },
    });
    assertErrorEnvelope(dupKeyRes, [400, 422]);

    // (c) Invalid field key
    const badKeyRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: uniqueApiId('bad_fkey'),
        name: 'Invalid Field Key',
        fields: [{ id: 'bad key!', name: 'Bad Key', type: 'short_text' }],
      },
    });
    assertErrorEnvelope(badKeyRes, [400, 422]);
  });

  test('T2-CT-03: Singleton Content Type rejects second entry creation and keeps exact count 1', async () => {
    const singletonApiId = uniqueApiId('singleton_bva');
    const ctRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: singletonApiId,
        name: 'Singleton BVA Type',
        isSingleton: true,
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertStatus(ctRes, [200, 201], 'Create singleton content type');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(singletonApiId)}`);
    }, `delete singleton CT ${singletonApiId}`);

    const entry1Res = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: singletonApiId, fields: { title: 'Singleton Entry #1' } },
    });
    assertStatus(entry1Res, [200, 201], 'Create first singleton entry');
    const entry1Id = extractId(entry1Res.json);
    assert.ok(entry1Id, `Missing entry #1 id: ${entry1Res.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entry1Id)}`);
    }, `delete singleton entry ${entry1Id}`);

    const entry2Res = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: singletonApiId, fields: { title: 'Singleton Entry #2 (Forbidden)' } },
    });
    assertErrorEnvelope(entry2Res, [400, 409, 422]);

    // Confirm exact count is 1 for this singleton content type
    const listRes = await adminClient.get(`${spaceBase}/entries`, {
      query: { contentType: singletonApiId, content_type: singletonApiId },
    });
    assertStatus(listRes, 200, 'List entries for singleton content type');
    const allEntries = extractList(listRes.json, ['entries', 'items', 'data']);
    const matching = allEntries.filter(
      (e) =>
        e.contentType === singletonApiId ||
        e.contentTypeApiId === singletonApiId ||
        e.content_type === singletonApiId ||
        e.sys?.contentType === singletonApiId ||
        e.id === entry1Id
    );
    assert.equal(matching.length, 1, 'Singleton content type must have exactly 1 entry');
  });

  test('T2-CT-04: Duplicate Content Type apiId returns 409 JSON error envelope', async () => {
    const dupApiId = uniqueApiId('dup_test_type');

    const firstRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: dupApiId,
        name: 'Original Content Type',
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertStatus(firstRes, [200, 201], 'Create first CT');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(dupApiId)}`);
    }, `delete CT ${dupApiId}`);

    const secondRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: dupApiId,
        name: 'Duplicate Content Type',
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertErrorEnvelope(secondRes, 409);
  });

  test('T2-CT-05: Empty select options rejected (400/422) and unknown blueprint ID returns 404', async () => {
    // (a) Select field with empty options
    const emptySelectApiId = uniqueApiId('empty_select');
    const selectRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: emptySelectApiId,
        name: 'Empty Select Options',
        fields: [
          {
            id: 'status',
            name: 'Status',
            type: 'select',
            validations: { options: [] },
          },
        ],
      },
    });
    assertErrorEnvelope(selectRes, [400, 422]);

    const checkNotCreated = await adminClient.get(
      `${spaceBase}/content-types/${encodeURIComponent(emptySelectApiId)}`
    );
    assertErrorEnvelope(checkNotCreated, 404);

    // (b) Unknown blueprint ID
    const bpRes = await adminClient.post(`${spaceBase}/blueprints/does_not_exist/install`);
    assertErrorEnvelope(bpRes, 404);
  });

  test('T2-CT-06: Deleting nonexistent CT returns 404; deleting in-use CT handles conflict or cascade cleanly', async () => {
    // (a) Nonexistent CT
    const missingRes = await adminClient.delete(`${spaceBase}/content-types/nonexistent_type_xyz`);
    assertErrorEnvelope(missingRes, 404);

    // (b) In-use CT (has >= 1 entry)
    const inUseApiId = uniqueApiId('in_use_ct');
    const ctRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: inUseApiId,
        name: 'In-Use Deletion Test',
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertStatus(ctRes, [200, 201], 'Create in-use CT');

    const entryRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: inUseApiId, fields: { title: 'Entry Using CT' } },
    });
    assertStatus(entryRes, [200, 201], 'Create entry for in-use CT');
    const entryId = extractId(entryRes.json);
    assert.ok(entryId, `Missing entry id: ${entryRes.rawText}`);

    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryId)}`);
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(inUseApiId)}`);
    }, `cleanup in-use CT ${inUseApiId}`);

    const delRes = await adminClient.delete(
      `${spaceBase}/content-types/${encodeURIComponent(inUseApiId)}`
    );
    assertStatus(delRes, [200, 204, 409], 'Deleting in-use CT must return 409 guard or 200/204 cascade (never 500)');

    if (delRes.status === 409) {
      assertErrorEnvelope(delRes, 409);
      const entryStillExists = await adminClient.get(
        `${spaceBase}/entries/${encodeURIComponent(entryId)}`
      );
      assertStatus(entryStillExists, 200, 'When CT delete returns 409, existing entry must remain retrievable');
    } else {
      const ctGone = await adminClient.get(
        `${spaceBase}/content-types/${encodeURIComponent(inUseApiId)}`
      );
      assertErrorEnvelope(ctGone, 404);
    }
  });
});
