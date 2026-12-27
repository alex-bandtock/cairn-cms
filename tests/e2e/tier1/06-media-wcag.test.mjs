/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area F: Media Upload Pipeline, sharp On-the-Fly Image Transforms & WCAG Alt-Text Audit
 *
 * Tests: T1-MEDIA-01 .. T1-MEDIA-06 (6 tests)
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  assertStatus,
  extractEntity,
  extractId,
  extractList,
} from '../helpers/http-client.mjs';
import {
  ensureAuthenticatedAdmin,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';
import {
  createValidPngBuffer,
  createValidJpegBuffer,
  createValidPdfBuffer,
  parsePngDimensions,
  parseWebpInfo,
  parseImageMagic,
} from '../helpers/fixtures.mjs';

const cfg = getConfig();

describe('Tier 1 — Media Pipeline, sharp Transforms & WCAG Accessibility', () => {
  const cleanup = createCleanupRegistry();
  let adminClient;
  let space;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    assert.ok(auth.defaultSpace?.slug, 'Expected default space');
    space = auth.defaultSpace.slug;
  });

  after(async () => {
    await cleanup.runAll();
  });

  /**
   * Helper to upload an asset and register cleanup.
   */
  async function uploadAsset(fileSpec) {
    const res = await adminClient.upload(
      `/api/admin/spaces/${encodeURIComponent(space)}/assets`,
      fileSpec
    );
    assertStatus(res, 201, `Upload asset ${fileSpec.filename}`);
    const asset = extractEntity(res.json);
    const id = extractId(asset);
    assert.ok(id, `Expected uploaded asset id: ${res.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(id)}`
      );
    }, `delete asset ${id}`);
    return { res, asset, id };
  }

  test('T1-MEDIA-01: Multipart PNG upload extracts exact 640x480 metadata and persists altText', async () => {
    const pngBuf = createValidPngBuffer(640, 480);
    const { asset, id } = await uploadAsset({
      buffer: pngBuf,
      filename: 'pantry.png',
      mimeType: 'image/png',
      fields: {
        title: 'Pantry Hero',
        altText: 'Fresh vegetables at Leith Pantry',
      },
    });

    assert.equal(asset.width, 640, 'Expected PNG width === 640');
    assert.equal(asset.height, 480, 'Expected PNG height === 480');
    assert.equal(asset.mimeType ?? asset.mime_type, 'image/png');
    assert.ok(
      Number(asset.sizeBytes ?? asset.size_bytes ?? asset.size) > 0,
      'Expected positive sizeBytes'
    );
    const rawAltText = asset.altText ?? asset.alt_text;
    const resolvedAltText =
      typeof rawAltText === 'string'
        ? rawAltText
        : rawAltText && typeof rawAltText === 'object'
          ? (rawAltText['en-GB'] ?? Object.values(rawAltText)[0] ?? '')
          : '';
    assert.equal(resolvedAltText, 'Fresh vegetables at Leith Pantry');
    assert.equal(asset.isDecorative ?? asset.is_decorative, false);

    const listRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}/assets`);
    assertStatus(listRes, 200, 'GET assets list');
    assert.ok(
      extractList(listRes.json).some((a) => a.id === id),
      'Uploaded PNG asset must appear in GET /assets'
    );
  });

  test('T1-MEDIA-02: Multipart JPEG extracts 320x240 metadata and PDF uploads/downloads with %PDF- magic', async () => {
    const jpegBuf = createValidJpegBuffer(320, 240);
    const { asset: jpeg } = await uploadAsset({
      buffer: jpegBuf,
      filename: 'flyer.jpg',
      mimeType: 'image/jpeg',
      fields: { altText: 'Event flyer' },
    });

    assert.equal(jpeg.width, 320, 'Expected JPEG width === 320');
    assert.equal(jpeg.height, 240, 'Expected JPEG height === 240');
    assert.equal(jpeg.mimeType ?? jpeg.mime_type, 'image/jpeg');

    const pdfBuf = createValidPdfBuffer('Annual Report 2026');
    const { asset: pdf, id: pdfId } = await uploadAsset({
      buffer: pdfBuf,
      filename: 'annual-report.pdf',
      mimeType: 'application/pdf',
      fields: { title: 'Annual Report 2026' },
    });

    assert.equal(pdf.mimeType ?? pdf.mime_type, 'application/pdf');
    assert.equal(pdf.width ?? null, null, 'PDF asset width must be null');
    assert.equal(pdf.height ?? null, null, 'PDF asset height must be null');

    const anon = createAdminClient(cfg.baseUrl);
    const downloadRes = await anon.get(
      `/api/media/${encodeURIComponent(space)}/${encodeURIComponent(pdfId)}`
    );
    assertStatus(downloadRes, 200, 'Download PDF via /api/media/:space/:id');
    const ct = (downloadRes.headers.get('content-type') || '').toLowerCase();
    assert.ok(ct.includes('application/pdf'), `Expected application/pdf, got '${ct}'`);
    assert.equal(
      parseImageMagic(downloadRes.buffer),
      'pdf',
      'Downloaded PDF bytes must start with %PDF-'
    );
  });

  test('T1-MEDIA-03: sharp on-the-fly WebP and PNG resize returns valid binary magic bytes & exact pixel dimensions', async () => {
    const { id } = await uploadAsset({
      buffer: createValidPngBuffer(640, 480),
      filename: 'transform-src.png',
      mimeType: 'image/png',
      fields: { altText: 'Source image for sharp transform' },
    });

    const anon = createAdminClient(cfg.baseUrl);

    // 1. WebP transform 200x150
    const webpRes = await anon.get(
      `/api/media/${encodeURIComponent(space)}/${encodeURIComponent(id)}`,
      { query: { w: 200, h: 150, fit: 'cover', q: 80, fm: 'webp' } }
    );
    assertStatus(webpRes, 200, 'sharp WebP resize');
    assert.ok(
      (webpRes.headers.get('content-type') || '').toLowerCase().includes('image/webp'),
      `Expected image/webp content-type, got '${webpRes.headers.get('content-type')}'`
    );
    const webpInfo = parseWebpInfo(webpRes.buffer);
    assert.equal(webpInfo.isWebp, true, 'WebP transform must have RIFF....WEBP magic bytes');
    assert.equal(webpInfo.width, 200, `Expected WebP width 200, got ${webpInfo.width}`);
    assert.equal(webpInfo.height, 150, `Expected WebP height 150, got ${webpInfo.height}`);

    // 2. PNG transform 160x120
    const pngRes = await anon.get(
      `/api/media/${encodeURIComponent(space)}/${encodeURIComponent(id)}`,
      { query: { w: 160, h: 120, fit: 'cover', fm: 'png' } }
    );
    assertStatus(pngRes, 200, 'sharp PNG resize');
    assert.ok(
      (pngRes.headers.get('content-type') || '').toLowerCase().includes('image/png'),
      `Expected image/png content-type, got '${pngRes.headers.get('content-type')}'`
    );
    const pngInfo = parsePngDimensions(pngRes.buffer);
    assert.equal(pngInfo.isPng, true, 'PNG transform must have valid PNG signature & IHDR');
    assert.equal(pngInfo.width, 160, `Expected PNG IHDR width 160, got ${pngInfo.width}`);
    assert.equal(pngInfo.height, 120, `Expected PNG IHDR height 120, got ${pngInfo.height}`);
  });

  test('T1-MEDIA-04: sharp JPEG, AVIF & fit=inside 4:3 aspect-ratio preservation', async () => {
    const { id } = await uploadAsset({
      buffer: createValidPngBuffer(640, 480),
      filename: 'aspect-src.png',
      mimeType: 'image/png',
      fields: { altText: 'Source image for aspect ratio check' },
    });

    const anon = createAdminClient(cfg.baseUrl);

    // 1. JPEG
    const jpgRes = await anon.get(
      `/api/media/${encodeURIComponent(space)}/${encodeURIComponent(id)}`,
      { query: { w: 320, fit: 'inside', q: 75, fm: 'jpeg' } }
    );
    assertStatus(jpgRes, 200, 'sharp JPEG transform');
    assert.ok(
      (jpgRes.headers.get('content-type') || '').toLowerCase().includes('image/jpeg'),
      `Expected image/jpeg, got '${jpgRes.headers.get('content-type')}'`
    );
    assert.equal(parseImageMagic(jpgRes.buffer), 'jpeg', 'JPEG output must start with FF D8 FF');

    // 2. AVIF
    const avifRes = await anon.get(
      `/api/media/${encodeURIComponent(space)}/${encodeURIComponent(id)}`,
      { query: { w: 200, fm: 'avif' } }
    );
    assertStatus(avifRes, 200, 'sharp AVIF transform');
    assert.ok(
      (avifRes.headers.get('content-type') || '').toLowerCase().includes('image/avif'),
      `Expected image/avif, got '${avifRes.headers.get('content-type')}'`
    );
    assert.equal(parseImageMagic(avifRes.buffer), 'avif', 'AVIF output must have ftyp avif/mif1 header');

    // 3. fit=inside 320x320 on 640x480 preserves 4:3 -> 320x240
    const insideRes = await anon.get(
      `/api/media/${encodeURIComponent(space)}/${encodeURIComponent(id)}`,
      { query: { w: 320, h: 320, fit: 'inside', fm: 'png' } }
    );
    assertStatus(insideRes, 200, 'sharp fit=inside PNG transform');
    const dims = parsePngDimensions(insideRes.buffer);
    assert.equal(dims.isPng, true);
    assert.equal(dims.width, 320, `Expected fit=inside width 320, got ${dims.width}`);
    assert.equal(dims.height, 240, `Expected fit=inside 4:3 height 240, got ${dims.height}`);
  });

  test('T1-MEDIA-05: PATCH asset updates altText and toggles isDecorative', async () => {
    const { id } = await uploadAsset({
      buffer: createValidPngBuffer(120, 90),
      filename: 'missing-alt.png',
      mimeType: 'image/png',
    });

    const patch1 = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(id)}`,
      { json: { altText: 'Volunteers sorting donations' } }
    );
    assertStatus(patch1, 200, 'PATCH asset altText');

    const get1 = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(id)}`
    );
    assertStatus(get1, 200);
    const a1 = extractEntity(get1.json);
    const rawA1Alt = a1.altText ?? a1.alt_text;
    const resolvedA1Alt =
      typeof rawA1Alt === 'string'
        ? rawA1Alt
        : rawA1Alt && typeof rawA1Alt === 'object'
          ? (rawA1Alt['en-GB'] ?? Object.values(rawA1Alt)[0] ?? '')
          : '';
    assert.equal(resolvedA1Alt, 'Volunteers sorting donations');
    assert.equal(a1.isDecorative ?? a1.is_decorative, false);

    const patch2 = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(id)}`,
      { json: { altText: '', isDecorative: true } }
    );
    assertStatus(patch2, 200, 'PATCH asset isDecorative=true');

    const get2 = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(id)}`
    );
    assertStatus(get2, 200);
    const a2 = extractEntity(get2.json);
    assert.equal(a2.isDecorative ?? a2.is_decorative, true);
  });

  test('T1-MEDIA-06: GET .../accessibility/audit flags missing-alt asset and decrements count once fixed', async () => {
    const { id } = await uploadAsset({
      buffer: createValidPngBuffer(100, 100),
      filename: 'audit-target.png',
      mimeType: 'image/png',
      fields: { isDecorative: 'false' },
    });

    const extractAuditMissing = (payload) => {
      const items = extractList(payload, [
        'missingAltAssets',
        'missingAltText',
        'assets',
        'items',
        'issues',
        'data',
      ]);
      const count =
        typeof payload?.missingAltCount === 'number'
          ? payload.missingAltCount
          : typeof payload?.missingAltTextCount === 'number'
            ? payload.missingAltTextCount
            : typeof payload?.count === 'number'
              ? payload.count
              : typeof payload?.total === 'number'
                ? payload.total
                : items.length;
      return { items, count };
    };

    const auditBeforeRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/accessibility/audit`
    );
    assertStatus(auditBeforeRes, 200, 'GET accessibility/audit before fix');
    const beforeAudit = extractAuditMissing(auditBeforeRes.json);
    assert.ok(beforeAudit.count >= 1, `Expected missing alt count >= 1, got ${beforeAudit.count}`);
    assert.ok(
      beforeAudit.items.some((item) => (item.id ?? item.assetId ?? item.asset?.id) === id),
      `Expected asset ${id} in missing-alt audit items: ${auditBeforeRes.rawText}`
    );

    assertStatus(
      await adminClient.patch(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(id)}`,
        { json: { altText: 'Accessible description' } }
      ),
      200,
      'Fix asset altText'
    );

    const auditAfterRes = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/accessibility/audit`
    );
    assertStatus(auditAfterRes, 200, 'GET accessibility/audit after fix');
    const afterAudit = extractAuditMissing(auditAfterRes.json);
    assert.ok(
      !afterAudit.items.some((item) => (item.id ?? item.assetId ?? item.asset?.id) === id),
      `Fixed asset ${id} must no longer appear in missing-alt audit items`
    );
    assert.equal(
      afterAudit.count,
      beforeAudit.count - 1,
      `Expected missing-alt count to decrement by 1 (before=${beforeAudit.count}, after=${afterAudit.count})`
    );
  });
});
