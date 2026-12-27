import React from 'react';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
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
  });

  it('shows Website & Theme button when kistSitesEnabled is true for space admin', () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    renderShell();

    const sidebar = screen.getByLabelText('Studio sidebar');
    expect(within(sidebar).getByRole('button', { name: /Website & Theme/i })).toBeTruthy();
  });

  it('shows Website & Theme button when kistSitesEnabled is true for super_admin', () => {
    setupAuth({ kistSitesEnabled: true, role: 'super_admin', isSuperAdmin: true });
    renderShell();

    const sidebar = screen.getByLabelText('Studio sidebar');
    expect(within(sidebar).getByRole('button', { name: /Website & Theme/i })).toBeTruthy();
  });

  it('hides Website & Theme button for editor and reviewer roles', () => {
    for (const role of ['editor', 'reviewer'] as const) {
      setupAuth({ kistSitesEnabled: true, role, isSuperAdmin: false });
      const { unmount } = renderShell();
      const sidebar = screen.getByLabelText('Studio sidebar');
      expect(within(sidebar).queryByRole('button', { name: /Website & Theme/i })).toBeNull();
      unmount();
    }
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

  it('calls POST /api/v1/auth/sites-handoff with activeSpace.slug and opens returned URL', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    const handoffUrl = 'https://sites.kistcms.org.uk/auth/handoff?token=abc.def';
    mockApiFetch.mockResolvedValueOnce({
      url: handoffUrl,
      expiresAt: '2026-12-27T18:00:00.000Z',
    });

    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    renderShell();

    const sidebar = screen.getByLabelText('Studio sidebar');
    fireEvent.click(within(sidebar).getByRole('button', { name: /Website & Theme/i }));

    await waitFor(() => {
      expect(mockApiFetch).toHaveBeenCalledWith('/api/v1/auth/sites-handoff', {
        method: 'POST',
        body: { spaceSlug: 'forth-community-pantry' },
      });
    });

    await waitFor(() => {
      expect(openSpy).toHaveBeenCalledWith(handoffUrl, '_blank', 'noopener,noreferrer');
    });
  });

  it('displays an inline accessible error (role="alert") when handoff request fails', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    mockApiFetch.mockRejectedValueOnce(new Error('Kist Sites SSO handoff is not configured.'));

    renderShell();
    const sidebar = screen.getByLabelText('Studio sidebar');
    fireEvent.click(within(sidebar).getByRole('button', { name: /Website & Theme/i }));

    const alert = await within(sidebar).findByRole('alert');
    expect(alert.textContent).toContain('Kist Sites SSO handoff is not configured.');
  });

  it('rejects unsafe javascript: URLs without calling window.open and displays an inline error', async () => {
    setupAuth({ kistSitesEnabled: true, role: 'admin', isSuperAdmin: false });
    mockApiFetch.mockResolvedValueOnce({
      url: 'javascript:alert(1)',
      expiresAt: '2026-12-27T18:00:00.000Z',
    });

    const openSpy = vi.spyOn(window, 'open').mockReturnValue({} as Window);
    renderShell();
    const sidebar = screen.getByLabelText('Studio sidebar');
    fireEvent.click(within(sidebar).getByRole('button', { name: /Website & Theme/i }));

    const alert = await within(sidebar).findByRole('alert');
    expect(alert.textContent).toContain('Invalid Kist Sites URL');
    expect(openSpy).not.toHaveBeenCalled();
  });
});
