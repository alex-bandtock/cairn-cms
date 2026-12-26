import crypto from 'node:crypto';
import sharp from 'sharp';
import { AppError } from '../errors.js';

export type TransformFit = 'cover' | 'contain' | 'inside' | 'outside';
export type TransformFormat = 'webp' | 'avif' | 'jpeg' | 'png';

export interface ParsedTransformParams {
  hasTransform: boolean;
  w?: number;
  h?: number;
  fit?: TransformFit;
  q: number;
  fm?: TransformFormat;
  canonicalKey: string;
}

const STRICT_INT_REGEX = /^\d+$/;
const VALID_FITS = new Set<TransformFit>([
  'cover',
  'contain',
  'inside',
  'outside',
]);
const VALID_FORMATS = new Set<TransformFormat>(['webp', 'avif', 'jpeg', 'png']);

function parseBoundedInt(
  raw: string | undefined,
  name: string,
  min: number,
  max: number,
): number | undefined {
  if (raw === undefined || raw === '') return undefined;
  if (!STRICT_INT_REGEX.test(raw)) {
    throw new AppError(
      400,
      'INVALID_TRANSFORM_PARAM',
      `Query parameter "${name}" must be an integer between ${min} and ${max}`,
    );
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new AppError(
      400,
      'INVALID_TRANSFORM_PARAM',
      `Query parameter "${name}" must be between ${min} and ${max}`,
    );
  }
  return value;
}

export function parseTransformParams(
  query: Record<string, string | undefined>,
): ParsedTransformParams {
  const w = parseBoundedInt(query.w, 'w', 16, 2400);
  const h = parseBoundedInt(query.h, 'h', 16, 2400);
  const qRaw = parseBoundedInt(query.q, 'q', 10, 100);

  let fit: TransformFit | undefined;
  if (query.fit !== undefined && query.fit !== '') {
    if (!VALID_FITS.has(query.fit as TransformFit)) {
      throw new AppError(
        400,
        'INVALID_TRANSFORM_PARAM',
        'Query parameter "fit" must be one of cover, contain, inside, outside',
      );
    }
    fit = query.fit as TransformFit;
  }

  let fm: TransformFormat | undefined;
  if (query.fm !== undefined && query.fm !== '') {
    const normalizedFm = query.fm.toLowerCase();
    if (!VALID_FORMATS.has(normalizedFm as TransformFormat)) {
      throw new AppError(
        400,
        'INVALID_TRANSFORM_PARAM',
        'Query parameter "fm" must be one of webp, avif, jpeg, png',
      );
    }
    fm = normalizedFm as TransformFormat;
  }

  const hasTransform =
    w !== undefined ||
    h !== undefined ||
    fit !== undefined ||
    qRaw !== undefined ||
    fm !== undefined;

  const resolvedQ = qRaw ?? 80;
  const resolvedFit =
    fit ?? (w !== undefined && h !== undefined ? 'cover' : w !== undefined || h !== undefined ? 'inside' : undefined);

  const canonicalKey = hasTransform
    ? `w=${w ?? ''}&h=${h ?? ''}&fit=${resolvedFit ?? ''}&q=${resolvedQ}&fm=${fm ?? ''}`
    : 'orig';

  return {
    hasTransform,
    w,
    h,
    fit: resolvedFit,
    q: resolvedQ,
    fm,
    canonicalKey,
  };
}

export function computeAssetEtag(params: {
  id: string;
  updatedAt: Date;
  sizeBytes: number;
  canonicalKey: string;
}): string {
  const hash = crypto
    .createHash('sha256')
    .update(
      `${params.id}:${params.updatedAt.toISOString()}:${params.sizeBytes}:${params.canonicalKey}`,
    )
    .digest('base64url')
    .slice(0, 27);
  return `"${hash}"`;
}

export function matchesIfNoneMatch(
  headerValue: string | undefined | null,
  etag: string,
): boolean {
  if (!headerValue) return false;
  const trimmed = headerValue.trim();
  if (trimmed === '*') return true;

  const normalize = (tag: string) => tag.trim().replace(/^W\//i, '');
  const target = normalize(etag);
  return trimmed
    .split(',')
    .some((candidate) => normalize(candidate) === target);
}

function mimeToSharpFormat(mimeType: string): TransformFormat {
  switch (mimeType) {
    case 'image/webp':
      return 'webp';
    case 'image/avif':
      return 'avif';
    case 'image/png':
    case 'image/gif':
      return 'png';
    default:
      return 'jpeg';
  }
}

export async function transformImage(
  rawBuffer: Buffer,
  sourceMimeType: string,
  params: ParsedTransformParams,
): Promise<{ buffer: Buffer; contentType: string }> {
  let pipeline = sharp(rawBuffer, { limitInputPixels: 40_000_000 }).rotate();

  if (params.w !== undefined || params.h !== undefined) {
    pipeline = pipeline.resize({
      width: params.w,
      height: params.h,
      fit: params.fit ?? 'inside',
    });
  }

  const targetFormat = params.fm ?? mimeToSharpFormat(sourceMimeType);

  switch (targetFormat) {
    case 'webp':
      return {
        buffer: await pipeline.webp({ quality: params.q }).toBuffer(),
        contentType: 'image/webp',
      };
    case 'avif':
      return {
        buffer: await pipeline
          .avif({ quality: params.q, effort: 2 })
          .toBuffer(),
        contentType: 'image/avif',
      };
    case 'jpeg':
      return {
        buffer: await pipeline
          .jpeg({ quality: params.q, mozjpeg: true })
          .toBuffer(),
        contentType: 'image/jpeg',
      };
    case 'png':
      return {
        buffer: await pipeline.png({ compressionLevel: 8 }).toBuffer(),
        contentType: 'image/png',
      };
  }
}
