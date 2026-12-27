import { Hono } from 'hono';
import { and, desc, eq, ilike, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  charityRegulatorSchema,
  getRegulatorLookupUrl,
  localeCodeSchema,
  spaceSlugSchema,
  validateCharityNumber,
  type CharityRegulator,
} from '@kist-cms/shared';
import type { KistDb } from '../db/index.js';
import {
  apiUsageMonthly,
  assets,
  auditLogs,
  entries,
  spaceInvites,
  spaceRequests,
  spaces,
} from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import type { EmailTransport } from '../auth/email.js';
import {
  UUID_REGEX,
  requireAuth,
  requireMultiTenant,
  requireSuperAdmin,
} from '../auth/rbac.js';
import { csrfProtection } from '../auth/csrf.js';
import { generateSecureToken, sha256Hex } from '../auth/session.js';
import { getCurrentYearMonth } from './quotas.js';
import {
  deprovisionKistSiteForSpace,
  provisionKistSiteForSpace,
  type DeprovisionKistSiteFn,
  type ProvisionKistSiteFn,
} from './sites-provision.js';
import type { StorageAdapter } from '../media/storage/types.js';
import { AppError, parseJsonBody } from '../errors.js';
import {
  assertNoNulBytesInQuery,
  noNulBytes,
  parseBoundedLimit,
  parseBoundedSkip,
} from '../utils/request-validation.js';

const createSpaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(140)
    .refine(noNulBytes, 'Must not contain NUL bytes'),
  slug: spaceSlugSchema,
  charityNumber: z
    .string()
    .trim()
    .max(64)
    .refine(noNulBytes, 'Must not contain NUL bytes')
    .optional()
    .nullable(),
  regulator: charityRegulatorSchema.optional().nullable(),
  defaultLocale: localeCodeSchema.default('en-GB'),
  locales: z.array(localeCodeSchema).min(1).max(20).optional(),
  quotaMaxEntries: z.number().int().positive().max(1_000_000).optional(),
  quotaMaxStorageBytes: z
    .number()
    .int()
    .positive()
    .max(100 * 1024 * 1024 * 1024)
    .optional(),
  quotaMaxApiRequestsMonthly: z
    .number()
    .int()
    .positive()
    .max(100_000_000)
    .optional(),
  initialAdminEmail: z
    .string()
    .trim()
    .email()
    .refine(noNulBytes, 'Must not contain NUL bytes')
    .optional(),
});

const patchSpaceSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2)
    .max(140)
    .refine(noNulBytes, 'Must not contain NUL bytes')
    .optional(),
  charityNumber: z
    .string()
    .trim()
    .max(64)
    .refine(noNulBytes, 'Must not contain NUL bytes')
    .optional()
    .nullable(),
  regulator: charityRegulatorSchema.optional().nullable(),
  status: z.enum(['active', 'suspended', 'archived']).optional(),
  quotaMaxEntries: z.number().int().positive().max(1_000_000).optional(),
  quotaMaxStorageBytes: z
    .number()
    .int()
    .positive()
    .max(100 * 1024 * 1024 * 1024)
    .optional(),
  quotaMaxApiRequestsMonthly: z
    .number()
    .int()
    .positive()
    .max(100_000_000)
    .optional(),
});

const approveRequestSchema = z
  .object({
    slug: spaceSlugSchema.optional(),
    quotaMaxEntries: z.number().int().positive().max(1_000_000).optional(),
    quotaMaxStorageBytes: z
      .number()
      .int()
      .positive()
      .max(100 * 1024 * 1024 * 1024)
      .optional(),
    quotaMaxApiRequestsMonthly: z
      .number()
      .int()
      .positive()
      .max(100_000_000)
      .optional(),
  })
  .optional();

const rejectRequestSchema = z.object({
  reason: z
    .string()
    .trim()
    .min(1)
    .max(1000)
    .refine(noNulBytes, 'Must not contain NUL bytes'),
});

function isSpaceSlugUniqueViolation(err: unknown): boolean {
  const candidates = [err, (err as { cause?: unknown } | null)?.cause];
  for (const candidate of candidates) {
    if (!candidate || typeof candidate !== 'object') continue;
    const pgErr = candidate as {
      code?: string;
      constraint?: string;
      detail?: string;
    };
    if (
      pgErr.code === '23505' &&
      (pgErr.constraint === 'spaces_slug_unique' ||
        pgErr.detail?.includes('(slug)='))
    ) {
      return true;
    }
  }
  return false;
}

export function createSuperAdminRoutes(deps: {
  db: KistDb;
  env: Env;
  email: EmailTransport;
  storage?: StorageAdapter;
  provisionKistSite?: ProvisionKistSiteFn;
  deprovisionKistSite?: DeprovisionKistSiteFn;
}) {
  const {
    db,
    env,
    email,
    storage,
    provisionKistSite = provisionKistSiteForSpace,
    deprovisionKistSite = deprovisionKistSiteForSpace,
  } = deps;
  const app = new Hono<AppEnv>();

  // Canonical middleware chain: multi-tenant -> auth -> CSRF -> super-admin
  app.use('*', requireMultiTenant(env));
  app.use('*', requireAuth(db, env));
  app.use('*', csrfProtection(env));
  app.use('*', requireSuperAdmin());

  // GET /api/admin/super/spaces
  app.get('/spaces', async (c) => {
    assertNoNulBytesInQuery(c.req.url);
    const status = c.req.query('status')?.trim();
    const q = c.req.query('q')?.trim();
    const limit = parseBoundedLimit(c.req.query('limit'), 50);
    const skip = parseBoundedSkip(c.req.query('skip'));

    const conditions = [];
    if (status && ['active', 'suspended', 'archived'].includes(status)) {
      conditions.push(eq(spaces.status, status));
    }
    if (q) {
      const pattern = `%${q}%`;
      conditions.push(
        or(
          ilike(spaces.name, pattern),
          ilike(spaces.slug, pattern),
          ilike(spaces.charityNumber, pattern),
        ),
      );
    }

    const whereClause =
      conditions.length > 0 ? and(...conditions) : undefined;

    const [spaceRows, totalRows] = await Promise.all([
      db
        .select()
        .from(spaces)
        .where(whereClause)
        .orderBy(desc(spaces.createdAt))
        .limit(limit)
        .offset(skip),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(spaces)
        .where(whereClause),
    ]);

    const yearMonth = getCurrentYearMonth();
    const items = await Promise.all(
      spaceRows.map(async (s) => {
        const [entryCountRows, assetCountRows, usageRows] = await Promise.all([
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(entries)
            .where(eq(entries.spaceId, s.id)),
          db
            .select({ count: sql<number>`count(*)::int` })
            .from(assets)
            .where(eq(assets.spaceId, s.id)),
          db
            .select({
              deliveryRequests: apiUsageMonthly.deliveryRequests,
              previewRequests: apiUsageMonthly.previewRequests,
            })
            .from(apiUsageMonthly)
            .where(
              and(
                eq(apiUsageMonthly.spaceId, s.id),
                eq(apiUsageMonthly.yearMonth, yearMonth),
              ),
            )
            .limit(1),
        ]);

        const apiUsage = usageRows[0];
        return {
          ...s,
          entryCount: entryCountRows[0]?.count ?? 0,
          assetCount: assetCountRows[0]?.count ?? 0,
          currentMonthApiRequests: apiUsage
            ? apiUsage.deliveryRequests + apiUsage.previewRequests
            : 0,
        };
      }),
    );

    return c.json({
      items,
      total: totalRows[0]?.count ?? 0,
      limit,
      skip,
    });
  });

  // POST /api/admin/super/spaces
  app.post('/spaces', async (c) => {
    const actor = c.get('user')!;
    const body = await parseJsonBody(c, createSpaceSchema);

    let normalizedCharityNumber: string | null = body.charityNumber ?? null;
    if (body.regulator && body.charityNumber) {
      const check = validateCharityNumber(body.regulator, body.charityNumber);
      if (!check.valid) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          check.error ?? 'Invalid charity registration number',
        );
      }
      normalizedCharityNumber = check.normalized;
    }

    const locales = body.locales
      ? Array.from(new Set([body.defaultLocale, ...body.locales]))
      : [body.defaultLocale];

    const existing = await db
      .select({ id: spaces.id })
      .from(spaces)
      .where(eq(spaces.slug, body.slug))
      .limit(1);
    if (existing[0]) {
      throw new AppError(
        409,
        'SLUG_ALREADY_TAKEN',
        `Space slug "${body.slug}" is already in use`,
      );
    }

    let result;
    try {
      result = await db.transaction(async (tx) => {
        const insertedSpaces = await tx
          .insert(spaces)
          .values({
            name: body.name,
            slug: body.slug,
            charityNumber: normalizedCharityNumber,
            regulator: body.regulator ?? null,
            defaultLocale: body.defaultLocale,
            locales,
            status: 'active',
            ...(body.quotaMaxEntries !== undefined
              ? { quotaMaxEntries: body.quotaMaxEntries }
              : {}),
            ...(body.quotaMaxStorageBytes !== undefined
              ? { quotaMaxStorageBytes: body.quotaMaxStorageBytes }
              : {}),
            ...(body.quotaMaxApiRequestsMonthly !== undefined
              ? { quotaMaxApiRequestsMonthly: body.quotaMaxApiRequestsMonthly }
              : {}),
          })
          .returning();

        const space = insertedSpaces[0]!;
        let invite: {
          id: string;
          email: string;
          role: string;
          token: string;
          inviteUrl: string;
          expiresAt: string;
        } | null = null;

        if (body.initialAdminEmail) {
          const inviteEmail = body.initialAdminEmail.toLowerCase();
          const rawToken = generateSecureToken(32);
          const tokenHash = sha256Hex(rawToken);
          const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

          const insertedInvites = await tx
            .insert(spaceInvites)
            .values({
              spaceId: space.id,
              email: inviteEmail,
              role: 'admin',
              tokenHash,
              invitedBy: actor.id,
              expiresAt,
            })
            .returning();

          const inviteRow = insertedInvites[0]!;
          const inviteUrl = `${env.APP_URL}/invite/${encodeURIComponent(rawToken)}`;
          invite = {
            id: inviteRow.id,
            email: inviteEmail,
            role: inviteRow.role,
            token: rawToken,
            inviteUrl,
            expiresAt: inviteRow.expiresAt.toISOString(),
          };
        }

        await tx.insert(auditLogs).values({
          spaceId: space.id,
          actorUserId: actor.id,
          action: 'super.space.created',
          targetType: 'space',
          targetId: space.id,
          metadata: { slug: space.slug, name: space.name },
        });

        return { space, invite };
      });
    } catch (err) {
      if (isSpaceSlugUniqueViolation(err)) {
        throw new AppError(
          409,
          'SLUG_ALREADY_TAKEN',
          `Space slug "${body.slug}" is already in use`,
        );
      }
      throw err;
    }

    if (result.invite) {
      await email
        .send({
          to: result.invite.email,
          subject: `You're invited to administer ${result.space.name} on Kist CMS`,
          url: result.invite.inviteUrl,
          text: `Your charity space "${result.space.name}" is ready on Kist CMS.\n\nAccept your admin invitation here (expires ${result.invite.expiresAt}):\n${result.invite.inviteUrl}`,
          metadata: {
            kind: 'space_invite',
            spaceId: result.space.id,
            token: result.invite.token,
          },
        })
        .catch((err) => {
          console.error('[kist:email] Failed sending space invite:', err);
        });
    }

    return c.json(
      result.invite
        ? { space: result.space, invite: result.invite }
        : { space: result.space },
      201,
    );
  });

  // PATCH /api/admin/super/spaces/:spaceId
  app.patch('/spaces/:spaceId', async (c) => {
    const actor = c.get('user')!;
    const spaceId = c.req.param('spaceId');
    if (!UUID_REGEX.test(spaceId)) {
      throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
    }

    const body = await parseJsonBody(c, patchSpaceSchema);

    const existingRows = await db
      .select()
      .from(spaces)
      .where(eq(spaces.id, spaceId))
      .limit(1);
    const existing = existingRows[0];
    if (!existing) {
      throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
    }

    const nextRegulator = (
      body.regulator !== undefined ? body.regulator : existing.regulator
    ) as CharityRegulator | null;
    let nextCharityNumber =
      body.charityNumber !== undefined
        ? body.charityNumber
        : existing.charityNumber;

    if (nextRegulator && nextCharityNumber) {
      const check = validateCharityNumber(nextRegulator, nextCharityNumber);
      if (!check.valid) {
        throw new AppError(
          422,
          'VALIDATION_ERROR',
          check.error ?? 'Invalid charity registration number',
        );
      }
      nextCharityNumber = check.normalized;
    }

    const updatedRows = await db
      .update(spaces)
      .set({
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.charityNumber !== undefined
          ? { charityNumber: nextCharityNumber }
          : {}),
        ...(body.regulator !== undefined ? { regulator: body.regulator } : {}),
        ...(body.status !== undefined ? { status: body.status } : {}),
        ...(body.quotaMaxEntries !== undefined
          ? { quotaMaxEntries: body.quotaMaxEntries }
          : {}),
        ...(body.quotaMaxStorageBytes !== undefined
          ? { quotaMaxStorageBytes: body.quotaMaxStorageBytes }
          : {}),
        ...(body.quotaMaxApiRequestsMonthly !== undefined
          ? { quotaMaxApiRequestsMonthly: body.quotaMaxApiRequestsMonthly }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(spaces.id, spaceId))
      .returning();

    const updated = updatedRows[0]!;
    await db.insert(auditLogs).values({
      spaceId: updated.id,
      actorUserId: actor.id,
      action: 'super.space.updated',
      targetType: 'space',
      targetId: updated.id,
      metadata: body as Record<string, unknown>,
    });

    return c.json({ space: updated });
  });

  // DELETE /api/admin/super/spaces/:spaceId
  app.delete('/spaces/:spaceId', async (c) => {
    const actor = c.get('user')!;
    const spaceId = c.req.param('spaceId');
    if (!UUID_REGEX.test(spaceId)) {
      throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
    }

    const deleted = await db.transaction(async (tx) => {
      const existingRows = await tx
        .select()
        .from(spaces)
        .where(eq(spaces.id, spaceId))
        .limit(1);
      const existing = existingRows[0];
      if (!existing) {
        throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
      }

      const assetRows = await tx
        .select({ storageKey: assets.storageKey })
        .from(assets)
        .where(eq(assets.spaceId, spaceId));

      const deletedRows = await tx
        .delete(spaces)
        .where(eq(spaces.id, spaceId))
        .returning();
      const deletedSpace = deletedRows[0];
      if (!deletedSpace) {
        throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
      }

      await tx.insert(auditLogs).values({
        spaceId: null,
        actorUserId: actor.id,
        action: 'super.space.deleted',
        targetType: 'space',
        targetId: deletedSpace.id,
        metadata: {
          slug: deletedSpace.slug,
          name: deletedSpace.name,
          deletedAssetCount: assetRows.length,
        },
      });

      return {
        space: deletedSpace,
        assetStorageKeys: assetRows.map((row) => row.storageKey),
      };
    });

    // Best-effort cleanup of stored media blobs after transaction commit
    if (storage && deleted.assetStorageKeys.length > 0) {
      const BATCH_SIZE = 10;
      for (let i = 0; i < deleted.assetStorageKeys.length; i += BATCH_SIZE) {
        const batch = deleted.assetStorageKeys.slice(i, i + BATCH_SIZE);
        await Promise.all(
          batch.map((storageKey) =>
            storage.delete(storageKey).catch((err) => {
              console.warn(
                `[kist:media] Failed to delete storage blob ${storageKey} during space deletion:`,
                err,
              );
            }),
          ),
        );
      }
    }

    // Best-effort deprovisioning of any hosted Kist Site
    const siteDeprovision = await deprovisionKistSite({
      env,
      space: deleted.space,
    }).catch((err) => {
      console.error(
        '[kist:sites] Unexpected error deprovisioning Kist Site:',
        err,
      );
      return {
        deprovisioned: false,
        error: err instanceof Error ? err.message : String(err),
      };
    });

    return c.json({
      deleted: true,
      id: deleted.space.id,
      slug: deleted.space.slug,
      kistSiteDeprovisioned: siteDeprovision.deprovisioned,
    });
  });

  // GET /api/admin/super/space-requests
  app.get('/space-requests', async (c) => {
    assertNoNulBytesInQuery(c.req.url);
    const status = c.req.query('status')?.trim();
    const limit = parseBoundedLimit(c.req.query('limit'), 50);
    const skip = parseBoundedSkip(c.req.query('skip'));

    const whereClause =
      status && ['pending', 'approved', 'rejected'].includes(status)
        ? eq(spaceRequests.status, status)
        : undefined;

    const [rows, totalRows] = await Promise.all([
      db
        .select()
        .from(spaceRequests)
        .where(whereClause)
        .orderBy(desc(spaceRequests.createdAt))
        .limit(limit)
        .offset(skip),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(spaceRequests)
        .where(whereClause),
    ]);

    const items = rows.map((row) => ({
      ...row,
      regulatorLookupUrl: getRegulatorLookupUrl(
        row.regulator as CharityRegulator,
        row.charityNumber,
      ),
    }));

    return c.json({
      items,
      total: totalRows[0]?.count ?? 0,
      limit,
      skip,
    });
  });

  // POST /api/admin/super/space-requests/:id/approve
  app.post('/space-requests/:id/approve', async (c) => {
    const actor = c.get('user')!;
    const requestId = c.req.param('id');
    if (!UUID_REGEX.test(requestId)) {
      throw new AppError(404, 'NOT_FOUND', 'Space request not found');
    }

    let body: z.infer<typeof approveRequestSchema> = undefined;
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let parsedJson: unknown;
      try {
        parsedJson = JSON.parse(rawText);
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON');
      }
      body = approveRequestSchema.parse(parsedJson);
    }

    let result;
    try {
      result = await db.transaction(async (tx) => {
        const lockedRows = await tx.execute<{
          id: string;
          charity_name: string;
          requested_slug: string;
          charity_number: string;
          regulator: string;
          contact_name: string;
          contact_email: string;
          status: string;
        }>(
          sql`SELECT id, charity_name, requested_slug, charity_number, regulator, contact_name, contact_email, status
              FROM space_requests
              WHERE id = ${requestId}
              FOR UPDATE`,
        );

        const reqRow = lockedRows.rows[0];
        if (!reqRow) {
          throw new AppError(404, 'NOT_FOUND', 'Space request not found');
        }
        if (reqRow.status !== 'pending') {
          throw new AppError(
            409,
            'REQUEST_ALREADY_REVIEWED',
            `Space request has already been ${reqRow.status}`,
          );
        }

        const finalSlug = body?.slug ?? reqRow.requested_slug;
        const slugConflict = await tx
          .select({ id: spaces.id })
          .from(spaces)
          .where(eq(spaces.slug, finalSlug))
          .limit(1);

        if (slugConflict[0]) {
          throw new AppError(
            409,
            'SLUG_ALREADY_TAKEN',
            `Space slug "${finalSlug}" is already taken`,
          );
        }

        const insertedSpaces = await tx
          .insert(spaces)
          .values({
            slug: finalSlug,
            name: reqRow.charity_name,
            charityNumber: reqRow.charity_number,
            regulator: reqRow.regulator,
            defaultLocale: 'en-GB',
            locales: ['en-GB'],
            status: 'active',
            ...(body?.quotaMaxEntries !== undefined
              ? { quotaMaxEntries: body.quotaMaxEntries }
              : {}),
            ...(body?.quotaMaxStorageBytes !== undefined
              ? { quotaMaxStorageBytes: body.quotaMaxStorageBytes }
              : {}),
            ...(body?.quotaMaxApiRequestsMonthly !== undefined
              ? { quotaMaxApiRequestsMonthly: body.quotaMaxApiRequestsMonthly }
              : {}),
          })
          .returning();

        const space = insertedSpaces[0]!;
        const rawToken = generateSecureToken(32);
        const tokenHash = sha256Hex(rawToken);
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 7 * 24 * 60 * 60 * 1000);

        const insertedInvites = await tx
          .insert(spaceInvites)
          .values({
            spaceId: space.id,
            email: reqRow.contact_email.toLowerCase(),
            role: 'admin',
            tokenHash,
            invitedBy: actor.id,
            expiresAt,
          })
          .returning();

        const inviteRow = insertedInvites[0]!;
        const updatedRequests = await tx
          .update(spaceRequests)
          .set({
            status: 'approved',
            reviewedBy: actor.id,
            reviewedAt: now,
            provisionedSpaceId: space.id,
          })
          .where(eq(spaceRequests.id, requestId))
          .returning();

        await tx.insert(auditLogs).values({
          spaceId: space.id,
          actorUserId: actor.id,
          action: 'super.space_request.approved',
          targetType: 'space_request',
          targetId: requestId,
          metadata: {
            provisionedSpaceId: space.id,
            slug: space.slug,
            contactEmail: reqRow.contact_email,
          },
        });

        const inviteUrl = `${env.APP_URL}/invite/${encodeURIComponent(rawToken)}`;
        return {
          request: updatedRequests[0]!,
          space,
          invite: {
            id: inviteRow.id,
            email: reqRow.contact_email.toLowerCase(),
            role: inviteRow.role,
            token: rawToken,
            inviteUrl,
            expiresAt: inviteRow.expiresAt.toISOString(),
          },
        };
      });
    } catch (err) {
      if (isSpaceSlugUniqueViolation(err)) {
        throw new AppError(
          409,
          'SLUG_ALREADY_TAKEN',
          'Requested space slug is already taken',
        );
      }
      throw err;
    }

    await email
      .send({
        to: result.invite.email,
        subject: `Approved: ${result.space.name} space on Kist CMS`,
        url: result.invite.inviteUrl,
        text: `Your charity space request for "${result.space.name}" has been approved!\n\nAccept your admin invitation to get started (valid for 7 days):\n${result.invite.inviteUrl}`,
        metadata: {
          kind: 'space_request_approved',
          spaceId: result.space.id,
          token: result.invite.token,
        },
      })
      .catch((err) => {
        console.error('[kist:email] Failed sending approval email:', err);
      });

    await provisionKistSite({
      db,
      env,
      space: result.space,
      actorUserId: actor.id,
    }).catch((err) => {
      console.error(
        '[kist:sites] Unexpected error provisioning Kist Site:',
        err,
      );
    });

    return c.json(result);
  });

  // POST /api/admin/super/space-requests/:id/reject
  app.post('/space-requests/:id/reject', async (c) => {
    const actor = c.get('user')!;
    const requestId = c.req.param('id');
    if (!UUID_REGEX.test(requestId)) {
      throw new AppError(404, 'NOT_FOUND', 'Space request not found');
    }

    const body = await parseJsonBody(c, rejectRequestSchema);

    const updatedRequest = await db.transaction(async (tx) => {
      const locked = await tx.execute<{ id: string; status: string }>(
        sql`SELECT id, status FROM space_requests WHERE id = ${requestId} FOR UPDATE`,
      );
      const reqRow = locked.rows[0];
      if (!reqRow) {
        throw new AppError(404, 'NOT_FOUND', 'Space request not found');
      }
      if (reqRow.status !== 'pending') {
        throw new AppError(
          409,
          'REQUEST_ALREADY_REVIEWED',
          `Space request has already been ${reqRow.status}`,
        );
      }

      const now = new Date();
      const rows = await tx
        .update(spaceRequests)
        .set({
          status: 'rejected',
          reviewedBy: actor.id,
          reviewedAt: now,
          rejectionReason: body.reason,
        })
        .where(eq(spaceRequests.id, requestId))
        .returning();

      await tx.insert(auditLogs).values({
        spaceId: null,
        actorUserId: actor.id,
        action: 'super.space_request.rejected',
        targetType: 'space_request',
        targetId: requestId,
        metadata: { reason: body.reason },
      });

      return rows[0]!;
    });

    return c.json({ request: updatedRequest });
  });

  return app;
}
