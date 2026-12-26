import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, entries, entryRevisions, spaces } from '../src/db/schema.js';
import { verifyCronSecret } from '../src/routes/internal.js';
import { startSchedulerTicker } from '../src/scheduler/ticker.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';
import { setupAdminSpace, uploadTestAsset } from './helpers/m2-setup.js';

describe('BE-16: Dual-Mode Scheduled Publishing & Unpublishing', () => {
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

  it('enforces constant-time CRON_SECRET auth on /api/internal/cron/publish-scheduled', async () => {
    // Missing, wrong length, UTF-8 multibyte wrong secrets -> all 401 without crashing
    expect(
      (
        await ctx.client.json('/api/internal/cron/publish-scheduled', {
          method: 'POST',
          csrf: false,
        })
      ).status,
    ).toBe(401);

    expect(
      (
        await ctx.client.json('/api/internal/cron/publish-scheduled', {
          method: 'POST',
          csrf: false,
          headers: { Authorization: 'Bearer short' },
        })
      ).status,
    ).toBe(401);

    // Constant-time helper handles mismatched lengths & multi-byte UTF-8 without throwing RangeError
    expect(verifyCronSecret('', ctx.env.CRON_SECRET)).toBe(false);
    expect(verifyCronSecret('short', ctx.env.CRON_SECRET)).toBe(false);
    expect(
      verifyCronSecret('wrong-secret-🏴󠁧󠁢󠁳󠁣󠁴󠁿-utf8', ctx.env.CRON_SECRET),
    ).toBe(false);
    expect(verifyCronSecret(ctx.env.CRON_SECRET, ctx.env.CRON_SECRET)).toBe(true);

    expect(
      (
        await ctx.client.json('/api/internal/cron/publish-scheduled', {
          method: 'POST',
          csrf: false,
          headers: {
            'X-Cairn-Cron-Secret': 'wrong-secret-much-longer-than-expected-0123456789abcdef',
          },
        })
      ).status,
    ).toBe(401);

    // Valid Bearer and X-Cairn-Cron-Secret both succeed
    const okBearer = await ctx.client.json(
      '/api/internal/cron/publish-scheduled',
      {
        method: 'POST',
        csrf: false,
        headers: { Authorization: `Bearer ${ctx.env.CRON_SECRET}` },
      },
    );
    expect(okBearer.status).toBe(200);
    expect(okBearer.data).toMatchObject({ published: 0, unpublished: 0 });

    const okHeader = await ctx.client.json(
      '/api/internal/cron/publish-scheduled',
      {
        method: 'POST',
        csrf: false,
        headers: { 'X-Cairn-Cron-Secret': ctx.env.CRON_SECRET },
      },
    );
    expect(okHeader.status).toBe(200);
  });

  it('publishes due drafts, unpublishes due entries, isolates WCAG failures without wedging the queue, skips suspended spaces, and is concurrency-safe under FOR UPDATE SKIP LOCKED', async () => {
    const { spaceSlug, spaceId, adminClient } = await setupAdminSpace(ctx);
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/install-all`,
      { method: 'POST' },
    );

    const missingAltPng = await uploadTestAsset(adminClient, spaceSlug, {
      kind: 'png',
      filename: 'missing-alt.png',
    });

    const pastIso = new Date(Date.now() - 60_000).toISOString();
    const futureIso = new Date(Date.now() + 3_600_000).toISOString();

    // 1. Due valid draft
    const dueDraft = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Due Scheduled Event' },
            startDate: '2026-12-20T18:00:00Z',
          },
        },
      },
    );
    const dueDraftId = dueDraft.data.entry.id;

    // Schedule validation: unpublish <= publish rejected with 422
    const badSched = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${dueDraftId}/schedule`,
      {
        method: 'POST',
        json: {
          scheduledPublishAt: futureIso,
          scheduledUnpublishAt: pastIso,
        },
      },
    );
    expect(badSched.status).toBe(422);

    expect(
      (
        await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${dueDraftId}/schedule`,
          {
            method: 'POST',
            json: { scheduledPublishAt: pastIso },
          },
        )
      ).status,
    ).toBe(200);

    // 2. Due draft failing WCAG alt-text (should NOT abort dueDraft!)
    const badWcagDraft = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Bad WCAG Scheduled Event' },
            startDate: '2026-12-21T18:00:00Z',
            heroImage: { _type: 'asset', id: missingAltPng.id },
          },
        },
      },
    );
    const badWcagId = badWcagDraft.data.entry.id;
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${badWcagId}/schedule`,
      { method: 'POST', json: { scheduledPublishAt: pastIso } },
    );

    // 3. Future draft (must remain untouched)
    const futureDraft = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Future Scheduled Event' },
            startDate: '2026-12-22T18:00:00Z',
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${futureDraft.data.entry.id}/schedule`,
      { method: 'POST', json: { scheduledPublishAt: futureIso } },
    );

    // 4. Published entry due for unpublish
    const dueUnpub = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Due Unpublish Event' },
            startDate: '2026-12-23T18:00:00Z',
          },
        },
      },
    );
    const dueUnpubId = dueUnpub.data.entry.id;
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${dueUnpubId}/publish`,
      { method: 'POST' },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${dueUnpubId}/schedule`,
      { method: 'POST', json: { scheduledUnpublishAt: pastIso } },
    );

    // Run TWO concurrent cron invocations to verify FOR UPDATE SKIP LOCKED publishes/unpublishes each entry EXACTLY ONCE!
    const [run1, run2] = await Promise.all([
      ctx.client.json('/api/internal/cron/publish-scheduled', {
        method: 'POST',
        csrf: false,
        headers: { Authorization: `Bearer ${ctx.env.CRON_SECRET}` },
      }),
      ctx.client.json('/api/internal/cron/publish-scheduled', {
        method: 'POST',
        csrf: false,
        headers: { Authorization: `Bearer ${ctx.env.CRON_SECRET}` },
      }),
    ]);

    expect(run1.status).toBe(200);
    expect(run2.status).toBe(200);
    expect(run1.data.published + run2.data.published).toBe(1);
    expect(run1.data.unpublished + run2.data.unpublished).toBe(1);

    // Verify dueDraft is now published with revision v2 & cleared schedule
    const [afterPub] = await ctx.db
      .select()
      .from(entries)
      .where(eq(entries.id, dueDraftId));
    expect(afterPub!.status).toBe('published');
    expect(afterPub!.scheduledPublishAt).toBeNull();
    expect(afterPub!.publishedFields).toEqual(afterPub!.fields);
    const dueDraftRevs = await ctx.db
      .select()
      .from(entryRevisions)
      .where(eq(entryRevisions.entryId, dueDraftId));
    expect(dueDraftRevs).toHaveLength(2);

    // Verify badWcagDraft stayed draft, had schedule cleared, and wrote failure audit log
    const [afterBad] = await ctx.db
      .select()
      .from(entries)
      .where(eq(entries.id, badWcagId));
    expect(afterBad!.status).toBe('draft');
    expect(afterBad!.scheduledPublishAt).toBeNull();
    const failAudits = await ctx.db
      .select()
      .from(auditLogs)
      .where(eq(auditLogs.targetId, badWcagId));
    expect(
      failAudits.some((a) => a.action === 'entry.scheduled_publish_failed'),
    ).toBe(true);

    // Verify dueUnpub transitioned back to draft and cleared publishedFields
    const [afterUnpub] = await ctx.db
      .select()
      .from(entries)
      .where(eq(entries.id, dueUnpubId));
    expect(afterUnpub!.status).toBe('draft');
    expect(afterUnpub!.publishedFields).toBeNull();
    expect(afterUnpub!.scheduledUnpublishAt).toBeNull();

    // Verify suspended space is skipped
    const suspDraft = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Suspended Space Event' },
            startDate: '2026-12-25T18:00:00Z',
          },
        },
      },
    );
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${suspDraft.data.entry.id}/schedule`,
      { method: 'POST', json: { scheduledPublishAt: pastIso } },
    );
    await ctx.db
      .update(spaces)
      .set({ status: 'suspended' })
      .where(eq(spaces.id, spaceId));

    const suspRun = await ctx.client.json(
      '/api/internal/cron/publish-scheduled',
      {
        method: 'POST',
        csrf: false,
        headers: { Authorization: `Bearer ${ctx.env.CRON_SECRET}` },
      },
    );
    expect(suspRun.status).toBe(200);
    expect(suspRun.data.published).toBe(0);
  });

  it('internal scheduler ticker avoids overlapping ticks and stops cleanly', async () => {
    let active = 0;
    let maxOverlap = 0;
    let calls = 0;

    const handle = startSchedulerTicker({
      intervalMs: 15,
      runTick: async () => {
        active += 1;
        maxOverlap = Math.max(maxOverlap, active);
        calls += 1;
        await new Promise((r) => setTimeout(r, 35));
        active -= 1;
      },
    });

    await new Promise((r) => setTimeout(r, 95));
    await handle.stop();

    expect(calls).toBeGreaterThanOrEqual(2);
    expect(maxOverlap).toBe(1);
    expect(active).toBe(0);
  });

  it('publishes then immediately unpublishes a draft whose scheduledPublishAt and scheduledUnpublishAt both elapsed, and cleans stale schedules safely', async () => {
    const { spaceSlug, adminClient } = await setupAdminSpace(ctx);
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/blueprints/event/install`,
      { method: 'POST' },
    );

    const twoHoursAgo = new Date(Date.now() - 2 * 3_600_000).toISOString();
    const oneHourAgo = new Date(Date.now() - 1 * 3_600_000).toISOString();

    // Draft with both T1 < T2 <= now (e.g., delayed Cloud Scheduler tick)
    const expiredWindow = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Expired Window Event' },
            startDate: '2026-12-20T18:00:00Z',
          },
        },
      },
    );
    expect(expiredWindow.status).toBe(201);
    const expiredId: string = expiredWindow.data.entry.id;

    const schedRes = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${expiredId}/schedule`,
      {
        method: 'POST',
        json: {
          scheduledPublishAt: twoHoursAgo,
          scheduledUnpublishAt: oneHourAgo,
        },
      },
    );
    expect(schedRes.status).toBe(200);

    // Stale draft with only past scheduledUnpublishAt (no scheduledPublishAt)
    const staleDraft = await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries`,
      {
        method: 'POST',
        json: {
          contentType: 'event',
          fields: {
            title: { 'en-GB': 'Stale Unpublish Draft' },
            startDate: '2026-12-21T18:00:00Z',
          },
        },
      },
    );
    const staleDraftId: string = staleDraft.data.entry.id;
    await adminClient.json(
      `/api/admin/spaces/${spaceSlug}/entries/${staleDraftId}/schedule`,
      { method: 'POST', json: { scheduledUnpublishAt: oneHourAgo } },
    );

    const cronRes = await ctx.client.json(
      '/api/internal/cron/publish-scheduled',
      {
        method: 'POST',
        csrf: false,
        headers: { Authorization: `Bearer ${ctx.env.CRON_SECRET}` },
      },
    );
    expect(cronRes.status).toBe(200);
    expect(cronRes.data).toMatchObject({ published: 1, unpublished: 1 });

    // Expired-window draft MUST end up unpublished (draft, publishedFields = null, both timestamps cleared)
    const [afterExpired] = await ctx.db
      .select()
      .from(entries)
      .where(eq(entries.id, expiredId));
    expect(afterExpired!.status).toBe('draft');
    expect(afterExpired!.publishedFields).toBeNull();
    expect(afterExpired!.scheduledPublishAt).toBeNull();
    expect(afterExpired!.scheduledUnpublishAt).toBeNull();

    // Stale draft unpublish timestamp was cleaned up in Phase 3
    const [afterStale] = await ctx.db
      .select()
      .from(entries)
      .where(eq(entries.id, staleDraftId));
    expect(afterStale!.status).toBe('draft');
    expect(afterStale!.scheduledUnpublishAt).toBeNull();
  });
});
