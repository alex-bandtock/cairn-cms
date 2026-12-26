import {
  isAssetLink,
  isEntryLink,
  type FieldDefinition,
  type FieldValidations,
  type RichTextDocument,
  type RichTextNode,
} from '@cairn-cms/shared';

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function readFieldValue(
  fields: Record<string, unknown>,
  field: FieldDefinition,
  activeLocale: string,
): unknown {
  const raw = fields[field.id];
  if (field.localized) {
    if (!isPlainObject(raw)) return undefined;
    return raw[activeLocale];
  }
  return raw;
}

export function writeFieldValue(
  fields: Record<string, unknown>,
  field: FieldDefinition,
  activeLocale: string,
  value: unknown,
): Record<string, unknown> {
  if (field.localized) {
    const existing = isPlainObject(fields[field.id]) ? { ...(fields[field.id] as Record<string, unknown>) } : {};
    existing[activeLocale] = value;
    return {
      ...fields,
      [field.id]: existing,
    };
  }
  return {
    ...fields,
    [field.id]: value,
  };
}

export function hasRichTextContent(doc: unknown): boolean {
  if (!isPlainObject(doc) || doc.type !== 'doc') return false;
  const content = doc.content;
  if (!Array.isArray(content) || content.length === 0) return false;

  const walk = (nodes: unknown[]): boolean => {
    for (const node of nodes) {
      if (!isPlainObject(node)) continue;
      if (node.type === 'text' && typeof node.text === 'string' && node.text.trim().length > 0) {
        return true;
      }
      if (node.type === 'image' || node.type === 'horizontalRule') {
        return true;
      }
      if (Array.isArray(node.content) && walk(node.content)) {
        return true;
      }
    }
    return false;
  };
  return walk(content);
}

export function isEmptyFieldValue(field: FieldDefinition, value: unknown): boolean {
  if (value === undefined || value === null) return true;
  if (typeof value === 'string') return value.trim().length === 0;
  if (Array.isArray(value)) return value.length === 0;
  if (field.type === 'rich_text') {
    return !hasRichTextContent(value);
  }
  return false;
}

export function getFallbackPreviewHint(
  fields: Record<string, unknown>,
  field: FieldDefinition,
  activeLocale: string,
  defaultLocale: string,
): string | null {
  if (!field.localized || activeLocale === defaultLocale) return null;
  const currentVal = readFieldValue(fields, field, activeLocale);
  if (!isEmptyFieldValue(field, currentVal)) return null;

  const fallbackVal = readFieldValue(fields, field, defaultLocale);
  if (isEmptyFieldValue(field, fallbackVal)) return null;

  if (typeof fallbackVal === 'string') {
    const trimmed = fallbackVal.trim();
    const preview = trimmed.length > 90 ? `${trimmed.slice(0, 87)}…` : trimmed;
    return `Falls back to ${defaultLocale}: "${preview}"`;
  }
  if (field.type === 'rich_text') {
    return `Falls back to ${defaultLocale} rich text content until translated.`;
  }
  return `Falls back to ${defaultLocale} value until translated.`;
}

export function isoToDatetimeLocal(iso: string | null | undefined): string {
  if (!iso) return '';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  const yyyy = d.getFullYear();
  const mm = pad(d.getMonth() + 1);
  const dd = pad(d.getDate());
  const hh = pad(d.getHours());
  const min = pad(d.getMinutes());
  return `${yyyy}-${mm}-${dd}T${hh}:${min}`;
}

export function datetimeLocalToIso(localValue: string): string | null {
  const trimmed = localValue.trim();
  if (!trimmed) return null;
  const d = new Date(trimmed);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
}

export function buildInitialEntryFields(
  fieldDefs: readonly FieldDefinition[],
  defaultLocale: string,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of fieldDefs) {
    if (field.defaultValue !== undefined) {
      out[field.id] = field.localized ? { [defaultLocale]: field.defaultValue } : field.defaultValue;
    } else if (field.type === 'boolean') {
      out[field.id] = field.localized ? { [defaultLocale]: false } : false;
    }
  }
  return out;
}

/**
 * Serializes editor form state into a clean payload for POST (create) or PATCH (update).
 * - Optional cleared non-localized fields -> omitted on POST, `null` on PATCH.
 * - Optional cleared localized locale keys -> omitted on POST, `{ [locale]: null }` on PATCH.
 * - Never sends empty string `""` for optional url_email, datetime, slug, select, number, json, media, reference.
 */
export function buildEntryPayload(
  fieldDefs: readonly FieldDefinition[],
  formFields: Record<string, unknown>,
  locales: readonly string[],
  mode: 'create' | 'update',
  originalFields?: Record<string, unknown>,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};

  for (const field of fieldDefs) {
    if (field.localized) {
      const currentMap = isPlainObject(formFields[field.id])
        ? (formFields[field.id] as Record<string, unknown>)
        : {};
      const origMap =
        originalFields && isPlainObject(originalFields[field.id])
          ? (originalFields[field.id] as Record<string, unknown>)
          : {};

      const localeKeys = new Set<string>([
        ...locales,
        ...Object.keys(currentMap),
        ...Object.keys(origMap),
      ]);

      const nextMap: Record<string, unknown> = {};
      for (const locale of localeKeys) {
        if (!locales.includes(locale)) continue;
        const val = currentMap[locale];
        const empty = isEmptyFieldValue(field, val);
        if (empty) {
          if (mode === 'update' && Object.prototype.hasOwnProperty.call(origMap, locale)) {
            nextMap[locale] = null;
          }
        } else {
          nextMap[locale] = normalizeNonEmptyValue(field, val);
        }
      }

      if (Object.keys(nextMap).length > 0) {
        out[field.id] = nextMap;
      }
    } else {
      const val = formFields[field.id];
      const empty = isEmptyFieldValue(field, val);
      if (empty) {
        if (
          mode === 'update' &&
          originalFields &&
          Object.prototype.hasOwnProperty.call(originalFields, field.id)
        ) {
          out[field.id] = null;
        }
      } else {
        out[field.id] = normalizeNonEmptyValue(field, val);
      }
    }
  }

  return out;
}

function normalizeNonEmptyValue(field: FieldDefinition, value: unknown): unknown {
  if (field.type === 'number') {
    if (typeof value === 'number') return value;
    const num = Number(value);
    return Number.isFinite(num) ? num : null;
  }
  if (field.type === 'boolean') {
    return Boolean(value);
  }
  if (field.type === 'short_text' || field.type === 'url_email' || field.type === 'slug') {
    return typeof value === 'string' ? value.trim() : value;
  }
  if (field.type === 'datetime') {
    if (typeof value !== 'string') return value;
    return value.trim();
  }
  if (field.type === 'rich_text') {
    return value as RichTextDocument;
  }
  return value;
}

const MEDIA_URL_UUID_RE = /\/api\/media\/[^/]+\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

function walkRichTextAssetIds(nodes: readonly RichTextNode[] | undefined, ids: Set<string>): void {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (node.type === 'image' && node.attrs) {
      const assetId = node.attrs.assetId;
      if (typeof assetId === 'string' && assetId.length > 0) {
        ids.add(assetId);
      } else if (typeof node.attrs.src === 'string') {
        const match = MEDIA_URL_UUID_RE.exec(node.attrs.src);
        if (match?.[1]) ids.add(match[1]);
      }
    }
    if (Array.isArray(node.content)) {
      walkRichTextAssetIds(node.content, ids);
    }
  }
}

export function extractLinkedIds(
  fieldDefs: readonly FieldDefinition[],
  fields: Record<string, unknown>,
): { assetIds: string[]; entryIds: string[] } {
  const assetIds = new Set<string>();
  const entryIds = new Set<string>();

  const collectValue = (field: FieldDefinition, value: unknown) => {
    if (value === undefined || value === null) return;
    if (field.type === 'media') {
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (isAssetLink(item)) assetIds.add(item.id);
      }
    } else if (field.type === 'reference') {
      const items = Array.isArray(value) ? value : [value];
      for (const item of items) {
        if (isEntryLink(item)) entryIds.add(item.id);
      }
    } else if (field.type === 'rich_text' && isPlainObject(value) && value.type === 'doc') {
      walkRichTextAssetIds(value.content as RichTextNode[] | undefined, assetIds);
    }
  };

  for (const field of fieldDefs) {
    const raw = fields[field.id];
    if (raw === undefined || raw === null) continue;
    if (field.localized && isPlainObject(raw)) {
      for (const v of Object.values(raw)) {
        collectValue(field, v);
      }
    } else {
      collectValue(field, raw);
    }
  }

  return {
    assetIds: Array.from(assetIds),
    entryIds: Array.from(entryIds),
  };
}

export function getFieldErrorForLocale(
  fieldErrors: Record<string, string[]>,
  field: FieldDefinition,
  activeLocale: string,
): { message: string | null; otherLocaleErrors: Array<{ locale: string; message: string }> } {
  const direct = fieldErrors[field.id]?.[0] ?? null;
  if (!field.localized) {
    return { message: direct, otherLocaleErrors: [] };
  }

  const localeKey = `${field.id}.${activeLocale}`;
  const localizedMsg = fieldErrors[localeKey]?.[0] ?? direct;

  const otherLocaleErrors: Array<{ locale: string; message: string }> = [];
  const prefix = `${field.id}.`;
  for (const [k, msgs] of Object.entries(fieldErrors)) {
    if (k.startsWith(prefix) && k !== localeKey && msgs[0]) {
      otherLocaleErrors.push({
        locale: k.slice(prefix.length),
        message: msgs[0],
      });
    }
  }

  return { message: localizedMsg, otherLocaleErrors };
}

/**
 * Strips empty/undefined keys so `fieldValidationsSchema` (.strict()) always accepts the object.
 */
export function cleanFieldValidations(
  validations: FieldValidations | undefined,
): FieldValidations | undefined {
  if (!validations) return undefined;
  const cleaned: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(validations)) {
    if (val === undefined || val === null || val === '') continue;
    if (Array.isArray(val) && val.length === 0) continue;
    if (typeof val === 'number' && Number.isNaN(val)) continue;
    cleaned[key] = val;
  }
  return Object.keys(cleaned).length > 0 ? (cleaned as FieldValidations) : undefined;
}
