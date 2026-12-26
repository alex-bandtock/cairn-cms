import React, { useId, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  CHARITY_REGULATORS,
  REGULATOR_INFO,
  slugifyText,
  validateCharityNumber,
  type CharityRegulator,
} from '@cairn-cms/shared';
import { usePageTitle } from '../components/AppShell';
import { FieldWrapper } from '../components/FieldWrapper';
import { CairnEmblem, IconAlert } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { useAuth } from '../context/AuthContext';
import { apiFetch, extractFieldErrors, StudioApiError } from '../lib/api';
import type { AuthUserDTO, UserSpaceDTO } from '../lib/types';

export function SetupPage() {
  usePageTitle('Initial Setup | Cairn Studio');
  const { status, hydrateSession, refresh } = useAuth();
  const { announce } = useLiveAnnouncer();
  const navigate = useNavigate();

  const mode = status?.mode ?? 'single-tenant';
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);

  const [spaceName, setSpaceName] = useState('');
  const [spaceSlug, setSpaceSlug] = useState('');
  const [slugManual, setSlugManual] = useState(false);
  const [regulator, setRegulator] = useState<CharityRegulator | ''>('');
  const [charityNumber, setCharityNumber] = useState('');

  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [alreadyDone, setAlreadyDone] = useState(false);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});

  const idPrefix = useId();

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFieldErrors({});

    if (mode === 'single-tenant' && regulator && charityNumber.trim()) {
      const check = validateCharityNumber(regulator, charityNumber);
      if (!check.valid) {
        setFieldErrors({ charityNumber: [check.error || 'Invalid charity number'] });
        return;
      }
    }

    const body: Record<string, unknown> = {
      name: name.trim(),
      email: email.trim(),
      password,
    };

    if (mode === 'single-tenant') {
      if (spaceName.trim()) body.spaceName = spaceName.trim();
      if (spaceSlug.trim()) body.spaceSlug = spaceSlug.trim();
      if (regulator) body.regulator = regulator;
      if (charityNumber.trim()) body.charityNumber = charityNumber.trim();
    }

    setBusy(true);
    try {
      const res = await apiFetch<{ user: AuthUserDTO; spaces: UserSpaceDTO[] }>('/api/auth/setup', {
        method: 'POST',
        body,
        skipUnauthorizedHandler: true,
      });
      hydrateSession(res);
      await refresh();
      announce('Setup complete. Welcome to Cairn Studio.');
      if (mode === 'multi-tenant' && res.spaces.length === 0) {
        navigate('/admin', { replace: true });
      } else {
        navigate('/', { replace: true });
      }
    } catch (err) {
      if (err instanceof StudioApiError) {
        if (err.code === 'SETUP_ALREADY_COMPLETED') {
          setAlreadyDone(true);
          setFormError('Initial setup has already been completed.');
        } else {
          setFormError(err.message);
          setFieldErrors(extractFieldErrors(err));
        }
      } else {
        setFormError('Unable to complete setup. Please try again.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <main id="main-content" className="auth-card auth-card--wide">
        <div className="auth-brand">
          <CairnEmblem size={34} />
          <div>
            <h1 style={{ margin: 0, fontSize: '1.55rem' }}>Welcome to Cairn</h1>
            <p className="muted small-text" style={{ margin: 0 }}>
              {mode === 'multi-tenant'
                ? 'Create your initial platform Super-Admin account.'
                : 'Set up your first administrator account and charity space.'}
            </p>
          </div>
        </div>

        {formError ? (
          <div className="banner banner-danger" role="alert" style={{ marginBlockEnd: '1rem' }}>
            <span className="banner-icon">
              <IconAlert size={18} />
            </span>
            <div className="banner-content stack-sm">
              <span>{formError}</span>
              {alreadyDone ? (
                <div>
                  <Link to="/login" className="btn btn-secondary btn-sm">
                    Go to Sign In
                  </Link>
                </div>
              ) : null}
            </div>
          </div>
        ) : null}

        <form onSubmit={(e) => void handleSubmit(e)} className="stack" noValidate>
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
            id={`${idPrefix}-email`}
            label="Email Address"
            required
            error={fieldErrors.email?.[0]}
          >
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

          <FieldWrapper
            id={`${idPrefix}-password`}
            label="Password"
            required
            hint="Use at least 8 characters. A passphrase works well."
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

          {mode === 'single-tenant' ? (
            <fieldset className="field-fieldset">
              <legend>Charity Space Details (optional)</legend>
              <div className="stack">
                <div className="form-grid-2">
                  <FieldWrapper
                    id={`${idPrefix}-spaceName`}
                    label="Charity / Space Name"
                    hint="e.g. Forth Community Pantry"
                    error={fieldErrors.spaceName?.[0]}
                  >
                    {(props) => (
                      <input
                        {...props}
                        type="text"
                        className="field-control"
                        value={spaceName}
                        onChange={(e) => {
                          props.onChange(e);
                          const val = e.target.value;
                          setSpaceName(val);
                          if (!slugManual) setSpaceSlug(slugifyText(val));
                        }}
                      />
                    )}
                  </FieldWrapper>

                  <FieldWrapper
                    id={`${idPrefix}-spaceSlug`}
                    label="Space Slug"
                    hint="Lowercase URL identifier"
                    error={fieldErrors.spaceSlug?.[0]}
                  >
                    {(props) => (
                      <input
                        {...props}
                        type="text"
                        className="field-control mono"
                        value={spaceSlug}
                        onChange={(e) => {
                          props.onChange(e);
                          setSlugManual(true);
                          setSpaceSlug(e.target.value);
                        }}
                      />
                    )}
                  </FieldWrapper>
                </div>

                <div className="form-grid-2">
                  <FieldWrapper
                    id={`${idPrefix}-regulator`}
                    label="Charity Regulator"
                    error={fieldErrors.regulator?.[0]}
                  >
                    {(props) => (
                      <select
                        {...props}
                        className="field-control"
                        value={regulator}
                        onChange={(e) => {
                          props.onChange(e);
                          setRegulator(e.target.value as CharityRegulator | '');
                        }}
                      >
                        <option value="">Not specified</option>
                        {CHARITY_REGULATORS.map((reg) => (
                          <option key={reg} value={reg}>
                            {REGULATOR_INFO[reg].label}
                          </option>
                        ))}
                      </select>
                    )}
                  </FieldWrapper>

                  <FieldWrapper
                    id={`${idPrefix}-charityNum`}
                    label="Charity Registration Number"
                    hint={
                      regulator
                        ? REGULATOR_INFO[regulator].formatHint
                        : 'Select a regulator for format guidance'
                    }
                    error={fieldErrors.charityNumber?.[0]}
                  >
                    {(props) => (
                      <input
                        {...props}
                        type="text"
                        className="field-control mono"
                        value={charityNumber}
                        onChange={(e) => {
                          props.onChange(e);
                          setCharityNumber(e.target.value);
                        }}
                      />
                    )}
                  </FieldWrapper>
                </div>
              </div>
            </fieldset>
          ) : (
            <div className="banner banner-info">
              <div className="banner-content">
                You are creating the initial platform <strong>Super-Admin</strong> account. After
                signing in, you can provision or approve charity spaces from the Super-Admin
                Console.
              </div>
            </div>
          )}

          <button
            type="submit"
            className="btn btn-primary btn-block"
            disabled={busy}
            aria-busy={busy ? 'true' : undefined}
          >
            {busy ? 'Creating Administrator Account…' : 'Complete Setup'}
          </button>
        </form>
      </main>
    </div>
  );
}
