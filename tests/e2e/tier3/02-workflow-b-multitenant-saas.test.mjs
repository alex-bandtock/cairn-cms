/**
 * Tier 3 — Workflow B: Multi-Tenant Charity SaaS Lifecycle
 *
 * Cross-feature pairs covered (strictly opaque-box against CAIRN_MULTI_TENANT_URL):
 *   Control Space Provisioning x Public OSCR Onboarding Request (SC051234) x
 *   Super-Admin Queue Inspection & Approval x Single-Use Invite Links x
 *   4 Isolated Role Cookie Jars (super_admin, admin, editor, reviewer) x
 *   Full RBAC Enforcement Matrix x Per-Space Entry/Storage/API Quotas x
 *   Strict Cross-Tenant Admin & API-Key Isolation.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';

import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  createDeliveryClient,
  assertStatus,
  assertErrorEnvelope,
  assertDeliveryCollectionEnvelope,
  extractEntity,
  extractId,
  extractList,
  extractInviteToken,
  extractApiKeySecret,
} from '../helpers/http-client.mjs';
import {
  createValidPngBuffer,
  UK_CHARITY_NUMBERS,
  uniqueSlug,
  uniqueEmail,
} from '../helpers/fixtures.mjs';
import {
  ensureMultiTenantSuperAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

describe('Tier 3 — Workflow B: Multi-Tenant Charity SaaS Lifecycle', () => {
  const cfg = getConfig();
  const multiTenantUrl = cfg.multiTenantUrl || cfg.baseUrl;
  const runTag = `t3b${randomBytes(4).toString('hex')}`;
  const cleanup = createCleanupRegistry();

  // 4 strictly isolated actor clients (4 independent CookieJars)
  let superClient;
  let adminClient;
  let editorClient;
  let reviewerClient;

  // Control Space state (must remain unaffected by tenant quota throttling)
  const controlSlug = uniqueSlug(`ctrl-${runTag}`);
  let controlSpaceId = '';
  let controlDeliveryKey = '';
  let controlContentTypeId = '';

  // Onboarded Tenant Charity Space state
  const tenantRequestedSlug = uniqueSlug(`leith-aid-${runTag}`);
  const adminEmail = uniqueEmail(`fiona-${runTag}`);
  const adminPassword = `CharityAdmin2026!${runTag}`;
  const editorEmail = uniqueEmail(`editor-${runTag}`);
  const editorPassword = `CharityEditor2026!${runTag}`;
  const reviewerEmail = uniqueEmail(`reviewer-${runTag}`);
  const reviewerPassword = `CharityReviewer2026!${runTag}`;

  let spaceRequestId = '';
  let tenantSpaceId = '';
  let tenantSlug = '';
  let adminInviteToken = '';
  let tenantEntryId = '';
  let tenantDeliveryKey = '';
  let tenantUploadedAssetBytes = 0;

  before(async () => {
    const auth = await ensureMultiTenantSuperAdmin(multiTenantUrl);
    superClient = auth.client;
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('B1: Provision Control Space with generous quotas, content type & Delivery API key', async () => {
    const createSpaceRes = await superClient.post('/api/admin/super/spaces', {
      json: {
        name: `Control Charity ${runTag}`,
        slug: controlSlug,
        charityNumber: UK_CHARITY_NUMBERS.valid.ccew,
        quotaMaxEntries: 100,
        quotaMaxStorageBytes: 50_000_000,
        quotaMaxApiRequestsMonthly: 10_000,
      },
    });
    assertStatus(createSpaceRes, [200, 201], 'Super-Admin provision Control Space');
    const controlSpace = extractEntity(createSpaceRes.json);
    controlSpaceId = extractId(createSpaceRes.json);
    assert.ok(controlSpaceId, `Control space missing id: ${createSpaceRes.rawText}`);
    assert.equal(controlSpace.slug, controlSlug);

    // Register cleanup immediately after creation so mid-test failures never leak the control space
    cleanup.add(async () => {
      const delRes = await superClient.delete(
        `/api/admin/super/spaces/${encodeURIComponent(controlSpaceId)}`
      );
      if (delRes.status === 404 || delRes.status === 405) {
        await superClient.patch(`/api/admin/super/spaces/${encodeURIComponent(controlSpaceId)}`, {
          json: { status: 'suspended' },
        });
      }
    }, `cleanup control space ${controlSlug}`);

    // Create a simple content type in Control Space
    const ctRes = await superClient.post(
      `/api/admin/spaces/${encodeURIComponent(controlSlug)}/content-types`,
      {
        json: {
          apiId: 'control_note',
          name: 'Control Note',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
          ],
        },
      }
    );
    assertStatus(ctRes, [200, 201], 'Create content type in Control Space');
    controlContentTypeId = extractId(ctRes.json);

    const controlKeys = await createEphemeralApiKeys(superClient, controlSlug, `ctrl-${runTag}`);
    controlDeliveryKey = controlKeys.deliveryKey;
    cleanup.add(() => controlKeys.cleanup(), 'delete control space API keys');
  });

  test('B2: Unauthenticated UK charity submits OSCR (SC051234) space onboarding request', async () => {
    const anon = createAdminClient(multiTenantUrl);
    const reqRes = await anon.post('/api/public/space-requests', {
      json: {
        charityName: `Leith Mutual Aid ${runTag}`,
        charityNumber: UK_CHARITY_NUMBERS.valid.oscrAlt,
        regulator: 'OSCR',
        requestedSlug: tenantRequestedSlug,
        contactName: 'Fiona Campbell',
        contactEmail: adminEmail,
        website: 'https://leithmutualaid.org.uk',
        description: 'Community food & winter warmth charity in Edinburgh',
      },
    });
    assertStatus(reqRes, [200, 201], 'Submit public OSCR space request');
    spaceRequestId = extractId(reqRes.json);
    assert.ok(spaceRequestId, `Space request response missing id: ${reqRes.rawText}`);
  });

  test('B3: Super-Admin inspects approval queue & approves space request', async () => {
    const queueRes = await superClient.get('/api/admin/super/space-requests');
    assertStatus(queueRes, 200, 'Super-Admin list space requests');
    const requests = extractList(queueRes.json);

    const pendingReq = requests.find(
      (r) =>
        r.id === spaceRequestId ||
        r.requestedSlug === tenantRequestedSlug ||
        r.contactEmail === adminEmail
    );
    assert.ok(
      pendingReq,
      `Submitted space request ${spaceRequestId} (${tenantRequestedSlug}) not found in Super-Admin queue`
    );
    assert.equal(pendingReq.status, 'pending', 'Newly submitted space request must have status pending');
    assert.equal(
      pendingReq.charityNumber,
      UK_CHARITY_NUMBERS.valid.oscrAlt,
      'Queue record must preserve OSCR charity number SC051234'
    );

    const approveRes = await superClient.post(
      `/api/admin/super/space-requests/${encodeURIComponent(pendingReq.id || spaceRequestId)}/approve`
    );
    assertStatus(approveRes, [200, 201], 'Super-Admin approve space request');

    const spaceObj = approveRes.json?.space || extractEntity(approveRes.json, ['space']);
    tenantSpaceId = spaceObj?.id || extractId(spaceObj);
    tenantSlug = spaceObj?.slug || tenantRequestedSlug;
    adminInviteToken = extractInviteToken(approveRes.json);

    assert.ok(tenantSpaceId, `Approval response missing provisioned space id: ${approveRes.rawText}`);
    assert.ok(tenantSlug, `Approval response missing provisioned space slug: ${approveRes.rawText}`);
    assert.ok(
      adminInviteToken,
      `Approval response missing charity admin invite token/url: ${approveRes.rawText}`
    );

    cleanup.add(async () => {
      const delRes = await superClient.delete(
        `/api/admin/super/spaces/${encodeURIComponent(tenantSpaceId)}`
      );
      if (delRes.status === 404 || delRes.status === 405) {
        await superClient.patch(`/api/admin/super/spaces/${encodeURIComponent(tenantSpaceId)}`, {
          json: { status: 'suspended' },
        });
      }
    }, `cleanup tenant space ${tenantSlug}`);
  });

  test('B4: Charity Admin inspects/accepts invite (with single-use replay check), logs in & creates schema', async () => {
    const anon = createAdminClient(multiTenantUrl);

    // Inspect invite before acceptance
    const inspectRes = await anon.get(`/api/invites/${encodeURIComponent(adminInviteToken)}`);
    assertStatus(inspectRes, 200, 'Inspect charity admin invite');
    const inviteInfo = extractEntity(inspectRes.json, ['invite', 'data', 'item']);
    assert.equal(inviteInfo.role, 'admin', 'Provisioned space invite must grant admin role');

    // Accept invite
    const acceptRes = await anon.post(
      `/api/invites/${encodeURIComponent(adminInviteToken)}/accept`,
      {
        json: {
          name: 'Fiona Campbell',
          email: adminEmail,
          password: adminPassword,
        },
      }
    );
    assertStatus(acceptRes, [200, 201], 'Accept charity admin invite');

    // Single-use replay check: re-accepting the same invite token MUST fail
    const replayRes = await createAdminClient(multiTenantUrl).post(
      `/api/invites/${encodeURIComponent(adminInviteToken)}/accept`,
      {
        json: {
          name: 'Replay Attacker',
          email: uniqueEmail(`replay-${runTag}`),
          password: 'ReplayPassword2026!',
        },
      }
    );
    assertErrorEnvelope(replayRes, [400, 404, 409, 410]);

    // Log in with fresh isolated adminClient cookie jar
    adminClient = createAdminClient(multiTenantUrl);
    const loginRes = await adminClient.post('/api/auth/login', {
      json: { email: adminEmail, password: adminPassword },
    });
    assertStatus(loginRes, 200, 'Charity Admin login');

    const spaceRes = await adminClient.get(`/api/admin/spaces/${encodeURIComponent(tenantSlug)}`);
    assertStatus(spaceRes, 200, 'Charity Admin GET own space');

    // Create a clean `article` content type in tenant space for RBAC & quota checks
    const ctRes = await adminClient.post(
      `/api/admin/spaces/${encodeURIComponent(tenantSlug)}/content-types`,
      {
        json: {
          apiId: 'charity_article',
          name: 'Charity Article',
          isSingleton: false,
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true, localized: false },
            { id: 'summary', name: 'Summary', type: 'long_text', required: false, localized: false },
          ],
        },
      }
    );
    assertStatus(ctRes, [200, 201], 'Charity Admin create charity_article content type');
  });

  test('B5: Charity Admin invites editor & reviewer; both accept and authenticate in isolated cookie jars', async () => {
    const inviteEndpoint = `/api/admin/spaces/${encodeURIComponent(tenantSlug)}/invites`;

    const edInviteRes = await adminClient.post(inviteEndpoint, {
      json: { role: 'editor', email: editorEmail },
    });
    assertStatus(edInviteRes, [200, 201], 'Admin invite editor');
    const editorToken = extractInviteToken(edInviteRes.json);
    assert.ok(editorToken, `Editor invite missing token: ${edInviteRes.rawText}`);

    const revInviteRes = await adminClient.post(inviteEndpoint, {
      json: { role: 'reviewer', email: reviewerEmail },
    });
    assertStatus(revInviteRes, [200, 201], 'Admin invite reviewer');
    const reviewerToken = extractInviteToken(revInviteRes.json);
    assert.ok(reviewerToken, `Reviewer invite missing token: ${revInviteRes.rawText}`);

    // Editor accepts invite & logs in to isolated cookie jar
    const edAccept = await createAdminClient(multiTenantUrl).post(
      `/api/invites/${encodeURIComponent(editorToken)}/accept`,
      { json: { name: 'Callum Reid', email: editorEmail, password: editorPassword } }
    );
    assertStatus(edAccept, [200, 201], 'Editor accept invite');

    editorClient = createAdminClient(multiTenantUrl);
    const edLogin = await editorClient.post('/api/auth/login', {
      json: { email: editorEmail, password: editorPassword },
    });
    assertStatus(edLogin, 200, 'Editor login');

    const edMe = await editorClient.get('/api/auth/me');
    assertStatus(edMe, 200, 'Editor /api/auth/me');
    const edSpace = (edMe.json?.spaces || []).find((s) => s.slug === tenantSlug);
    assert.equal(edSpace?.role, 'editor', 'Editor membership must report role === editor');

    // Reviewer accepts invite & logs in to isolated cookie jar
    const revAccept = await createAdminClient(multiTenantUrl).post(
      `/api/invites/${encodeURIComponent(reviewerToken)}/accept`,
      { json: { name: 'Isla Stewart', email: reviewerEmail, password: reviewerPassword } }
    );
    assertStatus(revAccept, [200, 201], 'Reviewer accept invite');

    reviewerClient = createAdminClient(multiTenantUrl);
    const revLogin = await reviewerClient.post('/api/auth/login', {
      json: { email: reviewerEmail, password: reviewerPassword },
    });
    assertStatus(revLogin, 200, 'Reviewer login');

    const revMe = await reviewerClient.get('/api/auth/me');
    assertStatus(revMe, 200, 'Reviewer /api/auth/me');
    const revSpace = (revMe.json?.spaces || []).find((s) => s.slug === tenantSlug);
    assert.equal(revSpace?.role, 'reviewer', 'Reviewer membership must report role === reviewer');
  });

  test('B6: Enforce full RBAC matrix across Editor, Reviewer & Admin roles', async () => {
    const base = `/api/admin/spaces/${encodeURIComponent(tenantSlug)}`;

    // --- EDITOR: ALLOWED operations ---
    const edCreateEntry = await editorClient.post(`${base}/entries`, {
      json: {
        contentType: 'charity_article',
        slug: uniqueSlug(`rbac-entry-${runTag}`),
        fields: {
          title: `Warm Hub Opening ${runTag}`,
          summary: 'Draft prepared by editor',
        },
      },
    });
    assertStatus(edCreateEntry, [200, 201], 'RBAC: Editor CREATE entry');
    tenantEntryId = extractId(edCreateEntry.json);
    assert.ok(tenantEntryId, 'Editor created entry must return id');

    const edPatchEntry = await editorClient.patch(
      `${base}/entries/${encodeURIComponent(tenantEntryId)}`,
      {
        json: {
          fields: {
            title: `Warm Hub Opening Updated ${runTag}`,
            summary: 'Edited by editor before reviewer sign-off',
          },
        },
      }
    );
    assertStatus(edPatchEntry, 200, 'RBAC: Editor PATCH entry');

    const smallPng = createValidPngBuffer(160, 120, [43, 91, 68]);
    tenantUploadedAssetBytes = smallPng.length;
    const edUpload = await editorClient.upload(`${base}/assets`, {
      buffer: smallPng,
      filename: `rbac-photo-${runTag}.png`,
      mimeType: 'image/png',
      fields: { altText: 'Community volunteers at warm hub' },
    });
    assertStatus(edUpload, [200, 201], 'RBAC: Editor UPLOAD asset');

    // --- EDITOR: DENIED operations (403) ---
    assertErrorEnvelope(
      await editorClient.patch(base, { json: { name: 'Hijacked Space Name' } }),
      403
    );
    assertErrorEnvelope(
      await editorClient.post(`${base}/api-keys`, { json: { name: 'ed-key', type: 'delivery' } }),
      403
    );
    assertErrorEnvelope(
      await editorClient.post(`${base}/webhooks`, {
        json: {
          name: 'ed-hook',
          url: 'https://example.org/cairn-rbac-check',
          secret: 'whsec_editor_blocked_1234',
          events: ['entry.published'],
        },
      }),
      403
    );
    assertErrorEnvelope(
      await editorClient.post(`${base}/content-types`, {
        json: {
          apiId: 'forbidden_type',
          name: 'Forbidden',
          fields: [{ id: 't', name: 'T', type: 'short_text', required: true }],
        },
      }),
      403
    );
    assertErrorEnvelope(
      await editorClient.delete(`${base}/entries/${encodeURIComponent(tenantEntryId)}`),
      403
    );

    // --- REVIEWER: DENIED operations (403) ---
    assertErrorEnvelope(
      await reviewerClient.post(`${base}/entries`, {
        json: {
          contentType: 'charity_article',
          slug: uniqueSlug('rev-denied'),
          fields: { title: 'Should be blocked' },
        },
      }),
      403
    );
    assertErrorEnvelope(
      await reviewerClient.patch(`${base}/entries/${encodeURIComponent(tenantEntryId)}`, {
        json: { fields: { title: 'Reviewer cannot edit directly' } },
      }),
      403
    );
    assertErrorEnvelope(
      await reviewerClient.upload(`${base}/assets`, {
        buffer: smallPng,
        filename: 'rev-blocked.png',
        mimeType: 'image/png',
        fields: { altText: 'Blocked' },
      }),
      403
    );
    assertErrorEnvelope(
      await reviewerClient.post(`${base}/api-keys`, { json: { name: 'rev-key', type: 'delivery' } }),
      403
    );
    assertErrorEnvelope(
      await reviewerClient.patch(base, { json: { name: 'Reviewer Settings Blocked' } }),
      403
    );

    // --- REVIEWER: ALLOWED operations (read + publish/unpublish/rollback sign-off) ---
    assertStatus(await reviewerClient.get(`${base}/entries`), 200, 'RBAC: Reviewer GET entries');
    const revListRes = await reviewerClient.get(
      `${base}/entries/${encodeURIComponent(tenantEntryId)}/revisions`
    );
    assertStatus(revListRes, 200, 'RBAC: Reviewer GET revisions');
    const revisions = extractList(revListRes.json);
    assert.ok(revisions.length >= 1, 'Expected at least 1 revision for reviewer rollback test');
    const firstVersion = revisions[revisions.length - 1]?.version ?? 1;

    assertStatus(
      await reviewerClient.post(`${base}/entries/${encodeURIComponent(tenantEntryId)}/publish`),
      200,
      'RBAC: Reviewer PUBLISH entry'
    );
    assertStatus(
      await reviewerClient.post(`${base}/entries/${encodeURIComponent(tenantEntryId)}/unpublish`),
      200,
      'RBAC: Reviewer UNPUBLISH entry'
    );
    assertStatus(
      await reviewerClient.post(
        `${base}/entries/${encodeURIComponent(tenantEntryId)}/revisions/${encodeURIComponent(String(firstVersion))}/rollback`
      ),
      200,
      'RBAC: Reviewer ROLLBACK entry'
    );

    // --- ADMIN: ALLOWED operations ---
    assertStatus(
      await adminClient.patch(base, { json: { name: `Leith Mutual Aid Updated ${runTag}` } }),
      200,
      'RBAC: Admin PATCH space settings'
    );

    const keyRes = await adminClient.post(`${base}/api-keys`, {
      json: { name: `tenant-delivery-${runTag}`, type: 'delivery' },
    });
    assertStatus(keyRes, [200, 201], 'RBAC: Admin CREATE Delivery API key');
    tenantDeliveryKey = extractApiKeySecret(keyRes.json);
    assert.ok(tenantDeliveryKey, 'Admin must receive plain tenant delivery key');

    const whCreate = await adminClient.post(`${base}/webhooks`, {
      json: {
        name: `admin-hook-${runTag}`,
        url: 'https://example.org/cairn-admin-check',
        secret: 'whsec_admin_check_123456',
        events: ['entry.published'],
      },
    });
    assertStatus(whCreate, [200, 201], 'RBAC: Admin CREATE webhook');
    const whId = extractId(whCreate.json);
    assert.ok(whId, 'Created webhook must return id');
    assertStatus(
      await adminClient.delete(`${base}/webhooks/${encodeURIComponent(whId)}`),
      [200, 204],
      'RBAC: Admin DELETE webhook'
    );
  });

  test('B7: Super-Admin tightens entry, storage & monthly API quotas while Control Space stays unaffected + cross-tenant isolation', async () => {
    const tenantBase = `/api/admin/spaces/${encodeURIComponent(tenantSlug)}`;
    const controlBase = `/api/admin/spaces/${encodeURIComponent(controlSlug)}`;

    // Inspect current tenant usage stats so quota caps are deterministic
    const statsRes = await adminClient.get(`${tenantBase}/stats`);
    assertStatus(statsRes, 200, 'GET tenant space stats');
    const stats = statsRes.json || {};
    const currentEntries = Number(
      stats.quotas?.entries?.used ?? stats.entries?.total ?? stats.entryCount ?? stats.usage?.entries
    );
    const currentStorageBytes = Number(
      stats.quotas?.storageBytes?.used ??
        stats.storageBytes ??
        stats.assets?.totalBytes ??
        stats.usage?.storageBytes
    );
    const currentApiRequests = Number(
      stats.quotas?.apiRequestsMonthly?.used ??
        stats.apiRequestsThisMonth ??
        stats.usage?.apiRequestsThisMonth
    );
    assert.ok(
      Number.isFinite(currentEntries) && currentEntries >= 1,
      `Expected /stats to report numeric entries used >= 1, got ${JSON.stringify(stats)}`
    );
    assert.ok(
      Number.isFinite(currentStorageBytes) && currentStorageBytes >= tenantUploadedAssetBytes,
      `Expected /stats to report numeric storageBytes used >= ${tenantUploadedAssetBytes}, got ${JSON.stringify(stats)}`
    );
    assert.ok(
      Number.isFinite(currentApiRequests) && currentApiRequests >= 0,
      `Expected /stats to report numeric apiRequestsMonthly used >= 0, got ${JSON.stringify(stats)}`
    );

    // 1. Tighten entry quota to current count -> tenant blocked (413/429), Control Space succeeds (201)
    const capEntriesRes = await superClient.patch(
      `/api/admin/super/spaces/${encodeURIComponent(tenantSpaceId)}`,
      { json: { quotaMaxEntries: currentEntries } }
    );
    assertStatus(capEntriesRes, 200, 'Super-Admin tighten tenant quotaMaxEntries');

    const blockedTenantEntry = await adminClient.post(`${tenantBase}/entries`, {
      json: {
        contentType: 'charity_article',
        slug: uniqueSlug(`quota-blocked-${runTag}`),
        fields: { title: 'Should exceed entry quota' },
      },
    });
    assertErrorEnvelope(blockedTenantEntry, [413, 429]);

    const okControlEntry = await superClient.post(`${controlBase}/entries`, {
      json: {
        contentType: 'control_note',
        contentTypeId: controlContentTypeId,
        slug: uniqueSlug(`control-ok-${runTag}`),
        fields: { title: `Control space unaffected ${runTag}` },
      },
    });
    assertStatus(okControlEntry, [200, 201], 'Control Space entry creation must remain unaffected');

    // 2. Tighten storage quota -> tenant upload blocked (413), Control Space upload succeeds (201)
    // Build a 640x480 PNG (~1.5KB+) and ensure cap allows < 200 bytes headroom
    const quotaPng = createValidPngBuffer(640, 480, [117, 72, 94]);
    assert.ok(quotaPng.length > 500, 'Test PNG must exceed 500 bytes for storage quota proof');

    const capStorageRes = await superClient.patch(
      `/api/admin/super/spaces/${encodeURIComponent(tenantSpaceId)}`,
      { json: { quotaMaxStorageBytes: currentStorageBytes + 200 } }
    );
    assertStatus(capStorageRes, 200, 'Super-Admin tighten tenant quotaMaxStorageBytes');

    const blockedUpload = await adminClient.upload(`${tenantBase}/assets`, {
      buffer: quotaPng,
      filename: `quota-blocked-${runTag}.png`,
      mimeType: 'image/png',
      fields: { altText: 'Should exceed storage quota' },
    });
    assertErrorEnvelope(blockedUpload, 413);

    const okControlUpload = await superClient.upload(`${controlBase}/assets`, {
      buffer: quotaPng,
      filename: `control-ok-${runTag}.png`,
      mimeType: 'image/png',
      fields: { altText: 'Control Space storage unaffected' },
    });
    assertStatus(okControlUpload, [200, 201], 'Control Space upload must remain unaffected');

    // 3. Tighten monthly API request quota to currentUsage + 2 -> 2 succeed (200), 3rd blocked (429), Control Space succeeds (200)
    const capApiRes = await superClient.patch(
      `/api/admin/super/spaces/${encodeURIComponent(tenantSpaceId)}`,
      { json: { quotaMaxApiRequestsMonthly: currentApiRequests + 2 } }
    );
    assertStatus(capApiRes, 200, 'Super-Admin tighten tenant quotaMaxApiRequestsMonthly');

    const tenantDelivery = createDeliveryClient(multiTenantUrl, tenantDeliveryKey);
    const controlDelivery = createDeliveryClient(multiTenantUrl, controlDeliveryKey);

    const req1 = await tenantDelivery.getEntries(tenantSlug);
    assertDeliveryCollectionEnvelope(req1, { space: tenantSlug, preview: false });

    const req2 = await tenantDelivery.getEntries(tenantSlug);
    assertDeliveryCollectionEnvelope(req2, { space: tenantSlug, preview: false });

    const req3 = await tenantDelivery.getEntries(tenantSlug);
    assertErrorEnvelope(req3, 429);

    const controlReq = await controlDelivery.getEntries(controlSlug);
    assertDeliveryCollectionEnvelope(controlReq, { space: controlSlug, preview: false });

    // 4. Cross-tenant admin session & Delivery API key isolation
    const crossAdminRes = await adminClient.get(`${controlBase}/entries`);
    assertErrorEnvelope(crossAdminRes, 403);

    const crossKeyRes = await tenantDelivery.getEntries(controlSlug);
    assertErrorEnvelope(crossKeyRes, [401, 403]);
  });
});
