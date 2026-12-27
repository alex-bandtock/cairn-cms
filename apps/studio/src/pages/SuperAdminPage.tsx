import React, { useCallback, useEffect, useId, useState } from 'react';
import { Navigate, useNavigate } from 'react-router-dom';
import {
  CHARITY_REGULATORS,
  getRegulatorLookupUrl,
  REGULATOR_INFO,
  slugifyText,
  type CharityRegulator,
} from '@kist-cms/shared';
import { AppShell } from '../components/AppShell';
import { DataTable, type DataTableColumn } from '../components/DataTable';
import { FieldWrapper } from '../components/FieldWrapper';
import { IconCheck, IconCopy, IconExternal, IconPlus, IconTrash } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { ModalDialog } from '../components/ModalDialog';
import { StatusPill } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { apiFetch, StudioApiError } from '../lib/api';
import { formatBytes, formatDateTime, isSafeExternalUrl } from '../lib/format';
import type { SpaceRequestRowDTO, SpaceRowDTO, SuperSpaceRowDTO } from '../lib/types';

export function SuperAdminPage() {
  const { status, user, setActiveSpaceSlug, refresh } = useAuth();
  const { announce } = useLiveAnnouncer();
  const navigate = useNavigate();

  const isAllowed = status?.mode === 'multi-tenant' && Boolean(user?.isSuperAdmin);

  const [activeTab, setActiveTab] = useState<'requests' | 'spaces'>('requests');
  const [reqFilter, setReqFilter] = useState<'pending' | 'approved' | 'rejected' | ''>('pending');
  const [requests, setRequests] = useState<SpaceRequestRowDTO[]>([]);
  const [spaces, setSpaces] = useState<SuperSpaceRowDTO[]>([]);
  const [spaceSearch, setSpaceSearch] = useState('');
  const [spaceStatusFilter, setSpaceStatusFilter] = useState('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  // Approve modal
  const [approvingReq, setApprovingReq] = useState<SpaceRequestRowDTO | null>(null);
  const [approveSlug, setApproveSlug] = useState('');
  const [approveMaxEntries, setApproveMaxEntries] = useState('1000');
  const [approveMaxStorageMb, setApproveMaxStorageMb] = useState('1024');
  const [approveMaxApi, setApproveMaxApi] = useState('100000');
  const [approveBusy, setApproveBusy] = useState(false);
  const [approveError, setApproveError] = useState<string | null>(null);

  // Reject modal
  const [rejectingReq, setRejectingReq] = useState<SpaceRequestRowDTO | null>(null);
  const [rejectReason, setRejectReason] = useState('');
  const [rejectBusy, setRejectBusy] = useState(false);

  // Provision Space modal
  const [provisionOpen, setProvisionOpen] = useState(false);
  const [provName, setProvName] = useState('');
  const [provSlug, setProvSlug] = useState('');
  const [provSlugManual, setProvSlugManual] = useState(false);
  const [provReg, setProvReg] = useState<CharityRegulator | ''>('oscr');
  const [provCnum, setProvCnum] = useState('');
  const [provAdminEmail, setProvAdminEmail] = useState('');
  const [provMaxEntries, setProvMaxEntries] = useState('1000');
  const [provMaxStorageMb, setProvMaxStorageMb] = useState('1024');
  const [provMaxApi, setProvMaxApi] = useState('100000');
  const [provBusy, setProvBusy] = useState(false);
  const [provError, setProvError] = useState<string | null>(null);

  // Manage Space / Quotas modal
  const [managingSpace, setManagingSpace] = useState<SuperSpaceRowDTO | null>(null);
  const [mgmtName, setMgmtName] = useState('');
  const [mgmtStatus, setMgmtStatus] = useState<'active' | 'suspended' | 'archived'>('active');
  const [mgmtMaxEntries, setMgmtMaxEntries] = useState('1000');
  const [mgmtMaxStorageMb, setMgmtMaxStorageMb] = useState('1024');
  const [mgmtMaxApi, setMgmtMaxApi] = useState('100000');
  const [mgmtBusy, setMgmtBusy] = useState(false);
  const [mgmtError, setMgmtError] = useState<string | null>(null);

  // Delete Space modal
  const [deletingSpace, setDeletingSpace] = useState<SuperSpaceRowDTO | null>(null);
  const [deleteConfirmSlug, setDeleteConfirmSlug] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteError, setDeleteError] = useState<string | null>(null);

  // Revealed invite dialog
  const [revealedInvite, setRevealedInvite] = useState<{
    spaceName: string;
    spaceSlug: string;
    inviteUrl: string;
    email?: string | null;
  } | null>(null);

  const idPrefix = useId();

  const loadAll = useCallback(async () => {
    if (!isAllowed) return;
    setLoading(true);
    setError(null);
    try {
      const reqParams = new URLSearchParams({ limit: '50', skip: '0' });
      if (reqFilter) reqParams.set('status', reqFilter);

      const spParams = new URLSearchParams({ limit: '50', skip: '0' });
      if (spaceSearch.trim()) spParams.set('q', spaceSearch.trim());
      if (spaceStatusFilter) spParams.set('status', spaceStatusFilter);

      const [reqRes, spRes] = await Promise.all([
        apiFetch<{ items: SpaceRequestRowDTO[] }>(
          `/api/admin/super/space-requests?${reqParams.toString()}`,
        ),
        apiFetch<{ items: SuperSpaceRowDTO[] }>(
          `/api/admin/super/spaces?${spParams.toString()}`,
        ),
      ]);
      setRequests(reqRes.items);
      setSpaces(spRes.items);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to load Super-Admin data.');
    } finally {
      setLoading(false);
    }
  }, [isAllowed, reqFilter, spaceSearch, spaceStatusFilter]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  if (!isAllowed) {
    return <Navigate to="/" replace />;
  }

  const openApprove = (req: SpaceRequestRowDTO) => {
    setApprovingReq(req);
    setApproveSlug(req.requestedSlug);
    setApproveMaxEntries('1000');
    setApproveMaxStorageMb('1024');
    setApproveMaxApi('100000');
    setApproveError(null);
  };

  const handleApproveSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!approvingReq) return;
    setApproveBusy(true);
    setApproveError(null);
    try {
      const res = await apiFetch<{
        request: SpaceRequestRowDTO;
        space: SpaceRowDTO;
        invite: { inviteUrl: string; email: string };
      }>(`/api/admin/super/space-requests/${encodeURIComponent(approvingReq.id)}/approve`, {
        method: 'POST',
        body: {
          slug: approveSlug.trim() || undefined,
          quotaMaxEntries: Math.max(10, Number(approveMaxEntries) || 1000),
          quotaMaxStorageBytes: Math.round((Number(approveMaxStorageMb) || 1024) * 1024 * 1024),
          quotaMaxApiRequestsMonthly: Math.max(1000, Number(approveMaxApi) || 100000),
        },
      });
      setApprovingReq(null);
      setRevealedInvite({
        spaceName: res.space.name,
        spaceSlug: res.space.slug,
        inviteUrl: res.invite.inviteUrl,
        email: res.invite.email,
      });
      announce(`Approved and provisioned ${res.space.name}`);
      await refresh(res.space.slug);
      await loadAll();
    } catch (err) {
      setApproveError(err instanceof StudioApiError ? err.message : 'Approval failed.');
    } finally {
      setApproveBusy(false);
    }
  };

  const handleRejectSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!rejectingReq || !rejectReason.trim()) return;
    setRejectBusy(true);
    try {
      await apiFetch(
        `/api/admin/super/space-requests/${encodeURIComponent(rejectingReq.id)}/reject`,
        {
          method: 'POST',
          body: { reason: rejectReason.trim() },
        },
      );
      announce(`Rejected request for ${rejectingReq.charityName}`);
      setRejectingReq(null);
      setRejectReason('');
      await loadAll();
    } catch (err) {
      setError(err instanceof StudioApiError ? err.message : 'Unable to reject request.');
    } finally {
      setRejectBusy(false);
    }
  };

  const handleProvisionSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setProvError(null);
    if (!provName.trim() || !provSlug.trim()) {
      setProvError('Space name and slug are required.');
      return;
    }
    setProvBusy(true);
    try {
      const res = await apiFetch<{
        space: SpaceRowDTO;
        invite?: { inviteUrl: string; email: string };
      }>('/api/admin/super/spaces', {
        method: 'POST',
        body: {
          name: provName.trim(),
          slug: provSlug.trim(),
          regulator: provReg || null,
          charityNumber: provCnum.trim() || null,
          quotaMaxEntries: Math.max(10, Number(provMaxEntries) || 1000),
          quotaMaxStorageBytes: Math.round((Number(provMaxStorageMb) || 1024) * 1024 * 1024),
          quotaMaxApiRequestsMonthly: Math.max(1000, Number(provMaxApi) || 100000),
          ...(provAdminEmail.trim() ? { initialAdminEmail: provAdminEmail.trim() } : {}),
        },
      });
      setProvisionOpen(false);
      setProvName('');
      setProvSlug('');
      setProvSlugManual(false);
      setProvCnum('');
      setProvAdminEmail('');
      if (res.invite) {
        setRevealedInvite({
          spaceName: res.space.name,
          spaceSlug: res.space.slug,
          inviteUrl: res.invite.inviteUrl,
          email: res.invite.email,
        });
      }
      announce(`Provisioned space ${res.space.name}`);
      await refresh(res.space.slug);
      await loadAll();
    } catch (err) {
      setProvError(err instanceof StudioApiError ? err.message : 'Unable to provision space.');
    } finally {
      setProvBusy(false);
    }
  };

  const openManageSpace = (sp: SuperSpaceRowDTO) => {
    setManagingSpace(sp);
    setMgmtName(sp.name);
    setMgmtStatus(sp.status);
    setMgmtMaxEntries(String(sp.quotaMaxEntries));
    setMgmtMaxStorageMb(String(Math.round(sp.quotaMaxStorageBytes / (1024 * 1024))));
    setMgmtMaxApi(String(sp.quotaMaxApiRequestsMonthly));
    setMgmtError(null);
  };

  const handleSaveSpaceMgmt = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!managingSpace) return;
    setMgmtBusy(true);
    setMgmtError(null);
    try {
      await apiFetch(`/api/admin/super/spaces/${encodeURIComponent(managingSpace.id)}`, {
        method: 'PATCH',
        body: {
          name: mgmtName.trim(),
          status: mgmtStatus,
          quotaMaxEntries: Math.max(10, Number(mgmtMaxEntries) || 1000),
          quotaMaxStorageBytes: Math.round((Number(mgmtMaxStorageMb) || 1024) * 1024 * 1024),
          quotaMaxApiRequestsMonthly: Math.max(1000, Number(mgmtMaxApi) || 100000),
        },
      });
      announce(`Updated space ${mgmtName.trim()}`);
      setManagingSpace(null);
      await refresh();
      await loadAll();
    } catch (err) {
      setMgmtError(err instanceof StudioApiError ? err.message : 'Unable to update space.');
    } finally {
      setMgmtBusy(false);
    }
  };

  const openDeleteSpace = (sp: SuperSpaceRowDTO) => {
    setDeletingSpace(sp);
    setDeleteConfirmSlug('');
    setDeleteError(null);
  };

  const handleDeleteSpaceSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!deletingSpace || deleteConfirmSlug.trim() !== deletingSpace.slug) return;
    const target = deletingSpace;
    setDeleteBusy(true);
    setDeleteError(null);
    try {
      await apiFetch(`/api/admin/super/spaces/${encodeURIComponent(target.id)}`, {
        method: 'DELETE',
      });
      setDeletingSpace(null);
      setDeleteConfirmSlug('');
      announce(`Deleted space ${target.name}`);
      await refresh();
      await loadAll();
    } catch (err) {
      setDeleteError(err instanceof StudioApiError ? err.message : 'Unable to delete space.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const copyText = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      announce('Invite URL copied');
    } catch {
      announce('Select and copy the URL manually');
    }
  };

  const spaceColumns: DataTableColumn<SuperSpaceRowDTO>[] = [
    {
      key: 'name',
      header: 'Charity Space',
      isRowHeader: true,
      render: (sp) => {
        const lookupUrl =
          sp.regulator && sp.charityNumber
            ? getRegulatorLookupUrl(sp.regulator, sp.charityNumber)
            : null;
        return (
          <div className="stack-sm" style={{ gap: '0.15rem' }}>
            <strong>{sp.name}</strong>
            <div className="row xs-text muted" style={{ gap: '0.4rem' }}>
              <code>{sp.slug}</code>
              {sp.charityNumber ? (
                lookupUrl ? (
                  <a href={lookupUrl} target="_blank" rel="noopener noreferrer">
                    {sp.charityNumber} ↗
                  </a>
                ) : (
                  <span>{sp.charityNumber}</span>
                )
              ) : null}
            </div>
          </div>
        );
      },
    },
    {
      key: 'status',
      header: 'Status',
      render: (sp) => <StatusPill tone={sp.status} />,
    },
    {
      key: 'entries',
      header: 'Entries',
      render: (sp) => (
        <span className="mono small-text">
          {sp.entryCount} / {sp.quotaMaxEntries}
        </span>
      ),
    },
    {
      key: 'storage',
      header: 'Storage',
      render: (sp) => (
        <span className="mono small-text">
          {formatBytes(sp.storageUsedBytes)} / {formatBytes(sp.quotaMaxStorageBytes)}
        </span>
      ),
    },
    {
      key: 'api',
      header: 'API / mo',
      render: (sp) => (
        <span className="mono small-text">
          {sp.currentMonthApiRequests.toLocaleString('en-GB')} /{' '}
          {sp.quotaMaxApiRequestsMonthly.toLocaleString('en-GB')}
        </span>
      ),
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'end',
      render: (sp) => (
        <div className="row" style={{ justifyContent: 'flex-end', gap: '0.4rem' }}>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => {
              setActiveSpaceSlug(sp.slug);
              navigate('/');
            }}
          >
            Open
          </button>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            onClick={() => openManageSpace(sp)}
          >
            Manage
          </button>
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            onClick={() => openDeleteSpace(sp)}
            aria-label={`Delete ${sp.name}`}
          >
            <IconTrash size={14} />
            <span>Delete</span>
          </button>
        </div>
      ),
    },
  ];

  return (
    <AppShell
      title="Super-Admin Console"
      pageTitle="Super-Admin Console | Kist Studio"
      subtitle="Approve UK charity space requests, verify OSCR/CCEW/CCNI registrations, and manage multi-tenant quotas."
      actions={
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => {
            setProvError(null);
            setProvisionOpen(true);
          }}
        >
          <IconPlus size={16} />
          <span>Provision Space</span>
        </button>
      }
    >
      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginBlockEnd: '1rem' }}>
          <div className="banner-content">{error}</div>
        </div>
      ) : null}

      <div role="tablist" aria-label="Super-Admin sections" className="tab-list">
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'requests'}
          className="tab-btn"
          onClick={() => setActiveTab('requests')}
        >
          Charity Onboarding Queue
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={activeTab === 'spaces'}
          className="tab-btn"
          onClick={() => setActiveTab('spaces')}
        >
          All Spaces ({spaces.length})
        </button>
      </div>

      {activeTab === 'requests' ? (
        <div className="stack">
          <div className="segmented" role="group" aria-label="Filter onboarding requests">
            {(
              [
                ['pending', 'Pending'],
                ['approved', 'Approved'],
                ['rejected', 'Rejected'],
                ['', 'All'],
              ] as const
            ).map(([val, label]) => (
              <button
                key={val || 'all'}
                type="button"
                className="segmented-btn"
                aria-pressed={reqFilter === val}
                onClick={() => setReqFilter(val)}
              >
                {label}
              </button>
            ))}
          </div>

          {loading ? (
            <div className="empty-state" role="status">
              <div className="spinner" aria-hidden="true" />
              <p className="muted">Loading onboarding queue…</p>
            </div>
          ) : requests.length === 0 ? (
            <div className="empty-state">
              <p className="muted">No {reqFilter || ''} charity onboarding requests.</p>
            </div>
          ) : (
            <div className="stack">
              {requests.map((req) => {
                const lookupUrl =
                  req.regulatorLookupUrl ??
                  getRegulatorLookupUrl(req.regulator, req.charityNumber);
                return (
                  <article key={req.id} className="card stack-sm">
                    <div className="row-between">
                      <div className="row" style={{ gap: '0.5rem' }}>
                        <h2 style={{ margin: 0, fontSize: '1.15rem' }}>{req.charityName}</h2>
                        <StatusPill tone={req.status} />
                      </div>
                      <span className="xs-text muted">
                        Submitted {formatDateTime(req.createdAt)}
                      </span>
                    </div>

                    <div className="row small-text" style={{ gap: '0.75rem' }}>
                      <span>
                        Slug: <code>{req.requestedSlug}</code>
                      </span>
                      <span>
                        Regulator: <strong>{REGULATOR_INFO[req.regulator]?.label}</strong>
                      </span>
                      <span>
                        Number: <code>{req.charityNumber}</code>
                      </span>
                      {lookupUrl ? (
                        <a
                          href={lookupUrl}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="btn btn-secondary btn-sm"
                        >
                          <span>
                            Verify {req.charityNumber} on {req.regulator.toUpperCase()}
                          </span>
                          <IconExternal size={13} />
                        </a>
                      ) : null}
                    </div>

                    <div className="small-text muted">
                      Contact: <strong>{req.contactName}</strong> ({req.contactEmail})
                      {req.websiteUrl && isSafeExternalUrl(req.websiteUrl) ? (
                        <>
                          {' · '}
                          <a href={req.websiteUrl} target="_blank" rel="noopener noreferrer">
                            {req.websiteUrl}
                          </a>
                        </>
                      ) : null}
                    </div>

                    {req.notes ? (
                      <p className="small-text" style={{ margin: 0 }}>
                        {req.notes}
                      </p>
                    ) : null}

                    {req.status === 'rejected' && req.rejectionReason ? (
                      <div className="banner banner-danger">
                        <div className="banner-content">
                          <strong>Rejection reason:</strong> {req.rejectionReason}
                        </div>
                      </div>
                    ) : null}

                    {req.status === 'pending' ? (
                      <div className="row" style={{ paddingBlockStart: '0.35rem' }}>
                        <button
                          type="button"
                          className="btn btn-primary btn-sm"
                          onClick={() => openApprove(req)}
                        >
                          <IconCheck size={14} />
                          <span>Approve &amp; Provision</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          onClick={() => {
                            setRejectingReq(req);
                            setRejectReason('');
                          }}
                        >
                          Reject
                        </button>
                      </div>
                    ) : null}
                  </article>
                );
              })}
            </div>
          )}
        </div>
      ) : (
        <div className="stack">
          <search className="filter-bar">
            <div className="field" style={{ flex: '2 1 220px' }}>
              <label htmlFor={`${idPrefix}-sp-search`} className="field-label">
                Search Spaces
              </label>
              <input
                id={`${idPrefix}-sp-search`}
                type="search"
                className="field-control"
                placeholder="Name, slug, or charity number…"
                value={spaceSearch}
                onChange={(e) => setSpaceSearch(e.target.value)}
              />
            </div>
            <div className="field" style={{ flex: '1 1 160px' }}>
              <label htmlFor={`${idPrefix}-sp-status`} className="field-label">
                Status
              </label>
              <select
                id={`${idPrefix}-sp-status`}
                className="field-control"
                value={spaceStatusFilter}
                onChange={(e) => setSpaceStatusFilter(e.target.value)}
              >
                <option value="">All statuses</option>
                <option value="active">Active</option>
                <option value="suspended">Suspended</option>
                <option value="archived">Archived</option>
              </select>
            </div>
          </search>

          <DataTable
            caption="All Charity Spaces"
            hideCaptionVisually
            loading={loading}
            columns={spaceColumns}
            rows={spaces}
            getRowKey={(s) => s.id}
          />
        </div>
      )}

      {/* Approve Request Dialog */}
      <ModalDialog
        open={approvingReq !== null}
        onClose={() => setApprovingReq(null)}
        title={`Approve ${approvingReq?.charityName ?? ''}`}
        description="Provision this charity space and generate an administrator invitation link."
        size="md"
      >
        <form onSubmit={(e) => void handleApproveSubmit(e)} className="stack">
          {approveError ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{approveError}</div>
            </div>
          ) : null}
          <FieldWrapper id={`${idPrefix}-ap-slug`} label="Space Slug" required>
            {(props) => (
              <input
                {...props}
                type="text"
                className="field-control mono"
                required
                value={approveSlug}
                onChange={(e) => {
                  props.onChange(e);
                  setApproveSlug(e.target.value);
                }}
              />
            )}
          </FieldWrapper>
          <div className="form-grid-2">
            <FieldWrapper id={`${idPrefix}-ap-ent`} label="Max Entries">
              {(props) => (
                <input
                  {...props}
                  type="number"
                  min={10}
                  className="field-control"
                  value={approveMaxEntries}
                  onChange={(e) => {
                    props.onChange(e);
                    setApproveMaxEntries(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
            <FieldWrapper id={`${idPrefix}-ap-mb`} label="Storage Quota (MB)">
              {(props) => (
                <input
                  {...props}
                  type="number"
                  min={10}
                  className="field-control"
                  value={approveMaxStorageMb}
                  onChange={(e) => {
                    props.onChange(e);
                    setApproveMaxStorageMb(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
          </div>
          <FieldWrapper id={`${idPrefix}-ap-api`} label="Monthly API Requests Quota">
            {(props) => (
              <input
                {...props}
                type="number"
                min={1000}
                className="field-control"
                value={approveMaxApi}
                onChange={(e) => {
                  props.onChange(e);
                  setApproveMaxApi(e.target.value);
                }}
              />
            )}
          </FieldWrapper>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setApprovingReq(null)}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={approveBusy}>
              {approveBusy ? 'Provisioning…' : 'Approve & Provision'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Reject Request Dialog */}
      <ModalDialog
        open={rejectingReq !== null}
        onClose={() => setRejectingReq(null)}
        title={`Reject ${rejectingReq?.charityName ?? ''}`}
        size="sm"
      >
        <form onSubmit={(e) => void handleRejectSubmit(e)} className="stack">
          <FieldWrapper id={`${idPrefix}-rej`} label="Rejection Reason" required>
            {(props) => (
              <textarea
                {...props}
                className="field-control"
                rows={3}
                required
                value={rejectReason}
                onChange={(e) => {
                  props.onChange(e);
                  setRejectReason(e.target.value);
                }}
              />
            )}
          </FieldWrapper>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setRejectingReq(null)}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-danger" disabled={rejectBusy}>
              {rejectBusy ? 'Rejecting…' : 'Reject Request'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Manual Provision Space Dialog */}
      <ModalDialog
        open={provisionOpen}
        onClose={() => setProvisionOpen(false)}
        title="Provision New Charity Space"
        size="md"
      >
        <form onSubmit={(e) => void handleProvisionSubmit(e)} className="stack">
          {provError ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{provError}</div>
            </div>
          ) : null}
          <div className="form-grid-2">
            <FieldWrapper id={`${idPrefix}-p-name`} label="Charity Name" required>
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className="field-control"
                  required
                  value={provName}
                  onChange={(e) => {
                    props.onChange(e);
                    const val = e.target.value;
                    setProvName(val);
                    if (!provSlugManual) setProvSlug(slugifyText(val));
                  }}
                />
              )}
            </FieldWrapper>
            <FieldWrapper id={`${idPrefix}-p-slug`} label="Space Slug" required>
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className="field-control mono"
                  required
                  value={provSlug}
                  onChange={(e) => {
                    props.onChange(e);
                    setProvSlugManual(true);
                    setProvSlug(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
          </div>
          <div className="form-grid-2">
            <FieldWrapper id={`${idPrefix}-p-reg`} label="Regulator">
              {(props) => (
                <select
                  {...props}
                  className="field-control"
                  value={provReg}
                  onChange={(e) => {
                    props.onChange(e);
                    setProvReg(e.target.value as CharityRegulator | '');
                  }}
                >
                  <option value="">None</option>
                  {CHARITY_REGULATORS.map((r) => (
                    <option key={r} value={r}>
                      {REGULATOR_INFO[r].label}
                    </option>
                  ))}
                </select>
              )}
            </FieldWrapper>
            <FieldWrapper id={`${idPrefix}-p-cnum`} label="Charity Number">
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className="field-control mono"
                  value={provCnum}
                  onChange={(e) => {
                    props.onChange(e);
                    setProvCnum(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
          </div>
          <FieldWrapper
            id={`${idPrefix}-p-email`}
            label="Initial Space Admin Email (optional)"
            hint="If provided, generates an admin invite URL immediately."
          >
            {(props) => (
              <input
                {...props}
                type="email"
                className="field-control"
                value={provAdminEmail}
                onChange={(e) => {
                  props.onChange(e);
                  setProvAdminEmail(e.target.value);
                }}
              />
            )}
          </FieldWrapper>
          <div className="form-grid-2">
            <FieldWrapper id={`${idPrefix}-p-ent`} label="Max Entries">
              {(props) => (
                <input
                  {...props}
                  type="number"
                  min={10}
                  className="field-control"
                  value={provMaxEntries}
                  onChange={(e) => {
                    props.onChange(e);
                    setProvMaxEntries(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
            <FieldWrapper id={`${idPrefix}-p-mb`} label="Storage Quota (MB)">
              {(props) => (
                <input
                  {...props}
                  type="number"
                  min={10}
                  className="field-control"
                  value={provMaxStorageMb}
                  onChange={(e) => {
                    props.onChange(e);
                    setProvMaxStorageMb(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
          </div>
          <FieldWrapper id={`${idPrefix}-p-api`} label="Monthly API Requests Quota">
            {(props) => (
              <input
                {...props}
                type="number"
                min={1000}
                className="field-control"
                value={provMaxApi}
                onChange={(e) => {
                  props.onChange(e);
                  setProvMaxApi(e.target.value);
                }}
              />
            )}
          </FieldWrapper>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setProvisionOpen(false)}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={provBusy}>
              {provBusy ? 'Provisioning…' : 'Provision Space'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Manage Space / Quotas Dialog */}
      <ModalDialog
        open={managingSpace !== null}
        onClose={() => setManagingSpace(null)}
        title={`Manage ${managingSpace?.name ?? ''}`}
        size="md"
      >
        <form onSubmit={(e) => void handleSaveSpaceMgmt(e)} className="stack">
          {mgmtError ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{mgmtError}</div>
            </div>
          ) : null}
          <FieldWrapper id={`${idPrefix}-m-name`} label="Space Name" required>
            {(props) => (
              <input
                {...props}
                type="text"
                className="field-control"
                required
                value={mgmtName}
                onChange={(e) => {
                  props.onChange(e);
                  setMgmtName(e.target.value);
                }}
              />
            )}
          </FieldWrapper>
          <FieldWrapper id={`${idPrefix}-m-status`} label="Space Status">
            {(props) => (
              <select
                {...props}
                className="field-control"
                value={mgmtStatus}
                onChange={(e) => {
                  props.onChange(e);
                  setMgmtStatus(e.target.value as 'active' | 'suspended' | 'archived');
                }}
              >
                <option value="active">Active</option>
                <option value="suspended">Suspended (disables editing &amp; delivery)</option>
                <option value="archived">Archived</option>
              </select>
            )}
          </FieldWrapper>
          <div className="form-grid-2">
            <FieldWrapper id={`${idPrefix}-m-ent`} label="Max Entries">
              {(props) => (
                <input
                  {...props}
                  type="number"
                  min={10}
                  className="field-control"
                  value={mgmtMaxEntries}
                  onChange={(e) => {
                    props.onChange(e);
                    setMgmtMaxEntries(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
            <FieldWrapper id={`${idPrefix}-m-mb`} label="Storage Quota (MB)">
              {(props) => (
                <input
                  {...props}
                  type="number"
                  min={10}
                  className="field-control"
                  value={mgmtMaxStorageMb}
                  onChange={(e) => {
                    props.onChange(e);
                    setMgmtMaxStorageMb(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
          </div>
          <FieldWrapper id={`${idPrefix}-m-api`} label="Monthly API Requests Quota">
            {(props) => (
              <input
                {...props}
                type="number"
                min={1000}
                className="field-control"
                value={mgmtMaxApi}
                onChange={(e) => {
                  props.onChange(e);
                  setMgmtMaxApi(e.target.value);
                }}
              />
            )}
          </FieldWrapper>
          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setManagingSpace(null)}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary" disabled={mgmtBusy}>
              {mgmtBusy ? 'Saving…' : 'Save Changes'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Delete Space Confirmation Dialog */}
      <ModalDialog
        open={deletingSpace !== null}
        onClose={() => {
          if (!deleteBusy) {
            setDeletingSpace(null);
            setDeleteConfirmSlug('');
            setDeleteError(null);
          }
        }}
        closedBy={deleteBusy ? 'none' : 'any'}
        title={`Delete ${deletingSpace?.name ?? ''}`}
        description="Permanently remove this charity space and all associated data."
        size="md"
      >
        {deletingSpace ? (
          <form onSubmit={(e) => void handleDeleteSpaceSubmit(e)} className="stack">
            <div className="banner banner-danger" role="note">
              <div className="banner-content">
                <strong>This action cannot be undone.</strong> Deleting{' '}
                <strong>{deletingSpace.name}</strong> (<code>{deletingSpace.slug}</code>) will
                permanently delete all content types,{' '}
                {deletingSpace.entryCount.toLocaleString('en-GB')}{' '}
                {deletingSpace.entryCount === 1 ? 'entry' : 'entries'}, revisions,{' '}
                {deletingSpace.assetCount.toLocaleString('en-GB')}{' '}
                {deletingSpace.assetCount === 1 ? 'media asset' : 'media assets'}, members,
                invitations, API keys, webhooks, and any hosted Kist Site.
              </div>
            </div>
            {deleteError ? (
              <div className="banner banner-danger" role="alert">
                <div className="banner-content">{deleteError}</div>
              </div>
            ) : null}
            <FieldWrapper
              id={`${idPrefix}-del-slug`}
              label={`Type "${deletingSpace.slug}" to confirm`}
              required
            >
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className="field-control mono"
                  autoComplete="off"
                  placeholder={deletingSpace.slug}
                  required
                  value={deleteConfirmSlug}
                  onChange={(e) => {
                    props.onChange(e);
                    setDeleteConfirmSlug(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <button
                type="button"
                className="btn btn-secondary"
                disabled={deleteBusy}
                onClick={() => {
                  setDeletingSpace(null);
                  setDeleteConfirmSlug('');
                  setDeleteError(null);
                }}
              >
                Cancel
              </button>
              <button
                type="submit"
                className="btn btn-danger"
                disabled={deleteBusy || deleteConfirmSlug.trim() !== deletingSpace.slug}
                aria-busy={deleteBusy ? 'true' : undefined}
              >
                {deleteBusy ? 'Deleting…' : 'Delete Space Permanently'}
              </button>
            </div>
          </form>
        ) : null}
      </ModalDialog>

      {/* Provisioned Space Invite Reveal Dialog */}
      <ModalDialog
        open={revealedInvite !== null}
        onClose={() => setRevealedInvite(null)}
        title="Space Provisioned & Admin Invite Ready"
        description={
          revealedInvite
            ? `Send this single-use admin invitation link to ${revealedInvite.email || 'the charity administrator'}.`
            : undefined
        }
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => revealedInvite && void copyText(revealedInvite.inviteUrl)}
            >
              <IconCopy size={15} />
              <span>Copy Invite URL</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setRevealedInvite(null)}
            >
              Done
            </button>
          </>
        }
      >
        {revealedInvite ? (
          <div className="stack-sm">
            <p className="small-text" style={{ margin: 0 }}>
              Space: <strong>{revealedInvite.spaceName}</strong> (
              <code>{revealedInvite.spaceSlug}</code>)
            </p>
            <pre role="region" aria-label="Provisioned admin invite URL" tabIndex={0}>
              <code>{revealedInvite.inviteUrl}</code>
            </pre>
          </div>
        ) : null}
      </ModalDialog>
    </AppShell>
  );
}
