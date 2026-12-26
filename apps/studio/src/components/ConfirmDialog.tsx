import React, { useCallback } from 'react';
import { ModalDialog } from './ModalDialog';

export interface ConfirmDialogProps {
  open: boolean;
  onClose: () => void;
  onConfirm: () => void | Promise<void>;
  title: string;
  message: React.ReactNode;
  confirmLabel?: string;
  cancelLabel?: string;
  tone?: 'danger' | 'primary';
  busy?: boolean;
  confirmDisabled?: boolean;
}

export function ConfirmDialog({
  open,
  onClose,
  onConfirm,
  title,
  message,
  confirmLabel = 'Confirm',
  cancelLabel = 'Cancel',
  tone = 'danger',
  busy = false,
  confirmDisabled = false,
}: ConfirmDialogProps) {
  const cancelRefCallback = useCallback(
    (el: HTMLButtonElement | null) => {
      if (!el) return;
      if (tone === 'danger') {
        el.setAttribute('autofocus', '');
      } else {
        el.removeAttribute('autofocus');
      }
    },
    [tone],
  );

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={title}
      size="sm"
      closedBy={busy ? 'none' : 'any'}
      footer={
        <>
          <button
            ref={cancelRefCallback}
            type="button"
            className="btn btn-secondary"
            onClick={onClose}
            disabled={busy}
            data-autofocus={tone === 'danger' ? 'true' : undefined}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={tone === 'danger' ? 'btn btn-danger' : 'btn btn-primary'}
            onClick={() => void onConfirm()}
            disabled={busy || confirmDisabled}
            aria-busy={busy ? 'true' : undefined}
          >
            {busy ? 'Working…' : confirmLabel}
          </button>
        </>
      }
    >
      <div className="stack-sm">{message}</div>
    </ModalDialog>
  );
}
