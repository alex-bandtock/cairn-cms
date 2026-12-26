import { serve } from '@hono/node-server';
import { parseEnv } from './config/env.js';
import { createDb } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { ensureBootstrap } from './tenancy/bootstrap.js';
import { createStorageAdapter } from './media/storage/index.js';
import { createEmailTransport } from './auth/email.js';
import { createApp } from './app.js';
import { createWebhookService } from './webhooks/dispatcher.js';
import { processScheduledEntries } from './scheduler/processor.js';
import {
  startSchedulerTicker,
  type SchedulerTickerHandle,
} from './scheduler/ticker.js';

async function main() {
  const env = parseEnv(process.env);
  const { pool, db, checkHealth, close } = createDb(env.DATABASE_URL);

  if (env.AUTO_MIGRATE) {
    await runMigrations(pool);
    console.log('[cairn:api] Database migrations verified');
  }

  const { defaultSpace } = await ensureBootstrap(db, env);
  if (defaultSpace) {
    console.log(
      `[cairn:api] Single-tenant space ready: ${defaultSpace.name} (${defaultSpace.slug})`,
    );
  }

  const storage = createStorageAdapter(env);
  const email = createEmailTransport(env);
  const webhookService = createWebhookService({ db, env });

  const app = createApp({
    db,
    pool,
    env,
    storage,
    email,
    webhookService,
    checkDbHealth: checkHealth,
  });

  const server = serve(
    {
      fetch: app.fetch,
      hostname: env.HOST,
      port: env.PORT,
    },
    (info) => {
      console.log(
        `[cairn:api] Listening on http://${info.address}:${info.port} (mode=${env.CAIRN_MODE}, storage=${storage.driver})`,
      );
    },
  );

  let scheduler: SchedulerTickerHandle | null = null;
  if (env.INTERNAL_SCHEDULER_ENABLED) {
    scheduler = startSchedulerTicker({
      intervalMs: env.SCHEDULER_INTERVAL_MS,
      runTick: () =>
        processScheduledEntries({
          db,
          dispatchWebhook: (space, event, data) => {
            webhookService.dispatchEvent(space, event, data);
          },
        }),
    });
    console.log(
      `[cairn:api] Internal scheduler ticker enabled (interval=${env.SCHEDULER_INTERVAL_MS}ms)`,
    );
  }

  let shuttingDown = false;
  const shutdown = (signal: string) => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.log(`[cairn:api] Received ${signal}, shutting down gracefully...`);

    const forceExit = setTimeout(() => {
      console.error('[cairn:api] Forced exit after 8s graceful shutdown timeout');
      process.exit(1);
    }, 8_000);
    forceExit.unref();

    server.close(async () => {
      try {
        await scheduler?.stop();
        await webhookService.waitForPending();
        await close();
        clearTimeout(forceExit);
        console.log('[cairn:api] Clean shutdown complete');
        process.exit(0);
      } catch (err) {
        console.error('[cairn:api] Error closing DB pool:', err);
        process.exit(1);
      }
    });

    // Ensure idle keep-alive sockets do not stall Cloud Run/Docker shutdown
    const httpServer = server as unknown as {
      closeIdleConnections?: () => void;
    };
    httpServer.closeIdleConnections?.();
  };

  process.on('SIGTERM', () => shutdown('SIGTERM'));
  process.on('SIGINT', () => shutdown('SIGINT'));
}

main().catch((err) => {
  console.error('[cairn:api] Fatal startup error:', err);
  process.exit(1);
});
