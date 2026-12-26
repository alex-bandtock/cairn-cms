import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { apiFetch, StudioApiError, uploadAssetWithProgress } from '../lib/api';
import { formatBytes, isRasterImageMime, mimeMatchesAllowed } from '../lib/format';
import type { AssetDTO } from '../lib/types';
import { IconCheck, IconFile, IconUpload } from './Icons';
import { useLiveAnnouncer } from './LiveAnnouncer';
import { ModalDialog } from './ModalDialog';
import { StatusPill } from './StatusPill';

const EMPTY_IDS: readonly string[] = [];

export interface MediaPickerDialogProps {
  open: boolean;
  onClose: () => void;
  spaceSlug: string;
  defaultLocale: string;
  multiple?: boolean;
  allowedMimeTypes?: readonly string[];
  selectedAssetIds?: readonly string[];
  canUpload?: boolean;
  onSelect: (assets: AssetDTO[]) => void;
}

export function MediaPickerDialog({
  open,
  onClose,
  spaceSlug,
  defaultLocale,
  multiple = false,
  allowedMimeTypes,
  selectedAssetIds = EMPTY_IDS,
  canUpload = false,
  onSelect,
}: MediaPickerDialogProps) {
  const { announce } = useLiveAnnouncer();
  const [tab, setTab] = useState<'browse' | 'upload'>('browse');
  const [query, setQuery] = useState('');
  const [items, setItems] = useState<AssetDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedMap, setSelectedMap] = useState<Map<string, AssetDTO>>(new Map());
  const selectionInitializedRef = useRef(false);

  // Inline upload state
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadAlt, setUploadAlt] = useState('');
  const [uploadDecorative, setUploadDecorative] = useState(false);
  const [uploadTitle, setUploadTitle] = useState('');
  const [uploadProgress, setUploadProgress] = useState<number | null>(null);
  const [uploadError, setUploadError] = useState<string | null>(null);

  const searchId = useId();
  const fileId = useId();
  const altId = useId();
  const titleId = useId();

  const allowedMimesKey = allowedMimeTypes ? allowedMimeTypes.join(',') : '';
  const stableAllowedMimes = useMemo(
    () => (allowedMimesKey ? allowedMimesKey.split(',').filter(Boolean) : undefined),
    [allowedMimesKey],
  );
  const selectedKey = selectedAssetIds.join(',');

  const loadAssets = useCallback(
    async (searchTerm: string) => {
      setLoading(true);
      setError(null);
      try {
        const params = new URLSearchParams({ limit: '48', skip: '0' });
        if (searchTerm.trim()) params.set('q', searchTerm.trim());
        if (stableAllowedMimes && stableAllowedMimes.length === 1 && stableAllowedMimes[0]) {
          params.set('mimeType', stableAllowedMimes[0]);
        }
        const res = await apiFetch<{ items: AssetDTO[] }>(
          `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets?${params.toString()}`,
        );
        const filtered = res.items.filter((a) => mimeMatchesAllowed(a.mimeType, stableAllowedMimes));
        setItems(filtered);
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Failed to load media library.');
      } finally {
        setLoading(false);
      }
    },
    [spaceSlug, stableAllowedMimes],
  );

  useEffect(() => {
    if (!open) return;
    setTab('browse');
    setUploadFile(null);
    setUploadAlt('');
    setUploadDecorative(false);
    setUploadTitle('');
    setUploadProgress(null);
    setUploadError(null);
  }, [open]);

  useEffect(() => {
    if (!open) return;
    void loadAssets(query);
  }, [open, loadAssets, query]);

  useEffect(() => {
    if (!open) {
      selectionInitializedRef.current = false;
      setSelectedMap(new Map());
      return;
    }
    selectionInitializedRef.current = false;
    if (!selectedKey) {
      setSelectedMap(new Map());
      selectionInitializedRef.current = true;
    }
  }, [open, selectedKey]);

  useEffect(() => {
    if (!open || selectionInitializedRef.current || loading || items.length === 0) return;
    const targetIds = new Set(selectedKey ? selectedKey.split(',') : []);
    const initial = new Map<string, AssetDTO>();
    for (const item of items) {
      if (targetIds.has(item.id)) {
        initial.set(item.id, item);
      }
    }
    setSelectedMap(initial);
    selectionInitializedRef.current = true;
  }, [open, items, loading, selectedKey]);

  const toggleAsset = (asset: AssetDTO) => {
    selectionInitializedRef.current = true;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (multiple) {
        if (next.has(asset.id)) next.delete(asset.id);
        else next.set(asset.id, asset);
      } else {
        if (next.has(asset.id)) {
          next.clear();
        } else {
          next.clear();
          next.set(asset.id, asset);
        }
      }
      return next;
    });
  };

  const handleConfirm = () => {
    onSelect(Array.from(selectedMap.values()));
    onClose();
  };

  const handleUploadSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!uploadFile) {
      setUploadError('Please select a file to upload.');
      return;
    }
    if (!mimeMatchesAllowed(uploadFile.type || 'application/octet-stream', stableAllowedMimes)) {
      setUploadError('This file type is not allowed for this field.');
      return;
    }

    setUploadError(null);
    setUploadProgress(0);
    const formData = new FormData();
    formData.append('file', uploadFile);
    if (uploadAlt.trim()) {
      formData.append('altText', JSON.stringify({ [defaultLocale]: uploadAlt.trim() }));
    }
    formData.append('isDecorative', uploadDecorative ? 'true' : 'false');
    if (uploadTitle.trim()) {
      formData.append('title', uploadTitle.trim());
    }

    try {
      const result = await uploadAssetWithProgress(spaceSlug, formData, (pct) => {
        setUploadProgress(pct);
      });
      announce(`Uploaded ${result.asset.filename}`);
      selectionInitializedRef.current = true;
      setItems((prev) => [result.asset, ...prev]);
      if (multiple) {
        setSelectedMap((prev) => {
          const next = new Map(prev);
          next.set(result.asset.id, result.asset);
          return next;
        });
        setTab('browse');
      } else {
        onSelect([result.asset]);
        onClose();
      }
    } catch (err) {
      setUploadError(err instanceof StudioApiError ? err.message : 'Upload failed.');
    } finally {
      setUploadProgress(null);
    }
  };

  const isUploadingImage = uploadFile?.type.startsWith('image/') ?? false;

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={multiple ? 'Choose Media Assets' : 'Choose Media Asset'}
      description={
        allowedMimeTypes?.length
          ? `Allowed types: ${allowedMimeTypes.join(', ')}`
          : 'Select from your charity media library or upload a new file.'
      }
      size="lg"
      footer={
        tab === 'browse' ? (
          <>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={selectedMap.size === 0}
              onClick={handleConfirm}
            >
              <IconCheck size={16} />
              <span>
                {selectedMap.size > 0
                  ? `Select (${selectedMap.size})`
                  : 'Select'}
              </span>
            </button>
          </>
        ) : undefined
      }
    >
      {canUpload ? (
        <div role="tablist" aria-label="Media picker mode" className="tab-list">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'browse'}
            className="tab-btn"
            onClick={() => setTab('browse')}
          >
            Browse Library
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'upload'}
            className="tab-btn"
            onClick={() => setTab('upload')}
          >
            <IconUpload size={15} />
            <span>Upload New File</span>
          </button>
        </div>
      ) : null}

      {tab === 'browse' ? (
        <div className="stack">
          <search className="row">
            <label htmlFor={searchId} className="visually-hidden">
              Search media assets
            </label>
            <input
              id={searchId}
              type="search"
              className="field-control"
              placeholder="Search by filename or title…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </search>

          {error ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{error}</div>
            </div>
          ) : null}

          {loading ? (
            <div className="empty-state">
              <div className="spinner" aria-hidden="true" />
              <p className="muted">Loading media library…</p>
            </div>
          ) : items.length === 0 ? (
            <div className="empty-state">
              <p className="muted">No matching media assets found.</p>
            </div>
          ) : (
            <div className="media-grid">
              {items.map((asset) => {
                const isSelected = selectedMap.has(asset.id);
                const isImg = asset.mimeType.startsWith('image/');
                const thumbSrc = isRasterImageMime(asset.mimeType)
                  ? `${asset.url}?w=360&h=270&fit=cover&fm=webp&q=78`
                  : asset.url;
                return (
                  <button
                    key={asset.id}
                    type="button"
                    className={`media-card${isSelected ? ' media-card--selected' : ''}`}
                    aria-pressed={isSelected}
                    onClick={() => toggleAsset(asset)}
                    style={{ padding: 0, cursor: 'pointer' }}
                  >
                    <div className="media-thumb">
                      {isImg ? (
                        <img
                          src={thumbSrc}
                          alt={asset.altText[defaultLocale] || ''}
                          loading="lazy"
                        />
                      ) : (
                        <IconFile size={32} />
                      )}
                    </div>
                    <div className="media-card-body">
                      <span className="media-card-title" title={asset.filename}>
                        {asset.title || asset.filename}
                      </span>
                      <span className="xs-text muted">
                        {formatBytes(asset.sizeBytes)}
                        {asset.width && asset.height ? ` · ${asset.width}×${asset.height}` : ''}
                      </span>
                      {isImg ? (
                        <div>
                          {asset.missingAltText ? (
                            <StatusPill tone="missing-alt" />
                          ) : (
                            <StatusPill
                              tone="wcag-pass"
                              label={asset.isDecorative ? 'Decorative' : 'Alt text OK'}
                            />
                          )}
                        </div>
                      ) : null}
                    </div>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <form onSubmit={(e) => void handleUploadSubmit(e)} className="stack">
          {uploadError ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{uploadError}</div>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor={fileId} className="field-label">
              File <span className="field-required">*</span>
            </label>
            <input
              id={fileId}
              type="file"
              className="field-control"
              accept={allowedMimeTypes?.join(',') || 'image/*,application/pdf'}
              onChange={(e) => setUploadFile(e.target.files?.[0] ?? null)}
              required
            />
          </div>

          <div className="field">
            <label htmlFor={titleId} className="field-label">
              Title (optional)
            </label>
            <input
              id={titleId}
              type="text"
              className="field-control"
              value={uploadTitle}
              onChange={(e) => setUploadTitle(e.target.value)}
              placeholder="Friendly title for editors"
            />
          </div>

          {isUploadingImage ? (
            <>
              <div className="field">
                <label htmlFor={altId} className="field-label">
                  WCAG Alt Text ({defaultLocale})
                </label>
                <p className="field-hint">
                  Describe what the image shows for screen-reader users. Required before publishing
                  unless marked decorative.
                </p>
                <textarea
                  id={altId}
                  className="field-control"
                  rows={2}
                  value={uploadAlt}
                  onChange={(e) => setUploadAlt(e.target.value)}
                  disabled={uploadDecorative}
                  placeholder="e.g. Volunteers packing fresh produce boxes at Leith Pantry"
                />
              </div>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={uploadDecorative}
                  onChange={(e) => setUploadDecorative(e.target.checked)}
                />
                <span>Mark as decorative image (exempt from alt text)</span>
              </label>
            </>
          ) : null}

          {uploadProgress !== null ? (
            <div className="stack-sm">
              <span className="small-text muted">Uploading… {uploadProgress}%</span>
              <progress className="cairn-progress" max={100} value={uploadProgress} />
            </div>
          ) : null}

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button type="button" className="btn btn-secondary" onClick={onClose}>
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={!uploadFile || uploadProgress !== null}
              aria-busy={uploadProgress !== null ? 'true' : undefined}
            >
              <IconUpload size={16} />
              <span>Upload &amp; Select</span>
            </button>
          </div>
        </form>
      )}
    </ModalDialog>
  );
}
