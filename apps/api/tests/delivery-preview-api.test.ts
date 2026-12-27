import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { entries, spaces } from '../src/db/schema.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';
import {
  createSpaceMemberClient,
  setupAdminSpace,
  uploadTestAsset,
} from './helpers/m2-setup.js';

describe('BE-17 & BE-19: API Keys, Delivery/Preview REST API, Filtering, Localization, Includes & OpenAPI 3.1', () => {
  let ctx: TestContext;

  beforeAll(async () => {
    ctx = await createTestContext();
  });

  afterAll(async () => {
    await ctx.dispose();
  });

  beforeEach(async () => {
    await resetDatabase(ctx.pool);
  });

  it('manages API keys with reveal-once, RBAC, revocation, cross-space isolation, suspended spaces, and atomic concurrent monthly quotas', async () => {
    const { spaceSlug, spaceId, adminClient } = await setupAdminSpace(ctx);
    const { client: editorClient } = await createSpaceMemberClient(
      ctx,
      spaceId,
      'editor',
      'editor@charity.org.uk',
    );
    const { client: reviewerClient } = await createSpaceMemberClient(
      ctx,
      spaceId,
      'reviewer',
      'reviewer@charity.org.uk',
    );

    // Editor can list keys (integrate.read) but cannot create/revoke (403); Reviewer denied all (403)
    expect(
      (await editorClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`)).status,
    ).toBe(200);
    expect(
      (
        await editorClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`, {
          method: 'POST',
          json: { name: 'Editor Blocked', type: 'delivery' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await reviewerClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`)).status,
    ).toBe(403);

    // Admin creates Delivery and Preview keys (reveal-once)
    const delCreate = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/api-keys`,
      { method: 'POST', json: { name: 'Website Delivery', type: 'delivery' } },
    );
    expect(delCreate.status).toBe(201);
    const deliveryKey: string = delCreate.data.key;
    const deliveryKeyId: string = delCreate.data.apiKey.id;
    expect(deliveryKey.startsWith('crn_live_')).toBe(true);
    expect(delCreate.data.apiKey.keyHash).toBeUndefined();

    const prevCreate = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/api-keys`,
      { method: 'POST', json: { name: 'Draft Preview', type: 'preview' } },
    );
    expect(prevCreate.status).toBe(201);
    const previewKey: string = prevCreate.data.key;
    expect(previewKey.startsWith('crn_prev_')).toBe(true);

    // GET never leaks key or keyHash
    const listRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/api-keys`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.items).toHaveLength(2);
    for (const item of listRes.data.items) {
      expect(item.key).toBeUndefined();
      expect(item.keyHash).toBeUndefined();
    }

    // Missing / malformed Authorization header -> 401 (malformed Authorization does NOT fall through to access_token)
    expect(
      (await ctx.client.json(`/api/v1/spaces/${spaceSlug}/content-types`)).status,
    ).toBe(401);
    expect(
      (
        await ctx.client.json(
          `/api/v1/spaces/${spaceSlug}/content-types?access_token=${deliveryKey}`,
          { headers: { Authorization: 'Basic abc123' } },
        )
      ).status,
    ).toBe(401);

    // Both Bearer header and ?access_token= work and populate lastUsedAt
    const bearerRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/content-types`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(bearerRes.status).toBe(200);

    const queryRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/content-types?access_token=${deliveryKey}`,
    );
    expect(queryRes.status).toBe(200);

    const afterUse = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/api-keys`,
    );
    const usedItem = afterUse.data.items.find(
      (k: { id: string }) => k.id === deliveryKeyId,
    );
    expect(usedItem.lastUsedAt).not.toBeNull();

    // Cross-space key isolation -> 403
    const [otherSpace] = await ctx.db
      .insert(spaces)
      .values({ slug: 'other-charity', name: 'Other Charity' })
      .returning();
    const crossRes = await ctx.client.json(
      `/api/v1/spaces/${otherSpace!.slug}/content-types`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(crossRes.status).toBe(403);

    // Atomic monthly API quota concurrency test: set limit = 5 (already used 2, so 3 left), fire 8 parallel requests -> exactly 3 succeed (200), 5 get 429 + Retry-After
    await ctx.db
      .update(spaces)
      .set({ quotaMaxApiRequestsMonthly: 5 })
      .where(eq(spaces.id, spaceId));

    const burst = await Promise.all(
      Array.from({ length: 8 }, () =>
        ctx.client.json(`/api/v1/spaces/${spaceSlug}/content-types`, {
          headers: { Authorization: `Bearer ${deliveryKey}` },
        }),
      ),
    );
    const okCount = burst.filter((r) => r.status === 200).length;
    const throttled = burst.filter((r) => r.status === 429);
    expect(okCount).toBe(3);
    expect(throttled.length).toBe(5);
    expect(throttled[0]!.data.error.code).toBe('QUOTA_EXCEEDED');
    expect(Number(throttled[0]!.res.headers.get('retry-after'))).toBeGreaterThan(0);

    // Restore quota, test suspended space -> 403 SPACE_SUSPENDED
    await ctx.db
      .update(spaces)
      .set({ quotaMaxApiRequestsMonthly: 1000, status: 'suspended' })
      .where(eq(spaces.id, spaceId));
    const suspRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/content-types`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(suspRes.status).toBe(403);
    expect(suspRes.data.error.code).toBe('SPACE_SUSPENDED');

    await ctx.db
      .update(spaces)
      .set({ status: 'active' })
      .where(eq(spaces.id, spaceId));

    // Revoke key -> immediately 401; disappears from default GET, visible with ?includeRevoked=true
    const revRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/api-keys/${deliveryKeyId}`,
      { method: 'DELETE' },
    );
    expect(revRes.status).toBe(200);

    const revokedUse = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/content-types`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(revokedUse.status).toBe(401);

    const activeList = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/api-keys`,
    );
    expect(activeList.data.items).toHaveLength(1);
    const allList = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/api-keys?includeRevoked=true`,
    );
    expect(allList.data.items).toHaveLength(2);

    // Public OpenAPI 3.1 endpoint works without any API key
    const openApi = await ctx.client.json('/api/v1/openapi.json');
    expect(openApi.status).toBe(200);
    expect(openApi.data.openapi).toBe('3.1.0');
    expect(openApi.data.components.securitySchemes.bearerAuth).toBeDefined();
    expect(openApi.data.paths['/api/v1/spaces/{space}/entries']).toBeDefined();
  });

  it('enforces Delivery vs Preview isolation, ETag/304 caching, filters, LIKE escaping, FTS, ordering, localization fallback, and cycle-safe include=0|1|2', async () => {
    const { spaceSlug, spaceId, adminClient } = await setupAdminSpace(ctx);
    await ctx.db
      .update(spaces)
      .set({ locales: ['en-GB', 'gd', 'cy'] })
      .where(eq(spaces.id, spaceId));

    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
      { method: 'POST' },
    );

    const deliveryKey = (
      await adminClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`, {
        method: 'POST',
        json: { name: 'Live', type: 'delivery' },
      })
    ).data.key as string;
    const previewKey = (
      await adminClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`, {
        method: 'POST',
        json: { name: 'Preview', type: 'preview' },
      })
    ).data.key as string;

    // Upload image assets (one normal bilingual alt, one decorative)
    const heroAsset = await uploadTestAsset(adminClient, spaceSlug, {
      kind: 'png',
      filename: 'pantry-hero.png',
      altText: { 'en-GB': 'Fresh Scottish veg', gd: 'Glasraich Albannach' },
    });
    const decoAsset = await uploadTestAsset(adminClient, spaceSlug, {
      kind: 'png',
      filename: 'deco.png',
      isDecorative: true,
    });

    // Create org_profile singleton and publish
    const org = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'org_profile',
        fields: {
          name: { 'en-GB': 'Forth Pantry', gd: 'Pantraidh Fhoirthe' },
          tagline: { 'en-GB': 'Only English Tagline' },
          charityNumber: 'SC049812',
          regulator: 'oscr',
          logo: { _type: 'asset', id: heroAsset.id },
        },
      },
    });
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${org.data.entry.id}/publish`,
      { method: 'POST' },
    );

    // Create 2 team_members: 1 published, 1 draft
    const pubAuthor = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'team_member',
          fields: {
            fullName: 'Morag MacLeod',
            roleTitle: { 'en-GB': 'Lead', gd: 'Ceannard' },
            group: 'staff',
            photo: { _type: 'asset', id: decoAsset.id },
            displayOrder: 1,
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${pubAuthor.data.entry.id}/publish`,
      { method: 'POST' },
    );

    const draftAuthor = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'team_member',
          fields: {
            fullName: 'Draft Volunteer',
            roleTitle: { 'en-GB': 'Draft Role' },
            group: 'volunteer_lead',
            displayOrder: 2,
          },
        },
      },
    );

    // Create published news_story referencing pubAuthor, then edit draft title (so v1 published != v2 draft)
    const story = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'news_story',
          fields: {
            title: { 'en-GB': 'Published Story 100% Pure', gd: 'Sgeulachd Fhoillsichte' },
            slug: 'leith-story',
            body: {
              'en-GB': {
                type: 'doc',
                content: [
                  {
                    type: 'paragraph',
                    content: [{ type: 'text', text: 'Baskets of highland oats shared in Leith.' }],
                  },
                ],
              },
            },
            featuredImage: { _type: 'asset', id: heroAsset.id },
            publishDate: '2026-10-10T09:00:00Z',
            author: { _type: 'entry', id: pubAuthor.data.entry.id },
            category: 'impact',
            featured: true,
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${story.data.entry.id}/publish`,
      { method: 'POST' },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${story.data.entry.id}`,
      {
        method: 'PATCH',
        json: {
          fields: {
            title: { 'en-GB': 'Draft Edited Story Title' },
            author: { _type: 'entry', id: draftAuthor.data.entry.id },
          },
        },
      },
    );

    // Create 2 fundraising appeals with distinct amounts for numeric filters & sorting + 1 draft + 1 archived
    const app1 = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'fundraising_appeal',
        fields: {
          title: { 'en-GB': 'Appeal Alpha' },
          slug: 'appeal-alpha',
          summary: { 'en-GB': 'Summary 50_percent target' },
          targetAmountGbp: 5000,
          raisedAmountGbp: 1200,
          isUrgent: false,
          closingDate: '2026-12-01T00:00:00Z',
        },
      },
    });
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${app1.data.entry.id}/publish`,
      { method: 'POST' },
    );

    const app2 = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'fundraising_appeal',
        fields: {
          title: { 'en-GB': 'Appeal Beta' },
          slug: 'appeal-beta',
          summary: { 'en-GB': 'Summary ordinary' },
          targetAmountGbp: 15000,
          raisedAmountGbp: 9500,
          isUrgent: true,
          closingDate: '2027-02-01T00:00:00Z',
        },
      },
    });
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${app2.data.entry.id}/publish`,
      { method: 'POST' },
    );

    const appDraft = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'fundraising_appeal',
          fields: {
            title: { 'en-GB': 'Secret Draft Appeal' },
            slug: 'secret-draft-appeal',
            summary: { 'en-GB': 'Unpublished secret keyword unicorn' },
            targetAmountGbp: 99999,
          },
        },
      },
    );
    expect(appDraft.status).toBe(201);

    const appArchived = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'fundraising_appeal',
          fields: {
            title: { 'en-GB': 'Archived Appeal' },
            slug: 'archived-appeal',
            summary: { 'en-GB': 'Archived' },
            targetAmountGbp: 100,
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${appArchived.data.entry.id}/archive`,
      { method: 'POST' },
    );

    // 1. Delivery key + preview=1 -> 403 PREVIEW_KEY_REQUIRED
    const forbiddenPreview = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?preview=1`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(forbiddenPreview.status).toBe(403);
    expect(forbiddenPreview.data.error.code).toBe('PREVIEW_KEY_REQUIRED');

    // 2. Delivery API serves ONLY published_fields + ETag + 304 Not Modified
    const liveStory = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/by-slug/news_story/leith-story?include=2`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(liveStory.status).toBe(200);
    expect(liveStory.data.item.fields.title).toBe('Published Story 100% Pure');
    // include=2 resolves hop 1 (pubAuthor + heroAsset) AND hop 2 (decoAsset on pubAuthor!)
    expect(liveStory.data.includes.entries[pubAuthor.data.entry.id]).toBeDefined();
    expect(liveStory.data.includes.assets[heroAsset.id].altText).toBe('Fresh Scottish veg');
    expect(liveStory.data.includes.assets[decoAsset.id].altText).toBe('');
    expect(liveStory.data.includes.assets[decoAsset.id].isDecorative).toBe(true);
    expect(liveStory.res.headers.get('cache-control')).toContain('max-age=60');
    const etag = liveStory.res.headers.get('etag');
    expect(etag).toBeTruthy();

    const notModified = await ctx.client.request(
      `/api/v1/spaces/${spaceSlug}/by-slug/news_story/leith-story?include=2`,
      {
        headers: {
          Authorization: `Bearer ${deliveryKey}`,
          'If-None-Match': etag!,
        },
      },
    );
    expect(notModified.status).toBe(304);

    // 3. Preview API with preview=1 sees draft edits, draft referenced entry, and Cache-Control: no-store (never archived)
    const prevStory = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/by-slug/news_story/leith-story?preview=1&include=1`,
      { headers: { Authorization: `Bearer ${previewKey}` } },
    );
    expect(prevStory.status).toBe(200);
    expect(prevStory.res.headers.get('cache-control')).toBe('no-store');
    expect(prevStory.data.item.fields.title).toBe('Draft Edited Story Title');
    expect(prevStory.data.includes.entries[draftAuthor.data.entry.id]).toBeDefined();

    // Preview excludes archived entries
    const prevAppeals = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=fundraising_appeal&preview=1`,
      { headers: { Authorization: `Bearer ${previewKey}` } },
    );
    expect(prevAppeals.status).toBe(200);
    expect(prevAppeals.data.total).toBe(3); // 2 published + 1 draft (archived excluded)

    // 4. Localization fallback (gd -> en-GB) and locale=*
    const gdOrg = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/singletons/org_profile?locale=gd`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(gdOrg.status).toBe(200);
    expect(gdOrg.data.item.fields.name).toBe('Pantraidh Fhoirthe');
    expect(gdOrg.data.item.fields.tagline).toBe('Only English Tagline');
    expect(gdOrg.data.item.sys.resolvedLocales).toEqual({
      name: 'gd',
      tagline: 'en-GB',
    });
    expect(gdOrg.data.includes.assets[heroAsset.id].altText).toBe(
      'Glasraich Albannach',
    );

    const allLocOrg = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/singletons/org_profile?locale=*`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(allLocOrg.status).toBe(200);
    expect(allLocOrg.data.item.fields.name).toEqual({
      'en-GB': 'Forth Pantry',
      gd: 'Pantraidh Fhoirthe',
    });

    // Non-singleton on /singletons/:apiId -> 400
    expect(
      (
        await ctx.client.json(
          `/api/v1/spaces/${spaceSlug}/singletons/event`,
          { headers: { Authorization: `Bearer ${deliveryKey}` } },
        )
      ).status,
    ).toBe(400);

    // 5. Filtering (numeric gt/lte, boolean eq, date range, LIKE escaping for literal '_' & '%'), FTS q, ordering
    const numFilter = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=fundraising_appeal&fields.targetAmountGbp[gt]=6000&fields.isUrgent=true`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(numFilter.status).toBe(200);
    expect(numFilter.data.total).toBe(1);
    expect(numFilter.data.items[0].sys.slug).toBe('appeal-beta');

    // Literal underscore in LIKE contains must NOT match arbitrary characters
    const likeEscape = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=fundraising_appeal&fields.summary[contains]=50_percent`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(likeEscape.status).toBe(200);
    expect(likeEscape.data.total).toBe(1);
    expect(likeEscape.data.items[0].sys.slug).toBe('appeal-alpha');

    // Ordering by -fields.targetAmountGbp
    const sorted = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=fundraising_appeal&order=-fields.targetAmountGbp`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(sorted.status).toBe(200);
    expect(sorted.data.items.map((i: { sys: { slug: string } }) => i.sys.slug)).toEqual([
      'appeal-beta',
      'appeal-alpha',
    ]);

    // FTS q: "oats" matches published story; "unicorn" (in draft only) returns 0 in Delivery and 1 in Preview
    const ftsPub = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?q=highland+oats`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(ftsPub.status).toBe(200);
    expect(ftsPub.data.total).toBe(1);

    const ftsDraftInLive = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?q=unicorn`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(ftsDraftInLive.data.total).toBe(0);

    const ftsDraftInPreview = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?q=unicorn&preview=1`,
      { headers: { Authorization: `Bearer ${previewKey}` } },
    );
    expect(ftsDraftInPreview.data.total).toBe(1);

    // 6. SQLi / injection query payloads MUST return 400 BAD_REQUEST
    const sqliQueries = [
      `content_type=fundraising_appeal&fields.title' OR 1=1--=x`,
      `content_type=fundraising_appeal&fields.unknownField=x`,
      `content_type=fundraising_appeal&fields.title[badop]=x`,
      `order=1;DROP TABLE entries`,
      `limit=500`,
      `include=9`,
    ];
    for (const qs of sqliQueries) {
      const bad = await ctx.client.json(
        `/api/v1/spaces/${spaceSlug}/entries?${qs}`,
        { headers: { Authorization: `Bearer ${deliveryKey}` } },
      );
      expect(bad.status, `Expected 400 for ${qs}`).toBe(400);
    }

    // 7. Cyclic references (A <-> B) terminate cleanly with include=2
    await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
      method: 'POST',
      json: {
        apiId: 'cycle_node',
        name: 'Cycle Node',
        fields: [
          { id: 'label', name: 'Label', type: 'short_text', required: true },
          { id: 'next', name: 'Next', type: 'reference', validations: { allowedContentTypes: ['cycle_node'] } },
        ],
      },
    });
    const nodeA = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: { contentType: 'cycle_node', fields: { label: 'Node A' } },
    });
    const nodeB = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'cycle_node',
        fields: { label: 'Node B', next: { _type: 'entry', id: nodeA.data.entry.id } },
      },
    });
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${nodeA.data.entry.id}`,
      {
        method: 'PATCH',
        json: { fields: { next: { _type: 'entry', id: nodeB.data.entry.id } } },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${nodeA.data.entry.id}/publish`,
      { method: 'POST' },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${nodeB.data.entry.id}/publish`,
      { method: 'POST' },
    );

    const cycleRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries/${nodeA.data.entry.id}?include=2`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(cycleRes.status).toBe(200);
    expect(cycleRes.data.includes.entries[nodeB.data.entry.id]).toBeDefined();
    expect(cycleRes.data.includes.entries[nodeA.data.entry.id]).toBeDefined();

    // Ensure Delivery includes NEVER leak a draft referenced entry (update nodeB back to draft)
    await ctx.db
      .update(entries)
      .set({ status: 'draft', publishedFields: null })
      .where(eq(entries.id, nodeB.data.entry.id));

    const noDraftLeak = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries/${nodeA.data.entry.id}?include=2`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(noDraftLeak.status).toBe(200);
    expect(noDraftLeak.data.includes.entries[nodeB.data.entry.id]).toBeUndefined();

    // Assets delivery endpoints
    const assetsList = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/assets?mimeType=image/*&locale=gd`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(assetsList.status).toBe(200);
    expect(assetsList.data.total).toBe(2);

    const singleAsset = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/assets/${heroAsset.id}?locale=gd`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(singleAsset.status).toBe(200);
    expect(singleAsset.data.item.altText).toBe('Glasraich Albannach');
  });

  it('enforces strict calendar dates, safe ::timestamptz casts, published slug isolation, NUL-byte 400s, 3-tier localized filter fallback, and Vary header', async () => {
    const { spaceSlug, spaceId, adminClient } = await setupAdminSpace(ctx);
    await ctx.db
      .update(spaces)
      .set({ locales: ['en-GB', 'gd', 'cy'] })
      .where(eq(spaces.id, spaceId));

    const deliveryKey = (
      await adminClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`, {
        method: 'POST',
        json: { name: 'Live', type: 'delivery' },
      })
    ).data.key as string;
    const previewKey = (
      await adminClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`, {
        method: 'POST',
        json: { name: 'Preview', type: 'preview' },
      })
    ).data.key as string;

    // Create custom content type with localized fields, slug, and datetime
    await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
      method: 'POST',
      json: {
        apiId: 'probe_item',
        name: 'Probe Item',
        fields: [
          { id: 'title', name: 'Title', type: 'short_text', required: true, localized: true },
          { id: 'subtitle', name: 'Subtitle', type: 'short_text', required: false, localized: true },
          { id: 'slug', name: 'Slug', type: 'slug', required: true, validations: { sourceField: 'title' } },
          { id: 'eventDate', name: 'Event Date', type: 'datetime', required: false },
        ],
      },
    });

    // 1. Strict draft/published slug isolation
    const slugEntry = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'probe_item',
          fields: {
            title: { 'en-GB': 'Live Version 1' },
            slug: 'live-slug-v1',
            eventDate: '2026-03-03T00:00:00Z',
          },
        },
      },
    );
    expect(slugEntry.status).toBe(201);
    const slugEntryId: string = slugEntry.data.entry.id;

    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${slugEntryId}/publish`,
      { method: 'POST' },
    );

    // Edit draft slug WITHOUT publishing
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${slugEntryId}`,
      {
        method: 'PATCH',
        json: {
          fields: {
            title: { 'en-GB': 'Draft Version 2' },
            slug: 'draft-slug-v2',
          },
        },
      },
    );

    // Delivery by-slug finds live-slug-v1 (200), rejects draft-slug-v2 (404), and sys.slug matches live-slug-v1
    const delLive = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/by-slug/probe_item/live-slug-v1`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(delLive.status).toBe(200);
    expect(delLive.data.item.sys.slug).toBe('live-slug-v1');
    expect(delLive.data.item.fields.slug).toBe('live-slug-v1');
    expect(delLive.res.headers.get('vary')).toBe('Authorization, X-Cairn-Preview');

    const delDraftSlug = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/by-slug/probe_item/draft-slug-v2`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(delDraftSlug.status).toBe(404);

    const delById = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries/${slugEntryId}`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(delById.status).toBe(200);
    expect(delById.data.item.sys.slug).toBe('live-slug-v1');
    expect(delById.data.item.fields.slug).toBe('live-slug-v1');

    // Preview serves draft-slug-v2
    const prevDraftSlug = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/by-slug/probe_item/draft-slug-v2?preview=1`,
      { headers: { Authorization: `Bearer ${previewKey}` } },
    );
    expect(prevDraftSlug.status).toBe(200);
    expect(prevDraftSlug.data.item.sys.slug).toBe('draft-slug-v2');
    expect(prevDraftSlug.data.item.fields.slug).toBe('draft-slug-v2');
    expect(prevDraftSlug.res.headers.get('vary')).toBe('Authorization, X-Cairn-Preview');

    // 2. Calendar-invalid datetime filter values MUST return 400 (not roll over to 2026-03-03!)
    for (const badDate of ['2026-02-31', '2026-04-31', '2026-02-29', '1', '2026-03-03T25:00:00Z']) {
      const res = await ctx.client.json(
        `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&fields.eventDate[eq]=${encodeURIComponent(badDate)}`,
        { headers: { Authorization: `Bearer ${deliveryKey}` } },
      );
      expect(res.status, `Expected 400 for eventDate=${badDate}`).toBe(400);
    }

    // 3. Safe ::timestamptz cast on malformed stored JSONB values (e.g. after schema type edit)
    const malformedEntry = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'probe_item',
          fields: {
            title: { 'en-GB': 'Malformed Date Row' },
            slug: 'malformed-date-row',
            eventDate: '2026-05-01T12:00:00Z',
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${malformedEntry.data.entry.id}/publish`,
      { method: 'POST' },
    );
    // Simulate legacy malformed stored JSONB value directly in DB
    await ctx.db
      .update(entries)
      .set({
        publishedFields: {
          title: { 'en-GB': 'Malformed Date Row' },
          slug: 'malformed-date-row',
          eventDate: 'not-a-valid-date',
        },
      })
      .where(eq(entries.id, malformedEntry.data.entry.id));

    const malformed2 = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'probe_item',
          fields: {
            title: { 'en-GB': 'Impossible Date Row' },
            slug: 'impossible-date-row',
            eventDate: '2026-06-01T12:00:00Z',
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${malformed2.data.entry.id}/publish`,
      { method: 'POST' },
    );
    await ctx.db
      .update(entries)
      .set({
        publishedFields: {
          title: { 'en-GB': 'Impossible Date Row' },
          slug: 'impossible-date-row',
          eventDate: '2026-02-31',
        },
      })
      .where(eq(entries.id, malformed2.data.entry.id));

    const dtFilterRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&fields.eventDate[gte]=2026-03-01T00:00:00Z`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(dtFilterRes.status).toBe(200);
    expect(dtFilterRes.data.total).toBe(1);
    expect(dtFilterRes.data.items[0].sys.slug).toBe('live-slug-v1');

    const dtSortRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&order=fields.eventDate`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(dtSortRes.status).toBe(200);
    expect(dtSortRes.data.total).toBe(3);

    // Order by slug uses published slug ('live-slug-v1'), NOT draft slug ('draft-slug-v2')
    const slugSortRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&order=slug`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(slugSortRes.status).toBe(200);
    expect(
      slugSortRes.data.items.map((i: { sys: { slug: string } }) => i.sys.slug),
    ).toEqual(['impossible-date-row', 'live-slug-v1', 'malformed-date-row']);

    // 4. NUL byte (%00) rejection across Delivery queries -> 400
    for (const path of [
      `/api/v1/spaces/${spaceSlug}/entries?q=charity%00test`,
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&fields.title[contains]=foo%00bar`,
      `/api/v1/spaces/${spaceSlug}/assets?q=foo%00bar`,
      `/api/v1/spaces/${spaceSlug}/by-slug/probe_item/foo%00bar`,
    ]) {
      const res = await ctx.client.json(path, {
        headers: { Authorization: `Bearer ${deliveryKey}` },
      });
      expect(res.status, `Expected 400 for ${path}`).toBe(400);
    }

    // 5. Localized field filter SQL consistency with resolveLocalizedValue (whitespace fallback + cy-only firstAvailable)
    const wsEntry = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'probe_item',
          fields: {
            title: { 'en-GB': 'Whitespace Fallback Title', gd: '   ' },
            slug: 'ws-fallback',
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${wsEntry.data.entry.id}/publish`,
      { method: 'POST' },
    );

    const cyOnlyEntry = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'probe_item',
          fields: {
            title: { 'en-GB': 'Welsh Subtitle Entry' },
            subtitle: { cy: 'Croeso Unigryw' },
            slug: 'cy-only-sub',
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${cyOnlyEntry.data.entry.id}/publish`,
      { method: 'POST' },
    );

    const wsFilterRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&locale=gd&fields.title[eq]=${encodeURIComponent('Whitespace Fallback Title')}`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(wsFilterRes.status).toBe(200);
    expect(wsFilterRes.data.total).toBe(1);
    expect(wsFilterRes.data.items[0].sys.slug).toBe('ws-fallback');

    const cyFilterRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&locale=gd&fields.subtitle[contains]=Croeso`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(cyFilterRes.status).toBe(200);
    expect(cyFilterRes.data.total).toBe(1);
    expect(cyFilterRes.data.items[0].sys.slug).toBe('cy-only-sub');

    // Non-space ECMAScript whitespace (\t\n, \r\f\v\u00a0\ufeff) falls back identically in SQL filters and serializer
    const tabNlEntry = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'probe_item',
          fields: {
            title: { 'en-GB': 'Tab Newline Fallback', gd: '\t\n' },
            subtitle: { 'en-GB': 'Unicode WS Fallback', gd: '\r\f\v\u00a0\ufeff' },
            slug: 'tab-newline-fallback',
          },
        },
      },
    );
    expect(tabNlEntry.status).toBe(201);
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${tabNlEntry.data.entry.id}/publish`,
      { method: 'POST' },
    );

    const tabEqRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&locale=gd&fields.title[eq]=${encodeURIComponent('Tab Newline Fallback')}`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(tabEqRes.status).toBe(200);
    expect(tabEqRes.data.total).toBe(1);
    expect(tabEqRes.data.items[0].sys.slug).toBe('tab-newline-fallback');
    expect(tabEqRes.data.items[0].fields.title).toBe('Tab Newline Fallback');
    expect(tabEqRes.data.items[0].sys.resolvedLocales.title).toBe('en-GB');

    const tabContainsRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&locale=gd&fields.title[contains]=Tab`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(tabContainsRes.status).toBe(200);
    expect(tabContainsRes.data.total).toBe(1);
    expect(tabContainsRes.data.items[0].sys.slug).toBe('tab-newline-fallback');

    const unicodeWsEqRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&locale=gd&fields.subtitle[eq]=${encodeURIComponent('Unicode WS Fallback')}`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(unicodeWsEqRes.status).toBe(200);
    expect(unicodeWsEqRes.data.total).toBe(1);
    expect(unicodeWsEqRes.data.items[0].sys.slug).toBe('tab-newline-fallback');
    expect(unicodeWsEqRes.data.items[0].sys.resolvedLocales.subtitle).toBe('en-GB');

    // 6. System sort fields accept both bare and sys.-prefixed forms (order=sys.createdAt & order=-sys.createdAt)
    const sysAscRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&order=sys.createdAt`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(sysAscRes.status).toBe(200);
    expect(sysAscRes.data.items.length).toBeGreaterThanOrEqual(3);

    const sysDescRes = await ctx.client.json(
      `/api/v1/spaces/${spaceSlug}/entries?content_type=probe_item&order=-sys.createdAt`,
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(sysDescRes.status).toBe(200);
    const ascIds = sysAscRes.data.items.map((i: { sys: { id: string } }) => i.sys.id);
    const descIds = sysDescRes.data.items.map((i: { sys: { id: string } }) => i.sys.id);
    expect(descIds).toEqual([...ascIds].reverse());
  });
});
