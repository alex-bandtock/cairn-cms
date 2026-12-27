import crypto from 'node:crypto';
import sharp from 'sharp';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import type { CairnDb } from '../db/index.js';
import {
  assets,
  auditLogs,
  spaces,
  type AssetRow,
  type SpaceRow,
} from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { StorageAdapter } from './storage/types.js';
import {
  detectAndValidateMime,
  isRasterImageMime,
  sanitizeFilename,
} from './mime.js';
import { adjustStorageUsedBytes } from '../tenancy/quotas.js';
import { AppError } from '../errors.js';
import { clampSafeLimit, clampSafeSkip } from '../utils/request-validation.js';
import {
  ECMA_WHITESPACE_CHARS,
  isAssetMissingAltText,
  missingAltTextCondition,
} from './wcag.js';

export { ECMA_WHITESPACE_CHARS, isAssetMissingAltText, missingAltTextCondition };

export interface AssetDTO {
  id: string;
  spaceId: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  altText: Record<string, string>;
  isDecorative: boolean;
  missingAltText: boolean;
  title: string | null;
  description: string | null;
  focalPoint: { x: number; y: number } | null;
  url: string;
  uploadedBy: string | null;
  createdAt: string;
  updatedAt: string;
}


export function toAssetDto(asset: AssetRow, space: SpaceRow): AssetDTO {
  return {
    id: asset.id,
    spaceId: asset.spaceId,
    filename: asset.filename,
    mimeType: asset.mimeType,
    sizeBytes: asset.sizeBytes,
    width: asset.width,
    height: asset.height,
    altText: asset.altText ?? {},
    isDecorative: asset.isDecorative,
    missingAltText: isAssetMissingAltText(asset, space.defaultLocale),
    title: asset.title,
    description: asset.description,
    focalPoint: asset.focalPoint ?? null,
    url: `/api/media/${space.slug}/${asset.id}`,
    uploadedBy: asset.uploadedBy,
    createdAt: asset.createdAt.toISOString(),
    updatedAt: asset.updatedAt.toISOString(),
  };
}

export interface UploadAssetInput {
  space: SpaceRow;
  uploadedBy: string;
  buffer: Buffer;
  filename: string;
  declaredMime?: string | null;
  altText?: Record<string, string>;
  isDecorative?: boolean;
  title?: string | null;
  description?: string | null;
  focalPoint?: { x: number; y: number } | null;
}

export async function uploadAsset(
  deps: { db: CairnDb; env: Env; storage: StorageAdapter },
  input: UploadAssetInput,
): Promise<{ asset: AssetDTO; wcagWarning: 'MISSING_ALT_TEXT' | null }> {
  const { db, env, storage } = deps;
  const sizeBytes = input.buffer.byteLength;

  // 1. Upload size check
  if (sizeBytes > env.MAX_UPLOAD_BYTES) {
    throw new AppError(
      413,
      'FILE_TOO_LARGE',
      `File exceeds maximum upload size of ${env.MAX_UPLOAD_BYTES} bytes`,
      { sizeBytes, maxUploadBytes: env.MAX_UPLOAD_BYTES },
    );
  }

  // 2. Magic-byte MIME validation
  const mimeType = detectAndValidateMime(
    input.buffer,
    input.declaredMime,
    input.filename,
  );

  // 3. Extract dimensions for raster images via sharp (with 40 MP limit)
  let width: number | null = null;
  let height: number | null = null;
  if (isRasterImageMime(mimeType)) {
    try {
      const meta = await sharp(input.buffer, {
        limitInputPixels: 40_000_000,
      }).metadata();
      if (!meta.width || !meta.height) {
        throw new AppError(
          400,
          'INVALID_IMAGE',
          'Image file has invalid or zero dimensions',
        );
      }
      // Force pixel decoding so corrupt raster streams (e.g. corrupt PNG IDAT) fail at upload
      await sharp(input.buffer, {
        limitInputPixels: 40_000_000,
      }).stats();
      if (meta.orientation && meta.orientation >= 5 && meta.orientation <= 8) {
        width = meta.height;
        height = meta.width;
      } else {
        width = meta.width;
        height = meta.height;
      }
    } catch (err) {
      if (err instanceof AppError) throw err;
      throw new AppError(
        400,
        'INVALID_IMAGE',
        'Image file is corrupt or cannot be decoded',
      );
    }
  }

  // 4. Atomic conditional storage quota reservation
  const reserved = await db.execute<{
    storage_used_bytes: string;
    quota_max_storage_bytes: string;
  }>(
    sql`UPDATE spaces
        SET storage_used_bytes = storage_used_bytes + ${sizeBytes},
            updated_at = now()
        WHERE id = ${input.space.id}
          AND storage_used_bytes + ${sizeBytes} <= quota_max_storage_bytes
        RETURNING storage_used_bytes, quota_max_storage_bytes`,
  );

  if (reserved.rows.length === 0) {
    const freshRows = await db
      .select({
        storageUsedBytes: spaces.storageUsedBytes,
        quotaMaxStorageBytes: spaces.quotaMaxStorageBytes,
      })
      .from(spaces)
      .where(eq(spaces.id, input.space.id))
      .limit(1);
    const fresh = freshRows[0];
    throw new AppError(
      413,
      'STORAGE_QUOTA_EXCEEDED',
      'Uploading this file would exceed the space storage quota',
      {
        usedBytes: fresh?.storageUsedBytes ?? input.space.storageUsedBytes,
        quotaBytes:
          fresh?.quotaMaxStorageBytes ?? input.space.quotaMaxStorageBytes,
        fileBytes: sizeBytes,
      },
    );
  }

  const assetId = crypto.randomUUID();
  const safeFilename = sanitizeFilename(input.filename);
  const storageKey = `spaces/${input.space.id}/${assetId}-${safeFilename}`;

  // 5. Write blob to configured StorageAdapter
  try {
    await storage.put(storageKey, input.buffer, mimeType);
  } catch (err) {
    await adjustStorageUsedBytes(db, input.space.id, -sizeBytes).catch(() => {});
    throw err;
  }

  // 6. Insert DB row (compensate blob + quota on failure)
  let row: AssetRow;
  try {
    const inserted = await db
      .insert(assets)
      .values({
        id: assetId,
        spaceId: input.space.id,
        storageKey,
        storageDriver: storage.driver,
        filename: safeFilename,
        mimeType,
        sizeBytes,
        width,
        height,
        altText: input.altText ?? {},
        isDecorative: Boolean(input.isDecorative),
        title: input.title ?? null,
        description: input.description ?? null,
        focalPoint: input.focalPoint ?? null,
        uploadedBy: input.uploadedBy,
      })
      .returning();
    row = inserted[0]!;

    await db.insert(auditLogs).values({
      spaceId: input.space.id,
      actorUserId: input.uploadedBy,
      action: 'asset.uploaded',
      targetType: 'asset',
      targetId: row.id,
      metadata: { filename: safeFilename, mimeType, sizeBytes },
    });
  } catch (err) {
    await storage.delete(storageKey).catch(() => {});
    await adjustStorageUsedBytes(db, input.space.id, -sizeBytes).catch(() => {});
    throw err;
  }

  const dto = toAssetDto(row, input.space);
  return {
    asset: dto,
    wcagWarning: dto.missingAltText ? 'MISSING_ALT_TEXT' : null,
  };
}

export async function listAssets(
  db: CairnDb,
  space: SpaceRow,
  filters: {
    missingAlt?: boolean;
    mimeType?: string;
    q?: string;
    limit?: number;
    skip?: number;
  },
) {
  const limit = clampSafeLimit(filters.limit, 24);
  const skip = clampSafeSkip(filters.skip);

  const conditions = [eq(assets.spaceId, space.id)];
  const missingAltSql = missingAltTextCondition(space.defaultLocale);

  if (filters.missingAlt) {
    conditions.push(missingAltSql);
  }
  if (filters.mimeType) {
    if (filters.mimeType.endsWith('/*')) {
      const prefix = filters.mimeType.slice(0, -1);
      conditions.push(sql`${assets.mimeType} LIKE ${prefix + '%'}`);
    } else {
      conditions.push(eq(assets.mimeType, filters.mimeType));
    }
  }
  if (filters.q) {
    const pattern = `%${filters.q}%`;
    conditions.push(
      or(
        ilike(assets.filename, pattern),
        ilike(assets.title, pattern),
        ilike(assets.description, pattern),
      )!,
    );
  }

  const whereClause = and(...conditions);

  const [rows, totalRows, missingCountRows] = await Promise.all([
    db
      .select()
      .from(assets)
      .where(whereClause)
      .orderBy(desc(assets.createdAt))
      .limit(limit)
      .offset(skip),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(assets)
      .where(whereClause),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(assets)
      .where(and(eq(assets.spaceId, space.id), missingAltSql)),
  ]);

  return {
    items: rows.map((row) => toAssetDto(row, space)),
    total: totalRows[0]?.count ?? 0,
    missingAltCount: missingCountRows[0]?.count ?? 0,
    limit,
    skip,
  };
}

export async function getAssetById(
  db: CairnDb,
  space: SpaceRow,
  assetId: string,
): Promise<AssetRow | null> {
  const rows = await db
    .select()
    .from(assets)
    .where(and(eq(assets.id, assetId), eq(assets.spaceId, space.id)))
    .limit(1);
  return rows[0] ?? null;
}

export async function updateAssetMetadata(
  db: CairnDb,
  space: SpaceRow,
  assetId: string,
  actorUserId: string,
  patch: {
    altText?: Record<string, string>;
    isDecorative?: boolean;
    title?: string | null;
    description?: string | null;
    focalPoint?: { x: number; y: number } | null;
  },
): Promise<{ asset: AssetDTO; wcagWarning: 'MISSING_ALT_TEXT' | null }> {
  const existing = await getAssetById(db, space, assetId);
  if (!existing) {
    throw new AppError(404, 'ASSET_NOT_FOUND', 'Asset not found');
  }

  const nextAltText = patch.altText
    ? { ...(existing.altText ?? {}), ...patch.altText }
    : existing.altText;

  const updatedRows = await db
    .update(assets)
    .set({
      altText: nextAltText,
      ...(patch.isDecorative !== undefined
        ? { isDecorative: patch.isDecorative }
        : {}),
      ...(patch.title !== undefined ? { title: patch.title } : {}),
      ...(patch.description !== undefined
        ? { description: patch.description }
        : {}),
      ...(patch.focalPoint !== undefined
        ? { focalPoint: patch.focalPoint }
        : {}),
      updatedAt: new Date(),
    })
    .where(and(eq(assets.id, assetId), eq(assets.spaceId, space.id)))
    .returning();

  const updated = updatedRows[0]!;
  await db.insert(auditLogs).values({
    spaceId: space.id,
    actorUserId,
    action: 'asset.updated',
    targetType: 'asset',
    targetId: assetId,
    metadata: patch as Record<string, unknown>,
  });

  const dto = toAssetDto(updated, space);
  return {
    asset: dto,
    wcagWarning: dto.missingAltText ? 'MISSING_ALT_TEXT' : null,
  };
}

export async function deleteAsset(
  deps: { db: CairnDb; storage: StorageAdapter },
  space: SpaceRow,
  assetId: string,
  actorUserId: string,
): Promise<{ deleted: true; id: string }> {
  const { db, storage } = deps;

  const deleted = await db.transaction(async (tx) => {
    const rows = await tx
      .delete(assets)
      .where(and(eq(assets.id, assetId), eq(assets.spaceId, space.id)))
      .returning({
        id: assets.id,
        storageKey: assets.storageKey,
        sizeBytes: assets.sizeBytes,
      });

    const row = rows[0];
    if (!row) {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'Asset not found');
    }

    await tx
      .update(spaces)
      .set({
        storageUsedBytes: sql`GREATEST(0, ${spaces.storageUsedBytes} - ${row.sizeBytes})`,
        updatedAt: new Date(),
      })
      .where(eq(spaces.id, space.id));

    await tx.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId,
      action: 'asset.deleted',
      targetType: 'asset',
      targetId: assetId,
      metadata: { sizeBytes: row.sizeBytes },
    });

    return row;
  });

  try {
    await storage.delete(deleted.storageKey);
  } catch (err) {
    console.warn(
      `[cairn:media] Failed to delete storage blob ${deleted.storageKey}:`,
      err,
    );
  }

  return { deleted: true, id: assetId };
}
