import React, { createContext, useCallback, useContext, useEffect, useMemo, useState } from 'react';
import { hasCapability, type Capability } from '@cairn-cms/shared';
import { apiFetch, setUnauthorizedListener } from '../lib/api';
import { isSpaceReadOnly } from '../lib/rbac-ui';
import type { AuthStatusResponse, AuthUserDTO, UserSpaceDTO } from '../lib/types';

const ACTIVE_SPACE_STORAGE_KEY = 'cairn:activeSpaceSlug';

export interface AuthContextValue {
  loading: boolean;
  error: string | null;
  status: AuthStatusResponse | null;
  user: AuthUserDTO | null;
  spaces: UserSpaceDTO[];
  activeSpace: UserSpaceDTO | null;
  spaceReadOnly: boolean;
  setActiveSpaceSlug: (slug: string) => void;
  can: (capability: Capability) => boolean;
  refresh: (preferredSpaceSlug?: string) => Promise<AuthStatusResponse | null>;
  hydrateSession: (
    payload: { user: AuthUserDTO; spaces: UserSpaceDTO[] },
    preferredSpaceSlug?: string,
  ) => void;
  logout: () => Promise<void>;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function resolveInitialSpaceSlug(
  spaces: UserSpaceDTO[],
  defaultSpaceSlug: string | undefined,
  preferred?: string,
): string | null {
  if (spaces.length === 0) return null;
  if (preferred && spaces.some((s) => s.slug === preferred)) {
    return preferred;
  }
  try {
    const stored = window.localStorage.getItem(ACTIVE_SPACE_STORAGE_KEY);
    if (stored && spaces.some((s) => s.slug === stored)) {
      return stored;
    }
  } catch {
    // ignore storage access issues
  }
  if (defaultSpaceSlug && spaces.some((s) => s.slug === defaultSpaceSlug)) {
    return defaultSpaceSlug;
  }
  return spaces[0]?.slug ?? null;
}

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [status, setStatus] = useState<AuthStatusResponse | null>(null);
  const [activeSpaceSlug, setActiveSpaceSlugState] = useState<string | null>(null);

  const persistSpaceSlug = useCallback((slug: string | null) => {
    setActiveSpaceSlugState(slug);
    try {
      if (slug) {
        window.localStorage.setItem(ACTIVE_SPACE_STORAGE_KEY, slug);
      } else {
        window.localStorage.removeItem(ACTIVE_SPACE_STORAGE_KEY);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  const refresh = useCallback(
    async (preferredSpaceSlug?: string): Promise<AuthStatusResponse | null> => {
      try {
        const data = await apiFetch<AuthStatusResponse>('/api/auth/status', {
          skipUnauthorizedHandler: true,
        });
        setStatus(data);
        setError(null);
        const resolved = resolveInitialSpaceSlug(
          data.spaces,
          data.defaultSpaceSlug,
          preferredSpaceSlug,
        );
        persistSpaceSlug(resolved);
        return data;
      } catch (err) {
        setError(err instanceof Error ? err.message : 'Unable to reach Cairn API.');
        return null;
      } finally {
        setLoading(false);
      }
    },
    [persistSpaceSlug],
  );

  useEffect(() => {
    void refresh();
  }, [refresh]);

  useEffect(() => {
    setUnauthorizedListener(() => {
      setStatus((prev) => (prev ? { ...prev, user: null, spaces: [] } : prev));
      persistSpaceSlug(null);
    });
    return () => setUnauthorizedListener(null);
  }, [persistSpaceSlug]);

  const hydrateSession = useCallback(
    (payload: { user: AuthUserDTO; spaces: UserSpaceDTO[] }, preferredSpaceSlug?: string) => {
      setStatus((prev) => {
        const next: AuthStatusResponse = prev
          ? {
              ...prev,
              needsSetup: false,
              user: payload.user,
              spaces: payload.spaces,
            }
          : {
              needsSetup: false,
              mode: 'single-tenant',
              defaultSpaceSlug: payload.spaces[0]?.slug ?? '',
              providers: { password: true, magicLink: false, google: false },
              emailDriver: 'console',
              user: payload.user,
              spaces: payload.spaces,
            };
        const resolved = resolveInitialSpaceSlug(
          next.spaces,
          next.defaultSpaceSlug,
          preferredSpaceSlug,
        );
        persistSpaceSlug(resolved);
        return next;
      });
    },
    [persistSpaceSlug],
  );

  const logout = useCallback(async () => {
    try {
      await apiFetch('/api/auth/logout', { method: 'POST', skipUnauthorizedHandler: true });
    } catch {
      // Clear local session even if server session was already gone
    }
    setStatus((prev) => (prev ? { ...prev, user: null, spaces: [] } : prev));
    persistSpaceSlug(null);
  }, [persistSpaceSlug]);

  const user = status?.user ?? null;
  const spaces = status?.spaces ?? [];

  const activeSpace = useMemo(() => {
    if (spaces.length === 0) return null;
    if (activeSpaceSlug) {
      const found = spaces.find((s) => s.slug === activeSpaceSlug);
      if (found) return found;
    }
    return spaces[0] ?? null;
  }, [spaces, activeSpaceSlug]);

  const spaceReadOnly = useMemo(
    () => isSpaceReadOnly(activeSpace?.status, Boolean(user?.isSuperAdmin)),
    [activeSpace?.status, user?.isSuperAdmin],
  );

  const can = useCallback(
    (capability: Capability): boolean => {
      if (!user) return false;
      return hasCapability(activeSpace?.role, capability, user.isSuperAdmin);
    },
    [user, activeSpace?.role],
  );

  const setActiveSpaceSlug = useCallback(
    (slug: string) => {
      if (spaces.some((s) => s.slug === slug)) {
        persistSpaceSlug(slug);
      }
    },
    [spaces, persistSpaceSlug],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      loading,
      error,
      status,
      user,
      spaces,
      activeSpace,
      spaceReadOnly,
      setActiveSpaceSlug,
      can,
      refresh,
      hydrateSession,
      logout,
    }),
    [
      loading,
      error,
      status,
      user,
      spaces,
      activeSpace,
      spaceReadOnly,
      setActiveSpaceSlug,
      can,
      refresh,
      hydrateSession,
      logout,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error('useAuth must be used within an AuthProvider');
  }
  return ctx;
}
