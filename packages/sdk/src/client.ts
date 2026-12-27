import { CairnApiError } from './errors.js';
import { hydrateIncludes } from './hydrate.js';
import { getImageUrl } from './media.js';
import type {
  CairnAsset,
  CairnAssetsResponse,
  CairnClient,
  CairnClientConfig,
  CairnCollectionResponse,
  CairnContentType,
  CairnEntry,
  CairnFieldFilterValue,
  CairnIncludes,
  GetAssetOptions,
  GetAssetsOptions,
  GetEntriesOptions,
  GetEntryOptions,
  ImageTransformOptions,
} from './types.js';

interface SingleEntryEnvelope<TFields> {
  sys: {
    type: 'Entry';
    space: string;
    locale: string;
    preview: boolean;
  };
  item: CairnEntry<TFields>;
  includes: CairnIncludes;
}

interface ContentTypesEnvelope {
  sys: {
    type: 'Array';
    space: string;
  };
  total: number;
  items: CairnContentType[];
}

interface SingleContentTypeEnvelope {
  sys: {
    type: 'ContentType';
    space: string;
  };
  item: CairnContentType;
}

interface SingleAssetEnvelope {
  sys: {
    type: 'Asset';
    space: string;
    locale: string;
  };
  item: CairnAsset;
}

const DEFAULT_TIMEOUT_MS = 10_000;

function requireNonEmptyString(value: unknown, fieldName: string): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new TypeError(`CairnClientConfig.${fieldName} must be a non-empty string`);
  }
  return value.trim();
}

function appendFilters(
  params: URLSearchParams,
  filters: Record<string, CairnFieldFilterValue> | undefined,
): void {
  if (!filters || typeof filters !== 'object') {
    return;
  }

  for (const [fieldId, filterValue] of Object.entries(filters)) {
    if (filterValue === undefined || filterValue === null) {
      continue;
    }

    if (
      typeof filterValue === 'string' ||
      typeof filterValue === 'number' ||
      typeof filterValue === 'boolean'
    ) {
      params.append(`fields.${fieldId}`, String(filterValue));
      continue;
    }

    if (Array.isArray(filterValue)) {
      params.append(`fields.${fieldId}[in]`, filterValue.map(String).join(','));
      continue;
    }

    if (typeof filterValue === 'object') {
      for (const [op, opValue] of Object.entries(filterValue)) {
        if (opValue === undefined || opValue === null) {
          continue;
        }
        if (op === 'in' && Array.isArray(opValue)) {
          params.append(`fields.${fieldId}[in]`, opValue.map(String).join(','));
        } else {
          params.append(`fields.${fieldId}[${op}]`, String(opValue));
        }
      }
    }
  }
}

function parseRetryAfter(headerValue: string | null): number | undefined {
  if (!headerValue) return undefined;
  const trimmed = headerValue.trim();
  if (/^\d+$/.test(trimmed)) {
    const parsed = Number.parseInt(trimmed, 10);
    return Number.isFinite(parsed) ? parsed : undefined;
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, Math.ceil((parsedDate - Date.now()) / 1000));
  }
  return undefined;
}

function isErrorEnvelope(
  body: unknown,
): body is { error: { code: string; message: string; details?: unknown } } {
  if (!body || typeof body !== 'object') return false;
  const err = (body as { error?: unknown }).error;
  if (!err || typeof err !== 'object') return false;
  return (
    typeof (err as { code?: unknown }).code === 'string' &&
    typeof (err as { message?: unknown }).message === 'string'
  );
}

/**
 * Creates a zero-dependency Cairn CMS Delivery & Preview API client.
 */
export function createCairnClient(config: CairnClientConfig): CairnClient {
  if (!config || typeof config !== 'object') {
    throw new TypeError('createCairnClient requires a configuration object');
  }

  const baseUrl = requireNonEmptyString(config.baseUrl, 'baseUrl').replace(/\/+$/, '');
  const space = requireNonEmptyString(config.space, 'space');
  const hasApiKey = config.apiKey !== undefined;
  const apiKey = requireNonEmptyString(
    hasApiKey ? config.apiKey : config.accessToken,
    hasApiKey ? 'apiKey' : 'accessToken',
  );
  const defaultPreview = Boolean(config.preview);
  const defaultLocale =
    typeof config.defaultLocale === 'string' && config.defaultLocale.trim().length > 0
      ? config.defaultLocale.trim()
      : undefined;
  const timeoutMs =
    typeof config.timeoutMs === 'number' && Number.isFinite(config.timeoutMs) && config.timeoutMs >= 0
      ? config.timeoutMs
      : DEFAULT_TIMEOUT_MS;
  const fetchImpl = config.fetch ?? globalThis.fetch;

  if (typeof fetchImpl !== 'function') {
    throw new TypeError('No fetch implementation available; pass config.fetch explicitly');
  }

  const customHeaders: Record<string, string> = config.headers ? { ...config.headers } : {};

  function encodePathSegment(raw: unknown, paramName: string): string {
    const value = requireNonEmptyString(raw, paramName);
    if (value === '.' || value === '..') {
      throw new TypeError(`${paramName} must not be a dot path segment ("." or "..")`);
    }
    return encodeURIComponent(value);
  }

  const encodedSpace = encodePathSegment(space, 'space');

  async function requestJson<T>(
    path: string,
    params?: URLSearchParams,
    signal?: AbortSignal,
    allow404 = false,
  ): Promise<T | null> {
    const query = params && params.toString().length > 0 ? `?${params.toString()}` : '';
    const url = `${baseUrl}/api/v1/spaces/${encodedSpace}${path}${query}`;

    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...customHeaders,
      Authorization: `Bearer ${apiKey}`,
    };

    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onExternalAbort: (() => void) | undefined;

    if (signal) {
      if (signal.aborted) {
        controller.abort(signal.reason);
      } else {
        onExternalAbort = () => controller.abort(signal.reason);
        signal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    if (timeoutMs > 0) {
      timer = setTimeout(() => {
        const timeoutErr = new Error(`Cairn API request timed out after ${timeoutMs}ms`);
        timeoutErr.name = 'TimeoutError';
        controller.abort(timeoutErr);
      }, timeoutMs);
    }

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
    } finally {
      if (timer !== undefined) {
        clearTimeout(timer);
      }
      if (signal && onExternalAbort) {
        signal.removeEventListener('abort', onExternalAbort);
      }
    }

    if (allow404 && response.status === 404) {
      return null;
    }

    if (!response.ok) {
      const retryAfter = parseRetryAfter(response.headers.get('retry-after'));
      let parsedBody: unknown = undefined;
      try {
        parsedBody = await response.json();
      } catch {
        // Non-JSON error body
      }

      if (isErrorEnvelope(parsedBody)) {
        throw new CairnApiError(parsedBody.error.message, {
          status: response.status,
          code: parsedBody.error.code,
          details: parsedBody.error.details,
          retryAfter,
        });
      }

      throw new CairnApiError(
        response.statusText || `HTTP ${response.status}`,
        {
          status: response.status,
          code: 'HTTP_ERROR',
          retryAfter,
        },
      );
    }

    return (await response.json()) as T;
  }

  function buildEntryParams(options?: GetEntryOptions): URLSearchParams {
    const params = new URLSearchParams();
    const locale = options?.locale ?? defaultLocale;
    if (locale) {
      params.set('locale', locale);
    }
    const preview = options?.preview ?? defaultPreview;
    if (preview) {
      params.set('preview', '1');
    }
    if (options?.include !== undefined) {
      params.set('include', String(options.include));
    }
    return params;
  }

  async function getEntries<TFields = Record<string, unknown>>(
    contentTypeOrOptions?: string | GetEntriesOptions,
    maybeOptions?: Omit<GetEntriesOptions, 'contentType'>,
  ): Promise<CairnCollectionResponse<CairnEntry<TFields>>> {
    let options: GetEntriesOptions;
    if (typeof contentTypeOrOptions === 'string') {
      options = { ...maybeOptions, contentType: contentTypeOrOptions };
    } else {
      options = contentTypeOrOptions ?? {};
    }

    const params = buildEntryParams(options);

    if (options.contentType && options.contentType.trim().length > 0) {
      params.set('content_type', options.contentType.trim());
    }
    if (options.q && options.q.trim().length > 0) {
      params.set('q', options.q.trim());
    }
    if (options.order && options.order.trim().length > 0) {
      params.set('order', options.order.trim());
    }
    if (typeof options.limit === 'number' && Number.isFinite(options.limit)) {
      params.set('limit', String(options.limit));
    }
    if (typeof options.skip === 'number' && Number.isFinite(options.skip)) {
      params.set('skip', String(options.skip));
    }

    appendFilters(params, options.filters);

    const envelope = (await requestJson<CairnCollectionResponse<CairnEntry<TFields>>>(
      '/entries',
      params,
      options.signal,
      false,
    ))!;

    const shouldHydrate = options.hydrate !== false && options.include !== 0;
    const maxDepth = options.include ?? 1;

    if (!shouldHydrate) {
      return envelope;
    }

    return {
      ...envelope,
      items: hydrateIncludes(envelope.items, envelope.includes, maxDepth),
    };
  }

  async function fetchSingleEntry<TFields>(
    path: string,
    options?: GetEntryOptions,
  ): Promise<CairnEntry<TFields> | null> {
    const params = buildEntryParams(options);
    const envelope = await requestJson<SingleEntryEnvelope<TFields>>(
      path,
      params,
      options?.signal,
      true,
    );

    if (!envelope) {
      return null;
    }

    const shouldHydrate = options?.hydrate !== false && options?.include !== 0;
    const maxDepth = options?.include ?? 1;

    return shouldHydrate
      ? hydrateIncludes(envelope.item, envelope.includes, maxDepth)
      : envelope.item;
  }

  const client: CairnClient = {
    getEntries,

    async getEntry<TFields = Record<string, unknown>>(
      id: string,
      options?: GetEntryOptions,
    ): Promise<CairnEntry<TFields> | null> {
      return fetchSingleEntry<TFields>(`/entries/${encodePathSegment(id, 'id')}`, options);
    },

    async getEntryBySlug<TFields = Record<string, unknown>>(
      contentType: string,
      slug: string,
      options?: GetEntryOptions,
    ): Promise<CairnEntry<TFields> | null> {
      return fetchSingleEntry<TFields>(
        `/by-slug/${encodePathSegment(contentType, 'contentType')}/${encodePathSegment(slug, 'slug')}`,
        options,
      );
    },

    async getSingleton<TFields = Record<string, unknown>>(
      apiId: string,
      options?: GetEntryOptions,
    ): Promise<CairnEntry<TFields> | null> {
      return fetchSingleEntry<TFields>(`/singletons/${encodePathSegment(apiId, 'apiId')}`, options);
    },

    async getContentTypes(options?: { signal?: AbortSignal }): Promise<CairnContentType[]> {
      const envelope = (await requestJson<ContentTypesEnvelope>(
        '/content-types',
        undefined,
        options?.signal,
        false,
      ))!;
      return envelope.items;
    },

    async getContentType(
      apiId: string,
      options?: { signal?: AbortSignal },
    ): Promise<CairnContentType | null> {
      const envelope = await requestJson<SingleContentTypeEnvelope>(
        `/content-types/${encodePathSegment(apiId, 'apiId')}`,
        undefined,
        options?.signal,
        true,
      );
      return envelope ? envelope.item : null;
    },

    async getAssets(options?: GetAssetsOptions): Promise<CairnAssetsResponse> {
      const params = new URLSearchParams();
      const locale = options?.locale ?? defaultLocale;
      if (locale) {
        params.set('locale', locale);
      }
      if (options?.mimeType && options.mimeType.trim().length > 0) {
        params.set('mimeType', options.mimeType.trim());
      }
      if (options?.q && options.q.trim().length > 0) {
        params.set('q', options.q.trim());
      }
      if (typeof options?.limit === 'number' && Number.isFinite(options.limit)) {
        params.set('limit', String(options.limit));
      }
      if (typeof options?.skip === 'number' && Number.isFinite(options.skip)) {
        params.set('skip', String(options.skip));
      }

      return (await requestJson<CairnAssetsResponse>(
        '/assets',
        params,
        options?.signal,
        false,
      ))!;
    },

    async getAsset(
      assetId: string,
      options?: GetAssetOptions,
    ): Promise<CairnAsset | null> {
      const params = new URLSearchParams();
      const locale = options?.locale ?? defaultLocale;
      if (locale) {
        params.set('locale', locale);
      }
      const envelope = await requestJson<SingleAssetEnvelope>(
        `/assets/${encodePathSegment(assetId, 'assetId')}`,
        params,
        options?.signal,
        true,
      );
      return envelope ? envelope.item : null;
    },

    getImageUrl(
      assetOrUrl: CairnAsset | string,
      transforms?: ImageTransformOptions,
    ): string {
      return getImageUrl(assetOrUrl, transforms, baseUrl);
    },

    withPreview(previewKey?: string): CairnClient {
      return createCairnClient({
        baseUrl,
        space,
        apiKey: previewKey !== undefined ? previewKey : apiKey,
        preview: true,
        defaultLocale,
        fetch: fetchImpl,
        timeoutMs,
        headers: { ...customHeaders },
      });
    },
  };

  return client;
}
