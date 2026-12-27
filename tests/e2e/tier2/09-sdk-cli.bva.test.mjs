/**
 * Tier 2 BVA & Security E2E Tests — Area 9: Built SDK (`@cairn-cms/sdk`) & CLI (`@cairn-cms/cli`)
 * Test IDs: T2-SDK-01 .. T2-SDK-05, T2-CLI-01 .. T2-CLI-02 (7 tests)
 *
 * Opaque-box contract: dynamically loads built `packages/sdk/dist` and executes built
 * `packages/cli/dist` via `../helpers/process-utils.mjs` — verifies ALL 9 XSS rich-text
 * attack vectors, safe link preservation, circular reference hydration (< 2000ms),
 * SDK HTTP error propagation (404/401), `getImageUrl()` boundary safety, and CLI
 * error/help/idempotent `init --yes` contracts.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { getConfig } from '../helpers/config.mjs';
import {
  assertStatus,
  extractId,
} from '../helpers/http-client.mjs';
import {
  XSS_RICHTEXT_PAYLOADS,
  uniqueApiId,
} from '../helpers/fixtures.mjs';
import {
  loadBuiltSdk,
  resolveBuiltCli,
} from '../helpers/process-utils.mjs';
import {
  ensureAuthenticatedAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

/**
 * Return true if any HTML element tag contains an unescaped `on*=` event handler attribute
 * outside of quoted attribute values (so benign HTML-escaped text `&lt;img onerror=...&gt;`
 * or properly `&quot;`-escaped `href` values pass, while broken attribute injection fails).
 * @param {string} html
 * @returns {boolean}
 */
function hasUnescapedEventHandlerAttr(html) {
  const tagRe = /<[a-zA-Z][^>]*>/g;
  let match;
  while ((match = tagRe.exec(html)) !== null) {
    const stripped = match[0].replace(/=\s*(?:"[^"]*"|'[^']*')/g, '=""');
    if (/\s+on[a-z]+\s*=/i.test(stripped)) {
      return true;
    }
  }
  return false;
}

/**
 * Upgrade bare `/onerror\s*=/i` or `/onload\s*=/i` patterns to tag-attribute-context checks
 * so safe HTML-escaped text nodes (`&lt;img src=x onerror=alert(1)&gt;`) are not falsely flagged.
 * @param {RegExp} pat
 * @returns {RegExp}
 */
function toTagSafePattern(pat) {
  if (/^on(?:error|load)\\s\*=$/.test(pat.source)) {
    return /<[^>]*\bon[a-z]+\s*=/i;
  }
  return pat;
}

describe('Tier 2 BVA & Security — 09 SDK & CLI', () => {
  const cfg = getConfig();
  const cleanup = createCleanupRegistry();
  let sdk;
  let cli;
  let adminClient;
  let spaceSlug;
  let spaceBase;
  let keys;

  before(async () => {
    sdk = await loadBuiltSdk();
    cli = resolveBuiltCli();

    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    spaceSlug = auth.defaultSpace?.slug || cfg.spaceSlug;
    spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;

    keys = await createEphemeralApiKeys(adminClient, spaceSlug, 't2-sdk');
    cleanup.add(keys.cleanup, 'cleanup sdk/cli keys');
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('T2-SDK-01: renderRichTextToHtml escapes script tags, img onerror, svg onload, and attribute breakouts', () => {
    assert.equal(typeof sdk.renderRichTextToHtml, 'function', 'SDK must export renderRichTextToHtml');

    // Run text-injection & attribute-breakout vectors from canonical XSS_RICHTEXT_PAYLOADS
    const targetNames = ['scriptInTextNode', 'imgOnerrorInText', 'attributeBreakout'];
    for (const name of targetNames) {
      const vec = XSS_RICHTEXT_PAYLOADS.find((p) => p.name === name);
      assert.ok(vec, `Missing XSS vector ${name}`);
      const html = sdk.renderRichTextToHtml(vec.doc);
      assert.equal(typeof html, 'string');
      for (const pat of vec.forbiddenPatterns) {
        const effectivePat = toTagSafePattern(pat);
        assert.doesNotMatch(
          html,
          effectivePat,
          `XSS vector '${name}' leaked dangerous pattern ${effectivePat}: ${html}`
        );
      }
      assert.doesNotMatch(html, /<script\b/i, `XSS vector '${name}' leaked <script: ${html}`);
      assert.doesNotMatch(html, /<img\b/i, `XSS vector '${name}' leaked <img: ${html}`);
      assert.doesNotMatch(html, /<svg\b/i, `XSS vector '${name}' leaked <svg: ${html}`);
      assert.doesNotMatch(html, /<iframe\b/i, `XSS vector '${name}' leaked <iframe: ${html}`);
      assert.equal(
        hasUnescapedEventHandlerAttr(html),
        false,
        `XSS vector '${name}' leaked unescaped event handler attribute: ${html}`
      );
    }

    // Explicit combined text-node XSS probe (script, img onerror, svg onload, quote breakout)
    const combinedDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: '<script>alert(1)</script>' },
            { type: 'text', text: '<img src=x onerror=alert(1)>' },
            { type: 'text', text: '<svg onload=alert(1)>' },
            { type: 'text', text: '"><script>evil()</script>' },
          ],
        },
      ],
    };

    const html = sdk.renderRichTextToHtml(combinedDoc);
    assert.doesNotMatch(html, /<script\b/i, `Raw <script leaked: ${html}`);
    assert.doesNotMatch(html, /<img\b/i, `Raw <img leaked: ${html}`);
    assert.doesNotMatch(html, /<svg\b/i, `Raw <svg leaked: ${html}`);
    assert.doesNotMatch(html, /<iframe\b/i, `Raw <iframe leaked: ${html}`);
    assert.doesNotMatch(
      html,
      /<[^>]*\bon[a-z]+\s*=/i,
      `Unescaped event handler attribute leaked: ${html}`
    );
    assert.ok(
      html.includes('&lt;script&gt;'),
      `Expected literal <script> text to be safely HTML-escaped (&lt;script&gt;): ${html}`
    );
    assert.ok(
      html.includes('&lt;img'),
      `Expected literal <img> text to be safely HTML-escaped (&lt;img): ${html}`
    );
    assert.ok(
      html.includes('&lt;svg'),
      `Expected literal <svg> text to be safely HTML-escaped (&lt;svg): ${html}`
    );
  });

  test('T2-SDK-02: renderRichTextToHtml strips dangerous URI schemes while preserving https:// and mailto: links', () => {
    const uriVectorNames = [
      'javascriptHref',
      'obfuscatedJavascriptHref',
      'dataHtmlHref',
      'vbscriptHref',
    ];

    for (const name of uriVectorNames) {
      const vec = XSS_RICHTEXT_PAYLOADS.find((p) => p.name === name);
      assert.ok(vec, `Missing XSS URI vector ${name}`);
      const html = sdk.renderRichTextToHtml(vec.doc);
      for (const pat of vec.forbiddenPatterns) {
        assert.doesNotMatch(html, pat, `URI vector '${name}' leaked ${pat}: ${html}`);
      }
    }

    // Mixed document containing all dangerous URI schemes alongside safe https:// and mailto: links
    const mixedDoc = {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'JS lower',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
            {
              type: 'text',
              text: 'JS upper',
              marks: [{ type: 'link', attrs: { href: 'JAVASCRIPT:alert(1)' } }],
            },
            {
              type: 'text',
              text: 'JS spaced',
              marks: [{ type: 'link', attrs: { href: '  javascript:alert(1)' } }],
            },
            {
              type: 'text',
              text: 'Data HTML',
              marks: [{ type: 'link', attrs: { href: 'data:text/html,<script>alert(1)</script>' } }],
            },
            {
              type: 'text',
              text: 'VBScript',
              marks: [{ type: 'link', attrs: { href: 'vbscript:msgbox(1)' } }],
            },
            {
              type: 'text',
              text: 'Safe Website',
              marks: [{ type: 'link', attrs: { href: 'https://forthpantry.org.uk' } }],
            },
            {
              type: 'text',
              text: 'Safe Email',
              marks: [{ type: 'link', attrs: { href: 'mailto:info@forthpantry.org.uk' } }],
            },
          ],
        },
      ],
    };

    const html = sdk.renderRichTextToHtml(mixedDoc);
    assert.doesNotMatch(html, /javascript:/i, `javascript: URI leaked: ${html}`);
    assert.doesNotMatch(html, /data:text\/html/i, `data:text/html URI leaked: ${html}`);
    assert.doesNotMatch(html, /vbscript:/i, `vbscript: URI leaked: ${html}`);
    assert.doesNotMatch(html, /<script\b/i, `<script leaked from data URI: ${html}`);
    assert.doesNotMatch(html, /<iframe\b/i, `<iframe leaked: ${html}`);
    assert.equal(
      hasUnescapedEventHandlerAttr(html),
      false,
      `Unescaped event handler attribute leaked in mixed URI doc: ${html}`
    );

    assert.match(
      html,
      /<a\b[^>]*href="https:\/\/forthpantry\.org\.uk"[^>]*>/i,
      `Safe https:// link must be preserved: ${html}`
    );
    assert.match(
      html,
      /<a\b[^>]*href="mailto:info@forthpantry\.org\.uk"[^>]*>/i,
      `Safe mailto: link must be preserved: ${html}`
    );
  });

  test('T2-SDK-03: renderRichTextToHtml blocks rawHtml/iframe nodes, strips event attrs, passes ALL 9 XSS vectors, and handles null/empty safely', () => {
    // Full sweep over ALL 9 canonical XSS_RICHTEXT_PAYLOADS
    assert.equal(XSS_RICHTEXT_PAYLOADS.length, 9, 'Expected all 9 canonical XSS payloads');
    for (const vec of XSS_RICHTEXT_PAYLOADS) {
      const rendered = sdk.renderRichTextToHtml(vec.doc);
      assert.equal(typeof rendered, 'string', `Vector ${vec.name} must return string`);
      for (const pat of vec.forbiddenPatterns) {
        const effectivePat = toTagSafePattern(pat);
        assert.doesNotMatch(
          rendered,
          effectivePat,
          `Full sweep vector '${vec.name}' failed pattern ${effectivePat}: ${rendered}`
        );
      }
      assert.doesNotMatch(rendered, /<script\b/i, `Vector '${vec.name}' leaked <script: ${rendered}`);
      assert.doesNotMatch(rendered, /<img\b/i, `Vector '${vec.name}' leaked <img: ${rendered}`);
      assert.doesNotMatch(rendered, /<svg\b/i, `Vector '${vec.name}' leaked <svg: ${rendered}`);
      assert.doesNotMatch(rendered, /<iframe\b/i, `Vector '${vec.name}' leaked <iframe: ${rendered}`);
      assert.equal(
        hasUnescapedEventHandlerAttr(rendered),
        false,
        `Vector '${vec.name}' leaked unescaped event handler attribute: ${rendered}`
      );
    }

    // (a) rawHtml node with iframe javascript URI
    const rawHtmlOut = sdk.renderRichTextToHtml({
      type: 'doc',
      content: [{ type: 'rawHtml', text: "<iframe src='javascript:alert(1)'></iframe>" }],
    });
    assert.doesNotMatch(rawHtmlOut, /<iframe\b/i, `rawHtml iframe leaked: ${rawHtmlOut}`);
    assert.doesNotMatch(rawHtmlOut, /javascript:/i, `rawHtml javascript: leaked: ${rawHtmlOut}`);
    assert.doesNotMatch(
      rawHtmlOut,
      /<[^>]*\bon[a-z]+\s*=/i,
      `rawHtml event handler attribute leaked: ${rawHtmlOut}`
    );

    // (b) Paragraph with malicious event-handler attrs
    const attrOut = sdk.renderRichTextToHtml({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          attrs: { onclick: 'alert(1)', onmouseover: 'evil()' },
          content: [{ type: 'text', text: 'Benign charity copy' }],
        },
      ],
    });
    assert.doesNotMatch(
      attrOut,
      /<[^>]*\bon[a-z]+\s*=/i,
      `Event handler attribute leaked on paragraph: ${attrOut}`
    );
    assert.ok(attrOut.includes('Benign charity copy'), 'Safe paragraph text should remain intact');

    // (c) Malformed / null / empty inputs must return "" without throwing
    for (const emptyInput of [null, undefined, {}, { type: 'doc', content: [] }]) {
      const out = sdk.renderRichTextToHtml(emptyInput);
      assert.equal(out, '', `Expected "" for ${JSON.stringify(emptyInput)}, got ${JSON.stringify(out)}`);
    }
  });

  test('T2-SDK-04: SDK cycle-safe hydrateIncludes resolves circular A -> B -> A cleanly in < 2000ms', async () => {
    assert.equal(typeof sdk.createCairnClient, 'function', 'SDK must export createCairnClient');

    const ctApiId = uniqueApiId('sdk_cycle');
    assertStatus(
      await adminClient.post(`${spaceBase}/content-types`, {
        json: {
          apiId: ctApiId,
          name: 'SDK Cycle Node',
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true },
            { id: 'ref', name: 'Ref', type: 'reference', required: false },
          ],
        },
      }),
      [200, 201],
      'Create CT for SDK cycle test'
    );
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(ctApiId)}`);
    }, `delete CT ${ctApiId}`);

    const aRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: 'SDK Cycle A' } },
    });
    assertStatus(aRes, [200, 201], 'Create Entry A');
    const entryAId = extractId(aRes.json);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryAId)}`);
    }, `delete Entry A ${entryAId}`);

    const bRes = await adminClient.post(`${spaceBase}/entries`, {
      json: {
        contentType: ctApiId,
        fields: { title: 'SDK Cycle B', ref: { _type: 'entry', id: entryAId } },
      },
    });
    assertStatus(bRes, [200, 201], 'Create Entry B referencing A');
    const entryBId = extractId(bRes.json);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryBId)}`);
    }, `delete Entry B ${entryBId}`);

    assertStatus(
      await adminClient.patch(`${spaceBase}/entries/${encodeURIComponent(entryAId)}`, {
        json: { fields: { title: 'SDK Cycle A', ref: { _type: 'entry', id: entryBId } } },
      }),
      200,
      'Patch Entry A -> Entry B'
    );
    assertStatus(
      await adminClient.post(`${spaceBase}/entries/${encodeURIComponent(entryAId)}/publish`),
      200,
      'Publish Entry A'
    );
    assertStatus(
      await adminClient.post(`${spaceBase}/entries/${encodeURIComponent(entryBId)}/publish`),
      200,
      'Publish Entry B'
    );

    const client = sdk.createCairnClient({
      baseUrl: cfg.baseUrl,
      space: spaceSlug,
      accessToken: keys.deliveryKey,
    });

    const started = Date.now();
    const rawA = await client.getEntry(entryAId, { include: 2 });
    const elapsedMs = Date.now() - started;

    assert.ok(elapsedMs < 2000, `SDK circular hydration took ${elapsedMs}ms (must be < 2000ms)`);
    const entryA = rawA?.item || rawA;
    assert.ok(entryA && typeof entryA === 'object', 'Expected hydrated Entry A object');
    const hydratedB = entryA.fields?.ref;
    assert.ok(hydratedB && typeof hydratedB === 'object', 'Expected entryA.fields.ref to be hydrated');
    const hydratedBId = hydratedB.sys?.id || hydratedB.id;
    assert.equal(hydratedBId, entryBId, 'Hydrated reference must resolve to Entry B');
    assert.equal(hydratedB.fields?.title, 'SDK Cycle B', 'Hydrated Entry B must include its fields');
  });

  test('T2-SDK-05: SDK rejects with structured 404/401 errors and getImageUrl omits undefined/NaN', async () => {
    const client = sdk.createCairnClient({
      baseUrl: cfg.baseUrl,
      space: spaceSlug,
      accessToken: keys.deliveryKey,
    });

    // (a) Single-resource 404 returns null (documented @cairn-cms/sdk contract)
    //     AND collection endpoint on nonexistent space rejects with structured 404 CairnApiError
    const missingEntry = await client.getEntry('00000000-0000-4000-8000-000000000000');
    assert.equal(
      missingEntry,
      null,
      `Expected getEntry(missingUuid) to return null on HTTP 404, got: ${JSON.stringify(missingEntry)}`
    );

    const missingSpaceClient = sdk.createCairnClient({
      baseUrl: cfg.baseUrl,
      space: 'nonexistent-space-e2e-404',
      accessToken: keys.deliveryKey,
    });
    await assert.rejects(
      () => missingSpaceClient.getEntries(),
      (err) => {
        const status = err?.status ?? err?.statusCode;
        assert.equal(status, 404, `Expected structured 404 error, got: ${err?.message || err}`);
        assert.ok(
          typeof err?.code === 'string' && err.code.length > 0,
          `Expected non-empty error code on 404 CairnApiError, got: ${JSON.stringify(err?.code)}`
        );
        return true;
      }
    );

    // (b) 401 structured error with invalid key
    const badClient = sdk.createCairnClient({
      baseUrl: cfg.baseUrl,
      space: spaceSlug,
      accessToken: 'cairn_sdk_invalid_key_999',
    });
    await assert.rejects(
      () => badClient.getEntries(),
      (err) => {
        const status = err?.status ?? err?.statusCode;
        assert.equal(status, 401, `Expected structured 401 error, got: ${err?.message || err}`);
        return true;
      }
    );

    // (c) getImageUrl() boundary inputs
    assert.equal(typeof sdk.getImageUrl, 'function', 'SDK must export getImageUrl');
    const sampleAsset = {
      sys: { id: '11111111-1111-4111-8111-111111111111' },
      url: `/api/media/${spaceSlug}/11111111-1111-4111-8111-111111111111`,
      altText: 'Sample asset',
    };

    const urlEmpty = sdk.getImageUrl(sampleAsset, {});
    const urlUndef = sdk.getImageUrl(sampleAsset, {
      width: undefined,
      height: undefined,
      quality: undefined,
      format: undefined,
    });
    const urlNanMixed = sdk.getImageUrl(sampleAsset, {
      width: Number.NaN,
      height: undefined,
    });
    const urlAllNan = sdk.getImageUrl(sampleAsset, {
      width: Number.NaN,
      height: Number.NaN,
      quality: Number.NaN,
    });

    for (const u of [urlEmpty, urlUndef, urlNanMixed, urlAllNan]) {
      assert.equal(typeof u, 'string', 'getImageUrl must return a string');
      assert.ok(u.includes('/api/media/'), `Expected media path in URL, got '${u}'`);
      assert.equal(u.includes('undefined'), false, `URL must not contain 'undefined': '${u}'`);
      assert.equal(u.includes('NaN'), false, `URL must not contain 'NaN': '${u}'`);
    }
  });

  test('T2-CLI-01: cairn typegen exits non-zero with stderr on missing args, bad token, and unreachable URL without creating file', async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-t2-cli-typegen-'));
    try {
      // (a) Missing required flags
      const missingArgs = await cli.runCli(['typegen'], { cwd: tmpDir, timeoutMs: 15000 });
      assert.notEqual(missingArgs.code, 0, 'typegen with missing args must exit non-zero');
      assert.ok(
        (missingArgs.stderr || missingArgs.stdout).trim().length > 0,
        'typegen missing args must emit actionable error message'
      );

      // (b) Invalid token against live server
      const badTokenOut = path.join(tmpDir, 'bad-token-types.ts');
      const badToken = await cli.runCli(
        [
          'typegen',
          '--url',
          cfg.baseUrl,
          '--space',
          spaceSlug,
          '--token',
          'invalid_key_e2e_999',
          '--out',
          badTokenOut,
        ],
        { cwd: tmpDir, timeoutMs: 15000 }
      );
      assert.notEqual(badToken.code, 0, 'typegen with invalid token must exit non-zero');
      assert.ok(badToken.stderr.trim().length > 0, 'typegen invalid token must write to stderr');
      assert.equal(
        fs.existsSync(badTokenOut),
        false,
        'typegen with invalid token must NOT create output file'
      );

      // (c) Unreachable URL
      const unreachableOut = path.join(tmpDir, 'should-not-exist.ts');
      const unreachable = await cli.runCli(
        [
          'typegen',
          '--url',
          'http://127.0.0.1:1',
          '--space',
          spaceSlug,
          '--token',
          keys.deliveryKey,
          '--out',
          unreachableOut,
        ],
        { cwd: tmpDir, timeoutMs: 15000 }
      );
      assert.notEqual(unreachable.code, 0, 'typegen against unreachable URL must exit non-zero');
      assert.ok(unreachable.stderr.trim().length > 0, 'typegen unreachable URL must write to stderr');
      assert.equal(
        fs.existsSync(unreachableOut),
        false,
        'typegen against unreachable URL must NOT create should-not-exist.ts'
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('T2-CLI-02: cairn --help prints commands, unknown command exits non-zero, and repeated init --yes stays clean', async () => {
    // (a) --help
    const helpRes = await cli.runCli(['--help'], { timeoutMs: 15000 });
    assert.equal(helpRes.code, 0, `cairn --help must exit 0, stderr=${helpRes.stderr}`);
    assert.match(helpRes.stdout, /typegen/i, 'Help output must mention typegen');
    assert.match(helpRes.stdout, /init/i, 'Help output must mention init');

    // (b) Unknown command
    const bogusRes = await cli.runCli(['bogus-cmd'], { timeoutMs: 15000 });
    assert.notEqual(bogusRes.code, 0, 'Unknown CLI command must exit non-zero');

    // (c) Repeated `cairn init --yes` in the same temp directory
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-t2-cli-init-'));
    try {
      const firstInit = await cli.runCli(['init', '--yes'], { cwd: tmpDir, timeoutMs: 15000 });
      assert.equal(
        firstInit.code,
        0,
        `First cairn init --yes must exit 0, stderr=${firstInit.stderr}`
      );

      const secondInit = await cli.runCli(['init', '--yes'], { cwd: tmpDir, timeoutMs: 15000 });
      assert.equal(
        secondInit.code,
        0,
        `Second cairn init --yes must exit cleanly without crash, stderr=${secondInit.stderr}`
      );
      assert.doesNotMatch(
        secondInit.stderr,
        /\bat\s+[\w$.<>]+\s+\([^)]+\.(?:ts|js|mjs):\d+:\d+\)/,
        `Second init --yes must not print unhandled stack trace: ${secondInit.stderr}`
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
