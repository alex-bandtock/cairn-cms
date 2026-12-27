import { z } from 'zod';
import { spaceSlugSchema } from '@kist-cms/shared';

export function boolEnv(defaultValue: boolean) {
  return z
    .preprocess((val) => {
      if (val === undefined || val === null || val === '') return undefined;
      if (typeof val === 'boolean') return val;
      if (typeof val === 'string') {
        const lower = val.trim().toLowerCase();
        if (lower === 'true' || lower === '1' || lower === 'yes') return true;
        if (lower === 'false' || lower === '0' || lower === 'no') return false;
      }
      return val;
    }, z.boolean().optional())
    .transform((v) => (v === undefined ? defaultValue : v));
}

function optionalNonEmptyString() {
  return z.preprocess((val) => {
    if (typeof val === 'string' && val.trim() === '') return undefined;
    return val;
  }, z.string().min(1).optional());
}

function optionalHttpUrl() {
  return z.preprocess((val) => {
    if (typeof val === 'string' && val.trim() === '') return undefined;
    if (typeof val === 'string') return val.trim();
    return val;
  }, z
    .string()
    .url()
    .refine(
      (val) => {
        try {
          const parsed = new URL(val);
          return parsed.protocol === 'http:' || parsed.protocol === 'https:';
        } catch {
          return false;
        }
      },
      { message: 'Must be an http:// or https:// URL' },
    )
    .transform((u) => u.replace(/\/+$/, ''))
    .optional());
}

function optionalMin32Secret() {
  return z.preprocess((val) => {
    if (typeof val === 'string' && val.trim() === '') return undefined;
    return val;
  }, z.string().min(32).optional());
}

const DEV_DEFAULT_SESSION_SECRET =
  'kist-dev-session-secret-change-in-production-32chars';
const DEV_DEFAULT_CRON_SECRET =
  'kist-dev-cron-secret-change-in-production-32chars';
const DEV_DEFAULT_DATABASE_URL = 'postgresql://kist:kist@127.0.0.1:5432/kist';

const rawEnvSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  HOST: z.string().min(1).default('0.0.0.0'),
  NODE_ENV: z.enum(['development', 'production', 'test']).default('development'),
  DATABASE_URL: optionalNonEmptyString(),
  KIST_MODE: z.enum(['single-tenant', 'multi-tenant']).default('single-tenant'),
  APP_URL: z
    .string()
    .url()
    .default('http://localhost:3000')
    .transform((u) => u.replace(/\/+$/, '')),
  SESSION_SECRET: optionalNonEmptyString(),
  CRON_SECRET: optionalNonEmptyString(),
  STORAGE_DRIVER: z.enum(['local', 'gcs', 's3']).default('local'),
  UPLOAD_DIR: z.string().min(1).default('./data/uploads'),
  MAX_UPLOAD_BYTES: z.coerce
    .number()
    .int()
    .positive()
    .default(15 * 1024 * 1024),
  GCS_BUCKET: optionalNonEmptyString(),
  GOOGLE_APPLICATION_CREDENTIALS: optionalNonEmptyString(),
  S3_BUCKET: optionalNonEmptyString(),
  S3_ENDPOINT: optionalNonEmptyString(),
  S3_REGION: z.string().min(1).default('eu-west-2'),
  S3_ACCESS_KEY_ID: optionalNonEmptyString(),
  S3_SECRET_ACCESS_KEY: optionalNonEmptyString(),
  S3_FORCE_PATH_STYLE: boolEnv(false),
  ADMIN_DIST_DIR: optionalNonEmptyString(),
  AUTO_MIGRATE: boolEnv(true),
  INTERNAL_SCHEDULER_ENABLED: boolEnv(true),
  SCHEDULER_INTERVAL_MS: z.coerce.number().int().min(1000).default(60_000),
  WEBHOOK_ALLOW_PRIVATE_URLS: boolEnv(false),
  TRUST_PROXY_HOPS: z.coerce.number().int().min(0).max(10).default(0),
  EMAIL_DRIVER: z
    .enum(['console', 'resend', 'smtp', 'disabled'])
    .default('console'),
  RESEND_API_KEY: optionalNonEmptyString(),
  EMAIL_FROM: z.string().min(1).default('Kist CMS <noreply@kist.local>'),
  SMTP_URL: optionalNonEmptyString(),
  GOOGLE_CLIENT_ID: optionalNonEmptyString(),
  GOOGLE_CLIENT_SECRET: optionalNonEmptyString(),
  DEFAULT_SPACE_SLUG: spaceSlugSchema.default('forth-community-pantry'),
  DEFAULT_SPACE_NAME: z
    .string()
    .trim()
    .min(1)
    .max(120)
    .default('Forth Community Pantry'),
  ADMIN_EMAIL: z.preprocess((val) => {
    if (typeof val === 'string' && val.trim() === '') return undefined;
    return val;
  }, z.string().email().optional()),
  ADMIN_PASSWORD: z.preprocess((val) => {
    if (typeof val === 'string' && val.trim() === '') return undefined;
    return val;
  }, z.string().min(8).max(128).optional()),
  ADMIN_NAME: z.string().trim().min(1).max(120).default('Site Administrator'),
  KIST_SITES_URL: optionalHttpUrl(),
  KIST_SITES_SSO_SECRET: optionalMin32Secret(),
  KIST_SITES_PROVISION_SECRET: optionalMin32Secret(),
});

export interface Env {
  PORT: number;
  HOST: string;
  NODE_ENV: 'development' | 'production' | 'test';
  DATABASE_URL: string;
  KIST_MODE: 'single-tenant' | 'multi-tenant';
  APP_URL: string;
  SESSION_SECRET: string;
  CRON_SECRET: string;
  STORAGE_DRIVER: 'local' | 'gcs' | 's3';
  UPLOAD_DIR: string;
  MAX_UPLOAD_BYTES: number;
  GCS_BUCKET?: string;
  GOOGLE_APPLICATION_CREDENTIALS?: string;
  S3_BUCKET?: string;
  S3_ENDPOINT?: string;
  S3_REGION: string;
  S3_ACCESS_KEY_ID?: string;
  S3_SECRET_ACCESS_KEY?: string;
  S3_FORCE_PATH_STYLE: boolean;
  ADMIN_DIST_DIR?: string;
  AUTO_MIGRATE: boolean;
  INTERNAL_SCHEDULER_ENABLED: boolean;
  SCHEDULER_INTERVAL_MS: number;
  WEBHOOK_ALLOW_PRIVATE_URLS: boolean;
  TRUST_PROXY_HOPS: number;
  EMAIL_DRIVER: 'console' | 'resend' | 'smtp' | 'disabled';
  RESEND_API_KEY?: string;
  EMAIL_FROM: string;
  SMTP_URL?: string;
  GOOGLE_CLIENT_ID?: string;
  GOOGLE_CLIENT_SECRET?: string;
  DEFAULT_SPACE_SLUG: string;
  DEFAULT_SPACE_NAME: string;
  ADMIN_EMAIL?: string;
  ADMIN_PASSWORD?: string;
  ADMIN_NAME: string;
  KIST_SITES_URL?: string;
  KIST_SITES_SSO_SECRET?: string;
  KIST_SITES_PROVISION_SECRET?: string;
}

export function parseEnv(
  source: Record<string, string | undefined> = process.env,
): Env {
  const parsed = rawEnvSchema.parse(source);
  const isProd = parsed.NODE_ENV === 'production';

  const databaseUrl = parsed.DATABASE_URL ?? (isProd ? undefined : DEV_DEFAULT_DATABASE_URL);
  if (!databaseUrl) {
    throw new Error('DATABASE_URL is required in production');
  }

  const sessionSecret =
    parsed.SESSION_SECRET ?? (isProd ? undefined : DEV_DEFAULT_SESSION_SECRET);
  if (!sessionSecret || sessionSecret.length < 32) {
    throw new Error('SESSION_SECRET must be set and at least 32 characters long');
  }

  const cronSecret =
    parsed.CRON_SECRET ?? (isProd ? undefined : DEV_DEFAULT_CRON_SECRET);
  if (!cronSecret || cronSecret.length < 32) {
    throw new Error('CRON_SECRET must be set and at least 32 characters long');
  }

  if (parsed.STORAGE_DRIVER === 'gcs' && !parsed.GCS_BUCKET) {
    throw new Error('GCS_BUCKET is required when STORAGE_DRIVER=gcs');
  }

  if (parsed.STORAGE_DRIVER === 's3') {
    if (!parsed.S3_BUCKET || !parsed.S3_ACCESS_KEY_ID || !parsed.S3_SECRET_ACCESS_KEY) {
      throw new Error(
        'S3_BUCKET, S3_ACCESS_KEY_ID, and S3_SECRET_ACCESS_KEY are required when STORAGE_DRIVER=s3',
      );
    }
  }

  if (parsed.EMAIL_DRIVER === 'resend' && !parsed.RESEND_API_KEY) {
    throw new Error('RESEND_API_KEY is required when EMAIL_DRIVER=resend');
  }

  if (parsed.EMAIL_DRIVER === 'smtp' && !parsed.SMTP_URL) {
    throw new Error('SMTP_URL is required when EMAIL_DRIVER=smtp');
  }

  return {
    ...parsed,
    DATABASE_URL: databaseUrl,
    SESSION_SECRET: sessionSecret,
    CRON_SECRET: cronSecret,
  };
}
