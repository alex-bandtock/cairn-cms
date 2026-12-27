import crypto from 'node:crypto';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import { and, eq } from 'drizzle-orm';
import type { WebhookEvent } from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import { webhookDeliveries, webhooks, type SpaceRow } from '../db/schema.js';
import type { Env } from '../config/env.js';
import {
  SsrfBlockedError,
  createSafeLookup,
  stripIpBrackets,
  validateWebhookUrlStatic,
  type DnsLookupFn,
} from './ssrf.js';

export type WebhookRow = typeof webhooks.$inferSelect;
export type WebhookDeliveryRow = typeof webhookDeliveries.$inferSelect;

export interface WebhookDTO {
  id: string;
  spaceId: string;
  name: string;
  url: string;
  events: WebhookEvent[];
  isActive: boolean;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface WebhookDeliveryDTO {
  id: string;
  spaceId: string;
  webhookId: string;
  event: string;
  payload: Record<string, unknown>;
  responseStatus: number | null;
  responseBody: string | null;
  durationMs: number | null;
  status: 'success' | 'failed' | 'blocked_ssrf';
  success: boolean;
  errorMessage: string | null;
  isTest: boolean;
  createdAt: string;
}

export function toWebhookDto(row: WebhookRow): WebhookDTO {
  return {
    id: row.id,
    spaceId: row.spaceId,
    name: row.name,
    url: row.url,
    events: (row.events ?? []) as WebhookEvent[],
    isActive: row.isActive,
    createdBy: row.createdBy,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toWebhookDeliveryDto(
  row: WebhookDeliveryRow,
): WebhookDeliveryDTO {
  return {
    id: row.id,
    spaceId: row.spaceId,
    webhookId: row.webhookId,
    event: row.event,
    payload: row.payload ?? {},
    responseStatus: row.responseStatus,
    responseBody: row.responseBody,
    durationMs: row.durationMs,
    status: row.status as 'success' | 'failed' | 'blocked_ssrf',
    success: row.status === 'success',
    errorMessage: row.errorMessage,
    isTest: row.isTest,
    createdAt: row.createdAt.toISOString(),
  };
}

export function generateWebhookSigningSecret(): string {
  return `whsec_${crypto.randomBytes(32).toString('hex')}`;
}

export function signWebhookPayload(
  signingSecret: string,
  timestampSeconds: number | string,
  rawBody: string,
): string {
  const mac = crypto
    .createHmac('sha256', signingSecret)
    .update(`${timestampSeconds}.${rawBody}`, 'utf8')
    .digest('hex');
  return `sha256=${mac}`;
}

const DEFAULT_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BODY_BYTES = 4096;

function stripNulBytes(val: string | null): string | null {
  if (val === null) return null;
  return val.includes('\u0000') ? val.replace(/\u0000/g, '') : val;
}

interface HttpDeliveryResult {
  status: 'success' | 'failed' | 'blocked_ssrf';
  responseStatus: number | null;
  responseBody: string | null;
  errorMessage: string | null;
  durationMs: number;
}

function sendSignedWebhookRequest(params: {
  url: URL;
  rawBody: string;
  headers: Record<string, string>;
  allowPrivateUrls: boolean;
  dnsLookup?: DnsLookupFn;
  timeoutMs: number;
}): Promise<HttpDeliveryResult> {
  const { url, rawBody, headers, allowPrivateUrls, dnsLookup, timeoutMs } =
    params;
  const startedAt = Date.now();
  const isHttps = url.protocol === 'https:';
  const strippedHost = stripIpBrackets(url.hostname);
  const safeLookup = createSafeLookup({ allowPrivateUrls, dnsLookup });

  return new Promise<HttpDeliveryResult>((resolve) => {
    let settled = false;
    const finish = (res: Omit<HttpDeliveryResult, 'durationMs'>) => {
      if (settled) return;
      settled = true;
      clearTimeout(hardTimer);
      resolve({
        ...res,
        durationMs: Math.max(0, Date.now() - startedAt),
      });
    };

    const transport = isHttps ? https : http;
    const reqOptions: https.RequestOptions = {
      protocol: url.protocol,
      hostname: strippedHost,
      port: url.port ? Number(url.port) : isHttps ? 443 : 80,
      path: `${url.pathname}${url.search}`,
      method: 'POST',
      headers,
      agent: false,
      lookup: safeLookup as unknown as http.RequestOptions['lookup'],
      ...(isHttps && net.isIP(strippedHost) === 0
        ? { servername: strippedHost }
        : {}),
    };

    const req = transport.request(reqOptions, (res) => {
      const statusCode = res.statusCode ?? 0;

      // Never follow HTTP redirects (prevents redirect-to-localhost/metadata SSRF)
      if (statusCode >= 300 && statusCode < 400) {
        res.destroy();
        finish({
          status: 'failed',
          responseStatus: statusCode,
          responseBody: null,
          errorMessage: `Webhook redirects are blocked and not followed (HTTP ${statusCode})`,
        });
        return;
      }

      const chunks: Buffer[] = [];
      let totalBytes = 0;
      let truncated = false;

      res.on('data', (chunk: Buffer | string) => {
        if (settled) return;
        const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
        if (totalBytes + buf.byteLength > MAX_RESPONSE_BODY_BYTES) {
          const remaining = MAX_RESPONSE_BODY_BYTES - totalBytes;
          if (remaining > 0) {
            chunks.push(buf.subarray(0, remaining));
            totalBytes += remaining;
          }
          truncated = true;
          res.destroy();
          const bodyText =
            Buffer.concat(chunks).toString('utf8') + '\n... [truncated]';
          if (statusCode >= 200 && statusCode < 300) {
            finish({
              status: 'success',
              responseStatus: statusCode,
              responseBody: bodyText,
              errorMessage: null,
            });
          } else {
            finish({
              status: 'failed',
              responseStatus: statusCode,
              responseBody: bodyText,
              errorMessage: `Target responded with HTTP ${statusCode}`,
            });
          }
          return;
        }
        chunks.push(buf);
        totalBytes += buf.byteLength;
      });

      res.on('end', () => {
        if (settled) return;
        const bodyText =
          Buffer.concat(chunks).toString('utf8') +
          (truncated ? '\n... [truncated]' : '');
        if (statusCode >= 200 && statusCode < 300) {
          finish({
            status: 'success',
            responseStatus: statusCode,
            responseBody: bodyText || null,
            errorMessage: null,
          });
        } else {
          finish({
            status: 'failed',
            responseStatus: statusCode,
            responseBody: bodyText || null,
            errorMessage: `Target responded with HTTP ${statusCode}`,
          });
        }
      });

      res.on('error', (err) => {
        if (settled) return;
        finish({
          status: 'failed',
          responseStatus: statusCode || null,
          responseBody: null,
          errorMessage: err.message || 'Response stream error',
        });
      });
    });

    const hardTimer = setTimeout(() => {
      req.destroy(new Error(`Webhook delivery timed out after ${timeoutMs}ms`));
    }, timeoutMs);
    hardTimer.unref?.();

    req.on('error', (err) => {
      if (err instanceof SsrfBlockedError) {
        finish({
          status: 'blocked_ssrf',
          responseStatus: null,
          responseBody: null,
          errorMessage: err.message,
        });
        return;
      }
      finish({
        status: 'failed',
        responseStatus: null,
        responseBody: null,
        errorMessage: err.message || 'Webhook delivery network error',
      });
    });

    req.end(rawBody, 'utf8');
  });
}

export interface WebhookService {
  deliverTest(
    space: Pick<SpaceRow, 'id' | 'slug'>,
    webhook: WebhookRow,
  ): Promise<WebhookDeliveryDTO>;
  dispatchEvent(
    space: Pick<SpaceRow, 'id' | 'slug'>,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ): void;
  dispatchEventBySpaceId(
    spaceId: string,
    event: WebhookEvent,
    data: Record<string, unknown>,
  ): Promise<void>;
  waitForPending(): Promise<void>;
}

export function createWebhookService(deps: {
  db: CairnDb;
  env: Env;
  dnsLookup?: DnsLookupFn;
  timeoutMs?: number;
}): WebhookService {
  const { db, env, dnsLookup } = deps;
  const timeoutMs = deps.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const pending = new Set<Promise<void>>();

  async function executeSingleDelivery(params: {
    space: Pick<SpaceRow, 'id' | 'slug'>;
    webhook: WebhookRow;
    event: string;
    data: Record<string, unknown>;
    isTest: boolean;
  }): Promise<WebhookDeliveryDTO> {
    const { space, webhook, event, data, isTest } = params;
    const deliveryId = crypto.randomUUID();
    const now = new Date();
    const timestampSeconds = Math.floor(now.getTime() / 1000);

    const payload: Record<string, unknown> = {
      id: deliveryId,
      event,
      timestamp: now.toISOString(),
      space: {
        id: space.id,
        slug: space.slug,
      },
      data,
    };

    const rawBody = JSON.stringify(payload);
    let deliveryResult: HttpDeliveryResult;

    try {
      const parsedUrl = validateWebhookUrlStatic(webhook.url, {
        allowPrivateUrls: env.WEBHOOK_ALLOW_PRIVATE_URLS,
        nodeEnv: env.NODE_ENV,
      });

      const signature = signWebhookPayload(
        webhook.signingSecret,
        timestampSeconds,
        rawBody,
      );

      deliveryResult = await sendSignedWebhookRequest({
        url: parsedUrl,
        rawBody,
        headers: {
          'Content-Type': 'application/json; charset=utf-8',
          'Content-Length': String(Buffer.byteLength(rawBody, 'utf8')),
          'User-Agent': 'Cairn-CMS-Webhooks/0.1',
          'X-Cairn-Event': event,
          'X-Cairn-Delivery': deliveryId,
          'X-Cairn-Timestamp': String(timestampSeconds),
          'X-Cairn-Signature-256': signature,
        },
        allowPrivateUrls: env.WEBHOOK_ALLOW_PRIVATE_URLS,
        dnsLookup,
        timeoutMs,
      });
    } catch (err) {
      if (err instanceof SsrfBlockedError) {
        deliveryResult = {
          status: 'blocked_ssrf',
          responseStatus: null,
          responseBody: null,
          errorMessage: err.message,
          durationMs: 0,
        };
      } else {
        deliveryResult = {
          status: 'failed',
          responseStatus: null,
          responseBody: null,
          errorMessage:
            err instanceof Error ? err.message : 'Invalid webhook target',
          durationMs: 0,
        };
      }
    }

    const inserted = await db
      .insert(webhookDeliveries)
      .values({
        id: deliveryId,
        spaceId: space.id,
        webhookId: webhook.id,
        event,
        payload,
        responseStatus: deliveryResult.responseStatus,
        responseBody: stripNulBytes(deliveryResult.responseBody),
        durationMs: deliveryResult.durationMs,
        status: deliveryResult.status,
        errorMessage: stripNulBytes(deliveryResult.errorMessage),
        isTest,
      })
      .returning();

    return toWebhookDeliveryDto(inserted[0]!);
  }

  function track(promise: Promise<void>): void {
    pending.add(promise);
    void promise.finally(() => {
      pending.delete(promise);
    });
  }

  return {
    async deliverTest(space, webhook) {
      return executeSingleDelivery({
        space,
        webhook,
        event: 'webhook.test',
        data: {
          message: 'Cairn CMS webhook test delivery',
          webhookId: webhook.id,
          webhookName: webhook.name,
        },
        isTest: true,
      });
    },

    dispatchEvent(space, event, data) {
      const task = (async () => {
        try {
          const activeHooks = await db
            .select()
            .from(webhooks)
            .where(
              and(eq(webhooks.spaceId, space.id), eq(webhooks.isActive, true)),
            );

          const matching = activeHooks.filter(
            (hook) => Array.isArray(hook.events) && hook.events.includes(event),
          );
          if (matching.length === 0) return;

          await Promise.allSettled(
            matching.map((webhook) =>
              executeSingleDelivery({
                space,
                webhook,
                event,
                data,
                isTest: false,
              }),
            ),
          );
        } catch (err) {
          console.error('[cairn:webhooks] Dispatch error:', err);
        }
      })();

      track(task);
    },

    async dispatchEventBySpaceId(spaceId, event, data) {
      const { spaces } = await import('../db/schema.js');
      const rows = await db
        .select({ id: spaces.id, slug: spaces.slug })
        .from(spaces)
        .where(eq(spaces.id, spaceId))
        .limit(1);
      const space = rows[0];
      if (!space) return;
      this.dispatchEvent(space, event, data);
    },

    async waitForPending() {
      while (pending.size > 0) {
        await Promise.allSettled(Array.from(pending));
      }
    },
  };
}
