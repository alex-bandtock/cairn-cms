import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AuthContextValue } from '../context/AuthContext';
import type { AuthStatusResponse, AuthUserDTO, UserSpaceDTO } from '../lib/types';
import { AppShell } from './AppShell';
import { LiveAnnouncerProvider } from './LiveAnnouncer';

const mockUseAuth = vi.fn<() => AuthContextValue>();
const mockApiFetch = vi.fn();

vi.mock('../context/AuthContext', () => ({
  useAuth: () => mockUseAuth(),
}));

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => mockApiFetch(...args),
  };
});

function makeSpace(role: UserSpaceDTO['role'] = 'admin'): UserSpaceDTO {
  return {
    id: 'space-1',
    slug: 'forth-community-pantry',
    name: 'Forth Community Pantry',
    role,
    status: 'active',
    defaultLocale: 'en-GB',
    locales: ['en-GB'],
    charityNumber: 'SC049812',
    regulator: 'oscr',
    previewUrl: null,
  };
}

function makeUser(isSuperAdmin = false): AuthUserDTO {
  return {
    id: 'user-1',
    email: 'admin@forthpantry.org.uk',
    name: 'Alex Admin',
    isSuperAdmin,
    avatarUrl: null,
    emailVerifiedAt: '2026-01-01T00:00:00.000Z',
    createdAt: '2026-01-01T00:00:00.000Z',
  };
}

function setupAuth(opts: {
  kistSitesEnabled?: boolean;
  role?: UserSpaceDTO['role'];
  isSuperAdmin?: boolean;
}) {
  const space = makeSpace(opts.role ?? 'admin');
  const user = makeUser(Boolean(opts.isSuperAdmin));
  const status: AuthStatusResponse = {
    needsSetup: false,
    mode: 'multi-tenant',
    defaultSpaceSlug: space.slug,
    providers: { password: true, magicLink: true, google: false },
    emailDriver: 'console',
    ...(opts.kistSitesEnabled !== undefined
      ? { kistSitesEnabled: opts.kistSitesEnabled }
      : {}),
    user,
    spaces: [space],
  };

  mockUseAuth.mockReturnValue({
    loading: false,
    error: null,
    status,
    user,
    spaces: [space],
    activeSpace: space,
    spaceReadOnly: false,
    setActiveSpaceSlug: vi.fn(),
    can: () => true,
    refresh: vi.fn().mockResolvedValue(status),
    hydrateSession: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
  });
}

function renderShell() {
  return render(
    <MemoryRouter>
      <LiveAnnouncerProvider>
        <AppShell title="Dashboard">
          <p>Main body</p>
        </AppShell>
      </LiveAnnouncerProvider>
    </MemoryRouter>,
  );
}

describe('AppShell Website & Theme SSO button', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockApiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/v1/auth/sites-status')) {
        return { enabled: true, hosted: true, siteUrl: 'https://forth-pantry.sites.kistcms.uk' };
      }
      return {};
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it('shows Website & Theme button when kistSitesEnabled is true and space is hosted in Kist Sites for space admin', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    renderShell();

    const sidebar = screen.getByLabelText('Studio sidebar');
    expect(await within(sidebar).findByRole('button', { name: /Website & Theme/i })).toBeTruthy();
  });

  it('shows Website & Theme button when kistSitesEnabled is true and space is hosted in Kist Sites for super_admin', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'super_admin', isSuperAdmin: true });
    renderShell();

    const sidebar = screen.getByLabelText('Studio sidebar');
    expect(await within(sidebar).findByRole('button', { name: /Website & Theme/i })).toBeTruthy();
  });

  it('hides Website & Theme button when the space is NOT hosted in Kist Sites', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    mockApiFetch.mockResolvedValueOnce({ enabled: true, hosted: false, siteUrl: null });

    renderShell();
    await waitFor(() => {
      expect(mockApiFetch).toHaveBeenCalledWith(
        '/api/v1/auth/sites-status?spaceSlug=forth-community-pantry',
        { skipUnauthorizedHandler: true },
      );
    });
    const sidebar = screen.getByLabelText('Studio sidebar');
    expect(within(sidebar).queryByRole('button', { name: /Website & Theme/i })).toBeNull();
  });

  it('shows Website & Theme button when kistSitesEnabled is true and space is hosted in Kist Sites for editor', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'editor', isSuperAdmin: false });
    renderShell();

    const sidebar = screen.getByLabelText('Studio sidebar');
    expect(await within(sidebar).findByRole('button', { name: /Website & Theme/i })).toBeTruthy();
  });

  it('hides Website & Theme button for reviewer role', () => {
    setupAuth({ kistSitesEnabled: true, role: 'reviewer', isSuperAdmin: false });
    renderShell();
    const sidebar = screen.getByLabelText('Studio sidebar');
    expect(within(sidebar).queryByRole('button', { name: /Website & Theme/i })).toBeNull();
  });

  it('hides Website & Theme button when kistSitesEnabled is false or omitted', () => {
    for (const kistSitesEnabled of [false, undefined] as const) {
      setupAuth({ kistSitesEnabled, role: 'admin', isSuperAdmin: false });
      const { unmount } = renderShell();
      const sidebar = screen.getByLabelText('Studio sidebar');
      expect(within(sidebar).queryByRole('button', { name: /Website & Theme/i })).toBeNull();
      unmount();
    }
  });

  it('calls POST /api/v1/auth/sites-handoff with activeSpace.slug and navigates in the same tab', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    const handoffUrl = 'https://sites.kistcms.org.uk/auth/handoff?token=abc.def';
    mockApiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/v1/auth/sites-status')) {
        return { enabled: true, hosted: true, siteUrl: 'https://forth-pantry.sites.kistcms.uk' };
      }
      return {
        url: handoffUrl,
        expiresAt: '2026-12-27T18:00:00.000Z',
      };
    });

    const assignSpy = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign: assignSpy });
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    renderShell();

    const sidebar = screen.getByLabelText('Studio sidebar');
    const btn = await within(sidebar).findByRole('button', { name: /Website & Theme/i });
    fireEvent.click(btn);

    await waitFor(() => {
      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/auth/sites-handoff', {
        method: 'POST',
        body: { spaceSlug: 'forth-community-pantry' },
      });
    });

    await waitFor(() => {
      expect(assignSpy).toHaveBeenCalledWith(handoffUrl);
    });
    expect(openSpy).not.toHaveBeenCalled();
  });

  it('displays an inline accessible error (role="alert") when handoff request fails', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    mockApiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/v1/auth/sites-status')) {
        return { enabled: true, hosted: true, siteUrl: 'https://forth-pantry.sites.kistcms.uk' };
      }
      throw new Error('Kist Sites SSO handoff is not configured.');
    });

    renderShell();
    const sidebar = screen.getByLabelText('Studio sidebar');
    const btn = await within(sidebar).findByRole('button', { name: /Website & Theme/i });
    fireEvent.click(btn);

    const alert = await within(sidebar).findByRole('alert');
    expect(alert.textContent).toContain('Kist Sites SSO handoff is not configured.');
  });

  it('rejects unsafe javascript: URLs without navigating and displays an inline error', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    mockApiFetch.mockImplementation(async (path: string) => {
      if (path.startsWith('/api/v1/auth/sites-status')) {
        return { enabled: true, hosted: true, siteUrl: 'https://forth-pantry.sites.kistcms.uk' };
      }
      return {
        url: 'javascript:alert(1)',
        expiresAt: '2026-12-27T18:00:00.000Z',
      };
    });

    const assignSpy = vi.fn();
    vi.stubGlobal('location', { ...window.location, assign: assignSpy });
    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    renderShell();
    const sidebar = screen.getByLabelText('Studio sidebar');
    const btn = await within(sidebar).findByRole('button', { name: /Website & Theme/i });
    fireEvent.click(btn);

    const alert = await within(sidebar).findByRole('alert');
    expect(alert.textContent).toContain('Invalid Kist Sites URL');
    expect(assignSpy).not.toHaveBeenCalled();
    expect(openSpy).not.toHaveBeenCalled();
  });
});

