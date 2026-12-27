/**
 * Tier 3 — Workflow A: Full Editorial, Integration & Lifecycle Chain
 *
 * Cross-feature pairs covered (strictly opaque-box):
 *   Blueprints (install-all idempotency) x Media (640x480 PNG + WCAG alt) x
 *   References x Localization (en-GB / gd) x Local HMAC-SHA256 Webhooks x
 *   Delivery/Preview API (include=2, locale=gd, PG FTS + negative control) x
 *   Built @cairn-cms/sdk (hydration, renderRichTextToHtml, getImageUrl WebP) x
 *   Built @cairn-cms/cli (`cairn typegen` + `tsc --noEmit --strict`) x
 *   Draft/Live isolation x Revision Rollback x Scheduled Unpublish + Cron endpoint.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { randomBytes } from 'node:crypto';

import { getConfig, resolveRepoPath } from '../helpers/config.mjs';
import {
  createDeliveryClient,
  assertStatus,
  assertErrorEnvelope,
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
import { startWebhookReceiver, verifyCairnSignature } from '../helpers/webhook-receiver.mjs';
import {
  loadBuiltSdk,
  resolveBuiltCli,
  compileTypeScriptInTempDir,
} from '../helpers/process-utils.mjs';
import {
  ensureAuthenticatedAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
  pollUntil,
} from '../helpers/bootstrap.mjs';

/**
 * Helper to extract an array of field definitions from a content type entity.
 */
function getFieldsArray(contentType) {
  if (!contentType || typeof contentType !== 'object') return [];
  if (Array.isArray(contentType.fields)) return contentType.fields;
  if (Array.isArray(contentType.schema?.fields)) return contentType.schema.fields;
  return [];
}

/**
 * Resolve the canonical identifier of a FieldDefinition (`id` per OpenAPI 3.1).
 */
function getFieldId(field) {
  return field?.id || field?.key || field?.apiId || field?.name;
}

/**
 * Wrap a value in a locale map when the field is localized.
 */
function maybeLocalized(field, enVal, gdVal) {
  if (field?.localized) {
    return gdVal !== undefined ? { 'en-GB': enVal, gd: gdVal } : { 'en-GB': enVal };
  }
  return enVal;
}

/**
 * Populate all required fields of a content type dynamically so blueprint schemas match 100%.
 */
function buildFieldsForContentType(contentType, overrides = {}, runTag = 'e2e') {
  const fields = getFieldsArray(contentType);
  const payload = {};

  for (const field of fields) {
    const key = getFieldId(field);
    if (!key) continue;

    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      payload[key] = overrides[key];
      continue;
    }

    if (!field.required) continue;

    const type = field.type;
    switch (type) {
      case 'short_text':
        payload[key] = maybeLocalized(
          field,
          `Cairn ${key} ${runTag}`,
          `Cairn ${key} Gàidhlig ${runTag}`
        );
        break;
      case 'long_text':
        payload[key] = maybeLocalized(
          field,
          `Long summary for ${key} (${runTag}).`,
          `Geàrr-chunntas ${key} (${runTag}).`
        );
        break;
      case 'rich_text':
        payload[key] = maybeLocalized(
          field,
          createRichTextDoc({ heading: `Section ${key}`, paragraph: `Body for ${runTag}.` }),
          createRichTextDoc({ heading: `Earrann ${key}`, paragraph: `Teacsa ${runTag}.` })
        );
        break;
      case 'slug':
        payload[key] = maybeLocalized(field, uniqueSlug(`${key}-${runTag}`));
        break;
      case 'number': {
        const min = typeof field.validations?.min === 'number' ? field.validations.min : 10;
        const max = typeof field.validations?.max === 'number' ? field.validations.max : undefined;
        let num = Math.max(min, 10);
        if (typeof max === 'number') {
          num = Math.min(num, max);
        }
        payload[key] = maybeLocalized(field, num);
        break;
      }
      case 'boolean':
        payload[key] = maybeLocalized(field, true);
        break;
      case 'datetime':
        payload[key] = maybeLocalized(field, new Date(Date.now() + 86400000).toISOString());
        break;
      case 'select': {
        const opts = field.validations?.options || field.options || [];
        const firstOpt =
          Array.isArray(opts) && opts.length > 0
            ? typeof opts[0] === 'string'
              ? opts[0]
              : opts[0]?.value ?? opts[0]?.label ?? 'general'
            : 'general';
        payload[key] = maybeLocalized(field, firstOpt);
        break;
      }
      case 'url_email':
        payload[key] = maybeLocalized(
          field,
          key.toLowerCase().includes('email')
            ? `hello.${runTag}@forthpantry.org.uk`
            : `https://forthpantry.org.uk/${runTag}`
        );
        break;
      case 'json':
        payload[key] = maybeLocalized(field, { runTag });
        break;
      default:
        break;
    }
  }

  return payload;
}

/**
 * Inspect `cairn typegen --help` output to detect exact CLI option names dynamically.
 */
function resolveTypegenArgs(helpText, { baseUrl, spaceSlug, token, outFile }) {
  const urlFlag = /--api-url\b/.test(helpText)
    ? '--api-url'
    : /--base-url\b/.test(helpText)
      ? '--base-url'
      : '--url';
  const outFlag = /--output\b/.test(helpText) ? '--output' : '--out';
  const tokenFlag = /--api-key\b/.test(helpText)
    ? '--api-key'
    : /--key\b/.test(helpText) && !/--token\b/.test(helpText)
      ? '--key'
      : '--token';

  return ['typegen', urlFlag, baseUrl, '--space', spaceSlug, tokenFlag, token, outFlag, outFile];
}

/**
 * Convert an apiId like `news_story` into PascalCase `NewsStory`.
 */
function toPascalCase(apiId) {
  return String(apiId)
    .split(/[_-]+/)
    .filter(Boolean)
    .map((part) => part[0].toUpperCase() + part.slice(1))
    .join('');
}

describe('Tier 3 — Workflow A: Full Editorial, Integration & Lifecycle Chain', () => {
  const cfg = getConfig();
  const targetBaseUrl = cfg.webhookTestUrl || cfg.baseUrl;
  const runTag = `t3a${randomBytes(4).toString('hex')}`;
  const cleanup = createCleanupRegistry();

  /** @type {ReturnType<import('../helpers/http-client.mjs').createAdminClient>} */
  let adminClient;
  let spaceSlug = '';
  let contentTypes = [];
  let mainType = null;
  let refType = null;
  let titleField = null;
  let richTextField = null;
  let mediaField = null;
  let refField = null;
  let slugField = null;

  let assetId = '';
  const assetAltText = `Community volunteers sorting fresh fruit in Leith (${runTag})`;
  let refEntryId = '';
  let mainEntryId = '';
  const enTitleOriginal = `Autumn Harvest Appeal ${runTag}`;
  const gdTitleOriginal = `Iomairt Foghair ${runTag} Ghàidhlig`;
  const enTitleDraft = `DRAFT ONLY UPDATED ${runTag}`;
  const gdTitleDraft = `DREACHD ÙR ${runTag}`;

  let keys = null;
  let deliveryClient = null;
  let previewClient = null;

  let webhookReceiver = null;
  let webhookId = '';
  const webhookSecret = `whsec_${randomBytes(16).toString('hex')}`;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(targetBaseUrl);
    adminClient = auth.client;
    assert.ok(auth.defaultSpace, 'Authenticated admin must have an accessible default space');
    spaceSlug = auth.defaultSpace.slug || cfg.spaceSlug;

    // Ensure `gd` locale is enabled on the space so bilingual en-GB/gd payloads are supported
    const spaceRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(spaceSlug)}`);
    assertStatus(spaceRes, 200, 'GET space details');
    const spaceEntity = extractEntity(spaceRes.json);
    const locales = Array.isArray(spaceEntity?.locales) ? spaceEntity.locales : ['en-GB'];
    if (!locales.includes('gd')) {
      const updatedLocales = Array.from(new Set([...locales, 'en-GB', 'gd']));
      const patchRes = await adminClient.patch(`/api/admin/spaces/${encodeURIComponent(spaceSlug)}`, {
        json: { locales: updatedLocales },
      });
      assertStatus(patchRes, 200, 'Enable gd locale on space');
    }
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('A1–A2: Install all 7 UK Charity Blueprints idempotently and inspect schemas', async () => {
    const installPath = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/blueprints/install-all`;

    const firstInstall = await adminClient.post(installPath);
    assertStatus(firstInstall, [200, 201], 'First blueprints/install-all');

    const secondInstall = await adminClient.post(installPath);
    assertStatus(secondInstall, [200, 201], 'Second idempotent blueprints/install-all');

    const ctRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types`
    );
    assertStatus(ctRes, 200, 'List space content types');
    contentTypes = extractList(ctRes.json);

    const apiIds = new Set(contentTypes.map((ct) => ct.apiId));
    for (const expectedId of CANONICAL_BLUEPRINT_IDS) {
      assert.ok(
        apiIds.has(expectedId),
        `Missing canonical UK charity blueprint '${expectedId}'. Found: ${Array.from(apiIds).join(', ')}`
      );
    }

    const orgProfile = contentTypes.find((ct) => ct.apiId === 'org_profile');
    assert.equal(
      orgProfile?.isSingleton,
      true,
      'org_profile blueprint must be marked isSingleton === true'
    );

    // Dynamically pick a blueprint that has media + rich_text + reference (prefer news_story / event)
    const preferredOrder = ['news_story', 'event', 'fundraising_appeal', 'support_service'];
    const orderedTypes = [
      ...preferredOrder.map((id) => contentTypes.find((ct) => ct.apiId === id)).filter(Boolean),
      ...contentTypes.filter((ct) => !preferredOrder.includes(ct.apiId) && !ct.isSingleton),
    ];

    mainType =
      orderedTypes.find((ct) => {
        const fsList = getFieldsArray(ct);
        return (
          fsList.some((f) => f.type === 'media') &&
          fsList.some((f) => f.type === 'rich_text') &&
          fsList.some((f) => f.type === 'reference')
        );
      }) || null;

    // Fallback: if no built-in blueprint combines all 3 simultaneously, create a dedicated workflow type
    if (!mainType) {
      const customApiId = `e2e_story_${runTag}`;
      const createCtRes = await adminClient.post(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types`,
        {
          json: {
            apiId: customApiId,
            name: `E2E Editorial Story ${runTag}`,
            isSingleton: false,
            fields: [
              { id: 'title', name: 'Title', type: 'short_text', required: true, localized: true },
              { id: 'slug', name: 'Slug', type: 'slug', required: true, localized: false },
              { id: 'body', name: 'Body', type: 'rich_text', required: true, localized: true },
              {
                id: 'heroImage',
                name: 'Hero Image',
                type: 'media',
                required: false,
                localized: false,
                validations: { requireAltText: true },
              },
              {
                id: 'author',
                name: 'Author',
                type: 'reference',
                required: false,
                localized: false,
                validations: { allowedContentTypes: ['team_member'] },
              },
            ],
          },
        }
      );
      assertStatus(createCtRes, [200, 201], 'Create fallback workflow content type');
      mainType = extractEntity(createCtRes.json);
      cleanup.add(async () => {
        await adminClient.delete(
          `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types/${encodeURIComponent(customApiId)}`
        );
      }, `delete content-type ${customApiId}`);
    }

    const mainFields = getFieldsArray(mainType);
    titleField =
      mainFields.find((f) => f.type === 'short_text' && f.localized) ||
      mainFields.find((f) => f.type === 'short_text');
    richTextField = mainFields.find((f) => f.type === 'rich_text');
    mediaField = mainFields.find((f) => f.type === 'media');
    refField = mainFields.find((f) => f.type === 'reference');
    slugField = mainFields.find((f) => f.type === 'slug');

    assert.ok(titleField, `Selected main content type '${mainType.apiId}' must have a short_text field`);
    assert.ok(richTextField, `Selected main content type '${mainType.apiId}' must have a rich_text field`);
    assert.ok(mediaField, `Selected main content type '${mainType.apiId}' must have a media field`);
    assert.ok(refField, `Selected main content type '${mainType.apiId}' must have a reference field`);

    const allowedTargets = refField.validations?.allowedContentTypes || [];
    const targetRefApiId =
      Array.isArray(allowedTargets) && allowedTargets.length > 0 ? allowedTargets[0] : 'team_member';
    refType =
      contentTypes.find((ct) => ct.apiId === targetRefApiId) ||
      contentTypes.find((ct) => ct.apiId === 'team_member');
    assert.ok(refType, `Could not resolve referenced content type '${targetRefApiId}'`);
  });

  test('A3: Upload 640x480 PNG with WCAG alt text', async () => {
    const pngBuffer = createValidPngBuffer(640, 480, [43, 91, 68]);
    const uploadRes = await adminClient.upload(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets`,
      {
        buffer: pngBuffer,
        filename: `leith-hero-${runTag}.png`,
        mimeType: 'image/png',
        fields: {
          title: `Leith Pantry Hero ${runTag}`,
          altText: assetAltText,
        },
      }
    );
    assertStatus(uploadRes, [200, 201], 'Upload 640x480 PNG asset');
    const asset = extractEntity(uploadRes.json);
    assetId = extractId(uploadRes.json);
    assert.ok(assetId, `Uploaded asset response missing id: ${uploadRes.rawText}`);
    assert.equal(asset.width, 640, 'Extracted PNG width must be 640');
    assert.equal(asset.height, 480, 'Extracted PNG height must be 480');
    const rawAltText = asset.altText ?? asset.alt_text;
    const resolvedAltText =
      typeof rawAltText === 'string'
        ? rawAltText
        : rawAltText && typeof rawAltText === 'object'
          ? (rawAltText['en-GB'] ?? Object.values(rawAltText)[0] ?? '')
          : '';
    assert.equal(resolvedAltText, assetAltText, 'WCAG altText must persist on uploaded asset');

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets/${encodeURIComponent(assetId)}`
      );
    }, `delete asset ${assetId}`);
  });

  test('A4: Create referenced entry + bilingual main entry and verify draft isolation before publish', async () => {
    // Provision Delivery & Preview API keys early so we verify pre-publish draft isolation
    keys = await createEphemeralApiKeys(adminClient, spaceSlug, `t3a-${runTag}`);
    cleanup.add(() => keys.cleanup(), 'delete ephemeral API keys');
    deliveryClient = createDeliveryClient(targetBaseUrl, keys.deliveryKey);
    previewClient = createDeliveryClient(targetBaseUrl, keys.previewKey);

    // 1. Create & publish referenced entry (e.g., team_member)
    const refFieldsList = getFieldsArray(refType);
    const refPrimaryText = refFieldsList.find((f) => f.type === 'short_text');
    const refOverrides = {};
    if (refPrimaryText) {
      refOverrides[getFieldId(refPrimaryText)] = maybeLocalized(
        refPrimaryText,
        `Mairi MacLeod ${runTag}`,
        `Màiri NicLeòid ${runTag}`
      );
    }
    const refFieldsPayload = buildFieldsForContentType(refType, refOverrides, runTag);

    const createRefRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries`,
      {
        json: {
          contentType: refType.apiId,
          contentTypeId: refType.id,
          slug: uniqueSlug(`mairi-${runTag}`),
          fields: refFieldsPayload,
        },
      }
    );
    assertStatus(createRefRes, [200, 201], `Create referenced ${refType.apiId} entry`);
    refEntryId = extractId(createRefRes.json);
    assert.ok(refEntryId, 'Referenced entry must return id');

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(refEntryId)}`
      );
    }, `delete ref entry ${refEntryId}`);

    const pubRefRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(refEntryId)}/publish`
    );
    assertStatus(pubRefRes, 200, 'Publish referenced entry');

    // 2. Create bilingual main entry (remains draft initially)
    const richDocEn = createRichTextDoc({
      heading: 'Community Update',
      paragraph: `Fresh produce for Leith families ${runTag}.`,
      linkHref: 'https://forthpantry.org.uk',
      linkText: 'Forth Community Pantry',
      items: ['Seasonal fruit boxes', 'Warm soup drop-in'],
    });
    const richDocGd = createRichTextDoc({
      heading: 'Fios Coimhearsnachd',
      paragraph: `Biadh ùr do theaghlaichean Lìte ${runTag}.`,
      linkHref: 'https://forthpantry.org.uk',
      linkText: 'Forth Community Pantry',
      items: ['Bogsaichean mheasan', 'Brot blàth'],
    });

    const assetLink = { _type: 'asset', id: assetId };
    const entryLink = { _type: 'entry', id: refEntryId };
    const mainOverrides = {
      [getFieldId(titleField)]: maybeLocalized(titleField, enTitleOriginal, gdTitleOriginal),
      [getFieldId(richTextField)]: maybeLocalized(richTextField, richDocEn, richDocGd),
      [getFieldId(mediaField)]: maybeLocalized(
        mediaField,
        (mediaField.validations?.multiple ?? mediaField.multiple) ? [assetLink] : assetLink
      ),
      [getFieldId(refField)]: maybeLocalized(
        refField,
        (refField.validations?.multiple ?? refField.multiple) ? [entryLink] : entryLink
      ),
    };
    const mainSlug = uniqueSlug(`autumn-harvest-${runTag}`);
    if (slugField) {
      mainOverrides[getFieldId(slugField)] = maybeLocalized(slugField, mainSlug);
    }

    const mainFieldsPayload = buildFieldsForContentType(mainType, mainOverrides, runTag);

    const createMainRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries`,
      {
        json: {
          contentType: mainType.apiId,
          contentTypeId: mainType.id,
          slug: mainSlug,
          fields: mainFieldsPayload,
        },
      }
    );
    assertStatus(createMainRes, [200, 201], `Create main ${mainType.apiId} entry`);
    const mainEntity = extractEntity(createMainRes.json);
    mainEntryId = extractId(createMainRes.json);
    assert.ok(mainEntryId, 'Main entry must return id');
    assert.equal(mainEntity.status, 'draft', 'New entry must start in draft status');

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(mainEntryId)}`
      );
    }, `delete main entry ${mainEntryId}`);

    // Verify draft is strictly hidden from Delivery API before publish
    const prePublishDelivery = await deliveryClient.getEntry(spaceSlug, mainEntryId);
    assertErrorEnvelope(prePublishDelivery, 404);
  });

  test('A5–A6: Start local HMAC webhook receiver, publish entry, verify X-Cairn-Signature-256 & /deliveries log', async () => {
    webhookReceiver = await startWebhookReceiver({ path: `/cairn-${runTag}` });
    cleanup.add(() => webhookReceiver.close(), 'close local webhook receiver');

    const createWhRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/webhooks`,
      {
        json: {
          name: `E2E T3A ${runTag}`,
          url: webhookReceiver.url,
          secret: webhookSecret,
          events: ['entry.published', 'entry.unpublished'],
          active: true,
        },
      }
    );
    assertStatus(
      createWhRes,
      [200, 201],
      `Register local webhook (${webhookReceiver.url}) — ensure server has WEBHOOK_ALLOW_PRIVATE_URLS=true (or CAIRN_WEBHOOK_TEST_URL)`
    );
    webhookId = extractId(createWhRes.json);
    assert.ok(webhookId, `Webhook creation missing id: ${createWhRes.rawText}`);

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/webhooks/${encodeURIComponent(webhookId)}`
      );
    }, `delete webhook ${webhookId}`);

    // Publish main entry
    const publishRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(mainEntryId)}/publish`
    );
    assertStatus(publishRes, 200, 'Publish main entry');
    const publishedEntity = extractEntity(publishRes.json);
    assert.equal(publishedEntity.status, 'published', 'Entry status must become published');

    // Await webhook delivery on local receiver
    const received = await webhookReceiver.waitForDelivery(
      (d) => d.rawBody.includes(mainEntryId) || d.event.includes('publish'),
      10000
    );

    // Cryptographic HMAC-SHA256 verification using crypto.timingSafeEqual
    const sigCheck = verifyCairnSignature(
      received.rawBodyBuffer,
      received.headers,
      webhookSecret,
      { throwOnFail: true }
    );
    assert.equal(sigCheck.valid, true, 'Webhook HMAC-SHA256 signature must verify');
    assert.match(sigCheck.event, /publish/i, `Unexpected X-Cairn-Event '${sigCheck.event}'`);
    assert.ok(
      received.rawBody.includes(mainEntryId),
      `Webhook payload must reference published entryId ${mainEntryId}`
    );

    // Verify persisted delivery log (poll until PostgreSQL commit completes after HTTP 200)
    const deliveryCheck = await pollUntil(
      async () => {
        const deliveriesRes = await adminClient.get(
          `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/webhooks/${encodeURIComponent(webhookId)}/deliveries`
        );
        assertStatus(deliveriesRes, 200, 'Fetch webhook deliveries log');
        const deliveriesList = extractList(deliveriesRes.json);
        const matched = deliveriesList.find(
          (d) =>
            d.responseStatus === 200 ||
            d.statusCode === 200 ||
            d.status === 'success' ||
            d.success === true
        );
        return matched ? { deliveriesList, matched } : null;
      },
      {
        timeoutMs: 8000,
        intervalMs: 150,
        label: 'webhook /deliveries persisted HTTP 200 record',
      }
    );
    assert.ok(
      deliveryCheck.deliveriesList.length >= 1 && deliveryCheck.matched,
      `Expected persisted successful delivery in /deliveries log, got: ${JSON.stringify(deliveryCheck.deliveriesList.slice(0, 3))}`
    );
  });

  test('A7–A8: Delivery API include=2 + locale=gd + PG FTS q= (plus negative FTS control)', async () => {
    const res = await deliveryClient.getEntries(spaceSlug, {
      content_type: mainType.apiId,
      include: 2,
      locale: 'gd',
      q: runTag,
    });
    assertDeliveryCollectionEnvelope(res, {
      space: spaceSlug,
      preview: false,
      locale: 'gd',
    });

    const item = res.json.items.find((it) => it.sys.id === mainEntryId);
    assert.ok(
      item,
      `Expected main entry ${mainEntryId} in Delivery API FTS results for q=${runTag}`
    );

    const expectedGdTitle = titleField.localized ? gdTitleOriginal : enTitleOriginal;
    assert.equal(
      item.fields[getFieldId(titleField)],
      expectedGdTitle,
      'Delivery API locale=gd must resolve Scottish Gaelic title'
    );

    assert.ok(res.json.includes && typeof res.json.includes === 'object', 'Missing includes object');
    const includedAsset = res.json.includes.assets?.[assetId];
    assert.ok(includedAsset, `includes.assets must contain uploaded asset ${assetId}`);
    assert.equal(includedAsset.altText, assetAltText, 'Included asset must preserve WCAG altText');
    assert.ok(
      typeof includedAsset.url === 'string' && includedAsset.url.includes(`/api/media/`),
      `Included asset url must point to /api/media/, got '${includedAsset.url}'`
    );

    const includedRef = res.json.includes.entries?.[refEntryId];
    assert.ok(includedRef, `includes.entries must contain referenced entry ${refEntryId}`);
    assert.ok(
      JSON.stringify(includedRef.fields).includes(runTag),
      'Included referenced entry must contain Mairi MacLeod runTag'
    );

    // Negative FTS control
    const negRes = await deliveryClient.getEntries(spaceSlug, {
      content_type: mainType.apiId,
      locale: 'gd',
      q: `nonexistent_fts_token_zzzz_${runTag}`,
    });
    assertDeliveryCollectionEnvelope(negRes, { space: spaceSlug, preview: false });
    assert.equal(negRes.json.items.length, 0, 'Negative FTS control must return 0 items');
    assert.equal(negRes.json.total, 0, 'Negative FTS control must report total === 0');
  });

  test('A9: Built @cairn-cms/sdk hydration, renderRichTextToHtml() & getImageUrl() live WebP fetch', async () => {
    const sdk = await loadBuiltSdk();
    assert.equal(typeof sdk.createCairnClient, 'function', 'SDK must export createCairnClient');
    assert.equal(
      typeof sdk.renderRichTextToHtml,
      'function',
      'SDK must export renderRichTextToHtml'
    );
    assert.equal(typeof sdk.getImageUrl, 'function', 'SDK must export getImageUrl');

    const sdkClient = sdk.createCairnClient({
      baseUrl: targetBaseUrl,
      space: spaceSlug,
      accessToken: keys.deliveryKey,
    });

    const collection = await sdkClient.getEntries({
      contentType: mainType.apiId,
      locale: 'gd',
      include: 2,
      q: runTag,
    });
    assert.ok(Array.isArray(collection?.items), 'SDK getEntries must return items array');
    const entry = collection.items.find((it) => it.sys?.id === mainEntryId);
    assert.ok(entry, `SDK getEntries must return hydrated entry ${mainEntryId}`);

    // Verify hydrated asset (not raw link stub)
    const rawHydratedAsset = entry.fields[getFieldId(mediaField)];
    const hydratedAsset = Array.isArray(rawHydratedAsset) ? rawHydratedAsset[0] : rawHydratedAsset;
    assert.ok(
      hydratedAsset && typeof hydratedAsset === 'object',
      'SDK must hydrate media field to asset object'
    );
    assert.equal(
      hydratedAsset.altText,
      assetAltText,
      'Hydrated asset must expose altText directly'
    );
    assert.ok(
      typeof hydratedAsset.url === 'string' && hydratedAsset.url.includes('/api/media/'),
      `Hydrated asset must expose url, got ${JSON.stringify(hydratedAsset)}`
    );

    // Verify hydrated reference entry (not raw link stub)
    const rawHydratedRef = entry.fields[getFieldId(refField)];
    const hydratedRef = Array.isArray(rawHydratedRef) ? rawHydratedRef[0] : rawHydratedRef;
    assert.ok(
      hydratedRef && typeof hydratedRef === 'object' && hydratedRef.fields,
      `SDK must hydrate reference field to full entry object with .fields, got ${JSON.stringify(hydratedRef)}`
    );
    assert.ok(
      JSON.stringify(hydratedRef.fields).includes(runTag),
      'Hydrated reference entry fields must contain runTag'
    );

    // Verify renderRichTextToHtml
    const html = sdk.renderRichTextToHtml(entry.fields[getFieldId(richTextField)]);
    assert.equal(typeof html, 'string', 'renderRichTextToHtml must return HTML string');
    const expectedHeading = richTextField.localized ? 'Fios Coimhearsnachd' : 'Community Update';
    assert.ok(
      html.includes('<h2>') && html.includes(expectedHeading),
      `Rendered rich text HTML must contain <h2> heading '${expectedHeading}', got: ${html}`
    );
    assert.ok(
      html.includes('<p>') && html.includes(runTag),
      `Rendered rich text HTML must contain paragraph with runTag '${runTag}', got: ${html}`
    );

    // Verify getImageUrl + live WebP binary fetch
    const imageUrl = sdk.getImageUrl(hydratedAsset, { width: 400, format: 'webp' });
    assert.ok(
      typeof imageUrl === 'string' && imageUrl.includes('w=400') && imageUrl.includes('fm=webp'),
      `getImageUrl must include w=400 and fm=webp, got '${imageUrl}'`
    );
    const fullImageUrl = /^https?:\/\//i.test(imageUrl)
      ? imageUrl
      : `${targetBaseUrl}${imageUrl.startsWith('/') ? imageUrl : `/${imageUrl}`}`;

    const imgResp = await fetch(fullImageUrl, { signal: AbortSignal.timeout(cfg.httpTimeoutMs) });
    assert.equal(imgResp.status, 200, `Live WebP fetch failed for ${fullImageUrl}`);
    const contentType = (imgResp.headers.get('content-type') || '').toLowerCase();
    assert.ok(
      contentType.includes('image/webp'),
      `Expected image/webp Content-Type, got '${contentType}'`
    );
    const imgBuf = Buffer.from(await imgResp.arrayBuffer());
    const webp = parseWebpInfo(imgBuf);
    assert.equal(webp.isWebp, true, 'Transformed response must have valid RIFF....WEBP header');
    assert.equal(webp.width, 400, `Expected sharp-resized WebP width === 400, got ${webp.width}`);
  });

  test('A10: Built @cairn-cms/cli `cairn typegen` + `tsc --noEmit --strict` compilation check', async () => {
    const { runCli } = resolveBuiltCli();
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), `cairn-e2e-typegen-${runTag}-`));
    cleanup.add(() => fs.rmSync(tmpDir, { recursive: true, force: true }), 'remove typegen tmpDir');

    const helpRes = await runCli(['typegen', '--help'], { timeoutMs: 15000 });
    const outFile = path.join(tmpDir, 'cairn-types.ts');
    const args = resolveTypegenArgs(`${helpRes.stdout}\n${helpRes.stderr}`, {
      baseUrl: targetBaseUrl,
      spaceSlug,
      token: keys.deliveryKey,
      outFile,
    });

    const typegenRes = await runCli(args, { cwd: tmpDir, timeoutMs: 30000 });
    assert.equal(
      typegenRes.code,
      0,
      `cairn typegen failed (exit ${typegenRes.code}):\nstdout: ${typegenRes.stdout}\nstderr: ${typegenRes.stderr}`
    );
    assert.ok(fs.existsSync(outFile), `Expected generated types file at ${outFile}`);

    const generatedSource = fs.readFileSync(outFile, 'utf8');
    assert.ok(generatedSource.trim().length > 50, 'Generated TypeScript file must be non-empty');

    // Verify generated code references installed charity blueprints
    const expectedTypeNames = ['OrgProfile', 'Event', 'NewsStory', 'TeamMember'];
    const matchedCount = expectedTypeNames.filter((name) =>
      new RegExp(`\\bexport\\s+(?:interface|type)\\s+${name}(?:Fields|Entry)?\\b`).test(
        generatedSource
      )
    ).length;
    assert.ok(
      matchedCount >= 3,
      `Expected generated types to declare installed blueprint interfaces (${expectedTypeNames.join(', ')}), got:\n${generatedSource.slice(0, 800)}`
    );

    // Compile generated types + a strict consumer using built @cairn-cms/sdk types
    const sdkDistDtsCandidates = [
      resolveRepoPath('packages', 'sdk', 'dist', 'index.d.ts'),
      resolveRepoPath('packages', 'sdk', 'dist', 'index.d.mts'),
    ];
    const sdkDtsPath = sdkDistDtsCandidates.find((p) => fs.existsSync(p));
    assert.ok(
      sdkDtsPath,
      `Built SDK declaration file not found. Checked: ${sdkDistDtsCandidates.join(', ')}`
    );

    const pascalMain = toPascalCase(mainType.apiId);
    const mainFieldsMatch = new RegExp(
      `\\bexport\\s+(?:interface|type)\\s+(${pascalMain}(?:Fields)?)\\b`
    ).exec(generatedSource);
    const mainFieldsTypeName = mainFieldsMatch?.[1] || null;
    const consumerCode = mainFieldsTypeName
      ? `import { createCairnClient } from '@cairn-cms/sdk';
import type { ${mainFieldsTypeName} } from './cairn-types';

export async function fetchTypedEntries(baseUrl: string) {
  const client = createCairnClient({ baseUrl, space: '${spaceSlug}', accessToken: 'dummy-token' });
  const res = await client.getEntries<${mainFieldsTypeName}>({ contentType: '${mainType.apiId}', locale: 'gd', include: 2 });
  return res.items;
}
`
      : `import { createCairnClient } from '@cairn-cms/sdk';
import type * as GeneratedTypes from './cairn-types';

export type CheckGenerated = typeof GeneratedTypes;

export async function fetchTypedEntries(baseUrl: string) {
  const client = createCairnClient({ baseUrl, space: '${spaceSlug}', accessToken: 'dummy-token' });
  const res = await client.getEntries({ contentType: '${mainType.apiId}', locale: 'gd', include: 2 });
  return res.items;
}
`;

    const tscRes = await compileTypeScriptInTempDir(
      {
        'cairn-types.ts': generatedSource,
        'consumer.ts': consumerCode,
      },
      {
        compilerOptions: {
          baseUrl: '.',
          paths: {
            '@cairn-cms/sdk': [sdkDtsPath],
          },
        },
      }
    );

    assert.equal(
      tscRes.ok,
      true,
      `tsc --noEmit --strict failed on cairn typegen output (exit ${tscRes.code}):\n${tscRes.stdout}\n${tscRes.stderr}`
    );
  });

  test('A11: Draft edit isolation (Delivery unchanged, Preview updated, Delivery key blocked 403 on ?preview=1)', async () => {
    // Fetch current entry fields so we preserve all required fields cleanly
    const currentRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(mainEntryId)}`
    );
    assertStatus(currentRes, 200, 'Fetch current main entry before draft edit');
    const currentEntry = extractEntity(currentRes.json);
    const updatedFields = {
      ...(currentEntry.fields || {}),
      [getFieldId(titleField)]: maybeLocalized(titleField, enTitleDraft, gdTitleDraft),
    };

    const patchRes = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(mainEntryId)}`,
      { json: { fields: updatedFields } }
    );
    assertStatus(patchRes, 200, 'Patch working draft fields without publishing');

    // 1. Delivery API MUST still return the original published title
    const deliveryRes = await deliveryClient.getEntry(spaceSlug, mainEntryId, { locale: 'en-GB' });
    assertStatus(deliveryRes, 200, 'Delivery API getEntry after unpublished draft edit');
    const deliveryItem = extractEntity(deliveryRes.json);
    assert.equal(
      deliveryItem.fields?.[getFieldId(titleField)],
      enTitleOriginal,
      'Delivery API must remain isolated from unpublished draft edits'
    );
    if (deliveryRes.json?.sys?.preview !== undefined) {
      assert.equal(deliveryRes.json.sys.preview, false, 'Delivery response sys.preview must be false');
    }

    // 2. Preview API MUST return the updated working draft title
    const previewRes = await previewClient.getEntry(spaceSlug, mainEntryId, {
      locale: 'en-GB',
      preview: 1,
    });
    assertStatus(previewRes, 200, 'Preview API getEntry after unpublished draft edit');
    const previewItem = extractEntity(previewRes.json);
    assert.equal(
      previewItem.fields?.[getFieldId(titleField)],
      enTitleDraft,
      'Preview API (?preview=1) must return updated draft fields'
    );
    if (previewRes.json?.sys?.preview !== undefined) {
      assert.equal(previewRes.json.sys.preview, true, 'Preview response sys.preview must be true');
    }

    // 3. Delivery key MUST be rejected with 403 when attempting ?preview=1
    const forbiddenPreview = await deliveryClient.getEntry(spaceSlug, mainEntryId, {
      locale: 'en-GB',
      preview: 1,
    });
    assertErrorEnvelope(forbiddenPreview, 403);
  });

  test('A12: Revision history & one-click rollback restores pre-draft title', async () => {
    const revRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(mainEntryId)}/revisions`
    );
    assertStatus(revRes, 200, 'GET entry revisions');
    const revisions = extractList(revRes.json);
    assert.ok(
      revisions.length >= 2,
      `Expected >= 2 revisions after publish + draft edit, got ${revisions.length}`
    );

    const originalRevision = revisions.find((rev) => {
      const serialized = JSON.stringify(rev.fields || rev.snapshot || {});
      return serialized.includes(enTitleOriginal) && !serialized.includes(enTitleDraft);
    });
    assert.ok(
      originalRevision,
      `Could not find earlier revision containing '${enTitleOriginal}' in ${JSON.stringify(revisions.map((r) => r.version))}`
    );

    const targetVersion = originalRevision.version ?? originalRevision.versionNumber;
    assert.ok(targetVersion !== undefined && targetVersion !== null, 'Revision must have a version number');

    const rollbackRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(mainEntryId)}/revisions/${encodeURIComponent(String(targetVersion))}/rollback`
    );
    assertStatus(rollbackRes, 200, `Rollback entry to revision ${targetVersion}`);

    // Verify Preview API and Admin GET now show rolled-back working draft title
    const previewAfterRollback = await previewClient.getEntry(spaceSlug, mainEntryId, {
      locale: 'en-GB',
      preview: 1,
    });
    assertStatus(previewAfterRollback, 200, 'Preview API after rollback');
    const previewItem = extractEntity(previewAfterRollback.json);
    assert.equal(
      previewItem.fields?.[getFieldId(titleField)],
      enTitleOriginal,
      'Rollback must revert working draft fields to original title'
    );
  });

  test('A13: Scheduled unpublish (now + 2s) + protected cron endpoint (401 negative & 200 positive)', async () => {
    assert.ok(
      cfg.cronSecret.length > 0,
      'CAIRN_CRON_SECRET must be set to verify POST /api/internal/cron/publish-scheduled'
    );

    const unpublishAt = new Date(Date.now() + 2000).toISOString();
    const schedRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(mainEntryId)}/schedule`,
      { json: { scheduledUnpublishAt: unpublishAt } }
    );
    assertStatus(schedRes, 200, 'Schedule entry unpublish');

    // Wait until scheduled unpublish timestamp has elapsed
    await new Promise((r) => setTimeout(r, 2600));

    // Negative check 1: Missing Authorization header -> 401
    const unauthCron = await adminClient.cloneAnonymous().post('/api/internal/cron/publish-scheduled');
    assertErrorEnvelope(unauthCron, 401);

    // Negative check 2: Invalid bearer secret -> 401
    const badSecretCron = await adminClient.cloneAnonymous().post('/api/internal/cron/publish-scheduled', {
      headers: { Authorization: 'Bearer wrong-secret-value-e2e' },
    });
    assertErrorEnvelope(badSecretCron, 401);

    // Positive check: Valid Bearer CRON_SECRET -> 200
    const cronRes = await adminClient.cloneAnonymous().post('/api/internal/cron/publish-scheduled', {
      headers: { Authorization: `Bearer ${cfg.cronSecret}` },
    });
    assertStatus(cronRes, 200, 'Trigger protected cron endpoint');
    assert.equal(typeof cronRes.json?.published, 'number', 'Cron response must include numeric published');
    assert.equal(typeof cronRes.json?.unpublished, 'number', 'Cron response must include numeric unpublished');
    assert.equal(typeof cronRes.json?.processedAt, 'string', 'Cron response must include processedAt timestamp');

    // Verify entry is now gone from Delivery API (404 single + absent from collection)
    const afterSingle = await deliveryClient.getEntry(spaceSlug, mainEntryId);
    assertErrorEnvelope(afterSingle, 404);

    const afterCollection = await deliveryClient.getEntries(spaceSlug, {
      content_type: mainType.apiId,
      q: runTag,
    });
    assertDeliveryCollectionEnvelope(afterCollection, { space: spaceSlug, preview: false });
    const stillPresent = afterCollection.json.items.some((it) => it.sys.id === mainEntryId);
    assert.equal(
      stillPresent,
      false,
      'Unpublished entry must no longer appear in Delivery API collection queries'
    );
  });
});
