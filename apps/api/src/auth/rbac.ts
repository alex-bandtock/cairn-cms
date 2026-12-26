import type { MiddlewareHandler } from 'hono';
import { and, eq } from 'drizzle-orm';
import {
  SPACE_SLUG_REGEX,
  hasCapability,
  type Capability,
  type EffectiveRole,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import { spaceMembers, spaces, type SpaceRow } from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import {
  getSessionCookie,
  setSessionCookie,
  validateSession,
} from './session.js';
import { AppError } from '../errors.js';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function requireMultiTenant(env: Env): MiddlewareHandler<AppEnv> {
  return async (_c, next) => {
    if (env.CAIRN_MODE !== 'multi-tenant') {
      throw new AppError(
        403,
        'MULTI_TENANT_DISABLED',
        'Multi-tenant endpoints are disabled in single-tenant mode',
      );
    }
    await next();
  };
}

export function requireAuth(db: CairnDb, env: Env): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const rawToken = getSessionCookie(c);
    const validated = await validateSession(db, rawToken);
    if (!validated) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    if (validated.refreshed && rawToken) {
      setSessionCookie(c, rawToken, env);
    }

    c.set('user', validated.user);
    c.set('sessionId', validated.sessionId);
    await next();
  };
}

export function requireSuperAdmin(): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('user');
    if (!user?.isSuperAdmin) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Super-admin privileges are required for this action',
      );
    }
    await next();
  };
}

export async function findSpaceByIdentifier(
  db: CairnDb,
  identifier: string,
): Promise<SpaceRow | null> {
  if (UUID_REGEX.test(identifier)) {
    const rows = await db
      .select()
      .from(spaces)
      .where(eq(spaces.id, identifier))
      .limit(1);
    return rows[0] ?? null;
  }

  if (SPACE_SLUG_REGEX.test(identifier)) {
    const rows = await db
      .select()
      .from(spaces)
      .where(eq(spaces.slug, identifier))
      .limit(1);
    return rows[0] ?? null;
  }

  return null;
}

export function resolveSpace(db: CairnDb): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const user = c.get('user');
    if (!user) {
      throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
    }

    const spaceParam = c.req.param('space');
    if (!spaceParam) {
      throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
    }

    const space = await findSpaceByIdentifier(db, spaceParam);
    if (!space) {
      throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
    }

    let spaceRole: EffectiveRole;
    if (user.isSuperAdmin) {
      spaceRole = 'super_admin';
    } else {
      const memberships = await db
        .select({ role: spaceMembers.role })
        .from(spaceMembers)
        .where(
          and(
            eq(spaceMembers.spaceId, space.id),
            eq(spaceMembers.userId, user.id),
          ),
        )
        .limit(1);

      const membership = memberships[0];
      if (!membership) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'You do not have access to this space',
        );
      }
      spaceRole = membership.role as EffectiveRole;
    }

    if (
      space.status !== 'active' &&
      !user.isSuperAdmin &&
      MUTATING_METHODS.has(c.req.method.toUpperCase())
    ) {
      throw new AppError(
        403,
        'SPACE_SUSPENDED',
        'This space is currently suspended or archived',
      );
    }

    c.set('space', space);
    c.set('spaceRole', spaceRole);
    await next();
  };
}

export function requireSpaceRole(
  ...roles: EffectiveRole[]
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const spaceRole = c.get('spaceRole');
    if (
      !spaceRole ||
      (spaceRole !== 'super_admin' && !roles.includes(spaceRole))
    ) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'You do not have the required role for this action',
      );
    }
    await next();
  };
}

export function requireCapability(
  capability: Capability,
): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const spaceRole = c.get('spaceRole');
    const user = c.get('user');
    if (!hasCapability(spaceRole, capability, Boolean(user?.isSuperAdmin))) {
      throw new AppError(
        403,
        'FORBIDDEN',
        `Missing required capability: ${capability}`,
      );
    }
    await next();
  };
}
