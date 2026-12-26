import type { Context } from 'hono';
import type { ContentfulStatusCode } from 'hono/utils/http-status';
import type { ZodTypeAny, z } from 'zod';
import type { ErrorCode } from '@cairn-cms/shared';

export class AppError extends Error {
  readonly status: ContentfulStatusCode;
  readonly code: ErrorCode | string;
  readonly details?: unknown;
  readonly headers?: Record<string, string>;

  constructor(
    status: ContentfulStatusCode,
    code: ErrorCode | string,
    message: string,
    details?: unknown,
    headers?: Record<string, string>,
  ) {
    super(message);
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = details;
    this.headers = headers;
  }
}

export function badRequest(
  message: string,
  code: ErrorCode | string = 'BAD_REQUEST',
  details?: unknown,
): AppError {
  return new AppError(400, code, message, details);
}

export function unauthorized(
  message = 'Authentication required',
  code: ErrorCode | string = 'UNAUTHENTICATED',
): AppError {
  return new AppError(401, code, message);
}

export function forbidden(
  message = 'You do not have permission to perform this action',
  code: ErrorCode | string = 'FORBIDDEN',
  details?: unknown,
): AppError {
  return new AppError(403, code, message, details);
}

export function notFound(
  message = 'Resource not found',
  code: ErrorCode | string = 'NOT_FOUND',
): AppError {
  return new AppError(404, code, message);
}

export function conflict(
  message: string,
  code: ErrorCode | string = 'CONFLICT',
  details?: unknown,
): AppError {
  return new AppError(409, code, message, details);
}

export function gone(
  message: string,
  code: ErrorCode | string = 'INVITE_EXPIRED',
): AppError {
  return new AppError(410, code, message);
}

export function payloadTooLarge(
  message: string,
  code: ErrorCode | string = 'PAYLOAD_TOO_LARGE',
  details?: unknown,
): AppError {
  return new AppError(413, code, message, details);
}

export function unsupportedMediaType(
  message: string,
  code: ErrorCode | string = 'UNSUPPORTED_MEDIA_TYPE',
  details?: unknown,
): AppError {
  return new AppError(415, code, message, details);
}

export function quotaExceeded(
  message: string,
  details?: unknown,
  retryAfterSeconds?: number,
): AppError {
  return new AppError(
    429,
    'QUOTA_EXCEEDED',
    message,
    details,
    retryAfterSeconds !== undefined
      ? { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) }
      : undefined,
  );
}

export async function parseJsonBody<TSchema extends ZodTypeAny>(
  c: Context,
  schema: TSchema,
): Promise<z.infer<TSchema>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new AppError(400, 'INVALID_JSON', 'Request body must be valid JSON');
  }
  return schema.parse(raw);
}
