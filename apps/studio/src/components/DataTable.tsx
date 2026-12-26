import React, { useId } from 'react';

export interface DataTableColumn<T> {
  key: string;
  header: string;
  isRowHeader?: boolean;
  align?: 'start' | 'end';
  render: (row: T) => React.ReactNode;
}

export interface DataTableProps<T> {
  caption: string;
  hideCaptionVisually?: boolean;
  columns: readonly DataTableColumn<T>[];
  rows: readonly T[];
  getRowKey: (row: T) => string;
  emptyState?: React.ReactNode;
  loading?: boolean;
}

export function DataTable<T>({
  caption,
  hideCaptionVisually = false,
  columns,
  rows,
  getRowKey,
  emptyState,
  loading = false,
}: DataTableProps<T>) {
  const captionId = useId();

  if (loading) {
    return (
      <div className="empty-state" role="status" aria-live="polite">
        <div className="spinner" aria-hidden="true" />
        <p className="muted">Loading…</p>
      </div>
    );
  }

  if (rows.length === 0) {
    return (
      <>
        {emptyState ?? (
          <div className="empty-state">
            <p className="muted">No items to display.</p>
          </div>
        )}
      </>
    );
  }

  return (
    <div tabIndex={0} role="region" aria-labelledby={captionId} className="table-wrapper">
      <table className="cairn-table">
        <caption id={captionId} className={hideCaptionVisually ? 'visually-hidden' : undefined}>
          {caption}
        </caption>
        <thead>
          <tr>
            {columns.map((col) => (
              <th
                key={col.key}
                scope="col"
                className={col.align === 'end' ? 'col-end' : undefined}
              >
                {col.header}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={getRowKey(row)}>
              {columns.map((col) =>
                col.isRowHeader ? (
                  <th
                    key={col.key}
                    scope="row"
                    className={col.align === 'end' ? 'col-end' : undefined}
                  >
                    {col.render(row)}
                  </th>
                ) : (
                  <td
                    key={col.key}
                    data-label={col.header}
                    className={col.align === 'end' ? 'col-end' : undefined}
                  >
                    {col.render(row)}
                  </td>
                ),
              )}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
