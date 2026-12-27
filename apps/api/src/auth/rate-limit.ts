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
}

interface Bucket {
  count: number;
  resetAt: number;
}

export function createRateLimiter(options?: { disabled?: boolean }): RateLimiter {
  const buckets = new Map<string, Bucket>();
  const disabled = options?.disabled ?? false;
  let writeCount = 0;

  function pruneExpired(now: number): void {
    for (const [key, bucket] of buckets.entries()) {
      if (bucket.resetAt <= now) {
        buckets.delete(key);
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

  return { consume, assertAllowed, assertNotLimited, record, clear, reset };
}

export function getClientIp(c: Context): string {
  const forwarded = c.req.header('x-forwarded-for');
  if (forwarded) {
    const first = forwarded.split(',')[0]?.trim();
    if (first) return first;
  }
  const realIp = c.req.header('x-real-ip')?.trim();
  if (realIp) return realIp;
  const incoming = (
    c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined
  )?.incoming;
  const remoteAddr = incoming?.socket?.remoteAddress?.trim();
  if (remoteAddr) return remoteAddr;
  return 'unknown';
}
