import { and, eq, inArray, isNotNull } from 'drizzle-orm';
import {
  isAssetLink,
  isEntryLink,
  type DeliveryAsset,
  type DeliveryEntry,
  type DeliveryIncludes,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import {
  assets,
  contentTypes,
  entries,
  type SpaceRow,
} from '../db/schema.js';
import { UUID_REGEX } from '../auth/rbac.js';
import { resolveEntryForDelivery, toDeliveryAsset } from './serializer.js';

const MAX_INCLUDED_ENTRIES = 200;
const MAX_INCLUDED_ASSETS = 200;
const MAX_WALK_DEPTH = 12;

function collectLinks(
  value: unknown,
  entryIds: Set<string>,
  assetIds: Set<string>,
  depth = 0,
): void {
  if (depth > MAX_WALK_DEPTH || value === null || value === undefined) return;

  if (Array.isArray(value)) {
    for (const item of value) {
      collectLinks(item, entryIds, assetIds, depth + 1);
    }
    return;
  }

  if (typeof value !== 'object') return;

  if (isEntryLink(value) && UUID_REGEX.test(value.id)) {
    entryIds.add(value.id);
    return;
  }
  if (isAssetLink(value) && UUID_REGEX.test(value.id)) {
    assetIds.add(value.id);
    return;
  }

  for (const child of Object.values(value as Record<string, unknown>)) {
    collectLinks(child, entryIds, assetIds, depth + 1);
  }
}

/**
 * Cycle-safe, depth-bounded (0 | 1 | 2) BFS reference & asset hydration engine.
 * Enforces strict same-space scoping and Delivery vs Preview draft isolation.
 */
export async function hydrateIncludes(params: {
  db: CairnDb;
  space: SpaceRow;
  rootEntries: DeliveryEntry[];
  depth: 0 | 1 | 2;
  requestedLocale: string;
  isPreview: boolean;
}): Promise<DeliveryIncludes> {
  const { db, space, rootEntries, depth, requestedLocale, isPreview } = params;

  if (depth === 0 || rootEntries.length === 0) {
    return { entries: {}, assets: {} };
  }

  const rootById = new Map<string, DeliveryEntry>(
    rootEntries.map((e) => [e.sys.id, e]),
  );
  const includedEntries: Record<string, DeliveryEntry> = {};
  const includedAssets: Record<string, DeliveryAsset> = {};

  const expandedEntryIds = new Set<string>(rootEntries.map((e) => e.sys.id));
  const attemptedEntryIds = new Set<string>(rootEntries.map((e) => e.sys.id));
  const attemptedAssetIds = new Set<string>();

  let frontier: DeliveryEntry[] = [...rootEntries];

  for (let hop = 1; hop <= depth; hop++) {
    if (frontier.length === 0) break;

    const discoveredEntryIds = new Set<string>();
    const discoveredAssetIds = new Set<string>();

    for (const entry of frontier) {
      collectLinks(entry.fields, discoveredEntryIds, discoveredAssetIds);
    }

    const entryBatchToFetch: string[] = [];
    for (const entryId of discoveredEntryIds) {
      const rootMatch = rootById.get(entryId);
      if (rootMatch) {
        // Cycle back to root entry: include without re-querying or re-expanding
        if (!includedEntries[entryId]) {
          includedEntries[entryId] = rootMatch;
        }
        continue;
      }
      if (attemptedEntryIds.has(entryId)) continue;
      const remainingEntries =
        MAX_INCLUDED_ENTRIES - Object.keys(includedEntries).length - entryBatchToFetch.length;
      if (remainingEntries <= 0) break;
      attemptedEntryIds.add(entryId);
      entryBatchToFetch.push(entryId);
    }

    const assetBatchToFetch: string[] = [];
    for (const assetId of discoveredAssetIds) {
      if (attemptedAssetIds.has(assetId)) continue;
      const remainingAssets =
        MAX_INCLUDED_ASSETS - Object.keys(includedAssets).length - assetBatchToFetch.length;
      if (remainingAssets <= 0) break;
      attemptedAssetIds.add(assetId);
      assetBatchToFetch.push(assetId);
    }

    const nextFrontier: DeliveryEntry[] = [];

    if (entryBatchToFetch.length > 0) {
      const visibility = isPreview
        ? inArray(entries.status, ['draft', 'published'])
        : and(eq(entries.status, 'published'), isNotNull(entries.publishedFields));

      const fetched = await db
        .select({
          entry: entries,
          contentType: contentTypes,
        })
        .from(entries)
        .innerJoin(contentTypes, eq(entries.contentTypeId, contentTypes.id))
        .where(
          and(
            eq(entries.spaceId, space.id),
            inArray(entries.id, entryBatchToFetch),
            visibility,
          ),
        );

      for (const row of fetched) {
        const serialized = resolveEntryForDelivery(
          row.entry,
          row.contentType,
          space,
          requestedLocale,
          isPreview,
        );
        includedEntries[row.entry.id] = serialized;
        if (!expandedEntryIds.has(row.entry.id)) {
          expandedEntryIds.add(row.entry.id);
          nextFrontier.push(serialized);
        }
      }
    }

    if (assetBatchToFetch.length > 0) {
      const fetchedAssets = await db
        .select()
        .from(assets)
        .where(
          and(
            eq(assets.spaceId, space.id),
            inArray(assets.id, assetBatchToFetch),
          ),
        );

      for (const assetRow of fetchedAssets) {
        includedAssets[assetRow.id] = toDeliveryAsset(
          assetRow,
          space,
          requestedLocale,
        );
      }
    }

    frontier = nextFrontier;
  }

  return {
    entries: includedEntries,
    assets: includedAssets,
  };
}
