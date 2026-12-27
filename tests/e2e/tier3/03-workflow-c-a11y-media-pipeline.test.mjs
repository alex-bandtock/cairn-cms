/**
 * Tier 3 — Workflow C: Accessibility & Media-to-Delivery Pipeline
 *
 * Cross-feature pairs covered (strictly opaque-box):
 *   Content Type (`requireAltText: true`) x Media Upload without Alt x
 *   WCAG Accessibility Audit (`GET /accessibility/audit`) x
 *   422 Publish Enforcement x `isDecorative: true` Escape Hatch x
 *   Asset Alt-Text Patch x Publish Success x Delivery API `include=1` + `altText` x
 *   Live `sharp` WebP Resize & Cover-Crop Binary Verification (`parseWebpInfo`).
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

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
  createValidPngBuffer,
  parseWebpInfo,
  uniqueApiId,
  uniqueSlug,
} from '../helpers/fixtures.mjs';
import {
  ensureAuthenticatedAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

/**
 * Parse missing-alt count and asset IDs from `GET /api/admin/spaces/:space/accessibility/audit`.
 */
function parseAuditReport(payload) {
  const missingList = extractList(payload, [
    'missingAltAssets',
    'assets',
    'items',
    'missingAlt',
    'data',
  ]);
  const ids = new Set(missingList.map((a) => a?.id || a?.assetId).filter(Boolean));
  const count =
    typeof payload?.missingAltCount === 'number'
      ? payload.missingAltCount
      : typeof payload?.count === 'number'
        ? payload.count
        : typeof payload?.total === 'number'
          ? payload.total
          : missingList.length;

  return { count, ids, items: missingList };
}

describe('Tier 3 — Workflow C: Accessibility & Media-to-Delivery Pipeline', () => {
  const cfg = getConfig();
  const runTag = `t3c${randomBytes(4).toString('hex')}`;
  const cleanup = createCleanupRegistry();

  let adminClient;
  let spaceSlug = '';
  let keys = null;
  let deliveryClient = null;

  const ctApiId = uniqueApiId(`a11y_story_${runTag}`);
  let baseMissingCount = 0;
  let asset1Id = '';
  let asset2Id = '';
  let entryId = '';
  const resolvedAltText = `Warm community kitchen serving soup in Edinburgh (${runTag})`;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    assert.ok(auth.defaultSpace, 'Authenticated admin must have a default space');
    spaceSlug = auth.defaultSpace.slug || cfg.spaceSlug;

    keys = await createEphemeralApiKeys(adminClient, spaceSlug, `t3c-${runTag}`);
    cleanup.add(() => keys.cleanup(), 'delete workflow C ephemeral API keys');
    deliveryClient = createDeliveryClient(cfg.baseUrl, keys.deliveryKey);
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('C1: Create content type with requireAltText: true and capture baseline WCAG audit', async () => {
    const ctRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types`,
      {
        json: {
          apiId: ctApiId,
          name: `A11y Story ${runTag}`,
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
            {
              id: 'heroImage',
              name: 'Hero Image',
              type: 'media',
              required: true,
              localized: false,
              validations: { requireAltText: true },
            },
          ],
        },
      }
    );
    assertStatus(ctRes, [200, 201], 'Create requireAltText content type');

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types/${encodeURIComponent(ctApiId)}`
      );
    }, `delete content type ${ctApiId}`);

    const auditRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/accessibility/audit`
    );
    assertStatus(auditRes, 200, 'GET baseline accessibility/audit');
    const baseline = parseAuditReport(auditRes.json);
    baseMissingCount = baseline.count;
  });

  test('C2–C3: Upload 640x480 PNG without alt text and verify WCAG audit increments & lists asset', async () => {
    const pngBuf = createValidPngBuffer(640, 480, [43, 91, 68]);
    const uploadRes = await adminClient.upload(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets`,
      {
        buffer: pngBuf,
        filename: `no-alt-primary-${runTag}.png`,
        mimeType: 'image/png',
        fields: {
          title: `Missing Alt Primary ${runTag}`,
          isDecorative: 'false',
        },
      }
    );
    assertStatus(uploadRes, [200, 201], 'Upload 640x480 PNG without alt text');
    const asset1 = extractEntity(uploadRes.json);
    asset1Id = extractId(uploadRes.json);
    assert.ok(asset1Id, `Primary asset missing id: ${uploadRes.rawText}`);
    const asset1AltValues =
      typeof asset1.altText === 'string'
        ? asset1.altText.trim()
        : asset1.altText && typeof asset1.altText === 'object'
          ? Object.values(asset1.altText)
              .filter((v) => typeof v === 'string')
              .map((v) => v.trim())
              .join('')
          : '';
    assert.equal(
      asset1AltValues,
      '',
      `Expected empty/null altText, got ${JSON.stringify(asset1.altText)}`
    );
    assert.equal(Boolean(asset1.isDecorative), false, 'Primary asset must have isDecorative === false');

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets/${encodeURIComponent(asset1Id)}`
      );
    }, `delete primary asset ${asset1Id}`);

    const auditRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/accessibility/audit`
    );
    assertStatus(auditRes, 200, 'GET accessibility/audit after missing-alt upload');
    const report = parseAuditReport(auditRes.json);
    assert.equal(
      report.count,
      baseMissingCount + 1,
      `Audit count must increment from ${baseMissingCount} to ${baseMissingCount + 1}, got ${report.count}`
    );
    assert.ok(
      report.ids.has(asset1Id),
      `Audit missing-alt list must explicitly contain primary asset ${asset1Id}`
    );
  });

  test('C4: Attach missing-alt asset to entry and assert 422 publish rejection', async () => {
    const createRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries`,
      {
        json: {
          contentType: ctApiId,
          slug: uniqueSlug(`wcag-block-${runTag}`),
          fields: {
            title: `WCAG Test ${runTag}`,
            heroImage: { _type: 'asset', id: asset1Id },
          },
        },
      }
    );
    assertStatus(createRes, [200, 201], 'Create draft entry referencing missing-alt asset');
    entryId = extractId(createRes.json);
    assert.ok(entryId, 'Draft entry must return id');

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(entryId)}`
      );
    }, `delete entry ${entryId}`);

    // Attempting to publish MUST fail with 422 referencing alt text / WCAG / heroImage
    const pubRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(entryId)}/publish`
    );
    assertErrorEnvelope(pubRes, 422);
    const errText = `${pubRes.json.error.code} ${pubRes.json.error.message} ${JSON.stringify(pubRes.json.error.details || '')}`;
    assert.match(
      errText,
      /alt|wcag|accessibility|heroImage|decorative/i,
      `Expected 422 error to explain missing alt text, got: ${errText}`
    );

    // Entry must still be hidden on Delivery API
    const deliveryRes = await deliveryClient.getEntry(spaceSlug, entryId);
    assertErrorEnvelope(deliveryRes, 404);
  });

  test('C5: Decorative image escape hatch (isDecorative: true) removes asset from audit', async () => {
    const pngBuf = createValidPngBuffer(320, 240, [168, 110, 29]);
    const upload2Res = await adminClient.upload(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets`,
      {
        buffer: pngBuf,
        filename: `decorative-${runTag}.png`,
        mimeType: 'image/png',
        fields: {
          title: `Decorative Divider ${runTag}`,
          isDecorative: 'false',
        },
      }
    );
    assertStatus(upload2Res, [200, 201], 'Upload second PNG without alt text');
    asset2Id = extractId(upload2Res.json);
    assert.ok(asset2Id, 'Second asset must return id');

    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets/${encodeURIComponent(asset2Id)}`
      );
    }, `delete decorative asset ${asset2Id}`);

    // Audit count must now be baseMissingCount + 2
    const auditBeforeRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/accessibility/audit`
    );
    assertStatus(auditBeforeRes, 200, 'GET accessibility/audit before marking asset decorative');
    const auditBefore = parseAuditReport(auditBeforeRes.json);
    assert.equal(
      auditBefore.count,
      baseMissingCount + 2,
      `Expected audit count ${baseMissingCount + 2} after second missing-alt upload, got ${auditBefore.count}`
    );
    assert.ok(auditBefore.ids.has(asset2Id), 'Second asset must appear in missing-alt list');

    // Mark second asset decorative
    const patchDecRes = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets/${encodeURIComponent(asset2Id)}`,
      { json: { isDecorative: true } }
    );
    assertStatus(patchDecRes, 200, 'Mark second asset as decorative');

    // Audit count must drop back to baseMissingCount + 1 and omit asset2Id
    const auditAfterRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/accessibility/audit`
    );
    assertStatus(auditAfterRes, 200, 'GET accessibility/audit after marking asset decorative');
    const auditAfter = parseAuditReport(auditAfterRes.json);
    assert.equal(
      auditAfter.count,
      baseMissingCount + 1,
      `Expected audit count to drop to ${baseMissingCount + 1} after marking asset decorative, got ${auditAfter.count}`
    );
    assert.equal(
      auditAfter.ids.has(asset2Id),
      false,
      'Decorative asset must no longer be flagged by WCAG audit'
    );

    // Verify publish-time escape hatch: an entry referencing decorative asset2Id on requireAltText: true MUST publish cleanly
    const decEntryRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries`,
      {
        json: {
          contentType: ctApiId,
          slug: uniqueSlug(`wcag-dec-${runTag}`),
          fields: {
            title: `Decorative Escape Hatch ${runTag}`,
            heroImage: { _type: 'asset', id: asset2Id },
          },
        },
      }
    );
    assertStatus(decEntryRes, [200, 201], 'Create draft entry referencing decorative asset');
    const decEntryId = extractId(decEntryRes.json);
    assert.ok(decEntryId, 'Decorative test entry must return id');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(decEntryId)}`
      );
    }, `delete decorative test entry ${decEntryId}`);

    const decPubRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(decEntryId)}/publish`
    );
    assertStatus(decPubRes, 200, 'Publish entry referencing isDecorative: true asset');
    assert.equal(
      extractEntity(decPubRes.json)?.status,
      'published',
      'Entry with decorative image must publish cleanly'
    );
  });

  test('C6–C7: Add alt text to primary asset -> audit returns to baseline -> publish succeeds (200)', async () => {
    const patchAltRes = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets/${encodeURIComponent(asset1Id)}`,
      { json: { altText: resolvedAltText } }
    );
    assertStatus(patchAltRes, 200, 'Patch alt text onto primary asset');

    const auditAfterAltRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/accessibility/audit`
    );
    assertStatus(auditAfterAltRes, 200, 'GET accessibility/audit after adding alt text');
    const auditAfterAlt = parseAuditReport(auditAfterAltRes.json);
    assert.equal(
      auditAfterAlt.count,
      baseMissingCount,
      `Expected audit count to return to baseline ${baseMissingCount}, got ${auditAfterAlt.count}`
    );
    assert.equal(
      auditAfterAlt.ids.has(asset1Id),
      false,
      'Primary asset with altText must no longer appear in missing-alt list'
    );

    const pubRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(entryId)}/publish`
    );
    assertStatus(pubRes, 200, 'Publish entry after WCAG alt text remediation');
    const published = extractEntity(pubRes.json);
    assert.equal(published.status, 'published', 'Entry must now have status === published');
  });

  test('C8: Delivery API include=1 returns altText & live sharp WebP resize/cover-crop binary verification', async () => {
    const delivRes = await deliveryClient.getEntry(spaceSlug, entryId, { include: 1 });
    assertStatus(delivRes, 200, 'Delivery API getEntry with include=1');

    const includedAsset = delivRes.json?.includes?.assets?.[asset1Id];
    assert.ok(includedAsset, `Delivery includes.assets must include ${asset1Id}`);
    assert.equal(
      includedAsset.altText,
      resolvedAltText,
      'Delivery API included asset must return exact WCAG altText'
    );
    assert.equal(Boolean(includedAsset.isDecorative), false, 'Included asset isDecorative must be false');
    assert.ok(
      typeof includedAsset.url === 'string' && includedAsset.url.includes(`/api/media/`),
      `Included asset url must reference /api/media/, got '${includedAsset.url}'`
    );

    // 1. Proportional WebP resize: 640x480 -> w=400&fm=webp
    const resizeUrl = `${cfg.baseUrl}/api/media/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(asset1Id)}?w=400&fm=webp`;
    const resizeResp = await fetch(resizeUrl, { signal: AbortSignal.timeout(cfg.httpTimeoutMs) });
    assert.equal(resizeResp.status, 200, `Expected 200 for ${resizeUrl}`);
    assert.ok(
      (resizeResp.headers.get('content-type') || '').toLowerCase().includes('image/webp'),
      `Expected image/webp Content-Type for resize, got '${resizeResp.headers.get('content-type')}'`
    );
    const resizeBuf = Buffer.from(await resizeResp.arrayBuffer());
    const resizeInfo = parseWebpInfo(resizeBuf);
    assert.equal(resizeInfo.isWebp, true, 'Resize response must be valid RIFF....WEBP binary');
    assert.equal(
      resizeInfo.width,
      400,
      `Expected downscaled WebP width === 400 (< 640), got ${resizeInfo.width}`
    );
    assert.ok(resizeInfo.width < 640, 'Resized width must be strictly smaller than original 640px');

    // 2. Cover-crop WebP resize: w=400&h=300&fit=cover&q=80&fm=webp
    const coverUrl = `${cfg.baseUrl}/api/media/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(asset1Id)}?w=400&h=300&fit=cover&q=80&fm=webp`;
    const coverResp = await fetch(coverUrl, { signal: AbortSignal.timeout(cfg.httpTimeoutMs) });
    assert.equal(coverResp.status, 200, `Expected 200 for ${coverUrl}`);
    assert.ok(
      (coverResp.headers.get('content-type') || '').toLowerCase().includes('image/webp'),
      `Expected image/webp Content-Type for cover crop, got '${coverResp.headers.get('content-type')}'`
    );
    const coverBuf = Buffer.from(await coverResp.arrayBuffer());
    const coverInfo = parseWebpInfo(coverBuf);
    assert.equal(coverInfo.isWebp, true, 'Cover-crop response must be valid RIFF....WEBP binary');
    assert.equal(coverInfo.width, 400, `Expected cover-crop width === 400, got ${coverInfo.width}`);
    assert.equal(coverInfo.height, 300, `Expected cover-crop height === 300, got ${coverInfo.height}`);
  });
});
