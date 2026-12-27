import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, entries, spaces, users } from '../src/db/schema.js';
import { createRateLimiter } from '../src/auth/rate-limit.js';
import type { GoogleOAuthClient } from '../src/auth/google-oauth.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';
import { setupAdminSpace } from './helpers/m2-setup.js';

function crc32(buf: Buffer): number {
  let crc = 0xffffffff;
  for (let i = 0; i < buf.length; i += 1) {
    crc ^= buf[i]!;
    for (let j = 0; j < 8; j += 1) {
      crc = (crc >>> 1) ^ (crc & 1 ? 0xedb88320 : 0);
    }
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const lenBuf = Buffer.alloc(4);
  lenBuf.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([lenBuf, typeBuf, data, crcBuf]);
}

function buildCorruptIdatPng(): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(16, 0);
  ihdr.writeUInt32BE(16, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // RGB
  const badIdat = Buffer.from('definitely-not-valid-zlib-compressed-pixels', 'utf8');
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', badIdat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

function buildValidPng(width = 8, height = 8): Buffer {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 2;
  const rows: Buffer[] = [];
  for (let y = 0; y < height; y += 1) {
    const row = Buffer.alloc(1 + width * 3);
    row[0] = 0;
    for (let x = 0; x < width; x += 1) {
      row[1 + x * 3] = 0x2b;
      row[2 + x * 3] = 0x5b;
      row[3 + x * 3] = 0x44;
    }
    rows.push(row);
  }
  const idat = zlib.deflateSync(Buffer.concat(rows));
  return Buffer.concat([
    sig,
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/**
 * Builds a minimal uncompressed (STORE, method=0) ZIP archive with valid
 * Local File Headers, Central Directory, and End-of-Central-Directory record.
 */
function buildZipArchive(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const cdParts: Buffer[] = [];
  let offset = 0;

  for (const file of files) {
    const nameBuf = Buffer.from(file.name, 'utf8');
    const dataBuf = Buffer.from(file.content, 'utf8');
    const sum = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4); // version needed
    localHeader.writeUInt16LE(0, 6); // flags
    localHeader.writeUInt16LE(0, 8); // method: STORE
    localHeader.writeUInt32LE(sum, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28);

    const localEntry = Buffer.concat([localHeader, nameBuf, dataBuf]);
    localParts.push(localEntry);

    const cdHeader = Buffer.alloc(46);
    cdHeader.writeUInt32LE(0x02014b50, 0);
    cdHeader.writeUInt16LE(20, 4);
    cdHeader.writeUInt16LE(20, 6);
    cdHeader.writeUInt16LE(0, 8);
    cdHeader.writeUInt16LE(0, 10);
    cdHeader.writeUInt32LE(sum, 16);
    cdHeader.writeUInt32LE(dataBuf.length, 20);
    cdHeader.writeUInt32LE(dataBuf.length, 24);
    cdHeader.writeUInt16LE(nameBuf.length, 28);
    cdHeader.writeUInt16LE(0, 30);
    cdHeader.writeUInt16LE(0, 32);
    cdHeader.writeUInt32LE(offset, 42);

    cdParts.push(Buffer.concat([cdHeader, nameBuf]));
    offset += localEntry.length;
  }

  const cdBuf = Buffer.concat(cdParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, cdBuf, eocd]);
}

describe('Tier 5 White-Box Adversarial Hardening Regressions (Backend Findings 1–8)', () => {
  describe('Finding 1: Pre-auth shareable invite email squatting vs OAuth & Magic Link', () => {
    let ctx: TestContext;
    let fakeProfileEmail = 'victim-oauth@charity-b.org';
    let fakeProfileSub = 'google-sub-victim-1';

    const fakeGoogleClient: GoogleOAuthClient = {
      async exchangeCode() {
        return { access_token: 'mock-access-token' };
      },
      async fetchUserInfo() {
        return {
          sub: fakeProfileSub,
          email: fakeProfileEmail,
          email_verified: true,
          name: 'Victim Admin',
        };
      },
    };

    beforeAll(async () => {
      ctx = await createTestContext({
        envOverrides: {
          CAIRN_MODE: 'multi-tenant',
          GOOGLE_CLIENT_ID: 'mock-google-client-id',
          GOOGLE_CLIENT_SECRET: 'mock-google-client-secret',
        },
        googleOAuthClient: fakeGoogleClient,
      });
    });

    afterAll(async () => {
      await ctx.dispose();
    });

    beforeEach(async () => {
      await resetDatabase(ctx.pool);
      ctx.email.clear();
    });

    async function setupMultiTenantSpaces() {
      const superClient = ctx.createClient();
      const setup = await superClient.json('/api/auth/setup', {
        method: 'POST',
        json: {
          email: 'super@cairn.scot',
          password: 'SuperPassword123!',
          name: 'Super Admin',
        },
      });
      expect(setup.status).toBe(201);

      const spaceA = await superClient.json('/api/admin/super/spaces', {
        method: 'POST',
        json: { name: 'Charity A', slug: 'charity-a' },
      });
      expect(spaceA.status).toBe(201);

      const spaceB = await superClient.json('/api/admin/super/spaces', {
        method: 'POST',
        json: { name: 'Charity B', slug: 'charity-b' },
      });
      expect(spaceB.status).toBe(201);

      // Shareable invite for Charity A
      const invA = await superClient.json('/api/admin/spaces/charity-a/invites', {
        method: 'POST',
        json: { role: 'editor' },
      });
      expect(invA.status).toBe(201);

      return { superClient, shareableTokenA: invA.data.token as string };
    }

    it('revokes squatter sessions and clears squatted password when victim verifies via Google OAuth', async () => {
      const { superClient, shareableTokenA } = await setupMultiTenantSpaces();
      const victimEmail = 'victim-oauth@charity-b.org';
      fakeProfileEmail = victimEmail;
      fakeProfileSub = 'google-sub-victim-oauth';

      // 1. Attacker squats victim's email via Charity A's shareable invite
      const attacker = ctx.createClient();
      const squatRes = await attacker.json(`/api/invites/${shareableTokenA}/accept`, {
        method: 'POST',
        json: {
          name: 'Squatter',
          email: victimEmail,
          password: 'AttackerPassword123!',
        },
      });
      expect(squatRes.status).toBe(200);
      expect((await attacker.json('/api/auth/me')).status).toBe(200);

      // 2. Super-admin creates targeted admin invite for Victim on Charity B
      const invB = await superClient.json('/api/admin/spaces/charity-b/invites', {
        method: 'POST',
        json: { email: victimEmail, role: 'admin' },
      });
      expect(invB.status).toBe(201);

      // 3. Victim authenticates via Google OAuth
      const victim = ctx.createClient();
      const startRes = await victim.request('/api/auth/google/start?redirectTo=/');
      expect(startRes.status).toBe(302);
      const authLocation = new URL(startRes.headers.get('location')!);
      const state = authLocation.searchParams.get('state')!;
      const cbRes = await victim.request(
        `/api/auth/google/callback?code=fake-code&state=${encodeURIComponent(state)}`,
      );
      expect(cbRes.status).toBe(302);
      expect(cbRes.headers.get('location')).toBe('/');

      // 4. Victim accepts Charity B admin invite
      const acceptB = await victim.json(`/api/invites/${invB.data.token}/accept`, {
        method: 'POST',
        json: {},
      });
      expect(acceptB.status).toBe(200);

      // 5. Victim retains full admin access to Charity B
      const victimKeyRes = await victim.json('/api/admin/spaces/charity-b/api-keys', {
        method: 'POST',
        json: { name: 'Victim Delivery Key', type: 'delivery' },
      });
      expect(victimKeyRes.status).toBe(201);

      // 6. Attacker's pre-existing session MUST be revoked (401)
      expect((await attacker.json('/api/auth/me')).status).toBe(401);
      expect((await attacker.json('/api/admin/spaces/charity-b/stats')).status).toBe(401);

      // 7. Attacker's squatted password MUST be neutralized (401)
      const freshAttacker = ctx.createClient();
      const pwLogin = await freshAttacker.json('/api/auth/login', {
        method: 'POST',
        json: { email: victimEmail, password: 'AttackerPassword123!' },
      });
      expect(pwLogin.status).toBe(401);
    });

    it('revokes squatter sessions and clears squatted password when victim verifies via Magic Link (while preserving verified user passwords)', async () => {
      const { superClient, shareableTokenA } = await setupMultiTenantSpaces();
      const victimEmail = 'victim-magic@charity-b.org';

      // 1. Attacker squats victim's email via Charity A shareable invite
      const attacker = ctx.createClient();
      const squatRes = await attacker.json(`/api/invites/${shareableTokenA}/accept`, {
        method: 'POST',
        json: {
          name: 'Squatter',
          email: victimEmail,
          password: 'AttackerPassword123!',
        },
      });
      expect(squatRes.status).toBe(200);
      expect((await attacker.json('/api/auth/me')).status).toBe(200);

      // 2. Super-admin creates Charity B invite for victim
      const invB = await superClient.json('/api/admin/spaces/charity-b/invites', {
        method: 'POST',
        json: { email: victimEmail, role: 'admin' },
      });
      expect(invB.status).toBe(201);

      // 3. Victim signs in via Magic Link
      const victim = ctx.createClient();
      const reqMagic = await victim.json('/api/auth/magic-link/request', {
        method: 'POST',
        json: { email: victimEmail },
      });
      expect(reqMagic.status).toBe(200);
      const sentMagic = ctx.email.sent.find(
        (m) =>
          m.to === victimEmail &&
          (m.metadata as { kind?: string } | undefined)?.kind === 'magic_link',
      );
      expect(sentMagic).toBeDefined();
      const magicToken = (sentMagic!.metadata as { token: string }).token;

      const verifyRes = await victim.json('/api/auth/magic-link/verify', {
        method: 'POST',
        json: { token: magicToken },
      });
      expect(verifyRes.status).toBe(200);

      // 4. Victim accepts Charity B admin invite and accesses Charity B
      expect(
        (await victim.json(`/api/invites/${invB.data.token}/accept`, { method: 'POST', json: {} }))
          .status,
      ).toBe(200);
      expect((await victim.json('/api/admin/spaces/charity-b/stats')).status).toBe(200);

      // 5. Attacker's pre-existing session MUST be 401
      expect((await attacker.json('/api/auth/me')).status).toBe(401);
      expect((await attacker.json('/api/admin/spaces/charity-b/stats')).status).toBe(401);

      // 6. Attacker's squatted password MUST be 401
      const freshAttacker = ctx.createClient();
      const pwLogin = await freshAttacker.json('/api/auth/login', {
        method: 'POST',
        json: { email: victimEmail, password: 'AttackerPassword123!' },
      });
      expect(pwLogin.status).toBe(401);

      // 7. Regression check: already-verified user (super@cairn.scot) using magic link keeps their password
      ctx.email.clear();
      await ctx.createClient().json('/api/auth/magic-link/request', {
        method: 'POST',
        json: { email: 'super@cairn.scot' },
      });
      const superMagicToken = (
        ctx.email.sent.find((m) => m.to === 'super@cairn.scot')!.metadata as { token: string }
      ).token;
      expect(
        (
          await ctx.createClient().json('/api/auth/magic-link/verify', {
            method: 'POST',
            json: { token: superMagicToken },
          })
        ).status,
      ).toBe(200);
      expect(
        (
          await ctx.createClient().json('/api/auth/login', {
            method: 'POST',
            json: { email: 'super@cairn.scot', password: 'SuperPassword123!' },
          })
        ).status,
      ).toBe(200);
    });

    it('Round 2 Finding 1 (Google OAuth): email-locked invite self-redemption leaves emailVerifiedAt null and revokes squatter on victim Google OAuth', async () => {
      const { superClient } = await setupMultiTenantSpaces();
      const victimEmail = 'victim-locked-oauth@charity-b.org';
      fakeProfileEmail = victimEmail;
      fakeProfileSub = 'google-sub-locked-victim-1';

      // Space A admin creates an EMAIL-LOCKED invite for the victim and receives the token directly
      const lockedInvA = await superClient.json('/api/admin/spaces/charity-a/invites', {
        method: 'POST',
        json: { email: victimEmail, role: 'editor' },
      });
      expect(lockedInvA.status).toBe(201);
      const lockedTokenA = lockedInvA.data.token as string;

      // Attacker self-redeems their own email-locked invite unauthenticated
      const attacker = ctx.createClient();
      const squatRes = await attacker.json(`/api/invites/${lockedTokenA}/accept`, {
        method: 'POST',
        json: { name: 'Squatter', password: 'SquatterPassword123!' },
      });
      expect(squatRes.status).toBe(200);

      // Account MUST start with emailVerifiedAt === null
      const [squattedUser] = await ctx.db
        .select()
        .from(users)
        .where(eq(users.email, victimEmail));
      expect(squattedUser).toBeDefined();
      expect(squattedUser!.emailVerifiedAt).toBeNull();
      expect((await attacker.json('/api/auth/me')).status).toBe(200);

      // Super-admin creates Charity B admin invite for victim
      const invB = await superClient.json('/api/admin/spaces/charity-b/invites', {
        method: 'POST',
        json: { email: victimEmail, role: 'admin' },
      });
      expect(invB.status).toBe(201);

      // Victim signs in via Google OAuth and accepts Charity B invite
      const victim = ctx.createClient();
      const startRes = await victim.request('/api/auth/google/start?redirectTo=/');
      expect(startRes.status).toBe(302);
      const state = new URL(startRes.headers.get('location')!).searchParams.get('state')!;
      const cbRes = await victim.request(
        `/api/auth/google/callback?code=fake-code&state=${encodeURIComponent(state)}`,
      );
      expect(cbRes.status).toBe(302);

      const acceptB = await victim.json(`/api/invites/${invB.data.token}/accept`, {
        method: 'POST',
        json: {},
      });
      expect(acceptB.status).toBe(200);
      expect((await victim.json('/api/admin/spaces/charity-b/members')).status).toBe(200);

      // Attacker's pre-existing session MUST be invalidated (401)
      expect((await attacker.json('/api/auth/me')).status).toBe(401);
      expect((await attacker.json('/api/admin/spaces/charity-b/members')).status).toBe(401);

      // Attacker's squatted password login MUST fail (401)
      const pwLogin = await ctx.createClient().json('/api/auth/login', {
        method: 'POST',
        json: { email: victimEmail, password: 'SquatterPassword123!' },
      });
      expect(pwLogin.status).toBe(401);
    });

    it('Round 2 Finding 1 (Magic Link): email-locked invite self-redemption leaves emailVerifiedAt null and revokes squatter on victim Magic Link', async () => {
      const { superClient } = await setupMultiTenantSpaces();
      const victimEmail = 'victim-locked-magic@charity-b.org';

      // Space A admin creates an EMAIL-LOCKED invite for the victim and self-redeems it
      const lockedInvA = await superClient.json('/api/admin/spaces/charity-a/invites', {
        method: 'POST',
        json: { email: victimEmail, role: 'editor' },
      });
      expect(lockedInvA.status).toBe(201);

      const attacker = ctx.createClient();
      const squatRes = await attacker.json(`/api/invites/${lockedInvA.data.token}/accept`, {
        method: 'POST',
        json: { name: 'Squatter', password: 'SquatterPassword123!' },
      });
      expect(squatRes.status).toBe(200);

      const [squattedUser] = await ctx.db
        .select()
        .from(users)
        .where(eq(users.email, victimEmail));
      expect(squattedUser).toBeDefined();
      expect(squattedUser!.emailVerifiedAt).toBeNull();

      // Super-admin creates Charity B admin invite for victim
      const invB = await superClient.json('/api/admin/spaces/charity-b/invites', {
        method: 'POST',
        json: { email: victimEmail, role: 'admin' },
      });
      expect(invB.status).toBe(201);

      // Victim signs in via Magic Link
      const victim = ctx.createClient();
      expect(
        (
          await victim.json('/api/auth/magic-link/request', {
            method: 'POST',
            json: { email: victimEmail },
          })
        ).status,
      ).toBe(200);
      const sentMagic = ctx.email.sent.find(
        (m) =>
          m.to === victimEmail &&
          (m.metadata as { kind?: string } | undefined)?.kind === 'magic_link',
      );
      expect(sentMagic).toBeDefined();
      const magicToken = (sentMagic!.metadata as { token: string }).token;

      expect(
        (
          await victim.json('/api/auth/magic-link/verify', {
            method: 'POST',
            json: { token: magicToken },
          })
        ).status,
      ).toBe(200);

      expect(
        (await victim.json(`/api/invites/${invB.data.token}/accept`, { method: 'POST', json: {} }))
          .status,
      ).toBe(200);
      expect((await victim.json('/api/admin/spaces/charity-b/members')).status).toBe(200);

      // Attacker's pre-existing session MUST be 401
      expect((await attacker.json('/api/auth/me')).status).toBe(401);
      expect((await attacker.json('/api/admin/spaces/charity-b/members')).status).toBe(401);

      // Attacker's squatted password MUST be 401
      expect(
        (
          await ctx.createClient().json('/api/auth/login', {
            method: 'POST',
            json: { email: victimEmail, password: 'SquatterPassword123!' },
          })
        ).status,
      ).toBe(401);
    });

    it('Round 2 Finding 3 (Multi-tenant): public space-requests NUL bytes and super-admin skip overflow / q=%00 return 400/422 instead of 500', async () => {
      const { superClient } = await setupMultiTenantSpaces();

      // Unauthenticated space-requests with NUL byte -> 422 (NOT 500)
      const nulReq = await ctx.createClient().json('/api/public/space-requests', {
        method: 'POST',
        json: {
          charityName: 'Edinburgh\u0000Charity',
          regulator: 'oscr',
          charityNumber: 'SC049812',
          contactName: 'Alice',
          contactEmail: 'alice@charity.org',
        },
      });
      expect(nulReq.status).toBe(422);

      // Super-admin spaces pagination overflow & NUL query -> 400 (NOT 500)
      for (const path of [
        '/api/admin/super/spaces?skip=Infinity',
        '/api/admin/super/spaces?skip=99999999999999999999',
        '/api/admin/super/spaces?q=%00',
        '/api/admin/super/space-requests?skip=Infinity',
        '/api/admin/super/space-requests?skip=99999999999999999999',
      ]) {
        const res = await superClient.json(path);
        expect(res.status, `Expected 400 for ${path}`).toBe(400);
      }
    });
  });

  describe('Finding 2: Cross-tenant scheduler poison-pill SAVEPOINT isolation', () => {
    let ctx: TestContext;

    beforeAll(async () => {
      ctx = await createTestContext({
        envOverrides: { CAIRN_MODE: 'multi-tenant' },
      });
    });

    afterAll(async () => {
      await ctx.dispose();
    });

    beforeEach(async () => {
      await resetDatabase(ctx.pool);
    });

    it('isolates a PG 23505 slug-collision poison pill in Space A via SAVEPOINT so Space B still publishes and cron never halts', async () => {
      const superClient = ctx.createClient();
      expect(
        (
          await superClient.json('/api/auth/setup', {
            method: 'POST',
            json: {
              email: 'super@cairn.scot',
              password: 'SuperPassword123!',
              name: 'Super Admin',
            },
          })
        ).status,
      ).toBe(201);

      await superClient.json('/api/admin/super/spaces', {
        method: 'POST',
        json: { name: 'Space A', slug: 'space-a' },
      });
      await superClient.json('/api/admin/super/spaces', {
        method: 'POST',
        json: { name: 'Space B', slug: 'space-b' },
      });

      // Space A: create CT with short_text 'slug', create two drafts sharing "collide" while entries.slug is NULL
      const ctA = await superClient.json('/api/admin/spaces/space-a/content-types', {
        method: 'POST',
        json: {
          apiId: 'article',
          name: 'Article',
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true },
            { id: 'slug', name: 'Slug', type: 'short_text', required: true },
          ],
        },
      });
      expect(ctA.status).toBe(201);

      const eA1 = await superClient.json('/api/admin/spaces/space-a/entries', {
        method: 'POST',
        json: { contentType: 'article', fields: { title: 'First', slug: 'collide' } },
      });
      const eA2 = await superClient.json('/api/admin/spaces/space-a/entries', {
        method: 'POST',
        json: { contentType: 'article', fields: { title: 'Second Poison', slug: 'collide' } },
      });
      expect(eA1.status).toBe(201);
      expect(eA2.status).toBe(201);

      // Convert field 'slug' from short_text to slug
      const patchCt = await superClient.json(
        `/api/admin/spaces/space-a/content-types/${ctA.data.contentType.id}`,
        {
          method: 'PATCH',
          json: {
            fields: [
              { id: 'title', name: 'Title', type: 'short_text', required: true },
              { id: 'slug', name: 'Slug', type: 'slug', required: true, unique: true },
            ],
          },
        },
      );
      expect(patchCt.status).toBe(200);

      // Publish eA1 -> sets entries.slug = 'collide'
      expect(
        (
          await superClient.json(
            `/api/admin/spaces/space-a/entries/${eA1.data.entry.id}/publish`,
            { method: 'POST' },
          )
        ).status,
      ).toBe(200);

      // Schedule eA2 (poison pill: will hit PG 23505 on UPDATE entries) earlier than Space B
      const tEarlier = new Date(Date.now() - 120_000).toISOString();
      const tLater = new Date(Date.now() - 60_000).toISOString();
      expect(
        (
          await superClient.json(
            `/api/admin/spaces/space-a/entries/${eA2.data.entry.id}/schedule`,
            { method: 'POST', json: { scheduledPublishAt: tEarlier } },
          )
        ).status,
      ).toBe(200);

      // Space B: valid scheduled entry
      const ctB = await superClient.json('/api/admin/spaces/space-b/content-types', {
        method: 'POST',
        json: {
          apiId: 'notice',
          name: 'Notice',
          fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
        },
      });
      expect(ctB.status).toBe(201);

      const eB = await superClient.json('/api/admin/spaces/space-b/entries', {
        method: 'POST',
        json: { contentType: 'notice', slug: 'space-b-ok', fields: { title: 'Valid B Notice' } },
      });
      expect(eB.status).toBe(201);
      expect(
        (
          await superClient.json(
            `/api/admin/spaces/space-b/entries/${eB.data.entry.id}/schedule`,
            { method: 'POST', json: { scheduledPublishAt: tLater } },
          )
        ).status,
      ).toBe(200);

      // Run cron #1: must return 200, publish Space B, clear & audit-log Space A poison pill
      const cron1 = await ctx.client.json('/api/internal/cron/publish-scheduled', {
        method: 'POST',
        csrf: false,
        headers: { Authorization: `Bearer ${ctx.env.CRON_SECRET}` },
      });
      expect(cron1.status).toBe(200);
      expect(cron1.data).toMatchObject({ published: 1, unpublished: 0 });

      const [rowB] = await ctx.db
        .select()
        .from(entries)
        .where(eq(entries.id, eB.data.entry.id));
      expect(rowB!.status).toBe('published');
      expect(rowB!.publishedSlug).toBe('space-b-ok');
      expect(rowB!.scheduledPublishAt).toBeNull();

      const [rowA2] = await ctx.db
        .select()
        .from(entries)
        .where(eq(entries.id, eA2.data.entry.id));
      expect(rowA2!.status).toBe('draft');
      expect(rowA2!.scheduledPublishAt).toBeNull();

      const audits = await ctx.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.targetId, eA2.data.entry.id));
      const failAudit = audits.find((a) => a.action === 'entry.scheduled_publish_failed');
      expect(failAudit).toBeDefined();
      expect((failAudit!.metadata as Record<string, unknown>).code).toBe('SLUG_ALREADY_TAKEN');

      // Run cron #2: must return 200 cleanly (queue not wedged)
      const cron2 = await ctx.client.json('/api/internal/cron/publish-scheduled', {
        method: 'POST',
        csrf: false,
        headers: { Authorization: `Bearer ${ctx.env.CRON_SECRET}` },
      });
      expect(cron2.status).toBe(200);
      expect(cron2.data).toMatchObject({ published: 0, unpublished: 0 });
    });
  });

  describe('Finding 3: X-Forwarded-For rate-limit spoofing & bounded bucket map', () => {
    it('strictly bounds createRateLimiter bucket map size under high-cardinality keys', () => {
      const limiter = createRateLimiter({ maxBuckets: 5 });
      for (let i = 0; i < 100; i += 1) {
        limiter.consume(`key:${i}`, 10, 60_000);
        expect(limiter.size()).toBeLessThanOrEqual(5);
      }
      expect(limiter.size()).toBe(5);

      for (let i = 0; i < 50; i += 1) {
        limiter.record(`rec:${i}`, 60_000);
        expect(limiter.size()).toBeLessThanOrEqual(5);
      }
      expect(limiter.size()).toBe(5);
    });

    it('blocks leftmost X-Forwarded-For spoofing on login & space-requests with TRUST_PROXY_HOPS=0 and TRUST_PROXY_HOPS=1', async () => {
      // 1. TRUST_PROXY_HOPS=0 (ignores X-Forwarded-For completely)
      const ctx0 = await createTestContext({
        envOverrides: { CAIRN_MODE: 'multi-tenant', TRUST_PROXY_HOPS: '0' },
      });
      try {
        await resetDatabase(ctx0.pool);
        for (let i = 1; i <= 20; i += 1) {
          const r = await ctx0.createClient().json('/api/auth/login', {
            method: 'POST',
            headers: { 'X-Forwarded-For': `203.0.113.${i}, 198.51.100.42` },
            json: { email: `spray${i}@example.org`, password: 'WrongPassword123!' },
          });
          expect(r.status).toBe(401);
        }
        const blocked0 = await ctx0.createClient().json('/api/auth/login', {
          method: 'POST',
          headers: { 'X-Forwarded-For': '203.0.113.250, 198.51.100.99' },
          json: { email: 'spray21@example.org', password: 'WrongPassword123!' },
        });
        expect(blocked0.status).toBe(429);
        expect(blocked0.data.error.code).toBe('RATE_LIMITED');
      } finally {
        await ctx0.dispose();
      }

      // 2. TRUST_PROXY_HOPS=1 (reads rightmost proxy-appended hop, ignoring spoofed leftmost hops)
      const ctx1 = await createTestContext({
        envOverrides: { CAIRN_MODE: 'multi-tenant', TRUST_PROXY_HOPS: '1' },
      });
      try {
        await resetDatabase(ctx1.pool);
        for (let i = 1; i <= 10; i += 1) {
          const r = await ctx1.createClient().json('/api/public/space-requests', {
            method: 'POST',
            csrf: false,
            headers: { 'X-Forwarded-For': `203.0.113.${i}, 198.51.100.42` },
            json: {
              charityName: `Spoof Charity ${i}`,
              requestedSlug: `spoof-charity-${i}`,
              regulator: 'oscr',
              charityNumber: `SC04${String(1000 + i)}`,
              contactName: 'Test Contact',
              contactEmail: `c${i}@example.org`,
            },
          });
          expect(r.status).toBe(201);
        }

        // 11th request from same rightmost hop 198.51.100.42 with fresh spoofed leftmost IP -> 429
        const blocked1 = await ctx1.createClient().json('/api/public/space-requests', {
          method: 'POST',
          csrf: false,
          headers: { 'X-Forwarded-For': '192.0.2.99, 198.51.100.42' },
          json: {
            charityName: 'Spoof Charity 11',
            requestedSlug: 'spoof-charity-11',
            regulator: 'oscr',
            charityNumber: 'SC041099',
            contactName: 'Test Contact',
            contactEmail: 'c11@example.org',
          },
        });
        expect(blocked1.status).toBe(429);
        expect(blocked1.data.error.code).toBe('RATE_LIMITED');

        // Genuine different client (different rightmost hop) is still allowed
        const otherClient = await ctx1.createClient().json('/api/public/space-requests', {
          method: 'POST',
          csrf: false,
          headers: { 'X-Forwarded-For': '192.0.2.100, 198.51.100.77' },
          json: {
            charityName: 'Legitimate Charity',
            requestedSlug: 'legitimate-charity',
            regulator: 'oscr',
            charityNumber: 'SC042001',
            contactName: 'Other Contact',
            contactEmail: 'other@example.org',
          },
        });
        expect(otherClient.status).toBe(201);
      } finally {
        await ctx1.dispose();
      }
    });
  });

  describe('Findings 4, 5, 6, 7 & 8: ReDoS, Prototype Keys, Delivery Overflows, Draft Slug Isolation & Media Validation', () => {
    let ctx: TestContext;

    beforeAll(async () => {
      ctx = await createTestContext();
    });

    afterAll(async () => {
      await ctx.dispose();
    });

    beforeEach(async () => {
      await resetDatabase(ctx.pool);
    });

    it('Finding 4 & 5: rejects ReDoS patterns & reserved field IDs with 422, and handles prototype-property keys without 500', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      // Finding 4: ReDoS patterns rejected with 422
      for (const badPattern of ['^(a+)+$', '([a-zA-Z]+)*$', '(a|a)+$', '(a)\\1+']) {
        const res = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
          method: 'POST',
          json: {
            apiId: `redos_${crypto.randomBytes(3).toString('hex')}`,
            name: 'ReDoS Test',
            fields: [
              { id: 'code', name: 'Code', type: 'short_text', validations: { pattern: badPattern } },
            ],
          },
        });
        expect(res.status, `Pattern ${badPattern} should be rejected`).toBe(422);
      }

      // Safe charity pattern accepted with 201
      const safeCt = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
        method: 'POST',
        json: {
          apiId: 'charity_reg',
          name: 'Charity Reg',
          fields: [
            {
              id: 'oscrNo',
              name: 'OSCR Number',
              type: 'short_text',
              required: true,
              validations: { pattern: '^[A-Z]{2}\\d{6}$' },
            },
            {
              id: 'notes',
              name: 'Notes',
              type: 'long_text',
              validations: { pattern: '^[a-zA-Z0-9 ]+$' },
            },
          ],
        },
      });
      expect(safeCt.status).toBe(201);

      // Finding 4: overly long input against custom pattern on long_text returns 422 cleanly
      const longPatternRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: {
          contentType: 'charity_reg',
          fields: { oscrNo: 'SC049812', notes: 'a'.repeat(2_500) },
        },
      });
      expect(longPatternRes.status).toBe(422);

      // Finding 5: reserved prototype property names rejected as field IDs
      for (const reserved of ['toString', 'constructor', 'valueOf', 'hasOwnProperty']) {
        const res = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
          method: 'POST',
          json: {
            apiId: `proto_${reserved.toLowerCase()}`,
            name: 'Proto Test',
            fields: [{ id: reserved, name: 'Bad', type: 'short_text' }],
          },
        });
        expect(res.status, `Field id ${reserved} should be rejected`).toBe(422);
      }

      // Finding 5: unknown entry fields matching Object.prototype keys return 422 (NOT 500)
      const protoEntry = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: {
          contentType: 'charity_reg',
          fields: {
            oscrNo: 'SC049812',
            toString: 'x',
            constructor: 'y',
            valueOf: 'z',
          },
        },
      });
      expect(protoEntry.status).toBe(422);
      expect(protoEntry.data.error.code).toBe('VALIDATION_ERROR');
      expect(Array.isArray(protoEntry.data.error.details.fieldErrors.toString)).toBe(true);
      expect(Array.isArray(protoEntry.data.error.details.fieldErrors.constructor)).toBe(true);
    });

    it('Finding 6: handles datetime year-9999+TZ overflow (400) and >308-digit numeric double precision overflow (200) without 500', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      const ct = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
        method: 'POST',
        json: {
          apiId: 'metric_event',
          name: 'Metric Event',
          fields: [
            { id: 'title', name: 'Title', type: 'short_text', required: true },
            { id: 'startDate', name: 'Start Date', type: 'datetime' },
            { id: 'amount', name: 'Amount', type: 'short_text' },
          ],
        },
      });
      expect(ct.status).toBe(201);

      // Store a 350-digit numeric string while field is short_text, then publish
      const e1 = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: {
          contentType: 'metric_event',
          fields: {
            title: 'Huge Digits',
            startDate: '2026-06-01T12:00:00Z',
            amount: '9'.repeat(350),
          },
        },
      });
      expect(e1.status).toBe(201);
      expect(
        (
          await adminClient.json(
            `/api/admin/spaces/${spaceSlug}/entries/${e1.data.entry.id}/publish`,
            { method: 'POST' },
          )
        ).status,
      ).toBe(200);

      // Convert amount field to number
      expect(
        (
          await adminClient.json(
            `/api/admin/spaces/${spaceSlug}/content-types/${ct.data.contentType.id}`,
            {
              method: 'PATCH',
              json: {
                fields: [
                  { id: 'title', name: 'Title', type: 'short_text', required: true },
                  { id: 'startDate', name: 'Start Date', type: 'datetime' },
                  { id: 'amount', name: 'Amount', type: 'number' },
                ],
              },
            },
          )
        ).status,
      ).toBe(200);

      const keyRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`, {
        method: 'POST',
        json: { name: 'Delivery Key', type: 'delivery' },
      });
      const deliveryKey = keyRes.data.key as string;
      const headers = { Authorization: `Bearer ${deliveryKey}` };

      // Year 9999 + TZ overflow & invalid TZ > ±14:00 -> 400 BAD_REQUEST (NOT 500)
      for (const badDt of [
        '9999-12-31T23:59:59-23:59',
        '9999-12-31T23:59:59-14:00',
        '0001-01-01T00:00:00+14:00',
        '2026-06-01T12:00:00+14:30',
      ]) {
        const res = await ctx.createClient().json(
          `/api/v1/spaces/${spaceSlug}/entries?content_type=metric_event&fields.startDate[gt]=${encodeURIComponent(badDt)}`,
          { headers },
        );
        expect(res.status, `Datetime ${badDt} should return 400`).toBe(400);
        expect(res.data.error.code).toBe('BAD_REQUEST');
      }

      // Valid ±14:00 offset -> 200
      const okDt = await ctx.createClient().json(
        `/api/v1/spaces/${spaceSlug}/entries?content_type=metric_event&fields.startDate[lt]=${encodeURIComponent('2027-01-01T00:00:00+14:00')}`,
        { headers },
      );
      expect(okDt.status).toBe(200);

      // Filtering & sorting a number field when stored value has 350 digits -> 200 (NOT 500)
      const numFilter = await ctx.createClient().json(
        `/api/v1/spaces/${spaceSlug}/entries?content_type=metric_event&fields.amount[gt]=1`,
        { headers },
      );
      expect(numFilter.status).toBe(200);
      expect(numFilter.data.items).toHaveLength(0);

      const numSort = await ctx.createClient().json(
        `/api/v1/spaces/${spaceSlug}/entries?content_type=metric_event&order=fields.amount`,
        { headers },
      );
      expect(numSort.status).toBe(200);
      expect(numSort.data.items).toHaveLength(1);
    });

    it('Finding 7: isolates draft top-level slug edits from live Delivery API when content type has no slug field', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      const ct = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
        method: 'POST',
        json: {
          apiId: 'simple_page',
          name: 'Simple Page',
          fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
        },
      });
      expect(ct.status).toBe(201);

      const created = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: {
          contentType: 'simple_page',
          slug: 'public-about',
          fields: { title: 'Public About' },
        },
      });
      expect(created.status).toBe(201);
      const entryId = created.data.entry.id as string;

      expect(
        (
          await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries/${entryId}/publish`, {
            method: 'POST',
          })
        ).status,
      ).toBe(200);

      // Edit draft top-level slug WITHOUT publishing
      expect(
        (
          await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries/${entryId}`, {
            method: 'PATCH',
            json: { slug: 'secret-draft-slug', fields: { title: 'Draft About' } },
          })
        ).status,
      ).toBe(200);

      const delKey = (
        await adminClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`, {
          method: 'POST',
          json: { name: 'Del', type: 'delivery' },
        })
      ).data.key as string;
      const prevKey = (
        await adminClient.json(`/api/admin/spaces/${spaceSlug}/api-keys`, {
          method: 'POST',
          json: { name: 'Prev', type: 'preview' },
        })
      ).data.key as string;

      // Live Delivery API: old published slug STILL returns 200 with sys.slug === 'public-about'
      const liveOld = await ctx.createClient().json(
        `/api/v1/spaces/${spaceSlug}/by-slug/simple_page/public-about`,
        { headers: { Authorization: `Bearer ${delKey}` } },
      );
      expect(liveOld.status).toBe(200);
      expect(liveOld.data.item.sys.slug).toBe('public-about');
      expect(liveOld.data.item.fields.title).toBe('Public About');

      // Live Delivery API: unpublished draft slug MUST return 404
      const liveDraft = await ctx.createClient().json(
        `/api/v1/spaces/${spaceSlug}/by-slug/simple_page/secret-draft-slug`,
        { headers: { Authorization: `Bearer ${delKey}` } },
      );
      expect(liveDraft.status).toBe(404);

      // Preview API: resolves new draft slug
      const prevDraft = await ctx.createClient().json(
        `/api/v1/spaces/${spaceSlug}/by-slug/simple_page/secret-draft-slug?preview=1`,
        { headers: { Authorization: `Bearer ${prevKey}` } },
      );
      expect(prevDraft.status).toBe(200);
      expect(prevDraft.data.item.sys.slug).toBe('secret-draft-slug');
      expect(prevDraft.data.item.fields.title).toBe('Draft About');

      // Unpublish clears publishedSlug
      expect(
        (
          await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries/${entryId}/unpublish`, {
            method: 'POST',
          })
        ).status,
      ).toBe(200);
      const liveAfterUnpub = await ctx.createClient().json(
        `/api/v1/spaces/${spaceSlug}/by-slug/simple_page/public-about`,
        { headers: { Authorization: `Bearer ${delKey}` } },
      );
      expect(liveAfterUnpub.status).toBe(404);
    });

    it('Finding 8: rejects corrupt-IDAT PNGs on upload (400), maps corrupt stored transforms cleanly (422), rejects non-OOXML ZIP as .docx (415), and accepts valid minimal OOXML .docx (201)', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      // 1. Corrupt-IDAT PNG -> rejected with 400 INVALID_IMAGE
      const corruptPng = buildCorruptIdatPng();
      const corruptForm = new FormData();
      corruptForm.append('file', new Blob([new Uint8Array(corruptPng)], { type: 'image/png' }), 'corrupt.png');
      const corruptRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/assets`, {
        method: 'POST',
        body: corruptForm,
      });
      expect(corruptRes.status).toBe(400);
      expect(corruptRes.data.error.code).toBe('INVALID_IMAGE');

      // 2. Stored corrupt blob during transform -> 422 INVALID_IMAGE (NOT 500)
      const validPng = buildValidPng(16, 16);
      const validForm = new FormData();
      validForm.append('file', new Blob([new Uint8Array(validPng)], { type: 'image/png' }), 'ok.png');
      validForm.append('altText', 'Valid test image');
      const uploadedValid = await adminClient.json(`/api/admin/spaces/${spaceSlug}/assets`, {
        method: 'POST',
        body: validForm,
      });
      expect(uploadedValid.status).toBe(201);
      const assetId = uploadedValid.data.asset.id as string;

      // Overwrite stored bytes with corrupt PNG directly to verify transform error handling
      const [spaceRow] = await ctx.db
        .select()
        .from(spaces)
        .where(eq(spaces.slug, spaceSlug));
      await ctx.storage.put(
        `spaces/${spaceRow!.id}/${assetId}-ok.png`,
        corruptPng,
        'image/png',
      );
      const transformRes = await ctx.createClient().json(
        `/api/media/${spaceSlug}/${assetId}?w=16&fm=webp`,
      );
      expect(transformRes.status).toBe(422);
      expect(transformRes.data.error.code).toBe('INVALID_IMAGE');

      // 3. Non-OOXML ZIP disguised as report.docx -> 415 UNSUPPORTED_MEDIA_TYPE
      const evilZip = buildZipArchive([{ name: 'evil.exe', content: 'MZ-not-office' }]);
      const badDocxForm = new FormData();
      badDocxForm.append(
        'file',
        new Blob([new Uint8Array(evilZip)], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
        'report.docx',
      );
      const badDocxRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/assets`, {
        method: 'POST',
        body: badDocxForm,
      });
      expect(badDocxRes.status).toBe(415);
      expect(badDocxRes.data.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');

      // 4. Valid minimal OOXML .docx ([Content_Types].xml + word/document.xml) -> 201
      const validDocx = buildZipArchive([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: 'word/document.xml', content: '<w:document/>' },
      ]);
      const goodDocxForm = new FormData();
      goodDocxForm.append(
        'file',
        new Blob([new Uint8Array(validDocx)], {
          type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        }),
        'annual-report.docx',
      );
      const goodDocxRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/assets`, {
        method: 'POST',
        body: goodDocxForm,
      });
      expect(goodDocxRes.status).toBe(201);
      expect(goodDocxRes.data.asset.mimeType).toBe(
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      );
    });

    it('Round 2 Finding 2: rejects exponential & polynomial ReDoS bypass patterns with 422 while accepting safe charity patterns', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      const bypassPatterns = [
        '^(a?a)+$',
        '^(a?a?a)+$',
        '^([a-z]?[a-z])+$',
        '^(\\x61|a)+$',
        '^(\\u0061|a)+$',
        '^a+b?a+b?a+b?a+b?a+c$',
        '^.*a.*a.*a.*b$',
      ];

      for (let i = 0; i < bypassPatterns.length; i += 1) {
        const pattern = bypassPatterns[i]!;
        const res = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
          method: 'POST',
          json: {
            name: `Bad Regex ${i}`,
            apiId: `bad_regex_r2_${i}`,
            fields: [
              {
                id: 'code',
                name: 'Code',
                type: 'short_text',
                validations: { pattern },
              },
            ],
          },
        });
        expect(res.status, `Expected 422 for ReDoS pattern ${pattern}`).toBe(422);
      }

      // Safe charity patterns remain accepted (201)
      const safeRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
        method: 'POST',
        json: {
          name: 'Charity Registry',
          apiId: 'charity_registry_r2',
          fields: [
            {
              id: 'oscr_no',
              name: 'OSCR Number',
              type: 'short_text',
              validations: { pattern: '^[A-Z]{2}\\d{6}$' },
            },
            {
              id: 'ccew_no',
              name: 'CCEW Number',
              type: 'short_text',
              validations: { pattern: '^\\d{6,8}(?:-\\d{1,3})?$' },
            },
            {
              id: 'label',
              name: 'Label',
              type: 'short_text',
              validations: { pattern: '^[a-zA-Z0-9 ]+$' },
            },
          ],
        },
      });
      expect(safeRes.status).toBe(201);
    });

    it('Round 2 Finding 3: rejects NUL bytes, unbounded skip overflows, and out-of-range schedule timestamps with 400/422 (never 500)', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      // Setup an entry + webhook for schedule & delivery pagination checks
      expect(
        (
          await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
            method: 'POST',
            json: {
              name: 'Article',
              apiId: 'article_r2',
              fields: [{ id: 'title', name: 'Title', type: 'short_text', required: true }],
            },
          })
        ).status,
      ).toBe(201);

      const entryRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: { contentType: 'article_r2', fields: { title: 'Schedule target' } },
      });
      expect(entryRes.status).toBe(201);
      const entryId = entryRes.data.entry.id as string;

      const whRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/webhooks`, {
        method: 'POST',
        json: {
          name: 'Test Hook',
          url: 'https://example.org/hook',
          events: ['entry.published'],
        },
      });
      expect(whRes.status).toBe(201);
      const webhookId = whRes.data.webhook.id as string;

      // 1. Out-of-range schedule timestamps -> 422 (NOT 500)
      for (const badDate of [
        '0000-01-01T00:00:00Z',
        '9999-12-31T23:59:59-23:59',
        '9999-12-31T23:59:59-14:00',
      ]) {
        const schedRes = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${entryId}/schedule`,
          {
            method: 'POST',
            json: { scheduledPublishAt: badDate },
          },
        );
        expect(schedRes.status, `Expected 422 for schedule date ${badDate}`).toBe(422);
      }

      // 2. Unbounded skip overflows & q=%00 across entries, assets, and webhook deliveries -> 400
      for (const path of [
        `/api/admin/spaces/${spaceSlug}/entries?skip=Infinity`,
        `/api/admin/spaces/${spaceSlug}/entries?skip=99999999999999999999`,
        `/api/admin/spaces/${spaceSlug}/entries?q=%00`,
        `/api/admin/spaces/${spaceSlug}/assets?skip=Infinity`,
        `/api/admin/spaces/${spaceSlug}/assets?skip=1e25`,
        `/api/admin/spaces/${spaceSlug}/assets?q=%00`,
        `/api/admin/spaces/${spaceSlug}/webhooks/${webhookId}/deliveries?skip=Infinity`,
        `/api/admin/spaces/${spaceSlug}/webhooks/${webhookId}/deliveries?skip=99999999999999999999`,
      ]) {
        const res = await adminClient.json(path);
        expect(res.status, `Expected 400 for ${path}`).toBe(400);
      }

      // 3. PATCH /spaces/:space with NUL byte -> 422 (NOT 500)
      const nulSpaceRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}`, {
        method: 'PATCH',
        json: { name: 'Bad\u0000Name' },
      });
      expect(nulSpaceRes.status).toBe(422);
    });

    it('Round 2 Finding 4: enforces uniqueness on entries.published_slug so two published entries cannot claim the same live slug', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      expect(
        (
          await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
            method: 'POST',
            json: {
              name: 'Appeal',
              apiId: 'appeal_r2',
              fields: [
                { id: 'title', name: 'Title', type: 'short_text', required: true },
                { id: 'slug', name: 'Slug', type: 'slug', required: true },
              ],
            },
          })
        ).status,
      ).toBe(201);

      // 1. Create & publish Entry 1 with slug "charity-appeal"
      const e1 = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: {
          contentType: 'appeal_r2',
          fields: { title: 'Appeal 1', slug: 'charity-appeal' },
        },
      });
      expect(e1.status).toBe(201);
      const e1Id = e1.data.entry.id as string;
      expect(
        (
          await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries/${e1Id}/publish`, {
            method: 'POST',
          })
        ).status,
      ).toBe(200);

      // 2. Rename Entry 1's draft slug without publishing (live published_slug stays "charity-appeal")
      expect(
        (
          await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries/${e1Id}`, {
            method: 'PATCH',
            json: { fields: { title: 'Appeal 1 Draft V2', slug: 'charity-appeal-draft-v2' } },
          })
        ).status,
      ).toBe(200);

      // 3. Create Entry 2 with draft slug "charity-appeal" -> allowed as draft
      const e2 = await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries`, {
        method: 'POST',
        json: {
          contentType: 'appeal_r2',
          fields: { title: 'Appeal 2', slug: 'charity-appeal' },
        },
      });
      expect(e2.status).toBe(201);
      const e2Id = e2.data.entry.id as string;

      // 4. Attempting to publish Entry 2 MUST fail with 409 SLUG_ALREADY_TAKEN while Entry 1 still holds published_slug
      const pub2Blocked = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/entries/${e2Id}/publish`,
        { method: 'POST' },
      );
      expect(pub2Blocked.status).toBe(409);
      expect(pub2Blocked.data.error.code).toBe('SLUG_ALREADY_TAKEN');

      // 5. Once Entry 1 publishes its new slug ("charity-appeal-draft-v2"), Entry 2 can publish "charity-appeal" cleanly
      expect(
        (
          await adminClient.json(`/api/admin/spaces/${spaceSlug}/entries/${e1Id}/publish`, {
            method: 'POST',
          })
        ).status,
      ).toBe(200);

      const pub2Ok = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/entries/${e2Id}/publish`,
        { method: 'POST' },
      );
      expect(pub2Ok.status).toBe(200);
    });

    it('Round 2 Finding 5: rejects trailing-byte CD-mismatch polyglot ZIP and LFH-only truncated fake .docx with 415 UNSUPPORTED_MEDIA_TYPE', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);
      const docxMime =
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document';

      const buildLfhOnlyEntry = (name: string, content: string): Buffer => {
        const nameBuf = Buffer.from(name, 'utf8');
        const dataBuf = Buffer.from(content, 'utf8');
        const sum = crc32(dataBuf);
        const lfh = Buffer.alloc(30);
        lfh.writeUInt32LE(0x04034b50, 0);
        lfh.writeUInt16LE(20, 4);
        lfh.writeUInt16LE(0, 6);
        lfh.writeUInt16LE(0, 8);
        lfh.writeUInt32LE(sum, 14);
        lfh.writeUInt32LE(dataBuf.length, 18);
        lfh.writeUInt32LE(dataBuf.length, 22);
        lfh.writeUInt16LE(nameBuf.length, 26);
        lfh.writeUInt16LE(0, 28);
        return Buffer.concat([lfh, nameBuf, dataBuf]);
      };

      // 1. Truncated LFH-only fake .docx (no Central Directory, no EOCD) -> 415
      const truncatedFakeDocx = Buffer.concat([
        buildLfhOnlyEntry('[Content_Types].xml', '<Types/>'),
        buildLfhOnlyEntry('word/document.xml', '<w:document/>'),
        Buffer.from('arbitrary-non-zip-garbage', 'utf8'),
      ]);
      const truncatedForm = new FormData();
      truncatedForm.append(
        'file',
        new Blob([new Uint8Array(truncatedFakeDocx)], { type: docxMime }),
        'fake-truncated.docx',
      );
      const truncatedRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/assets`, {
        method: 'POST',
        body: truncatedForm,
      });
      expect(truncatedRes.status).toBe(415);
      expect(truncatedRes.data.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');

      // 2. Polyglot ZIP: spoofed LFH entries + Central Directory containing only evil.sh + 1 trailing byte -> 415
      const spoofedLfhPrefix = Buffer.concat([
        buildLfhOnlyEntry('[Content_Types].xml', '<Types/>'),
        buildLfhOnlyEntry('word/document.xml', '<w:document/>'),
      ]);
      const evilEntry = buildLfhOnlyEntry('evil.sh', '#!/bin/sh\nid\n');
      const evilOffset = spoofedLfhPrefix.length;
      const evilNameBuf = Buffer.from('evil.sh', 'utf8');
      const evilDataBuf = Buffer.from('#!/bin/sh\nid\n', 'utf8');
      const cdHeader = Buffer.alloc(46);
      cdHeader.writeUInt32LE(0x02014b50, 0);
      cdHeader.writeUInt16LE(20, 4);
      cdHeader.writeUInt16LE(20, 6);
      cdHeader.writeUInt32LE(crc32(evilDataBuf), 16);
      cdHeader.writeUInt32LE(evilDataBuf.length, 20);
      cdHeader.writeUInt32LE(evilDataBuf.length, 24);
      cdHeader.writeUInt16LE(evilNameBuf.length, 28);
      cdHeader.writeUInt32LE(evilOffset, 42);
      const cdBuf = Buffer.concat([cdHeader, evilNameBuf]);
      const cdOffset = spoofedLfhPrefix.length + evilEntry.length;
      const eocd = Buffer.alloc(22);
      eocd.writeUInt32LE(0x06054b50, 0);
      eocd.writeUInt16LE(1, 8);
      eocd.writeUInt16LE(1, 10);
      eocd.writeUInt32LE(cdBuf.length, 12);
      eocd.writeUInt32LE(cdOffset, 16);
      const polyglotWithTrailingByte = Buffer.concat([
        spoofedLfhPrefix,
        evilEntry,
        cdBuf,
        eocd,
        Buffer.from([0x00]),
      ]);

      const polyglotForm = new FormData();
      polyglotForm.append(
        'file',
        new Blob([new Uint8Array(polyglotWithTrailingByte)], { type: docxMime }),
        'polyglot.docx',
      );
      const polyglotRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/assets`, {
        method: 'POST',
        body: polyglotForm,
      });
      expect(polyglotRes.status).toBe(415);
      expect(polyglotRes.data.error.code).toBe('UNSUPPORTED_MEDIA_TYPE');

      // 3. Genuine minimal .docx with valid EOCD + CD -> 201
      const validDocx = buildZipArchive([
        { name: '[Content_Types].xml', content: '<Types/>' },
        { name: 'word/document.xml', content: '<w:document/>' },
      ]);
      const validForm = new FormData();
      validForm.append(
        'file',
        new Blob([new Uint8Array(validDocx)], { type: docxMime }),
        'valid-minimal.docx',
      );
      const validRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/assets`, {
        method: 'POST',
        body: validForm,
      });
      expect(validRes.status).toBe(201);
    });

    it('Round 3 Finding R3-B1: rejects empty char-class desync, nested overlapping alternations, char-class range drops, and bounded/unrolled variable-quantifier chains with 422 while preserving safe patterns', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      const round3UnsafePatterns = [
        '^[]|(a+)+]$',
        '^[^](a+)+]$',
        '^[]|(?=(a+))\\1+b]$',
        '^((a|a))+b$',
        '^(?:x(?:a|a))+b$',
        '^((?:a|aa))+b$',
        '^((a|))+b$',
        '^([a-\\d]|0)+b$',
        '^' + 'a{0,20}'.repeat(10) + 'b$',
        '^' + 'a?'.repeat(20) + 'a'.repeat(20) + '$',
        '^\\p{(a+)+}$',
        '^\\u{(a+)+}$',
      ];

      for (let i = 0; i < round3UnsafePatterns.length; i += 1) {
        const pattern = round3UnsafePatterns[i]!;
        const res = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
          method: 'POST',
          json: {
            name: `Bad Regex R3 ${i}`,
            apiId: `bad_regex_r3_${i}`,
            fields: [
              {
                id: 'code',
                name: 'Code',
                type: 'short_text',
                validations: { pattern },
              },
            ],
          },
        });
        expect(res.status, `Expected 422 for Round 3 ReDoS bypass pattern: ${pattern}`).toBe(422);
      }

      // Safe charity, email, URL, and UUID patterns remain accepted (201)
      const safeRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
        method: 'POST',
        json: {
          name: 'Charity Directory R3',
          apiId: 'charity_directory_r3',
          fields: [
            {
              id: 'charityRef',
              name: 'Charity Ref',
              type: 'short_text',
              validations: { pattern: '^(?:SC|NI)\\d{6}$' },
            },
            {
              id: 'contactEmail',
              name: 'Contact Email',
              type: 'short_text',
              validations: { pattern: '^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$' },
            },
            {
              id: 'website',
              name: 'Website',
              type: 'short_text',
              validations: { pattern: '^https?://' },
            },
            {
              id: 'externalUuid',
              name: 'External UUID',
              type: 'short_text',
              validations: {
                pattern: '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$',
              },
            },
          ],
        },
      });
      expect(safeRes.status).toBe(201);
    });

    it('Round 4 Finding R4-B1: rejects Unicode whitespace \\s ReDoS bypasses and unanchored overlapping variable-quantifier chains with 422 while preserving safe charity and unambiguous unanchored patterns', async () => {
      const { spaceSlug, adminClient } = await setupAdminSpace(ctx);

      const round4UnsafePatterns = [
        '^(\\s|\\xa0)+b$',
        '^(\\s|\\u00a0)+b$',
        '^(\\s|\\u2028)+b$',
        '^(\\s|\\u3000)+b$',
        '^(\\s|\\ufeff)+b$',
        '^(\\s|[a-\\u0100])+b$',
        '^\\s+\\xa0+\\s+\\xa0+\\s+\\xa0+\\s+\\xa0+b$',
        '\\w+a\\w+!',
        'a+aa+b',
        '[^b]+a[^b]+b',
        '\\d+1\\d+x',
        '(?:\\w+a\\w+)!',
        '^x|\\w+a\\w+!',
      ];

      for (let i = 0; i < round4UnsafePatterns.length; i += 1) {
        const pattern = round4UnsafePatterns[i]!;
        const res = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
          method: 'POST',
          json: {
            name: `Bad Regex R4 ${i}`,
            apiId: `bad_regex_r4_${i}`,
            fields: [
              {
                id: 'code',
                name: 'Code',
                type: 'short_text',
                validations: { pattern },
              },
            ],
          },
        });
        expect(res.status, `Expected 422 for Round 4 ReDoS bypass pattern: ${pattern}`).toBe(422);
      }

      // Safe anchored charity/email/postcode/URL/UUID patterns AND unambiguous unanchored patterns remain accepted (201)
      const safeRes = await adminClient.json(`/api/admin/spaces/${spaceSlug}/content-types`, {
        method: 'POST',
        json: {
          name: 'Charity Directory R4',
          apiId: 'charity_directory_r4',
          fields: [
            {
              id: 'charityRef',
              name: 'Charity Ref',
              type: 'short_text',
              validations: { pattern: '^(?:SC|NI)\\d{6}$' },
            },
            {
              id: 'postcode',
              name: 'UK Postcode',
              type: 'short_text',
              validations: { pattern: '^[A-Z]{1,2}\\d[A-Z\\d]?\\s?\\d[A-Z]{2}$' },
            },
            {
              id: 'contactEmail',
              name: 'Contact Email',
              type: 'short_text',
              validations: { pattern: '^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\\.[a-zA-Z]{2,}$' },
            },
            {
              id: 'urlPrefix',
              name: 'URL Prefix',
              type: 'short_text',
              validations: { pattern: 'https?://' },
            },
            {
              id: 'tagChoice',
              name: 'Tag Choice',
              type: 'short_text',
              validations: { pattern: 'foo|bar' },
            },
            {
              id: 'codePair',
              name: 'Code Pair',
              type: 'short_text',
              validations: { pattern: '[a-z]+-[0-9]+' },
            },
          ],
        },
      });
      expect(safeRes.status).toBe(201);
    });
  });
});
