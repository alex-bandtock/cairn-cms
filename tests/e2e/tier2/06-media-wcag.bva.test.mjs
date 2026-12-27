/**
 * Tier 2 BVA & Security E2E Tests — Area 6: Media Pipeline, sharp Transforms & Security
 * Test IDs: T2-MEDIA-01 .. T2-MEDIA-06 (6 tests)
 *
 * Opaque-box contract: verifies magic-byte MIME spoof rejection, oversized file
 * rejection (413), empty/missing multipart file rejection, out-of-range `sharp`
 * transform clamping/rejection (verified via binary headers), path-traversal
 * protection, and deleted/nonexistent asset 404 enforcement.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  assertStatus,
  assertErrorEnvelope,
  assertNoInternalLeak,
  extractId,
  extractList,
} from '../helpers/http-client.mjs';
import {
  createValidPngBuffer,
  createMalformedMediaPayloads,
  parsePngDimensions,
  parseWebpInfo,
  parseImageMagic,
  uniqueSlug,
} from '../helpers/fixtures.mjs';
import {
  ensureAuthenticatedAdmin,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

describe('Tier 2 BVA & Security — 06 Media Pipeline & Security', () => {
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

  test('T2-MEDIA-01: Spoofed MIME / magic-byte mismatches are all rejected and never persisted', async () => {
    const malformed = createMalformedMediaPayloads();
    const tag = uniqueSlug('spoof');

    const fakePngName = `${tag}-fake.png`;
    const htmlAsPng = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: Buffer.from('<html><script>alert(1)</script></html>', 'utf8'),
      filename: fakePngName,
      mimeType: 'image/png',
    });
    assertErrorEnvelope(htmlAsPng, [400, 415, 422]);

    const fakeJpgName = `${tag}-fake.jpg`;
    const shellAsJpg = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: malformed.shellAsJpeg.buffer,
      filename: fakeJpgName,
      mimeType: 'image/jpeg',
    });
    assertErrorEnvelope(shellAsJpg, [400, 415, 422]);

    const malwareExeName = `${tag}-malware.exe`;
    const exeAsOctet = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: malformed.exeAsPng.buffer,
      filename: malwareExeName,
      mimeType: 'application/octet-stream',
    });
    assertErrorEnvelope(exeAsOctet, [400, 415, 422]);

    const exeAsPngName = `${tag}-evil.png`;
    const exeAsPng = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: malformed.exeAsPng.buffer,
      filename: exeAsPngName,
      mimeType: 'image/png',
    });
    assertErrorEnvelope(exeAsPng, [400, 415, 422]);

    const svgXssName = `${tag}-icon.svg`;
    const svgAsSvg = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: malformed.svgWithScript.buffer,
      filename: svgXssName,
      mimeType: 'image/svg+xml',
    });
    assertErrorEnvelope(svgAsSvg, [400, 415, 422]);

    const svgAsPngName = `${tag}-svg-spoof.png`;
    const svgAsPng = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: malformed.svgWithScript.buffer,
      filename: svgAsPngName,
      mimeType: 'image/png',
    });
    assertErrorEnvelope(svgAsPng, [400, 415, 422]);

    const truncatedPngName = `${tag}-truncated.png`;
    const truncatedPng = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: malformed.truncatedPng.buffer,
      filename: truncatedPngName,
      mimeType: 'image/png',
    });
    assertErrorEnvelope(truncatedPng, [400, 415, 422]);

    // Confirm NONE of the spoofed/malformed files exist in the asset list
    const listRes = await adminClient.get(`${spaceBase}/assets`);
    assertStatus(listRes, 200, 'List assets after spoofed upload attempts');
    const assets = extractList(listRes.json, ['assets', 'items', 'data']);
    const forbiddenNames = new Set([
      fakePngName,
      fakeJpgName,
      malwareExeName,
      exeAsPngName,
      svgXssName,
      svgAsPngName,
      truncatedPngName,
    ]);
    const leaked = assets.filter(
      (a) =>
        forbiddenNames.has(a.filename) ||
        forbiddenNames.has(a.originalFilename) ||
        forbiddenNames.has(a.name)
    );
    assert.equal(leaked.length, 0, `Spoofed uploads must not appear in asset list: ${JSON.stringify(leaked)}`);
  });

  test('T2-MEDIA-02: Oversized media upload returns 413 JSON error envelope and server stays healthy', async () => {
    const malformed = createMalformedMediaPayloads();
    // 21 MB valid-PDF-headed buffer exceeds standard 10-20 MB single-file upload cap
    const oversizedBuf = malformed.largeBuffer(21 * 1024 * 1024);

    const res = await adminClient.upload(
      `${spaceBase}/assets`,
      {
        buffer: oversizedBuf,
        filename: `${uniqueSlug('oversized')}.pdf`,
        mimeType: 'application/pdf',
        fields: { title: 'Oversized Report' },
      },
      { timeoutMs: 30000 }
    );
    assertErrorEnvelope(res, 413);

    const healthRes = await adminClient.get('/healthz');
    assertStatus(healthRes, 200, 'GET /healthz after oversized upload rejection');
    assert.equal(healthRes.json?.status, 'ok');
  });

  test('T2-MEDIA-03: Empty file and missing multipart file field rejected (400/415/422)', async () => {
    const noFileRes = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: null,
      fields: { title: 'Missing File Field' },
    });
    assertErrorEnvelope(noFileRes, [400, 415, 422]);

    const malformed = createMalformedMediaPayloads();
    const emptyFileRes = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: malformed.emptyFile.buffer,
      filename: malformed.emptyFile.filename,
      mimeType: malformed.emptyFile.mimeType,
    });
    assertErrorEnvelope(emptyFileRes, [400, 415, 422]);
  });

  test('T2-MEDIA-04: Out-of-range sharp transform parameters never 500 and clamp or reject safely', async () => {
    const upRes = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: createValidPngBuffer(640, 480),
      filename: `${uniqueSlug('sharp-bva')}.png`,
      mimeType: 'image/png',
      fields: { title: 'Sharp BVA Source', altText: 'Highland moss test image' },
    });
    assertStatus(upRes, [200, 201], 'Upload 640x480 PNG for sharp BVA');
    const assetId = extractId(upRes.json);
    assert.ok(assetId, `Missing asset id: ${upRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/assets/${encodeURIComponent(assetId)}`);
    }, `delete sharp BVA asset ${assetId}`);

    const mediaPath = `/api/media/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(assetId)}`;
    const anon = createAdminClient(cfg.baseUrl);

    // (a) w=99999&fm=png -> 400 OR 200 with PNG width <= 2400
    const resWide = await anon.get(mediaPath, { query: { w: '99999', fm: 'png' } });
    assertStatus(resWide, [200, 400], '?w=99999&fm=png must never 500');
    if (resWide.status === 400) {
      assertErrorEnvelope(resWide, 400);
    } else {
      const png = parsePngDimensions(resWide.buffer);
      assert.equal(png.isPng, true, 'Expected valid PNG magic bytes');
      assert.ok(png.width > 0 && png.width <= 2400, `Expected clamped width <= 2400, got ${png.width}`);
    }

    // (b) w=1&fm=png -> 400 OR 200 with PNG width >= 16
    const resTiny = await anon.get(mediaPath, { query: { w: '1', fm: 'png' } });
    assertStatus(resTiny, [200, 400], '?w=1&fm=png must never 500');
    if (resTiny.status === 400) {
      assertErrorEnvelope(resTiny, 400);
    } else {
      const png = parsePngDimensions(resTiny.buffer);
      assert.equal(png.isPng, true, 'Expected valid PNG magic bytes');
      assert.ok(png.width >= 16, `Expected clamped width >= 16, got ${png.width}`);
    }

    // (c) q=0&fm=webp -> 400 OR 200 valid WebP
    const resLowQ = await anon.get(mediaPath, { query: { q: '0', fm: 'webp' } });
    assertStatus(resLowQ, [200, 400], '?q=0&fm=webp must never 500');
    if (resLowQ.status === 400) {
      assertErrorEnvelope(resLowQ, 400);
    } else {
      const webp = parseWebpInfo(resLowQ.buffer);
      assert.equal(webp.isWebp, true, 'Expected valid RIFF/WEBP magic bytes');
    }

    // (d) q=150&fm=jpeg -> 400 OR 200 valid JPEG
    const resHighQ = await anon.get(mediaPath, { query: { q: '150', fm: 'jpeg' } });
    assertStatus(resHighQ, [200, 400], '?q=150&fm=jpeg must never 500');
    if (resHighQ.status === 400) {
      assertErrorEnvelope(resHighQ, 400);
    } else {
      assert.equal(parseImageMagic(resHighQ.buffer), 'jpeg', 'Expected valid JPEG magic bytes');
    }

    // (e) fm=svg -> 400 OR safe raster fallback (NEVER image/svg+xml)
    const resSvg = await anon.get(mediaPath, { query: { fm: 'svg' } });
    assertStatus(resSvg, [200, 400], '?fm=svg must never 500');
    const svgCt = (resSvg.headers.get('content-type') || '').toLowerCase();
    assert.ok(!svgCt.includes('svg'), `Must NEVER serve SVG content-type, got '${svgCt}'`);
    if (resSvg.status === 400) {
      assertErrorEnvelope(resSvg, 400);
    } else {
      assert.ok(
        ['png', 'jpeg', 'webp', 'avif'].includes(parseImageMagic(resSvg.buffer)),
        'Fallback for fm=svg must be a safe raster image'
      );
    }

    // (f) fit=nonexistent -> 400 OR 200 valid image
    const resBadFit = await anon.get(mediaPath, { query: { w: '100', fit: 'nonexistent' } });
    assertStatus(resBadFit, [200, 400], '?fit=nonexistent must never 500');
    if (resBadFit.status === 400) {
      assertErrorEnvelope(resBadFit, 400);
    } else {
      assert.notEqual(parseImageMagic(resBadFit.buffer), 'unknown', 'Expected valid image bytes');
    }
  });

  test('T2-MEDIA-05: Path-traversal asset IDs return 400/401/404 and never leak filesystem files', async () => {
    const anon = createAdminClient(cfg.baseUrl);
    const mediaPaths = [
      `/api/media/${encodeURIComponent(spaceSlug)}/%2e%2e%2f%2e%2e%2fetc%2fpasswd`,
      `/api/media/${encodeURIComponent(spaceSlug)}/..%5c..%5cetc%5cpasswd`,
      '/api/media/..%2f..%2fetc/passwd',
    ];

    for (const p of mediaPaths) {
      const res = await anon.get(p);
      assertStatus(res, [400, 401, 404], `Path traversal ${p} must be blocked`);
      assert.ok(!res.rawText.includes('root:x:0:0'), `Traversal ${p} leaked /etc/passwd`);
      assertNoInternalLeak(res);
    }

    const adminPaths = [
      `${spaceBase}/assets/%2e%2e%2f%2e%2e%2fetc%2fpasswd`,
      `${spaceBase}/assets/..%5c..%5cetc%5cpasswd`,
    ];

    for (const p of adminPaths) {
      const res = await adminClient.get(p);
      assertStatus(res, [400, 401, 404], `Admin traversal ${p} must be blocked`);
      assert.ok(!res.rawText.includes('root:x:0:0'), `Admin traversal ${p} leaked /etc/passwd`);
      assertNoInternalLeak(res);
    }
  });

  test('T2-MEDIA-06: Deleting nonexistent asset returns 404 and deleted asset is immediately inaccessible', async () => {
    const missingDel = await adminClient.delete(
      `${spaceBase}/assets/00000000-0000-4000-8000-000000000000`
    );
    assertErrorEnvelope(missingDel, 404);

    const upRes = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: createValidPngBuffer(64, 64),
      filename: `${uniqueSlug('del-asset')}.png`,
      mimeType: 'image/png',
      fields: { altText: 'To be deleted' },
    });
    assertStatus(upRes, [200, 201], 'Upload asset for delete verification');
    const assetId = extractId(upRes.json);
    assert.ok(assetId, `Missing asset id: ${upRes.rawText}`);

    const anon = createAdminClient(cfg.baseUrl);
    const beforeDel = await anon.get(
      `/api/media/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(assetId)}`
    );
    assertStatus(beforeDel, 200, 'Asset must be accessible before deletion');

    const delRes = await adminClient.delete(`${spaceBase}/assets/${encodeURIComponent(assetId)}`);
    assertStatus(delRes, [200, 204], 'Delete asset');

    const afterDel = await anon.get(
      `/api/media/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(assetId)}`
    );
    assertErrorEnvelope(afterDel, 404);
  });
});
