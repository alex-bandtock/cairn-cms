import React, { useId, useMemo, useState } from 'react';
import { apiFetch, StudioApiError } from '../lib/api';
import type { AssetDTO, ContentTypeDTO, WcagViolationDetail } from '../lib/types';
import { scanEntryAltText, type AltTextAuditItem } from '../lib/wcag-audit';
import { IconAlert, IconCheck } from './Icons';
import { useLiveAnnouncer } from './LiveAnnouncer';
import { ModalDialog } from './ModalDialog';
import { StatusPill } from './StatusPill';

export interface AltTextAuditBannerProps {
  spaceSlug: string;
  defaultLocale: string;
  activeLocale: string;
  contentType: ContentTypeDTO;
  fields: Record<string, unknown>;
  assetsById: Record<string, AssetDTO>;
  serverViolations?: readonly WcagViolationDetail[];
  canEditAssets: boolean;
  canEditEntry?: boolean;
  onAssetFixed: (asset: AssetDTO) => void;
  onRichTextImageAltFixed?: (
    fieldId: string,
    locale: string | undefined,
    assetIdOrSrc: string,
    alt: string,
    isDecorative: boolean,
  ) => void;
}

export function AltTextAuditBanner({
  spaceSlug,
  defaultLocale,
  activeLocale,
  contentType,
  fields,
  assetsById,
  serverViolations = [],
  canEditAssets,
  canEditEntry = false,
  onAssetFixed,
  onRichTextImageAltFixed,
}: AltTextAuditBannerProps) {
  const { announce } = useLiveAnnouncer();
  const [fixingItem, setFixingItem] = useState<AltTextAuditItem | null>(null);
  const [altValue, setAltValue] = useState('');
  const [decorative, setDecorative] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const altInputId = useId();

  const scan = useMemo(
    () =>
      scanEntryAltText({
        fieldDefs: contentType.fields,
        fields,
        assetsById,
        defaultLocale,
        serverViolations,
      }),
    [contentType.fields, fields, assetsById, defaultLocale, serverViolations],
  );

  if (scan.totalImages === 0 && scan.issues.length === 0) {
    return null;
  }

  const openQuickFix = (item: AltTextAuditItem) => {
    const asset = item.assetId ? assetsById[item.assetId] : undefined;
    const targetLocale = item.locale || activeLocale || defaultLocale;
    setFixingItem(item);
    setAltValue(asset?.altText[targetLocale] || asset?.altText[defaultLocale] || '');
    setDecorative(asset?.isDecorative ?? false);
    setSaveError(null);
  };

  const handleSaveFix = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!fixingItem) return;

    if (!decorative && altValue.trim().length === 0) {
      setSaveError('Enter descriptive alt text, or mark the image as decorative.');
      return;
    }

    const targetLocale = fixingItem.locale || defaultLocale;
    setSaving(true);
    setSaveError(null);

    try {
      if (fixingItem.assetId && canEditAssets) {
        const payload = decorative
          ? { isDecorative: true }
          : {
              isDecorative: false,
              altText: { [targetLocale]: altValue.trim() },
            };
        const res = await apiFetch<{ asset: AssetDTO }>(
          `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets/${encodeURIComponent(fixingItem.assetId)}`,
          { method: 'PATCH', body: payload },
        );
        onAssetFixed(res.asset);
      }

      if (fixingItem.source === 'rich_text' && canEditEntry && onRichTextImageAltFixed) {
        onRichTextImageAltFixed(
          fixingItem.fieldId,
          fixingItem.locale,
          fixingItem.assetId || fixingItem.src || '',
          altValue.trim(),
          decorative,
        );
      }

      announce(`Alt text updated for ${fixingItem.filename}`);
      setFixingItem(null);
    } catch (err) {
      setSaveError(err instanceof StudioApiError ? err.message : 'Failed to update alt text.');
    } finally {
      setSaving(false);
    }
  };

  if (scan.issues.length === 0) {
    return (
      <div className="banner banner-success" role="status">
        <span className="banner-icon">
          <IconCheck size={18} />
        </span>
        <div className="banner-content">
          <span className="banner-title">WCAG 2.1 AA Alt-Text Check Passed</span> — All{' '}
          {scan.totalImages} {scan.totalImages === 1 ? 'image has' : 'images have'} accessible alt
          text or decorative markup.
        </div>
      </div>
    );
  }

  const hasBlocking = scan.issues.some((i) => i.blocksPublish);

  return (
    <>
      <div className={`banner ${hasBlocking ? 'banner-danger' : 'banner-warning'}`} role="alert">
        <span className="banner-icon">
          <IconAlert size={18} />
        </span>
        <div className="banner-content stack-sm">
          <div>
            <span className="banner-title">
              WCAG Alt-Text Needed ({scan.issues.length}{' '}
              {scan.issues.length === 1 ? 'image' : 'images'})
            </span>{' '}
            — Add descriptive alt text or mark decorative images so screen-reader visitors can use
            your charity website.
          </div>
          <ul style={{ margin: 0, paddingInlineStart: '1.2rem' }} className="stack-sm">
            {scan.issues.map((issue) => {
              const canFixIssue =
                issue.source === 'media_field'
                  ? canEditAssets
                  : issue.source === 'rich_text'
                    ? canEditEntry && (!issue.assetId || canEditAssets)
                    : false;
              return (
                <li key={issue.key}>
                  <div className="row-between">
                    <span>
                      <strong>{issue.filename}</strong> in <em>{issue.fieldName}</em>
                      {issue.locale ? ` (${issue.locale})` : ''}{' '}
                      {issue.blocksPublish ? (
                        <StatusPill tone="rejected" label="Blocks publish" />
                      ) : null}
                    </span>
                    {canFixIssue ? (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => openQuickFix(issue)}
                      >
                        Fix Alt Text
                      </button>
                    ) : null}
                  </div>
                </li>
              );
            })}
          </ul>
        </div>
      </div>

      <ModalDialog
        open={fixingItem !== null}
        onClose={() => setFixingItem(null)}
        title="Fix Image Alt Text"
        description={
          fixingItem
            ? `Updating accessible description for ${fixingItem.filename} (${fixingItem.locale || defaultLocale}).`
            : undefined
        }
        size="sm"
      >
        {fixingItem ? (
          <form onSubmit={(e) => void handleSaveFix(e)} className="stack">
            {fixingItem.thumbnailUrl ? (
              <div className="media-thumb" style={{ maxBlockSize: '180px', borderRadius: '8px' }}>
                <img src={fixingItem.thumbnailUrl} alt="" />
              </div>
            ) : null}

            {saveError ? (
              <div className="banner banner-danger" role="alert">
                <div className="banner-content">{saveError}</div>
              </div>
            ) : null}

            <div className="field">
              <label htmlFor={altInputId} className="field-label">
                Alt text ({fixingItem.locale || defaultLocale})
              </label>
              <p className="field-hint">
                Keep it concise and factual (what is shown and why it matters to readers).
              </p>
              <textarea
                id={altInputId}
                className="field-control"
                rows={3}
                value={altValue}
                onChange={(e) => setAltValue(e.target.value)}
                disabled={decorative}
                placeholder="Describe this image…"
              />
            </div>

            <label className="check-row">
              <input
                type="checkbox"
                checked={decorative}
                onChange={(e) => setDecorative(e.target.checked)}
              />
              <span>Mark as purely decorative (exempt from alt text)</span>
            </label>

            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-secondary"
                onClick={() => setFixingItem(null)}
                disabled={saving}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving}
                aria-busy={saving ? 'true' : undefined}
              >
                {saving ? 'Saving…' : 'Save Alt Text'}
              </button>
            </div>
          </form>
        ) : null}
      </ModalDialog>
    </>
  );
}
