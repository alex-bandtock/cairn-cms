import {
  CairnApiError,
  createCairnClient,
  getImageUrl,
  renderRichTextToHtml,
  type CairnAsset,
  type CairnClient,
  type CairnEntry,
  type ImageTransformOptions,
  type RichTextDocument,
} from '@cairn-cms/sdk';
import type { SiteLocale } from './types';

function readEnv(key: string): string | undefined {
  const runtimeVal = typeof process !== 'undefined' ? process.env[key] : undefined;
  if (runtimeVal !== undefined && runtimeVal.trim() !== '') {
    return runtimeVal.trim();
  }
  const viteEnv = (import.meta.env as Record<string, string | undefined>)[key];
  return viteEnv && viteEnv.trim() !== '' ? viteEnv.trim() : undefined;
}

export interface RequestContext {
  client: CairnClient | null;
  locale: SiteLocale;
  preview: boolean;
  previewWarning: string | null;
  configError: string | null;
  cairnUrl: string;
  publicUrl: string;
  space: string;
  url: URL;
}

export function getRequestContext(
  request: Request,
  responseHeaders?: Headers,
): RequestContext {
  const url = new URL(request.url);
  const previewParam = url.searchParams.get('preview');
  const previewRequested = previewParam === '1' || previewParam === 'true';
  const locale: SiteLocale = url.searchParams.get('lang') === 'gd' ? 'gd' : 'en-GB';

  const cairnUrl = (readEnv('CAIRN_URL') ?? 'http://localhost:3000').replace(/\/+$/, '');
  const publicUrl = (readEnv('CAIRN_PUBLIC_URL') ?? cairnUrl).replace(/\/+$/, '');
  const space = readEnv('CAIRN_SPACE') ?? 'forth-community-pantry';
  const deliveryKey = readEnv('CAIRN_DELIVERY_KEY');
  const previewKey = readEnv('CAIRN_PREVIEW_KEY');

  let previewWarning: string | null = null;
  let configError: string | null = null;
  let client: CairnClient | null = null;

  if (previewRequested) {
    responseHeaders?.set('Cache-Control', 'no-store');
    if (previewKey) {
      client = createCairnClient({
        baseUrl: cairnUrl,
        space,
        apiKey: previewKey,
        preview: true,
        defaultLocale: locale,
      });
    } else {
      previewWarning =
        'Preview mode was requested (?preview=1), but CAIRN_PREVIEW_KEY is not configured.';
      if (deliveryKey) {
        client = createCairnClient({
          baseUrl: cairnUrl,
          space,
          apiKey: deliveryKey,
          preview: false,
          defaultLocale: locale,
        });
      }
    }
  } else {
    responseHeaders?.set('Cache-Control', 'public, max-age=30, stale-while-revalidate=120');
    if (deliveryKey) {
      client = createCairnClient({
        baseUrl: cairnUrl,
        space,
        apiKey: deliveryKey,
        preview: false,
        defaultLocale: locale,
      });
    }
  }

  if (!client) {
    configError =
      'Cairn CMS is not connected yet (CAIRN_DELIVERY_KEY is not set). Seed the database with pnpm db:seed and configure .env to load live charity content.';
  }

  return {
    client,
    locale,
    preview: previewRequested,
    previewWarning,
    configError,
    cairnUrl,
    publicUrl,
    space,
    url,
  };
}

export interface SafeQueryResult<T> {
  data: T;
  error: string | null;
}

export async function safeQuery<T>(
  fn: () => Promise<T>,
  fallback: T,
): Promise<SafeQueryResult<T>> {
  try {
    const data = await fn();
    return { data, error: null };
  } catch (err) {
    if (err instanceof CairnApiError) {
      if (err.status === 404) {
        return { data: fallback, error: null };
      }
      return {
        data: fallback,
        error: `Cairn API error (${err.status} ${err.code}): ${err.message}`,
      };
    }
    return {
      data: fallback,
      error: `Unable to reach Cairn CMS API: ${err instanceof Error ? err.message : String(err)}`,
    };
  }
}

export function isHydratedAsset(value: unknown): value is CairnAsset {
  return (
    typeof value === 'object' &&
    value !== null &&
    'url' in value &&
    typeof (value as { url?: unknown }).url === 'string' &&
    'sys' in value
  );
}

export function isHydratedEntry<T>(
  value: CairnEntry<T> | { _type: 'entry'; id: string } | null | undefined,
): value is CairnEntry<T> {
  return (
    typeof value === 'object' &&
    value !== null &&
    'fields' in value &&
    'sys' in value
  );
}

export function resolveImageUrl(
  asset: CairnAsset,
  ctx: Pick<RequestContext, 'publicUrl'>,
  transforms?: ImageTransformOptions,
): string {
  return getImageUrl(asset, transforms, ctx.publicUrl);
}

/**
 * Resolves a raw media URL with zero transform query parameters.
 * Mandatory for non-raster assets such as application/pdf documents.
 */
export function resolveFileUrl(
  asset: CairnAsset,
  ctx: Pick<RequestContext, 'publicUrl'>,
): string {
  return getImageUrl(asset, undefined, ctx.publicUrl);
}

export function renderRichText(
  doc: RichTextDocument | null | undefined,
  ctx: Pick<RequestContext, 'publicUrl'>,
  headingLevelOffset = 0,
): string {
  return renderRichTextToHtml(doc, {
    headingLevelOffset,
    imageBaseUrl: ctx.publicUrl,
    imageTransform: { width: 960, format: 'webp', quality: 82 },
  });
}

function normalizeRelativePath(pathname: string): string {
  return '/' + pathname.replace(/^\/+/, '');
}

export function buildPageUrl(
  pathname: string,
  ctx: Pick<RequestContext, 'locale' | 'preview'>,
): string {
  const safePath = normalizeRelativePath(pathname);
  const params = new URLSearchParams();
  if (ctx.locale === 'gd') {
    params.set('lang', 'gd');
  }
  if (ctx.preview) {
    params.set('preview', '1');
  }
  const qs = params.toString();
  return qs.length > 0 ? `${safePath}?${qs}` : safePath;
}

export function buildLocaleToggleUrl(currentUrl: URL, targetLocale: SiteLocale): string {
  const safePath = normalizeRelativePath(currentUrl.pathname);
  const params = new URLSearchParams(currentUrl.searchParams);
  if (targetLocale === 'gd') {
    params.set('lang', 'gd');
  } else {
    params.delete('lang');
  }
  const qs = params.toString();
  return qs.length > 0 ? `${safePath}?${qs}` : safePath;
}

export function buildExitPreviewUrl(currentUrl: URL): string {
  const safePath = normalizeRelativePath(currentUrl.pathname);
  const params = new URLSearchParams(currentUrl.searchParams);
  params.delete('preview');
  const qs = params.toString();
  return qs.length > 0 ? `${safePath}?${qs}` : safePath;
}

export function formatGbp(amount: number): string {
  return new Intl.NumberFormat('en-GB', {
    style: 'currency',
    currency: 'GBP',
    maximumFractionDigits: 0,
  }).format(amount);
}

export function formatUkDateTime(iso: string, locale: SiteLocale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'long',
    timeStyle: 'short',
    timeZone: 'Europe/London',
  }).format(date);
}

export function formatUkDate(isoOrDateOnly: string, locale: SiteLocale): string {
  const normalized = /^\d{4}-\d{2}-\d{2}$/.test(isoOrDateOnly)
    ? `${isoOrDateOnly}T12:00:00Z`
    : isoOrDateOnly;
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) return isoOrDateOnly;
  return new Intl.DateTimeFormat(locale, {
    dateStyle: 'long',
    timeZone: 'Europe/London',
  }).format(date);
}

export function formatTimeOnly(iso: string, locale: SiteLocale): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat(locale, {
    timeStyle: 'short',
    timeZone: 'Europe/London',
  }).format(date);
}

export function formatFileSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return 'PDF';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${Math.max(1, Math.round(bytes / 1024))} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

export function isSafeExternalUrl(raw?: string | null): boolean {
  if (typeof raw !== 'string' || raw.trim().length === 0) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'https:' || parsed.protocol === 'http:';
  } catch {
    return false;
  }
}
