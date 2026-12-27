/**
 * Tier 1 — Category-Partition Functional Feature Coverage:
 * Area B: Auth, Sessions, Magic Links, Google OAuth & RBAC Matrix
 *
 * Tests: T1-AUTH-01 .. T1-AUTH-10 (10 tests)
 */

import { describe, test, after } from 'node:test';
import assert from 'node:assert/strict';
import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  assertStatus,
  assertErrorEnvelope,
  assertNoInternalLeak,
  extractEntity,
  extractId,
  extractInviteToken,
  extractList,
} from '../helpers/http-client.mjs';
import {
  ensureAuthenticatedAdmin,
  ensureMultiTenantSuperAdmin,
  createCleanupRegistry,
  getLogFileSize,
  readMagicLinkTokenFromLogs,
  pollUntil,
} from '../helpers/bootstrap.mjs';
import {
  createValidPngBuffer,
  uniqueApiId,
  uniqueEmail,
  uniqueSlug,
} from '../helpers/fixtures.mjs';

const cfg = getConfig();

/**
 * Extract a dev-mode magic link token from either a JSON response payload or server stdout logs.
 */
async function extractMagicLinkToken(responseJson, logPath, logOffset) {
  if (responseJson && typeof responseJson === 'object') {
    const candidates = [responseJson, responseJson.data, responseJson.magicLink].filter(
      (o) => o && typeof o === 'object'
    );
    for (const obj of candidates) {
      for (const key of ['token', 'magicLinkToken', 'devToken']) {
        if (typeof obj[key] === 'string' && obj[key].trim().length >= 8) {
          return obj[key].trim();
        }
      }
      for (const urlKey of ['verifyUrl', 'magicLinkUrl', 'url', 'link']) {
        if (typeof obj[urlKey] === 'string') {
          const match = /[?&]token=([A-Za-z0-9._~-]{8,})/.exec(obj[urlKey]);
          if (match && match[1]) return match[1];
        }
      }
    }
  }

  if (logPath) {
    try {
      const found = await pollUntil(
        () => {
          const read = readMagicLinkTokenFromLogs(logPath, logOffset);
          return read.token ? read : null;
        },
        { timeoutMs: 4000, intervalMs: 150, label: 'magic-link token in server logs' }
      );
      return found.token;
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Create a temporary invited user in `spaceSlug` with `role`, accept the invite, and register cleanup.
 */
async function provisionInvitedUser(adminClient, spaceSlug, role, cleanup) {
  const email = uniqueEmail(`rbac-${role}`);
  const password = 'CairnRbacPass123!';
  const name = `E2E ${role} User`;

  const inviteRes = await adminClient.post(
    `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/invites`,
    { json: { role, email } }
  );
  assertStatus(inviteRes, [200, 201], `Create ${role} invite`);
  const token = extractInviteToken(inviteRes.json);
  assert.ok(token, `Expected invite token for ${role} invite: ${inviteRes.rawText}`);

  const userClient = adminClient.cloneAnonymous();
  const acceptRes = await userClient.post(`/api/invites/${encodeURIComponent(token)}/accept`, {
    json: { name, email, password },
  });
  assertStatus(acceptRes, [200, 201], `Accept ${role} invite`);

  const meRes = await userClient.get('/api/auth/me');
  assertStatus(meRes, 200, `GET /api/auth/me for ${role}`);
  const userObj = meRes.json?.user || meRes.json;
  const userId = extractId(userObj);
  assert.ok(userId, `Expected user id for ${role}`);

  cleanup.add(async () => {
    await adminClient.delete(
      `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/members/${encodeURIComponent(userId)}`
    );
  }, `remove ${role} member ${userId}`);

  return { client: userClient, userId, email, password };
}

describe('Tier 1 — Auth, Sessions, Magic Links, OAuth & RBAC', () => {
  const cleanup = createCleanupRegistry();

  after(async () => {
    await cleanup.runAll();
  });

  test('T1-AUTH-01: GET /api/auth/status reports mode, providers, and unauthenticated state', async () => {
    const anon = createAdminClient(cfg.baseUrl);
    const res = await anon.get('/api/auth/status');

    assertStatus(res, 200, 'GET /api/auth/status');
    const body = res.json;
    assert.ok(body && typeof body === 'object', 'Expected JSON object from /api/auth/status');
    assert.equal(typeof body.needsSetup, 'boolean', 'Expected boolean needsSetup');
    assert.equal(body.mode, 'single-tenant', 'Expected mode === "single-tenant"');
    assert.ok(body.providers && typeof body.providers === 'object', 'Expected providers object');
    assert.equal(body.providers.password, true, 'Expected providers.password === true');
    assert.equal(typeof body.providers.magicLink, 'boolean', 'Expected boolean providers.magicLink');
    assert.equal(typeof body.providers.google, 'boolean', 'Expected boolean providers.google');
    assert.equal(body.user, null, 'Expected unauthenticated user === null');
    assert.ok(Array.isArray(body.spaces), 'Expected spaces array');
  });

  test('T1-AUTH-02: First-admin setup or pre-bootstrapped admin login establishes authenticated session', async () => {
    const client = createAdminClient(cfg.baseUrl);
    const statusRes = await client.get('/api/auth/status');
    assertStatus(statusRes, 200, 'GET /api/auth/status');

    if (statusRes.json.needsSetup === true) {
      const setupRes = await client.post('/api/auth/setup', {
        json: {
          email: cfg.adminEmail,
          password: cfg.adminPassword,
          name: cfg.adminName,
        },
      });
      assertStatus(setupRes, [200, 201], 'POST /api/auth/setup');
      const cookieMeta = client.jar.getMeta('cairn_session');
      assert.ok(
        cookieMeta && cookieMeta.value.length > 0,
        'POST /api/auth/setup must set cairn_session cookie'
      );

      const postStatus = await client.cloneAnonymous().get('/api/auth/status');
      assertStatus(postStatus, 200);
      assert.equal(postStatus.json.needsSetup, false, 'needsSetup must be false after setup');
    } else {
      assert.equal(statusRes.json.needsSetup, false);
      const loginRes = await client.post('/api/auth/login', {
        json: { email: cfg.adminEmail, password: cfg.adminPassword },
      });
      assertStatus(loginRes, 200, 'POST /api/auth/login on pre-bootstrapped instance');
      const cookieMeta = client.jar.getMeta('cairn_session');
      assert.ok(
        cookieMeta && cookieMeta.value.length > 0,
        'POST /api/auth/login must set cairn_session cookie'
      );
    }
  });

  test('T1-AUTH-03: POST /api/auth/login sets HttpOnly SameSite=Lax Path=/ cairn_session cookie without leaking passwordHash', async () => {
    await ensureAuthenticatedAdmin(cfg.baseUrl);

    const client = createAdminClient(cfg.baseUrl);
    const res = await client.post('/api/auth/login', {
      json: { email: cfg.adminEmail, password: cfg.adminPassword },
    });

    assertStatus(res, 200, 'POST /api/auth/login');
    assertNoInternalLeak(res);
    assert.ok(
      !/password_?[hH]ash/.test(res.rawText),
      'Login response must never expose passwordHash or password_hash'
    );

    const cookieMeta = client.jar.getMeta('cairn_session');
    assert.ok(cookieMeta, `Expected Set-Cookie for cairn_session; got: ${JSON.stringify(res.setCookies)}`);
    assert.ok(cookieMeta.value.length > 0, 'Expected non-empty cairn_session cookie value');
    assert.equal(cookieMeta.httpOnly, true, `Expected HttpOnly flag on cairn_session: ${cookieMeta.raw}`);
    assert.equal(
      String(cookieMeta.sameSite || '').toLowerCase(),
      'lax',
      `Expected SameSite=Lax on cairn_session: ${cookieMeta.raw}`
    );
    assert.equal(cookieMeta.path, '/', `Expected Path=/ on cairn_session: ${cookieMeta.raw}`);

    const user = res.json?.user || res.json;
    assert.equal(user?.email, cfg.adminEmail, 'Expected login response user.email to match');
  });

  test('T1-AUTH-04: GET /api/auth/me returns authenticated user and space memberships', async () => {
    const { client } = await ensureAuthenticatedAdmin(cfg.baseUrl);
    const res = await client.get('/api/auth/me');

    assertStatus(res, 200, 'GET /api/auth/me');
    const user = res.json?.user || res.json;
    assert.ok(typeof user?.id === 'string' && user.id.length > 0, 'Expected non-empty user.id');
    assert.equal(user.email, cfg.adminEmail, 'Expected user.email to match adminEmail');

    const spaces = res.json?.spaces;
    assert.ok(Array.isArray(spaces) && spaces.length >= 1, 'Expected at least 1 space membership');
    const primary = spaces.find((s) => s.slug === cfg.spaceSlug) || spaces[0];
    assert.ok(typeof primary.id === 'string' && primary.id.length > 0, 'Space missing id');
    assert.ok(typeof primary.slug === 'string' && primary.slug.length > 0, 'Space missing slug');
    assert.ok(
      ['admin', 'super_admin'].includes(primary.role),
      `Expected primary space role admin/super_admin, got '${primary.role}'`
    );
  });

  test('T1-AUTH-05: POST /api/auth/logout clears cookie and revokes server-side Postgres session', async () => {
    await ensureAuthenticatedAdmin(cfg.baseUrl);

    const client = createAdminClient(cfg.baseUrl);
    const loginRes = await client.post('/api/auth/login', {
      json: { email: cfg.adminEmail, password: cfg.adminPassword },
    });
    assertStatus(loginRes, 200, 'Fresh login for logout test');

    const oldCookieValue = client.jar.get('cairn_session');
    assert.ok(oldCookieValue && oldCookieValue.length > 0, 'Expected session token prior to logout');

    const logoutRes = await client.post('/api/auth/logout');
    assertStatus(logoutRes, [200, 204], 'POST /api/auth/logout');

    const clearedHeader = logoutRes.setCookies.find((h) => /^cairn_session=/i.test(h));
    assert.ok(
      clearedHeader,
      `Expected Set-Cookie clearing cairn_session on logout, got: ${JSON.stringify(logoutRes.setCookies)}`
    );
    assert.equal(
      client.jar.get('cairn_session'),
      undefined,
      'CookieJar should have evicted cairn_session via Max-Age=0 or past Expires'
    );

    const replayClient = createAdminClient(cfg.baseUrl);
    replayClient.jar.setRaw('cairn_session', oldCookieValue);
    const replayRes = await replayClient.get('/api/auth/me');
    assertErrorEnvelope(replayRes, 401);
  });

  test('T1-AUTH-06: Magic-link request + POST and GET dev token verification establishes session', async () => {
    await ensureAuthenticatedAdmin(cfg.baseUrl);

    const anon1 = createAdminClient(cfg.baseUrl);
    const offset1 = getLogFileSize(cfg.serverLogPath);
    const req1 = await anon1.post('/api/auth/magic-link/request', {
      json: { email: cfg.adminEmail },
    });
    assertStatus(req1, 200, 'POST /api/auth/magic-link/request (#1)');

    const token1 = await extractMagicLinkToken(req1.json, cfg.serverLogPath, offset1);
    assert.ok(
      token1,
      'Could not extract magic-link token from response or CAIRN_SERVER_LOG_PATH. Run API with EMAIL_DRIVER=console and set CAIRN_SERVER_LOG_PATH.'
    );

    const verifyPostRes = await anon1.post('/api/auth/magic-link/verify', {
      json: { token: token1 },
    });
    assertStatus(verifyPostRes, 200, 'POST /api/auth/magic-link/verify');
    const meta1 = anon1.jar.getMeta('cairn_session');
    assert.ok(meta1 && meta1.value.length > 0, 'POST magic-link verify must set cairn_session');
    assert.equal(meta1.httpOnly, true, 'Magic-link cookie must be HttpOnly');
    assert.equal(String(meta1.sameSite || '').toLowerCase(), 'lax', 'Magic-link cookie must be SameSite=Lax');
    assert.equal(meta1.path, '/', 'Magic-link cookie must have Path=/');

    const me1 = await anon1.get('/api/auth/me');
    assertStatus(me1, 200, 'GET /api/auth/me after POST magic-link verify');
    assert.equal((me1.json?.user || me1.json)?.email, cfg.adminEmail);

    // Second magic link verified via GET /api/auth/magic-link/verify?token=...
    const anon2 = createAdminClient(cfg.baseUrl);
    const offset2 = getLogFileSize(cfg.serverLogPath);
    const req2 = await anon2.post('/api/auth/magic-link/request', {
      json: { email: cfg.adminEmail },
    });
    assertStatus(req2, 200, 'POST /api/auth/magic-link/request (#2)');

    const token2 = await extractMagicLinkToken(req2.json, cfg.serverLogPath, offset2);
    assert.ok(token2, 'Could not extract second magic-link token for GET verify');

    const verifyGetRes = await anon2.get('/api/auth/magic-link/verify', {
      query: { token: token2 },
      redirect: 'manual',
    });
    assertStatus(verifyGetRes, [200, 302, 303], 'GET /api/auth/magic-link/verify?token=...');
    const meta2 = anon2.jar.getMeta('cairn_session');
    assert.ok(meta2 && meta2.value.length > 0, 'GET magic-link verify must set cairn_session');

    const me2 = await anon2.get('/api/auth/me');
    assertStatus(me2, 200, 'GET /api/auth/me after GET magic-link verify');
    assert.equal((me2.json?.user || me2.json)?.email, cfg.adminEmail);
  });

  test('T1-AUTH-07: Google OAuth provider status matches GET /api/auth/google/start behavior', async () => {
    const anon = createAdminClient(cfg.baseUrl);
    const statusRes = await anon.get('/api/auth/status');
    assertStatus(statusRes, 200, 'GET /api/auth/status');
    const googleEnabled = statusRes.json?.providers?.google;
    assert.equal(typeof googleEnabled, 'boolean', 'Expected boolean providers.google');

    const startRes = await anon.get('/api/auth/google/start', { redirect: 'manual' });

    if (!googleEnabled) {
      assertErrorEnvelope(startRes, [400, 404, 501]);
    } else {
      assertStatus(startRes, 302, 'GET /api/auth/google/start when configured');
      const location = startRes.headers.get('location') || '';
      assert.ok(
        location.startsWith('https://accounts.google.com/'),
        `Expected Google OAuth redirect URL, got '${location}'`
      );
      assert.ok(location.includes('code_challenge_method=S256'), 'Expected PKCE S256 parameter');
      assert.ok(location.includes('state='), 'Expected state parameter');
    }
  });

  test('T1-AUTH-08: RBAC matrix enforces editor allowed editorial operations and 403 admin denials', async () => {
    const { client: adminClient, defaultSpace } = await ensureAuthenticatedAdmin(cfg.baseUrl);
    assert.ok(defaultSpace?.slug, 'Expected default space');
    const space = defaultSpace.slug;

    const ctApiId = uniqueApiId('rbac_editor');
    const createCtRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(space)}/content-types`,
      {
        json: {
          apiId: ctApiId,
          name: 'RBAC Editor Test Type',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
          ],
        },
      }
    );
    assertStatus(createCtRes, [200, 201], 'Create content type for editor RBAC');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(ctApiId)}`
      );
    }, `delete content type ${ctApiId}`);

    const { client: editor } = await provisionInvitedUser(adminClient, space, 'editor', cleanup);

    // Allowed operations
    const ctListRes = await editor.get(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`);
    assertStatus(ctListRes, 200, 'editor GET content-types');

    const createEntryRes = await editor.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
      json: {
        contentType: ctApiId,
        slug: uniqueSlug('ed-entry'),
        fields: { title: 'Editor Initial Draft' },
      },
    });
    assertStatus(createEntryRes, [200, 201], 'editor POST entries');
    const entryId = extractId(createEntryRes.json);
    assert.ok(entryId, 'Expected entryId');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`
      );
    }, `delete editor entry ${entryId}`);

    assertStatus(
      await editor.patch(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`,
        { json: { fields: { title: 'Editor Updated Draft' } } }
      ),
      200,
      'editor PATCH entry'
    );
    assertStatus(
      await editor.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/schedule`,
        { json: { scheduledPublishAt: new Date(Date.now() + 3600_000).toISOString() } }
      ),
      200,
      'editor POST schedule'
    );
    assertStatus(
      await editor.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/publish`
      ),
      200,
      'editor POST publish'
    );
    assertStatus(
      await editor.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/unpublish`
      ),
      200,
      'editor POST unpublish'
    );
    assertStatus(
      await editor.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/archive`
      ),
      200,
      'editor POST archive'
    );

    const revRes = await editor.get(
      `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/revisions`
    );
    assertStatus(revRes, 200, 'editor GET revisions');
    assert.ok(extractList(revRes.json).length >= 1, 'Expected at least 1 revision');

    assertStatus(
      await editor.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/revisions/1/rollback`
      ),
      200,
      'editor POST rollback'
    );

    const uploadRes = await editor.upload(`/api/admin/spaces/${encodeURIComponent(space)}/assets`, {
      buffer: createValidPngBuffer(64, 64),
      filename: 'editor-rbac.png',
      mimeType: 'image/png',
      fields: { title: 'Editor Upload', altText: 'Editor image' },
    });
    assertStatus(uploadRes, [200, 201], 'editor POST assets');
    const assetId = extractId(uploadRes.json);
    assert.ok(assetId, 'Expected assetId from editor upload');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(assetId)}`
      );
    }, `delete editor asset ${assetId}`);

    assertStatus(
      await editor.patch(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(assetId)}`,
        { json: { altText: 'Updated editor alt text' } }
      ),
      200,
      'editor PATCH asset'
    );

    // Denied admin-only and permanent-delete operations (all MUST return 403 error envelope)
    assertErrorEnvelope(
      await editor.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`
      ),
      403
    );
    assertErrorEnvelope(
      await editor.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(assetId)}`
      ),
      403
    );

    // Confirm denied permanent deletes left both entry and asset intact
    assertStatus(
      await adminClient.get(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`
      ),
      200,
      'Entry must remain retrievable after editor DELETE 403'
    );
    assertStatus(
      await createAdminClient(cfg.baseUrl).get(
        `/api/media/${encodeURIComponent(space)}/${encodeURIComponent(assetId)}`
      ),
      200,
      'Asset must remain retrievable after editor DELETE 403'
    );

    assertErrorEnvelope(
      await editor.patch(`/api/admin/spaces/${encodeURIComponent(space)}`, {
        json: { name: 'Editor Hijack' },
      }),
      403
    );
    assertErrorEnvelope(
      await editor.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: uniqueApiId('forbidden_ct'),
          name: 'Forbidden',
          fields: [{ id: 'title', name: 'Title', type: 'short_text' }],
        },
      }),
      403
    );
    assertErrorEnvelope(
      await editor.post(`/api/admin/spaces/${encodeURIComponent(space)}/api-keys`, {
        json: { name: 'Forbidden Key', type: 'delivery' },
      }),
      403
    );
    assertErrorEnvelope(
      await editor.post(`/api/admin/spaces/${encodeURIComponent(space)}/webhooks`, {
        json: {
          name: 'Forbidden Hook',
          url: 'https://example.com/hook',
          events: ['entry.published'],
        },
      }),
      403
    );
    assertErrorEnvelope(
      await editor.post(`/api/admin/spaces/${encodeURIComponent(space)}/invites`, {
        json: { role: 'editor', email: uniqueEmail('denied-invite') },
      }),
      403
    );
  });

  test('T1-AUTH-09: RBAC matrix enforces reviewer sign-off permissions and 403 denials', async () => {
    const { client: adminClient, defaultSpace } = await ensureAuthenticatedAdmin(cfg.baseUrl);
    assert.ok(defaultSpace?.slug, 'Expected default space');
    const space = defaultSpace.slug;

    const ctApiId = uniqueApiId('rbac_reviewer');
    assertStatus(
      await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: ctApiId,
          name: 'RBAC Reviewer Test Type',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
          ],
        },
      }),
      [200, 201],
      'Create content type for reviewer RBAC'
    );
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(ctApiId)}`
      );
    }, `delete content type ${ctApiId}`);

    const entryRes = await adminClient.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
      json: {
        contentType: ctApiId,
        slug: uniqueSlug('rev-entry'),
        fields: { title: 'Draft For Review V1' },
      },
    });
    assertStatus(entryRes, [200, 201], 'Admin creates draft for reviewer');
    const entryId = extractId(entryRes.json);
    assert.ok(entryId, 'Expected entryId');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`
      );
    }, `delete reviewer test entry ${entryId}`);

    // Patch once so revision 1 exists cleanly for rollback testing
    assertStatus(
      await adminClient.patch(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`,
        { json: { fields: { title: 'Draft For Review V2' } } }
      ),
      200,
      'Admin updates draft to create revision history'
    );

    const assetRes = await adminClient.upload(`/api/admin/spaces/${encodeURIComponent(space)}/assets`, {
      buffer: createValidPngBuffer(64, 64),
      filename: 'reviewer-target.png',
      mimeType: 'image/png',
      fields: { title: 'Reviewer Asset', altText: 'Accessible test image' },
    });
    assertStatus(assetRes, [200, 201], 'Admin uploads asset for reviewer RBAC');
    const assetId = extractId(assetRes.json);
    assert.ok(assetId, 'Expected assetId');
    cleanup.add(async () => {
      await adminClient.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(assetId)}`
      );
    }, `delete reviewer test asset ${assetId}`);

    const { client: reviewer } = await provisionInvitedUser(adminClient, space, 'reviewer', cleanup);

    // Reviewer allowed reads & sign-off actions
    assertStatus(await reviewer.get(`/api/admin/spaces/${encodeURIComponent(space)}/entries`), 200, 'reviewer GET entries');
    assertStatus(
      await reviewer.get(`/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`),
      200,
      'reviewer GET entry'
    );
    assertStatus(
      await reviewer.get(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/revisions`
      ),
      200,
      'reviewer GET revisions'
    );
    assertStatus(await reviewer.get(`/api/admin/spaces/${encodeURIComponent(space)}/assets`), 200, 'reviewer GET assets');
    assertStatus(
      await reviewer.get(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`),
      200,
      'reviewer GET content-types'
    );
    assertStatus(
      await reviewer.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/publish`
      ),
      200,
      'reviewer POST publish'
    );
    assertStatus(
      await reviewer.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/unpublish`
      ),
      200,
      'reviewer POST unpublish'
    );
    assertStatus(
      await reviewer.post(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}/revisions/1/rollback`
      ),
      200,
      'reviewer POST rollback'
    );

    // Reviewer denied mutating/destructive/admin operations
    assertErrorEnvelope(
      await reviewer.post(`/api/admin/spaces/${encodeURIComponent(space)}/entries`, {
        json: { contentType: ctApiId, slug: uniqueSlug('rev-denied'), fields: { title: 'Denied' } },
      }),
      403
    );
    assertErrorEnvelope(
      await reviewer.patch(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`,
        { json: { fields: { title: 'Denied Edit' } } }
      ),
      403
    );
    assertErrorEnvelope(
      await reviewer.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(entryId)}`
      ),
      403
    );
    assertErrorEnvelope(
      await reviewer.upload(`/api/admin/spaces/${encodeURIComponent(space)}/assets`, {
        buffer: createValidPngBuffer(32, 32),
        filename: 'denied.png',
        mimeType: 'image/png',
      }),
      403
    );
    assertErrorEnvelope(
      await reviewer.delete(
        `/api/admin/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(assetId)}`
      ),
      403
    );
    assertErrorEnvelope(
      await reviewer.post(`/api/admin/spaces/${encodeURIComponent(space)}/content-types`, {
        json: {
          apiId: uniqueApiId('rev_forbid'),
          name: 'Forbidden',
          fields: [{ id: 'title', name: 'Title', type: 'short_text' }],
        },
      }),
      403
    );
    assertErrorEnvelope(
      await reviewer.post(`/api/admin/spaces/${encodeURIComponent(space)}/api-keys`, {
        json: { name: 'Forbidden', type: 'delivery' },
      }),
      403
    );
    assertErrorEnvelope(
      await reviewer.post(`/api/admin/spaces/${encodeURIComponent(space)}/webhooks`, {
        json: { name: 'Forbidden', url: 'https://example.com/h', events: ['entry.published'] },
      }),
      403
    );
    assertErrorEnvelope(
      await reviewer.patch(`/api/admin/spaces/${encodeURIComponent(space)}`, {
        json: { name: 'Denied Space Rename' },
      }),
      403
    );

  });

  test('T1-AUTH-10: RBAC matrix enforces super_admin vs space-admin separation in multi-tenant mode', async (t) => {
    let mtUrl = cfg.multiTenantUrl;
    if (!mtUrl) {
      const probe = await createAdminClient(cfg.baseUrl).get('/healthz');
      if (probe.status === 200 && probe.json?.mode === 'multi-tenant') {
        mtUrl = cfg.baseUrl;
      }
    }

    if (!mtUrl) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const { client: superClient } = await ensureMultiTenantSuperAdmin(mtUrl);
    const superSpacesRes = await superClient.get('/api/admin/super/spaces');
    assertStatus(superSpacesRes, 200, 'super_admin GET /api/admin/super/spaces');
    assert.ok(Array.isArray(extractList(superSpacesRes.json)), 'Expected super spaces list');

    const mtSpaceSlug = uniqueSlug('rbac-mt');
    const createSpaceRes = await superClient.post('/api/admin/super/spaces', {
      json: { name: 'RBAC MT Charity', slug: mtSpaceSlug },
    });
    assertStatus(createSpaceRes, [200, 201], 'super_admin creates space for admin vs super_admin check');
    const createdSpace = extractEntity(createSpaceRes.json);
    const spaceRef = createdSpace?.slug || mtSpaceSlug;

    const { client: spaceAdminClient } = await provisionInvitedUser(
      superClient,
      spaceRef,
      'admin',
      cleanup
    );
    const deniedSuperRes = await spaceAdminClient.get('/api/admin/super/spaces');
    assertErrorEnvelope(deniedSuperRes, 403);
  });
});
