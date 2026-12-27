import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { IconAlert, IconCheck, IconCopy, IconFile, IconTrash, IconUpload } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { ModalDialog } from '../components/ModalDialog';
import { StatusPill } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { apiFetch, StudioApiError, uploadAssetWithProgress } from '../lib/api';
import { formatBytes, formatDateTime, isRasterImageMime } from '../lib/format';
import type { AssetDTO } from '../lib/types';

interface UploadQueueItem {
  id: string;
  filename: string;
  progress: number;
  status: 'uploading' | 'done' | 'error';
  error?: string;
}

const PAGE_SIZE = 24;

export function MediaPage() {
  const { activeSpace, can, spaceReadOnly } = useAuth();
  const { announce } = useLiveAnnouncer();
  const [searchParams, setSearchParams] = useSearchParams();

  const spaceSlug = activeSpace?.slug ?? '';
  const defaultLocale = activeSpace?.defaultLocale ?? 'en-GB';
  const spaceLocales = useMemo(
    () => (activeSpace?.locales.length ? activeSpace.locales : [defaultLocale]),
    [activeSpace?.locales, defaultLocale],
  );

  const canWrite = can('assets.write') && !spaceReadOnly;
  const canDelete = can('assets.delete') && !spaceReadOnly;

  const missingAltOnly = searchParams.get('missingAlt') === 'true';
  const [mimeFilter, setMimeFilter] = useState('');
  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [skip, setSkip] = useState(0);

  const [items, setItems] = useState<AssetDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [missingAltCount, setMissingAltCount] = useState(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [dragOver, setDragOver] = useState(false);
  const [uploadQueue, setUploadQueue] = useState<UploadQueueItem[]>([]);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  // Detail & metadata edit dialog
  const [selectedAsset, setSelectedAsset] = useState<AssetDTO | null>(null);
  const [wcagPromptBanner, setWcagPromptBanner] = useState(false);
  const [editTitle, setEditTitle] = useState('');
  const [editDesc, setEditDesc] = useState('');
  const [editDecorative, setEditDecorative] = useState(false);
  const [editAltMap, setEditAltMap] = useState<Record<string, string>>({});
  const [savingMeta, setSavingMeta] = useState(false);
  const [metaError, setMetaError] = useState<string | null>(null);
  const [metaNotice, setMetaNotice] = useState<string | null>(null);

  // Live WebP / resize transform previewer
  const [txWidth, setTxWidth] = useState('800');
  const [txHeight, setTxHeight] = useState('');
  const [txFit, setTxFit] = useState<'cover' | 'contain' | 'inside' | 'outside'>('cover');
  const [txFormat, setTxFormat] = useState<'webp' | 'avif' | 'jpeg' | 'png'>('webp');
  const [txQuality, setTxQuality] = useState('82');

  const [deletingAsset, setDeletingAsset] = useState<AssetDTO | null>(null);
  const [deletingBusy, setDeletingBusy] = useState(false);

  const idPrefix = useId();
  const mountedRef = useRef(true);
  const activeSpaceRef = useRef(spaceSlug);
  activeSpaceRef.current = spaceSlug;
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isCurrentSpace = useCallback(
    (targetSpace: string) => mountedRef.current && activeSpaceRef.current === targetSpace,
    [],
  );

  useEffect(() => {
    loadSeqRef.current += 1;
    setItems([]);
    setTotal(0);
    setMissingAltCount(0);
    setSkip(0);
    setUploadQueue([]);
    setSelectedAsset(null);
    setWcagPromptBanner(false);
    setSavingMeta(false);
    setDeletingAsset(null);
    setDeletingBusy(false);
    setError(null);
    setMetaError(null);
    setMetaNotice(null);
  }, [spaceSlug]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setSkip(0);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  const loadAssets = useCallback(async () => {
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        skip: String(skip),
      });
      if (missingAltOnly) params.set('missingAlt', 'true');
      if (mimeFilter) params.set('mimeType', mimeFilter);
      if (debouncedQuery) params.set('q', debouncedQuery);

      const res = await apiFetch<{
        items: AssetDTO[];
        total: number;
        missingAltCount: number;
      }>(`/api/admin/spaces/${encodeURIComponent(targetSpace)}/assets?${params.toString()}`);

      if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
        return;
      }

      setItems(res.items);
      setTotal(res.total);
      setMissingAltCount(res.missingAltCount);
    } catch (err) {
      if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
        return;
      }
      setItems([]);
      setTotal(0);
      setMissingAltCount(0);
      setError(err instanceof Error ? err.message : 'Unable to load media assets.');
    } finally {
      if (loadSeqRef.current === seq && isCurrentSpace(targetSpace)) {
        setLoading(false);
      }
    }
  }, [spaceSlug, skip, missingAltOnly, mimeFilter, debouncedQuery, isCurrentSpace]);

  useEffect(() => {
    void loadAssets();
  }, [loadAssets]);

  const openAssetDetail = (asset: AssetDTO, fromWcagPrompt = false) => {
    setSelectedAsset(asset);
    setWcagPromptBanner(fromWcagPrompt);
    setEditTitle(asset.title ?? '');
    setEditDesc(asset.description ?? '');
    setEditDecorative(asset.isDecorative);
    const map: Record<string, string> = {};
    for (const loc of spaceLocales) {
      map[loc] = asset.altText[loc] ?? '';
    }
    setEditAltMap(map);
    setMetaError(null);
    setMetaNotice(null);
    setTxWidth('800');
    setTxHeight('');
    setTxFit('cover');
    setTxFormat('webp');
    setTxQuality('82');
  };

  const handleFilesSelected = async (fileList: FileList | File[]) => {
    const files = Array.from(fileList);
    const targetSpace = spaceSlug;
    if (files.length === 0 || !targetSpace) return;

    let firstMissingAltAsset: AssetDTO | null = null;

    for (const file of files) {
      if (!isCurrentSpace(targetSpace)) {
        return;
      }
      const queueId = `${file.name}-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
      setUploadQueue((prev) => [
        { id: queueId, filename: file.name, progress: 0, status: 'uploading' },
        ...prev,
      ]);

      const formData = new FormData();
      formData.append('file', file);

      try {
        const res = await uploadAssetWithProgress(targetSpace, formData, (pct) => {
          if (!isCurrentSpace(targetSpace)) return;
          setUploadQueue((prev) =>
            prev.map((q) => (q.id === queueId ? { ...q, progress: pct } : q)),
          );
        });
        if (!isCurrentSpace(targetSpace)) {
          return;
        }
        setUploadQueue((prev) =>
          prev.map((q) => (q.id === queueId ? { ...q, progress: 100, status: 'done' } : q)),
        );
        announce(`Uploaded ${res.asset.filename}`);
        if (res.wcagWarning === 'MISSING_ALT_TEXT' && !firstMissingAltAsset) {
          firstMissingAltAsset = res.asset;
        }
      } catch (err) {
        if (!isCurrentSpace(targetSpace)) {
          return;
        }
        const msg = err instanceof StudioApiError ? err.message : 'Upload failed.';
        setUploadQueue((prev) =>
          prev.map((q) => (q.id === queueId ? { ...q, status: 'error', error: msg } : q)),
        );
      }
    }

    if (!isCurrentSpace(targetSpace)) {
      return;
    }
    await loadAssets();
    if (!isCurrentSpace(targetSpace)) {
      return;
    }
    if (firstMissingAltAsset) {
      openAssetDetail(firstMissingAltAsset, true);
    }
  };

  const handleSaveMetadata = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSpace = spaceSlug;
    const targetAsset = selectedAsset;
    if (!targetAsset || !targetSpace) return;
    if (targetAsset.spaceId && activeSpace?.id && targetAsset.spaceId !== activeSpace.id) {
      return;
    }
    setSavingMeta(true);
    setMetaError(null);
    setMetaNotice(null);

    try {
      const cleanedAlt: Record<string, string> = {};
      for (const loc of spaceLocales) {
        cleanedAlt[loc] = (editAltMap[loc] ?? '').trim();
      }

      const res = await apiFetch<{ asset: AssetDTO; wcagWarning: string | null }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/assets/${encodeURIComponent(targetAsset.id)}`,
        {
          method: 'PATCH',
          body: {
            title: editTitle.trim() || null,
            description: editDesc.trim() || null,
            isDecorative: editDecorative,
            altText: cleanedAlt,
          },
        },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setSelectedAsset(res.asset);
      setWcagPromptBanner(res.wcagWarning === 'MISSING_ALT_TEXT');
      setMetaNotice('Asset metadata saved.');
      announce(`Updated metadata for ${res.asset.filename}`);
      await loadAssets();
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setMetaError(err instanceof StudioApiError ? err.message : 'Unable to save asset metadata.');
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setSavingMeta(false);
      }
    }
  };

  const handleDeleteAsset = async () => {
    const targetSpace = spaceSlug;
    const targetAsset = deletingAsset;
    if (!targetAsset || !targetSpace) return;
    if (targetAsset.spaceId && activeSpace?.id && targetAsset.spaceId !== activeSpace.id) {
      return;
    }
    setDeletingBusy(true);
    setError(null);
    try {
      await apiFetch(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/assets/${encodeURIComponent(targetAsset.id)}`,
        { method: 'DELETE' },
      );
      if (!isCurrentSpace(targetSpace)) return;
      announce(`Deleted ${targetAsset.filename}`);
      setDeletingAsset(null);
      setSelectedAsset(null);
      await loadAssets();
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setError(err instanceof StudioApiError ? err.message : 'Unable to delete asset.');
      setDeletingAsset(null);
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setDeletingBusy(false);
      }
    }
  };

  const toggleMissingAltFilter = () => {
    const next = new URLSearchParams(searchParams);
    if (missingAltOnly) next.delete('missingAlt');
    else next.set('missingAlt', 'true');
    setSearchParams(next);
    setSkip(0);
  };

  const buildTransformUrl = (asset: AssetDTO, absolute = false): string => {
    const origin = absolute && typeof window !== 'undefined' ? window.location.origin : '';
    if (!isRasterImageMime(asset.mimeType)) {
      return `${origin}${asset.url}`;
    }
    const params = new URLSearchParams();
    const w = Number(txWidth);
    const h = Number(txHeight);
    const q = Number(txQuality);
    if (Number.isFinite(w) && w >= 16 && w <= 2400) params.set('w', String(Math.round(w)));
    if (Number.isFinite(h) && h >= 16 && h <= 2400) params.set('h', String(Math.round(h)));
    if (txFit) params.set('fit', txFit);
    if (txFormat) params.set('fm', txFormat);
    if (Number.isFinite(q) && q >= 10 && q <= 100) params.set('q', String(Math.round(q)));
    const qs = params.toString();
    return `${origin}${asset.url}${qs ? `?${qs}` : ''}`;
  };

  const copyUrl = async (url: string) => {
    try {
      await navigator.clipboard.writeText(url);
      announce('Image URL copied');
    } catch {
      announce('Select and copy the URL manually');
    }
  };

  return (
    <AppShell
      title="Media Library"
      pageTitle="Media Library | Cairn Studio"
      subtitle="Upload images and charity documents, manage WCAG alt text, and generate WebP resized URLs."
    >
      <div className="stack-lg">
        {/* Upload Dropzone */}
        {canWrite ? (
          <section
            aria-label="Upload media files"
            className={`dropzone${dragOver ? ' dropzone--active' : ''}`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragOver(true);
            }}
            onDragLeave={() => setDragOver(false)}
            onDrop={(e) => {
              e.preventDefault();
              setDragOver(false);
              if (e.dataTransfer.files.length > 0) {
                void handleFilesSelected(e.dataTransfer.files);
              }
            }}
          >
            <IconUpload size={26} />
            <div>
              <strong>Drop images or PDFs here to upload</strong>
              <p className="small-text muted" style={{ margin: '0.2rem 0 0' }}>
                Supports JPEG, PNG, WebP, AVIF, GIF, SVG, PDF, CSV, and Office files (up to 15 MB).
                Images without alt text prompt immediately for WCAG 2.1 AA compliance.
              </p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              multiple
              accept="image/*,application/pdf,.csv,.docx,.xlsx,.pptx"
              className="visually-hidden"
              id={`${idPrefix}-upload-input`}
              onChange={(e) => {
                if (e.target.files && e.target.files.length > 0) {
                  void handleFilesSelected(e.target.files);
                  e.target.value = '';
                }
              }}
            />
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={() => fileInputRef.current?.click()}
            >
              <IconUpload size={15} />
              <span>Choose Files</span>
            </button>
          </section>
        ) : null}

        {/* Active Upload Progress List */}
        {uploadQueue.length > 0 ? (
          <section className="card stack-sm" aria-label="Upload progress">
            <div className="row-between">
              <strong className="small-text">Recent Uploads</strong>
              <button
                type="button"
                className="btn btn-ghost btn-sm"
                onClick={() => setUploadQueue([])}
              >
                Clear
              </button>
            </div>
            {uploadQueue.map((item) => (
              <div key={item.id} className="stack-sm" style={{ gap: '0.25rem' }}>
                <div className="row-between small-text">
                  <span>{item.filename}</span>
                  <span className="muted">
                    {item.status === 'done'
                      ? 'Uploaded'
                      : item.status === 'error'
                        ? item.error
                        : `${item.progress}%`}
                  </span>
                </div>
                {item.status === 'uploading' ? (
                  <progress className="cairn-progress" max={100} value={item.progress} />
                ) : null}
              </div>
            ))}
          </section>
        ) : null}

        {/* Filter Bar */}
        <search className="filter-bar" aria-label="Filter media library">
          <div className="field" style={{ flex: '2 1 220px' }}>
            <label htmlFor={`${idPrefix}-search`} className="field-label">
              Search Media
            </label>
            <input
              id={`${idPrefix}-search`}
              type="search"
              className="field-control"
              placeholder="Search filename, title, or description…"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
            />
          </div>
          <div className="field" style={{ flex: '1 1 160px' }}>
            <label htmlFor={`${idPrefix}-mime`} className="field-label">
              File Type
            </label>
            <select
              id={`${idPrefix}-mime`}
              className="field-control"
              value={mimeFilter}
              onChange={(e) => {
                setMimeFilter(e.target.value);
                setSkip(0);
              }}
            >
              <option value="">All files</option>
              <option value="image/*">Images only</option>
              <option value="application/pdf">PDF documents</option>
            </select>
          </div>
          <div>
            <button
              type="button"
              className={missingAltOnly ? 'btn btn-primary' : 'btn btn-secondary'}
              aria-pressed={missingAltOnly}
              onClick={toggleMissingAltFilter}
            >
              <IconAlert size={15} />
              <span>Missing Alt Text ({missingAltCount})</span>
            </button>
          </div>
        </search>

        {error ? (
          <div className="banner banner-danger" role="alert">
            <div className="banner-content">{error}</div>
          </div>
        ) : null}

        {/* Asset Grid */}
        {loading ? (
          <div className="empty-state" role="status">
            <div className="spinner" aria-hidden="true" />
            <p className="muted">Loading media assets…</p>
          </div>
        ) : items.length === 0 ? (
          <div className="empty-state">
            <p className="muted">
              {missingAltOnly
                ? 'Great news — zero images are missing alt text!'
                : 'No media assets found.'}
            </p>
          </div>
        ) : (
          <div className="media-grid">
            {items.map((asset) => {
              const isImg = asset.mimeType.startsWith('image/');
              const thumbSrc = isRasterImageMime(asset.mimeType)
                ? `${asset.url}?w=400&h=300&fit=cover&fm=webp&q=80`
                : asset.url;
              return (
                <button
                  key={asset.id}
                  type="button"
                  className="media-card"
                  style={{ padding: 0, cursor: 'pointer' }}
                  onClick={() => openAssetDetail(asset)}
                >
                  <div className="media-thumb">
                    {isImg ? (
                      <img
                        src={thumbSrc}
                        alt={asset.altText[defaultLocale] || ''}
                        loading="lazy"
                      />
                    ) : (
                      <div className="stack-sm" style={{ alignItems: 'center' }}>
                        <IconFile size={34} />
                        <span className="xs-text muted mono">
                          {asset.mimeType.split('/').pop()?.toUpperCase()}
                        </span>
                      </div>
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

        {total > PAGE_SIZE ? (
          <div className="row-between">
            <span className="small-text muted">
              Showing {skip + 1}–{Math.min(total, skip + items.length)} of {total}
            </span>
            <div className="row">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={skip === 0}
                onClick={() => setSkip((s) => Math.max(0, s - PAGE_SIZE))}
              >
                Previous
              </button>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                disabled={skip + PAGE_SIZE >= total}
                onClick={() => setSkip((s) => s + PAGE_SIZE)}
              >
                Next
              </button>
            </div>
          </div>
        ) : null}
      </div>

      {/* Asset Detail, Metadata & Live WebP Transform Previewer Dialog */}
      <ModalDialog
        open={selectedAsset !== null}
        onClose={() => setSelectedAsset(null)}
        title={selectedAsset?.title || selectedAsset?.filename || 'Asset Details'}
        description={
          selectedAsset
            ? `${selectedAsset.filename} · ${selectedAsset.mimeType} · ${formatBytes(selectedAsset.sizeBytes)}${selectedAsset.width && selectedAsset.height ? ` · ${selectedAsset.width}×${selectedAsset.height}` : ''}`
            : undefined
        }
        size="lg"
      >
        {selectedAsset ? (
          <div className="stack-lg">
            {wcagPromptBanner && selectedAsset.mimeType.startsWith('image/') ? (
              <div className="banner banner-warning" role="alert">
                <span className="banner-icon">
                  <IconAlert size={18} />
                </span>
                <div className="banner-content">
                  <span className="banner-title">WCAG Alt Text Recommended</span> — Add a brief
                  description of this image below so visually impaired readers can understand it, or
                  mark it as decorative.
                </div>
              </div>
            ) : null}

            {/* Metadata & Localized Alt-Text Form */}
            <form onSubmit={(e) => void handleSaveMetadata(e)} className="stack">
              {metaError ? (
                <div className="banner banner-danger" role="alert">
                  <div className="banner-content">{metaError}</div>
                </div>
              ) : null}
              {metaNotice ? (
                <div className="banner banner-success" role="status">
                  <span className="banner-icon">
                    <IconCheck size={16} />
                  </span>
                  <div className="banner-content">{metaNotice}</div>
                </div>
              ) : null}

              <div className="form-grid-2">
                <div className="field">
                  <label htmlFor={`${idPrefix}-m-title`} className="field-label">
                    Title
                  </label>
                  <input
                    id={`${idPrefix}-m-title`}
                    type="text"
                    className="field-control"
                    disabled={!canWrite}
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor={`${idPrefix}-m-desc`} className="field-label">
                    Description / Credit
                  </label>
                  <input
                    id={`${idPrefix}-m-desc`}
                    type="text"
                    className="field-control"
                    disabled={!canWrite}
                    value={editDesc}
                    onChange={(e) => setEditDesc(e.target.value)}
                  />
                </div>
              </div>

              {selectedAsset.mimeType.startsWith('image/') ? (
                <div className="stack-sm">
                  <label className="check-row">
                    <input
                      type="checkbox"
                      checked={editDecorative}
                      disabled={!canWrite}
                      onChange={(e) => setEditDecorative(e.target.checked)}
                    />
                    <span>Decorative image (exempt from WCAG alt text)</span>
                  </label>

                  {spaceLocales.map((loc) => (
                    <div key={loc} className="field">
                      <label htmlFor={`${idPrefix}-alt-${loc}`} className="field-label">
                        Alt Text (<code>{loc}</code>)
                      </label>
                      <textarea
                        id={`${idPrefix}-alt-${loc}`}
                        className="field-control"
                        rows={2}
                        disabled={!canWrite || editDecorative}
                        value={editAltMap[loc] ?? ''}
                        onChange={(e) =>
                          setEditAltMap((prev) => ({ ...prev, [loc]: e.target.value }))
                        }
                        placeholder={`Accessible description in ${loc}…`}
                      />
                    </div>
                  ))}
                </div>
              ) : null}

              <div className="row-between">
                <span className="xs-text muted">
                  Uploaded {formatDateTime(selectedAsset.createdAt)}
                </span>
                <div className="row">
                  {canDelete ? (
                    <button
                      type="button"
                      className="btn btn-danger-outline btn-sm"
                      onClick={() => setDeletingAsset(selectedAsset)}
                    >
                      <IconTrash size={14} />
                      <span>Delete Asset</span>
                    </button>
                  ) : null}
                  {canWrite ? (
                    <button
                      type="submit"
                      className="btn btn-primary btn-sm"
                      disabled={savingMeta}
                      aria-busy={savingMeta ? 'true' : undefined}
                    >
                      {savingMeta ? 'Saving…' : 'Save Metadata'}
                    </button>
                  ) : null}
                </div>
              </div>
            </form>

            {/* Live WebP / Resize URL Previewer (raster images only!) */}
            {isRasterImageMime(selectedAsset.mimeType) ? (
              <section className="card-stone stack">
                <h3 style={{ margin: 0 }}>On-the-Fly WebP &amp; Resize URL Previewer</h3>
                <div className="form-grid-2">
                  <div className="field">
                    <label htmlFor={`${idPrefix}-tx-w`} className="field-label">
                      Width (16–2400 px)
                    </label>
                    <input
                      id={`${idPrefix}-tx-w`}
                      type="number"
                      min={16}
                      max={2400}
                      className="field-control"
                      value={txWidth}
                      onChange={(e) => setTxWidth(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-tx-h`} className="field-label">
                      Height (optional)
                    </label>
                    <input
                      id={`${idPrefix}-tx-h`}
                      type="number"
                      min={16}
                      max={2400}
                      className="field-control"
                      placeholder="Auto"
                      value={txHeight}
                      onChange={(e) => setTxHeight(e.target.value)}
                    />
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-tx-fm`} className="field-label">
                      Format
                    </label>
                    <select
                      id={`${idPrefix}-tx-fm`}
                      className="field-control"
                      value={txFormat}
                      onChange={(e) =>
                        setTxFormat(e.target.value as 'webp' | 'avif' | 'jpeg' | 'png')
                      }
                    >
                      <option value="webp">WebP (recommended)</option>
                      <option value="avif">AVIF</option>
                      <option value="jpeg">JPEG</option>
                      <option value="png">PNG</option>
                    </select>
                  </div>
                  <div className="field">
                    <label htmlFor={`${idPrefix}-tx-fit`} className="field-label">
                      Fit &amp; Quality ({txQuality})
                    </label>
                    <div className="row">
                      <select
                        id={`${idPrefix}-tx-fit`}
                        className="field-control"
                        style={{ flex: 1 }}
                        value={txFit}
                        onChange={(e) =>
                          setTxFit(
                            e.target.value as 'cover' | 'contain' | 'inside' | 'outside',
                          )
                        }
                      >
                        <option value="cover">cover</option>
                        <option value="contain">contain</option>
                        <option value="inside">inside</option>
                        <option value="outside">outside</option>
                      </select>
                      <input
                        type="number"
                        aria-label="Image quality 10 to 100"
                        min={10}
                        max={100}
                        className="field-control"
                        style={{ maxInlineSize: '90px' }}
                        value={txQuality}
                        onChange={(e) => setTxQuality(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                <div
                  style={{
                    backgroundColor: 'var(--color-paper)',
                    border: '1px solid var(--color-border)',
                    borderRadius: 'var(--radius-sm)',
                    padding: '0.75rem',
                    textAlign: 'center',
                  }}
                >
                  <img
                    src={buildTransformUrl(selectedAsset, false)}
                    alt={selectedAsset.altText[defaultLocale] || selectedAsset.filename}
                    style={{ maxInlineSize: '100%', maxBlockSize: '260px', borderRadius: '4px' }}
                  />
                </div>

                <div className="row-between">
                  <code className="xs-text" style={{ wordBreak: 'break-all', flex: 1 }}>
                    {buildTransformUrl(selectedAsset, true)}
                  </code>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void copyUrl(buildTransformUrl(selectedAsset, true))}
                  >
                    <IconCopy size={14} />
                    <span>Copy URL</span>
                  </button>
                </div>
              </section>
            ) : (
              <section className="card-stone row-between">
                <div>
                  <strong className="small-text">Direct Asset URL</strong>
                  <p className="xs-text muted mono" style={{ margin: '0.2rem 0 0' }}>
                    {buildTransformUrl(selectedAsset, true)}
                  </p>
                </div>
                <div className="row">
                  <a
                    href={selectedAsset.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn btn-secondary btn-sm"
                  >
                    Open File
                  </a>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() => void copyUrl(buildTransformUrl(selectedAsset, true))}
                  >
                    <IconCopy size={14} />
                    <span>Copy URL</span>
                  </button>
                </div>
              </section>
            )}
          </div>
        ) : null}
      </ModalDialog>

      <ConfirmDialog
        open={deletingAsset !== null}
        onClose={() => setDeletingAsset(null)}
        onConfirm={handleDeleteAsset}
        title="Delete Media Asset"
        confirmLabel="Delete Permanently"
        busy={deletingBusy}
        message={
          deletingAsset ? (
            <p style={{ margin: 0 }}>
              Permanently delete <strong>{deletingAsset.filename}</strong>? Any published entries
              referencing this file will lose its media asset.
            </p>
          ) : null
        }
      />
    </AppShell>
  );
}
