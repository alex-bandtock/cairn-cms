import React, { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { usePageTitle } from '../components/AppShell';
import { CairnEmblem, IconAlert } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { useAuth } from '../context/AuthContext';
import { apiFetch, StudioApiError } from '../lib/api';
import type { AuthUserDTO, UserSpaceDTO } from '../lib/types';

// Module-level deduplication so React StrictMode double-effect never consumes a single-use token twice
const inFlightVerifications = new Map<
  string,
  Promise<{ user: AuthUserDTO; spaces: UserSpaceDTO[] }>
>();

export function MagicLinkVerifyPage() {
  usePageTitle('Signing In | Cairn Studio');
  const [searchParams] = useSearchParams();
  const token = searchParams.get('token')?.trim() ?? '';
  const { hydrateSession } = useAuth();
  const { announce } = useLiveAnnouncer();
  const navigate = useNavigate();

  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!token) {
      setError('This sign-in link is missing a token.');
      return;
    }

    let cancelled = false;
    let promise = inFlightVerifications.get(token);
    if (!promise) {
      promise = apiFetch<{ user: AuthUserDTO; spaces: UserSpaceDTO[] }>(
        '/api/auth/magic-link/verify',
        {
          method: 'POST',
          body: { token },
          skipUnauthorizedHandler: true,
        },
      );
      inFlightVerifications.set(token, promise);
    }

    promise
      .then((res) => {
        if (cancelled) return;
        hydrateSession(res);
        announce('Signed in successfully');
        navigate('/', { replace: true });
      })
      .catch((err) => {
        if (cancelled) return;
        setError(
          err instanceof StudioApiError
            ? err.message
            : 'This sign-in link is invalid or has expired.',
        );
      });

    return () => {
      cancelled = true;
    };
  }, [token, hydrateSession, announce, navigate]);

  return (
    <div className="auth-shell">
      <main id="main-content" className="auth-card stack">
        <div className="auth-brand">
          <CairnEmblem size={32} />
          <h1 style={{ margin: 0, fontSize: '1.4rem' }}>Magic Link Sign-In</h1>
        </div>

        {error ? (
          <div className="stack">
            <div className="banner banner-danger" role="alert">
              <span className="banner-icon">
                <IconAlert size={18} />
              </span>
              <div className="banner-content">{error}</div>
            </div>
            <div>
              <Link to="/login" className="btn btn-primary">
                Back to Sign In
              </Link>
            </div>
          </div>
        ) : (
          <div className="row" role="status" aria-live="polite">
            <div className="spinner" aria-hidden="true" />
            <span>Verifying your sign-in link…</span>
          </div>
        )}
      </main>
    </div>
  );
}
