import { and, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { EntryStatus } from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import {
  assets,
  auditLogs,
  contentTypes,
  entries,
  entryRevisions,
  spaces,
  type AssetRow,
  type SpaceRow,
} from '../db/schema.js';
import { UUID_REGEX } from '../auth/rbac.js';
import {
  isAssetMissingAltText,
  toAssetDto,
  type AssetDTO,
} from '../media/service.js';
import { AppError, conflict, notFound, quotaExceeded } from '../errors.js';
import { clampSafeLimit, clampSafeSkip } from '../utils/request-validation.js';
import {
  buildContentTypeLookupCondition,
  findContentTypeByIdOrApiId,
} from './content-types-service.js';
import { extractEntrySearchText, getEntryDisplayValue } from './search-text.js';
import {
  checkEntryWcagAltText,
  extractMediaLinksFromField,
  mergeEntryFields,
  validateEntryFields,
} from './validator.js';
import {
  isUniqueViolation,
  type AccessibilityAffectedEntryDTO,
  type AccessibilityAuditDTO,
  type AdminEntryDTO,
  type ContentEventEmitter,
  type ContentTypeRow,
  type DbOrTx,
  type EntryRevisionDTO,
  type EntryRevisionRow,
  type EntryRow,
} from './types.js';

export function toAdminEntryDto(
  entry: EntryRow,
  contentType: Pick<ContentTypeRow, 'id' | 'apiId' | 'name' | 'displayField' | 'fields'>,
  defaultLocale: string,
): AdminEntryDTO {
  return {
    id: entry.id,
    spaceId: entry.spaceId,
    contentTypeId: entry.contentTypeId,
    contentTypeApiId: contentType.apiId,
    contentTypeName: contentType.name,
    displayValue: getEntryDisplayValue(
      contentType,
      entry.fields ?? {},
      defaultLocale,
      entry.id,
    ),
    slug: entry.slug,
    status: entry.status as EntryStatus,
    fields: entry.fields ?? {},
    publishedFields: entry.publishedFields ?? null,
    version: entry.version,
    publishedVersion: entry.publishedVersion,
    hasUnpublishedChanges:
      entry.status === 'published' && entry.version !== entry.publishedVersion,
    firstPublishedAt: entry.firstPublishedAt
      ? entry.firstPublishedAt.toISOString()
      : null,
    publishedAt: entry.publishedAt ? entry.publishedAt.toISOString() : null,
    scheduledPublishAt: entry.scheduledPublishAt
      ? entry.scheduledPublishAt.toISOString()
      : null,
    scheduledUnpublishAt: entry.scheduledUnpublishAt
      ? entry.scheduledUnpublishAt.toISOString()
      : null,
    createdBy: entry.createdBy,
    updatedBy: entry.updatedBy,
    createdAt: entry.createdAt.toISOString(),
    updatedAt: entry.updatedAt.toISOString(),
  };
}

export function toEntryRevisionDto(row: EntryRevisionRow): EntryRevisionDTO {
  return {
    id: row.id,
    spaceId: row.spaceId,
    entryId: row.entryId,
    version: row.version,
    status: row.status as EntryStatus,
    fields: row.fields ?? {},
    changeSummary: row.changeSummary,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

/**
 * Reusable publish validator for both manual publish and BE-16 scheduled publish.
 */
export async function validateEntryForPublishTx(
  tx: DbOrTx,
  space: SpaceRow,
  contentType: ContentTypeRow,
  entry: EntryRow,
): Promise<{ fields: Record<string, unknown>; slug: string | null }> {
  const validated = await validateEntryFields(
    tx,
    space,
    contentType,
    entry.fields ?? {},
    {
      mode: 'publish',
      currentEntryId: entry.id,
      pruneUnknownFields: true,
    },
  );
  await checkEntryWcagAltText(tx, space, contentType, validated.fields);
  const hasSlugField = (contentType.fields ?? []).some((f) => f.type === 'slug');
  return {
    fields: validated.fields,
    slug: hasSlugField ? validated.slug : entry.slug,
  };
}

export interface ListEntriesQuery {
  contentType?: string;
  status?: EntryStatus;
  q?: string;
  limit?: number;
  skip?: number;
}

export async function listEntries(
  db: CairnDb,
  space: SpaceRow,
  query: ListEntriesQuery,
): Promise<{
  items: AdminEntryDTO[];
  total: number;
  limit: number;
  skip: number;
}> {
  const limit = clampSafeLimit(query.limit, 20);
  const skip = clampSafeSkip(query.skip);

  const conditions = [eq(entries.spaceId, space.id)];

  if (query.contentType) {
    const ct = await findContentTypeByIdOrApiId(
      db,
      space.id,
      query.contentType,
    );
    if (!ct) {
      return { items: [], total: 0, limit, skip };
    }
    conditions.push(eq(entries.contentTypeId, ct.id));
  }

  if (query.status) {
    conditions.push(eq(entries.status, query.status));
  }

  if (query.q && query.q.trim().length > 0) {
    const q = query.q.trim().slice(0, 200);
    const escaped = q.replace(/[\\%_]/g, '\\$&');
    conditions.push(
      or(
        sql`to_tsvector('english', ${entries.draftSearchText}) @@ websearch_to_tsquery('english', ${q})`,
        ilike(entries.slug, `%${escaped}%`),
      )!,
    );
  }

  const whereClause = and(...conditions);

  const [rows, countRows] = await Promise.all([
    db
      .select({
        entry: entries,
        contentType: contentTypes,
      })
      .from(entries)
      .innerJoin(contentTypes, eq(entries.contentTypeId, contentTypes.id))
      .where(whereClause)
      .orderBy(desc(entries.updatedAt), desc(entries.createdAt))
      .limit(limit)
      .offset(skip),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(entries)
      .where(whereClause),
  ]);

  return {
    items: rows.map((r) =>
      toAdminEntryDto(r.entry, r.contentType, space.defaultLocale),
    ),
    total: countRows[0]?.count ?? 0,
    limit,
    skip,
  };
}

export async function getEntryById(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
): Promise<AdminEntryDTO> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  const rows = await db
    .select({
      entry: entries,
      contentType: contentTypes,
    })
    .from(entries)
    .innerJoin(contentTypes, eq(entries.contentTypeId, contentTypes.id))
    .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  return toAdminEntryDto(row.entry, row.contentType, space.defaultLocale);
}

export async function createEntry(
  db: CairnDb,
  space: SpaceRow,
  input: {
    contentTypeId?: string;
    contentType?: string;
    slug?: string | null;
    fields: Record<string, unknown>;
    changeSummary?: string;
  },
  actorUserId: string,
): Promise<AdminEntryDTO> {
  const ctIdentifier = input.contentTypeId ?? input.contentType;
  if (!ctIdentifier) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'contentTypeId or contentType is required',
    );
  }

  try {
    const result = await db.transaction(async (tx) => {
      // Lock Order 1: spaces row FOR UPDATE to serialize entry quota checks
      const lockedSpaceRows = await tx
        .select()
        .from(spaces)
        .where(eq(spaces.id, space.id))
        .for('update')
        .limit(1);
      const lockedSpace = lockedSpaceRows[0] ?? space;

      const countRows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(entries)
        .where(eq(entries.spaceId, space.id));
      const used = countRows[0]?.count ?? 0;
      if (used >= lockedSpace.quotaMaxEntries) {
        throw quotaExceeded('Space entry limit reached', {
          resource: 'entries',
          used,
          limit: lockedSpace.quotaMaxEntries,
        });
      }

      // Lock Order 2: content_types row FOR UPDATE (serializes singleton & non-slug unique checks)
      const ctCond = buildContentTypeLookupCondition(space.id, ctIdentifier);
      if (!ctCond) {
        throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
      }

      const lockedCtRows = await tx
        .select()
        .from(contentTypes)
        .where(ctCond)
        .for('update')
        .limit(1);

      const ct = lockedCtRows[0];
      if (!ct) {
        throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
      }

      if (ct.isSingleton) {
        const activeRows = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(entries)
          .where(
            and(
              eq(entries.spaceId, space.id),
              eq(entries.contentTypeId, ct.id),
              ne(entries.status, 'archived'),
            ),
          );
        if ((activeRows[0]?.count ?? 0) >= 1) {
          throw conflict(
            `A singleton entry already exists for content type "${ct.apiId}"`,
            'SINGLETON_ALREADY_EXISTS',
          );
        }
      }

      const slugField = (ct.fields ?? []).find((f) => f.type === 'slug');
      const fieldsToValidate: Record<string, unknown> = { ...input.fields };
      if (
        slugField &&
        !slugField.localized &&
        typeof input.slug === 'string' &&
        input.slug.length > 0 &&
        (fieldsToValidate[slugField.id] === undefined ||
          fieldsToValidate[slugField.id] === null ||
          fieldsToValidate[slugField.id] === '')
      ) {
        fieldsToValidate[slugField.id] = input.slug;
      }

      const validated = await validateEntryFields(
        tx,
        lockedSpace,
        ct,
        fieldsToValidate,
        { mode: 'create' },
      );

      const resolvedSlug = slugField
        ? validated.slug
        : (input.slug ?? null);

      const draftSearchText = extractEntrySearchText(ct, validated.fields);

      const inserted = await tx
        .insert(entries)
        .values({
          spaceId: space.id,
          contentTypeId: ct.id,
          slug: resolvedSlug,
          publishedSlug: null,
          status: 'draft',
          fields: validated.fields,
          publishedFields: null,
          version: 1,
          publishedVersion: null,
          draftSearchText,
          publishedSearchText: '',
          createdBy: actorUserId,
          updatedBy: actorUserId,
        })
        .returning();

      const entry = inserted[0]!;

      await tx.insert(entryRevisions).values({
        spaceId: space.id,
        entryId: entry.id,
        version: 1,
        status: 'draft',
        fields: validated.fields,
        changeSummary: input.changeSummary ?? 'Initial draft',
        createdBy: actorUserId,
      });

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId,
        action: 'entry.created',
        targetType: 'entry',
        targetId: entry.id,
        metadata: {
          contentType: ct.apiId,
          slug: entry.slug,
          version: 1,
        },
      });

      return { entry, ct, defaultLocale: lockedSpace.defaultLocale };
    });

    return toAdminEntryDto(result.entry, result.ct, result.defaultLocale);
  } catch (err) {
    if (isUniqueViolation(err, 'entries_space_type_slug_active_uidx')) {
      throw conflict(
        'An active entry with this slug already exists for this content type',
        'SLUG_ALREADY_TAKEN',
      );
    }
    throw err;
  }
}

export async function updateEntry(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
  input: {
    slug?: string | null;
    fields: Record<string, unknown>;
    changeSummary?: string;
  },
  actorUserId: string,
): Promise<AdminEntryDTO> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  try {
    const result = await db.transaction(async (tx) => {
      // Unlocked pre-lookup of contentTypeId so we can obey strict lock order: content_types -> entries
      const preRows = await tx
        .select({ contentTypeId: entries.contentTypeId })
        .from(entries)
        .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
        .limit(1);
      if (!preRows[0]) {
        throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
      }

      const ctRows = await tx
        .select()
        .from(contentTypes)
        .where(
          and(
            eq(contentTypes.id, preRows[0].contentTypeId),
            eq(contentTypes.spaceId, space.id),
          ),
        )
        .for('update')
        .limit(1);
      const ct = ctRows[0];
      if (!ct) {
        throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
      }

      const entryRows = await tx
        .select()
        .from(entries)
        .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
        .for('update')
        .limit(1);
      const existing = entryRows[0];
      if (!existing) {
        throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
      }

      if (existing.status === 'archived') {
        throw conflict(
          'Archived entries cannot be edited directly. Unpublish or rollback first.',
          'CONFLICT',
        );
      }

      const slugField = (ct.fields ?? []).find((f) => f.type === 'slug');
      const merged = mergeEntryFields(
        ct,
        existing.fields ?? {},
        input.fields,
      );
      if (
        slugField &&
        !slugField.localized &&
        typeof input.slug === 'string' &&
        input.slug.length > 0 &&
        (input.fields[slugField.id] === undefined ||
          input.fields[slugField.id] === null ||
          input.fields[slugField.id] === '')
      ) {
        merged[slugField.id] = input.slug;
      }

      const validated = await validateEntryFields(tx, space, ct, merged, {
        mode: 'update',
        currentEntryId: existing.id,
      });

      const resolvedSlug = slugField
        ? validated.slug
        : input.slug !== undefined
          ? input.slug
          : existing.slug;

      const nextVersion = existing.version + 1;
      const draftSearchText = extractEntrySearchText(ct, validated.fields);
      const now = new Date();

      const updatedRows = await tx
        .update(entries)
        .set({
          fields: validated.fields,
          slug: resolvedSlug,
          draftSearchText,
          version: nextVersion,
          updatedBy: actorUserId,
          updatedAt: now,
        })
        .where(eq(entries.id, existing.id))
        .returning();

      const saved = updatedRows[0]!;

      await tx.insert(entryRevisions).values({
        spaceId: space.id,
        entryId: saved.id,
        version: nextVersion,
        status: saved.status,
        fields: validated.fields,
        changeSummary: input.changeSummary ?? 'Updated draft fields',
        createdBy: actorUserId,
      });

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId,
        action: 'entry.updated',
        targetType: 'entry',
        targetId: saved.id,
        metadata: {
          contentType: ct.apiId,
          version: nextVersion,
          status: saved.status,
        },
      });

      return { entry: saved, ct };
    });

    return toAdminEntryDto(result.entry, result.ct, space.defaultLocale);
  } catch (err) {
    if (isUniqueViolation(err, 'entries_space_type_slug_active_uidx')) {
      throw conflict(
        'An active entry with this slug already exists for this content type',
        'SLUG_ALREADY_TAKEN',
      );
    }
    throw err;
  }
}

export async function publishEntry(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
  actorUserId: string,
  changeSummary?: string,
  events?: ContentEventEmitter,
): Promise<AdminEntryDTO> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  let result: { entry: EntryRow; ct: ContentTypeRow };
  try {
    result = await db.transaction(async (tx) => {
      const preRows = await tx
        .select({ contentTypeId: entries.contentTypeId })
        .from(entries)
        .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
        .limit(1);
      if (!preRows[0]) {
        throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
      }

      const ctRows = await tx
        .select()
        .from(contentTypes)
        .where(
          and(
            eq(contentTypes.id, preRows[0].contentTypeId),
            eq(contentTypes.spaceId, space.id),
          ),
        )
        .for('update')
        .limit(1);
      const ct = ctRows[0];
      if (!ct) {
        throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
      }

      const entryRows = await tx
        .select()
        .from(entries)
        .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
        .for('update')
        .limit(1);
      const existing = entryRows[0];
      if (!existing) {
        throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
      }

      if (existing.status === 'archived' && ct.isSingleton) {
        const otherActive = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(entries)
          .where(
            and(
              eq(entries.spaceId, space.id),
              eq(entries.contentTypeId, ct.id),
              ne(entries.status, 'archived'),
              ne(entries.id, existing.id),
            ),
          );
        if ((otherActive[0]?.count ?? 0) >= 1) {
          throw conflict(
            `A singleton entry already exists for content type "${ct.apiId}"`,
            'SINGLETON_ALREADY_EXISTS',
          );
        }
      }

      const validated = await validateEntryForPublishTx(
        tx,
        space,
        ct,
        existing,
      );

      const now = new Date();
      const nextVersion = existing.version + 1;
      const searchText = extractEntrySearchText(ct, validated.fields);

      const updatedRows = await tx
        .update(entries)
        .set({
          status: 'published',
          fields: validated.fields,
          publishedFields: validated.fields,
          slug: validated.slug,
          publishedSlug: validated.slug,
          version: nextVersion,
          publishedVersion: nextVersion,
          firstPublishedAt: existing.firstPublishedAt ?? now,
          publishedAt: now,
          scheduledPublishAt: null,
          draftSearchText: searchText,
          publishedSearchText: searchText,
          updatedBy: actorUserId,
          updatedAt: now,
        })
        .where(eq(entries.id, existing.id))
        .returning();

      const saved = updatedRows[0]!;

      await tx.insert(entryRevisions).values({
        spaceId: space.id,
        entryId: saved.id,
        version: nextVersion,
        status: 'published',
        fields: validated.fields,
        changeSummary: changeSummary ?? 'Published entry',
        createdBy: actorUserId,
      });

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId,
        action: 'entry.published',
        targetType: 'entry',
        targetId: saved.id,
        metadata: {
          contentType: ct.apiId,
          slug: saved.slug,
          version: nextVersion,
        },
      });

      return { entry: saved, ct };
    });
  } catch (err) {
    if (
      isUniqueViolation(err, 'entries_space_type_slug_active_uidx') ||
      isUniqueViolation(err, 'entries_space_type_published_slug_uidx')
    ) {
      throw conflict(
        'An active or published entry with this slug already exists for this content type',
        'SLUG_ALREADY_TAKEN',
      );
    }
    throw err;
  }

  events?.emit(space, 'entry.published', {
    entryId: result.entry.id,
    contentType: result.ct.apiId,
    slug: result.entry.slug,
    version: result.entry.version,
    publishedAt: result.entry.publishedAt?.toISOString() ?? null,
  });

  return toAdminEntryDto(result.entry, result.ct, space.defaultLocale);
}

export async function unpublishEntry(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
  actorUserId: string,
  events?: ContentEventEmitter,
): Promise<AdminEntryDTO> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  let result: { entry: EntryRow; ct: ContentTypeRow; wasPublished: boolean };
  try {
    result = await db.transaction(async (tx) => {
      const preRows = await tx
        .select({ contentTypeId: entries.contentTypeId })
        .from(entries)
        .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
        .limit(1);
      if (!preRows[0]) {
        throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
      }

      const ctRows = await tx
        .select()
        .from(contentTypes)
        .where(
          and(
            eq(contentTypes.id, preRows[0].contentTypeId),
            eq(contentTypes.spaceId, space.id),
          ),
        )
        .for('update')
        .limit(1);
      const ct = ctRows[0];
      if (!ct) {
        throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
      }

      const entryRows = await tx
        .select()
        .from(entries)
        .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
        .for('update')
        .limit(1);
      const existing = entryRows[0];
      if (!existing) {
        throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
      }

      if (existing.status === 'draft' && existing.publishedFields === null) {
        return { entry: existing, ct, wasPublished: false };
      }

      if (existing.status === 'archived' && ct.isSingleton) {
        const otherActive = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(entries)
          .where(
            and(
              eq(entries.spaceId, space.id),
              eq(entries.contentTypeId, ct.id),
              ne(entries.status, 'archived'),
              ne(entries.id, existing.id),
            ),
          );
        if ((otherActive[0]?.count ?? 0) >= 1) {
          throw conflict(
            `A singleton entry already exists for content type "${ct.apiId}"`,
            'SINGLETON_ALREADY_EXISTS',
          );
        }
      }

      const wasPublished = existing.status === 'published';
      const nextVersion = existing.version + 1;
      const now = new Date();

      const updatedRows = await tx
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
          updatedBy: actorUserId,
          updatedAt: now,
        })
        .where(eq(entries.id, existing.id))
        .returning();

      const saved = updatedRows[0]!;

      await tx.insert(entryRevisions).values({
        spaceId: space.id,
        entryId: saved.id,
        version: nextVersion,
        status: 'draft',
        fields: saved.fields,
        changeSummary: wasPublished
          ? 'Unpublished entry'
          : 'Restored archived entry to draft',
        createdBy: actorUserId,
      });

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId,
        action: 'entry.unpublished',
        targetType: 'entry',
        targetId: saved.id,
        metadata: {
          contentType: ct.apiId,
          version: nextVersion,
          previousStatus: existing.status,
        },
      });

      return { entry: saved, ct, wasPublished };
    });
  } catch (err) {
    if (isUniqueViolation(err, 'entries_space_type_slug_active_uidx')) {
      throw conflict(
        'An active entry with this slug already exists for this content type',
        'SLUG_ALREADY_TAKEN',
      );
    }
    throw err;
  }

  if (result.wasPublished) {
    events?.emit(space, 'entry.unpublished', {
      entryId: result.entry.id,
      contentType: result.ct.apiId,
      slug: result.entry.slug,
      version: result.entry.version,
    });
  }

  return toAdminEntryDto(result.entry, result.ct, space.defaultLocale);
}

export async function archiveEntry(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
  actorUserId: string,
  events?: ContentEventEmitter,
): Promise<AdminEntryDTO> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  const result = await db.transaction(async (tx) => {
    const entryRows = await tx
      .select()
      .from(entries)
      .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
      .for('update')
      .limit(1);
    const existing = entryRows[0];
    if (!existing) {
      throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
    }

    const ctRows = await tx
      .select()
      .from(contentTypes)
      .where(eq(contentTypes.id, existing.contentTypeId))
      .limit(1);
    const ct = ctRows[0]!;

    if (existing.status === 'archived') {
      return { entry: existing, ct, changed: false };
    }

    const nextVersion = existing.version + 1;
    const now = new Date();

    const updatedRows = await tx
      .update(entries)
      .set({
        status: 'archived',
        publishedFields: null,
        publishedSlug: null,
        publishedVersion: null,
        publishedAt: null,
        publishedSearchText: '',
        scheduledPublishAt: null,
        scheduledUnpublishAt: null,
        version: nextVersion,
        updatedBy: actorUserId,
        updatedAt: now,
      })
      .where(eq(entries.id, existing.id))
      .returning();

    const saved = updatedRows[0]!;

    await tx.insert(entryRevisions).values({
      spaceId: space.id,
      entryId: saved.id,
      version: nextVersion,
      status: 'archived',
      fields: saved.fields,
      changeSummary: 'Archived entry',
      createdBy: actorUserId,
    });

    await tx.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId,
      action: 'entry.archived',
      targetType: 'entry',
      targetId: saved.id,
      metadata: {
        contentType: ct.apiId,
        version: nextVersion,
      },
    });

    return { entry: saved, ct, changed: true };
  });

  if (result.changed) {
    events?.emit(space, 'entry.archived', {
      entryId: result.entry.id,
      contentType: result.ct.apiId,
      slug: result.entry.slug,
      version: result.entry.version,
    });
  }

  return toAdminEntryDto(result.entry, result.ct, space.defaultLocale);
}

export async function scheduleEntry(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
  input: {
    scheduledPublishAt?: string | null;
    scheduledUnpublishAt?: string | null;
  },
  actorUserId: string,
): Promise<AdminEntryDTO> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  const result = await db.transaction(async (tx) => {
    const entryRows = await tx
      .select()
      .from(entries)
      .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
      .for('update')
      .limit(1);
    const existing = entryRows[0];
    if (!existing) {
      throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
    }

    if (existing.status === 'archived') {
      throw conflict(
        'Archived entries cannot be scheduled. Restore to draft first.',
        'CONFLICT',
      );
    }

    const nextPublishAt =
      input.scheduledPublishAt === undefined
        ? existing.scheduledPublishAt
        : input.scheduledPublishAt === null
          ? null
          : new Date(input.scheduledPublishAt);

    const nextUnpublishAt =
      input.scheduledUnpublishAt === undefined
        ? existing.scheduledUnpublishAt
        : input.scheduledUnpublishAt === null
          ? null
          : new Date(input.scheduledUnpublishAt);

    if (
      nextPublishAt !== null &&
      nextUnpublishAt !== null &&
      nextUnpublishAt.getTime() <= nextPublishAt.getTime()
    ) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'scheduledUnpublishAt must be after scheduledPublishAt',
      );
    }

    const updatedRows = await tx
      .update(entries)
      .set({
        scheduledPublishAt: nextPublishAt,
        scheduledUnpublishAt: nextUnpublishAt,
        updatedBy: actorUserId,
        updatedAt: new Date(),
      })
      .where(eq(entries.id, existing.id))
      .returning();

    const saved = updatedRows[0]!;

    const ctRows = await tx
      .select()
      .from(contentTypes)
      .where(eq(contentTypes.id, saved.contentTypeId))
      .limit(1);
    const ct = ctRows[0]!;

    await tx.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId,
      action: 'entry.scheduled',
      targetType: 'entry',
      targetId: saved.id,
      metadata: {
        contentType: ct.apiId,
        scheduledPublishAt: nextPublishAt ? nextPublishAt.toISOString() : null,
        scheduledUnpublishAt: nextUnpublishAt
          ? nextUnpublishAt.toISOString()
          : null,
      },
    });

    return { entry: saved, ct };
  });

  return toAdminEntryDto(result.entry, result.ct, space.defaultLocale);
}

export async function listEntryRevisions(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
): Promise<EntryRevisionDTO[]> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  const existing = await db
    .select({ id: entries.id })
    .from(entries)
    .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
    .limit(1);
  if (!existing[0]) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  const rows = await db
    .select()
    .from(entryRevisions)
    .where(
      and(
        eq(entryRevisions.entryId, entryId),
        eq(entryRevisions.spaceId, space.id),
      ),
    )
    .orderBy(desc(entryRevisions.version));

  return rows.map(toEntryRevisionDto);
}

export async function rollbackEntryRevision(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
  targetVersion: number,
  options: { publish?: boolean },
  actorUserId: string,
  events?: ContentEventEmitter,
): Promise<AdminEntryDTO> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  let result: { entry: EntryRow; ct: ContentTypeRow; didPublish: boolean };
  try {
    result = await db.transaction(async (tx) => {
      const preRows = await tx
        .select({ contentTypeId: entries.contentTypeId })
        .from(entries)
        .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
        .limit(1);
      if (!preRows[0]) {
        throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
      }

      const ctRows = await tx
        .select()
        .from(contentTypes)
        .where(
          and(
            eq(contentTypes.id, preRows[0].contentTypeId),
            eq(contentTypes.spaceId, space.id),
          ),
        )
        .for('update')
        .limit(1);
      const ct = ctRows[0];
      if (!ct) {
        throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
      }

      const entryRows = await tx
        .select()
        .from(entries)
        .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
        .for('update')
        .limit(1);
      const existing = entryRows[0];
      if (!existing) {
        throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
      }

      const revRows = await tx
        .select()
        .from(entryRevisions)
        .where(
          and(
            eq(entryRevisions.entryId, existing.id),
            eq(entryRevisions.spaceId, space.id),
            eq(entryRevisions.version, targetVersion),
          ),
        )
        .limit(1);
      const revision = revRows[0];
      if (!revision) {
        throw notFound(
          `Revision version ${targetVersion} not found`,
          'REVISION_NOT_FOUND',
        );
      }

      if (existing.status === 'archived' && ct.isSingleton) {
        const otherActive = await tx
          .select({ count: sql<number>`count(*)::int` })
          .from(entries)
          .where(
            and(
              eq(entries.spaceId, space.id),
              eq(entries.contentTypeId, ct.id),
              ne(entries.status, 'archived'),
              ne(entries.id, existing.id),
            ),
          );
        if ((otherActive[0]?.count ?? 0) >= 1) {
          throw conflict(
            `A singleton entry already exists for content type "${ct.apiId}"`,
            'SINGLETON_ALREADY_EXISTS',
          );
        }
      }

      const validated = await validateEntryFields(
        tx,
        space,
        ct,
        revision.fields ?? {},
        {
          mode: options.publish ? 'publish' : 'update',
          currentEntryId: existing.id,
          pruneUnknownFields: true,
        },
      );

      const shouldPublish = Boolean(options.publish);
      if (shouldPublish) {
        await checkEntryWcagAltText(tx, space, ct, validated.fields);
      }

      const now = new Date();
      const nextVersion = existing.version + 1;
      const searchText = extractEntrySearchText(ct, validated.fields);
      const nextStatus: EntryStatus = shouldPublish
        ? 'published'
        : existing.status === 'archived'
          ? 'draft'
          : (existing.status as EntryStatus);

      const hasSlugField = (ct.fields ?? []).some((f) => f.type === 'slug');
      const updateValues: Partial<typeof entries.$inferInsert> = {
        fields: validated.fields,
        slug: hasSlugField ? validated.slug : existing.slug,
        status: nextStatus,
        version: nextVersion,
        draftSearchText: searchText,
        updatedBy: actorUserId,
        updatedAt: now,
      };

      if (shouldPublish) {
        updateValues.publishedFields = validated.fields;
        updateValues.publishedSlug = hasSlugField ? validated.slug : existing.slug;
        updateValues.publishedVersion = nextVersion;
        updateValues.firstPublishedAt = existing.firstPublishedAt ?? now;
        updateValues.publishedAt = now;
        updateValues.scheduledPublishAt = null;
        updateValues.publishedSearchText = searchText;
      }

      const updatedRows = await tx
        .update(entries)
        .set(updateValues)
        .where(eq(entries.id, existing.id))
        .returning();

      const saved = updatedRows[0]!;

      await tx.insert(entryRevisions).values({
        spaceId: space.id,
        entryId: saved.id,
        version: nextVersion,
        status: saved.status,
        fields: validated.fields,
        changeSummary: `Rolled back to version ${targetVersion}`,
        createdBy: actorUserId,
      });

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId,
        action: 'entry.rolled_back',
        targetType: 'entry',
        targetId: saved.id,
        metadata: {
          contentType: ct.apiId,
          targetVersion,
          newVersion: nextVersion,
          published: shouldPublish,
        },
      });

      return { entry: saved, ct, didPublish: shouldPublish };
    });
  } catch (err) {
    if (
      isUniqueViolation(err, 'entries_space_type_slug_active_uidx') ||
      isUniqueViolation(err, 'entries_space_type_published_slug_uidx')
    ) {
      throw conflict(
        'An active or published entry with this slug already exists for this content type',
        'SLUG_ALREADY_TAKEN',
      );
    }
    throw err;
  }

  if (result.didPublish) {
    events?.emit(space, 'entry.published', {
      entryId: result.entry.id,
      contentType: result.ct.apiId,
      slug: result.entry.slug,
      version: result.entry.version,
      publishedAt: result.entry.publishedAt?.toISOString() ?? null,
      rolledBackFrom: targetVersion,
    });
  }

  return toAdminEntryDto(result.entry, result.ct, space.defaultLocale);
}

export async function deleteEntry(
  db: CairnDb,
  space: SpaceRow,
  entryId: string,
  actorUserId: string,
  events?: ContentEventEmitter,
): Promise<{ deleted: true; id: string }> {
  if (!UUID_REGEX.test(entryId)) {
    throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
  }

  const deleted = await db.transaction(async (tx) => {
    const existingRows = await tx
      .select({
        entry: entries,
        contentTypeApiId: contentTypes.apiId,
      })
      .from(entries)
      .innerJoin(contentTypes, eq(entries.contentTypeId, contentTypes.id))
      .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)))
      .limit(1);

    const row = existingRows[0];
    if (!row) {
      throw notFound('Entry not found', 'ENTRY_NOT_FOUND');
    }

    await tx
      .delete(entries)
      .where(and(eq(entries.id, entryId), eq(entries.spaceId, space.id)));

    await tx.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId,
      action: 'entry.deleted',
      targetType: 'entry',
      targetId: entryId,
      metadata: {
        contentType: row.contentTypeApiId,
        slug: row.entry.slug,
      },
    });

    return {
      id: entryId,
      contentTypeApiId: row.contentTypeApiId,
      slug: row.entry.slug,
    };
  });

  events?.emit(space, 'entry.deleted', {
    entryId: deleted.id,
    contentType: deleted.contentTypeApiId,
    slug: deleted.slug,
  });

  return { deleted: true, id: deleted.id };
}

export async function getAccessibilityAudit(
  db: CairnDb,
  space: SpaceRow,
): Promise<AccessibilityAuditDTO> {
  const imageAssets = await db
    .select()
    .from(assets)
    .where(
      and(eq(assets.spaceId, space.id), sql`${assets.mimeType} LIKE 'image/%'`),
    )
    .orderBy(desc(assets.createdAt));

  let decorativeCount = 0;
  const missingAltRows: AssetRow[] = [];
  const missingById = new Map<string, AssetRow>();

  for (const asset of imageAssets) {
    if (asset.isDecorative) {
      decorativeCount += 1;
    } else if (isAssetMissingAltText(asset, space.defaultLocale)) {
      missingAltRows.push(asset);
      missingById.set(asset.id, asset);
    }
  }

  const missingAltAssets: AssetDTO[] = missingAltRows.map((a) =>
    toAssetDto(a, space),
  );
  const affectedEntries: AccessibilityAffectedEntryDTO[] = [];

  if (missingById.size > 0) {
    const allTypes = await db
      .select()
      .from(contentTypes)
      .where(eq(contentTypes.spaceId, space.id));

    const mediaTypes = allTypes.filter((ct) =>
      (ct.fields ?? []).some((f) => f.type === 'media'),
    );

    if (mediaTypes.length > 0) {
      const ctById = new Map<string, ContentTypeRow>(
        mediaTypes.map((ct) => [ct.id, ct]),
      );
      const activeEntries = await db
        .select()
        .from(entries)
        .where(
          and(
            eq(entries.spaceId, space.id),
            inArray(
              entries.contentTypeId,
              mediaTypes.map((ct) => ct.id),
            ),
            ne(entries.status, 'archived'),
          ),
        )
        .orderBy(desc(entries.updatedAt));

      for (const entry of activeEntries) {
        const ct = ctById.get(entry.contentTypeId);
        if (!ct) continue;
        const entryMissing: AccessibilityAffectedEntryDTO['missingAssets'] = [];
        const seenPair = new Set<string>();

        for (const field of ct.fields ?? []) {
          if (field.type !== 'media') continue;
          const links = extractMediaLinksFromField(
            field,
            entry.fields?.[field.id],
          );
          for (const link of links) {
            const missingAsset = missingById.get(link.assetId);
            if (!missingAsset) continue;
            const pairKey = `${field.id}:${missingAsset.id}`;
            if (seenPair.has(pairKey)) continue;
            seenPair.add(pairKey);
            entryMissing.push({
              assetId: missingAsset.id,
              fieldId: field.id,
              filename: missingAsset.filename,
              requireAltText: field.validations?.requireAltText !== false,
            });
          }
        }

        if (entryMissing.length > 0) {
          affectedEntries.push({
            entryId: entry.id,
            contentTypeId: ct.id,
            contentTypeApiId: ct.apiId,
            contentTypeName: ct.name,
            displayValue: getEntryDisplayValue(
              ct,
              entry.fields ?? {},
              space.defaultLocale,
              entry.id,
            ),
            slug: entry.slug,
            status: entry.status as EntryStatus,
            missingAssets: entryMissing,
          });
        }
      }
    }
  }

  const totalImages = imageAssets.length;
  const compliantImages = totalImages - missingAltAssets.length;
  const compliancePercent =
    totalImages === 0 ? 100 : Math.round((compliantImages / totalImages) * 100);

  return {
    summary: {
      totalImageAssets: totalImages,
      decorativeImageAssets: decorativeCount,
      missingAltAssetsCount: missingAltAssets.length,
      affectedEntriesCount: affectedEntries.length,
      compliancePercent,
    },
    missingAltAssets,
    affectedEntries,
  };
}
