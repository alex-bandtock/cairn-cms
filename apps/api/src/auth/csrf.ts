import type { Context, MiddlewareHandler } from 'hono';
import type { Env } from '../config/env.js';
import { AppError } from '../errors.js';

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

function deriveRequestOrigin(c: Context): string | null {
  try {
    const parsedUrl = new URL(c.req.url);
    const xfp = c.req
      .header('x-forwarded-proto')
      ?.split(',')[0]
      ?.trim()
      .toLowerCase();
    const proto = xfp === 'https' ? 'https:' : parsedUrl.protocol;
    if (proto !== 'http:' && proto !== 'https:') {
      return null;
    }

    // Never trust client-spoofable X-Forwarded-Host headers.
    const hostHeader = c.req.header('host')?.trim();
    const host = hostHeader || parsedUrl.host;
    if (!host || /[\s/@\\]/.test(host)) {
      return null;
    }

    return new URL(`${proto}//${host}`).origin.toLowerCase();
  } catch {
    return null;
  }
}

export function getAllowedOrigins(c: Context, env: Env): Set<string> {
  const allowedOrigins = new Set<string>();
  try {
    allowedOrigins.add(new URL(env.APP_URL).origin.toLowerCase());
  } catch {
    // ignore malformed APP_URL (validated at startup)
  }
  const reqOrigin = deriveRequestOrigin(c);
  if (reqOrigin) {
    allowedOrigins.add(reqOrigin);
  }
  return allowedOrigins;
}

/**
 * Login CSRF defense-in-depth for pre-auth endpoints: if an Origin header is
 * present (browser submission), verify it matches allowedOrigins.
 */
export function assertOriginAllowedIfPresent(c: Context, env: Env): void {
  const originHeader = c.req.header('origin')?.trim();
  if (originHeader === undefined) {
    return;
  }
  if (originHeader === '' || originHeader.toLowerCase() === 'null') {
    throw new AppError(
      403,
      'CSRF_VALIDATION_FAILED',
      'Invalid Origin header for authentication request',
    );
  }
  let parsedOrigin: string;
  try {
    parsedOrigin = new URL(originHeader).origin.toLowerCase();
  } catch {
    throw new AppError(
      403,
      'CSRF_VALIDATION_FAILED',
      'Malformed Origin header',
    );
  }
  const allowedOrigins = getAllowedOrigins(c, env);
  if (!allowedOrigins.has(parsedOrigin)) {
    throw new AppError(
      403,
      'CSRF_VALIDATION_FAILED',
      'Cross-origin request blocked by CSRF protection',
    );
  }
}

export function assertCsrfValid(c: Context, env: Env): void {
  const method = c.req.method.toUpperCase();
  if (!MUTATING_METHODS.has(method)) {
    return;
  }

  // Server-to-server delegated actor assertions are authenticated via a 30s
  // HMAC-SHA256 signature bound to the space, not browser cookies.
  if (c.get('authMethod') === 'sites_actor') {
    return;
  }

  const allowedOrigins = getAllowedOrigins(c, env);

  const originHeader = c.req.header('origin')?.trim();
  if (originHeader !== undefined) {
    if (originHeader === '' || originHeader.toLowerCase() === 'null') {
      throw new AppError(
        403,
        'CSRF_VALIDATION_FAILED',
        'Invalid Origin header for state-changing request',
      );
    }
    let parsedOrigin: string;
    try {
      parsedOrigin = new URL(originHeader).origin.toLowerCase();
    } catch {
      throw new AppError(
        403,
        'CSRF_VALIDATION_FAILED',
        'Malformed Origin header',
      );
    }
    if (!allowedOrigins.has(parsedOrigin)) {
      throw new AppError(
        403,
        'CSRF_VALIDATION_FAILED',
        'Cross-origin request blocked by CSRF protection',
      );
    }
  }

  if (c.req.header('x-kist-csrf') === '1') {
    return;
  }

  if (originHeader !== undefined) {
    // Origin was present and already matched allowedOrigins above
    return;
  }

  const refererHeader = c.req.header('referer')?.trim();
  if (refererHeader) {
    try {
      const refOrigin = new URL(refererHeader).origin.toLowerCase();
      if (allowedOrigins.has(refOrigin)) {
        return;
      }
    } catch {
      // fall through to rejection
    }
  }

  throw new AppError(
    403,
    'CSRF_VALIDATION_FAILED',
    'Missing or invalid CSRF header (X-Kist-CSRF: 1) or Origin/Referer',
  );
}

export function csrfProtection(env: Env): MiddlewareHandler {
  return async (c, next) => {
    assertCsrfValid(c, env);
    await next();
  };
}
