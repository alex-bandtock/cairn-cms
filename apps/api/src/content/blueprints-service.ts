import { and, eq } from 'drizzle-orm';
import {
  BLUEPRINT_INSTALL_ORDER,
  BLUEPRINT_MAP,
  getBlueprint,
  resolveBlueprintDependencies,
  type BlueprintId,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import { auditLogs, contentTypes, type SpaceRow } from '../db/schema.js';
import { notFound } from '../errors.js';
import { toContentTypeDto } from './content-types-service.js';
import type {
  BlueprintStatusDTO,
  ContentEventEmitter,
  ContentTypeDTO,
  ContentTypeRow,
} from './types.js';

export async function listBlueprints(
  db: CairnDb,
  space: SpaceRow,
): Promise<BlueprintStatusDTO[]> {
  const existing = await db
    .select({
      id: contentTypes.id,
      apiId: contentTypes.apiId,
      blueprintId: contentTypes.blueprintId,
    })
    .from(contentTypes)
    .where(eq(contentTypes.spaceId, space.id));

  const byApiId = new Map<string, string>();
  const byBlueprintId = new Map<string, string>();
  for (const row of existing) {
    byApiId.set(row.apiId, row.id);
    if (row.blueprintId) {
      byBlueprintId.set(row.blueprintId, row.id);
    }
  }

  return BLUEPRINT_INSTALL_ORDER.map((id) => {
    const bp = BLUEPRINT_MAP[id];
    const installedId =
      byBlueprintId.get(bp.id) ?? byApiId.get(bp.apiId) ?? null;
    return {
      id: bp.id,
      apiId: bp.apiId,
      name: bp.name,
      description: bp.description,
      icon: bp.icon,
      isSingleton: bp.isSingleton,
      displayField: bp.displayField,
      dependsOn: bp.dependsOn,
      fieldCount: bp.fields.length,
      fields: bp.fields,
      installed: installedId !== null,
      installedContentTypeId: installedId,
    };
  });
}

export interface InstallBlueprintsResult {
  installed: ContentTypeDTO[];
  skipped: BlueprintId[];
  contentTypes: ContentTypeDTO[];
}

export async function installBlueprints(
  db: CairnDb,
  space: SpaceRow,
  blueprintIds: readonly BlueprintId[],
  actorUserId: string | null,
  events?: ContentEventEmitter,
): Promise<InstallBlueprintsResult> {
  const ordered = resolveBlueprintDependencies(blueprintIds);

  const txResult = await db.transaction(async (tx) => {
    const installedRows: ContentTypeRow[] = [];
    const skippedIds: BlueprintId[] = [];
    const allRows: ContentTypeRow[] = [];

    for (const bp of ordered) {
      const inserted = await tx
        .insert(contentTypes)
        .values({
          spaceId: space.id,
          apiId: bp.apiId,
          name: bp.name,
          description: bp.description,
          icon: bp.icon,
          isSingleton: bp.isSingleton,
          displayField: bp.displayField,
          blueprintId: bp.id,
          fields: [...bp.fields],
        })
        .onConflictDoNothing({
          target: [contentTypes.spaceId, contentTypes.apiId],
        })
        .returning();

      if (inserted[0]) {
        installedRows.push(inserted[0]);
        allRows.push(inserted[0]);
      } else {
        skippedIds.push(bp.id);
        const existingRows = await tx
          .select()
          .from(contentTypes)
          .where(
            and(
              eq(contentTypes.spaceId, space.id),
              eq(contentTypes.apiId, bp.apiId),
            ),
          )
          .limit(1);
        if (existingRows[0]) {
          allRows.push(existingRows[0]);
        }
      }
    }

    if (installedRows.length > 0) {
      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId,
        action: 'blueprint.installed',
        targetType: 'space',
        targetId: space.id,
        metadata: {
          installed: installedRows.map((c) => c.apiId),
          skipped: skippedIds,
        },
      });
    }

    return {
      installedRows,
      skippedIds,
      allRows,
    };
  });

  for (const ct of txResult.installedRows) {
    events?.emit(space, 'content_type.updated', {
      action: 'blueprint_installed',
      contentTypeId: ct.id,
      apiId: ct.apiId,
      blueprintId: ct.blueprintId,
    });
  }

  return {
    installed: txResult.installedRows.map((r) => toContentTypeDto(r)),
    skipped: txResult.skippedIds,
    contentTypes: txResult.allRows.map((r) => toContentTypeDto(r)),
  };
}

export async function installSingleBlueprint(
  db: CairnDb,
  space: SpaceRow,
  blueprintId: string,
  actorUserId: string,
  events?: ContentEventEmitter,
): Promise<InstallBlueprintsResult> {
  const bp = getBlueprint(blueprintId);
  if (!bp) {
    throw notFound(`Blueprint "${blueprintId}" not found`, 'BLUEPRINT_NOT_FOUND');
  }
  return installBlueprints(db, space, [bp.id], actorUserId, events);
}
