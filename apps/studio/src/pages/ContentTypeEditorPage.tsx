import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import {
  FIELD_TYPES,
  slugifyEntrySlug,
  type FieldDefinition,
  type FieldType,
  type FieldValidations,
  type SelectOption,
} from '@cairn-cms/shared';
import { AppShell } from '../components/AppShell';
import { FieldWrapper } from '../components/FieldWrapper';
import {
  IconArrowDown,
  IconArrowUp,
  IconCheck,
  IconGrip,
  IconPencil,
  IconPlus,
  IconTrash,
} from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { ModalDialog } from '../components/ModalDialog';
import { SortableFieldList } from '../components/SortableFieldList';
import { useAuth } from '../context/AuthContext';
import { apiFetch, extractFieldErrors, StudioApiError } from '../lib/api';
import { cleanFieldValidations } from '../lib/entry-fields';
import { FIELD_TYPE_LABELS, toFieldId, toSnakeCaseApiId } from '../lib/format';
import type { ContentTypeDTO } from '../lib/types';

function makeEmptyField(type: FieldType = 'short_text'): FieldDefinition {
  const base: FieldDefinition = {
    id: '',
    name: '',
    type,
    required: false,
    localized: false,
    unique: false,
  };
  if (type === 'media') {
    base.validations = { requireAltText: true };
  } else if (type === 'select') {
    base.validations = { options: [{ value: 'option_one', label: 'Option One' }] };
  } else if (type === 'url_email') {
    base.validations = { kind: 'either' };
  }
  return base;
}

export function ContentTypeEditorPage() {
  const { typeId } = useParams<{ typeId?: string }>();
  const isNew = !typeId;
  const { activeSpace, can, spaceReadOnly } = useAuth();
  const { announce } = useLiveAnnouncer();
  const navigate = useNavigate();

  const spaceSlug = activeSpace?.slug ?? '';
  const canManage = can('content_types.manage') && !spaceReadOnly;

  const [loading, setLoading] = useState(!isNew);
  const [allTypes, setAllTypes] = useState<ContentTypeDTO[]>([]);
  const [name, setName] = useState('');
  const [apiId, setApiId] = useState('');
  const [apiIdManual, setApiIdManual] = useState(false);
  const [description, setDescription] = useState('');
  const [isSingleton, setIsSingleton] = useState(false);
  const [displayField, setDisplayField] = useState('');
  const [fields, setFields] = useState<FieldDefinition[]>([]);

  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  // Field config modal state
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [fieldDialogOpen, setFieldDialogOpen] = useState(false);
  const [draftField, setDraftField] = useState<FieldDefinition>(makeEmptyField());
  const [draftIdManual, setDraftIdManual] = useState(false);
  const [draftError, setDraftError] = useState<string | null>(null);
  const [draftDirty, setDraftDirty] = useState(false);
  const [dirtyWarning, setDirtyWarning] = useState(false);

  const idPrefix = useId();
  const routeTargetKey = `${spaceSlug}::${isNew ? '__new__' : (typeId ?? '')}`;

  const [loadedTargetKey, setLoadedTargetKey] = useState<string | null>(null);

  const mountedRef = useRef(true);
  const activeSpaceRef = useRef(spaceSlug);
  activeSpaceRef.current = spaceSlug;
  const routeTargetKeyRef = useRef(routeTargetKey);
  routeTargetKeyRef.current = routeTargetKey;
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const isCurrentTarget = useCallback(
    (targetSpace: string, targetKey: string) =>
      mountedRef.current &&
      activeSpaceRef.current === targetSpace &&
      routeTargetKeyRef.current === targetKey,
    [],
  );

  const resetFormState = useCallback(() => {
    setLoadedTargetKey(null);
    setAllTypes([]);
    setName('');
    setApiId('');
    setApiIdManual(false);
    setDescription('');
    setIsSingleton(false);
    setDisplayField('');
    setFields([]);
    setSaving(false);
    setError(null);
    setNotice(null);
    setFieldErrors({});
    setEditingIndex(null);
    setFieldDialogOpen(false);
    setDraftField(makeEmptyField());
    setDraftIdManual(false);
    setDraftError(null);
    setDraftDirty(false);
    setDirtyWarning(false);
  }, []);

  useEffect(() => {
    loadSeqRef.current += 1;
    resetFormState();
    setLoading(Boolean(spaceSlug));
  }, [routeTargetKey, spaceSlug, resetFormState]);

  const loadData = useCallback(async () => {
    const targetSpace = spaceSlug;
    const targetTypeId = typeId;
    const targetIsNew = isNew;
    const targetKey = routeTargetKey;
    if (!targetSpace) return;
    const seq = ++loadSeqRef.current;
    const isCurrentLoad = () =>
      loadSeqRef.current === seq && isCurrentTarget(targetSpace, targetKey);

    setLoading(true);
    setError(null);
    try {
      const typesRes = await apiFetch<{ items: ContentTypeDTO[] }>(
        `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types`,
      );
      if (!isCurrentLoad()) return;

      if (!targetIsNew && targetTypeId) {
        const res = await apiFetch<{ contentType: ContentTypeDTO }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types/${encodeURIComponent(targetTypeId)}`,
        );
        if (!isCurrentLoad()) return;
        const ct = res.contentType;
        setAllTypes(typesRes.items);
        setName(ct.name);
        setApiId(ct.apiId);
        setApiIdManual(true);
        setDescription(ct.description ?? '');
        setIsSingleton(ct.isSingleton);
        setDisplayField(ct.displayField ?? '');
        setFields(ct.fields);
        setLoadedTargetKey(targetKey);
      } else {
        setAllTypes(typesRes.items);
        setLoadedTargetKey(targetKey);
      }
    } catch (err) {
      if (!isCurrentLoad()) return;
      resetFormState();
      setError(err instanceof Error ? err.message : 'Unable to load content type.');
    } finally {
      if (isCurrentLoad()) {
        setLoading(false);
      }
    }
  }, [spaceSlug, isNew, typeId, routeTargetKey, isCurrentTarget, resetFormState]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const openAddField = () => {
    setEditingIndex(null);
    setDraftField(makeEmptyField('short_text'));
    setDraftIdManual(false);
    setDraftError(null);
    setDraftDirty(false);
    setDirtyWarning(false);
    setFieldDialogOpen(true);
  };

  const openEditField = (index: number) => {
    const existing = fields[index];
    if (!existing) return;
    setEditingIndex(index);
    setDraftField(structuredClone(existing));
    setDraftIdManual(true);
    setDraftError(null);
    setDraftDirty(false);
    setDirtyWarning(false);
    setFieldDialogOpen(true);
  };

  const updateDraft = (patch: Partial<FieldDefinition>) => {
    setDraftDirty(true);
    setDirtyWarning(false);
    setDraftField((prev) => ({ ...prev, ...patch }));
  };

  const updateDraftValidations = (patch: Partial<FieldValidations>) => {
    setDraftDirty(true);
    setDirtyWarning(false);
    setDraftField((prev) => ({
      ...prev,
      validations: { ...(prev.validations ?? {}), ...patch },
    }));
  };

  const handleSaveFieldModal = (e: React.FormEvent) => {
    e.preventDefault();
    setDraftError(null);

    const trimmedName = draftField.name.trim();
    const trimmedId = draftField.id.trim();

    if (!trimmedName) {
      setDraftError('Field display name is required.');
      return;
    }
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,63}$/.test(trimmedId)) {
      setDraftError('Field ID must start with a letter and contain only letters, numbers, and underscores.');
      return;
    }

    const duplicate = fields.some((f, idx) => f.id === trimmedId && idx !== editingIndex);
    if (duplicate) {
      setDraftError(`Another field already uses the ID "${trimmedId}".`);
      return;
    }

    if (draftField.type === 'slug') {
      const hasOtherSlug = fields.some((f, idx) => f.type === 'slug' && idx !== editingIndex);
      if (hasOtherSlug) {
        setDraftError('A content type can have at most one slug field.');
        return;
      }
    }

    const validations = cleanFieldValidations(draftField.validations);

    if (draftField.type === 'select') {
      const opts = (validations?.options ?? []).filter(
        (o) => o.value.trim().length > 0 && o.label.trim().length > 0,
      );
      if (opts.length === 0) {
        setDraftError('Select fields require at least one option with both a label and value.');
        return;
      }
      const seen = new Set<string>();
      for (const opt of opts) {
        if (seen.has(opt.value.trim())) {
          setDraftError(`Duplicate select option value "${opt.value}".`);
          return;
        }
        seen.add(opt.value.trim());
      }
      if (validations) {
        validations.options = opts.map((o) => ({
          value: o.value.trim(),
          label: o.label.trim(),
        }));
      }
    }

    if (draftField.type === 'short_text' && validations?.pattern) {
      try {
        new RegExp(validations.pattern);
      } catch {
        setDraftError('Regular expression pattern is invalid.');
        return;
      }
    }

    const finalField: FieldDefinition = {
      id: trimmedId,
      name: trimmedName,
      type: draftField.type,
      required: draftField.required,
      localized: draftField.type === 'slug' ? false : draftField.localized,
      unique: draftField.unique,
      ...(draftField.helpText?.trim() ? { helpText: draftField.helpText.trim() } : {}),
      ...(draftField.defaultValue !== undefined && draftField.defaultValue !== ''
        ? { defaultValue: draftField.defaultValue }
        : {}),
      ...(validations ? { validations } : {}),
    };

    setFields((prev) => {
      if (editingIndex === null) {
        return [...prev, finalField];
      }
      return prev.map((item, idx) => (idx === editingIndex ? finalField : item));
    });

    if (!displayField && (finalField.type === 'short_text' || finalField.type === 'slug')) {
      setDisplayField(finalField.id);
    }

    setFieldDialogOpen(false);
    setDraftDirty(false);
    announce(`${editingIndex === null ? 'Added' : 'Updated'} field ${finalField.name}`);
  };

  const removeField = (index: number) => {
    const target = fields[index];
    setFields((prev) => prev.filter((_, i) => i !== index));
    if (target && displayField === target.id) {
      setDisplayField('');
    }
    if (target) announce(`Removed field ${target.name}`);
  };

  const handleSaveContentType = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetSpace = spaceSlug;
    const targetTypeId = typeId;
    const targetIsNew = isNew;
    const targetKey = routeTargetKey;

    if (!targetSpace) return;
    if (!targetIsNew && (!targetTypeId || loadedTargetKey !== targetKey)) {
      return;
    }

    setError(null);
    setNotice(null);
    setFieldErrors({});

    if (!name.trim()) {
      setError('Content type display name is required.');
      return;
    }
    if (targetIsNew && !/^[a-z][a-z0-9_]{1,63}$/.test(apiId.trim())) {
      setFieldErrors({
        apiId: ['API ID must be lowercase snake_case (2–64 chars, starting with a letter).'],
      });
      return;
    }
    if (fields.length === 0) {
      setError('Add at least one field before saving.');
      return;
    }

    setSaving(true);
    try {
      if (targetIsNew) {
        const res = await apiFetch<{ contentType: ContentTypeDTO }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types`,
          {
            method: 'POST',
            body: {
              apiId: apiId.trim(),
              name: name.trim(),
              ...(description.trim() ? { description: description.trim() } : {}),
              isSingleton,
              ...(displayField ? { displayField } : {}),
              fields,
            },
          },
        );
        if (!isCurrentTarget(targetSpace, targetKey)) return;
        announce(`Created content type ${res.contentType.name}`);
        navigate(`/content-types/${encodeURIComponent(res.contentType.apiId)}`, { replace: true });
      } else if (targetTypeId) {
        const res = await apiFetch<{ contentType: ContentTypeDTO }>(
          `/api/admin/spaces/${encodeURIComponent(targetSpace)}/content-types/${encodeURIComponent(targetTypeId)}`,
          {
            method: 'PATCH',
            body: {
              name: name.trim(),
              description: description.trim() || null,
              isSingleton,
              displayField: displayField || null,
              fields,
            },
          },
        );
        if (!isCurrentTarget(targetSpace, targetKey)) return;
        setFields(res.contentType.fields);
        setNotice('Content type saved.');
        announce(`Saved content type ${res.contentType.name}`);
      }
    } catch (err) {
      if (!isCurrentTarget(targetSpace, targetKey)) return;
      if (err instanceof StudioApiError) {
        setError(err.message);
        setFieldErrors(extractFieldErrors(err));
      } else {
        setError('Unable to save content type.');
      }
    } finally {
      if (isCurrentTarget(targetSpace, targetKey)) {
        setSaving(false);
      }
    }
  };

  if (isNew && !canManage) {
    return (
      <AppShell title="New Content Type" pageTitle="New Content Type | Cairn Studio">
        <div className="banner banner-warning" role="alert">
          <div className="banner-content stack-sm">
            <span>Only space administrators can create or edit content types.</span>
            <div>
              <Link to="/content-types" className="btn btn-secondary btn-sm">
                Back to Content Types
              </Link>
            </div>
          </div>
        </div>
      </AppShell>
    );
  }

  const nonSlugFields = fields.filter(
    (f, idx) => f.type !== 'slug' && idx !== editingIndex,
  );
  const selectOptions: SelectOption[] = draftField.validations?.options ?? [];

  return (
    <AppShell
      title={isNew ? 'New Content Type' : name || 'Content Type'}
      pageTitle={isNew ? 'New Content Type | Cairn Studio' : `Edit ${name || typeId} | Cairn Studio`}
      subtitle={
        isNew
          ? 'Design a structured schema using any of Cairn’s 12 field types.'
          : `Schema API ID: ${apiId}`
      }
      actions={
        <Link to="/content-types" className="btn btn-secondary">
          Back to Content Types
        </Link>
      }
    >
      {loading ? (
        <div className="empty-state" role="status">
          <div className="spinner" aria-hidden="true" />
          <p className="muted">Loading schema…</p>
        </div>
      ) : !isNew && loadedTargetKey !== routeTargetKey ? (
        <div className="banner banner-danger" role="alert">
          <div className="banner-content stack-sm">
            <span>{error || 'Unable to load content type.'}</span>
            <div className="row" style={{ gap: '0.5rem' }}>
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => void loadData()}
              >
                Retry
              </button>
              <Link to="/content-types" className="btn btn-secondary btn-sm">
                Back to Content Types
              </Link>
            </div>
          </div>
        </div>
      ) : (
        <form onSubmit={(e) => void handleSaveContentType(e)} className="stack-lg">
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

          <section className="card stack">
            <h2 style={{ margin: 0 }}>Content Type Details</h2>

            <div className="form-grid-2">
              <FieldWrapper
                id={`${idPrefix}-name`}
                label="Display Name"
                required
                hint="Human-friendly name shown to charity editors (e.g. Community Poll)."
                error={fieldErrors.name?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control"
                    required
                    disabled={!canManage}
                    value={name}
                    onChange={(e) => {
                      props.onChange(e);
                      const val = e.target.value;
                      setName(val);
                      if (isNew && !apiIdManual) {
                        setApiId(toSnakeCaseApiId(val));
                      }
                    }}
                  />
                )}
              </FieldWrapper>

              <FieldWrapper
                id={`${idPrefix}-apiId`}
                label="API ID"
                required
                hint={
                  isNew
                    ? 'Lowercase snake_case identifier used in REST API & SDK (immutable after creation).'
                    : 'Immutable API identifier.'
                }
                error={fieldErrors.apiId?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control mono"
                    required
                    readOnly={!isNew}
                    disabled={!canManage || !isNew}
                    value={apiId}
                    onChange={(e) => {
                      props.onChange(e);
                      setApiIdManual(true);
                      setApiId(e.target.value);
                    }}
                  />
                )}
              </FieldWrapper>
            </div>

            <FieldWrapper
              id={`${idPrefix}-desc`}
              label="Description (optional)"
              hint="Explain to editors when to use this content type."
            >
              {(props) => (
                <textarea
                  {...props}
                  className="field-control"
                  rows={2}
                  disabled={!canManage}
                  value={description}
                  onChange={(e) => {
                    props.onChange(e);
                    setDescription(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>

            <div className="form-grid-2">
              <FieldWrapper
                id={`${idPrefix}-displayField`}
                label="Display Title Field"
                hint="Shown as the entry title in lists and reference pickers."
              >
                {(props) => (
                  <select
                    {...props}
                    className="field-control"
                    disabled={!canManage}
                    value={displayField}
                    onChange={(e) => {
                      props.onChange(e);
                      setDisplayField(e.target.value);
                    }}
                  >
                    <option value="">Automatic (first text field)</option>
                    {fields.map((f) => (
                      <option key={f.id} value={f.id}>
                        {f.name} ({f.id})
                      </option>
                    ))}
                  </select>
                )}
              </FieldWrapper>

              <div className="field" style={{ justifyContent: 'center' }}>
                <span className="field-label">Singleton Mode</span>
                <p className="field-hint">
                  Only one active entry can exist (e.g. Organisation Profile).
                </p>
                <label className="check-row">
                  <input
                    type="checkbox"
                    checked={isSingleton}
                    disabled={!canManage}
                    onChange={(e) => setIsSingleton(e.target.checked)}
                  />
                  <span>Treat as singleton content type</span>
                </label>
              </div>
            </div>
          </section>

          <section className="card stack">
            <div className="row-between">
              <div>
                <h2 style={{ margin: 0 }}>Fields ({fields.length})</h2>
                <p className="small-text muted" style={{ margin: '0.2rem 0 0' }}>
                  Drag by the handle or use Move Up / Move Down buttons to reorder fields.
                </p>
              </div>
              {canManage ? (
                <button type="button" className="btn btn-secondary" onClick={openAddField}>
                  <IconPlus size={16} />
                  <span>Add Field</span>
                </button>
              ) : null}
            </div>

            {fields.length === 0 ? (
              <div className="empty-state">
                <p className="muted">No fields yet. Add your first field to define this schema.</p>
                {canManage ? (
                  <button type="button" className="btn btn-primary btn-sm" onClick={openAddField}>
                    <IconPlus size={15} />
                    <span>Add First Field</span>
                  </button>
                ) : null}
              </div>
            ) : (
              <SortableFieldList
                items={fields}
                disabled={!canManage}
                onReorder={(next) => setFields(next)}
                renderItem={(field, index, controls) => (
                  <>
                    <div className="row" style={{ gap: '0.35rem' }}>
                      <button {...controls.dragHandleProps}>
                        <IconGrip size={16} />
                      </button>
                      <button {...controls.moveUpProps}>
                        <IconArrowUp size={15} />
                      </button>
                      <button {...controls.moveDownProps}>
                        <IconArrowDown size={15} />
                      </button>
                    </div>

                    <div style={{ flex: '1 1 220px', minInlineSize: 0 }}>
                      <div className="row" style={{ gap: '0.4rem' }}>
                        <strong>{field.name}</strong>
                        <code className="xs-text">{field.id}</code>
                        <span className="badge">{FIELD_TYPE_LABELS[field.type]}</span>
                      </div>
                      <div className="row" style={{ gap: '0.35rem', marginBlockStart: '0.25rem' }}>
                        {field.required ? <span className="badge badge--moss">Required</span> : null}
                        {field.localized ? (
                          <span className="badge badge--heather">Localized</span>
                        ) : null}
                        {field.unique ? <span className="badge">Unique</span> : null}
                        {field.helpText ? (
                          <span className="xs-text muted">{field.helpText}</span>
                        ) : null}
                      </div>
                    </div>

                    {canManage ? (
                      <div className="row" style={{ gap: '0.35rem' }}>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => openEditField(index)}
                        >
                          <IconPencil size={14} />
                          <span>Edit</span>
                        </button>
                        <button
                          type="button"
                          className="btn btn-danger-outline btn-sm"
                          aria-label={`Remove field ${field.name}`}
                          onClick={() => removeField(index)}
                        >
                          <IconTrash size={14} />
                        </button>
                      </div>
                    ) : null}
                  </>
                )}
              />
            )}
          </section>

          {canManage ? (
            <div className="row" style={{ justifyContent: 'flex-end' }}>
              <Link to="/content-types" className="btn btn-secondary">
                Cancel
              </Link>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={saving}
                aria-busy={saving ? 'true' : undefined}
              >
                {saving
                  ? 'Saving…'
                  : isNew
                    ? 'Create Content Type'
                    : 'Save Content Type'}
              </button>
            </div>
          ) : null}
        </form>
      )}

      {/* Field Configuration Modal */}
      <ModalDialog
        open={fieldDialogOpen}
        onClose={() => {
          setFieldDialogOpen(false);
          setDraftDirty(false);
          setDirtyWarning(false);
        }}
        title={editingIndex === null ? 'Add Field' : `Edit Field: ${draftField.name}`}
        size="md"
        isDirty={draftDirty}
        onDirtyCloseAttempt={() => setDirtyWarning(true)}
      >
        <form onSubmit={handleSaveFieldModal} className="stack">
          {dirtyWarning ? (
            <div className="banner banner-warning" role="alert">
              <div className="banner-content row-between">
                <span>You have unsaved field changes.</span>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    setDraftDirty(false);
                    setDirtyWarning(false);
                    setFieldDialogOpen(false);
                  }}
                >
                  Discard Changes
                </button>
              </div>
            </div>
          ) : null}

          {draftError ? (
            <div className="banner banner-danger" role="alert">
              <div className="banner-content">{draftError}</div>
            </div>
          ) : null}

          <div className="form-grid-2">
            <FieldWrapper id={`${idPrefix}-f-name`} label="Field Name" required>
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className="field-control"
                  required
                  value={draftField.name}
                  onChange={(e) => {
                    props.onChange(e);
                    const val = e.target.value;
                    updateDraft({
                      name: val,
                      ...(!draftIdManual ? { id: toFieldId(val) } : {}),
                    });
                  }}
                />
              )}
            </FieldWrapper>

            <FieldWrapper
              id={`${idPrefix}-f-id`}
              label="Field ID"
              required
              hint="CamelCase or snake_case key in API JSON"
            >
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className="field-control mono"
                  required
                  value={draftField.id}
                  onChange={(e) => {
                    props.onChange(e);
                    setDraftIdManual(true);
                    updateDraft({ id: e.target.value });
                  }}
                />
              )}
            </FieldWrapper>
          </div>

          <FieldWrapper id={`${idPrefix}-f-type`} label="Field Type" required>
            {(props) => (
              <select
                {...props}
                className="field-control"
                value={draftField.type}
                onChange={(e) => {
                  props.onChange(e);
                  const nextType = e.target.value as FieldType;
                  const template = makeEmptyField(nextType);
                  updateDraft({
                    type: nextType,
                    localized: nextType === 'slug' ? false : draftField.localized,
                    validations: template.validations,
                  });
                }}
              >
                {FIELD_TYPES.map((ft) => (
                  <option key={ft} value={ft}>
                    {FIELD_TYPE_LABELS[ft]} ({ft})
                  </option>
                ))}
              </select>
            )}
          </FieldWrapper>

          <FieldWrapper id={`${idPrefix}-f-help`} label="Editor Help Text (optional)">
            {(props) => (
              <input
                {...props}
                type="text"
                className="field-control"
                value={draftField.helpText ?? ''}
                onChange={(e) => {
                  props.onChange(e);
                  updateDraft({ helpText: e.target.value });
                }}
              />
            )}
          </FieldWrapper>

          <div className="row" style={{ gap: '1.25rem' }}>
            <label className="check-row">
              <input
                type="checkbox"
                checked={draftField.required}
                onChange={(e) => updateDraft({ required: e.target.checked })}
              />
              <span>Required</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={draftField.type === 'slug' ? false : draftField.localized}
                disabled={draftField.type === 'slug'}
                onChange={(e) => updateDraft({ localized: e.target.checked })}
              />
              <span>Localized {draftField.type === 'slug' ? '(not allowed on slug)' : ''}</span>
            </label>
            <label className="check-row">
              <input
                type="checkbox"
                checked={draftField.unique}
                onChange={(e) => updateDraft({ unique: e.target.checked })}
              />
              <span>Unique</span>
            </label>
          </div>

          {/* Type-Specific Validations */}
          {draftField.type === 'short_text' || draftField.type === 'long_text' ? (
            <div className="form-grid-2">
              <FieldWrapper id={`${idPrefix}-v-minlen`} label="Min Length">
                {(props) => (
                  <input
                    {...props}
                    type="number"
                    min={0}
                    className="field-control"
                    value={draftField.validations?.minLength ?? ''}
                    onChange={(e) => {
                      props.onChange(e);
                      updateDraftValidations({
                        minLength: e.target.value === '' ? undefined : Number(e.target.value),
                      });
                    }}
                  />
                )}
              </FieldWrapper>
              <FieldWrapper id={`${idPrefix}-v-maxlen`} label="Max Length">
                {(props) => (
                  <input
                    {...props}
                    type="number"
                    min={1}
                    className="field-control"
                    value={draftField.validations?.maxLength ?? ''}
                    onChange={(e) => {
                      props.onChange(e);
                      updateDraftValidations({
                        maxLength: e.target.value === '' ? undefined : Number(e.target.value),
                      });
                    }}
                  />
                )}
              </FieldWrapper>
              {draftField.type === 'short_text' ? (
                <FieldWrapper id={`${idPrefix}-v-pat`} label="Regex Pattern (optional)">
                  {(props) => (
                    <input
                      {...props}
                      type="text"
                      className="field-control mono"
                      value={draftField.validations?.pattern ?? ''}
                      onChange={(e) => {
                        props.onChange(e);
                        updateDraftValidations({ pattern: e.target.value });
                      }}
                    />
                  )}
                </FieldWrapper>
              ) : null}
              <FieldWrapper id={`${idPrefix}-v-ph`} label="Placeholder">
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control"
                    value={draftField.validations?.placeholder ?? ''}
                    onChange={(e) => {
                      props.onChange(e);
                      updateDraftValidations({ placeholder: e.target.value });
                    }}
                  />
                )}
              </FieldWrapper>
            </div>
          ) : null}

          {draftField.type === 'rich_text' ? (
            <FieldWrapper id={`${idPrefix}-v-rt-ph`} label="Editor Placeholder">
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className="field-control"
                  value={draftField.validations?.placeholder ?? ''}
                  onChange={(e) => {
                    props.onChange(e);
                    updateDraftValidations({ placeholder: e.target.value });
                  }}
                />
              )}
            </FieldWrapper>
          ) : null}

          {draftField.type === 'number' ? (
            <div className="stack-sm">
              <div className="form-grid-2">
                <FieldWrapper id={`${idPrefix}-v-min`} label="Minimum">
                  {(props) => (
                    <input
                      {...props}
                      type="number"
                      className="field-control"
                      value={draftField.validations?.min ?? ''}
                      onChange={(e) => {
                        props.onChange(e);
                        updateDraftValidations({
                          min: e.target.value === '' ? undefined : Number(e.target.value),
                        });
                      }}
                    />
                  )}
                </FieldWrapper>
                <FieldWrapper id={`${idPrefix}-v-max`} label="Maximum">
                  {(props) => (
                    <input
                      {...props}
                      type="number"
                      className="field-control"
                      value={draftField.validations?.max ?? ''}
                      onChange={(e) => {
                        props.onChange(e);
                        updateDraftValidations({
                          max: e.target.value === '' ? undefined : Number(e.target.value),
                        });
                      }}
                    />
                  )}
                </FieldWrapper>
              </div>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={Boolean(draftField.validations?.integerOnly)}
                  onChange={(e) => updateDraftValidations({ integerOnly: e.target.checked })}
                />
                <span>Whole numbers (integers) only</span>
              </label>
            </div>
          ) : null}

          {draftField.type === 'datetime' ? (
            <label className="check-row">
              <input
                type="checkbox"
                checked={Boolean(draftField.validations?.dateOnly)}
                onChange={(e) => updateDraftValidations({ dateOnly: e.target.checked })}
              />
              <span>Date only (YYYY-MM-DD, no time component)</span>
            </label>
          ) : null}

          {draftField.type === 'media' ? (
            <div className="stack-sm">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={draftField.validations?.requireAltText !== false}
                  onChange={(e) => updateDraftValidations({ requireAltText: e.target.checked })}
                />
                <span>Require WCAG alt text on images before publishing</span>
              </label>
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={Boolean(draftField.validations?.multiple)}
                  onChange={(e) => updateDraftValidations({ multiple: e.target.checked })}
                />
                <span>Allow multiple media assets</span>
              </label>
              <FieldWrapper id={`${idPrefix}-v-mime`} label="Allowed File Types">
                {(props) => {
                  const current = (draftField.validations?.allowedMimeTypes ?? []).join(',');
                  return (
                    <select
                      {...props}
                      className="field-control"
                      value={current}
                      onChange={(e) => {
                        props.onChange(e);
                        updateDraftValidations({
                          allowedMimeTypes: e.target.value ? e.target.value.split(',') : undefined,
                        });
                      }}
                    >
                      <option value="">All supported files</option>
                      <option value="image/*">Images only (image/*)</option>
                      <option value="application/pdf">PDF documents only (application/pdf)</option>
                      <option value="image/*,application/pdf">Images and PDFs</option>
                    </select>
                  );
                }}
              </FieldWrapper>
            </div>
          ) : null}

          {draftField.type === 'reference' ? (
            <div className="stack-sm">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={Boolean(draftField.validations?.multiple)}
                  onChange={(e) => updateDraftValidations({ multiple: e.target.checked })}
                />
                <span>Allow multiple entry references</span>
              </label>
              <fieldset className="field-fieldset">
                <legend>Allowed Content Types (optional)</legend>
                {allTypes.length === 0 ? (
                  <p className="xs-text muted">No other content types exist yet.</p>
                ) : (
                  allTypes.map((ct) => {
                    const allowed = draftField.validations?.allowedContentTypes ?? [];
                    const checked = allowed.includes(ct.apiId);
                    return (
                      <label key={ct.id} className="check-row">
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...allowed, ct.apiId]
                              : allowed.filter((x) => x !== ct.apiId);
                            updateDraftValidations({
                              allowedContentTypes: next.length > 0 ? next : undefined,
                            });
                          }}
                        />
                        <span>
                          {ct.name} (<code>{ct.apiId}</code>)
                        </span>
                      </label>
                    );
                  })
                )}
              </fieldset>
            </div>
          ) : null}

          {draftField.type === 'select' ? (
            <div className="stack-sm">
              <label className="check-row">
                <input
                  type="checkbox"
                  checked={Boolean(draftField.validations?.multiple)}
                  onChange={(e) => updateDraftValidations({ multiple: e.target.checked })}
                />
                <span>Allow multiple selections</span>
              </label>

              <fieldset className="field-fieldset">
                <legend>Select Options</legend>
                {selectOptions.map((opt, idx) => (
                  <div key={idx} className="row" style={{ alignItems: 'flex-end' }}>
                    <div className="field" style={{ flex: 1 }}>
                      <label className="xs-text muted" htmlFor={`${idPrefix}-opt-l-${idx}`}>
                        Label
                      </label>
                      <input
                        id={`${idPrefix}-opt-l-${idx}`}
                        type="text"
                        className="field-control"
                        value={opt.label}
                        onChange={(e) => {
                          const next = selectOptions.map((item, i) =>
                            i === idx
                              ? {
                                  label: e.target.value,
                                  value: item.value || slugifyEntrySlug(e.target.value),
                                }
                              : item,
                          );
                          updateDraftValidations({ options: next });
                        }}
                      />
                    </div>
                    <div className="field" style={{ flex: 1 }}>
                      <label className="xs-text muted" htmlFor={`${idPrefix}-opt-v-${idx}`}>
                        Value
                      </label>
                      <input
                        id={`${idPrefix}-opt-v-${idx}`}
                        type="text"
                        className="field-control mono"
                        value={opt.value}
                        onChange={(e) => {
                          const next = selectOptions.map((item, i) =>
                            i === idx ? { ...item, value: e.target.value } : item,
                          );
                          updateDraftValidations({ options: next });
                        }}
                      />
                    </div>
                    <button
                      type="button"
                      className="btn btn-danger-outline btn-icon btn-sm"
                      aria-label={`Remove option ${opt.label || idx + 1}`}
                      disabled={selectOptions.length <= 1}
                      onClick={() =>
                        updateDraftValidations({
                          options: selectOptions.filter((_, i) => i !== idx),
                        })
                      }
                    >
                      <IconTrash size={14} />
                    </button>
                  </div>
                ))}
                <div>
                  <button
                    type="button"
                    className="btn btn-secondary btn-sm"
                    onClick={() =>
                      updateDraftValidations({
                        options: [
                          ...selectOptions,
                          {
                            value: `option_${selectOptions.length + 1}`,
                            label: `Option ${selectOptions.length + 1}`,
                          },
                        ],
                      })
                    }
                  >
                    <IconPlus size={14} />
                    <span>Add Option</span>
                  </button>
                </div>
              </fieldset>
            </div>
          ) : null}

          {draftField.type === 'slug' ? (
            <FieldWrapper
              id={`${idPrefix}-v-source`}
              label="Auto-Generate Source Field"
              hint="Optional text field used to auto-generate entry slugs."
            >
              {(props) => (
                <select
                  {...props}
                  className="field-control"
                  value={draftField.validations?.sourceField ?? ''}
                  onChange={(e) => {
                    props.onChange(e);
                    updateDraftValidations({ sourceField: e.target.value || undefined });
                  }}
                >
                  <option value="">None</option>
                  {nonSlugFields.map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name} ({f.id})
                    </option>
                  ))}
                </select>
              )}
            </FieldWrapper>
          ) : null}

          {draftField.type === 'url_email' ? (
            <FieldWrapper id={`${idPrefix}-v-kind`} label="Allowed Format">
              {(props) => (
                <select
                  {...props}
                  className="field-control"
                  value={draftField.validations?.kind ?? 'either'}
                  onChange={(e) => {
                    props.onChange(e);
                    updateDraftValidations({
                      kind: e.target.value as 'url' | 'email' | 'either',
                    });
                  }}
                >
                  <option value="either">URL or Email</option>
                  <option value="url">Web URL only</option>
                  <option value="email">Email address only</option>
                </select>
              )}
            </FieldWrapper>
          ) : null}

          {draftField.type === 'json' ? (
            <FieldWrapper id={`${idPrefix}-v-schema`} label="Schema Hint (optional)">
              {(props) => (
                <input
                  {...props}
                  type="text"
                  className="field-control"
                  placeholder="e.g. Opening hours object by weekday"
                  value={draftField.validations?.schemaHint ?? ''}
                  onChange={(e) => {
                    props.onChange(e);
                    updateDraftValidations({ schemaHint: e.target.value });
                  }}
                />
              )}
            </FieldWrapper>
          ) : null}

          <div className="row" style={{ justifyContent: 'flex-end', paddingBlockStart: '0.5rem' }}>
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => {
                setDraftDirty(false);
                setDirtyWarning(false);
                setFieldDialogOpen(false);
              }}
            >
              Cancel
            </button>
            <button type="submit" className="btn btn-primary">
              {editingIndex === null ? 'Add Field' : 'Update Field'}
            </button>
          </div>
        </form>
      </ModalDialog>
    </AppShell>
  );
}
