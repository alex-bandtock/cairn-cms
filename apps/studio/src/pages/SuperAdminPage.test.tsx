import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveAnnouncerProvider } from '../components/LiveAnnouncer';
import type { AuthContextValue } from '../context/AuthContext';
import type { SuperSpaceRowDTO, UserSpaceDTO } from '../lib/types';

const mockAuthState: { value: AuthContextValue | null } = { value: null };

vi.mock('../context/AuthContext', () => ({
  useAuth: () => {
    if (!mockAuthState.value) {
      throw new Error('mockAuthState.value must be set');
    }
    return mockAuthState.value;
  },
}));

const apiFetchMock = vi.fn();

vi.mock('../lib/api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../lib/api')>();
  return {
    ...actual,
    apiFetch: (...args: unknown[]) => apiFetchMock(...args),
  };
});

import { StudioApiError } from '../lib/api';
import { SuperAdminPage } from './SuperAdminPage';

const SUPER_USER = {
  id: 'user-super-1',
  email: 'super@kistcms.org.uk',
  name: 'Super Admin',
  isSuperAdmin: true,
  avatarUrl: null,
  emailVerifiedAt: '2026-01-01T00:00:00.000Z',
  createdAt: '2026-01-01T00:00:00.000Z',
};

const SPACE_A: SuperSpaceRowDTO = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'leith-warm-hub',
  name: 'Leith Warm Hub',
  charityNumber: 'SC051234',
  regulator: 'oscr',
  previewUrl: null,
  defaultLocale: 'en-GB',
  locales: ['en-GB'],
  status: 'active',
  quotaMaxEntries: 1000,
  quotaMaxStorageBytes: 1024 * 1024 * 1024,
  quotaMaxApiRequestsMonthly: 100_000,
  storageUsedBytes: 4096,
  createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z',
  entryCount: 12,
  assetCount: 4,
  currentMonthApiRequests: 350,
};

const SPACE_B: SuperSpaceRowDTO = {
  ...SPACE_A,
  id: '22222222-2222-4222-8222-222222222222',
  slug: 'glasgow-youth-choir',
  name: 'Glasgow Youth Choir',
  charityNumber: 'SC059999',
  entryCount: 3,
  assetCount: 1,
};

function toUserSpace(sp: SuperSpaceRowDTO): UserSpaceDTO {
  return {
    id: sp.id,
    slug: sp.slug,
    name: sp.name,
    charityNumber: sp.charityNumber,
    regulator: sp.regulator,
    defaultLocale: sp.defaultLocale,
    locales: sp.locales,
    previewUrl: sp.previewUrl,
    status: sp.status,
    role: 'admin',
  };
}

function setupAuth(refresh = vi.fn().mockResolvedValue(null)) {
  const userSpaces = [toUserSpace(SPACE_A), toUserSpace(SPACE_B)];
  mockAuthState.value = {
    loading: false,
    error: null,
    status: {
      mode: 'multi-tenant',
      needsSetup: false,
      defaultSpaceSlug: SPACE_A.slug,
      providers: { password: true, magicLink: true, google: false },
      emailDriver: 'console',
      kistSitesEnabled: false,
      user: SUPER_USER,
      spaces: userSpaces,
    },
    user: SUPER_USER,
    spaces: userSpaces,
    activeSpace: userSpaces[0]!,
    spaceReadOnly: false,
    setActiveSpaceSlug: vi.fn(),
    can: () => true,
    refresh,
    hydrateSession: vi.fn(),
    logout: vi.fn().mockResolvedValue(undefined),
  };
  return { refresh };
}

function renderPage() {
  return render(
    <MemoryRouter initialEntries={['/admin']}>
      <LiveAnnouncerProvider>
        <SuperAdminPage />
      </LiveAnnouncerProvider>
    </MemoryRouter>,
  );
}

describe('SuperAdminPage space deletion', () => {
  beforeEach(() => {
    apiFetchMock.mockReset();
  });

  it('requires typing the exact space slug before deleting and refreshes after DELETE', async () => {
    const { refresh } = setupAuth();
    let currentSpaces = [SPACE_A, SPACE_B];

    apiFetchMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/api/admin/super/space-requests')) {
        return { items: [] };
      }
      if (path.startsWith('/api/admin/super/spaces?')) {
        return { items: currentSpaces };
      }
      if (path === `/api/admin/super/spaces/${SPACE_A.id}` && init?.method === 'DELETE') {
        currentSpaces = [SPACE_B];
        return { deleted: true, id: SPACE_A.id, slug: SPACE_A.slug, kistSiteDeprovisioned: false };
      }
      throw new Error(`Unexpected apiFetch: ${init?.method ?? 'GET'} ${path}`);
    });

    renderPage();

    // Switch to All Spaces tab
    const spacesTab = await screen.findByRole('tab', { name: /All Spaces \(2\)/i });
    fireEvent.click(spacesTab);

    // Click Delete for Leith Warm Hub
    const deleteBtn = await screen.findByRole('button', { name: 'Delete Leith Warm Hub' });
    fireEvent.click(deleteBtn);

    // Modal opens with confirmation input and disabled submit button
    const confirmInput = await screen.findByLabelText(/Type "leith-warm-hub" to confirm/i);
    const submitBtn = screen.getByRole('button', {
      name: 'Delete Space Permanently',
    }) as HTMLButtonElement;
    expect(submitBtn.disabled).toBe(true);

    // Wrong slug keeps button disabled
    fireEvent.change(confirmInput, { target: { value: 'wrong-slug' } });
    expect(submitBtn.disabled).toBe(true);

    // Exact slug enables button
    fireEvent.change(confirmInput, { target: { value: 'leith-warm-hub' } });
    expect(submitBtn.disabled).toBe(false);

    // Submit deletion
    fireEvent.click(submitBtn);

    await waitFor(() => {
      expect(apiFetchMock).toHaveBeenCalledWith(
        `/api/admin/super/spaces/${SPACE_A.id}`,
        { method: 'DELETE' },
      );
    });

    await waitFor(() => {
      expect(refresh).toHaveBeenCalled();
    });

    // Deleted space is no longer listed
    await waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Delete Leith Warm Hub' })).toBeNull();
    });
    expect(screen.getByRole('button', { name: 'Delete Glasgow Youth Choir' })).toBeTruthy();
  });

  it('shows an error alert if deleting a space fails', async () => {
    setupAuth();
    apiFetchMock.mockImplementation(async (path: string, init?: { method?: string }) => {
      if (path.startsWith('/api/admin/super/space-requests')) {
        return { items: [] };
      }
      if (path.startsWith('/api/admin/super/spaces?')) {
        return { items: [SPACE_A] };
      }
      if (path === `/api/admin/super/spaces/${SPACE_A.id}` && init?.method === 'DELETE') {
        throw new StudioApiError(500, 'INTERNAL_ERROR', 'Database unavailable');
      }
      throw new Error(`Unexpected apiFetch: ${init?.method ?? 'GET'} ${path}`);
    });

    renderPage();

    const spacesTab = await screen.findByRole('tab', { name: /All Spaces \(1\)/i });
    fireEvent.click(spacesTab);

    fireEvent.click(await screen.findByRole('button', { name: 'Delete Leith Warm Hub' }));

    const confirmInput = await screen.findByLabelText(/Type "leith-warm-hub" to confirm/i);
    fireEvent.change(confirmInput, { target: { value: 'leith-warm-hub' } });
    fireEvent.click(screen.getByRole('button', { name: 'Delete Space Permanently' }));

    const errorText = await screen.findByText('Database unavailable');
    expect(errorText.closest('[role="alert"]')).toBeTruthy();
  });
});
