import sharp from 'sharp';
import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { spaces } from '../src/db/schema.js';
import { hasUnsafeSvgContent } from '../src/media/mime.js';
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

  it('rejects active/malicious SVG XSS and XXE vectors (including quoted-> and CSS-escape bypasses) with 415 UNSUPPORTED_MEDIA_TYPE and persists 0 assets', async () => {
    const vectors: Array<{ name: string; content: string }> = [
      {
        name: 'script-and-onload.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>',
      },
      {
        name: 'event-handler-only.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect width="10" height="10"/></svg>',
      },
      {
        name: 'foreign-object.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><foreignObject><body><img src=x onerror=alert(1)></body></foreignObject></svg>',
      },
      {
        name: 'entity-javascript-uri.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><a href="&#x6a;avascript:alert(1)"><text>x</text></a></svg>',
      },
      {
        name: 'xxe-doctype.svg',
        content:
          '<!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><svg>&xxe;</svg>',
      },
      {
        name: 'external-use-and-css.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>@import url("https://evil.example/x.css");</style><use href="https://evil.example/sprite.svg#x"/></svg>',
      },
      // Challenger 1 Defect 1: valid XML '>' inside quoted attribute values
      {
        name: 'quoted-gt-double-onload.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" aria-label="1 > 0" onload="alert(1)"><rect width="10" height="10"/></svg>',
      },
      {
        name: 'quoted-gt-single-onload.svg',
        content:
          "<svg xmlns=\"http://www.w3.org/2000/svg\" title='x>y' onload='alert(1)'><rect width=\"10\" height=\"10\"/></svg>",
      },
      {
        name: 'quoted-gt-image-onerror.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><image data-label="a>b" href="x" onerror="alert(1)"/></svg>',
      },
      {
        name: 'quoted-gt-external-use-https.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><use data-x=">" href="https://evil.example/payload.svg#x"/></svg>',
      },
      {
        name: 'quoted-gt-external-use-proto-rel.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use id="a" data-gt=">" xlink:href="//evil.example/p.svg#x"/></svg>',
      },
      // Challenger 1 Defect 2: CSS Syntax Level 3 backslash escapes & comments
      {
        name: 'css-hex-escape-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>@\\69 mport url("https://evil.example/x.css");</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'css-hex-escape-javascript-url.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(java\\73 cript:alert(1))" width="10" height="10"/></svg>',
      },
      {
        name: 'css-hex-escape-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="width:exp\\72 ession(alert(1))" width="10" height="10"/></svg>',
      },
      {
        name: 'css-hex-escape-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="behav\\69 or:url(xss.htc)" width="10" height="10"/></svg>',
      },
      {
        name: 'css-hex-escape-moz-binding.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="-moz-b\\69 nding:url(xss.xml#x)" width="10" height="10"/></svg>',
      },
      {
        name: 'css-backslash-newline-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>@im\\\nport url("https://evil.example/x.css");</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'css-comment-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>@/*x*/import url("https://evil.example/x.css");</style><rect width="10" height="10"/></svg>',
      },
      // Challenger 1 Defense-in-depth: dangerous XML & JS data: URIs
      {
        name: 'data-application-xml.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><a href="data:application/xml;base64,PHN2Zy8+"><text>x</text></a></svg>',
      },
      {
        name: 'data-text-xml.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><a href="data:text/xml;base64,PHN2Zy8+"><text>x</text></a></svg>',
      },
      {
        name: 'data-text-javascript.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><a href="data:text/javascript,alert(1)"><text>x</text></a></svg>',
      },
      {
        name: 'data-application-javascript.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><a href="data:application/javascript,alert(1)"><text>x</text></a></svg>',
      },
      {
        name: 'data-text-ecmascript.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><a href="data:text/ecmascript,alert(1)"><text>x</text></a></svg>',
      },
      {
        name: 'data-application-ecmascript.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><a href="data:application/ecmascript,alert(1)"><text>x</text></a></svg>',
      },
      // Round 3: W3C XML 1.0 NCName dot & Unicode namespace prefix bypasses
      {
        name: 'xml-ncname-dot-s1-script.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s.1="http://www.w3.org/2000/svg"><s.1:script>alert(1)</s.1:script><rect width="10" height="10"/></svg>',
      },
      {
        name: 'xml-ncname-dot-ab-script.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:a.b="http://www.w3.org/2000/svg"><a.b:script>alert(document.domain)</a.b:script></svg>',
      },
      {
        name: 'xml-ncname-dot-foreignobject.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s.1="http://www.w3.org/2000/svg" xmlns:h.1="http://www.w3.org/1999/xhtml"><s.1:foreignObject><h.1:iframe src="https://evil.example"/></s.1:foreignObject></svg>',
      },
      {
        name: 'xml-ncname-dot-use-https.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s.1="http://www.w3.org/2000/svg"><s.1:use href="https://evil.example/payload.svg#x"/></svg>',
      },
      {
        name: 'xml-ncname-dot-xlink-href.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:x.1="http://www.w3.org/1999/xlink"><use x.1:href="https://evil.example/payload.svg#x"/></svg>',
      },
      {
        name: 'xml-ncname-dot-smil-set.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s.1="http://www.w3.org/2000/svg"><s.1:set attributeName="fill" to="red"/></svg>',
      },
      {
        name: 'xml-ncname-unicode-script.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:é="http://www.w3.org/2000/svg"><é:script>alert(1)</é:script><rect width="10" height="10"/></svg>',
      },
      {
        name: 'xml-ncname-dot-event-attr.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:s.1="http://www.w3.org/2000/svg" s.1:onload="alert(1)"><rect width="10" height="10"/></svg>',
      },
      // Round 3: Fake /* ... */ comment-smuggling vectors (attributes, titles, CSS strings)
      {
        name: 'fake-comment-attr-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" data-open="/*"><style>@\\69 mport url("https://evil.example/x.css");</style><rect data-close="*/" width="10" height="10"/></svg>',
      },
      {
        name: 'fake-comment-title-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><title>/*</title><style>@\\69 mport url("https://evil.example/x.css");</style><title>*/</title><rect width="10" height="10"/></svg>',
      },
      {
        name: 'fake-comment-title-real-css-comment-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><title>/*</title><style>@/*x*/import url("https://evil.example/x.css");</style><title>*/</title><rect width="10" height="10"/></svg>',
      },
      {
        name: 'fake-comment-inline-style-js.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:\'/*\';background:url(java\\73 cript:alert(1));content:\'*/\'" width="10" height="10"/></svg>',
      },
      {
        name: 'fake-comment-inline-style-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:\'/*\';width:exp\\72 ession(alert(1));content:\'*/\'" width="10" height="10"/></svg>',
      },
      {
        name: 'fake-comment-inline-style-behavior-moz.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:\'/*\';behav\\69 or:url(xss.htc);-moz-b\\69 nding:url(xss.xml#x);content:\'*/\'" width="10" height="10"/></svg>',
      },
      {
        name: 'fake-comment-style-string-js.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*"}rect{background:url(java\\73 cript:alert(1))}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'fake-comment-attr-data-svg.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" data-open="/*"><style>rect{background:url(\\64 ata:image/svg+xml;base64,PHN2Zz4=)}</style><rect data-close="*/" width="10" height="10"/></svg>',
      },
      // Round 3: CSS pass-ordering hex-fusion with escaped newline (\\<LF>) + mixed comment/newline
      {
        name: 'css-hex-newline-fusion-js.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{background:url("java\\73\\\ncript:alert(1)")}</style></svg>',
      },
      {
        name: 'css-hex-newline-fusion-data-html.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{background:url("data:\\74\\\next/html;base64,PHNjcmlwdD5hbGVydCgxKTwvc2NyaXB0Pg==")}</style></svg>',
      },
      {
        name: 'css-hex-newline-fusion-data-svg.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>.x{background:url("data:i\\6d\\\nage/svg+xml;base64,PHN2Zy8+")}</style></svg>',
      },
      {
        name: 'css-hex-newline-fusion-vbs.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(\'vb\\73\\\ncript:msgbox(1)\')"/></svg>',
      },
      {
        name: 'css-comment-and-escaped-newline-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>@im/*x*/\\\nport url("https://evil.example/x.css");</style><rect width="10" height="10"/></svg>',
      },
      // Round 4: Challenger 1 R3 CSS string escape quote-parity & XML 1.0 &quot;/&apos; bypasses
      {
        name: 'adv-01-escaped-dquote-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"\\"";}rect{behavior/*x*/:url("xss.htc")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-02-escaped-dquote-moz-binding.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"\\"";}rect{-moz-binding/*x*/:url("xss.xml#x")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-03-escaped-dquote-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"\\"";}rect{width:expression/*x*/(alert(1))}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-05-inline-escaped-squote-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:\'/*\';content:\'\\\'\';behavior/*x*/:url(\'xss.htc\');content:\'*/\'" width="10" height="10"/></svg>',
      },
      {
        name: 'adv-06-hex-dquote-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"\\22 ";}rect{behavior/*x*/:url("xss.htc")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-10-escaped-dquote-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"\\"";}@/*x*/import url("https://evil.example/x.css");b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-11-escaped-dquote-comment-newline-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"\\"";}@im/*x*/\\\nport url("https://evil.example/x.css");b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-07-inline-xml-quot-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:&quot;/*&quot;;behavior/*x*/:url(xss.htc);content:&quot;*/&quot;" width="10" height="10"/></svg>',
      },
      {
        name: 'adv-07b-inline-xml-quot-moz-binding.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:&quot;/*&quot;;-moz-binding/*x*/:url(xss.xml#x);content:&quot;*/&quot;" width="10" height="10"/></svg>',
      },
      {
        name: 'adv-07c-inline-xml-quot-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:&quot;/*&quot;;width:expression/*x*/(alert(1));content:&quot;*/&quot;" width="10" height="10"/></svg>',
      },
      {
        name: 'adv-09-inline-xml-apos-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:&apos;/*&apos;;behavior/*x*/:url(xss.htc);content:&apos;*/&apos;" width="10" height="10"/></svg>',
      },
      {
        name: 'adv-08a-style-xml-quot-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:&quot;/*&quot;;}rect{behavior/*x*/:url(xss.htc)}b{content:&quot;*/&quot;;}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-08b-style-xml-quot-moz-binding.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:&quot;/*&quot;;}rect{-moz-binding/*x*/:url(xss.xml#x)}b{content:&quot;*/&quot;;}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-08c-style-xml-quot-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:&quot;/*&quot;;}rect{width:expression/*x*/(alert(1))}b{content:&quot;*/&quot;;}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'adv-12-style-xml-quot-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:&quot;/*&quot;;}@/*x*/import url("https://evil.example/x.css");b{content:&quot;*/&quot;;}</style><rect width="10" height="10"/></svg>',
      },
      // CSS3 §4.3.4 bad-string newline termination, escaped CRLF, and §4.3.7 hex+LF whitespace
      {
        name: 'css3-bad-string-newline-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"unclosed\n}@/*x*/import url("https://evil.example/x.css");b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'css3-hex-escape-trailing-lf-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"\\22\n";}rect{behavior/*x*/:url("xss.htc")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'css3-escaped-crlf-string-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*";content:"a\\\r\nb";}rect{behavior/*x*/:url("xss.htc")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      // Round 5: CSS3 §4.3.7 outside-string escaped quotes (Reviewer 2 R4 / Challenger 1 & 2 R4)
      {
        name: 'r4-outside-string-custom-prop-dquote-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*"}rect{--\\":1;behavior/*x*/:url("xss.htc")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-custom-prop-dquote-moz.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*"}rect{--\\":1;-moz-binding/*x*/:url("xss.xml#x")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-custom-prop-dquote-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*"}rect{--\\":1;width:expression/*x*/(alert(1))}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-custom-prop-dquote-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*"}b{--\\":1}@/*x*/import url("https://evil.example/x.css");c{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-inline-squote-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:\'/*\';--\\\':1;behavior/*x*/:url(\'xss.htc\');content:\'*/\'" width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-inline-squote-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="content:\'/*\';--\\\':1;width:expression/*x*/(alert(1));content:\'*/\'" width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-selector-dot-dquote-x.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*"}.\\"x{behavior/*x*/:url("xss.htc")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-selector-x-dquote-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:"/*"}.x\\"{color:red}rect{behavior/*x*/:url(\'xss.htc\')}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-selector-x-squote-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:\'/*\'}.x\\\'{color:red}rect{behavior/*x*/:url("xss.htc")}b{content:\'*/\'}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-layer-escaped-comment-quote.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>@layer a\\/\\*b\\";@/*x*/import url(\'https://evil.example/x.css\');a{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-outside-string-inline-xml-quot-escape.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="--x\\&quot;: &quot;/*&quot;; behavior/*c*/: url(a.htc)"/></svg>',
      },
      {
        name: 'r4-outside-string-supports-dquote.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>@supports (--x\\": "/*") { .y{behavior/*c*/:url(a.htc)} }</style></svg>',
      },
      {
        name: 'r4-outside-string-url-escaped-dquote.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{background:url(https://example.com/a\\"b);content:"/*"} b{behavior/*c*/:url(a.htc)}</style></svg>',
      },
      {
        name: 'r4-outside-string-escaped-backslash-before-real-string.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>.x\\\\{content:"/*"}rect{behavior/*x*/:url("xss.htc")}b{content:"*/"}</style><rect width="10" height="10"/></svg>',
      },
      // Round 5: W3C XML 1.0 §2.7 CDATA literal entity preservation (Challenger 1 R4-NEW-06..09)
      {
        name: 'r4-cdata-quot-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[a{content:"/*";content:"&quot;";}rect{behavior/*x*/:url(\'xss.htc\')}b{content:"*/"}]]></style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-cdata-quot-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[a{content:"/*";content:"&quot;";}@/*x*/import url(\'https://evil.example/x.css\');b{content:"*/"}]]></style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-cdata-num34-moz-binding.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[a{content:"/*";content:"&#34;";}rect{-moz-binding/*x*/:url(\'xss.xml#x\')}b{content:"*/"}]]></style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-cdata-apos-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[a{content:\'/*\';content:\'&apos;\';}rect{width:expression/*x*/(alert(1))}b{content:\'*/\'}]]></style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-cdata-mixed-outside-entities-split-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{content:&quot;/*&quot;;}<![CDATA[b{content:"&quot;";}@im/*x*/\\\nport url("https://evil.example/x.css");]]>c{content:&quot;*/&quot;;}</style><rect width="10" height="10"/></svg>',
      },
      // Round 5: CSS3 §4.3.6 unquoted url(x/*) & escaped \75 rl(x/*) (Challenger 1 R4-NEW-10..12 + combos)
      {
        name: 'r4-unquoted-url-fake-comment-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{background:url(x/*)}rect{behavior/*x*/:url(xss.htc)}b{background:url(*/)}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-unquoted-url-inline-moz-binding.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(x/*);-moz-binding/*x*/:url(xss.xml#x);mask:url(*/)" width="10" height="10"/></svg>',
      },
      {
        name: 'r4-unquoted-url-inline-expression.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="background:url(x/*);width:expression/*x*/(alert(1));mask:url(*/)" width="10" height="10"/></svg>',
      },
      {
        name: 'r4-escaped-url-75rl-fake-comment-behavior.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{background:\\75 rl(x/*)}rect{behavior/*x*/:url(xss.htc)}b{background:url(*/)}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-unquoted-url-split-import-newline.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{background:url(x/*)}@im/*x*/\\\nport url("https://evil.example/x.css");b{background:url(*/)}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-escaped-url-split-import-newline.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{background:\\75 rl(x/*)}@im/*x*/\\\nport url("https://evil.example/x.css");b{background:url(*/)}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r4-unquoted-url-escaped-behavior-nested-comment.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{background:url(x/*)}rect{behav\\69 or/* a /* b */:url(xss.htc)}b{background:url(*/)}</style><rect width="10" height="10"/></svg>',
      },
      // Round 6: Challenger 1 R5 XML/CDATA <style> parser differentials & strict static-SVG allowlist enforcement
      {
        name: 'r5-cdata-comment-desync-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style><![CDATA[/*<!--*/]]>@im<!--x-->port url("https://evil.example/a.css");</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r5-style-child-element-import.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>@im<g/>port url("https://evil.example/b.css");</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r6-style-element-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><style>a{fill:red}</style><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r6-inline-style-attr-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect style="fill:red" width="10" height="10"/></svg>',
      },
      {
        name: 'r6-cdata-section-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><text><![CDATA[hello]]></text></svg>',
      },
      {
        name: 'r6-unquoted-attr-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect width=10 height=10/></svg>',
      },
      {
        name: 'r6-duplicate-attr-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" width="20" height="10"/></svg>',
      },
      {
        name: 'r6-mismatched-closing-tag-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><g></rect></svg>',
      },
      {
        name: 'r6-trailing-second-root-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg><svg xmlns="http://www.w3.org/2000/svg"/>',
      },
      {
        name: 'r6-foreign-xmlns-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/1999/xhtml"><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r6-external-fill-url-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" fill="url(https://evil.example/p.svg#g)"/></svg>',
      },
      {
        name: 'r6-href-on-rect-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg"><rect href="#box" width="10" height="10"/></svg>',
      },
      {
        name: 'r6-xml-stylesheet-pi-rejected.svg',
        content:
          '<?xml version="1.0"?><?xml-stylesheet type="text/xsl" href="https://evil.example/x.xsl"?><svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10"/></svg>',
      },
      {
        name: 'r6-unicode-casefold-attr-rejected.svg',
        content:
          '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink"><use xlin\u212A:href="#box"/></svg>',
      },
    ];

    for (const vec of vectors) {
      const res = await ctx.client.json(
        `/api/admin/spaces/${spaceSlug}/assets`,
        {
          method: 'POST',
          body: buildUploadForm(
            Buffer.from(vec.content, 'utf8'),
            vec.name,
            'image/svg+xml',
          ),
        },
      );
      expect(res.status, `Expected 415 for ${vec.name}`).toBe(415);
      expect(res.data.error.code, `Expected UNSUPPORTED_MEDIA_TYPE for ${vec.name}`).toBe(
        'UNSUPPORTED_MEDIA_TYPE',
      );
    }

    const list = await ctx.client.json(`/api/admin/spaces/${spaceSlug}/assets`);
    expect(list.status).toBe(200);
    expect(list.data.total).toBe(0);
    expect(list.data.items).toHaveLength(0);
  });

  it('scans 200 KiB clean and adversarial SVGs in strictly O(n) time (< 100 ms) without ReDoS', () => {
    const payloads: Array<{ name: string; svg: string; expectUnsafe: boolean }> = [
      {
        name: 'clean-200k-repeated-xml-comments',
        svg: `<svg xmlns="http://www.w3.org/2000/svg">${'<!-- moss -->'.repeat(16_000)}<rect width="10" height="10" fill="#2B5B44"/></svg>`,
        expectUnsafe: false,
      },
      {
        name: 'clean-200k-nested-g-tags',
        svg: `<svg xmlns="http://www.w3.org/2000/svg">${'<g>'.repeat(28_000)}<rect width="10" height="10"/>${'</g>'.repeat(28_000)}</svg>`,
        expectUnsafe: false,
      },
      {
        name: 'clean-200k-quoted-gt-aria-label',
        svg: `<svg xmlns="http://www.w3.org/2000/svg" aria-label="${'1 > 0 '.repeat(34_000)}"><rect width="10" height="10" fill="#2B5B44"/></svg>`,
        expectUnsafe: false,
      },
      {
        name: 'clean-200k-backslashes-in-aria-label',
        svg: `<svg xmlns="http://www.w3.org/2000/svg" aria-label="${'\\\\'.repeat(100_000)}"><rect width="10" height="10"/></svg>`,
        expectUnsafe: false,
      },
      {
        name: 'unsafe-200k-unclosed-xml-comment',
        svg: `<svg xmlns="http://www.w3.org/2000/svg"><!--${'a'.repeat(200_000)}</svg>`,
        expectUnsafe: true,
      },
      {
        name: 'unsafe-200k-unclosed-css-style',
        svg: `<svg xmlns="http://www.w3.org/2000/svg"><rect style="${'/*a'.repeat(68_000)}" width="10" height="10"/></svg>`,
        expectUnsafe: true,
      },
      {
        name: 'unsafe-200k-quote-storm-style',
        svg: `<svg xmlns="http://www.w3.org/2000/svg"><style>/*${'"'.repeat(100_000)}${"'".repeat(100_000)}</style><rect width="10" height="10"/></svg>`,
        expectUnsafe: true,
      },
      {
        name: 'unsafe-200k-rgb-whitespace-redos-probe',
        svg: `<svg xmlns="http://www.w3.org/2000/svg"><rect width="10" height="10" fill="rgb(${' '.repeat(200_000)}!"/></svg>`,
        expectUnsafe: true,
      },
      {
        name: 'unsafe-200k-unclosed-quote-in-attr',
        svg: `<svg xmlns="http://www.w3.org/2000/svg" aria-label="${'a'.repeat(200_000)}></svg>`,
        expectUnsafe: true,
      },
    ];

    for (const p of payloads) {
      const t0 = performance.now();
      const res = hasUnsafeSvgContent(p.svg);
      const elapsedMs = performance.now() - t0;
      expect(res, `Unexpected result for ${p.name}`).toBe(p.expectUnsafe);
      expect(
        elapsedMs,
        `Expected ${p.name} (${p.svg.length} B) to finish in < 100 ms, took ${elapsedMs.toFixed(2)} ms`,
      ).toBeLessThan(100);
    }

    // Structural rejections: <style>, <![CDATA[, double prolog, malformed comment, out-of-range entity
    expect(
      hasUnsafeSvgContent(
        '<svg xmlns="http://www.w3.org/2000/svg"><style>@/*x*/import url("https://evil.example/x.css");</style></svg>',
      ),
    ).toBe(true);
    expect(
      hasUnsafeSvgContent(
        '<svg xmlns="http://www.w3.org/2000/svg"><style>@im<!--x-->port url("https://evil.example/x.css");</style></svg>',
      ),
    ).toBe(true);
    expect(
      hasUnsafeSvgContent(
        '<svg xmlns="http://www.w3.org/2000/svg" aria-label="&#x110000;"/>',
      ),
    ).toBe(true);
  });

  it('accepts clean static SVGs with attribute styling, local gradient/use refs, quoted >, XML prolog, comments, and benign prose without false positives', async () => {
    const cleanSvg =
      '<svg xmlns="http://www.w3.org/2000/svg" aria-label="1 > 0" width="32" height="32"><defs><rect id="box" width="10" height="10" fill="#2B5B44"/></defs><use href="#box"/><text>Click on this button</text></svg>';

    const res = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(
          Buffer.from(cleanSvg, 'utf8'),
          'clean-gt-and-use.svg',
          'image/svg+xml',
          { altText: 'Accessible vector icon with internal use reference' },
        ),
      },
    );
    expect(res.status).toBe(201);
    expect(res.data.asset.mimeType).toBe('image/svg+xml');
    expect(res.data.wcagWarning).toBeNull();

    const cleanQuotedOnSvg =
      '<?xml version="1.0" encoding="UTF-8"?><!-- brand moss --><svg xmlns="http://www.w3.org/2000/svg" aria-label="click on=1" width="16" height="16"><defs><linearGradient id="grad"><stop offset="0%" stop-color="#2B5B44"/><stop offset="100%" stop-color="rgb(43, 91, 68)"/></linearGradient></defs><circle cx="8" cy="8" r="6" fill="url(#grad)" transform="translate(0, 0)"/><text>&lt;script&gt; is an HTML tag</text></svg>';
    const res2 = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(
          Buffer.from(cleanQuotedOnSvg, 'utf8'),
          'clean-quoted-on.svg',
          'image/svg+xml',
          { altText: 'Benign label containing on=, XML prolog, XML comment, url(#grad), and escaped script prose' },
        ),
      },
    );
    expect(res2.status).toBe(201);
    expect(res2.data.asset.mimeType).toBe('image/svg+xml');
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

  it('treats ASCII control and Unicode whitespace-only altText consistently across AssetDTO, /assets?missingAlt=true, /stats, /accessibility/audit, and publish WCAG gate', async () => {
    const png = await createTestPng(64, 64);

    // 1. Multipart upload with JSON map containing tabs & newlines
    const tabNlUpload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'ws-tab-nl.png', 'image/png', {
          altText: JSON.stringify({ 'en-GB': '  \t\n  ' }),
        }),
      },
    );
    expect(tabNlUpload.status).toBe(201);
    expect(tabNlUpload.data.asset.missingAltText).toBe(true);
    expect(tabNlUpload.data.wcagWarning).toBe('MISSING_ALT_TEXT');
    const tabNlId = tabNlUpload.data.asset.id as string;

    // 2. Multipart upload with JSON map containing all ASCII control whitespace (\t\n\r\f\v)
    const asciiCtrlUpload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'ws-ascii-ctrl.png', 'image/png', {
          altText: JSON.stringify({ 'en-GB': ' \t\n\r\f\v ' }),
        }),
      },
    );
    expect(asciiCtrlUpload.status).toBe(201);
    expect(asciiCtrlUpload.data.asset.missingAltText).toBe(true);
    expect(asciiCtrlUpload.data.wcagWarning).toBe('MISSING_ALT_TEXT');
    const asciiCtrlId = asciiCtrlUpload.data.asset.id as string;

    // 3. Upload valid image then PATCH with plain string "\t\n"
    const patchTabNlUpload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'patch-tab-nl.png', 'image/png', {
          altText: 'Temporary valid alt text',
        }),
      },
    );
    expect(patchTabNlUpload.status).toBe(201);
    expect(patchTabNlUpload.data.asset.missingAltText).toBe(false);
    const patchTabNlId = patchTabNlUpload.data.asset.id as string;

    const patchTabNl = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets/${patchTabNlId}`,
      {
        method: 'PATCH',
        json: { altText: '\t\n' },
      },
    );
    expect(patchTabNl.status).toBe(200);
    expect(patchTabNl.data.asset.missingAltText).toBe(true);
    expect(patchTabNl.data.wcagWarning).toBe('MISSING_ALT_TEXT');

    // 4. Upload valid image then PATCH with Unicode NBSP / EM space / ideographic space / BOM
    const patchUnicodeUpload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'patch-unicode-ws.png', 'image/png', {
          altText: 'Another valid alt text',
        }),
      },
    );
    expect(patchUnicodeUpload.status).toBe(201);
    const patchUnicodeId = patchUnicodeUpload.data.asset.id as string;

    const patchUnicode = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets/${patchUnicodeId}`,
      {
        method: 'PATCH',
        json: { altText: '\u00A0\u2003\u3000\uFEFF' },
      },
    );
    expect(patchUnicode.status).toBe(200);
    expect(patchUnicode.data.asset.missingAltText).toBe(true);
    expect(patchUnicode.data.wcagWarning).toBe('MISSING_ALT_TEXT');

    // 5. Control assets that MUST NOT be flagged as missing alt text
    const validPlainUpload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'valid-plain.png', 'image/png', {
          altText: '  Real alt text  ',
        }),
      },
    );
    expect(validPlainUpload.status).toBe(201);
    expect(validPlainUpload.data.asset.missingAltText).toBe(false);
    expect(validPlainUpload.data.wcagWarning).toBeNull();
    const validPlainId = validPlainUpload.data.asset.id as string;

    const validJsonUpload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'valid-json.png', 'image/png', {
          altText: JSON.stringify({ 'en-GB': ' \tLeith Pantry\u00A0 ' }),
        }),
      },
    );
    expect(validJsonUpload.status).toBe(201);
    expect(validJsonUpload.data.asset.missingAltText).toBe(false);
    expect(validJsonUpload.data.wcagWarning).toBeNull();
    const validJsonId = validJsonUpload.data.asset.id as string;

    const decorativeUpload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(png, 'decorative-ws.png', 'image/png', {
          altText: JSON.stringify({ 'en-GB': '\t\n' }),
          isDecorative: 'true',
        }),
      },
    );
    expect(decorativeUpload.status).toBe(201);
    expect(decorativeUpload.data.asset.missingAltText).toBe(false);
    expect(decorativeUpload.data.wcagWarning).toBeNull();

    const pdfUpload = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets`,
      {
        method: 'POST',
        body: buildUploadForm(
          createMinimalPdf(),
          'newsletter.pdf',
          'application/pdf',
        ),
      },
    );
    expect(pdfUpload.status).toBe(201);
    expect(pdfUpload.data.asset.missingAltText).toBe(false);

    const expectedMissingIds = [
      tabNlId,
      asciiCtrlId,
      patchTabNlId,
      patchUnicodeId,
    ].sort();

    // 6. Verify GET /assets?missingAlt=true, GET /assets, GET /stats, and GET /accessibility/audit match 100%
    const [missingFilterRes, allAssetsRes, statsRes, auditRes] =
      await Promise.all([
        ctx.client.json(
          `/api/admin/spaces/${spaceSlug}/assets?missingAlt=true`,
        ),
        ctx.client.json(`/api/admin/spaces/${spaceSlug}/assets`),
        ctx.client.json(`/api/admin/spaces/${spaceSlug}/stats`),
        ctx.client.json(`/api/admin/spaces/${spaceSlug}/accessibility/audit`),
      ]);

    expect(missingFilterRes.status).toBe(200);
    expect(missingFilterRes.data.total).toBe(4);
    expect(missingFilterRes.data.missingAltCount).toBe(4);
    const filteredIds = (
      missingFilterRes.data.items as Array<{ id: string }>
    )
      .map((item) => item.id)
      .sort();
    expect(filteredIds).toEqual(expectedMissingIds);

    expect(allAssetsRes.status).toBe(200);
    expect(allAssetsRes.data.total).toBe(8);
    expect(allAssetsRes.data.missingAltCount).toBe(4);

    expect(statsRes.status).toBe(200);
    expect(statsRes.data.assets.total).toBe(8);
    expect(statsRes.data.assets.images).toBe(7);
    expect(statsRes.data.assets.missingAltText).toBe(4);

    expect(auditRes.status).toBe(200);
    expect(auditRes.data.summary.missingAltAssetsCount).toBe(4);
    const auditIds = (
      auditRes.data.missingAltAssets as Array<{ id: string }>
    )
      .map((item) => item.id)
      .sort();
    expect(auditIds).toEqual(expectedMissingIds);

    // 7. Verify publish WCAG gate blocks every whitespace-only image with 422 WCAG_ALT_TEXT_REQUIRED
    //    while permitting valid padded alt text images
    const ctRes = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
      {
        method: 'POST',
        json: {
          apiId: 'wcag_banner',
          name: 'WCAG Banner',
          fields: [
            {
              id: 'title',
              name: 'Title',
              type: 'short_text',
              required: true,
              localized: false,
            },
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
      },
    );
    expect(ctRes.status).toBe(201);

    const createAndPublish = async (title: string, assetId: string) => {
      const entryRes = await ctx.client.json(
        `/api/admin/spaces/${spaceSlug}/entries`,
        {
          method: 'POST',
          json: {
            contentType: 'wcag_banner',
            fields: {
              title,
              heroImage: { _type: 'asset', id: assetId },
            },
          },
        },
      );
      expect(entryRes.status).toBe(201);
      const entryId = entryRes.data.entry.id as string;
      const pubRes = await ctx.client.json(
        `/api/admin/spaces/${spaceSlug}/entries/${entryId}/publish`,
        { method: 'POST', json: {} },
      );
      return { entryId, pubRes };
    };

    for (const [label, assetId] of [
      ['Tab Newline JSON', tabNlId],
      ['Patched Tab Newline', patchTabNlId],
      ['Patched Unicode Whitespace', patchUnicodeId],
    ] as const) {
      const { pubRes } = await createAndPublish(label, assetId);
      expect(pubRes.status, `Expected 422 for ${label}`).toBe(422);
      expect(pubRes.data.error.code).toBe('WCAG_ALT_TEXT_REQUIRED');
    }

    const validPlainPub = await createAndPublish(
      'Valid Plain Alt',
      validPlainId,
    );
    expect(validPlainPub.pubRes.status).toBe(200);
    expect(validPlainPub.pubRes.data.entry.status).toBe('published');

    const validJsonPub = await createAndPublish('Valid JSON Alt', validJsonId);
    expect(validJsonPub.pubRes.status).toBe(200);
    expect(validJsonPub.pubRes.data.entry.status).toBe('published');

    // 8. Fixing the Unicode-whitespace asset drops all 3 counts from 4 -> 3 and unblocks publish
    const fixedRes = await ctx.client.json(
      `/api/admin/spaces/${spaceSlug}/assets/${patchUnicodeId}`,
      {
        method: 'PATCH',
        json: { altText: '  Updated accessible description  ' },
      },
    );
    expect(fixedRes.status).toBe(200);
    expect(fixedRes.data.asset.missingAltText).toBe(false);
    expect(fixedRes.data.wcagWarning).toBeNull();

    const [missingAfter, statsAfter, auditAfter] = await Promise.all([
      ctx.client.json(`/api/admin/spaces/${spaceSlug}/assets?missingAlt=true`),
      ctx.client.json(`/api/admin/spaces/${spaceSlug}/stats`),
      ctx.client.json(`/api/admin/spaces/${spaceSlug}/accessibility/audit`),
    ]);
    expect(missingAfter.data.total).toBe(3);
    expect(missingAfter.data.missingAltCount).toBe(3);
    expect(statsAfter.data.assets.missingAltText).toBe(3);
    expect(auditAfter.data.summary.missingAltAssetsCount).toBe(3);

    const fixedPub = await createAndPublish('Now Valid Alt', patchUnicodeId);
    expect(fixedPub.pubRes.status).toBe(200);
    expect(fixedPub.pubRes.data.entry.status).toBe('published');
  });
});
