import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { REGULATOR_INFO } from '@cairn-cms/shared';
import { AppShell } from '../components/AppShell';
import { BlueprintsDialog } from '../components/BlueprintsDialog';
import { DataTable, type DataTableColumn } from '../components/DataTable';
import { IconPlus, IconSparkle, IconUpload } from '../components/Icons';
import { StatusPill } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { formatBytes, formatDateTime } from '../lib/format';
import type { AdminEntryDTO, SpaceStatsDTO } from '../lib/types';

function progressClass(used: number, limit: number): string {
  if (limit <= 0) return 'cairn-progress';
  const ratio = used / limit;
  if (ratio >= 0.95) return 'cairn-progress cairn-progress--danger';
  if (ratio >= 0.8) return 'cairn-progress cairn-progress--warn';
  return 'cairn-progress';
}

export function DashboardPage() {
  const { activeSpace, can, spaceReadOnly } = useAuth();
  const [stats, setStats] = useState<SpaceStatsDTO | null>(null);
  const [recentEntries, setRecentEntries] = useState<AdminEntryDTO[]>([]);
  const [scheduledEntries, setScheduledEntries] = useState<AdminEntryDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [blueprintsOpen, setBlueprintsOpen] = useState(false);

  const spaceSlug = activeSpace?.slug ?? '';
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

  useEffect(() => {
    setBlueprintsOpen(false);
  }, [spaceSlug]);

  const loadDashboard = useCallback(async () => {
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    const seq = ++loadSeqRef.current;
    setStats(null);
    setRecentEntries([]);
    setScheduledEntries([]);
    setLoading(true);
    setError(null);
    try {
      const [statsRes, entriesRes] = await Promise.all([
        apiFetch<SpaceStatsDTO>(`/api/admin/spaces/${encodeURIComponent(targetSpace)}/stats`),
        apiFetch<{ items: AdminEntryDTO[] }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries?limit=50&skip=0`,
        ),
      ]);
      if (
        !mountedRef.current ||
        loadSeqRef.current !== seq ||
        activeSpaceRef.current !== targetSpace
      ) {
        return;
      }
      setStats(statsRes);
      setRecentEntries(entriesRes.items.slice(0, 8));
      setScheduledEntries(
        entriesRes.items.filter((e) => Boolean(e.scheduledPublishAt || e.scheduledUnpublishAt)),
      );
    } catch (err) {
      if (
        !mountedRef.current ||
        loadSeqRef.current !== seq ||
        activeSpaceRef.current !== targetSpace
      ) {
        return;
      }
      setStats(null);
      setRecentEntries([]);
      setScheduledEntries([]);
      setError(err instanceof Error ? err.message : 'Unable to load dashboard overview.');
    } finally {
      if (
        mountedRef.current &&
        loadSeqRef.current === seq &&
        activeSpaceRef.current === targetSpace
      ) {
        setLoading(false);
      }
    }
  }, [spaceSlug]);

  useEffect(() => {
    void loadDashboard();
  }, [loadDashboard]);

  if (!activeSpace) return null;

  const regulatorLabel = activeSpace.regulator
    ? REGULATOR_INFO[activeSpace.regulator]?.id.toUpperCase()
    : null;

  const subtitleParts = [
    activeSpace.charityNumber
      ? `${activeSpace.charityNumber}${regulatorLabel ? ` · ${regulatorLabel}` : ''}`
      : null,
    `Locales: ${activeSpace.locales.join(', ')}`,
  ].filter(Boolean);

  const entryColumns: DataTableColumn<AdminEntryDTO>[] = [
    {
      key: 'title',
      header: 'Entry',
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
    {
      key: 'type',
      header: 'Content Type',
      render: (row) => <span>{row.contentTypeName}</span>,
    },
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
        </div>
      ),
    },
    {
      key: 'updated',
      header: 'Updated',
      align: 'end',
      render: (row) => <span className="small-text muted">{formatDateTime(row.updatedAt)}</span>,
    },
  ];

  return (
    <AppShell
      title={activeSpace.name}
      pageTitle="Dashboard | Cairn Studio"
      subtitle={subtitleParts.join(' · ')}
      actions={
        <>
          {can('blueprints.install') && !spaceReadOnly ? (
            <button
              type="button"
              className={
                stats && stats.contentTypesCount === 0 ? 'btn btn-primary' : 'btn btn-secondary'
              }
              onClick={() => setBlueprintsOpen(true)}
            >
              <IconSparkle size={16} />
              <span>UK Charity Blueprints</span>
            </button>
          ) : null}
          {can('assets.write') && !spaceReadOnly ? (
            <Link to="/media" className="btn btn-secondary">
              <IconUpload size={16} />
              <span>Upload Media</span>
            </Link>
          ) : null}
          {can('entries.write') && !spaceReadOnly && (!stats || stats.contentTypesCount > 0) ? (
            <Link to="/entries" className="btn btn-primary">
              <IconPlus size={16} />
              <span>Manage Entries</span>
            </Link>
          ) : null}
        </>
      }
    >
      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginBlockEnd: '1rem' }}>
          <div className="banner-content">{error}</div>
        </div>
      ) : null}

      {loading && !stats ? (
        <div className="empty-state" role="status">
          <div className="spinner" aria-hidden="true" />
          <p className="muted">Loading space overview…</p>
        </div>
      ) : stats ? (
        <div className="stack-lg">
          {stats.contentTypesCount === 0 && can('blueprints.install') && !spaceReadOnly ? (
            <div className="banner banner-info">
              <div className="banner-content row-between">
                <div>
                  <span className="banner-title">Start quickly with UK Charity Blueprints</span>
                  <p className="small-text" style={{ margin: '0.2rem 0 0' }}>
                    Install ready-made schemas for Organisation Profile, Events, News, Appeals,
                    Support Services, Trustees, and Policies in one click.
                  </p>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setBlueprintsOpen(true)}
                >
                  Open Blueprints Gallery
                </button>
              </div>
            </div>
          ) : null}

          <section aria-label="Key metrics" className="kpi-grid">
            <Link to="/content-types" className="kpi-card">
              <span className="kpi-label">Content Types</span>
              <span className="kpi-value">{stats.contentTypesCount}</span>
              <span className="kpi-meta">Structured schemas</span>
            </Link>

            <Link to="/entries" className="kpi-card">
              <span className="kpi-label">Entries</span>
              <span className="kpi-value">{stats.entries.total}</span>
              <span className="kpi-meta">
                {stats.entries.published} published · {stats.entries.draft} draft
                {stats.entries.archived > 0 ? ` · ${stats.entries.archived} archived` : ''}
              </span>
            </Link>

            <Link to="/media" className="kpi-card">
              <span className="kpi-label">Media Assets</span>
              <span className="kpi-value">{stats.assets.total}</span>
              <span className="kpi-meta">{stats.assets.images} images</span>
            </Link>

            <Link
              to={stats.assets.missingAltText > 0 ? '/media?missingAlt=true' : '/media'}
              className="kpi-card"
            >
              <span className="kpi-label">WCAG Alt-Text</span>
              <span className="kpi-value">
                {stats.assets.missingAltText === 0 ? '100%' : stats.assets.missingAltText}
              </span>
              <span className="kpi-meta">
                {stats.assets.missingAltText === 0 ? (
                  <StatusPill tone="wcag-pass" label="All images described" />
                ) : (
                  <StatusPill
                    tone="missing-alt"
                    label={`${stats.assets.missingAltText} missing alt text`}
                  />
                )}
              </span>
            </Link>

            <div className="kpi-card">
              <span className="kpi-label">Scheduled</span>
              <span className="kpi-value">{stats.entries.scheduled}</span>
              <span className="kpi-meta">Upcoming publish / unpublish</span>
            </div>
          </section>

          <div className="two-col-layout">
            <section className="stack">
              <DataTable
                caption="Recent Entries"
                columns={entryColumns}
                rows={recentEntries}
                getRowKey={(r) => r.id}
                emptyState={
                  <div className="empty-state">
                    <p className="muted">No entries have been created in this space yet.</p>
                    {can('entries.write') && !spaceReadOnly ? (
                      <Link to="/entries" className="btn btn-primary btn-sm">
                        Create Your First Entry
                      </Link>
                    ) : null}
                  </div>
                }
              />
            </section>

            <aside className="stack">
              <section className="card stack-sm" aria-label="Upcoming scheduled entries">
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Upcoming Scheduled</h2>
                {scheduledEntries.length === 0 ? (
                  <p className="small-text muted" style={{ margin: 0 }}>
                    No entries are currently scheduled for automatic publish or unpublish.
                  </p>
                ) : (
                  <ul className="revision-list">
                    {scheduledEntries.map((entry) => (
                      <li key={entry.id} className="revision-item">
                        <Link
                          to={`/entries/${encodeURIComponent(entry.contentTypeApiId)}/${encodeURIComponent(entry.id)}`}
                          style={{ fontWeight: 600 }}
                        >
                          {entry.displayValue}
                        </Link>
                        {entry.scheduledPublishAt ? (
                          <span className="xs-text muted">
                            Publish: {formatDateTime(entry.scheduledPublishAt)}
                          </span>
                        ) : null}
                        {entry.scheduledUnpublishAt ? (
                          <span className="xs-text muted">
                            Unpublish: {formatDateTime(entry.scheduledUnpublishAt)}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                )}
              </section>

              <section className="card stack" aria-label="Space quotas">
                <h2 style={{ margin: 0, fontSize: '1.1rem' }}>Space Quotas</h2>

                <div className="stack-sm">
                  <div className="row-between small-text">
                    <span>Entries</span>
                    <span className="mono">
                      {stats.quotas.entries.used} / {stats.quotas.entries.limit}
                    </span>
                  </div>
                  <progress
                    className={progressClass(
                      stats.quotas.entries.used,
                      stats.quotas.entries.limit,
                    )}
                    value={stats.quotas.entries.used}
                    max={Math.max(1, stats.quotas.entries.limit)}
                  />
                </div>

                <div className="stack-sm">
                  <div className="row-between small-text">
                    <span>Media Storage</span>
                    <span className="mono">
                      {formatBytes(stats.quotas.storageBytes.used)} /{' '}
                      {formatBytes(stats.quotas.storageBytes.limit)}
                    </span>
                  </div>
                  <progress
                    className={progressClass(
                      stats.quotas.storageBytes.used,
                      stats.quotas.storageBytes.limit,
                    )}
                    value={stats.quotas.storageBytes.used}
                    max={Math.max(1, stats.quotas.storageBytes.limit)}
                  />
                </div>

                <div className="stack-sm">
                  <div className="row-between small-text">
                    <span>API Requests ({stats.quotas.apiRequestsMonthly.yearMonth})</span>
                    <span className="mono">
                      {stats.quotas.apiRequestsMonthly.used.toLocaleString('en-GB')} /{' '}
                      {stats.quotas.apiRequestsMonthly.limit.toLocaleString('en-GB')}
                    </span>
                  </div>
                  <progress
                    className={progressClass(
                      stats.quotas.apiRequestsMonthly.used,
                      stats.quotas.apiRequestsMonthly.limit,
                    )}
                    value={stats.quotas.apiRequestsMonthly.used}
                    max={Math.max(1, stats.quotas.apiRequestsMonthly.limit)}
                  />
                  <span className="xs-text muted">
                    Delivery: {stats.quotas.apiRequestsMonthly.delivery.toLocaleString('en-GB')} ·
                    Preview: {stats.quotas.apiRequestsMonthly.preview.toLocaleString('en-GB')}
                  </span>
                </div>
              </section>
            </aside>
          </div>
        </div>
      ) : null}

      <BlueprintsDialog
        open={blueprintsOpen}
        onClose={() => setBlueprintsOpen(false)}
        spaceSlug={spaceSlug}
        canInstall={can('blueprints.install') && !spaceReadOnly}
        onInstalled={() => void loadDashboard()}
      />
    </AppShell>
  );
}
