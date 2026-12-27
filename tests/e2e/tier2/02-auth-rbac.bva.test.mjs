/**
 * Tier 2 BVA & Security E2E Tests — Area 2: Auth, Sessions, CSRF, Magic Links & RBAC
 * Test IDs: T2-AUTH-01 .. T2-AUTH-09 (9 tests)
 *
 * Opaque-box contract: verifies repeat setup block (409), invalid login rejections,
 * CSRF origin/header enforcement (403), revoked/forged cookies (401), single-use
 * magic links, boundary invite passwords, editor/reviewer privilege escalation
 * blocks (403), and cross-space multi-tenant IDOR isolation (403).
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';

import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  assertStatus,
  assertErrorEnvelope,
  extractEntity,
  extractId,
  extractList,
  extractInviteToken,
} from '../helpers/http-client.mjs';
import {
  createValidPngBuffer,
  uniqueApiId,
  uniqueEmail,
  uniqueSlug,
} from '../helpers/fixtures.mjs';
import {
  ensureAuthenticatedAdmin,
  ensureMultiTenantSuperAdmin,
  createCleanupRegistry,
  getLogFileSize,
  readMagicLinkTokenFromLogs,
  pollUntil,
} from '../helpers/bootstrap.mjs';

/**
 * Resolve multi-tenant URL if explicitly configured or if primary baseUrl runs in multi-tenant mode.
 */
function resolveMultiTenantUrl(cfg, primaryMode) {
  if (cfg.multiTenantUrl) return cfg.multiTenantUrl;
  if (primaryMode === 'multi-tenant') return cfg.baseUrl;
  return '';
}

/**
 * Invite and accept a new space member, returning authenticated client + userId.
 */
async function provisionRoleMember(adminClient, targetBaseUrl, spaceSlug, role, cleanup) {
  const email = uniqueEmail(`t2-${role}`);
  const password = 'RoleUserPass123!';
  const name = `Tier2 ${role}`;

  const invRes = await adminClient.post(
    `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/invites`,
    { json: { role, email } }
  );
  assertStatus(invRes, [200, 201], `Create ${role} invite`);
  const token = extractInviteToken(invRes.json);
  const inviteId = extractId(invRes.json);
  assert.ok(token, `Invite token missing from response: ${invRes.rawText}`);

  if (inviteId) {
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/invites/${encodeURIComponent(inviteId)}`
      );
    }, `delete ${role} invite ${inviteId}`);
  }

  const memberClient = createAdminClient(targetBaseUrl);
  const acceptRes = await memberClient.post(
    `/api/invites/${encodeURIComponent(token)}/accept`,
    { json: { name, email, password } }
  );
  assertStatus(acceptRes, [200, 201], `Accept ${role} invite`);

  if (!memberClient.jar.get('cairn_session')) {
    const loginRes = await memberClient.post('/api/auth/login', {
      json: { email, password },
    });
    assertStatus(loginRes, 200, `Login as ${role}`);
  }

  const meRes = await memberClient.get('/api/auth/me');
  assertStatus(meRes, 200, `GET /api/auth/me for ${role}`);
  const userObj = meRes.json?.user || extractEntity(meRes.json, ['user']);
  const userId = extractId(userObj);
  assert.ok(userId, `Unable to determine userId for ${role}: ${meRes.rawText}`);

  cleanup.add(async () => {
    await adminClient.delete(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/members/${encodeURIComponent(userId)}`
    );
  }, `remove ${role} member ${userId}`);

  return { client: memberClient, userId, email, password };
}

describe('Tier 2 BVA & Security — 02 Auth, CSRF & RBAC', () => {
  const cfg = getConfig();
  const cleanup = createCleanupRegistry();
  let adminClient;
  let spaceSlug;
  let primaryMode;

  before(async () => {
    const auth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    adminClient = auth.client;
    spaceSlug = auth.defaultSpace?.slug || cfg.spaceSlug;
    primaryMode = auth.mode;
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('T2-AUTH-01: Repeat POST /api/auth/setup is blocked with 409 and issues no session', async () => {
    const attackerEmail = uniqueEmail('attacker-setup');
    const attackerPassword = 'Password123!';
    const anon = createAdminClient(cfg.baseUrl);

    const setupRes = await anon.post('/api/auth/setup', {
      json: { email: attackerEmail, password: attackerPassword, name: 'Attacker' },
    });
    assertErrorEnvelope(setupRes, 409);

    const hasSessionCookie = setupRes.setCookies.some((c) => c.startsWith('cairn_session='));
    assert.equal(hasSessionCookie, false, 'Rejected setup must NOT emit cairn_session cookie');
    assert.equal(anon.jar.get('cairn_session'), undefined, 'Cookie jar must not hold cairn_session');

    const loginRes = await anon.post('/api/auth/login', {
      json: { email: attackerEmail, password: attackerPassword },
    });
    assertErrorEnvelope(loginRes, 401);
  });

  test('T2-AUTH-02: Wrong password, unknown email, empty password, and malformed email rejected', async () => {
    const anon = createAdminClient(cfg.baseUrl);

    const wrongPw = await anon.post('/api/auth/login', {
      json: { email: cfg.adminEmail, password: 'DefinitelyWrongPassword!999' },
    });
    assertErrorEnvelope(wrongPw, 401);
    assert.equal(
      wrongPw.setCookies.some((c) => /^cairn_session=[^;\s]+/.test(c)),
      false,
      'Wrong password must not set cairn_session'
    );

    const unknownEmail = await anon.post('/api/auth/login', {
      json: { email: uniqueEmail('unknown-login'), password: cfg.adminPassword },
    });
    assertErrorEnvelope(unknownEmail, 401);
    assert.equal(
      unknownEmail.setCookies.some((c) => /^cairn_session=[^;\s]+/.test(c)),
      false,
      'Unknown email must not set cairn_session'
    );

    const emptyPw = await anon.post('/api/auth/login', {
      json: { email: cfg.adminEmail, password: '' },
    });
    assertErrorEnvelope(emptyPw, [400, 401, 422]);

    const malformedEmail = await anon.post('/api/auth/login', {
      json: { email: 'not-an-email', password: cfg.adminPassword },
    });
    assertErrorEnvelope(malformedEmail, [400, 401, 422]);
  });

  test('T2-AUTH-03: Missing CSRF header and cross-origin Origin blocked with 403 on mutating /api/admin/*', async () => {
    const blockedApiIdA = uniqueApiId('csrf_none');
    const blockedApiIdB = uniqueApiId('csrf_evil');

    const payloadA = {
      apiId: blockedApiIdA,
      name: 'CSRF Blocked No Header',
      fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
    };
    const resNoCsrf = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types`,
      { json: payloadA, csrf: 'none' }
    );
    assertErrorEnvelope(resNoCsrf, 403);

    const payloadB = {
      apiId: blockedApiIdB,
      name: 'CSRF Blocked Evil Origin',
      fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
    };
    const resEvilOrigin = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types`,
      {
        json: payloadB,
        csrf: 'none',
        headers: { Origin: 'https://evil.example.com' },
      }
    );
    assertErrorEnvelope(resEvilOrigin, 403);

    // Verify neither content type was created
    const checkA = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types/${encodeURIComponent(blockedApiIdA)}`
    );
    assertErrorEnvelope(checkA, 404);

    const checkB = await adminClient.get(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types/${encodeURIComponent(blockedApiIdB)}`
    );
    assertErrorEnvelope(checkB, 404);
  });

  test('T2-AUTH-04: Revoked, forged, and empty session cookies return 401 on protected endpoints', async () => {
    const fresh = createAdminClient(cfg.baseUrl);
    const loginRes = await fresh.post('/api/auth/login', {
      json: { email: cfg.adminEmail, password: cfg.adminPassword },
    });
    assertStatus(loginRes, 200, 'Login fresh session for revocation check');
    const originalCookie = fresh.jar.get('cairn_session');
    assert.ok(originalCookie && originalCookie.length > 0, 'Expected non-empty cairn_session');

    const logoutRes = await fresh.post('/api/auth/logout');
    assertStatus(logoutRes, [200, 204], 'POST /api/auth/logout');

    const probes = [
      { label: 'revoked cookie', cookieHeader: `cairn_session=${originalCookie}` },
      { label: 'forged cookie', cookieHeader: 'cairn_session=deadbeefdeadbeefdeadbeefdeadbeef' },
      { label: 'empty cookie', cookieHeader: 'cairn_session=' },
    ];

    for (const probe of probes) {
      const anon = createAdminClient(cfg.baseUrl);
      const meRes = await anon.get('/api/auth/me', {
        headers: { Cookie: probe.cookieHeader },
      });
      assertErrorEnvelope(meRes, 401);

      const spaceRes = await anon.get(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`,
        { headers: { Cookie: probe.cookieHeader } }
      );
      assertErrorEnvelope(spaceRes, 401);
    }
  });

  test('T2-AUTH-05: Magic-link fabricated token rejected and issued token is strictly single-use', async (t) => {
    const anon = createAdminClient(cfg.baseUrl);

    const forgedRes = await anon.post('/api/auth/magic-link/verify', {
      json: { token: 'forged-token-0000' },
    });
    assertErrorEnvelope(forgedRes, [400, 401]);

    const logOffset = getLogFileSize(cfg.serverLogPath);
    const reqRes = await anon.post('/api/auth/magic-link/request', {
      json: { email: cfg.adminEmail },
    });
    assertStatus(reqRes, 200, 'POST /api/auth/magic-link/request');

    let token =
      reqRes.json?.token ||
      reqRes.json?.devToken ||
      reqRes.json?.magicLinkToken ||
      null;

    if (!token && cfg.serverLogPath) {
      token = await pollUntil(
        () => readMagicLinkTokenFromLogs(cfg.serverLogPath, logOffset).token,
        { timeoutMs: 5000, intervalMs: 150, label: 'magic-link token in server log' }
      );
    }

    if (!token) {
      t.skip(
        'CAIRN_SERVER_LOG_PATH not set and response hides token; cannot run single-use replay phase (forged token rejection verified)'
      );
      return;
    }

    const consumerA = createAdminClient(cfg.baseUrl);
    const firstUse = await consumerA.post('/api/auth/magic-link/verify', {
      json: { token },
    });
    assertStatus(firstUse, 200, 'First magic-link verification must succeed');
    assert.ok(consumerA.jar.get('cairn_session'), 'First verification must set cairn_session');

    const consumerB = createAdminClient(cfg.baseUrl);
    const replayUse = await consumerB.post('/api/auth/magic-link/verify', {
      json: { token },
    });
    assertErrorEnvelope(replayUse, [400, 401]);
    assert.equal(
      consumerB.jar.get('cairn_session'),
      undefined,
      'Replayed magic-link must NOT issue a session'
    );
  });

  test('T2-AUTH-06: Boundary passwords and invalid email rejected on invite accept without consuming invite', async () => {
    const invRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/invites`,
      { json: { role: 'editor' } }
    );
    assertStatus(invRes, [200, 201], 'Create shareable invite for password BVA');
    const token = extractInviteToken(invRes.json);
    const inviteId = extractId(invRes.json);
    assert.ok(token, `Missing invite token: ${invRes.rawText}`);

    if (inviteId) {
      cleanup.add(async () => {
        await adminClient.delete(
          `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/invites/${encodeURIComponent(inviteId)}`
        );
      }, `delete BVA invite ${inviteId}`);
    }

    const anon = createAdminClient(cfg.baseUrl);

    const shortPw = await anon.post(`/api/invites/${encodeURIComponent(token)}/accept`, {
      json: { name: 'Short Pass', email: uniqueEmail('short-pw'), password: 'short' },
    });
    assertErrorEnvelope(shortPw, [400, 422]);

    const emptyPw = await anon.post(`/api/invites/${encodeURIComponent(token)}/accept`, {
      json: { name: 'Empty Pass', email: uniqueEmail('empty-pw'), password: '' },
    });
    assertErrorEnvelope(emptyPw, [400, 422]);

    const badEmail = await anon.post(`/api/invites/${encodeURIComponent(token)}/accept`, {
      json: { name: 'Bad Email', email: 'bad-email', password: 'ValidPassword123!' },
    });
    assertErrorEnvelope(badEmail, [400, 422]);

    // Invite MUST still be unconsumed
    const inspectRes = await anon.get(`/api/invites/${encodeURIComponent(token)}`);
    assertStatus(inspectRes, 200, 'Rejected accepts must leave invite unconsumed');
  });

  test('T2-AUTH-07: Editor privilege escalation attempts all return 403 and role remains editor', async () => {
    const ctApiId = uniqueApiId('ed_guard');
    const ctRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types`,
      {
        json: {
          apiId: ctApiId,
          name: 'Editor Guard Type',
          fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
        },
      }
    );
    assertStatus(ctRes, [200, 201], 'Create test CT for editor escalation test');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/content-types/${encodeURIComponent(ctApiId)}`
      );
    }, `delete CT ${ctApiId}`);

    const { client: editorClient, userId: editorUserId } = await provisionRoleMember(
      adminClient,
      cfg.baseUrl,
      spaceSlug,
      'editor',
      cleanup
    );

    const spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;

    // Seed an entry and an asset to verify editor is blocked from permanent DELETE (403)
    const entryRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: 'Editor Delete Target Entry' } },
    });
    assertStatus(entryRes, [200, 201], 'Create target entry for editor DELETE 403 check');
    const entryId = extractId(entryRes.json);
    assert.ok(entryId, `Missing entry id: ${entryRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryId)}`);
    }, `delete editor guard entry ${entryId}`);

    const assetRes = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: createValidPngBuffer(64, 64),
      filename: `${uniqueSlug('ed-asset')}.png`,
      mimeType: 'image/png',
      fields: { altText: 'Editor guard asset' },
    });
    assertStatus(assetRes, [200, 201], 'Upload target asset for editor DELETE 403 check');
    const assetId = extractId(assetRes.json);
    assert.ok(assetId, `Missing asset id: ${assetRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/assets/${encodeURIComponent(assetId)}`);
    }, `delete editor guard asset ${assetId}`);

    const attempts = [
      () => editorClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryId)}`),
      () => editorClient.delete(`${spaceBase}/assets/${encodeURIComponent(assetId)}`),
      () => editorClient.patch(spaceBase, { json: { name: 'Hijacked By Editor' } }),
      () =>
        editorClient.post(`${spaceBase}/content-types`, {
          json: {
            apiId: uniqueApiId('ed_new'),
            name: 'Editor Created CT',
            fields: [{ id: 'title', name: 'Title', type: 'short_text' }],
          },
        }),
      () =>
        editorClient.patch(`${spaceBase}/content-types/${encodeURIComponent(ctApiId)}`, {
          json: { name: 'Editor Mutated CT' },
        }),
      () => editorClient.delete(`${spaceBase}/content-types/${encodeURIComponent(ctApiId)}`),
      () =>
        editorClient.post(`${spaceBase}/api-keys`, {
          json: { name: uniqueSlug('ed-key'), type: 'delivery' },
        }),
      () =>
        editorClient.post(`${spaceBase}/webhooks`, {
          json: {
            name: 'Editor Forbidden Hook',
            url: 'https://example.com/editor-hook',
            events: ['entry.published'],
          },
        }),
      () =>
        editorClient.post(`${spaceBase}/invites`, {
          json: { role: 'admin', email: uniqueEmail('ed-escalate') },
        }),
      () =>
        editorClient.patch(`${spaceBase}/members/${encodeURIComponent(editorUserId)}`, {
          json: { role: 'admin' },
        }),
    ];

    for (const runAttempt of attempts) {
      const res = await runAttempt();
      assertErrorEnvelope(res, 403);
    }

    // Confirm entry and asset remain intact after denied permanent DELETE attempts
    assertStatus(
      await adminClient.get(`${spaceBase}/entries/${encodeURIComponent(entryId)}`),
      200,
      'Entry must remain retrievable after editor DELETE 403'
    );
    assertStatus(
      await createAdminClient(cfg.baseUrl).get(
        `/api/media/${encodeURIComponent(spaceSlug)}/${encodeURIComponent(assetId)}`
      ),
      200,
      'Asset must remain retrievable after editor DELETE 403'
    );

    // Confirm editor's role was NOT escalated
    const membersRes = await adminClient.get(`${spaceBase}/members`);
    assertStatus(membersRes, 200, 'Verify members after editor escalation attempts');
    const members = extractList(membersRes.json, ['members', 'items', 'data']);
    const editorRecord = members.find(
      (m) => m.userId === editorUserId || m.id === editorUserId || m.user?.id === editorUserId
    );
    assert.ok(editorRecord, 'Editor member record must still exist');
    assert.equal(editorRecord.role, 'editor', 'Editor role must remain editor');
  });

  test('T2-AUTH-08: Reviewer privilege escalation attempts all return 403', async () => {
    const spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;
    const ctApiId = uniqueApiId('rev_guard');

    const ctRes = await adminClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: ctApiId,
        name: 'Reviewer Guard Type',
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertStatus(ctRes, [200, 201], 'Create test CT for reviewer test');
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/content-types/${encodeURIComponent(ctApiId)}`);
    }, `delete CT ${ctApiId}`);

    const entryRes = await adminClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: 'Reviewer Target Entry' } },
    });
    assertStatus(entryRes, [200, 201], 'Create target entry for reviewer test');
    const entryId = extractId(entryRes.json);
    assert.ok(entryId, `Missing entry id: ${entryRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryId)}`);
    }, `delete entry ${entryId}`);

    const assetRes = await adminClient.upload(`${spaceBase}/assets`, {
      buffer: createValidPngBuffer(64, 64),
      filename: `${uniqueSlug('rev-asset')}.png`,
      mimeType: 'image/png',
      fields: { altText: 'Reviewer guard asset' },
    });
    assertStatus(assetRes, [200, 201], 'Upload target asset for reviewer test');
    const assetId = extractId(assetRes.json);
    assert.ok(assetId, `Missing asset id: ${assetRes.rawText}`);
    cleanup.add(async () => {
      await adminClient.delete(`${spaceBase}/assets/${encodeURIComponent(assetId)}`);
    }, `delete asset ${assetId}`);

    const { client: reviewerClient } = await provisionRoleMember(
      adminClient,
      cfg.baseUrl,
      spaceSlug,
      'reviewer',
      cleanup
    );

    const attempts = [
      () =>
        reviewerClient.post(`${spaceBase}/entries`, {
          json: { contentType: ctApiId, fields: { title: 'Reviewer Created' } },
        }),
      () =>
        reviewerClient.patch(`${spaceBase}/entries/${encodeURIComponent(entryId)}`, {
          json: { fields: { title: 'Reviewer Edited' } },
        }),
      () => reviewerClient.delete(`${spaceBase}/entries/${encodeURIComponent(entryId)}`),
      () =>
        reviewerClient.upload(`${spaceBase}/assets`, {
          buffer: createValidPngBuffer(32, 32),
          filename: `${uniqueSlug('rev-upload')}.png`,
          mimeType: 'image/png',
          fields: { altText: 'Should fail' },
        }),
      () => reviewerClient.delete(`${spaceBase}/assets/${encodeURIComponent(assetId)}`),
      () => reviewerClient.post(`${spaceBase}/blueprints/install-all`),
      () =>
        reviewerClient.post(`${spaceBase}/api-keys`, {
          json: { name: uniqueSlug('rev-key'), type: 'delivery' },
        }),
      () =>
        reviewerClient.post(`${spaceBase}/webhooks`, {
          json: {
            name: 'Reviewer Forbidden Hook',
            url: 'https://example.com/rev-hook',
            events: ['entry.published'],
          },
        }),
    ];

    for (const runAttempt of attempts) {
      const res = await runAttempt();
      assertErrorEnvelope(res, 403);
    }
  });

  test('T2-AUTH-09: Cross-space Admin IDOR isolation blocks Space A admin from Space B resources (403)', async (t) => {
    const mtUrl = resolveMultiTenantUrl(cfg, primaryMode);
    if (!mtUrl) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const superAuth = await ensureMultiTenantSuperAdmin(mtUrl);
    const superClient = superAuth.client;

    const slugA = uniqueSlug('idor-a');
    const slugB = uniqueSlug('idor-b');

    const spARes = await superClient.post('/api/admin/super/spaces', {
      json: { name: 'IDOR Space A', slug: slugA },
    });
    assertStatus(spARes, [200, 201], 'Create Space A');

    const spBRes = await superClient.post('/api/admin/super/spaces', {
      json: { name: 'IDOR Secret Space B', slug: slugB },
    });
    assertStatus(spBRes, [200, 201], 'Create Space B');

    // Provision a Space A admin (NOT a member of Space B)
    const { client: adminAClient } = await provisionRoleMember(
      superClient,
      mtUrl,
      slugA,
      'admin',
      cleanup
    );

    // Seed resources inside Space B
    const bBase = `/api/admin/spaces/${encodeURIComponent(slugB)}`;
    const ctB = uniqueApiId('secret_b');
    const ctBRes = await superClient.post(`${bBase}/content-types`, {
      json: {
        apiId: ctB,
        name: 'Secret Type B',
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertStatus(ctBRes, [200, 201], 'Create Space B CT');

    const secretTitle = `Confidential-SpaceB-${uniqueSlug('val')}`;
    const entryBRes = await superClient.post(`${bBase}/entries`, {
      json: { contentType: ctB, fields: { title: secretTitle } },
    });
    assertStatus(entryBRes, [200, 201], 'Create Space B entry');
    const entryBId = extractId(entryBRes.json);

    const assetBRes = await superClient.upload(`${bBase}/assets`, {
      buffer: createValidPngBuffer(32, 32),
      filename: `${uniqueSlug('secret-b')}.png`,
      mimeType: 'image/png',
      fields: { altText: 'Confidential Space B image' },
    });
    assertStatus(assetBRes, [200, 201], 'Create Space B asset');
    const assetBId = extractId(assetBRes.json);

    const crossSpaceCalls = [
      () => adminAClient.get(bBase),
      () => adminAClient.get(`${bBase}/entries`),
      () =>
        adminAClient.post(`${bBase}/entries`, {
          json: { contentType: ctB, fields: { title: 'Cross-tenant inject' } },
        }),
      () =>
        adminAClient.patch(`${bBase}/entries/${encodeURIComponent(entryBId)}`, {
          json: { fields: { title: 'Cross-tenant overwrite' } },
        }),
      () => adminAClient.delete(`${bBase}/entries/${encodeURIComponent(entryBId)}`),
      () => adminAClient.get(`${bBase}/assets`),
      () => adminAClient.delete(`${bBase}/assets/${encodeURIComponent(assetBId)}`),
      () => adminAClient.get(`${bBase}/content-types`),
      () =>
        adminAClient.post(`${bBase}/content-types`, {
          json: {
            apiId: uniqueApiId('idor_ct'),
            name: 'Injected CT',
            fields: [{ id: 'title', name: 'Title', type: 'short_text' }],
          },
        }),
      () => adminAClient.get(`${bBase}/api-keys`),
      () => adminAClient.get(`${bBase}/webhooks`),
      () => adminAClient.get(`${bBase}/members`),
    ];

    for (const call of crossSpaceCalls) {
      const res = await call();
      assertErrorEnvelope(res, 403);
      assert.equal(
        res.rawText.includes(secretTitle),
        false,
        'Cross-space 403 must never leak Space B entry content'
      );
      assert.equal(
        res.rawText.includes('IDOR Secret Space B'),
        false,
        'Cross-space 403 must never leak Space B metadata'
      );
    }
  });
});
