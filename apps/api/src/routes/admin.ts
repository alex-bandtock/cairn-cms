import { Hono } from 'hono';
import { z } from 'zod';
import {
  BLUEPRINT_INSTALL_ORDER,
  ENTRY_SLUG_REGEX,
  contentTypeInputSchema,
  contentTypeUpdateSchema,
  type EntryStatus,
} from '@cairn-cms/shared';
import type { CairnDb } from '../db/index.js';
import type { AppEnv } from '../types.js';
import { requireCapability } from '../auth/rbac.js';
import { AppError, parseJsonBody } from '../errors.js';
import {
  createContentType,
  deleteContentType,
  getContentType,
  listContentTypes,
  updateContentType,
} from '../content/content-types-service.js';
import {
  installBlueprints,
  installSingleBlueprint,
  listBlueprints,
} from '../content/blueprints-service.js';
import {
  archiveEntry,
  createEntry,
  deleteEntry,
  getAccessibilityAudit,
  getEntryById,
  listEntries,
  listEntryRevisions,
  publishEntry,
  rollbackEntryRevision,
  scheduleEntry,
  unpublishEntry,
  updateEntry,
} from '../content/entries-service.js';
import type { ContentEventEmitter } from '../content/types.js';

const safeChangeSummarySchema = z
  .string()
  .max(300)
  .refine((s) => !s.includes('\u0000'), 'Must not contain NUL bytes')
  .optional();

const safeIdentifierSchema = z
  .string()
  .min(1)
  .refine((s) => !s.includes('\u0000'), 'Must not contain NUL bytes');

const entryTopLevelSlugSchema = z
  .string()
  .trim()
  .min(1)
  .max(120)
  .regex(
    ENTRY_SLUG_REGEX,
    'Slug must be lowercase letters, numbers, and single hyphens',
  )
  .refine((s) => !s.includes('\u0000'), 'Must not contain NUL bytes')
  .nullable()
  .optional();

const createEntrySchema = z
  .object({
    contentTypeId: safeIdentifierSchema.optional(),
    contentType: safeIdentifierSchema.optional(),
    slug: entryTopLevelSlugSchema,
    fields: z.record(z.unknown()).default({}),
    changeSummary: safeChangeSummarySchema,
  })
  .strict()
  .refine(
    (val) => Boolean(val.contentTypeId || val.contentType),
    'Either contentTypeId or contentType must be provided',
  );

const updateEntrySchema = z
  .object({
    slug: entryTopLevelSlugSchema,
    fields: z.record(z.unknown()),
    changeSummary: safeChangeSummarySchema,
  })
  .strict();

const publishEntrySchema = z
  .object({
    changeSummary: safeChangeSummarySchema,
  })
  .strict();

const scheduleEntrySchema = z
  .object({
    scheduledPublishAt: z.string().datetime({ offset: true }).nullable().optional(),
    scheduledUnpublishAt: z.string().datetime({ offset: true }).nullable().optional(),
  })
  .strict()
  .refine(
    (val) =>
      val.scheduledPublishAt !== undefined ||
      val.scheduledUnpublishAt !== undefined,
    'At least one of scheduledPublishAt or scheduledUnpublishAt must be provided',
  );

const rollbackSchema = z
  .object({
    publish: z.boolean().optional().default(false),
  })
  .strict();

async function parseOptionalJsonBody<TSchema extends z.ZodTypeAny>(
  c: Parameters<typeof parseJsonBody>[0],
  schema: TSchema,
): Promise<z.infer<TSchema>> {
  const contentLength = c.req.header('content-length');
  const contentType = c.req.header('content-type');
  if (
    contentLength === '0' ||
    (!contentType && !contentLength)
  ) {
    return schema.parse({});
  }
  const text = await c.req.text();
  if (text.trim().length === 0) {
    return schema.parse({});
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  return schema.parse(raw);
}

export function createContentAdminRoutes(deps: {
  db: CairnDb;
  events?: ContentEventEmitter;
}) {
  const { db, events } = deps;
  const app = new Hono<AppEnv>();

  // --- Blueprints ---
  // Note: /blueprints/install-all MUST be registered before /blueprints/:blueprintId/install
  app.get('/blueprints', requireCapability('content_types.read'), async (c) => {
    const space = c.get('space')!;
    const items = await listBlueprints(db, space);
    return c.json({ items });
  });

  app.post(
    '/blueprints/install-all',
    requireCapability('blueprints.install'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const result = await installBlueprints(
        db,
        space,
        BLUEPRINT_INSTALL_ORDER,
        actor.id,
        events,
      );
      return c.json(result, result.installed.length > 0 ? 201 : 200);
    },
  );

  app.post(
    '/blueprints/:blueprintId/install',
    requireCapability('blueprints.install'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const blueprintId = c.req.param('blueprintId');
      if (blueprintId.includes('\u0000')) {
        throw new AppError(404, 'BLUEPRINT_NOT_FOUND', 'Blueprint not found');
      }
      const result = await installSingleBlueprint(
        db,
        space,
        blueprintId,
        actor.id,
        events,
      );
      return c.json(result, result.installed.length > 0 ? 201 : 200);
    },
  );

  // --- Content Types ---
  app.get(
    '/content-types',
    requireCapability('content_types.read'),
    async (c) => {
      const space = c.get('space')!;
      const items = await listContentTypes(db, space);
      return c.json({ items });
    },
  );

  app.post(
    '/content-types',
    requireCapability('content_types.manage'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const body = await parseJsonBody(c, contentTypeInputSchema);
      const contentType = await createContentType(
        db,
        space,
        body,
        actor.id,
        events,
      );
      return c.json({ contentType }, 201);
    },
  );

  app.get(
    '/content-types/:idOrApiId',
    requireCapability('content_types.read'),
    async (c) => {
      const space = c.get('space')!;
      const contentType = await getContentType(
        db,
        space,
        c.req.param('idOrApiId'),
      );
      return c.json({ contentType });
    },
  );

  app.patch(
    '/content-types/:idOrApiId',
    requireCapability('content_types.manage'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const body = await parseJsonBody(c, contentTypeUpdateSchema);
      const contentType = await updateContentType(
        db,
        space,
        c.req.param('idOrApiId'),
        body,
        actor.id,
        events,
      );
      return c.json({ contentType });
    },
  );

  app.delete(
    '/content-types/:idOrApiId',
    requireCapability('content_types.manage'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const force = c.req.query('force') === 'true';
      const result = await deleteContentType(
        db,
        space,
        c.req.param('idOrApiId'),
        force,
        actor.id,
        events,
      );
      return c.json(result);
    },
  );

  // --- Entries ---
  app.get('/entries', requireCapability('entries.read'), async (c) => {
    const sp = new URL(c.req.url).searchParams;
    for (const [key, value] of sp.entries()) {
      if (key.includes('\u0000') || value.includes('\u0000')) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          'Query parameters must not contain NUL bytes',
        );
      }
    }
    const space = c.get('space')!;
    const contentType =
      c.req.query('contentType')?.trim() ||
      c.req.query('content_type')?.trim() ||
      undefined;
    const rawStatus = c.req.query('status')?.trim();
    let status: EntryStatus | undefined;
    if (rawStatus) {
      if (
        rawStatus !== 'draft' &&
        rawStatus !== 'published' &&
        rawStatus !== 'archived'
      ) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          'Query parameter "status" must be draft, published, or archived',
        );
      }
      status = rawStatus;
    }

    const q = c.req.query('q')?.trim() || undefined;
    const rawLimit = c.req.query('limit');
    const rawSkip = c.req.query('skip');
    const limit = rawLimit ? Number.parseInt(rawLimit, 10) || 20 : 20;
    const skip = rawSkip ? Number.parseInt(rawSkip, 10) || 0 : 0;

    const result = await listEntries(db, space, {
      contentType,
      status,
      q,
      limit,
      skip,
    });
    return c.json(result);
  });

  app.post('/entries', requireCapability('entries.write'), async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const body = await parseJsonBody(c, createEntrySchema);
    const entry = await createEntry(db, space, body, actor.id);
    return c.json({ entry }, 201);
  });

  app.get('/entries/:entryId', requireCapability('entries.read'), async (c) => {
    const space = c.get('space')!;
    const entry = await getEntryById(db, space, c.req.param('entryId'));
    return c.json({ entry });
  });

  app.patch(
    '/entries/:entryId',
    requireCapability('entries.write'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const body = await parseJsonBody(c, updateEntrySchema);
      const entry = await updateEntry(
        db,
        space,
        c.req.param('entryId'),
        body,
        actor.id,
      );
      return c.json({ entry });
    },
  );

  app.delete(
    '/entries/:entryId',
    requireCapability('entries.delete'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const result = await deleteEntry(
        db,
        space,
        c.req.param('entryId'),
        actor.id,
        events,
      );
      return c.json(result);
    },
  );

  app.post(
    '/entries/:entryId/publish',
    requireCapability('entries.publish'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const body = await parseOptionalJsonBody(c, publishEntrySchema);
      const entry = await publishEntry(
        db,
        space,
        c.req.param('entryId'),
        actor.id,
        body.changeSummary,
        events,
      );
      return c.json({ entry });
    },
  );

  app.post(
    '/entries/:entryId/unpublish',
    requireCapability('entries.publish'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const entry = await unpublishEntry(
        db,
        space,
        c.req.param('entryId'),
        actor.id,
        events,
      );
      return c.json({ entry });
    },
  );

  app.post(
    '/entries/:entryId/archive',
    requireCapability('entries.write'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const entry = await archiveEntry(
        db,
        space,
        c.req.param('entryId'),
        actor.id,
        events,
      );
      return c.json({ entry });
    },
  );

  app.post(
    '/entries/:entryId/schedule',
    requireCapability('entries.write'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const body = await parseJsonBody(c, scheduleEntrySchema);
      const entry = await scheduleEntry(
        db,
        space,
        c.req.param('entryId'),
        body,
        actor.id,
      );
      return c.json({ entry });
    },
  );

  app.get(
    '/entries/:entryId/revisions',
    requireCapability('entries.read'),
    async (c) => {
      const space = c.get('space')!;
      const items = await listEntryRevisions(db, space, c.req.param('entryId'));
      return c.json({ items });
    },
  );

  app.post(
    '/entries/:entryId/revisions/:version/rollback',
    requireCapability('entries.publish'),
    async (c) => {
      const space = c.get('space')!;
      const actor = c.get('user')!;
      const rawVersion = c.req.param('version');
      if (!/^\d+$/.test(rawVersion)) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          'Revision version must be a positive integer',
        );
      }
      const version = Number(rawVersion);
      if (
        !Number.isSafeInteger(version) ||
        version < 1 ||
        version > 2_147_483_647
      ) {
        throw new AppError(
          400,
          'BAD_REQUEST',
          'Revision version must be an integer between 1 and 2147483647',
        );
      }
      const body = await parseOptionalJsonBody(c, rollbackSchema);
      const entry = await rollbackEntryRevision(
        db,
        space,
        c.req.param('entryId'),
        version,
        body,
        actor.id,
        events,
      );
      return c.json({ entry });
    },
  );

  // --- Accessibility Audit ---
  app.get(
    '/accessibility/audit',
    requireCapability('entries.read'),
    async (c) => {
      const space = c.get('space')!;
      const audit = await getAccessibilityAudit(db, space);
      return c.json(audit);
    },
  );

  return app;
}
