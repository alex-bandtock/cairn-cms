import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { RichTextDocument } from '@cairn-cms/shared';
import type { AdminEntryDTO, AssetDTO, ContentTypeDTO } from '../lib/types';
import { AltTextAuditBanner } from './AltTextAuditBanner';
import { LiveAnnouncerProvider } from './LiveAnnouncer';
import { MediaPickerDialog } from './MediaPickerDialog';
import { ReferencePickerDialog } from './ReferencePickerDialog';

function renderWithProviders(ui: React.ReactElement) {
  return render(<LiveAnnouncerProvider>{ui}</LiveAnnouncerProvider>);
}

const SAMPLE_ASSET: AssetDTO = {
  id: '11111111-1111-4111-8111-111111111111',
  spaceId: 'space-1',
  filename: 'pantry-volunteers.png',
  mimeType: 'image/png',
  sizeBytes: 24500,
  width: 800,
  height: 600,
  altText: { 'en-GB': 'Volunteers packing fresh produce' },
  isDecorative: false,
  missingAltText: false,
  title: 'Pantry Volunteers',
  description: null,
  focalPoint: null,
  url: '/api/media/forth-community-pantry/11111111-1111-4111-8111-111111111111',
  uploadedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const MISSING_ALT_ASSET: AssetDTO = {
  ...SAMPLE_ASSET,
  id: '22222222-2222-4222-8222-222222222222',
  filename: 'missing-alt.png',
  altText: {},
  isDecorative: false,
  missingAltText: true,
  title: 'Missing Alt Image',
  url: '/api/media/forth-community-pantry/22222222-2222-4222-8222-222222222222',
};

const SAMPLE_ENTRY: AdminEntryDTO = {
  id: '33333333-3333-4333-8333-333333333333',
  spaceId: 'space-1',
  contentTypeId: 'ct-1',
  contentTypeApiId: 'team_member',
  contentTypeName: 'Trustees & Team',
  slug: 'fiona-macleod',
  status: 'published',
  version: 1,
  publishedVersion: 1,
  hasUnpublishedChanges: false,
  displayValue: 'Fiona MacLeod',
  fields: { name: 'Fiona MacLeod' },
  publishedFields: { name: 'Fiona MacLeod' },
  scheduledPublishAt: null,
  scheduledUnpublishAt: null,
  publishedAt: '2026-01-01T00:00:00.000Z',
  firstPublishedAt: '2026-01-01T00:00:00.000Z',
  createdBy: null,
  updatedBy: null,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

const NEWS_CONTENT_TYPE: ContentTypeDTO = {
  id: 'ct-news',
  spaceId: 'space-1',
  apiId: 'news_story',
  name: 'News & Stories',
  description: null,
  icon: null,
  blueprintId: 'news_story',
  displayField: 'headline',
  isSingleton: false,
  entryCount: 1,
  fields: [
    {
      id: 'featuredImage',
      name: 'Featured Image',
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
  ],
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe('MediaPickerDialog & ReferencePickerDialog selection stability', () => {
  it('MediaPickerDialog keeps card selected and enables Select when selectedAssetIds is omitted', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [SAMPLE_ASSET] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const onSelect = vi.fn();
    const onClose = vi.fn();

    renderWithProviders(
      <MediaPickerDialog
        open
        onClose={onClose}
        spaceSlug="forth-community-pantry"
        defaultLocale="en-GB"
        allowedMimeTypes={['image/*']}
        onSelect={onSelect}
      />,
    );

    const cardBtn = await waitFor(() =>
      screen.getByRole('button', { name: /Pantry Volunteers/i }),
    );
    expect(cardBtn.getAttribute('aria-pressed')).toBe('false');

    const selectBtnBefore = screen.getByRole('button', { name: /^Select$/i });
    expect((selectBtnBefore as HTMLButtonElement).disabled).toBe(true);

    fireEvent.click(cardBtn);

    expect(cardBtn.getAttribute('aria-pressed')).toBe('true');
    const selectBtnAfter = screen.getByRole('button', { name: /Select \(1\)/i });
    expect((selectBtnAfter as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(selectBtnAfter);
    expect(onSelect).toHaveBeenCalledTimes(1);
    expect(onSelect).toHaveBeenCalledWith([SAMPLE_ASSET]);
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('ReferencePickerDialog keeps entry selected and enables Select when selectedEntryIds is omitted', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      new Response(JSON.stringify({ items: [SAMPLE_ENTRY] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );

    const onSelect = vi.fn();
    const onClose = vi.fn();

    renderWithProviders(
      <ReferencePickerDialog
        open
        onClose={onClose}
        spaceSlug="forth-community-pantry"
        allowedContentTypes={['team_member']}
        onSelect={onSelect}
      />,
    );

    const entryBtn = await waitFor(() =>
      screen.getByRole('button', { name: /Fiona MacLeod/i }),
    );
    expect(entryBtn.getAttribute('aria-pressed')).toBe('false');

    fireEvent.click(entryBtn);

    expect(entryBtn.getAttribute('aria-pressed')).toBe('true');
    const selectBtn = screen.getByRole('button', { name: /Select \(1\)/i });
    expect((selectBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(selectBtn);
    expect(onSelect).toHaveBeenCalledWith([SAMPLE_ENTRY]);
  });
});

describe('AltTextAuditBanner RBAC permission gating', () => {
  const richTextWithMissingAlt: RichTextDocument = {
    type: 'doc',
    content: [
      {
        type: 'image',
        attrs: {
          src: MISSING_ALT_ASSET.url,
          alt: '',
          assetId: MISSING_ALT_ASSET.id,
        },
      },
    ],
  };

  const fieldsWithBothIssues: Record<string, unknown> = {
    featuredImage: { _type: 'asset', id: MISSING_ALT_ASSET.id },
    body: { 'en-GB': richTextWithMissingAlt },
  };

  it('hides Fix Alt Text for read-only reviewer (canEditAssets=false, canEditEntry=false) on both media_field and rich_text issues', () => {
    renderWithProviders(
      <AltTextAuditBanner
        spaceSlug="forth-community-pantry"
        defaultLocale="en-GB"
        activeLocale="en-GB"
        contentType={NEWS_CONTENT_TYPE}
        fields={fieldsWithBothIssues}
        assetsById={{ [MISSING_ALT_ASSET.id]: MISSING_ALT_ASSET }}
        canEditAssets={false}
        canEditEntry={false}
        onAssetFixed={vi.fn()}
        onRichTextImageAltFixed={vi.fn()}
      />,
    );

    expect(screen.getByText(/WCAG Alt-Text Needed \(2 images\)/i)).toBeTruthy();
    expect(screen.queryAllByRole('button', { name: 'Fix Alt Text' })).toHaveLength(0);
  });

  it('hides Fix Alt Text on rich_text issues for archived entries (canEditAssets=true, canEditEntry=false) while keeping media_field fix', () => {
    renderWithProviders(
      <AltTextAuditBanner
        spaceSlug="forth-community-pantry"
        defaultLocale="en-GB"
        activeLocale="en-GB"
        contentType={NEWS_CONTENT_TYPE}
        fields={fieldsWithBothIssues}
        assetsById={{ [MISSING_ALT_ASSET.id]: MISSING_ALT_ASSET }}
        canEditAssets
        canEditEntry={false}
        onAssetFixed={vi.fn()}
        onRichTextImageAltFixed={vi.fn()}
      />,
    );

    expect(screen.getAllByRole('button', { name: 'Fix Alt Text' })).toHaveLength(1);
  });

  it('shows Fix Alt Text for both media_field and rich_text issues when canEditAssets=true and canEditEntry=true', () => {
    renderWithProviders(
      <AltTextAuditBanner
        spaceSlug="forth-community-pantry"
        defaultLocale="en-GB"
        activeLocale="en-GB"
        contentType={NEWS_CONTENT_TYPE}
        fields={fieldsWithBothIssues}
        assetsById={{ [MISSING_ALT_ASSET.id]: MISSING_ALT_ASSET }}
        canEditAssets
        canEditEntry
        onAssetFixed={vi.fn()}
        onRichTextImageAltFixed={vi.fn()}
      />,
    );

    expect(screen.getAllByRole('button', { name: 'Fix Alt Text' })).toHaveLength(2);
  });
});
