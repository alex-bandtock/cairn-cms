import React, { useCallback, useEffect, useState } from 'react';
import { apiFetch, StudioApiError } from '../lib/api';
import type { BlueprintStatusDTO, ContentTypeDTO } from '../lib/types';
import { IconCheck, IconSparkle } from './Icons';
import { useLiveAnnouncer } from './LiveAnnouncer';
import { ModalDialog } from './ModalDialog';
import { StatusPill } from './StatusPill';

export interface BlueprintsDialogProps {
  open: boolean;
  onClose: () => void;
  spaceSlug: string;
  canInstall: boolean;
  onInstalled: (installedTypes: ContentTypeDTO[]) => void;
}

export function BlueprintsDialog({
  open,
  onClose,
  spaceSlug,
  canInstall,
  onInstalled,
}: BlueprintsDialogProps) {
  const { announce } = useLiveAnnouncer();
  const [items, setItems] = useState<BlueprintStatusDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const loadBlueprints = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch<{ items: BlueprintStatusDTO[] }>(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/blueprints`,
      );
      setItems(res.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load UK Charity Blueprints.');
    } finally {
      setLoading(false);
    }
  }, [spaceSlug]);

  useEffect(() => {
    if (!open) return;
    setNotice(null);
    void loadBlueprints();
  }, [open, loadBlueprints]);

  const installOne = async (bp: BlueprintStatusDTO) => {
    setBusyId(bp.id);
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ installed: ContentTypeDTO[]; skipped: string[] }>(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/blueprints/${encodeURIComponent(bp.id)}/install`,
        { method: 'POST' },
      );
      const count = res.installed.length;
      const msg =
        count > 0
          ? `Installed ${count} blueprint${count === 1 ? '' : 's'} (${res.installed.map((t) => t.name).join(', ')}).`
          : `${bp.name} is already installed.`;
      setNotice(msg);
      announce(msg);
      onInstalled(res.installed);
      await loadBlueprints();
    } catch (err) {
      setError(err instanceof StudioApiError ? err.message : 'Failed to install blueprint.');
    } finally {
      setBusyId(null);
    }
  };

  const installAll = async () => {
    setBusyId('__all__');
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ installed: ContentTypeDTO[]; skipped: string[] }>(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/blueprints/install-all`,
        { method: 'POST' },
      );
      const count = res.installed.length;
      const msg =
        count > 0
          ? `Installed ${count} UK Charity Blueprint${count === 1 ? '' : 's'}.`
          : 'All 7 UK Charity Blueprints are already installed.';
      setNotice(msg);
      announce(msg);
      onInstalled(res.installed);
      await loadBlueprints();
    } catch (err) {
      setError(err instanceof StudioApiError ? err.message : 'Failed to install blueprints.');
    } finally {
      setBusyId(null);
    }
  };

  const allInstalled = items.length > 0 && items.every((b) => b.installed);

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title="UK Charity Blueprints"
      description="Pre-built content types tailored for Scottish and UK charities — OSCR/CCEW/CCNI registration, Gift Aid, safeguarding, events, bilingual news, appeals, services, trustees, and policies."
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
          {canInstall ? (
            <button
              type="button"
              className="btn btn-primary"
              disabled={loading || allInstalled || busyId !== null}
              aria-busy={busyId === '__all__' ? 'true' : undefined}
              onClick={() => void installAll()}
            >
              <IconSparkle size={16} />
              <span>
                {allInstalled
                  ? 'All 7 Blueprints Installed'
                  : busyId === '__all__'
                    ? 'Installing…'
                    : 'Install All 7 UK Charity Blueprints'}
              </span>
            </button>
          ) : null}
        </>
      }
    >
      <div className="stack">
        {error ? (
          <div className="banner banner-danger" role="alert">
            <div className="banner-content">{error}</div>
          </div>
        ) : null}
        {notice ? (
          <div className="banner banner-success" role="status">
            <div className="banner-content">{notice}</div>
          </div>
        ) : null}

        {loading ? (
          <div className="empty-state">
            <div className="spinner" aria-hidden="true" />
            <p className="muted">Loading UK Charity Blueprints…</p>
          </div>
        ) : (
          <div className="card-grid">
            {items.map((bp) => (
              <article key={bp.id} className="card stack-sm">
                <div className="row-between">
                  <h3 style={{ margin: 0 }}>{bp.name}</h3>
                  {bp.installed ? (
                    <StatusPill tone="published" label="Installed" />
                  ) : bp.isSingleton ? (
                    <span className="badge badge--heather">Singleton</span>
                  ) : null}
                </div>
                <div className="row">
                  <code className="xs-text">{bp.apiId}</code>
                  <span className="xs-text muted">{bp.fieldCount} fields</span>
                </div>
                <p className="small-text muted" style={{ margin: 0 }}>
                  {bp.description}
                </p>
                {bp.dependsOn.length > 0 && !bp.installed ? (
                  <p className="xs-text muted" style={{ margin: 0 }}>
                    Also installs: <code>{bp.dependsOn.join(', ')}</code> if needed.
                  </p>
                ) : null}
                {canInstall ? (
                  <div style={{ marginBlockStart: 'auto', paddingBlockStart: '0.4rem' }}>
                    {bp.installed ? (
                      <span className="small-text muted row">
                        <IconCheck size={14} /> Ready to use
                      </span>
                    ) : (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        disabled={busyId !== null}
                        aria-busy={busyId === bp.id ? 'true' : undefined}
                        onClick={() => void installOne(bp)}
                      >
                        {busyId === bp.id ? 'Installing…' : 'Install Blueprint'}
                      </button>
                    )}
                  </div>
                ) : null}
              </article>
            ))}
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
