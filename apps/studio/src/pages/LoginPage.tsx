import React, { useEffect, useId, useState } from 'react';
import { Link, Navigate, useNavigate, useSearchParams } from 'react-router-dom';
import { usePageTitle } from '../components/AppShell';
import { FieldWrapper } from '../components/FieldWrapper';
import { KistEmblem, IconAlert, IconCheck } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { useAuth } from '../context/AuthContext';
import { apiFetch, StudioApiError } from '../lib/api';
import { isSafeRedirectPath } from '../lib/format';
import type { AuthUserDTO, UserSpaceDTO } from '../lib/types';

export function LoginPage() {
  usePageTitle('Sign In | Kist Studio');
  const { status, user, hydrateSession } = useAuth();
  const { announce } = useLiveAnnouncer();
  const navigate = useNavigate();
  const [searchParams] = useSearchParams();

  const nextPath = isSafeRedirectPath(searchParams.get('next'));
  const isApiAuthorizeRedirect = nextPath.startsWith('/api/auth/sites-authorize');
  const oauthErrorParam = searchParams.get('error');

  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [magicOpen, setMagicOpen] = useState(false);
  const [magicEmail, setMagicEmail] = useState('');
  const [magicBusy, setMagicBusy] = useState(false);
  const [magicSentMsg, setMagicSentMsg] = useState<string | null>(null);
  const [magicError, setMagicError] = useState<string | null>(null);

  const idPrefix = useId();

  useEffect(() => {
    if (user && isApiAuthorizeRedirect) {
      window.location.assign(nextPath);
    }
  }, [user, isApiAuthorizeRedirect, nextPath]);

  if (user) {
    if (isApiAuthorizeRedirect) {
      return (
        <div className="auth-shell">
          <main id="main-content" className="auth-card row" role="status" aria-live="polite">
            <div className="spinner" aria-hidden="true" />
            <span>Redirecting to Kist Sites…</span>
          </main>
        </div>
      );
    }
    return <Navigate to={nextPath} replace />;
  }

  const oauthBannerMessage =
    oauthErrorParam === 'oauth_denied'
      ? 'Google sign-in was cancelled or denied.'
      : oauthErrorParam === 'account_not_found'
        ? 'No Kist account exists for that Google email address. Ask an administrator for an invite.'
        : null;

  const handlePasswordLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!email.trim() || !password) {
      setError('Enter both your email address and password.');
      return;
    }

    setBusy(true);
    try {
      const res = await apiFetch<{ user: AuthUserDTO; spaces: UserSpaceDTO[] }>('/api/auth/login', {
        method: 'POST',
        body: { email: email.trim(), password },
        skipUnauthorizedHandler: true,
      });
      hydrateSession(res);
      announce(`Signed in as ${res.user.name}`);
      if (isApiAuthorizeRedirect) {
        window.location.assign(nextPath);
      } else {
        navigate(nextPath, { replace: true });
      }
    } catch (err) {
      if (err instanceof StudioApiError) {
        if (err.code === 'RATE_LIMITED') {
          setError('Too many sign-in attempts. Please wait a few minutes and try again.');
        } else {
          setError(err.message);
        }
      } else {
        setError('Unable to sign in right now. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  const handleMagicLinkRequest = async (e: React.FormEvent) => {
    e.preventDefault();
    setMagicError(null);
    setMagicSentMsg(null);
    if (!magicEmail.trim()) {
      setMagicError('Enter your email address.');
      return;
    }
    setMagicBusy(true);
    try {
      const res = await apiFetch<{ ok: boolean; message: string }>('/api/auth/magic-link/request', {
        method: 'POST',
        body: { email: magicEmail.trim() },
        skipUnauthorizedHandler: true,
      });
      setMagicSentMsg(
        res.message || 'If an account exists for that email, a sign-in link has been sent.',
      );
      announce('Sign-in link requested');
    } catch (err) {
      setMagicError(err instanceof StudioApiError ? err.message : 'Unable to request magic link.');
    } finally {
      setMagicBusy(false);
    }
  };

  const googleStartHref =
    nextPath && nextPath !== '/'
      ? `/api/auth/google/start?redirectTo=${encodeURIComponent(nextPath)}`
      : '/api/auth/google/start';

  return (
    <div className="auth-shell">
      <main id="main-content" className="auth-card">
        <div className="auth-brand">
          <KistEmblem size={34} />
          <div>
            <h1 style={{ margin: 0, fontSize: '1.55rem' }}>Sign in to Kist</h1>
            <p className="muted small-text" style={{ margin: 0 }}>
              Warm, calm content publishing for UK charities.
            </p>
          </div>
        </div>

        {oauthBannerMessage ? (
          <div className="banner banner-warning" role="alert" style={{ marginBlockEnd: '1rem' }}>
            <span className="banner-icon">
              <IconAlert size={18} />
            </span>
            <div className="banner-content">{oauthBannerMessage}</div>
          </div>
        ) : null}

        {error ? (
          <div className="banner banner-danger" role="alert" style={{ marginBlockEnd: '1rem' }}>
            <span className="banner-icon">
              <IconAlert size={18} />
            </span>
            <div className="banner-content">{error}</div>
          </div>
        ) : null}

        <form onSubmit={(e) => void handlePasswordLogin(e)} className="stack" noValidate>
          <FieldWrapper id={`${idPrefix}-email`} label="Email Address" required>
            {(props) => (
              <input
                {...props}
                type="email"
                className="field-control"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => {
                  props.onChange(e);
                  setEmail(e.target.value);
                }}
              />
            )}
          </FieldWrapper>

          <FieldWrapper id={`${idPrefix}-password`} label="Password" required>
            {(props) => (
              <div className="password-field">
                <input
                  {...props}
                  type={showPassword ? 'text' : 'password'}
                  className="field-control"
                  autoComplete="current-password"
                  required
                  value={password}
                  onChange={(e) => {
                    props.onChange(e);
                    setPassword(e.target.value);
                  }}
                />
                <button
                  type="button"
                  className="btn btn-secondary"
                  aria-pressed={showPassword}
                  onClick={() => setShowPassword((v) => !v)}
                >
                  {showPassword ? 'Hide' : 'Show'}
                </button>
              </div>
            )}
          </FieldWrapper>

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={busy}
            aria-busy={busy ? 'true' : undefined}
          >
            {busy ? 'Signing in…' : 'Sign in'}
          </button>
        </form>

        {status?.providers.google ? (
          <div style={{ marginBlockStart: '1rem' }}>
            <a href={googleStartHref} className="btn btn-secondary btn-block">
              Continue with Google
            </a>
          </div>
        ) : null}

        {status?.providers.magicLink ? (
          <div
            style={{
              marginBlockStart: '1.25rem',
              paddingBlockStart: '1rem',
              borderBlockStart: '1px solid var(--color-border)',
            }}
          >
            <button
              type="button"
              className="btn btn-ghost btn-sm"
              aria-expanded={magicOpen}
              onClick={() => setMagicOpen((v) => !v)}
            >
              {magicOpen ? 'Hide email sign-in link' : 'Prefer a passwordless email link?'}
            </button>

            {magicOpen ? (
              <form
                onSubmit={(e) => void handleMagicLinkRequest(e)}
                className="stack-sm"
                style={{ marginBlockStart: '0.75rem' }}
              >
                {magicError ? (
                  <div className="banner banner-danger" role="alert">
                    <div className="banner-content">{magicError}</div>
                  </div>
                ) : null}
                {magicSentMsg ? (
                  <div className="banner banner-success" role="status">
                    <span className="banner-icon">
                      <IconCheck size={16} />
                    </span>
                    <div className="banner-content stack-sm">
                      <span>{magicSentMsg}</span>
                      {status.emailDriver === 'console' ? (
                        <span className="xs-text muted">
                          Development console email mode is active — check the API server logs for
                          your sign-in link.
                        </span>
                      ) : null}
                    </div>
                  </div>
                ) : null}

                <FieldWrapper id={`${idPrefix}-magic-email`} label="Account Email" required>
                  {(props) => (
                    <input
                      {...props}
                      type="email"
                      className="field-control"
                      autoComplete="email"
                      required
                      value={magicEmail}
                      onChange={(e) => {
                        props.onChange(e);
                        setMagicEmail(e.target.value);
                      }}
                    />
                  )}
                </FieldWrapper>

                <button
                  type="submit"
                  className="btn btn-secondary"
                  disabled={magicBusy}
                  aria-busy={magicBusy ? 'true' : undefined}
                >
                  {magicBusy ? 'Sending link…' : 'Email me a sign-in link'}
                </button>
              </form>
            ) : null}
          </div>
        ) : null}

        {status?.mode === 'multi-tenant' ? (
          <div
            style={{
              marginBlockStart: '1.25rem',
              paddingBlockStart: '1rem',
              borderBlockStart: '1px solid var(--color-border)',
              textAlign: 'center',
            }}
          >
            <p className="small-text muted" style={{ margin: 0 }}>
              Need a space for your UK charity?{' '}
              <Link to="/request-space">Request a charity space</Link>
            </p>
          </div>
        ) : null}
      </main>
    </div>
  );
}
