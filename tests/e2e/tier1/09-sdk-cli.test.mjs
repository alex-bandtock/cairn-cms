/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area I: Built @cairn-cms/sdk Client, Hydration, RichText Renderer, getImageUrl & @cairn-cms/cli
 *
 * Strictly opaque-box: loads built `packages/sdk/dist` and executes built `packages/cli/dist`
 * exclusively via `../helpers/process-utils.mjs`.
 *
 * Tests: T1-SDK-01 .. T1-SDK-05, T1-CLI-01 .. T1-CLI-02 (7 tests)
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
  ensureAuthenticatedAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';
import {
  loadBuiltSdk,
  resolveBuiltCli,
  compileTypeScriptInTempDir,
} from '../helpers/process-utils.mjs';
import {
  createValidPngBuffer,
  parseWebpInfo,
  uniqueApiId,
  uniqueSlug,
} from '../helpers/fixtures.mjs';

const cfg = getConfig();

/**
 * Recursively collect all regular files under `dir`.
 * @param {string} dir
 * @returns {string[]}
 */
function listFilesRecursive(dir) {
  const results = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...listFilesRecursive(full));
    } else if (entry.isFile()) {
      results.push(full);
    }
  }
  return results;
}

describe('Tier 1 — Built @cairn-cms/sdk & @cairn-cms/cli', () => {
  const cleanup = createCleanupRegistry();
  let sdk;
  let adminClient;
  let space;
  let deliveryKey;
  let previewKey;

  let chainCtApiId;
  let singletonCtApiId;
  let assetCId;
  let entryDId;
  let entryBId;
  let entryAId;
  let entryASlug;
  let singletonEntryId;
  let draftOnlyId;

  before(async () => {
    sdk = await loadBuiltSdk(cfg.repoRoot);
    assert.equal(typeof sdk.createCairnClient, 'function', 'SDK must export createCairnClient');
    assert.equal(
      typeof sdk.renderRichTextToHtml,
      'function',
      'SDK must export renderRichTextToHtml'
    );
    assert.equal(typeof sdk.getImageUrl, 'function', 'SDK must export getImageUrl');

    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    assert.ok(auth.defaultSpace?.slug, 'Expected default space');
    space = auth.defaultSpace.slug;

    const keys = await createEphemeralApiKeys(adminClient, space, 't1-sdk');
    cleanup.add(keys.cleanup, 'cleanup ephemeral SDK/CLI API keys');
    deliveryKey = keys.deliveryKey;
    previewKey = keys.previewKey;

    // Upload Asset C (640x480 PNG)
    const assetRes = await adminClient.upload(
      `/api/admin/spaces/${encodeURIComponent(space)}/assets`,
      {
        buffer: createValidPngBuffer(640, 480),
        filename: 'sdk-hero.png',
        mimeType: 'image/png',
        fields: { title: 'SDK Hero Image', altText: 'Forth Community Pantry storefront' },
      }
    );
    assertStatus(assetRes, 201, 'Upload SDK test asset');
    assetCId = extractId(assetRes.json);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(assetCId)}`
      );
    }, `delete asset ${assetCId}`);

    // Create Chain Content Type (A -> B -> D & Asset C)
    chainCtApiId = uniqueApiId('sdk_chain');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: chainCtApiId,
          name: 'SDK Chain Fixture',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
            { id: 'slug', name: 'Slug', type: 'slug', required: false, localized: false },
            { id: 'ref', name: 'Reference', type: 'reference', required: false, localized: false },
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
    }, `delete content type ${chainCtApiId}`);

    const createAndPublish = async (fields, slug) => {
      const r = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
        json: { contentType: chainCtApiId, slug, fields },
      });
      assertStatus(r, 201);
      const id = extractId(r.json);
      cleanup.add(async () => {
        await adminClient.delete(
          `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`
        );
      }, `delete entry ${id}`);
      assertStatus(
        await adminClient.post(
          `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}/publish`
        ),
        200
      );
      return id;
    };

    entryDId = await createAndPublish({ title: 'SDK Leaf D' }, uniqueSlug('sdk-d'));
    entryBId = await createAndPublish(
      {
        title: 'SDK Middle B',
        ref: { _type: 'entry', id: entryDId },
        photo: { _type: 'asset', id: assetCId },
      },
      uniqueSlug('sdk-b')
    );
    entryASlug = uniqueSlug('sdk-a');
    entryAId = await createAndPublish(
      {
        title: 'SDK Root A',
        slug: entryASlug,
        ref: { _type: 'entry', id: entryBId },
      },
      entryASlug
    );

    // Draft-only entry for preview client test
    const draftRes = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
      json: {
        contentType: chainCtApiId,
        slug: uniqueSlug('sdk-draft'),
        fields: { title: 'SDK Preview Draft Only' },
      },
    });
    assertStatus(draftRes, 201);
    draftOnlyId = extractId(draftRes.json);
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(draftOnlyId)}`
      );
    }, `delete draft entry ${draftOnlyId}`);

    // Singleton content type + published entry
    singletonCtApiId = uniqueApiId('sdk_sgl');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: singletonCtApiId,
          name: 'SDK Singleton Fixture',
          isSingleton: true,
          fields: [
            { id: 'tagline', name: 'Tagline', type: 'short_text', required: true, localized: false },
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

    const sglRes = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
      json: {
        contentType: singletonCtApiId,
        slug: uniqueSlug('sdk-sgl'),
        fields: { tagline: 'Built for UK Charities' },
      },
    });
    assertStatus(sglRes, 201);
    singletonEntryId = extractId(sglRes.json);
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
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('T1-SDK-01: createCairnClient exercises all 6 core Delivery methods against live API', async () => {
    const client = sdk.createCairnClient({
      baseUrl: cfg.baseUrl,
      space,
      accessToken: deliveryKey,
    });

    const col = await client.getEntries({ contentType: chainCtApiId });
    assert.ok(Array.isArray(col.items) && col.items.length === 3, `Expected 3 published items, got ${col.items?.length}`);
    assert.equal(col.total, 3);

    const single = await client.getEntry(entryAId);
    const singleEntry = single?.item || single;
    assert.equal(singleEntry?.sys?.id, entryAId);
    assert.equal(singleEntry?.fields?.title, 'SDK Root A');

    const bySlug = await client.getEntryBySlug(chainCtApiId, entryASlug);
    const slugEntry = bySlug?.item || bySlug;
    assert.equal(slugEntry?.sys?.id, entryAId);
    assert.equal(slugEntry?.fields?.title, 'SDK Root A');

    const sgl = await client.getSingleton(singletonCtApiId);
    const sglEntry = sgl?.item || sgl;
    assert.equal(sglEntry?.sys?.id, singletonEntryId);
    assert.equal(sglEntry?.fields?.tagline, 'Built for UK Charities');

    const cts = await client.getContentTypes();
    const ctList = Array.isArray(cts) ? cts : cts?.items || cts?.contentTypes || [];
    assert.ok(
      ctList.some((c) => (c.apiId ?? c.api_id) === chainCtApiId),
      'getContentTypes() must include installed test content type'
    );

    const assetRes = await client.getAsset(assetCId);
    const asset = assetRes?.asset || assetRes?.item || assetRes;
    assert.ok(
      typeof asset?.url === 'string' && asset.url.includes(`/api/media/${space}/${assetCId}`),
      `Expected asset URL containing /api/media/${space}/${assetCId}, got ${JSON.stringify(asset)}`
    );
    assert.equal(asset?.altText ?? asset?.alt_text, 'Forth Community Pantry storefront');
  });

  test('T1-SDK-02: client.withPreview(previewKey) accesses drafts while keeping base client delivery-only', async () => {
    const deliveryClient = sdk.createCairnClient({
      baseUrl: cfg.baseUrl,
      space,
      accessToken: deliveryKey,
    });
    const previewClient = deliveryClient.withPreview(previewKey);

    const prevCol = await previewClient.getEntries({ contentType: chainCtApiId });
    assert.equal(prevCol?.sys?.preview, true, 'previewClient collection must have sys.preview === true');
    assert.ok(
      prevCol.items.some((i) => i.sys.id === draftOnlyId),
      'previewClient.getEntries() must include draft-only entry'
    );

    const prevDraft = await previewClient.getEntry(draftOnlyId);
    const prevDraftObj = prevDraft?.item || prevDraft;
    assert.equal(prevDraftObj?.sys?.id, draftOnlyId);
    assert.equal(prevDraftObj?.fields?.title, 'SDK Preview Draft Only');

    // Original client MUST remain immutable & delivery-only
    const delivCol = await deliveryClient.getEntries({ contentType: chainCtApiId });
    assert.equal(delivCol?.sys?.preview, false, 'Original client must keep sys.preview === false');
    assert.ok(
      !delivCol.items.some((i) => i.sys.id === draftOnlyId),
      'Original delivery client must NOT return draft-only entry'
    );

    // Documented @cairn-cms/sdk 404 contract: single-resource getEntry() returns null on HTTP 404
    // (or may reject with a 404 error), and must NEVER return the draft-only entry or throw TypeError.
    let delivDraftRes;
    try {
      delivDraftRes = await deliveryClient.getEntry(draftOnlyId);
    } catch (err) {
      assert.ok(
        !(err instanceof TypeError),
        `Original delivery client must not throw TypeError: ${err?.stack || err}`
      );
      const status = err?.status ?? err?.statusCode;
      const is404 =
        status === 404 ||
        (status === undefined && /\b404\b|not found/i.test(String(err?.message || '')));
      assert.ok(
        is404,
        `Original delivery client must return null or reject with HTTP 404 for draft-only entry, got status=${status}, message=${err?.message || err}`
      );
      delivDraftRes = null;
    }
    assert.equal(
      delivDraftRes,
      null,
      `Original delivery client must NOT return draft-only entry; got ${JSON.stringify(delivDraftRes)}`
    );
  });

  test('T1-SDK-03: Automatic include=2 hydration resolves A -> B -> (D, Asset C) in getEntry and getEntries', async () => {
    const client = sdk.createCairnClient({
      baseUrl: cfg.baseUrl,
      space,
      accessToken: deliveryKey,
    });

    const single = await client.getEntry(entryAId, { include: 2 });
    const entryA = single?.item || single;

    const hydratedB = entryA?.fields?.ref;
    assert.ok(hydratedB && typeof hydratedB === 'object', 'entryA.fields.ref must be hydrated');
    assert.equal(hydratedB?.sys?.id, entryBId, 'Hydrated ref must be Entry B');
    assert.equal(hydratedB?.fields?.title, 'SDK Middle B');

    const hydratedD = hydratedB?.fields?.ref;
    assert.ok(hydratedD && typeof hydratedD === 'object', 'entryB.fields.ref must be hydrated');
    assert.equal(hydratedD?.sys?.id, entryDId, '2nd-hop hydrated ref must be Entry D');
    assert.equal(hydratedD?.fields?.title, 'SDK Leaf D');

    const hydratedAssetC = hydratedB?.fields?.photo;
    assert.ok(hydratedAssetC && typeof hydratedAssetC === 'object', 'entryB.fields.photo must be hydrated');
    assert.ok(
      typeof hydratedAssetC.url === 'string' &&
        hydratedAssetC.url.includes(`/api/media/${space}/${assetCId}`),
      `Hydrated Asset C missing url: ${JSON.stringify(hydratedAssetC)}`
    );
    assert.equal(
      hydratedAssetC.altText ?? hydratedAssetC.alt_text,
      'Forth Community Pantry storefront'
    );

    // Also verify collection hydration via getEntries({ contentType, include: 2 })
    const col = await client.getEntries({ contentType: chainCtApiId, include: 2 });
    const colA = col.items.find((i) => i.sys.id === entryAId);
    assert.ok(colA, 'Entry A missing from getEntries()');
    assert.equal(colA.fields?.ref?.sys?.id, entryBId);
    assert.equal(colA.fields?.ref?.fields?.ref?.sys?.id, entryDId);
    assert.equal(
      colA.fields?.ref?.fields?.photo?.altText ?? colA.fields?.ref?.fields?.photo?.alt_text,
      'Forth Community Pantry storefront'
    );
  });

  test('T1-SDK-04: renderRichTextToHtml() renders full TipTap v2 document nodes & marks accurately', () => {
    const doc = {
      type: 'doc',
      content: [
        {
          type: 'heading',
          attrs: { level: 2 },
          content: [{ type: 'text', text: 'Winter Warmth Programme' }],
        },
        {
          type: 'paragraph',
          content: [
            { type: 'text', text: 'Open to all ' },
            { type: 'text', text: 'Leith residents', marks: [{ type: 'bold' }] },
            { type: 'text', text: ' every ' },
            { type: 'text', text: 'Thursday', marks: [{ type: 'italic' }] },
            { type: 'text', text: ' — code ' },
            { type: 'text', text: 'SC049812', marks: [{ type: 'code' }] },
            { type: 'text', text: ' via ' },
            {
              type: 'text',
              text: 'City of Edinburgh Council',
              marks: [{ type: 'link', attrs: { href: 'https://edinburgh.gov.uk' } }],
            },
          ],
        },
        {
          type: 'bulletList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Fresh produce' }] }],
            },
          ],
        },
        {
          type: 'orderedList',
          content: [
            {
              type: 'listItem',
              content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Register at desk' }] }],
            },
          ],
        },
        {
          type: 'blockquote',
          content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Community comes first.' }] }],
        },
        { type: 'horizontalRule' },
        {
          type: 'codeBlock',
          content: [{ type: 'text', text: 'pnpm build' }],
        },
      ],
    };

    const html = sdk.renderRichTextToHtml(doc);
    assert.equal(typeof html, 'string');

    for (const token of [
      '<h2>',
      'Winter Warmth Programme',
      '<p>',
      '<strong>',
      'Leith residents',
      '<em>',
      'Thursday',
      '<code>',
      'SC049812',
      'href="https://edinburgh.gov.uk"',
      'City of Edinburgh Council',
      '<ul>',
      '<li>',
      'Fresh produce',
      '<ol>',
      'Register at desk',
      '<blockquote>',
      'Community comes first.',
      '<hr',
      '<pre>',
      'pnpm build',
    ]) {
      assert.ok(html.includes(token), `Rendered rich text HTML missing '${token}'. Output:\n${html}`);
    }
  });

  test('T1-SDK-05: getImageUrl() builds valid transform query params and fetches real 240x180 WebP image', async () => {
    const client = sdk.createCairnClient({
      baseUrl: cfg.baseUrl,
      space,
      accessToken: deliveryKey,
    });
    const assetRes = await client.getAsset(assetCId);
    const asset = assetRes?.asset || assetRes?.item || assetRes;

    const builtUrl = sdk.getImageUrl(asset, {
      width: 240,
      height: 180,
      fit: 'cover',
      quality: 80,
      format: 'webp',
      baseUrl: cfg.baseUrl,
    });

    assert.equal(typeof builtUrl, 'string', 'getImageUrl must return a string');
    assert.ok(builtUrl.includes('/api/media/'), `URL missing /api/media/: ${builtUrl}`);
    assert.ok(builtUrl.includes('w=240'), `URL missing w=240: ${builtUrl}`);
    assert.ok(builtUrl.includes('h=180'), `URL missing h=180: ${builtUrl}`);
    assert.ok(builtUrl.includes('fit=cover'), `URL missing fit=cover: ${builtUrl}`);
    assert.ok(builtUrl.includes('q=80'), `URL missing q=80: ${builtUrl}`);
    assert.ok(builtUrl.includes('fm=webp'), `URL missing fm=webp: ${builtUrl}`);

    const fetchTarget = /^https?:\/\//i.test(builtUrl)
      ? builtUrl
      : `${cfg.baseUrl}${builtUrl.startsWith('/') ? '' : '/'}${builtUrl}`;

    const res = await fetch(fetchTarget, { signal: AbortSignal.timeout(cfg.httpTimeoutMs) });
    assert.equal(res.status, 200, `Live fetch of getImageUrl() returned ${res.status}: ${fetchTarget}`);
    assert.ok(
      (res.headers.get('content-type') || '').toLowerCase().includes('image/webp'),
      `Expected image/webp, got '${res.headers.get('content-type')}'`
    );

    const buf = Buffer.from(await res.arrayBuffer());
    const webp = parseWebpInfo(buf);
    assert.equal(webp.isWebp, true, 'Fetched image must have RIFF....WEBP magic bytes');
    assert.equal(webp.width, 240, `Expected WebP width 240, got ${webp.width}`);
    assert.equal(webp.height, 180, `Expected WebP height 180, got ${webp.height}`);
  });

  test('T1-CLI-01: Built cairn typegen generates strict TypeScript types that pass tsc --noEmit --strict', async () => {
    const { runCli } = resolveBuiltCli(cfg.repoRoot);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-typegen-t1-'));

    try {
      const outFile = path.join(tmpDir, 'cairn-types.ts');
      const res = await runCli([
        'typegen',
        '--url',
        cfg.baseUrl,
        '--space',
        space,
        '--token',
        deliveryKey,
        '--out',
        outFile,
      ]);

      assert.equal(
        res.code,
        0,
        `cairn typegen failed (code=${res.code}):\nstdout=${res.stdout}\nstderr=${res.stderr}`
      );
      assert.ok(fs.existsSync(outFile), `Expected generated file at ${outFile}`);

      const generated = fs.readFileSync(outFile, 'utf8');
      assert.ok(generated.trim().length > 0, 'Generated cairn-types.ts must be non-empty');
      assert.match(
        generated,
        /\bexport\s+(?:interface|type)\s+[A-Z]\w*/,
        `Expected exported TS interface/type declarations in generated file:\n${generated.slice(0, 500)}`
      );

      // Verify generated file references live installed content types returned by the Delivery API
      const liveCtRes = await fetch(
        `${cfg.baseUrl}/api/v1/spaces/${encodeURIComponent(space)}/content-types`,
        {
          headers: { Authorization: `Bearer ${deliveryKey}`, Accept: 'application/json' },
          signal: AbortSignal.timeout(cfg.httpTimeoutMs),
        }
      );
      assert.equal(
        liveCtRes.status,
        200,
        `GET /api/v1/spaces/${space}/content-types returned ${liveCtRes.status}`
      );
      const liveCtJson = await liveCtRes.json();
      const liveContentTypes = Array.isArray(liveCtJson)
        ? liveCtJson
        : liveCtJson?.items || liveCtJson?.contentTypes || liveCtJson?.data || [];
      assert.ok(
        liveContentTypes.length >= 2,
        `Expected at least 2 live content types from Delivery API, got ${liveContentTypes.length}`
      );

      const toPascal = (value) =>
        String(value || '')
          .split(/[^A-Za-z0-9]+/)
          .filter(Boolean)
          .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
          .join('');

      const generatedLower = generated.toLowerCase();
      const matchedLiveTypes = liveContentTypes.filter((ct) => {
        const apiId = String(ct.apiId ?? ct.api_id ?? '').trim();
        const name = String(ct.name ?? '').trim();
        const candidates = [apiId, toPascal(apiId), name, toPascal(name)]
          .map((c) => c.toLowerCase())
          .filter((c) => c.length >= 3);
        return candidates.some((c) => generatedLower.includes(c));
      });
      assert.ok(
        matchedLiveTypes.length >= 1,
        `Generated cairn-types.ts must reference at least one live server content type (${liveContentTypes.map((c) => c.apiId ?? c.api_id).join(', ')}):\n${generated.slice(0, 600)}`
      );

      const hasDynamicTestCt = [chainCtApiId, singletonCtApiId].some((id) => {
        const raw = id.toLowerCase();
        const pascal = toPascal(id).toLowerCase();
        return generatedLower.includes(raw) || generatedLower.includes(pascal);
      });
      assert.ok(
        hasDynamicTestCt,
        `Generated cairn-types.ts must reference dynamically created live content type '${chainCtApiId}' or '${singletonCtApiId}':\n${generated.slice(0, 600)}`
      );
      assert.match(
        generated,
        /\btagline\b/,
        `Generated cairn-types.ts must include live field 'tagline' from '${singletonCtApiId}':\n${generated.slice(0, 600)}`
      );

      // Verify generated types compile cleanly under tsc --noEmit --strict with a consumer module
      const tscResult = await compileTypeScriptInTempDir(
        {
          'cairn-types.ts': generated,
          'consumer.ts': [
            "import type * as CairnTypes from './cairn-types';",
            'export type Keys = keyof typeof _marker;',
            'const _marker = {} as Record<string, keyof CairnTypes.CairnContentTypes | string>;',
            'export const ok: boolean = typeof _marker === "object";',
            '',
          ].join('\n'),
        },
        { repoRoot: cfg.repoRoot }
      );

      // If CairnContentTypes isn't the exact map name, still compile generated file + wildcard import strictly
      if (
        !tscResult.ok &&
        /has no exported member (?:named )?'CairnContentTypes'/.test(
          tscResult.stdout + tscResult.stderr
        )
      ) {
        const strictRes = await compileTypeScriptInTempDir(
          {
            'cairn-types.ts': generated,
            'consumer.ts': [
              "import type * as GeneratedTypes from './cairn-types';",
              'export type GeneratedModule = typeof import("./cairn-types");',
              'export type Check = typeof GeneratedTypes extends object ? true : false;',
              '',
            ].join('\n'),
          },
          { repoRoot: cfg.repoRoot }
        );
        assert.equal(
          strictRes.ok,
          true,
          `tsc --noEmit --strict failed on generated cairn-types.ts:\n${strictRes.stdout}\n${strictRes.stderr}`
        );
      } else {
        assert.equal(
          tscResult.ok,
          true,
          `tsc --noEmit --strict failed on generated cairn-types.ts:\n${tscResult.stdout}\n${tscResult.stderr}`
        );
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test('T1-CLI-02: Built cairn init --yes scaffolds non-empty starter/config files in a fresh temp directory', async () => {
    const { runCli } = resolveBuiltCli(cfg.repoRoot);
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cairn-init-t1-'));

    try {
      const res = await runCli(['init', '--yes'], { cwd: tmpDir });
      assert.equal(
        res.code,
        0,
        `cairn init --yes failed (code=${res.code}):\nstdout=${res.stdout}\nstderr=${res.stderr}`
      );

      const createdFiles = listFilesRecursive(tmpDir);
      assert.ok(
        createdFiles.length >= 1,
        `Expected cairn init --yes to create at least 1 file in ${tmpDir}. stdout=${res.stdout}`
      );

      for (const filePath of createdFiles) {
        const size = fs.statSync(filePath).size;
        assert.ok(size > 0, `Scaffolded file '${path.relative(tmpDir, filePath)}' must be non-empty`);
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });
});
