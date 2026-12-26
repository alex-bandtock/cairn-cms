import path from 'node:path';
import { AppError } from '../errors.js';

export const RASTER_IMAGE_MIMES = new Set([
  'image/jpeg',
  'image/png',
  'image/gif',
  'image/webp',
  'image/avif',
]);

export const OOXML_MIMES = new Set([
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation',
]);

const EXT_TO_OOXML: Record<string, string> = {
  '.docx':
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  '.xlsx':
    'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  '.pptx':
    'application/vnd.openxmlformats-officedocument.presentationml.presentation',
};

export function isRasterImageMime(mimeType: string): boolean {
  return RASTER_IMAGE_MIMES.has(mimeType);
}

export function isAttachmentOnlyMime(mimeType: string): boolean {
  return (
    mimeType === 'image/svg+xml' ||
    mimeType === 'text/csv' ||
    OOXML_MIMES.has(mimeType)
  );
}

function normalizeDeclaredMime(declaredMime?: string | null): string {
  if (!declaredMime) return '';
  return declaredMime.split(';')[0]!.trim().toLowerCase();
}

function isExecutableOrHtmlSignature(buf: Buffer): boolean {
  // Windows PE ("MZ")
  if (buf.length >= 2 && buf[0] === 0x4d && buf[1] === 0x5a) return true;
  // Linux ELF (\x7fELF)
  if (
    buf.length >= 4 &&
    buf[0] === 0x7f &&
    buf[1] === 0x45 &&
    buf[2] === 0x4c &&
    buf[3] === 0x46
  ) {
    return true;
  }
  // Mach-O
  if (buf.length >= 4) {
    const magic = buf.readUInt32BE(0);
    if (
      magic === 0xfeedface ||
      magic === 0xfeedfacf ||
      magic === 0xcefaedfe ||
      magic === 0xcffaedfe ||
      magic === 0xcafebabe
    ) {
      return true;
    }
  }
  // Shebang script (#!)
  if (buf.length >= 2 && buf[0] === 0x23 && buf[1] === 0x21) return true;

  return false;
}

function sniffBinaryMime(buf: Buffer): string | null {
  // JPEG: FF D8 FF
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buf.length >= 8 &&
    buf[0] === 0x89 &&
    buf[1] === 0x50 &&
    buf[2] === 0x4e &&
    buf[3] === 0x47 &&
    buf[4] === 0x0d &&
    buf[5] === 0x0a &&
    buf[6] === 0x1a &&
    buf[7] === 0x0a
  ) {
    return 'image/png';
  }
  // GIF: GIF87a / GIF89a
  if (buf.length >= 6) {
    const head = buf.subarray(0, 6).toString('ascii');
    if (head === 'GIF87a' || head === 'GIF89a') {
      return 'image/gif';
    }
  }
  // WebP: RIFF....WEBP
  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'image/webp';
  }
  // AVIF: ....ftyp with avif/avis brand
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const boxSize = buf.readUInt32BE(0);
    const end = Math.min(buf.length, Math.max(12, Math.min(boxSize || 64, 64)));
    const brands = buf.subarray(8, end).toString('ascii');
    if (brands.includes('avif') || brands.includes('avis')) {
      return 'image/avif';
    }
  }
  // PDF: %PDF-
  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }
  // ZIP / OOXML: PK\x03\x04 or PK\x05\x06
  if (
    buf.length >= 4 &&
    buf[0] === 0x50 &&
    buf[1] === 0x4b &&
    ((buf[2] === 0x03 && buf[3] === 0x04) ||
      (buf[2] === 0x05 && buf[3] === 0x06))
  ) {
    return 'application/zip';
  }
  return null;
}

function decodeStrictUtf8(buf: Buffer): string | null {
  try {
    const decoder = new TextDecoder('utf-8', { fatal: true });
    return decoder.decode(buf);
  } catch {
    return null;
  }
}

function isValidSvgText(text: string): boolean {
  if (text.includes('\0')) return false;
  // Strip UTF-8 BOM, whitespace, XML prolog, and comments (<!DOCTYPE is rejected for XXE defense)
  let stripped = text.replace(/^\uFEFF/, '').trim();
  while (
    stripped.startsWith('<?xml') ||
    stripped.startsWith('<!--')
  ) {
    if (stripped.startsWith('<?xml')) {
      const end = stripped.indexOf('?>');
      if (end === -1) return false;
      stripped = stripped.slice(end + 2).trim();
    } else if (stripped.startsWith('<!--')) {
      const end = stripped.indexOf('-->');
      if (end === -1) return false;
      stripped = stripped.slice(end + 3).trim();
    }
  }
  const lower = stripped.toLowerCase();
  return lower.startsWith('<svg') && lower.includes('</svg>');
}

function isSafeCsvText(text: string): boolean {
  if (text.includes('\0')) return false;
  // Disallow control chars except \t, \r, \n
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code < 0x20 && code !== 0x09 && code !== 0x0a && code !== 0x0d) {
      return false;
    }
    if (code === 0x7f) return false;
  }
  const trimmedLower = text.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (
    trimmedLower.startsWith('<html') ||
    trimmedLower.startsWith('<!doctype') ||
    trimmedLower.startsWith('<script') ||
    trimmedLower.startsWith('<svg') ||
    trimmedLower.startsWith('%pdf-')
  ) {
    return false;
  }
  return trimmedLower.length > 0;
}

export function detectAndValidateMime(
  buffer: Buffer,
  declaredMime?: string | null,
  filename?: string | null,
): string {
  if (buffer.byteLength === 0) {
    throw new AppError(400, 'EMPTY_FILE', 'Uploaded file must not be empty');
  }

  const declared = normalizeDeclaredMime(declaredMime);
  const ext = filename ? path.extname(filename).toLowerCase() : '';

  if (isExecutableOrHtmlSignature(buffer)) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Executable or script files are not permitted',
    );
  }

  const binaryMime = sniffBinaryMime(buffer);

  if (binaryMime === 'application/zip') {
    let resolvedOoxml: string | null = null;
    if (OOXML_MIMES.has(declared)) {
      resolvedOoxml = declared;
    } else if (
      (declared === '' ||
        declared === 'application/octet-stream' ||
        declared === 'application/zip') &&
      EXT_TO_OOXML[ext]
    ) {
      resolvedOoxml = EXT_TO_OOXML[ext]!;
    }
    if (!resolvedOoxml) {
      throw new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Only Word (.docx), Excel (.xlsx), and PowerPoint (.pptx) Office documents are allowed for ZIP-based formats',
      );
    }
    return resolvedOoxml;
  }

  if (binaryMime) {
    const allowedGeneric = declared === '' || declared === 'application/octet-stream';
    const compatibleJpeg =
      binaryMime === 'image/jpeg' &&
      (declared === 'image/jpeg' || declared === 'image/jpg');
    if (!allowedGeneric && declared !== binaryMime && !compatibleJpeg) {
      throw new AppError(
        415,
        'MIME_TYPE_MISMATCH',
        `Declared MIME type "${declared}" does not match detected file content "${binaryMime}"`,
      );
    }
    return binaryMime;
  }

  // Text-based allowlisted formats: SVG and CSV
  const text = decodeStrictUtf8(buffer);
  if (text === null) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'Unsupported binary file format',
    );
  }

  const trimmedLower = text.replace(/^\uFEFF/, '').trimStart().toLowerCase();
  if (
    trimmedLower.startsWith('<!doctype') ||
    trimmedLower.startsWith('<html') ||
    trimmedLower.startsWith('<script')
  ) {
    throw new AppError(
      415,
      'UNSUPPORTED_MEDIA_TYPE',
      'HTML and script files are not permitted',
    );
  }

  if (
    (declared === 'image/svg+xml' ||
      ((declared === '' || declared === 'application/octet-stream') &&
        ext === '.svg')) &&
    isValidSvgText(text)
  ) {
    return 'image/svg+xml';
  }

  if (
    (declared === 'text/csv' ||
      declared === 'application/csv' ||
      ((declared === '' || declared === 'application/octet-stream') &&
        ext === '.csv')) &&
    isSafeCsvText(text)
  ) {
    return 'text/csv';
  }

  throw new AppError(
    415,
    'UNSUPPORTED_MEDIA_TYPE',
    'Unsupported or spoofed media type',
  );
}

export function sanitizeFilename(rawName: string | undefined | null): string {
  const base = path.basename(rawName || 'upload');
  const ext = path.extname(base).replace(/[^a-zA-Z0-9.]/g, '').slice(0, 16);
  const stemRaw = ext ? base.slice(0, -ext.length) : base;
  const stem = stemRaw
    .replace(/[^a-zA-Z0-9._-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^\.+/, '')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);

  const safeStem = stem || 'upload';
  const safeExt = ext.startsWith('.') && ext.length > 1 ? ext.toLowerCase() : '';
  return `${safeStem}${safeExt}`;
}
