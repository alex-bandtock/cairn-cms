import React, { useCallback, useEffect, useId, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { usePageTitle } from '../components/AppShell';
import { FieldWrapper } from '../components/FieldWrapper';
import { CairnEmblem, IconAlert } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { useAuth } from '../context/AuthContext';
import { apiFetch, extractFieldErrors, StudioApiError } from '../lib/api';
import type { AuthUserDTO, PublicInviteInspectDTO, SpaceRowDTO, UserSpaceDTO } from '../lib/types';

export function InviteAcceptPage() {
  usePageTitle('Accept Invitation | Cairn Studio');
  const { token = '' } = useParams<{ token: string }>();
  const { hydrateSession, logout } = useAuth();
  const { announce } = useLiveAnnouncer();
  const navigate = useNavigate();

  const [loading, setLoading] = useState(true);
  const [inspect, setInspect] = useState<PublicInviteInspectDTO | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [busy, setBusy] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [conflictType, setConflictType] = useState<'already_member' | 'login_required' | null>(
    null,
  );
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const idPrefix = useId();
  const mountedRef = useRef(true);
  const tokenRef = useRef(token);
  tokenRef.current = token;
  const loadSeqRef = useRef(0);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    loadSeqRef.current += 1;
    setInspect(null);
    setLoadError(null);
    setSubmitError(null);
    setConflictType(null);
    setFieldErrors({});
    setEmail('');
    setBusy(false);
  }, [token]);

  const loadInvite = useCallback(async () => {
    const targetToken = token;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const data = await apiFetch<PublicInviteInspectDTO>(
        `/api/invites/${encodeURIComponent(targetToken)}`,
        { skipUnauthorizedHandler: true },
      );
      if (!mountedRef.current || loadSeqRef.current !== seq || tokenRef.current !== targetToken) {
        return;
      }
      setInspect(data);
      if (data.invite.email) {
        setEmail(data.invite.email);
      }
    } catch (err) {
      if (!mountedRef.current || loadSeqRef.current !== seq || tokenRef.current !== targetToken) {
        return;
      }
      setInspect(null);
      setLoadError(
        err instanceof StudioApiError
          ? err.message
          : 'Unable to load this invitation link.',
      );
    } finally {
      if (mountedRef.current && loadSeqRef.current === seq && tokenRef.current === targetToken) {
        setLoading(false);
      }
    }
  }, [token]);

  useEffect(() => {
    void loadInvite();
  }, [loadInvite]);

  const handleAccept = async (e?: React.FormEvent) => {
    e?.preventDefault();
    const targetToken = token;
    if (!inspect) return;
    setSubmitError(null);
    setFieldErrors({});
    setConflictType(null);
    setBusy(true);

    try {
      const body = inspect.authenticatedUser
        ? {}
        : {
            name: name.trim(),
            email: (inspect.invite.email ?? email).trim(),
            password,
          };

      const res = await apiFetch<{
        user: AuthUserDTO;
        space: SpaceRowDTO;
        role: string;
        spaces: UserSpaceDTO[];
      }>(`/api/invites/${encodeURIComponent(targetToken)}/accept`, {
        method: 'POST',
        body,
        skipUnauthorizedHandler: true,
      });

      if (!mountedRef.current || tokenRef.current !== targetToken) return;
      hydrateSession({ user: res.user, spaces: res.spaces }, res.space.slug);
      announce(`Joined ${res.space.name}`);
      navigate('/', { replace: true });
    } catch (err) {
      if (!mountedRef.current || tokenRef.current !== targetToken) return;
      if (err instanceof StudioApiError) {
        if (err.code === 'ALREADY_A_MEMBER') {
          setConflictType('already_member');
        } else if (err.code === 'ACCOUNT_EXISTS_LOGIN_REQUIRED') {
          setConflictType('login_required');
        }
        setSubmitError(err.message);
        setFieldErrors(extractFieldErrors(err));
      } else {
        setSubmitError('Unable to accept this invitation.');
      }
    } finally {
      if (mountedRef.current && tokenRef.current === targetToken) {
        setBusy(false);
      }
    }
  };

  const handleSignOutAndReload = async () => {
    await logout();
    await loadInvite();
  };

  const emailMismatch =
    Boolean(inspect?.authenticatedUser) &&
    Boolean(inspect?.invite.email) &&
    inspect!.authenticatedUser!.email.toLowerCase() !== inspect!.invite.email!.toLowerCase();

  return (
    <div className="auth-shell">
      <main id="main-content" className="auth-card stack">
        <div className="auth-brand">
          <CairnEmblem size={32} />
          <div>
            <h1 style={{ margin: 0, fontSize: '1.45rem' }}>Space Invitation</h1>
            {inspect ? (
              <p className="small-text muted" style={{ margin: 0 }}>
                Join <strong>{inspect.invite.space.name}</strong> as{' '}
                <span className="badge badge--heather">{inspect.invite.role}</span>
              </p>
            ) : null}
          </div>
        </div>

        {loading ? (
          <div className="row" role="status">
            <div className="spinner" aria-hidden="true" />
            <span>Checking invitation…</span>
          </div>
        ) : loadError || !inspect ? (
          <div className="stack">
            <div className="banner banner-danger" role="alert">
              <span className="banner-icon">
                <IconAlert size={18} />
              </span>
              <div className="banner-content">{loadError || 'Invitation unavailable.'}</div>
            </div>
            <div>
              <Link to="/login" className="btn btn-primary">
                Go to Sign In
              </Link>
            </div>
          </div>
        ) : (
          <div className="stack">
            {submitError ? (
              <div className="banner banner-danger" role="alert">
                <span className="banner-icon">
                  <IconAlert size={18} />
                </span>
                <div className="banner-content stack-sm">
                  <span>{submitError}</span>
                  {conflictType === 'already_member' ? (
                    <div>
                      <Link to="/" className="btn btn-secondary btn-sm">
                        Open Space
                      </Link>
                    </div>
                  ) : null}
                  {conflictType === 'login_required' ? (
                    <div>
                      <Link
                        to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}
                        className="btn btn-secondary btn-sm"
                      >
                        Sign In to Accept
                      </Link>
                    </div>
                  ) : null}
                </div>
              </div>
            ) : null}

            {/* State 2: Authenticated & Email Mismatch */}
            {emailMismatch && inspect.authenticatedUser ? (
              <div className="stack">
                <div className="banner banner-warning" role="alert">
                  <div className="banner-content">
                    This invitation is locked to <strong>{inspect.invite.email}</strong>, but you
                    are currently signed in as <strong>{inspect.authenticatedUser.email}</strong>.
                  </div>
                </div>
                <button
                  type="button"
                  className="btn btn-primary"
                  onClick={() => void handleSignOutAndReload()}
                >
                  Sign Out &amp; Continue
                </button>
              </div>
            ) : inspect.authenticatedUser ? (
              /* State 1: Authenticated & Email Matches (or shareable invite) */
              <div className="stack">
                <p>
                  Signed in as <strong>{inspect.authenticatedUser.name}</strong> (
                  {inspect.authenticatedUser.email}). Ready to join{' '}
                  <strong>{inspect.invite.space.name}</strong> as{' '}
                  <strong>{inspect.invite.role}</strong>.
                </p>
                <button
                  type="button"
                  className="btn btn-primary btn-block"
                  disabled={busy}
                  aria-busy={busy ? 'true' : undefined}
                  onClick={() => void handleAccept()}
                >
                  {busy ? 'Joining Space…' : 'Accept Invitation'}
                </button>
              </div>
            ) : inspect.existingAccount ? (
              /* State 3: Unauthenticated & Existing Account */
              <div className="stack">
                <p>
                  An account already exists for <strong>{inspect.invite.email}</strong>. Sign in
                  first to accept your invitation to <strong>{inspect.invite.space.name}</strong>.
                </p>
                <Link
                  to={`/login?next=${encodeURIComponent(`/invite/${token}`)}`}
                  className="btn btn-primary btn-block"
                >
                  Sign In to Accept
                </Link>
              </div>
            ) : (
              /* State 4: Unauthenticated & New Account */
              <form onSubmit={(e) => void handleAccept(e)} className="stack" noValidate>
                <FieldWrapper
                  id={`${idPrefix}-email`}
                  label="Email Address"
                  required
                  hint={
                    inspect.invite.email
                      ? 'This invitation is assigned to this email address.'
                      : 'Enter the email address you will use to sign in.'
                  }
                  error={fieldErrors.email?.[0]}
                >
                  {(props) => (
                    <input
                      {...props}
                      type="email"
                      className="field-control"
                      autoComplete="email"
                      required
                      readOnly={Boolean(inspect.invite.email)}
                      value={inspect.invite.email ?? email}
                      onChange={(e) => {
                        props.onChange(e);
                        setEmail(e.target.value);
                      }}
                    />
                  )}
                </FieldWrapper>

                <FieldWrapper
                  id={`${idPrefix}-name`}
                  label="Full Name"
                  required
                  error={fieldErrors.name?.[0]}
                >
                  {(props) => (
                    <input
                      {...props}
                      type="text"
                      className="field-control"
                      autoComplete="name"
                      required
                      value={name}
                      onChange={(e) => {
                        props.onChange(e);
                        setName(e.target.value);
                      }}
                    />
                  )}
                </FieldWrapper>

                <FieldWrapper
                  id={`${idPrefix}-password`}
                  label="Create Password"
                  required
                  hint="Minimum 8 characters."
                  error={fieldErrors.password?.[0]}
                >
                  {(props) => (
                    <div className="password-field">
                      <input
                        {...props}
                        type={showPassword ? 'text' : 'password'}
                        className="field-control"
                        autoComplete="new-password"
                        minLength={8}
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
                  {busy ? 'Creating Account…' : 'Create Account & Join Space'}
                </button>
              </form>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
