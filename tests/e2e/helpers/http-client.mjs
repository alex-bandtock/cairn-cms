/**
 * Opaque-box HTTP clients (Admin cookie+CSRF client & stateless Delivery/Preview client),
 * CookieJar, contract assertions, and response extractors for Cairn CMS E2E tests.
 */

import assert from 'node:assert/strict';
import { getConfig, normalizeBaseUrl } from './config.mjs';

const MUTATING_METHODS = new Set(['POST', 'PATCH', 'PUT', 'DELETE']);

const INTERNAL_LEAK_PATTERNS = [
  /\bat\s+(?:async\s+)?[\w$.<>]+\s+\([^)]+\.(?:ts|js|mjs|cjs):\d+:\d+\)/,
  /node_modules\/(?:drizzle-orm|pg|hono|postgres)/i,
  /syntax error at or near\s+"/i,
  /relation "[^"]+" does not exist/i,
  /"password_?[hH]ash"\s*:/,
];

/**
 * Parse a single `Set-Cookie` header string into structured cookie metadata.
 * @param {string} rawHeader
 */
function parseSetCookieHeader(rawHeader) {
  const parts = String(rawHeader)
    .split(';')
    .map((p) => p.trim())
    .filter(Boolean);

  if (parts.length === 0) return null;

  const firstEq = parts[0].indexOf('=');
  if (firstEq <= 0) return null;

  const name = parts[0].slice(0, firstEq).trim();
  const value = parts[0].slice(firstEq + 1).trim();

  const meta = {
    name,
    value,
    httpOnly: false,
    secure: false,
    sameSite: null,
    path: '/',
    maxAge: null,
    expires: null,
    raw: rawHeader,
  };

  for (let i = 1; i < parts.length; i += 1) {
    const part = parts[i];
    const eq = part.indexOf('=');
    const attrName = (eq === -1 ? part : part.slice(0, eq)).trim().toLowerCase();
    const attrVal = eq === -1 ? '' : part.slice(eq + 1).trim();

    if (attrName === 'httponly') {
      meta.httpOnly = true;
    } else if (attrName === 'secure') {
      meta.secure = true;
    } else if (attrName === 'samesite') {
      meta.sameSite = attrVal;
    } else if (attrName === 'path') {
      meta.path = attrVal || '/';
    } else if (attrName === 'max-age') {
      const parsed = Number.parseInt(attrVal, 10);
      if (!Number.isNaN(parsed)) meta.maxAge = parsed;
    } else if (attrName === 'expires') {
      const d = new Date(attrVal);
      if (!Number.isNaN(d.getTime())) meta.expires = d;
    }
  }

  return meta;
}

/**
 * Stateful HTTP cookie jar using Node 22 `Headers.prototype.getSetCookie()`.
 */
export class CookieJar {
  constructor() {
    /** @type {Map<string, ReturnType<typeof parseSetCookieHeader>>} */
    this._cookies = new Map();
  }

  /**
   * Ingest `Set-Cookie` headers from a Fetch `Response`.
   * @param {Response} response
   * @returns {string[]}
   */
  ingestFromResponse(response) {
    const rawList =
      typeof response.headers.getSetCookie === 'function'
        ? response.headers.getSetCookie()
        : response.headers.get('set-cookie')
          ? [response.headers.get('set-cookie')]
          : [];

    for (const raw of rawList) {
      this.ingestSetCookieHeader(raw);
    }
    return rawList;
  }

  /**
   * Parse and apply a single `Set-Cookie` header string.
   * Removes cookies whose `Max-Age <= 0` or `Expires` is in the past.
   * @param {string} rawHeader
   */
  ingestSetCookieHeader(rawHeader) {
    const parsed = parseSetCookieHeader(rawHeader);
    if (!parsed) return;

    const expiredByMaxAge = parsed.maxAge !== null && parsed.maxAge <= 0;
    const expiredByDate = parsed.expires !== null && parsed.expires.getTime() <= Date.now();

    if (expiredByMaxAge || expiredByDate) {
      this._cookies.delete(parsed.name);
      return;
    }

    this._cookies.set(parsed.name, parsed);
  }

  /**
   * Format stored cookies as a `Cookie` request header value.
   * @returns {string}
   */
  headerValue() {
    const now = Date.now();
    const pairs = [];
    for (const [name, meta] of this._cookies.entries()) {
      if (meta.expires && meta.expires.getTime() <= now) {
        this._cookies.delete(name);
        continue;
      }
      pairs.push(`${name}=${meta.value}`);
    }
    return pairs.join('; ');
  }

  /**
   * Get cookie value by name.
   * @param {string} name
   * @returns {string | undefined}
   */
  get(name) {
    return this._cookies.get(name)?.value;
  }

  /**
   * Get parsed cookie metadata (`httpOnly`, `sameSite`, `path`, `secure`, `maxAge`, `expires`, `raw`).
   * @param {string} name
   */
  getMeta(name) {
    const entry = this._cookies.get(name);
    return entry ? { ...entry } : null;
  }

  /**
   * Manually set a raw cookie value (e.g. for forged/revoked cookie tests).
   * @param {string} name
   * @param {string} value
   */
  setRaw(name, value) {
    this._cookies.set(name, {
      name,
      value: String(value),
      httpOnly: false,
      secure: false,
      sameSite: null,
      path: '/',
      maxAge: null,
      expires: null,
      raw: `${name}=${value}`,
    });
  }

  /**
   * Remove a single cookie by name.
   * @param {string} name
   */
  delete(name) {
    this._cookies.delete(name);
  }

  /**
   * Remove all stored cookies.
   */
  clear() {
    this._cookies.clear();
  }
}

/**
 * Build a full URL from a base URL, path (or absolute URL), and optional query object.
 * @param {string} baseUrl
 * @param {string} pathOrUrl
 * @param {Record<string, unknown> | URLSearchParams} [query]
 * @returns {string}
 */
function buildRequestUrl(baseUrl, pathOrUrl, query) {
  let fullUrl;
  if (/^https?:\/\//i.test(pathOrUrl)) {
    fullUrl = pathOrUrl;
  } else {
    const prefix = normalizeBaseUrl(baseUrl);
    const cleanPath = pathOrUrl.startsWith('/') ? pathOrUrl : `/${pathOrUrl}`;
    fullUrl = `${prefix}${cleanPath}`;
  }

  if (!query) return fullUrl;

  const url = new URL(fullUrl);
  if (query instanceof URLSearchParams) {
    for (const [k, v] of query.entries()) {
      url.searchParams.append(k, v);
    }
  } else if (typeof query === 'object') {
    for (const [k, v] of Object.entries(query)) {
      if (v === undefined || v === null) continue;
      if (Array.isArray(v)) {
        for (const item of v) {
          if (item !== undefined && item !== null) {
            url.searchParams.append(k, String(item));
          }
        }
      } else {
        url.searchParams.set(k, String(v));
      }
    }
  }
  return url.toString();
}

/**
 * Check whether a headers object already contains a header name (case-insensitive).
 * @param {Record<string, string>} headers
 * @param {string} targetName
 * @returns {boolean}
 */
function hasHeaderCI(headers, targetName) {
  const lower = targetName.toLowerCase();
  return Object.keys(headers).some((k) => k.toLowerCase() === lower);
}

/**
 * Execute an HTTP request and normalize the response into a structured envelope.
 */
async function executeHttpRequest({
  method,
  url,
  headers,
  body,
  timeoutMs,
  redirect = 'follow',
  jar = null,
}) {
  const startedAt = Date.now();
  const response = await fetch(url, {
    method,
    headers,
    body,
    redirect,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const durationMs = Date.now() - startedAt;

  const setCookies = jar
    ? jar.ingestFromResponse(response)
    : typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : response.headers.get('set-cookie')
        ? [response.headers.get('set-cookie')]
        : [];

  const arrayBuffer = await response.arrayBuffer();
  const buffer = Buffer.from(arrayBuffer);
  const rawText = buffer.toString('utf8');
  const contentType = response.headers.get('content-type') || '';

  let parsedJson = null;
  if (contentType.toLowerCase().includes('json') && rawText.trim().length > 0) {
    try {
      parsedJson = JSON.parse(rawText);
    } catch {
      parsedJson = null;
    }
  }

  return {
    status: response.status,
    ok: response.ok,
    method,
    url,
    headers: response.headers,
    setCookies,
    rawText,
    json: parsedJson,
    data: parsedJson,
    buffer,
    durationMs,
  };
}

/**
 * Create a stateful Admin HTTP client with CookieJar and configurable CSRF mode.
 *
 * @param {string} [baseUrl]
 * @param {{
 *   csrfMode?: 'header' | 'origin' | 'referer' | 'none',
 *   origin?: string,
 *   timeoutMs?: number,
 *   jar?: CookieJar,
 * }} [options]
 */
export function createAdminClient(baseUrl, options = {}) {
  const cfg = getConfig();
  const resolvedBase = normalizeBaseUrl(baseUrl || cfg.baseUrl);
  const defaultCsrfMode = options.csrfMode ?? 'header';
  const defaultOrigin = normalizeBaseUrl(options.origin || resolvedBase);
  const defaultTimeoutMs = options.timeoutMs ?? cfg.httpTimeoutMs;
  const jar = options.jar instanceof CookieJar ? options.jar : new CookieJar();

  async function request(method, pathOrUrl, opts = {}) {
    const upperMethod = method.toUpperCase();
    const url = buildRequestUrl(resolvedBase, pathOrUrl, opts.query);
    const headers = { ...(opts.headers || {}) };

    if (!hasHeaderCI(headers, 'cookie')) {
      const cookieVal = jar.headerValue();
      if (cookieVal) {
        headers.Cookie = cookieVal;
      }
    }

    if (MUTATING_METHODS.has(upperMethod)) {
      const effectiveCsrf = opts.csrf ?? defaultCsrfMode;
      const effectiveOrigin = normalizeBaseUrl(opts.origin ?? defaultOrigin);
      if (effectiveCsrf === 'header') {
        if (!hasHeaderCI(headers, 'x-cairn-csrf')) {
          headers['X-Cairn-CSRF'] = '1';
        }
      } else if (effectiveCsrf === 'origin') {
        if (!hasHeaderCI(headers, 'origin') && effectiveOrigin) {
          headers.Origin = effectiveOrigin;
        }
      } else if (effectiveCsrf === 'referer') {
        if (!hasHeaderCI(headers, 'referer') && effectiveOrigin) {
          headers.Referer = `${effectiveOrigin}/entries`;
        }
      } else if (effectiveCsrf === 'none') {
        // Deliberately send no CSRF header, Origin, or Referer
      } else {
        throw new Error(`Unsupported csrfMode: ${effectiveCsrf}`);
      }
    }

    let body = opts.body;
    if (opts.json !== undefined) {
      if (!hasHeaderCI(headers, 'content-type')) {
        headers['Content-Type'] = 'application/json';
      }
      body = JSON.stringify(opts.json);
    }

    return executeHttpRequest({
      method: upperMethod,
      url,
      headers,
      body,
      timeoutMs: opts.timeoutMs ?? defaultTimeoutMs,
      redirect: opts.redirect ?? 'follow',
      jar,
    });
  }

  /**
   * Multipart file upload preserving Cookie and CSRF headers without overriding boundary.
   */
  async function upload(pathOrUrl, fileSpec = {}, opts = {}) {
    const formData = new FormData();
    const { buffer, filename = 'upload.bin', mimeType = 'application/octet-stream', fields = {}, fieldName = 'file' } =
      fileSpec;

    for (const [k, v] of Object.entries(fields)) {
      if (v === undefined || v === null) continue;
      formData.append(k, String(v));
    }

    if (buffer !== undefined && buffer !== null) {
      const blob = new Blob([buffer], { type: mimeType });
      formData.append(fieldName, blob, filename);
    }

    return request('POST', pathOrUrl, {
      ...opts,
      body: formData,
    });
  }

  function cloneAnonymous(overrideOpts = {}) {
    return createAdminClient(resolvedBase, {
      csrfMode: defaultCsrfMode,
      origin: defaultOrigin,
      timeoutMs: defaultTimeoutMs,
      ...overrideOpts,
      jar: new CookieJar(),
    });
  }

  return {
    baseUrl: resolvedBase,
    jar,
    csrfMode: defaultCsrfMode,
    origin: defaultOrigin,
    request,
    get: (pathOrUrl, opts = {}) => request('GET', pathOrUrl, opts),
    post: (pathOrUrl, opts = {}) => request('POST', pathOrUrl, opts),
    patch: (pathOrUrl, opts = {}) => request('PATCH', pathOrUrl, opts),
    put: (pathOrUrl, opts = {}) => request('PUT', pathOrUrl, opts),
    delete: (pathOrUrl, opts = {}) => request('DELETE', pathOrUrl, opts),
    upload,
    cloneAnonymous,
  };
}

/**
 * Create a stateless Delivery / Preview REST API client (`/api/v1/*`).
 *
 * @param {string} [baseUrl]
 * @param {string} [apiKey]
 * @param {{ authMode?: 'bearer' | 'query' | 'none', timeoutMs?: number }} [options]
 */
export function createDeliveryClient(baseUrl, apiKey = '', options = {}) {
  const cfg = getConfig();
  const resolvedBase = normalizeBaseUrl(baseUrl || cfg.baseUrl);
  const authMode = options.authMode ?? 'bearer';
  const defaultTimeoutMs = options.timeoutMs ?? cfg.httpTimeoutMs;

  async function getRaw(pathOrUrl, opts = {}) {
    const headers = { ...(opts.headers || {}) };
    const query =
      opts.query instanceof URLSearchParams
        ? new URLSearchParams(opts.query)
        : { ...(opts.query || {}) };

    if (authMode === 'bearer' && apiKey) {
      if (!hasHeaderCI(headers, 'authorization')) {
        headers.Authorization = `Bearer ${apiKey}`;
      }
    } else if (authMode === 'query' && apiKey) {
      if (query instanceof URLSearchParams) {
        if (!query.has('access_token')) query.set('access_token', apiKey);
      } else if (query.access_token === undefined) {
        query.access_token = apiKey;
      }
    } else if (authMode !== 'none' && authMode !== 'bearer' && authMode !== 'query') {
      throw new Error(`Unsupported delivery authMode: ${authMode}`);
    }

    const url = buildRequestUrl(resolvedBase, pathOrUrl, query);
    return executeHttpRequest({
      method: (opts.method || 'GET').toUpperCase(),
      url,
      headers,
      body: opts.body,
      timeoutMs: opts.timeoutMs ?? defaultTimeoutMs,
      redirect: opts.redirect ?? 'follow',
      jar: null,
    });
  }

  return {
    baseUrl: resolvedBase,
    apiKey,
    authMode,
    getRaw,
    getEntries: (space, query = {}, opts = {}) =>
      getRaw(`/api/v1/spaces/${encodeURIComponent(space)}/entries`, { ...opts, query }),
    getEntry: (space, id, query = {}, opts = {}) =>
      getRaw(`/api/v1/spaces/${encodeURIComponent(space)}/entries/${encodeURIComponent(id)}`, {
        ...opts,
        query,
      }),
    getEntryBySlug: (space, contentType, slug, query = {}, opts = {}) =>
      getRaw(
        `/api/v1/spaces/${encodeURIComponent(space)}/by-slug/${encodeURIComponent(contentType)}/${encodeURIComponent(slug)}`,
        { ...opts, query }
      ),
    getSingleton: (space, apiId, query = {}, opts = {}) =>
      getRaw(
        `/api/v1/spaces/${encodeURIComponent(space)}/singletons/${encodeURIComponent(apiId)}`,
        { ...opts, query }
      ),
    getContentTypes: (space, query = {}, opts = {}) =>
      getRaw(`/api/v1/spaces/${encodeURIComponent(space)}/content-types`, { ...opts, query }),
    getContentType: (space, apiId, query = {}, opts = {}) =>
      getRaw(
        `/api/v1/spaces/${encodeURIComponent(space)}/content-types/${encodeURIComponent(apiId)}`,
        { ...opts, query }
      ),
    getAssets: (space, query = {}, opts = {}) =>
      getRaw(`/api/v1/spaces/${encodeURIComponent(space)}/assets`, { ...opts, query }),
    getAsset: (space, id, query = {}, opts = {}) =>
      getRaw(`/api/v1/spaces/${encodeURIComponent(space)}/assets/${encodeURIComponent(id)}`, {
        ...opts,
        query,
      }),
    getOpenApi: (opts = {}) => getRaw('/api/v1/openapi.json', opts),
  };
}

/**
 * Format a compact diagnostic snippet of an HTTP response for assertion failures.
 */
function formatResponseContext(res) {
  const snippet = (res?.rawText || '').slice(0, 400).replace(/\s+/g, ' ');
  return `[${res?.method || 'HTTP'} ${res?.url || '<unknown>'} -> ${res?.status}] body=${snippet}`;
}

/**
 * Assert HTTP status matches an exact number or one of an allowed array of statuses.
 * @param {object} res
 * @param {number | number[]} expected
 * @param {string} [msg]
 */
export function assertStatus(res, expected, msg) {
  const allowed = Array.isArray(expected) ? expected : [expected];
  assert.ok(
    allowed.includes(res.status),
    `${msg ? `${msg}: ` : ''}Expected HTTP status ${allowed.join(' or ')}, got ${res.status}. ${formatResponseContext(res)}`
  );
}

/**
 * Assert response text does not leak stack traces, internal SQL errors, or password hashes.
 * @param {object} res
 */
export function assertNoInternalLeak(res) {
  const text = res?.rawText || '';
  for (const pattern of INTERNAL_LEAK_PATTERNS) {
    assert.ok(
      !pattern.test(text),
      `Response leaked internal details matching ${pattern}: ${formatResponseContext(res)}`
    );
  }
}

/**
 * Assert canonical Cairn JSON error envelope `{ error: { code, message } }`.
 * @param {object} res
 * @param {number | number[]} expectedStatus
 * @param {string | string[] | RegExp} [expectedCode]
 */
export function assertErrorEnvelope(res, expectedStatus, expectedCode) {
  assertStatus(res, expectedStatus, 'Error envelope status mismatch');

  const ct = (res.headers.get('content-type') || '').toLowerCase();
  assert.ok(
    ct.includes('application/json'),
    `Expected application/json error envelope, got content-type='${ct}'. ${formatResponseContext(res)}`
  );

  assert.ok(
    res.json && typeof res.json === 'object' && res.json.error && typeof res.json.error === 'object',
    `Expected JSON { error: { code, message } } envelope. ${formatResponseContext(res)}`
  );

  const { code, message } = res.json.error;
  assert.ok(
    typeof code === 'string' && code.trim().length > 0,
    `Expected non-empty string error.code, got ${JSON.stringify(code)}. ${formatResponseContext(res)}`
  );
  assert.ok(
    typeof message === 'string' && message.trim().length > 0,
    `Expected non-empty string error.message, got ${JSON.stringify(message)}. ${formatResponseContext(res)}`
  );

  if (expectedCode !== undefined && expectedCode !== null) {
    if (expectedCode instanceof RegExp) {
      assert.match(
        code,
        expectedCode,
        `Expected error.code to match ${expectedCode}, got '${code}'. ${formatResponseContext(res)}`
      );
    } else if (Array.isArray(expectedCode)) {
      assert.ok(
        expectedCode.includes(code),
        `Expected error.code in [${expectedCode.join(', ')}], got '${code}'. ${formatResponseContext(res)}`
      );
    } else {
      assert.equal(
        code,
        expectedCode,
        `Expected error.code === '${expectedCode}', got '${code}'. ${formatResponseContext(res)}`
      );
    }
  }

  assertNoInternalLeak(res);
}

/**
 * Assert canonical Delivery Collection Envelope from PROJECT.md § 3.
 * @param {object} res
 * @param {{ space?: string, preview?: boolean, locale?: string }} [opts]
 */
export function assertDeliveryCollectionEnvelope(res, opts = {}) {
  assertStatus(res, 200, 'Delivery collection status');
  const ct = (res.headers.get('content-type') || '').toLowerCase();
  assert.ok(
    ct.includes('application/json'),
    `Expected JSON delivery envelope, got '${ct}'. ${formatResponseContext(res)}`
  );

  const body = res.json;
  assert.ok(body && typeof body === 'object', `Expected JSON object body. ${formatResponseContext(res)}`);
  assert.ok(body.sys && typeof body.sys === 'object', `Missing sys object. ${formatResponseContext(res)}`);
  assert.equal(body.sys.type, 'Array', `Expected sys.type === 'Array'. ${formatResponseContext(res)}`);

  if (opts.space !== undefined) {
    assert.equal(body.sys.space, opts.space, `Expected sys.space === '${opts.space}'`);
  }
  if (opts.preview !== undefined) {
    assert.equal(body.sys.preview, opts.preview, `Expected sys.preview === ${opts.preview}`);
  }
  if (opts.locale !== undefined) {
    assert.equal(body.sys.locale, opts.locale, `Expected sys.locale === '${opts.locale}'`);
  }

  assert.equal(typeof body.total, 'number', `Expected numeric total. ${formatResponseContext(res)}`);
  assert.equal(typeof body.skip, 'number', `Expected numeric skip. ${formatResponseContext(res)}`);
  assert.equal(typeof body.limit, 'number', `Expected numeric limit. ${formatResponseContext(res)}`);
  assert.ok(Array.isArray(body.items), `Expected items array. ${formatResponseContext(res)}`);

  for (const item of body.items) {
    assert.ok(item && typeof item === 'object', 'Delivery item must be an object');
    assert.ok(item.sys && typeof item.sys === 'object', 'Delivery item missing sys');
    assert.equal(typeof item.sys.id, 'string', 'Delivery item sys.id must be string');
    assert.equal(typeof item.sys.contentType, 'string', 'Delivery item sys.contentType must be string');
    assert.equal(typeof item.sys.status, 'string', 'Delivery item sys.status must be string');
    if (opts.preview === false) {
      assert.equal(
        item.sys.status,
        'published',
        `Non-preview delivery item '${item.sys.id}' must have sys.status === 'published', got '${item.sys.status}'. ${formatResponseContext(res)}`
      );
    }
    assert.equal(typeof item.sys.version, 'number', 'Delivery item sys.version must be number');
    assert.equal(typeof item.sys.locale, 'string', 'Delivery item sys.locale must be string');
    assert.ok(item.fields && typeof item.fields === 'object', 'Delivery item missing fields object');
  }
}

/**
 * Assert canonical Asset Link envelope `{ _type: 'asset', id: '<id>' }`.
 * @param {unknown} obj
 */
export function assertAssetLink(obj) {
  assert.ok(
    obj && typeof obj === 'object' && !Array.isArray(obj),
    `Expected asset link object, got ${JSON.stringify(obj)}`
  );
  assert.equal(obj._type, 'asset', `Expected asset link _type === 'asset', got ${JSON.stringify(obj)}`);
  assert.ok(
    typeof obj.id === 'string' && obj.id.trim().length > 0,
    `Expected non-empty asset link id, got ${JSON.stringify(obj)}`
  );
}

/**
 * Assert canonical Entry Link envelope `{ _type: 'entry', id: '<id>' }`.
 * @param {unknown} obj
 */
export function assertEntryLink(obj) {
  assert.ok(
    obj && typeof obj === 'object' && !Array.isArray(obj),
    `Expected entry link object, got ${JSON.stringify(obj)}`
  );
  assert.equal(obj._type, 'entry', `Expected entry link _type === 'entry', got ${JSON.stringify(obj)}`);
  assert.ok(
    typeof obj.id === 'string' && obj.id.trim().length > 0,
    `Expected non-empty entry link id, got ${JSON.stringify(obj)}`
  );
}

const DEFAULT_ENTITY_KEYS = [
  'item',
  'data',
  'entry',
  'asset',
  'contentType',
  'space',
  'webhook',
  'apiKey',
  'key',
  'invite',
  'request',
  'spaceRequest',
  'member',
  'user',
  'blueprint',
];

const PRIMARY_WRAPPER_KEYS = [
  'item',
  'data',
  'space',
  'invite',
  'apiKey',
  'key',
  'member',
  'entry',
  'asset',
  'contentType',
  'webhook',
  'request',
  'spaceRequest',
  'blueprint',
];

/**
 * Check whether `payload` carries a primary entity wrapper object (non-null, non-array)
 * under any of `PRIMARY_WRAPPER_KEYS` (e.g. `{ invite: {...}, token: '...' }` or
 * `{ apiKey: {...}, token: '...' }`).
 * @param {Record<string, any>} payload
 * @returns {boolean}
 */
function hasPrimaryWrapperObject(payload) {
  for (const key of PRIMARY_WRAPPER_KEYS) {
    const candidate = payload[key];
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      return true;
    }
  }
  return false;
}

/**
 * Heuristic check for whether a payload is already a direct unwrapped entity
 * (rather than an envelope wrapper like `{ item: {...} }` or `{ invite: {...}, token: '...' }`).
 *
 * - Strong entity markers (`id`, `sys.id`, `apiId`) unconditionally identify a direct entity
 *   so embedded relation sub-objects (`.space`, `.user`, `.contentType`) are never mis-unwrapped.
 * - Weak entity markers (`token`, `role`) only identify a direct entity when no primary wrapper
 *   object (`item`, `data`, `space`, `invite`, `apiKey`, `key`, `member`, `entry`, `asset`,
 *   `contentType`, `webhook`, `request`, `spaceRequest`, `blueprint`) is present on `payload`.
 * @param {Record<string, any>} payload
 * @returns {boolean}
 */
function isDirectEntity(payload) {
  if (typeof payload.id === 'string' && payload.id.length > 0) return true;
  if (typeof payload.sys?.id === 'string' && payload.sys.id.length > 0) return true;
  if (typeof payload.apiId === 'string' && payload.apiId.length > 0) return true;

  const hasWeakMarker =
    (typeof payload.token === 'string' && payload.token.length > 0) ||
    (typeof payload.role === 'string' && payload.role.length > 0);
  if (hasWeakMarker && !hasPrimaryWrapperObject(payload)) {
    return true;
  }

  return false;
}

/**
 * Unwrap an admin/delivery response payload whether returned top-level or nested under a wrapper key.
 * When `keys` is omitted (default), returns `payload` directly if it is already an unwrapped entity
 * so embedded relation objects (`.space`, `.user`, `.contentType`, etc.) are never mis-unwrapped.
 * @param {unknown} payload
 * @param {string[]} [keys]
 */
export function extractEntity(payload, keys = DEFAULT_ENTITY_KEYS) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return payload;
  }
  if (keys === DEFAULT_ENTITY_KEYS && isDirectEntity(payload)) {
    return payload;
  }
  for (const key of keys) {
    const candidate = payload[key];
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      return candidate;
    }
  }
  return payload;
}

/**
 * Extract an entity ID from top-level, `sys.id`, unwrapped entity, or nested entity wrapper.
 * @param {unknown} payload
 * @returns {string | null}
 */
export function extractId(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return null;
  if (typeof payload.id === 'string' && payload.id.length > 0) return payload.id;
  if (typeof payload.sys?.id === 'string' && payload.sys.id.length > 0) return payload.sys.id;
  const inner = extractEntity(payload);
  if (inner && inner !== payload && typeof inner === 'object' && !Array.isArray(inner)) {
    if (typeof inner.id === 'string' && inner.id.length > 0) return inner.id;
    if (typeof inner.sys?.id === 'string' && inner.sys.id.length > 0) return inner.sys.id;
  }
  for (const key of DEFAULT_ENTITY_KEYS) {
    const candidate = payload[key];
    if (candidate && typeof candidate === 'object' && !Array.isArray(candidate)) {
      if (typeof candidate.id === 'string' && candidate.id.length > 0) return candidate.id;
      if (typeof candidate.sys?.id === 'string' && candidate.sys.id.length > 0) return candidate.sys.id;
    }
  }
  return null;
}

const DEFAULT_LIST_KEYS = [
  'items',
  'data',
  'entries',
  'assets',
  'contentTypes',
  'spaces',
  'webhooks',
  'deliveries',
  'apiKeys',
  'keys',
  'invites',
  'members',
  'revisions',
  'blueprints',
  'requests',
  'spaceRequests',
  'missingAltAssets',
];

/**
 * Extract an array list from either a bare JSON array or a keyed list envelope.
 * Throws if no array is present to prevent vacuous empty-array passes.
 * @param {unknown} payload
 * @param {string[]} [keys]
 * @returns {any[]}
 */
export function extractList(payload, keys = DEFAULT_LIST_KEYS) {
  if (Array.isArray(payload)) return payload;
  if (payload && typeof payload === 'object') {
    for (const key of keys) {
      if (Array.isArray(payload[key])) {
        return payload[key];
      }
    }
  }
  throw new Error(
    `extractList: expected an array or object containing one of [${keys.join(', ')}], got ${JSON.stringify(payload)?.slice(0, 300)}`
  );
}

/**
 * Extract an invite token either directly from `token`/`inviteToken` or from an `inviteUrl` path.
 * @param {unknown} payload
 * @returns {string | null}
 */
export function extractInviteToken(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [payload, payload.invite, payload.data, payload.item].filter(
    (c) => c && typeof c === 'object'
  );

  for (const obj of candidates) {
    for (const field of ['token', 'inviteToken', 'plainToken']) {
      if (typeof obj[field] === 'string' && obj[field].trim().length > 0) {
        return obj[field].trim();
      }
    }
    for (const urlField of ['inviteUrl', 'acceptUrl', 'url']) {
      const rawUrl = obj[urlField];
      if (typeof rawUrl === 'string' && rawUrl.trim().length > 0) {
        const cleaned = rawUrl.trim().split('?')[0].replace(/\/+$/, '');
        const match = /\/invites?\/([^/]+)$/i.exec(cleaned);
        if (match && match[1]) return decodeURIComponent(match[1]);
        const seg = cleaned.split('/').pop();
        if (seg && seg.length >= 8) return decodeURIComponent(seg);
      }
    }
  }
  return null;
}

/**
 * Extract the one-time plain API key secret returned on `POST .../api-keys`.
 * @param {unknown} payload
 * @returns {string | null}
 */
export function extractApiKeySecret(payload) {
  if (!payload || typeof payload !== 'object') return null;
  const candidates = [payload, payload.apiKey, payload.key, payload.data, payload.item].filter(
    (c) => c && typeof c === 'object'
  );

  for (const obj of candidates) {
    for (const field of ['key', 'secret', 'plainKey', 'rawKey', 'token', 'accessToken', 'apiKey']) {
      if (typeof obj[field] === 'string' && obj[field].trim().length > 0) {
        return obj[field].trim();
      }
    }
  }
  return null;
}
