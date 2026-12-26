import crypto from 'node:crypto';
import { Hono } from 'hono';
import type { CairnDb } from '../db/index.js';
import type { Env } from '../config/env.js';
import { unauthorized } from '../errors.js';
import { processScheduledEntries } from '../scheduler/processor.js';
import type { WebhookService } from '../webhooks/dispatcher.js';

/**
 * Constant-time secret verification using SHA-256 digests so mismatched lengths
 * and multi-byte UTF-8 inputs never throw RangeError or leak secret length.
 */
export function verifyCronSecret(provided: string, expected: string): boolean {
  if (!provided || !expected) return false;
  const a = crypto.createHash('sha256').update(provided, 'utf8').digest();
  const b = crypto.createHash('sha256').update(expected, 'utf8').digest();
  return crypto.timingSafeEqual(a, b);
}

function extractCronToken(
  authHeader: string | undefined,
  cronHeader: string | undefined,
): string | null {
  if (authHeader !== undefined) {
    const match = /^Bearer\s+(\S+)$/i.exec(authHeader.trim());
    return match ? match[1]! : null;
  }
  if (cronHeader !== undefined) {
    const trimmed = cronHeader.trim();
    return trimmed.length > 0 ? trimmed : null;
  }
  return null;
}

export function createInternalRoutes(deps: {
  db: CairnDb;
  env: Env;
  webhookService?: WebhookService;
}) {
  const { db, env, webhookService } = deps;
  const app = new Hono();

  // POST /api/internal/cron/publish-scheduled
  app.post('/cron/publish-scheduled', async (c) => {
    const token = extractCronToken(
      c.req.header('authorization'),
      c.req.header('x-cairn-cron-secret'),
    );

    if (!token || !verifyCronSecret(token, env.CRON_SECRET)) {
      throw unauthorized(
        'Invalid or missing cron authorization secret',
        'UNAUTHENTICATED',
      );
    }

    const result = await processScheduledEntries({
      db,
      dispatchWebhook: webhookService
        ? (space, event, data) => {
            webhookService.dispatchEvent(space, event, data);
          }
        : undefined,
    });

    return c.json(result, 200);
  });

  return app;
}
