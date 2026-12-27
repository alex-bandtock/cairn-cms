import type { MiddlewareHandler } from 'hono';
import { and, eq } from 'drizzle-orm';
import {
  SPACE_SLUG_REGEX,
  hasCapability,
  type Capability,
  type EffectiveRole,
} from '@kist-cms/shared';
import type { KistDb } from '../db/index.js';
import { spaceMembers, spaces, users, type SpaceRow } from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import {
  getSessionCookie,
  setSessionCookie,
  validateSession,
} from './session.js';
import {
  KIST_SITES_ACTOR_HEADER,
  verifyKistSitesActorHeader,
} from './sites-handoff.js';
import { AppError } from '../errors.js';

export const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export function requireMultiTenant(env: Env): MiddlewareHandler<AppEnv> {
  return async (_c, next) => {
    if (env.KIST_MODE !== 'multi-tenant') {
      throw new AppError(
        403,
        'MULTI_TENANT_DISABLED',
        'Multi-tenant endpoints are disabled in single-tenant mode',
      );
    }
    await next();
  };
}

export function requireAuth(db: KistDb, env: Env): MiddlewareHandler<AppEnv> {
  return async (c, next) => {
    const rawToken = getSessionCookie(c);
    if (rawToken) {
      const validated = await validateSession(db, rawToken);
      if (!validated) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
      }

      if (validated.refreshed) {
        setSessionCookie(c, rawToken, env);
      }

      c.set('user', validated.user);
      c.set('sessionId', validated.sessionId);
      c.set('authMethod', 'session');
      await next();
      return;
    }

    // Delegated server-to-server authentication from Kist Sites Editor
    const actorHeader = c.req.header(KIST_SITES_ACTOR_HEADER);
    if (actorHeader && env.KIST_SITES_SSO_SECRET) {
      const spaceParam = c.req.param('space');
      const actor = verifyKistSitesActorHeader(
        actorHeader,
        env.KIST_SITES_SSO_SECRET,
        spaceParam,
      );
      if (!actor) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Invalid or expired delegated actor token');
      }
      if (!UUID_REGEX.test(actor.userId)) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Invalid delegated actor user ID');
      }
      const rows = await db
        .select()
        .from(users)
        .where(eq(users.id, actor.userId))
        .limit(1);
      const user = rows[0];
      if (!user) {
        throw new AppError(401, 'UNAUTHENTICATED', 'Delegated actor user not found');
      }
      c.set('user', user);
      c.set('authMethod', 'sites_actor');
      await next();
      return;
    }

    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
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
  db: KistDb,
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

export function resolveSpace(db: KistDb): MiddlewareHandler<AppEnv> {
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
