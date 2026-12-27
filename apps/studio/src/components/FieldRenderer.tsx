import React, { useEffect, useState } from 'react';
import {
  isAssetLink,
  isEntryLink,
  slugifyEntrySlug,
  type AssetLink,
  type EntryLink,
  type FieldDefinition,
  type RichTextDocument,
} from '@cairn-cms/shared';
import {
  datetimeLocalToIso,
  getFallbackPreviewHint,
  isoToDatetimeLocal,
  readFieldValue,
} from '../lib/entry-fields';
import { formatBytes, isRasterImageMime } from '../lib/format';
import type { AdminEntryDTO, AssetDTO } from '../lib/types';
import { FieldWrapper } from './FieldWrapper';
import {
  IconArrowDown,
  IconArrowUp,
  IconFile,
  IconImage,
  IconLayers,
  IconTrash,
} from './Icons';
import { MediaPickerDialog } from './MediaPickerDialog';
import { ReferencePickerDialog } from './ReferencePickerDialog';
import { RichTextEditor } from './RichTextEditor';
import { StatusPill } from './StatusPill';

export interface FieldRendererProps {
  field: FieldDefinition;
  allFields: Record<string, unknown>;
  allFieldDefs: readonly FieldDefinition[];
  activeLocale: string;
  defaultLocale: string;
  spaceSlug: string;
  entryId?: string;
  syncSeq?: number;
  disabled: boolean;
  canUploadAssets: boolean;
  assetsById: Record<string, AssetDTO>;
  entriesById: Record<string, AdminEntryDTO>;
  error: string | null;
  otherLocaleErrors: Array<{ locale: string; message: string }>;
  onSwitchLocale: (locale: string) => void;
  onChange: (value: unknown) => void;
  onSlugManualEdit?: () => void;
  onAssetLoaded: (asset: AssetDTO) => void;
  onEntryLoaded: (entry: AdminEntryDTO) => void;
  onJsonErrorChange?: (fieldKey: string, hasError: boolean) => void;
}

export function FieldRenderer({
  field,
  allFields,
  allFieldDefs,
  activeLocale,
  defaultLocale,
  spaceSlug,
  entryId,
  syncSeq,
  disabled,
  canUploadAssets,
  assetsById,
  entriesById,
  error,
  otherLocaleErrors,
  onSwitchLocale,
  onChange,
  onSlugManualEdit,
  onAssetLoaded,
  onEntryLoaded,
  onJsonErrorChange,
}: FieldRendererProps) {
  const value = readFieldValue(allFields, field, activeLocale);
  const fallbackHint = getFallbackPreviewHint(allFields, field, activeLocale, defaultLocale);
  const inputId = `field-${field.id}`;

  const [mediaOpen, setMediaOpen] = useState(false);
  const [refOpen, setRefOpen] = useState(false);

  // Local text state for JSON field so users can type invalid JSON mid-edit
  const [jsonText, setJsonText] = useState<string>(() =>
    value !== undefined && value !== null ? JSON.stringify(value, null, 2) : '',
  );
  const [jsonParseError, setJsonParseError] = useState<string | null>(null);

  useEffect(() => {
    if (field.type !== 'json') return;
    if (value === undefined || value === null) {
      setJsonText('');
      setJsonParseError(null);
      return;
    }
    try {
      const parsedCurrent = jsonText.trim() ? JSON.parse(jsonText) : null;
      if (JSON.stringify(parsedCurrent) !== JSON.stringify(value)) {
        setJsonText(JSON.stringify(value, null, 2));
      }
    } catch {
      setJsonText(JSON.stringify(value, null, 2));
    }
    setJsonParseError(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [field.type, activeLocale, entryId, syncSeq]);

  useEffect(() => {
    if (field.type !== 'json') return;
    onJsonErrorChange?.(field.id, jsonParseError !== null);
    return () => {
      onJsonErrorChange?.(field.id, false);
    };
  }, [field.type, field.id, jsonParseError, onJsonErrorChange]);

  const badge = (
    <div className="row" style={{ gap: '0.35rem' }}>
      {field.localized ? (
        <span className="badge badge--heather">{activeLocale}</span>
      ) : activeLocale !== defaultLocale ? (
        <span className="badge">Shared across locales</span>
      ) : null}
    </div>
  );

  const otherLocaleNotice =
    otherLocaleErrors.length > 0 ? (
      <div className="row" style={{ gap: '0.4rem', marginBlockStart: '0.25rem' }}>
        {otherLocaleErrors.map((e) => (
          <button
            key={e.locale}
            type="button"
            className="btn btn-danger-outline btn-sm"
            onClick={() => onSwitchLocale(e.locale)}
          >
            Fix error in {e.locale}: {e.message}
          </button>
        ))}
      </div>
    ) : null;

  const validations = field.validations ?? {};

  // 1. Short text
  if (field.type === 'short_text') {
    const strVal = typeof value === 'string' ? value : '';
    return (
      <div className="stack-sm">
        <FieldWrapper
          id={inputId}
          label={field.name}
          required={field.required && (!field.localized || activeLocale === defaultLocale)}
          hint={field.helpText}
          error={error}
          badge={badge}
          resetKey={syncSeq}
        >
          {(controlProps) => (
            <>
              {fallbackHint ? <p className="fallback-hint">{fallbackHint}</p> : null}
              <input
                {...controlProps}
                type="text"
                className="field-control"
                value={strVal}
                disabled={disabled}
                placeholder={validations.placeholder}
                minLength={validations.minLength}
                maxLength={validations.maxLength}
                pattern={validations.pattern}
                onChange={(e) => {
                  controlProps.onChange(e);
                  onChange(e.target.value);
                }}
              />
            </>
          )}
        </FieldWrapper>
        {otherLocaleNotice}
      </div>
    );
  }

  // 2. Long text
  if (field.type === 'long_text') {
    const strVal = typeof value === 'string' ? value : '';
    return (
      <div className="stack-sm">
        <FieldWrapper
          id={inputId}
          label={field.name}
          required={field.required && (!field.localized || activeLocale === defaultLocale)}
          hint={field.helpText}
          error={error}
          badge={badge}
          resetKey={syncSeq}
        >
          {(controlProps) => (
            <>
              {fallbackHint ? <p className="fallback-hint">{fallbackHint}</p> : null}
              <textarea
                {...controlProps}
                className="field-control"
                rows={4}
                value={strVal}
                disabled={disabled}
                placeholder={validations.placeholder}
                minLength={validations.minLength}
                maxLength={validations.maxLength}
                onChange={(e) => {
                  controlProps.onChange(e);
                  onChange(e.target.value);
                }}
              />
              {validations.maxLength ? (
                <span className="xs-text muted" style={{ alignSelf: 'flex-end' }}>
                  {strVal.length} / {validations.maxLength}
                </span>
              ) : null}
            </>
          )}
        </FieldWrapper>
        {otherLocaleNotice}
      </div>
    );
  }

  // 3. Rich text (TipTap v2)
  if (field.type === 'rich_text') {
    const docVal =
      value && typeof value === 'object' && (value as RichTextDocument).type === 'doc'
        ? (value as RichTextDocument)
        : null;
    const labelId = `${inputId}-label`;
    const hintId = field.helpText ? `${inputId}-hint` : undefined;

    return (
      <div className="field">
        <div className="field-header">
          <span id={labelId} className="field-label">
            <span>{field.name}</span>
            {field.required && (!field.localized || activeLocale === defaultLocale) ? (
              <span className="field-required" aria-hidden="true">
                *
              </span>
            ) : null}
          </span>
          {badge}
        </div>
        {field.helpText ? (
          <p id={hintId} className="field-hint">
            {field.helpText}
          </p>
        ) : null}
        {fallbackHint ? <p className="fallback-hint">{fallbackHint}</p> : null}
        <RichTextEditor
          key={`${entryId ?? 'new'}:${field.id}:${activeLocale}`}
          id={inputId}
          value={docVal}
          onChange={(nextDoc) => onChange(nextDoc)}
          spaceSlug={spaceSlug}
          activeLocale={activeLocale}
          defaultLocale={defaultLocale}
          placeholder={validations.placeholder}
          allowedNodes={validations.allowedNodes}
          disabled={disabled}
          invalid={Boolean(error)}
          canUploadAssets={canUploadAssets}
          ariaLabelledBy={labelId}
          ariaDescribedBy={hintId}
          onAssetInserted={onAssetLoaded}
        />
        {error ? <p className="field-error">{error}</p> : null}
        {otherLocaleNotice}
      </div>
    );
  }

  // 4. Number
  if (field.type === 'number') {
    const strVal = typeof value === 'number' && Number.isFinite(value) ? String(value) : '';
    return (
      <div className="stack-sm">
        <FieldWrapper
          id={inputId}
          label={field.name}
          required={field.required && (!field.localized || activeLocale === defaultLocale)}
          hint={field.helpText}
          error={error}
          badge={badge}
          resetKey={syncSeq}
        >
          {(controlProps) => (
            <input
              {...controlProps}
              type="number"
              className="field-control"
              value={strVal}
              disabled={disabled}
              min={validations.min}
              max={validations.max}
              step={validations.integerOnly ? 1 : 'any'}
              onChange={(e) => {
                controlProps.onChange(e);
                const raw = e.target.value;
                if (raw === '') {
                  onChange(null);
                } else {
                  const parsed = Number(raw);
                  onChange(Number.isFinite(parsed) ? parsed : null);
                }
              }}
            />
          )}
        </FieldWrapper>
        {otherLocaleNotice}
      </div>
    );
  }

  // 5. Boolean
  if (field.type === 'boolean') {
    const checked = Boolean(value);
    return (
      <div className="field">
        <div className="field-header">
          <span className="field-label">{field.name}</span>
          {badge}
        </div>
        {field.helpText ? <p className="field-hint">{field.helpText}</p> : null}
        <label className="check-row" htmlFor={inputId}>
          <input
            id={inputId}
            type="checkbox"
            checked={checked}
            disabled={disabled}
            onChange={(e) => onChange(e.target.checked)}
          />
          <span>{checked ? 'Yes' : 'No'}</span>
        </label>
        {error ? <p className="field-error">{error}</p> : null}
        {otherLocaleNotice}
      </div>
    );
  }

  // 6. Date / DateTime
  if (field.type === 'datetime') {
    const dateOnly = Boolean(validations.dateOnly);
    const inputValue = dateOnly
      ? typeof value === 'string'
        ? value.slice(0, 10)
        : ''
      : isoToDatetimeLocal(typeof value === 'string' ? value : null);

    return (
      <div className="stack-sm">
        <FieldWrapper
          id={inputId}
          label={field.name}
          required={field.required && (!field.localized || activeLocale === defaultLocale)}
          hint={field.helpText}
          error={error}
          badge={badge}
          resetKey={syncSeq}
        >
          {(controlProps) => (
            <input
              {...controlProps}
              type={dateOnly ? 'date' : 'datetime-local'}
              className="field-control"
              value={inputValue}
              disabled={disabled}
              onChange={(e) => {
                controlProps.onChange(e);
                const raw = e.target.value;
                if (!raw) {
                  onChange(null);
                } else if (dateOnly) {
                  onChange(raw);
                } else {
                  onChange(datetimeLocalToIso(raw));
                }
              }}
            />
          )}
        </FieldWrapper>
        {otherLocaleNotice}
      </div>
    );
  }

  // 7. Media
  if (field.type === 'media') {
    const isMulti = Boolean(validations.multiple);
    const links: AssetLink[] = isMulti
      ? Array.isArray(value)
        ? value.filter(isAssetLink)
        : []
      : isAssetLink(value)
        ? [value]
        : [];

    const setLinks = (next: AssetLink[]) => {
      if (isMulti) onChange(next);
      else onChange(next[0] ?? null);
    };

    const moveLink = (idx: number, delta: -1 | 1) => {
      const target = idx + delta;
      if (target < 0 || target >= links.length) return;
      const next = [...links];
      const [item] = next.splice(idx, 1);
      if (item) next.splice(target, 0, item);
      setLinks(next);
    };

    return (
      <div className="field">
        <div className="field-header">
          <span className="field-label">
            <span>{field.name}</span>
            {field.required ? (
              <span className="field-required" aria-hidden="true">
                *
              </span>
            ) : null}
          </span>
          {badge}
        </div>
        {field.helpText ? <p className="field-hint">{field.helpText}</p> : null}

        {links.length > 0 ? (
          <div className="linked-list">
            {links.map((link, idx) => {
              const asset = assetsById[link.id];
              const isImg = asset?.mimeType.startsWith('image/');
              const thumb =
                asset && isRasterImageMime(asset.mimeType)
                  ? `${asset.url}?w=140&h=110&fit=cover&fm=webp&q=75`
                  : asset?.url;
              return (
                <div key={`${link.id}-${idx}`} className="linked-card">
                  <div className="linked-card-thumb">
                    {isImg && thumb ? (
                      <img src={thumb} alt={asset?.altText[defaultLocale] || ''} />
                    ) : (
                      <IconFile size={20} />
                    )}
                  </div>
                  <div className="linked-card-info">
                    <strong>{asset ? asset.title || asset.filename : `Asset ${link.id.slice(0, 8)}`}</strong>
                    <span className="xs-text muted">
                      {asset
                        ? `${formatBytes(asset.sizeBytes)}${asset.width && asset.height ? ` · ${asset.width}×${asset.height}` : ''}`
                        : link.id}
                    </span>
                  </div>
                  {asset && isImg ? (
                    asset.missingAltText ? (
                      <StatusPill tone="missing-alt" />
                    ) : (
                      <StatusPill
                        tone="wcag-pass"
                        label={asset.isDecorative ? 'Decorative' : 'Alt OK'}
                      />
                    )
                  ) : null}
                  {!disabled ? (
                    <div className="row" style={{ gap: '0.25rem' }}>
                      {isMulti ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            aria-label="Move asset up"
                            disabled={idx === 0}
                            onClick={() => moveLink(idx, -1)}
                          >
                            <IconArrowUp size={15} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            aria-label="Move asset down"
                            disabled={idx === links.length - 1}
                            onClick={() => moveLink(idx, 1)}
                          >
                            <IconArrowDown size={15} />
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        aria-label={`Remove ${asset?.filename ?? 'asset'}`}
                        onClick={() => setLinks(links.filter((_, i) => i !== idx))}
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {!disabled ? (
          <div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setMediaOpen(true)}
            >
              <IconImage size={15} />
              <span>
                {links.length > 0
                  ? isMulti
                    ? 'Add / Change Media'
                    : 'Replace Media'
                  : 'Choose Media'}
              </span>
            </button>
          </div>
        ) : null}

        {error ? <p className="field-error">{error}</p> : null}
        {otherLocaleNotice}

        <MediaPickerDialog
          open={mediaOpen}
          onClose={() => setMediaOpen(false)}
          spaceSlug={spaceSlug}
          defaultLocale={defaultLocale}
          multiple={isMulti}
          allowedMimeTypes={validations.allowedMimeTypes}
          selectedAssetIds={links.map((l) => l.id)}
          canUpload={canUploadAssets}
          onSelect={(selected) => {
            for (const a of selected) onAssetLoaded(a);
            const nextLinks: AssetLink[] = selected.map((a) => ({ _type: 'asset', id: a.id }));
            setLinks(nextLinks);
          }}
        />
      </div>
    );
  }

  // 8. Reference
  if (field.type === 'reference') {
    const isMulti = Boolean(validations.multiple);
    const links: EntryLink[] = isMulti
      ? Array.isArray(value)
        ? value.filter(isEntryLink)
        : []
      : isEntryLink(value)
        ? [value]
        : [];

    const setLinks = (next: EntryLink[]) => {
      if (isMulti) onChange(next);
      else onChange(next[0] ?? null);
    };

    const moveLink = (idx: number, delta: -1 | 1) => {
      const target = idx + delta;
      if (target < 0 || target >= links.length) return;
      const next = [...links];
      const [item] = next.splice(idx, 1);
      if (item) next.splice(target, 0, item);
      setLinks(next);
    };

    return (
      <div className="field">
        <div className="field-header">
          <span className="field-label">
            <span>{field.name}</span>
            {field.required ? (
              <span className="field-required" aria-hidden="true">
                *
              </span>
            ) : null}
          </span>
          {badge}
        </div>
        {field.helpText ? <p className="field-hint">{field.helpText}</p> : null}

        {links.length > 0 ? (
          <div className="linked-list">
            {links.map((link, idx) => {
              const target = entriesById[link.id];
              return (
                <div key={`${link.id}-${idx}`} className="linked-card">
                  <div className="linked-card-info">
                    <strong>{target ? target.displayValue : `Entry ${link.id.slice(0, 8)}`}</strong>
                    <span className="xs-text muted">
                      {target
                        ? `${target.contentTypeName}${target.slug ? ` · ${target.slug}` : ''}`
                        : link.id}
                    </span>
                  </div>
                  {target ? <StatusPill tone={target.status} /> : null}
                  {!disabled ? (
                    <div className="row" style={{ gap: '0.25rem' }}>
                      {isMulti ? (
                        <>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            aria-label="Move reference up"
                            disabled={idx === 0}
                            onClick={() => moveLink(idx, -1)}
                          >
                            <IconArrowUp size={15} />
                          </button>
                          <button
                            type="button"
                            className="btn btn-ghost btn-icon btn-sm"
                            aria-label="Move reference down"
                            disabled={idx === links.length - 1}
                            onClick={() => moveLink(idx, 1)}
                          >
                            <IconArrowDown size={15} />
                          </button>
                        </>
                      ) : null}
                      <button
                        type="button"
                        className="btn btn-ghost btn-icon btn-sm"
                        aria-label="Remove reference"
                        onClick={() => setLinks(links.filter((_, i) => i !== idx))}
                      >
                        <IconTrash size={15} />
                      </button>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        ) : null}

        {!disabled ? (
          <div>
            <button
              type="button"
              className="btn btn-secondary btn-sm"
              onClick={() => setRefOpen(true)}
            >
              <IconLayers size={15} />
              <span>
                {links.length > 0
                  ? isMulti
                    ? 'Add / Change References'
                    : 'Change Entry'
                  : 'Choose Entry'}
              </span>
            </button>
          </div>
        ) : null}

        {error ? <p className="field-error">{error}</p> : null}
        {otherLocaleNotice}

        <ReferencePickerDialog
          open={refOpen}
          onClose={() => setRefOpen(false)}
          spaceSlug={spaceSlug}
          allowedContentTypes={validations.allowedContentTypes}
          selectedEntryIds={links.map((l) => l.id)}
          excludeEntryId={entryId}
          multiple={isMulti}
          onSelect={(selected) => {
            for (const e of selected) onEntryLoaded(e);
            setLinks(selected.map((e) => ({ _type: 'entry', id: e.id })));
          }}
        />
      </div>
    );
  }

  // 9. Select / Enum
  if (field.type === 'select') {
    const options = validations.options ?? [];
    const isMulti = Boolean(validations.multiple);

    if (isMulti) {
      const selectedValues = Array.isArray(value)
        ? value.filter((v): v is string => typeof v === 'string')
        : [];
      return (
        <div className="stack-sm">
          <fieldset className="field-fieldset" disabled={disabled}>
            <legend>
              {field.name}
              {field.required ? ' *' : ''}
            </legend>
            {field.helpText ? <p className="field-hint">{field.helpText}</p> : null}
            {options.map((opt) => {
              const isChecked = selectedValues.includes(opt.value);
              return (
                <label key={opt.value} className="check-row">
                  <input
                    type="checkbox"
                    checked={isChecked}
                    onChange={(e) => {
                      if (e.target.checked) {
                        onChange([...selectedValues, opt.value]);
                      } else {
                        onChange(selectedValues.filter((v) => v !== opt.value));
                      }
                    }}
                  />
                  <span>{opt.label}</span>
                </label>
              );
            })}
          </fieldset>
          {error ? <p className="field-error">{error}</p> : null}
          {otherLocaleNotice}
        </div>
      );
    }

    const strVal = typeof value === 'string' ? value : '';
    if (options.length <= 5 && options.length > 0) {
      return (
        <div className="stack-sm">
          <fieldset className="field-fieldset" disabled={disabled}>
            <legend>
              {field.name}
              {field.required ? ' *' : ''}
            </legend>
            {field.helpText ? <p className="field-hint">{field.helpText}</p> : null}
            {options.map((opt) => (
              <label key={opt.value} className="check-row">
                <input
                  type="radio"
                  name={`${inputId}-${activeLocale}`}
                  value={opt.value}
                  checked={strVal === opt.value}
                  onChange={() => onChange(opt.value)}
                />
                <span>{opt.label}</span>
              </label>
            ))}
            {!field.required && strVal ? (
              <div>
                <button
                  type="button"
                  className="btn btn-ghost btn-sm"
                  onClick={() => onChange(null)}
                >
                  Clear selection
                </button>
              </div>
            ) : null}
          </fieldset>
          {error ? <p className="field-error">{error}</p> : null}
          {otherLocaleNotice}
        </div>
      );
    }

    return (
      <div className="stack-sm">
        <FieldWrapper
          id={inputId}
          label={field.name}
          required={field.required && (!field.localized || activeLocale === defaultLocale)}
          hint={field.helpText}
          error={error}
          badge={badge}
          resetKey={syncSeq}
        >
          {(controlProps) => (
            <select
              {...controlProps}
              className="field-control"
              value={strVal}
              disabled={disabled}
              onChange={(e) => {
                controlProps.onChange(e);
                onChange(e.target.value || null);
              }}
            >
              <option value="">Select an option…</option>
              {options.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          )}
        </FieldWrapper>
        {otherLocaleNotice}
      </div>
    );
  }

  // 10. Slug
  if (field.type === 'slug') {
    const strVal = typeof value === 'string' ? value : '';
    const sourceFieldId = validations.sourceField;
    const sourceFieldDef = sourceFieldId
      ? allFieldDefs.find((f) => f.id === sourceFieldId)
      : undefined;

    const generateFromSource = () => {
      if (!sourceFieldDef) return;
      const srcVal = readFieldValue(allFields, sourceFieldDef, defaultLocale);
      if (typeof srcVal === 'string' && srcVal.trim()) {
        onChange(slugifyEntrySlug(srcVal));
      }
    };

    return (
      <FieldWrapper
        id={inputId}
        label={field.name}
        required={field.required}
        hint={
          field.helpText ||
          'Lowercase URL-safe slug using letters, numbers, and hyphens (e.g. winter-larder-appeal).'
        }
        error={error}
        resetKey={syncSeq}
      >
        {(controlProps) => (
          <div className="password-field">
            <input
              {...controlProps}
              type="text"
              className="field-control mono"
              value={strVal}
              disabled={disabled}
              pattern="^[a-z0-9]+(?:-[a-z0-9]+)*$"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              onChange={(e) => {
                controlProps.onChange(e);
                onSlugManualEdit?.();
                onChange(e.target.value);
              }}
            />
            {sourceFieldDef && !disabled ? (
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={generateFromSource}
              >
                Generate from {sourceFieldDef.name}
              </button>
            ) : null}
          </div>
        )}
      </FieldWrapper>
    );
  }

  // 11. URL / Email
  if (field.type === 'url_email') {
    const strVal = typeof value === 'string' ? value : '';
    const kind = validations.kind ?? 'either';
    const inputType = kind === 'email' ? 'email' : kind === 'url' ? 'url' : 'text';

    return (
      <div className="stack-sm">
        <FieldWrapper
          id={inputId}
          label={field.name}
          required={field.required && (!field.localized || activeLocale === defaultLocale)}
          hint={field.helpText}
          error={error}
          badge={badge}
          resetKey={syncSeq}
        >
          {(controlProps) => (
            <input
              {...controlProps}
              type={inputType}
              className="field-control"
              value={strVal}
              disabled={disabled}
              placeholder={
                validations.placeholder ||
                (kind === 'email' ? 'hello@charity.org.uk' : 'https://charity.org.uk')
              }
              autoCorrect="off"
              autoCapitalize="none"
              spellCheck={false}
              onChange={(e) => {
                controlProps.onChange(e);
                onChange(e.target.value);
              }}
            />
          )}
        </FieldWrapper>
        {otherLocaleNotice}
      </div>
    );
  }

  // 12. JSON
  return (
    <div className="stack-sm">
      <FieldWrapper
        id={inputId}
        label={field.name}
        required={field.required && (!field.localized || activeLocale === defaultLocale)}
        hint={
          field.helpText ||
          (validations.schemaHint
            ? `Expected JSON shape: ${validations.schemaHint}`
            : 'Enter valid JSON object, array, or value.')
        }
        error={error || jsonParseError}
        badge={badge}
        resetKey={syncSeq}
      >
        {(controlProps) => (
          <div className="stack-sm">
            <textarea
              {...controlProps}
              className="field-control mono"
              rows={5}
              value={jsonText}
              disabled={disabled}
              spellCheck={false}
              onChange={(e) => {
                controlProps.onChange(e);
                const raw = e.target.value;
                setJsonText(raw);
                if (!raw.trim()) {
                  setJsonParseError(null);
                  onChange(null);
                  return;
                }
                try {
                  const parsed = JSON.parse(raw);
                  setJsonParseError(null);
                  onChange(parsed);
                } catch {
                  setJsonParseError('Invalid JSON syntax.');
                }
              }}
            />
            {!disabled ? (
              <div>
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => {
                    if (!jsonText.trim()) return;
                    try {
                      const parsed = JSON.parse(jsonText);
                      setJsonText(JSON.stringify(parsed, null, 2));
                      setJsonParseError(null);
                      onChange(parsed);
                    } catch {
                      setJsonParseError('Cannot format invalid JSON.');
                    }
                  }}
                >
                  Format JSON
                </button>
              </div>
            ) : null}
          </div>
        )}
      </FieldWrapper>
      {otherLocaleNotice}
    </div>
  );
}
