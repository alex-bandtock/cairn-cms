import crypto from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { eq } from 'drizzle-orm';
import { auditLogs, webhookDeliveries } from '../src/db/schema.js';
import {
  SsrfBlockedError,
  isBlockedIp,
  validateWebhookUrlStatic,
} from '../src/webhooks/ssrf.js';
import { signWebhookPayload } from '../src/webhooks/dispatcher.js';
import {
  createTestContext,
  resetDatabase,
  type TestContext,
} from './helpers/test-context.js';
import { createSpaceMemberClient, setupAdminSpace } from './helpers/m2-setup.js';

describe('BE-20: HMAC-SHA256 Webhooks & Strict SSRF Guard', () => {
  describe('Pure SSRF IPv4/IPv6/hostname/scheme validation matrix', () => {
    it('blocks all private/loopback/metadata/CGNAT/reserved IPv4 & IPv6 addresses and bypass notations', () => {
      const blockedIps = [
        '0.0.0.0',
        '0.1.2.3',
        '10.0.0.1',
        '10.255.255.254',
        '100.64.0.1',
        '100.127.255.254',
        '127.0.0.1',
        '127.255.255.254',
        '169.254.169.254',
        '172.16.0.1',
        '172.31.255.254',
        '192.0.0.1',
        '192.168.0.1',
        '198.18.0.1',
        '198.19.255.254',
        '224.0.0.1',
        '240.0.0.1',
        '255.255.255.255',
        '::',
        '::1',
        '::127.0.0.1',
        '::ffff:127.0.0.1',
        '::ffff:7f00:1',
        '::ffff:a9fe:a9fe',
        '::ffff:0:127.0.0.1',
        '64:ff9b::169.254.169.254',
        '64:ff9b::a9fe:a9fe',
        '64:ff9b:1::1',
        '100::1',
        '2001::1',
        '2002:7f00:1::1',
        'fc00::1',
        'fd12:3456::1',
        'fe80::1',
        'fe80::1%eth0',
        'fec0::1',
        'ff02::1',
      ];
      for (const ip of blockedIps) {
        expect(isBlockedIp(ip).blocked, `Expected ${ip} to be blocked`).toBe(true);
      }

      // Public IPs pass
      const allowedIps = ['93.184.216.34', '1.1.1.1', '8.8.8.8', '2606:2800:220:1:248:1893:25c8:1946'];
      for (const ip of allowedIps) {
        expect(isBlockedIp(ip).blocked, `Expected ${ip} to be allowed`).toBe(false);
      }

      // Static URL validation blocks bypass notations, hostnames, schemes, credentials, and prod http://
      const blockedUrls = [
        'http://127.0.0.1/hook',
        'http://127.1/hook',
        'http://2130706433/hook',
        'http://0x7f000001/hook',
        'http://0177.0.0.1/hook',
        'http://[::1]/hook',
        'http://[::ffff:127.0.0.1]/hook',
        'http://[::ffff:169.254.169.254]/latest/meta-data/',
        'http://169.254.169.254/computeMetadata/v1/',
        'http://localhost/hook',
        'http://localhost./hook',
        'http://sub.localhost/hook',
        'http://metadata.google.internal/computeMetadata/v1/',
        'http://metadata.google.internal./computeMetadata/v1/',
        'http://printer.local/hook',
        'http://user:pass@example.com/hook',
        'file:///etc/passwd',
        'gopher://127.0.0.1:6379/',
        'ftp://example.com/file',
      ];
      for (const url of blockedUrls) {
        expect(
          () => validateWebhookUrlStatic(url, { allowPrivateUrls: false, nodeEnv: 'test' }),
          `Expected ${url} to throw SsrfBlockedError`,
        ).toThrow(SsrfBlockedError);
      }

      // Production requires https:// when allowPrivateUrls=false
      expect(() =>
        validateWebhookUrlStatic('http://example.com/hook', {
          allowPrivateUrls: false,
          nodeEnv: 'production',
        }),
      ).toThrow(SsrfBlockedError);

      expect(() =>
        validateWebhookUrlStatic('https://example.com/hook', {
          allowPrivateUrls: false,
          nodeEnv: 'production',
        }),
      ).not.toThrow();
    });
  });

  describe('Admin CRUD, RBAC, Reveal-Once, DNS-Rebinding SSRF & Live Signed Delivery', () => {
    let strictCtx: TestContext;
    let dnsReturnRecords: Array<{ address: string; family: 4 | 6 }> = [
      { address: '127.0.0.1', family: 4 },
    ];

    beforeAll(async () => {
      strictCtx = await createTestContext({
        envOverrides: { WEBHOOK_ALLOW_PRIVATE_URLS: 'false' },
        webhookDnsLookup: async () => dnsReturnRecords,
        webhookTimeoutMs: 500,
      });
    });

    afterAll(async () => {
      await strictCtx.dispose();
    });

    beforeEach(async () => {
      await resetDatabase(strictCtx.pool);
      dnsReturnRecords = [{ address: '127.0.0.1', family: 4 }];
    });

    it('enforces RBAC, reveal-once signingSecret, CRUD SSRF blocking, and connect-time DNS-rebinding & dual-record SSRF blocking', async () => {
      const { spaceSlug, spaceId, adminClient } = await setupAdminSpace(strictCtx);
      const { client: editorClient } = await createSpaceMemberClient(
        strictCtx,
        spaceId,
        'editor',
        'editor@charity.org.uk',
      );
      const { client: reviewerClient } = await createSpaceMemberClient(
        strictCtx,
        spaceId,
        'reviewer',
        'reviewer@charity.org.uk',
      );

      // Editor & Reviewer denied (403)
      expect(
        (await editorClient.json(`/api/admin/spaces/${spaceSlug}/webhooks`)).status,
      ).toBe(403);
      expect(
        (await reviewerClient.json(`/api/admin/spaces/${spaceSlug}/webhooks`)).status,
      ).toBe(403);

      // CRUD-time SSRF block -> 400 SSRF_BLOCKED
      const blockedCreate = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/webhooks`,
        {
          method: 'POST',
          json: {
            name: 'Metadata Attack',
            url: 'http://169.254.169.254/computeMetadata/v1/',
            events: ['entry.published'],
          },
        },
      );
      expect(blockedCreate.status).toBe(400);
      expect(blockedCreate.data.error.code).toBe('SSRF_BLOCKED');

      // Valid external hostname passes CRUD static check
      const created = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/webhooks`,
        {
          method: 'POST',
          json: {
            name: 'Rebinding Target',
            url: 'https://hooks.charity-example.org/cairn',
            events: ['entry.published'],
          },
        },
      );
      expect(created.status).toBe(201);
      const webhookId: string = created.data.webhook.id;
      const signingSecret: string = created.data.signingSecret;
      expect(signingSecret.startsWith('whsec_')).toBe(true);
      expect(created.data.webhook.signingSecret).toBeUndefined();

      // Reveal-once: GET list, GET single, PATCH, and audit_logs NEVER contain signingSecret
      const listRes = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/webhooks`,
      );
      expect(listRes.data.items[0].signingSecret).toBeUndefined();
      const singleRes = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/webhooks/${webhookId}`,
      );
      expect(singleRes.data.webhook.signingSecret).toBeUndefined();

      const audits = await strictCtx.db
        .select()
        .from(auditLogs)
        .where(eq(auditLogs.targetId, webhookId));
      expect(JSON.stringify(audits)).not.toContain(signingSecret);

      // PATCH with SSRF URL blocked
      const blockedPatch = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/webhooks/${webhookId}`,
        { method: 'PATCH', json: { url: 'http://localhost:8080/internal' } },
      );
      expect(blockedPatch.status).toBe(400);
      expect(blockedPatch.data.error.code).toBe('SSRF_BLOCKED');

      // Connect-time DNS rebinding (returns 127.0.0.1) -> persisted as status: 'blocked_ssrf'
      dnsReturnRecords = [{ address: '127.0.0.1', family: 4 }];
      const testRebind = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/webhooks/${webhookId}/test`,
        { method: 'POST' },
      );
      expect(testRebind.status).toBe(200);
      expect(testRebind.data.delivery.status).toBe('blocked_ssrf');
      expect(testRebind.data.delivery.responseStatus).toBeNull();

      // Dual-record DNS bypass attempt ([public IP, private IP]) -> entire request blocked!
      dnsReturnRecords = [
        { address: '93.184.216.34', family: 4 },
        { address: '10.0.0.5', family: 4 },
      ];
      const testDual = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/webhooks/${webhookId}/test`,
        { method: 'POST' },
      );
      expect(testDual.status).toBe(200);
      expect(testDual.data.delivery.status).toBe('blocked_ssrf');

      // Deliveries list shows both blocked_ssrf records
      const deliveries = await adminClient.json(
        `/api/admin/spaces/${spaceSlug}/webhooks/${webhookId}/deliveries`,
      );
      expect(deliveries.status).toBe(200);
      expect(deliveries.data.total).toBe(2);
      expect(
        deliveries.data.items.every(
          (d: { status: string }) => d.status === 'blocked_ssrf',
        ),
      ).toBe(true);
    });

    it('delivers HMAC-SHA256 signed webhooks to local receiver, blocks 302 redirects, truncates huge bodies, handles timeouts, and auto-fires on entry.published', async () => {
      const received: Array<{
        path: string;
        headers: http.IncomingHttpHeaders;
        body: string;
      }> = [];
      let redirectTargetHits = 0;

      const server = http.createServer((req, res) => {
        const chunks: Buffer[] = [];
        req.on('data', (c: Buffer) => chunks.push(c));
        req.on('end', () => {
          const body = Buffer.concat(chunks).toString('utf8');
          const urlPath = req.url ?? '/';
          received.push({ path: urlPath, headers: req.headers, body });

          if (urlPath === '/ok') {
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ received: true }));
            return;
          }
          if (urlPath === '/redirect') {
            res.writeHead(302, { Location: `http://127.0.0.1:${port}/redirect-target` });
            res.end();
            return;
          }
          if (urlPath === '/redirect-target') {
            redirectTargetHits += 1;
            res.writeHead(200);
            res.end('should never be reached');
            return;
          }
          if (urlPath === '/huge') {
            res.writeHead(200, { 'Content-Type': 'text/plain' });
            res.end('A'.repeat(32_768));
            return;
          }
          if (urlPath === '/nul-binary') {
            res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
            res.end(Buffer.from('ok\x00binary'));
            return;
          }
          if (urlPath === '/slow') {
            // Never respond before 300ms timeout
            return;
          }
          res.writeHead(500);
          res.end('boom');
        });
      });

      await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
      const port = (server.address() as AddressInfo).port;

      const localCtx = await createTestContext({
        envOverrides: { WEBHOOK_ALLOW_PRIVATE_URLS: 'true' },
        webhookTimeoutMs: 250,
      });

      try {
        await resetDatabase(localCtx.pool);
        const { spaceSlug, adminClient } = await setupAdminSpace(localCtx);

        // 1. Live signed test delivery
        const okHook = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks`,
          {
            method: 'POST',
            json: {
              name: 'Local Receiver',
              url: `http://127.0.0.1:${port}/ok`,
              events: ['entry.published'],
            },
          },
        );
        expect(okHook.status).toBe(201);
        const secret: string = okHook.data.signingSecret;
        const okHookId: string = okHook.data.webhook.id;

        const testRes = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${okHookId}/test`,
          { method: 'POST' },
        );
        expect(testRes.status).toBe(200);
        expect(testRes.data.delivery.status).toBe('success');
        expect(testRes.data.delivery.responseStatus).toBe(200);

        const lastReq = received.find((r) => r.path === '/ok')!;
        expect(lastReq).toBeDefined();
        expect(lastReq.headers['x-cairn-event']).toBe('webhook.test');
        expect(lastReq.headers['x-cairn-delivery']).toBe(testRes.data.delivery.id);
        const ts = String(lastReq.headers['x-cairn-timestamp']);
        const sig = String(lastReq.headers['x-cairn-signature-256']);
        const expectedSig = signWebhookPayload(secret, ts, lastReq.body);
        expect(
          crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig)),
        ).toBe(true);

        // 2. Redirect rejection -> 0 hits to /redirect-target, status: 'failed', responseStatus: 302
        const redirHook = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks`,
          {
            method: 'POST',
            json: {
              name: 'Redirector',
              url: `http://127.0.0.1:${port}/redirect`,
              events: ['entry.published'],
              isActive: false,
            },
          },
        );
        const redirTest = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${redirHook.data.webhook.id}/test`,
          { method: 'POST' },
        );
        expect(redirTest.data.delivery.status).toBe('failed');
        expect(redirTest.data.delivery.responseStatus).toBe(302);
        expect(redirectTargetHits).toBe(0);

        // 3. Oversized 32 KiB response body truncated safely
        const hugeHook = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks`,
          {
            method: 'POST',
            json: {
              name: 'Huge Body',
              url: `http://127.0.0.1:${port}/huge`,
              events: ['entry.published'],
              isActive: false,
            },
          },
        );
        const hugeTest = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${hugeHook.data.webhook.id}/test`,
          { method: 'POST' },
        );
        expect(hugeTest.data.delivery.status).toBe('success');
        expect(hugeTest.data.delivery.responseBody).toContain('... [truncated]');
        expect(hugeTest.data.delivery.responseBody.length).toBeLessThan(4200);

        // 4. Slow server triggers timeout -> status: 'failed'
        const slowHook = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks`,
          {
            method: 'POST',
            json: {
              name: 'Slow Target',
              url: `http://127.0.0.1:${port}/slow`,
              events: ['entry.published'],
              isActive: false,
            },
          },
        );
        const slowTest = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${slowHook.data.webhook.id}/test`,
          { method: 'POST' },
        );
        expect(slowTest.data.delivery.status).toBe('failed');
        expect(slowTest.data.delivery.errorMessage).toContain('timed out');

        // 4b. Remote response containing NUL bytes (\x00) is stripped & persisted cleanly (no PG 22021 500)
        const nulHook = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks`,
          {
            method: 'POST',
            json: {
              name: 'Binary NUL Response',
              url: `http://127.0.0.1:${port}/nul-binary`,
              events: ['entry.published'],
              isActive: false,
            },
          },
        );
        expect(nulHook.status).toBe(201);
        const nulTest = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${nulHook.data.webhook.id}/test`,
          { method: 'POST' },
        );
        expect(nulTest.status).toBe(200);
        expect(nulTest.data.delivery.status).toBe('success');
        expect(nulTest.data.delivery.responseStatus).toBe(200);
        expect(nulTest.data.delivery.responseBody).toBe('okbinary');

        // 5. Automatic dispatch on entry.published (and inactive hooks skipped)
        await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/blueprints/event/install`,
          { method: 'POST' },
        );
        const ev = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/entries`,
          {
            method: 'POST',
            json: {
              contentType: 'event',
              fields: {
                title: { 'en-GB': 'Webhook Trigger Event' },
                startDate: '2026-12-30T18:00:00Z',
              },
            },
          },
        );
        await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/entries/${ev.data.entry.id}/publish`,
          { method: 'POST' },
        );
        await localCtx.webhookService.waitForPending();

        const pubDeliveries = await localCtx.db
          .select()
          .from(webhookDeliveries)
          .where(eq(webhookDeliveries.webhookId, okHookId));
        expect(
          pubDeliveries.some(
            (d) => d.event === 'entry.published' && d.status === 'success' && !d.isTest,
          ),
        ).toBe(true);

        // 6. Caller-supplied signing secret + active alias, reveal-once non-exposure on GET, and delivery success boolean
        const customSecret = 'whsec_caller_supplied_secret_0123456789abcdef';
        const customHook = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks`,
          {
            method: 'POST',
            json: {
              name: 'Custom Secret Receiver',
              url: `http://127.0.0.1:${port}/ok`,
              events: ['entry.published'],
              secret: customSecret,
              active: true,
            },
          },
        );
        expect(customHook.status).toBe(201);
        expect(customHook.data.signingSecret).toBe(customSecret);
        expect(customHook.data.webhook.isActive).toBe(true);
        expect(customHook.data.webhook.signingSecret).toBeUndefined();

        const customHookId: string = customHook.data.webhook.id;
        const getCustomHook = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${customHookId}`,
        );
        expect(getCustomHook.status).toBe(200);
        expect(getCustomHook.data.webhook.signingSecret).toBeUndefined();
        expect(JSON.stringify(getCustomHook.data)).not.toContain(customSecret);

        const beforeCount = received.length;
        const customTest = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${customHookId}/test`,
          { method: 'POST' },
        );
        expect(customTest.status).toBe(200);
        expect(customTest.data.delivery.status).toBe('success');
        expect(customTest.data.delivery.success).toBe(true);

        const customReq = received.slice(beforeCount).find((r) => r.path === '/ok')!;
        expect(customReq).toBeDefined();
        const customTs = String(customReq.headers['x-cairn-timestamp']);
        const customSig = String(customReq.headers['x-cairn-signature-256']);
        const expectedCustomSig = signWebhookPayload(customSecret, customTs, customReq.body);
        expect(
          crypto.timingSafeEqual(Buffer.from(customSig), Buffer.from(expectedCustomSig)),
        ).toBe(true);

        const deliveriesList = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${customHookId}/deliveries`,
        );
        expect(deliveriesList.status).toBe(200);
        expect(deliveriesList.data.items[0].success).toBe(true);

        const failedDeliveries = await adminClient.json(
          `/api/admin/spaces/${spaceSlug}/webhooks/${redirHook.data.webhook.id}/deliveries`,
        );
        expect(failedDeliveries.status).toBe(200);
        expect(failedDeliveries.data.items[0].success).toBe(false);
      } finally {
        await localCtx.dispose();
        await new Promise<void>((resolve) => server.close(() => resolve()));
      }
    });
  });
});
