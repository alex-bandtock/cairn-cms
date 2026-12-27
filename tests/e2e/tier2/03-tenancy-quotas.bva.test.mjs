/**
 * Tier 2 BVA & Security E2E Tests — Area 3: Hybrid Tenancy, Onboarding, Invites & Quotas
 * Test IDs: T2-TENANCY-01 .. T2-TENANCY-08 (8 tests)
 *
 * Opaque-box contract: verifies UK charity registration validation (OSCR/CCEW/CCNI),
 * invalid/duplicate space slugs & honeypot blocking, invite reuse/email-lock,
 * strict entry/storage/API quota exhaustion (413/429), super-route RBAC + double approval,
 * invalid member roles, and sole-admin self-removal protection.
 */

import { describe, test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { deflateSync } from 'node:zlib';

import { getConfig } from '../helpers/config.mjs';
import {
  createAdminClient,
  createDeliveryClient,
  assertStatus,
  assertErrorEnvelope,
  extractEntity,
  extractId,
  extractList,
  extractInviteToken,
} from '../helpers/http-client.mjs';
import {
  createValidPngBuffer,
  UK_CHARITY_NUMBERS,
  uniqueApiId,
  uniqueEmail,
  uniqueSlug,
} from '../helpers/fixtures.mjs';
import {
  ensureAuthenticatedAdmin,
  ensureMultiTenantSuperAdmin,
  createEphemeralApiKeys,
  createCleanupRegistry,
} from '../helpers/bootstrap.mjs';

/**
 * Generate a genuine, fast-to-decode PNG (~9 KB) using deterministic noisy RGB pixels
 * so zlib compression does not shrink it below a 2048-byte storage quota.
 */
function createIncompressiblePngBuffer(width = 64, height = 56) {
  const crcTable = new Uint32Array(256);
  for (let n = 0; n < 256; n += 1) {
    let c = n;
    for (let k = 0; k < 8; k += 1) {
      c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    }
    crcTable[n] = c >>> 0;
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i += 1) {
      c = crcTable[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const t = Buffer.from(type, 'ascii');
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length, 0);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, crc]);
  };

  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;

  const stride = 1 + width * 3;
  const raw = Buffer.alloc(stride * height);
  let seed = 0x12345678;
  for (let y = 0; y < height; y += 1) {
    const row = y * stride;
    raw[row] = 0;
    for (let x = 0; x < width * 3; x += 1) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      raw[row + 1 + x] = (seed >>> 24) & 0xff;
    }
  }
  const idat = deflateSync(raw, { level: 6 });
  return Buffer.concat([sig, chunk('IHDR', ihdr), chunk('IDAT', idat), chunk('IEND', Buffer.alloc(0))]);
}

function resolveMultiTenantUrl(cfg, primaryMode) {
  if (cfg.multiTenantUrl) return cfg.multiTenantUrl;
  if (primaryMode === 'multi-tenant') return cfg.baseUrl;
  return '';
}

describe('Tier 2 BVA & Security — 03 Tenancy, Onboarding & Quotas', () => {
  const cfg = getConfig();
  const cleanup = createCleanupRegistry();
  let primaryAuth;
  let mtUrl = '';
  let superClient = null;

  before(async () => {
    primaryAuth = await ensureAuthenticatedAdmin(cfg.baseUrl);
    mtUrl = resolveMultiTenantUrl(cfg, primaryAuth.mode);
    if (mtUrl) {
      const superAuth = await ensureMultiTenantSuperAdmin(mtUrl);
      superClient = superAuth.client;
    }
  });

  after(async () => {
    await cleanup.runAll();
  });

  test('T2-TENANCY-01: Invalid UK charity numbers (OSCR, CCEW, CCNI) rejected with 400/422', async (t) => {
    if (!mtUrl) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const anon = createAdminClient(mtUrl);
    const invalidCases = [
      { regulator: 'OSCR', charityNumber: 'SC123' },
      { regulator: 'OSCR', charityNumber: 'SC1234567' },
      { regulator: 'OSCR', charityNumber: 'SCABCDEF' },
      { regulator: 'CCEW', charityNumber: '123' },
      { regulator: 'CCEW', charityNumber: '123456789012' },
      { regulator: 'CCNI', charityNumber: 'NIC12' },
      { regulator: 'CCNI', charityNumber: 'NI104567' },
      { regulator: 'OSCR', charityNumber: '' },
      { regulator: 'OSCR', charityNumber: "SC049812' OR 1=1--" },
    ];

    for (const tc of invalidCases) {
      const res = await anon.post('/api/public/space-requests', {
        json: {
          charityName: 'Invalid Charity Test',
          orgName: 'Invalid Charity Test',
          charityNumber: tc.charityNumber,
          regulator: tc.regulator,
          contactName: 'Test Trustee',
          contactEmail: uniqueEmail('bad-charity'),
          desiredSlug: uniqueSlug('bad-ch'),
        },
      });
      assertErrorEnvelope(res, [400, 422]);
    }
  });

  test('T2-TENANCY-02: Invalid & duplicate space slugs rejected and honeypot does not enqueue request', async (t) => {
    if (!mtUrl || !superClient) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const invalidSlugs = ['Has Spaces', 'UPPER', '../hack', '', 'a'];
    for (const badSlug of invalidSlugs) {
      const res = await superClient.post('/api/admin/super/spaces', {
        json: { name: 'Bad Slug Space', slug: badSlug },
      });
      assertErrorEnvelope(res, [400, 422]);
    }

    const dupSlug = uniqueSlug('dup-space');
    const firstRes = await superClient.post('/api/admin/super/spaces', {
      json: { name: 'Original Space', slug: dupSlug },
    });
    assertStatus(firstRes, [200, 201], 'Create initial space for duplicate slug test');

    const dupRes = await superClient.post('/api/admin/super/spaces', {
      json: { name: 'Duplicate Space', slug: dupSlug },
    });
    assertErrorEnvelope(dupRes, 409);

    // Honeypot submission
    const anon = createAdminClient(mtUrl);
    const spamSlug = uniqueSlug('honeypot-sp');
    const spamEmail = uniqueEmail('spam-bot');
    const hpRes = await anon.post('/api/public/space-requests', {
      json: {
        charityName: 'Spam Bot Charity',
        orgName: 'Spam Bot Charity',
        charityNumber: UK_CHARITY_NUMBERS.valid.oscr,
        regulator: 'OSCR',
        contactName: 'Spam Bot',
        contactEmail: spamEmail,
        desiredSlug: spamSlug,
        website_hp: 'https://spam.bot',
      },
    });
    assertStatus(hpRes, [200, 201, 202, 400, 422], 'Honeypot must either reject or silently drop');
    if (hpRes.status >= 400) {
      assertErrorEnvelope(hpRes, [400, 422]);
    }

    // Verify honeypot submission NEVER entered the pending approval queue
    const queueRes = await superClient.get('/api/admin/super/space-requests');
    assertStatus(queueRes, 200, 'Fetch super space-requests queue');
    const queue = extractList(queueRes.json, ['requests', 'spaceRequests', 'items', 'data']);
    const leaked = queue.find(
      (r) => r.requestedSlug === spamSlug || r.desiredSlug === spamSlug || r.contactEmail === spamEmail
    );
    assert.equal(leaked, undefined, 'Honeypot submission must NOT create a space request');
  });

  test('T2-TENANCY-03: Reused, email-mismatched, and nonexistent invite tokens are rejected', async (t) => {
    if (!mtUrl || !superClient) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const spaceSlug = uniqueSlug('inv-bva');
    const spRes = await superClient.post('/api/admin/super/spaces', {
      json: { name: 'Invite BVA Space', slug: spaceSlug },
    });
    assertStatus(spRes, [200, 201], 'Create space for invite BVA');

    const spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;

    // 1. Single-use invite replay
    const inv1Res = await superClient.post(`${spaceBase}/invites`, {
      json: { role: 'editor' },
    });
    assertStatus(inv1Res, [200, 201], 'Create single-use invite');
    const token1 = extractInviteToken(inv1Res.json);
    assert.ok(token1, `Missing invite token: ${inv1Res.rawText}`);

    const user1 = createAdminClient(mtUrl);
    const accept1 = await user1.post(`/api/invites/${encodeURIComponent(token1)}/accept`, {
      json: { name: 'First User', email: uniqueEmail('inv-first'), password: 'ValidPassword123!' },
    });
    assertStatus(accept1, [200, 201], 'First accept must succeed');

    const user2 = createAdminClient(mtUrl);
    const replay = await user2.post(`/api/invites/${encodeURIComponent(token1)}/accept`, {
      json: { name: 'Replay User', email: uniqueEmail('inv-replay'), password: 'ValidPassword123!' },
    });
    assertErrorEnvelope(replay, [400, 404, 409, 410]);

    // 2. Email-locked invite mismatch
    const lockedEmail = uniqueEmail('locked-charity');
    const inv2Res = await superClient.post(`${spaceBase}/invites`, {
      json: { role: 'editor', email: lockedEmail },
    });
    assertStatus(inv2Res, [200, 201], 'Create email-locked invite');
    const token2 = extractInviteToken(inv2Res.json);
    assert.ok(token2, `Missing email-locked token: ${inv2Res.rawText}`);

    const mismatchClient = createAdminClient(mtUrl);
    const mismatchRes = await mismatchClient.post(
      `/api/invites/${encodeURIComponent(token2)}/accept`,
      {
        json: {
          name: 'Wrong Email User',
          email: uniqueEmail('other-charity'),
          password: 'ValidPassword123!',
        },
      }
    );
    assertErrorEnvelope(mismatchRes, [400, 403, 422]);

    // 3. Nonexistent invite token
    const anon = createAdminClient(mtUrl);
    const getMissing = await anon.get('/api/invites/nonexistent-token-xyz-9999');
    assertErrorEnvelope(getMissing, 404);

    const postMissing = await anon.post('/api/invites/nonexistent-token-xyz-9999/accept', {
      json: { name: 'Ghost', email: uniqueEmail('ghost'), password: 'ValidPassword123!' },
    });
    assertErrorEnvelope(postMissing, 404);
  });

  test('T2-TENANCY-04: Entry count quota exhaustion rejects 3rd entry with 413/429 and count stays 2', async (t) => {
    if (!mtUrl || !superClient) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const spaceSlug = uniqueSlug('q-entries');
    const spRes = await superClient.post('/api/admin/super/spaces', {
      json: {
        name: 'Entry Quota Space',
        slug: spaceSlug,
        quotaMaxEntries: 2,
        quotaMaxStorageBytes: 5 * 1024 * 1024,
        quotaMaxApiRequestsMonthly: 1000,
      },
    });
    assertStatus(spRes, [200, 201], 'Create space with maxEntries=2');

    const spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;
    const ctApiId = uniqueApiId('q_item');
    const ctRes = await superClient.post(`${spaceBase}/content-types`, {
      json: {
        apiId: ctApiId,
        name: 'Quota Item',
        fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
      },
    });
    assertStatus(ctRes, [200, 201], 'Create CT in quota space');

    const e1 = await superClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: 'Entry 1' } },
    });
    assertStatus(e1, [200, 201], 'Entry #1 within quota');

    const e2 = await superClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: 'Entry 2' } },
    });
    assertStatus(e2, [200, 201], 'Entry #2 at quota limit');

    const e3 = await superClient.post(`${spaceBase}/entries`, {
      json: { contentType: ctApiId, fields: { title: 'Entry 3 Exceeds Quota' } },
    });
    assertErrorEnvelope(e3, [413, 429]);

    const listRes = await superClient.get(`${spaceBase}/entries`);
    assertStatus(listRes, 200, 'List entries in quota space');
    const entries = extractList(listRes.json, ['entries', 'items', 'data']);
    assert.equal(entries.length, 2, 'Total entry count must remain exactly 2');
  });

  test('T2-TENANCY-05: Storage bytes quota exhaustion returns 413 and asset list stays at 1', async (t) => {
    if (!mtUrl || !superClient) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const spaceSlug = uniqueSlug('q-storage');
    const spRes = await superClient.post('/api/admin/super/spaces', {
      json: {
        name: 'Storage Quota Space',
        slug: spaceSlug,
        quotaMaxEntries: 50,
        quotaMaxStorageBytes: 2048,
        quotaMaxApiRequestsMonthly: 1000,
      },
    });
    assertStatus(spRes, [200, 201], 'Create space with maxStorageBytes=2048');

    const spaceBase = `/api/admin/spaces/${encodeURIComponent(spaceSlug)}`;

    // Tiny valid PNG (< 1 KB)
    const tinyPng = createValidPngBuffer(8, 8);
    assert.ok(tinyPng.length < 1024, `Expected tiny PNG < 1024 bytes, got ${tinyPng.length}`);

    const up1 = await superClient.upload(`${spaceBase}/assets`, {
      buffer: tinyPng,
      filename: 'tiny.png',
      mimeType: 'image/png',
      fields: { altText: 'Tiny valid PNG' },
    });
    assertStatus(up1, [200, 201], 'First tiny PNG upload within 2048-byte quota');

    // Genuine ~9-11 KB PNG pushing total well past 2048 bytes
    const bigPng = createIncompressiblePngBuffer(64, 56);
    assert.ok(bigPng.length > 4096, `Expected second PNG > 4096 bytes, got ${bigPng.length}`);

    const up2 = await superClient.upload(`${spaceBase}/assets`, {
      buffer: bigPng,
      filename: 'exceeds-quota.png',
      mimeType: 'image/png',
      fields: { altText: 'Exceeds storage quota' },
    });
    assertErrorEnvelope(up2, 413);

    const listRes = await superClient.get(`${spaceBase}/assets`);
    assertStatus(listRes, 200, 'List assets in storage-quota space');
    const assets = extractList(listRes.json, ['assets', 'items', 'data']);
    assert.equal(assets.length, 1, 'Asset count must remain exactly 1 after 413 rejection');
  });

  test('T2-TENANCY-06: Monthly API request quota exhaustion returns 429 on 4th request', async (t) => {
    if (!mtUrl || !superClient) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    const spaceSlug = uniqueSlug('q-api');
    const spRes = await superClient.post('/api/admin/super/spaces', {
      json: {
        name: 'API Quota Space',
        slug: spaceSlug,
        quotaMaxEntries: 50,
        quotaMaxStorageBytes: 5 * 1024 * 1024,
        quotaMaxApiRequestsMonthly: 3,
      },
    });
    assertStatus(spRes, [200, 201], 'Create space with maxMonthlyApiRequests=3');

    const keys = await createEphemeralApiKeys(superClient, spaceSlug, 'q-api');
    cleanup.add(keys.cleanup, 'cleanup api-quota keys');

    const delivery = createDeliveryClient(mtUrl, keys.deliveryKey);
    for (let i = 1; i <= 3; i += 1) {
      const res = await delivery.getEntries(spaceSlug);
      assertStatus(res, 200, `Delivery request #${i} within quota of 3`);
    }

    const fourth = await delivery.getEntries(spaceSlug);
    assertErrorEnvelope(fourth, 429);
  });

  test('T2-TENANCY-07: Non-super-admin blocked from super routes (403) and double approval blocked (400/409)', async (t) => {
    if (!mtUrl || !superClient) {
      t.skip('Requires CAIRN_MULTI_TENANT_URL (CAIRN_MODE=multi-tenant)');
      return;
    }

    // Create a space and a space-scoped admin (not super_admin)
    const hostSlug = uniqueSlug('non-super');
    const hostSp = await superClient.post('/api/admin/super/spaces', {
      json: { name: 'Non Super Admin Space', slug: hostSlug },
    });
    assertStatus(hostSp, [200, 201], 'Create space for space-admin test');

    const invRes = await superClient.post(
      `/api/admin/spaces/${encodeURIComponent(hostSlug)}/invites`,
      { json: { role: 'admin' } }
    );
    assertStatus(invRes, [200, 201], 'Create space admin invite');
    const token = extractInviteToken(invRes.json);
    assert.ok(token, 'Missing space admin invite token');

    const spaceAdminClient = createAdminClient(mtUrl);
    const acceptRes = await spaceAdminClient.post(
      `/api/invites/${encodeURIComponent(token)}/accept`,
      {
        json: {
          name: 'Regular Space Admin',
          email: uniqueEmail('space-adm'),
          password: 'ValidPassword123!',
        },
      }
    );
    assertStatus(acceptRes, [200, 201], 'Accept space admin invite');

    // Submit a valid public space request
    const reqSlug = uniqueSlug('double-app');
    const anon = createAdminClient(mtUrl);
    const reqRes = await anon.post('/api/public/space-requests', {
      json: {
        charityName: 'Edinburgh Double Approval Trust',
        orgName: 'Edinburgh Double Approval Trust',
        charityNumber: UK_CHARITY_NUMBERS.valid.oscrAlt,
        regulator: 'OSCR',
        contactName: 'Fiona Fraser',
        contactEmail: uniqueEmail('double-app'),
        desiredSlug: reqSlug,
      },
    });
    assertStatus(reqRes, [200, 201], 'Create public space request');
    const reqId = extractId(reqRes.json);
    assert.ok(reqId, `Missing space request id: ${reqRes.rawText}`);

    // Space admin MUST receive 403 on super routes
    const superListDenied = await spaceAdminClient.get('/api/admin/super/spaces');
    assertErrorEnvelope(superListDenied, 403);

    const approveDenied = await spaceAdminClient.post(
      `/api/admin/super/space-requests/${encodeURIComponent(reqId)}/approve`
    );
    assertErrorEnvelope(approveDenied, 403);

    // Super-admin approves once -> succeeds
    const firstApprove = await superClient.post(
      `/api/admin/super/space-requests/${encodeURIComponent(reqId)}/approve`
    );
    assertStatus(firstApprove, [200, 201], 'First super-admin approval');

    // Super-admin attempts second approval -> rejected 400/409
    const secondApprove = await superClient.post(
      `/api/admin/super/space-requests/${encodeURIComponent(reqId)}/approve`
    );
    assertErrorEnvelope(secondApprove, [400, 409]);

    const spacesRes = await superClient.get('/api/admin/super/spaces');
    assertStatus(spacesRes, 200, 'List super spaces after double approval attempt');
    const spaces = extractList(spacesRes.json, ['spaces', 'items', 'data']);
    const matches = spaces.filter((s) => s.slug === reqSlug);
    assert.equal(matches.length, 1, 'Double approval must not create a second space');
  });

  test('T2-TENANCY-08: Invalid member role rejected (400/422) and sole-admin self-removal/demotion blocked (400/409)', async () => {
    let targetClient;
    let targetSpaceSlug;
    let soleAdminId;
    let editorUserId;

    if (mtUrl && superClient) {
      // Isolated multi-tenant space with guaranteed sole admin + 1 editor
      targetSpaceSlug = uniqueSlug('sole-adm');
      const spRes = await superClient.post('/api/admin/super/spaces', {
        json: { name: 'Sole Admin Guard Space', slug: targetSpaceSlug },
      });
      assertStatus(spRes, [200, 201], 'Create isolated space for sole-admin guard');

      const spaceBase = `/api/admin/spaces/${encodeURIComponent(targetSpaceSlug)}`;
      const admInv = await superClient.post(`${spaceBase}/invites`, { json: { role: 'admin' } });
      assertStatus(admInv, [200, 201], 'Invite sole space admin');
      const admToken = extractInviteToken(admInv.json);

      targetClient = createAdminClient(mtUrl);
      const admAcc = await targetClient.post(
        `/api/invites/${encodeURIComponent(admToken)}/accept`,
        {
          json: {
            name: 'Sole Admin',
            email: uniqueEmail('sole-admin'),
            password: 'ValidPassword123!',
          },
        }
      );
      assertStatus(admAcc, [200, 201], 'Accept sole admin invite');
      const meRes = await targetClient.get('/api/auth/me');
      assertStatus(meRes, 200, 'GET /api/auth/me for sole admin');
      soleAdminId = extractId(meRes.json?.user || meRes.json);

      const edInv = await targetClient.post(`${spaceBase}/invites`, { json: { role: 'editor' } });
      assertStatus(edInv, [200, 201], 'Invite editor');
      const edToken = extractInviteToken(edInv.json);
      const edClient = createAdminClient(mtUrl);
      const edAcc = await edClient.post(`/api/invites/${encodeURIComponent(edToken)}/accept`, {
        json: {
          name: 'Role Target Editor',
          email: uniqueEmail('role-ed'),
          password: 'ValidPassword123!',
        },
      });
      assertStatus(edAcc, [200, 201], 'Accept editor invite');
      const edMe = await edClient.get('/api/auth/me');
      editorUserId = extractId(edMe.json?.user || edMe.json);
    } else {
      targetClient = primaryAuth.client;
      targetSpaceSlug = primaryAuth.defaultSpace?.slug || cfg.spaceSlug;
      soleAdminId = extractId(primaryAuth.user);

      const spaceBase = `/api/admin/spaces/${encodeURIComponent(targetSpaceSlug)}`;
      const edInv = await targetClient.post(`${spaceBase}/invites`, { json: { role: 'editor' } });
      assertStatus(edInv, [200, 201], 'Invite editor on primary space');
      const edToken = extractInviteToken(edInv.json);
      const edClient = createAdminClient(cfg.baseUrl);
      const edAcc = await edClient.post(`/api/invites/${encodeURIComponent(edToken)}/accept`, {
        json: {
          name: 'Role Target Editor',
          email: uniqueEmail('role-ed-st'),
          password: 'ValidPassword123!',
        },
      });
      assertStatus(edAcc, [200, 201], 'Accept editor invite');
      const edMe = await edClient.get('/api/auth/me');
      editorUserId = extractId(edMe.json?.user || edMe.json);
      cleanup.add(async () => {
        await targetClient.delete(`${spaceBase}/members/${encodeURIComponent(editorUserId)}`);
      }, `remove editor ${editorUserId}`);
    }

    assert.ok(soleAdminId, 'Must have soleAdminId');
    assert.ok(editorUserId, 'Must have editorUserId');

    const spaceBase = `/api/admin/spaces/${encodeURIComponent(targetSpaceSlug)}`;

    // 1. Invalid member role rejected with 400/422
    const invalidRoleRes = await targetClient.patch(
      `${spaceBase}/members/${encodeURIComponent(editorUserId)}`,
      { json: { role: 'super_owner' } }
    );
    assertErrorEnvelope(invalidRoleRes, [400, 422]);

    // 2. Last-admin demotion & self-removal guard
    const demoteSelfRes = await targetClient.patch(
      `${spaceBase}/members/${encodeURIComponent(soleAdminId)}`,
      { json: { role: 'editor' } }
    );
    assertErrorEnvelope(demoteSelfRes, [400, 409]);

    const deleteSelfRes = await targetClient.delete(
      `${spaceBase}/members/${encodeURIComponent(soleAdminId)}`
    );
    assertErrorEnvelope(deleteSelfRes, [400, 409]);

    // Confirm sole admin is still an admin in the space
    const membersRes = await targetClient.get(`${spaceBase}/members`);
    assertStatus(membersRes, 200, 'Verify members after sole-admin guard checks');
    const members = extractList(membersRes.json, ['members', 'items', 'data']);
    const adminRec = members.find(
      (m) => m.userId === soleAdminId || m.id === soleAdminId || m.user?.id === soleAdminId
    );
    assert.ok(adminRec, 'Sole admin must still be a member');
    assert.equal(adminRec.role, 'admin', 'Sole admin role must remain admin');
  });
});
