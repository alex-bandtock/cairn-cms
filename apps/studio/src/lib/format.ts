import type { FieldType } from '@cairn-cms/shared';

export const FIELD_TYPE_LABELS: Record<FieldType, string> = {
  short_text: 'Short Text',
  long_text: 'Long Text',
  rich_text: 'Rich Text',
  number: 'Number',
  boolean: 'Boolean',
  datetime: 'Date / DateTime',
  media: 'Media Asset',
  reference: 'Reference',
  select: 'Select / Enum',
  slug: 'Slug',
  url_email: 'URL / Email',
  json: 'JSON',
};

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB'];
  let idx = 0;
  let value = bytes;
  while (value >= 1024 && idx < units.length - 1) {
    value /= 1024;
    idx += 1;
  }
  return `${value >= 100 || idx === 0 ? Math.round(value) : value.toFixed(1)} ${units[idx]}`;
}

export function formatDateTime(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeStyle: 'short',
      timeZone: 'Europe/London',
    }).format(d);
  } catch {
    return d.toLocaleString('en-GB');
  }
}

export function formatDate(iso: string | null | undefined): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  try {
    return new Intl.DateTimeFormat('en-GB', {
      dateStyle: 'medium',
      timeZone: 'Europe/London',
    }).format(d);
  } catch {
    return d.toLocaleDateString('en-GB');
  }
}

export function toSnakeCaseApiId(input: string): string {
  const cleaned = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .replace(/_+/g, '_');

  if (!cleaned) return '';
  const startsLetter = /^[a-z]/.test(cleaned) ? cleaned : `t_${cleaned}`;
  return startsLetter.slice(0, 64).replace(/_+$/, '');
}

export function toFieldId(input: string): string {
  const words = input
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);

  if (words.length === 0) return '';
  const camel = words
    .map((word, idx) => {
      const lower = word.toLowerCase();
      return idx === 0 ? lower : lower.charAt(0).toUpperCase() + lower.slice(1);
    })
    .join('');

  const safe = /^[a-zA-Z]/.test(camel) ? camel : `f_${camel}`;
  return safe.slice(0, 64);
}

/**
 * Matches backend apps/api/src/content/validator.ts isSafeRichTextUri allowlist.
 */
export function isSafeRichTextUri(raw: string, allowMailtoAndTel = true): boolean {
  const trimmed = raw.trim();
  if (!trimmed) return false;
  if (/[\x00-\x1f\x7f\\]/.test(trimmed)) return false;

  if (trimmed.startsWith('/')) {
    return !trimmed.startsWith('//');
  }
  if (trimmed.startsWith('#') || trimmed.startsWith('?')) {
    return true;
  }

  try {
    const parsed = new URL(trimmed);
    const allowed = allowMailtoAndTel
      ? new Set(['http:', 'https:', 'mailto:', 'tel:'])
      : new Set(['http:', 'https:']);
    return allowed.has(parsed.protocol);
  } catch {
    return false;
  }
}

export function isSafeExternalUrl(raw: string | null | undefined): boolean {
  if (!raw) return false;
  try {
    const parsed = new URL(raw.trim());
    return parsed.protocol === 'http:' || parsed.protocol === 'https:';
  } catch {
    return false;
  }
}

export function isSafeRedirectPath(raw: string | null | undefined): string {
  if (!raw || typeof raw !== 'string') return '/';
  if (/[\x00-\x1f\x7f\\]/.test(raw)) {
    return '/';
  }
  const trimmed = raw.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//')) {
    return '/';
  }
  try {
    const parsed = new URL(trimmed, 'http://cairn.local');
    if (
      parsed.origin !== 'http://cairn.local' ||
      !parsed.pathname.startsWith('/') ||
      parsed.pathname.startsWith('//')
    ) {
      return '/';
    }
    return `${parsed.pathname}${parsed.search}${parsed.hash}`;
  } catch {
    return '/';
  }
}

export function mimeMatchesAllowed(mimeType: string, allowed?: readonly string[]): boolean {
  if (!allowed || allowed.length === 0) return true;
  const lower = mimeType.toLowerCase();
  return allowed.some((rule) => {
    const r = rule.toLowerCase().trim();
    if (r === '*' || r === '*/*') return true;
    if (r.endsWith('/*')) {
      return lower.startsWith(r.slice(0, -1));
    }
    return lower === r;
  });
}

export function isRasterImageMime(mimeType: string): boolean {
  const lower = mimeType.toLowerCase();
  return (
    lower === 'image/jpeg' ||
    lower === 'image/png' ||
    lower === 'image/webp' ||
    lower === 'image/avif' ||
    lower === 'image/gif'
  );
}

export function buildPreviewUrl(
  previewBaseUrl: string | null | undefined,
  contentTypeApiId: string,
  slug: string | null | undefined,
  activeLocale: string,
  defaultLocale: string,
): string | null {
  if (!previewBaseUrl || !isSafeExternalUrl(previewBaseUrl)) return null;
  const base = previewBaseUrl.replace(/\/+$/, '');
  let routePath = '/';
  switch (contentTypeApiId) {
    case 'news_story':
      routePath = slug ? `/news/${encodeURIComponent(slug)}` : '/news';
      break;
    case 'event':
      routePath = slug ? `/events/${encodeURIComponent(slug)}` : '/events';
      break;
    case 'fundraising_appeal':
      routePath = '/appeals';
      break;
    case 'support_service':
      routePath = '/services';
      break;
    case 'team_member':
    case 'policy_document':
      routePath = '/about';
      break;
    case 'org_profile':
    default:
      routePath = '/';
      break;
  }

  const params = new URLSearchParams({ preview: '1' });
  if (activeLocale && activeLocale !== defaultLocale) {
    params.set('lang', activeLocale);
  }
  return `${base}${routePath}?${params.toString()}`;
}
