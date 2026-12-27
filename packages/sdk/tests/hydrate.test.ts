import { describe, expect, it } from 'vitest';
import { hydrateIncludes } from '../src/hydrate.js';
import type { CairnAsset, CairnEntry, CairnIncludes } from '../src/types.js';

function makeAsset(id: string): CairnAsset {
  return {
    sys: {
      id,
      filename: `${id}.png`,
      mimeType: 'image/png',
      sizeBytes: 1234,
      width: 600,
      height: 600,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    },
    url: `/api/media/forth-community-pantry/${id}`,
    altText: `Alt for ${id}`,
    isDecorative: false,
    title: `Title ${id}`,
    description: null,
    focalPoint: null,
  };
}

function makeEntry(id: string, contentType: string, fields: Record<string, unknown>): CairnEntry {
  return {
    sys: {
      id,
      contentType,
      slug: id,
      status: 'published',
      version: 1,
      locale: 'en-GB',
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
      publishedAt: '2026-01-01T00:00:00.000Z',
    },
    fields,
  };
}

describe('hydrateIncludes', () => {
  it('hydrates depth 1 and depth 2 links without mutating inputs', () => {
    const photo = makeAsset('asset-photo');
    const author = makeEntry('author-1', 'team_member', {
      fullName: 'Morag MacLeod',
      photo: { _type: 'asset', id: 'asset-photo' },
    });
    const story = makeEntry('story-1', 'news_story', {
      title: 'Harvest News',
      author: { _type: 'entry', id: 'author-1' },
      gallery: [{ _type: 'asset', id: 'asset-photo' }],
    });
    const includes: CairnIncludes = {
      entries: { 'author-1': author },
      assets: { 'asset-photo': photo },
    };

    const depth1 = hydrateIncludes(story, includes, 1);
    expect((depth1.fields.author as CairnEntry).fields.fullName).toBe('Morag MacLeod');
    // At depth 1, nested photo inside author stays a link stub
    expect((depth1.fields.author as CairnEntry).fields.photo).toEqual({
      _type: 'asset',
      id: 'asset-photo',
    });
    expect(((depth1.fields.gallery as CairnAsset[])[0]).url).toBe(photo.url);

    const depth2 = hydrateIncludes(story, includes, 2);
    expect(((depth2.fields.author as CairnEntry).fields.photo as CairnAsset).altText).toBe(
      'Alt for asset-photo',
    );

    // Original input must remain unmutated
    expect(story.fields.author).toEqual({ _type: 'entry', id: 'author-1' });
    expect(author.fields.photo).toEqual({ _type: 'asset', id: 'asset-photo' });
  });

  it('respects maxDepth = 0 and missing includes', () => {
    const story = makeEntry('story-1', 'news_story', {
      author: { _type: 'entry', id: 'author-1' },
    });
    const includes: CairnIncludes = {
      entries: { 'author-1': makeEntry('author-1', 'team_member', { fullName: 'Morag' }) },
      assets: {},
    };

    expect(hydrateIncludes(story, includes, 0)).toBe(story);
    expect(hydrateIncludes(story, null, 2)).toBe(story);
  });

  it('hydrates diamond/DAG references across sibling fields cleanly', () => {
    const sharedAuthor = makeEntry('member-1', 'team_member', { fullName: 'Callum Fraser' });
    const entry = makeEntry('doc-1', 'news_story', {
      author: { _type: 'entry', id: 'member-1' },
      reviewer: { _type: 'entry', id: 'member-1' },
    });
    const includes: CairnIncludes = {
      entries: { 'member-1': sharedAuthor },
      assets: {},
    };

    const hydrated = hydrateIncludes(entry, includes, 2);
    expect((hydrated.fields.author as CairnEntry).fields.fullName).toBe('Callum Fraser');
    expect((hydrated.fields.reviewer as CairnEntry).fields.fullName).toBe('Callum Fraser');
    // Cloned independently
    expect(hydrated.fields.author).not.toBe(hydrated.fields.reviewer);
  });

  it('terminates safely on direct self-cycles and mutual A -> B -> A cycles', () => {
    const entryA = makeEntry('entry-a', 'page', {
      title: 'A',
      selfRef: { _type: 'entry', id: 'entry-a' },
      partner: { _type: 'entry', id: 'entry-b' },
    });
    const entryB = makeEntry('entry-b', 'page', {
      title: 'B',
      partner: { _type: 'entry', id: 'entry-a' },
    });
    const includes: CairnIncludes = {
      entries: { 'entry-a': entryA, 'entry-b': entryB },
      assets: {},
    };

    const hydrated = hydrateIncludes(entryA, includes, 5);
    // Self-reference stays stubbed because 'entry-a' is already an ancestor
    expect(hydrated.fields.selfRef).toEqual({ _type: 'entry', id: 'entry-a' });
    // Mutual cycle: A -> B resolves, then B -> A stays stubbed
    const partner = hydrated.fields.partner as CairnEntry;
    expect(partner.fields.title).toBe('B');
    expect(partner.fields.partner).toEqual({ _type: 'entry', id: 'entry-a' });
  });

  it('preserves missing links and resists prototype-property IDs (toString, constructor, __proto__)', () => {
    const entry = makeEntry('entry-1', 'page', {
      missingEntry: { _type: 'entry', id: 'does-not-exist' },
      missingAsset: { _type: 'asset', id: 'missing-asset' },
      protoEntry: { _type: 'entry', id: 'toString' },
      ctorEntry: { _type: 'entry', id: 'constructor' },
      dunderAsset: { _type: 'asset', id: '__proto__' },
    });
    const includes: CairnIncludes = { entries: {}, assets: {} };

    const hydrated = hydrateIncludes(entry, includes, 2);
    expect(hydrated.fields.missingEntry).toEqual({ _type: 'entry', id: 'does-not-exist' });
    expect(hydrated.fields.missingAsset).toEqual({ _type: 'asset', id: 'missing-asset' });
    expect(hydrated.fields.protoEntry).toEqual({ _type: 'entry', id: 'toString' });
    expect(hydrated.fields.ctorEntry).toEqual({ _type: 'entry', id: 'constructor' });
    expect(hydrated.fields.dunderAsset).toEqual({ _type: 'asset', id: '__proto__' });
  });

  it('handles 12,000-deep nested objects/arrays and circular plain objects without stack overflow', () => {
    let deepObj: Record<string, unknown> = { leaf: 'ok' };
    for (let i = 0; i < 12_000; i += 1) {
      deepObj = { a: deepObj };
    }

    let deepArr: unknown = ['leaf'];
    for (let i = 0; i < 12_000; i += 1) {
      deepArr = [deepArr];
    }

    const circular: Record<string, unknown> = { name: 'cycle' };
    circular.self = circular;

    const entry = makeEntry('deep-1', 'page', {
      deepObj,
      deepArr,
      circular,
    });
    const includes: CairnIncludes = { entries: {}, assets: {} };

    const hydrated = hydrateIncludes(entry, includes, 2);
    expect(hydrated.sys.id).toBe('deep-1');
    expect(hydrated.fields.deepObj).toBeDefined();
    expect(hydrated.fields.deepArr).toBeDefined();
    expect((hydrated.fields.circular as Record<string, unknown>).name).toBe('cycle');
  });
});
