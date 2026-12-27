import { Hono } from 'hono';
import { and, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  charityRegulatorSchema,
  slugifyText,
  spaceSlugSchema,
  validateCharityNumber,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import {
  auditLogs,
  spaceInvites,
  spaceMembers,
  spaceRequests,
  spaces,
  users,
} from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import { toAuthUserDto } from '../types.js';
import { hashPassword } from '../auth/password.js';
import {
  createSession,
  extractRequestMeta,
  getSessionCookie,
  setSessionCookie,
  sha256Hex,
  validateSession,
} from '../auth/session.js';
import { assertCsrfValid } from '../auth/csrf.js';
import { getClientIp, type RateLimiter } from '../auth/rate-limit.js';
import { requireMultiTenant } from '../auth/rbac.js';
import { getUserSpaces } from '../tenancy/bootstrap.js';
import { AppError, parseJsonBody } from '../errors.js';

const noNul = (s: string) => !s.includes('\u0000');

const spaceRequestSchema = z.object({
  charityName: z.string().trim().min(2).max(140).refine(noNul, 'Must not contain NUL bytes'),
  requestedSlug: z.string().trim().refine(noNul, 'Must not contain NUL bytes').optional(),
  desiredSlug: z.string().trim().refine(noNul, 'Must not contain NUL bytes').optional(),
  regulator: charityRegulatorSchema,
  charityNumber: z.string().trim().min(1).max(64).refine(noNul, 'Must not contain NUL bytes'),
  contactName: z.string().trim().min(2).max(120).refine(noNul, 'Must not contain NUL bytes'),
  contactEmail: z.string().trim().email().refine(noNul, 'Must not contain NUL bytes'),
  websiteUrl: z
    .string()
    .trim()
    .url()
    .refine(noNul, 'Must not contain NUL bytes')
    .refine((v) => v.startsWith('http://') || v.startsWith('https://'), {
      message: 'Website URL must use http:// or https://',
    })
    .optional()
    .or(z.literal('')),
  notes: z.string().trim().max(2000).refine(noNul, 'Must not contain NUL bytes').optional(),
  website_hp: z.string().refine(noNul, 'Must not contain NUL bytes').optional(),
  honeypot: z.string().refine(noNul, 'Must not contain NUL bytes').optional(),
});

const acceptInviteBodySchema = z
  .object({
    name: z.string().trim().min(1).max(120).refine(noNul, 'Must not contain NUL bytes').optional(),
    email: z.string().trim().email().refine(noNul, 'Must not contain NUL bytes').optional(),
    password: z.string().min(8).max(128).refine(noNul, 'Must not contain NUL bytes').optional(),
  })
  .optional();

export function createPublicSpaceRequestRoutes(deps: {
  db: CairnDb;
  env: Env;
  rateLimiter: RateLimiter;
}) {
  const { db, env, rateLimiter } = deps;
  const app = new Hono<AppEnv>();

  // POST /api/public/space-requests
  app.post('/space-requests', requireMultiTenant(env), async (c) => {
    const ip = getClientIp(c, env.TRUST_PROXY_HOPS);
    rateLimiter.assertAllowed(`space-req:flood:${ip}`, 30, 15 * 60 * 1000);

    const body = await parseJsonBody(c, spaceRequestSchema);

    // Honeypot spam trap
    if (
      (body.website_hp && body.website_hp.trim().length > 0) ||
      (body.honeypot && body.honeypot.trim().length > 0)
    ) {
      throw new AppError(400, 'SPAM_DETECTED', 'Request rejected');
    }

    // Validate charity number against chosen UK regulator
    const charityCheck = validateCharityNumber(
      body.regulator,
      body.charityNumber,
    );
    if (!charityCheck.valid) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        charityCheck.error ?? 'Invalid charity registration number',
      );
    }

    const rawRequestedSlug = body.requestedSlug || body.desiredSlug;
    const derivedSlug =
      rawRequestedSlug && rawRequestedSlug.length > 0
        ? rawRequestedSlug.toLowerCase()
        : slugifyText(body.charityName);

    const slugParsed = spaceSlugSchema.safeParse(derivedSlug);
    if (!slugParsed.success) {
      throw new AppError(
        422,
        'VALIDATION_ERROR',
        slugParsed.error.issues[0]?.message ?? 'Invalid requested space slug',
      );
    }
    const requestedSlug = slugParsed.data;

    rateLimiter.assertAllowed(`space-req:ip:${ip}`, 10, 60 * 60 * 1000);

    // Check uniqueness against existing spaces AND pending requests
    const [existingSpace, existingPending] = await Promise.all([
      db
        .select({ id: spaces.id })
        .from(spaces)
        .where(eq(spaces.slug, requestedSlug))
        .limit(1),
      db
        .select({ id: spaceRequests.id })
        .from(spaceRequests)
        .where(
          and(
            eq(spaceRequests.requestedSlug, requestedSlug),
            eq(spaceRequests.status, 'pending'),
          ),
        )
        .limit(1),
    ]);

    if (existingSpace[0] || existingPending[0]) {
      throw new AppError(
        409,
        'SLUG_ALREADY_TAKEN',
        `Requested space slug "${requestedSlug}" is already taken or pending approval`,
      );
    }

    const inserted = await db
      .insert(spaceRequests)
      .values({
        charityName: body.charityName,
        requestedSlug,
        charityNumber: charityCheck.normalized,
        regulator: body.regulator,
        contactName: body.contactName,
        contactEmail: body.contactEmail.toLowerCase(),
        websiteUrl: body.websiteUrl || null,
        notes: body.notes || null,
        status: 'pending',
      })
      .returning();

    return c.json({ request: inserted[0]! }, 201);
  });

  return app;
}

export function createInvitePublicRoutes(deps: { db: CairnDb; env: Env }) {
  const { db, env } = deps;
  const app = new Hono<AppEnv>();

  // GET /api/invites/:token
  app.get('/:token', async (c) => {
    const rawToken = c.req.param('token');
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
      throw new AppError(404, 'INVITE_NOT_FOUND', 'Invitation not found');
    }

    const tokenHash = sha256Hex(rawToken);
    const rows = await db
      .select({
        invite: spaceInvites,
        space: spaces,
      })
      .from(spaceInvites)
      .innerJoin(spaces, eq(spaceInvites.spaceId, spaces.id))
      .where(eq(spaceInvites.tokenHash, tokenHash))
      .limit(1);

    const found = rows[0];
    if (!found) {
      throw new AppError(404, 'INVITE_NOT_FOUND', 'Invitation not found');
    }

    if (found.invite.acceptedAt) {
      throw new AppError(
        410,
        'INVITE_ALREADY_USED',
        'This invitation has already been accepted',
      );
    }

    if (found.invite.expiresAt.getTime() <= Date.now()) {
      throw new AppError(410, 'INVITE_EXPIRED', 'This invitation has expired');
    }

    if (found.space.status !== 'active') {
      throw new AppError(
        403,
        'SPACE_SUSPENDED',
        'This space is currently suspended or archived',
      );
    }

    let existingAccount = false;
    if (found.invite.email) {
      const existingUsers = await db
        .select({ id: users.id })
        .from(users)
        .where(eq(users.email, found.invite.email))
        .limit(1);
      existingAccount = Boolean(existingUsers[0]);
    }

    const rawSession = getSessionCookie(c);
    const validated = rawSession ? await validateSession(db, rawSession) : null;

    return c.json({
      invite: {
        id: found.invite.id,
        email: found.invite.email,
        role: found.invite.role,
        expiresAt: found.invite.expiresAt.toISOString(),
        space: {
          id: found.space.id,
          slug: found.space.slug,
          name: found.space.name,
        },
      },
      existingAccount,
      authenticatedUser: validated ? toAuthUserDto(validated.user) : null,
    });
  });

  // POST /api/invites/:token/accept
  app.post('/:token/accept', async (c) => {
    const rawToken = c.req.param('token');
    if (!rawToken || rawToken.length < 16 || rawToken.length > 256) {
      throw new AppError(404, 'INVITE_NOT_FOUND', 'Invitation not found');
    }

    let body: z.infer<typeof acceptInviteBodySchema> = undefined;
    const rawText = await c.req.text();
    if (rawText.trim().length > 0) {
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText);
      } catch {
        throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON');
      }
      body = acceptInviteBodySchema.parse(parsed);
    }

    const rawSession = getSessionCookie(c);
    const validated = rawSession ? await validateSession(db, rawSession) : null;

    // Enforce CSRF when accepting via an existing authenticated cookie session
    if (validated) {
      assertCsrfValid(c, env);
    }

    // Pre-hash password outside DB transaction if creating a new account
    let prehashedPassword: string | null = null;
    if (!validated && body?.password) {
      prehashedPassword = await hashPassword(body.password);
    }

    const tokenHash = sha256Hex(rawToken);
    const outcome = await db.transaction(async (tx) => {
      const locked = await tx.execute<{
        id: string;
        space_id: string;
        email: string | null;
        role: string;
        invited_by: string | null;
        expires_at: Date;
        accepted_at: Date | null;
      }>(
        sql`SELECT id, space_id, email, role, invited_by, expires_at, accepted_at
            FROM space_invites
            WHERE token_hash = ${tokenHash}
            FOR UPDATE`,
      );

      const invite = locked.rows[0];
      if (!invite) {
        throw new AppError(404, 'INVITE_NOT_FOUND', 'Invitation not found');
      }
      if (invite.accepted_at) {
        throw new AppError(
          410,
          'INVITE_ALREADY_USED',
          'This invitation has already been accepted',
        );
      }
      if (new Date(invite.expires_at).getTime() <= Date.now()) {
        throw new AppError(410, 'INVITE_EXPIRED', 'This invitation has expired');
      }

      // Lock parent space row to serialize membership mutations with PATCH/DELETE member routes
      await tx.execute(
        sql`SELECT id FROM spaces WHERE id = ${invite.space_id} FOR UPDATE`,
      );

      const spaceRows = await tx
        .select()
        .from(spaces)
        .where(eq(spaces.id, invite.space_id))
        .limit(1);
      const space = spaceRows[0];
      if (!space) {
        throw new AppError(404, 'SPACE_NOT_FOUND', 'Space not found');
      }
      if (space.status !== 'active') {
        throw new AppError(
          403,
          'SPACE_SUSPENDED',
          'This space is currently suspended or archived',
        );
      }

      const now = new Date();
      let targetUser = validated?.user ?? null;

      if (targetUser) {
        if (
          invite.email &&
          invite.email.toLowerCase() !== targetUser.email.toLowerCase()
        ) {
          throw new AppError(
            403,
            'INVITE_EMAIL_MISMATCH',
            'This invitation is locked to a different email address',
          );
        }
      } else {
        const signupEmail = (
          invite.email ?? body?.email ?? ''
        )
          .trim()
          .toLowerCase();

        if (!signupEmail) {
          throw new AppError(
            422,
            'VALIDATION_ERROR',
            'Email address is required to accept this invitation',
          );
        }

        if (
          invite.email &&
          body?.email &&
          body.email.trim().toLowerCase() !== invite.email.toLowerCase()
        ) {
          throw new AppError(
            403,
            'INVITE_EMAIL_MISMATCH',
            'This invitation is locked to a different email address',
          );
        }

        const existingUsers = await tx
          .select()
          .from(users)
          .where(eq(users.email, signupEmail))
          .limit(1);

        if (existingUsers[0]) {
          throw new AppError(
            409,
            'ACCOUNT_EXISTS_LOGIN_REQUIRED',
            'An account with this email already exists. Please sign in first to accept the invitation.',
          );
        }

        if (!body?.name || !prehashedPassword) {
          throw new AppError(
            422,
            'VALIDATION_ERROR',
            'Name and password (min 8 characters) are required to create your account',
          );
        }

        const insertedUsers = await tx
          .insert(users)
          .values({
            email: signupEmail,
            name: body.name,
            passwordHash: prehashedPassword,
            isSuperAdmin: false,
            // Never mark invite-created accounts as email-verified: possessing an
            // invite URL returned to a tenant admin does not prove mailbox ownership.
            // Only Magic Link consumption, verified Google OAuth, or server bootstrap
            // may set emailVerifiedAt.
            emailVerifiedAt: null,
          })
          .returning();
        targetUser = insertedUsers[0]!;
      }

      // Reject existing space members BEFORE consuming the invite so shareable
      // invites are not burned and an existing admin can never be self-demoted.
      const existingMembership = await tx
        .select({ role: spaceMembers.role })
        .from(spaceMembers)
        .where(
          and(
            eq(spaceMembers.spaceId, space.id),
            eq(spaceMembers.userId, targetUser.id),
          ),
        )
        .limit(1);

      if (existingMembership[0]) {
        throw new AppError(
          409,
          'ALREADY_A_MEMBER',
          'You are already a member of this space',
        );
      }

      await tx
        .update(spaceInvites)
        .set({ acceptedAt: now, acceptedBy: targetUser.id })
        .where(eq(spaceInvites.id, invite.id));

      await tx.insert(spaceMembers).values({
        spaceId: space.id,
        userId: targetUser.id,
        role: invite.role,
        invitedBy: invite.invited_by,
      });

      await tx.insert(auditLogs).values({
        spaceId: space.id,
        actorUserId: targetUser.id,
        action: 'space.invite.accepted',
        targetType: 'space_invite',
        targetId: invite.id,
        metadata: { role: invite.role },
      });

      return { user: targetUser, space, role: invite.role };
    });

    if (!validated) {
      const session = await createSession(
        db,
        outcome.user.id,
        extractRequestMeta(c),
      );
      setSessionCookie(c, session.rawToken, env);
    }

    const userSpaces = await getUserSpaces(db, outcome.user);
    return c.json({
      user: toAuthUserDto(outcome.user),
      space: outcome.space,
      role: outcome.role,
      spaces: userSpaces,
    });
  });

  return app;
}
