import { z } from 'zod';

export const entryLinkSchema = z.object({
  _type: z.literal('entry'),
  id: z.string().uuid(),
});
export type EntryLink = z.infer<typeof entryLinkSchema>;

export const assetLinkSchema = z.object({
  _type: z.literal('asset'),
  id: z.string().uuid(),
});
export type AssetLink = z.infer<typeof assetLinkSchema>;

export const linkEnvelopeSchema = z.discriminatedUnion('_type', [
  entryLinkSchema,
  assetLinkSchema,
]);
export type LinkEnvelope = z.infer<typeof linkEnvelopeSchema>;

export function isEntryLink(value: unknown): value is EntryLink {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)._type === 'entry' &&
    typeof (value as Record<string, unknown>).id === 'string'
  );
}

export function isAssetLink(value: unknown): value is AssetLink {
  return (
    typeof value === 'object' &&
    value !== null &&
    (value as Record<string, unknown>)._type === 'asset' &&
    typeof (value as Record<string, unknown>).id === 'string'
  );
}

export type EntryStatus = 'draft' | 'published' | 'archived';

export interface DeliveryEntrySys {
  id: string;
  contentType: string;
  slug: string | null;
  status: EntryStatus;
  version: number;
  locale: string;
  resolvedLocales?: Record<string, string>;
  createdAt: string;
  updatedAt: string;
  publishedAt: string | null;
}

export interface DeliveryEntry<TFields = Record<string, unknown>> {
  sys: DeliveryEntrySys;
  fields: TFields;
}

export interface DeliveryAssetSys {
  id: string;
  filename: string;
  mimeType: string;
  sizeBytes: number;
  width: number | null;
  height: number | null;
  createdAt: string;
  updatedAt: string;
}

export interface DeliveryAsset {
  sys: DeliveryAssetSys;
  url: string;
  altText: string;
  isDecorative: boolean;
  title: string | null;
  description: string | null;
  focalPoint?: { x: number; y: number } | null;
}

export interface DeliveryIncludes {
  entries: Record<string, DeliveryEntry>;
  assets: Record<string, DeliveryAsset>;
}

export interface DeliveryCollectionEnvelope<TFields = Record<string, unknown>> {
  sys: {
    type: 'Array';
    space: string;
    locale: string;
    preview: boolean;
  };
  total: number;
  skip: number;
  limit: number;
  items: DeliveryEntry<TFields>[];
  includes: DeliveryIncludes;
}

export interface DeliverySingleEnvelope<TFields = Record<string, unknown>> {
  sys: {
    type: 'Entry';
    space: string;
    locale: string;
    preview: boolean;
  };
  item: DeliveryEntry<TFields>;
  includes: DeliveryIncludes;
}
