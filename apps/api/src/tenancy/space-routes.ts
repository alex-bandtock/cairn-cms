import { Hono } from 'hono';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  charityRegulatorSchema,
  localeCodeSchema,
  spaceRoleSchema,
  validateCharityNumber,
  type CharityRegulator,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import {
  auditLogs,
  spaceInvites,
  spaceMembers,
  spaces,
  users,
} from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import type { EmailTransport } from '../auth/email.js';
import {
  UUID_REGEX,
  requireCapability,
} from '../auth/rbac.js';
import { generateSecureToken, sha256Hex } from '../auth/session.js';
import { getSpaceUsageStats } from './quotas.js';
import { AppError, parseJsonBody } from '../errors.js';
import { noNulBytes } from '../utils/request-validation.js';

const patchSpaceSettingsSchema = z
  .object({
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
    previewUrl: z
      .string()
      .trim()
      .url()
      .refine(noNulBytes, 'Must not contain NUL bytes')
      .refine((v) => v.startsWith('http://') || v.startsWith('https://'), {
        message: 'Preview URL must use http:// or https://',
      })
      .optional()
      .nullable(),
    defaultLocale: localeCodeSchema.optional(),
    locales: z.array(localeCodeSchema).min(1).max(20).optional(),
  })
  .strict();

const patchMemberRoleSchema = z.object({
  role: spaceRoleSchema,
});

const createInviteSchema = z.object({
  email: z
    .string()
    .trim()
    .email()
    .refine(noNulBytes, 'Must not contain NUL bytes')
    .optional()
    .nullable(),
  role: spaceRoleSchema,
  expiresInDays: z.number().int().min(1).max(30).default(7),
});

export function createSpaceAdminRoutes(deps: {
  db: CairnDb;
  env: Env;
  email: EmailTransport;
}) {
  const { db, env, email } = deps;
  const app = new Hono<AppEnv>();

  // GET /api/admin/spaces/:space
  app.get('/', requireCapability('space.read'), async (c) => {
    const space = c.get('space')!;
    const role = c.get('spaceRole')!;
    return c.json({ space, role });
  });

  // PATCH /api/admin/spaces/:space
  app.patch('/', requireCapability('space.manage'), async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const body = await parseJsonBody(c, patchSpaceSettingsSchema);

    const nextLocales = body.locales
      ? Array.from(new Set(body.locales))
      : space.locales;
    const nextDefaultLocale = body.defaultLocale ?? space.defaultLocale;

    if (!nextLocales.includes(nextDefaultLocale)) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        `defaultLocale "${nextDefaultLocale}" must be included in locales`,
      );
    }

    const nextRegulator = (
      body.regulator !== undefined ? body.regulator : space.regulator
    ) as CharityRegulator | null;
    let nextCharityNumber =
      body.charityNumber !== undefined
        ? body.charityNumber
        : space.charityNumber;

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
        ...(body.previewUrl !== undefined
          ? { previewUrl: body.previewUrl }
          : {}),
        defaultLocale: nextDefaultLocale,
        locales: nextLocales,
        updatedAt: new Date(),
      })
      .where(eq(spaces.id, space.id))
      .returning();

    const updated = updatedRows[0]!;
    await db.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId: actor.id,
      action: 'space.settings.updated',
      targetType: 'space',
      targetId: space.id,
      metadata: body as Record<string, unknown>,
    });

    return c.json({ space: updated });
  });

  // GET /api/admin/spaces/:space/stats
  app.get('/stats', requireCapability('space.read'), async (c) => {
    const space = c.get('space')!;
    const stats = await getSpaceUsageStats(db, space);
    return c.json(stats);
  });

  // GET /api/admin/spaces/:space/members
  app.get('/members', requireCapability('members.manage'), async (c) => {
    const space = c.get('space')!;
    const rows = await db
      .select({
        userId: users.id,
        email: users.email,
        name: users.name,
        avatarUrl: users.avatarUrl,
        isSuperAdmin: users.isSuperAdmin,
        role: spaceMembers.role,
        joinedAt: spaceMembers.createdAt,
      })
      .from(spaceMembers)
      .innerJoin(users, eq(spaceMembers.userId, users.id))
      .where(eq(spaceMembers.spaceId, space.id))
      .orderBy(asc(spaceMembers.createdAt));

    return c.json({
      items: rows.map((r) => ({
        ...r,
        joinedAt: r.joinedAt.toISOString(),
      })),
    });
  });

  // PATCH /api/admin/spaces/:space/members/:userId
  app.patch(
    '/members/:userId',
    requireCapability('members.manage'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const targetUserId = c.req.param('userId');
      if (!UUID_REGEX.test(targetUserId)) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'Space member not found');
      }

      const body = await parseJsonBody(c, patchMemberRoleSchema);

      const updated = await db.transaction(async (tx) => {
        // Serialize admin role changes per space to prevent concurrent last-admin TOCTOU
        await tx.execute(
          sql`SELECT id FROM spaces WHERE id = ${space.id} FOR UPDATE`,
        );

        const existingRows = await tx
          .select()
          .from(spaceMembers)
          .where(
            and(
              eq(spaceMembers.spaceId, space.id),
              eq(spaceMembers.userId, targetUserId),
            ),
          )
          .limit(1);

        const member = existingRows[0];
        if (!member) {
          throw new AppError(404, 'MEMBER_NOT_FOUND', 'Space member not found');
        }

        if (member.role === 'admin' && body.role !== 'admin') {
          const adminCountRows = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(spaceMembers)
            .where(
              and(
                eq(spaceMembers.spaceId, space.id),
                eq(spaceMembers.role, 'admin'),
              ),
            );
          if ((adminCountRows[0]?.count ?? 0) <= 1) {
            throw new AppError(
              409,
              'LAST_ADMIN_CANNOT_BE_DEMOTED',
              'Cannot demote the last admin in this space',
            );
          }
        }

        const rows = await tx
          .update(spaceMembers)
          .set({ role: body.role, updatedAt: new Date() })
          .where(
            and(
              eq(spaceMembers.spaceId, space.id),
              eq(spaceMembers.userId, targetUserId),
            ),
          )
          .returning();

        await tx.insert(auditLogs).values({
          spaceId: space.id,
          actorUserId: actor.id,
          action: 'space.member.role_updated',
          targetType: 'space_member',
          targetId: targetUserId,
          metadata: { from: member.role, to: body.role },
        });

        return rows[0]!;
      });

      return c.json({ member: updated });
    },
  );

  // DELETE /api/admin/spaces/:space/members/:userId
  app.delete(
    '/members/:userId',
    requireCapability('members.manage'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const targetUserId = c.req.param('userId');
      if (!UUID_REGEX.test(targetUserId)) {
        throw new AppError(404, 'MEMBER_NOT_FOUND', 'Space member not found');
      }

      await db.transaction(async (tx) => {
        // Serialize admin removals per space to prevent concurrent last-admin TOCTOU
        await tx.execute(
          sql`SELECT id FROM spaces WHERE id = ${space.id} FOR UPDATE`,
        );

        const existingRows = await tx
          .select()
          .from(spaceMembers)
          .where(
            and(
              eq(spaceMembers.spaceId, space.id),
              eq(spaceMembers.userId, targetUserId),
            ),
          )
          .limit(1);

        const member = existingRows[0];
        if (!member) {
          throw new AppError(404, 'MEMBER_NOT_FOUND', 'Space member not found');
        }

        if (member.role === 'admin') {
          const adminCountRows = await tx
            .select({ count: sql<number>`count(*)::int` })
            .from(spaceMembers)
            .where(
              and(
                eq(spaceMembers.spaceId, space.id),
                eq(spaceMembers.role, 'admin'),
              ),
            );
          if ((adminCountRows[0]?.count ?? 0) <= 1) {
            throw new AppError(
              409,
              'LAST_ADMIN_CANNOT_BE_REMOVED',
              'Cannot remove the last admin in this space',
            );
          }
        }

        await tx
          .delete(spaceMembers)
          .where(
            and(
              eq(spaceMembers.spaceId, space.id),
              eq(spaceMembers.userId, targetUserId),
            ),
          );

        await tx.insert(auditLogs).values({
          spaceId: space.id,
          actorUserId: actor.id,
          action: 'space.member.removed',
          targetType: 'space_member',
          targetId: targetUserId,
          metadata: { previousRole: member.role },
        });
      });

      return c.json({ ok: true });
    },
  );

  // GET /api/admin/spaces/:space/invites
  app.get('/invites', requireCapability('members.manage'), async (c) => {
    const space = c.get('space')!;
    const now = Date.now();
    const rows = await db
      .select({
        id: spaceInvites.id,
        email: spaceInvites.email,
        role: spaceInvites.role,
        expiresAt: spaceInvites.expiresAt,
        acceptedAt: spaceInvites.acceptedAt,
        createdAt: spaceInvites.createdAt,
      })
      .from(spaceInvites)
      .where(eq(spaceInvites.spaceId, space.id))
      .orderBy(desc(spaceInvites.createdAt));

    return c.json({
      items: rows.map((inv) => ({
        id: inv.id,
        email: inv.email,
        role: inv.role,
        expiresAt: inv.expiresAt.toISOString(),
        acceptedAt: inv.acceptedAt ? inv.acceptedAt.toISOString() : null,
        createdAt: inv.createdAt.toISOString(),
        status: inv.acceptedAt
          ? 'accepted'
          : inv.expiresAt.getTime() <= now
            ? 'expired'
            : 'pending',
      })),
    });
  });

  // POST /api/admin/spaces/:space/invites
  app.post('/invites', requireCapability('members.manage'), async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const body = await parseJsonBody(c, createInviteSchema);

    const normalizedEmail = body.email
      ? body.email.trim().toLowerCase()
      : null;

    if (normalizedEmail) {
      const existingMember = await db
        .select({ userId: users.id })
        .from(spaceMembers)
        .innerJoin(users, eq(spaceMembers.userId, users.id))
        .where(
          and(
            eq(spaceMembers.spaceId, space.id),
            eq(users.email, normalizedEmail),
          ),
        )
        .limit(1);

      if (existingMember[0]) {
        throw new AppError(
          409,
          'ALREADY_A_MEMBER',
          'This email address is already a member of this space',
        );
      }
    }

    const rawToken = generateSecureToken(32);
    const tokenHash = sha256Hex(rawToken);
    const expiresAt = new Date(
      Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000,
    );

    const inserted = await db
      .insert(spaceInvites)
      .values({
        spaceId: space.id,
        email: normalizedEmail,
        role: body.role,
        tokenHash,
        invitedBy: actor.id,
        expiresAt,
      })
      .returning();

    const row = inserted[0]!;
    const inviteUrl = `${env.APP_URL}/invite/${encodeURIComponent(rawToken)}`;

    await db.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId: actor.id,
      action: 'space.invite.created',
      targetType: 'space_invite',
      targetId: row.id,
      metadata: { email: normalizedEmail, role: row.role },
    });

    if (normalizedEmail) {
      await email
        .send({
          to: normalizedEmail,
          subject: `Invitation to join ${space.name} on Cairn CMS`,
          url: inviteUrl,
          text: `${actor.name} invited you to join "${space.name}" as ${row.role} on Cairn CMS.\n\nAccept your invitation:\n${inviteUrl}`,
          metadata: {
            kind: 'space_invite',
            spaceId: space.id,
            token: rawToken,
          },
        })
        .catch((err) => {
          console.error('[cairn:email] Failed sending invite email:', err);
        });
    }

    return c.json(
      {
        invite: {
          id: row.id,
          email: row.email,
          role: row.role,
          expiresAt: row.expiresAt.toISOString(),
          acceptedAt: null,
          createdAt: row.createdAt.toISOString(),
          status: 'pending',
        },
        token: rawToken,
        inviteUrl,
      },
      201,
    );
  });

  // DELETE /api/admin/spaces/:space/invites/:inviteId
  app.delete(
    '/invites/:inviteId',
    requireCapability('members.manage'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const inviteId = c.req.param('inviteId');
      if (!UUID_REGEX.test(inviteId)) {
        throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite not found');
      }

      const deleted = await db
        .delete(spaceInvites)
        .where(
          and(
            eq(spaceInvites.id, inviteId),
            eq(spaceInvites.spaceId, space.id),
          ),
        )
        .returning({ id: spaceInvites.id });

      if (!deleted[0]) {
        throw new AppError(404, 'INVITE_NOT_FOUND', 'Invite not found');
      }

      await db.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId: actor.id,
        action: 'space.invite.revoked',
        targetType: 'space_invite',
        targetId: inviteId,
        metadata: {},
      });

      return c.json({ ok: true });
    },
  );

  return app;
}
