/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area C: Hybrid Tenancy, UK Charity Onboarding, Invites, Members & Quotas
 *
 * Tests: T1-TENANCY-01 .. T1-TENANCY-08 (8 tests)
 */

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  assertStatus,
  assertErrorEnvelope,
  extractEntity,
  extractId,
  extractInviteToken,
  extractList,
} from '../helpers/http-client.mjs';
import {
  ensureAuthenticatedAdmin,
  ensureMultiTenantSuperAdmin,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';
import {
  UK_CHARITY_NUMBERS,
  uniqueEmail,
  uniqueSlug,
} from '../helpers/fixtures.mjs';

const cfg = getConfig();

/**
 * Resolve multi-tenant base URL or return null if unavailable.
 */
async function resolveMultiTenantUrl() {
  if (cfg.multiTenantUrl) return cfg.multiTenantUrl;
  const probe = await createAdminClient(cfg.baseUrl).get('/healthz');
  if (probe.status === 200 && probe.json?.mode === 'multi-tenant') {
    return cfg.baseUrl;
  }
  return null;
}

/**
 * Submit a public UK charity space onboarding request to a multi-tenant instance.
 */
async function submitSpaceRequest(mtBaseUrl, { charityName, charityNumber, regulator, desiredSlug }) {
  const anon = createAdminClient(mtBaseUrl);
  return anon.post('/api/public/space-requests', {
    json: {
      charityName,
      charityNumber,
      regulator,
      contactName: 'Fiona MacLeod',
      contactEmail: uniqueEmail('charity-contact'),
      desiredSlug,
    },
  });
}

describe('Tier 1 — Hybrid Tenancy, Onboarding, Invites, Members & Quotas', () => {
  const cleanup = createCleanupRegistry();

  after(async () => {
    await cleanup.runAll();
  });

  test('T1-TENANCY-01: Single-tenant auto-bootstraps primary charity space with en-GB locale', async () => {
    const { client, defaultSpace } = await ensureAuthenticatedAdmin(cfg.baseUrl);
    assert.ok(defaultSpace && defaultSpace.slug, 'Expected auto-bootstrapped default space in /api/auth/me');
    assert.equal(
      defaultSpace.slug,
      cfg.spaceSlug,
      `Expected primary space slug '${cfg.spaceSlug}', got '${defaultSpace.slug}'`
    );

    const spaceRes = await client.get(`/api/admin/spaces/${encodeURIComponent(defaultSpace.slug)}`);
    assertStatus(spaceRes, 200, 'GET /api/admin/spaces/:slug');
    const space = extractEntity(spaceRes.json);

    assert.ok(typeof space.id === 'string' && space.id.length > 0, 'Expected space.id');
    assert.equal(space.slug, defaultSpace.slug);
    assert.ok(typeof space.name === 'string' && space.name.trim().length > 0, 'Expected space.name');
    const defaultLocale = space.defaultLocale ?? space.default_locale;
    assert.equal(defaultLocale, 'en-GB', `Expected defaultLocale 'en-GB', got '${defaultLocale}'`);
    assert.ok(
      Array.isArray(space.locales) && space.locales.includes('en-GB'),
      `Expected locales array containing 'en-GB', got ${JSON.stringify(space.locales)}`
    );
  });

  test('T1-TENANCY-02: Single-tenant rejects multi-tenant onboarding and super-admin routes with 403 MULTI_TENANT_DISABLED', async () => {
    const { client: adminClient } = await ensureAuthenticatedAdmin(cfg.baseUrl);
    const anon = createAdminClient(cfg.baseUrl);

    const reqRes = await anon.post('/api/public/space-requests', {
      json: {
        charityName: 'Leith Mutual Aid',
        charityNumber: UK_CHARITY_NUMBERS.valid.oscr,
        regulator: 'OSCR',
        contactName: 'Ewan Stewart',
        contactEmail: uniqueEmail('st-blocked'),
        desiredSlug: uniqueSlug('st-blocked'),
      },
    });
    assertErrorEnvelope(reqRes, 403, 'MULTI_TENANT_DISABLED');

    const superSpacesRes = await adminClient.get('/api/admin/super/spaces');
    assertErrorEnvelope(superSpacesRes, 403, 'MULTI_TENANT_DISABLED');

    const superRequestsRes = await adminClient.get('/api/admin/super/space-requests');
    assertErrorEnvelope(superRequestsRes, 403, 'MULTI_TENANT_DISABLED');
  });

  test('T1-TENANCY-03: Multi-tenant public space-requests accepts valid OSCR, CCEW, and CCNI charity numbers', async (t) => {
    const mtUrl = await resolveMultiTenantUrl();
    if (!mtUrl) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const cases = [
      {
        label: 'OSCR',
        charityName: 'Edinburgh Food Solidarity',
        charityNumber: UK_CHARITY_NUMBERS.valid.oscr,
        regulator: 'OSCR',
        desiredSlug: uniqueSlug('oscr-charity'),
      },
      {
        label: 'CCEW',
        charityName: 'Yorkshire Community Support',
        charityNumber: '1185234',
        regulator: 'CCEW',
        desiredSlug: uniqueSlug('ccew-charity'),
      },
      {
        label: 'CCNI',
        charityName: 'Belfast Harbour Hub',
        charityNumber: 'NIC104567',
        regulator: 'CCNI',
        desiredSlug: uniqueSlug('ccni-charity'),
      },
    ];

    for (const c of cases) {
      const res = await submitSpaceRequest(mtUrl, c);
      assertStatus(res, [200, 201], `POST /api/public/space-requests (${c.label})`);
      const reqObj = extractEntity(res.json);
      const id = extractId(reqObj);
      assert.ok(id, `Expected non-empty request id for ${c.label}: ${res.rawText}`);
      assert.equal(
        reqObj.status,
        'pending',
        `Expected status === 'pending' for ${c.label}, got '${reqObj.status}'`
      );
    }
  });

  test('T1-TENANCY-04: Super-Admin lists onboarding queue, approves OSCR request with invite, and rejects CCNI request', async (t) => {
    const mtUrl = await resolveMultiTenantUrl();
    if (!mtUrl) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const { client: superClient } = await ensureMultiTenantSuperAdmin(mtUrl);

    const oscrSlug = uniqueSlug('queue-oscr');
    const ccniSlug = uniqueSlug('queue-ccni');

    const oscrSubmit = await submitSpaceRequest(mtUrl, {
      charityName: 'Portobello Youth Collective',
      charityNumber: UK_CHARITY_NUMBERS.valid.oscrAlt,
      regulator: 'OSCR',
      desiredSlug: oscrSlug,
    });
    assertStatus(oscrSubmit, [200, 201], 'Submit OSCR request');
    const oscrReqId = extractId(oscrSubmit.json);
    assert.ok(oscrReqId, 'Expected OSCR request id');

    const ccniSubmit = await submitSpaceRequest(mtUrl, {
      charityName: 'Derry Duplicate Submission Trust',
      charityNumber: UK_CHARITY_NUMBERS.valid.ccni,
      regulator: 'CCNI',
      desiredSlug: ccniSlug,
    });
    assertStatus(ccniSubmit, [200, 201], 'Submit CCNI request');
    const ccniReqId = extractId(ccniSubmit.json);
    assert.ok(ccniReqId, 'Expected CCNI request id');

    // 1. List queue
    const listRes = await superClient.get('/api/admin/super/space-requests');
    assertStatus(listRes, 200, 'GET /api/admin/super/space-requests');
    const requests = extractList(listRes.json);
    const ids = new Set(requests.map((r) => r.id));
    assert.ok(ids.has(oscrReqId), 'Queue list must include OSCR request ID');
    assert.ok(ids.has(ccniReqId), 'Queue list must include CCNI request ID');

    // 2. Approve OSCR request
    const approveRes = await superClient.post(
      `/api/admin/super/space-requests/${encodeURIComponent(oscrReqId)}/approve`
    );
    assertStatus(approveRes, [200, 201], 'Approve OSCR space request');
    const provisionedSpace = approveRes.json?.space || extractEntity(approveRes.json, ['space']);
    assert.ok(
      provisionedSpace && typeof provisionedSpace.id === 'string' && provisionedSpace.slug,
      `Approve response must include provisioned space { id, slug }: ${approveRes.rawText}`
    );

    const inviteToken = extractInviteToken(approveRes.json);
    assert.ok(
      inviteToken,
      `Approve response must return admin invite token or inviteUrl: ${approveRes.rawText}`
    );

    const spacesRes = await superClient.get('/api/admin/super/spaces');
    assertStatus(spacesRes, 200, 'GET /api/admin/super/spaces after approve');
    const allSpaces = extractList(spacesRes.json);
    assert.ok(
      allSpaces.some((s) => s.id === provisionedSpace.id || s.slug === provisionedSpace.slug),
      'Provisioned space must appear in super spaces list'
    );

    const inspectInvite = await createAdminClient(mtUrl).get(
      `/api/invites/${encodeURIComponent(inviteToken)}`
    );
    assertStatus(inspectInvite, 200, 'GET /api/invites/:token for approved space');
    const inviteInfo = extractEntity(inspectInvite.json);
    assert.equal(inviteInfo.role, 'admin', 'Approved space invite must grant role="admin"');

    // 3. Reject CCNI request
    const rejectRes = await superClient.post(
      `/api/admin/super/space-requests/${encodeURIComponent(ccniReqId)}/reject`,
      { json: { reason: 'Duplicate submission' } }
    );
    assertStatus(rejectRes, 200, 'Reject CCNI space request');
    const rejectedObj = extractEntity(rejectRes.json);
    assert.equal(rejectedObj.status, 'rejected', 'Rejected request status must be "rejected"');

    const spacesAfterReject = await superClient.get('/api/admin/super/spaces');
    assertStatus(spacesAfterReject, 200);
    const spacesListAfterReject = extractList(spacesAfterReject.json);
    assert.ok(
      !spacesListAfterReject.some((s) => s.slug === ccniSlug),
      'Rejected request must NOT create a space'
    );
  });

  test('T1-TENANCY-05: Super-Admin creates space with quotas, lists it, and patches name & maxEntries', async (t) => {
    const mtUrl = await resolveMultiTenantUrl();
    if (!mtUrl) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const { client: superClient } = await ensureMultiTenantSuperAdmin(mtUrl);
    const slug = uniqueSlug('mt-crud');

    const createRes = await superClient.post('/api/admin/super/spaces', {
      json: {
        name: 'Gorgie Community Hub',
        slug,
        quotaMaxEntries: 50,
        quotaMaxStorageBytes: 5242880,
        quotaMaxApiRequestsMonthly: 1000,
      },
    });
    assertStatus(createRes, 201, 'POST /api/admin/super/spaces');
    const created = extractEntity(createRes.json);
    const spaceId = extractId(created);
    assert.ok(spaceId, 'Expected space id');
    assert.equal(created.slug, slug);
    assert.equal(created.quotaMaxEntries ?? created.maxEntries ?? created.max_entries, 50);
    assert.equal(
      created.quotaMaxStorageBytes ?? created.maxStorageBytes ?? created.max_storage_bytes,
      5242880
    );
    assert.equal(
      created.quotaMaxApiRequestsMonthly ??
        created.maxMonthlyApiRequests ??
        created.max_monthly_api_requests,
      1000
    );

    const list1 = await superClient.get('/api/admin/super/spaces');
    assertStatus(list1, 200);
    assert.ok(extractList(list1.json).some((s) => s.id === spaceId), 'Created space missing from list');

    const patchRes = await superClient.patch(
      `/api/admin/super/spaces/${encodeURIComponent(spaceId)}`,
      { json: { name: 'Updated Charity', quotaMaxEntries: 75 } }
    );
    assertStatus(patchRes, 200, 'PATCH /api/admin/super/spaces/:spaceId');

    const list2 = await superClient.get('/api/admin/super/spaces');
    assertStatus(list2, 200);
    const updated = extractList(list2.json).find((s) => s.id === spaceId);
    assert.ok(updated, 'Updated space missing from super spaces list');
    assert.equal(updated.name, 'Updated Charity');
    assert.equal(updated.quotaMaxEntries ?? updated.maxEntries ?? updated.max_entries, 75);
  });

  test('T1-TENANCY-06: Space invite CRUD, public inspect, acceptance, and deletion', async () => {
    const { client: adminClient, defaultSpace } = await ensureAuthenticatedAdmin(cfg.baseUrl);
    const space = defaultSpace.slug;
    const inviteEmail = uniqueEmail('tenancy-editor');

    // 1. Create invite #1
    const create1 = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/invites`,
      { json: { role: 'editor', email: inviteEmail } }
    );
    assertStatus(create1, 201, 'POST space invite #1');
    const invite1 = extractEntity(create1.json);
    const invite1Id = extractId(invite1);
    const token1 = extractInviteToken(create1.json);
    assert.ok(invite1Id, 'Expected invite id');
    assert.ok(token1, 'Expected invite token');
    assert.equal(invite1.role, 'editor');

    // 2. List invites
    const listRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}/invites`);
    assertStatus(listRes, 200, 'GET space invites');
    assert.ok(
      extractList(listRes.json).some((inv) => inv.id === invite1Id),
      'Created invite must appear in invites list'
    );

    // 3. Unauthenticated public inspect
    const anon = createAdminClient(cfg.baseUrl);
    const inspectRes = await anon.get(`/api/invites/${encodeURIComponent(token1)}`);
    assertStatus(inspectRes, 200, 'GET /api/invites/:token');
    const inspectBody = extractEntity(inspectRes.json);
    assert.equal(inspectBody.role, 'editor');
    const spaceLabel =
      inspectBody.spaceName ?? inspectBody.space_name ?? inspectBody.space?.name ?? inspectBody.space?.slug;
    assert.ok(
      typeof spaceLabel === 'string' && spaceLabel.trim().length > 0,
      `Expected space name/slug in public invite inspect: ${inspectRes.rawText}`
    );

    // 4. Accept invite
    const acceptRes = await anon.post(`/api/invites/${encodeURIComponent(token1)}/accept`, {
      json: { name: 'Tenancy Editor', email: inviteEmail, password: 'CairnInvitePass123!' },
    });
    assertStatus(acceptRes, [200, 201], 'POST /api/invites/:token/accept');
    assert.ok(
      anon.jar.get('cairn_session'),
      'Accepting invite must set cairn_session cookie'
    );

    const membersRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}/members`);
    assertStatus(membersRes, 200, 'GET space members after accept');
    const members = extractList(membersRes.json);
    const joined = members.find((m) => (m.email ?? m.user?.email) === inviteEmail);
    assert.ok(joined, `Expected accepted member ${inviteEmail} in members list`);
    assert.equal(joined.role, 'editor');
    const joinedUserId = joined.userId ?? joined.user_id ?? joined.user?.id ?? joined.id;
    cleanup.add(async () => {
      if (joinedUserId) {
        await adminClient.delete(
          `/api/admin/spaces/${encodeURIComponent(space)}/members/${encodeURIComponent(joinedUserId)}`
        );
      }
    }, `remove accepted member ${joinedUserId}`);

    // 5. Create 2nd invite & delete it
    const create2 = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/invites`,
      { json: { role: 'reviewer', email: uniqueEmail('tenancy-del') } }
    );
    assertStatus(create2, 201, 'POST space invite #2');
    const invite2Id = extractId(create2.json);
    const token2 = extractInviteToken(create2.json);
    assert.ok(invite2Id && token2, 'Expected invite2 id and token');

    const delRes = await adminClient.delete(
      `/api/admin/spaces/${encodeURIComponent(space)}/invites/${encodeURIComponent(invite2Id)}`
    );
    assertStatus(delRes, [200, 204], 'DELETE space invite #2');

    const afterDelInspect = await createAdminClient(cfg.baseUrl).get(
      `/api/invites/${encodeURIComponent(token2)}`
    );
    assertErrorEnvelope(afterDelInspect, [404, 410]);
  });

  test('T1-TENANCY-07: Space member role patch and removal revokes space access', async () => {
    const { client: adminClient, defaultSpace } = await ensureAuthenticatedAdmin(cfg.baseUrl);
    const space = defaultSpace.slug;
    const memberEmail = uniqueEmail('member-patch');

    const inviteRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/invites`,
      { json: { role: 'editor', email: memberEmail } }
    );
    assertStatus(inviteRes, 201, 'Create invite for member patch test');
    const token = extractInviteToken(inviteRes.json);
    assert.ok(token, 'Expected invite token');

    const memberClient = createAdminClient(cfg.baseUrl);
    assertStatus(
      await memberClient.post(`/api/invites/${encodeURIComponent(token)}/accept`, {
        json: { name: 'Role Patch User', email: memberEmail, password: 'CairnMemberPass123!' },
      }),
      [200, 201],
      'Accept member invite'
    );

    const meRes = await memberClient.get('/api/auth/me');
    assertStatus(meRes, 200);
    const userId = extractId(meRes.json?.user || meRes.json);
    assert.ok(userId, 'Expected joined userId');

    // 1. Patch role to reviewer
    const patchRes = await adminClient.patch(
      `/api/admin/spaces/${encodeURIComponent(space)}/members/${encodeURIComponent(userId)}`,
      { json: { role: 'reviewer' } }
    );
    assertStatus(patchRes, 200, 'PATCH member role to reviewer');
    const patched = extractEntity(patchRes.json);
    assert.equal(patched.role, 'reviewer');

    // 2. Verify in members list
    const listRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}/members`);
    assertStatus(listRes, 200);
    const entry = extractList(listRes.json).find(
      (m) => (m.userId ?? m.user_id ?? m.user?.id ?? m.id) === userId
    );
    assert.ok(entry, 'Member not found after role patch');
    assert.equal(entry.role, 'reviewer');

    // 3. Remove member
    const delRes = await adminClient.delete(
      `/api/admin/spaces/${encodeURIComponent(space)}/members/${encodeURIComponent(userId)}`
    );
    assertStatus(delRes, [200, 204], 'DELETE space member');

    // 4. Removed user gets 403 on space admin endpoint
    const revokedRes = await memberClient.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries`
    );
    assertErrorEnvelope(revokedRes, 403);
  });

  test('T1-TENANCY-08: Space settings locale update persists and GET .../stats returns numeric usage & quota metrics', async () => {
    const { client: adminClient, defaultSpace } = await ensureAuthenticatedAdmin(cfg.baseUrl);
    const space = defaultSpace.slug;

    // Capture current settings so teardown restores them cleanly
    const origRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}`);
    assertStatus(origRes, 200);
    const origSpace = extractEntity(origRes.json);
    const origLocales = Array.isArray(origSpace.locales) ? origSpace.locales : ['en-GB'];
    const origDefaultLocale = origSpace.defaultLocale ?? origSpace.default_locale ?? 'en-GB';

    cleanup.add(async () => {
      await adminClient.patch(`/api/admin/spaces/${encodeURIComponent(space)}`, {
        json: { locales: origLocales, defaultLocale: origDefaultLocale },
      });
    }, 'restore space locales');

    const patchRes = await adminClient.patch(`/api/admin/spaces/${encodeURIComponent(space)}`, {
      json: { locales: ['en-GB', 'gd', 'cy'], defaultLocale: 'en-GB' },
    });
    assertStatus(patchRes, 200, 'PATCH space locales');
    const updated = extractEntity(patchRes.json);
    assert.deepEqual(
      updated.locales,
      ['en-GB', 'gd', 'cy'],
      `Expected locales ['en-GB', 'gd', 'cy'], got ${JSON.stringify(updated.locales)}`
    );

    const statsRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(space)}/stats`);
    assertStatus(statsRes, 200, 'GET space stats');
    const stats = statsRes.json;
    assert.ok(stats && typeof stats === 'object', 'Expected JSON object from /stats');

    const pickNumeric = (paths) => {
      for (const pathParts of paths) {
        let cur = stats;
        for (const key of pathParts) {
          if (cur && typeof cur === 'object' && key in cur) {
            cur = cur[key];
          } else {
            cur = undefined;
            break;
          }
        }
        if (typeof cur === 'number' && Number.isFinite(cur) && cur >= 0) {
          return cur;
        }
      }
      return null;
    };

    assert.notEqual(
      pickNumeric([
        ['entriesCount'],
        ['entries', 'total'],
        ['counts', 'entries'],
        ['usage', 'entries'],
        ['totalEntries'],
        ['entries_count'],
      ]),
      null,
      `Expected numeric entries count in /stats: ${statsRes.rawText}`
    );

    assert.notEqual(
      pickNumeric([
        ['contentTypesCount'],
        ['contentTypes'],
        ['counts', 'contentTypes'],
        ['totalContentTypes'],
        ['content_types_count'],
      ]),
      null,
      `Expected numeric contentTypes count in /stats: ${statsRes.rawText}`
    );

    assert.notEqual(
      pickNumeric([
        ['quotas', 'storageBytes', 'used'],
        ['storageBytes'],
        ['storageUsedBytes'],
        ['usage', 'storageBytes'],
        ['assets', 'totalBytes'],
        ['assets', 'storageBytes'],
        ['storage_bytes'],
      ]),
      null,
      `Expected numeric storage bytes in /stats: ${statsRes.rawText}`
    );

    assert.notEqual(
      pickNumeric([
        ['quotas', 'apiRequestsMonthly', 'used'],
        ['monthlyApiRequests'],
        ['apiRequestsThisMonth'],
        ['usage', 'monthlyApiRequests'],
        ['usage', 'apiRequests'],
        ['apiUsage', 'monthly'],
        ['monthly_api_requests'],
      ]),
      null,
      `Expected numeric monthly API usage in /stats: ${statsRes.rawText}`
    );

    assert.notEqual(
      pickNumeric([
        ['assets', 'missingAltText'],
        ['missingAltTextCount'],
        ['missingAltCount'],
        ['accessibility', 'missingAltCount'],
        ['accessibility', 'missingAltAssets'],
        ['assets', 'missingAlt'],
        ['missing_alt_count'],
      ]),
      null,
      `Expected numeric missing alt-text count in /stats: ${statsRes.rawText}`
    );

    assert.notEqual(
      pickNumeric([
        ['quotas', 'entries', 'limit'],
        ['quotas', 'maxEntries'],
        ['limits', 'maxEntries'],
        ['maxEntries'],
        ['quotas', 'max_entries'],
      ]),
      null,
      `Expected numeric quota limits (maxEntries) in /stats: ${statsRes.rawText}`
    );
  });
});
