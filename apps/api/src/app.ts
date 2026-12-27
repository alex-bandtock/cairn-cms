import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { cors } from 'hono/cors';
import { HTTPException } from 'hono/http-exception';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { Pool } from 'pg';
import { ZodError } from 'zod';
import { createErrorEnvelope } from '@kist-cms/shared';
import type { KistDb } from './db/index.js';
import type { Env } from './config/env.js';
import type { AppEnv } from './types.js';
import { AppError } from './errors.js';
import {
  createEmailTransport,
  type EmailMessage,
  type EmailTransport,
} from './auth/email.js';
import {
  createDefaultGoogleOAuthClient,
  type GoogleOAuthClient,
} from './auth/google-oauth.js';
import { createRateLimiter, type RateLimiter } from './auth/rate-limit.js';
import { requireAuth, resolveSpace } from './auth/rbac.js';
import { handleSitesHandoff, handleSitesStatus } from './auth/sites-handoff.js';
import { csrfProtection } from './auth/csrf.js';
import {
  StorageOperationError,
  StoragePathError,
  type StorageAdapter,
} from './media/storage/types.js';
import { createHealthRoutes } from './routes/health.js';
import { createAuthRoutes } from './routes/auth.js';
import {
  createInvitePublicRoutes,
  createPublicSpaceRequestRoutes,
} from './routes/public.js';
import { createSuperAdminRoutes } from './tenancy/super-routes.js';
import type {
  DeprovisionKistSiteFn,
  ProvisionKistSiteFn,
} from './tenancy/sites-provision.js';
import { createSpaceAdminRoutes } from './tenancy/space-routes.js';
import { createAssetAdminRoutes } from './media/asset-routes.js';
import { createMediaRoutes } from './routes/media.js';
import { createContentAdminRoutes } from './routes/admin.js';
import { createApiKeyAdminRoutes } from './routes/admin-api-keys.js';
import { createDeliveryRoutes } from './routes/delivery.js';
import { createInternalRoutes } from './routes/internal.js';
import {
  createWebhookService,
  type WebhookService,
} from './webhooks/dispatcher.js';
import { createWebhookAdminRoutes } from './webhooks/routes.js';
import type { DnsLookupFn } from './webhooks/ssrf.js';

export const APP_VERSION = '0.1.0';

export interface AppDependencies {
  db: KistDb;
  pool: Pool;
  env: Env;
  storage: StorageAdapter;
  email?: EmailTransport;
  onDevEmail?: (message: EmailMessage) => void;
  rateLimiter?: RateLimiter;
  googleOAuthClient?: GoogleOAuthClient;
  checkDbHealth?: () => Promise<boolean>;
  webhookService?: WebhookService;
  webhookDnsLookup?: DnsLookupFn;
  webhookTimeoutMs?: number;
  provisionKistSite?: ProvisionKistSiteFn;
  deprovisionKistSite?: DeprovisionKistSiteFn;
  version?: string;
}

const STATIC_MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.avif': 'image/avif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.txt': 'text/plain; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

function getStaticMimeType(filePath: string): string {
  const ext = path.extname(filePath).toLowerCase();
  return STATIC_MIME_TYPES[ext] ?? 'application/octet-stream';
}

export function createApp(deps: AppDependencies) {
  const { db, pool, env, storage } = deps;
  const version = deps.version ?? APP_VERSION;
  const email = deps.email ?? createEmailTransport(env, deps.onDevEmail);
  const rateLimiter = deps.rateLimiter ?? createRateLimiter();
  const googleOAuthClient =
    deps.googleOAuthClient ?? createDefaultGoogleOAuthClient();
  const checkDbHealth =
    deps.checkDbHealth ??
    (async () => {
      try {
        await pool.query('SELECT 1');
        return true;
      } catch {
        return false;
      }
    });
  const webhookService =
    deps.webhookService ??
    createWebhookService({
      db,
      env,
      dnsLookup: deps.webhookDnsLookup,
      timeoutMs: deps.webhookTimeoutMs,
    });
  const contentEvents = {
    emit(
      space: { id: string; slug: string },
      event: Parameters<WebhookService['dispatchEvent']>[1],
      data: Record<string, unknown>,
    ) {
      webhookService.dispatchEvent(space, event, data);
    },
  };

  const app = new Hono<AppEnv>();

  // Global error handler returning canonical error envelope
  app.onError((err, c) => {
    if (err instanceof AppError) {
      if (err.headers) {
        for (const [k, v] of Object.entries(err.headers)) {
          c.header(k, v);
        }
      }
      return c.json(
        createErrorEnvelope(err.code, err.message, err.details),
        err.status,
      );
    }

    if (err instanceof ZodError) {
      return c.json(
        createErrorEnvelope(
          'VALIDATION_ERROR',
          'Validation failed',
          err.flatten(),
        ),
        422,
      );
    }

    if (err instanceof StoragePathError) {
      return c.json(
        createErrorEnvelope(err.code, err.message),
        err.status as ContentfulStatusCode,
      );
    }

    if (err instanceof StorageOperationError) {
      return c.json(
        createErrorEnvelope(err.code, err.message),
        err.status as ContentfulStatusCode,
      );
    }

    if (err instanceof HTTPException) {
      const status = err.status as ContentfulStatusCode;
      return c.json(
        createErrorEnvelope(
          status === 404 ? 'NOT_FOUND' : 'BAD_REQUEST',
          err.message || 'HTTP error',
        ),
        status,
      );
    }

    console.error('[kist:api] Unhandled error:', err);
    return c.json(
      createErrorEnvelope('INTERNAL_ERROR', 'Internal server error'),
      500,
    );
  });

  // Public CORS for Delivery API and Media Delivery
  const publicCors = cors({
    origin: '*',
    allowMethods: ['GET', 'HEAD', 'OPTIONS'],
    allowHeaders: [
      'Authorization',
      'Content-Type',
      'X-Kist-Preview',
      'If-None-Match',
    ],
    exposeHeaders: [
      'ETag',
      'Retry-After',
      'X-Kist-Quota-Limit',
      'X-Kist-Quota-Remaining',
    ],
  });
  app.use('/api/v1/*', publicCors);
  app.use('/api/media/*', publicCors);

  // Request body size limits on /api/* to protect against memory-exhaustion DoS
  const JSON_BODY_LIMIT_BYTES = 1 * 1024 * 1024; // 1 MiB
  const ASSET_UPLOAD_BODY_LIMIT_BYTES = env.MAX_UPLOAD_BYTES + 1 * 1024 * 1024;
  const MAX_ERROR_DRAIN_BYTES = Math.max(
    32 * 1024 * 1024,
    ASSET_UPLOAD_BODY_LIMIT_BYTES + 16 * 1024 * 1024,
  );

  // Discard rejected request body chunks in O(1) memory (bounded) so HTTP/1.1
  // clients finish writing and reliably receive the 413 JSON response without
  // hitting TCP RST / EPIPE before reading the error envelope.
  async function drainBodySafely(
    body: ReadableStream<Uint8Array> | null,
    maxDrainBytes: number,
  ): Promise<void> {
    if (!body || body.locked) return;
    let reader: ReadableStreamDefaultReader<Uint8Array> | null = null;
    try {
      reader = body.getReader();
      let drained = 0;
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        drained += value?.byteLength ?? 0;
        if (drained > maxDrainBytes) {
          await reader.cancel().catch(() => {});
          break;
        }
      }
    } catch {
      // Ignore client abort / stream errors during best-effort drain
    } finally {
      try {
        reader?.releaseLock();
      } catch {
        // Reader already closed/released
      }
    }
  }

  const jsonBodyLimit = bodyLimit({
    maxSize: JSON_BODY_LIMIT_BYTES,
    onError: async (c) => {
      await drainBodySafely(c.req.raw.body, MAX_ERROR_DRAIN_BYTES);
      c.header('Connection', 'close');
      return c.json(
        createErrorEnvelope(
          'PAYLOAD_TOO_LARGE',
          'Request body exceeds the maximum allowed size of 1 MiB',
        ),
        413,
      );
    },
  });

  const assetUploadBodyLimit = bodyLimit({
    maxSize: ASSET_UPLOAD_BODY_LIMIT_BYTES,
    onError: async (c) => {
      await drainBodySafely(c.req.raw.body, MAX_ERROR_DRAIN_BYTES);
      c.header('Connection', 'close');
      return c.json(
        createErrorEnvelope(
          'PAYLOAD_TOO_LARGE',
          `Upload request exceeds maximum allowed size of ${env.MAX_UPLOAD_BYTES} bytes`,
        ),
        413,
      );
    },
  });

  app.use('/api/*', async (c, next) => {
    if (
      c.req.method === 'POST' &&
      /^\/api\/admin\/spaces\/[^/]+\/assets\/?$/.test(c.req.path)
    ) {
      return assetUploadBodyLimit(c, next);
    }

    const contentLengthHeader = c.req.header('content-length');
    if (contentLengthHeader !== undefined) {
      const exceedsLimit = contentLengthHeader
        .split(',')
        .some((part) => {
          const parsed = Number(part.trim());
          return Number.isFinite(parsed) && parsed > JSON_BODY_LIMIT_BYTES;
        });
      if (exceedsLimit) {
        await drainBodySafely(c.req.raw.body, MAX_ERROR_DRAIN_BYTES);
        c.header('Connection', 'close');
        return c.json(
          createErrorEnvelope(
            'PAYLOAD_TOO_LARGE',
            'Request body exceeds the maximum allowed size of 1 MiB',
          ),
          413,
        );
      }
    }

    return jsonBodyLimit(c, next);
  });

  // 1. Health & Readiness
  app.route('/', createHealthRoutes({ env, version, checkDbHealth }));

  // 2. Auth routes
  app.route(
    '/api/auth',
    createAuthRoutes({ db, env, email, rateLimiter, googleOAuthClient }),
  );

  // 3. Public routes (multi-tenant onboarding & space invites)
  app.route(
    '/api/public',
    createPublicSpaceRequestRoutes({ db, env, rateLimiter }),
  );
  app.route('/api/invites', createInvitePublicRoutes({ db, env }));

  // 4. Super-Admin routes (/api/admin/super/*)
  app.route(
    '/api/admin/super',
    createSuperAdminRoutes({
      db,
      env,
      email,
      storage,
      provisionKistSite: deps.provisionKistSite,
      deprovisionKistSite: deps.deprovisionKistSite,
    }),
  );

  // 5. Space-scoped Admin routes (/api/admin/spaces/:space/*)
  // Canonical chain: requireAuth -> csrfProtection -> resolveSpace -> route capability checks
  // In Hono v4, '/api/admin/spaces/:space/*' matches both exact '/api/admin/spaces/:space' and subpaths.
  app.use('/api/admin/spaces/:space/*', requireAuth(db, env));
  app.use('/api/admin/spaces/:space/*', csrfProtection(env));
  app.use('/api/admin/spaces/:space/*', resolveSpace(db));

  app.route(
    '/api/admin/spaces/:space',
    createSpaceAdminRoutes({ db, env, email }),
  );
  app.route(
    '/api/admin/spaces/:space',
    createContentAdminRoutes({ db, events: contentEvents }),
  );
  app.route(
    '/api/admin/spaces/:space/assets',
    createAssetAdminRoutes({
      db,
      env,
      storage,
      onAssetEvent: (space, event, data) => {
        webhookService.dispatchEvent(space, event, data);
      },
    }),
  );
  app.route(
    '/api/admin/spaces/:space/api-keys',
    createApiKeyAdminRoutes({ db }),
  );
  app.route(
    '/api/admin/spaces/:space/webhooks',
    createWebhookAdminRoutes({ db, env, webhookService }),
  );

  // 6. Kist Sites SSO handoff & hosted status aliases — must precede delivery routes
  app.get('/api/v1/auth/sites-status', requireAuth(db, env), (c) =>
    handleSitesStatus(c, { db, env }),
  );
  app.post('/api/v1/auth/sites-handoff', requireAuth(db, env), (c) =>
    handleSitesHandoff(c, { db, env }),
  );

  // 7. Delivery & Preview REST API + OpenAPI 3.1 (/api/v1/*)
  app.route('/api/v1', createDeliveryRoutes({ db, env, version }));

  // 7. Internal Cron Scheduler endpoint (/api/internal/*)
  app.route(
    '/api/internal',
    createInternalRoutes({ db, env, webhookService }),
  );

  // 8. Public Media delivery & on-the-fly sharp transforms
  app.route('/api/media', createMediaRoutes({ db, storage }));

  // 7. Explicit JSON 404 catch-all for unknown /api/* routes (MUST precede SPA fallback)
  app.all('/api/*', (c) => {
    return c.json(
      createErrorEnvelope(
        'NOT_FOUND',
        `API route not found: ${c.req.method} ${c.req.path}`,
      ),
      404,
    );
  });
  app.all('/api', (c) => {
    return c.json(
      createErrorEnvelope('NOT_FOUND', 'API route not found: /api'),
      404,
    );
  });

  // 8. Static Admin Studio SPA serving when ADMIN_DIST_DIR has index.html
  const adminDistRoot = env.ADMIN_DIST_DIR
    ? path.resolve(env.ADMIN_DIST_DIR)
    : null;
  const spaIndexPath = adminDistRoot
    ? path.join(adminDistRoot, 'index.html')
    : null;
  const hasSpaBundle = Boolean(spaIndexPath && fs.existsSync(spaIndexPath));

  if (hasSpaBundle && adminDistRoot && spaIndexPath) {
    const rootPrefix = adminDistRoot.endsWith(path.sep)
      ? adminDistRoot
      : adminDistRoot + path.sep;

    app.on(['GET', 'HEAD'], '*', async (c) => {
      const reqPath = c.req.path;
      let decoded: string;
      try {
        decoded = decodeURIComponent(reqPath);
      } catch {
        return c.json(createErrorEnvelope('BAD_REQUEST', 'Malformed URL'), 400);
      }

      if (decoded.includes('\0') || decoded.includes('\\')) {
        return c.json(createErrorEnvelope('BAD_REQUEST', 'Invalid path'), 400);
      }

      const relPath = decoded.replace(/^\/+/, '');
      const segments = relPath ? relPath.split('/') : [];
      const hasForbiddenSegment = segments.some(
        (seg) => seg === '..' || seg === '.' || seg.startsWith('.'),
      );

      let realDistRoot: string;
      try {
        realDistRoot = await fsp.realpath(adminDistRoot);
      } catch {
        return c.json(
          createErrorEnvelope('NOT_FOUND', 'Admin Studio bundle not available'),
          404,
        );
      }
      const realRootPrefix = realDistRoot.endsWith(path.sep)
        ? realDistRoot
        : realDistRoot + path.sep;

      if (!hasForbiddenSegment && relPath.length > 0) {
        const candidate = path.resolve(adminDistRoot, relPath);
        if (candidate.startsWith(rootPrefix)) {
          try {
            const realCandidate = await fsp.realpath(candidate);
            if (realCandidate.startsWith(realRootPrefix)) {
              const stat = await fsp.stat(realCandidate);
              if (stat.isFile()) {
                const isImmutableAsset =
                  relPath.startsWith('assets/') && !relPath.endsWith('.html');
                const cacheControl = isImmutableAsset
                  ? 'public, max-age=31536000, immutable'
                  : 'no-cache';
                const body =
                  c.req.method === 'HEAD'
                    ? null
                    : await fsp.readFile(realCandidate);
                return new Response(body ? new Uint8Array(body) : null, {
                  status: 200,
                  headers: {
                    'Content-Type': getStaticMimeType(realCandidate),
                    'Content-Length': String(stat.size),
                    'Cache-Control': cacheControl,
                    'X-Content-Type-Options': 'nosniff',
                  },
                });
              }
            }
          } catch {
            // Fall through to SPA index.html
          }
        }
      }

      let realIndex: string;
      try {
        realIndex = await fsp.realpath(spaIndexPath);
      } catch {
        return c.json(
          createErrorEnvelope('NOT_FOUND', 'Admin Studio index not found'),
          404,
        );
      }
      if (!realIndex.startsWith(realRootPrefix)) {
        return c.json(
          createErrorEnvelope('FORBIDDEN', 'Invalid Admin Studio bundle path'),
          403,
        );
      }

      const indexBuf = await fsp.readFile(realIndex);
      return new Response(
        c.req.method === 'HEAD' ? null : new Uint8Array(indexBuf),
        {
          status: 200,
          headers: {
            'Content-Type': 'text/html; charset=utf-8',
            'Content-Length': String(indexBuf.byteLength),
            'Cache-Control': 'no-cache',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      );
    });
  } else {
    app.get('/', (c) => {
      return c.json({
        name: 'Kist CMS API',
        mode: env.KIST_MODE,
        version,
        health: '/healthz',
      });
    });

    app.notFound((c) => {
      return c.json(
        createErrorEnvelope(
          'NOT_FOUND',
          `Route not found: ${c.req.method} ${c.req.path}`,
        ),
        404,
      );
    });
  }

  return app;
}
