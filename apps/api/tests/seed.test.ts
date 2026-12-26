import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import {
  apiKeys,
  assets,
  contentTypes,
  entries,
  spaces,
} from '../src/db/schema.js';
import { seedForthCommunityPantry } from '../src/db/seed.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';

describe('BE-13: Forth Community Pantry (SC049812) Bilingual Seed & Idempotency', () => {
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

  it('seeds bilingual charity content, real PNG WebP transforms, PDFs, 0 WCAG alt issues, Delivery vs Preview isolation, and is 100% idempotent', async () => {
    const run1 = await seedForthCommunityPantry({
      db: ctx.db,
      env: ctx.env,
      storage: ctx.storage,
      logger: () => {},
    });

    expect(run1.space.slug).toBe('forth-community-pantry');
    expect(run1.space.charityNumber).toBe('SC049812');
    expect(run1.space.regulator).toBe('oscr');
    expect(run1.space.locales).toEqual(expect.arrayContaining(['en-GB', 'gd']));
    expect(run1.contentTypesCount).toBe(7);
    expect(run1.assetsCount).toBe(12);
    expect(run1.entriesCount).toBe(15); // 1 org + 3 team + 2 service + 3 event (2 pub, 1 draft) + 2 news + 2 appeal + 2 policy
    expect(run1.deliveryApiKey).toMatch(/^crn_live_/);
    expect(run1.previewApiKey).toMatch(/^crn_prev_/);

    // Admin can log in and inspect accessibility audit -> 0 missing alt text!
    const adminClient = ctx.createClient();
    const loginRes = await adminClient.json('/api/auth/login', {
      method: 'POST',
      json: {
        email: run1.adminEmail,
        password: ctx.env.ADMIN_PASSWORD ?? 'ForthPantry2026!',
      },
    });
    expect(loginRes.status).toBe(200);

    const auditRes = await adminClient.json(
      '/api/admin/spaces/forth-community-pantry/accessibility/audit',
    );
    expect(auditRes.status).toBe(200);
    expect(auditRes.data.summary.totalImageAssets).toBe(10);
    expect(auditRes.data.summary.missingAltAssetsCount).toBe(0);
    expect(auditRes.data.summary.compliancePercent).toBe(100);

    // Real PNG on-the-fly WebP transform & real PDF delivery work!
    const assetRows = await ctx.db
      .select()
      .from(assets)
      .where(eq(assets.spaceId, run1.space.id));
    const heroPng = assetRows.find((a) => a.filename === 'leith-pantry-hero.png')!;
    const reportPdf = assetRows.find(
      (a) => a.filename === 'annual-report-2025-2026.pdf',
    )!;

    const webpRes = await ctx.client.request(
      `/api/media/forth-community-pantry/${heroPng.id}?w=400&fm=webp`,
    );
    expect(webpRes.status).toBe(200);
    expect(webpRes.headers.get('content-type')).toBe('image/webp');
    expect((await webpRes.arrayBuffer()).byteLength).toBeGreaterThan(200);

    const pdfRes = await ctx.client.request(
      `/api/media/forth-community-pantry/${reportPdf.id}`,
    );
    expect(pdfRes.status).toBe(200);
    expect(pdfRes.headers.get('content-type')).toBe('application/pdf');

    // Delivery API vs Preview API checks
    const deliveryKey = run1.deliveryApiKey!;
    const previewKey = run1.previewApiKey!;

    // Singleton org_profile in Scottish Gaelic (gd)
    const gdProfile = await ctx.client.json(
      '/api/v1/spaces/forth-community-pantry/singletons/org_profile?locale=gd&include=1',
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(gdProfile.status).toBe(200);
    expect(gdProfile.data.item.fields.name).toBe(
      'Pantraidh Coimhearsnachd Fhoirthe',
    );
    expect(gdProfile.data.item.fields.charityNumber).toBe('SC049812');

    // Events: Delivery returns 2 published; Preview returns 3 (including spring-agm-2027-draft)
    const liveEvents = await ctx.client.json(
      '/api/v1/spaces/forth-community-pantry/entries?content_type=event',
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(liveEvents.status).toBe(200);
    expect(liveEvents.data.total).toBe(2);

    const previewEvents = await ctx.client.json(
      '/api/v1/spaces/forth-community-pantry/entries?content_type=event&preview=1',
      { headers: { Authorization: `Bearer ${previewKey}` } },
    );
    expect(previewEvents.status).toBe(200);
    expect(previewEvents.data.total).toBe(3);

    // Dual-version news_story: Delivery serves v1 title + hydrates author; Preview serves v2 draft title
    const liveStory = await ctx.client.json(
      '/api/v1/spaces/forth-community-pantry/by-slug/news_story/5000-pantry-baskets-shared-in-leith?include=1',
      { headers: { Authorization: `Bearer ${deliveryKey}` } },
    );
    expect(liveStory.status).toBe(200);
    expect(liveStory.data.item.fields.title).toBe(
      '5,000 Pantry Baskets Shared Across Leith',
    );
    expect(Object.keys(liveStory.data.includes.entries)).toHaveLength(1);

    const previewStory = await ctx.client.json(
      '/api/v1/spaces/forth-community-pantry/by-slug/news_story/5000-pantry-baskets-shared-in-leith?preview=1',
      { headers: { Authorization: `Bearer ${previewKey}` } },
    );
    expect(previewStory.status).toBe(200);
    expect(previewStory.data.item.fields.title).toContain('5,500 Pantry Baskets');

    // Snapshot DB counts + storageUsedBytes before second run
    const [spaceBefore] = await ctx.db
      .select()
      .from(spaces)
      .where(eq(spaces.id, run1.space.id));
    const keysBefore = await ctx.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.spaceId, run1.space.id));

    // Second run MUST be 100% idempotent
    const run2 = await seedForthCommunityPantry({
      db: ctx.db,
      env: ctx.env,
      storage: ctx.storage,
      logger: () => {},
    });

    expect(run2.contentTypesCount).toBe(7);
    expect(run2.assetsCount).toBe(12);
    expect(run2.entriesCount).toBe(15);
    expect(run2.deliveryApiKey).toBeNull();
    expect(run2.previewApiKey).toBeNull();

    const [spaceAfter] = await ctx.db
      .select()
      .from(spaces)
      .where(eq(spaces.id, run1.space.id));
    const keysAfter = await ctx.db
      .select()
      .from(apiKeys)
      .where(eq(apiKeys.spaceId, run1.space.id));
    const ctAfter = await ctx.db
      .select()
      .from(contentTypes)
      .where(eq(contentTypes.spaceId, run1.space.id));
    const entriesAfter = await ctx.db
      .select()
      .from(entries)
      .where(eq(entries.spaceId, run1.space.id));

    expect(spaceAfter!.storageUsedBytes).toBe(spaceBefore!.storageUsedBytes);
    expect(keysAfter).toHaveLength(keysBefore.length);
    expect(ctAfter).toHaveLength(7);
    expect(entriesAfter).toHaveLength(15);
  });
});
