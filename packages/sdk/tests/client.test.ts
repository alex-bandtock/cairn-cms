import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it, vi } from 'vitest';
import { CairnApiError, createCairnClient } from '../src/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const pkgRoot = path.resolve(__dirname, '..');

function jsonResponse(body: unknown, status = 200, headers?: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

describe('createCairnClient', () => {
  it('validates required baseUrl, space, and apiKey', () => {
    expect(() =>
      createCairnClient({ baseUrl: '', space: 'demo', apiKey: 'crn_live_1234567890123456' }),
    ).toThrow(TypeError);
    expect(() =>
      createCairnClient({
        baseUrl: 'http://localhost:3000',
        space: '   ',
        apiKey: 'crn_live_1234567890123456',
      }),
    ).toThrow(TypeError);
    expect(() =>
      createCairnClient({
        baseUrl: 'http://localhost:3000',
        space: 'demo',
        apiKey: '',
      }),
    ).toThrow(TypeError);
    expect(() =>
      createCairnClient({
        baseUrl: 'http://localhost:3000',
        space: 'demo',
        accessToken: '   ',
      }),
    ).toThrow(TypeError);
  });

  it('rejects dot-segment traversal ("." / "..") and empty path segments across all client methods', async () => {
    for (const badSpace of ['.', '..']) {
      expect(() =>
        createCairnClient({
          baseUrl: 'http://localhost:3000',
          space: badSpace,
          apiKey: 'crn_live_1234567890123456',
        }),
      ).toThrow(TypeError);
    }

    const fetchMock = vi.fn<typeof fetch>();
    const client = createCairnClient({
      baseUrl: 'http://localhost:3000',
      space: 'demo',
      apiKey: 'crn_live_1234567890123456',
      fetch: fetchMock,
    });

    for (const bad of ['.', '..', '', '   ']) {
      await expect(client.getEntry(bad)).rejects.toThrow(TypeError);
      await expect(client.getEntryBySlug(bad, 'valid-slug')).rejects.toThrow(TypeError);
      await expect(client.getEntryBySlug('news_story', bad)).rejects.toThrow(TypeError);
      await expect(client.getSingleton(bad)).rejects.toThrow(TypeError);
      await expect(client.getContentType(bad)).rejects.toThrow(TypeError);
      await expect(client.getAsset(bad)).rejects.toThrow(TypeError);
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('supports accessToken alias and replaces it cleanly in withPreview', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResponse({
        sys: { type: 'Array', space: 'demo', locale: 'en-GB', preview: false },
        total: 0,
        skip: 0,
        limit: 20,
        items: [],
        includes: { entries: {}, assets: {} },
      }),
    );

    const delivery = createCairnClient({
      baseUrl: 'http://localhost:3000',
      space: 'demo',
      accessToken: 'crn_live_alias_token',
      fetch: fetchMock,
    });
    await delivery.getEntries();
    expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer crn_live_alias_token',
    });

    const preview = delivery.withPreview('crn_preview_override_token');
    await preview.getEntries();
    expect(String(fetchMock.mock.calls[1]?.[0])).toContain('preview=1');
    expect(fetchMock.mock.calls[1]?.[1]?.headers).toMatchObject({
      Authorization: 'Bearer crn_preview_override_token',
    });
  });

  it('serializes getEntries overloads, filters, order, pagination, locale, preview, and hydrates includes', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      jsonResponse({
        sys: { type: 'Array', space: 'forth-community-pantry', locale: 'gd', preview: false },
        total: 1,
        skip: 2,
        limit: 10,
        items: [
          {
            sys: {
              id: 'story-1',
              contentType: 'news_story',
              slug: 'test-story',
              status: 'published',
              version: 1,
              locale: 'gd',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
              publishedAt: '2026-01-01T00:00:00.000Z',
            },
            fields: {
              title: 'Naidheachd',
              author: { _type: 'entry', id: 'author-1' },
            },
          },
        ],
        includes: {
          entries: {
            'author-1': {
              sys: {
                id: 'author-1',
                contentType: 'team_member',
                slug: 'morag',
                status: 'published',
                version: 1,
                locale: 'gd',
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
                publishedAt: '2026-01-01T00:00:00.000Z',
              },
              fields: { fullName: 'Morag MacLeod' },
            },
          },
          assets: {},
        },
      }),
    );

    const client = createCairnClient({
      baseUrl: 'https://cms.example.org///',
      space: 'forth-community-pantry',
      apiKey: 'crn_live_secret_token_1234',
      defaultLocale: 'en-GB',
      fetch: fetchMock,
    });

    const res = await client.getEntries<{ title: string; author: { fields: { fullName: string } } }>(
      'news_story',
      {
        locale: 'gd',
        include: 1,
        q: 'Leith',
        order: '-fields.publishDate',
        limit: 10,
        skip: 2,
        filters: {
          featured: true,
          category: ['news', 'impact'],
          publishDate: { gte: '2026-01-01', lt: '2027-01-01' },
        },
      },
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [calledUrl, calledInit] = fetchMock.mock.calls[0]!;
    const parsed = new URL(calledUrl as string);
    expect(parsed.origin).toBe('https://cms.example.org');
    expect(parsed.pathname).toBe('/api/v1/spaces/forth-community-pantry/entries');
    expect(parsed.searchParams.get('content_type')).toBe('news_story');
    expect(parsed.searchParams.get('locale')).toBe('gd');
    expect(parsed.searchParams.get('preview')).toBeNull();
    expect(parsed.searchParams.get('include')).toBe('1');
    expect(parsed.searchParams.get('q')).toBe('Leith');
    expect(parsed.searchParams.get('order')).toBe('-fields.publishDate');
    expect(parsed.searchParams.get('limit')).toBe('10');
    expect(parsed.searchParams.get('skip')).toBe('2');
    expect(parsed.searchParams.get('fields.featured')).toBe('true');
    expect(parsed.searchParams.get('fields.category[in]')).toBe('news,impact');
    expect(parsed.searchParams.get('fields.publishDate[gte]')).toBe('2026-01-01');
    expect(parsed.searchParams.get('fields.publishDate[lt]')).toBe('2027-01-01');
    expect((calledInit?.headers as Record<string, string>).Authorization).toBe(
      'Bearer crn_live_secret_token_1234',
    );
    expect(res.items[0]!.fields.author.fields.fullName).toBe('Morag MacLeod');
  });

  it('returns null ONLY on HTTP 404 for single-resource fetchers and throws CairnApiError on other statuses', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'NOT_FOUND', message: 'Entry not found' } }, 404),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'NOT_FOUND', message: 'Slug not found' } }, 404),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'NOT_FOUND', message: 'Singleton not found' } }, 404),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'NOT_FOUND', message: 'CT not found' } }, 404),
      )
      .mockResolvedValueOnce(
        jsonResponse({ error: { code: 'ASSET_NOT_FOUND', message: 'Asset not found' } }, 404),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 'PREVIEW_KEY_REQUIRED', message: 'Use a preview key' } },
          403,
        ),
      )
      .mockResolvedValueOnce(
        jsonResponse(
          { error: { code: 'QUOTA_EXCEEDED', message: 'Monthly limit reached', details: { limit: 1000 } } },
          429,
          { 'Retry-After': '120' },
        ),
      );

    const client = createCairnClient({
      baseUrl: 'http://localhost:3000',
      space: 'demo',
      apiKey: 'crn_live_secret_token_1234',
      fetch: fetchMock,
    });

    expect(await client.getEntry('missing-id')).toBeNull();
    expect(await client.getEntryBySlug('event', 'missing-slug')).toBeNull();
    expect(await client.getSingleton('org_profile')).toBeNull();
    expect(await client.getContentType('unknown_type')).toBeNull();
    expect(await client.getAsset('missing-asset')).toBeNull();

    await expect(client.getEntry('draft-id', { preview: true })).rejects.toMatchObject({
      name: 'CairnApiError',
      status: 403,
      code: 'PREVIEW_KEY_REQUIRED',
    });

    try {
      await client.getEntries();
      expect.fail('Expected CairnApiError on 429');
    } catch (err) {
      expect(err).toBeInstanceOf(CairnApiError);
      const apiErr = err as CairnApiError;
      expect(apiErr.status).toBe(429);
      expect(apiErr.code).toBe('QUOTA_EXCEEDED');
      expect(apiErr.retryAfter).toBe(120);
      expect(apiErr.details).toEqual({ limit: 1000 });
    }
  });

  it('clones non-mutating preview client via withPreview() and resolves image URLs with baseUrl', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockImplementation(async () =>
      jsonResponse({
        sys: { type: 'Array', space: 'demo', locale: 'en-GB', preview: true },
        total: 0,
        skip: 0,
        limit: 20,
        items: [],
        includes: { entries: {}, assets: {} },
      }),
    );

    const liveClient = createCairnClient({
      baseUrl: 'https://cms.example.org',
      space: 'demo',
      apiKey: 'crn_live_1234567890123456',
      fetch: fetchMock,
    });
    const previewClient = liveClient.withPreview('crn_prev_1234567890123456');

    await liveClient.getEntries();
    await previewClient.getEntries();

    const firstUrl = new URL(fetchMock.mock.calls[0]![0] as string);
    const secondUrl = new URL(fetchMock.mock.calls[1]![0] as string);
    expect(firstUrl.searchParams.get('preview')).toBeNull();
    expect(secondUrl.searchParams.get('preview')).toBe('1');
    expect((fetchMock.mock.calls[0]![1]?.headers as Record<string, string>).Authorization).toBe(
      'Bearer crn_live_1234567890123456',
    );
    expect((fetchMock.mock.calls[1]![1]?.headers as Record<string, string>).Authorization).toBe(
      'Bearer crn_prev_1234567890123456',
    );

    expect(liveClient.getImageUrl('/api/media/demo/1', { width: 400, format: 'webp' })).toBe(
      'https://cms.example.org/api/media/demo/1?w=400&fm=webp',
    );
  });

  it('has zero runtime dependencies and builds dual ESM + CJS artifacts', async () => {
    const pkgJson = JSON.parse(await readFile(path.join(pkgRoot, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
    };
    expect(pkgJson.dependencies).toBeUndefined();

    // Verify dist ESM and CJS outputs when built
    const esmPath = path.join(pkgRoot, 'dist', 'index.js');
    const cjsPath = path.join(pkgRoot, 'dist', 'index.cjs');
    const esmMod = (await import(esmPath)) as Record<string, unknown>;
    const require = createRequire(import.meta.url);
    const cjsMod = require(cjsPath) as Record<string, unknown>;

    for (const mod of [esmMod, cjsMod]) {
      expect(typeof mod.createCairnClient).toBe('function');
      expect(typeof mod.hydrateIncludes).toBe('function');
      expect(typeof mod.renderRichTextToHtml).toBe('function');
      expect(typeof mod.getImageUrl).toBe('function');
      expect(typeof mod.CairnApiError).toBe('function');
    }
  });
});
