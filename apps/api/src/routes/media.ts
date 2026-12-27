import { Hono } from 'hono';
import { and, eq } from 'drizzle-orm';
import type { CairnDb } from '../db/index.js';
import { assets } from '../db/schema.js';
import type { StorageAdapter } from '../media/storage/types.js';
import {
  isAttachmentOnlyMime,
  isRasterImageMime,
  sanitizeFilename,
} from '../media/mime.js';
import {
  computeAssetEtag,
  matchesIfNoneMatch,
  parseTransformParams,
  transformImage,
} from '../media/transform.js';
import { UUID_REGEX, findSpaceByIdentifier } from '../auth/rbac.js';
import { AppError } from '../errors.js';

export function createMediaRoutes(deps: {
  db: CairnDb;
  storage: StorageAdapter;
}) {
  const { db, storage } = deps;
  const app = new Hono();

  // GET /api/media/:space/:assetId
  app.get('/:space/:assetId', async (c) => {
    const spaceParam = c.req.param('space');
    const assetId = c.req.param('assetId');

    // Validate UUID strictly BEFORE querying PostgreSQL (prevents 22P02 500s & traversal)
    if (!UUID_REGEX.test(assetId)) {
      throw new AppError(400, 'INVALID_ASSET_ID', 'Invalid asset ID format');
    }

    const space = await findSpaceByIdentifier(db, spaceParam);
    if (!space || space.status !== 'active') {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'Asset not found');
    }

    const rows = await db
      .select()
      .from(assets)
      .where(and(eq(assets.id, assetId), eq(assets.spaceId, space.id)))
      .limit(1);

    const asset = rows[0];
    if (!asset) {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'Asset not found');
    }

    const transformParams = parseTransformParams({
      w: c.req.query('w'),
      h: c.req.query('h'),
      fit: c.req.query('fit'),
      q: c.req.query('q'),
      fm: c.req.query('fm'),
    });

    if (transformParams.hasTransform && !isRasterImageMime(asset.mimeType)) {
      throw new AppError(
        400,
        'TRANSFORM_NOT_SUPPORTED',
        `Image transforms are not supported for MIME type "${asset.mimeType}"`,
      );
    }

    const etag = computeAssetEtag({
      id: asset.id,
      updatedAt: asset.updatedAt,
      sizeBytes: asset.sizeBytes,
      canonicalKey: transformParams.canonicalKey,
    });

    const cacheControl = c.req.query('v')
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=86400, stale-while-revalidate=604800';

    if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) {
      return new Response(null, {
        status: 304,
        headers: {
          ETag: etag,
          'Cache-Control': cacheControl,
          'X-Content-Type-Options': 'nosniff',
          'Cross-Origin-Resource-Policy': 'cross-origin',
        },
      });
    }

    const raw = await storage.get(asset.storageKey);
    if (!raw) {
      throw new AppError(404, 'ASSET_BLOB_MISSING', 'Asset binary not found in storage');
    }

    let body: Buffer = raw;
    let contentType = asset.mimeType;

    if (transformParams.hasTransform) {
      try {
        const transformed = await transformImage(raw, asset.mimeType, transformParams);
        body = transformed.buffer;
        contentType = transformed.contentType;
      } catch (err) {
        if (err instanceof AppError) throw err;
        throw new AppError(
          422,
          'INVALID_IMAGE',
          'Stored image asset is corrupt or cannot be transformed',
        );
      }
    }

    const headers: Record<string, string> = {
      'Content-Type': contentType,
      'Content-Length': String(body.byteLength),
      ETag: etag,
      'Cache-Control': cacheControl,
      'X-Content-Type-Options': 'nosniff',
      'Cross-Origin-Resource-Policy': 'cross-origin',
    };

    if (!transformParams.hasTransform) {
      if (asset.mimeType === 'image/svg+xml') {
        headers['Content-Security-Policy'] = "default-src 'none'; sandbox";
        headers['Content-Disposition'] =
          `attachment; filename="${sanitizeFilename(asset.filename)}"`;
      } else if (isAttachmentOnlyMime(asset.mimeType)) {
        headers['Content-Disposition'] =
          `attachment; filename="${sanitizeFilename(asset.filename)}"`;
      }
    }

    return new Response(new Uint8Array(body), {
      status: 200,
      headers,
    });
  });

  return app;
}
