import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { spaces } from '../src/db/schema.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';
import { createSpaceMemberClient, setupAdminSpace } from './helpers/m2-setup.js';

describe('BE-11 & BE-12: Content Types Builder & 7 UK Charity Blueprints', () => {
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

  it('supports full CRUD with all 12 field types, schema validation, singleton transition guard, and force-delete guard', async () => {
    const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

    // Create content type containing all 12 canonical field types
    const createRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
      {
        method: 'POST',
        json: {
          apiId: 'kitchen_sink',
          name: 'Kitchen Sink',
          description: 'Exercises all 12 Cairn field types',
          icon: 'layers',
          isSingleton: false,
          displayField: 'title',
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: true, validations: { minLength: 2, maxLength: 120 } },
            { id: 'slug', name: 'Slug', type: 'slug', required: true, unique: true, validations: { sourceField: 'title' } },
            { id: 'notes', name: 'Notes', type: 'long_text', localized: true },
            { id: 'body', name: 'Body', type: 'rich_text', localized: true },
            { id: 'amount', name: 'Amount', type: 'number', validations: { min: 0, max: 100000, integerOnly: true } },
            { id: 'active', name: 'Active', type: 'boolean', defaultValue: true },
            { id: 'eventDate', name: 'Date', type: 'datetime', validations: { dateOnly: true } },
            { id: 'photo', name: 'Photo', type: 'media', validations: { allowedMimeTypes: ['image/*'], requireAltText: true } },
            { id: 'related', name: 'Related', type: 'reference', validations: { multiple: true, maxItems: 5 } },
            {
              id: 'category',
              name: 'Category',
              type: 'select',
              validations: {
                options: [
                  { value: 'food', label: 'Food' },
                  { value: 'advice', label: 'Advice' },
                ],
              },
            },
            { id: 'website', name: 'Website', type: 'url_email', validations: { kind: 'url' } },
            { id: 'meta', name: 'Metadata', type: 'json', validations: { maxBytes: 4096 } },
          ],
        },
      },
    );

    expect(createRes.status).toBe(201);
    const ct = createRes.data.contentType;
    expect(ct.apiId).toBe('kitchen_sink');
    expect(ct.fields).toHaveLength(12);
    expect(ct.entryCount).toBe(0);

    // Duplicate apiId -> 409
    const dupRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
      {
        method: 'POST',
        json: {
          apiId: 'kitchen_sink',
          name: 'Duplicate',
          fields: [],
        },
      },
    );
    expect(dupRes.status).toBe(409);
    expect(dupRes.data.error.code).toBe('CONTENT_TYPE_ALREADY_EXISTS');

    // Lookup by both UUID and apiId
    const byId = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/${ct.id}`,
    );
    expect(byId.status).toBe(200);
    expect(byId.data.contentType.apiId).toBe('kitchen_sink');

    const byApiId = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/kitchen_sink`,
    );
    expect(byApiId.status).toBe(200);
    expect(byApiId.data.contentType.id).toBe(ct.id);

    // Reject mutating apiId on PATCH
    const mutateApiId = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/kitchen_sink`,
      {
        method: 'PATCH',
        json: { apiId: 'renamed_sink' },
      },
    );
    expect(mutateApiId.status).toBe(422);

    // Valid PATCH
    const patchRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/kitchen_sink`,
      {
        method: 'PATCH',
        json: { name: 'Kitchen Sink Updated', description: null },
      },
    );
    expect(patchRes.status).toBe(200);
    expect(patchRes.data.contentType.name).toBe('Kitchen Sink Updated');
    expect(patchRes.data.contentType.description).toBeNull();

    // Create 2 entries so singleton toggle & non-forced delete are guarded
    await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: { contentType: 'kitchen_sink', fields: { title: { 'en-GB': 'Item One' } } },
    });
    await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: { contentType: 'kitchen_sink', fields: { title: { 'en-GB': 'Item Two' } } },
    });

    const listRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
    );
    expect(listRes.status).toBe(200);
    expect(listRes.data.items[0].entryCount).toBe(2);

    // Singleton transition false -> true rejected when 2 active entries exist
    const singletonFail = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/kitchen_sink`,
      {
        method: 'PATCH',
        json: { isSingleton: true },
      },
    );
    expect(singletonFail.status).toBe(409);

    // Delete without ?force=true -> 409 CONTENT_TYPE_HAS_ENTRIES
    const delGuard = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/kitchen_sink`,
      { method: 'DELETE' },
    );
    expect(delGuard.status).toBe(409);
    expect(delGuard.data.error.code).toBe('CONTENT_TYPE_HAS_ENTRIES');
    expect(delGuard.data.error.details.entryCount).toBe(2);

    // Delete with ?force=true -> 200
    const delForce = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/kitchen_sink?force=true`,
      { method: 'DELETE' },
    );
    expect(delForce.status).toBe(200);
    expect(delForce.data.deleted).toBe(true);
  });

  it('rejects invalid content type schemas (duplicate fields, >1 slug, localized slug, bad regex, duplicate select options, bad sourceField, dangling displayField)', async () => {
    const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

    const invalidCases = [
      {
        apiId: 'BadCamelCase',
        name: 'Bad API ID',
        fields: [],
      },
      {
        apiId: 'dup_fields',
        name: 'Dup Fields',
        fields: [
          { id: 'name', name: 'A', type: 'short_text' },
          { id: 'name', name: 'B', type: 'short_text' },
        ],
      },
      {
        apiId: 'two_slugs',
        name: 'Two Slugs',
        fields: [
          { id: 's1', name: 'S1', type: 'slug' },
          { id: 's2', name: 'S2', type: 'slug' },
        ],
      },
      {
        apiId: 'loc_slug',
        name: 'Loc Slug',
        fields: [{ id: 'slug', name: 'Slug', type: 'slug', localized: true }],
      },
      {
        apiId: 'empty_select',
        name: 'Empty Select',
        fields: [{ id: 'cat', name: 'Cat', type: 'select', validations: { options: [] } }],
      },
      {
        apiId: 'dup_select',
        name: 'Dup Select',
        fields: [
          {
            id: 'cat',
            name: 'Cat',
            type: 'select',
            validations: {
              options: [
                { value: 'a', label: 'A' },
                { value: 'a', label: 'A2' },
              ],
            },
          },
        ],
      },
      {
        apiId: 'bad_regex',
        name: 'Bad Regex',
        fields: [
          { id: 'code', name: 'Code', type: 'short_text', validations: { pattern: '[unclosed' } },
        ],
      },
      {
        apiId: 'bad_source',
        name: 'Bad Source',
        fields: [
          { id: 'slug', name: 'Slug', type: 'slug', validations: { sourceField: 'nonexistent' } },
        ],
      },
      {
        apiId: 'dangling_display',
        name: 'Dangling Display',
        displayField: 'missing',
        fields: [{ id: 'title', name: 'Title', type: 'short_text' }],
      },
    ];

    for (const payload of invalidCases) {
      const res = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/content-types`,
        { method: 'POST', json: payload },
      );
      expect(res.status, `Expected 422 for ${payload.apiId}`).toBe(422);
    }
  });

  it('lists blueprints, auto-installs dependencies (team_member before news_story), installs all 7 idempotently, and enforces RBAC & cross-space isolation', async () => {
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

    // Initially none installed
    const bpList0 = await editorClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints`,
    );
    expect(bpList0.status).toBe(200);
    expect(bpList0.data.items).toHaveLength(7);
    expect(bpList0.data.items.every((b: { installed: boolean }) => !b.installed)).toBe(true);

    // Editor & Reviewer blocked from installing blueprints or mutating content types
    expect(
      (
        await editorClient.json(
          `/api/admin/spaces/${spaceSlug}/blueprints/news_story/install`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await reviewerClient.json(
          `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(403);

    // Installing news_story automatically installs team_member first
    const installNews = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/news_story/install`,
      { method: 'POST' },
    );
    expect(installNews.status).toBe(201);
    expect(installNews.data.installed.map((c: { apiId: string }) => c.apiId)).toEqual([
      'team_member',
      'news_story',
    ]);
    expect(installNews.data.skipped).toEqual([]);

    // Re-installing news_story is idempotent
    const reinstallNews = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/news_story/install`,
      { method: 'POST' },
    );
    expect(reinstallNews.status).toBe(200);
    expect(reinstallNews.data.installed).toHaveLength(0);
    expect(reinstallNews.data.skipped).toEqual(['team_member', 'news_story']);

    // install-all installs remaining 5
    const installAll = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
      { method: 'POST' },
    );
    expect(installAll.status).toBe(201);
    expect(installAll.data.installed).toHaveLength(5);
    expect(installAll.data.skipped).toEqual(['team_member', 'news_story']);
    expect(installAll.data.contentTypes).toHaveLength(7);

    // Second install-all skips all 7
    const installAll2 = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
      { method: 'POST' },
    );
    expect(installAll2.status).toBe(200);
    expect(installAll2.data.installed).toHaveLength(0);
    expect(installAll2.data.skipped).toHaveLength(7);

    // Unknown blueprint -> 404
    const unknownBp = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/unknown_bp/install`,
      { method: 'POST' },
    );
    expect(unknownBp.status).toBe(404);

    // Cross-space IDOR check
    const [otherSpace] = await ctx.db
      .insert(spaces)
      .values({ slug: 'other-charity', name: 'Other Charity' })
      .returning();
    const idorRes = await adminClient.json(
      `/api/admin/spaces/${otherSpace!.slug}/content-types`,
    );
    expect(idorRes.status).toBe(403);
    expect(
      (
        await ctx.db
          .select()
          .from(spaces)
          .where(eq(spaces.id, otherSpace!.id))
      ).length,
    ).toBe(1);
  });
});
