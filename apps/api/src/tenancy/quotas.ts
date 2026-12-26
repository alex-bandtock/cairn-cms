import { and, eq, sql } from 'drizzle-orm';
import type { CairnDb } from '../db/index.js';
import {
  apiUsageMonthly,
  assets,
  contentTypes,
  entries,
  spaceMembers,
  spaces,
  type SpaceRow,
} from '../db/schema.js';
import { AppError, quotaExceeded } from '../errors.js';

export function getCurrentYearMonth(now = new Date()): string {
  const year = now.getUTCFullYear();
  const month = String(now.getUTCMonth() + 1).padStart(2, '0');
  return `${year}-${month}`;
}

export function secondsUntilNextUtcMonth(now = new Date()): number {
  const nextMonthStart = Date.UTC(
    now.getUTCFullYear(),
    now.getUTCMonth() + 1,
    1,
    0,
    0,
    0,
    0,
  );
  return Math.max(1, Math.ceil((nextMonthStart - now.getTime()) / 1000));
}

export function assertSpaceActive(space: SpaceRow): void {
  if (space.status !== 'active') {
    throw new AppError(
      403,
      'SPACE_SUSPENDED',
      'This space is currently suspended or archived',
    );
  }
}

export async function checkEntryQuota(
  db: CairnDb,
  space: SpaceRow,
): Promise<{ used: number; limit: number }> {
  const rows = await db
    .select({ count: sql<number>`count(*)::int` })
    .from(entries)
    .where(eq(entries.spaceId, space.id));

  const used = rows[0]?.count ?? 0;
  if (used >= space.quotaMaxEntries) {
    throw quotaExceeded('Space entry limit reached', {
      resource: 'entries',
      used,
      limit: space.quotaMaxEntries,
    });
  }

  return { used, limit: space.quotaMaxEntries };
}

export async function checkStorageQuota(
  db: CairnDb,
  spaceId: string,
  incomingBytes: number,
): Promise<{ usedBytes: number; quotaBytes: number }> {
  const rows = await db
    .select({
      storageUsedBytes: spaces.storageUsedBytes,
      quotaMaxStorageBytes: spaces.quotaMaxStorageBytes,
    })
    .from(spaces)
    .where(eq(spaces.id, spaceId))
    .limit(1);

  const row = rows[0];
  if (!row) {
    throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
  }

  if (row.storageUsedBytes + incomingBytes > row.quotaMaxStorageBytes) {
    throw new AppError(
      413,
      'STORAGE_QUOTA_EXCEEDED',
      'Space storage quota exceeded',
      {
        resource: 'storage_bytes',
        usedBytes: row.storageUsedBytes,
        incomingBytes,
        quotaBytes: row.quotaMaxStorageBytes,
      },
    );
  }

  return {
    usedBytes: row.storageUsedBytes,
    quotaBytes: row.quotaMaxStorageBytes,
  };
}

export async function adjustStorageUsedBytes(
  db: CairnDb,
  spaceId: string,
  deltaBytes: number,
): Promise<number> {
  const updated = await db
    .update(spaces)
    .set({
      storageUsedBytes: sql`GREATEST(0, ${spaces.storageUsedBytes} + ${deltaBytes})`,
      updatedAt: new Date(),
    })
    .where(eq(spaces.id, spaceId))
    .returning({ storageUsedBytes: spaces.storageUsedBytes });

  return updated[0]?.storageUsedBytes ?? 0;
}

export async function checkAndIncrementApiUsage(
  db: CairnDb,
  space: SpaceRow,
  kind: 'delivery' | 'preview',
  now = new Date(),
): Promise<{
  yearMonth: string;
  used: number;
  limit: number;
  remaining: number;
}> {
  const yearMonth = getCurrentYearMonth(now);

  const existing = await db
    .select({
      deliveryRequests: apiUsageMonthly.deliveryRequests,
      previewRequests: apiUsageMonthly.previewRequests,
    })
    .from(apiUsageMonthly)
    .where(
      and(
        eq(apiUsageMonthly.spaceId, space.id),
        eq(apiUsageMonthly.yearMonth, yearMonth),
      ),
    )
    .limit(1);

  const currentUsed = existing[0]
    ? existing[0].deliveryRequests + existing[0].previewRequests
    : 0;

  if (currentUsed >= space.quotaMaxApiRequestsMonthly) {
    const retryAfterSeconds = secondsUntilNextUtcMonth(now);
    throw quotaExceeded(
      'Monthly API request quota exceeded for this space',
      {
        resource: 'api_requests_monthly',
        yearMonth,
        used: currentUsed,
        limit: space.quotaMaxApiRequestsMonthly,
        retryAfterSeconds,
      },
      retryAfterSeconds,
    );
  }

  const deliveryInc = kind === 'delivery' ? 1 : 0;
  const previewInc = kind === 'preview' ? 1 : 0;

  const upserted = await db
    .insert(apiUsageMonthly)
    .values({
      spaceId: space.id,
      yearMonth,
      deliveryRequests: deliveryInc,
      previewRequests: previewInc,
      updatedAt: now,
    })
    .onConflictDoUpdate({
      target: [apiUsageMonthly.spaceId, apiUsageMonthly.yearMonth],
      set: {
        deliveryRequests: sql`${apiUsageMonthly.deliveryRequests} + ${deliveryInc}`,
        previewRequests: sql`${apiUsageMonthly.previewRequests} + ${previewInc}`,
        updatedAt: now,
      },
    })
    .returning({
      deliveryRequests: apiUsageMonthly.deliveryRequests,
      previewRequests: apiUsageMonthly.previewRequests,
    });

  const nextUsed = upserted[0]
    ? upserted[0].deliveryRequests + upserted[0].previewRequests
    : currentUsed + 1;

  return {
    yearMonth,
    used: nextUsed,
    limit: space.quotaMaxApiRequestsMonthly,
    remaining: Math.max(0, space.quotaMaxApiRequestsMonthly - nextUsed),
  };
}

export async function getSpaceUsageStats(db: CairnDb, space: SpaceRow) {
  const yearMonth = getCurrentYearMonth();

  const [
    ctRows,
    entryRows,
    assetRows,
    memberRows,
    usageRows,
    freshSpaceRows,
  ] = await Promise.all([
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(contentTypes)
      .where(eq(contentTypes.spaceId, space.id)),
    db
      .select({
        total: sql<number>`count(*)::int`,
        draft: sql<number>`count(*) FILTER (WHERE ${entries.status} = 'draft')::int`,
        published: sql<number>`count(*) FILTER (WHERE ${entries.status} = 'published')::int`,
        archived: sql<number>`count(*) FILTER (WHERE ${entries.status} = 'archived')::int`,
        scheduled: sql<number>`count(*) FILTER (WHERE ${entries.scheduledPublishAt} IS NOT NULL OR ${entries.scheduledUnpublishAt} IS NOT NULL)::int`,
      })
      .from(entries)
      .where(eq(entries.spaceId, space.id)),
    db
      .select({
        total: sql<number>`count(*)::int`,
        images: sql<number>`count(*) FILTER (WHERE ${assets.mimeType} LIKE 'image/%')::int`,
        missingAltText: sql<number>`count(*) FILTER (WHERE ${assets.mimeType} LIKE 'image/%' AND ${assets.isDecorative} = false AND COALESCE(NULLIF(BTRIM(${assets.altText} ->> ${space.defaultLocale}), ''), '') = '')::int`,
      })
      .from(assets)
      .where(eq(assets.spaceId, space.id)),
    db
      .select({ count: sql<number>`count(*)::int` })
      .from(spaceMembers)
      .where(eq(spaceMembers.spaceId, space.id)),
    db
      .select({
        deliveryRequests: apiUsageMonthly.deliveryRequests,
        previewRequests: apiUsageMonthly.previewRequests,
      })
      .from(apiUsageMonthly)
      .where(
        and(
          eq(apiUsageMonthly.spaceId, space.id),
          eq(apiUsageMonthly.yearMonth, yearMonth),
        ),
      )
      .limit(1),
    db
      .select({
        storageUsedBytes: spaces.storageUsedBytes,
        quotaMaxEntries: spaces.quotaMaxEntries,
        quotaMaxStorageBytes: spaces.quotaMaxStorageBytes,
        quotaMaxApiRequestsMonthly: spaces.quotaMaxApiRequestsMonthly,
      })
      .from(spaces)
      .where(eq(spaces.id, space.id))
      .limit(1),
  ]);

  const entryStats = entryRows[0] ?? {
    total: 0,
    draft: 0,
    published: 0,
    archived: 0,
    scheduled: 0,
  };
  const assetStats = assetRows[0] ?? { total: 0, images: 0, missingAltText: 0 };
  const apiUsage = usageRows[0] ?? { deliveryRequests: 0, previewRequests: 0 };
  const currentSpace = freshSpaceRows[0] ?? space;

  return {
    contentTypesCount: ctRows[0]?.count ?? 0,
    entries: entryStats,
    assets: assetStats,
    membersCount: memberRows[0]?.count ?? 0,
    quotas: {
      entries: {
        used: entryStats.total,
        limit: currentSpace.quotaMaxEntries,
      },
      storageBytes: {
        used: currentSpace.storageUsedBytes,
        limit: currentSpace.quotaMaxStorageBytes,
      },
      apiRequestsMonthly: {
        yearMonth,
        delivery: apiUsage.deliveryRequests,
        preview: apiUsage.previewRequests,
        used: apiUsage.deliveryRequests + apiUsage.previewRequests,
        limit: currentSpace.quotaMaxApiRequestsMonthly,
      },
    },
  };
}
