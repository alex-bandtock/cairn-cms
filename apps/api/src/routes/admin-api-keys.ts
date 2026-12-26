import { Hono } from 'hono';
import { z } from 'zod';
import type { CairnDb } from '../db/index.js';
import type { AppEnv } from '../types.js';
import { requireCapability } from '../auth/rbac.js';
import { parseJsonBody } from '../errors.js';
import {
  createApiKey,
  listApiKeys,
  revokeApiKey,
} from '../delivery/api-keys.js';

const createApiKeySchema = z
  .object({
    name: z
      .string()
      .trim()
      .min(1)
      .max(120)
      .refine((s) => !s.includes('\u0000'), 'Must not contain NUL bytes'),
    type: z.enum(['delivery', 'preview']),
  })
  .strict();

export function createApiKeyAdminRoutes(deps: { db: CairnDb }) {
  const { db } = deps;
  const app = new Hono<AppEnv>();

  // GET /api/admin/spaces/:space/api-keys
  app.get('/', requireCapability('integrate.read'), async (c) => {
    const space = c.get('space')!;
    const includeRevoked = c.req.query('includeRevoked') === 'true';
    const items = await listApiKeys(db, space.id, { includeRevoked });
    return c.json({ items });
  });

  // POST /api/admin/spaces/:space/api-keys
  app.post('/', requireCapability('keys.manage'), async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const body = await parseJsonBody(c, createApiKeySchema);
    const result = await createApiKey(db, space, body, actor.id);
    return c.json(result, 201);
  });

  // DELETE /api/admin/spaces/:space/api-keys/:keyId
  app.delete('/:keyId', requireCapability('keys.manage'), async (c) => {
    const space = c.get('space')!;
    const actor = c.get('user')!;
    const result = await revokeApiKey(
      db,
      space,
      c.req.param('keyId'),
      actor.id,
    );
    return c.json(result);
  });

  return app;
}
