import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { AppShell } from '../components/AppShell';
import { BlueprintsDialog } from '../components/BlueprintsDialog';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DataTable, type DataTableColumn } from '../components/DataTable';
import { IconPencil, IconPlus, IconSparkle, IconTrash } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { useAuth } from '../context/AuthContext';
import { apiFetch, StudioApiError } from '../lib/api';
import type { ContentTypeDTO } from '../lib/types';

export function ContentTypesPage() {
  const { activeSpace, can, spaceReadOnly } = useAuth();
  const { announce } = useLiveAnnouncer();
  const spaceSlug = activeSpace?.slug ?? '';
  const canManageTypes = can('content_types.manage') && !spaceReadOnly;
  const canInstallBlueprints = can('blueprints.install') && !spaceReadOnly;

  const [items, setItems] = useState<ContentTypeDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [blueprintsOpen, setBlueprintsOpen] = useState(false);

  const [deletingType, setDeletingType] = useState<ContentTypeDTO | null>(null);
  const [forceConfirmed, setForceConfirmed] = useState(false);
  const [deletingBusy, setDeletingBusy] = useState(false);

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
    setDeletingType(null);
    setForceConfirmed(false);
    setDeletingBusy(false);
    setBlueprintsOpen(false);
    setError(null);
  }, [spaceSlug]);

  const loadTypes = useCallback(async () => {
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ items: ContentTypeDTO[] }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types`,
      );
      if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
        return;
      }
      setItems(res.items);
    } catch (err) {
      if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
        return;
      }
      setItems([]);
      setError(err instanceof Error ? err.message : 'Unable to load content types.');
    } finally {
      if (loadSeqRef.current === seq && isCurrentSpace(targetSpace)) {
        setLoading(false);
      }
    }
  }, [spaceSlug, isCurrentSpace]);

  useEffect(() => {
    void loadTypes();
  }, [loadTypes]);

  const handleDelete = async () => {
    const targetSpace = spaceSlug;
    const targetType = deletingType;
    if (!targetSpace || !targetType) return;
    if (targetType.spaceId && activeSpace?.id && targetType.spaceId !== activeSpace.id) {
      return;
    }
    const hasEntries = (targetType.entryCount ?? 0) > 0;
    const forceQuery = hasEntries || forceConfirmed ? '?force=true' : '';
    setDeletingBusy(true);
    setError(null);
    try {
      await apiFetch(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types/${encodeURIComponent(targetType.apiId)}${forceQuery}`,
        { method: 'DELETE' },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setItems((prev) => prev.filter((ct) => ct.id !== targetType.id));
      announce(`Deleted content type ${targetType.name}`);
      setDeletingType(null);
      setForceConfirmed(false);
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      if (err instanceof StudioApiError && err.code === 'CONTENT_TYPE_HAS_ENTRIES') {
        const details = err.details as { entryCount?: number } | undefined;
        setDeletingType((prev) =>
          prev ? { ...prev, entryCount: details?.entryCount ?? 1 } : prev,
        );
      } else {
        setError(err instanceof StudioApiError ? err.message : 'Unable to delete content type.');
        setDeletingType(null);
      }
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setDeletingBusy(false);
      }
    }
  };

  const columns: DataTableColumn<ContentTypeDTO>[] = [
    {
      key: 'name',
      header: 'Content Type',
      isRowHeader: true,
      render: (ct) => (
        <div className="stack-sm" style={{ gap: '0.2rem' }}>
          <div className="row" style={{ gap: '0.4rem' }}>
            <Link
              to={`/content-types/${encodeURIComponent(ct.apiId)}`}
              style={{ fontWeight: 600 }}
            >
              {ct.name}
            </Link>
            {ct.isSingleton ? <span className="badge badge--heather">Singleton</span> : null}
            {ct.blueprintId ? <span className="badge badge--moss">UK Blueprint</span> : null}
          </div>
          {ct.description ? (
            <span className="xs-text muted">{ct.description}</span>
          ) : null}
        </div>
      ),
    },
    {
      key: 'apiId',
      header: 'API ID',
      render: (ct) => <code>{ct.apiId}</code>,
    },
    {
      key: 'fields',
      header: 'Fields',
      render: (ct) => <span>{ct.fields.length}</span>,
    },
    {
      key: 'entries',
      header: 'Entries',
      render: (ct) => (
        <Link to={`/entries/${encodeURIComponent(ct.apiId)}`}>
          {ct.entryCount ?? 0} {ct.entryCount === 1 ? 'entry' : 'entries'}
        </Link>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'end',
      render: (ct) => (
        <div className="row" style={{ justifyContent: 'flex-end', gap: '0.4rem' }}>
          <Link
            to={`/content-types/${encodeURIComponent(ct.apiId)}`}
            className="btn btn-secondary btn-sm"
          >
            <IconPencil size={14} />
            <span>{canManageTypes ? 'Edit' : 'Inspect'}</span>
          </Link>
          {canManageTypes ? (
            <button
              type="button"
              className="btn btn-danger-outline btn-sm"
              onClick={() => {
                setForceConfirmed(false);
                setDeletingType(ct);
              }}
            >
              <IconTrash size={14} />
              <span>Delete</span>
            </button>
          ) : null}
        </div>
      ),
    },
  ];

  const deletingCount = deletingType?.entryCount ?? 0;

  return (
    <AppShell
      title="Content Types"
      pageTitle="Content Types | Cairn Studio"
      subtitle="Define structured models for your charity content or install ready-made UK Charity Blueprints."
      actions={
        <>
          {canInstallBlueprints ? (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setBlueprintsOpen(true)}
            >
              <IconSparkle size={16} />
              <span>UK Charity Blueprints</span>
            </button>
          ) : null}
          {canManageTypes ? (
            <Link to="/content-types/new" className="btn btn-primary">
              <IconPlus size={16} />
              <span>New Content Type</span>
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

      <DataTable
        caption="Space Content Types"
        hideCaptionVisually
        loading={loading}
        columns={columns}
        rows={items}
        getRowKey={(ct) => ct.id}
        emptyState={
          <div className="empty-state">
            <h2 style={{ margin: 0 }}>No content types yet</h2>
            <p className="muted" style={{ maxInlineSize: '46ch', margin: 0 }}>
              Install our 7 UK Charity Blueprints in one click or design your own custom content
              models.
            </p>
            <div className="row">
              {canInstallBlueprints ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => setBlueprintsOpen(true)}
                >
                  <IconSparkle size={16} />
                  <span>Install UK Charity Blueprints</span>
                </button>
              ) : null}
              {canManageTypes ? (
                <Link to="/content-types/new" className="btn btn-secondary">
                  Create Custom Type
                </Link>
              ) : null}
            </div>
          </div>
        }
      />

      <BlueprintsDialog
        open={blueprintsOpen}
        onClose={() => setBlueprintsOpen(false)}
        spaceSlug={spaceSlug}
        canInstall={canInstallBlueprints}
        onInstalled={() => void loadTypes()}
      />

      <ConfirmDialog
        open={deletingType !== null}
        onClose={() => {
          setDeletingType(null);
          setForceConfirmed(false);
        }}
        onConfirm={handleDelete}
        title={`Delete ${deletingType?.name ?? 'Content Type'}?`}
        confirmLabel={deletingCount > 0 ? 'Delete Type & All Entries' : 'Delete Content Type'}
        busy={deletingBusy}
        confirmDisabled={deletingCount > 0 && !forceConfirmed}
        message={
          deletingType ? (
            <>
              <p style={{ margin: 0 }}>
                Are you sure you want to permanently delete{' '}
                <strong>{deletingType.name}</strong> (<code>{deletingType.apiId}</code>)?
              </p>
              {deletingCount > 0 ? (
                <div className="banner banner-warning">
                  <div className="banner-content stack-sm">
                    <span>
                      This will permanently delete <strong>{deletingType.name}</strong> AND its{' '}
                      <strong>
                        {deletingCount} {deletingCount === 1 ? 'entry' : 'entries'}
                      </strong>{' '}
                      along with all revision history.
                    </span>
                    <label className="check-row">
                      <input
                        type="checkbox"
                        checked={forceConfirmed}
                        onChange={(e) => setForceConfirmed(e.target.checked)}
                      />
                      <span>
                        I understand all {deletingCount}{' '}
                        {deletingCount === 1 ? 'entry' : 'entries'} will be deleted
                      </span>
                    </label>
                  </div>
                </div>
              ) : null}
            </>
          ) : null
        }
      />
    </AppShell>
  );
}
