/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area D: Dynamic Content Type Builder (12 Field Types) & 7 UK Charity Blueprints
 *
 * Tests: T1-CT-01 .. T1-CT-07 (7 tests)
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../helpers/config.mjs';
import {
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
import {
  CANONICAL_FIELD_TYPES,
  CANONICAL_BLUEPRINT_IDS,
  createAllTwelveFieldsContentType,
  uniqueApiId,
  uniqueSlug,
} from '../helpers/fixtures.mjs';

const cfg = getConfig();

describe('Tier 1 — Content Types & UK Charity Blueprints', () => {
  const cleanup = createCleanupRegistry();
  let adminClient;
  let space;
  let deliveryClient;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    assert.ok(auth.defaultSpace?.slug, 'Expected default space');
    space = auth.defaultSpace.slug;

    const keys = await createEphemeralApiKeys(adminClient, space, 't1-ct');
    cleanup.add(keys.cleanup, 'cleanup ephemeral API keys');
    deliveryClient = createDeliveryClient(cfg.baseUrl, keys.deliveryKey, { authMode: 'bearer' });
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('T1-CT-01: Create Content Type with all 12 canonical field types and retrieve by UUID and apiId', async () => {
    const apiId = uniqueApiId('all12');
    const payload = createAllTwelveFieldsContentType(apiId, 'All Twelve Field Types');

    const createRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types`,
      { json: payload }
    );
    assertStatus(createRes, 201, 'POST content-type with all 12 field types');
    const created = extractEntity(createRes.json);
    const ctId = extractId(created);
    assert.ok(ctId, `Expected content type UUID: ${createRes.rawText}`);

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(apiId)}`
      );
    }, `delete content type ${apiId}`);

    for (const lookup of [ctId, apiId]) {
      const getRes = await adminClient.get(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(lookup)}`
      );
      assertStatus(getRes, 200, `GET content-type by ${lookup}`);
      const ct = extractEntity(getRes.json);
      assert.equal(ct.apiId ?? ct.api_id, apiId);
      assert.ok(Array.isArray(ct.fields), 'Expected fields array');
      assert.equal(ct.fields.length, 12, `Expected 12 fields, got ${ct.fields.length}`);

      const typesInOrder = ct.fields.map((f) => f.type);
      assert.deepEqual(
        typesInOrder,
        [...CANONICAL_FIELD_TYPES],
        'Expected all 12 canonical field types preserved in order'
      );

      const numField = ct.fields.find((f) => f.type === 'number');
      assert.equal(numField?.validations?.min, 0, 'Expected number min=0 validation preserved');
      assert.equal(numField?.validations?.max, 1000, 'Expected number max=1000 validation preserved');

      const mediaField = ct.fields.find((f) => f.type === 'media');
      assert.equal(
        mediaField?.validations?.requireAltText,
        true,
        'Expected media requireAltText=true validation preserved'
      );

      const selectField = ct.fields.find((f) => f.type === 'select');
      const optionValues = Array.isArray(selectField?.validations?.options)
        ? selectField.validations.options.map((o) => (typeof o === 'string' ? o : o?.value))
        : [];
      assert.ok(
        optionValues.includes('alpha') && optionValues.includes('beta'),
        `Expected select options ['alpha', 'beta', ...], got ${JSON.stringify(selectField?.validations)}`
      );
    }
  });

  test('T1-CT-02: localized and isSingleton toggles persist and publish to Delivery /singletons/:apiId', async () => {
    const apiId = uniqueApiId('singleton_loc');
    const createRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types`,
      {
        json: {
          apiId,
          name: 'Charity Singleton Config',
          description: 'Singleton with mixed localized and non-localized fields',
          isSingleton: true,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: true },
            { id: 'body', name: 'Body', type: 'long_text', required: false, localized: true },
            {
              id: 'charityCode',
              name: 'Charity Code',
              type: 'short_text',
              required: false,
              localized: false,
            },
          ],
        },
      }
    );
    assertStatus(createRes, 201, 'Create singleton content type');
    const ct = extractEntity(createRes.json);
    assert.equal(ct.isSingleton ?? ct.is_singleton, true, 'Expected isSingleton === true');

    const titleField = ct.fields.find((f) => f.id === 'title');
    const bodyField = ct.fields.find((f) => f.id === 'body');
    const codeField = ct.fields.find((f) => f.id === 'charityCode');
    assert.equal(titleField?.localized, true, 'Expected title.localized === true');
    assert.equal(bodyField?.localized, true, 'Expected body.localized === true');
    assert.equal(codeField?.localized, false, 'Expected charityCode.localized === false');

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(apiId)}`
      );
    }, `delete singleton content type ${apiId}`);

    const entryRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries`,
      {
        json: {
          contentType: apiId,
          slug: uniqueSlug('singleton'),
          fields: {
            title: { 'en-GB': 'Forth Charity Profile' },
            body: { 'en-GB': 'Supporting Leith families since 2019.' },
            charityCode: 'SC049812',
          },
        },
      }
    );
    assertStatus(entryRes, 201, 'Create 1st entry for singleton content type');
    const entryId = extractId(entryRes.json);
    assert.ok(entryId, 'Expected singleton entry id');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`
      );
    }, `delete singleton entry ${entryId}`);

    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/publish`
      ),
      200,
      'Publish singleton entry'
    );

    const deliveryRes = await deliveryClient.getSingleton(space, apiId, { locale: 'en-GB' });
    assertStatus(deliveryRes, 200, 'Delivery GET /singletons/:apiId');
    const item = deliveryRes.json?.item || deliveryRes.json;
    assert.equal(item?.sys?.id, entryId, 'Singleton delivery sys.id must match published entry');
    assert.equal(item?.sys?.contentType, apiId);
    assert.equal(item?.fields?.title, 'Forth Charity Profile');
    assert.equal(item?.fields?.charityCode, 'SC049812');
  });

  test('T1-CT-03: Content Type list, PATCH (rename, add field, reorder), and DELETE', async () => {
    const patchApiId = uniqueApiId('ct_patch');
    const delApiId = uniqueApiId('ct_del');

    const payload = createAllTwelveFieldsContentType(patchApiId, 'Original Name');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: payload,
      }),
      201,
      'Create content type for PATCH'
    );
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(patchApiId)}`
      );
    }, `delete patched content type ${patchApiId}`);

    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: delApiId,
          name: 'Unused Deletable Type',
          isSingleton: false,
          fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
        },
      }),
      201,
      'Create unused content type for DELETE'
    );

    // List includes both
    const listRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types`
    );
    assertStatus(listRes, 200, 'GET content-types list');
    const list = extractList(listRes.json);
    assert.ok(list.some((ct) => (ct.apiId ?? ct.api_id) === patchApiId), 'List must include patchApiId');
    assert.ok(list.some((ct) => (ct.apiId ?? ct.api_id) === delApiId), 'List must include delApiId');

    // PATCH: rename, swap first two fields, append 13th field
    const updatedFields = [...payload.fields];
    const [first, second] = updatedFields;
    updatedFields[0] = second;
    updatedFields[1] = first;
    updatedFields.push({
      id: 'charityTag',
      name: 'Charity Tag',
      type: 'short_text',
      required: false,
      localized: false,
    });

    const patchRes = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(patchApiId)}`,
      {
        json: {
          name: 'Renamed Content Type',
          fields: updatedFields,
        },
      }
    );
    assertStatus(patchRes, 200, 'PATCH content-type');

    const refetchRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(patchApiId)}`
    );
    assertStatus(refetchRes, 200, 'GET patched content-type');
    const refetched = extractEntity(refetchRes.json);
    assert.equal(refetched.name, 'Renamed Content Type');
    assert.equal(refetched.fields.length, 13, 'Expected 13 fields after append');
    assert.equal(refetched.fields[0].id, second.id, 'Expected first field reordered');
    assert.equal(refetched.fields[1].id, first.id, 'Expected second field reordered');
    assert.equal(refetched.fields[12].id, 'charityTag', 'Expected 13th appended field');

    // DELETE unused content type
    const delRes = await adminClient.delete(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(delApiId)}`
    );
    assertStatus(delRes, [200, 204], 'DELETE unused content-type');

    const getDeletedRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(delApiId)}`
    );
    assertErrorEnvelope(getDeletedRes, 404);
  });

  test('T1-CT-04: GET .../blueprints lists all 7 canonical UK Charity Blueprints with schemas', async () => {
    const res = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}/blueprints`);
    assertStatus(res, 200, 'GET /blueprints');
    const blueprints = extractList(res.json);

    const byId = new Map(
      blueprints.map((bp) => [bp.id ?? bp.apiId ?? bp.api_id ?? bp.blueprintId, bp])
    );

    for (const expectedId of CANONICAL_BLUEPRINT_IDS) {
      const bp = byId.get(expectedId);
      assert.ok(bp, `Missing canonical UK charity blueprint '${expectedId}' in /blueprints response`);
      assert.ok(
        typeof bp.name === 'string' && bp.name.trim().length > 0,
        `Blueprint '${expectedId}' missing name`
      );
      assert.ok(
        typeof bp.description === 'string' && bp.description.trim().length > 0,
        `Blueprint '${expectedId}' missing description`
      );
      assert.ok(
        Array.isArray(bp.fields) && bp.fields.length > 0,
        `Blueprint '${expectedId}' must declare non-empty fields`
      );
    }
  });

  test('T1-CT-05: POST .../blueprints/event/install installs the event charity blueprint', async () => {
    const installRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/blueprints/event/install`
    );
    assertStatus(installRes, [200, 201], 'Install single blueprint "event"');

    const getRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types/event`
    );
    assertStatus(getRes, 200, 'GET installed event content type');
    const ct = extractEntity(getRes.json);
    assert.equal(ct.apiId ?? ct.api_id, 'event');
    assert.ok(
      Array.isArray(ct.fields) && ct.fields.length >= 3,
      `Expected non-empty event charity fields, got ${JSON.stringify(ct.fields)}`
    );
    const fieldIds = ct.fields.map((f) => f.id);
    assert.ok(fieldIds.includes('title'), `Expected 'title' field on event blueprint; ids=${fieldIds.join(',')}`);
    assert.ok(fieldIds.includes('slug'), `Expected 'slug' field on event blueprint; ids=${fieldIds.join(',')}`);
  });

  test('T1-CT-06: POST .../blueprints/install-all installs all 7 canonical charity apiIds with singleton org_profile', async () => {
    const installAllRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/blueprints/install-all`
    );
    assertStatus(installAllRes, [200, 201], 'POST /blueprints/install-all');

    const listRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types`
    );
    assertStatus(listRes, 200, 'GET content-types after install-all');
    const types = extractList(listRes.json);
    const byApiId = new Map(types.map((ct) => [ct.apiId ?? ct.api_id, ct]));

    for (const id of CANONICAL_BLUEPRINT_IDS) {
      assert.ok(byApiId.has(id), `Expected canonical blueprint content type '${id}' to be installed`);
    }

    const orgProfile = byApiId.get('org_profile');
    assert.equal(
      orgProfile.isSingleton ?? orgProfile.is_singleton,
      true,
      'org_profile blueprint MUST be marked isSingleton === true'
    );
  });

  test('T1-CT-07: Repeated POST .../blueprints/install-all is idempotent with zero duplicate types', async () => {
    // Ensure installed at least once, then invoke a second time
    const firstRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/blueprints/install-all`
    );
    assertStatus(firstRes, [200, 201], 'First install-all');

    const secondRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/blueprints/install-all`
    );
    assertStatus(secondRes, 200, 'Second idempotent install-all must return 200 (never 409/500)');

    const listRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types`
    );
    assertStatus(listRes, 200);
    const canonicalSet = new Set(CANONICAL_BLUEPRINT_IDS);
    const matching = extractList(listRes.json).filter((ct) =>
      canonicalSet.has(ct.apiId ?? ct.api_id)
    );
    assert.equal(
      matching.length,
      7,
      `Expected exact count 7 for canonical blueprints after repeated install-all, got ${matching.length}`
    );
  });
});
