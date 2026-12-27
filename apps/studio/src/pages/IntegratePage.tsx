import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { WEBHOOK_EVENTS, type WebhookEvent } from '@cairn-cms/shared';
import { AppShell } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { DataTable, type DataTableColumn } from '../components/DataTable';
import { FieldWrapper } from '../components/FieldWrapper';
import {
  IconCheck,
  IconCopy,
  IconExternal,
  IconKey,
  IconPlus,
  IconTrash,
} from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { ModalDialog } from '../components/ModalDialog';
import { StatusPill } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { apiFetch, StudioApiError } from '../lib/api';
import { formatDateTime } from '../lib/format';
import {
  buildCliSnippets,
  buildIntegrationSnippets,
  type SnippetFramework,
} from '../lib/snippets';
import type {
  ApiKeyDTO,
  ContentTypeDTO,
  WebhookDeliveryDTO,
  WebhookDTO,
} from '../lib/types';

export function IntegratePage() {
  const { activeSpace, can, spaceReadOnly } = useAuth();
  const { announce } = useLiveAnnouncer();

  const spaceSlug = activeSpace?.slug ?? '';
  const defaultLocale = activeSpace?.defaultLocale ?? 'en-GB';
  const canReadIntegrate = can('integrate.read') || can('keys.manage');
  const canManageKeys = can('keys.manage') && !spaceReadOnly;
  const canManageWebhooks = can('webhooks.manage');
  const canMutateWebhooks = canManageWebhooks && !spaceReadOnly;

  const [apiKeys, setApiKeys] = useState<ApiKeyDTO[]>([]);
  const [contentTypes, setContentTypes] = useState<ContentTypeDTO[]>([]);
  const [webhooks, setWebhooks] = useState<WebhookDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [activeSnippet, setActiveSnippet] = useState<SnippetFramework>('nextjs');

  // Create API key dialog
  const [createKeyOpen, setCreateKeyOpen] = useState(false);
  const [newKeyName, setNewKeyName] = useState('');
  const [newKeyType, setNewKeyType] = useState<'delivery' | 'preview'>('delivery');
  const [creatingKey, setCreatingKey] = useState(false);
  const [keyFormError, setKeyFormError] = useState<string | null>(null);
  const [revealedKey, setRevealedKey] = useState<{ name: string; type: string; key: string } | null>(
    null,
  );
  const [revokingKey, setRevokingKey] = useState<ApiKeyDTO | null>(null);
  const [busyAction, setBusyAction] = useState(false);

  // Webhook modals
  const [webhookModalOpen, setWebhookModalOpen] = useState(false);
  const [editingWebhook, setEditingWebhook] = useState<WebhookDTO | null>(null);
  const [whName, setWhName] = useState('');
  const [whUrl, setWhUrl] = useState('');
  const [whEvents, setWhEvents] = useState<WebhookEvent[]>(['entry.published', 'entry.unpublished']);
  const [whActive, setWhActive] = useState(true);
  const [whError, setWhError] = useState<string | null>(null);
  const [savingWh, setSavingWh] = useState(false);
  const [revealedSecret, setRevealedSecret] = useState<{ name: string; secret: string } | null>(
    null,
  );
  const [deletingWebhook, setDeletingWebhook] = useState<WebhookDTO | null>(null);
  const [pingResult, setPingResult] = useState<Record<string, WebhookDeliveryDTO>>({});
  const [pingingId, setPingingId] = useState<string | null>(null);

  // Delivery logs modal
  const [logsWebhook, setLogsWebhook] = useState<WebhookDTO | null>(null);
  const [deliveries, setDeliveries] = useState<WebhookDeliveryDTO[]>([]);
  const [loadingLogs, setLoadingLogs] = useState(false);

  const idPrefix = useId();
  const mountedRef = useRef(true);
  const activeSpaceRef = useRef(spaceSlug);
  activeSpaceRef.current = spaceSlug;
  const loadSeqRef = useRef(0);
  const logsSeqRef = useRef(0);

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
    setApiKeys([]);
    setContentTypes([]);
    setWebhooks([]);
    setPingResult({});
    setPingingId(null);
    setCreateKeyOpen(false);
    setNewKeyName('');
    setCreatingKey(false);
    setKeyFormError(null);
    setRevealedKey(null);
    setRevealedSecret(null);
    setLogsWebhook(null);
    setDeliveries([]);
    setLoadingLogs(false);
    setEditingWebhook(null);
    setWebhookModalOpen(false);
    setSavingWh(false);
    setWhError(null);
    setRevokingKey(null);
    setDeletingWebhook(null);
    setBusyAction(false);
    setError(null);
  }, []);

  useEffect(() => {
    loadSeqRef.current += 1;
    logsSeqRef.current += 1;
    resetSpaceState();
  }, [spaceSlug, resetSpaceState]);

  const loadAll = useCallback(async () => {
    const targetSpace = spaceSlug;
    if (!targetSpace || !canReadIntegrate) {
      resetSpaceState();
      setLoading(false);
      return;
    }
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const [keysRes, typesRes] = await Promise.all([
        apiFetch<{ items: ApiKeyDTO[] }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/api-keys`,
        ),
        apiFetch<{ items: ContentTypeDTO[] }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types`,
        ),
      ]);
      if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
        return;
      }
      setApiKeys(keysRes.items);
      setContentTypes(typesRes.items);

      // STRICT RBAC query gating: NEVER call GET /webhooks without webhooks.manage!
      if (canManageWebhooks) {
        const whRes = await apiFetch<{ items: WebhookDTO[] }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/webhooks`,
        );
        if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
          return;
        }
        setWebhooks(whRes.items);
      } else {
        setWebhooks([]);
      }
    } catch (err) {
      if (loadSeqRef.current !== seq || !isCurrentSpace(targetSpace)) {
        return;
      }
      setApiKeys([]);
      setContentTypes([]);
      setWebhooks([]);
      setError(err instanceof Error ? err.message : 'Unable to load integration settings.');
    } finally {
      if (loadSeqRef.current === seq && isCurrentSpace(targetSpace)) {
        setLoading(false);
      }
    }
  }, [spaceSlug, canReadIntegrate, canManageWebhooks, resetSpaceState, isCurrentSpace]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const baseUrl =
    typeof window !== 'undefined' && window.location.origin
      ? window.location.origin
      : 'http://localhost:3000';

  const sampleType = useMemo(() => {
    const nonSingleton = contentTypes.find((ct) => !ct.isSingleton);
    return nonSingleton?.apiId ?? contentTypes[0]?.apiId ?? 'news_story';
  }, [contentTypes]);

  const snippets = useMemo(
    () =>
      buildIntegrationSnippets({
        baseUrl,
        spaceSlug: spaceSlug || 'forth-community-pantry',
        defaultLocale,
        sampleType,
      }),
    [baseUrl, spaceSlug, defaultLocale, sampleType],
  );

  const cli = useMemo(
    () => buildCliSnippets({ baseUrl, spaceSlug: spaceSlug || 'forth-community-pantry' }),
    [baseUrl, spaceSlug],
  );

  const currentSnippet = snippets.find((s) => s.id === activeSnippet) ?? snippets[0]!;

  const copyText = async (text: string, label: string) => {
    try {
      await navigator.clipboard.writeText(text);
      announce(`${label} copied to clipboard`);
    } catch {
      announce('Copy failed — please select and copy manually.');
    }
  };

  const handleCreateKey = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    if (!newKeyName.trim()) {
      setKeyFormError('Enter a name for this API key.');
      return;
    }
    setCreatingKey(true);
    setKeyFormError(null);
    try {
      const res = await apiFetch<{ apiKey: ApiKeyDTO; key: string }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/api-keys`,
        {
          method: 'POST',
          body: { name: newKeyName.trim(), type: newKeyType },
        },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setApiKeys((prev) => [res.apiKey, ...prev]);
      setCreateKeyOpen(false);
      setNewKeyName('');
      setRevealedKey({ name: res.apiKey.name, type: res.apiKey.type, key: res.key });
      announce(`Created API key ${res.apiKey.name}`);
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setKeyFormError(err instanceof StudioApiError ? err.message : 'Unable to create API key.');
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setCreatingKey(false);
      }
    }
  };

  const handleRevokeKey = async () => {
    const targetSpace = spaceSlug;
    const targetKey = revokingKey;
    if (!targetSpace || !targetKey) return;
    if (targetKey.spaceId && activeSpace?.id && targetKey.spaceId !== activeSpace.id) {
      return;
    }
    setBusyAction(true);
    try {
      await apiFetch(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/api-keys/${encodeURIComponent(targetKey.id)}`,
        { method: 'DELETE' },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setApiKeys((prev) => prev.filter((k) => k.id !== targetKey.id));
      announce(`Revoked API key ${targetKey.name}`);
      setRevokingKey(null);
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setError(err instanceof StudioApiError ? err.message : 'Unable to revoke API key.');
      setRevokingKey(null);
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setBusyAction(false);
      }
    }
  };

  const openWebhookModal = (existing?: WebhookDTO) => {
    if (existing) {
      setEditingWebhook(existing);
      setWhName(existing.name);
      setWhUrl(existing.url);
      setWhEvents([...existing.events]);
      setWhActive(existing.isActive);
    } else {
      setEditingWebhook(null);
      setWhName('');
      setWhUrl('');
      setWhEvents(['entry.published', 'entry.unpublished']);
      setWhActive(true);
    }
    setWhError(null);
    setWebhookModalOpen(true);
  };

  const handleSaveWebhook = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSpace = spaceSlug;
    const targetWebhook = editingWebhook;
    if (!targetSpace) return;
    if (targetWebhook?.spaceId && activeSpace?.id && targetWebhook.spaceId !== activeSpace.id) {
      return;
    }
    setWhError(null);
    if (!whName.trim() || !whUrl.trim()) {
      setWhError('Name and endpoint URL are required.');
      return;
    }
    if (whEvents.length === 0) {
      setWhError('Select at least one webhook event.');
      return;
    }

    setSavingWh(true);
    try {
      if (targetWebhook) {
        const res = await apiFetch<{ webhook: WebhookDTO }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/webhooks/${encodeURIComponent(targetWebhook.id)}`,
          {
            method: 'PATCH',
            body: {
              name: whName.trim(),
              url: whUrl.trim(),
              events: whEvents,
              isActive: whActive,
            },
          },
        );
        if (!isCurrentSpace(targetSpace)) return;
        setWebhooks((prev) => prev.map((w) => (w.id === res.webhook.id ? res.webhook : w)));
        setWebhookModalOpen(false);
        announce(`Updated webhook ${res.webhook.name}`);
      } else {
        const res = await apiFetch<{ webhook: WebhookDTO; signingSecret: string }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/webhooks`,
          {
            method: 'POST',
            body: {
              name: whName.trim(),
              url: whUrl.trim(),
              events: whEvents,
              isActive: whActive,
            },
          },
        );
        if (!isCurrentSpace(targetSpace)) return;
        setWebhooks((prev) => [res.webhook, ...prev]);
        setWebhookModalOpen(false);
        setRevealedSecret({ name: res.webhook.name, secret: res.signingSecret });
        announce(`Created webhook ${res.webhook.name}`);
      }
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      if (err instanceof StudioApiError && err.code === 'SSRF_BLOCKED') {
        setWhError(
          'Endpoint URL blocked by SSRF protection (private, loopback, and cloud metadata addresses are disallowed).',
        );
      } else {
        setWhError(err instanceof StudioApiError ? err.message : 'Unable to save webhook.');
      }
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setSavingWh(false);
      }
    }
  };

  const handleDeleteWebhook = async () => {
    const targetSpace = spaceSlug;
    const targetWebhook = deletingWebhook;
    if (!targetSpace || !targetWebhook) return;
    if (targetWebhook.spaceId && activeSpace?.id && targetWebhook.spaceId !== activeSpace.id) {
      return;
    }
    setBusyAction(true);
    try {
      await apiFetch(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/webhooks/${encodeURIComponent(targetWebhook.id)}`,
        { method: 'DELETE' },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setWebhooks((prev) => prev.filter((w) => w.id !== targetWebhook.id));
      announce(`Deleted webhook ${targetWebhook.name}`);
      setDeletingWebhook(null);
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setError(err instanceof StudioApiError ? err.message : 'Unable to delete webhook.');
      setDeletingWebhook(null);
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setBusyAction(false);
      }
    }
  };

  const handleTestPing = async (wh: WebhookDTO) => {
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    if (wh.spaceId && activeSpace?.id && wh.spaceId !== activeSpace.id) {
      return;
    }
    setPingingId(wh.id);
    try {
      const res = await apiFetch<{ delivery: WebhookDeliveryDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/webhooks/${encodeURIComponent(wh.id)}/test`,
        { method: 'POST' },
      );
      if (!isCurrentSpace(targetSpace)) return;
      setPingResult((prev) => ({ ...prev, [wh.id]: res.delivery }));
      announce(`Test ping for ${wh.name}: ${res.delivery.status}`);
    } catch (err) {
      if (!isCurrentSpace(targetSpace)) return;
      setError(err instanceof StudioApiError ? err.message : 'Test ping failed.');
    } finally {
      if (isCurrentSpace(targetSpace)) {
        setPingingId(null);
      }
    }
  };

  const openDeliveryLogs = async (wh: WebhookDTO) => {
    const targetSpace = spaceSlug;
    if (!targetSpace) return;
    if (wh.spaceId && activeSpace?.id && wh.spaceId !== activeSpace.id) {
      return;
    }
    const seq = ++logsSeqRef.current;
    setLogsWebhook(wh);
    setDeliveries([]);
    setLoadingLogs(true);
    try {
      const res = await apiFetch<{ items: WebhookDeliveryDTO[] }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/webhooks/${encodeURIComponent(wh.id)}/deliveries?limit=20`,
      );
      if (logsSeqRef.current !== seq || !isCurrentSpace(targetSpace)) return;
      setDeliveries(res.items);
    } catch (err) {
      if (logsSeqRef.current !== seq || !isCurrentSpace(targetSpace)) return;
      setError(err instanceof StudioApiError ? err.message : 'Unable to load delivery logs.');
    } finally {
      if (logsSeqRef.current === seq && isCurrentSpace(targetSpace)) {
        setLoadingLogs(false);
      }
    }
  };

  if (!canReadIntegrate) {
    return (
      <AppShell title="Integrate Hub" pageTitle="Integrate Hub | Cairn Studio">
        <div className="banner banner-warning" role="alert">
          <div className="banner-content">
            Your role (<code>{activeSpace?.role}</code>) does not have permission to view API
            integration settings.
          </div>
        </div>
      </AppShell>
    );
  }

  const keyColumns: DataTableColumn<ApiKeyDTO>[] = [
    {
      key: 'name',
      header: 'Key Name',
      isRowHeader: true,
      render: (k) => <strong>{k.name}</strong>,
    },
    {
      key: 'type',
      header: 'Type',
      render: (k) => <StatusPill tone={k.type} />,
    },
    {
      key: 'prefix',
      header: 'Key Prefix',
      render: (k) => <code>{k.keyPrefix}…</code>,
    },
    {
      key: 'lastUsed',
      header: 'Last Used',
      render: (k) => <span className="small-text muted">{formatDateTime(k.lastUsedAt)}</span>,
    },
    {
      key: 'actions',
      header: 'Actions',
      align: 'end',
      render: (k) =>
        canManageKeys ? (
          <button
            type="button"
            className="btn btn-danger-outline btn-sm"
            onClick={() => setRevokingKey(k)}
          >
            <IconTrash size={14} />
            <span>Revoke</span>
          </button>
        ) : (
          '—'
        ),
    },
  ];

  return (
    <AppShell
      title="Integrate Hub"
      pageTitle="Integrate Hub | Cairn Studio"
      subtitle="Connect Next.js, Astro, Eleventy, or any static site using Delivery/Preview keys, @cairn-cms/sdk, CLI typegen, and signed webhooks."
      actions={
        <a
          href={cli.openApiUrl}
          target="_blank"
          rel="noopener noreferrer"
          className="btn btn-secondary"
        >
          <span>OpenAPI 3.1 Spec</span>
          <IconExternal size={15} />
        </a>
      }
    >
      {error ? (
        <div className="banner banner-danger" role="alert" style={{ marginBlockEnd: '1rem' }}>
          <div className="banner-content">{error}</div>
        </div>
      ) : null}

      {loading ? (
        <div className="empty-state" role="status">
          <div className="spinner" aria-hidden="true" />
          <p className="muted">Loading integration hub…</p>
        </div>
      ) : (
        <div className="stack-lg">
          {/* 1. API Keys */}
          <section className="stack" aria-label="API keys">
            <div className="row-between">
              <div>
                <h2 style={{ margin: 0 }}>Delivery &amp; Preview API Keys</h2>
                <p className="small-text muted" style={{ margin: '0.2rem 0 0' }}>
                  <strong>Delivery</strong> keys (<code>crn_live_*</code>) serve published content
                  only. <strong>Preview</strong> keys (<code>crn_prev_*</code>) unlock{' '}
                  <code>?preview=1</code> draft previews.
                </p>
              </div>
              {canManageKeys ? (
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => {
                    setNewKeyName('');
                    setNewKeyType('delivery');
                    setKeyFormError(null);
                    setCreateKeyOpen(true);
                  }}
                >
                  <IconKey size={15} />
                  <span>Create API Key</span>
                </button>
              ) : null}
            </div>

            <DataTable
              caption="Space API Keys"
              hideCaptionVisually
              columns={keyColumns}
              rows={apiKeys}
              getRowKey={(k) => k.id}
              emptyState={
                <div className="empty-state">
                  <p className="muted">No active API keys yet.</p>
                </div>
              }
            />
          </section>

          {/* 2. Copy-Paste Framework Snippets */}
          <section className="card stack" aria-label="Code snippets">
            <div className="row-between">
              <div>
                <h2 style={{ margin: 0 }}>Quick-Start Code Snippets</h2>
                <p className="small-text muted" style={{ margin: '0.2rem 0 0' }}>
                  Pre-configured for space <code>{spaceSlug}</code> (<code>{defaultLocale}</code>,{' '}
                  <code>{sampleType}</code>).
                </p>
              </div>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void copyText(currentSnippet.code, `${currentSnippet.label} snippet`)}
              >
                <IconCopy size={14} />
                <span>Copy Snippet</span>
              </button>
            </div>

            <div role="tablist" aria-label="Framework snippets" className="tab-list">
              {snippets.map((tab) => (
                <button
                  key={tab.id}
                  type="button"
                  role="tab"
                  aria-selected={activeSnippet === tab.id}
                  className="tab-btn"
                  onClick={() => setActiveSnippet(tab.id)}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            <pre
              role="region"
              aria-label={`${currentSnippet.label} integration snippet`}
              tabIndex={0}
            >
              <code>{currentSnippet.code}</code>
            </pre>
          </section>

          {/* 3. CLI & OpenAPI */}
          <section className="card stack" aria-label="CLI and OpenAPI">
            <h2 style={{ margin: 0 }}>CLI Type Generation &amp; OpenAPI 3.1</h2>
            <p className="small-text muted" style={{ margin: 0 }}>
              Generate strict TypeScript interfaces directly from your live charity schema using{' '}
              <code>@cairn-cms/cli</code>.
            </p>
            <div className="stack-sm">
              <div className="row-between">
                <strong className="small-text">Scaffold a site integration</strong>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void copyText(cli.initCommand, 'cairn init command')}
                >
                  <IconCopy size={14} />
                  <span>Copy</span>
                </button>
              </div>
              <pre role="region" aria-label="cairn init command" tabIndex={0}>
                <code>{cli.initCommand}</code>
              </pre>
            </div>
            <div className="stack-sm">
              <div className="row-between">
                <strong className="small-text">Generate TypeScript types from live schema</strong>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => void copyText(cli.typegenCommand, 'cairn typegen command')}
                >
                  <IconCopy size={14} />
                  <span>Copy</span>
                </button>
              </div>
              <pre role="region" aria-label="cairn typegen command" tabIndex={0}>
                <code>{cli.typegenCommand}</code>
              </pre>
            </div>
          </section>

          {/* 4. Webhooks (STRICTLY gated by webhooks.manage) */}
          <section className="stack" aria-label="Webhooks">
            <div className="row-between">
              <div>
                <h2 style={{ margin: 0 }}>HMAC-SHA256 Webhooks</h2>
                <p className="small-text muted" style={{ margin: '0.2rem 0 0' }}>
                  Trigger static site rebuilds automatically with{' '}
                  <code>X-Cairn-Signature-256</code> verification and SSRF protection.
                </p>
              </div>
              {canMutateWebhooks ? (
                <button
                  type="button"
                  className="btn btn-secondary"
                  onClick={() => openWebhookModal()}
                >
                  <IconPlus size={15} />
                  <span>New Webhook</span>
                </button>
              ) : null}
            </div>

            {!canManageWebhooks ? (
              <div className="card-stone small-text muted">
                Webhook management requires space Admin access.
              </div>
            ) : webhooks.length === 0 ? (
              <div className="empty-state">
                <p className="muted">No webhooks configured yet.</p>
              </div>
            ) : (
              <div className="stack">
                {webhooks.map((wh) => {
                  const lastPing = pingResult[wh.id];
                  return (
                    <article key={wh.id} className="card stack-sm">
                      <div className="row-between">
                        <div className="row" style={{ gap: '0.5rem' }}>
                          <strong>{wh.name}</strong>
                          <StatusPill
                            tone={wh.isActive ? 'active' : 'archived'}
                            label={wh.isActive ? 'Active' : 'Paused'}
                          />
                        </div>
                        <div className="row" style={{ gap: '0.4rem' }}>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            disabled={!canMutateWebhooks || pingingId === wh.id}
                            onClick={() => void handleTestPing(wh)}
                          >
                            {pingingId === wh.id ? 'Pinging…' : 'Send Test Ping'}
                          </button>
                          <button
                            type="button"
                            className="btn btn-secondary btn-sm"
                            onClick={() => void openDeliveryLogs(wh)}
                          >
                            Delivery Logs
                          </button>
                          {canMutateWebhooks ? (
                            <>
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => openWebhookModal(wh)}
                              >
                                Edit
                              </button>
                              <button
                                type="button"
                                className="btn btn-danger-outline btn-sm"
                                onClick={() => setDeletingWebhook(wh)}
                              >
                                Delete
                              </button>
                            </>
                          ) : null}
                        </div>
                      </div>
                      <code className="xs-text">{wh.url}</code>
                      <div className="row" style={{ gap: '0.35rem' }}>
                        {wh.events.map((ev) => (
                          <span key={ev} className="badge mono">
                            {ev}
                          </span>
                        ))}
                      </div>
                      {lastPing ? (
                        <div className="row small-text">
                          <StatusPill
                            tone={lastPing.status === 'success' ? 'approved' : 'rejected'}
                            label={`Ping: ${lastPing.status}${lastPing.responseStatus ? ` (HTTP ${lastPing.responseStatus})` : ''}`}
                          />
                          {lastPing.durationMs !== null ? (
                            <span className="muted xs-text">{lastPing.durationMs} ms</span>
                          ) : null}
                          {lastPing.errorMessage ? (
                            <span className="xs-text muted">{lastPing.errorMessage}</span>
                          ) : null}
                        </div>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </div>
      )}

      {/* Create API Key Dialog */}
      <ModalDialog
        open={createKeyOpen}
        onClose={() => setCreateKeyOpen(false)}
        title="Create API Key"
        description="Keys are hashed with SHA-256. The full secret is shown once immediately after creation."
        size="sm"
      >
        <form onSubmit={(e) => void handleCreateKey(e)} className="stack">
          {keyFormError ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{keyFormError}</div>
            </div>
          ) : null}

          <FieldWrapper id={`${idPrefix}-k-name`} label="Key Name" required>
            {(props) => (
              <input
                {...props}
                type="text"
                className="field-control"
                required
                placeholder="e.g. Astro Production Build"
                value={newKeyName}
                onChange={(e) => {
                  props.onChange(e);
                  setNewKeyName(e.target.value);
                }}
              />
            )}
          </FieldWrapper>

          <fieldset className="field-fieldset">
            <legend>Key Type</legend>
            <label className="check-row">
              <input
                type="radio"
                name="keyType"
                value="delivery"
                checked={newKeyType === 'delivery'}
                onChange={() => setNewKeyType('delivery')}
              />
              <span>
                <strong>Delivery</strong> — published entries only (<code>crn_live_*</code>)
              </span>
            </label>
            <label className="check-row">
              <input
                type="radio"
                name="keyType"
                value="preview"
                checked={newKeyType === 'preview'}
                onChange={() => setNewKeyType('preview')}
              />
              <span>
                <strong>Preview</strong> — includes drafts via <code>?preview=1</code> (
                <code>crn_prev_*</code>)
              </span>
            </label>
          </fieldset>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setCreateKeyOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={creatingKey}
              aria-busy={creatingKey ? 'true' : undefined}
            >
              {creatingKey ? 'Creating…' : 'Create Key'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* One-Time API Key Secret Reveal */}
      <ModalDialog
        open={revealedKey !== null}
        onClose={() => setRevealedKey(null)}
        title="Save Your New API Key"
        description="Save this key now — Cairn stores only a SHA-256 hash and cannot display it again."
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => revealedKey && void copyText(revealedKey.key, 'API key')}
            >
              <IconCopy size={15} />
              <span>Copy API Key</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setRevealedKey(null)}
            >
              <IconCheck size={15} />
              <span>I Have Saved It</span>
            </button>
          </>
        }
      >
        {revealedKey ? (
          <div className="stack-sm">
            <p className="small-text" style={{ margin: 0 }}>
              <strong>{revealedKey.name}</strong> ({revealedKey.type})
            </p>
            <pre role="region" aria-label="One-time API key" tabIndex={0}>
              <code>{revealedKey.key}</code>
            </pre>
          </div>
        ) : null}
      </ModalDialog>

      {/* Create / Edit Webhook Dialog */}
      <ModalDialog
        open={webhookModalOpen}
        onClose={() => setWebhookModalOpen(false)}
        title={editingWebhook ? `Edit Webhook: ${editingWebhook.name}` : 'New Webhook'}
        size="md"
      >
        <form onSubmit={(e) => void handleSaveWebhook(e)} className="stack">
          {whError ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{whError}</div>
            </div>
          ) : null}

          <FieldWrapper id={`${idPrefix}-wh-name`} label="Name" required>
            {(props) => (
              <input
                {...props}
                type="text"
                className="field-control"
                required
                placeholder="e.g. Deploy Hook"
                value={whName}
                onChange={(e) => {
                  props.onChange(e);
                  setWhName(e.target.value);
                }}
              />
            )}
          </FieldWrapper>

          <FieldWrapper
            id={`${idPrefix}-wh-url`}
            label="Endpoint URL"
            required
            hint="Must be a public https:// (or http://) endpoint. Private/local IPs are blocked by SSRF protection."
          >
            {(props) => (
              <input
                {...props}
                type="url"
                className="field-control"
                required
                placeholder="https://api.example.org/hooks/cairn"
                value={whUrl}
                onChange={(e) => {
                  props.onChange(e);
                  setWhUrl(e.target.value);
                }}
              />
            )}
          </FieldWrapper>

          <fieldset className="field-fieldset">
            <legend>Events *</legend>
            {WEBHOOK_EVENTS.map((ev) => (
              <label key={ev} className="check-row">
                <input
                  type="checkbox"
                  checked={whEvents.includes(ev)}
                  onChange={(e) =>
                    setWhEvents((prev) =>
                      e.target.checked ? [...prev, ev] : prev.filter((x) => x !== ev),
                    )
                  }
                />
                <code className="xs-text">{ev}</code>
              </label>
            ))}
          </fieldset>

          <label className="check-row">
            <input
              type="checkbox"
              checked={whActive}
              onChange={(e) => setWhActive(e.target.checked)}
            />
            <span>Active (deliver events immediately)</span>
          </label>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setWebhookModalOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={savingWh}
              aria-busy={savingWh ? 'true' : undefined}
            >
              {savingWh ? 'Saving…' : editingWebhook ? 'Save Webhook' : 'Create Webhook'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* One-Time Webhook Signing Secret Reveal */}
      <ModalDialog
        open={revealedSecret !== null}
        onClose={() => setRevealedSecret(null)}
        title="Webhook Signing Secret"
        description="Save this secret now — it will not be shown again."
        size="md"
        footer={
          <>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() =>
                revealedSecret && void copyText(revealedSecret.secret, 'Signing secret')
              }
            >
              <IconCopy size={15} />
              <span>Copy Secret</span>
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => setRevealedSecret(null)}
            >
              Done
            </button>
          </>
        }
      >
        {revealedSecret ? (
          <div className="stack-sm">
            <pre role="region" aria-label="Webhook signing secret" tabIndex={0}>
              <code>{revealedSecret.secret}</code>
            </pre>
            <p className="xs-text muted" style={{ margin: 0 }}>
              Verify incoming deliveries with{' '}
              <code>{'X-Cairn-Signature-256: sha256=HMAC_SHA256(secret, "${timestamp}.${rawBody}")'}</code>.
            </p>
          </div>
        ) : null}
      </ModalDialog>

      {/* Delivery Logs Modal */}
      <ModalDialog
        open={logsWebhook !== null}
        onClose={() => setLogsWebhook(null)}
        title={logsWebhook ? `Delivery Logs: ${logsWebhook.name}` : 'Delivery Logs'}
        size="lg"
        footer={
          <button type="button" className="btn btn-primary" onClick={() => setLogsWebhook(null)}>
            Close
          </button>
        }
      >
        {loadingLogs ? (
          <div className="empty-state">
            <div className="spinner" aria-hidden="true" />
            <p className="muted">Loading deliveries…</p>
          </div>
        ) : deliveries.length === 0 ? (
          <div className="empty-state">
            <p className="muted">No deliveries recorded for this webhook yet.</p>
          </div>
        ) : (
          <div className="stack-sm">
            {deliveries.map((d) => (
              <details key={d.id} className="card-stone">
                <summary className="row-between" style={{ cursor: 'pointer' }}>
                  <div className="row" style={{ gap: '0.5rem' }}>
                    <StatusPill
                      tone={d.status === 'success' ? 'approved' : 'rejected'}
                      label={d.status}
                    />
                    <code className="xs-text">{d.event}</code>
                    {d.isTest ? <span className="badge">Test</span> : null}
                  </div>
                  <span className="xs-text muted">
                    {d.responseStatus ? `HTTP ${d.responseStatus} · ` : ''}
                    {d.durationMs !== null ? `${d.durationMs}ms · ` : ''}
                    {formatDateTime(d.createdAt)}
                  </span>
                </summary>
                <div className="stack-sm" style={{ marginBlockStart: '0.75rem' }}>
                  {d.errorMessage ? <p className="field-error">{d.errorMessage}</p> : null}
                  <pre role="region" aria-label="Webhook payload" tabIndex={0}>
                    <code>{JSON.stringify(d.payload, null, 2)}</code>
                  </pre>
                  {d.responseBody ? (
                    <pre role="region" aria-label="Webhook response body" tabIndex={0}>
                      <code>{d.responseBody}</code>
                    </pre>
                  ) : null}
                </div>
              </details>
            ))}
          </div>
        )}
      </ModalDialog>

      <ConfirmDialog
        open={revokingKey !== null}
        onClose={() => setRevokingKey(null)}
        onConfirm={handleRevokeKey}
        title="Revoke API Key"
        confirmLabel="Revoke Key"
        busy={busyAction}
        message={
          revokingKey ? (
            <p style={{ margin: 0 }}>
              Revoke <strong>{revokingKey.name}</strong> (<code>{revokingKey.keyPrefix}…</code>)?
              Any websites using this key will immediately stop authenticating.
            </p>
          ) : null
        }
      />

      <ConfirmDialog
        open={deletingWebhook !== null}
        onClose={() => setDeletingWebhook(null)}
        onConfirm={handleDeleteWebhook}
        title="Delete Webhook"
        confirmLabel="Delete Webhook"
        busy={busyAction}
        message={
          deletingWebhook ? (
            <p style={{ margin: 0 }}>
              Delete webhook <strong>{deletingWebhook.name}</strong> and its delivery logs?
            </p>
          ) : null
        }
      />
    </AppShell>
  );
}
