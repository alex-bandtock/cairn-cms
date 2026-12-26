import type { AssetDTO } from './types';

export class StudioApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly details?: unknown;

  constructor(status: number, code: string, message: string, details?: unknown) {
    super(message);
    this.name = 'StudioApiError';
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

type UnauthorizedListener = (path: string) => void;
let unauthorizedListener: UnauthorizedListener | null = null;

export function setUnauthorizedListener(listener: UnauthorizedListener | null): void {
  unauthorizedListener = listener;
}

export interface ApiFetchOptions extends Omit<RequestInit, 'body'> {
  body?: unknown;
  skipUnauthorizedHandler?: boolean;
}

function parseErrorPayload(
  status: number,
  payload: unknown,
  fallbackMessage: string,
): StudioApiError {
  if (payload && typeof payload === 'object' && 'error' in payload) {
    const errObj = (payload as { error?: unknown }).error;
    if (errObj && typeof errObj === 'object') {
      const e = errObj as { code?: unknown; message?: unknown; details?: unknown };
      const code = typeof e.code === 'string' ? e.code : `HTTP_${status}`;
      const message = typeof e.message === 'string' ? e.message : fallbackMessage;
      return new StudioApiError(status, code, message, e.details);
    }
  }
  return new StudioApiError(status, `HTTP_${status}`, fallbackMessage);
}

export async function apiFetch<T>(path: string, options: ApiFetchOptions = {}): Promise<T> {
  const { body, headers: inputHeaders, skipUnauthorizedHandler, ...rest } = options;
  const method = (rest.method ?? 'GET').toUpperCase();
  const headers = new Headers(inputHeaders);

  if (!headers.has('Accept')) {
    headers.set('Accept', 'application/json');
  }

  if (MUTATING_METHODS.has(method)) {
    headers.set('X-Cairn-CSRF', '1');
  }

  let encodedBody: BodyInit | undefined;
  if (body !== undefined) {
    if (body instanceof FormData) {
      // NEVER set Content-Type manually for FormData so the browser supplies the multipart boundary
      headers.delete('Content-Type');
      encodedBody = body;
    } else if (typeof body === 'string') {
      if (!headers.has('Content-Type')) {
        headers.set('Content-Type', 'application/json');
      }
      encodedBody = body;
    } else {
      headers.set('Content-Type', 'application/json');
      encodedBody = JSON.stringify(body);
    }
  }

  const response = await fetch(path, {
    ...rest,
    method,
    headers,
    body: encodedBody,
    credentials: 'include',
  });

  const text = await response.text();
  let parsed: unknown = null;
  if (text.length > 0) {
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    const fallback = response.statusText || `Request failed (${response.status})`;
    const err = parseErrorPayload(response.status, parsed, fallback);
    if (response.status === 401 && !skipUnauthorizedHandler && unauthorizedListener) {
      unauthorizedListener(path);
    }
    throw err;
  }

  return parsed as T;
}

export interface AssetUploadResult {
  asset: AssetDTO;
  wcagWarning: 'MISSING_ALT_TEXT' | null;
}

export function uploadAssetWithProgress(
  spaceSlug: string,
  formData: FormData,
  onProgress?: (percent: number) => void,
): Promise<AssetUploadResult> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/assets`, true);
    xhr.withCredentials = true;
    xhr.setRequestHeader('X-Cairn-CSRF', '1');
    xhr.setRequestHeader('Accept', 'application/json');

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && onProgress) {
        const pct = Math.min(100, Math.round((event.loaded / event.total) * 100));
        onProgress(pct);
      }
    };

    xhr.onerror = () => {
      reject(new StudioApiError(0, 'NETWORK_ERROR', 'Upload failed due to a network error.'));
    };

    xhr.onload = () => {
      let parsed: unknown = null;
      if (xhr.responseText) {
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {
          parsed = null;
        }
      }
      if (xhr.status >= 200 && xhr.status < 300 && parsed) {
        onProgress?.(100);
        resolve(parsed as AssetUploadResult);
      } else {
        const err = parseErrorPayload(
          xhr.status || 500,
          parsed,
          xhr.statusText || 'File upload failed',
        );
        if (xhr.status === 401 && unauthorizedListener) {
          unauthorizedListener(`/api/admin/spaces/${spaceSlug}/assets`);
        }
        reject(err);
      }
    };

    xhr.send(formData);
  });
}

export function extractFieldErrors(err: unknown): Record<string, string[]> {
  if (!(err instanceof StudioApiError) || !err.details || typeof err.details !== 'object') {
    return {};
  }
  const details = err.details as { fieldErrors?: unknown };
  if (!details.fieldErrors || typeof details.fieldErrors !== 'object') {
    return {};
  }
  const out: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(details.fieldErrors as Record<string, unknown>)) {
    if (Array.isArray(v)) {
      const msgs = v.filter((item): item is string => typeof item === 'string' && item.length > 0);
      if (msgs.length > 0) out[k] = msgs;
    }
  }
  return out;
}
