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

const XML_CONTROL_CHAR_RE = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const XML_PROLOG_RE =
  /^<\?xml\s+version=(?:"1\.[01]"|'1\.[01]')(?:\s+encoding=(?:"[A-Za-z0-9._-]+"|'[A-Za-z0-9._-]+'))?(?:\s+standalone=(?:"(?:yes|no)"|'(?:yes|no)'))?\s*\?>$/i;
const ASCII_TAG_NAME_RE = /^[A-Za-z]+$/;
const ASCII_ATTR_NAME_RE = /^[A-Za-z0-9:-]+$/;
const LOCAL_FRAGMENT_RE = /^#[A-Za-z_][A-Za-z0-9_.:-]*$/;
const SVG_ID_RE = /^[A-Za-z_][A-Za-z0-9_.:-]*$/;
const LOCAL_URL_FUNC_RE = /^url\(\s*#[A-Za-z_][A-Za-z0-9_.:-]*\s*\)$/i;
const STATIC_COLOR_FUNC_RE = /^(?:rgb|rgba|hsl|hsla)\([0-9.,%\s/+-]+\)$/i;
const SVG_TRANSFORM_CHARS_RE = /^[a-zA-Z0-9\s(),.+-]+$/;
const SVG_TRANSFORM_FORBIDDEN_RE = /(?:url|expression)/i;
const DANGEROUS_ATTR_SCHEME_RE = /(?:javascript|vbscript|data):/i;

const ALLOWED_SVG_ELEMENTS = new Set([
  'svg',
  'g',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'defs',
  'lineargradient',
  'radialgradient',
  'stop',
  'clippath',
  'mask',
  'pattern',
  'title',
  'desc',
  'text',
  'tspan',
  'view',
  'symbol',
  'use',
]);

const ALLOWED_SVG_ATTRIBUTES = new Set([
  // XML / SVG namespace & language
  'xmlns',
  'xmlns:xlink',
  'xml:space',
  'xml:lang',
  // Core & Geometry
  'id',
  'class',
  'version',
  'width',
  'height',
  'viewbox',
  'preserveaspectratio',
  'x',
  'y',
  'x1',
  'y1',
  'x2',
  'y2',
  'cx',
  'cy',
  'r',
  'rx',
  'ry',
  'd',
  'points',
  'transform',
  'pathlength',
  // Static Presentation (NO style)
  'fill',
  'fill-opacity',
  'fill-rule',
  'stroke',
  'stroke-width',
  'stroke-linecap',
  'stroke-linejoin',
  'stroke-miterlimit',
  'stroke-dasharray',
  'stroke-dashoffset',
  'stroke-opacity',
  'opacity',
  'color',
  'display',
  'visibility',
  'overflow',
  'font-family',
  'font-size',
  'font-weight',
  'font-style',
  'text-anchor',
  'dominant-baseline',
  'letter-spacing',
  'word-spacing',
  'dx',
  'dy',
  'rotate',
  'textlength',
  'lengthadjust',
  // Gradients, patterns, clips, masks
  'offset',
  'stop-color',
  'stop-opacity',
  'gradientunits',
  'gradienttransform',
  'spreadmethod',
  'fx',
  'fy',
  'fr',
  'patternunits',
  'patterncontentunits',
  'patterntransform',
  'clip-path',
  'clip-rule',
  'clippathunits',
  'mask',
  'maskunits',
  'maskcontentunits',
  // Accessibility
  'role',
  'aria-label',
  'aria-labelledby',
  'aria-describedby',
  'aria-hidden',
  'focusable',
  // Local fragment references (strictly restricted below)
  'href',
  'xlink:href',
]);

const HREF_ALLOWED_ELEMENTS = new Set([
  'use',
  'lineargradient',
  'radialgradient',
  'pattern',
]);

const PAINT_OR_REF_ATTRS = new Set(['fill', 'stroke', 'clip-path', 'mask']);
const COLOR_ONLY_ATTRS = new Set(['color', 'stop-color']);
const TRANSFORM_ATTRS = new Set([
  'transform',
  'gradienttransform',
  'patterntransform',
]);

function isXmlSpace(ch: string): boolean {
  return ch === ' ' || ch === '\t' || ch === '\n' || ch === '\r';
}

function decodeXmlEntities(text: string): string {
  if (!text.includes('&')) return text;
  let current = text;
  for (let pass = 0; pass < 3; pass += 1) {
    const next = current
      .replace(/&#x([0-9a-fA-F]+);?/gi, (_, hex: string) => {
        const cp = Number.parseInt(hex, 16);
        if (
          !Number.isFinite(cp) ||
          cp <= 0 ||
          cp > 0x10ffff ||
          (cp >= 0xd800 && cp <= 0xdfff)
        ) {
          return '\u0000';
        }
        return String.fromCodePoint(cp);
      })
      .replace(/&#(\d+);?/g, (_, dec: string) => {
        const cp = Number.parseInt(dec, 10);
        if (
          !Number.isFinite(cp) ||
          cp <= 0 ||
          cp > 0x10ffff ||
          (cp >= 0xd800 && cp <= 0xdfff)
        ) {
          return '\u0000';
        }
        return String.fromCodePoint(cp);
      })
      .replace(/&colon;/gi, ':')
      .replace(/&tab;/gi, '\t')
      .replace(/&newline;/gi, '\n')
      .replace(/&quot;/gi, '"')
      .replace(/&apos;/gi, "'")
      .replace(/&lt;/gi, '<')
      .replace(/&gt;/gi, '>')
      .replace(/&amp;/gi, '&');
    if (next === current) break;
    current = next;
  }
  return current;
}

function consumeXmlComment(s: string, start: number): number {
  const end = s.indexOf('-->', start + 4);
  if (end === -1) return -1;
  const body = s.slice(start + 4, end);
  if (body.includes('--') || body.endsWith('-')) return -1;
  return end + 3;
}

function isUnsafeSvgAttributeValue(
  tagLower: string,
  attrLower: string,
  rawVal: string,
): boolean {
  const decodedVal = rawVal.includes('&') ? decodeXmlEntities(rawVal) : rawVal;
  if (XML_CONTROL_CHAR_RE.test(decodedVal)) {
    return true;
  }

  if (attrLower === 'xmlns') {
    return (
      tagLower !== 'svg' ||
      rawVal.trim() !== 'http://www.w3.org/2000/svg' ||
      decodedVal.trim() !== 'http://www.w3.org/2000/svg'
    );
  }

  if (attrLower === 'xmlns:xlink') {
    return (
      tagLower !== 'svg' ||
      rawVal.trim() !== 'http://www.w3.org/1999/xlink' ||
      decodedVal.trim() !== 'http://www.w3.org/1999/xlink'
    );
  }

  if (attrLower === 'href' || attrLower === 'xlink:href') {
    if (!HREF_ALLOWED_ELEMENTS.has(tagLower)) {
      return true;
    }
    return (
      !LOCAL_FRAGMENT_RE.test(rawVal) || !LOCAL_FRAGMENT_RE.test(decodedVal)
    );
  }

  if (PAINT_OR_REF_ATTRS.has(attrLower)) {
    if (
      rawVal.includes('\\') ||
      rawVal.includes('&') ||
      rawVal.includes('/*') ||
      rawVal.includes('*/') ||
      rawVal.includes(':')
    ) {
      return true;
    }
    const trimmed = rawVal.trim();
    if (trimmed.includes('(') || trimmed.includes(')')) {
      return (
        !LOCAL_URL_FUNC_RE.test(trimmed) && !STATIC_COLOR_FUNC_RE.test(trimmed)
      );
    }
    return false;
  }

  if (COLOR_ONLY_ATTRS.has(attrLower)) {
    if (
      rawVal.includes('\\') ||
      rawVal.includes('&') ||
      rawVal.includes('/*') ||
      rawVal.includes('*/') ||
      rawVal.includes(':')
    ) {
      return true;
    }
    const trimmed = rawVal.trim();
    if (trimmed.includes('(') || trimmed.includes(')')) {
      return !STATIC_COLOR_FUNC_RE.test(trimmed);
    }
    return false;
  }

  if (TRANSFORM_ATTRS.has(attrLower)) {
    return (
      rawVal.includes('\\') ||
      rawVal.includes('&') ||
      !SVG_TRANSFORM_CHARS_RE.test(rawVal) ||
      SVG_TRANSFORM_FORBIDDEN_RE.test(rawVal)
    );
  }

  if (attrLower === 'id') {
    return !SVG_ID_RE.test(rawVal) || !SVG_ID_RE.test(decodedVal);
  }

  if (
    DANGEROUS_ATTR_SCHEME_RE.test(rawVal) ||
    DANGEROUS_ATTR_SCHEME_RE.test(decodedVal) ||
    DANGEROUS_ATTR_SCHEME_RE.test(decodedVal.replace(/\s+/g, ''))
  ) {
    return true;
  }

  return false;
}

/**
 * Strictly O(n) single-pass structural allowlist validator for static SVGs.
 * Returns `true` if the document is malformed or contains any non-allowlisted
 * element, attribute, active content, CSS (<style>/style="..."), CDATA, DTD,
 * processing instruction, or external reference.
 */
export function hasUnsafeSvgContent(text: string): boolean {
  const s = text.startsWith('\uFEFF') ? text.slice(1) : text;
  const n = s.length;
  if (n === 0 || XML_CONTROL_CHAR_RE.test(s)) {
    return true;
  }

  let i = 0;
  while (i < n && isXmlSpace(s[i]!)) i += 1;

  // Optional single leading <?xml ...?> prolog before any comments or root <svg>
  if (s.startsWith('<?', i)) {
    const end = s.indexOf('?>', i + 2);
    if (end === -1) return true;
    const prolog = s.slice(i, end + 2);
    if (!XML_PROLOG_RE.test(prolog)) return true;
    i = end + 2;
  }

  const stack: string[] = [];
  let seenRoot = false;
  let rootClosed = false;

  while (i < n) {
    if (rootClosed) {
      if (isXmlSpace(s[i]!)) {
        i += 1;
        continue;
      }
      if (s.startsWith('<!--', i)) {
        const next = consumeXmlComment(s, i);
        if (next === -1) return true;
        i = next;
        continue;
      }
      return true;
    }

    if (!seenRoot) {
      if (isXmlSpace(s[i]!)) {
        i += 1;
        continue;
      }
      if (s.startsWith('<!--', i)) {
        const next = consumeXmlComment(s, i);
        if (next === -1) return true;
        i = next;
        continue;
      }
      if (s[i] !== '<') return true;
    }

    if (s[i] !== '<') {
      const nextLt = s.indexOf('<', i);
      const textEnd = nextLt === -1 ? n : nextLt;
      if (s.slice(i, textEnd).includes(']]>')) {
        return true;
      }
      i = textEnd;
      continue;
    }

    // Well-formed XML comments outside tags
    if (s.startsWith('<!--', i)) {
      const next = consumeXmlComment(s, i);
      if (next === -1) return true;
      i = next;
      continue;
    }

    // Reject ALL declarations (<!DOCTYPE, <!ENTITY, <![CDATA[, etc.) and PIs (<?...?>)
    if (s.startsWith('<!', i) || s.startsWith('<?', i)) {
      return true;
    }

    // Closing tag: </name>
    if (s.startsWith('</', i)) {
      let j = i + 2;
      const nameStart = j;
      while (j < n && !isXmlSpace(s[j]!) && s[j] !== '>') {
        j += 1;
      }
      const closeName = s.slice(nameStart, j);
      if (closeName.length === 0 || !ASCII_TAG_NAME_RE.test(closeName)) {
        return true;
      }
      while (j < n && isXmlSpace(s[j]!)) j += 1;
      if (j >= n || s[j] !== '>') {
        return true;
      }
      if (stack.length === 0 || stack.pop() !== closeName) {
        return true;
      }
      if (stack.length === 0) {
        rootClosed = true;
      }
      i = j + 1;
      continue;
    }

    // Opening or self-closing tag: <tagName attr="val" ...>
    let j = i + 1;
    const nameStart = j;
    while (j < n && !isXmlSpace(s[j]!) && s[j] !== '>' && s[j] !== '/') {
      j += 1;
    }
    const tagName = s.slice(nameStart, j);
    if (tagName.length === 0 || !ASCII_TAG_NAME_RE.test(tagName)) {
      return true;
    }
    const tagLower = tagName.toLowerCase();

    if (!seenRoot) {
      if (tagName !== 'svg') return true;
      seenRoot = true;
    } else if (!ALLOWED_SVG_ELEMENTS.has(tagLower)) {
      return true;
    }

    const seenAttrs = new Set<string>();
    let closed = false;
    let selfClosing = false;
    let hadSpace = false;

    while (j < n) {
      const wsStart = j;
      while (j < n && isXmlSpace(s[j]!)) j += 1;
      if (j > wsStart) hadSpace = true;
      if (j >= n) return true;

      if (s[j] === '>') {
        j += 1;
        closed = true;
        break;
      }

      if (s[j] === '/') {
        if (j + 1 < n && s[j + 1] === '>') {
          j += 2;
          closed = true;
          selfClosing = true;
          break;
        }
        return true;
      }

      if (!hadSpace) {
        return true;
      }

      const attrStart = j;
      while (
        j < n &&
        !isXmlSpace(s[j]!) &&
        s[j] !== '=' &&
        s[j] !== '>' &&
        s[j] !== '/' &&
        s[j] !== '<' &&
        s[j] !== '"' &&
        s[j] !== "'"
      ) {
        j += 1;
      }
      const attrName = s.slice(attrStart, j);
      if (attrName.length === 0 || !ASCII_ATTR_NAME_RE.test(attrName)) {
        return true;
      }
      const attrLower = attrName.toLowerCase();
      if (!ALLOWED_SVG_ATTRIBUTES.has(attrLower) || seenAttrs.has(attrLower)) {
        return true;
      }
      seenAttrs.add(attrLower);

      while (j < n && isXmlSpace(s[j]!)) j += 1;
      if (j >= n || s[j] !== '=') {
        return true;
      }
      j += 1;
      while (j < n && isXmlSpace(s[j]!)) j += 1;

      if (j >= n || (s[j] !== '"' && s[j] !== "'")) {
        return true;
      }
      const quote = s[j]!;
      j += 1;
      const valStart = j;
      while (j < n && s[j] !== quote) {
        if (s[j] === '<') return true;
        j += 1;
      }
      if (j >= n) return true;
      const rawVal = s.slice(valStart, j);
      j += 1;
      hadSpace = false;

      if (isUnsafeSvgAttributeValue(tagLower, attrLower, rawVal)) {
        return true;
      }
    }

    if (!closed) {
      return true;
    }

    if (!selfClosing) {
      stack.push(tagName);
    } else if (stack.length === 0) {
      rootClosed = true;
    }

    i = j;
  }

  return !seenRoot || !rootClosed || stack.length !== 0;
}

function isValidSvgText(text: string): boolean {
  if (text.includes('\0')) return false;
  const n = text.length;
  let i = text.startsWith('\uFEFF') ? 1 : 0;
  while (i < n && isXmlSpace(text[i]!)) i += 1;
  if (text.startsWith('<?xml', i)) {
    const end = text.indexOf('?>', i + 5);
    if (end === -1) return false;
    i = end + 2;
    while (i < n && isXmlSpace(text[i]!)) i += 1;
  }
  while (text.startsWith('<!--', i)) {
    const end = text.indexOf('-->', i + 4);
    if (end === -1) return false;
    i = end + 3;
    while (i < n && isXmlSpace(text[i]!)) i += 1;
  }
  if (!text.startsWith('<svg', i)) return false;
  const nextCh = text[i + 4];
  return (
    nextCh === '>' ||
    nextCh === '/' ||
    (nextCh !== undefined && isXmlSpace(nextCh))
  );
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

const MAX_ZIP_ENTRIES_SCAN = 10_000;

const OOXML_REQUIRED_PREFIX: Record<string, string> = {
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'word/',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'xl/',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'ppt/',
};

function extractZipEntryNames(buffer: Buffer): Set<string> | null {
  const len = buffer.byteLength;
  if (len < 22) return null;

  // Require an authoritative End of Central Directory (EOCD) record (PK\x05\x06)
  // whose comment ends exactly at EOF (rejecting trailing-byte polyglots and truncated blobs).
  const minEocdOffset = Math.max(0, len - 22 - 65_535);
  let eocdOffset = -1;
  for (let i = len - 22; i >= minEocdOffset; i -= 1) {
    if (
      buffer[i] === 0x50 &&
      buffer[i + 1] === 0x4b &&
      buffer[i + 2] === 0x05 &&
      buffer[i + 3] === 0x06
    ) {
      const commentLen = buffer.readUInt16LE(i + 20);
      if (i + 22 + commentLen === len) {
        eocdOffset = i;
        break;
      }
    }
  }

  if (eocdOffset === -1) {
    return null;
  }

  const diskNumber = buffer.readUInt16LE(eocdOffset + 4);
  const cdStartDisk = buffer.readUInt16LE(eocdOffset + 6);
  const diskEntries = buffer.readUInt16LE(eocdOffset + 8);
  const entryCount = buffer.readUInt16LE(eocdOffset + 10);
  const cdSize = buffer.readUInt32LE(eocdOffset + 12);
  const cdOffset = buffer.readUInt32LE(eocdOffset + 16);

  if (
    diskNumber !== 0 ||
    cdStartDisk !== 0 ||
    diskEntries !== entryCount ||
    entryCount === 0 ||
    entryCount > MAX_ZIP_ENTRIES_SCAN ||
    cdOffset + cdSize > eocdOffset
  ) {
    return null;
  }

  const names = new Set<string>();
  let pos = cdOffset;
  const cdEnd = cdOffset + cdSize;
  for (let idx = 0; idx < entryCount; idx += 1) {
    if (pos + 46 > cdEnd) {
      return null;
    }
    if (buffer.readUInt32LE(pos) !== 0x02014b50) {
      return null;
    }
    const nameLen = buffer.readUInt16LE(pos + 28);
    const extraLen = buffer.readUInt16LE(pos + 30);
    const commentLen = buffer.readUInt16LE(pos + 32);
    const localHeaderOffset = buffer.readUInt32LE(pos + 42);
    const nextPos = pos + 46 + nameLen + extraLen + commentLen;
    if (nextPos > cdEnd) {
      return null;
    }

    // Verify each Central Directory entry points to a valid in-bounds Local File Header (PK\x03\x04)
    if (
      localHeaderOffset + 30 > cdOffset ||
      buffer.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      return null;
    }
    const lfhNameLen = buffer.readUInt16LE(localHeaderOffset + 26);
    const lfhExtraLen = buffer.readUInt16LE(localHeaderOffset + 28);
    if (localHeaderOffset + 30 + lfhNameLen + lfhExtraLen > cdOffset) {
      return null;
    }

    const name = buffer.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    names.add(name);
    pos = nextPos;
  }

  if (pos !== cdEnd || names.size === 0) {
    return null;
  }

  return names;
}

function isValidOoxmlArchive(buffer: Buffer, ooxmlMime: string): boolean {
  const requiredPrefix = OOXML_REQUIRED_PREFIX[ooxmlMime];
  if (!requiredPrefix) return false;

  const entryNames = extractZipEntryNames(buffer);
  if (!entryNames) return false;

  if (!entryNames.has('[Content_Types].xml')) {
    return false;
  }

  for (const name of entryNames) {
    if (name.startsWith(requiredPrefix) && name.length > requiredPrefix.length) {
      return true;
    }
  }
  return false;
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
    if (!resolvedOoxml || !isValidOoxmlArchive(buffer, resolvedOoxml)) {
      throw new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'Only valid Word (.docx), Excel (.xlsx), and PowerPoint (.pptx) Office documents are allowed for ZIP-based formats',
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
    if (hasUnsafeSvgContent(text)) {
      throw new AppError(
        415,
        'UNSUPPORTED_MEDIA_TYPE',
        'SVG files containing scripts, event handlers, or active content are not permitted',
      );
    }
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
