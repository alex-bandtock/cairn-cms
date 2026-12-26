import { eq, sql } from 'drizzle-orm';
import type { WebhookEvent } from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import {
  auditLogs,
  contentTypes,
  entries,
  entryRevisions,
  spaces,
  type SpaceRow,
} from '../db/schema.js';
import { AppError } from '../errors.js';
import type { ContentTypeRow, DbOrTx, EntryRow } from '../content/types.js';
import { extractEntrySearchText } from '../content/search-text.js';
import { validateEntryForPublishTx } from '../content/entries-service.js';

export interface ScheduledRunResult {
  published: number;
  unpublished: number;
  processedAt: string;
}

interface QueuedWebhook {
  space: Pick<SpaceRow, 'id' | 'slug'>;
  event: WebhookEvent;
  data: Record<string, unknown>;
}

const BATCH_LIMIT = 50;

export async function processScheduledEntries(deps: {
  db: CairnDb;
  now?: Date;
  validateForPublish?: (
    tx: DbOrTx,
    space: SpaceRow,
    contentType: ContentTypeRow,
    entry: EntryRow,
  ) => Promise<{ fields: Record<string, unknown>; slug: string | null }>;
  extractSearchText?: (
    contentType: Pick<ContentTypeRow, 'fields'>,
    fields: Record<string, unknown>,
  ) => string;
  dispatchWebhook?: (
    space: Pick<SpaceRow, 'id' | 'slug'>,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ) => void | Promise<void>;
}): Promise<ScheduledRunResult> {
  const { db } = deps;
  const now = deps.now ?? new Date();
  const validateForPublish =
    deps.validateForPublish ?? validateEntryForPublishTx;
  const extractSearchText = deps.extractSearchText ?? extractEntrySearchText;

  const queuedWebhooks: QueuedWebhook[] = [];

  const counts = await db.transaction(async (tx) => {
    let published = 0;
    let unpublished = 0;

    // Phase 1: Scheduled Publish (FOR UPDATE OF e SKIP LOCKED)
    const dueToPublish = await tx.execute<{ id: string }>(sql`
      SELECT e.id
      FROM entries e
      INNER JOIN spaces s ON s.id = e.space_id
      WHERE e.scheduled_publish_at IS NOT NULL
        AND e.scheduled_publish_at <= ${now}
        AND e.status IN ('draft', 'published')
        AND s.status = 'active'
      ORDER BY e.scheduled_publish_at ASC
      LIMIT ${BATCH_LIMIT}
      FOR UPDATE OF e SKIP LOCKED
    `);

    for (const row of dueToPublish.rows) {
      const entryRows = await tx
        .select()
        .from(entries)
        .where(eq(entries.id, row.id))
        .limit(1);
      const entry = entryRows[0];
      if (!entry) continue;

      const [spaceRows, ctRows] = await Promise.all([
        tx
          .select()
          .from(spaces)
          .where(eq(spaces.id, entry.spaceId))
          .limit(1),
        tx
          .select()
          .from(contentTypes)
          .where(eq(contentTypes.id, entry.contentTypeId))
          .limit(1),
      ]);
      const space = spaceRows[0];
      const ct = ctRows[0];
      if (!space || !ct || space.status !== 'active') continue;

      let validated: { fields: Record<string, unknown>; slug: string | null };
      try {
        validated = await validateForPublish(tx, space, ct, entry);
      } catch (err) {
        // Clear scheduled_publish_at so invalid entries never wedge the queue
        await tx
          .update(entries)
          .set({
            scheduledPublishAt: null,
            updatedAt: now,
          })
          .where(eq(entries.id, entry.id));

        const code = err instanceof AppError ? err.code : 'VALIDATION_ERROR';
        const message =
          err instanceof Error ? err.message : 'Scheduled publish failed';
        const details = err instanceof AppError ? err.details : undefined;

        await tx.insert(auditLogs).values({
          spaceId: space.id,
          actorUserId: null,
          action: 'entry.scheduled_publish_failed',
          targetType: 'entry',
          targetId: entry.id,
          metadata: {
            contentType: ct.apiId,
            code,
            message,
            ...(details !== undefined ? { details } : {}),
          },
        });
        continue;
      }

      const nextVersion = entry.version + 1;
      const searchText = extractSearchText(ct, validated.fields);

      await tx
        .update(entries)
        .set({
          status: 'published',
          fields: validated.fields,
          publishedFields: validated.fields,
          slug: validated.slug,
          version: nextVersion,
          publishedVersion: nextVersion,
          firstPublishedAt: entry.firstPublishedAt ?? now,
          publishedAt: now,
          scheduledPublishAt: null,
          draftSearchText: searchText,
          publishedSearchText: searchText,
          updatedAt: now,
        })
        .where(eq(entries.id, entry.id));

      await tx.insert(entryRevisions).values({
        spaceId: space.id,
        entryId: entry.id,
        version: nextVersion,
        status: 'published',
        fields: validated.fields,
        changeSummary: 'Scheduled publish',
        createdBy: null,
      });

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId: null,
        action: 'entry.scheduled_published',
        targetType: 'entry',
        targetId: entry.id,
        metadata: {
          contentType: ct.apiId,
          slug: validated.slug,
          version: nextVersion,
        },
      });

      queuedWebhooks.push({
        space: { id: space.id, slug: space.slug },
        event: 'entry.published',
        data: {
          entryId: entry.id,
          contentType: ct.apiId,
          slug: validated.slug,
          version: nextVersion,
          scheduled: true,
          publishedAt: now.toISOString(),
        },
      });

      published += 1;
    }

    // Phase 2: Scheduled Unpublish (FOR UPDATE OF e SKIP LOCKED)
    const dueToUnpublish = await tx.execute<{ id: string }>(sql`
      SELECT e.id
      FROM entries e
      INNER JOIN spaces s ON s.id = e.space_id
      WHERE e.scheduled_unpublish_at IS NOT NULL
        AND e.scheduled_unpublish_at <= ${now}
        AND e.status = 'published'
        AND s.status = 'active'
      ORDER BY e.scheduled_unpublish_at ASC
      LIMIT ${BATCH_LIMIT}
      FOR UPDATE OF e SKIP LOCKED
    `);

    for (const row of dueToUnpublish.rows) {
      const entryRows = await tx
        .select()
        .from(entries)
        .where(eq(entries.id, row.id))
        .limit(1);
      const entry = entryRows[0];
      if (!entry || entry.status !== 'published') continue;

      const [spaceRows, ctRows] = await Promise.all([
        tx
          .select()
          .from(spaces)
          .where(eq(spaces.id, entry.spaceId))
          .limit(1),
        tx
          .select()
          .from(contentTypes)
          .where(eq(contentTypes.id, entry.contentTypeId))
          .limit(1),
      ]);
      const space = spaceRows[0];
      const ct = ctRows[0];
      if (!space || !ct || space.status !== 'active') continue;

      const nextVersion = entry.version + 1;

      await tx
        .update(entries)
        .set({
          status: 'draft',
          publishedFields: null,
          publishedVersion: null,
          publishedAt: null,
          publishedSearchText: '',
          scheduledUnpublishAt: null,
          version: nextVersion,
          updatedAt: now,
        })
        .where(eq(entries.id, entry.id));

      await tx.insert(entryRevisions).values({
        spaceId: space.id,
        entryId: entry.id,
        version: nextVersion,
        status: 'draft',
        fields: entry.fields,
        changeSummary: 'Scheduled unpublish',
        createdBy: null,
      });

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId: null,
        action: 'entry.scheduled_unpublished',
        targetType: 'entry',
        targetId: entry.id,
        metadata: {
          contentType: ct.apiId,
          slug: entry.slug,
          version: nextVersion,
        },
      });

      queuedWebhooks.push({
        space: { id: space.id, slug: space.slug },
        event: 'entry.unpublished',
        data: {
          entryId: entry.id,
          contentType: ct.apiId,
          slug: entry.slug,
          version: nextVersion,
          scheduled: true,
        },
      });

      unpublished += 1;
    }

    // Phase 3: Clean up stale schedules AFTER Phase 1 & Phase 2 so a draft entry whose
    // scheduledPublishAt and scheduledUnpublishAt have both elapsed is published then
    // immediately unpublished rather than left live indefinitely. Guard with SKIP LOCKED
    // so concurrent scheduler ticks never block on locked rows.
    await tx.execute(sql`
      UPDATE entries
      SET scheduled_publish_at = NULL
      WHERE id IN (
        SELECT id
        FROM entries
        WHERE status = 'archived'
          AND scheduled_publish_at IS NOT NULL
          AND scheduled_publish_at <= ${now}
        FOR UPDATE SKIP LOCKED
      )
    `);

    await tx.execute(sql`
      UPDATE entries
      SET scheduled_unpublish_at = NULL
      WHERE id IN (
        SELECT id
        FROM entries
        WHERE status <> 'published'
          AND scheduled_unpublish_at IS NOT NULL
          AND scheduled_unpublish_at <= ${now}
          AND (scheduled_publish_at IS NULL OR scheduled_publish_at > ${now})
        FOR UPDATE SKIP LOCKED
      )
    `);

    return { published, unpublished };
  });

  if (deps.dispatchWebhook && queuedWebhooks.length > 0) {
    await Promise.allSettled(
      queuedWebhooks.map((w) =>
        Promise.resolve(deps.dispatchWebhook!(w.space, w.event, w.data)),
      ),
    );
  }

  return {
    published: counts.published,
    unpublished: counts.unpublished,
    processedAt: now.toISOString(),
  };
}
