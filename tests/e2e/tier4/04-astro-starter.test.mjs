/**
 * Tier 4 — Pillar 4: Astro Charity Starter (`examples/charity-starter`) Build & Live SSR Verification
 *
 * Strictly opaque-box verification:
 *   1. Build `examples/charity-starter` cleanly via `pnpm --dir examples/charity-starter build`
 *      (unless `CAIRN_SKIP_ASTRO_BUILD=1`), verifying `dist/server/entry.mjs` output.
 *   2. Live SSR `GET /`: HTTP 200, text/html, renders "Forth Community Pantry" and "SC049812".
 *   3. Non-vacuous live `?preview=1` draft diff: mutates an unpublished draft field on a
 *      visible entry via Admin API, proves `GET /` does NOT show the draft edit while
 *      `GET /?preview=1` renders both a preview banner AND the unpublished draft edit,
 *      then restores original draft unconditionally in `finally`.
 *   4. Scottish Gaelic locale (`?lang=gd` or discovered Gaelic link): HTTP 200, meaningful
 *      localized diff and Gaelic copy / `lang="gd"`.
 *   5. Extracts all `<img src="...">` URLs from `/` HTML and fetches each, asserting 200,
 *      `image/webp` + `parseWebpInfo()` (`RIFF....WEBP`) for `fm=webp` images and valid
 *      image magic bytes for all other images.
 */

import { describe, test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { randomBytes } from 'node:crypto';

import { getConfig, resolveRepoPath } from '../helpers/config.mjs';
import { assertStatus, extractEntity, extractList } from '../helpers/http-client.mjs';
import { parseWebpInfo, parseImageMagic } from '../helpers/fixtures.mjs';
import { runCommand } from '../helpers/process-utils.mjs';
import { ensureAuthenticatedAdmin } from '../helpers/bootstrap.mjs';

const cfg = getConfig();

/**
 * Decode common HTML entities in extracted attribute values.
 */
function decodeHtmlAttr(val) {
  return String(val || '')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>');
}

/**
 * Extract all `<img ... src="...">` URLs from an HTML string.
 */
function extractImgSrcs(html) {
  const urls = [];
  const imgTagRe = /<img\b[^>]*>/gi;
  let tagMatch;
  while ((tagMatch = imgTagRe.exec(html)) !== null) {
    const tag = tagMatch[0];
    const srcMatch = /\bsrc\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i.exec(tag);
    const raw = srcMatch ? srcMatch[1] || srcMatch[2] || srcMatch[3] : '';
    if (raw) {
      urls.push(decodeHtmlAttr(raw.trim()));
    }
  }
  return urls;
}

/**
 * Discover a Scottish Gaelic locale switcher link from homepage HTML (fallback `/?lang=gd`).
 */
function discoverGaelicHref(html) {
  const anchorRe = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m;
  while ((m = anchorRe.exec(html)) !== null) {
    const attrs = m[1] || '';
    const innerText = (m[2] || '').replace(/<[^>]+>/g, ' ').trim();
    const hrefMatch = /\bhref\s*=\s*(?:"([^"]+)"|'([^']+)')/i.exec(attrs);
    const href = hrefMatch ? decodeHtmlAttr(hrefMatch[1] || hrefMatch[2] || '') : '';
    if (!href) continue;

    if (
      /[?&]lang=gd\b/i.test(href) ||
      /[?&]locale=gd\b/i.test(href) ||
      /^\/gd(?:\/|\?|$)/i.test(href) ||
      /gàidhlig|gaelic/i.test(innerText)
    ) {
      return href;
    }
  }
  return '/?lang=gd';
}

/**
 * Extract `<main>...</main>` HTML body while stripping `<header>`, `<nav>`, `<footer>`,
 * `<script>`, and `<style>` blocks so nav links (such as a "Gàidhlig" switcher) never pollute
 * localized content assertions.
 */
function extractMainHtml(html) {
  const match = /<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(String(html || ''));
  if (!match) return '';
  return match[1]
    .replace(/<(header|nav|footer|script|style)\b[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .trim();
}

/**
 * Convert an HTML snippet to normalized plain text for non-vacuous content comparison.
 */
function htmlToPlainText(html) {
  return decodeHtmlAttr(String(html || '').replace(/<[^>]+>/g, ' '))
    .replace(/\s+/g, ' ')
    .trim();
}

const ALLOWED_FREE_TEXT_TYPES = new Set(['short_text', 'long_text']);
const CONSTRAINED_FIELD_KEY_RE =
  /(?:charity.?number|registration|regulator|slug|email|url|website|phone|tel|postcode|postal|zip|code|date|time|status|locale|currency|amount|count|id)$/i;
const PRIORITY_TEXT_KEY_RE =
  /^(?:title|name|headline|tagline|summary|mission|description|subtitle|intro|about)/i;

/**
 * Extract field definitions array from a content type entity.
 */
function getSchemaFields(contentType) {
  if (!contentType || typeof contentType !== 'object') return [];
  if (Array.isArray(contentType.fields)) return contentType.fields;
  if (Array.isArray(contentType.schema?.fields)) return contentType.schema.fields;
  return [];
}

/**
 * Find a safe, free-form `short_text` / `long_text` field value inside an entry's `fields`
 * object that appears verbatim in `homepageHtml` and is not schema-constrained.
 * Prioritizes prose keys (`title|name|headline|tagline|summary|mission|description`) and
 * returns a patched copy of `fields` with `marker` appended (leaving all other fields untouched).
 */
function findVisibleDraftPatch(entryFields, homepageHtml, marker, schemaFields = []) {
  if (!entryFields || typeof entryFields !== 'object') return null;

  const schemaByKey = new Map();
  for (const field of schemaFields) {
    const key = field?.key || field?.apiId || field?.name;
    if (key) schemaByKey.set(key, field);
  }

  const eligibleEntries = Object.entries(entryFields).filter(([key]) => {
    if (CONSTRAINED_FIELD_KEY_RE.test(key)) return false;

    const fieldDef = schemaByKey.get(key);
    if (fieldDef) {
      if (!ALLOWED_FREE_TEXT_TYPES.has(fieldDef.type)) return false;
      if (fieldDef.validations?.pattern || fieldDef.validations?.regex) return false;
      if (Array.isArray(fieldDef.validations?.options) && fieldDef.validations.options.length > 0) {
        return false;
      }
    }
    return true;
  });

  // Prioritize semantic prose fields (`title`, `name`, `headline`, `tagline`, `summary`, `mission`, `description`)
  eligibleEntries.sort(([a], [b]) => {
    const aPri = PRIORITY_TEXT_KEY_RE.test(a) ? 0 : 1;
    const bPri = PRIORITY_TEXT_KEY_RE.test(b) ? 0 : 1;
    return aPri - bPri;
  });

  for (const [key, val] of eligibleEntries) {
    const fieldDef = schemaByKey.get(key);
    const maxLength =
      typeof fieldDef?.validations?.maxLength === 'number' ? fieldDef.validations.maxLength : null;

    if (typeof val === 'string') {
      const text = val.trim();
      const candidate = `${text} ${marker}`;
      if (
        text.length >= 5 &&
        homepageHtml.includes(text) &&
        (maxLength === null || candidate.length <= maxLength)
      ) {
        return {
          fieldKey: key,
          patchedFields: { ...entryFields, [key]: candidate },
        };
      }
    }

    if (val && typeof val === 'object' && !Array.isArray(val) && typeof val['en-GB'] === 'string') {
      const enText = val['en-GB'].trim();
      const candidate = `${enText} ${marker}`;
      if (
        enText.length >= 5 &&
        homepageHtml.includes(enText) &&
        (maxLength === null || candidate.length <= maxLength)
      ) {
        return {
          fieldKey: key,
          patchedFields: {
            ...entryFields,
            [key]: { ...val, 'en-GB': candidate },
          },
        };
      }
    }
  }

  return null;
}

describe('Tier 4 — Pillar 4: Astro Charity Starter Build & Live SSR HTTP Verification', () => {
  const astroBaseUrl = cfg.astroUrl;
  const runTag = `t4as${randomBytes(4).toString('hex')}`;
  let cachedHomepageHtml = '';

  test(
    '1. Build `examples/charity-starter` cleanly and verify SSR entrypoint exists',
    { skip: cfg.skipAstroBuild ? 'Skipped via CAIRN_SKIP_ASTRO_BUILD=1' : false },
    async () => {
      const starterDir = resolveRepoPath('examples', 'charity-starter');
      const pkgPath = resolveRepoPath('examples', 'charity-starter', 'package.json');
      assert.ok(fs.existsSync(pkgPath), `Missing ${pkgPath}`);

      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
      const allDeps = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
      assert.ok(allDeps['@cairn-cms/sdk'], 'examples/charity-starter must depend on @cairn-cms/sdk');
      assert.ok(allDeps.astro, 'examples/charity-starter must depend on astro');

      const buildRes = await runCommand(
        'pnpm',
        ['--dir', starterDir, 'build'],
        { cwd: cfg.repoRoot, timeoutMs: 180000 }
      );
      assert.equal(
        buildRes.code,
        0,
        `Astro charity-starter build failed (exit ${buildRes.code}):\nstdout: ${buildRes.stdout.slice(-1000)}\nstderr: ${buildRes.stderr.slice(-1000)}`
      );

      const serverEntry = resolveRepoPath('examples', 'charity-starter', 'dist', 'server', 'entry.mjs');
      assert.ok(
        fs.existsSync(serverEntry),
        `Expected built Astro SSR entrypoint at ${serverEntry}`
      );
    }
  );

  test('2. Live SSR `GET /` returns 200 HTML with Forth Community Pantry (SC049812)', async () => {
    const resp = await fetch(`${astroBaseUrl}/`, {
      signal: AbortSignal.timeout(cfg.httpTimeoutMs),
    });
    assert.equal(resp.status, 200, `Expected 200 from ${astroBaseUrl}/, got ${resp.status}`);
    const ct = (resp.headers.get('content-type') || '').toLowerCase();
    assert.ok(ct.includes('text/html'), `Expected text/html for Astro /, got '${ct}'`);

    cachedHomepageHtml = await resp.text();
    assert.ok(
      cachedHomepageHtml.includes('Forth Community Pantry'),
      'Astro homepage HTML must contain "Forth Community Pantry"'
    );
    assert.ok(
      cachedHomepageHtml.includes('SC049812'),
      'Astro homepage HTML must contain OSCR charity number "SC049812"'
    );
    assert.match(cachedHomepageHtml, /<main\b/i, 'Astro homepage must render a <main> landmark');
    assert.match(cachedHomepageHtml, /<h1\b/i, 'Astro homepage must render an <h1> heading');
  });

  test('3. Live draft preview (`?preview=1`) displays preview banner AND unpublished draft diff vs `/`', async () => {
    if (!cachedHomepageHtml) {
      const r = await fetch(`${astroBaseUrl}/`, { signal: AbortSignal.timeout(cfg.httpTimeoutMs) });
      assert.equal(r.status, 200);
      cachedHomepageHtml = await r.text();
    }

    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    const adminClient = auth.client;
    const spaceSlug = auth.defaultSpace?.slug || cfg.spaceSlug;
    const draftMarker = `[PREVIEW-${runTag}]`;

    // Find an existing published entry whose field text is rendered on Astro homepage `/`
    const candidateTypes = ['org_profile', 'news_story', 'event', 'fundraising_appeal', 'support_service'];
    let targetEntry = null;
    let patchPlan = null;

    for (const ctApiId of candidateTypes) {
      const ctRes = await adminClient.get(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types/${encodeURIComponent(ctApiId)}`
      );
      const schemaFields = ctRes.status === 200 ? getSchemaFields(extractEntity(ctRes.json)) : [];

      const listRes = await adminClient.get(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries`,
        { query: { content_type: ctApiId, status: 'published', limit: 10 } }
      );
      if (listRes.status !== 200) continue;
      const entries = extractList(listRes.json);
      for (const entry of entries) {
        const plan = findVisibleDraftPatch(
          entry.fields,
          cachedHomepageHtml,
          draftMarker,
          schemaFields
        );
        if (plan) {
          targetEntry = entry;
          patchPlan = plan;
          break;
        }
      }
      if (targetEntry) break;
    }

    assert.ok(
      targetEntry && patchPlan,
      'Could not locate any published Forth Community Pantry entry whose text renders on Astro homepage /'
    );

    const entryId = targetEntry.id || targetEntry.sys?.id;
    const originalFields = structuredClone(targetEntry.fields);

    try {
      // Save working draft edit WITHOUT publishing
      const patchRes = await adminClient.patch(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(entryId)}`,
        { json: { fields: patchPlan.patchedFields } }
      );
      assertStatus(patchRes, 200, `Patch draft field '${patchPlan.fieldKey}' on entry ${entryId}`);

      // Public homepage `/` MUST NOT show the unpublished draft marker
      const liveResp = await fetch(`${astroBaseUrl}/`, {
        signal: AbortSignal.timeout(cfg.httpTimeoutMs),
      });
      assert.equal(liveResp.status, 200, 'Live Astro GET / after draft edit');
      const liveHtml = await liveResp.text();
      assert.equal(
        liveHtml.includes(draftMarker),
        false,
        `Public Astro GET / must NOT expose unpublished draft marker ${draftMarker}`
      );

      // Preview homepage `/?preview=1` MUST show preview banner AND the live unpublished draft marker
      const previewResp = await fetch(`${astroBaseUrl}/?preview=1`, {
        signal: AbortSignal.timeout(cfg.httpTimeoutMs),
      });
      assert.equal(previewResp.status, 200, 'Live Astro GET /?preview=1');
      const previewHtml = await previewResp.text();
      assert.match(
        previewHtml,
        /preview|draft/i,
        'Astro /?preview=1 must render a visible preview/draft banner'
      );
      assert.ok(
        previewHtml.includes(draftMarker),
        `Astro /?preview=1 must reflect live unpublished draft edit (${draftMarker}) on '${patchPlan.fieldKey}'`
      );
    } finally {
      // Unconditionally restore original working draft fields so seeded state stays clean
      await adminClient.patch(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries/${encodeURIComponent(entryId)}`,
        { json: { fields: originalFields } }
      );
    }
  });

  test('4. Scottish Gaelic locale (`?lang=gd` or discovered toggle) renders localized Gaelic copy', async () => {
    if (!cachedHomepageHtml) {
      const r = await fetch(`${astroBaseUrl}/`, { signal: AbortSignal.timeout(cfg.httpTimeoutMs) });
      assert.equal(r.status, 200);
      cachedHomepageHtml = await r.text();
    }

    const gdHref = discoverGaelicHref(cachedHomepageHtml);
    const gdUrl = new URL(gdHref, `${astroBaseUrl}/`).toString();

    const gdResp = await fetch(gdUrl, {
      signal: AbortSignal.timeout(cfg.httpTimeoutMs),
    });
    assert.equal(gdResp.status, 200, `Expected 200 for Scottish Gaelic route ${gdUrl}`);
    const ct = (gdResp.headers.get('content-type') || '').toLowerCase();
    assert.ok(ct.includes('text/html'), `Expected text/html for Gaelic route, got '${ct}'`);

    const gdHtml = await gdResp.text();

    // Extract `<main>...</main>` (stripping `<header>`, `<nav>`, `<footer>`) so the "Gàidhlig"
    // language switcher link outside `<main>` cannot cause a vacuous pass.
    const enMainHtml = extractMainHtml(cachedHomepageHtml);
    const gdMainHtml = extractMainHtml(gdHtml);
    assert.ok(enMainHtml.length > 0, 'English homepage must contain a non-empty <main> landmark');
    assert.ok(gdMainHtml.length > 0, `Gaelic route (${gdUrl}) must contain a non-empty <main> landmark`);

    const enMainText = htmlToPlainText(enMainHtml);
    const gdMainText = htmlToPlainText(gdMainHtml);
    assert.ok(gdMainText.length > 20, `Gaelic route (${gdUrl}) <main> text must be substantive`);
    assert.notEqual(
      gdMainText,
      enMainText,
      `Gaelic route (${gdUrl}) <main> copy must genuinely differ from en-GB <main> copy`
    );

    assert.match(
      gdMainText,
      /Fàilte|Coimhearsnachd|Lìte|Tachartasan|Naidheachdan|Biadh|Seirbheisean|Taic|Iomairt|Sgioba|Poileasaidh|Bùth|Muinntir|Chlann|Suipeir|Dùn\s+Èideann|Alba|Ghàidhlig|[ÀÈÌÒÙàèìòù]/i,
      `Expected Gaelic route (${gdUrl}) <main> body to contain Scottish Gaelic CMS copy, got: ${gdMainText.slice(0, 400)}`
    );
  });

  test('5. All extracted `<img src="...">` URLs resolve 200 with valid WebP / raster magic bytes', async () => {
    if (!cachedHomepageHtml) {
      const r = await fetch(`${astroBaseUrl}/`, { signal: AbortSignal.timeout(cfg.httpTimeoutMs) });
      assert.equal(r.status, 200);
      cachedHomepageHtml = await r.text();
    }

    const rawSrcs = extractImgSrcs(cachedHomepageHtml);
    const uniqueSrcs = Array.from(new Set(rawSrcs));
    assert.ok(
      uniqueSrcs.length >= 1,
      'Astro homepage must render at least one <img src="..."> element'
    );

    let webpMediaCount = 0;

    for (const src of uniqueSrcs) {
      const resolvedUrl = new URL(src, `${astroBaseUrl}/`).toString();
      const imgResp = await fetch(resolvedUrl, {
        signal: AbortSignal.timeout(cfg.httpTimeoutMs),
      });
      assert.equal(
        imgResp.status,
        200,
        `Astro <img> URL failed to load (${resolvedUrl}): HTTP ${imgResp.status}`
      );

      const buf = Buffer.from(await imgResp.arrayBuffer());
      assert.ok(buf.length > 0, `Astro <img> URL returned 0 bytes (${resolvedUrl})`);

      const ct = (imgResp.headers.get('content-type') || '').toLowerCase();
      if (/[?&]fm=webp\b/i.test(resolvedUrl)) {
        webpMediaCount += 1;
        assert.ok(
          ct.includes('image/webp'),
          `Expected image/webp Content-Type for ${resolvedUrl}, got '${ct}'`
        );
        const webpInfo = parseWebpInfo(buf);
        assert.equal(
          webpInfo.isWebp,
          true,
          `Expected RIFF....WEBP binary header for ${resolvedUrl}`
        );
        assert.ok(
          webpInfo.width > 0 && webpInfo.height > 0,
          `Expected valid WebP dimensions for ${resolvedUrl}, got ${webpInfo.width}x${webpInfo.height}`
        );
      } else if (ct.includes('image/svg+xml') || /\.svg(?:\?|$)/i.test(resolvedUrl)) {
        assert.match(buf.toString('utf8'), /<svg\b/i, `Expected valid <svg> for ${resolvedUrl}`);
      } else {
        const magic = parseImageMagic(buf);
        assert.ok(
          ['webp', 'png', 'jpeg', 'avif'].includes(magic),
          `Expected valid raster image magic bytes for ${resolvedUrl}, detected '${magic}' (content-type='${ct}')`
        );
      }
    }

    assert.ok(
      webpMediaCount >= 1,
      `Expected at least one Astro <img> to use Cairn WebP transform (fm=webp); found srcs: ${uniqueSrcs.join(', ')}`
    );
  });
});
