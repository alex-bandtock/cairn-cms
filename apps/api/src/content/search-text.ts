import {
  resolveLocalizedValue,
  type FieldDefinition,
  type RichTextDocument,
  type RichTextNode,
} from '@cairn-cms/shared';
import { isPlainObject, type ContentTypeRow } from './types.js';

const MAX_RICH_TEXT_DEPTH = 30;
const MAX_SEARCH_TEXT_CHARS = 200_000;

const BLOCK_NODE_TYPES = new Set([
  'paragraph',
  'heading',
  'listItem',
  'blockquote',
  'codeBlock',
  'hardBreak',
  'tableCell',
  'tableHeader',
  'horizontalRule',
]);

export function extractRichTextPlainText(
  doc: RichTextDocument | RichTextNode | null | undefined,
): string {
  if (!doc || typeof doc !== 'object') return '';
  const parts: string[] = [];

  const walk = (node: RichTextNode | RichTextDocument, depth: number): void => {
    if (depth > MAX_RICH_TEXT_DEPTH) return;
    if ('text' in node && typeof node.text === 'string') {
      parts.push(node.text);
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        if (child && typeof child === 'object') {
          walk(child, depth + 1);
        }
      }
    }
    if (BLOCK_NODE_TYPES.has(node.type)) {
      parts.push('\n');
    }
  };

  walk(doc, 0);
  return parts.join('').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export function hasRichTextContent(doc: RichTextDocument): boolean {
  if (extractRichTextPlainText(doc).trim().length > 0) return true;
  let foundMedia = false;

  const walk = (node: RichTextNode | RichTextDocument, depth: number): void => {
    if (foundMedia || depth > MAX_RICH_TEXT_DEPTH) return;
    if (node.type === 'image' || node.type === 'media' || node.type === 'horizontalRule') {
      foundMedia = true;
      return;
    }
    if (Array.isArray(node.content)) {
      for (const child of node.content) {
        if (child && typeof child === 'object') {
          walk(child, depth + 1);
        }
      }
    }
  };

  walk(doc, 0);
  return foundMedia;
}

const SEARCHABLE_FIELD_TYPES = new Set<FieldDefinition['type']>([
  'short_text',
  'long_text',
  'rich_text',
  'slug',
  'select',
  'url_email',
]);

function extractSingleValueSearchText(
  field: FieldDefinition,
  value: unknown,
): string[] {
  if (value === null || value === undefined) return [];

  if (field.type === 'rich_text') {
    if (isPlainObject(value) && value.type === 'doc') {
      const txt = extractRichTextPlainText(value as unknown as RichTextDocument);
      return txt ? [txt] : [];
    }
    return [];
  }

  if (field.type === 'select' && Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
  }

  if (typeof value === 'string' && value.trim().length > 0) {
    return [value.trim()];
  }

  return [];
}

export function extractEntrySearchText(
  contentType: Pick<ContentTypeRow, 'fields'>,
  fields: Record<string, unknown>,
): string {
  const chunks: string[] = [];

  for (const field of contentType.fields ?? []) {
    if (!SEARCHABLE_FIELD_TYPES.has(field.type)) continue;
    const raw = fields[field.id];
    if (raw === null || raw === undefined) continue;

    if (field.localized) {
      if (isPlainObject(raw)) {
        for (const locVal of Object.values(raw)) {
          chunks.push(...extractSingleValueSearchText(field, locVal));
        }
      }
    } else {
      chunks.push(...extractSingleValueSearchText(field, raw));
    }
  }

  const combined = chunks
    .join('\n')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();

  return combined.length > MAX_SEARCH_TEXT_CHARS
    ? combined.slice(0, MAX_SEARCH_TEXT_CHARS)
    : combined;
}

export function getEntryDisplayValue(
  contentType: Pick<ContentTypeRow, 'displayField' | 'fields'>,
  fields: Record<string, unknown>,
  defaultLocale: string,
  fallbackId: string,
): string {
  const displayFieldId = contentType.displayField;
  if (displayFieldId) {
    const fieldDef = (contentType.fields ?? []).find((f) => f.id === displayFieldId);
    const raw = fields[displayFieldId];
    if (fieldDef && raw !== undefined && raw !== null) {
      const resolved =
        fieldDef.localized && isPlainObject(raw)
          ? resolveLocalizedValue(raw, defaultLocale, defaultLocale).value
          : raw;
      if (typeof resolved === 'string' && resolved.trim().length > 0) {
        return resolved.trim();
      }
      if (typeof resolved === 'number' || typeof resolved === 'boolean') {
        return String(resolved);
      }
    }
  }

  // Fallback to first short_text/slug value or ID
  for (const field of contentType.fields ?? []) {
    if (field.type === 'short_text' || field.type === 'slug') {
      const raw = fields[field.id];
      if (raw !== undefined && raw !== null) {
        const resolved =
          field.localized && isPlainObject(raw)
            ? resolveLocalizedValue(raw, defaultLocale, defaultLocale).value
            : raw;
        if (typeof resolved === 'string' && resolved.trim().length > 0) {
          return resolved.trim();
        }
      }
    }
  }

  return fallbackId;
}
