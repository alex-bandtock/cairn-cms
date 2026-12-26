import { Hono } from 'hono';
import type { Env } from '../config/env.js';

export function createHealthRoutes(deps: {
  env: Env;
  version: string;
  checkDbHealth: () => Promise<boolean>;
}) {
  const app = new Hono();

  app.get('/healthz', (c) => {
    return c.json({
      status: 'ok',
      mode: deps.env.CAIRN_MODE,
      version: deps.version,
    });
  });

  app.get('/readyz', async (c) => {
    const ok = await deps.checkDbHealth();
    if (!ok) {
      return c.json({ status: 'not_ready', db: 'error' }, 503);
    }
    return c.json({ status: 'ready', db: 'ok' }, 200);
  });

  return app;
}
