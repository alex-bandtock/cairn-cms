import React from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConfirmDialog } from './ConfirmDialog';
import { DataTable } from './DataTable';
import { FieldWrapper } from './FieldWrapper';
import { LiveAnnouncerProvider } from './LiveAnnouncer';
import { ModalDialog } from './ModalDialog';
import { SortableFieldList } from './SortableFieldList';
import { StatusPill } from './StatusPill';

function renderWithProviders(ui: React.ReactElement) {
  return render(<LiveAnnouncerProvider>{ui}</LiveAnnouncerProvider>);
}

describe('Core accessible UI primitives', () => {
  it('ModalDialog opens native <dialog> via showModal and prevents cancel when isDirty', () => {
    const onClose = vi.fn();
    const onDirtyAttempt = vi.fn();
    const { container } = renderWithProviders(
      <ModalDialog
        open
        onClose={onClose}
        title="Edit Field"
        isDirty
        onDirtyCloseAttempt={onDirtyAttempt}
      >
        <p>Body content</p>
      </ModalDialog>,
    );

    const dialog = container.querySelector('dialog')!;
    expect(dialog).toBeTruthy();
    expect(dialog.hasAttribute('open')).toBe(true);
    expect(dialog.getAttribute('role')).toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBeNull();
    expect(dialog.getAttribute('closedby')).toBe('none');

    const cancelEvt = new Event('cancel', { cancelable: true });
    dialog.dispatchEvent(cancelEvt);
    expect(cancelEvt.defaultPrevented).toBe(true);
    expect(onDirtyAttempt).toHaveBeenCalledTimes(1);
    expect(onClose).not.toHaveBeenCalled();
  });

  it('ConfirmDialog renders danger tone buttons, focuses Cancel with native autofocus, and invokes onConfirm', () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn();
    const { rerender } = renderWithProviders(
      <ConfirmDialog
        open={false}
        onClose={onClose}
        onConfirm={onConfirm}
        title="Delete Entry"
        confirmLabel="Delete Forever"
        tone="danger"
        message={<p>Are you sure?</p>}
      />,
    );

    // Footer must not mount while dialog is closed
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull();

    rerender(
      <LiveAnnouncerProvider>
        <ConfirmDialog
          open
          onClose={onClose}
          onConfirm={onConfirm}
          title="Delete Entry"
          confirmLabel="Delete Forever"
          tone="danger"
          message={<p>Are you sure?</p>}
        />
      </LiveAnnouncerProvider>,
    );

    expect(screen.getByText('Delete Entry')).toBeTruthy();
    const cancelBtn = screen.getByRole('button', { name: 'Cancel' });
    const closeBtn = screen.getByRole('button', { name: 'Close dialog' });
    expect(cancelBtn.hasAttribute('autofocus')).toBe(true);
    expect(cancelBtn.getAttribute('data-autofocus')).toBe('true');
    expect(document.activeElement).toBe(cancelBtn);
    expect(document.activeElement).not.toBe(closeBtn);

    fireEvent.click(screen.getByRole('button', { name: 'Delete Forever' }));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('FieldWrapper renders hint above input and syncs aria-invalid + aria-describedby', () => {
    const { rerender } = renderWithProviders(
      <FieldWrapper id="charity-num" label="Charity Number" hint="Format: SC049812" required>
        {(props) => <input {...props} type="text" />}
      </FieldWrapper>,
    );

    const input = screen.getByLabelText(/Charity Number/i);
    expect(input.getAttribute('aria-invalid')).toBe('false');
    expect(input.getAttribute('aria-describedby')).toBe('charity-num-hint');

    rerender(
      <LiveAnnouncerProvider>
        <FieldWrapper
          id="charity-num"
          label="Charity Number"
          hint="Format: SC049812"
          error="Invalid OSCR number"
        >
          {(props) => <input {...props} type="text" />}
        </FieldWrapper>
      </LiveAnnouncerProvider>,
    );

    const invalidInput = screen.getByLabelText(/Charity Number/i);
    expect(invalidInput.getAttribute('aria-invalid')).toBe('true');
    expect(invalidInput.getAttribute('aria-describedby')).toBe('charity-num-hint charity-num-error');
    expect(screen.getByText('Invalid OSCR number')).toBeTruthy();
  });

  it('StatusPill renders icon and text label', () => {
    const { container } = render(<StatusPill tone="published" />);
    expect(screen.getByText('Published')).toBeTruthy();
    expect(container.querySelector('svg[aria-hidden="true"]')).toBeTruthy();
  });

  it('DataTable renders accessible region, caption, row headers, and data-label attributes', () => {
    render(
      <DataTable
        caption="Charity Events"
        columns={[
          { key: 'title', header: 'Title', isRowHeader: true, render: (r) => r.title },
          { key: 'status', header: 'Status', render: (r) => r.status },
        ]}
        rows={[{ id: '1', title: 'Harvest Supper', status: 'Published' }]}
        getRowKey={(r) => r.id}
      />,
    );

    const region = screen.getByRole('region', { name: 'Charity Events' });
    expect(region.getAttribute('tabindex')).toBe('0');
    const rowHeader = screen.getByRole('rowheader', { name: 'Harvest Supper' });
    expect(rowHeader.tagName).toBe('TH');
    const statusCell = screen.getByRole('cell', { name: 'Published' });
    expect(statusCell.getAttribute('data-label')).toBe('Status');
  });

  it('SortableFieldList reorders items via keyboard Move Up/Down buttons', () => {
    const onReorder = vi.fn();
    renderWithProviders(
      <SortableFieldList
        items={[
          { id: 'title', name: 'Title' },
          { id: 'slug', name: 'Slug' },
        ]}
        onReorder={onReorder}
        renderItem={(item, _idx, controls) => (
          <>
            <span>{item.name}</span>
            <button {...controls.moveUpProps}>Up</button>
            <button {...controls.moveDownProps}>Down</button>
          </>
        )}
      />,
    );

    const moveTitleDown = screen.getByRole('button', { name: 'Move Title down' });
    fireEvent.click(moveTitleDown);
    expect(onReorder).toHaveBeenCalledWith([
      { id: 'slug', name: 'Slug' },
      { id: 'title', name: 'Title' },
    ]);
  });
});
