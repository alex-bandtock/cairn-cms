import { and, asc, eq, ne, sql } from 'drizzle-orm';
import {
  contentTypeApiIdSchema,
  contentTypeInputSchema,
  type ContentTypeInput,
  type ContentTypeUpdate,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import {
  auditLogs,
  contentTypes,
  entries,
  type SpaceRow,
} from '../db/schema.js';
import { UUID_REGEX } from '../auth/rbac.js';
import { AppError, conflict, notFound } from '../errors.js';
import {
  isUniqueViolation,
  type ContentEventEmitter,
  type ContentTypeDTO,
  type ContentTypeRow,
  type DbOrTx,
} from './types.js';

export function toContentTypeDto(
  row: ContentTypeRow,
  entryCount?: number,
): ContentTypeDTO {
  return {
    id: row.id,
    spaceId: row.spaceId,
    apiId: row.apiId,
    name: row.name,
    description: row.description,
    icon: row.icon,
    isSingleton: row.isSingleton,
    displayField: row.displayField,
    blueprintId: row.blueprintId,
    fields: row.fields ?? [],
    ...(entryCount !== undefined ? { entryCount } : {}),
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function buildContentTypeLookupCondition(
  spaceId: string,
  idOrApiId: string,
) {
  if (idOrApiId.includes('\u0000')) {
    return null;
  }
  if (UUID_REGEX.test(idOrApiId)) {
    return and(
      eq(contentTypes.spaceId, spaceId),
      eq(contentTypes.id, idOrApiId),
    );
  }
  if (contentTypeApiIdSchema.safeParse(idOrApiId).success) {
    return and(
      eq(contentTypes.spaceId, spaceId),
      eq(contentTypes.apiId, idOrApiId),
    );
  }
  return null;
}

export async function findContentTypeByIdOrApiId(
  tx: DbOrTx,
  spaceId: string,
  idOrApiId: string,
): Promise<ContentTypeRow | null> {
  const condition = buildContentTypeLookupCondition(spaceId, idOrApiId);
  if (!condition) {
    return null;
  }

  const rows = await tx.select().from(contentTypes).where(condition).limit(1);
  return rows[0] ?? null;
}

export async function listContentTypes(
  db: CairnDb,
  space: SpaceRow,
): Promise<ContentTypeDTO[]> {
  const [rows, countRows] = await Promise.all([
    db
      .select()
      .from(contentTypes)
      .where(eq(contentTypes.spaceId, space.id))
      .orderBy(asc(contentTypes.createdAt), asc(contentTypes.apiId)),
    db
      .select({
        contentTypeId: entries.contentTypeId,
        count: sql<number>`count(*)::int`,
      })
      .from(entries)
      .where(eq(entries.spaceId, space.id))
      .groupBy(entries.contentTypeId),
  ]);

  const countsByCt = new Map<string, number>(
    countRows.map((r) => [r.contentTypeId, r.count]),
  );

  return rows.map((row) => toContentTypeDto(row, countsByCt.get(row.id) ?? 0));
}

export async function getContentType(
  db: CairnDb,
  space: SpaceRow,
  idOrApiId: string,
): Promise<ContentTypeDTO> {
  const row = await findContentTypeByIdOrApiId(db, space.id, idOrApiId);
  if (!row) {
    throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
  }

  const countRows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(entries)
    .where(
      and(eq(entries.spaceId, space.id), eq(entries.contentTypeId, row.id)),
    );

  return toContentTypeDto(row, countRows[0]?.count ?? 0);
}

export async function createContentType(
  db: CairnDb,
  space: SpaceRow,
  input: ContentTypeInput,
  actorUserId: string,
  events?: ContentEventEmitter,
): Promise<ContentTypeDTO> {
  const parsed = contentTypeInputSchema.parse(input);

  let created: ContentTypeRow;
  try {
    created = await db.transaction(async (tx) => {
      const inserted = await tx
        .insert(contentTypes)
        .values({
          spaceId: space.id,
          apiId: parsed.apiId,
          name: parsed.name,
          description: parsed.description ?? null,
          icon: parsed.icon ?? null,
          isSingleton: parsed.isSingleton,
          displayField: parsed.displayField ?? null,
          fields: parsed.fields,
        })
        .returning();

      const row = inserted[0]!;

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId,
        action: 'content_type.created',
        targetType: 'content_type',
        targetId: row.id,
        metadata: {
          apiId: row.apiId,
          name: row.name,
          isSingleton: row.isSingleton,
          fieldCount: row.fields.length,
        },
      });

      return row;
    });
  } catch (err) {
    if (isUniqueViolation(err, 'content_types_space_api_id_uidx')) {
      throw conflict(
        `Content type with apiId "${parsed.apiId}" already exists in this space`,
        'CONTENT_TYPE_ALREADY_EXISTS',
      );
    }
    throw err;
  }

  events?.emit(space, 'content_type.updated', {
    action: 'created',
    contentTypeId: created.id,
    apiId: created.apiId,
  });

  return toContentTypeDto(created, 0);
}

export async function updateContentType(
  db: CairnDb,
  space: SpaceRow,
  idOrApiId: string,
  patch: ContentTypeUpdate,
  actorUserId: string,
  events?: ContentEventEmitter,
): Promise<ContentTypeDTO> {
  const cond = buildContentTypeLookupCondition(space.id, idOrApiId);
  if (!cond) {
    throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
  }

  const updated = await db.transaction(async (tx) => {
    const lockedRows = await tx
      .select()
      .from(contentTypes)
      .where(cond)
      .for('update')
      .limit(1);

    const existing = lockedRows[0];
    if (!existing) {
      throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
    }

    if (patch.apiId !== undefined && patch.apiId !== existing.apiId) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'Content type apiId cannot be changed after creation',
      );
    }

    const mergedCandidate = {
      apiId: existing.apiId,
      name: patch.name !== undefined ? patch.name : existing.name,
      description:
        patch.description !== undefined
          ? (patch.description ?? undefined)
          : (existing.description ?? undefined),
      icon:
        patch.icon !== undefined
          ? (patch.icon ?? undefined)
          : (existing.icon ?? undefined),
      isSingleton:
        patch.isSingleton !== undefined
          ? patch.isSingleton
          : existing.isSingleton,
      displayField:
        patch.displayField !== undefined
          ? (patch.displayField ?? undefined)
          : (existing.displayField ?? undefined),
      fields: patch.fields !== undefined ? patch.fields : existing.fields,
    };

    const validated = contentTypeInputSchema.parse(mergedCandidate);

    if (!existing.isSingleton && validated.isSingleton) {
      const activeCountRows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(entries)
        .where(
          and(
            eq(entries.spaceId, space.id),
            eq(entries.contentTypeId, existing.id),
            ne(entries.status, 'archived'),
          ),
        );
      const activeCount = activeCountRows[0]?.count ?? 0;
      if (activeCount > 1) {
        throw conflict(
          'Cannot enable singleton mode while multiple active entries exist',
          'CONFLICT',
          { activeEntriesCount: activeCount },
        );
      }
    }

    const savedRows = await tx
      .update(contentTypes)
      .set({
        name: validated.name,
        description:
          patch.description === null
            ? null
            : (validated.description ?? null),
        icon: patch.icon === null ? null : (validated.icon ?? null),
        isSingleton: validated.isSingleton,
        displayField:
          patch.displayField === null
            ? null
            : (validated.displayField ?? null),
        fields: validated.fields,
        updatedAt: new Date(),
      })
      .where(eq(contentTypes.id, existing.id))
      .returning();

    const saved = savedRows[0]!;

    await tx.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId,
      action: 'content_type.updated',
      targetType: 'content_type',
      targetId: saved.id,
      metadata: {
        apiId: saved.apiId,
        name: saved.name,
        isSingleton: saved.isSingleton,
        fieldCount: saved.fields.length,
      },
    });

    const countRows = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(entries)
      .where(
        and(eq(entries.spaceId, space.id), eq(entries.contentTypeId, saved.id)),
      );

    return { row: saved, entryCount: countRows[0]?.count ?? 0 };
  });

  events?.emit(space, 'content_type.updated', {
    action: 'updated',
    contentTypeId: updated.row.id,
    apiId: updated.row.apiId,
  });

  return toContentTypeDto(updated.row, updated.entryCount);
}

export async function deleteContentType(
  db: CairnDb,
  space: SpaceRow,
  idOrApiId: string,
  force: boolean,
  actorUserId: string,
  events?: ContentEventEmitter,
): Promise<{ deleted: true; id: string; apiId: string }> {
  const cond = buildContentTypeLookupCondition(space.id, idOrApiId);
  if (!cond) {
    throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
  }

  const deleted = await db.transaction(async (tx) => {
    const lockedRows = await tx
      .select()
      .from(contentTypes)
      .where(cond)
      .for('update')
      .limit(1);

    const existing = lockedRows[0];
    if (!existing) {
      throw notFound('Content type not found', 'CONTENT_TYPE_NOT_FOUND');
    }

    const countRows = await tx
      .select({ count: sql<number>`count(*)::int` })
      .from(entries)
      .where(
        and(
          eq(entries.spaceId, space.id),
          eq(entries.contentTypeId, existing.id),
        ),
      );
    const entryCount = countRows[0]?.count ?? 0;

    if (entryCount > 0 && !force) {
      throw conflict(
        `Cannot delete content type "${existing.apiId}" because it has ${entryCount} entries. Pass ?force=true to delete it and all its entries.`,
        'CONTENT_TYPE_HAS_ENTRIES',
        { entryCount },
      );
    }

    await tx.delete(contentTypes).where(eq(contentTypes.id, existing.id));

    await tx.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId,
      action: 'content_type.deleted',
      targetType: 'content_type',
      targetId: existing.id,
      metadata: {
        apiId: existing.apiId,
        forced: force,
        deletedEntriesCount: entryCount,
      },
    });

    return { id: existing.id, apiId: existing.apiId };
  });

  events?.emit(space, 'content_type.updated', {
    action: 'deleted',
    contentTypeId: deleted.id,
    apiId: deleted.apiId,
  });

  return { deleted: true, ...deleted };
}
