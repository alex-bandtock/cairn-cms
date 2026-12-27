import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter, Route, Routes, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveAnnouncerProvider } from '../components/LiveAnnouncer';
import type { AuthContextValue } from '../context/AuthContext';
import type { AdminEntryDTO, ContentTypeDTO, SpaceStatsDTO, UserSpaceDTO } from '../lib/types';

const mockAuthState: { value: AuthContextValue | null } = {
  value: null,
};

vi.mock('../context/AuthContext', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../context/AuthContext')>();
  return {
    ...actual,
    useAuth: () => (mockAuthState.value !== null ? mockAuthState.value : actual.useAuth()),
  };
});

import { AuthProvider, useAuth } from '../context/AuthContext';
import { apiFetch } from '../lib/api';
import { ContentTypeEditorPage } from './ContentTypeEditorPage';
import { ContentTypesPage } from './ContentTypesPage';
import { DashboardPage } from './DashboardPage';
import { EntriesPage } from './EntriesPage';
import { EntryEditorPage } from './EntryEditorPage';
import { IntegratePage } from './IntegratePage';
import { LoginPage } from './LoginPage';
import { MediaPage } from './MediaPage';
import { SettingsPage } from './SettingsPage';

const SPACE_A: UserSpaceDTO = {
  id: 'space-a-id',
  slug: 'space-a',
  name: 'Alpha Charity',
  charityNumber: 'SC011111',
  regulator: 'oscr',
  defaultLocale: 'en-GB',
  locales: ['en-GB'],
  previewUrl: null,
  status: 'active',
  role: 'admin',
};

const SPACE_B: UserSpaceDTO = {
  ...SPACE_A,
  id: 'space-b-id',
  slug: 'space-b',
  name: 'Beta Charity',
  charityNumber: 'SC022222',
};

const TEST_USER = {
  id: 'user-1',
  email: 'admin@example.org',
  name: 'Multi Admin',
  isSuperAdmin: true,
  avatarUrl: null,
  emailVerifiedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
};

function makeAuthValue(
  activeSpace: UserSpaceDTO,
  setActiveSpaceSlug = vi.fn(),
): AuthContextValue {
  return {
    loading: false,
    error: null,
    status: {
      mode: 'multi-tenant',
      needsSetup: false,
      defaultSpaceSlug: 'space-a',
      providers: {
        password: true,
        magicLink: true,
        google: false,
      },
      emailDriver: 'console',
      user: TEST_USER,
      spaces: [SPACE_A, SPACE_B],
    },
    user: TEST_USER,
    spaces: [SPACE_A, SPACE_B],
    activeSpace,
    spaceReadOnly: false,
    setActiveSpaceSlug,
    can: () => true,
    refresh: vi.fn().mockResolvedValue(null),
    hydrateSession: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
  };
}

function makeStats(entriesCount: number, contentTypesCount: number): SpaceStatsDTO {
  return {
    contentTypesCount,
    entries: {
      total: entriesCount,
      draft: 0,
      published: entriesCount,
      archived: 0,
      scheduled: 0,
    },
    assets: {
      total: 2,
      images: 2,
      missingAltText: 0,
    },
    membersCount: 1,
    quotas: {
      entries: { used: entriesCount, limit: 1000 },
      storageBytes: { used: 2048, limit: 500_000_000 },
      apiRequestsMonthly: {
        yearMonth: '2026-12',
        delivery: 10,
        preview: 0,
        used: 10,
        limit: 100_000,
      },
    },
  };
}

function makeEntry(id: string, spaceId: string, apiId: string, displayValue: string): AdminEntryDTO {
  return {
    id,
    spaceId,
    contentTypeId: `ct-${apiId}`,
    contentTypeApiId: apiId,
    contentTypeName: apiId,
    displayValue,
    slug: displayValue.toLowerCase().replace(/\s+/g, '-'),
    status: 'published',
    fields: { title: displayValue },
    publishedFields: { title: displayValue },
    version: 1,
    publishedVersion: 1,
    hasUnpublishedChanges: false,
    firstPublishedAt: '2026-01-01T00:00:00.000Z',
    publishedAt: '2026-01-01T00:00:00.000Z',
    scheduledPublishAt: null,
    scheduledUnpublishAt: null,
    createdBy: null,
    updatedBy: null,
    createdAt: '2026-01-01T00:00:00.000Z',
    updatedAt: '2026-01-01T00:00:00.000Z',
  };
}

function LocationProbe() {
  const loc = useLocation();
  return <div data-testid="current-path">{loc.pathname}</div>;
}

describe('Multi-tenant space switch state isolation', () => {
  beforeEach(() => {
    mockAuthState.value = null;
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  afterEach(() => {
    mockAuthState.value = null;
    window.localStorage.clear();
    vi.restoreAllMocks();
  });

  it('DashboardPage clears Space A KPIs and entries when switching to Space B (even if Space B errors)', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/spaces/space-a/stats')) {
        return new Response(JSON.stringify(makeStats(42, 7)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/spaces/space-a/entries')) {
        return new Response(
          JSON.stringify({ items: [makeEntry('e-a', 'space-a-id', 'news_story', 'Alpha Exclusive Story')] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/spaces/space-b/')) {
        return new Response(
          JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Space B unavailable' } }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    mockAuthState.value = makeAuthValue(SPACE_A);

    const { rerender } = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/']}>
          <DashboardPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Alpha Exclusive Story')).toBeTruthy();
    });

    // Switch active space to Space B
    mockAuthState.value = makeAuthValue(SPACE_B);
    rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/']}>
          <DashboardPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Space B unavailable')).toBeTruthy();
    });
    // Space A's entry and KPI must NOT linger under Space B
    expect(screen.queryByText('Alpha Exclusive Story')).toBeNull();
  });

  it('AppShell redirects /entries/:typeSlug to /entries and EntriesPage reloads Space B content types instead of reusing Space A types', async () => {
    const spaceAContentTypes: ContentTypeDTO[] = [
      {
        id: 'ct-a-singleton',
        spaceId: 'space-a-id',
        apiId: 'org_profile',
        name: 'Org Profile',
        description: null,
        icon: null,
        isSingleton: true,
        displayField: 'name',
        blueprintId: 'org_profile',
        fields: [],
        entryCount: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];
    const spaceBContentTypes: ContentTypeDTO[] = [
      {
        id: 'ct-b-news',
        spaceId: 'space-b-id',
        apiId: 'news_story',
        name: 'Beta News',
        description: null,
        icon: null,
        isSingleton: false,
        displayField: 'title',
        blueprintId: 'news_story',
        fields: [],
        entryCount: 1,
        createdAt: '2026-01-01T00:00:00.000Z',
        updatedAt: '2026-01-01T00:00:00.000Z',
      },
    ];

    const fetchedUrls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      fetchedUrls.push(url);
      if (url.includes('/spaces/space-a/content-types')) {
        return new Response(JSON.stringify({ items: spaceAContentTypes }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/spaces/space-b/content-types')) {
        return new Response(JSON.stringify({ items: spaceBContentTypes }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/accessibility/audit')) {
        return new Response(
          JSON.stringify({ summary: { missingAltAssetsCount: 0 }, missingAltAssets: [], affectedEntries: [] }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/spaces/space-a/entries')) {
        return new Response(
          JSON.stringify({
            items: [makeEntry('e-a-1', 'space-a-id', 'org_profile', 'Alpha Org')],
            total: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/spaces/space-b/entries')) {
        return new Response(
          JSON.stringify({
            items: [makeEntry('e-b-1', 'space-b-id', 'news_story', 'Beta Headline')],
            total: 1,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    const setActiveSpaceSlug = vi.fn();
    mockAuthState.value = makeAuthValue(SPACE_A, setActiveSpaceSlug);

    function TestApp() {
      return (
        <>
          <LocationProbe />
          <Routes>
            <Route path="/entries" element={<EntriesPage />} />
            <Route path="/entries/:typeSlug" element={<EntriesPage />} />
          </Routes>
        </>
      );
    }

    const { rerender } = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/entries/custom_a_only']}>
          <TestApp />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    await waitFor(() => {
      expect(screen.getByText('Alpha Org')).toBeTruthy();
    });
    expect(screen.getByTestId('current-path').textContent).toBe('/entries/custom_a_only');

    // Trigger space switcher inside AppShell
    const switcher = screen.getAllByLabelText('Switch active charity space')[0]!;
    fireEvent.change(switcher, { target: { value: 'space-b' } });
    expect(setActiveSpaceSlug).toHaveBeenCalledWith('space-b');

    // AppShell MUST have navigated away from /entries/custom_a_only to /entries
    await waitFor(() => {
      expect(screen.getByTestId('current-path').textContent).toBe('/entries');
    });

    // Update mocked AuthContext activeSpace to Space B while keeping the same MemoryRouter mounted
    mockAuthState.value = makeAuthValue(SPACE_B, setActiveSpaceSlug);
    rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/entries/custom_a_only']}>
          <TestApp />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    // Wait for Space B content types and entries to load
    await waitFor(() => {
      expect(screen.getByText('Beta Headline')).toBeTruthy();
    });
    expect(screen.queryByText('Alpha Org')).toBeNull();
    expect(fetchedUrls.some((u) => u.includes('/spaces/space-b/content-types'))).toBe(true);
  });

  it('SettingsPage ignores delayed Space A responses after switching to Space B so PATCH preserves Space B metadata', async () => {
    let resolveSpaceA!: (res: Response) => void;
    const spaceADeferred = new Promise<Response>((resolve) => {
      resolveSpaceA = resolve;
    });

    const patchPayloads: Array<{ url: string; body: Record<string, unknown> }> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'PATCH' && url.includes('/spaces/space-b')) {
        const parsed = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        patchPayloads.push({ url, body: parsed });
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_B,
              ...parsed,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/spaces/space-a')) {
        return spaceADeferred;
      }
      if (url.endsWith('/spaces/space-b')) {
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_B,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/stats')) {
        return new Response(JSON.stringify(makeStats(5, 2)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/members') || url.includes('/invites')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    mockAuthState.value = makeAuthValue(SPACE_A);

    const { rerender } = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    // Immediately switch to Space B while Space A GET is still pending
    mockAuthState.value = makeAuthValue(SPACE_B);
    rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    // Wait for Space B metadata to populate the form
    const nameInput = (await screen.findByLabelText(/Charity \/ Space Name/i)) as HTMLInputElement;
    await waitFor(() => {
      expect(nameInput.value).toBe('Beta Charity');
    });

    // Now resolve the delayed Space A response — MUST be ignored!
    resolveSpaceA(
      new Response(
        JSON.stringify({
          space: {
            ...SPACE_A,
            createdAt: '2026-01-01T00:00:00.000Z',
            updatedAt: '2026-01-01T00:00:00.000Z',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    // Flush microtasks and verify form STILL holds Space B's metadata
    await new Promise((r) => setTimeout(r, 20));
    expect(nameInput.value).toBe('Beta Charity');

    // Clicking Save Space Settings MUST send Space B's name & charity number (NEVER Space A's!)
    const saveBtn = screen.getByRole('button', { name: /Save Space Settings/i });
    fireEvent.click(saveBtn);

    await waitFor(() => {
      expect(patchPayloads.length).toBe(1);
    });
    expect(patchPayloads[0]!.body.name).toBe('Beta Charity');
    expect(patchPayloads[0]!.body.charityNumber).toBe('SC022222');
  });

  it('MediaPage, ContentTypesPage, and IntegratePage clear Space A data immediately on switch to Space B even when Space B errors', async () => {
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.includes('/spaces/space-a/assets')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'asset-a-1',
                spaceId: 'space-a-id',
                filename: 'alpha-confidential.pdf',
                storageKey: 'spaces/space-a-id/alpha-confidential.pdf',
                mimeType: 'application/pdf',
                sizeBytes: 1024,
                width: null,
                height: null,
                altText: {},
                isDecorative: false,
                missingAltText: false,
                title: 'Alpha Confidential Report',
                description: null,
                focalPoint: null,
                url: '/api/media/space-a/asset-a-1',
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            ],
            total: 1,
            missingAltCount: 0,
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/spaces/space-a/content-types')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'ct-a-1',
                spaceId: 'space-a-id',
                apiId: 'alpha_private',
                name: 'Alpha Private Schema',
                description: null,
                icon: null,
                isSingleton: false,
                displayField: null,
                blueprintId: null,
                fields: [],
                entryCount: 0,
                createdAt: '2026-01-01T00:00:00.000Z',
                updatedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/spaces/space-a/api-keys')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'key-a-1',
                spaceId: 'space-a-id',
                name: 'Alpha Prod Key',
                type: 'delivery',
                keyPrefix: 'crn_live_alpha12',
                lastUsedAt: null,
                revokedAt: null,
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/spaces/space-a/webhooks')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'wh-a-1',
                spaceId: 'space-a-id',
                name: 'Alpha Deploy Hook',
                url: 'https://alpha.example.org/hook',
                events: ['entry.published'],
                isActive: true,
                lastTriggeredAt: null,
                lastStatus: null,
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/spaces/space-b/')) {
        return new Response(
          JSON.stringify({ error: { code: 'FORBIDDEN', message: 'Space B error' } }),
          { status: 403, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    // 1. MediaPage
    mockAuthState.value = makeAuthValue(SPACE_A);
    const media = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/media']}>
          <MediaPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Alpha Confidential Report')).toBeTruthy();
    });
    mockAuthState.value = makeAuthValue(SPACE_B);
    media.rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/media']}>
          <MediaPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Space B error')).toBeTruthy();
    });
    expect(screen.queryByText('Alpha Confidential Report')).toBeNull();
    media.unmount();

    // 2. ContentTypesPage
    mockAuthState.value = makeAuthValue(SPACE_A);
    const cts = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/content-types']}>
          <ContentTypesPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Alpha Private Schema')).toBeTruthy();
    });
    mockAuthState.value = makeAuthValue(SPACE_B);
    cts.rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/content-types']}>
          <ContentTypesPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Space B error')).toBeTruthy();
    });
    expect(screen.queryByText('Alpha Private Schema')).toBeNull();
    cts.unmount();

    // 3. IntegratePage
    mockAuthState.value = makeAuthValue(SPACE_A);
    const integrate = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/integrate']}>
          <IntegratePage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Alpha Prod Key')).toBeTruthy();
      expect(screen.getByText('Alpha Deploy Hook')).toBeTruthy();
    });
    mockAuthState.value = makeAuthValue(SPACE_B);
    integrate.rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/integrate']}>
          <IntegratePage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );
    await waitFor(() => {
      expect(screen.getByText('Space B error')).toBeTruthy();
    });
    expect(screen.queryByText('Alpha Prod Key')).toBeNull();
    expect(screen.queryByText('Alpha Deploy Hook')).toBeNull();
    integrate.unmount();
  });

  it('Round 3 R3-F1 (PROOF 1a): SettingsPage discards in-flight Space A invite creation after switching to Space B (no secret URL modal or row leak)', async () => {
    let resolveInvite!: (res: Response) => void;
    const inviteDeferred = new Promise<Response>((resolve) => {
      resolveInvite = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'POST' && url.includes('/spaces/space-a/invites')) {
        return inviteDeferred;
      }
      if (url.endsWith('/spaces/space-a')) {
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_A,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/spaces/space-b')) {
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_B,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/stats')) {
        return new Response(JSON.stringify(makeStats(3, 2)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/members') || url.includes('/invites')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    mockAuthState.value = makeAuthValue(SPACE_A);
    const { rerender } = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    const createBtn = await screen.findByRole('button', { name: /Create Invite Link/i });
    const emailInput = screen.getByLabelText(/Email \(optional\)/i) as HTMLInputElement;
    fireEvent.change(emailInput, { target: { value: 'alpha-only@charity.org' } });
    fireEvent.click(createBtn);

    // Switch to Space B while Space A's POST /invites is still pending
    mockAuthState.value = makeAuthValue(SPACE_B);
    rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/settings']}>
          <SettingsPage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    const nameInput = (await screen.findByLabelText(/Charity \/ Space Name/i)) as HTMLInputElement;
    await waitFor(() => {
      expect(nameInput.value).toBe('Beta Charity');
    });

    // Resolve Space A's invite POST — must NOT render Space A's invite row or secret URL modal!
    resolveInvite(
      new Response(
        JSON.stringify({
          invite: {
            id: 'inv-a-1',
            spaceId: 'space-a-id',
            email: 'alpha-only@charity.org',
            role: 'editor',
            expiresAt: '2027-01-01T00:00:00.000Z',
            acceptedAt: null,
            revokedAt: null,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          token: 'SPACE_A_SECRET_TOKEN',
          inviteUrl: 'https://cms.example.org/invite/SPACE_A_SECRET_TOKEN',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await new Promise((r) => setTimeout(r, 25));
    expect(screen.queryByText(/SPACE_A_SECRET_TOKEN/)).toBeNull();
    expect(screen.queryByText('alpha-only@charity.org')).toBeNull();
    expect(document.querySelector('dialog[open]')).toBeNull();
  });

  it('Round 3 R3-F1 (PROOF 1b): MediaPage aborts queued uploads and suppresses Space A WCAG modal after switching to Space B', async () => {
    const patchCalls: string[] = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'PATCH') {
        patchCalls.push(url);
      }
      if (url.includes('/assets')) {
        return new Response(JSON.stringify({ items: [], total: 0, missingAltCount: 0 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    const OriginalXHR = globalThis.XMLHttpRequest;
    const xhrInstances: Array<{
      url: string;
      status: number;
      statusText: string;
      responseText: string;
      onload: (() => void) | null;
      onerror: (() => void) | null;
      upload: { onprogress: ((e: ProgressEvent) => void) | null };
    }> = [];

    class FakeXHR {
      url = '';
      withCredentials = false;
      status = 201;
      statusText = 'Created';
      responseText = '';
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      upload = { onprogress: null as ((e: ProgressEvent) => void) | null };
      open(_method: string, url: string) {
        this.url = url;
      }
      setRequestHeader() {}
      send() {
        xhrInstances.push(this);
      }
    }

    globalThis.XMLHttpRequest = FakeXHR as unknown as typeof XMLHttpRequest;

    try {
      mockAuthState.value = makeAuthValue(SPACE_A);
      const { container, rerender } = render(
        <LiveAnnouncerProvider>
          <MemoryRouter initialEntries={['/media']}>
            <MediaPage />
          </MemoryRouter>
        </LiveAnnouncerProvider>,
      );

      await waitFor(() => {
        expect(container.querySelector('input[type="file"]')).toBeTruthy();
      });

      const fileInput = container.querySelector('input[type="file"]') as HTMLInputElement;
      const file1 = new File(['png-1'], 'alpha-secret-1.png', { type: 'image/png' });
      const file2 = new File(['png-2'], 'alpha-secret-2.png', { type: 'image/png' });
      fireEvent.change(fileInput, { target: { files: [file1, file2] } });

      await waitFor(() => {
        expect(xhrInstances.length).toBe(1);
      });
      expect(xhrInstances[0]!.url).toContain('/spaces/space-a/assets');

      // Switch to Space B while first Space A upload is still in-flight
      mockAuthState.value = makeAuthValue(SPACE_B);
      rerender(
        <LiveAnnouncerProvider>
          <MemoryRouter initialEntries={['/media']}>
            <MediaPage />
          </MemoryRouter>
        </LiveAnnouncerProvider>,
      );

      // Complete Space A's first upload with MISSING_ALT_TEXT
      const firstXhr = xhrInstances[0]!;
      firstXhr.status = 201;
      firstXhr.responseText = JSON.stringify({
        asset: {
          id: 'asset-a-999',
          spaceId: 'space-a-id',
          filename: 'alpha-secret-1.png',
          storageKey: 'spaces/space-a-id/asset-a-999-alpha-secret-1.png',
          mimeType: 'image/png',
          sizeBytes: 128,
          width: 100,
          height: 100,
          altText: {},
          isDecorative: false,
          missingAltText: true,
          title: 'Alpha Secret Photo',
          description: null,
          focalPoint: null,
          url: '/api/media/space-a/asset-a-999',
          createdAt: '2026-01-01T00:00:00.000Z',
        },
        wcagWarning: 'MISSING_ALT_TEXT',
      });
      firstXhr.onload?.();

      await new Promise((r) => setTimeout(r, 30));

      // Second queued file MUST NOT have been uploaded to Space A after switching spaces
      expect(xhrInstances.length).toBe(1);
      // Space A's asset detail modal MUST NOT open over Space B
      expect(screen.queryByText('Alpha Secret Photo')).toBeNull();
      expect(screen.queryByRole('button', { name: /Save Metadata/i })).toBeNull();
      expect(patchCalls).toEqual([]);
    } finally {
      globalThis.XMLHttpRequest = OriginalXHR;
    }
  });

  it('Round 3 R3-F1 (PROOF 1c): IntegratePage discards in-flight Space A API key & webhook secret modals after switching to Space B', async () => {
    let resolveKey!: (res: Response) => void;
    const keyDeferred = new Promise<Response>((resolve) => {
      resolveKey = resolve;
    });
    let resolveWebhook!: (res: Response) => void;
    const webhookDeferred = new Promise<Response>((resolve) => {
      resolveWebhook = resolve;
    });

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'POST' && url.includes('/spaces/space-a/api-keys')) {
        return keyDeferred;
      }
      if (method === 'POST' && url.includes('/spaces/space-a/webhooks')) {
        return webhookDeferred;
      }
      if (url.includes('/api-keys') || url.includes('/content-types') || url.includes('/webhooks')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    // 1. In-flight API key creation -> switch to Space B -> no Space A key or modal leak
    mockAuthState.value = makeAuthValue(SPACE_A);
    const view1 = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/integrate']}>
          <IntegratePage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    const openKeyModalBtn = await screen.findByRole('button', { name: /Create API Key/i });
    fireEvent.click(openKeyModalBtn);

    const keyNameInput = screen.getByLabelText(/Key Name/i) as HTMLInputElement;
    fireEvent.change(keyNameInput, { target: { value: 'Alpha Live Key' } });
    const submitKeyBtn = screen.getByRole('button', { name: /^Create Key$/i });
    fireEvent.click(submitKeyBtn);

    mockAuthState.value = makeAuthValue(SPACE_B);
    view1.rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/integrate']}>
          <IntegratePage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    resolveKey(
      new Response(
        JSON.stringify({
          apiKey: {
            id: 'key-a-secret',
            spaceId: 'space-a-id',
            name: 'Alpha Live Key',
            type: 'delivery',
            keyPrefix: 'crn_live_alpha',
            lastUsedAt: null,
            revokedAt: null,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          key: 'crn_live_SPACE_A_LIVE_SECRET_KEY',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await new Promise((r) => setTimeout(r, 25));
    expect(screen.queryByText(/crn_live_SPACE_A_LIVE_SECRET_KEY/)).toBeNull();
    expect(screen.queryByText('Alpha Live Key')).toBeNull();
    view1.unmount();

    // 2. In-flight Webhook creation -> switch to Space B -> no Space A signing secret modal leak
    mockAuthState.value = makeAuthValue(SPACE_A);
    const view2 = render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/integrate']}>
          <IntegratePage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    const openWhBtn = await screen.findByRole('button', { name: /New Webhook/i });
    fireEvent.click(openWhBtn);

    fireEvent.change(screen.getByPlaceholderText(/Deploy Hook/i), {
      target: { value: 'Alpha Deploy Hook' },
    });
    fireEvent.change(screen.getByLabelText(/Endpoint URL/i), {
      target: { value: 'https://alpha.example.org/hook' },
    });
    fireEvent.click(screen.getByRole('button', { name: /Create Webhook/i }));

    mockAuthState.value = makeAuthValue(SPACE_B);
    view2.rerender(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/integrate']}>
          <IntegratePage />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    resolveWebhook(
      new Response(
        JSON.stringify({
          webhook: {
            id: 'wh-a-secret',
            spaceId: 'space-a-id',
            name: 'Alpha Deploy Hook',
            url: 'https://alpha.example.org/hook',
            events: ['entry.published'],
            isActive: true,
            lastTriggeredAt: null,
            lastStatus: null,
            createdAt: '2026-01-01T00:00:00.000Z',
          },
          signingSecret: 'whsec_SPACE_A_SECRET_SIGNING_KEY',
        }),
        { status: 201, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await new Promise((r) => setTimeout(r, 25));
    expect(screen.queryByText(/whsec_SPACE_A_SECRET_SIGNING_KEY/)).toBeNull();
    expect(screen.queryByText('Alpha Deploy Hook')).toBeNull();
    view2.unmount();
  });

  it('Round 3 R3-F2 (PROOF 2a): ContentTypeEditorPage clears previous schema on route transition & load failure so Event fields can never PATCH news_story', async () => {
    const patchCalls: Array<{ url: string; body: unknown }> = [];
    const eventType: ContentTypeDTO = {
      id: 'ct-event',
      spaceId: 'space-a-id',
      apiId: 'event',
      name: 'Community Event',
      description: 'Charity events',
      icon: null,
      isSingleton: false,
      displayField: 'eventTitle',
      blueprintId: null,
      fields: [
        {
          id: 'eventTitle',
          name: 'Event Title',
          type: 'short_text',
          required: true,
          localized: false,
          unique: false,
        },
      ],
      entryCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'PATCH') {
        patchCalls.push({ url, body: JSON.parse(String(init?.body ?? '{}')) });
        return new Response(JSON.stringify({ contentType: eventType }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/spaces/space-a/content-types')) {
        return new Response(JSON.stringify({ items: [eventType] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/spaces/space-a/content-types/event')) {
        return new Response(JSON.stringify({ contentType: eventType }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/spaces/space-a/content-types/news_story')) {
        return new Response(
          JSON.stringify({ error: { code: 'INTERNAL_ERROR', message: 'Failed to load news_story' } }),
          { status: 500, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    function RouteHarness() {
      const navigate = useNavigate();
      return (
        <>
          <LocationProbe />
          <button
            type="button"
            data-testid="go-news"
            onClick={() => navigate('/content-types/news_story')}
          >
            Go News
          </button>
          <Routes>
            <Route path="/content-types/:typeId" element={<ContentTypeEditorPage />} />
          </Routes>
        </>
      );
    }

    mockAuthState.value = makeAuthValue(SPACE_A);
    render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/content-types/event']}>
          <RouteHarness />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    const nameInput = (await screen.findByLabelText(/Display Name/i)) as HTMLInputElement;
    expect(nameInput.value).toBe('Community Event');
    expect(screen.getByText('Event Title')).toBeTruthy();

    // Navigate to /content-types/news_story whose GET fails with HTTP 500
    fireEvent.click(screen.getByTestId('go-news'));

    await waitFor(() => {
      expect(screen.getByText('Failed to load news_story')).toBeTruthy();
    });

    expect(screen.getByTestId('current-path').textContent).toBe('/content-types/news_story');
    // Stale Event form and Save button MUST NOT remain rendered
    expect(screen.queryByDisplayValue('Community Event')).toBeNull();
    expect(screen.queryByText('Event Title')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save Content Type/i })).toBeNull();
    expect(patchCalls).toEqual([]);
  });

  it('Round 3 R3-F2 (PROOF 2b): EntryEditorPage clears previous entry on route transition & load failure so entry-1 can never PATCH under entry-2 URL', async () => {
    const patchCalls: string[] = [];
    const eventType: ContentTypeDTO = {
      id: 'ct-event',
      spaceId: 'space-a-id',
      apiId: 'event',
      name: 'Community Event',
      description: null,
      icon: null,
      isSingleton: false,
      displayField: 'title',
      blueprintId: null,
      fields: [
        {
          id: 'title',
          name: 'Title',
          type: 'short_text',
          required: true,
          localized: false,
          unique: false,
        },
      ],
      entryCount: 2,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const entryOne = makeEntry('entry-1', 'space-a-id', 'event', 'Entry One Title');

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'PATCH') {
        patchCalls.push(url);
        return new Response(JSON.stringify({ entry: entryOne }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/spaces/space-a/content-types/event')) {
        return new Response(JSON.stringify({ contentType: eventType }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/spaces/space-a/entries/entry-1')) {
        return new Response(JSON.stringify({ entry: entryOne }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/spaces/space-a/entries/entry-1/revisions')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/spaces/space-a/entries/entry-2')) {
        return new Response(
          JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Entry two not found' } }),
          { status: 404, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/spaces/space-a/entries/entry-2/revisions')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    function RouteHarness() {
      const navigate = useNavigate();
      return (
        <>
          <LocationProbe />
          <button
            type="button"
            data-testid="go-entry-2"
            onClick={() => navigate('/entries/event/entry-2')}
          >
            Go Entry 2
          </button>
          <Routes>
            <Route path="/entries/:typeSlug/:entryId" element={<EntryEditorPage />} />
          </Routes>
        </>
      );
    }

    mockAuthState.value = makeAuthValue(SPACE_A);
    render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/entries/event/entry-1']}>
          <RouteHarness />
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    await waitFor(() => {
      expect(screen.getByDisplayValue('Entry One Title')).toBeTruthy();
    });

    // Navigate to /entries/event/entry-2 whose GET fails with HTTP 404
    fireEvent.click(screen.getByTestId('go-entry-2'));

    await waitFor(() => {
      expect(screen.getByText('Entry two not found')).toBeTruthy();
    });

    expect(screen.getByTestId('current-path').textContent).toBe('/entries/event/entry-2');
    // Stale entry-1 fields and Save Draft / Publish buttons MUST NOT remain rendered
    expect(screen.queryByDisplayValue('Entry One Title')).toBeNull();
    expect(screen.queryByRole('button', { name: /Save Draft/i })).toBeNull();
    expect(screen.queryByRole('button', { name: /^Publish$/i })).toBeNull();
    expect(patchCalls).toEqual([]);
  });

  it('Round 4 R4-F1 (PROOF A1): EntryEditorPage create-and-publish does not trigger premature loadAll() or revert Published v2 back to Draft v1', async () => {
    const eventType: ContentTypeDTO = {
      id: 'ct-event',
      spaceId: 'space-a-id',
      apiId: 'event',
      name: 'Community Event',
      description: null,
      icon: null,
      isSingleton: false,
      displayField: 'title',
      blueprintId: null,
      fields: [
        {
          id: 'title',
          name: 'Title',
          type: 'short_text',
          required: true,
          localized: false,
          unique: false,
        },
      ],
      entryCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const draftV1: AdminEntryDTO = {
      ...makeEntry('entry-99', 'space-a-id', 'event', 'Summer Pantry Fair'),
      status: 'draft',
      version: 1,
      publishedVersion: null,
      publishedFields: null,
      firstPublishedAt: null,
      publishedAt: null,
    };
    const publishedV2: AdminEntryDTO = {
      ...makeEntry('entry-99', 'space-a-id', 'event', 'Summer Pantry Fair'),
      status: 'published',
      version: 2,
      publishedVersion: 2,
    };

    let ctGetCount = 0;
    let entryGetCount = 0;
    let publishCount = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.endsWith('/spaces/space-a/content-types/event')) {
        ctGetCount += 1;
        return new Response(JSON.stringify({ contentType: eventType }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/spaces/space-a/entries')) {
        return new Response(JSON.stringify({ entry: draftV1 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/spaces/space-a/entries/entry-99/publish')) {
        publishCount += 1;
        return new Response(JSON.stringify({ entry: publishedV2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.endsWith('/spaces/space-a/entries/entry-99')) {
        entryGetCount += 1;
        // Simulate a stale pre-publish GET returning draft v1 if loadAll() erroneously fired
        await new Promise((r) => setTimeout(r, 20));
        return new Response(JSON.stringify({ entry: draftV1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.endsWith('/spaces/space-a/entries/entry-99/revisions')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    mockAuthState.value = makeAuthValue(SPACE_A);
    render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/entries/event/new']}>
          <LocationProbe />
          <Routes>
            <Route path="/entries/:typeSlug/new" element={<EntryEditorPage />} />
            <Route path="/entries/:typeSlug/:entryId" element={<EntryEditorPage />} />
          </Routes>
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    const titleInput = (await screen.findByLabelText(/Title/i)) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Summer Pantry Fair' } });
    fireEvent.click(screen.getByRole('button', { name: /^Publish$/i }));

    await waitFor(() => {
      expect(screen.getByTestId('current-path').textContent).toBe('/entries/event/entry-99');
    });
    await waitFor(() => {
      expect(document.querySelector('.banner-success')?.textContent).toContain('Published v2.');
    });

    // Wait past any delayed GET window and verify state NEVER reverts to Draft v1
    await new Promise((r) => setTimeout(r, 40));

    expect(publishCount).toBe(1);
    expect(ctGetCount).toBe(1);
    expect(entryGetCount).toBe(0);
    const actionBar = document.querySelector('.editor-action-bar');
    expect(actionBar?.textContent).toContain('Published');
    expect(actionBar?.textContent).toContain('v2');
    expect(actionBar?.textContent).not.toContain('Draftv1');
    expect(screen.getByRole('button', { name: /^Unpublish$/i })).toBeTruthy();
  });

  it('Round 4 R4-F1 (PROOF A1b): EntryEditorPage keeps Publish button disabled while POST /publish is in-flight after create and handles 422 WCAG without wiping banner', async () => {
    const eventType: ContentTypeDTO = {
      id: 'ct-event',
      spaceId: 'space-a-id',
      apiId: 'event',
      name: 'Community Event',
      description: null,
      icon: null,
      isSingleton: false,
      displayField: 'title',
      blueprintId: null,
      fields: [
        {
          id: 'title',
          name: 'Title',
          type: 'short_text',
          required: true,
          localized: false,
          unique: false,
        },
      ],
      entryCount: 0,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const draftV1: AdminEntryDTO = {
      ...makeEntry('entry-101', 'space-a-id', 'event', 'Autumn Harvest'),
      status: 'draft',
      version: 1,
      publishedVersion: null,
      publishedFields: null,
      firstPublishedAt: null,
      publishedAt: null,
    };

    let resolvePublish!: (res: Response) => void;
    const publishDeferred = new Promise<Response>((resolve) => {
      resolvePublish = resolve;
    });
    let publishCalls = 0;
    let entryGetCalls = 0;

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.endsWith('/spaces/space-a/content-types/event')) {
        return new Response(JSON.stringify({ contentType: eventType }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/spaces/space-a/entries')) {
        return new Response(JSON.stringify({ entry: draftV1 }), {
          status: 201,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'POST' && url.endsWith('/spaces/space-a/entries/entry-101/publish')) {
        publishCalls += 1;
        return publishDeferred;
      }
      if (method === 'GET' && url.endsWith('/spaces/space-a/entries/entry-101')) {
        entryGetCalls += 1;
        return new Response(JSON.stringify({ entry: draftV1 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.endsWith('/spaces/space-a/entries/entry-101/revisions')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.endsWith('/spaces/space-a/assets/asset-missing-alt')) {
        return new Response(
          JSON.stringify({
            asset: {
              id: 'asset-missing-alt',
              spaceId: 'space-a-id',
              filename: 'hero.png',
              storageKey: 'spaces/space-a-id/hero.png',
              mimeType: 'image/png',
              sizeBytes: 128,
              width: 100,
              height: 100,
              altText: {},
              isDecorative: false,
              missingAltText: true,
              title: 'Hero Image',
              description: null,
              focalPoint: null,
              url: '/api/media/space-a/asset-missing-alt',
              createdAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    mockAuthState.value = makeAuthValue(SPACE_A);
    render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/entries/event/new']}>
          <LocationProbe />
          <Routes>
            <Route path="/entries/:typeSlug/new" element={<EntryEditorPage />} />
            <Route path="/entries/:typeSlug/:entryId" element={<EntryEditorPage />} />
          </Routes>
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    const titleInput = (await screen.findByLabelText(/Title/i)) as HTMLInputElement;
    fireEvent.change(titleInput, { target: { value: 'Autumn Harvest' } });
    fireEvent.click(screen.getByRole('button', { name: /^Publish$/i }));

    // Wait for POST /publish to be dispatched while still pending
    await waitFor(() => {
      expect(publishCalls).toBe(1);
    });
    await new Promise((r) => setTimeout(r, 25));

    // Editor must NOT have navigated/reloaded yet, and Publish button MUST remain disabled!
    expect(screen.getByTestId('current-path').textContent).toBe('/entries/event/new');
    expect(entryGetCalls).toBe(0);
    const publishingBtn = screen.getByRole('button', { name: /Publishing…/i }) as HTMLButtonElement;
    expect(publishingBtn.disabled).toBe(true);
    fireEvent.click(publishingBtn);
    expect(publishCalls).toBe(1);

    // Resolve POST /publish with 422 WCAG_ALT_TEXT_REQUIRED -> must navigate to created draft & keep WCAG banner intact!
    resolvePublish(
      new Response(
        JSON.stringify({
          error: {
            code: 'WCAG_ALT_TEXT_REQUIRED',
            message: 'Missing alt text',
            details: {
              violations: [
                {
                  fieldId: 'hero',
                  assetId: 'asset-missing-alt',
                  filename: 'hero.png',
                  source: 'media_field',
                  message: 'Add alt text',
                },
              ],
            },
          },
        }),
        { status: 422, headers: { 'Content-Type': 'application/json' } },
      ),
    );

    await waitFor(() => {
      expect(screen.getByTestId('current-path').textContent).toBe('/entries/event/entry-101');
    });
    await waitFor(() => {
      expect(screen.getByText(/Publishing blocked: add WCAG alt text/i)).toBeTruthy();
    });
    expect(entryGetCalls).toBe(0);
  });

  it('Round 4 R4-F2 (PROOF B): real AuthProvider + SettingsPage keeps Space B active when switching spaces while GET /api/auth/status is in-flight', async () => {
    let statusCallCount = 0;
    const pendingStatusResolvers: Array<(res: Response) => void> = [];
    let latestAuth: AuthContextValue | null = null;

    const makeAuthStatusResponse = (spaceAName: string) =>
      new Response(
        JSON.stringify({
          mode: 'multi-tenant',
          needsSetup: false,
          defaultSpaceSlug: 'space-a',
          providers: { password: true, magicLink: true, google: false },
          emailDriver: 'console',
          user: TEST_USER,
          spaces: [{ ...SPACE_A, name: spaceAName }, SPACE_B],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.endsWith('/api/auth/status')) {
        statusCallCount += 1;
        if (statusCallCount === 1) {
          return makeAuthStatusResponse('Alpha Charity');
        }
        return new Promise<Response>((resolve) => {
          pendingStatusResolvers.push(resolve);
        });
      }
      if (method === 'PATCH' && url.endsWith('/spaces/space-a')) {
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_A,
              name: 'Alpha Charity Updated',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/spaces/space-a')) {
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_A,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/spaces/space-b')) {
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_B,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/stats')) {
        return new Response(JSON.stringify(makeStats(4, 2)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/members') || url.includes('/invites')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    function ActiveSpaceProbe() {
      const auth = useAuth();
      latestAuth = auth;
      return <div data-testid="active-space-slug">{auth.activeSpace?.slug ?? 'none'}</div>;
    }

    // Ensure mockAuthState.value is null so real AuthProvider + useAuth() run
    mockAuthState.value = null;

    render(
      <LiveAnnouncerProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={['/settings']}>
            <ActiveSpaceProbe />
            <SettingsPage />
          </MemoryRouter>
        </AuthProvider>
      </LiveAnnouncerProvider>,
    );

    const nameInput = (await screen.findByLabelText(/Charity \/ Space Name/i)) as HTMLInputElement;
    await waitFor(() => {
      expect(nameInput.value).toBe('Alpha Charity');
    });
    expect(screen.getByTestId('active-space-slug').textContent).toBe('space-a');

    // 1. Save Space A settings -> triggers 2nd GET /api/auth/status (held pending)
    fireEvent.click(screen.getByRole('button', { name: /Save Space Settings/i }));
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(1);
    });

    // 2. While GET /api/auth/status is still pending, switch active space to Space B
    const switcher = screen.getAllByLabelText('Switch active charity space')[0]!;
    fireEvent.change(switcher, { target: { value: 'space-b' } });

    await waitFor(() => {
      expect(screen.getByTestId('active-space-slug').textContent).toBe('space-b');
    });

    // 3. Resolve the pending GET /api/auth/status -> Space B MUST remain active!
    pendingStatusResolvers.shift()!(makeAuthStatusResponse('Alpha Charity Updated'));
    await new Promise((r) => setTimeout(r, 25));

    expect(screen.getByTestId('active-space-slug').textContent).toBe('space-b');
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBe('space-b');

    // 4. Also prove AuthContext.refresh('space-a') with explicit preferredSpaceSlug does NOT hijack a newer user switch!
    fireEvent.change(screen.getAllByLabelText('Switch active charity space')[0]!, {
      target: { value: 'space-a' },
    });
    await waitFor(() => {
      expect(screen.getByTestId('active-space-slug').textContent).toBe('space-a');
    });

    const explicitRefreshPromise = latestAuth!.refresh('space-a');
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(1);
    });

    // User switches to Space B while refresh('space-a') is in-flight
    fireEvent.change(screen.getAllByLabelText('Switch active charity space')[0]!, {
      target: { value: 'space-b' },
    });
    await waitFor(() => {
      expect(screen.getByTestId('active-space-slug').textContent).toBe('space-b');
    });

    // Resolve refresh('space-a') -> must keep Space B active!
    pendingStatusResolvers.shift()!(makeAuthStatusResponse('Alpha Charity Updated 2'));
    await explicitRefreshPromise;
    await new Promise((r) => setTimeout(r, 25));

    expect(screen.getByTestId('active-space-slug').textContent).toBe('space-b');
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBe('space-b');
  });

  it('Round 5 R5-F1 (PROBE 1): stale in-flight refresh() resolving after logout() does NOT resurrect user/localStorage or redirect off /login', async () => {
    let statusCallCount = 0;
    const pendingStatusResolvers: Array<(res: Response) => void> = [];
    const latestAuthRef: { current: AuthContextValue | null } = { current: null };

    const makeAuthStatusResponse = (spaces: UserSpaceDTO[]) =>
      new Response(
        JSON.stringify({
          mode: 'multi-tenant',
          needsSetup: false,
          defaultSpaceSlug: 'space-a',
          providers: { password: true, magicLink: true, google: false },
          emailDriver: 'console',
          user: TEST_USER,
          spaces,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.endsWith('/api/auth/status')) {
        statusCallCount += 1;
        if (statusCallCount === 1) {
          return makeAuthStatusResponse([SPACE_A, SPACE_B]);
        }
        return new Promise<Response>((resolve) => {
          pendingStatusResolvers.push(resolve);
        });
      }
      if (method === 'POST' && url.endsWith('/api/auth/logout')) {
        return new Response(JSON.stringify({ ok: true }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'PATCH' && url.endsWith('/spaces/space-a')) {
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_A,
              name: 'Alpha Charity Saved',
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/spaces/space-a')) {
        return new Response(
          JSON.stringify({
            space: {
              ...SPACE_A,
              createdAt: '2026-01-01T00:00:00.000Z',
              updatedAt: '2026-01-01T00:00:00.000Z',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/stats')) {
        return new Response(JSON.stringify(makeStats(4, 2)), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.includes('/members') || url.includes('/invites')) {
        return new Response(JSON.stringify({ items: [] }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      return new Response('{}', { status: 404 });
    });

    function AuthProbe() {
      const auth = useAuth();
      latestAuthRef.current = auth;
      return (
        <>
          <div data-testid="probe-user">{auth.user?.email ?? 'null'}</div>
          <div data-testid="probe-space">{auth.activeSpace?.slug ?? 'null'}</div>
        </>
      );
    }

    mockAuthState.value = null;
    render(
      <LiveAnnouncerProvider>
        <AuthProvider>
          <MemoryRouter initialEntries={['/settings']}>
            <LocationProbe />
            <AuthProbe />
            <Routes>
              <Route path="/" element={<div data-testid="home-view">Home</div>} />
              <Route path="/settings" element={<SettingsPage />} />
              <Route path="/login" element={<LoginPage />} />
            </Routes>
          </MemoryRouter>
        </AuthProvider>
      </LiveAnnouncerProvider>,
    );

    const nameInput = (await screen.findByLabelText(/Charity \/ Space Name/i)) as HTMLInputElement;
    await waitFor(() => {
      expect(nameInput.value).toBe('Alpha Charity');
    });
    expect(screen.getByTestId('probe-user').textContent).toBe('admin@example.org');
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBe('space-a');

    // Trigger Save Space Settings -> starts 2nd GET /api/auth/status (held pending)
    fireEvent.click(screen.getByRole('button', { name: /Save Space Settings/i }));
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(1);
    });

    // Click Sign out while pre-logout refresh() is still in-flight
    const signOutBtn = screen.getAllByRole('button', { name: /Sign out/i })[0]!;
    fireEvent.click(signOutBtn);

    await waitFor(() => {
      expect(screen.getByTestId('current-path').textContent).toBe('/login');
      expect(screen.getByTestId('probe-user').textContent).toBe('null');
      expect(screen.getByTestId('probe-space').textContent).toBe('null');
    });
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBeNull();

    // Now resolve the stale pre-logout GET /api/auth/status
    pendingStatusResolvers.shift()!(makeAuthStatusResponse([SPACE_A, SPACE_B]));
    await new Promise((r) => setTimeout(r, 30));

    // Must remain logged out on /login with no resurrected session or localStorage
    expect(screen.getByTestId('current-path').textContent).toBe('/login');
    expect(screen.getByTestId('probe-user').textContent).toBe('null');
    expect(screen.getByTestId('probe-space').textContent).toBe('null');
    expect(latestAuthRef.current?.user).toBeNull();
    expect(latestAuthRef.current?.spaces).toEqual([]);
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBeNull();
  });

  it('Round 5 R5-F1 (epoch loading & mid-logout guard): stale initial refresh() does not prematurely clear loading and mid-logout refresh() cannot resurrect session', async () => {
    const pendingStatusResolvers: Array<(res: Response) => void> = [];
    let resolveLogout!: (res: Response) => void;
    let latestAuth: AuthContextValue | null = null;

    const makeAuthStatusResponse = () =>
      new Response(
        JSON.stringify({
          mode: 'multi-tenant',
          needsSetup: false,
          defaultSpaceSlug: 'space-a',
          providers: { password: true, magicLink: true, google: false },
          emailDriver: 'console',
          user: TEST_USER,
          spaces: [SPACE_A],
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();
      if (method === 'GET' && url.endsWith('/api/auth/status')) {
        return new Promise<Response>((resolve) => {
          pendingStatusResolvers.push(resolve);
        });
      }
      if (method === 'POST' && url.endsWith('/api/auth/logout')) {
        return new Promise<Response>((resolve) => {
          resolveLogout = resolve;
        });
      }
      return new Response('{}', { status: 404 });
    });

    function LoadingProbe() {
      const auth = useAuth();
      latestAuth = auth;
      return (
        <>
          <div data-testid="probe-loading">{String(auth.loading)}</div>
          <div data-testid="probe-user">{auth.user?.email ?? 'null'}</div>
        </>
      );
    }

    mockAuthState.value = null;
    render(
      <AuthProvider>
        <LoadingProbe />
      </AuthProvider>,
    );

    // Wait for initial mount refresh #1
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(1);
    });
    expect(screen.getByTestId('probe-loading').textContent).toBe('true');

    // Start newer refresh #2 before #1 finishes
    const refresh2Promise = latestAuth!.refresh();
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(2);
    });

    // Resolve stale #1 first -> loading MUST remain true while #2 is still in-flight!
    const first = pendingStatusResolvers.shift()!;
    const second = pendingStatusResolvers.shift()!;
    first(makeAuthStatusResponse());
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId('probe-loading').textContent).toBe('true');
    expect(screen.getByTestId('probe-user').textContent).toBe('null');

    // Now resolve #2 -> loading becomes false and user is populated
    second(makeAuthStatusResponse());
    await refresh2Promise;
    await waitFor(() => {
      expect(screen.getByTestId('probe-loading').textContent).toBe('false');
      expect(screen.getByTestId('probe-user').textContent).toBe('admin@example.org');
    });

    // Start logout() (POST /api/auth/logout held pending), and fire a concurrent refresh() mid-logout
    const logoutPromise = latestAuth!.logout();
    const midLogoutRefresh = latestAuth!.refresh();
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(1);
    });

    // Finish logout() FIRST -> user cleared
    resolveLogout(
      new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    await logoutPromise;
    await waitFor(() => {
      expect(screen.getByTestId('probe-user').textContent).toBe('null');
    });

    // Resolve mid-logout refresh() AFTERWARDS -> must NOT resurrect user!
    pendingStatusResolvers.shift()!(makeAuthStatusResponse());
    expect(await midLogoutRefresh).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId('probe-user').textContent).toBe('null');
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBeNull();
  });

  it('Round 5 R5-F1 (PROBE 2, PROBE 3, PROBE 6): stale refresh() cannot overwrite newer refresh(), hydrateSession(), or 401 unauthorizedListener', async () => {
    const SPACE_C: UserSpaceDTO = {
      ...SPACE_A,
      id: 'space-c-id',
      slug: 'space-c',
      name: 'Gamma Charity',
      charityNumber: 'SC033333',
    };
    const SPACE_A_SUSPENDED: UserSpaceDTO = {
      ...SPACE_A,
      status: 'suspended',
    };

    let statusCallCount = 0;
    const pendingStatusResolvers: Array<{
      resolve: (res: Response) => void;
      reject: (err: Error) => void;
    }> = [];
    let latestAuth: AuthContextValue | null = null;

    const makeAuthStatusResponse = (spaces: UserSpaceDTO[]) =>
      new Response(
        JSON.stringify({
          mode: 'multi-tenant',
          needsSetup: false,
          defaultSpaceSlug: 'space-a',
          providers: { password: true, magicLink: true, google: false },
          emailDriver: 'console',
          user: TEST_USER,
          spaces,
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      );

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith('/api/auth/status')) {
        statusCallCount += 1;
        if (statusCallCount === 1) {
          return makeAuthStatusResponse([SPACE_A, SPACE_B]);
        }
        return new Promise<Response>((resolve, reject) => {
          pendingStatusResolvers.push({ resolve, reject });
        });
      }
      if (url.endsWith('/api/admin/spaces/space-a/stats')) {
        return new Response(
          JSON.stringify({ error: { code: 'UNAUTHORIZED', message: 'Session expired' } }),
          { status: 401, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    function AuthProbe() {
      const auth = useAuth();
      latestAuth = auth;
      return (
        <>
          <div data-testid="probe-user">{auth.user?.email ?? 'null'}</div>
          <div data-testid="probe-space">{auth.activeSpace?.slug ?? 'null'}</div>
          <div data-testid="probe-spaces">
            {auth.spaces.map((s) => `${s.slug}:${s.status}`).join(',')}
          </div>
          <div data-testid="probe-error">{auth.error ?? 'none'}</div>
        </>
      );
    }

    mockAuthState.value = null;
    render(
      <AuthProvider>
        <AuthProbe />
      </AuthProvider>,
    );

    await waitFor(() => {
      expect(screen.getByTestId('probe-space').textContent).toBe('space-a');
      expect(screen.getByTestId('probe-spaces').textContent).toBe('space-a:active,space-b:active');
    });

    // --- PROBE 2: Out-of-order concurrent refresh() #1 vs newer refresh('space-c') #2 ---
    const staleRefresh1 = latestAuth!.refresh();
    const newerRefresh2 = latestAuth!.refresh('space-c');
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(2);
    });

    const firstPending = pendingStatusResolvers.shift()!;
    const secondPending = pendingStatusResolvers.shift()!;

    // Resolve newer #2 FIRST with Space A suspended + Space C added
    secondPending.resolve(makeAuthStatusResponse([SPACE_A_SUSPENDED, SPACE_B, SPACE_C]));
    await newerRefresh2;

    await waitFor(() => {
      expect(screen.getByTestId('probe-space').textContent).toBe('space-c');
      expect(screen.getByTestId('probe-spaces').textContent).toBe(
        'space-a:suspended,space-b:active,space-c:active',
      );
    });
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBe('space-c');

    // Resolve older #1 AFTERWARDS with stale [SPACE_A:active, SPACE_B:active] -> MUST be discarded!
    firstPending.resolve(makeAuthStatusResponse([SPACE_A, SPACE_B]));
    const staleResult1 = await staleRefresh1;
    await new Promise((r) => setTimeout(r, 20));

    expect(staleResult1).toBeNull();
    expect(screen.getByTestId('probe-space').textContent).toBe('space-c');
    expect(screen.getByTestId('probe-spaces').textContent).toBe(
      'space-a:suspended,space-b:active,space-c:active',
    );
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBe('space-c');

    // --- PROBE 3: Stale refresh() vs hydrateSession() (and stale error does not overwrite) ---
    const staleRefresh3 = latestAuth!.refresh();
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(1);
    });
    const thirdPending = pendingStatusResolvers.shift()!;

    latestAuth!.hydrateSession({ user: TEST_USER, spaces: [SPACE_A, SPACE_C] }, 'space-c');
    await waitFor(() => {
      expect(screen.getByTestId('probe-space').textContent).toBe('space-c');
      expect(screen.getByTestId('probe-spaces').textContent).toBe('space-a:active,space-c:active');
    });

    // Resolve earlier pre-invite refresh with [SPACE_A] only -> MUST NOT drop Space C or hijack activeSpace!
    thirdPending.resolve(makeAuthStatusResponse([SPACE_A]));
    expect(await staleRefresh3).toBeNull();
    await new Promise((r) => setTimeout(r, 20));

    expect(screen.getByTestId('probe-space').textContent).toBe('space-c');
    expect(screen.getByTestId('probe-spaces').textContent).toBe('space-a:active,space-c:active');
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBe('space-c');

    // Also verify a rejecting stale refresh() does NOT pollute error after hydrateSession()
    const failingStaleRefresh = latestAuth!.refresh();
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(1);
    });
    const failingPending = pendingStatusResolvers.shift()!;
    latestAuth!.hydrateSession({ user: TEST_USER, spaces: [SPACE_A, SPACE_C] }, 'space-c');
    failingPending.reject(new Error('Transient network failure'));
    expect(await failingStaleRefresh).toBeNull();
    await new Promise((r) => setTimeout(r, 20));
    expect(screen.getByTestId('probe-error').textContent).toBe('none');

    // --- PROBE 6: Stale refresh() vs 401 unauthorizedListener ---
    const staleRefresh6 = latestAuth!.refresh();
    await waitFor(() => {
      expect(pendingStatusResolvers.length).toBe(1);
    });
    const sixthPending = pendingStatusResolvers.shift()!;

    await expect(apiFetch('/api/admin/spaces/space-a/stats')).rejects.toThrow(/Session expired/i);
    await waitFor(() => {
      expect(screen.getByTestId('probe-user').textContent).toBe('null');
      expect(screen.getByTestId('probe-space').textContent).toBe('null');
    });
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBeNull();

    // Resolve earlier pre-401 refresh -> MUST NOT resurrect expired session!
    sixthPending.resolve(makeAuthStatusResponse([SPACE_A, SPACE_B]));
    expect(await staleRefresh6).toBeNull();
    await new Promise((r) => setTimeout(r, 20));

    expect(screen.getByTestId('probe-user').textContent).toBe('null');
    expect(screen.getByTestId('probe-space').textContent).toBe('null');
    expect(screen.getByTestId('probe-spaces').textContent).toBe('');
    expect(window.localStorage.getItem('cairn:activeSpaceSlug')).toBeNull();
  });

  it('Round 5 R5-F2 (PROBE 4 & PROBE 4b): EntryEditorPage rollback immediately syncs JSON textarea, clears invalid JSON syntax errors, and unblocks Save Draft', async () => {
    const configType: ContentTypeDTO = {
      id: 'ct-site-config',
      spaceId: 'space-a-id',
      apiId: 'site_config',
      name: 'Site Config',
      description: null,
      icon: null,
      isSingleton: false,
      displayField: 'title',
      blueprintId: null,
      fields: [
        {
          id: 'title',
          name: 'Title',
          type: 'short_text',
          required: true,
          localized: false,
          unique: false,
        },
        {
          id: 'meta',
          name: 'Metadata JSON',
          type: 'json',
          required: false,
          localized: false,
          unique: false,
        },
      ],
      entryCount: 1,
      createdAt: '2026-01-01T00:00:00.000Z',
      updatedAt: '2026-01-01T00:00:00.000Z',
    };

    const v1Fields = {
      title: 'Config v1',
      meta: { openingHours: '09:00-17:00' },
    };
    const v2Fields = {
      title: 'Config v2',
      meta: { openingHours: '10:00-16:00' },
    };

    const entryV2: AdminEntryDTO = {
      ...makeEntry('entry-cfg-1', 'space-a-id', 'site_config', 'Config v2'),
      version: 2,
      publishedVersion: 2,
      fields: v2Fields,
      publishedFields: v2Fields,
    };

    let currentVersion = 2;
    const patchBodies: Array<Record<string, unknown>> = [];

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input);
      const method = (init?.method ?? 'GET').toUpperCase();

      if (method === 'GET' && url.endsWith('/spaces/space-a/content-types/site_config')) {
        return new Response(JSON.stringify({ contentType: configType }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.endsWith('/spaces/space-a/entries/entry-cfg-1')) {
        return new Response(JSON.stringify({ entry: entryV2 }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (method === 'GET' && url.endsWith('/spaces/space-a/entries/entry-cfg-1/revisions')) {
        return new Response(
          JSON.stringify({
            items: [
              {
                id: 'rev-2',
                entryId: 'entry-cfg-1',
                version: 2,
                status: 'published',
                fields: v2Fields,
                changeSummary: 'Updated hours',
                createdBy: null,
                createdAt: '2026-01-02T00:00:00.000Z',
              },
              {
                id: 'rev-1',
                entryId: 'entry-cfg-1',
                version: 1,
                status: 'published',
                fields: v1Fields,
                changeSummary: 'Initial config',
                createdBy: null,
                createdAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'POST' && url.endsWith('/spaces/space-a/entries/entry-cfg-1/revisions/1/rollback')) {
        currentVersion += 1;
        return new Response(
          JSON.stringify({
            entry: {
              ...entryV2,
              displayValue: 'Config v1',
              version: currentVersion,
              fields: v1Fields,
              hasUnpublishedChanges: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (method === 'PATCH' && url.endsWith('/spaces/space-a/entries/entry-cfg-1')) {
        const body = JSON.parse(String(init?.body ?? '{}')) as Record<string, unknown>;
        patchBodies.push(body);
        currentVersion += 1;
        return new Response(
          JSON.stringify({
            entry: {
              ...entryV2,
              displayValue: 'Config v1',
              version: currentVersion,
              fields: (body.fields as Record<string, unknown>) ?? v1Fields,
              hasUnpublishedChanges: true,
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      return new Response('{}', { status: 404 });
    });

    mockAuthState.value = makeAuthValue(SPACE_A);
    render(
      <LiveAnnouncerProvider>
        <MemoryRouter initialEntries={['/entries/site_config/entry-cfg-1']}>
          <Routes>
            <Route path="/entries/:typeSlug/:entryId" element={<EntryEditorPage />} />
          </Routes>
        </MemoryRouter>
      </LiveAnnouncerProvider>,
    );

    const titleInput = (await screen.findByLabelText(/Title/i)) as HTMLInputElement;
    const jsonTextarea = screen.getByLabelText(/Metadata JSON/i) as HTMLTextAreaElement;

    expect(titleInput.value).toBe('Config v2');
    expect(jsonTextarea.value).toBe(JSON.stringify(v2Fields.meta, null, 2));

    // --- PROBE 4: Rollback v2 -> v1 immediately syncs JSON textarea to v1 ---
    fireEvent.click(screen.getByRole('button', { name: /^Rollback$/i }));
    fireEvent.click(await screen.findByRole('button', { name: /Rollback Revision/i }));

    await waitFor(() => {
      expect(titleInput.value).toBe('Config v1');
      expect(jsonTextarea.value).toBe(JSON.stringify(v1Fields.meta, null, 2));
    });

    // Clicking Format JSON must preserve v1 JSON (never re-corrupt with stale v2!)
    fireEvent.click(screen.getByRole('button', { name: /Format JSON/i }));
    expect(jsonTextarea.value).toBe(JSON.stringify(v1Fields.meta, null, 2));

    // --- PROBE 4b: Typing invalid JSON -> Rollback -> clears syntax error & unblocks Save Draft ---
    fireEvent.change(jsonTextarea, { target: { value: '{ broken json' } });
    await waitFor(() => {
      expect(screen.getByText('Invalid JSON syntax.')).toBeTruthy();
    });

    // Save Draft is properly blocked while JSON is invalid
    fireEvent.click(screen.getByRole('button', { name: /Save Draft/i }));
    await waitFor(() => {
      expect(
        screen.getByText(/Fix invalid JSON syntax in Metadata JSON before saving\./i),
      ).toBeTruthy();
    });
    expect(patchBodies.length).toBe(0);

    // Roll back to v1 -> must clear syntax error & restore valid v1 JSON
    const rollbackButtons = screen.getAllByRole('button', { name: /^Rollback$/i });
    fireEvent.click(rollbackButtons[rollbackButtons.length - 1]!);
    fireEvent.click(await screen.findByRole('button', { name: /Rollback Revision/i }));

    await waitFor(() => {
      expect(jsonTextarea.value).toBe(JSON.stringify(v1Fields.meta, null, 2));
      expect(screen.queryByText('Invalid JSON syntax.')).toBeNull();
    });

    // Save Draft must now succeed cleanly with v1 JSON!
    fireEvent.click(screen.getByRole('button', { name: /Save Draft/i }));
    await waitFor(() => {
      expect(patchBodies.length).toBe(1);
      expect(document.querySelector('.banner-success')?.textContent).toContain('Draft saved');
    });
    expect(patchBodies[0]!.fields).toEqual(v1Fields);
  });
});
