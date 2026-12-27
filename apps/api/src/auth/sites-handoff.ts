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
export const KIST_SITES_ACTOR_HEADER = 'x-kist-sites-actor';
export const KIST_SITES_ACTOR_TTL_SECONDS = 30;

export type KistSitesHandoffRole = 'editor' | 'admin' | 'super_admin';

export interface KistSitesActorPayload {
  userId: string;
  email: string;
  spaceSlug: string;
  role: KistSitesHandoffRole;
  iat: number;
  exp: number;
}

export function signKistSitesActorHeader(
  payload: KistSitesActorPayload,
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

export function verifyKistSitesActorHeader(
  headerValue: string | undefined | null,
  secret: string,
  expectedSpaceParam?: string | null,
  nowSec = Math.floor(Date.now() / 1000),
): KistSitesActorPayload | null {
  if (!headerValue || typeof headerValue !== 'string') return null;
  const trimmed = headerValue.trim();
  const dot = trimmed.indexOf('.');
  if (dot <= 0 || dot === trimmed.length - 1) return null;

  const encoded = trimmed.slice(0, dot);
  const providedSig = trimmed.slice(dot + 1);
  const expectedSig = crypto
    .createHmac('sha256', secret)
    .update(encoded, 'utf8')
    .digest('base64url');

  const a = Buffer.from(providedSig, 'utf8');
  const b = Buffer.from(expectedSig, 'utf8');
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
    return null;
  }

  let parsed: Partial<KistSitesActorPayload>;
  try {
    parsed = JSON.parse(
      Buffer.from(encoded, 'base64url').toString('utf8'),
    ) as Partial<KistSitesActorPayload>;
  } catch {
    return null;
  }

  if (
    typeof parsed.userId !== 'string' ||
    !parsed.userId.trim() ||
    typeof parsed.email !== 'string' ||
    !parsed.email.trim() ||
    typeof parsed.spaceSlug !== 'string' ||
    !parsed.spaceSlug.trim() ||
    (parsed.role !== 'editor' &&
      parsed.role !== 'admin' &&
      parsed.role !== 'super_admin') ||
    typeof parsed.iat !== 'number' ||
    typeof parsed.exp !== 'number'
  ) {
    return null;
  }

  if (!Number.isFinite(parsed.iat) || !Number.isFinite(parsed.exp)) {
    return null;
  }
  if (parsed.exp <= nowSec) return null;
  if (parsed.exp - parsed.iat <= 0 || parsed.exp - parsed.iat > 60) return null;
  // Reject tokens minted too far in the future (clock skew tolerance 10s)
  if (parsed.iat > nowSec + 10) return null;

  if (expectedSpaceParam && parsed.spaceSlug !== expectedSpaceParam) {
    return null;
  }

  return parsed as KistSitesActorPayload;
}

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
      if (!membership || (membership.role !== 'admin' && membership.role !== 'editor')) {
        throw new AppError(
          403,
          'FORBIDDEN',
          'Only space administrators and editors can access Kist Sites',
        );
      }

      if (space.status !== 'active') {
        throw new AppError(
          403,
          'SPACE_SUSPENDED',
          'This space is currently suspended or archived',
        );
      }
      role = membership.role;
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

    const eligibleSpaces = userSpaces.filter(
      (s) => user.isSuperAdmin || s.role === 'admin' || s.role === 'editor',
    );
    if (eligibleSpaces.length === 0) {
      throw new AppError(
        403,
        'FORBIDDEN',
        'Only space administrators and editors can access Kist Sites',
      );
    }

    const activeEligibleSpaces = eligibleSpaces.filter((s) => s.status === 'active');
    if (!user.isSuperAdmin && activeEligibleSpaces.length === 0) {
      throw new AppError(
        403,
        'SPACE_SUSPENDED',
        'This space is currently suspended or archived',
      );
    }

    const candidateSpaces =
      activeEligibleSpaces.length > 0 ? activeEligibleSpaces : eligibleSpaces;
    const preferred =
      candidateSpaces.find((s) => s.slug === env.DEFAULT_SPACE_SLUG) ??
      candidateSpaces[0]!;

    targetSpace = { id: preferred.id, slug: preferred.slug };
    role = user.isSuperAdmin
      ? 'super_admin'
      : preferred.role === 'admin'
        ? 'admin'
        : 'editor';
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

interface SitesStatusCacheEntry {
  hosted: boolean;
  siteUrl: string | null;
  expiresAtMs: number;
}

const SITES_STATUS_CACHE_TTL_MS = 30_000;
const sitesStatusCache = new Map<string, SitesStatusCacheEntry>();

export function clearSitesStatusCache(): void {
  sitesStatusCache.clear();
}

export async function handleSitesStatus(
  c: Context<AppEnv>,
  deps: { db: KistDb; env: Env; fetchImpl?: typeof fetch },
) {
  const { db, env } = deps;
  const fetchFn = deps.fetchImpl ?? fetch;
  const user = c.get('user');
  if (!user) {
    throw new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
  }

  c.header('Cache-Control', 'no-store');

  if (!isKistSitesSsoConfigured(env)) {
    return c.json({ enabled: false, hosted: false, siteUrl: null });
  }

  const spaceSlug = c.req.query('spaceSlug')?.trim();
  if (!spaceSlug) {
    throw new AppError(400, 'BAD_REQUEST', 'spaceSlug query parameter is required');
  }

  const space = await findSpaceByIdentifier(db, spaceSlug);
  if (!space) {
    throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
  }

  if (!user.isSuperAdmin) {
    const memberships = await db
      .select({ role: spaceMembers.role })
      .from(spaceMembers)
      .where(
        and(eq(spaceMembers.spaceId, space.id), eq(spaceMembers.userId, user.id)),
      )
      .limit(1);
    const membership = memberships[0];
    if (!membership || (membership.role !== 'admin' && membership.role !== 'editor')) {
      return c.json({ enabled: true, hosted: false, siteUrl: null });
    }
  }

  // If provisioning secret is not configured, fall back to enabled=true, hosted=true
  if (!env.KIST_SITES_PROVISION_SECRET) {
    return c.json({ enabled: true, hosted: true, siteUrl: null });
  }

  const now = Date.now();
  const cached = sitesStatusCache.get(space.slug);
  if (cached && cached.expiresAtMs > now) {
    return c.json({ enabled: true, hosted: cached.hosted, siteUrl: cached.siteUrl });
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 3_000);
  try {
    const baseUrl = env.KIST_SITES_URL!.replace(/\/+$/, '');
    const res = await fetchFn(
      `${baseUrl}/api/v1/provision/${encodeURIComponent(space.slug)}`,
      {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${env.KIST_SITES_PROVISION_SECRET}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      },
    );
    if (!res.ok) {
      return c.json({ enabled: true, hosted: false, siteUrl: null });
    }
    const data = (await res.json()) as {
      hosted?: boolean;
      site?: { url?: string | null } | null;
    };
    const hosted = Boolean(data?.hosted);
    const siteUrl = typeof data?.site?.url === 'string' ? data.site.url : null;
    sitesStatusCache.set(space.slug, {
      hosted,
      siteUrl,
      expiresAtMs: now + SITES_STATUS_CACHE_TTL_MS,
    });
    return c.json({ enabled: true, hosted, siteUrl });
  } catch {
    return c.json({ enabled: true, hosted: false, siteUrl: null });
  } finally {
    clearTimeout(timer);
  }
}

