import {
  isAssetLink,
  type FieldDefinition,
  type RichTextDocument,
  type RichTextNode,
} from '@cairn-cms/shared';
import type { AssetDTO, WcagViolationDetail } from './types';
import { isPlainObject } from './entry-fields';

export interface AltTextAuditItem {
  key: string;
  source: 'media_field' | 'rich_text';
  fieldId: string;
  fieldName: string;
  locale?: string;
  assetId?: string;
  src?: string;
  filename: string;
  thumbnailUrl?: string;
  blocksPublish: boolean;
}

export interface EntryAltTextScanResult {
  totalImages: number;
  issues: AltTextAuditItem[];
}

const MEDIA_URL_UUID_RE = /\/api\/media\/[^/]+\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})/i;

function hasAssetAltText(asset: AssetDTO, locale: string | undefined, defaultLocale: string): boolean {
  if (asset.isDecorative) return true;
  if (locale && asset.altText[locale]?.trim()) return true;
  if (asset.altText[defaultLocale]?.trim()) return true;
  return false;
}

function walkRichTextImages(
  nodes: readonly RichTextNode[] | undefined,
  onImage: (attrs: Record<string, unknown>) => void,
): void {
  if (!Array.isArray(nodes)) return;
  for (const node of nodes) {
    if (node.type === 'image' && node.attrs) {
      onImage(node.attrs);
    }
    if (Array.isArray(node.content)) {
      walkRichTextImages(node.content, onImage);
    }
  }
}

export function scanEntryAltText(params: {
  fieldDefs: readonly FieldDefinition[];
  fields: Record<string, unknown>;
  assetsById: Record<string, AssetDTO>;
  defaultLocale: string;
  serverViolations?: readonly WcagViolationDetail[];
}): EntryAltTextScanResult {
  const { fieldDefs, fields, assetsById, defaultLocale, serverViolations = [] } = params;
  const fieldById = new Map(fieldDefs.map((f) => [f.id, f]));
  const issueMap = new Map<string, AltTextAuditItem>();
  let totalImages = 0;

  const inspectMediaValue = (field: FieldDefinition, value: unknown, locale?: string) => {
    if (!value) return;
    const links = Array.isArray(value) ? value : [value];
    const blocksPublish = field.validations?.requireAltText !== false;

    for (const link of links) {
      if (!isAssetLink(link)) continue;
      const asset = assetsById[link.id];
      if (!asset) continue;
      if (!asset.mimeType.toLowerCase().startsWith('image/')) continue;

      totalImages += 1;
      if (!hasAssetAltText(asset, locale, defaultLocale)) {
        const key = `media:${field.id}:${locale ?? ''}:${asset.id}`;
        issueMap.set(key, {
          key,
          source: 'media_field',
          fieldId: field.id,
          fieldName: field.name,
          locale,
          assetId: asset.id,
          filename: asset.filename,
          thumbnailUrl: asset.url,
          blocksPublish,
        });
      }
    }
  };

  const inspectRichTextDoc = (field: FieldDefinition, value: unknown, locale?: string) => {
    if (!isPlainObject(value) || value.type !== 'doc') return;
    walkRichTextImages(value.content as RichTextNode[] | undefined, (attrs) => {
      totalImages += 1;
      const src = typeof attrs.src === 'string' ? attrs.src : undefined;
      const attrAssetId =
        typeof attrs.assetId === 'string' && attrs.assetId.length > 0
          ? attrs.assetId
          : src
            ? MEDIA_URL_UUID_RE.exec(src)?.[1]
            : undefined;
      const linkedAsset = attrAssetId ? assetsById[attrAssetId] : undefined;
      const nodeDecorative = attrs.isDecorative === true || linkedAsset?.isDecorative === true;
      const nodeAlt = typeof attrs.alt === 'string' ? attrs.alt.trim() : '';

      const missingFromNode = !nodeDecorative && nodeAlt.length === 0;
      const missingFromAsset =
        linkedAsset !== undefined &&
        linkedAsset.mimeType.toLowerCase().startsWith('image/') &&
        !hasAssetAltText(linkedAsset, locale, defaultLocale);

      if (missingFromNode || missingFromAsset) {
        const key = `rt:${field.id}:${locale ?? ''}:${attrAssetId ?? src ?? totalImages}`;
        issueMap.set(key, {
          key,
          source: 'rich_text',
          fieldId: field.id,
          fieldName: field.name,
          locale,
          assetId: attrAssetId,
          src,
          filename: linkedAsset?.filename ?? (src ? src.split('/').pop() || 'Inline image' : 'Inline image'),
          thumbnailUrl: linkedAsset?.url ?? src,
          blocksPublish: false,
        });
      }
    });
  };

  for (const field of fieldDefs) {
    const raw = fields[field.id];
    if (raw === undefined || raw === null) continue;

    if (field.type === 'media') {
      if (field.localized && isPlainObject(raw)) {
        for (const [locale, val] of Object.entries(raw)) {
          inspectMediaValue(field, val, locale);
        }
      } else {
        inspectMediaValue(field, raw);
      }
    } else if (field.type === 'rich_text') {
      if (field.localized && isPlainObject(raw)) {
        for (const [locale, val] of Object.entries(raw)) {
          inspectRichTextDoc(field, val, locale);
        }
      } else {
        inspectRichTextDoc(field, raw);
      }
    }
  }

  for (const v of serverViolations) {
    const key = `media:${v.fieldId}:${v.locale ?? ''}:${v.assetId}`;
    if (!issueMap.has(key)) {
      const asset = assetsById[v.assetId];
      // If asset was already fixed locally after the 422 response, don't keep showing stale violation
      if (asset && hasAssetAltText(asset, v.locale, defaultLocale)) {
        continue;
      }
      const field = fieldById.get(v.fieldId);
      issueMap.set(key, {
        key,
        source: 'media_field',
        fieldId: v.fieldId,
        fieldName: field?.name ?? v.fieldId,
        locale: v.locale,
        assetId: v.assetId,
        filename: v.filename,
        thumbnailUrl: asset?.url,
        blocksPublish: true,
      });
    }
  }

  return {
    totalImages,
    issues: Array.from(issueMap.values()),
  };
}

export function extractServerWcagViolations(details: unknown): WcagViolationDetail[] {
  if (!isPlainObject(details)) return [];
  const raw = details.violations;
  if (!Array.isArray(raw)) return [];
  return raw.filter(
    (item): item is WcagViolationDetail =>
      isPlainObject(item) &&
      typeof item.assetId === 'string' &&
      typeof item.fieldId === 'string' &&
      typeof item.filename === 'string',
  );
}

/**
 * Returns a new RichTextDocument with matching image nodes updated with the fixed alt/isDecorative attributes.
 */
export function updateRichTextImageAlt(
  doc: RichTextDocument,
  assetIdOrSrc: string,
  alt: string,
  isDecorative: boolean,
): RichTextDocument {
  const mapNodes = (nodes: readonly RichTextNode[] | undefined): RichTextNode[] | undefined => {
    if (!Array.isArray(nodes)) return undefined;
    return nodes.map((node) => {
      if (node.type === 'image' && node.attrs) {
        const src = typeof node.attrs.src === 'string' ? node.attrs.src : '';
        const matchesAssetId = node.attrs.assetId === assetIdOrSrc;
        const matchesSrc = src === assetIdOrSrc || (assetIdOrSrc.length > 0 && src.includes(assetIdOrSrc));
        if (matchesAssetId || matchesSrc) {
          return {
            ...node,
            attrs: {
              ...node.attrs,
              alt: isDecorative ? '' : alt,
              isDecorative,
            },
          };
        }
      }
      if (Array.isArray(node.content)) {
        return {
          ...node,
          content: mapNodes(node.content),
        };
      }
      return node;
    });
  };

  return {
    ...doc,
    content: mapNodes(doc.content),
  };
}
