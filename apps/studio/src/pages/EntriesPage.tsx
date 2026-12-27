import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { DataTable, type DataTableColumn } from '../components/DataTable';
import { IconPencil, IconPlus } from '../components/Icons';
import { ModalDialog } from '../components/ModalDialog';
import { StatusPill } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatDateTime } from '../lib/format';
import type { AccessibilityAuditDTO, AdminEntryDTO, ContentTypeDTO } from '../lib/types';

const PAGE_SIZE = 20;

export function EntriesPage() {
  const { typeSlug } = useParams<{ typeSlug?: string }>();
  const { activeSpace, can, spaceReadOnly } = useAuth();
  const navigate = useNavigate();

  const spaceSlug = activeSpace?.slug ?? '';
  const canWrite = can('entries.write') && !spaceReadOnly;

  const [contentTypes, setContentTypes] = useState<ContentTypeDTO[]>([]);
  const [entries, setEntries] = useState<AdminEntryDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [skip, setSkip] = useState(0);
  const [missingAltEntryIds, setMissingAltEntryIds] = useState<Set<string>>(new Set());

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQuery, setDebouncedQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [newPickerOpen, setNewPickerOpen] = useState(false);

  const mountedRef = useRef(true);
  const activeSpaceRef = useRef(spaceSlug);
  activeSpaceRef.current = spaceSlug;
  const typesCacheRef = useRef<{ spaceSlug: string; items: ContentTypeDTO[] }>({
    spaceSlug: '',
    items: [],
  });
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const searchId = useId();
  const statusId = useId();

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim());
      setSkip(0);
    }, 280);
    return () => window.clearTimeout(timer);
  }, [searchInput]);

  useEffect(() => {
    setSkip(0);
  }, [typeSlug, statusFilter]);

  // Immediately clear stale cross-space state whenever the active space changes
  useEffect(() => {
    loadSeqRef.current += 1;
    typesCacheRef.current = { spaceSlug: '', items: [] };
    setContentTypes([]);
    setEntries([]);
    setTotal(0);
    setSkip(0);
    setMissingAltEntryIds(new Set());
    setNewPickerOpen(false);
    setError(null);
    setLoading(true);
  }, [spaceSlug]);

  const loadContentTypesAndAudit = useCallback(async (targetSpace: string) => {
    if (!targetSpace) return [];
    const [ctRes, auditRes] = await Promise.all([
      apiFetch<{ items: ContentTypeDTO[] }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types`,
      ),
      apiFetch<AccessibilityAuditDTO>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/accessibility/audit`,
      ).catch(() => null),
    ]);
    if (!mountedRef.current || activeSpaceRef.current !== targetSpace) {
      return [];
    }
    typesCacheRef.current = { spaceSlug: targetSpace, items: ctRes.items };
    setContentTypes(ctRes.items);
    setMissingAltEntryIds(
      auditRes ? new Set(auditRes.affectedEntries.map((a) => a.entryId)) : new Set(),
    );
    return ctRes.items;
  }, []);

  const loadEntries = useCallback(async () => {
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const types =
        typesCacheRef.current.spaceSlug === targetSpace
          ? typesCacheRef.current.items
          : await loadContentTypesAndAudit(targetSpace);
      if (!mountedRef.current || loadSeqRef.current !== seq || activeSpaceRef.current !== targetSpace) {
        return;
      }
      const activeType = typeSlug ? types.find((t) => t.apiId === typeSlug) : undefined;

      // Singleton auto-routing on /entries/:typeSlug
      if (activeType?.isSingleton && !debouncedQuery && !statusFilter) {
        const res = await apiFetch<{ items: AdminEntryDTO[] }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries?contentType=${encodeURIComponent(activeType.apiId)}&limit=20&skip=0`,
        );
        if (!mountedRef.current || loadSeqRef.current !== seq || activeSpaceRef.current !== targetSpace) {
          return;
        }
        const activeEntry = res.items.find((e) => e.status !== 'archived');
        if (activeEntry) {
          navigate(
            `/entries/${encodeURIComponent(activeType.apiId)}/${encodeURIComponent(activeEntry.id)}`,
            { replace: true },
          );
          return;
        }
        if (res.items.length === 0 && canWrite) {
          navigate(`/entries/${encodeURIComponent(activeType.apiId)}/new`, { replace: true });
          return;
        }
        setEntries(res.items);
        setTotal(res.items.length);
        setLoading(false);
        return;
      }

      const params = new URLSearchParams({
        limit: String(PAGE_SIZE),
        skip: String(skip),
      });
      if (typeSlug) params.set('contentType', typeSlug);
      if (statusFilter) params.set('status', statusFilter);
      if (debouncedQuery) params.set('q', debouncedQuery);

      const res = await apiFetch<{ items: AdminEntryDTO[]; total: number }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries?${params.toString()}`,
      );
      if (!mountedRef.current || loadSeqRef.current !== seq || activeSpaceRef.current !== targetSpace) {
        return;
      }
      setEntries(res.items);
      setTotal(res.total);
    } catch (err) {
      if (!mountedRef.current || loadSeqRef.current !== seq || activeSpaceRef.current !== targetSpace) {
        return;
      }
      setEntries([]);
      setTotal(0);
      setError(err instanceof Error ? err.message : 'Unable to load entries.');
    } finally {
      if (mountedRef.current && loadSeqRef.current === seq && activeSpaceRef.current === targetSpace) {
        setLoading(false);
      }
    }
  }, [
    spaceSlug,
    loadContentTypesAndAudit,
    typeSlug,
    debouncedQuery,
    statusFilter,
    skip,
    canWrite,
    navigate,
  ]);

  useEffect(() => {
    void loadEntries();
  }, [loadEntries]);

  const activeType = typeSlug ? contentTypes.find((t) => t.apiId === typeSlug) : undefined;
  const pageHeading = activeType ? activeType.name : 'Entries';

  const columns: DataTableColumn<AdminEntryDTO>[] = [
    {
      key: 'title',
      header: 'Title',
      isRowHeader: true,
      render: (row) => (
        <div className="stack-sm" style={{ gap: '0.15rem' }}>
          <Link
            to={`/entries/${encodeURIComponent(row.contentTypeApiId)}/${encodeURIComponent(row.id)}`}
            style={{ fontWeight: 600 }}
          >
            {row.displayValue}
          </Link>
          {row.slug ? <span className="xs-text muted mono">{row.slug}</span> : null}
        </div>
      ),
    },
    ...(!typeSlug
      ? [
          {
            key: 'type',
            header: 'Content Type',
            render: (row: AdminEntryDTO) => (
              <Link to={`/entries/${encodeURIComponent(row.contentTypeApiId)}`}>
                {row.contentTypeName}
              </Link>
            ),
          },
        ]
      : []),
    {
      key: 'status',
      header: 'Status',
      render: (row) => (
        <div className="row" style={{ gap: '0.35rem' }}>
          <StatusPill
            tone={
              row.status === 'published' && row.hasUnpublishedChanges ? 'changed' : row.status
            }
            label={
              row.status === 'published' && row.hasUnpublishedChanges
                ? 'Published · Changed'
                : undefined
            }
          />
          {row.scheduledPublishAt || row.scheduledUnpublishAt ? (
            <StatusPill tone="scheduled" />
          ) : null}
          {missingAltEntryIds.has(row.id) ? <StatusPill tone="missing-alt" /> : null}
        </div>
      ),
    },
    {
      key: 'updated',
      header: 'Updated',
      render: (row) => <span className="small-text muted">{formatDateTime(row.updatedAt)}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'end',
      render: (row) => (
        <Link
          to={`/entries/${encodeURIComponent(row.contentTypeApiId)}/${encodeURIComponent(row.id)}`}
          className="btn btn-secondary btn-sm"
        >
          <IconPencil size={14} />
          <span>{canWrite ? 'Edit' : 'View'}</span>
        </Link>
      ),
    },
  ];

  const showingStart = total === 0 ? 0 : skip + 1;
  const showingEnd = Math.min(total, skip + entries.length);

  return (
    <AppShell
      title={pageHeading}
      pageTitle={`${pageHeading} | Cairn Studio`}
      subtitle={
        activeType?.description ??
        'Create, translate, review, schedule, and publish content across your charity space.'
      }
      actions={
        canWrite && contentTypes.length > 0 ? (
          activeType ? (
            <Link
              to={`/entries/${encodeURIComponent(activeType.apiId)}/new`}
              className="btn btn-primary"
            >
              <IconPlus size={16} />
              <span>New {activeType.name}</span>
            </Link>
          ) : (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setNewPickerOpen(true)}
            >
              <IconPlus size={16} />
              <span>New Entry</span>
            </button>
          )
        ) : null
      }
    >
      {/* Content Type Quick Tabs */}
      {contentTypes.length > 0 ? (
        <nav aria-label="Filter by content type" className="tab-list">
          <Link
            to="/entries"
            className="tab-btn"
            aria-current={!typeSlug ? 'page' : undefined}
            style={{ textDecoration: 'none' }}
          >
            All Types
          </Link>
          {contentTypes.map((ct) => (
            <Link
              key={ct.id}
              to={`/entries/${encodeURIComponent(ct.apiId)}`}
              className="tab-btn"
              aria-current={typeSlug === ct.apiId ? 'page' : undefined}
              style={{ textDecoration: 'none' }}
            >
              <span>{ct.name}</span>
              {ct.isSingleton ? <span className="xs-text muted">(1)</span> : null}
            </Link>
          ))}
        </nav>
      ) : null}

      <search className="filter-bar" aria-label="Filter entries">
        <div className="field" style={{ flex: '2 1 240px' }}>
          <label htmlFor={searchId} className="field-label">
            Search
          </label>
          <input
            id={searchId}
            type="search"
            className="field-control"
            placeholder="Search by title, slug, or body text…"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
          />
        </div>
        <div className="field" style={{ flex: '1 1 160px' }}>
          <label htmlFor={statusId} className="field-label">
            Status
          </label>
          <select
            id={statusId}
            className="field-control"
            value={statusFilter}
            onChange={(e) => setStatusFilter(e.target.value)}
          >
            <option value="">All statuses</option>
            <option value="published">Published</option>
            <option value="draft">Draft</option>
            <option value="archived">Archived</option>
          </select>
        </div>
      </search>

      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginBlockEnd: '1rem' }}>
          <div className="banner-content">{error}</div>
        </div>
      ) : null}

      <DataTable
        caption={activeType ? `${activeType.name} entries` : 'All space entries'}
        hideCaptionVisually
        loading={loading}
        columns={columns}
        rows={entries}
        getRowKey={(r) => r.id}
        emptyState={
          <div className="empty-state">
            <p className="muted">
              {contentTypes.length === 0
                ? 'Install UK Charity Blueprints or create a Content Type before adding entries.'
                : activeType?.isSingleton
                  ? `No ${activeType.name} entry has been created yet.`
                  : 'No entries match your current filter.'}
            </p>
            {contentTypes.length === 0 ? (
              <Link to="/content-types" className="btn btn-primary btn-sm">
                Go to Content Types
              </Link>
            ) : canWrite && activeType ? (
              <Link
                to={`/entries/${encodeURIComponent(activeType.apiId)}/new`}
                className="btn btn-primary btn-sm"
              >
                Create {activeType.name}
              </Link>
            ) : null}
          </div>
        }
      />

      {total > PAGE_SIZE ? (
        <div className="row-between" style={{ marginBlockStart: '1rem' }}>
          <span className="small-text muted">
            Showing {showingStart}–{showingEnd} of {total}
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

      <ModalDialog
        open={newPickerOpen}
        onClose={() => setNewPickerOpen(false)}
        title="Choose Content Type"
        description="Select which type of charity entry you want to create."
        size="md"
      >
        <div className="card-grid">
          {contentTypes.map((ct) => (
            <button
              key={ct.id}
              type="button"
              className="card stack-sm"
              style={{ cursor: 'pointer', textAlign: 'start' }}
              onClick={() => {
                setNewPickerOpen(false);
                navigate(
                  ct.isSingleton
                    ? `/entries/${encodeURIComponent(ct.apiId)}`
                    : `/entries/${encodeURIComponent(ct.apiId)}/new`,
                );
              }}
            >
              <div className="row-between">
                <strong>{ct.name}</strong>
                {ct.isSingleton ? <span className="badge badge--heather">Singleton</span> : null}
              </div>
              {ct.description ? (
                <span className="xs-text muted">{ct.description}</span>
              ) : null}
            </button>
          ))}
        </div>
      </ModalDialog>
    </AppShell>
  );
}
