import React, { useCallback, useEffect, useState } from 'react';
import { IconAlert } from './Icons';
import { useLiveAnnouncer } from './LiveAnnouncer';

export interface FieldControlProps {
  id: string;
  'aria-invalid': 'true' | 'false';
  'aria-describedby'?: string;
  'data-error': string;
  onBlur: React.FocusEventHandler<HTMLElement>;
  onInput: React.FormEventHandler<HTMLElement>;
  onChange: React.FormEventHandler<HTMLElement>;
  onInvalid: React.FormEventHandler<HTMLElement>;
}

export interface FieldWrapperProps {
  id: string;
  label: string;
  required?: boolean;
  hint?: string;
  error?: string | null;
  clientError?: string | null;
  badge?: React.ReactNode;
  resetKey?: number;
  children: (controlProps: FieldControlProps) => React.ReactNode;
}

type ValidatableElement = HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement;

function isValidatable(el: EventTarget | null): el is ValidatableElement {
  return (
    el instanceof HTMLInputElement ||
    el instanceof HTMLTextAreaElement ||
    el instanceof HTMLSelectElement
  );
}

function supportsUserInvalid(): boolean {
  return typeof CSS !== 'undefined' && typeof CSS.supports === 'function'
    ? CSS.supports('selector(:user-invalid)')
    : false;
}

export function FieldWrapper({
  id,
  label,
  required = false,
  hint,
  error,
  clientError,
  badge,
  resetKey,
  children,
}: FieldWrapperProps) {
  const { announce } = useLiveAnnouncer();
  const [nativeInvalid, setNativeInvalid] = useState(false);
  const [nativeMessage, setNativeMessage] = useState<string | null>(null);

  useEffect(() => {
    if (resetKey === undefined) return;
    setNativeInvalid(false);
    setNativeMessage(null);
  }, [resetKey]);

  const hintId = `${id}-hint`;
  const errorId = `${id}-error`;

  const displayError = error || (nativeInvalid ? clientError || nativeMessage || 'Please check this field.' : null);
  const isInvalid = Boolean(displayError);

  const checkElementValidity = useCallback(
    (el: EventTarget | null, shouldAnnounce: boolean) => {
      if (!isValidatable(el)) return;
      let invalid = false;
      if (supportsUserInvalid()) {
        try {
          invalid = el.matches(':user-invalid');
        } catch {
          invalid = !el.validity.valid;
        }
      } else {
        invalid = !el.validity.valid;
        el.classList.toggle('user-invalid-fallback', invalid);
      }

      setNativeInvalid(invalid);
      const msg = invalid ? clientError || el.validationMessage || 'Please check this field.' : null;
      setNativeMessage(msg);

      if (invalid && shouldAnnounce && msg) {
        announce(`${label}: ${msg}`, 'polite', 500);
      }
    },
    [announce, clientError, label],
  );

  const onBlur: React.FocusEventHandler<HTMLElement> = useCallback(
    (e) => {
      checkElementValidity(e.target, true);
    },
    [checkElementValidity],
  );

  const onInput: React.FormEventHandler<HTMLElement> = useCallback((e) => {
    if (!isValidatable(e.target)) return;
    if (e.target.validity.valid) {
      e.target.classList.remove('user-invalid-fallback');
      setNativeInvalid(false);
      setNativeMessage(null);
    }
  }, []);

  const onChange: React.FormEventHandler<HTMLElement> = useCallback(
    (e) => {
      if (!isValidatable(e.target)) return;
      if (e.target.validity.valid) {
        e.target.classList.remove('user-invalid-fallback');
        setNativeInvalid(false);
        setNativeMessage(null);
      } else if (e.target instanceof HTMLSelectElement) {
        checkElementValidity(e.target, true);
      }
    },
    [checkElementValidity],
  );

  const onInvalid: React.FormEventHandler<HTMLElement> = useCallback(
    (e) => {
      if (!isValidatable(e.target)) return;
      if (!supportsUserInvalid()) {
        e.target.classList.add('user-invalid-fallback');
      }
      setNativeInvalid(true);
      setNativeMessage(clientError || e.target.validationMessage || 'Please check this field.');
    },
    [clientError],
  );

  const describedByParts: string[] = [];
  if (hint) describedByParts.push(hintId);
  if (isInvalid) describedByParts.push(errorId);

  const controlProps: FieldControlProps = {
    id,
    'aria-invalid': isInvalid ? 'true' : 'false',
    'aria-describedby': describedByParts.length > 0 ? describedByParts.join(' ') : undefined,
    'data-error': isInvalid ? 'true' : 'false',
    onBlur,
    onInput,
    onChange,
    onInvalid,
  };

  return (
    <div className="field">
      <div className="field-header">
        <label htmlFor={id} className="field-label">
          <span>{label}</span>
          {required ? (
            <span className="field-required" aria-hidden="true">
              *
            </span>
          ) : null}
        </label>
        {badge ? <div>{badge}</div> : null}
      </div>
      {hint ? (
        <p id={hintId} className="field-hint">
          {hint}
        </p>
      ) : null}
      {children(controlProps)}
      {isInvalid ? (
        <p id={errorId} className="field-error">
          <IconAlert size={15} />
          <span>{displayError}</span>
        </p>
      ) : null}
    </div>
  );
}
