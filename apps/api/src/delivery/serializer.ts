import crypto from 'node:crypto';
import type { Context } from 'hono';
import {
  resolveLocalizedValue,
  type DeliveryAsset,
  type DeliveryEntry,
  type EntryStatus,
  type FieldDefinition,
} from '@cairn-cms/shared';
import type { AssetRow, SpaceRow } from '../db/schema.js';
import type { ContentTypeRow, EntryRow } from '../content/types.js';
import { isPlainObject } from '../content/types.js';
import { matchesIfNoneMatch } from '../media/transform.js';
import type { DeliveryAppEnv } from './api-keys.js';

export interface DeliveryContentTypeDTO {
  id: string;
  apiId: string;
  name: string;
  description: string | null;
  icon: string | null;
  isSingleton: boolean;
  displayField: string | null;
  blueprintId: string | null;
  fields: FieldDefinition[];
  createdAt: string;
  updatedAt: string;
}

export function toDeliveryContentType(
  row: ContentTypeRow,
): DeliveryContentTypeDTO {
  return {
    id: row.id,
    apiId: row.apiId,
    name: row.name,
    description: row.description,
    icon: row.icon,
    isSingleton: row.isSingleton,
    displayField: row.displayField,
    blueprintId: row.blueprintId,
    fields: row.fields ?? [],
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function resolveEntryForDelivery(
  entry: EntryRow,
  contentType: ContentTypeRow,
  space: SpaceRow,
  requestedLocale: string,
  isPreview: boolean,
): DeliveryEntry {
  const rawFields = isPreview
    ? (entry.fields ?? {})
    : (entry.publishedFields ?? {});

  const resolvedFields: Record<string, unknown> = {};
  const resolvedLocales: Record<string, string> = {};

  for (const field of contentType.fields ?? []) {
    if (!Object.prototype.hasOwnProperty.call(rawFields, field.id)) continue;
    const rawVal = rawFields[field.id];
    if (rawVal === undefined) continue;

    if (!field.localized) {
      resolvedFields[field.id] = rawVal;
      continue;
    }

    if (requestedLocale === '*') {
      resolvedFields[field.id] = rawVal;
      continue;
    }

    if (isPlainObject(rawVal)) {
      const resolved = resolveLocalizedValue(
        rawVal,
        requestedLocale,
        space.defaultLocale,
      );
      if (resolved.value !== undefined) {
        resolvedFields[field.id] = resolved.value;
        if (resolved.resolvedLocale) {
          resolvedLocales[field.id] = resolved.resolvedLocale;
        }
      }
    }
  }

  const slugField = (contentType.fields ?? []).find((f) => f.type === 'slug');
  const resolvedSlug = slugField
    ? Object.prototype.hasOwnProperty.call(rawFields, slugField.id) &&
      typeof rawFields[slugField.id] === 'string'
      ? (rawFields[slugField.id] as string)
      : null
    : isPreview
      ? entry.slug
      : entry.publishedSlug;

  return {
    sys: {
      id: entry.id,
      contentType: contentType.apiId,
      slug: resolvedSlug,
      status: entry.status as EntryStatus,
      version: isPreview
        ? entry.version
        : (entry.publishedVersion ?? entry.version),
      locale: requestedLocale,
      ...(Object.keys(resolvedLocales).length > 0 ? { resolvedLocales } : {}),
      createdAt: entry.createdAt.toISOString(),
      updatedAt: entry.updatedAt.toISOString(),
      publishedAt: entry.publishedAt ? entry.publishedAt.toISOString() : null,
    },
    fields: resolvedFields,
  };
}

export function toDeliveryAsset(
  asset: AssetRow,
  space: SpaceRow,
  requestedLocale: string,
): DeliveryAsset {
  const effectiveLocale =
    requestedLocale === '*' ? space.defaultLocale : requestedLocale;
  const altText = asset.isDecorative
    ? ''
    : (resolveLocalizedValue(
        asset.altText,
        effectiveLocale,
        space.defaultLocale,
      ).value ?? '');

  return {
    sys: {
      id: asset.id,
      filename: asset.filename,
      mimeType: asset.mimeType,
      sizeBytes: asset.sizeBytes,
      width: asset.width,
      height: asset.height,
      createdAt: asset.createdAt.toISOString(),
      updatedAt: asset.updatedAt.toISOString(),
    },
    url: `/api/media/${space.slug}/${asset.id}`,
    altText,
    isDecorative: asset.isDecorative,
    title: asset.title,
    description: asset.description,
    focalPoint: asset.focalPoint ?? null,
  };
}

export function sendDeliveryJson(
  c: Context<DeliveryAppEnv>,
  payload: unknown,
): Response {
  const isPreview = c.get('isPreview');
  const usage = c.get('apiUsage');
  const body = JSON.stringify(payload);

  const quotaHeaders: Record<string, string> = usage
    ? {
        'X-Cairn-Quota-Limit': String(usage.limit),
        'X-Cairn-Quota-Remaining': String(usage.remaining),
      }
    : {};

  if (isPreview) {
    return new Response(body, {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        Vary: 'Authorization, X-Cairn-Preview',
        ...quotaHeaders,
      },
    });
  }

  const hash = crypto
    .createHash('sha256')
    .update(body, 'utf8')
    .digest('base64url')
    .slice(0, 27);
  const etag = `"${hash}"`;
  const cacheControl = 'public, max-age=60, stale-while-revalidate=300';

  if (matchesIfNoneMatch(c.req.header('if-none-match'), etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        'Cache-Control': cacheControl,
        Vary: 'Authorization, X-Cairn-Preview',
        ...quotaHeaders,
      },
    });
  }

  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      ETag: etag,
      'Cache-Control': cacheControl,
      Vary: 'Authorization, X-Cairn-Preview',
      ...quotaHeaders,
    },
  });
}
