/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area G: Delivery & Preview REST API (Auth, Filtering, Sorting, FTS, Pagination, Includes, Preview)
 *
 * Tests: T1-DELIVERY-01 .. T1-DELIVERY-08 (8 tests)
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../helpers/config.mjs';
import {
  createDeliveryClient,
  assertStatus,
  assertDeliveryCollectionEnvelope,
  assertEntryLink,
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
  createValidPngBuffer,
  uniqueApiId,
  uniqueSlug,
} from '../helpers/fixtures.mjs';

const cfg = getConfig();

describe('Tier 1 — Delivery & Preview REST API', () => {
  const cleanup = createCleanupRegistry();
  let adminClient;
  let space;
  let deliveryKey;
  let previewKey;
  let deliveryBearer;
  let deliveryQuery;
  let previewClient;

  let serviceCtApiId;
  let singletonCtApiId;
  let chainCtApiId;

  let seededServices = [];
  let singletonEntryId;
  let assetCId;
  let entryDId;
  let entryBId;
  let entryAId;
  let draftOnlyId;
  let publishedWithPendingDraftId;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    assert.ok(auth.defaultSpace?.slug, 'Expected default space');
    space = auth.defaultSpace.slug;

    const keys = await createEphemeralApiKeys(adminClient, space, 't1-delivery');
    cleanup.add(keys.cleanup, 'cleanup ephemeral API keys');
    deliveryKey = keys.deliveryKey;
    previewKey = keys.previewKey;

    deliveryBearer = createDeliveryClient(cfg.baseUrl, deliveryKey, { authMode: 'bearer' });
    deliveryQuery = createDeliveryClient(cfg.baseUrl, deliveryKey, { authMode: 'query' });
    previewClient = createDeliveryClient(cfg.baseUrl, previewKey, { authMode: 'bearer' });

    // 1. Service content type for filter/sort/FTS/pagination/preview tests
    serviceCtApiId = uniqueApiId('deliv_svc');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: serviceCtApiId,
          name: 'Delivery Service Fixture',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
            {
              id: 'category',
              name: 'Category',
              type: 'select',
              required: false,
              localized: false,
              validations: {
                options: [
                  { value: 'food', label: 'Food' },
                  { value: 'housing', label: 'Housing' },
                  { value: 'health', label: 'Health' },
                ],
              },
            },
            { id: 'priority', name: 'Priority', type: 'number', required: false, localized: false },
            { id: 'slug', name: 'Slug', type: 'slug', required: false, localized: false },
          ],
        },
      }),
      201,
      'Create service content type'
    );
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(serviceCtApiId)}`
      );
    }, `delete content type ${serviceCtApiId}`);

    // Seed 4 published services with slight spacing so createdAt is ordered
    const specs = [
      { title: 'Leith Pantry', category: 'food', priority: 10, slug: uniqueSlug('leith-pantry') },
      { title: 'Gorgie Hub', category: 'housing', priority: 20, slug: uniqueSlug('gorgie-hub') },
      {
        title: 'Morningside Clinic',
        category: 'health',
        priority: 30,
        slug: uniqueSlug('morningside-clinic'),
      },
      {
        title: 'Portobello Kitchen',
        category: 'food',
        priority: 40,
        slug: uniqueSlug('portobello-kitchen'),
      },
    ];

    for (const spec of specs) {
      const createRes = await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries`,
        {
          json: {
            contentType: serviceCtApiId,
            slug: spec.slug,
            fields: {
              title: spec.title,
              category: spec.category,
              priority: spec.priority,
              slug: spec.slug,
            },
          },
        }
      );
      assertStatus(createRes, 201, `Create seeded entry ${spec.title}`);
      const id = extractId(createRes.json);
      assert.ok(id);
      cleanup.add(async () => {
        await adminClient.delete(
          `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`
        );
      }, `delete entry ${id}`);

      assertStatus(
        await adminClient.post(
          `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
        ),
        200,
        `Publish seeded entry ${spec.title}`
      );

      seededServices.push({ ...spec, id });
      await new Promise((r) => setTimeout(r, 20));
    }

    // 2. Singleton content type + published entry
    singletonCtApiId = uniqueApiId('deliv_sgl');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: singletonCtApiId,
          name: 'Delivery Singleton Fixture',
          isSingleton: true,
          fields: [
            { id: 'headline', name: 'Headline', type: 'short_text', required: true, localized: false },
          ],
        },
      }),
      201
    );
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(singletonCtApiId)}`
      );
    }, `delete singleton ct ${singletonCtApiId}`);

    const sglEntryRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries`,
      {
        json: {
          contentType: singletonCtApiId,
          slug: uniqueSlug('sgl'),
          fields: { headline: 'Edinburgh Charity Directory' },
        },
      }
    );
    assertStatus(sglEntryRes, 201);
    singletonEntryId = extractId(sglEntryRes.json);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(singletonEntryId)}`
      );
    }, `delete singleton entry ${singletonEntryId}`);
    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(singletonEntryId)}/publish`
      ),
      200
    );

    // 3. Asset C + Reference chain A -> B -> (D, Asset C)
    const assetRes = await adminClient.upload(
      `/api/admin/spaces/${encodeURIComponent(space)}/assets`,
      {
        buffer: createValidPngBuffer(200, 150),
        filename: 'chain-asset-c.png',
        mimeType: 'image/png',
        fields: { title: 'Chain Asset C', altText: 'Volunteers preparing community boxes' },
      }
    );
    assertStatus(assetRes, 201, 'Upload Asset C');
    assetCId = extractId(assetRes.json);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(assetCId)}`
      );
    }, `delete Asset C ${assetCId}`);

    chainCtApiId = uniqueApiId('deliv_chain');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: chainCtApiId,
          name: 'Delivery Reference Chain',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
            { id: 'ref', name: 'Referenced Entry', type: 'reference', required: false, localized: false },
            { id: 'photo', name: 'Photo', type: 'media', required: false, localized: false },
          ],
        },
      }),
      201
    );
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(chainCtApiId)}`
      );
    }, `delete chain ct ${chainCtApiId}`);

    const makeChainEntry = async (fields, prefix) => {
      const r = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
        json: { contentType: chainCtApiId, slug: uniqueSlug(prefix), fields },
      });
      assertStatus(r, 201);
      const id = extractId(r.json);
      cleanup.add(async () => {
        await adminClient.delete(
          `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`
        );
      }, `delete chain entry ${id}`);
      assertStatus(
        await adminClient.post(
          `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
        ),
        200
      );
      return id;
    };

    entryDId = await makeChainEntry({ title: 'Leaf Entry D' }, 'chain-d');
    entryBId = await makeChainEntry(
      {
        title: 'Middle Entry B',
        ref: { _type: 'entry', id: entryDId },
        photo: { _type: 'asset', id: assetCId },
      },
      'chain-b'
    );
    entryAId = await makeChainEntry(
      {
        title: 'Root Entry A',
        ref: { _type: 'entry', id: entryBId },
      },
      'chain-a'
    );

    // 4. Draft-only entry & published entry with pending draft edit (in separate preview-only content type or chainCt)
    const draftRes = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
      json: {
        contentType: chainCtApiId,
        slug: uniqueSlug('draft-only'),
        fields: { title: 'Unpublished Draft Entry' },
      },
    });
    assertStatus(draftRes, 201);
    draftOnlyId = extractId(draftRes.json);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(draftOnlyId)}`
      );
    }, `delete draft-only entry ${draftOnlyId}`);

    const pubDraftRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries`,
      {
        json: {
          contentType: chainCtApiId,
          slug: uniqueSlug('pub-pending'),
          fields: { title: 'Published Original Title' },
        },
      }
    );
    assertStatus(pubDraftRes, 201);
    publishedWithPendingDraftId = extractId(pubDraftRes.json);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(publishedWithPendingDraftId)}`
      );
    }, `delete pub-pending entry ${publishedWithPendingDraftId}`);

    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(publishedWithPendingDraftId)}/publish`
      ),
      200
    );
    assertStatus(
      await adminClient.patch(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(publishedWithPendingDraftId)}`,
        { json: { fields: { title: 'Pending Draft Revision' } } }
      ),
      200
    );
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('T1-DELIVERY-01: Delivery auth (Bearer & ?access_token=) returns canonical collection envelope', async () => {
    const entriesBearer = await deliveryBearer.getEntries(space, { content_type: serviceCtApiId });
    assertDeliveryCollectionEnvelope(entriesBearer, { space, preview: false });
    assert.equal(entriesBearer.json.total, 4);

    const ctsRes = await deliveryBearer.getContentTypes(space);
    assertStatus(ctsRes, 200, 'Delivery GET /content-types');
    assert.ok(extractList(ctsRes.json).length >= 1, 'Expected non-empty content types list');

    const assetsRes = await deliveryBearer.getAssets(space);
    assertStatus(assetsRes, 200, 'Delivery GET /assets');
    assert.ok(extractList(assetsRes.json).length >= 1, 'Expected non-empty assets list');

    const entriesQuery = await deliveryQuery.getEntries(space, { content_type: serviceCtApiId });
    assertDeliveryCollectionEnvelope(entriesQuery, { space, preview: false });
    assert.equal(entriesQuery.json.total, 4);
  });

  test('T1-DELIVERY-02: Single entry, by-slug, singleton, content-type, and asset Delivery endpoints', async () => {
    const firstService = seededServices[0];

    const entryRes = await deliveryBearer.getEntry(space, firstService.id);
    assertStatus(entryRes, 200, 'Delivery GET /entries/:id');
    const entryItem = entryRes.json?.item || entryRes.json;
    assert.equal(entryItem?.sys?.id, firstService.id);
    assert.equal(entryItem?.fields?.title, firstService.title);

    const bySlugRes = await deliveryBearer.getEntryBySlug(space, serviceCtApiId, firstService.slug);
    assertStatus(bySlugRes, 200, 'Delivery GET /by-slug/:contentType/:slug');
    const slugItem = bySlugRes.json?.item || bySlugRes.json;
    assert.equal(slugItem?.sys?.id, firstService.id);
    assert.equal(slugItem?.sys?.slug, firstService.slug);

    const sglRes = await deliveryBearer.getSingleton(space, singletonCtApiId);
    assertStatus(sglRes, 200, 'Delivery GET /singletons/:apiId');
    const sglItem = sglRes.json?.item || sglRes.json;
    assert.equal(sglItem?.sys?.id, singletonEntryId);
    assert.equal(sglItem?.fields?.headline, 'Edinburgh Charity Directory');

    const ctRes = await deliveryBearer.getContentType(space, serviceCtApiId);
    assertStatus(ctRes, 200, 'Delivery GET /content-types/:apiId');
    const ctObj = extractEntity(ctRes.json);
    assert.equal(ctObj?.apiId ?? ctObj?.api_id, serviceCtApiId);

    const assetRes = await deliveryBearer.getAsset(space, assetCId);
    assertStatus(assetRes, 200, 'Delivery GET /assets/:id');
    const assetObj = extractEntity(assetRes.json);
    assert.equal(assetObj?.sys?.id ?? assetObj?.id, assetCId);
    assert.ok(
      typeof assetObj?.url === 'string' && assetObj.url.includes(`/api/media/${space}/${assetCId}`),
      `Expected asset url containing /api/media/${space}/${assetCId}, got ${JSON.stringify(assetObj)}`
    );
    assert.equal(
      assetObj?.altText ?? assetObj?.alt_text,
      'Volunteers preparing community boxes'
    );
  });

  test('T1-DELIVERY-03: Complete filter operator matrix (=, eq, ne, gt, gte, lt, lte, in, contains)', async () => {
    const queryPriorities = async (params) => {
      const res = await deliveryBearer.getEntries(space, {
        content_type: serviceCtApiId,
        ...params,
      });
      assertDeliveryCollectionEnvelope(res, { space, preview: false });
      return res.json.items.map((i) => i.fields.priority).sort((a, b) => a - b);
    };

    const queryTitles = async (params) => {
      const res = await deliveryBearer.getEntries(space, {
        content_type: serviceCtApiId,
        ...params,
      });
      assertDeliveryCollectionEnvelope(res, { space, preview: false });
      return res.json.items.map((i) => i.fields.title).sort();
    };

    assert.deepEqual(await queryPriorities({ 'fields.category': 'food' }), [10, 40]);
    assert.deepEqual(await queryPriorities({ 'fields.priority[eq]': 20 }), [20]);
    assert.deepEqual(await queryPriorities({ 'fields.category[ne]': 'food' }), [20, 30]);
    assert.deepEqual(await queryPriorities({ 'fields.priority[gt]': 20 }), [30, 40]);
    assert.deepEqual(await queryPriorities({ 'fields.priority[gte]': 20 }), [20, 30, 40]);
    assert.deepEqual(await queryPriorities({ 'fields.priority[lt]': 30 }), [10, 20]);
    assert.deepEqual(await queryPriorities({ 'fields.priority[lte]': 30 }), [10, 20, 30]);
    assert.deepEqual(await queryPriorities({ 'fields.category[in]': 'housing,health' }), [20, 30]);
    assert.deepEqual(await queryTitles({ 'fields.title[contains]': 'Pantry' }), ['Leith Pantry']);
  });

  test('T1-DELIVERY-04: Sorting via order=fields.priority, -fields.priority, and -sys.createdAt', async () => {
    const ascRes = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      order: 'fields.priority',
    });
    assertDeliveryCollectionEnvelope(ascRes, { space, preview: false });
    assert.deepEqual(
      ascRes.json.items.map((i) => i.fields.priority),
      [10, 20, 30, 40]
    );

    const descRes = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      order: '-fields.priority',
    });
    assertDeliveryCollectionEnvelope(descRes, { space, preview: false });
    assert.deepEqual(
      descRes.json.items.map((i) => i.fields.priority),
      [40, 30, 20, 10]
    );

    const createdRes = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      order: '-sys.createdAt',
    });
    assertDeliveryCollectionEnvelope(createdRes, { space, preview: false });
    assert.equal(createdRes.json.items.length, 4);
    const timestamps = createdRes.json.items.map((i) => Date.parse(i.sys.createdAt));
    for (let idx = 0; idx < timestamps.length; idx += 1) {
      assert.ok(!Number.isNaN(timestamps[idx]), 'Expected valid ISO sys.createdAt');
      if (idx > 0) {
        assert.ok(
          timestamps[idx - 1] >= timestamps[idx],
          `Expected descending sys.createdAt order: ${JSON.stringify(createdRes.json.items.map((i) => i.sys.createdAt))}`
        );
      }
    }
  });

  test('T1-DELIVERY-05: PostgreSQL Full-Text Search (q) matches relevant entries and returns empty for nonexistent token', async () => {
    const q1 = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      q: 'Pantry',
    });
    assertDeliveryCollectionEnvelope(q1, { space, preview: false });
    const titles1 = q1.json.items.map((i) => i.fields.title);
    assert.ok(titles1.includes('Leith Pantry'), `Expected 'Leith Pantry' in FTS results: ${JSON.stringify(titles1)}`);
    assert.ok(!titles1.includes('Gorgie Hub'), 'FTS q=Pantry must exclude Gorgie Hub');

    const q2 = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      q: 'Leith Pantry',
    });
    assertDeliveryCollectionEnvelope(q2, { space, preview: false });
    const titles2 = q2.json.items.map((i) => i.fields.title);
    assert.ok(titles2.includes('Leith Pantry'), `Expected 'Leith Pantry' for q='Leith Pantry'`);
    assert.ok(!titles2.includes('Gorgie Hub'));

    const qNone = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      q: 'zznonexistenttoken987',
    });
    assertDeliveryCollectionEnvelope(qNone, { space, preview: false });
    assert.equal(qNone.json.items.length, 0);
    assert.equal(qNone.json.total, 0);
  });

  test('T1-DELIVERY-06: Pagination via limit and skip reports accurate total and disjoint slices', async () => {
    const p1 = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      order: 'fields.priority',
      limit: 2,
      skip: 0,
    });
    assertDeliveryCollectionEnvelope(p1, { space, preview: false });
    assert.equal(p1.json.total, 4);
    assert.equal(p1.json.skip, 0);
    assert.equal(p1.json.limit, 2);
    assert.equal(p1.json.items.length, 2);
    assert.deepEqual(
      p1.json.items.map((i) => i.fields.priority),
      [10, 20]
    );

    const p2 = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      order: 'fields.priority',
      limit: 2,
      skip: 2,
    });
    assertDeliveryCollectionEnvelope(p2, { space, preview: false });
    assert.equal(p2.json.total, 4);
    assert.equal(p2.json.skip, 2);
    assert.equal(p2.json.limit, 2);
    assert.equal(p2.json.items.length, 2);
    assert.deepEqual(
      p2.json.items.map((i) => i.fields.priority),
      [30, 40]
    );

    const p1Ids = new Set(p1.json.items.map((i) => i.sys.id));
    for (const item of p2.json.items) {
      assert.ok(!p1Ids.has(item.sys.id), 'Page 2 items must be disjoint from Page 1');
    }

    const p3 = await deliveryBearer.getEntries(space, {
      content_type: serviceCtApiId,
      order: 'fields.priority',
      limit: 2,
      skip: 4,
    });
    assertDeliveryCollectionEnvelope(p3, { space, preview: false });
    assert.equal(p3.json.total, 4);
    assert.equal(p3.json.items.length, 0);
  });

  test('T1-DELIVERY-07: Reference and asset link resolution respects include=0, include=1, and include=2 depths', async () => {
    // include=0: no nested includes
    const inc0 = await deliveryBearer.getEntry(space, entryAId, { include: 0 });
    assertStatus(inc0, 200, 'Delivery GET with include=0');
    const itemA0 = inc0.json?.item || inc0.json;
    assertEntryLink(itemA0.fields?.ref);
    assert.equal(itemA0.fields.ref.id, entryBId);
    assert.equal(inc0.json?.includes?.entries?.[entryBId], undefined, 'include=0 must not include Entry B');
    assert.equal(inc0.json?.includes?.entries?.[entryDId], undefined, 'include=0 must not include Entry D');

    // include=1: B included, D not included
    const inc1 = await deliveryBearer.getEntry(space, entryAId, { include: 1 });
    assertStatus(inc1, 200, 'Delivery GET with include=1');
    assert.ok(inc1.json?.includes?.entries?.[entryBId], 'include=1 must include Entry B');
    assert.equal(
      inc1.json?.includes?.entries?.[entryDId],
      undefined,
      'include=1 must NOT resolve 2nd-hop Entry D'
    );

    // include=2: B, D, and Asset C all resolved
    const inc2 = await deliveryBearer.getEntry(space, entryAId, { include: 2 });
    assertStatus(inc2, 200, 'Delivery GET with include=2');
    assert.ok(inc2.json?.includes?.entries?.[entryBId], 'include=2 must include Entry B');
    assert.ok(inc2.json?.includes?.entries?.[entryDId], 'include=2 must include 2nd-hop Entry D');
    const incAssetC = inc2.json?.includes?.assets?.[assetCId];
    assert.ok(incAssetC, 'include=2 must include Asset C referenced by Entry B');
    assert.ok(
      typeof incAssetC.url === 'string' && incAssetC.url.endsWith(`/api/media/${space}/${assetCId}`),
      `Expected Asset C url ending with /api/media/${space}/${assetCId}, got '${incAssetC.url}'`
    );
    assert.equal(
      incAssetC.altText ?? incAssetC.alt_text,
      'Volunteers preparing community boxes'
    );
  });

  test('T1-DELIVERY-08: Preview API key with ?preview=1 returns draft-only entries and pending draft edits', async () => {
    const colRes = await previewClient.getEntries(space, {
      content_type: chainCtApiId,
      preview: 1,
    });
    assertDeliveryCollectionEnvelope(colRes, { space, preview: true });

    const byId = new Map(colRes.json.items.map((i) => [i.sys.id, i]));
    assert.ok(
      byId.has(draftOnlyId),
      'Preview collection must include draft-only entry'
    );
    assert.equal(byId.get(draftOnlyId).fields?.title, 'Unpublished Draft Entry');

    assert.ok(
      byId.has(publishedWithPendingDraftId),
      'Preview collection must include published entry with pending draft edit'
    );
    assert.equal(
      byId.get(publishedWithPendingDraftId).fields?.title,
      'Pending Draft Revision',
      'Preview API must serve pending draft fields rather than stale published_fields'
    );

    const singleDraftRes = await previewClient.getEntry(space, draftOnlyId, { preview: 1 });
    assertStatus(singleDraftRes, 200, 'Preview GET single draft entry');
    const singleDraft = singleDraftRes.json?.item || singleDraftRes.json;
    assert.equal(singleDraft?.sys?.id, draftOnlyId);
    assert.equal(singleDraft?.fields?.title, 'Unpublished Draft Entry');
  });
});
