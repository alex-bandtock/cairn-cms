import type { Context } from 'hono';
import { AppError } from '../errors.js';

export interface RateLimitDecision {
  allowed: boolean;
  remaining: number;
  retryAfterSeconds: number;
}

export interface RateLimiter {
  consume(key: string, maxRequests: number, windowMs: number): RateLimitDecision;
  assertAllowed(key: string, maxRequests: number, windowMs: number): void;
  assertNotLimited(key: string, maxRequests: number): void;
  record(key: string, windowMs: number): void;
  clear(key: string): void;
  reset(): void;
  size(): number;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const DEFAULT_MAX_BUCKETS = 10_000;
const MAX_CLIENT_IP_LENGTH = 64;

export function createRateLimiter(options?: {
  disabled?: boolean;
  maxBuckets?: number;
}): RateLimiter {
  const buckets = new Map<string, Bucket>();
  const disabled = options?.disabled ?? false;
  const maxBuckets =
    typeof options?.maxBuckets === 'number' &&
    Number.isFinite(options.maxBuckets) &&
    options.maxBuckets >= 1
      ? Math.floor(options.maxBuckets)
      : DEFAULT_MAX_BUCKETS;
  let writeCount = 0;

  function pruneExpired(now: number): void {
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
      }
    }
  }

  function ensureCapacity(now: number): void {
    if (buckets.size < maxBuckets) return;
    pruneExpired(now);
    if (buckets.size < maxBuckets) return;
    // Evict oldest FIFO entries to strictly bound heap usage
    for (const oldestKey of buckets.keys()) {
      buckets.delete(oldestKey);
      if (buckets.size < maxBuckets) {
        break;
      }
    }
  }

  function consume(
    key: string,
    maxRequests: number,
    windowMs: number,
  ): RateLimitDecision {
    if (disabled) {
      return { allowed: true, remaining: maxRequests, retryAfterSeconds: 0 };
    }

    const now = Date.now();
    writeCount += 1;
    if (writeCount % 200 === 0) {
      pruneExpired(now);
    }

    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (existing) {
        buckets.delete(key);
      } else {
        ensureCapacity(now);
      }
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return {
        allowed: true,
        remaining: Math.max(0, maxRequests - 1),
        retryAfterSeconds: 0,
      };
    }

    existing.count += 1;
    const retryAfterSeconds = Math.max(
      1,
      Math.ceil((existing.resetAt - now) / 1000),
    );
    if (existing.count > maxRequests) {
      return {
        allowed: false,
        remaining: 0,
        retryAfterSeconds,
      };
    }

    return {
      allowed: true,
      remaining: Math.max(0, maxRequests - existing.count),
      retryAfterSeconds: 0,
    };
  }

  function assertAllowed(
    key: string,
    maxRequests: number,
    windowMs: number,
  ): void {
    const decision = consume(key, maxRequests, windowMs);
    if (!decision.allowed) {
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many requests, please try again later',
        { retryAfterSeconds: decision.retryAfterSeconds },
        { 'Retry-After': String(decision.retryAfterSeconds) },
      );
    }
  }

  function assertNotLimited(key: string, maxRequests: number): void {
    if (disabled) return;
    const now = Date.now();
    const existing = buckets.get(key);
    if (!existing) return;
    if (existing.resetAt <= now) {
      buckets.delete(key);
      return;
    }
    if (existing.count >= maxRequests) {
      const retryAfterSeconds = Math.max(
        1,
        Math.ceil((existing.resetAt - now) / 1000),
      );
      throw new AppError(
        429,
        'RATE_LIMITED',
        'Too many requests, please try again later',
        { retryAfterSeconds },
        { 'Retry-After': String(retryAfterSeconds) },
      );
    }
  }

  function record(key: string, windowMs: number): void {
    if (disabled) return;
    const now = Date.now();
    writeCount += 1;
    if (writeCount % 200 === 0) {
      pruneExpired(now);
    }
    const existing = buckets.get(key);
    if (!existing || existing.resetAt <= now) {
      if (existing) {
        buckets.delete(key);
      } else {
        ensureCapacity(now);
      }
      buckets.set(key, { count: 1, resetAt: now + windowMs });
      return;
    }
    existing.count += 1;
  }

  function clear(key: string): void {
    buckets.delete(key);
  }

  function reset(): void {
    buckets.clear();
  }

  function size(): number {
    return buckets.size;
  }

  return { consume, assertAllowed, assertNotLimited, record, clear, reset, size };
}

function normalizeIpValue(raw: string | undefined | null): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().replace(/[\x00-\x1f\x7f]/g, '');
  if (!cleaned) return null;
  return cleaned.slice(0, MAX_CLIENT_IP_LENGTH);
}

export function getClientIp(c: Context, trustProxyHops = 0): string {
  const hops =
    typeof trustProxyHops === 'number' &&
    Number.isFinite(trustProxyHops) &&
    trustProxyHops > 0
      ? Math.min(10, Math.floor(trustProxyHops))
      : 0;

  if (hops >= 1) {
    const forwarded = c.req.header('x-forwarded-for');
    if (forwarded) {
      const parts = forwarded
        .split(',')
        .map((p) => p.trim())
        .filter((p) => p.length > 0);
      if (parts.length > 0) {
        // Select the rightmost untrusted hop appended by the trusted proxy chain
        const idx = Math.max(0, parts.length - hops);
        const selected = normalizeIpValue(parts[idx]);
        if (selected) return selected;
      }
    }
    const realIp = normalizeIpValue(c.req.header('x-real-ip'));
    if (realIp) return realIp;
  }

  const incoming = (
    c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  )?.incoming;
  const remoteAddr = normalizeIpValue(incoming?.socket?.remoteAddress);
  if (remoteAddr) return remoteAddr;
  return 'local';
}
