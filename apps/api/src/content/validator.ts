import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import {
  ENTRY_SLUG_REGEX,
  assetLinkSchema,
  entryLinkSchema,
  localeCodeSchema,
  richTextDocumentSchema,
  slugifyEntrySlug,
  validateSafeRegexPattern,
  type AssetLink,
  type EntryLink,
  type FieldDefinition,
  type RichTextDocument,
  type RichTextNode,
} from '@cairn-cms/shared';
import {
  assets,
  contentTypes,
  entries,
  type AssetRow,
  type SpaceRow,
} from '../db/schema.js';
import { AppError, conflict } from '../errors.js';
import { hasRichTextContent } from './search-text.js';
import {
  isPlainObject,
  type ContentTypeRow,
  type DbOrTx,
  type WcagViolation,
} from './types.js';

const MAX_SHORT_TEXT_DEFAULT = 2_000;
const MAX_LONG_TEXT_DEFAULT = 200_000;
const MAX_PATTERN_TEST_LENGTH = 2_000;
const MAX_RICH_TEXT_DEPTH = 30;
const MAX_RICH_TEXT_BYTES = 512_000;
const MAX_URL_EMAIL_DEFAULT = 2_048;
const MAX_JSON_BYTES_DEFAULT = 262_144;

const hasOwn = Object.prototype.hasOwnProperty;

const DATE_ONLY_REGEX = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_DATETIME_REGEX =
  /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;
const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const MAX_RICH_TEXT_JSON_DEPTH = MAX_RICH_TEXT_DEPTH * 2 + 16;

function isSafeRichTextUri(raw: string, allowContactSchemes: boolean): boolean {
  const normalized = raw.replace(/[\u0000-\u001f\u007f\s]+/g, '');
  if (normalized.length === 0) return true;
  if (/^[/\\]{2}/.test(normalized) || normalized.startsWith('\\')) {
    return false;
  }
  if (
    normalized.startsWith('/') ||
    normalized.startsWith('#') ||
    normalized.startsWith('?')
  ) {
    return true;
  }
  const schemeEnd = normalized.search(/[:/?#]/);
  if (schemeEnd === -1 || normalized[schemeEnd] !== ':') {
    return true;
  }
  const scheme = normalized.slice(0, schemeEnd).toLowerCase();
  if (scheme === 'https' || scheme === 'http') return true;
  if (allowContactSchemes && (scheme === 'mailto' || scheme === 'tel')) {
    return true;
  }
  return false;
}

function containsNulByte(root: unknown): boolean {
  if (typeof root === 'string') return root.includes('\u0000');
  if (root === null || root === undefined || typeof root !== 'object') {
    return false;
  }
  const stack: unknown[] = [root];
  while (stack.length > 0) {
    const current = stack.pop();
    if (typeof current === 'string') {
      if (current.includes('\u0000')) return true;
    } else if (Array.isArray(current)) {
      for (let i = 0; i < current.length; i += 1) {
        stack.push(current[i]);
      }
    } else if (current !== null && typeof current === 'object') {
      for (const [k, v] of Object.entries(current as Record<string, unknown>)) {
        if (k.includes('\u0000')) return true;
        stack.push(v);
      }
    }
  }
  return false;
}

function checkJsonTreeDepth(root: unknown, maxDepth: number): boolean {
  if (root === null || root === undefined || typeof root !== 'object') {
    return true;
  }
  const stack: Array<{ value: unknown; depth: number }> = [
    { value: root, depth: 0 },
  ];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > maxDepth) return false;
    const val = current.value;
    if (Array.isArray(val)) {
      for (let i = 0; i < val.length; i += 1) {
        const item = val[i];
        if (item !== null && typeof item === 'object') {
          stack.push({ value: item, depth: current.depth + 1 });
        }
      }
    } else if (val !== null && typeof val === 'object') {
      for (const child of Object.values(val as Record<string, unknown>)) {
        if (child !== null && typeof child === 'object') {
          stack.push({ value: child, depth: current.depth + 1 });
        }
      }
    }
  }
  return true;
}

function checkRichTextNodeDepth(root: unknown, maxDepth: number): boolean {
  if (!isPlainObject(root)) return true;
  const stack: Array<{ node: Record<string, unknown>; depth: number }> = [
    { node: root, depth: 0 },
  ];
  while (stack.length > 0) {
    const current = stack.pop()!;
    if (current.depth > maxDepth) return false;
    const content = current.node.content;
    if (Array.isArray(content)) {
      for (let i = 0; i < content.length; i += 1) {
        const child = content[i];
        if (isPlainObject(child)) {
          stack.push({ node: child, depth: current.depth + 1 });
        }
      }
    }
  }
  return true;
}

function addFieldError(
  errors: Record<string, string[]>,
  key: string,
  message: string,
): void {
  const list = hasOwn.call(errors, key) ? errors[key]! : [];
  list.push(message);
  errors[key] = list;
}

function isValidCalendarDate(dateStr: string): boolean {
  const m = DATE_ONLY_REGEX.exec(dateStr);
  if (!m) return false;
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  if (month < 1 || month > 12 || day < 1 || day > 31) return false;
  const dt = new Date(Date.UTC(year, month - 1, day));
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function isValidHttpUrl(val: string): boolean {
  try {
    const parsed = new URL(val);
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

function isValidEmail(val: string): boolean {
  if (val.length > 320) return false;
  return SIMPLE_EMAIL_REGEX.test(val);
}

function mimeMatchesAllowed(mime: string, allowed: readonly string[]): boolean {
  const normalized = mime.toLowerCase();
  for (const pattern of allowed) {
    const p = pattern.toLowerCase();
    if (p === '*/*' || p === normalized) return true;
    if (p.endsWith('/*')) {
      const prefix = p.slice(0, -1);
      if (normalized.startsWith(prefix)) return true;
    }
  }
  return false;
}

function validateRichTextTree(
  doc: RichTextDocument,
  allowedNodes: readonly string[] | undefined,
): string | null {
  const allowedSet = allowedNodes
    ? new Set<string>(['doc', 'text', ...allowedNodes])
    : null;

  const walk = (node: RichTextNode | RichTextDocument, depth: number): string | null => {
    if (depth > MAX_RICH_TEXT_DEPTH) {
      return `Rich text nesting exceeds maximum depth of ${MAX_RICH_TEXT_DEPTH}`;
    }
    if (allowedSet && !allowedSet.has(node.type)) {
      return `Rich text node type "${node.type}" is not allowed for this field`;
    }
    if ('marks' in node && Array.isArray(node.marks)) {
      for (const mark of node.marks) {
        if (mark.type === 'link' && mark.attrs && typeof mark.attrs.href === 'string') {
          if (!isSafeRichTextUri(mark.attrs.href, true)) {
            return 'Rich text link contains a disallowed URI scheme';
          }
        }
      }
    }
    if ('attrs' in node && node.attrs && typeof node.attrs.src === 'string') {
      if (!isSafeRichTextUri(node.attrs.src, false)) {
        return 'Rich text media source contains a disallowed URI scheme';
      }
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        const err = walk(child, depth + 1);
        if (err) return err;
      }
    }
    return null;
  };

  return walk(doc, 0);
}

function isEmptyForRequired(field: FieldDefinition, value: unknown): boolean {
  if (value === null || value === undefined) return true;

  switch (field.type) {
    case 'short_text':
    case 'long_text':
    case 'datetime':
    case 'slug':
    case 'url_email':
      return typeof value !== 'string' || value.trim().length === 0;
    case 'rich_text':
      if (!isPlainObject(value) || value.type !== 'doc') return true;
      return !hasRichTextContent(value as unknown as RichTextDocument);
    case 'number':
      return typeof value !== 'number' || !Number.isFinite(value);
    case 'boolean':
      return typeof value !== 'boolean';
    case 'media':
    case 'reference':
      if (field.validations?.multiple) {
        return !Array.isArray(value) || value.length === 0;
      }
      return false;
    case 'select':
      if (field.validations?.multiple) {
        return !Array.isArray(value) || value.length === 0;
      }
      return typeof value !== 'string' || value.trim().length === 0;
    case 'json':
      return false;
    default:
      return true;
  }
}

interface PendingAssetCheck {
  errorKey: string;
  field: FieldDefinition;
  assetId: string;
}

interface PendingEntryCheck {
  errorKey: string;
  field: FieldDefinition;
  entryId: string;
}

function validateSingleFieldValue(
  field: FieldDefinition,
  value: unknown,
  errorKey: string,
  errors: Record<string, string[]>,
  assetChecks: PendingAssetCheck[],
  entryChecks: PendingEntryCheck[],
): void {
  if (value === null || value === undefined) return;
  if (containsNulByte(value)) {
    addFieldError(errors, errorKey, 'Value must not contain NUL bytes');
    return;
  }
  const v = field.validations;

  switch (field.type) {
    case 'short_text':
    case 'long_text': {
      if (typeof value !== 'string') {
        addFieldError(errors, errorKey, 'Must be a string');
        return;
      }
      const maxCap =
        v?.maxLength ??
        (field.type === 'short_text'
          ? MAX_SHORT_TEXT_DEFAULT
          : MAX_LONG_TEXT_DEFAULT);
      if (v?.minLength !== undefined && value.length < v.minLength) {
        addFieldError(
          errors,
          errorKey,
          `Must be at least ${v.minLength} characters`,
        );
      }
      if (value.length > maxCap) {
        addFieldError(
          errors,
          errorKey,
          `Must be at most ${maxCap} characters`,
        );
      }
      if (v?.pattern !== undefined && value.length > 0) {
        if (value.length > MAX_PATTERN_TEST_LENGTH) {
          addFieldError(
            errors,
            errorKey,
            `Value exceeds maximum length of ${MAX_PATTERN_TEST_LENGTH} characters for pattern validation`,
          );
        } else {
          const patternCheck = validateSafeRegexPattern(v.pattern);
          if (!patternCheck.safe) {
            addFieldError(errors, errorKey, patternCheck.reason);
          } else {
            const regex = new RegExp(v.pattern);
            if (!regex.test(value)) {
              addFieldError(
                errors,
                errorKey,
                `Value does not match required pattern ${v.pattern}`,
              );
            }
          }
        }
      }
      return;
    }

    case 'rich_text': {
      if (
        !checkRichTextNodeDepth(value, MAX_RICH_TEXT_DEPTH) ||
        !checkJsonTreeDepth(value, MAX_RICH_TEXT_JSON_DEPTH)
      ) {
        addFieldError(
          errors,
          errorKey,
          `Rich text nesting exceeds maximum depth of ${MAX_RICH_TEXT_DEPTH}`,
        );
        return;
      }
      const parsed = richTextDocumentSchema.safeParse(value);
      if (!parsed.success) {
        addFieldError(
          errors,
          errorKey,
          'Must be a valid TipTap JSON document ({ type: "doc", content: [...] })',
        );
        return;
      }
      const serializedBytes = Buffer.byteLength(
        JSON.stringify(parsed.data),
        'utf8',
      );
      if (serializedBytes > MAX_RICH_TEXT_BYTES) {
        addFieldError(
          errors,
          errorKey,
          `Rich text document exceeds maximum size of ${MAX_RICH_TEXT_BYTES} bytes`,
        );
        return;
      }
      const treeErr = validateRichTextTree(parsed.data, v?.allowedNodes);
      if (treeErr) {
        addFieldError(errors, errorKey, treeErr);
      }
      return;
    }

    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        addFieldError(errors, errorKey, 'Must be a finite number');
        return;
      }
      if (v?.integerOnly && !Number.isInteger(value)) {
        addFieldError(errors, errorKey, 'Must be an integer');
      }
      if (v?.min !== undefined && value < v.min) {
        addFieldError(errors, errorKey, `Must be at least ${v.min}`);
      }
      if (v?.max !== undefined && value > v.max) {
        addFieldError(errors, errorKey, `Must be at most ${v.max}`);
      }
      return;
    }

    case 'boolean': {
      if (typeof value !== 'boolean') {
        addFieldError(errors, errorKey, 'Must be a boolean');
      }
      return;
    }

    case 'datetime': {
      if (typeof value !== 'string') {
        addFieldError(errors, errorKey, 'Must be an ISO-8601 date/datetime string');
        return;
      }
      if (v?.dateOnly) {
        if (!isValidCalendarDate(value)) {
          addFieldError(
            errors,
            errorKey,
            'Must be a valid calendar date in YYYY-MM-DD format',
          );
          return;
        }
      } else {
        if (!ISO_DATETIME_REGEX.test(value)) {
          addFieldError(
            errors,
            errorKey,
            'Must be a valid ISO-8601 date or datetime string',
          );
          return;
        }
        const datePart = value.slice(0, 10);
        if (!isValidCalendarDate(datePart) || Number.isNaN(Date.parse(value))) {
          addFieldError(errors, errorKey, 'Must be a valid ISO-8601 datetime');
          return;
        }
      }

      const ts = Date.parse(value);
      if (v?.minDate !== undefined) {
        const minTs = Date.parse(v.minDate);
        if (!Number.isNaN(minTs) && ts < minTs) {
          addFieldError(errors, errorKey, `Must be on or after ${v.minDate}`);
        }
      }
      if (v?.maxDate !== undefined) {
        const maxTs = Date.parse(v.maxDate);
        if (!Number.isNaN(maxTs) && ts > maxTs) {
          addFieldError(errors, errorKey, `Must be on or before ${v.maxDate}`);
        }
      }
      return;
    }

    case 'media': {
      if (v?.multiple) {
        if (!Array.isArray(value)) {
          addFieldError(errors, errorKey, 'Must be an array of asset links');
          return;
        }
        if (v.maxItems !== undefined && value.length > v.maxItems) {
          addFieldError(
            errors,
            errorKey,
            `Must contain at most ${v.maxItems} items`,
          );
        }
        value.forEach((item, idx) => {
          const parsed = assetLinkSchema.safeParse(item);
          if (!parsed.success) {
            addFieldError(
              errors,
              `${errorKey}[${idx}]`,
              'Must be a valid asset link ({ "_type": "asset", "id": "<uuid>" })',
            );
            return;
          }
          assetChecks.push({
            errorKey: `${errorKey}[${idx}]`,
            field,
            assetId: parsed.data.id,
          });
        });
      } else {
        const parsed = assetLinkSchema.safeParse(value);
        if (!parsed.success) {
          addFieldError(
            errors,
            errorKey,
            'Must be a valid asset link ({ "_type": "asset", "id": "<uuid>" })',
          );
          return;
        }
        assetChecks.push({ errorKey, field, assetId: parsed.data.id });
      }
      return;
    }

    case 'reference': {
      if (v?.multiple) {
        if (!Array.isArray(value)) {
          addFieldError(errors, errorKey, 'Must be an array of entry links');
          return;
        }
        if (v.maxItems !== undefined && value.length > v.maxItems) {
          addFieldError(
            errors,
            errorKey,
            `Must contain at most ${v.maxItems} items`,
          );
        }
        value.forEach((item, idx) => {
          const parsed = entryLinkSchema.safeParse(item);
          if (!parsed.success) {
            addFieldError(
              errors,
              `${errorKey}[${idx}]`,
              'Must be a valid entry link ({ "_type": "entry", "id": "<uuid>" })',
            );
            return;
          }
          entryChecks.push({
            errorKey: `${errorKey}[${idx}]`,
            field,
            entryId: parsed.data.id,
          });
        });
      } else {
        const parsed = entryLinkSchema.safeParse(value);
        if (!parsed.success) {
          addFieldError(
            errors,
            errorKey,
            'Must be a valid entry link ({ "_type": "entry", "id": "<uuid>" })',
          );
          return;
        }
        entryChecks.push({ errorKey, field, entryId: parsed.data.id });
      }
      return;
    }

    case 'select': {
      const allowedValues = new Set((v?.options ?? []).map((o) => o.value));
      if (v?.multiple) {
        if (!Array.isArray(value)) {
          addFieldError(errors, errorKey, 'Must be an array of selected option values');
          return;
        }
        if (v.maxItems !== undefined && value.length > v.maxItems) {
          addFieldError(
            errors,
            errorKey,
            `Must select at most ${v.maxItems} options`,
          );
        }
        for (const item of value) {
          if (typeof item !== 'string' || !allowedValues.has(item)) {
            addFieldError(
              errors,
              errorKey,
              `Invalid option value "${String(item)}"`,
            );
          }
        }
      } else {
        if (typeof value !== 'string' || !allowedValues.has(value)) {
          addFieldError(
            errors,
            errorKey,
            `Invalid option value "${String(value)}"`,
          );
        }
      }
      return;
    }

    case 'slug': {
      if (typeof value !== 'string') {
        addFieldError(errors, errorKey, 'Must be a string slug');
        return;
      }
      const maxLen = Math.min(120, v?.maxLength ?? 120);
      if (value.length < (v?.minLength ?? 1) || value.length > maxLen) {
        addFieldError(
          errors,
          errorKey,
          `Slug length must be between ${v?.minLength ?? 1} and ${maxLen}`,
        );
        return;
      }
      if (!ENTRY_SLUG_REGEX.test(value)) {
        addFieldError(
          errors,
          errorKey,
          'Slug must be lowercase letters, numbers, and single hyphens',
        );
      }
      if (v?.pattern !== undefined) {
        const patternCheck = validateSafeRegexPattern(v.pattern);
        if (!patternCheck.safe) {
          addFieldError(errors, errorKey, patternCheck.reason);
        } else {
          const regex = new RegExp(v.pattern);
          if (!regex.test(value)) {
            addFieldError(
              errors,
              errorKey,
              `Slug does not match required pattern ${v.pattern}`,
            );
          }
        }
      }
      return;
    }

    case 'url_email': {
      if (typeof value !== 'string') {
        addFieldError(errors, errorKey, 'Must be a URL or email string');
        return;
      }
      const maxLen = v?.maxLength ?? MAX_URL_EMAIL_DEFAULT;
      if (value.length > maxLen) {
        addFieldError(errors, errorKey, `Must be at most ${maxLen} characters`);
        return;
      }
      const kind = v?.kind ?? 'either';
      const validUrl = isValidHttpUrl(value);
      const validEmail = isValidEmail(value);
      if (kind === 'url' && !validUrl) {
        addFieldError(
          errors,
          errorKey,
          'Must be a valid http:// or https:// URL',
        );
      } else if (kind === 'email' && !validEmail) {
        addFieldError(errors, errorKey, 'Must be a valid email address');
      } else if (kind === 'either' && !validUrl && !validEmail) {
        addFieldError(
          errors,
          errorKey,
          'Must be a valid http(s) URL or email address',
        );
      }
      return;
    }

    case 'json': {
      try {
        const serialized = JSON.stringify(value);
        if (serialized === undefined) {
          addFieldError(errors, errorKey, 'Must be valid JSON');
          return;
        }
        const maxBytes = v?.maxBytes ?? MAX_JSON_BYTES_DEFAULT;
        if (Buffer.byteLength(serialized, 'utf8') > maxBytes) {
          addFieldError(
            errors,
            errorKey,
            `JSON payload exceeds maximum size of ${maxBytes} bytes`,
          );
        }
      } catch {
        addFieldError(errors, errorKey, 'Must be JSON-serializable');
      }
      return;
    }
  }
}

export interface ValidateEntryFieldsOptions {
  mode: 'create' | 'update' | 'publish';
  currentEntryId?: string;
  pruneUnknownFields?: boolean;
}

export interface ValidatedEntryResult {
  fields: Record<string, unknown>;
  slug: string | null;
}

export function applyFieldDefaults(
  contentType: Pick<ContentTypeRow, 'fields'>,
  rawFields: Record<string, unknown>,
  defaultLocale: string,
): Record<string, unknown> {
  const result: Record<string, unknown> = { ...rawFields };

  for (const field of contentType.fields ?? []) {
    const existing = hasOwn.call(result, field.id) ? result[field.id] : undefined;
    if (existing === undefined && field.defaultValue !== undefined) {
      result[field.id] = field.localized
        ? { [defaultLocale]: field.defaultValue }
        : field.defaultValue;
    }
  }

  return result;
}

export function mergeEntryFields(
  contentType: Pick<ContentTypeRow, 'fields'>,
  existingFields: Record<string, unknown>,
  incomingFields: Record<string, unknown>,
): Record<string, unknown> {
  const fieldById = new Map<string, FieldDefinition>(
    (contentType.fields ?? []).map((f) => [f.id, f]),
  );
  // Prune orphaned keys in stored existingFields that no longer exist on the content type,
  // while preserving any unknown keys from incomingFields so validator rejects bad request keys.
  const merged: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(existingFields)) {
    if (fieldById.has(key)) {
      merged[key] = val;
    }
  }

  for (const [key, val] of Object.entries(incomingFields)) {
    const def = fieldById.get(key);
    if (val === null) {
      delete merged[key];
      continue;
    }
    const existingVal = hasOwn.call(existingFields, key)
      ? existingFields[key]
      : undefined;
    if (def?.localized && isPlainObject(val)) {
      const prevMap = isPlainObject(existingVal)
        ? { ...(existingVal as Record<string, unknown>) }
        : {};
      for (const [loc, locVal] of Object.entries(val)) {
        if (locVal === null) {
          delete prevMap[loc];
        } else {
          prevMap[loc] = locVal;
        }
      }
      merged[key] = prevMap;
    } else {
      merged[key] = val;
    }
  }

  return merged;
}

export async function validateEntryFields(
  tx: DbOrTx,
  space: SpaceRow,
  contentType: ContentTypeRow,
  rawFields: Record<string, unknown>,
  options: ValidateEntryFieldsOptions,
): Promise<ValidatedEntryResult> {
  if (!isPlainObject(rawFields)) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Entry fields must be a JSON object');
  }

  const fieldDefs = contentType.fields ?? [];
  const fieldById = new Map<string, FieldDefinition>(
    fieldDefs.map((f) => [f.id, f]),
  );
  const allowedLocales = new Set<string>([
    space.defaultLocale,
    ...(space.locales ?? []),
  ]);

  const errors: Record<string, string[]> = Object.create(null);
  const assetChecks: PendingAssetCheck[] = [];
  const entryChecks: PendingEntryCheck[] = [];

  // Normalize working copy
  let working: Record<string, unknown> =
    options.mode === 'create'
      ? applyFieldDefaults(contentType, rawFields, space.defaultLocale)
      : { ...rawFields };

  // Strip null top-level keys (optional cleared values)
  for (const [k, val] of Object.entries(working)) {
    if (val === null) {
      delete working[k];
    }
  }

  // Auto-derive slug from sourceField on create when omitted/blank
  const slugField = fieldDefs.find((f) => f.type === 'slug');
  const existingSlugVal =
    slugField && hasOwn.call(working, slugField.id)
      ? working[slugField.id]
      : undefined;
  if (
    slugField &&
    options.mode === 'create' &&
    (existingSlugVal === undefined ||
      (typeof existingSlugVal === 'string' && existingSlugVal.trim() === ''))
  ) {
    const sourceId = slugField.validations?.sourceField;
    if (sourceId) {
      const sourceDef = fieldById.get(sourceId);
      const rawSource = hasOwn.call(working, sourceId)
        ? working[sourceId]
        : undefined;
      let sourceText: string | undefined;
      if (sourceDef?.localized && isPlainObject(rawSource)) {
        const locVal = hasOwn.call(rawSource, space.defaultLocale)
          ? rawSource[space.defaultLocale]
          : undefined;
        if (typeof locVal === 'string') sourceText = locVal;
      } else if (typeof rawSource === 'string') {
        sourceText = rawSource;
      }
      if (sourceText && sourceText.trim().length > 0) {
        const derived = slugifyEntrySlug(sourceText);
        if (derived.length > 0) {
          working[slugField.id] = derived;
        }
      }
    }
  }

  // Reject unknown keys not in contentType.fields (or prune orphaned keys on stored publish/rollback)
  for (const key of Object.keys(working)) {
    if (!fieldById.has(key)) {
      if (options.pruneUnknownFields) {
        delete working[key];
      } else {
        addFieldError(
          errors,
          key,
          `Unknown field "${key}" for content type "${contentType.apiId}"`,
        );
      }
    }
  }

  // Validate each defined field
  for (const field of fieldDefs) {
    const rawVal = hasOwn.call(working, field.id) ? working[field.id] : undefined;

    if (field.localized) {
      if (rawVal === undefined) {
        if (field.required) {
          addFieldError(
            errors,
            `${field.id}.${space.defaultLocale}`,
            `Field "${field.name}" is required for default locale "${space.defaultLocale}"`,
          );
        }
        continue;
      }

      if (!isPlainObject(rawVal)) {
        addFieldError(
          errors,
          field.id,
          `Localized field "${field.name}" must be an object mapping locale codes to values`,
        );
        continue;
      }

      const cleanedMap: Record<string, unknown> = {};
      for (const [loc, locVal] of Object.entries(rawVal)) {
        if (!localeCodeSchema.safeParse(loc).success || !allowedLocales.has(loc)) {
          addFieldError(
            errors,
            `${field.id}.${loc}`,
            `Locale "${loc}" is not enabled on this space`,
          );
          continue;
        }
        if (locVal === null || locVal === undefined) continue;
        cleanedMap[loc] = locVal;
        validateSingleFieldValue(
          field,
          locVal,
          `${field.id}.${loc}`,
          errors,
          assetChecks,
          entryChecks,
        );
      }

      working[field.id] = cleanedMap;

      if (field.required) {
        const defaultVal = hasOwn.call(cleanedMap, space.defaultLocale)
          ? cleanedMap[space.defaultLocale]
          : undefined;
        if (isEmptyForRequired(field, defaultVal)) {
          addFieldError(
            errors,
            `${field.id}.${space.defaultLocale}`,
            `Field "${field.name}" is required for default locale "${space.defaultLocale}"`,
          );
        }
      }
    } else {
      if (rawVal === undefined) {
        if (field.required) {
          addFieldError(errors, field.id, `Field "${field.name}" is required`);
        }
        continue;
      }

      if (field.required && isEmptyForRequired(field, rawVal)) {
        addFieldError(errors, field.id, `Field "${field.name}" is required`);
        continue;
      }

      validateSingleFieldValue(
        field,
        rawVal,
        field.id,
        errors,
        assetChecks,
        entryChecks,
      );
    }
  }

  // Batch verify referenced assets (same-space IDOR check + MIME + size)
  if (assetChecks.length > 0) {
    const uniqueAssetIds = Array.from(new Set(assetChecks.map((c) => c.assetId)));
    const foundAssets = await tx
      .select()
      .from(assets)
      .where(
        and(eq(assets.spaceId, space.id), inArray(assets.id, uniqueAssetIds)),
      );
    const assetById = new Map<string, AssetRow>(
      foundAssets.map((a) => [a.id, a]),
    );

    for (const check of assetChecks) {
      const asset = assetById.get(check.assetId);
      if (!asset) {
        addFieldError(
          errors,
          check.errorKey,
          `Referenced asset ${check.assetId} was not found in this space`,
        );
        continue;
      }
      const allowedMimes = check.field.validations?.allowedMimeTypes;
      if (
        allowedMimes &&
        allowedMimes.length > 0 &&
        !mimeMatchesAllowed(asset.mimeType, allowedMimes)
      ) {
        addFieldError(
          errors,
          check.errorKey,
          `Asset MIME type "${asset.mimeType}" is not allowed (expected: ${allowedMimes.join(', ')})`,
        );
      }
      const maxSize = check.field.validations?.maxSizeBytes;
      if (maxSize !== undefined && asset.sizeBytes > maxSize) {
        addFieldError(
          errors,
          check.errorKey,
          `Asset size (${asset.sizeBytes} bytes) exceeds maximum of ${maxSize} bytes`,
        );
      }
    }
  }

  // Batch verify referenced entries (same-space IDOR check + allowedContentTypes)
  if (entryChecks.length > 0) {
    const uniqueEntryIds = Array.from(new Set(entryChecks.map((c) => c.entryId)));
    const foundEntries = await tx
      .select({
        id: entries.id,
        contentTypeApiId: contentTypes.apiId,
      })
      .from(entries)
      .innerJoin(contentTypes, eq(entries.contentTypeId, contentTypes.id))
      .where(
        and(eq(entries.spaceId, space.id), inArray(entries.id, uniqueEntryIds)),
      );
    const entryTypeById = new Map<string, string>(
      foundEntries.map((e) => [e.id, e.contentTypeApiId]),
    );

    for (const check of entryChecks) {
      const targetApiId = entryTypeById.get(check.entryId);
      if (!targetApiId) {
        addFieldError(
          errors,
          check.errorKey,
          `Referenced entry ${check.entryId} was not found in this space`,
        );
        continue;
      }
      const allowedTypes = check.field.validations?.allowedContentTypes;
      if (
        allowedTypes &&
        allowedTypes.length > 0 &&
        !allowedTypes.includes(targetApiId)
      ) {
        addFieldError(
          errors,
          check.errorKey,
          `Referenced entry has content type "${targetApiId}", which is not allowed (expected: ${allowedTypes.join(', ')})`,
        );
      }
    }
  }

  if (Object.keys(errors).length > 0) {
    throw new AppError(422, 'VALIDATION_ERROR', 'Entry validation failed', {
      fieldErrors: Object.fromEntries(Object.entries(errors)),
    });
  }

  // Non-slug unique field check (for non-localized fields with unique: true)
  for (const field of fieldDefs) {
    if (!field.unique || field.localized || field.type === 'slug') continue;
    const val = hasOwn.call(working, field.id) ? working[field.id] : undefined;
    if (val === undefined || val === null) continue;
    const serialized = typeof val === 'string' ? val : JSON.stringify(val);

    const conditions = [
      eq(entries.spaceId, space.id),
      eq(entries.contentTypeId, contentType.id),
      ne(entries.status, 'archived'),
      sql`${entries.fields} ->> ${field.id} = ${serialized}`,
    ];
    if (options.currentEntryId) {
      conditions.push(ne(entries.id, options.currentEntryId));
    }

    const collision = await tx
      .select({ id: entries.id })
      .from(entries)
      .where(and(...conditions))
      .limit(1);

    if (collision[0]) {
      throw conflict(
        `Field "${field.id}" must be unique across active entries of "${contentType.apiId}"`,
        'CONFLICT',
        { field: field.id },
      );
    }
  }

  const slugValue =
    slugField &&
    hasOwn.call(working, slugField.id) &&
    typeof working[slugField.id] === 'string'
      ? (working[slugField.id] as string)
      : null;

  return {
    fields: working,
    slug: slugValue,
  };
}

interface ExtractedMediaLink {
  fieldId: string;
  assetId: string;
  locale?: string;
}

export function extractMediaLinksFromField(
  field: FieldDefinition,
  rawVal: unknown,
): ExtractedMediaLink[] {
  if (rawVal === null || rawVal === undefined) return [];
  const results: ExtractedMediaLink[] = [];

  const pushValue = (val: unknown, locale?: string) => {
    if (Array.isArray(val)) {
      for (const item of val) {
        const parsed = assetLinkSchema.safeParse(item);
        if (parsed.success) {
          results.push({
            fieldId: field.id,
            assetId: parsed.data.id,
            ...(locale ? { locale } : {}),
          });
        }
      }
    } else {
      const parsed = assetLinkSchema.safeParse(val);
      if (parsed.success) {
        results.push({
          fieldId: field.id,
          assetId: parsed.data.id,
          ...(locale ? { locale } : {}),
        });
      }
    }
  };

  if (field.localized) {
    if (isPlainObject(rawVal)) {
      for (const [loc, locVal] of Object.entries(rawVal)) {
        pushValue(locVal, loc);
      }
    }
  } else {
    pushValue(rawVal);
  }

  return results;
}

/**
 * WCAG 2.1 Level A (1.1.1 Non-text Content) publish gate.
 * For every media field where `validations?.requireAltText !== false`,
 * verifies all referenced non-decorative image assets have non-empty altText.
 */
export async function checkEntryWcagAltText(
  tx: DbOrTx,
  space: SpaceRow,
  contentType: ContentTypeRow,
  fields: Record<string, unknown>,
): Promise<void> {
  const links: ExtractedMediaLink[] = [];

  for (const field of contentType.fields ?? []) {
    if (field.type !== 'media') continue;
    if (field.validations?.requireAltText === false) continue;
    links.push(...extractMediaLinksFromField(field, fields[field.id]));
  }

  if (links.length === 0) return;

  const uniqueIds = Array.from(new Set(links.map((l) => l.assetId)));
  const foundAssets = await tx
    .select()
    .from(assets)
    .where(and(eq(assets.spaceId, space.id), inArray(assets.id, uniqueIds)));
  const assetById = new Map<string, AssetRow>(foundAssets.map((a) => [a.id, a]));

  const violations: WcagViolation[] = [];

  for (const link of links) {
    const asset = assetById.get(link.assetId);
    if (!asset) continue;
    if (!asset.mimeType.startsWith('image/')) continue;
    if (asset.isDecorative) continue;

    const altMap = asset.altText ?? {};
    const hasAlt = link.locale
      ? Boolean(
          altMap[link.locale]?.trim() || altMap[space.defaultLocale]?.trim(),
        )
      : Boolean(altMap[space.defaultLocale]?.trim());

    if (!hasAlt) {
      violations.push({
        assetId: asset.id,
        fieldId: link.fieldId,
        filename: asset.filename,
        ...(link.locale ? { locale: link.locale } : {}),
      });
    }
  }

  if (violations.length > 0) {
    throw new AppError(
      422,
      'WCAG_ALT_TEXT_REQUIRED',
      'Cannot publish entry because one or more images are missing alt text',
      {
        missingAssetIds: Array.from(new Set(violations.map((v) => v.assetId))),
        violations,
      },
    );
  }
}

export type { AssetLink, EntryLink };
