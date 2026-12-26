import { describe, expect, it } from 'vitest';
import type { FieldDefinition, RichTextDocument } from '@cairn-cms/shared';
import type { AssetDTO } from './types';
import { scanEntryAltText, updateRichTextImageAlt } from './wcag-audit';

const FIELDS: FieldDefinition[] = [
  {
    id: 'heroImage',
    name: 'Hero Image',
    type: 'media',
    required: false,
    localized: false,
    unique: false,
    validations: { requireAltText: true },
  },
  {
    id: 'attachment',
    name: 'Policy PDF',
    type: 'media',
    required: false,
    localized: false,
    unique: false,
    validations: { requireAltText: true },
  },
  {
    id: 'body',
    name: 'Body',
    type: 'rich_text',
    required: false,
    localized: true,
    unique: false,
  },
];

function makeAsset(overrides: Partial<AssetDTO>): AssetDTO {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    spaceId: 'sp1',
    filename: 'pantry.png',
    mimeType: 'image/png',
    sizeBytes: 12000,
    width: 800,
    height: 600,
    altText: {},
    isDecorative: false,
    missingAltText: true,
    title: null,
    description: null,
    focalPoint: null,
    url: '/api/media/forth/11111111-1111-4111-8111-111111111111',
    uploadedBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
    ...overrides,
  };
}

describe('scanEntryAltText & updateRichTextImageAlt', () => {
  it('flags non-decorative images missing alt text and exempts decorative images and PDFs', () => {
    const missingImg = makeAsset({ id: '11111111-1111-4111-8111-111111111111' });
    const pdfAsset = makeAsset({
      id: '22222222-2222-4222-8222-222222222222',
      filename: 'annual-report.pdf',
      mimeType: 'application/pdf',
      missingAltText: false,
    });

    const scan = scanEntryAltText({
      fieldDefs: FIELDS,
      fields: {
        heroImage: { _type: 'asset', id: missingImg.id },
        attachment: { _type: 'asset', id: pdfAsset.id },
      },
      assetsById: {
        [missingImg.id]: missingImg,
        [pdfAsset.id]: pdfAsset,
      },
      defaultLocale: 'en-GB',
    });

    expect(scan.totalImages).toBe(1);
    expect(scan.issues).toHaveLength(1);
    expect(scan.issues[0]?.blocksPublish).toBe(true);
    expect(scan.issues[0]?.filename).toBe('pantry.png');

    const decorativeScan = scanEntryAltText({
      fieldDefs: FIELDS,
      fields: { heroImage: { _type: 'asset', id: missingImg.id } },
      assetsById: {
        [missingImg.id]: { ...missingImg, isDecorative: true, missingAltText: false },
      },
      defaultLocale: 'en-GB',
    });
    expect(decorativeScan.totalImages).toBe(1);
    expect(decorativeScan.issues).toHaveLength(0);
  });

  it('detects missing alt text on TipTap rich_text images and updates them cleanly', () => {
    const doc: RichTextDocument = {
      type: 'doc',
      content: [
        {
          type: 'image',
          attrs: {
            src: '/api/media/forth/33333333-3333-4333-8333-333333333333',
            alt: '',
            assetId: '33333333-3333-4333-8333-333333333333',
          },
        },
      ],
    };

    const before = scanEntryAltText({
      fieldDefs: FIELDS,
      fields: { body: { 'en-GB': doc } },
      assetsById: {},
      defaultLocale: 'en-GB',
    });
    expect(before.totalImages).toBe(1);
    expect(before.issues).toHaveLength(1);
    expect(before.issues[0]?.source).toBe('rich_text');

    const fixedDoc = updateRichTextImageAlt(
      doc,
      '33333333-3333-4333-8333-333333333333',
      'Volunteers sorting community food parcels',
      false,
    );

    const after = scanEntryAltText({
      fieldDefs: FIELDS,
      fields: { body: { 'en-GB': fixedDoc } },
      assetsById: {},
      defaultLocale: 'en-GB',
    });
    expect(after.totalImages).toBe(1);
    expect(after.issues).toHaveLength(0);
  });

  it('merges server 422 WCAG violations without duplicating already-detected media issues', () => {
    const missingImg = makeAsset({ id: '11111111-1111-4111-8111-111111111111' });
    const scan = scanEntryAltText({
      fieldDefs: FIELDS,
      fields: { heroImage: { _type: 'asset', id: missingImg.id } },
      assetsById: { [missingImg.id]: missingImg },
      defaultLocale: 'en-GB',
      serverViolations: [
        { assetId: missingImg.id, fieldId: 'heroImage', filename: 'pantry.png' },
      ],
    });
    expect(scan.issues).toHaveLength(1);
  });
});
