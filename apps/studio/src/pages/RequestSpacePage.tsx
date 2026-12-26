import React, { useId, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  CHARITY_REGULATORS,
  REGULATOR_INFO,
  slugifyText,
  validateCharityNumber,
  type CharityRegulator,
} from '@cairn-cms/shared';
import { usePageTitle } from '../components/AppShell';
import { FieldWrapper } from '../components/FieldWrapper';
import { CairnEmblem, IconAlert, IconCheck } from '../components/Icons';
import { useLiveAnnouncer } from '../components/LiveAnnouncer';
import { useAuth } from '../context/AuthContext';
import { apiFetch, extractFieldErrors, StudioApiError } from '../lib/api';
import type { SpaceRequestRowDTO } from '../lib/types';

export function RequestSpacePage() {
  usePageTitle('Request a Charity Space | Cairn');
  const { status } = useAuth();
  const { announce } = useLiveAnnouncer();

  const [charityName, setCharityName] = useState('');
  const [requestedSlug, setRequestedSlug] = useState('');
  const [slugManual, setSlugManual] = useState(false);
  const [regulator, setRegulator] = useState<CharityRegulator>('oscr');
  const [charityNumber, setCharityNumber] = useState('');
  const [contactName, setContactName] = useState('');
  const [contactEmail, setContactEmail] = useState('');
  const [websiteUrl, setWebsiteUrl] = useState('');
  const [notes, setNotes] = useState('');
  const [websiteHp, setWebsiteHp] = useState('');

  const [busy, setBusy] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[]>>({});
  const [submitted, setSubmitted] = useState<SpaceRequestRowDTO | null>(null);
  const idPrefix = useId();

  if (status && status.mode !== 'multi-tenant') {
    return (
      <div className="auth-shell">
        <main id="main-content" className="auth-card stack">
          <div className="auth-brand">
            <CairnEmblem size={32} />
            <h1 style={{ margin: 0, fontSize: '1.45rem' }}>Single-Tenant Instance</h1>
          </div>
          <p className="muted">
            This Cairn CMS instance is running in single-tenant mode. Public charity space requests
            are disabled.
          </p>
          <div>
            <Link to="/login" className="btn btn-primary">
              Go to Sign In
            </Link>
          </div>
        </main>
      </div>
    );
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    setFieldErrors({});

    const check = validateCharityNumber(regulator, charityNumber);
    if (!check.valid) {
      setFieldErrors({ charityNumber: [check.error || 'Invalid charity registration number'] });
      return;
    }

    const body: Record<string, unknown> = {
      charityName: charityName.trim(),
      regulator,
      charityNumber: check.normalized,
      contactName: contactName.trim(),
      contactEmail: contactEmail.trim(),
      website_hp: websiteHp,
    };
    if (requestedSlug.trim()) body.requestedSlug = requestedSlug.trim();
    if (websiteUrl.trim()) body.websiteUrl = websiteUrl.trim();
    if (notes.trim()) body.notes = notes.trim();

    setBusy(true);
    try {
      const res = await apiFetch<{ request: SpaceRequestRowDTO }>('/api/public/space-requests', {
        method: 'POST',
        body,
        skipUnauthorizedHandler: true,
      });
      setSubmitted(res.request);
      announce('Your charity space request has been submitted.');
    } catch (err) {
      if (err instanceof StudioApiError) {
        if (err.code === 'SLUG_ALREADY_TAKEN') {
          setFieldErrors({ requestedSlug: [err.message] });
        }
        setFormError(err.message);
        setFieldErrors((prev) => ({ ...prev, ...extractFieldErrors(err) }));
      } else {
        setFormError('Unable to submit your request right now.');
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-shell">
      <main id="main-content" className="auth-card auth-card--wide stack">
        <div className="auth-brand">
          <CairnEmblem size={34} />
          <div>
            <h1 style={{ margin: 0, fontSize: '1.55rem' }}>Request a Charity Space</h1>
            <p className="muted small-text" style={{ margin: 0 }}>
              Free or at-cost headless CMS hosting for registered Scottish &amp; UK charities.
            </p>
          </div>
        </div>

        {submitted ? (
          <div className="stack">
            <div className="banner banner-success" role="status">
              <span className="banner-icon">
                <IconCheck size={18} />
              </span>
              <div className="banner-content stack-sm">
                <span className="banner-title">Request Received</span>
                <p style={{ margin: 0 }}>
                  Thank you — we have recorded your request for{' '}
                  <strong>{submitted.charityName}</strong> (<code>{submitted.charityNumber}</code>,
                  slug <code>{submitted.requestedSlug}</code>).
                </p>
                <p style={{ margin: 0 }}>
                  What happens next: a Cairn administrator will verify your charity registration and
                  send an administrator invitation link to{' '}
                  <strong>{submitted.contactEmail}</strong>.
                </p>
              </div>
            </div>
            <div>
              <Link to="/login" className="btn btn-secondary">
                Back to Sign In
              </Link>
            </div>
          </div>
        ) : (
          <form onSubmit={(e) => void handleSubmit(e)} className="stack" noValidate>
            {formError ? (
              <div className="banner banner-danger" role="alert">
                <span className="banner-icon">
                  <IconAlert size={18} />
                </span>
                <div className="banner-content">{formError}</div>
              </div>
            ) : null}

            <div className="form-grid-2">
              <FieldWrapper
                id={`${idPrefix}-charityName`}
                label="Charity Name"
                required
                error={fieldErrors.charityName?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control"
                    required
                    value={charityName}
                    onChange={(e) => {
                      props.onChange(e);
                      const val = e.target.value;
                      setCharityName(val);
                      if (!slugManual) setRequestedSlug(slugifyText(val));
                    }}
                  />
                )}
              </FieldWrapper>

              <FieldWrapper
                id={`${idPrefix}-slug`}
                label="Requested Space Slug"
                hint="Lowercase letters, numbers, and hyphens"
                error={fieldErrors.requestedSlug?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control mono"
                    value={requestedSlug}
                    onChange={(e) => {
                      props.onChange(e);
                      setSlugManual(true);
                      setRequestedSlug(e.target.value);
                    }}
                  />
                )}
              </FieldWrapper>
            </div>

            <div className="form-grid-2">
              <FieldWrapper
                id={`${idPrefix}-regulator`}
                label="Charity Regulator"
                required
                error={fieldErrors.regulator?.[0]}
              >
                {(props) => (
                  <select
                    {...props}
                    className="field-control"
                    required
                    value={regulator}
                    onChange={(e) => {
                      props.onChange(e);
                      setRegulator(e.target.value as CharityRegulator);
                    }}
                  >
                    {CHARITY_REGULATORS.map((reg) => (
                      <option key={reg} value={reg}>
                        {REGULATOR_INFO[reg].label}
                      </option>
                    ))}
                  </select>
                )}
              </FieldWrapper>

              <FieldWrapper
                id={`${idPrefix}-charityNumber`}
                label="Charity Registration Number"
                required
                hint={REGULATOR_INFO[regulator].formatHint}
                error={fieldErrors.charityNumber?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control mono"
                    required
                    value={charityNumber}
                    onChange={(e) => {
                      props.onChange(e);
                      setCharityNumber(e.target.value);
                    }}
                  />
                )}
              </FieldWrapper>
            </div>

            <div className="form-grid-2">
              <FieldWrapper
                id={`${idPrefix}-contactName`}
                label="Your Name"
                required
                error={fieldErrors.contactName?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="text"
                    className="field-control"
                    autoComplete="name"
                    required
                    value={contactName}
                    onChange={(e) => {
                      props.onChange(e);
                      setContactName(e.target.value);
                    }}
                  />
                )}
              </FieldWrapper>

              <FieldWrapper
                id={`${idPrefix}-contactEmail`}
                label="Contact Email"
                required
                error={fieldErrors.contactEmail?.[0]}
              >
                {(props) => (
                  <input
                    {...props}
                    type="email"
                    className="field-control"
                    autoComplete="email"
                    required
                    value={contactEmail}
                    onChange={(e) => {
                      props.onChange(e);
                      setContactEmail(e.target.value);
                    }}
                  />
                )}
              </FieldWrapper>
            </div>

            <FieldWrapper
              id={`${idPrefix}-website`}
              label="Charity Website (optional)"
              hint="Include https:// (e.g. https://forthpantry.org.uk)"
              error={fieldErrors.websiteUrl?.[0]}
            >
              {(props) => (
                <input
                  {...props}
                  type="url"
                  className="field-control"
                  value={websiteUrl}
                  onChange={(e) => {
                    props.onChange(e);
                    setWebsiteUrl(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>

            <FieldWrapper
              id={`${idPrefix}-notes`}
              label="Tell us about your charity (optional)"
              hint="Briefly describe your work and what website you plan to power with Cairn."
              error={fieldErrors.notes?.[0]}
            >
              {(props) => (
                <textarea
                  {...props}
                  className="field-control"
                  rows={3}
                  maxLength={2000}
                  value={notes}
                  onChange={(e) => {
                    props.onChange(e);
                    setNotes(e.target.value);
                  }}
                />
              )}
            </FieldWrapper>

            {/* Accessible anti-spam honeypot */}
            <div className="visually-hidden" aria-hidden="true">
              <label htmlFor={`${idPrefix}-hp`}>Leave this field blank</label>
              <input
                id={`${idPrefix}-hp`}
                name="website_hp"
                type="text"
                tabIndex={-1}
                autoComplete="off"
                value={websiteHp}
                onChange={(e) => setWebsiteHp(e.target.value)}
              />
            </div>

            <div className="row-between">
              <Link to="/login" className="btn btn-ghost">
                Back to Sign In
              </Link>
              <button
                type="submit"
                className="btn btn-primary"
                disabled={busy}
                aria-busy={busy ? 'true' : undefined}
              >
                {busy ? 'Submitting Request…' : 'Submit Charity Space Request'}
              </button>
            </div>
          </form>
        )}
      </main>
    </div>
  );
}
