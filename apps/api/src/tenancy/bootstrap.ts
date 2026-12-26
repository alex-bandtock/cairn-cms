import { asc, eq, ne, sql } from 'drizzle-orm';
import type { EffectiveRole } from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import {
  spaceMembers,
  spaces,
  users,
  type SpaceRow,
  type UserRow,
} from '../db/schema.js';
import type { Env } from '../config/env.js';
import { hashPassword } from '../auth/password.js';
import type { UserSpaceDTO } from '../types.js';

export const CAIRN_BOOTSTRAP_LOCK_ID = 742019383;

export async function ensureBootstrap(
  db: CairnDb,
  env: Env,
): Promise<{ defaultSpace: SpaceRow | null }> {
  // Pre-hash password outside transaction if needed (scrypt takes ~30-50ms)
  const shouldAttemptAdminSeed = Boolean(env.ADMIN_EMAIL && env.ADMIN_PASSWORD);
  let prehashedPassword: string | null = null;
  if (shouldAttemptAdminSeed) {
    const existingUsers = await db
      .select({ count: sql<number>`count(*)::int` })
      .from(users);
    if ((existingUsers[0]?.count ?? 0) === 0) {
      prehashedPassword = await hashPassword(env.ADMIN_PASSWORD!);
    }
  }

  return db.transaction(async (tx) => {
    await tx.execute(
      sql`SELECT pg_advisory_xact_lock(${CAIRN_BOOTSTRAP_LOCK_ID})`,
    );

    let defaultSpace: SpaceRow | null = null;

    if (env.CAIRN_MODE === 'single-tenant') {
      const existingSpaces = await tx
        .select()
        .from(spaces)
        .orderBy(asc(spaces.createdAt))
        .limit(1);

      if (existingSpaces[0]) {
        defaultSpace = existingSpaces[0];
      } else {
        const inserted = await tx
          .insert(spaces)
          .values({
            slug: env.DEFAULT_SPACE_SLUG,
            name: env.DEFAULT_SPACE_NAME,
            defaultLocale: 'en-GB',
            locales: ['en-GB'],
            status: 'active',
          })
          .returning();
        defaultSpace = inserted[0] ?? null;
      }
    }

    if (shouldAttemptAdminSeed && prehashedPassword) {
      const userCountRows = await tx
        .select({ count: sql<number>`count(*)::int` })
        .from(users);
      const userCount = userCountRows[0]?.count ?? 0;

      if (userCount === 0) {
        const now = new Date();
        const email = env.ADMIN_EMAIL!.trim().toLowerCase();
        const isSuperAdmin = env.CAIRN_MODE === 'multi-tenant';

        const createdUsers = await tx
          .insert(users)
          .values({
            email,
            name: env.ADMIN_NAME,
            passwordHash: prehashedPassword,
            isSuperAdmin,
            emailVerifiedAt: now,
          })
          .returning();

        const createdUser = createdUsers[0];
        if (createdUser && defaultSpace) {
          await tx
            .insert(spaceMembers)
            .values({
              spaceId: defaultSpace.id,
              userId: createdUser.id,
              role: 'admin',
            })
            .onConflictDoNothing();
        }
      }
    }

    return { defaultSpace };
  });
}

export async function getUserSpaces(
  db: CairnDb,
  user: UserRow,
): Promise<UserSpaceDTO[]> {
  if (user.isSuperAdmin) {
    const allSpaces = await db
      .select()
      .from(spaces)
      .where(ne(spaces.status, 'archived'))
      .orderBy(asc(spaces.createdAt));

    return allSpaces.map((s) => ({
      id: s.id,
      slug: s.slug,
      name: s.name,
      role: 'super_admin' as EffectiveRole,
      status: s.status,
      defaultLocale: s.defaultLocale,
      locales: s.locales,
      charityNumber: s.charityNumber,
      regulator: s.regulator,
      previewUrl: s.previewUrl,
    }));
  }

  const rows = await db
    .select({
      space: spaces,
      role: spaceMembers.role,
    })
    .from(spaceMembers)
    .innerJoin(spaces, eq(spaceMembers.spaceId, spaces.id))
    .where(eq(spaceMembers.userId, user.id))
    .orderBy(asc(spaces.createdAt));

  return rows.map(({ space, role }) => ({
    id: space.id,
    slug: space.slug,
    name: space.name,
    role: role as EffectiveRole,
    status: space.status,
    defaultLocale: space.defaultLocale,
    locales: space.locales,
    charityNumber: space.charityNumber,
    regulator: space.regulator,
    previewUrl: space.previewUrl,
  }));
}
