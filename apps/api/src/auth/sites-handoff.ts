import crypto from 'node:crypto';
import type { Context } from 'hono';
import { and, eq } from 'drizzle-orm';
import { z } from 'zod';
import type { KistDb } from '../db/index.js';
import { spaceMembers } from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import { assertCsrfValid } from './csrf.js';
import { findSpaceByIdentifier } from './rbac.js';
import { getUserSpaces } from '../tenancy/bootstrap.js';
import { AppError } from '../errors.js';
import { noNulBytes } from '../utils/request-validation.js';

export const KIST_SITES_HANDOFF_TTL_SECONDS = 60;

export type KistSitesHandoffRole = 'admin' | 'super_admin';

export interface KistSitesHandoffPayload {
  userId: string;
  email: string;
  spaceId: string;
  spaceSlug: string;
  role: KistSitesHandoffRole;
  iat: number;
  exp: number;
  jti: string;
}

export interface CreateKistSitesHandoffPayloadInput {
  userId: string;
  email: string;
  spaceId: string;
  spaceSlug: string;
  role: KistSitesHandoffRole;
  nowMs?: number;
  ttlSeconds?: number;
  jti?: string;
}

const sitesHandoffBodySchema = z
  .object({
    spaceSlug: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(noNulBytes, 'Must not contain NUL bytes')
      .optional(),
    spaceId: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(noNulBytes, 'Must not contain NUL bytes')
      .optional(),
  })
  .optional();

export function createKistSitesHandoffPayload(
  input: CreateKistSitesHandoffPayloadInput,
): KistSitesHandoffPayload {
  const iat = Math.floor((input.nowMs ?? Date.now()) / 1000);
  const exp = iat + (input.ttlSeconds ?? KIST_SITES_HANDOFF_TTL_SECONDS);
  const jti = input.jti ?? crypto.randomUUID();
  return {
    userId: input.userId,
    email: input.email,
    spaceId: input.spaceId,
    spaceSlug: input.spaceSlug,
    role: input.role,
    iat,
    exp,
    jti,
  };
}

export function signKistSitesHandoffToken(
  payload: KistSitesHandoffPayload,
  secret: string,
): string {
  const encodedPayload = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  );
  const signature = crypto
    .createHmac('sha256', secret)
    .update(encodedPayload, 'utf8')
    .digest('base64url');
  return `${encodedPayload}.${signature}`;
}

export function isKistSitesSsoConfigured(env: Env): boolean {
  return Boolean(env.KIST_SITES_URL && env.KIST_SITES_SSO_SECRET);
}

export async function handleSitesHandoff(
  c: Context<AppEnv>,
  deps: { db: KistDb; env: Env },
) {
  const { db, env } = deps;
  const user = c.get('user');
  if (!user) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  }

  assertCsrfValid(c, env);

  if (!env.KIST_SITES_URL || !env.KIST_SITES_SSO_SECRET) {
    throw new AppError(
      501,
      'NOT_CONFIGURED',
      'Kist Sites SSO handoff is not configured.',
    );
  }

  let body: z.infer<typeof sitesHandoffBodySchema> = undefined;
  const rawText = await c.req.text();
  if (rawText.trim().length > 0) {
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON');
    }
    body = sitesHandoffBodySchema.parse(parsedJson);
  }

  const identifier = body?.spaceSlug || body?.spaceId;

  let targetSpace: { id: string; slug: string };
  let role: KistSitesHandoffRole;

  if (identifier) {
    const space = await findSpaceByIdentifier(db, identifier);
    if (!space) {
      throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
    }

    if (user.isSuperAdmin) {
      role = 'super_admin';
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
      if (!membership || membership.role !== 'admin') {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Only space administrators can access Kist Sites',
        );
      }

      if (space.status !== 'active') {
        throw new AppError(
          403,
          'SPACE_SUSPENDED',
          'This space is currently suspended or archived',
        );
      }
      role = 'admin';
    }

    targetSpace = { id: space.id, slug: space.slug };
  } else {
    const userSpaces = await getUserSpaces(db, user);
    if (userSpaces.length === 0) {
      throw new AppError(
        404,
        'SPACE_NOT_FOUND',
        'No accessible space found for Kist Sites handoff',
      );
    }

    const adminSpaces = userSpaces.filter(
      (s) => user.isSuperAdmin || s.role === 'admin',
    );
    if (adminSpaces.length === 0) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only space administrators can access Kist Sites',
      );
    }

    const activeAdminSpaces = adminSpaces.filter((s) => s.status === 'active');
    if (!user.isSuperAdmin && activeAdminSpaces.length === 0) {
      throw new AppError(
        403,
        'SPACE_SUSPENDED',
        'This space is currently suspended or archived',
      );
    }

    const candidateSpaces =
      activeAdminSpaces.length > 0 ? activeAdminSpaces : adminSpaces;
    const preferred =
      candidateSpaces.find((s) => s.slug === env.DEFAULT_SPACE_SLUG) ??
      candidateSpaces[0]!;

    targetSpace = { id: preferred.id, slug: preferred.slug };
    role = user.isSuperAdmin ? 'super_admin' : 'admin';
  }

  const payload = createKistSitesHandoffPayload({
    userId: user.id,
    email: user.email,
    spaceId: targetSpace.id,
    spaceSlug: targetSpace.slug,
    role,
  });

  const token = signKistSitesHandoffToken(payload, env.KIST_SITES_SSO_SECRET);
  const url = `${env.KIST_SITES_URL}/auth/handoff?token=${encodeURIComponent(token)}`;

  c.header('Cache-Control', 'no-store');
  return c.json({
    url,
    expiresAt: new Date(payload.exp * 1000).toISOString(),
  });
}
