import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { slugifyEntrySlug, type RichTextDocument } from '@cairn-cms/shared';
import { AltTextAuditBanner } from '../components/AltTextAuditBanner';
import { AppShell } from '../components/AppShell';
import { ConfirmDialog } from '../components/ConfirmDialog';
import { FieldRenderer } from '../components/FieldRenderer';
import {
  IconArchive,
  IconCheck,
  IconClock,
  IconExternal,
  IconTrash,
} from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { ModalDialog } from '../components/ModalDialog';
import { StatusPill } from '../components/StatusPill';
import { useAuth } from '../context/AuthContext';
import { apiFetch, extractFieldErrors, StudioApiError } from '../lib/api';
import {
  buildEntryPayload,
  buildInitialEntryFields,
  datetimeLocalToIso,
  extractLinkedIds,
  getFieldErrorForLocale,
  isEmptyFieldValue,
  isoToDatetimeLocal,
  readFieldValue,
  writeFieldValue,
} from '../lib/entry-fields';
import { buildPreviewUrl, formatDateTime } from '../lib/format';
import type {
  AdminEntryDTO,
  AssetDTO,
  ContentTypeDTO,
  EntryRevisionDTO,
  WcagViolationDetail,
} from '../lib/types';
import { extractServerWcagViolations, updateRichTextImageAlt } from '../lib/wcag-audit';

export function EntryEditorPage() {
  const { typeSlug = '', entryId } = useParams<{ typeSlug: string; entryId?: string }>();
  const isNew = !entryId;
  const { activeSpace, can, spaceReadOnly } = useAuth();
  const { announce } = useLiveAnnouncer();
  const navigate = useNavigate();

  const spaceSlug = activeSpace?.slug ?? '';
  const defaultLocale = activeSpace?.defaultLocale ?? 'en-GB';
  const spaceLocales = useMemo(
    () => (activeSpace?.locales.length ? activeSpace.locales : [defaultLocale]),
    [activeSpace?.locales, defaultLocale],
  );

  const canWrite = can('entries.write') && !spaceReadOnly;
  const canPublish = can('entries.publish') && !spaceReadOnly;
  const canDelete = can('entries.delete') && !spaceReadOnly;
  const canEditAssets = can('assets.write') && !spaceReadOnly;

  const [contentType, setContentType] = useState<ContentTypeDTO | null>(null);
  const [entry, setEntry] = useState<AdminEntryDTO | null>(null);
  const [revisions, setRevisions] = useState<EntryRevisionDTO[]>([]);
  const [formFields, setFormFields] = useState<Record<string, unknown>>({});
  const [originalFields, setOriginalFields] = useState<Record<string, unknown>>({});
  const [dirty, setDirty] = useState(false);
  const [slugManual, setSlugManual] = useState(!isNew);
  const [activeLocale, setActiveLocale] = useState(defaultLocale);
  const [changeSummary, setChangeSummary] = useState('');

  const [assetsById, setAssetsById] = useState<Record<string, AssetDTO>>({});
  const [entriesById, setEntriesById] = useState<Record<string, AdminEntryDTO>>({});
  const [serverWcagViolations, setServerWcagViolations] = useState<WcagViolationDetail[]>([]);

  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [jsonSyntaxErrors, setJsonSyntaxErrors] = useState<Record<string, boolean>>({});
  const [formSyncSeq, setFormSyncSeq] = useState(0);

  const handleJsonErrorChange = useCallback((fieldKey: string, hasError: boolean) => {
    setJsonSyntaxErrors((prev) => {
      const current = Boolean(prev[fieldKey]);
      if (current === hasError) return prev;
      if (!hasError) {
        const next = { ...prev };
        delete next[fieldKey];
        return next;
      }
      return { ...prev, [fieldKey]: true };
    });
  }, []);

  // Dialogs
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [schedPublish, setSchedPublish] = useState('');
  const [schedUnpublish, setSchedUnpublish] = useState('');
  const [schedError, setSchedError] = useState<string | null>(null);

  const [archiveOpen, setArchiveOpen] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);

  const [previewRevision, setPreviewRevision] = useState<EntryRevisionDTO | null>(null);
  const [rollbackRevision, setRollbackRevision] = useState<EntryRevisionDTO | null>(null);
  const [rollbackPublish, setRollbackPublish] = useState(false);

  const summaryId = useId();
  const schedPubId = useId();
  const schedUnpubId = useId();

  const routeTargetKey = `${spaceSlug}::${typeSlug}::${isNew ? '__new__' : (entryId ?? '')}`;
  const mountedRef = useRef(true);
  const activeSpaceRef = useRef(spaceSlug);
  activeSpaceRef.current = spaceSlug;
  const routeTargetKeyRef = useRef(routeTargetKey);
  routeTargetKeyRef.current = routeTargetKey;
  const loadSeqRef = useRef(0);
  const skipNextRouteLoadKeyRef = useRef<string | null>(null);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isCurrentTarget = useCallback(
    (targetSpace: string, targetKey: string, altTargetKey?: string) =>
      mountedRef.current &&
      activeSpaceRef.current === targetSpace &&
      (routeTargetKeyRef.current === targetKey ||
        (altTargetKey !== undefined && routeTargetKeyRef.current === altTargetKey)),
    [],
  );

  const resetEditorState = useCallback((nextIsNew: boolean) => {
    setContentType(null);
    setEntry(null);
    setRevisions([]);
    setFormFields({});
    setOriginalFields({});
    setDirty(false);
    setSlugManual(!nextIsNew);
    setChangeSummary('');
    setAssetsById({});
    setEntriesById({});
    setServerWcagViolations([]);
    setBusyAction(null);
    setError(null);
    setNotice(null);
    setFieldErrors({});
    setJsonSyntaxErrors({});
    setFormSyncSeq((s) => s + 1);
    setScheduleOpen(false);
    setSchedPublish('');
    setSchedUnpublish('');
    setSchedError(null);
    setArchiveOpen(false);
    setDeleteOpen(false);
    setPreviewRevision(null);
    setRollbackRevision(null);
    setRollbackPublish(false);
  }, []);

  useEffect(() => {
    if (!spaceLocales.includes(activeLocale)) {
      setActiveLocale(defaultLocale);
    }
  }, [spaceLocales, activeLocale, defaultLocale]);

  const hydrateLinks = useCallback(
    async (
      ct: ContentTypeDTO,
      fieldsObj: Record<string, unknown>,
      targetSpace: string,
      targetKey: string,
      seq?: number,
    ) => {
      if (!targetSpace) return;
      const { assetIds, entryIds } = extractLinkedIds(ct.fields, fieldsObj);

      if (assetIds.length > 0) {
        const fetched = await Promise.all(
          assetIds.map((id) =>
            apiFetch<{ asset: AssetDTO }>(
              `/api/admin/spaces/${encodeURIComponent(targetSpace)}/assets/${encodeURIComponent(id)}`,
            )
              .then((r) => r.asset)
              .catch(() => null),
          ),
        );
        if (
          !isCurrentTarget(targetSpace, targetKey) ||
          (seq !== undefined && loadSeqRef.current !== seq)
        ) {
          return;
        }
        const map: Record<string, AssetDTO> = {};
        for (const a of fetched) {
          if (a) map[a.id] = a;
        }
        if (Object.keys(map).length > 0) {
          setAssetsById((prev) => ({ ...prev, ...map }));
        }
      }

      if (entryIds.length > 0) {
        const fetched = await Promise.all(
          entryIds.map((id) =>
            apiFetch<{ entry: AdminEntryDTO }>(
              `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(id)}`,
            )
              .then((r) => r.entry)
              .catch(() => null),
          ),
        );
        if (
          !isCurrentTarget(targetSpace, targetKey) ||
          (seq !== undefined && loadSeqRef.current !== seq)
        ) {
          return;
        }
        const map: Record<string, AdminEntryDTO> = {};
        for (const e of fetched) {
          if (e) map[e.id] = e;
        }
        if (Object.keys(map).length > 0) {
          setEntriesById((prev) => ({ ...prev, ...map }));
        }
      }
    },
    [isCurrentTarget],
  );

  const loadRevisions = useCallback(
    async (id: string, targetSpace: string, targetKey: string, altTargetKey?: string) => {
      if (!targetSpace) return;
      try {
        const res = await apiFetch<{ items: EntryRevisionDTO[] }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(id)}/revisions`,
        );
        if (!isCurrentTarget(targetSpace, targetKey, altTargetKey)) return;
        setRevisions(res.items);
      } catch {
        // non-blocking
      }
    },
    [isCurrentTarget],
  );

  const loadAll = useCallback(async () => {
    const targetSpace = spaceSlug;
    const targetTypeSlug = typeSlug;
    const targetEntryId = entryId;
    const targetIsNew = isNew;
    const targetKey = routeTargetKey;
    if (!targetSpace || !targetTypeSlug) return;
    const seq = ++loadSeqRef.current;
    const isCurrentLoad = () =>
      loadSeqRef.current === seq && isCurrentTarget(targetSpace, targetKey);

    setLoading(true);
    setError(null);
    setFieldErrors({});
    setJsonSyntaxErrors({});
    setServerWcagViolations([]);

    try {
      const ctRes = await apiFetch<{ contentType: ContentTypeDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types/${encodeURIComponent(targetTypeSlug)}`,
      );
      if (!isCurrentLoad()) return;
      const ct = ctRes.contentType;

      if (targetIsNew) {
        const initial = buildInitialEntryFields(ct.fields, defaultLocale);
        setContentType(ct);
        setEntry(null);
        setFormFields(initial);
        setOriginalFields({});
        setJsonSyntaxErrors({});
        setFormSyncSeq((s) => s + 1);
        setRevisions([]);
        setDirty(false);
        setSlugManual(false);
      } else if (targetEntryId) {
        const [entryRes, revRes] = await Promise.all([
          apiFetch<{ entry: AdminEntryDTO }>(
            `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(targetEntryId)}`,
          ),
          apiFetch<{ items: EntryRevisionDTO[] }>(
            `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(targetEntryId)}/revisions`,
          ).catch(() => ({ items: [] })),
        ]);
        if (!isCurrentLoad()) return;
        const loaded = entryRes.entry;
        setContentType(ct);
        setEntry(loaded);
        setFormFields(structuredClone(loaded.fields));
        setOriginalFields(structuredClone(loaded.fields));
        setJsonSyntaxErrors({});
        setFormSyncSeq((s) => s + 1);
        setRevisions(revRes.items);
        setDirty(false);
        setSlugManual(true);
        void hydrateLinks(ct, loaded.fields, targetSpace, targetKey, seq);
      }
    } catch (err) {
      if (!isCurrentLoad()) return;
      resetEditorState(targetIsNew);
      setError(err instanceof Error ? err.message : 'Unable to load entry.');
    } finally {
      if (isCurrentLoad()) {
        setLoading(false);
      }
    }
  }, [
    spaceSlug,
    typeSlug,
    isNew,
    entryId,
    routeTargetKey,
    defaultLocale,
    hydrateLinks,
    isCurrentTarget,
    resetEditorState,
  ]);

  useEffect(() => {
    if (skipNextRouteLoadKeyRef.current === routeTargetKey) {
      skipNextRouteLoadKeyRef.current = null;
      return;
    }
    skipNextRouteLoadKeyRef.current = null;
    loadSeqRef.current += 1;
    resetEditorState(isNew);
    if (spaceSlug && typeSlug) {
      setLoading(true);
      void loadAll();
    } else {
      setLoading(false);
    }
  }, [routeTargetKey, isNew, spaceSlug, typeSlug, resetEditorState, loadAll]);

  const handleFieldChange = (fieldId: string, nextValue: unknown) => {
    if (!contentType) return;
    const field = contentType.fields.find((f) => f.id === fieldId);
    if (!field) return;

    setFormFields((prev) => {
      let updated = writeFieldValue(prev, field, activeLocale, nextValue);

      // Auto-derive slug from sourceField on new entries until user edits slug manually
      if (isNew && !slugManual) {
        const slugField = contentType.fields.find(
          (f) => f.type === 'slug' && f.validations?.sourceField === field.id,
        );
        if (slugField && (!field.localized || activeLocale === defaultLocale) && typeof nextValue === 'string') {
          updated = writeFieldValue(updated, slugField, defaultLocale, slugifyEntrySlug(nextValue));
        }
      }
      return updated;
    });
    setDirty(true);
    setNotice(null);
  };

  const saveEntry = async (
    targetSpace: string,
    targetKey: string,
    options?: { deferNavigate?: boolean },
  ): Promise<AdminEntryDTO | null> => {
    if (!contentType || !targetSpace) return null;
    if (contentType.spaceId && activeSpace?.id && contentType.spaceId !== activeSpace.id) {
      return null;
    }
    if (!isNew) {
      if (!entry || !entryId || entry.id !== entryId) return null;
      if (entry.spaceId && activeSpace?.id && entry.spaceId !== activeSpace.id) return null;
    }

    setError(null);
    setNotice(null);
    setFieldErrors({});

    const payloadFields = buildEntryPayload(
      contentType.fields,
      formFields,
      spaceLocales,
      isNew ? 'create' : 'update',
      isNew ? undefined : originalFields,
    );

    const summary = changeSummary.trim();

    if (isNew) {
      const targetCtApiId = contentType.apiId;
      const res = await apiFetch<{ entry: AdminEntryDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries`,
        {
          method: 'POST',
          body: {
            contentType: targetCtApiId,
            fields: payloadFields,
            ...(summary ? { changeSummary: summary } : {}),
          },
        },
      );
      if (!isCurrentTarget(targetSpace, targetKey)) return null;
      loadSeqRef.current += 1;
      const postSaveKey = `${targetSpace}::${targetCtApiId}::${res.entry.id}`;
      setEntry(res.entry);
      setFormFields(structuredClone(res.entry.fields));
      setOriginalFields(structuredClone(res.entry.fields));
      setJsonSyntaxErrors({});
      setFormSyncSeq((s) => s + 1);
      setDirty(false);
      setSlugManual(true);
      setChangeSummary('');
      if (!options?.deferNavigate) {
        skipNextRouteLoadKeyRef.current = postSaveKey;
        navigate(
          `/entries/${encodeURIComponent(targetCtApiId)}/${encodeURIComponent(res.entry.id)}`,
          { replace: true },
        );
        void loadRevisions(res.entry.id, targetSpace, targetKey, postSaveKey);
      }
      return res.entry;
    }

    if (!entry) return null;
    const res = await apiFetch<{ entry: AdminEntryDTO }>(
      `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(entry.id)}`,
      {
        method: 'PATCH',
        body: {
          fields: payloadFields,
          ...(summary ? { changeSummary: summary } : {}),
        },
      },
    );
    if (!isCurrentTarget(targetSpace, targetKey)) return null;
    loadSeqRef.current += 1;
    setEntry(res.entry);
    setFormFields(structuredClone(res.entry.fields));
    setOriginalFields(structuredClone(res.entry.fields));
    setJsonSyntaxErrors({});
    setFormSyncSeq((s) => s + 1);
    setDirty(false);
    setChangeSummary('');
    if (!options?.deferNavigate) {
      void loadRevisions(res.entry.id, targetSpace, targetKey);
    }
    return res.entry;
  };

  const getInvalidJsonFieldNames = (): string[] =>
    Object.keys(jsonSyntaxErrors)
      .filter((k) => jsonSyntaxErrors[k])
      .map((k) => contentType?.fields.find((f) => f.id === k)?.name ?? k);

  const handleSaveDraft = async () => {
    const targetSpace = spaceSlug;
    const targetKey = routeTargetKey;
    if (!targetSpace || !contentType) return;
    if (!isNew && (!entry || !entryId || entry.id !== entryId)) return;

    const invalidJson = getInvalidJsonFieldNames();
    if (invalidJson.length > 0) {
      setNotice(null);
      setError(`Fix invalid JSON syntax in ${invalidJson.join(', ')} before saving.`);
      return;
    }

    const targetCtApiId = contentType.apiId;
    let postSaveKey: string | undefined;
    setBusyAction('save');
    try {
      const saved = await saveEntry(targetSpace, targetKey);
      if (saved) {
        postSaveKey = `${targetSpace}::${targetCtApiId}::${saved.id}`;
        if (!isCurrentTarget(targetSpace, targetKey, postSaveKey)) return;
        setNotice(`Draft saved (v${saved.version}).`);
        announce(`Draft saved version ${saved.version}`);
      }
    } catch (err) {
      if (!isCurrentTarget(targetSpace, targetKey, postSaveKey)) return;
      if (err instanceof StudioApiError) {
        setError(err.message);
        setFieldErrors(extractFieldErrors(err));
      } else {
        setError('Unable to save entry.');
      }
    } finally {
      if (isCurrentTarget(targetSpace, targetKey, postSaveKey)) {
        setBusyAction(null);
      }
    }
  };

  const handlePublish = async () => {
    const targetSpace = spaceSlug;
    const targetKey = routeTargetKey;
    if (!targetSpace || !contentType) return;
    if (!isNew && (!entry || !entryId || entry.id !== entryId)) return;

    const invalidJson = getInvalidJsonFieldNames();
    if (invalidJson.length > 0) {
      setNotice(null);
      setError(`Fix invalid JSON syntax in ${invalidJson.join(', ')} before publishing.`);
      return;
    }

    const targetCtApiId = contentType.apiId;
    const wasNew = isNew;
    let postSaveKey: string | undefined;
    let createdEntry: AdminEntryDTO | null = null;
    let savedEntry: AdminEntryDTO | null = null;
    setBusyAction('publish');
    setError(null);
    setNotice(null);
    setServerWcagViolations([]);

    try {
      let targetEntry = entry;
      if ((wasNew || dirty) && canWrite && entry?.status !== 'archived') {
        targetEntry = await saveEntry(targetSpace, targetKey, { deferNavigate: true });
        if (targetEntry) {
          savedEntry = targetEntry;
          if (wasNew) {
            createdEntry = targetEntry;
          }
        }
      }
      if (!targetEntry) return;
      postSaveKey = `${targetSpace}::${targetCtApiId}::${targetEntry.id}`;
      if (!isCurrentTarget(targetSpace, targetKey, postSaveKey)) return;

      const summary = changeSummary.trim();
      const res = await apiFetch<{ entry: AdminEntryDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(targetEntry.id)}/publish`,
        {
          method: 'POST',
          body: summary ? { changeSummary: summary } : {},
        },
      );
      if (!isCurrentTarget(targetSpace, targetKey, postSaveKey)) return;
      loadSeqRef.current += 1;
      setEntry(res.entry);
      setFormFields(structuredClone(res.entry.fields));
      setOriginalFields(structuredClone(res.entry.fields));
      setJsonSyntaxErrors({});
      setFormSyncSeq((s) => s + 1);
      setDirty(false);
      setChangeSummary('');
      setServerWcagViolations([]);
      if (createdEntry) {
        skipNextRouteLoadKeyRef.current = postSaveKey;
        navigate(
          `/entries/${encodeURIComponent(targetCtApiId)}/${encodeURIComponent(createdEntry.id)}`,
          { replace: true },
        );
      }
      void loadRevisions(res.entry.id, targetSpace, targetKey, postSaveKey);
      setNotice(`Published v${res.entry.publishedVersion ?? res.entry.version}.`);
      announce('Entry published successfully');
    } catch (err) {
      if (!isCurrentTarget(targetSpace, targetKey, postSaveKey)) return;
      if (err instanceof StudioApiError) {
        if (err.code === 'WCAG_ALT_TEXT_REQUIRED') {
          const violations = extractServerWcagViolations(err.details);
          setServerWcagViolations(violations);
          setError(
            'Publishing blocked: add WCAG alt text to the highlighted image(s) below or mark them as decorative.',
          );
          // Ensure offending assets are loaded into cache for quick-fix modal
          for (const v of violations) {
            if (!assetsById[v.assetId]) {
              apiFetch<{ asset: AssetDTO }>(
                `/api/admin/spaces/${encodeURIComponent(targetSpace)}/assets/${encodeURIComponent(v.assetId)}`,
              )
                .then((r) => {
                  if (!isCurrentTarget(targetSpace, targetKey, postSaveKey)) return;
                  setAssetsById((prev) => ({ ...prev, [r.asset.id]: r.asset }));
                })
                .catch(() => {});
            }
          }
        } else {
          setError(err.message);
          setFieldErrors(extractFieldErrors(err));
        }
      } else {
        setError('Unable to publish entry.');
      }
      if (createdEntry && postSaveKey) {
        skipNextRouteLoadKeyRef.current = postSaveKey;
        navigate(
          `/entries/${encodeURIComponent(targetCtApiId)}/${encodeURIComponent(createdEntry.id)}`,
          { replace: true },
        );
      }
      if (savedEntry) {
        void loadRevisions(savedEntry.id, targetSpace, targetKey, postSaveKey);
      }
    } finally {
      if (isCurrentTarget(targetSpace, targetKey, postSaveKey)) {
        setBusyAction(null);
      }
    }
  };

  const handleUnpublish = async () => {
    const targetSpace = spaceSlug;
    const targetKey = routeTargetKey;
    const targetEntry = entry;
    if (!targetSpace || !targetEntry || !entryId || targetEntry.id !== entryId) return;
    if (targetEntry.spaceId && activeSpace?.id && targetEntry.spaceId !== activeSpace.id) return;
    setBusyAction('unpublish');
    setError(null);
    setNotice(null);
    try {
      const res = await apiFetch<{ entry: AdminEntryDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(targetEntry.id)}/unpublish`,
        { method: 'POST' },
      );
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      loadSeqRef.current += 1;
      setEntry(res.entry);
      void loadRevisions(res.entry.id, targetSpace, targetKey);
      setNotice('Entry moved to draft.');
      announce('Entry unpublished and moved to draft');
    } catch (err) {
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      setError(err instanceof StudioApiError ? err.message : 'Unable to unpublish entry.');
    } finally {
      if (isCurrentTarget(targetSpace, targetKey)) {
        setBusyAction(null);
      }
    }
  };

  const handleArchive = async () => {
    const targetSpace = spaceSlug;
    const targetKey = routeTargetKey;
    const targetEntry = entry;
    if (!targetSpace || !targetEntry || !entryId || targetEntry.id !== entryId) return;
    if (targetEntry.spaceId && activeSpace?.id && targetEntry.spaceId !== activeSpace.id) return;
    setBusyAction('archive');
    setError(null);
    try {
      const res = await apiFetch<{ entry: AdminEntryDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(targetEntry.id)}/archive`,
        { method: 'POST' },
      );
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      loadSeqRef.current += 1;
      setEntry(res.entry);
      setArchiveOpen(false);
      void loadRevisions(res.entry.id, targetSpace, targetKey);
      setNotice('Entry archived.');
      announce('Entry archived');
    } catch (err) {
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      setError(err instanceof StudioApiError ? err.message : 'Unable to archive entry.');
      setArchiveOpen(false);
    } finally {
      if (isCurrentTarget(targetSpace, targetKey)) {
        setBusyAction(null);
      }
    }
  };

  const handleDelete = async () => {
    const targetSpace = spaceSlug;
    const targetKey = routeTargetKey;
    const targetEntry = entry;
    const targetTypeSlug = typeSlug;
    if (!targetSpace || !targetEntry || !entryId || targetEntry.id !== entryId) return;
    if (targetEntry.spaceId && activeSpace?.id && targetEntry.spaceId !== activeSpace.id) return;
    setBusyAction('delete');
    setError(null);
    try {
      await apiFetch(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(targetEntry.id)}`,
        { method: 'DELETE' },
      );
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      loadSeqRef.current += 1;
      announce('Entry permanently deleted');
      navigate(`/entries/${encodeURIComponent(targetTypeSlug)}`, { replace: true });
    } catch (err) {
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      setError(err instanceof StudioApiError ? err.message : 'Unable to delete entry.');
      setDeleteOpen(false);
    } finally {
      if (isCurrentTarget(targetSpace, targetKey)) {
        setBusyAction(null);
      }
    }
  };

  const openScheduleModal = () => {
    setSchedPublish(isoToDatetimeLocal(entry?.scheduledPublishAt));
    setSchedUnpublish(isoToDatetimeLocal(entry?.scheduledUnpublishAt));
    setSchedError(null);
    setScheduleOpen(true);
  };

  const handleSaveSchedule = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSpace = spaceSlug;
    const targetKey = routeTargetKey;
    const targetEntry = entry;
    if (!targetSpace || !targetEntry || !entryId || targetEntry.id !== entryId) return;
    if (targetEntry.spaceId && activeSpace?.id && targetEntry.spaceId !== activeSpace.id) return;
    setSchedError(null);

    const pubIso = schedPublish ? datetimeLocalToIso(schedPublish) : null;
    const unpubIso = schedUnpublish ? datetimeLocalToIso(schedUnpublish) : null;

    if (pubIso && unpubIso && new Date(unpubIso).getTime() <= new Date(pubIso).getTime()) {
      setSchedError('Scheduled unpublish time must be after scheduled publish time.');
      return;
    }

    setBusyAction('schedule');
    try {
      const res = await apiFetch<{ entry: AdminEntryDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(targetEntry.id)}/schedule`,
        {
          method: 'POST',
          body: {
            scheduledPublishAt: pubIso,
            scheduledUnpublishAt: unpubIso,
          },
        },
      );
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      loadSeqRef.current += 1;
      setEntry(res.entry);
      setScheduleOpen(false);
      setNotice('Publishing schedule updated.');
      announce('Publishing schedule updated');
    } catch (err) {
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      setSchedError(err instanceof StudioApiError ? err.message : 'Unable to update schedule.');
    } finally {
      if (isCurrentTarget(targetSpace, targetKey)) {
        setBusyAction(null);
      }
    }
  };

  const handleRollback = async () => {
    const targetSpace = spaceSlug;
    const targetKey = routeTargetKey;
    const targetEntry = entry;
    const targetRevision = rollbackRevision;
    const targetCt = contentType;
    const shouldPublish = rollbackPublish;
    if (!targetSpace || !targetEntry || !targetRevision || !entryId || targetEntry.id !== entryId) {
      return;
    }
    if (targetEntry.spaceId && activeSpace?.id && targetEntry.spaceId !== activeSpace.id) return;
    setBusyAction('rollback');
    setError(null);
    try {
      const res = await apiFetch<{ entry: AdminEntryDTO }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/entries/${encodeURIComponent(targetEntry.id)}/revisions/${targetRevision.version}/rollback`,
        {
          method: 'POST',
          body: { publish: shouldPublish },
        },
      );
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      loadSeqRef.current += 1;
      setEntry(res.entry);
      setFormFields(structuredClone(res.entry.fields));
      setOriginalFields(structuredClone(res.entry.fields));
      setJsonSyntaxErrors({});
      setFieldErrors({});
      setServerWcagViolations([]);
      setFormSyncSeq((s) => s + 1);
      setDirty(false);
      setRollbackRevision(null);
      setRollbackPublish(false);
      void loadRevisions(res.entry.id, targetSpace, targetKey);
      if (targetCt) void hydrateLinks(targetCt, res.entry.fields, targetSpace, targetKey);
      setNotice(
        `Rolled back to version ${targetRevision.version}${shouldPublish ? ' and published' : ''}.`,
      );
      announce(`Rolled back to version ${targetRevision.version}`);
    } catch (err) {
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      setError(err instanceof StudioApiError ? err.message : 'Unable to rollback revision.');
      setRollbackRevision(null);
    } finally {
      if (isCurrentTarget(targetSpace, targetKey)) {
        setBusyAction(null);
      }
    }
  };

  const handleRichTextImageAltFixed = (
    fieldId: string,
    locale: string | undefined,
    assetIdOrSrc: string,
    alt: string,
    isDecorative: boolean,
  ) => {
    if (!contentType) return;
    const field = contentType.fields.find((f) => f.id === fieldId);
    if (!field) return;
    const targetLocale = locale || activeLocale;
    const current = readFieldValue(formFields, field, targetLocale);
    if (!current || typeof current !== 'object' || (current as RichTextDocument).type !== 'doc') {
      return;
    }
    const updatedDoc = updateRichTextImageAlt(
      current as RichTextDocument,
      assetIdOrSrc,
      alt,
      isDecorative,
    );
    setFormFields((prev) => writeFieldValue(prev, field, targetLocale, updatedDoc));
    setDirty(true);
  };

  if (isNew && !canWrite) {
    return (
      <AppShell title="New Entry" pageTitle="New Entry | Cairn Studio">
        <div className="banner banner-warning" role="alert">
          <div className="banner-content stack-sm">
            <span>Your role does not permit creating new entries.</span>
            <div>
              <Link to={`/entries/${encodeURIComponent(typeSlug)}`} className="btn btn-secondary btn-sm">
                Back to Entries
              </Link>
            </div>
          </div>
        </div>
      </AppShell>
    );
  }

  const isArchived = entry?.status === 'archived';
  const fieldsReadOnly = !canWrite || isArchived;
  const hasLocalizedFields = Boolean(contentType?.fields.some((f) => f.localized));
  const showLocaleSwitcher = spaceLocales.length > 1 || hasLocalizedFields;

  const previewHref =
    entry && contentType
      ? buildPreviewUrl(
          activeSpace?.previewUrl,
          contentType.apiId,
          entry.slug,
          activeLocale,
          defaultLocale,
        )
      : null;

  const headingTitle = isNew
    ? `New ${contentType?.name ?? typeSlug}`
    : entry?.displayValue || contentType?.name || 'Entry';

  return (
    <AppShell
      title={headingTitle}
      pageTitle={`${headingTitle} | Cairn Studio`}
      subtitle={contentType ? `${contentType.name} (${contentType.apiId})` : undefined}
      actions={
        <Link to={`/entries/${encodeURIComponent(typeSlug)}`} className="btn btn-secondary btn-sm">
          Back to {contentType?.name ?? 'Entries'}
        </Link>
      }
    >
      {loading ? (
        <div className="empty-state" role="status">
          <div className="spinner" aria-hidden="true" />
          <p className="muted">Loading entry editor…</p>
        </div>
      ) : !contentType || (!isNew && (!entry || entry.id !== entryId)) ? (
        <div className="banner banner-danger" role="alert">
          <div className="banner-content stack-sm">
            <span>{error || (isNew ? 'Content type not found.' : 'Entry not found.')}</span>
            <div className="row" style={{ gap: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void loadAll()}
              >
                Retry
              </button>
              <Link
                to={`/entries/${encodeURIComponent(typeSlug)}`}
                className="btn btn-secondary btn-sm"
              >
                Back to Entries
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <div className="stack">
          {/* Sticky Editorial Action Bar */}
          <div className="editor-action-bar">
            <div className="row" style={{ gap: '0.5rem' }}>
              {entry ? (
                <>
                  <StatusPill
                    tone={
                      entry.status === 'published' && entry.hasUnpublishedChanges
                        ? 'changed'
                        : entry.status
                    }
                    label={
                      entry.status === 'published' && entry.hasUnpublishedChanges
                        ? 'Published · Unpublished Changes'
                        : undefined
                    }
                  />
                  <span className="badge mono">v{entry.version}</span>
                  {entry.publishedVersion ? (
                    <span className="xs-text muted">Live v{entry.publishedVersion}</span>
                  ) : null}
                </>
              ) : (
                <StatusPill tone="draft" label="New Draft" />
              )}
              {dirty ? <span className="badge badge--heather">Unsaved edits</span> : null}
            </div>

            <div className="row" style={{ gap: '0.5rem' }}>
              {showLocaleSwitcher ? (
                <div className="segmented" role="group" aria-label="Editing locale">
                  {spaceLocales.map((loc) => {
                    const hasAnyValue = contentType.fields.some(
                      (f) => f.localized && !isEmptyFieldValue(f, readFieldValue(formFields, f, loc)),
                    );
                    return (
                      <button
                        key={loc}
                        type="button"
                        className="segmented-btn"
                        aria-pressed={activeLocale === loc}
                        onClick={() => setActiveLocale(loc)}
                      >
                        <span
                          className={`locale-dot${hasAnyValue ? ' locale-dot--filled' : ''}`}
                          aria-hidden="true"
                        />
                        <span>{loc}</span>
                      </button>
                    );
                  })}
                </div>
              ) : null}

              {canWrite && !isArchived ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busyAction !== null}
                  aria-busy={busyAction === 'save' ? 'true' : undefined}
                  onClick={() => void handleSaveDraft()}
                >
                  {busyAction === 'save' ? 'Saving…' : 'Save Draft'}
                </button>
              ) : null}

              {canPublish && !isArchived ? (
                <button
                  type="button"
                  className="btn btn-primary btn-sm"
                  disabled={busyAction !== null}
                  aria-busy={busyAction === 'publish' ? 'true' : undefined}
                  onClick={() => void handlePublish()}
                >
                  <IconCheck size={15} />
                  <span>{busyAction === 'publish' ? 'Publishing…' : 'Publish'}</span>
                </button>
              ) : null}

              {canPublish && entry && (entry.status === 'published' || entry.status === 'archived') ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busyAction !== null}
                  onClick={() => void handleUnpublish()}
                >
                  {entry.status === 'archived' ? 'Restore to Draft' : 'Unpublish'}
                </button>
              ) : null}

              {canWrite && entry && !isArchived ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  disabled={busyAction !== null}
                  onClick={openScheduleModal}
                >
                  <IconClock size={15} />
                  <span>Schedule</span>
                </button>
              ) : null}

              {previewHref ? (
                <a
                  href={previewHref}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="btn btn-heather btn-sm"
                >
                  <span>Live Preview</span>
                  <IconExternal size={14} />
                </a>
              ) : null}
            </div>
          </div>

          {isArchived ? (
            <div className="banner banner-warning" role="status">
              <div className="banner-content row-between">
                <span>
                  This entry is archived and read-only. Restore it to draft before making changes.
                </span>
                {canPublish ? (
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    disabled={busyAction !== null}
                    onClick={() => void handleUnpublish()}
                  >
                    Restore to Draft
                  </button>
                ) : null}
              </div>
            </div>
          ) : null}

          {error ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{error}</div>
            </div>
          ) : null}

          {notice ? (
            <div className="banner banner-success" role="status">
              <span className="banner-icon">
                <IconCheck size={16} />
              </span>
              <div className="banner-content">{notice}</div>
            </div>
          ) : null}

          <div className="two-col-layout">
            {/* Main Column: WCAG Alt-Text Banner + 12-Field Form */}
            <div className="stack">
              <AltTextAuditBanner
                spaceSlug={spaceSlug}
                defaultLocale={defaultLocale}
                activeLocale={activeLocale}
                contentType={contentType}
                fields={formFields}
                assetsById={assetsById}
                serverViolations={serverWcagViolations}
                canEditAssets={canEditAssets}
                canEditEntry={!fieldsReadOnly}
                onAssetFixed={(updated) => {
                  setAssetsById((prev) => ({ ...prev, [updated.id]: updated }));
                  setServerWcagViolations((prev) => prev.filter((v) => v.assetId !== updated.id));
                }}
                onRichTextImageAltFixed={handleRichTextImageAltFixed}
              />

              <div className="entry-field-card">
                {contentType.fields.map((field) => {
                  const errInfo = getFieldErrorForLocale(fieldErrors, field, activeLocale);
                  return (
                    <FieldRenderer
                      key={field.id}
                      field={field}
                      allFields={formFields}
                      allFieldDefs={contentType.fields}
                      activeLocale={activeLocale}
                      defaultLocale={defaultLocale}
                      spaceSlug={spaceSlug}
                      entryId={entry?.id}
                      syncSeq={formSyncSeq}
                      disabled={fieldsReadOnly}
                      canUploadAssets={canEditAssets}
                      assetsById={assetsById}
                      entriesById={entriesById}
                      error={errInfo.message}
                      otherLocaleErrors={errInfo.otherLocaleErrors}
                      onSwitchLocale={(loc) => setActiveLocale(loc)}
                      onChange={(val) => handleFieldChange(field.id, val)}
                      onSlugManualEdit={() => setSlugManual(true)}
                      onAssetLoaded={(a) => setAssetsById((prev) => ({ ...prev, [a.id]: a }))}
                      onEntryLoaded={(e) => setEntriesById((prev) => ({ ...prev, [e.id]: e }))}
                      onJsonErrorChange={handleJsonErrorChange}
                    />
                  );
                })}
              </div>
            </div>

            {/* Right Sidebar: Metadata, Change Summary, Schedule & Revisions */}
            <aside className="stack">
              {canWrite && !isArchived ? (
                <section className="card stack-sm">
                  <label htmlFor={summaryId} className="field-label">
                    Change Summary (optional)
                  </label>
                  <p className="field-hint">Recorded in revision history on save or publish.</p>
                  <input
                    id={summaryId}
                    type="text"
                    className="field-control"
                    maxLength={300}
                    placeholder="e.g. Updated Gaelic translation"
                    value={changeSummary}
                    onChange={(e) => setChangeSummary(e.target.value)}
                  />
                </section>
              ) : null}

              {entry ? (
                <section className="card stack-sm" aria-label="Entry details">
                  <h2 style={{ margin: 0, fontSize: '1.05rem' }}>Entry Info</h2>
                  <dl style={{ margin: 0, display: 'grid', gap: '0.4rem' }} className="small-text">
                    <div>
                      <dt className="muted xs-text">Entry ID</dt>
                      <dd style={{ margin: 0 }} className="mono xs-text">
                        {entry.id}
                      </dd>
                    </div>
                    <div>
                      <dt className="muted xs-text">Created</dt>
                      <dd style={{ margin: 0 }}>{formatDateTime(entry.createdAt)}</dd>
                    </div>
                    <div>
                      <dt className="muted xs-text">Last Updated</dt>
                      <dd style={{ margin: 0 }}>{formatDateTime(entry.updatedAt)}</dd>
                    </div>
                    {entry.publishedAt ? (
                      <div>
                        <dt className="muted xs-text">Published</dt>
                        <dd style={{ margin: 0 }}>{formatDateTime(entry.publishedAt)}</dd>
                      </div>
                    ) : null}
                    {entry.scheduledPublishAt ? (
                      <div>
                        <dt className="muted xs-text">Scheduled Publish</dt>
                        <dd style={{ margin: 0 }}>{formatDateTime(entry.scheduledPublishAt)}</dd>
                      </div>
                    ) : null}
                    {entry.scheduledUnpublishAt ? (
                      <div>
                        <dt className="muted xs-text">Scheduled Unpublish</dt>
                        <dd style={{ margin: 0 }}>{formatDateTime(entry.scheduledUnpublishAt)}</dd>
                      </div>
                    ) : null}
                  </dl>

                  {(canWrite && !isArchived) || canDelete ? (
                    <div
                      className="row"
                      style={{
                        marginBlockStart: '0.5rem',
                        paddingBlockStart: '0.65rem',
                        borderBlockStart: '1px solid var(--color-border)',
                      }}
                    >
                      {canWrite && !isArchived ? (
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setArchiveOpen(true)}
                        >
                          <IconArchive size={14} />
                          <span>Archive</span>
                        </button>
                      ) : null}
                      {canDelete ? (
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          onClick={() => setDeleteOpen(true)}
                        >
                          <IconTrash size={14} />
                          <span>Delete</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </section>
              ) : null}

              {entry ? (
                <section className="card stack-sm" aria-label="Revision history">
                  <h2 style={{ margin: 0, fontSize: '1.05rem' }}>
                    Revision History ({revisions.length})
                  </h2>
                  {revisions.length === 0 ? (
                    <p className="small-text muted" style={{ margin: 0 }}>
                      No revisions recorded yet.
                    </p>
                  ) : (
                    <ul className="revision-list">
                      {revisions.map((rev) => (
                        <li key={rev.id} className="revision-item">
                          <div className="row-between">
                            <strong className="mono small-text">v{rev.version}</strong>
                            <StatusPill tone={rev.status} />
                          </div>
                          {rev.changeSummary ? (
                            <span className="xs-text">{rev.changeSummary}</span>
                          ) : null}
                          <span className="xs-text muted">{formatDateTime(rev.createdAt)}</span>
                          <div className="row" style={{ gap: '0.35rem', marginBlockStart: '0.2rem' }}>
                            <button
                              type="button"
                              className="btn btn-ghost btn-sm"
                              onClick={() => setPreviewRevision(rev)}
                            >
                              Inspect
                            </button>
                            {canPublish && rev.version !== entry.version ? (
                              <button
                                type="button"
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setRollbackPublish(false);
                                  setRollbackRevision(rev);
                                }}
                              >
                                Rollback
                              </button>
                            ) : null}
                          </div>
                        </li>
                      ))}
                    </ul>
                  )}
                </section>
              ) : null}
            </aside>
          </div>
        </div>
      )}

      {/* Schedule Modal */}
      <ModalDialog
        open={scheduleOpen}
        onClose={() => setScheduleOpen(false)}
        title="Schedule Publishing"
        description="Set automatic publish and/or unpublish dates (converted to UTC ISO-8601)."
        size="sm"
      >
        <form onSubmit={(e) => void handleSaveSchedule(e)} className="stack">
          {schedError ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{schedError}</div>
            </div>
          ) : null}

          <div className="field">
            <label htmlFor={schedPubId} className="field-label">
              Scheduled Publish At
            </label>
            <div className="password-field">
              <input
                id={schedPubId}
                type="datetime-local"
                className="field-control"
                value={schedPublish}
                onChange={(e) => setSchedPublish(e.target.value)}
              />
              {schedPublish ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setSchedPublish('')}
                >
                  Clear
                </button>
              ) : null}
            </div>
          </div>

          <div className="field">
            <label htmlFor={schedUnpubId} className="field-label">
              Scheduled Unpublish At
            </label>
            <div className="password-field">
              <input
                id={schedUnpubId}
                type="datetime-local"
                className="field-control"
                value={schedUnpublish}
                onChange={(e) => setSchedUnpublish(e.target.value)}
              />
              {schedUnpublish ? (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => setSchedUnpublish('')}
                >
                  Clear
                </button>
              ) : null}
            </div>
          </div>

          <div className="row" style={{ justifyContent: 'flex-end' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => setScheduleOpen(false)}
            >
              Cancel
            </button>
            <button
              type="submit"
              className="btn btn-primary"
              disabled={busyAction === 'schedule'}
            >
              {busyAction === 'schedule' ? 'Saving…' : 'Save Schedule'}
            </button>
          </div>
        </form>
      </ModalDialog>

      {/* Inspect Revision Modal */}
      <ModalDialog
        open={previewRevision !== null}
        onClose={() => setPreviewRevision(null)}
        title={previewRevision ? `Revision v${previewRevision.version}` : 'Revision'}
        description={
          previewRevision
            ? `${previewRevision.status.toUpperCase()} · ${formatDateTime(previewRevision.createdAt)}`
            : undefined
        }
        size="lg"
        footer={
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => setPreviewRevision(null)}
          >
            Close
          </button>
        }
      >
        {previewRevision ? (
          <div className="stack-sm">
            {previewRevision.changeSummary ? (
              <p className="small-text">
                <strong>Change summary:</strong> {previewRevision.changeSummary}
              </p>
            ) : null}
            <pre role="region" aria-label="Revision field snapshot" tabIndex={0}>
              <code>{JSON.stringify(previewRevision.fields, null, 2)}</code>
            </pre>
          </div>
        ) : null}
      </ModalDialog>

      {/* Rollback Confirmation Modal */}
      <ConfirmDialog
        open={rollbackRevision !== null}
        onClose={() => setRollbackRevision(null)}
        onConfirm={handleRollback}
        title={`Rollback to v${rollbackRevision?.version ?? ''}?`}
        confirmLabel="Rollback Revision"
        tone="primary"
        busy={busyAction === 'rollback'}
        message={
          rollbackRevision ? (
            <>
              <p style={{ margin: 0 }}>
                Restore draft fields from version <strong>v{rollbackRevision.version}</strong>? A
                new revision will be created so no history is lost.
              </p>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={rollbackPublish}
                  onChange={(e) => setRollbackPublish(e.target.checked)}
                />
                <span>Also publish immediately after restoring</span>
              </label>
            </>
          ) : null
        }
      />

      {/* Archive Confirmation Modal */}
      <ConfirmDialog
        open={archiveOpen}
        onClose={() => setArchiveOpen(false)}
        onConfirm={handleArchive}
        title="Archive Entry"
        confirmLabel="Archive Entry"
        tone="danger"
        busy={busyAction === 'archive'}
        message={
          <p style={{ margin: 0 }}>
            Archive <strong>{entry?.displayValue}</strong>? It will be unpublished from the live
            Delivery API and hidden from active editing until restored.
          </p>
        }
      />

      {/* Delete Confirmation Modal */}
      <ConfirmDialog
        open={deleteOpen}
        onClose={() => setDeleteOpen(false)}
        onConfirm={handleDelete}
        title="Permanently Delete Entry"
        confirmLabel="Delete Permanently"
        tone="danger"
        busy={busyAction === 'delete'}
        message={
          <p style={{ margin: 0 }}>
            Permanently delete <strong>{entry?.displayValue}</strong> and all of its revision
            history? This cannot be undone.
          </p>
        }
      />
    </AppShell>
  );
}
