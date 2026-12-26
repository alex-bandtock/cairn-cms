import React, { useEffect, useId, useRef } from 'react';
import { IconClose } from './Icons';

export interface ModalDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  description?: string;
  size?: 'sm' | 'md' | 'lg';
  closedBy?: 'any' | 'closerequest' | 'none';
  isDirty?: boolean;
  onDirtyCloseAttempt?: () => void;
  footer?: React.ReactNode;
  children: React.ReactNode;
}

const SIZE_MAP: Record<'sm' | 'md' | 'lg', string> = {
  sm: '28rem',
  md: '38rem',
  lg: '54rem',
};

export function ModalDialog({
  open,
  onClose,
  title,
  description,
  size = 'md',
  closedBy = 'any',
  isDirty = false,
  onDirtyCloseAttempt,
  footer,
  children,
}: ModalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleId = useId();
  const descId = useId();

  const effectiveClosedBy = isDirty ? 'none' : closedBy;

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    if (open) {
      if (!dialog.open) {
        dialog.showModal();
      }
      const focusTarget = dialog.querySelector<HTMLElement>(
        '[autofocus], [data-autofocus="true"]',
      );
      if (focusTarget && !focusTarget.hasAttribute('disabled')) {
        focusTarget.focus();
        queueMicrotask(() => {
          if (
            dialog.open &&
            document.activeElement !== focusTarget &&
            !focusTarget.hasAttribute('disabled')
          ) {
            focusTarget.focus();
          }
        });
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleClose = () => {
      dialog.returnValue = '';
      onClose();
    };

    const handleCancel = (event: Event) => {
      if (isDirty) {
        event.preventDefault();
        onDirtyCloseAttempt?.();
      } else if (effectiveClosedBy === 'none') {
        event.preventDefault();
      }
    };

    // Safari fallback for closedby="any" light dismiss on backdrop clicks
    const supportsNativeClosedBy =
      typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;

    const handleBackdropClick = (event: MouseEvent) => {
      if (supportsNativeClosedBy) return;
      if (effectiveClosedBy !== 'any' || isDirty) return;
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const inside =
        event.clientX >= rect.left &&
        event.clientX <= rect.right &&
        event.clientY >= rect.top &&
        event.clientY <= rect.bottom;
      if (!inside) {
        dialog.close();
      }
    };

    dialog.addEventListener('close', handleClose);
    dialog.addEventListener('cancel', handleCancel);
    dialog.addEventListener('click', handleBackdropClick);

    return () => {
      dialog.removeEventListener('close', handleClose);
      dialog.removeEventListener('cancel', handleCancel);
      dialog.removeEventListener('click', handleBackdropClick);
    };
  }, [onClose, isDirty, onDirtyCloseAttempt, effectiveClosedBy]);

  const handleCloseClick = () => {
    if (isDirty) {
      onDirtyCloseAttempt?.();
      return;
    }
    const dialog = dialogRef.current;
    if (dialog?.open) {
      dialog.close();
    } else {
      onClose();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="cairn-dialog"
      aria-labelledby={titleId}
      aria-describedby={description ? descId : undefined}
      style={{ '--dialog-width': SIZE_MAP[size] } as React.CSSProperties}
      {...({ closedby: effectiveClosedBy } as Record<string, string>)}
    >
      <div className="dialog-header">
        <div>
          <h2 id={titleId} className="dialog-title">
            {title}
          </h2>
          {description && (
            <p id={descId} className="dialog-description">
              {description}
            </p>
          )}
        </div>
        <button
          type="button"
          className="btn btn-ghost btn-icon"
          aria-label="Close dialog"
          onClick={handleCloseClick}
        >
          <IconClose size={18} />
        </button>
      </div>
      <div className="dialog-body">{open ? children : null}</div>
      {open && footer ? <div className="dialog-footer">{footer}</div> : null}
    </dialog>
  );
}
