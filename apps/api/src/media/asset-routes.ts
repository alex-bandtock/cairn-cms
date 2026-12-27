import { Hono } from 'hono';
import { z } from 'zod';
import type { CairnDb } from '../db/index.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import type { StorageAdapter } from './storage/types.js';
import { UUID_REGEX, requireCapability } from '../auth/rbac.js';
import {
  deleteAsset,
  getAssetById,
  listAssets,
  toAssetDto,
  updateAssetMetadata,
  uploadAsset,
} from './service.js';
import { AppError, parseJsonBody } from '../errors.js';
import {
  assertNoNulBytesInQuery,
  noNulBytes,
  parseBoundedLimit,
  parseBoundedSkip,
} from '../utils/request-validation.js';

const safeAltTextStringSchema = z
  .string()
  .max(1000)
  .refine(noNulBytes, 'Must not contain NUL bytes');

const safeLocaleKeySchema = z
  .string()
  .min(1)
  .max(32)
  .refine(noNulBytes, 'Must not contain NUL bytes');

const focalPointSchema = z
  .object({
    x: z.number().min(0).max(1),
    y: z.number().min(0).max(1),
  })
  .strict();

const patchAssetSchema = z
  .object({
    altText: z
      .union([
        safeAltTextStringSchema,
        z.record(safeLocaleKeySchema, safeAltTextStringSchema),
      ])
      .optional(),
    isDecorative: z.boolean().optional(),
    title: z
      .string()
      .max(240)
      .refine(noNulBytes, 'Must not contain NUL bytes')
      .nullable()
      .optional(),
    description: z
      .string()
      .max(2000)
      .refine(noNulBytes, 'Must not contain NUL bytes')
      .nullable()
      .optional(),
    focalPoint: focalPointSchema.nullable().optional(),
  })
  .strict();

type FormValue = ReturnType<FormData['get']>;

function parseAltTextField(
  raw: FormValue,
  defaultLocale: string,
): Record<string, string> {
  if (typeof raw !== 'string' || raw.trim() === '') return {};
  if (!noNulBytes(raw)) {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'altText must not contain NUL bytes',
    );
  }
  const trimmed = raw.trim();
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      const validated = z
        .record(safeLocaleKeySchema, safeAltTextStringSchema)
        .parse(parsed);
      return validated;
    } catch {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        'altText must be a plain string or a JSON object mapping locale codes to strings',
      );
    }
  }
  return { [defaultLocale]: trimmed };
}

function parseBoolFormField(raw: FormValue): boolean {
  if (typeof raw !== 'string') return false;
  const lower = raw.trim().toLowerCase();
  return lower === 'true' || lower === '1';
}

function parseFocalPointField(
  raw: FormValue,
): { x: number; y: number } | null {
  if (typeof raw !== 'string' || raw.trim() === '') return null;
  try {
    return focalPointSchema.parse(JSON.parse(raw));
  } catch {
    throw new AppError(
      422,
      'VALIDATION_ERROR',
      'focalPoint must be valid JSON { "x": 0..1, "y": 0..1 }',
    );
  }
}

export function createAssetAdminRoutes(deps: {
  db: CairnDb;
  env: Env;
  storage: StorageAdapter;
  onAssetEvent?: (
    space: { id: string; slug: string },
    event: 'asset.created' | 'asset.deleted',
    data: Record<string, unknown>,
  ) => void;
}) {
  const { db, env, storage, onAssetEvent } = deps;
  const app = new Hono<AppEnv>();

  // GET /api/admin/spaces/:space/assets
  app.get('/', requireCapability('assets.read'), async (c) => {
    assertNoNulBytesInQuery(c.req.url);
    const space = c.get('space')!;
    const missingAlt = c.req.query('missingAlt') === 'true';
    const mimeType = c.req.query('mimeType')?.trim() || undefined;
    const q = c.req.query('q')?.trim() || undefined;
    const limit = parseBoundedLimit(c.req.query('limit'), 24);
    const skip = parseBoundedSkip(c.req.query('skip'));

    const result = await listAssets(db, space, {
      missingAlt,
      mimeType,
      q,
      limit,
      skip,
    });

    return c.json(result);
  });

  // POST /api/admin/spaces/:space/assets
  app.post('/', requireCapability('assets.write'), async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;

    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      throw new AppError(
        400,
        'BAD_REQUEST',
        'Expected multipart/form-data upload',
      );
    }

    const fileEntry = form.get('file');
    if (
      !fileEntry ||
      typeof fileEntry === 'string' ||
      typeof fileEntry.arrayBuffer !== 'function'
    ) {
      throw new AppError(
        400,
        'BAD_REQUEST',
        'Multipart form field "file" is required',
      );
    }

    const buffer = Buffer.from(await fileEntry.arrayBuffer());
    const altText = parseAltTextField(form.get('altText'), space.defaultLocale);
    const isDecorative = parseBoolFormField(form.get('isDecorative'));
    const titleRaw = form.get('title');
    const descRaw = form.get('description');
    const focalPoint = parseFocalPointField(form.get('focalPoint'));

    const filename = fileEntry.name || 'upload';
    if (!noNulBytes(filename)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'filename must not contain NUL bytes');
    }
    if (typeof titleRaw === 'string' && !noNulBytes(titleRaw)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'title must not contain NUL bytes');
    }
    if (typeof descRaw === 'string' && !noNulBytes(descRaw)) {
      throw new AppError(422, 'VALIDATION_ERROR', 'description must not contain NUL bytes');
    }

    const result = await uploadAsset(
      { db, env, storage },
      {
        space,
        uploadedBy: actor.id,
        buffer,
        filename,
        declaredMime: fileEntry.type || null,
        altText,
        isDecorative,
        title: typeof titleRaw === 'string' && titleRaw.trim() ? titleRaw.trim() : null,
        description:
          typeof descRaw === 'string' && descRaw.trim() ? descRaw.trim() : null,
        focalPoint,
      },
    );

    onAssetEvent?.(space, 'asset.created', {
      assetId: result.asset.id,
      filename: result.asset.filename,
      mimeType: result.asset.mimeType,
      sizeBytes: result.asset.sizeBytes,
    });

    return c.json(result, 201);
  });

  // GET /api/admin/spaces/:space/assets/:assetId
  app.get('/:assetId', requireCapability('assets.read'), async (c) => {
    const space = c.get('space')!;
    const assetId = c.req.param('assetId');
    if (!UUID_REGEX.test(assetId)) {
      throw new AppError(400, 'INVALID_ASSET_ID', 'Invalid asset ID format');
    }

    const row = await getAssetById(db, space, assetId);
    if (!row) {
      throw new AppError(404, 'ASSET_NOT_FOUND', 'Asset not found');
    }

    return c.json({ asset: toAssetDto(row, space) });
  });

  // PATCH /api/admin/spaces/:space/assets/:assetId
  app.patch('/:assetId', requireCapability('assets.write'), async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const assetId = c.req.param('assetId');
    if (!UUID_REGEX.test(assetId)) {
      throw new AppError(400, 'INVALID_ASSET_ID', 'Invalid asset ID format');
    }

    const body = await parseJsonBody(c, patchAssetSchema);
    const normalizedAlt =
      typeof body.altText === 'string'
        ? { [space.defaultLocale]: body.altText }
        : body.altText;

    const result = await updateAssetMetadata(db, space, assetId, actor.id, {
      ...(normalizedAlt !== undefined ? { altText: normalizedAlt } : {}),
      ...(body.isDecorative !== undefined
        ? { isDecorative: body.isDecorative }
        : {}),
      ...(body.title !== undefined ? { title: body.title } : {}),
      ...(body.description !== undefined
        ? { description: body.description }
        : {}),
      ...(body.focalPoint !== undefined ? { focalPoint: body.focalPoint } : {}),
    });

    return c.json(result);
  });

  // DELETE /api/admin/spaces/:space/assets/:assetId
  app.delete('/:assetId', requireCapability('assets.delete'), async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const assetId = c.req.param('assetId');
    if (!UUID_REGEX.test(assetId)) {
      throw new AppError(400, 'INVALID_ASSET_ID', 'Invalid asset ID format');
    }

    const result = await deleteAsset({ db, storage }, space, assetId, actor.id);
    onAssetEvent?.(space, 'asset.deleted', {
      assetId,
    });
    return c.json(result);
  });

  return app;
}
