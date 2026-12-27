/**
 * Tier 4 — Pillar 1: Real-World Workload — Forth Community Pantry (SC049812)
 *
 * Strictly opaque-box verification of:
 *   1. Seeded Edinburgh charity integrity (all 7 blueprints, org_profile singleton with
 *      SC049812 & Forth Community Pantry, bilingual en-GB/gd seeded entries with genuine
 *      Scottish Gaelic copy, seeded media WCAG alt-text + WebP transform, clean 0 missing-alt audit).
 *   2. Realistic Winter Food Drive (fundraising_appeal) & Leith Community Supper
 *      (Suipeir Coimhearsnachd Lìte, event) bilingual editorial workflow with Delivery/FTS/Preview
 *      diff verification and unconditional cleanup.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { getConfig } from '../helpers/config.mjs';
import {
  createDeliveryClient,
  assertStatus,
  assertDeliveryCollectionEnvelope,
  extractEntity,
  extractId,
  extractList,
} from '../helpers/http-client.mjs';
import {
  createValidPngBuffer,
  parseWebpInfo,
  createRichTextDoc,
  CANONICAL_BLUEPRINT_IDS,
  uniqueSlug,
} from '../helpers/fixtures.mjs';
import {
  ensureAuthenticatedAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

function getFieldsArray(ct) {
  if (!ct || typeof ct !== 'object') return [];
  if (Array.isArray(ct.fields)) return ct.fields;
  if (Array.isArray(ct.schema?.fields)) return ct.schema.fields;
  return [];
}

function getFieldId(field) {
  return field?.id || field?.key || field?.apiId || field?.name;
}

function maybeLocalized(field, enVal, gdVal) {
  if (field?.localized) {
    return gdVal !== undefined ? { 'en-GB': enVal, gd: gdVal } : { 'en-GB': enVal };
  }
  return enVal;
}

function populateBlueprintFields(ct, { enTitle, gdTitle, enSummary, gdSummary, assetId, runTag }) {
  const fields = getFieldsArray(ct);
  const out = {};
  let titleKey = null;

  for (const field of fields) {
    const key = getFieldId(field);
    if (!key) continue;

    if (!titleKey && field.type === 'short_text') {
      titleKey = key;
      out[key] = maybeLocalized(field, enTitle, gdTitle);
      continue;
    }

    if (field.type === 'media' && assetId) {
      const link = { _type: 'asset', id: assetId };
      const isMultiple = Boolean(field.validations?.multiple ?? field.multiple);
      out[key] = maybeLocalized(field, isMultiple ? [link] : link);
      continue;
    }

    if (field.type === 'slug') {
      out[key] = maybeLocalized(field, uniqueSlug(`${ct.apiId}-${runTag}`));
      continue;
    }

    if (field.type === 'long_text' && (field.required || /summary|excerpt|description/i.test(key))) {
      out[key] = maybeLocalized(field, enSummary, gdSummary);
      continue;
    }

    if (field.type === 'rich_text' && (field.required || /body|description|details|content/i.test(key))) {
      out[key] = maybeLocalized(
        field,
        createRichTextDoc({ heading: enTitle, paragraph: enSummary }),
        createRichTextDoc({ heading: gdTitle, paragraph: gdSummary })
      );
      continue;
    }

    if (!field.required) continue;

    switch (field.type) {
      case 'short_text':
        out[key] = maybeLocalized(field, `Leith ${key} ${runTag}`, `Lìte ${key} ${runTag}`);
        break;
      case 'number': {
        const min = typeof field.validations?.min === 'number' ? field.validations.min : 100;
        const max = typeof field.validations?.max === 'number' ? field.validations.max : undefined;
        let num = Math.max(min, 2500);
        if (typeof max === 'number') {
          num = Math.min(num, max);
        }
        out[key] = maybeLocalized(field, num);
        break;
      }
      case 'boolean':
        out[key] = maybeLocalized(field, true);
        break;
      case 'datetime':
        out[key] = maybeLocalized(field, new Date(Date.now() + 7 * 86400000).toISOString());
        break;
      case 'select': {
        const opts = field.validations?.options || field.options || [];
        const firstOpt =
          Array.isArray(opts) && opts.length > 0
            ? typeof opts[0] === 'string'
              ? opts[0]
              : opts[0]?.value ?? opts[0]?.label ?? 'community'
            : 'community';
        out[key] = maybeLocalized(field, firstOpt);
        break;
      }
      case 'url_email':
        out[key] = maybeLocalized(
          field,
          key.toLowerCase().includes('email')
            ? `pantry.${runTag}@forthpantry.org.uk`
            : `https://forthpantry.org.uk/${runTag}`
        );
        break;
      case 'json':
        out[key] = maybeLocalized(field, { runTag });
        break;
      default:
        break;
    }
  }

  return { fields: out, titleKey };
}

describe('Tier 4 — Pillar 1: Forth Community Pantry (SC049812) Real-World Workload', () => {
  const cfg = getConfig();
  const spaceSlug = cfg.spaceSlug || 'forth-community-pantry';
  const runTag = `t4fp${randomBytes(4).toString('hex')}`;
  const cleanup = createCleanupRegistry();

  let adminClient;
  let keys;
  let deliveryClient;
  let previewClient;
  let contentTypes = [];

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl, { spaceSlug });
    adminClient = auth.client;
    keys = await createEphemeralApiKeys(adminClient, spaceSlug, `t4fp-${runTag}`);
    cleanup.add(() => keys.cleanup(), 'delete ephemeral API keys');
    deliveryClient = createDeliveryClient(cfg.baseUrl, keys.deliveryKey);
    previewClient = createDeliveryClient(cfg.baseUrl, keys.previewKey);
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('1. Seeded Forth Community Pantry has all 7 UK Charity Blueprints and org_profile singleton (SC049812)', async () => {
    const ctRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types`
    );
    assertStatus(ctRes, 200, 'List seeded space content types');
    contentTypes = extractList(ctRes.json);

    const apiIds = new Set(contentTypes.map((ct) => ct.apiId));
    for (const bpId of CANONICAL_BLUEPRINT_IDS) {
      assert.ok(
        apiIds.has(bpId),
        `Seeded Forth Community Pantry space missing blueprint '${bpId}'. Found: ${Array.from(apiIds).join(', ')}`
      );
    }

    const orgProfileCt = contentTypes.find((ct) => ct.apiId === 'org_profile');
    assert.equal(orgProfileCt?.isSingleton, true, 'org_profile must be a singleton');

    const singletonRes = await deliveryClient.getSingleton(spaceSlug, 'org_profile');
    assertStatus(singletonRes, 200, 'Delivery API GET /singletons/org_profile');
    const orgEntry = extractEntity(singletonRes.json);
    const serialized = JSON.stringify(orgEntry?.fields || orgEntry || {});

    assert.ok(
      serialized.includes('SC049812'),
      `org_profile singleton must contain OSCR number SC049812, got: ${serialized.slice(0, 400)}`
    );
    assert.ok(
      serialized.includes('Forth Community Pantry'),
      `org_profile singleton must contain charity name 'Forth Community Pantry', got: ${serialized.slice(0, 400)}`
    );
  });

  test('2. Seeded bilingual (en-GB & gd) collections contain published entries with genuine Scottish Gaelic copy', async () => {
    const collectionTypes = [
      'event',
      'news_story',
      'fundraising_appeal',
      'support_service',
      'team_member',
      'policy_document',
    ];

    let totalPublishedAcrossCollections = 0;
    let distinctGaelicEntries = 0;

    for (const ctApiId of collectionTypes) {
      const enRes = await deliveryClient.getEntries(spaceSlug, {
        content_type: ctApiId,
        locale: 'en-GB',
        limit: 20,
      });
      assertDeliveryCollectionEnvelope(enRes, {
        space: spaceSlug,
        preview: false,
        locale: 'en-GB',
      });

      const gdRes = await deliveryClient.getEntries(spaceSlug, {
        content_type: ctApiId,
        locale: 'gd',
        limit: 20,
      });
      assertDeliveryCollectionEnvelope(gdRes, {
        space: spaceSlug,
        preview: false,
        locale: 'gd',
      });

      assert.ok(
        enRes.json.items.length >= 1,
        `Seeded Forth Community Pantry collection '${ctApiId}' must contain >= 1 published entry, got ${enRes.json.items.length}`
      );
      totalPublishedAcrossCollections += enRes.json.items.length;

      const enById = new Map(enRes.json.items.map((item) => [item.sys.id, item]));
      for (const gdItem of gdRes.json.items) {
        const enItem = enById.get(gdItem.sys.id);
        if (enItem && JSON.stringify(gdItem.fields) !== JSON.stringify(enItem.fields)) {
          distinctGaelicEntries += 1;
        }
      }
    }

    assert.ok(
      totalPublishedAcrossCollections >= 6,
      `Expected seeded Forth Community Pantry collections to contain >= 6 published entries, got ${totalPublishedAcrossCollections}`
    );
    assert.ok(
      distinctGaelicEntries >= 1,
      'Expected at least one seeded entry to contain genuine Scottish Gaelic (gd) copy distinct from en-GB fallback'
    );
  });

  test('3. Seeded media has WCAG alt-text, 0 missing-alt audit baseline, and transforms cleanly to WebP', async () => {
    // Clean baseline WCAG audit (0 missing-alt assets)
    const auditRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/accessibility/audit`
    );
    assertStatus(auditRes, 200, 'GET seeded space accessibility/audit');
    const missingList = extractList(auditRes.json, [
      'missingAltAssets',
      'assets',
      'items',
      'missingAlt',
      'data',
    ]);
    const missingCount =
      typeof auditRes.json?.missingAltCount === 'number'
        ? auditRes.json.missingAltCount
        : missingList.length;
    assert.equal(
      missingCount,
      0,
      `Seeded Forth Community Pantry space must have 0 missing-alt assets, got ${missingCount}: ${JSON.stringify(missingList)}`
    );

    // Inspect seeded Delivery assets
    const assetsRes = await deliveryClient.getAssets(spaceSlug, { limit: 50 });
    assertStatus(assetsRes, 200, 'Delivery API GET /assets');
    const assets = extractList(assetsRes.json);
    assert.ok(assets.length >= 1, 'Seeded space must contain at least one media asset');

    const imageAssets = assets.filter((a) => {
      const mime = String(a.mimeType || a.contentType || a.sys?.mimeType || '').toLowerCase();
      return mime.startsWith('image/');
    });
    assert.ok(imageAssets.length >= 1, 'Seeded space must contain at least one raster image asset');

    for (const img of imageAssets) {
      if (!img.isDecorative) {
        assert.ok(
          typeof img.altText === 'string' && img.altText.trim().length > 0,
          `Every non-decorative seeded image must have WCAG altText; missing on ${JSON.stringify(img)}`
        );
      }
    }

    // Fetch first seeded image via /api/media/:space/:id?w=400&fm=webp
    const firstImg = imageAssets[0];
    const firstImgId = firstImg.id || firstImg.sys?.id;
    assert.ok(firstImgId, `Seeded image asset missing id: ${JSON.stringify(firstImg)}`);

    const webpUrl = `${cfg.baseUrl}/api/media/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(firstImgId)}?w=400&fm=webp`;
    const webpResp = await fetch(webpUrl, { signal: AbortSignal.timeout(cfg.httpTimeoutMs) });
    assert.equal(webpResp.status, 200, `Seeded image WebP transform failed (${webpUrl})`);
    assert.ok(
      (webpResp.headers.get('content-type') || '').toLowerCase().includes('image/webp'),
      `Expected image/webp Content-Type, got '${webpResp.headers.get('content-type')}'`
    );
    const webpBuf = Buffer.from(await webpResp.arrayBuffer());
    const info = parseWebpInfo(webpBuf);
    assert.equal(info.isWebp, true, 'Seeded media WebP response must contain RIFF....WEBP magic bytes');
    assert.ok(info.width > 0 && info.width <= 400, `Expected WebP width <= 400, got ${info.width}`);
  });

  test('4. Realistic editorial workflow: Winter Food Drive & Leith Community Supper (Suipeir Coimhearsnachd Lìte)', async () => {
    // Upload 640x480 PNG banner with WCAG alt text
    const bannerBuf = createValidPngBuffer(640, 480, [43, 91, 68]);
    const bannerAlt = `Winter food parcels stacked at Forth Community Pantry in Leith (${runTag})`;
    const uploadRes = await adminClient.upload(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets`,
      {
        buffer: bannerBuf,
        filename: `winter-pantry-banner-${runTag}.png`,
        mimeType: 'image/png',
        fields: {
          title: `Winter Food Drive Banner ${runTag}`,
          altText: bannerAlt,
        },
      }
    );
    assertStatus(uploadRes, [200, 201], 'Upload Winter Food Drive banner');
    const bannerId = extractId(uploadRes.json);
    assert.ok(bannerId, 'Banner upload must return asset id');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets/${encodeURIComponent(bannerId)}`
      );
    }, `delete banner asset ${bannerId}`);

    const appealCt = contentTypes.find((ct) => ct.apiId === 'fundraising_appeal');
    const eventCt = contentTypes.find((ct) => ct.apiId === 'event');
    assert.ok(appealCt, 'fundraising_appeal blueprint must exist');
    assert.ok(eventCt, 'event blueprint must exist');

    // Create & publish Winter Food Drive (fundraising_appeal)
    const appealEnTitle = `Winter Food Drive ${runTag}`;
    const appealGdTitle = `Iomairt Bìdh a' Gheamhraidh ${runTag}`;
    const appealDraftTitle = `Winter Food Drive — Extended Target ${runTag}`;
    const appealBuilt = populateBlueprintFields(appealCt, {
      enTitle: appealEnTitle,
      gdTitle: appealGdTitle,
      enSummary: `Helping Leith neighbours through winter with fresh groceries (${runTag}).`,
      gdSummary: `A' cuideachadh nàbaidhean Lìte tron gheamhradh le biadh ùr (${runTag}).`,
      assetId: bannerId,
      runTag,
    });

    const createAppealRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries`,
      {
        json: {
          contentType: 'fundraising_appeal',
          contentTypeId: appealCt.id,
          slug: uniqueSlug(`winter-food-drive-${runTag}`),
          fields: appealBuilt.fields,
        },
      }
    );
    assertStatus(createAppealRes, [200, 201], 'Create Winter Food Drive appeal');
    const appealId = extractId(createAppealRes.json);
    assert.ok(appealId, 'Winter Food Drive entry must return id');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(appealId)}`
      );
    }, `delete appeal ${appealId}`);

    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(appealId)}/publish`
      ),
      200,
      'Publish Winter Food Drive'
    );

    // Create & publish Leith Community Supper (event)
    const eventEnTitle = `Leith Community Supper ${runTag}`;
    const eventGdTitle = `Suipeir Coimhearsnachd Lìte ${runTag}`;
    const eventBuilt = populateBlueprintFields(eventCt, {
      enTitle: eventEnTitle,
      gdTitle: eventGdTitle,
      enSummary: `Free hot supper and community welcome in Leith (${runTag}).`,
      gdSummary: `Suipeir theth an-asgaidh agus fàilte choimhearsnachd ann an Lìte (${runTag}).`,
      assetId: bannerId,
      runTag,
    });

    const createEventRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries`,
      {
        json: {
          contentType: 'event',
          contentTypeId: eventCt.id,
          slug: uniqueSlug(`leith-community-supper-${runTag}`),
          fields: eventBuilt.fields,
        },
      }
    );
    assertStatus(createEventRes, [200, 201], 'Create Leith Community Supper event');
    const eventId = extractId(createEventRes.json);
    assert.ok(eventId, 'Leith Community Supper entry must return id');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(eventId)}`
      );
    }, `delete event ${eventId}`);

    assertStatus(
      await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(eventId)}/publish`
      ),
      200,
      'Publish Leith Community Supper'
    );

    // Verify Delivery API serves en-GB & gd variants
    const eventEnRes = await deliveryClient.getEntry(spaceSlug, eventId, { locale: 'en-GB' });
    assertStatus(eventEnRes, 200, 'Delivery API en-GB Leith Community Supper');
    assert.ok(
      JSON.stringify(extractEntity(eventEnRes.json).fields).includes(eventEnTitle),
      'en-GB Delivery entry must contain Leith Community Supper title'
    );

    const eventGdRes = await deliveryClient.getEntry(spaceSlug, eventId, { locale: 'gd' });
    assertStatus(eventGdRes, 200, 'Delivery API gd Suipeir Coimhearsnachd Lìte');
    const eventTitleField = getFieldsArray(eventCt).find(
      (f) => getFieldId(f) === eventBuilt.titleKey
    );
    const expectedGdEvent = eventTitleField?.localized ? eventGdTitle : eventEnTitle;
    assert.ok(
      JSON.stringify(extractEntity(eventGdRes.json).fields).includes(expectedGdEvent),
      `gd Delivery entry must contain '${expectedGdEvent}'`
    );

    // Verify PG FTS q=Leith returns the Leith Community Supper entry
    const ftsRes = await deliveryClient.getEntries(spaceSlug, {
      content_type: 'event',
      q: 'Leith',
      limit: 50,
    });
    assertDeliveryCollectionEnvelope(ftsRes, { space: spaceSlug, preview: false });
    assert.ok(
      ftsRes.json.items.some((item) => item.sys.id === eventId),
      `Delivery FTS q=Leith must return newly published Leith Community Supper (${eventId})`
    );

    // Edit Winter Food Drive draft without publishing -> verify Delivery vs Preview diff
    const appealTitleField = getFieldsArray(appealCt).find(
      (f) => getFieldId(f) === appealBuilt.titleKey
    );
    assert.ok(appealTitleField, 'fundraising_appeal must have a primary short_text title field');
    const appealTitleKey = getFieldId(appealTitleField);

    const updatedAppealFields = {
      ...appealBuilt.fields,
      [appealTitleKey]: maybeLocalized(
        appealTitleField,
        appealDraftTitle,
        `Iomairt Bìdh Leudaichte ${runTag}`
      ),
    };
    assertStatus(
      await adminClient.patch(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(appealId)}`,
        { json: { fields: updatedAppealFields } }
      ),
      200,
      'Patch Winter Food Drive draft without publishing'
    );

    const appealLive = await deliveryClient.getEntry(spaceSlug, appealId, { locale: 'en-GB' });
    assertStatus(appealLive, 200, 'Delivery API Winter Food Drive after draft edit');
    assert.equal(
      extractEntity(appealLive.json).fields?.[appealTitleKey],
      appealEnTitle,
      'Delivery API must continue serving published Winter Food Drive title'
    );

    const appealPreview = await previewClient.getEntry(spaceSlug, appealId, {
      locale: 'en-GB',
      preview: 1,
    });
    assertStatus(appealPreview, 200, 'Preview API Winter Food Drive after draft edit');
    assert.equal(
      extractEntity(appealPreview.json).fields?.[appealTitleKey],
      appealDraftTitle,
      'Preview API (?preview=1) must serve updated draft title'
    );
  });
});
