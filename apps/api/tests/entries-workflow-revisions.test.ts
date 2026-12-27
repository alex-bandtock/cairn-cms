import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { assets, contentTypes, entries, spaces } from '../src/db/schema.js';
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

describe('BE-14, BE-15 & BE-17: Entries Lifecycle, Validation, Revisions, Rollback, Localization & WCAG', () => {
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

  it('validates all 12 field types, derives slugs, rejects cross-space IDOR links, and handles boolean false / number 0', async () => {
    const { spaceSlug, spaceId, adminClient } = await setupAdminSpace(ctx);

    // Enable gd & cy locales
    await ctx.db
      .update(spaces)
      .set({ locales: ['en-GB', 'gd', 'cy'] })
      .where(eq(spaces.id, spaceId));

    // Install all blueprints
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
      { method: 'POST' },
    );

    // Upload valid image with alt text + PDF
    const png = await uploadTestAsset(adminClient, spaceSlug, {
      kind: 'png',
      filename: 'leith.png',
      altText: { 'en-GB': 'Leith pantry shelves', gd: 'Sgeilpichean Lìte' },
    });
    const pdf = await uploadTestAsset(adminClient, spaceSlug, {
      kind: 'pdf',
      filename: 'policy.pdf',
    });

    // Create a foreign space with a foreign asset and foreign entry to test cross-space IDOR
    const [foreignSpace] = await ctx.db
      .insert(spaces)
      .values({ slug: 'foreign-space', name: 'Foreign Space' })
      .returning();
    const [foreignAsset] = await ctx.db
      .insert(assets)
      .values({
        spaceId: foreignSpace!.id,
        storageKey: `${foreignSpace!.id}/secret.png`,
        storageDriver: 'local',
        filename: 'secret.png',
        mimeType: 'image/png',
        sizeBytes: 128,
        altText: { 'en-GB': 'Foreign alt' },
      })
      .returning();
    const [foreignCt] = await ctx.db
      .insert(contentTypes)
      .values({
        spaceId: foreignSpace!.id,
        apiId: 'team_member',
        name: 'Team',
        fields: [],
      })
      .returning();
    const [foreignEntry] = await ctx.db
      .insert(entries)
      .values({
        spaceId: foreignSpace!.id,
        contentTypeId: foreignCt!.id,
        fields: {},
      })
      .returning();

    // Create team_member with auto-derived slug from fullName and number 0
    const tmRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'team_member',
          fields: {
            fullName: 'Mòrag NicLeòid',
            roleTitle: { 'en-GB': 'Coordinator', gd: 'Co-òrdanaiche', cy: 'Cydlynydd' },
            group: 'staff',
            displayOrder: 0,
            photo: { _type: 'asset', id: png.id },
          },
        },
      },
    );
    expect(tmRes.status).toBe(201);
    expect(tmRes.data.entry.slug).toBe('morag-nicleoid');
    expect(tmRes.data.entry.fields.displayOrder).toBe(0);

    // Reject foreign asset IDOR
    const idorAsset = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'team_member',
          fields: {
            fullName: 'IDOR Test',
            roleTitle: { 'en-GB': 'Staff' },
            group: 'staff',
            photo: { _type: 'asset', id: foreignAsset!.id },
          },
        },
      },
    );
    expect(idorAsset.status).toBe(422);

    // Reject foreign entry IDOR in news_story.author
    const idorEntry = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'news_story',
          fields: {
            title: { 'en-GB': 'Bad Author' },
            body: {
              'en-GB': {
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
              },
            },
            publishDate: '2026-10-01T10:00:00Z',
            author: { _type: 'entry', id: foreignEntry!.id },
          },
        },
      },
    );
    expect(idorEntry.status).toBe(422);

    // Reject wrong contentType in news_story.author (allowedContentTypes: ['team_member'])
    const evRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Autumn Supper' },
            startDate: '2026-11-10T18:00:00Z',
            isOnline: false,
          },
        },
      },
    );
    expect(evRes.status).toBe(201);
    expect(evRes.data.entry.fields.isOnline).toBe(false);

    const wrongRef = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'news_story',
          fields: {
            title: { 'en-GB': 'Wrong Ref Type' },
            body: {
              'en-GB': {
                type: 'doc',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Hello' }] }],
              },
            },
            publishDate: '2026-10-01T10:00:00Z',
            author: { _type: 'entry', id: evRes.data.entry.id },
          },
        },
      },
    );
    expect(wrongRef.status).toBe(422);

    // Reject dangerous javascript: href in TipTap rich_text
    const xssRt = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'news_story',
          fields: {
            title: { 'en-GB': 'XSS Rich Text' },
            body: {
              'en-GB': {
                type: 'doc',
                content: [
                  {
                    type: 'paragraph',
                    content: [
                      {
                        type: 'text',
                        text: 'Click me',
                        marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
                      },
                    ],
                  },
                ],
              },
            },
            publishDate: '2026-10-01T10:00:00Z',
          },
        },
      },
    );
    expect(xssRt.status).toBe(422);

    // Reject wrong MIME type (PNG in policy_document.documentFile which only allows application/pdf)
    const wrongMime = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'policy_document',
          fields: {
            title: { 'en-GB': 'Bad Policy' },
            documentType: 'safeguarding',
            documentFile: { _type: 'asset', id: png.id },
          },
        },
      },
    );
    expect(wrongMime.status).toBe(422);

    // Reject invalid calendar dateOnly (2026-02-31)
    const badDate = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'policy_document',
          fields: {
            title: { 'en-GB': 'Bad Date Policy' },
            documentType: 'safeguarding',
            documentFile: { _type: 'asset', id: pdf.id },
            effectiveDate: '2026-02-31',
          },
        },
      },
    );
    expect(badDate.status).toBe(422);

    // Reject unknown locale & missing defaultLocale on required localized field
    const badLocale = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { fr: 'Bonjour' },
            startDate: '2026-11-10T18:00:00Z',
          },
        },
      },
    );
    expect(badLocale.status).toBe(422);

    // Partial PATCH preserves sibling locales
    const patchLocale = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${tmRes.data.entry.id}`,
      {
        method: 'PATCH',
        json: {
          fields: {
            roleTitle: { gd: 'Co-òrdanaiche Ùr' },
          },
        },
      },
    );
    expect(patchLocale.status).toBe(200);
    expect(patchLocale.data.entry.fields.roleTitle).toEqual({
      'en-GB': 'Coordinator',
      gd: 'Co-òrdanaiche Ùr',
      cy: 'Cydlynydd',
    });
  });

  it('enforces strict draft/published isolation, revisions & rollback immutability, singleton race lock, quota, and slug reuse after archive', async () => {
    const { spaceSlug, spaceId, adminClient } = await setupAdminSpace(ctx);
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
      { method: 'POST' },
    );

    // Singleton concurrency race: 5 parallel POSTs for org_profile -> exactly 1 succeeds (201), 4 fail (409)
    const singletonAttempts = await Promise.all(
      Array.from({ length: 5 }, (_, i) =>
        adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
          method: 'POST',
          json: {
            contentType: 'org_profile',
            fields: {
              name: { 'en-GB': `Org ${i}` },
              charityNumber: 'SC049812',
              regulator: 'oscr',
            },
          },
        }),
      ),
    );
    const createdCount = singletonAttempts.filter((r) => r.status === 201).length;
    const conflictCount = singletonAttempts.filter(
      (r) => r.status === 409 && r.data.error.code === 'SINGLETON_ALREADY_EXISTS',
    ).length;
    expect(createdCount).toBe(1);
    expect(conflictCount).toBe(4);

    // Create draft event (v1)
    const created = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Version 1 Event' },
            slug: 'shared-event-slug',
            startDate: '2026-12-01T18:00:00Z',
          },
        },
      },
    );
    expect(created.status).toBe(201);
    const entryId = created.data.entry.id;
    expect(created.data.entry.version).toBe(1);
    expect(created.data.entry.publishedFields).toBeNull();

    // Duplicate active slug -> 409 SLUG_ALREADY_TAKEN
    const dupSlug = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Duplicate Slug Event' },
            slug: 'shared-event-slug',
            startDate: '2026-12-02T18:00:00Z',
          },
        },
      },
    );
    expect(dupSlug.status).toBe(409);
    expect(dupSlug.data.error.code).toBe('SLUG_ALREADY_TAKEN');

    // Patch draft (v2) -> publish (v3) -> patch draft again (v4)
    const v2 = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}`,
      {
        method: 'PATCH',
        json: { fields: { title: { 'en-GB': 'Version 2 Event' } } },
      },
    );
    expect(v2.status).toBe(200);
    expect(v2.data.entry.version).toBe(2);

    const v3 = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}/publish`,
      { method: 'POST' },
    );
    expect(v3.status).toBe(200);
    expect(v3.data.entry.status).toBe('published');
    expect(v3.data.entry.version).toBe(3);
    expect(v3.data.entry.publishedVersion).toBe(3);
    expect(v3.data.entry.hasUnpublishedChanges).toBe(false);

    const v4 = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}`,
      {
        method: 'PATCH',
        json: { fields: { title: { 'en-GB': 'Version 4 Draft Edit' } } },
      },
    );
    expect(v4.status).toBe(200);
    expect(v4.data.entry.status).toBe('published');
    expect(v4.data.entry.version).toBe(4);
    expect(v4.data.entry.publishedVersion).toBe(3);
    expect(v4.data.entry.hasUnpublishedChanges).toBe(true);
    // Strict fields vs publishedFields isolation!
    expect(v4.data.entry.fields.title['en-GB']).toBe('Version 4 Draft Edit');
    expect(v4.data.entry.publishedFields.title['en-GB']).toBe('Version 2 Event');

    // Rollback to v1 creates v5 without mutating v1..v4 or publishedFields
    const v5 = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}/revisions/1/rollback`,
      { method: 'POST', json: { publish: false } },
    );
    expect(v5.status).toBe(200);
    expect(v5.data.entry.version).toBe(5);
    expect(v5.data.entry.fields.title['en-GB']).toBe('Version 1 Event');
    expect(v5.data.entry.publishedFields.title['en-GB']).toBe('Version 2 Event');

    const revs = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}/revisions`,
    );
    expect(revs.status).toBe(200);
    expect(revs.data.items.map((r: { version: number }) => r.version)).toEqual([
      5, 4, 3, 2, 1,
    ]);
    expect(revs.data.items[0].changeSummary).toContain('version 1');

    // Archive frees slug for reuse; unpublishing archived entry collides with 409 SLUG_ALREADY_TAKEN
    const archived = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}/archive`,
      { method: 'POST' },
    );
    expect(archived.status).toBe(200);
    expect(archived.data.entry.status).toBe('archived');
    expect(archived.data.entry.publishedFields).toBeNull();

    const reused = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Reused Slug Event' },
            slug: 'shared-event-slug',
            startDate: '2026-12-05T18:00:00Z',
          },
        },
      },
    );
    expect(reused.status).toBe(201);

    const collideUnpub = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}/unpublish`,
      { method: 'POST' },
    );
    expect(collideUnpub.status).toBe(409);
    expect(collideUnpub.data.error.code).toBe('SLUG_ALREADY_TAKEN');

    // Entry quota check (set quotaMaxEntries = 3; we already have 3 entries: 1 org_profile + 2 events)
    await ctx.db
      .update(spaces)
      .set({ quotaMaxEntries: 3 })
      .where(eq(spaces.id, spaceId));
    const quotaFail = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Over Quota Event' },
            startDate: '2026-12-06T18:00:00Z',
          },
        },
      },
    );
    expect(quotaFail.status).toBe(429);
    expect(quotaFail.data.error.code).toBe('QUOTA_EXCEEDED');
  });

  it('enforces WCAG alt-text publish gate (422 WCAG_ALT_TEXT_REQUIRED), decorative/PDF exemptions, accessibility audit, and editor/reviewer RBAC', async () => {
    const { spaceSlug, spaceId, adminClient } = await setupAdminSpace(ctx);
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
      { method: 'POST' },
    );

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

    const missingAltPng = await uploadTestAsset(editorClient, spaceSlug, {
      kind: 'png',
      filename: 'no-alt.png',
    });
    const decorativePng = await uploadTestAsset(editorClient, spaceSlug, {
      kind: 'png',
      filename: 'divider.png',
      isDecorative: true,
    });
    const pdf = await uploadTestAsset(editorClient, spaceSlug, {
      kind: 'pdf',
      filename: 'annual.pdf',
    });

    // Reviewer cannot create entry -> 403
    expect(
      (
        await reviewerClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
          method: 'POST',
          json: {
            contentType: 'event',
            fields: {
              title: { 'en-GB': 'Blocked' },
              startDate: '2026-12-10T10:00:00Z',
            },
          },
        })
      ).status,
    ).toBe(403);

    // Editor creates event referencing image WITHOUT altText
    const ev = await editorClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'event',
        fields: {
          title: { 'en-GB': 'WCAG Checked Event' },
          startDate: '2026-12-10T10:00:00Z',
          heroImage: { _type: 'asset', id: missingAltPng.id },
        },
      },
    });
    expect(ev.status).toBe(201);
    const eventId = ev.data.entry.id;

    // Publish blocked with 422 WCAG_ALT_TEXT_REQUIRED
    const blockedPub = await reviewerClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${eventId}/publish`,
      { method: 'POST' },
    );
    expect(blockedPub.status).toBe(422);
    expect(blockedPub.data.error.code).toBe('WCAG_ALT_TEXT_REQUIRED');
    expect(blockedPub.data.error.details.missingAssetIds).toEqual([missingAltPng.id]);

    // Accessibility audit reports the missing image and affected entry
    const auditBefore = await reviewerClient.json(
      `/api/admin/spaces/${spaceSlug}/accessibility/audit`,
    );
    expect(auditBefore.status).toBe(200);
    expect(auditBefore.data.summary.totalImageAssets).toBe(2);
    expect(auditBefore.data.summary.decorativeImageAssets).toBe(1);
    expect(auditBefore.data.summary.missingAltAssetsCount).toBe(1);
    expect(auditBefore.data.summary.affectedEntriesCount).toBe(1);
    expect(auditBefore.data.affectedEntries[0].entryId).toBe(eventId);

    // Fix alt text on asset -> Reviewer can now publish!
    await editorClient.json(
      `/api/admin/spaces/${spaceSlug}/assets/${missingAltPng.id}`,
      {
        method: 'PATCH',
        json: { altText: { 'en-GB': 'Volunteers packing pantry boxes' } },
      },
    );

    const okPub = await reviewerClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${eventId}/publish`,
      { method: 'POST' },
    );
    expect(okPub.status).toBe(200);
    expect(okPub.data.entry.status).toBe('published');

    // Audit now reports 100% compliance
    const auditAfter = await reviewerClient.json(
      `/api/admin/spaces/${spaceSlug}/accessibility/audit`,
    );
    expect(auditAfter.status).toBe(200);
    expect(auditAfter.data.summary.missingAltAssetsCount).toBe(0);
    expect(auditAfter.data.summary.compliancePercent).toBe(100);

    // Decorative image passes publish gate
    const decEv = await editorClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Decorative Image Event' },
            startDate: '2026-12-11T10:00:00Z',
            heroImage: { _type: 'asset', id: decorativePng.id },
          },
        },
      },
    );
    expect(
      (
        await editorClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${decEv.data.entry.id}/publish`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(200);

    // PDF policy document passes publish gate without alt text
    const pol = await editorClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'policy_document',
        fields: {
          title: { 'en-GB': 'Annual Report' },
          documentType: 'annual_report',
          documentFile: { _type: 'asset', id: pdf.id },
        },
      },
    });
    expect(
      (
        await editorClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${pol.data.entry.id}/publish`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(200);

    // RBAC matrix check: reviewer denied PATCH/archive/schedule/DELETE; editor denied DELETE; admin allowed DELETE
    expect(
      (
        await reviewerClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${eventId}`,
          { method: 'PATCH', json: { fields: { venueName: 'Blocked' } } },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await reviewerClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${eventId}/archive`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await reviewerClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${eventId}/schedule`,
          {
            method: 'POST',
            json: { scheduledPublishAt: '2027-01-01T00:00:00Z' },
          },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await reviewerClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${eventId}`,
          { method: 'DELETE' },
        )
      ).status,
    ).toBe(403);
    expect(
      (
        await editorClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${eventId}`,
          { method: 'DELETE' },
        )
      ).status,
    ).toBe(403);

    // Reviewer CAN unpublish and rollback
    expect(
      (
        await reviewerClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${eventId}/unpublish`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(200);
    expect(
      (
        await reviewerClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${eventId}/revisions/1/rollback`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(200);

    // Admin can permanently delete
    expect(
      (
        await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${eventId}`,
          { method: 'DELETE' },
        )
      ).status,
    ).toBe(200);
  });

  it('blocks control-char/whitespace URI bypasses & deep nesting in rich_text, rejects NUL bytes, prunes orphaned schema fields, and bounds rollback :version', async () => {
    const { spaceSlug, adminClient } = await setupAdminSpace(ctx);
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
      { method: 'POST' },
    );

    // 1. Control-char, whitespace & backslash protocol-relative URI bypass vectors on link.attrs.href
    const badHrefs = [
      'java\tscript:alert(1)',
      'java\nscript:alert(1)',
      'java\rscript:alert(1)',
      '\u0001javascript:alert(1)',
      '  JaVa\tScRiPt:alert(1)',
      'vbscript:msgbox(1)',
      'data:text/html,<script>alert(1)</script>',
      '//evil.example/phish',
      '/\t/evil.example/phish',
      '/\\evil.com',
      '\\\\evil.com',
      '\\/evil.com',
      '/\t\\evil.com',
      '\\evil.com',
    ];
    for (const href of badHrefs) {
      const res = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: {
          contentType: 'news_story',
          fields: {
            title: { 'en-GB': 'Bad Href Test' },
            publishDate: '2026-10-01T10:00:00Z',
            body: {
              'en-GB': {
                type: 'doc',
                content: [
                  {
                    type: 'paragraph',
                    content: [
                      {
                        type: 'text',
                        text: 'Link',
                        marks: [{ type: 'link', attrs: { href } }],
                      },
                    ],
                  },
                ],
              },
            },
          },
        },
      });
      expect(res.status, `Expected 422 for href=${JSON.stringify(href)}`).toBe(422);
    }

    // 2. Control-char, dangerous scheme & backslash protocol-relative URI vectors on image.attrs.src
    const badSrcs = [
      'java\tscript:alert(1)',
      '\u0001javascript:alert(1)',
      'data:image/svg+xml,<svg onload=alert(1)/>',
      'mailto:someone@example.org',
      '/\\evil.com',
      '\\\\evil.com',
      '\\/evil.com',
      '/\t\\evil.com',
      '\\evil.com',
    ];
    for (const src of badSrcs) {
      const res = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: {
          contentType: 'news_story',
          fields: {
            title: { 'en-GB': 'Bad Src Test' },
            publishDate: '2026-10-01T10:00:00Z',
            body: {
              'en-GB': {
                type: 'doc',
                content: [{ type: 'image', attrs: { src } }],
              },
            },
          },
        },
      });
      expect(res.status, `Expected 422 for src=${JSON.stringify(src)}`).toBe(422);
    }

    // Safe URIs (https, mailto, tel, relative) succeed
    const safeRt = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'news_story',
        fields: {
          title: { 'en-GB': 'Safe Links Story' },
          publishDate: '2026-10-01T10:00:00Z',
          body: {
            'en-GB': {
              type: 'doc',
              content: [
                {
                  type: 'paragraph',
                  content: [
                    {
                      type: 'text',
                      text: 'Email us',
                      marks: [{ type: 'link', attrs: { href: 'mailto:help@pantry.org.uk' } }],
                    },
                    {
                      type: 'text',
                      text: 'Events',
                      marks: [{ type: 'link', attrs: { href: '/events#autumn' } }],
                    },
                  ],
                },
                { type: 'image', attrs: { src: 'https://cdn.example.org/pantry.webp' } },
              ],
            },
          },
        },
      },
    });
    expect(safeRt.status).toBe(201);

    // 3. Deeply nested TipTap JSON (500 levels) cleanly returns 422 instead of stack overflow
    let deepNode: Record<string, unknown> = {
      type: 'paragraph',
      content: [{ type: 'text', text: 'leaf' }],
    };
    for (let i = 0; i < 500; i += 1) {
      deepNode = { type: 'blockquote', content: [deepNode] };
    }
    const deepRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'news_story',
        fields: {
          title: { 'en-GB': 'Deep Nesting Test' },
          publishDate: '2026-10-01T10:00:00Z',
          body: { 'en-GB': { type: 'doc', content: [deepNode] } },
        },
      },
    });
    expect(deepRes.status).toBe(422);
    expect(deepRes.data.error.code).toBe('VALIDATION_ERROR');

    // 4. NUL byte rejection in entry fields (422) and admin search query (400)
    const nulField = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'event',
        fields: {
          title: { 'en-GB': 'Bad\u0000Title' },
          startDate: '2026-12-01T10:00:00Z',
        },
      },
    });
    expect(nulField.status).toBe(422);

    const nulAdminQ = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries?q=charity%00test`,
    );
    expect(nulAdminQ.status).toBe(400);

    // 4b. NUL-byte rejection across all 8 M2 Admin endpoints (never 500 PG 22021)
    // (1) POST /entries with NUL in contentType / contentTypeId
    const nulEntryCt = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: { contentType: 'foo\u0000bar', fields: {} },
      },
    );
    expect(nulEntryCt.status).toBe(422);

    const nulEntryCtId = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: { contentTypeId: 'foo\u0000bar', fields: {} },
      },
    );
    expect(nulEntryCtId.status).toBe(422);

    // (2, 3, 4) GET / PATCH / DELETE /content-types/foo%00bar -> 404 (not 500)
    const nulGetCt = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/foo%00bar`,
    );
    expect(nulGetCt.status).toBe(404);

    const nulPatchCtPath = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/foo%00bar`,
      { method: 'PATCH', json: { name: 'X' } },
    );
    expect(nulPatchCtPath.status).toBe(404);

    const nulDelCtPath = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/foo%00bar`,
      { method: 'DELETE' },
    );
    expect(nulDelCtPath.status).toBe(404);

    const nulBpPath = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/foo%00bar/install`,
      { method: 'POST' },
    );
    expect(nulBpPath.status).toBe(404);

    // (5) POST /content-types & PATCH /content-types with NUL in metadata/field strings/defaultValue -> 422
    const nulCreateCtName = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
      {
        method: 'POST',
        json: {
          apiId: 'ct_nul_test',
          name: 'Bad\u0000Name',
          fields: [{ id: 'title', name: 'Title', type: 'short_text' }],
        },
      },
    );
    expect(nulCreateCtName.status).toBe(422);

    const nulCreateCtField = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
      {
        method: 'POST',
        json: {
          apiId: 'ct_nul_field',
          name: 'Valid Name',
          fields: [
            {
              id: 'title',
              name: 'Title',
              type: 'short_text',
              defaultValue: { nested: 'bad\u0000val' },
            },
          ],
        },
      },
    );
    expect(nulCreateCtField.status).toBe(422);

    const nulPatchCtBody = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/event`,
      { method: 'PATCH', json: { description: 'Bad\u0000Desc' } },
    );
    expect(nulPatchCtBody.status).toBe(422);

    // (6) POST /api-keys with NUL in name -> 422
    const nulApiKey = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/api-keys`,
      {
        method: 'POST',
        json: { name: 'bad\u0000key', type: 'delivery' },
      },
    );
    expect(nulApiKey.status).toBe(422);

    // (7, 8) POST & PATCH /webhooks with NUL in name/url -> 422
    const nulCreateHook = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/webhooks`,
      {
        method: 'POST',
        json: {
          name: 'bad\u0000hook',
          url: 'https://example.org/hook',
          events: ['entry.published'],
        },
      },
    );
    expect(nulCreateHook.status).toBe(422);

    const validHook = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/webhooks`,
      {
        method: 'POST',
        json: {
          name: 'Valid Hook For NUL Patch',
          url: 'https://example.org/hook',
          events: ['entry.published'],
        },
      },
    );
    expect(validHook.status).toBe(201);

    const nulPatchHook = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/webhooks/${validHook.data.webhook.id}`,
      { method: 'PATCH', json: { name: 'Bad\u0000Patch' } },
    );
    expect(nulPatchHook.status).toBe(422);

    const nulPatchHookUrl = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/webhooks/${validHook.data.webhook.id}`,
      { method: 'PATCH', json: { url: 'https://example.org/ho\u0000ok' } },
    );
    expect(nulPatchHookUrl.status).toBe(422);

    // 5. Rollback :version INT4 upper bound & zero checks -> 400
    const safeId: string = safeRt.data.entry.id;
    expect(
      (
        await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${safeId}/revisions/0/rollback`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${safeId}/revisions/2147483648/rollback`,
          { method: 'POST' },
        )
      ).status,
    ).toBe(400);

    // 6. Schema evolution: removing a field from a Content Type prunes orphaned stored keys on PATCH & publish
    const ctCreate = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
      {
        method: 'POST',
        json: {
          apiId: 'evolve_item',
          name: 'Evolve Item',
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true },
            { id: 'legacyNote', name: 'Legacy Note', type: 'short_text', required: false },
          ],
        },
      },
    );
    expect(ctCreate.status).toBe(201);

    const e1 = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'evolve_item',
        fields: { title: 'Entry One', legacyNote: 'Old value' },
      },
    });
    const e2 = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
      method: 'POST',
      json: {
        contentType: 'evolve_item',
        fields: { title: 'Entry Two', legacyNote: 'Old value 2' },
      },
    });
    expect(e1.status).toBe(201);
    expect(e2.status).toBe(201);

    // Remove legacyNote from Content Type
    const ctPatch = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types/evolve_item`,
      {
        method: 'PATCH',
        json: {
          fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
        },
      },
    );
    expect(ctPatch.status).toBe(200);

    // Incoming unknown key on PATCH is still rejected with 422
    const badPatch = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${e1.data.entry.id}`,
      { method: 'PATCH', json: { fields: { bogusKey: 'nope' } } },
    );
    expect(badPatch.status).toBe(422);

    // Valid PATCH succeeds and prunes orphaned legacyNote
    const okPatch = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${e1.data.entry.id}`,
      { method: 'PATCH', json: { fields: { title: 'Entry One Updated' } } },
    );
    expect(okPatch.status).toBe(200);
    expect(okPatch.data.entry.fields).toEqual({ title: 'Entry One Updated' });

    // Direct publish on untouched e2 (still storing legacyNote) succeeds and prunes legacyNote
    const okPub = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${e2.data.entry.id}/publish`,
      { method: 'POST' },
    );
    expect(okPub.status).toBe(200);
    expect(okPub.data.entry.fields).toEqual({ title: 'Entry Two' });
    expect(okPub.data.entry.publishedFields).toEqual({ title: 'Entry Two' });
  });

  it('supports top-level slug creation, preserves slug across update/publish without a slug field, and rejects duplicates with 409', async () => {
    const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

    // Content type without a dedicated slug field
    const noSlugCt = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
      {
        method: 'POST',
        json: {
          apiId: 'simple_notice',
          name: 'Simple Notice',
          fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
        },
      },
    );
    expect(noSlugCt.status).toBe(201);

    const created = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'simple_notice',
          slug: 'winter-opening-hours',
          fields: { title: 'Winter Opening Hours' },
        },
      },
    );
    expect(created.status).toBe(201);
    expect(created.data.entry.slug).toBe('winter-opening-hours');
    const entryId: string = created.data.entry.id;

    // Duplicate active top-level slug returns 409 SLUG_ALREADY_TAKEN
    const dup = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'simple_notice',
          slug: 'winter-opening-hours',
          fields: { title: 'Duplicate Notice' },
        },
      },
    );
    expect(dup.status).toBe(409);
    expect(dup.data.error.code).toBe('SLUG_ALREADY_TAKEN');

    // PATCH without slug preserves existing top-level slug
    const patched = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}`,
      {
        method: 'PATCH',
        json: { fields: { title: 'Updated Winter Hours' } },
      },
    );
    expect(patched.status).toBe(200);
    expect(patched.data.entry.slug).toBe('winter-opening-hours');

    // Publish preserves top-level slug
    const published = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${entryId}/publish`,
      { method: 'POST' },
    );
    expect(published.status).toBe(200);
    expect(published.data.entry.slug).toBe('winter-opening-hours');

    // Content type WITH a slug field populates fields[slugField.id] when omitted
    const withSlugCt = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/content-types`,
      {
        method: 'POST',
        json: {
          apiId: 'article_with_slug',
          name: 'Article With Slug',
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true },
            { id: 'slug', name: 'Slug', type: 'slug', required: true, unique: true },
          ],
        },
      },
    );
    expect(withSlugCt.status).toBe(201);

    const populated = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'article_with_slug',
          slug: 'community-update',
          fields: { title: 'Community Update' },
        },
      },
    );
    expect(populated.status).toBe(201);
    expect(populated.data.entry.slug).toBe('community-update');
    expect(populated.data.entry.fields.slug).toBe('community-update');
  });
});
