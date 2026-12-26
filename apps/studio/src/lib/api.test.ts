import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  apiFetch,
  extractFieldErrors,
  setUnauthorizedListener,
  StudioApiError,
} from './api';

describe('apiFetch & StudioApiError', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setUnauthorizedListener(null);
  });

  it('sends credentials: include and omits X-Cairn-CSRF on GET', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const data = await apiFetch<{ ok: boolean }>('/api/auth/status');
    expect(data).toEqual({ ok: true });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.credentials).toBe('include');
    const headers = init.headers as Headers;
    expect(headers.get('X-Cairn-CSRF')).toBeNull();
  });

  it('attaches X-Cairn-CSRF: 1 and JSON Content-Type on POST/PATCH/DELETE', async () => {
    const fetchMock = vi.fn().mockImplementation(
      () =>
        Promise.resolve(
          new Response(JSON.stringify({ saved: true }), {
            status: 200,
            headers: { 'Content-Type': 'application/json' },
          }),
        ),
    );
    vi.stubGlobal('fetch', fetchMock);

    for (const method of ['POST', 'PATCH', 'DELETE'] as const) {
      await apiFetch('/api/admin/spaces/forth-community-pantry/entries', {
        method,
        body: { fields: { title: 'Hello' } },
      });
    }

    expect(fetchMock).toHaveBeenCalledTimes(3);
    for (const call of fetchMock.mock.calls) {
      const init = call[1] as RequestInit;
      const headers = init.headers as Headers;
      expect(init.credentials).toBe('include');
      expect(headers.get('X-Cairn-CSRF')).toBe('1');
      expect(headers.get('Content-Type')).toBe('application/json');
    }
  });

  it('omits Content-Type when sending FormData while keeping X-Cairn-CSRF: 1', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ asset: { id: 'a1' } }), { status: 201 }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const form = new FormData();
    form.append('title', 'Pantry');
    await apiFetch('/api/admin/spaces/forth-community-pantry/assets', {
      method: 'POST',
      body: form,
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = init.headers as Headers;
    expect(headers.get('X-Cairn-CSRF')).toBe('1');
    expect(headers.get('Content-Type')).toBeNull();
    expect(init.body).toBeInstanceOf(FormData);
  });

  it('parses canonical error envelopes and WCAG/validation details', async () => {
    const payload = {
      error: {
        code: 'VALIDATION_ERROR',
        message: 'Validation failed',
        details: {
          fieldErrors: {
            'title.en-GB': ['Title is required'],
          },
        },
      },
    };
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(new Response(JSON.stringify(payload), { status: 422 })),
    );

    let caught: unknown;
    try {
      await apiFetch('/api/admin/spaces/forth/entries', { method: 'POST', body: {} });
    } catch (err) {
      caught = err;
    }

    expect(caught).toBeInstanceOf(StudioApiError);
    const apiErr = caught as StudioApiError;
    expect(apiErr.status).toBe(422);
    expect(apiErr.code).toBe('VALIDATION_ERROR');
    expect(extractFieldErrors(apiErr)).toEqual({
      'title.en-GB': ['Title is required'],
    });
  });

  it('triggers unauthorized listener on HTTP 401 unless skipped', async () => {
    const onUnauth = vi.fn();
    setUnauthorizedListener(onUnauth);

    vi.stubGlobal(
      'fetch',
      vi.fn().mockImplementation(() =>
        Promise.resolve(
          new Response(
            JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in required' } }),
            { status: 401 },
          ),
        ),
      ),
    );

    await expect(apiFetch('/api/admin/spaces/forth/stats')).rejects.toBeInstanceOf(StudioApiError);
    expect(onUnauth).toHaveBeenCalledTimes(1);

    await expect(
      apiFetch('/api/auth/status', { skipUnauthorizedHandler: true }),
    ).rejects.toBeInstanceOf(StudioApiError);
    expect(onUnauth).toHaveBeenCalledTimes(1);
  });
});
