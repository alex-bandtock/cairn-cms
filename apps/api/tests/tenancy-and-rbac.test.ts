import { afterEach, describe, expect, it } from 'vitest';
import { and, eq, sql } from 'drizzle-orm';
import { ensureBootstrap } from '../src/tenancy/bootstrap.js';
import {
  checkAndIncrementApiUsage,
  checkEntryQuota,
  checkStorageQuota,
} from '../src/tenancy/quotas.js';
import {
  assets,
  auditLogs,
  contentTypes,
  entries,
  spaceMembers,
  spaces,
} from '../src/db/schema.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';

describe('BE-03..BE-06 & BE-10: Hybrid Tenancy, Onboarding, Invites, Quotas & RBAC', () => {
  let ctx: TestContext | null = null;

  afterEach(async () => {
    if (ctx) {
      await ctx.dispose();
      ctx = null;
    }
  });

  it('auto-bootstraps default space in single-tenant mode and blocks multi-tenant routes with 403', async () => {
    ctx = await createTestContext({
      envOverrides: {
        KIST_MODE: 'single-tenant',
        DEFAULT_SPACE_SLUG: 'forth-community-pantry',
        DEFAULT_SPACE_NAME: 'Forth Community Pantry',
        ADMIN_EMAIL: 'admin@forthpantry.org.uk',
        ADMIN_PASSWORD: 'BootstrapPassword2026!',
        ADMIN_NAME: 'Forth Admin',
      },
    });
    await resetDatabase(ctx.pool);

    const { defaultSpace } = await ensureBootstrap(ctx.db, ctx.env);
    expect(defaultSpace?.slug).toBe('forth-community-pantry');

    // Idempotent second run
    const second = await ensureBootstrap(ctx.db, ctx.env);
    expect(second.defaultSpace?.id).toBe(defaultSpace?.id);

    // Public onboarding disabled in single-tenant
    const reqRes = await ctx.client.json('/api/public/space-requests', {
      method: 'POST',
      json: {
        charityName: 'Leith Bike Hub',
        regulator: 'oscr',
        charityNumber: 'SC051234',
        contactName: 'Callum',
        contactEmail: 'callum@leithbikes.org.uk',
      },
    });
    expect(reqRes.status).toBe(403);
    expect(reqRes.data.error.code).toBe('MULTI_TENANT_DISABLED');

    // Login as bootstrapped admin -> super-admin endpoint disabled
    const login = await ctx.client.json('/api/auth/login', {
      method: 'POST',
      json: {
        email: 'admin@forthpantry.org.uk',
        password: 'BootstrapPassword2026!',
      },
    });
    expect(login.status).toBe(200);
    expect(login.data.spaces[0].slug).toBe('forth-community-pantry');

    const superSpaces = await ctx.client.json('/api/admin/super/spaces');
    expect(superSpaces.status).toBe(403);
    expect(superSpaces.data.error.code).toBe('MULTI_TENANT_DISABLED');
  });

  it('supports multi-tenant charity onboarding, OSCR/CCEW/CCNI validation, honeypot, approval, invites, RBAC & IDOR isolation', async () => {
    ctx = await createTestContext({
      envOverrides: { KIST_MODE: 'multi-tenant' },
    });
    await resetDatabase(ctx.pool);

    // 1. Setup first user -> super_admin in multi-tenant mode
    const superClient = ctx.createClient();
    const setupRes = await superClient.json('/api/auth/setup', {
      method: 'POST',
      json: {
        name: 'Alex Bandtock',
        email: 'alex@kist.scot',
        password: 'SuperAdminPassword2026!',
      },
    });
    expect(setupRes.status).toBe(201);
    expect(setupRes.data.user.isSuperAdmin).toBe(true);

    // 2. Public onboarding validation traps
    const guest = ctx.createClient();

    // Filled honeypot -> 400 SPAM_DETECTED
    const spamRes = await guest.json('/api/public/space-requests', {
      method: 'POST',
      json: {
        charityName: 'Spam Org',
        regulator: 'oscr',
        charityNumber: 'SC051234',
        contactName: 'Bot',
        contactEmail: 'bot@spam.example',
        website_hp: 'http://spam.example',
      },
    });
    expect(spamRes.status).toBe(400);
    expect(spamRes.data.error.code).toBe('SPAM_DETECTED');

    // Invalid OSCR format -> 422 VALIDATION_ERROR
    const invalidOscr = await guest.json('/api/public/space-requests', {
      method: 'POST',
      json: {
        charityName: 'Leith Warm Hub',
        regulator: 'oscr',
        charityNumber: 'INVALID-123',
        contactName: 'Fiona',
        contactEmail: 'fiona@leithwarmhub.org.uk',
      },
    });
    expect(invalidOscr.status).toBe(422);
    expect(invalidOscr.data.error.code).toBe('VALIDATION_ERROR');

    // Valid OSCR charity onboarding request -> 201
    const validReq = await guest.json('/api/public/space-requests', {
      method: 'POST',
      json: {
        charityName: 'Leith Warm Hub',
        regulator: 'oscr',
        charityNumber: 'sc051234',
        contactName: 'Fiona Campbell',
        contactEmail: 'fiona@leithwarmhub.org.uk',
        websiteUrl: 'https://leithwarmhub.org.uk',
      },
    });
    expect(validReq.status).toBe(201);
    expect(validReq.data.request.charityNumber).toBe('SC051234');
    expect(validReq.data.request.requestedSlug).toBe('leith-warm-hub');

    // Super-admin lists queue with OSCR lookup URL
    const queue = await superClient.json('/api/admin/super/space-requests');
    expect(queue.status).toBe(200);
    expect(queue.data.items).toHaveLength(1);
    expect(queue.data.items[0].regulatorLookupUrl).toContain('oscr.org.uk');

    // Super-admin approves request -> atomically creates space + admin invite
    const approve = await superClient.json(
      `/api/admin/super/space-requests/${validReq.data.request.id}/approve`,
      { method: 'POST', json: {} },
    );
    expect(approve.status).toBe(200);
    expect(approve.data.space.slug).toBe('leith-warm-hub');
    expect(approve.data.invite.role).toBe('admin');
    const adminInviteToken = approve.data.invite.token as string;

    // Duplicate approve fails 409
    const dupApprove = await superClient.json(
      `/api/admin/super/space-requests/${validReq.data.request.id}/approve`,
      { method: 'POST', json: {} },
    );
    expect(dupApprove.status).toBe(409);
    expect(dupApprove.data.error.code).toBe('REQUEST_ALREADY_REVIEWED');

    // 3. Invite inspection & email lock enforcement
    const inspect = await guest.json(`/api/invites/${adminInviteToken}`);
    expect(inspect.status).toBe(200);
    expect(inspect.data.invite.space.slug).toBe('leith-warm-hub');

    // Wrong email attempting locked invite -> 403 INVITE_EMAIL_MISMATCH
    const wrongEmail = await guest.json(
      `/api/invites/${adminInviteToken}/accept`,
      {
        method: 'POST',
        json: {
          name: 'Wrong Person',
          email: 'wrong@example.com',
          password: 'ValidPassword123!',
        },
      },
    );
    expect(wrongEmail.status).toBe(403);
    expect(wrongEmail.data.error.code).toBe('INVITE_EMAIL_MISMATCH');

    // Fiona accepts admin invite -> creates account & logs in
    const adminClient = ctx.createClient();
    const acceptAdmin = await adminClient.json(
      `/api/invites/${adminInviteToken}/accept`,
      {
        method: 'POST',
        json: {
          name: 'Fiona Campbell',
          email: 'fiona@leithwarmhub.org.uk',
          password: 'FionaPassword2026!',
        },
      },
    );
    expect(acceptAdmin.status).toBe(200);
    expect(acceptAdmin.data.role).toBe('admin');

    // Replaying accepted invite -> 410 INVITE_ALREADY_USED
    const replayInvite = await guest.json(
      `/api/invites/${adminInviteToken}/accept`,
      {
        method: 'POST',
        json: {
          name: 'Fiona Again',
          email: 'fiona@leithwarmhub.org.uk',
          password: 'FionaPassword2026!',
        },
      },
    );
    expect(replayInvite.status).toBe(410);
    expect(replayInvite.data.error.code).toBe('INVITE_ALREADY_USED');

    // 4. Last-admin guard: Fiona cannot demote or remove herself as the sole admin
    const demoteLast = await adminClient.json(
      `/api/admin/spaces/leith-warm-hub/members/${acceptAdmin.data.user.id}`,
      { method: 'PATCH', json: { role: 'editor' } },
    );
    expect(demoteLast.status).toBe(409);
    expect(demoteLast.data.error.code).toBe('LAST_ADMIN_CANNOT_BE_DEMOTED');

    const removeLast = await adminClient.json(
      `/api/admin/spaces/leith-warm-hub/members/${acceptAdmin.data.user.id}`,
      { method: 'DELETE' },
    );
    expect(removeLast.status).toBe(409);
    expect(removeLast.data.error.code).toBe('LAST_ADMIN_CANNOT_BE_REMOVED');

    // 5. Space Admin invites an Editor and a Reviewer
    const editorInv = await adminClient.json(
      '/api/admin/spaces/leith-warm-hub/invites',
      {
        method: 'POST',
        json: { email: 'editor@leithwarmhub.org.uk', role: 'editor' },
      },
    );
    expect(editorInv.status).toBe(201);

    const reviewerInv = await adminClient.json(
      '/api/admin/spaces/leith-warm-hub/invites',
      {
        method: 'POST',
        json: { email: 'reviewer@leithwarmhub.org.uk', role: 'reviewer' },
      },
    );
    expect(reviewerInv.status).toBe(201);

    const editorClient = ctx.createClient();
    await editorClient.json(`/api/invites/${editorInv.data.token}/accept`, {
      method: 'POST',
      json: {
        name: 'Ewan Editor',
        email: 'editor@leithwarmhub.org.uk',
        password: 'EditorPassword2026!',
      },
    });

    const reviewerClient = ctx.createClient();
    await reviewerClient.json(`/api/invites/${reviewerInv.data.token}/accept`, {
      method: 'POST',
      json: {
        name: 'Isla Reviewer',
        email: 'reviewer@leithwarmhub.org.uk',
        password: 'ReviewerPassword2026!',
      },
    });

    // RBAC checks:
    // Admin can update locales to include Scottish Gaelic (gd)
    const adminSettings = await adminClient.json(
      '/api/admin/spaces/leith-warm-hub',
      {
        method: 'PATCH',
        json: { defaultLocale: 'en-GB', locales: ['en-GB', 'gd'] },
      },
    );
    expect(adminSettings.status).toBe(200);
    expect(adminSettings.data.space.locales).toEqual(['en-GB', 'gd']);

    // Editor & Reviewer can read space and stats, but CANNOT modify settings or manage members
    expect(
      (await editorClient.json('/api/admin/spaces/leith-warm-hub')).status,
    ).toBe(200);
    expect(
      (await reviewerClient.json('/api/admin/spaces/leith-warm-hub/stats'))
        .status,
    ).toBe(200);
    expect(
      (
        await editorClient.json('/api/admin/spaces/leith-warm-hub', {
          method: 'PATCH',
          json: { name: 'Editor Hijack' },
        })
      ).status,
    ).toBe(403);
    expect(
      (await editorClient.json('/api/admin/spaces/leith-warm-hub/members'))
        .status,
    ).toBe(403);
    expect(
      (await reviewerClient.json('/api/admin/spaces/leith-warm-hub/invites'))
        .status,
    ).toBe(403);

    // Non-super-admin cannot access /api/admin/super/*
    expect((await adminClient.json('/api/admin/super/spaces')).status).toBe(
      403,
    );

    // 6. Cross-space IDOR protection: Super-Admin creates Space B
    const spaceB = await superClient.json('/api/admin/super/spaces', {
      method: 'POST',
      json: {
        name: 'Glasgow Youth Choir',
        slug: 'glasgow-youth-choir',
        regulator: 'oscr',
        charityNumber: 'SC059999',
      },
    });
    expect(spaceB.status).toBe(201);

    // Space A admin trying to access Space B -> 403 FORBIDDEN
    const idorRead = await adminClient.json(
      '/api/admin/spaces/glasgow-youth-choir',
    );
    expect(idorRead.status).toBe(403);
    expect(idorRead.data.error.code).toBe('FORBIDDEN');

    // 7. Space suspension blocks mutations by space admin
    const suspend = await superClient.json(
      `/api/admin/super/spaces/${approve.data.space.id}`,
      { method: 'PATCH', json: { status: 'suspended' } },
    );
    expect(suspend.status).toBe(200);

    const suspendedWrite = await adminClient.json(
      '/api/admin/spaces/leith-warm-hub',
      { method: 'PATCH', json: { name: 'Should Fail While Suspended' } },
    );
    expect(suspendedWrite.status).toBe(403);
    expect(suspendedWrite.data.error.code).toBe('SPACE_SUSPENDED');
  });

  it('enforces entry, storage, and monthly API request quotas accurately', async () => {
    ctx = await createTestContext({
      envOverrides: { KIST_MODE: 'single-tenant' },
    });
    await resetDatabase(ctx.pool);

    const { defaultSpace } = await ensureBootstrap(ctx.db, ctx.env);
    const space = defaultSpace!;

    // Tighten quotas for testing
    const [tightSpace] = await ctx.db
      .update(spaces)
      .set({
        quotaMaxEntries: 1,
        quotaMaxStorageBytes: 1000,
        quotaMaxApiRequestsMonthly: 2,
      })
      .where(eq(spaces.id, space.id))
      .returning();

    // Storage quota
    await expect(
      checkStorageQuota(ctx.db, tightSpace!.id, 500),
    ).resolves.toMatchObject({ quotaBytes: 1000 });
    await expect(
      checkStorageQuota(ctx.db, tightSpace!.id, 1001),
    ).rejects.toMatchObject({ status: 413, code: 'STORAGE_QUOTA_EXCEEDED' });

    // Entry quota
    await expect(checkEntryQuota(ctx.db, tightSpace!)).resolves.toMatchObject({
      used: 0,
      limit: 1,
    });
    const [ct] = await ctx.db
      .insert(contentTypes)
      .values({
        spaceId: tightSpace!.id,
        apiId: 'note',
        name: 'Note',
        fields: [],
      })
      .returning();
    await ctx.db.insert(entries).values({
      spaceId: tightSpace!.id,
      contentTypeId: ct!.id,
      fields: {},
    });
    await expect(checkEntryQuota(ctx.db, tightSpace!)).rejects.toMatchObject({
      status: 429,
      code: 'QUOTA_EXCEEDED',
    });

    // Monthly API usage quota
    const req1 = await checkAndIncrementApiUsage(
      ctx.db,
      tightSpace!,
      'delivery',
    );
    expect(req1.used).toBe(1);
    const req2 = await checkAndIncrementApiUsage(
      ctx.db,
      tightSpace!,
      'preview',
    );
    expect(req2.used).toBe(2);
    await expect(
      checkAndIncrementApiUsage(ctx.db, tightSpace!, 'delivery'),
    ).rejects.toMatchObject({ status: 429, code: 'QUOTA_EXCEEDED' });
  });

  it('prevents sole-admin self-demotion via shareable invite and serializes concurrent dual-admin demotion/removal', async () => {
    ctx = await createTestContext({
      envOverrides: { KIST_MODE: 'single-tenant' },
    });
    await resetDatabase(ctx.pool);

    // 1. Setup sole admin
    const admin1 = ctx.createClient();
    const setupRes = await admin1.json('/api/auth/setup', {
      method: 'POST',
      json: {
        name: 'Admin One',
        email: 'admin1@forthpantry.org.uk',
        password: 'AdminOnePassword2026!',
        spaceSlug: 'forth-community-pantry',
      },
    });
    expect(setupRes.status).toBe(201);
    const admin1Id = setupRes.data.user.id as string;
    const spaceId = setupRes.data.spaces[0].id as string;

    // 2. Create shareable (email-less) editor invite
    const shareableInv = await admin1.json(
      '/api/admin/spaces/forth-community-pantry/invites',
      {
        method: 'POST',
        json: { role: 'editor' },
      },
    );
    expect(shareableInv.status).toBe(201);
    const shareableToken = shareableInv.data.token as string;

    // 3. Sole admin attempting to accept the editor invite must fail 409 ALREADY_A_MEMBER
    const selfDemoteAttempt = await admin1.json(
      `/api/invites/${shareableToken}/accept`,
      { method: 'POST', json: {} },
    );
    expect(selfDemoteAttempt.status).toBe(409);
    expect(selfDemoteAttempt.data.error.code).toBe('ALREADY_A_MEMBER');

    // Admin1 still has admin role
    const spaceCheck = await admin1.json(
      '/api/admin/spaces/forth-community-pantry',
    );
    expect(spaceCheck.status).toBe(200);
    expect(spaceCheck.data.role).toBe('admin');

    // Shareable invite was NOT consumed and can still be inspected & accepted by a new user
    const inspectAfter = await ctx.createClient().json(
      `/api/invites/${shareableToken}`,
    );
    expect(inspectAfter.status).toBe(200);

    // 4. Invite and onboard a second admin
    const admin2Inv = await admin1.json(
      '/api/admin/spaces/forth-community-pantry/invites',
      {
        method: 'POST',
        json: { email: 'admin2@forthpantry.org.uk', role: 'admin' },
      },
    );
    expect(admin2Inv.status).toBe(201);

    const admin2 = ctx.createClient();
    const admin2Accept = await admin2.json(
      `/api/invites/${admin2Inv.data.token}/accept`,
      {
        method: 'POST',
        json: {
          name: 'Admin Two',
          email: 'admin2@forthpantry.org.uk',
          password: 'AdminTwoPassword2026!',
        },
      },
    );
    expect(admin2Accept.status).toBe(200);
    const admin2Id = admin2Accept.data.user.id as string;

    // 5. Concurrent dual-admin PATCH demotion MUST serialize to [200, 409] with >= 1 admin left
    const patchResults = await Promise.all([
      admin1.json(
        `/api/admin/spaces/forth-community-pantry/members/${admin1Id}`,
        { method: 'PATCH', json: { role: 'editor' } },
      ),
      admin2.json(
        `/api/admin/spaces/forth-community-pantry/members/${admin2Id}`,
        { method: 'PATCH', json: { role: 'editor' } },
      ),
    ]);
    const patchStatuses = patchResults.map((r) => r.status).sort((a, b) => a - b);
    expect(patchStatuses).toEqual([200, 409]);

    const remainingAdminsAfterPatch = await ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(spaceMembers)
      .where(
        and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.role, 'admin')),
      );
    expect(remainingAdminsAfterPatch[0]!.count).toBe(1);

    // Promote the demoted member back to admin so we can test concurrent DELETE
    const survivingClient =
      patchResults[0].status === 409 ? admin1 : admin2;
    const demotedUserId =
      patchResults[0].status === 409 ? admin2Id : admin1Id;
    const rePromote = await survivingClient.json(
      `/api/admin/spaces/forth-community-pantry/members/${demotedUserId}`,
      { method: 'PATCH', json: { role: 'admin' } },
    );
    expect(rePromote.status).toBe(200);

    // 6. Concurrent dual-admin DELETE removal MUST serialize to [200, 409] with >= 1 admin left
    const deleteResults = await Promise.all([
      admin1.json(
        `/api/admin/spaces/forth-community-pantry/members/${admin1Id}`,
        { method: 'DELETE' },
      ),
      admin2.json(
        `/api/admin/spaces/forth-community-pantry/members/${admin2Id}`,
        { method: 'DELETE' },
      ),
    ]);
    const deleteStatuses = deleteResults
      .map((r) => r.status)
      .sort((a, b) => a - b);
    expect(deleteStatuses).toEqual([200, 409]);

    const remainingAdminsAfterDelete = await ctx.db
      .select({ count: sql<number>`count(*)::int` })
      .from(spaceMembers)
      .where(
        and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.role, 'admin')),
      );
    expect(remainingAdminsAfterDelete[0]!.count).toBe(1);
  });

  it('allows super-admin to permanently delete a space, cascades DB rows, cleans up storage blobs, and frees the slug', async () => {
    ctx = await createTestContext({
      envOverrides: {
        KIST_MODE: 'multi-tenant',
        SUPER_ADMIN_EMAIL: 'super@kistcms.org.uk',
        SUPER_ADMIN_PASSWORD: 'SuperPassword2026!',
        SUPER_ADMIN_NAME: 'Platform Super Admin',
      },
    });
    await resetDatabase(ctx.pool);
    await ensureBootstrap(ctx.db, ctx.env);

    const superClient = ctx.createClient();
    const login = await superClient.json('/api/auth/login', {
      method: 'POST',
      json: {
        email: 'super@kistcms.org.uk',
        password: 'SuperPassword2026!',
      },
    });
    expect(login.status).toBe(200);

    // Provision a space with an initial admin invite
    const created = await superClient.json('/api/admin/super/spaces', {
      method: 'POST',
      json: {
        name: 'Disposable Charity Space',
        slug: 'disposable-charity',
        regulator: 'oscr',
        charityNumber: 'SC058888',
        initialAdminEmail: 'admin@disposable.org.uk',
      },
    });
    expect(created.status).toBe(201);
    const spaceId = created.data.space.id as string;

    // Accept invite as space admin and verify non-super-admin cannot delete the space
    const spaceAdmin = ctx.createClient();
    const accept = await spaceAdmin.json(
      `/api/invites/${created.data.invite.token}/accept`,
      {
        method: 'POST',
        json: {
          name: 'Space Admin',
          email: 'admin@disposable.org.uk',
          password: 'SpaceAdminPassword2026!',
        },
      },
    );
    expect(accept.status).toBe(200);

    const forbiddenDelete = await spaceAdmin.json(
      `/api/admin/super/spaces/${spaceId}`,
      { method: 'DELETE' },
    );
    expect(forbiddenDelete.status).toBe(403);

    // Seed content type, entry, and asset + storage blob inside the space
    const [ct] = await ctx.db
      .insert(contentTypes)
      .values({ spaceId, apiId: 'notice', name: 'Notice', fields: [] })
      .returning();
    await ctx.db.insert(entries).values({
      spaceId,
      contentTypeId: ct!.id,
      status: 'draft',
      fields: {},
    });
    const storageKey = `spaces/${spaceId}/test-blob.txt`;
    await ctx.storage.put(storageKey, Buffer.from('hello'), 'text/plain');
    await ctx.db.insert(assets).values({
      spaceId,
      storageKey,
      storageDriver: ctx.storage.driver,
      filename: 'test-blob.txt',
      mimeType: 'text/plain',
      sizeBytes: 5,
    });
    expect(await ctx.storage.exists(storageKey)).toBe(true);

    // Super-admin deletes the space permanently
    const del = await superClient.json(`/api/admin/super/spaces/${spaceId}`, {
      method: 'DELETE',
    });
    expect(del.status).toBe(200);
    expect(del.data).toMatchObject({
      deleted: true,
      id: spaceId,
      slug: 'disposable-charity',
    });

    // DB rows cascaded and storage blob removed
    expect(
      await ctx.db.select().from(spaces).where(eq(spaces.id, spaceId)),
    ).toHaveLength(0);
    expect(
      await ctx.db.select().from(contentTypes).where(eq(contentTypes.spaceId, spaceId)),
    ).toHaveLength(0);
    expect(
      await ctx.db.select().from(entries).where(eq(entries.spaceId, spaceId)),
    ).toHaveLength(0);
    expect(
      await ctx.db.select().from(assets).where(eq(assets.spaceId, spaceId)),
    ).toHaveLength(0);
    expect(
      await ctx.db.select().from(spaceMembers).where(eq(spaceMembers.spaceId, spaceId)),
    ).toHaveLength(0);
    expect(await ctx.storage.exists(storageKey)).toBe(false);

    // Audit log recorded with spaceId = null
    const delLogs = await ctx.db
      .select()
      .from(auditLogs)
      .where(
        and(
          eq(auditLogs.action, 'super.space.deleted'),
          eq(auditLogs.targetId, spaceId),
        ),
      );
    expect(delLogs).toHaveLength(1);
    expect(delLogs[0]!.spaceId).toBeNull();

    // Deleting again returns 404
    const delAgain = await superClient.json(
      `/api/admin/super/spaces/${spaceId}`,
      { method: 'DELETE' },
    );
    expect(delAgain.status).toBe(404);

    // Slug is now free to reuse
    const recreated = await superClient.json('/api/admin/super/spaces', {
      method: 'POST',
      json: {
        name: 'Recreated Charity Space',
        slug: 'disposable-charity',
      },
    });
    expect(recreated.status).toBe(201);
  });
});
