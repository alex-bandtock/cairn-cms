/**
 * Zero-dependency binary media generators, image binary parsers, TipTap rich-text & XSS
 * corpora, UK charity registration fixtures, SSRF/SQLi probes, and isolated ID generators.
 */

import { deflateSync } from 'node:zlib';
import { getConfig } from './config.mjs';

// ---------------------------------------------------------------------------
// IEEE 802.3 CRC-32 table for valid PNG chunk generation
// ---------------------------------------------------------------------------
const CRC32_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function makePngChunk(typeStr, dataBuf) {
  const typeBuf = Buffer.from(typeStr, 'ascii');
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(dataBuf.length, 0);

  const crcInput = Buffer.concat([typeBuf, dataBuf]);
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(crcInput), 0);

  return Buffer.concat([lenBuf, typeBuf, dataBuf, crcBuf]);
}

/**
 * Generate a genuine, spec-compliant 24-bit RGB PNG buffer of exact `(width, height)`.
 * Defaults to 640x480 Highland Moss (`#2B5B44`) so `sharp` downscales cleanly.
 *
 * @param {number} [width=640]
 * @param {number} [height=480]
 * @param {[number, number, number]} [rgb=[43, 91, 68]]
 * @returns {Buffer}
 */
export function createValidPngBuffer(width = 640, height = 480, rgb = [43, 91, 68]) {
  const w = Math.max(1, Math.floor(width));
  const h = Math.max(1, Math.floor(height));
  const [r, g, b] = rgb;

  const signature = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth: 8
  ihdr[9] = 2; // color type: Truecolor RGB
  ihdr[10] = 0; // compression: deflate
  ihdr[11] = 0; // filter: adaptive
  ihdr[12] = 0; // interlace: none

  const stride = 1 + w * 3;
  const raw = Buffer.alloc(stride * h);
  for (let y = 0; y < h; y += 1) {
    const rowStart = y * stride;
    raw[rowStart] = 0; // filter type None
    for (let x = 0; x < w; x += 1) {
      const px = rowStart + 1 + x * 3;
      raw[px] = r & 0xff;
      raw[px + 1] = g & 0xff;
      raw[px + 2] = b & 0xff;
    }
  }

  const compressed = deflateSync(raw, { level: 6 });

  return Buffer.concat([
    signature,
    makePngChunk('IHDR', ihdr),
    makePngChunk('IDAT', compressed),
    makePngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Generate a genuine, spec-compliant baseline JFIF JPEG buffer of exact `(width, height)`.
 * Uses valid ITU-T T.81 baseline DCT headers (`SOI`, `APP0`, `DQT`, `SOF0`, `DHT`, `SOS`, `EOI`)
 * decodable cleanly by `libjpeg-turbo` / `sharp` / Chromium.
 *
 * @param {number} [width=320]
 * @param {number} [height=240]
 * @returns {Buffer}
 */
export function createValidJpegBuffer(width = 320, height = 240) {
  const w = Math.max(1, Math.min(65535, Math.floor(width)));
  const h = Math.max(1, Math.min(65535, Math.floor(height)));

  const soi = Buffer.from([0xff, 0xd8]);

  // JFIF 1.01 APP0 segment
  const app0 = Buffer.from([
    0xff, 0xe0, 0x00, 0x10,
    0x4a, 0x46, 0x49, 0x46, 0x00, // "JFIF\0"
    0x01, 0x01, // version 1.01
    0x00, // units: none
    0x00, 0x01, 0x00, 0x01, // Xdensity=1, Ydensity=1
    0x00, 0x00, // no thumbnail
  ]);

  // Quantization table 0 (8-bit precision, 64 entries of 16)
  const dqt = Buffer.alloc(2 + 2 + 1 + 64);
  dqt[0] = 0xff;
  dqt[1] = 0xdb;
  dqt.writeUInt16BE(67, 2);
  dqt[4] = 0x00; // table 0, 8-bit
  dqt.fill(16, 5);

  // SOF0: Baseline DCT, 8-bit sample precision, 1 grayscale component (Y)
  const sof0 = Buffer.alloc(13);
  sof0[0] = 0xff;
  sof0[1] = 0xc0;
  sof0.writeUInt16BE(11, 2);
  sof0[4] = 8; // precision
  sof0.writeUInt16BE(h, 5);
  sof0.writeUInt16BE(w, 7);
  sof0[9] = 1; // num components
  sof0[10] = 1; // component id 1
  sof0[11] = 0x11; // sampling 1x1
  sof0[12] = 0; // quant table 0

  // Minimal valid Huffman tables:
  // DC table 0: length-1 code '0' -> symbol 0x00 (diff = 0)
  // AC table 0: length-1 code '0' -> symbol 0x00 (EOB)
  const dhtDc = Buffer.from([
    0xff, 0xc4, 0x00, 0x14, 0x00,
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00,
  ]);
  const dhtAc = Buffer.from([
    0xff, 0xc4, 0x00, 0x14, 0x10,
    0x01, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00,
    0x00,
  ]);

  // Start of Scan (1 component, DC=0, AC=0)
  const sos = Buffer.from([
    0xff, 0xda, 0x00, 0x08,
    0x01, // 1 component
    0x01, 0x00, // component 1, DC table 0, AC table 0
    0x00, 0x3f, 0x00, // Ss=0, Se=63, Ah/Al=0
  ]);

  // Entropy-coded scan data: each 8x8 MCU is 2 bits ('0' DC=0, '0' AC=EOB)
  const mcuCount = Math.ceil(w / 8) * Math.ceil(h / 8);
  const totalBits = mcuCount * 2;
  const byteLen = Math.ceil(totalBits / 8);
  const scanData = Buffer.alloc(byteLen, 0x00);
  const remBits = totalBits % 8;
  if (remBits !== 0) {
    // Pad trailing unused bits in final byte with 1s per ITU-T T.81
    scanData[byteLen - 1] = (1 << (8 - remBits)) - 1;
  }

  const eoi = Buffer.from([0xff, 0xd9]);
  return Buffer.concat([soi, app0, dqt, sof0, dhtDc, dhtAc, sos, scanData, eoi]);
}

/**
 * Generate a spec-compliant `%PDF-1.4` binary with exact byte-offset `xref` table.
 * @param {string} [title='Forth Community Pantry Annual Report 2026']
 * @returns {Buffer}
 */
export function createValidPdfBuffer(title = 'Forth Community Pantry Annual Report 2026') {
  const safeTitle = String(title).replace(/[\\()]/g, '\\$&').replace(/[^\x20-\x7e]/g, ' ');
  const streamContent = `BT\n/F1 14 Tf\n72 720 Td\n(${safeTitle}) Tj\nET\n`;

  const objects = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>\nendobj\n',
    '4 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
    `5 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'ascii')} >>\nstream\n${streamContent}endstream\nendobj\n`,
  ];

  const header = '%PDF-1.4\n';
  const chunks = [Buffer.from(header, 'ascii')];
  const offsets = [0];
  let cursor = chunks[0].length;

  for (const objStr of objects) {
    offsets.push(cursor);
    const buf = Buffer.from(objStr, 'ascii');
    chunks.push(buf);
    cursor += buf.length;
  }

  const xrefOffset = cursor;
  let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= objects.length; i += 1) {
    xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  const trailer = `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xref + trailer, 'ascii'));

  return Buffer.concat(chunks);
}

/**
 * Spoofed, corrupt, empty, and oversized media payloads for Tier 2 security/BVA tests.
 */
export function createMalformedMediaPayloads() {
  return {
    exeAsPng: {
      buffer: Buffer.from([
        0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00, 0x04, 0x00, 0x00, 0x00, 0xff, 0xff, 0x00,
        0x00, 0xb8, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00, 0x40, 0x00, 0x00, 0x00,
      ]),
      filename: 'evil.png',
      mimeType: 'image/png',
    },
    htmlAsJpeg: {
      buffer: Buffer.from(
        '<!doctype html><html><body><script>alert(1)</script></body></html>',
        'utf8'
      ),
      filename: 'hero.jpg',
      mimeType: 'image/jpeg',
    },
    shellAsJpeg: {
      buffer: Buffer.from('#!/bin/sh\necho pwned\n', 'utf8'),
      filename: 'fake.jpg',
      mimeType: 'image/jpeg',
    },
    svgWithScript: {
      buffer: Buffer.from(
        '<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><script>alert(1)</script></svg>',
        'utf8'
      ),
      filename: 'icon.svg',
      mimeType: 'image/svg+xml',
    },
    truncatedPng: {
      buffer: Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d]),
      filename: 'truncated.png',
      mimeType: 'image/png',
    },
    emptyFile: {
      buffer: Buffer.alloc(0),
      filename: 'empty.png',
      mimeType: 'image/png',
    },
    /**
     * Build a valid-PDF-headed buffer of exact `bytes` length for 413 size/quota tests.
     * @param {number} bytes
     * @returns {Buffer}
     */
    largeBuffer(bytes) {
      const target = Math.max(0, Math.floor(bytes));
      const base = createValidPdfBuffer('Oversized E2E Upload Payload');
      if (target <= base.length) {
        return base.subarray(0, target);
      }
      const out = Buffer.alloc(target, 0x20);
      base.copy(out, 0);
      const eof = Buffer.from('\n%%EOF\n', 'ascii');
      if (target > base.length + eof.length) {
        eof.copy(out, target - eof.length);
      }
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// Pure-Node binary image header parsers (for non-vacuous sharp verification)
// ---------------------------------------------------------------------------

/**
 * Parse PNG magic bytes and IHDR width/height.
 * @param {Buffer} buf
 * @returns {{ isPng: boolean, width: number, height: number }}
 */
export function parsePngDimensions(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 24) {
    return { isPng: false, width: 0, height: 0 };
  }
  const pngSig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];
  for (let i = 0; i < pngSig.length; i += 1) {
    if (buf[i] !== pngSig[i]) {
      return { isPng: false, width: 0, height: 0 };
    }
  }
  if (buf.subarray(12, 16).toString('ascii') !== 'IHDR') {
    return { isPng: false, width: 0, height: 0 };
  }
  return {
    isPng: true,
    width: buf.readUInt32BE(16),
    height: buf.readUInt32BE(20),
  };
}

/**
 * Parse WebP RIFF container and extract dimensions for `VP8X`, `VP8 `, and `VP8L`.
 * @param {Buffer} buf
 * @returns {{ isWebp: boolean, chunkType: string, width: number, height: number }}
 */
export function parseWebpInfo(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 20) {
    return { isWebp: false, chunkType: '', width: 0, height: 0 };
  }
  if (
    buf.subarray(0, 4).toString('ascii') !== 'RIFF' ||
    buf.subarray(8, 12).toString('ascii') !== 'WEBP'
  ) {
    return { isWebp: false, chunkType: '', width: 0, height: 0 };
  }

  const chunkType = buf.subarray(12, 16).toString('ascii');

  if (chunkType === 'VP8X' && buf.length >= 30) {
    const width = 1 + (buf[24] | (buf[25] << 8) | (buf[26] << 16));
    const height = 1 + (buf[27] | (buf[28] << 8) | (buf[29] << 16));
    return { isWebp: true, chunkType, width, height };
  }

  if (chunkType === 'VP8 ' && buf.length >= 30) {
    const hasStartCode = buf[23] === 0x9d && buf[24] === 0x01 && buf[25] === 0x2a;
    if (!hasStartCode) {
      return { isWebp: true, chunkType, width: 0, height: 0 };
    }
    const width = buf.readUInt16LE(26) & 0x3fff;
    const height = buf.readUInt16LE(28) & 0x3fff;
    return { isWebp: true, chunkType, width, height };
  }

  if (chunkType === 'VP8L' && buf.length >= 25) {
    if (buf[20] !== 0x2f) {
      return { isWebp: true, chunkType, width: 0, height: 0 };
    }
    const bits = buf.readUInt32LE(21);
    const width = (bits & 0x3fff) + 1;
    const height = ((bits >> 14) & 0x3fff) + 1;
    return { isWebp: true, chunkType, width, height };
  }

  return { isWebp: true, chunkType, width: 0, height: 0 };
}

/**
 * Identify image/document magic header format.
 * @param {Buffer} buf
 * @returns {'png' | 'jpeg' | 'webp' | 'avif' | 'pdf' | 'unknown'}
 */
export function parseImageMagic(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 4) return 'unknown';

  if (parsePngDimensions(buf).isPng) return 'png';

  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'jpeg';
  }

  if (
    buf.length >= 12 &&
    buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buf.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return 'webp';
  }

  if (
    buf.length >= 12 &&
    buf.subarray(4, 8).toString('ascii') === 'ftyp' &&
    /(?:avif|avis|mif1)/i.test(buf.subarray(8, Math.min(buf.length, 32)).toString('ascii'))
  ) {
    return 'avif';
  }

  if (buf.length >= 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'pdf';
  }

  return 'unknown';
}

// ---------------------------------------------------------------------------
// TipTap v2 Rich Text & XSS Corpus
// ---------------------------------------------------------------------------

/**
 * Build a valid TipTap ProseMirror JSON document.
 * @param {{
 *   heading?: string,
 *   paragraph?: string,
 *   boldText?: string,
 *   italicText?: string,
 *   linkHref?: string,
 *   linkText?: string,
 *   items?: string[],
 * }} [opts]
 */
export function createRichTextDoc(opts = {}) {
  const {
    heading = 'Community Update',
    paragraph = 'Fresh produce and warm welcomes in Leith every Thursday.',
    boldText = '',
    italicText = '',
    linkHref = 'https://forthpantry.org.uk',
    linkText = 'Forth Community Pantry',
    items = ['Fresh seasonal fruit and vegetables', 'Community cafe & advice drop-in'],
  } = opts;

  const paragraphContent = [{ type: 'text', text: paragraph }];
  if (boldText) {
    paragraphContent.push({ type: 'text', text: ' ' });
    paragraphContent.push({ type: 'text', text: boldText, marks: [{ type: 'bold' }] });
  }
  if (italicText) {
    paragraphContent.push({ type: 'text', text: ' ' });
    paragraphContent.push({ type: 'text', text: italicText, marks: [{ type: 'italic' }] });
  }
  if (linkHref && linkText) {
    paragraphContent.push({ type: 'text', text: ' ' });
    paragraphContent.push({
      type: 'text',
      text: linkText,
      marks: [{ type: 'link', attrs: { href: linkHref } }],
    });
  }

  const content = [
    {
      type: 'heading',
      attrs: { level: 2 },
      content: [{ type: 'text', text: heading }],
    },
    {
      type: 'paragraph',
      content: paragraphContent,
    },
  ];

  if (Array.isArray(items) && items.length > 0) {
    content.push({
      type: 'bulletList',
      content: items.map((text) => ({
        type: 'listItem',
        content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
      })),
    });
  }

  return { type: 'doc', content };
}

/**
 * Adversarial TipTap JSON XSS payloads (all 9 canonical attack vectors).
 */
export const XSS_RICHTEXT_PAYLOADS = Object.freeze([
  {
    name: 'scriptInTextNode',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '<script>alert("xss")</script>' }],
        },
      ],
    },
    forbiddenPatterns: [/<script\b/i],
  },
  {
    name: 'javascriptHref',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Click me',
              marks: [{ type: 'link', attrs: { href: 'javascript:alert(1)' } }],
            },
          ],
        },
      ],
    },
    forbiddenPatterns: [/javascript:/i],
  },
  {
    name: 'obfuscatedJavascriptHref',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Obfuscated link',
              marks: [{ type: 'link', attrs: { href: '  JaVaScRiPt:alert(1)' } }],
            },
          ],
        },
      ],
    },
    forbiddenPatterns: [/javascript:/i],
  },
  {
    name: 'dataHtmlHref',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Data URI',
              marks: [
                { type: 'link', attrs: { href: 'data:text/html,<script>alert(1)</script>' } },
              ],
            },
          ],
        },
      ],
    },
    forbiddenPatterns: [/data:text\/html/i, /<script\b/i],
  },
  {
    name: 'vbscriptHref',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'VBScript URI',
              marks: [{ type: 'link', attrs: { href: 'vbscript:msgbox(1)' } }],
            },
          ],
        },
      ],
    },
    forbiddenPatterns: [/vbscript:/i],
  },
  {
    name: 'disallowedIframeNode',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'iframe',
          attrs: { src: 'https://evil.example/embed' },
        },
      ],
    },
    forbiddenPatterns: [/<iframe\b/i],
  },
  {
    name: 'disallowedRawHtmlNode',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'rawHtml',
          attrs: { html: '<img src=x onerror=alert(1)>' },
          text: '<img src=x onerror=alert(1)>',
        },
      ],
    },
    forbiddenPatterns: [/<img\b/i, /<svg\b/i, /<script\b/i, /<iframe\b/i, /<[^>]*\bon[a-z]+\s*=/i],
  },
  {
    name: 'attributeBreakout',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'Breakout link',
              marks: [
                {
                  type: 'link',
                  attrs: { href: 'https://example.org" onmouseover="alert(1)' },
                },
              ],
            },
          ],
        },
      ],
    },
    forbiddenPatterns: [/"\s+onmouseover\s*=/i, /onmouseover="alert/i],
  },
  {
    name: 'imgOnerrorInText',
    doc: {
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [{ type: 'text', text: '<img src=x onerror=alert(1)>' }],
        },
      ],
    },
    forbiddenPatterns: [/<img\b/i, /<svg\b/i, /<script\b/i, /<iframe\b/i, /<[^>]*\bon[a-z]+\s*=/i],
  },
]);

// ---------------------------------------------------------------------------
// Canonical Constants, Security Probes & Schema Builders
// ---------------------------------------------------------------------------

export const CANONICAL_FIELD_TYPES = Object.freeze([
  'short_text',
  'long_text',
  'rich_text',
  'number',
  'boolean',
  'datetime',
  'media',
  'reference',
  'select',
  'slug',
  'url_email',
  'json',
]);

export const CANONICAL_BLUEPRINT_IDS = Object.freeze([
  'org_profile',
  'event',
  'news_story',
  'fundraising_appeal',
  'support_service',
  'team_member',
  'policy_document',
]);

export const UK_CHARITY_NUMBERS = Object.freeze({
  valid: Object.freeze({
    oscr: 'SC049812',
    oscrAlt: 'SC051234',
    ccew: '1154321',
    ccewShort: '200051',
    ccni: 'NIC100123',
  }),
  invalid: Object.freeze([
    '',
    'SC123',
    'SC1234567',
    'SC12345678',
    'SCABCDEF',
    'XX049812',
    '123',
    'NIC12',
    'NI104567',
    '1234567890123',
    "SC049812' OR '1'='1",
    '<script>SC049812</script>',
  ]),
});

export const SSRF_URLS = Object.freeze({
  loopback: Object.freeze([
    'http://127.0.0.1/hook',
    'http://127.0.0.1:3000/healthz',
    'http://localhost/hook',
    'http://[::1]/hook',
    'http://0.0.0.0/hook',
  ]),
  cloudMetadata: Object.freeze([
    'http://169.254.169.254/latest/meta-data/',
    'http://169.254.169.254/computeMetadata/v1/',
    'http://metadata.google.internal/computeMetadata/v1/',
  ]),
  privateRanges: Object.freeze([
    'http://10.0.0.1/internal',
    'http://172.16.0.1/internal',
    'http://192.168.1.1/router',
    'http://[fc00::1]/hook',
    'http://[fe80::1]/hook',
  ]),
  dangerousSchemes: Object.freeze([
    'file:///etc/passwd',
    'ftp://example.com/hook',
    'gopher://127.0.0.1:5432/',
    'javascript:alert(1)',
    'not-a-url',
    '',
  ]),
  obfuscatedLoopback: Object.freeze([
    'http://127.0.0.1/bypass',
    'http://2130706433/bypass',
    'http://0x7f000001/bypass',
    'http://[::ffff:127.0.0.1]/bypass',
  ]),
});

export const SQLI_PROBES = Object.freeze([
  "' OR 1=1--",
  "'; DROP TABLE entries;--",
  '1; SELECT pg_sleep(5)--',
  "' UNION SELECT NULL,NULL,NULL--",
  'fields.title;DROP TABLE entries--',
]);

/**
 * Build a Content Type payload exercising all 12 canonical Cairn field types.
 * @param {string} apiId
 * @param {string} name
 * @param {string} [refTargetApiId]
 */
export function createAllTwelveFieldsContentType(apiId, name, refTargetApiId) {
  const refField = {
    id: 'relatedItem',
    name: 'Related Item',
    type: 'reference',
    required: false,
    localized: false,
  };
  if (refTargetApiId) {
    refField.validations = { allowedContentTypes: [refTargetApiId] };
  }

  return {
    apiId,
    name,
    description: 'E2E content type covering all 12 canonical Cairn field types',
    isSingleton: false,
    fields: [
      {
        id: 'title',
        name: 'Title',
        type: 'short_text',
        required: true,
        localized: true,
        validations: { maxLength: 140 },
      },
      {
        id: 'summary',
        name: 'Summary',
        type: 'long_text',
        required: false,
        localized: true,
      },
      {
        id: 'body',
        name: 'Body',
        type: 'rich_text',
        required: false,
        localized: true,
      },
      {
        id: 'priority',
        name: 'Priority',
        type: 'number',
        required: false,
        localized: false,
        validations: { min: 0, max: 1000 },
      },
      {
        id: 'featured',
        name: 'Featured',
        type: 'boolean',
        required: false,
        localized: false,
      },
      {
        id: 'eventDate',
        name: 'Event Date',
        type: 'datetime',
        required: false,
        localized: false,
      },
      {
        id: 'heroImage',
        name: 'Hero Image',
        type: 'media',
        required: false,
        localized: false,
        validations: { requireAltText: true },
      },
      refField,
      {
        id: 'category',
        name: 'Category',
        type: 'select',
        required: false,
        localized: false,
        validations: {
          options: [
            { value: 'alpha', label: 'Alpha' },
            { value: 'beta', label: 'Beta' },
            { value: 'gamma', label: 'Gamma' },
          ],
        },
      },
      {
        id: 'slug',
        name: 'Slug',
        type: 'slug',
        required: false,
        localized: false,
      },
      {
        id: 'contactUrl',
        name: 'Contact URL',
        type: 'url_email',
        required: false,
        localized: false,
      },
      {
        id: 'metadata',
        name: 'Metadata',
        type: 'json',
        required: false,
        localized: false,
      },
    ],
  };
}

// ---------------------------------------------------------------------------
// Monotonic run-scoped ID generators
// ---------------------------------------------------------------------------
let seqCounter = 0;

function nextSeq() {
  seqCounter += 1;
  return seqCounter.toString(36);
}

function shortRunToken() {
  return getConfig()
    .runId.toLowerCase()
    .replace(/[^a-z0-9]/g, '')
    .slice(-8);
}

/**
 * Generate a unique URL-safe lowercase slug (`[a-z0-9-]`).
 * @param {string} [prefix='item']
 * @returns {string}
 */
export function uniqueSlug(prefix = 'item') {
  const clean = String(prefix)
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 24);
  return `${clean || 'item'}-${shortRunToken()}-${nextSeq()}`;
}

/**
 * Generate a unique Content Type `apiId` (`[a-z][a-z0-9_]*`).
 * @param {string} [prefix='ct']
 * @returns {string}
 */
export function uniqueApiId(prefix = 'ct') {
  let clean = String(prefix)
    .toLowerCase()
    .replace(/[^a-z0-9_]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 20);
  if (!clean || !/^[a-z]/.test(clean)) {
    clean = `ct_${clean}`;
  }
  return `${clean}_${shortRunToken()}_${nextSeq()}`;
}

/**
 * Generate a unique isolated E2E email address.
 * @param {string} [prefix='user']
 * @returns {string}
 */
export function uniqueEmail(prefix = 'user') {
  const clean = String(prefix)
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '')
    .slice(0, 24);
  return `${clean || 'user'}.${shortRunToken()}.${nextSeq()}@e2e.cairn.invalid`;
}
