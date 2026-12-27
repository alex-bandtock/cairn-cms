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
import {
  isUniqueViolation,
  type ContentTypeRow,
  type DbOrTx,
  type EntryRow,
} from '../content/types.js';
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

      try {
        // Isolate validation + all DB writes inside a nested SAVEPOINT so any PG error
        // (e.g., 23505 slug collision) rolls back only this entry and never poisons the batch.
        const publishedResult = await tx.transaction(async (sp) => {
          const validated = await validateForPublish(sp, space, ct, entry);
          const nextVersion = entry.version + 1;
          const searchText = extractSearchText(ct, validated.fields);

          await sp
            .update(entries)
            .set({
              status: 'published',
              fields: validated.fields,
              publishedFields: validated.fields,
              slug: validated.slug,
              publishedSlug: validated.slug,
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

          await sp.insert(entryRevisions).values({
            spaceId: space.id,
            entryId: entry.id,
            version: nextVersion,
            status: 'published',
            fields: validated.fields,
            changeSummary: 'Scheduled publish',
            createdBy: null,
          });

          await sp.insert(auditLogs).values({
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

          return { validated, nextVersion };
        });

        queuedWebhooks.push({
          space: { id: space.id, slug: space.slug },
          event: 'entry.published',
          data: {
            entryId: entry.id,
            contentType: ct.apiId,
            slug: publishedResult.validated.slug,
            version: publishedResult.nextVersion,
            scheduled: true,
            publishedAt: now.toISOString(),
          },
        });

        published += 1;
      } catch (err) {
        // Clear scheduled_publish_at so failing entries never wedge the cross-tenant queue
        await tx
          .update(entries)
          .set({
            scheduledPublishAt: null,
            updatedAt: now,
          })
          .where(eq(entries.id, entry.id));

        const isSlugConflict =
          isUniqueViolation(err, 'entries_space_type_slug_active_uidx') ||
          isUniqueViolation(err, 'entries_space_type_published_slug_uidx');
        const code = isSlugConflict
          ? 'SLUG_ALREADY_TAKEN'
          : err instanceof AppError
            ? err.code
            : 'SCHEDULED_PUBLISH_FAILED';
        const message = isSlugConflict
          ? 'An active or published entry with this slug already exists for this content type'
          : err instanceof AppError
            ? err.message
            : 'Scheduled publish failed';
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
      }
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

      try {
        const nextVersion = entry.version + 1;

        await tx.transaction(async (sp) => {
          await sp
            .update(entries)
            .set({
              status: 'draft',
              publishedFields: null,
              publishedSlug: null,
              publishedVersion: null,
              publishedAt: null,
              publishedSearchText: '',
              scheduledUnpublishAt: null,
              version: nextVersion,
              updatedAt: now,
            })
            .where(eq(entries.id, entry.id));

          await sp.insert(entryRevisions).values({
            spaceId: space.id,
            entryId: entry.id,
            version: nextVersion,
            status: 'draft',
            fields: entry.fields,
            changeSummary: 'Scheduled unpublish',
            createdBy: null,
          });

          await sp.insert(auditLogs).values({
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
      } catch (err) {
        await tx
          .update(entries)
          .set({
            scheduledUnpublishAt: null,
            updatedAt: now,
          })
          .where(eq(entries.id, entry.id));

        const code =
          err instanceof AppError ? err.code : 'SCHEDULED_UNPUBLISH_FAILED';
        const message =
          err instanceof AppError ? err.message : 'Scheduled unpublish failed';
        const details = err instanceof AppError ? err.details : undefined;

        await tx.insert(auditLogs).values({
          spaceId: space.id,
          actorUserId: null,
          action: 'entry.scheduled_unpublish_failed',
          targetType: 'entry',
          targetId: entry.id,
          metadata: {
            contentType: ct.apiId,
            code,
            message,
            ...(details !== undefined ? { details } : {}),
          },
        });
      }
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
