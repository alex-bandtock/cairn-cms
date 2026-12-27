import { Hono } from 'hono';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { webhookEventSchema } from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import { auditLogs, webhookDeliveries, webhooks } from '../db/schema.js';
import type { Env } from '../config/env.js';
import type { AppEnv } from '../types.js';
import { UUID_REGEX, requireCapability } from '../auth/rbac.js';
import { AppError, parseJsonBody } from '../errors.js';
import {
  InvalidWebhookUrlError,
  SsrfBlockedError,
  validateWebhookUrlStatic,
} from './ssrf.js';
import {
  generateWebhookSigningSecret,
  toWebhookDeliveryDto,
  toWebhookDto,
  type WebhookService,
} from './dispatcher.js';

const noNul = (s: string) => !s.includes('\u0000');

const webhookSecretSchema = z
  .string()
  .min(16, 'Signing secret must be at least 16 characters')
  .max(256, 'Signing secret must be at most 256 characters')
  .refine(noNul, 'Must not contain NUL bytes');

const createWebhookSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(noNul, 'Must not contain NUL bytes'),
    url: z
      .string()
      .min(1)
      .max(2048)
      .refine(noNul, 'Must not contain NUL bytes'),
    events: z.array(webhookEventSchema).min(1).max(20),
    isActive: z.boolean().optional(),
    active: z.boolean().optional(),
    secret: webhookSecretSchema.optional(),
    signingSecret: webhookSecretSchema.optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.secret === undefined ||
      val.signingSecret === undefined ||
      val.secret === val.signingSecret,
    {
      message: 'Conflicting values provided for secret and signingSecret',
      path: ['signingSecret'],
    },
  );

const updateWebhookSchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine(noNul, 'Must not contain NUL bytes')
      .optional(),
    url: z
      .string()
      .min(1)
      .max(2048)
      .refine(noNul, 'Must not contain NUL bytes')
      .optional(),
    events: z.array(webhookEventSchema).min(1).max(20).optional(),
    isActive: z.boolean().optional(),
    active: z.boolean().optional(),
  })
  .strict();

function assertValidWebhookUrl(rawUrl: string, env: Env): void {
  try {
    validateWebhookUrlStatic(rawUrl, {
      allowPrivateUrls: env.WEBHOOK_ALLOW_PRIVATE_URLS,
      nodeEnv: env.NODE_ENV,
    });
  } catch (err) {
    if (err instanceof SsrfBlockedError) {
      throw new AppError(400, 'SSRF_BLOCKED', err.message);
    }
    if (err instanceof InvalidWebhookUrlError) {
      throw new AppError(422, 'VALIDATION_ERROR', err.message);
    }
    throw err;
  }
}

export function createWebhookAdminRoutes(deps: {
  db: CairnDb;
  env: Env;
  webhookService: WebhookService;
}) {
  const { db, env, webhookService } = deps;
  const app = new Hono<AppEnv>();

  app.use('*', requireCapability('webhooks.manage'));

  // GET /api/admin/spaces/:space/webhooks
  app.get('/', async (c) => {
    const space = c.get('space')!;
    const rows = await db
      .select()
      .from(webhooks)
      .where(eq(webhooks.spaceId, space.id))
      .orderBy(desc(webhooks.createdAt));

    return c.json({ items: rows.map(toWebhookDto) });
  });

  // POST /api/admin/spaces/:space/webhooks
  app.post('/', async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const body = await parseJsonBody(c, createWebhookSchema);

    assertValidWebhookUrl(body.url, env);

    const uniqueEvents = Array.from(new Set(body.events));
    const signingSecret =
      body.signingSecret ?? body.secret ?? generateWebhookSigningSecret();
    const isActive = body.isActive ?? body.active ?? true;

    const inserted = await db
      .insert(webhooks)
      .values({
        spaceId: space.id,
        name: body.name,
        url: body.url,
        signingSecret,
        events: uniqueEvents,
        isActive,
        createdBy: actor.id,
      })
      .returning();

    const row = inserted[0]!;

    await db.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId: actor.id,
      action: 'webhook.created',
      targetType: 'webhook',
      targetId: row.id,
      metadata: {
        name: row.name,
        url: row.url,
        events: uniqueEvents,
        isActive: row.isActive,
      },
    });

    return c.json(
      {
        webhook: toWebhookDto(row),
        signingSecret,
      },
      201,
    );
  });

  // GET /api/admin/spaces/:space/webhooks/:webhookId
  app.get('/:webhookId', async (c) => {
    const space = c.get('space')!;
    const webhookId = c.req.param('webhookId');
    if (!UUID_REGEX.test(webhookId)) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    const rows = await db
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.id, webhookId), eq(webhooks.spaceId, space.id)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    return c.json({ webhook: toWebhookDto(row) });
  });

  // PATCH /api/admin/spaces/:space/webhooks/:webhookId
  app.patch('/:webhookId', async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const webhookId = c.req.param('webhookId');
    if (!UUID_REGEX.test(webhookId)) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    const body = await parseJsonBody(c, updateWebhookSchema);
    if (body.url !== undefined) {
      assertValidWebhookUrl(body.url, env);
    }

    const patch: Partial<typeof webhooks.$inferInsert> = {
      updatedAt: new Date(),
    };
    if (body.name !== undefined) patch.name = body.name;
    if (body.url !== undefined) patch.url = body.url;
    if (body.events !== undefined) patch.events = Array.from(new Set(body.events));
    const nextIsActive = body.isActive ?? body.active;
    if (nextIsActive !== undefined) patch.isActive = nextIsActive;

    const updated = await db
      .update(webhooks)
      .set(patch)
      .where(and(eq(webhooks.id, webhookId), eq(webhooks.spaceId, space.id)))
      .returning();

    const row = updated[0];
    if (!row) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    await db.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId: actor.id,
      action: 'webhook.updated',
      targetType: 'webhook',
      targetId: row.id,
      metadata: {
        name: row.name,
        url: row.url,
        events: row.events,
        isActive: row.isActive,
      },
    });

    return c.json({ webhook: toWebhookDto(row) });
  });

  // DELETE /api/admin/spaces/:space/webhooks/:webhookId
  app.delete('/:webhookId', async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const webhookId = c.req.param('webhookId');
    if (!UUID_REGEX.test(webhookId)) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    const deleted = await db
      .delete(webhooks)
      .where(and(eq(webhooks.id, webhookId), eq(webhooks.spaceId, space.id)))
      .returning({ id: webhooks.id, name: webhooks.name });

    const row = deleted[0];
    if (!row) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    await db.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId: actor.id,
      action: 'webhook.deleted',
      targetType: 'webhook',
      targetId: row.id,
      metadata: { name: row.name },
    });

    return c.json({ ok: true, id: row.id });
  });

  // POST /api/admin/spaces/:space/webhooks/:webhookId/test
  app.post('/:webhookId/test', async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const webhookId = c.req.param('webhookId');
    if (!UUID_REGEX.test(webhookId)) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    const rows = await db
      .select()
      .from(webhooks)
      .where(and(eq(webhooks.id, webhookId), eq(webhooks.spaceId, space.id)))
      .limit(1);

    const row = rows[0];
    if (!row) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    const delivery = await webhookService.deliverTest(space, row);

    await db.insert(auditLogs).values({
      spaceId: space.id,
      actorUserId: actor.id,
      action: 'webhook.tested',
      targetType: 'webhook',
      targetId: row.id,
      metadata: {
        deliveryId: delivery.id,
        status: delivery.status,
        responseStatus: delivery.responseStatus,
      },
    });

    return c.json({ delivery });
  });

  // GET /api/admin/spaces/:space/webhooks/:webhookId/deliveries
  app.get('/:webhookId/deliveries', async (c) => {
    const space = c.get('space')!;
    const webhookId = c.req.param('webhookId');
    if (!UUID_REGEX.test(webhookId)) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    const exists = await db
      .select({ id: webhooks.id })
      .from(webhooks)
      .where(and(eq(webhooks.id, webhookId), eq(webhooks.spaceId, space.id)))
      .limit(1);

    if (!exists[0]) {
      throw new AppError(404, 'WEBHOOK_NOT_FOUND', 'Webhook not found');
    }

    const rawLimit = c.req.query('limit');
    const rawSkip = c.req.query('skip');
    const limit = Math.min(
      100,
      Math.max(1, rawLimit ? Number.parseInt(rawLimit, 10) || 20 : 20),
    );
    const skip = Math.max(0, rawSkip ? Number.parseInt(rawSkip, 10) || 0 : 0);

    const [rows, countRows] = await Promise.all([
      db
        .select()
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.webhookId, webhookId),
            eq(webhookDeliveries.spaceId, space.id),
          ),
        )
        .orderBy(desc(webhookDeliveries.createdAt))
        .limit(limit)
        .offset(skip),
      db
        .select({ count: sql<number>`count(*)::int` })
        .from(webhookDeliveries)
        .where(
          and(
            eq(webhookDeliveries.webhookId, webhookId),
            eq(webhookDeliveries.spaceId, space.id),
          ),
        ),
    ]);

    return c.json({
      items: rows.map(toWebhookDeliveryDto),
      total: countRows[0]?.count ?? 0,
      limit,
      skip,
    });
  });

  return app;
}
