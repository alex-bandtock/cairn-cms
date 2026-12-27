import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import {
  CHARITY_REGULATORS,
  LOCALE_PRESETS,
  localeCodeSchema,
  REGULATOR_INFO,
  SPACE_ROLES,
  validateCharityNumber,
  type CharityRegulator,
  type SpaceRole,
} from '@cairn-cms/shared';
import { AppShell } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DataTable, type DataTableColumn } from '../components/DataTable';
import { FieldWrapper } from '../components/FieldWrapper';
import { IconCheck, IconCopy, IconPlus, IconTrash } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { ModalDialog } from '../components/ModalDialog';
import { StatusPill } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { apiFetch, extractFieldErrors, StudioApiError } from '../lib/api';
import { formatBytes, formatDate, formatDateTime } from '../lib/format';
import type {
  SpaceInviteDTO,
  SpaceMemberDTO,
  SpaceRowDTO,
  SpaceStatsDTO,
} from '../lib/types';

export function SettingsPage() {
  const { activeSpace, can, spaceReadOnly, refresh } = useAuth();
  const { announce } = useLiveAnnouncer();
  const spaceSlug = activeSpace?.slug ?? '';
  const canManageSpace = can('space.manage') && !spaceReadOnly;
  const canManageMembers = can('members.manage');
  const canMutateMembers = canManageMembers && !spaceReadOnly;

  const [space, setSpace] = useState<SpaceRowDTO | null>(null);
  const [stats, setStats] = useState<SpaceStatsDTO | null>(null);
  const [members, setMembers] = useState<SpaceMemberDTO[]>([]);
  const [invites, setInvites] = useState<SpaceInviteDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);

  // Space metadata form
  const [name, setName] = useState('');
  const [regulator, setRegulator] = useState<CharityRegulator | ''>('');
  const [charityNumber, setCharityNumber] = useState('');
  const [previewUrl, setPreviewUrl] = useState('');
  const [locales, setLocales] = useState<string[]>(['en-GB']);
  const [defaultLocale, setDefaultLocale] = useState('en-GB');
  const [customLocale, setCustomLocale] = useState('');
  const [customLocaleError, setCustomLocaleError] = useState<string | null>(null);

  const [savingSpace, setSavingSpace] = useState(false);
  const [spaceError, setSpaceError] = useState<string | null>(null);
  const [spaceNotice, setSpaceNotice] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  // Team & Invite controls
  const [inviteEmail, setInviteEmail] = useState('');
  const [inviteRole, setInviteRole] = useState<SpaceRole>('editor');
  const [inviteExpiry, setInviteExpiry] = useState(7);
  const [creatingInvite, setCreatingInvite] = useState(false);
  const [teamError, setTeamError] = useState<string | null>(null);
  const [revealedInviteUrl, setRevealedInviteUrl] = useState<string | null>(null);
  const [removingMember, setRemovingMember] = useState<SpaceMemberDTO | null>(null);
  const [revokingInvite, setRevokingInvite] = useState<SpaceInviteDTO | null>(null);
  const [busyAction, setBusyAction] = useState(false);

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

  const resetSpaceState = useCallback(() => {
    setSpace(null);
    setStats(null);
    setMembers([]);
    setInvites([]);
    setName('');
    setRegulator('');
    setCharityNumber('');
    setPreviewUrl('');
    setLocales(['en-GB']);
    setDefaultLocale('en-GB');
    setCustomLocale('');
    setCustomLocaleError(null);
    setSavingSpace(false);
    setSpaceError(null);
    setSpaceNotice(null);
    setFieldErrors({});
    setInviteEmail('');
    setInviteRole('editor');
    setInviteExpiry(7);
    setCreatingInvite(false);
    setTeamError(null);
    setRevealedInviteUrl(null);
    setRemovingMember(null);
    setRevokingInvite(null);
    setBusyAction(false);
  }, []);

  useEffect(() => {
    loadSeqRef.current += 1;
    resetSpaceState();
    setLoadError(null);
  }, [spaceSlug, resetSpaceState]);

  const loadAll = useCallback(async () => {
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const [spaceRes, statsRes] = await Promise.all([
        apiFetch<{ space: SpaceRowDTO }>(`/api/admin/spaces/${encodeURIComponent(targetSpace)}`),
        apiFetch<SpaceStatsDTO>(`/api/admin/spaces/${encodeURIComponent(targetSpace)}/stats`),
      ]);
      if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
        return;
      }
      const sp = spaceRes.space;
      setSpace(sp);
      setStats(statsRes);
      setName(sp.name);
      setRegulator(sp.regulator ?? '');
      setCharityNumber(sp.charityNumber ?? '');
      setPreviewUrl(sp.previewUrl ?? '');
      setLocales(sp.locales.length > 0 ? sp.locales : ['en-GB']);
      setDefaultLocale(sp.defaultLocale || 'en-GB');

      // STRICT RBAC query gating: NEVER fetch /members or /invites without members.manage!
      if (canManageMembers) {
        const [membersRes, invitesRes] = await Promise.all([
          apiFetch<{ items: SpaceMemberDTO[] }>(
            `/api/admin/spaces/${encodeURIComponent(targetSpace)}/members`,
          ),
          apiFetch<{ items: SpaceInviteDTO[] }>(
            `/api/admin/spaces/${encodeURIComponent(targetSpace)}/invites`,
          ),
        ]);
        if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
          return;
        }
        setMembers(membersRes.items);
        setInvites(invitesRes.items);
      } else {
        setMembers([]);
        setInvites([]);
      }
    } catch (err) {
      if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
        return;
      }
      resetSpaceState();
      setLoadError(err instanceof Error ? err.message : 'Unable to load space settings.');
    } finally {
      if (loadSeqRef.current === seq && isCurrentSpace(targetSpace)) {
        setLoading(false);
      }
    }
  }, [spaceSlug, canManageMembers, resetSpaceState, isCurrentSpace]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const toggleLocale = (code: string) => {
    if (code === defaultLocale) return;
    setLocales((prev) =>
      prev.includes(code) ? prev.filter((c) => c !== code) : [...prev, code],
    );
  };

  const addCustomLocale = () => {
    const trimmed = customLocale.trim();
    const parsed = localeCodeSchema.safeParse(trimmed);
    if (!parsed.success) {
      setCustomLocaleError('Enter a valid BCP-47 locale code (e.g. fr, pl, ur, zh-Hans).');
      return;
    }
    if (locales.includes(trimmed)) {
      setCustomLocaleError('That locale is already enabled.');
      return;
    }
    setLocales((prev) => [...prev, trimmed]);
    setCustomLocale('');
    setCustomLocaleError(null);
  };

  const handleSaveSpace = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSpace = spaceSlug;
    if (!targetSpace || !space || space.slug !== targetSpace) {
      return;
    }
    setSpaceError(null);
    setSpaceNotice(null);
    setFieldErrors({});

    if (regulator && charityNumber.trim()) {
      const check = validateCharityNumber(regulator, charityNumber);
      if (!check.valid) {
        setFieldErrors({ charityNumber: [check.error || 'Invalid charity number'] });
        return;
      }
    }

    const enabledLocales = locales.includes(defaultLocale)
      ? locales
      : [defaultLocale, ...locales];

    setSavingSpace(true);
    try {
      const res = await apiFetch<{ space: SpaceRowDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}`,
        {
          method: 'PATCH',
          body: {
            name: name.trim(),
            regulator: regulator || null,
            charityNumber: charityNumber.trim() || null,
            previewUrl: previewUrl.trim() || null,
            defaultLocale,
            locales: enabledLocales,
          },
        },
      );
      if (!isCurrentSpace(targetSpace)) {
        return;
      }
      setSpace(res.space);
      setLocales(res.space.locales);
      setDefaultLocale(res.space.defaultLocale);
      await refresh();
      if (!isCurrentSpace(targetSpace)) {
        return;
      }
      setSpaceNotice('Space settings saved.');
      announce('Space settings saved');
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) {
        return;
      }
      if (err instanceof StudioApiError) {
        setSpaceError(err.message);
        setFieldErrors(extractFieldErrors(err));
      } else {
        setSpaceError('Failed to save space settings.');
      }
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setSavingSpace(false);
      }
    }
  };

  const handleRoleChange = async (userId: string, nextRole: SpaceRole) => {
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    setTeamError(null);
    try {
      await apiFetch(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/members/${encodeURIComponent(userId)}`,
        { method: 'PATCH', body: { role: nextRole } },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setMembers((prev) => prev.map((m) => (m.userId === userId ? { ...m, role: nextRole } : m)));
      announce('Member role updated');
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setTeamError(err instanceof StudioApiError ? err.message : 'Unable to update member role.');
    }
  };

  const handleRemoveMember = async () => {
    const targetSpace = spaceSlug;
    const targetMember = removingMember;
    if (!targetSpace || !targetMember) return;
    setBusyAction(true);
    setTeamError(null);
    try {
      await apiFetch(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/members/${encodeURIComponent(targetMember.userId)}`,
        { method: 'DELETE' },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setMembers((prev) => prev.filter((m) => m.userId !== targetMember.userId));
      announce(`Removed ${targetMember.name}`);
      setRemovingMember(null);
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setTeamError(err instanceof StudioApiError ? err.message : 'Unable to remove member.');
      setRemovingMember(null);
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setBusyAction(false);
      }
    }
  };

  const handleCreateInvite = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    setTeamError(null);
    setCreatingInvite(true);
    try {
      const res = await apiFetch<{
        invite: SpaceInviteDTO;
        token: string;
        inviteUrl: string;
      }>(`/api/admin/spaces/${encodeURIComponent(targetSpace)}/invites`, {
        method: 'POST',
        body: {
          email: inviteEmail.trim() || null,
          role: inviteRole,
          expiresInDays: inviteExpiry,
        },
      });
      if (!isCurrentSpace(targetSpace)) return;
      setInvites((prev) => [res.invite, ...prev]);
      setInviteEmail('');
      setRevealedInviteUrl(res.inviteUrl);
      announce('Invitation link created');
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setTeamError(err instanceof StudioApiError ? err.message : 'Unable to create invitation.');
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setCreatingInvite(false);
      }
    }
  };

  const handleRevokeInvite = async () => {
    const targetSpace = spaceSlug;
    const targetInvite = revokingInvite;
    if (!targetSpace || !targetInvite) return;
    setBusyAction(true);
    setTeamError(null);
    try {
      await apiFetch(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/invites/${encodeURIComponent(targetInvite.id)}`,
        { method: 'DELETE' },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setInvites((prev) => prev.filter((i) => i.id !== targetInvite.id));
      announce('Invitation revoked');
      setRevokingInvite(null);
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setTeamError(err instanceof StudioApiError ? err.message : 'Unable to revoke invitation.');
      setRevokingInvite(null);
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setBusyAction(false);
      }
    }
  };

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      announce(`${label} copied to clipboard`);
    } catch {
      announce(`Could not copy automatically — select the text manually.`);
    }
  };

  const adminCount = members.filter((m) => m.role === 'admin').length;

  const memberColumns: DataTableColumn<SpaceMemberDTO>[] = [
    {
      key: 'name',
      header: 'Member',
      isRowHeader: true,
      render: (m) => (
        <div className="stack-sm" style={{ gap: '0.1rem' }}>
          <strong>{m.name}</strong>
          <span className="xs-text muted">{m.email}</span>
        </div>
      ),
    },
    {
      key: 'role',
      header: 'Role',
      render: (m) => {
        const isLastAdmin = m.role === 'admin' && adminCount <= 1;
        return (
          <select
            aria-label={`Role for ${m.name}`}
            className="field-control"
            style={{ minBlockSize: '36px', maxInlineSize: '150px' }}
            value={m.role}
            disabled={!canMutateMembers || isLastAdmin}
            title={isLastAdmin ? 'Cannot demote the last space admin' : undefined}
            onChange={(e) => void handleRoleChange(m.userId, e.target.value as SpaceRole)}
          >
            {SPACE_ROLES.map((r) => (
              <option key={r} value={r}>
                {r.charAt(0).toUpperCase() + r.slice(1)}
              </option>
            ))}
          </select>
        );
      },
    },
    {
      key: 'joined',
      header: 'Joined',
      render: (m) => <span className="small-text muted">{formatDate(m.joinedAt)}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'end',
      render: (m) => {
        const isLastAdmin = m.role === 'admin' && adminCount <= 1;
        return canMutateMembers ? (
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            disabled={isLastAdmin}
            title={isLastAdmin ? 'Cannot remove the last space admin' : undefined}
            onClick={() => setRemovingMember(m)}
          >
            <IconTrash size={14} />
            <span>Remove</span>
          </button>
        ) : (
          '—'
        );
      },
    },
  ];

  const inviteColumns: DataTableColumn<SpaceInviteDTO>[] = [
    {
      key: 'email',
      header: 'Recipient',
      isRowHeader: true,
      render: (inv) => <span>{inv.email ?? 'Shareable single-use link'}</span>,
    },
    {
      key: 'role',
      header: 'Role',
      render: (inv) => <span className="badge badge--heather">{inv.role}</span>,
    },
    {
      key: 'status',
      header: 'Status',
      render: (inv) => (
        <StatusPill
          tone={
            inv.status === 'accepted'
              ? 'approved'
              : inv.status === 'expired'
                ? 'archived'
                : 'pending'
          }
          label={inv.status.charAt(0).toUpperCase() + inv.status.slice(1)}
        />
      ),
    },
    {
      key: 'expires',
      header: 'Expires',
      render: (inv) => <span className="small-text muted">{formatDateTime(inv.expiresAt)}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'end',
      render: (inv) =>
        canMutateMembers && inv.status === 'pending' ? (
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            onClick={() => setRevokingInvite(inv)}
          >
            Revoke
          </button>
        ) : (
          '—'
        ),
    },
  ];

  const presetCodes = new Set(LOCALE_PRESETS.map((p) => p.code));
  const extraLocales = locales.filter((l) => !presetCodes.has(l));

  return (
    <AppShell
      title="Space Settings"
      pageTitle="Space Settings | Cairn Studio"
      subtitle="Charity registration details, multilingual locales, team access, and resource quotas."
    >
      {loadError ? (
        <div className="banner banner-danger" role="alert">
          <div className="banner-content">{loadError}</div>
        </div>
      ) : loading || !space ? (
        <div className="empty-state" role="status">
          <div className="spinner" aria-hidden="true" />
          <p className="muted">Loading space settings…</p>
        </div>
      ) : (
        <div className="stack-lg">
          {/* General & Locales Form */}
          <form onSubmit={(e) => void handleSaveSpace(e)} className="card stack">
            <div className="row-between">
              <div>
                <h2 style={{ margin: 0 }}>General &amp; Localization</h2>
                <p className="small-text muted" style={{ margin: '0.2rem 0 0' }}>
                  Space slug: <code>{space.slug}</code>
                </p>
              </div>
              {!canManageSpace ? (
                <span className="badge">Read-only</span>
              ) : null}
            </div>

            {spaceError ? (
              <div className="banner banner-danger" role="alert">
                <div className="banner-content">{spaceError}</div>
              </div>
            ) : null}
            {spaceNotice ? (
              <div className="banner banner-success" role="status">
                <span className="banner-icon">
                  <IconCheck size={16} />
                </span>
                <div className="banner-content">{spaceNotice}</div>
              </div>
            ) : null}

            <div className="form-grid-2">
              <FieldWrapper
                id={`${idPrefix}-name`}
                label="Charity / Space Name"
                required
                error={fieldErrors.name?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control"
                    required
                    disabled={!canManageSpace}
                    value={name}
                    onChange={(e) => {
                      props.onChange(e);
                      setName(e.target.value);
                    }}
                  />
                )}
              </FieldWrapper>

              <FieldWrapper
                id={`${idPrefix}-preview`}
                label="Live Preview Site URL"
                hint="Used by the Entry Editor's Live Preview button (?preview=1)."
                error={fieldErrors.previewUrl?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="url"
                    className="field-control"
                    disabled={!canManageSpace}
                    placeholder="http://localhost:4321"
                    value={previewUrl}
                    onChange={(e) => {
                      props.onChange(e);
                      setPreviewUrl(e.target.value);
                    }}
                  />
                )}
              </FieldWrapper>
            </div>

            <div className="form-grid-2">
              <FieldWrapper
                id={`${idPrefix}-reg`}
                label="Charity Regulator"
                error={fieldErrors.regulator?.[0]}
              >
                {(props) => (
                  <select
                    {...props}
                    className="field-control"
                    disabled={!canManageSpace}
                    value={regulator}
                    onChange={(e) => {
                      props.onChange(e);
                      setRegulator(e.target.value as CharityRegulator | '');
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

              <FieldWrapper
                id={`${idPrefix}-cnum`}
                label="Charity Registration Number"
                hint={regulator ? REGULATOR_INFO[regulator].formatHint : undefined}
                error={fieldErrors.charityNumber?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control mono"
                    disabled={!canManageSpace}
                    value={charityNumber}
                    onChange={(e) => {
                      props.onChange(e);
                      setCharityNumber(e.target.value);
                    }}
                  />
                )}
              </FieldWrapper>
            </div>

            <fieldset className="field-fieldset" disabled={!canManageSpace}>
              <legend>Enabled Locales (UK First-Class Presets)</legend>
              <p className="field-hint">
                Enable Scottish Gaelic (<code>gd</code>), Welsh (<code>cy</code>), or custom BCP-47
                locales. The default locale cannot be unchecked.
              </p>
              <div className="row" style={{ gap: '1.25rem' }}>
                {LOCALE_PRESETS.map((preset) => {
                  const checked = locales.includes(preset.code);
                  const isDefault = defaultLocale === preset.code;
                  return (
                    <label key={preset.code} className="check-row">
                      <input
                        type="checkbox"
                        checked={checked}
                        disabled={!canManageSpace || isDefault}
                        onChange={() => toggleLocale(preset.code)}
                      />
                      <span>
                        <strong>{preset.name}</strong>{' '}
                        <span className="muted small-text">
                          ({preset.nativeName} · <code>{preset.code}</code>)
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>

              {extraLocales.length > 0 ? (
                <div className="row" style={{ marginBlockStart: '0.4rem' }}>
                  {extraLocales.map((code) => (
                    <span key={code} className="badge">
                      <code>{code}</code>
                      {canManageSpace && code !== defaultLocale ? (
                        <button
                          type="button"
                          className="btn btn-ghost"
                          style={{ minBlockSize: '20px', padding: '0 0.25rem' }}
                          aria-label={`Remove locale ${code}`}
                          onClick={() => toggleLocale(code)}
                        >
                          ×
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              ) : null}

              {canManageSpace ? (
                <div className="row" style={{ marginBlockStart: '0.5rem' }}>
                  <label htmlFor={`${idPrefix}-custom-loc`} className="visually-hidden">
                    Add custom BCP-47 locale
                  </label>
                  <input
                    id={`${idPrefix}-custom-loc`}
                    type="text"
                    className="field-control mono"
                    style={{ maxInlineSize: '200px' }}
                    placeholder="Add locale (e.g. pl, ur)"
                    value={customLocale}
                    onChange={(e) => {
                      setCustomLocale(e.target.value);
                      setCustomLocaleError(null);
                    }}
                  />
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={addCustomLocale}
                  >
                    <IconPlus size={14} />
                    <span>Add Locale</span>
                  </button>
                </div>
              ) : null}
              {customLocaleError ? <p className="field-error">{customLocaleError}</p> : null}
            </fieldset>

            <FieldWrapper
              id={`${idPrefix}-def-loc`}
              label="Default Fallback Locale"
              hint="Delivery API falls back to this locale whenever a translation is missing."
              error={fieldErrors.defaultLocale?.[0]}
            >
              {(props) => (
                <select
                  {...props}
                  className="field-control"
                  style={{ maxInlineSize: '260px' }}
                  disabled={!canManageSpace}
                  value={defaultLocale}
                  onChange={(e) => {
                    props.onChange(e);
                    setDefaultLocale(e.target.value);
                  }}
                >
                  {locales.map((code) => (
                    <option key={code} value={code}>
                      {code}
                    </option>
                  ))}
                </select>
              )}
            </FieldWrapper>

            {canManageSpace ? (
              <div className="row" style={{ justifyContent: 'flex-end' }}>
                <button
                  type="submit"
                  className="btn btn-primary"
                  disabled={savingSpace}
                  aria-busy={savingSpace ? 'true' : undefined}
                >
                  {savingSpace ? 'Saving…' : 'Save Space Settings'}
                </button>
              </div>
            ) : null}
          </form>

          {/* Team & Invitations (STRICTLY gated by members.manage) */}
          {canManageMembers ? (
            <section className="stack">
              <div className="row-between">
                <h2 style={{ margin: 0 }}>Team Members &amp; Invitations</h2>
              </div>

              {teamError ? (
                <div className="banner banner-danger" role="alert">
                  <div className="banner-content">{teamError}</div>
                </div>
              ) : null}

              <DataTable
                caption="Space Members"
                hideCaptionVisually
                columns={memberColumns}
                rows={members}
                getRowKey={(m) => m.userId}
              />

              {canMutateMembers ? (
                <form onSubmit={(e) => void handleCreateInvite(e)} className="card stack">
                  <h3 style={{ margin: 0 }}>Create Invitation Link</h3>
                  <p className="small-text muted" style={{ margin: 0 }}>
                    Leave email blank to create a single-use shareable link for a volunteer or
                    trustee.
                  </p>
                  <div className="form-grid-2">
                    <FieldWrapper
                      id={`${idPrefix}-inv-email`}
                      label="Recipient Email (optional)"
                      hint="Lock this invite to one email address, or leave blank."
                    >
                      {(props) => (
                        <input
                          {...props}
                          type="email"
                          className="field-control"
                          value={inviteEmail}
                          onChange={(e) => {
                            props.onChange(e);
                            setInviteEmail(e.target.value);
                          }}
                          placeholder="volunteer@charity.org.uk"
                        />
                      )}
                    </FieldWrapper>

                    <div className="form-grid-2">
                      <FieldWrapper id={`${idPrefix}-inv-role`} label="Role" required>
                        {(props) => (
                          <select
                            {...props}
                            className="field-control"
                            value={inviteRole}
                            onChange={(e) => {
                              props.onChange(e);
                              setInviteRole(e.target.value as SpaceRole);
                            }}
                          >
                            <option value="admin">Admin</option>
                            <option value="editor">Editor</option>
                            <option value="reviewer">Reviewer</option>
                          </select>
                        )}
                      </FieldWrapper>

                      <FieldWrapper id={`${idPrefix}-inv-exp`} label="Expires (days)">
                        {(props) => (
                          <input
                            {...props}
                            type="number"
                            className="field-control"
                            min={1}
                            max={30}
                            value={inviteExpiry}
                            onChange={(e) => {
                              props.onChange(e);
                              setInviteExpiry(Math.max(1, Math.min(30, Number(e.target.value) || 7)));
                            }}
                          />
                        )}
                      </FieldWrapper>
                    </div>
                  </div>
                  <div className="row" style={{ justifyContent: 'flex-end' }}>
                    <button
                      type="submit"
                      className="btn btn-primary"
                      disabled={creatingInvite}
                      aria-busy={creatingInvite ? 'true' : undefined}
                    >
                      <IconPlus size={16} />
                      <span>{creatingInvite ? 'Creating…' : 'Create Invite Link'}</span>
                    </button>
                  </div>
                </form>
              ) : null}

              <DataTable
                caption="Invitations"
                columns={inviteColumns}
                rows={invites}
                getRowKey={(i) => i.id}
                emptyState={
                  <div className="empty-state">
                    <p className="muted">No invitations have been created yet.</p>
                  </div>
                }
              />
            </section>
          ) : null}

          {/* Quotas & Usage */}
          {stats ? (
            <section className="card stack">
              <h2 style={{ margin: 0 }}>Quotas &amp; Resource Usage</h2>
              <div className="form-grid-2">
                <div className="stack-sm">
                  <div className="row-between small-text">
                    <strong>Entries</strong>
                    <span className="mono">
                      {stats.quotas.entries.used} / {stats.quotas.entries.limit}
                    </span>
                  </div>
                  <progress
                    className="cairn-progress"
                    value={stats.quotas.entries.used}
                    max={Math.max(1, stats.quotas.entries.limit)}
                  />
                </div>
                <div className="stack-sm">
                  <div className="row-between small-text">
                    <strong>Storage</strong>
                    <span className="mono">
                      {formatBytes(stats.quotas.storageBytes.used)} /{' '}
                      {formatBytes(stats.quotas.storageBytes.limit)}
                    </span>
                  </div>
                  <progress
                    className="cairn-progress"
                    value={stats.quotas.storageBytes.used}
                    max={Math.max(1, stats.quotas.storageBytes.limit)}
                  />
                </div>
                <div className="stack-sm">
                  <div className="row-between small-text">
                    <strong>Monthly API Requests ({stats.quotas.apiRequestsMonthly.yearMonth})</strong>
                    <span className="mono">
                      {stats.quotas.apiRequestsMonthly.used.toLocaleString('en-GB')} /{' '}
                      {stats.quotas.apiRequestsMonthly.limit.toLocaleString('en-GB')}
                    </span>
                  </div>
                  <progress
                    className="cairn-progress"
                    value={stats.quotas.apiRequestsMonthly.used}
                    max={Math.max(1, stats.quotas.apiRequestsMonthly.limit)}
                  />
                </div>
              </div>
            </section>
          ) : null}
        </div>
      )}

      <ModalDialog
        open={revealedInviteUrl !== null}
        onClose={() => setRevealedInviteUrl(null)}
        title="Invitation Link Created"
        description="Copy this single-use link now — Cairn stores only a cryptographic hash and cannot display this token again."
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                revealedInviteUrl && void copyText(revealedInviteUrl, 'Invitation URL')
              }
            >
              <IconCopy size={15} />
              <span>Copy Invite URL</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setRevealedInviteUrl(null)}
            >
              Done
            </button>
          </>
        }
      >
        {revealedInviteUrl ? (
          <pre role="region" aria-label="Invitation URL" tabIndex={0}>
            <code>{revealedInviteUrl}</code>
          </pre>
        ) : null}
      </ModalDialog>

      <ConfirmDialog
        open={removingMember !== null}
        onClose={() => setRemovingMember(null)}
        onConfirm={handleRemoveMember}
        title="Remove Team Member"
        confirmLabel="Remove Member"
        busy={busyAction}
        message={
          removingMember ? (
            <p>
              Remove <strong>{removingMember.name}</strong> ({removingMember.email}) from{' '}
              <strong>{activeSpace?.name}</strong>? They will immediately lose access to this space.
            </p>
          ) : null
        }
      />

      <ConfirmDialog
        open={revokingInvite !== null}
        onClose={() => setRevokingInvite(null)}
        onConfirm={handleRevokeInvite}
        title="Revoke Invitation"
        confirmLabel="Revoke Invitation"
        busy={busyAction}
        message={<p>Revoke this pending invitation link? It will no longer work.</p>}
      />
    </AppShell>
  );
}
