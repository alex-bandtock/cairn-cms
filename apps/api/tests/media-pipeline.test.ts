import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spaces } from '../src/db/schema.js';
import {
  createElfBinary,
  createMinimalPdf,
  createPeBinary,
  createSafeSvg,
  createSpoofedHtml,
  createTestJpeg,
  createTestPng,
} from './helpers/fixtures.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';

function buildUploadForm(
  buffer: Buffer,
  filename: string,
  mimeType: string,
  extra?: Record<string, string>,
): FormData {
  const form = new FormData();
  form.set('file', new File([new Uint8Array(buffer)], filename, { type: mimeType }));
  if (extra) {
    for (const [k, v] of Object.entries(extra)) {
      form.set(k, v);
    }
  }
  return form;
}

describe('BE-18 Media Pipeline: Magic-Byte Validation, Atomic Quotas, WCAG Alt-Text & sharp Transforms', () => {
  let ctx: TestContext;
  const spaceSlug = 'forth-community-pantry';

  beforeEach(async () => {
    ctx = await createTestContext();
    await resetDatabase(ctx.pool);

    const setup = await ctx.client.json('/api/auth/setup', {
      method: 'POST',
      json: {
        name: 'Morag Admin',
        email: 'morag@forthpantry.org.uk',
        password: 'AdminPassword2026!',
        spaceName: 'Forth Community Pantry',
        spaceSlug,
      },
    });
    expect(setup.status).toBe(201);
  });

  afterEach(async () => {
    await ctx.dispose();
  });

  it('uploads PNG/JPEG with sharp dimension extraction, WCAG alt-text workflow, decorative hatch, and ETag rotation', async () => {
    const png = await createTestPng(180, 120);

    // 1. Upload PNG without altText -> wcagWarning: MISSING_ALT_TEXT
    const upload1 = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'pantry-hero.png', 'image/png', {
          title: 'Community Pantry Hero',
        }),
      },
    );
    expect(upload1.status).toBe(201);
    expect(upload1.data.wcagWarning).toBe('MISSING_ALT_TEXT');
    expect(upload1.data.asset.mimeType).toBe('image/png');
    expect(upload1.data.asset.width).toBe(180);
    expect(upload1.data.asset.height).toBe(120);
    expect(upload1.data.asset.missingAltText).toBe(true);

    const assetId = upload1.data.asset.id as string;

    // 2. Upload decorative JPEG -> no WCAG warning
    const jpeg = await createTestJpeg(200, 150);
    const upload2 = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(jpeg, 'divider.jpg', 'image/jpeg', {
          isDecorative: 'true',
        }),
      },
    );
    expect(upload2.status).toBe(201);
    expect(upload2.data.wcagWarning).toBeNull();
    expect(upload2.data.asset.isDecorative).toBe(true);
    expect(upload2.data.asset.missingAltText).toBe(false);

    // 3. List with ?missingAlt=true returns only the first image
    const missingList = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets?missingAlt=true`,
    );
    expect(missingList.status).toBe(200);
    expect(missingList.data.total).toBe(1);
    expect(missingList.data.missingAltCount).toBe(1);
    expect(missingList.data.items[0].id).toBe(assetId);

    // Capture ETag before PATCH
    const mediaBefore = await ctx.client.request(
      `/api/media/${spaceSlug}/${assetId}`,
    );
    expect(mediaBefore.status).toBe(200);
    const etagBefore = mediaBefore.headers.get('etag')!;
    expect(etagBefore).toBeTruthy();

    // If-None-Match returns 304 Not Modified
    const notModified = await ctx.client.request(
      `/api/media/${spaceSlug}/${assetId}`,
      { headers: { 'if-none-match': etagBefore } },
    );
    expect(notModified.status).toBe(304);

    // 4. PATCH altText resolves WCAG warning and rotates ETag
    await new Promise((r) => setTimeout(r, 15));
    const patched = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets/${assetId}`,
      {
        method: 'PATCH',
        json: {
          altText: {
            'en-GB': 'Volunteers packing fresh produce at Forth Community Pantry',
            gd: 'Saor-thoilich a’ pacadh glasraich ùra',
          },
        },
      },
    );
    expect(patched.status).toBe(200);
    expect(patched.data.wcagWarning).toBeNull();
    expect(patched.data.asset.missingAltText).toBe(false);

    const mediaAfter = await ctx.client.request(
      `/api/media/${spaceSlug}/${assetId}`,
    );
    expect(mediaAfter.status).toBe(200);
    expect(mediaAfter.headers.get('etag')).not.toBe(etagBefore);
  });

  it('rejects spoofed HTML, ELF, PE, and MIME-mismatched uploads with 415', async () => {
    const htmlAsPng = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(createSpoofedHtml(), 'evil.png', 'image/png'),
      },
    );
    expect(htmlAsPng.status).toBe(415);

    const elfAsPng = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(createElfBinary(), 'bin.png', 'image/png'),
      },
    );
    expect(elfAsPng.status).toBe(415);

    const peAsPdf = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(createPeBinary(), 'run.pdf', 'application/pdf'),
      },
    );
    expect(peAsPdf.status).toBe(415);

    // Real PDF declared as image/png -> 415 MIME_TYPE_MISMATCH
    const pdfAsPng = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(createMinimalPdf(), 'doc.png', 'image/png'),
      },
    );
    expect(pdfAsPng.status).toBe(415);
    expect(pdfAsPng.data.error.code).toBe('MIME_TYPE_MISMATCH');
  });

  it('supports PDF and SVG uploads with SVG sandbox CSP + attachment headers and blocks SVG transforms', async () => {
    const pdfRes = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(
          createMinimalPdf(),
          'annual-report-2026.pdf',
          'application/pdf',
        ),
      },
    );
    expect(pdfRes.status).toBe(201);
    expect(pdfRes.data.wcagWarning).toBeNull();
    expect(pdfRes.data.asset.mimeType).toBe('application/pdf');

    const svgRes = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(
          createSafeSvg(),
          'cairn-mark.svg',
          'image/svg+xml',
          { altText: 'Cairn stone mark' },
        ),
      },
    );
    expect(svgRes.status).toBe(201);
    const svgId = svgRes.data.asset.id as string;

    // SVG delivery MUST include sandbox CSP and Content-Disposition: attachment
    const svgDelivery = await ctx.client.request(
      `/api/media/${spaceSlug}/${svgId}`,
    );
    expect(svgDelivery.status).toBe(200);
    expect(svgDelivery.headers.get('content-type')).toBe('image/svg+xml');
    expect(svgDelivery.headers.get('content-security-policy')).toBe(
      "default-src 'none'; sandbox",
    );
    expect(svgDelivery.headers.get('content-disposition')).toContain(
      'attachment',
    );
    expect(svgDelivery.headers.get('x-content-type-options')).toBe('nosniff');

    // Requesting sharp transform on SVG or PDF must return 400
    const svgTransform = await ctx.client.json(
      `/api/media/${spaceSlug}/${svgId}?w=64&fm=webp`,
    );
    expect(svgTransform.status).toBe(400);
    expect(svgTransform.data.error.code).toBe('TRANSFORM_NOT_SUPPORTED');
  });

  it('performs on-the-fly sharp resize & WebP/AVIF/JPEG conversion, bounds validation, and traversal defense', async () => {
    const png = await createTestPng(240, 160);
    const upload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'banner.png', 'image/png', {
          altText: 'Edinburgh charity banner',
        }),
      },
    );
    expect(upload.status).toBe(201);
    const assetId = upload.data.asset.id as string;

    // WebP resize 64x64 cover
    const webpRes = await ctx.client.request(
      `/api/media/${spaceSlug}/${assetId}?w=64&h=64&fit=cover&q=75&fm=webp`,
    );
    expect(webpRes.status).toBe(200);
    expect(webpRes.headers.get('content-type')).toBe('image/webp');
    const webpBuf = Buffer.from(await webpRes.arrayBuffer());
    expect(webpBuf.subarray(0, 4).toString('ascii')).toBe('RIFF');
    expect(webpBuf.subarray(8, 12).toString('ascii')).toBe('WEBP');
    const webpMeta = await sharp(webpBuf).metadata();
    expect(webpMeta.width).toBe(64);
    expect(webpMeta.height).toBe(64);

    // JPEG resize w=120
    const jpegRes = await ctx.client.request(
      `/api/media/${spaceSlug}/${assetId}?w=120&fm=jpeg&q=80`,
    );
    expect(jpegRes.status).toBe(200);
    expect(jpegRes.headers.get('content-type')).toBe('image/jpeg');
    const jpegMeta = await sharp(
      Buffer.from(await jpegRes.arrayBuffer()),
    ).metadata();
    expect(jpegMeta.width).toBe(120);

    // AVIF conversion
    const avifRes = await ctx.client.request(
      `/api/media/${spaceSlug}/${assetId}?w=64&fm=avif&q=50`,
    );
    expect(avifRes.status).toBe(200);
    expect(avifRes.headers.get('content-type')).toBe('image/avif');

    // Out-of-bounds params -> 400
    expect(
      (await ctx.client.json(`/api/media/${spaceSlug}/${assetId}?w=5`)).status,
    ).toBe(400);
    expect(
      (await ctx.client.json(`/api/media/${spaceSlug}/${assetId}?w=5000`))
        .status,
    ).toBe(400);
    expect(
      (await ctx.client.json(`/api/media/${spaceSlug}/${assetId}?q=5`)).status,
    ).toBe(400);
    expect(
      (await ctx.client.json(`/api/media/${spaceSlug}/${assetId}?fm=bmp`))
        .status,
    ).toBe(400);

    // Traversal assetId -> 400 INVALID_ASSET_ID
    const traversal = await ctx.client.json(
      `/api/media/${spaceSlug}/..%2F..%2Fetc%2Fpasswd`,
    );
    expect(traversal.status).toBe(400);
    expect(traversal.data.error.code).toBe('INVALID_ASSET_ID');

    // Cross-space lookup -> 404
    const crossSpace = await ctx.client.json(
      `/api/media/nonexistent-space/${assetId}`,
    );
    expect(crossSpace.status).toBe(404);
  });

  it('enforces atomic storage quota (413) with zero quota leak and decrements quota on delete', async () => {
    const png = await createTestPng(120, 120);

    // Set space storage quota to just enough for 1 PNG, not 2
    await ctx.db
      .update(spaces)
      .set({ quotaMaxStorageBytes: png.byteLength + 100 })
      .where(eq(spaces.slug, spaceSlug));

    const first = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'first.png', 'image/png', {
          altText: 'First image',
        }),
      },
    );
    expect(first.status).toBe(201);

    // Second upload exceeds quota -> 413 STORAGE_QUOTA_EXCEEDED
    const second = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'second.png', 'image/png', {
          altText: 'Second image',
        }),
      },
    );
    expect(second.status).toBe(413);
    expect(second.data.error.code).toBe('STORAGE_QUOTA_EXCEEDED');

    // Verify storage_used_bytes did not leak
    const [spaceAfterReject] = await ctx.db
      .select()
      .from(spaces)
      .where(eq(spaces.slug, spaceSlug));
    expect(spaceAfterReject!.storageUsedBytes).toBe(png.byteLength);

    // Delete first asset -> quota returns to 0 and second upload now succeeds
    const del = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets/${first.data.asset.id}`,
      { method: 'DELETE' },
    );
    expect(del.status).toBe(200);
    expect(del.data.deleted).toBe(true);

    const [spaceAfterDelete] = await ctx.db
      .select()
      .from(spaces)
      .where(eq(spaces.slug, spaceSlug));
    expect(spaceAfterDelete!.storageUsedBytes).toBe(0);

    const retry = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'retry.png', 'image/png', {
          altText: 'Retry image',
        }),
      },
    );
    expect(retry.status).toBe(201);
  });
});
