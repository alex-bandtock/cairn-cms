import { z } from 'zod';

export const ERROR_CODES = [
  'VALIDATION_ERROR',
  'INVALID_JSON',
  'BAD_REQUEST',
  'UNAUTHORIZED',
  'UNAUTHENTICATED',
  'INVALID_CREDENTIALS',
  'CSRF_VALIDATION_FAILED',
  'FORBIDDEN',
  'NOT_FOUND',
  'SPACE_NOT_FOUND',
  'MEMBER_NOT_FOUND',
  'INVITE_NOT_FOUND',
  'ASSET_NOT_FOUND',
  'ASSET_BLOB_MISSING',
  'CONFLICT',
  'SLUG_ALREADY_TAKEN',
  'ALREADY_A_MEMBER',
  'REQUEST_ALREADY_REVIEWED',
  'LAST_ADMIN_CANNOT_BE_DEMOTED',
  'LAST_ADMIN_CANNOT_BE_REMOVED',
  'ACCOUNT_EXISTS_LOGIN_REQUIRED',
  'SETUP_ALREADY_COMPLETED',
  'RATE_LIMITED',
  'QUOTA_EXCEEDED',
  'STORAGE_QUOTA_EXCEEDED',
  'PAYLOAD_TOO_LARGE',
  'FILE_TOO_LARGE',
  'UNSUPPORTED_MEDIA_TYPE',
  'MIME_TYPE_MISMATCH',
  'EMPTY_FILE',
  'INVALID_IMAGE',
  'INVALID_ASSET_ID',
  'INVALID_TRANSFORM_PARAM',
  'TRANSFORM_NOT_SUPPORTED',
  'WCAG_ALT_TEXT_REQUIRED',
  'PREVIEW_KEY_REQUIRED',
  'MULTI_TENANT_DISABLED',
  'SPACE_SUSPENDED',
  'INVITE_INVALID',
  'INVITE_EXPIRED',
  'INVITE_ALREADY_USED',
  'INVITE_EMAIL_MISMATCH',
  'INVALID_TOKEN',
  'INVALID_OR_EXPIRED_TOKEN',
  'ACCOUNT_NOT_FOUND',
  'MAGIC_LINK_DISABLED',
  'OAUTH_NOT_CONFIGURED',
  'OAUTH_DENIED',
  'OAUTH_INVALID_CALLBACK',
  'OAUTH_INVALID_STATE',
  'OAUTH_TOKEN_EXCHANGE_FAILED',
  'OAUTH_EMAIL_UNVERIFIED',
  'OAUTH_ACCOUNT_NOT_FOUND',
  'SPAM_DETECTED',
  'SSRF_BLOCKED',
  'INVALID_STORAGE_KEY',
  'STORAGE_ERROR',
  'INTERNAL_ERROR',
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export const errorEnvelopeSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    details: z.unknown().optional(),
  }),
});

export type ErrorEnvelope = z.infer<typeof errorEnvelopeSchema>;

export function createErrorEnvelope(
  code: ErrorCode | string,
  message: string,
  details?: unknown,
): ErrorEnvelope {
  if (details === undefined) {
    return { error: { code, message } };
  }
  return { error: { code, message, details } };
}
