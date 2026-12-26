import sharp from 'sharp';

export async function createTestPng(
  width = 160,
  height = 120,
  color = { r: 43, g: 91, b: 68, alpha: 1 },
): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 4,
      background: color,
    },
  })
    .png()
    .toBuffer();
}

export async function createTestJpeg(
  width = 200,
  height = 150,
  color = { r: 168, g: 110, b: 29 },
): Promise<Buffer> {
  return sharp({
    create: {
      width,
      height,
      channels: 3,
      background: color,
    },
  })
    .jpeg({ quality: 85 })
    .toBuffer();
}

export function createMinimalPdf(): Buffer {
  return Buffer.from(
    '%PDF-1.4\n1 0 obj<< /Type /Catalog >>endobj\ntrailer<< /Root 1 0 R >>\n%%EOF\n',
    'utf8',
  );
}

export function createSafeSvg(): Buffer {
  return Buffer.from(
    '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32"><rect width="32" height="32" fill="#2B5B44"/></svg>',
    'utf8',
  );
}

export function createSpoofedHtml(): Buffer {
  return Buffer.from(
    '<!DOCTYPE html><html><body><script>alert("xss")</script></body></html>',
    'utf8',
  );
}

export function createElfBinary(): Buffer {
  return Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0x02, 0x01, 0x01, 0x00]);
}

export function createPeBinary(): Buffer {
  return Buffer.from([0x4d, 0x5a, 0x90, 0x00, 0x03, 0x00, 0x00, 0x00]);
}
