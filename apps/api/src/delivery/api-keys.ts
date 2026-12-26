import type { MiddlewareHandler } from 'hono';
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { CairnDb } from '../db/index.js';
import { apiKeys, auditLogs, type SpaceRow } from '../db/schema.js';
import { generateSecureToken, sha256Hex } from '../auth/session.js';
import { UUID_REGEX, findSpaceByIdentifier } from '../auth/rbac.js';
import {
  assertSpaceActive,
  checkAndIncrementApiUsage,
} from '../tenancy/quotas.js';
import { AppError, badRequest, forbidden, notFound, unauthorized } from '../errors.js';

export type ApiKeyType = 'delivery' | 'preview';
export type ApiKeyRow = typeof apiKeys.$inferSelect;

export interface ApiKeyDTO {
  id: string;
  spaceId: string;
  name: string;
  type: ApiKeyType;
  keyPrefix: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
  createdBy: string | null;
  createdAt: string;
}

export interface ApiUsageInfo {
  yearMonth: string;
  used: number;
  limit: number;
  remaining: number;
}

export interface DeliveryVariables {
  deliverySpace: SpaceRow;
  apiKey: ApiKeyRow;
  isPreview: boolean;
  apiUsage: ApiUsageInfo;
}

export interface DeliveryAppEnv {
  Variables: DeliveryVariables;
}

export function generateApiKeySecret(type: ApiKeyType): {
  plaintext: string;
  keyPrefix: string;
  keyHash: string;
} {
  const prefix = type === 'preview' ? 'crn_prev_' : 'crn_live_';
  const plaintext = `${prefix}${generateSecureToken(32)}`;
  const keyPrefix = plaintext.slice(0, 16);
  const keyHash = sha256Hex(plaintext);
  return { plaintext, keyPrefix, keyHash };
}

const API_KEY_PUBLIC_COLUMNS = {
  id: apiKeys.id,
  spaceId: apiKeys.spaceId,
  name: apiKeys.name,
  type: apiKeys.type,
  keyPrefix: apiKeys.keyPrefix,
  lastUsedAt: apiKeys.lastUsedAt,
  revokedAt: apiKeys.revokedAt,
  createdBy: apiKeys.createdBy,
  createdAt: apiKeys.createdAt,
};

export function toApiKeyDto(row: {
  id: string;
  spaceId: string;
  name: string;
  type: string;
  keyPrefix: string;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
  createdBy: string | null;
  createdAt: Date;
}): ApiKeyDTO {
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    type: row.type as ApiKeyType,
    keyPrefix: row.keyPrefix,
    lastUsedAt: row.lastUsedAt ? row.lastUsedAt.toISOString() : null,
    revokedAt: row.revokedAt ? row.revokedAt.toISOString() : null,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
  };
}

export async function listApiKeys(
  db: CairnDb,
  spaceId: string,
  options?: { includeRevoked?: boolean },
): Promise<ApiKeyDTO[]> {
  const condition = options?.includeRevoked
    ? eq(apiKeys.spaceId, spaceId)
    : and(eq(apiKeys.spaceId, spaceId), isNull(apiKeys.revokedAt));

  const rows = await db
    .select(API_KEY_PUBLIC_COLUMNS)
    .from(apiKeys)
    .where(condition)
    .orderBy(desc(apiKeys.createdAt));

  return rows.map(toApiKeyDto);
}

export async function createApiKey(
  db: CairnDb,
  space: SpaceRow,
  input: { name: string; type: ApiKeyType },
  actorUserId: string | null,
  rawKeyOverride?: string,
): Promise<{ apiKey: ApiKeyDTO; key: string }> {
  const generated = rawKeyOverride
    ? {
        plaintext: rawKeyOverride,
        keyPrefix: rawKeyOverride.slice(0, 16),
        keyHash: sha256Hex(rawKeyOverride),
      }
    : generateApiKeySecret(input.type);

  const inserted = await db
    .insert(apiKeys)
    .values({
      spaceId: space.id,
      name: input.name,
      type: input.type,
      keyPrefix: generated.keyPrefix,
      keyHash: generated.keyHash,
      createdBy: actorUserId,
    })
    .returning(API_KEY_PUBLIC_COLUMNS);

  const row = inserted[0]!;

  await db.insert(auditLogs).values({
    spaceId: space.id,
    actorUserId,
    action: 'api_key.created',
    targetType: 'api_key',
    targetId: row.id,
    metadata: {
      name: row.name,
      type: row.type,
      keyPrefix: row.keyPrefix,
    },
  });

  return {
    apiKey: toApiKeyDto(row),
    key: generated.plaintext,
  };
}

export async function revokeApiKey(
  db: CairnDb,
  space: SpaceRow,
  keyId: string,
  actorUserId: string,
): Promise<{ ok: true; id: string }> {
  if (!UUID_REGEX.test(keyId)) {
    throw notFound('API key not found', 'NOT_FOUND');
  }

  const revoked = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiKeys.id, keyId),
        eq(apiKeys.spaceId, space.id),
        isNull(apiKeys.revokedAt),
      ),
    )
    .returning({
      id: apiKeys.id,
      name: apiKeys.name,
      type: apiKeys.type,
      keyPrefix: apiKeys.keyPrefix,
    });

  const row = revoked[0];
  if (!row) {
    throw notFound('API key not found', 'NOT_FOUND');
  }

  await db.insert(auditLogs).values({
    spaceId: space.id,
    actorUserId,
    action: 'api_key.revoked',
    targetType: 'api_key',
    targetId: row.id,
    metadata: {
      name: row.name,
      type: row.type,
      keyPrefix: row.keyPrefix,
    },
  });

  return { ok: true, id: row.id };
}

function parsePreviewFlag(
  queryVal: string | undefined,
  headerVal: string | undefined,
): boolean {
  const raw = queryVal !== undefined ? queryVal : headerVal;
  if (raw === undefined || raw === '' || raw === '0' || raw === 'false') {
    return false;
  }
  if (raw === '1' || raw === 'true') {
    return true;
  }
  throw badRequest(
    'Query parameter "preview" must be 0, 1, true, or false',
    'BAD_REQUEST',
  );
}

/**
 * Authenticates Delivery/Preview API requests via `Authorization: Bearer <key>` or `?access_token=<key>`,
 * verifies space scope & active status, enforces Preview key isolation, meters atomic monthly quota,
 * and updates `last_used_at`.
 */
export function authenticateDeliveryKey(
  db: CairnDb,
): MiddlewareHandler<DeliveryAppEnv> {
  return async (c, next) => {
    const authHeader = c.req.header('authorization');
    let rawKey: string | undefined;

    if (authHeader !== undefined) {
      const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
      if (!match) {
        throw unauthorized(
          'Malformed Authorization header; expected "Bearer <api_key>"',
          'UNAUTHENTICATED',
        );
      }
      rawKey = match[1];
    } else {
      rawKey = c.req.query('access_token')?.trim();
    }

    if (!rawKey || rawKey.length < 16 || rawKey.length > 256) {
      throw unauthorized(
        'Missing or invalid API key. Provide Authorization: Bearer <key> or ?access_token=<key>',
        'UNAUTHENTICATED',
      );
    }

    const keyHash = sha256Hex(rawKey);
    const keyRows = await db
      .select()
      .from(apiKeys)
      .where(and(eq(apiKeys.keyHash, keyHash), isNull(apiKeys.revokedAt)))
      .limit(1);

    const keyRow = keyRows[0];
    if (!keyRow) {
      throw unauthorized('Invalid or revoked API key', 'UNAUTHENTICATED');
    }

    const spaceParam = c.req.param('space');
    if (!spaceParam) {
      throw notFound('Space not found', 'SPACE_NOT_FOUND');
    }

    const space = await findSpaceByIdentifier(db, spaceParam);
    if (!space) {
      throw notFound('Space not found', 'SPACE_NOT_FOUND');
    }

    // Cross-space isolation: a key for Space A MUST NEVER read Space B
    if (keyRow.spaceId !== space.id) {
      throw forbidden('API key is not authorized for this space', 'FORBIDDEN');
    }

    assertSpaceActive(space);

    const isPreview = parsePreviewFlag(
      c.req.query('preview'),
      c.req.header('x-cairn-preview'),
    );

    if (isPreview && keyRow.type !== 'preview') {
      throw new AppError(
        403,
        'PREVIEW_KEY_REQUIRED',
        'A preview API key is required when preview=1 is requested',
      );
    }

    const now = new Date();
    const usage = await checkAndIncrementApiUsage(
      db,
      space,
      isPreview ? 'preview' : 'delivery',
      now,
    );

    if (
      !keyRow.lastUsedAt ||
      now.getTime() - keyRow.lastUsedAt.getTime() >= 60_000
    ) {
      await db
        .update(apiKeys)
        .set({ lastUsedAt: now })
        .where(eq(apiKeys.id, keyRow.id));
    }

    c.header('X-Cairn-Quota-Limit', String(usage.limit));
    c.header('X-Cairn-Quota-Remaining', String(usage.remaining));

    c.set('deliverySpace', space);
    c.set('apiKey', keyRow);
    c.set('isPreview', isPreview);
    c.set('apiUsage', usage);

    await next();
  };
}
