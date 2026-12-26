import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { apiFetch } from '../lib/api';
import type { AdminEntryDTO } from '../lib/types';
import { IconCheck } from './Icons';
import { ModalDialog } from './ModalDialog';
import { StatusPill } from './StatusPill';

const EMPTY_IDS: readonly string[] = [];

export interface ReferencePickerDialogProps {
  open: boolean;
  onClose: () => void;
  spaceSlug: string;
  allowedContentTypes?: readonly string[];
  selectedEntryIds?: readonly string[];
  excludeEntryId?: string;
  multiple?: boolean;
  onSelect: (entries: AdminEntryDTO[]) => void;
}

export function ReferencePickerDialog({
  open,
  onClose,
  spaceSlug,
  allowedContentTypes,
  selectedEntryIds = EMPTY_IDS,
  excludeEntryId,
  multiple = false,
  onSelect,
}: ReferencePickerDialogProps) {
  const [query, setQuery] = useState('');
  const [typeFilter, setTypeFilter] = useState<string>(
    allowedContentTypes && allowedContentTypes.length === 1 ? (allowedContentTypes[0] ?? '') : '',
  );
  const [items, setItems] = useState<AdminEntryDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [selectedMap, setSelectedMap] = useState<Map<string, AdminEntryDTO>>(new Map());
  const selectionInitializedRef = useRef(false);
  const searchId = useId();
  const typeId = useId();

  const allowedTypesKey = allowedContentTypes ? allowedContentTypes.join(',') : '';
  const stableAllowedTypes = useMemo(
    () => (allowedTypesKey ? allowedTypesKey.split(',').filter(Boolean) : undefined),
    [allowedTypesKey],
  );
  const selectedKey = selectedEntryIds.join(',');

  const loadEntries = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const params = new URLSearchParams({ limit: '50', skip: '0' });
      if (query.trim()) params.set('q', query.trim());
      if (typeFilter) params.set('contentType', typeFilter);

      const res = await apiFetch<{ items: AdminEntryDTO[] }>(
        `/api/admin/spaces/${encodeURIComponent(spaceSlug)}/entries?${params.toString()}`,
      );
      const filtered = res.items.filter((e) => {
        if (excludeEntryId && e.id === excludeEntryId) return false;
        if (stableAllowedTypes && stableAllowedTypes.length > 0) {
          return stableAllowedTypes.includes(e.contentTypeApiId);
        }
        return true;
      });
      setItems(filtered);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load entries.');
    } finally {
      setLoading(false);
    }
  }, [spaceSlug, query, typeFilter, excludeEntryId, stableAllowedTypes]);

  useEffect(() => {
    if (!open) return;
    void loadEntries();
  }, [open, loadEntries]);

  useEffect(() => {
    if (!open) {
      selectionInitializedRef.current = false;
      setSelectedMap(new Map());
      return;
    }
    selectionInitializedRef.current = false;
    if (!selectedKey) {
      setSelectedMap(new Map());
      selectionInitializedRef.current = true;
    }
  }, [open, selectedKey]);

  useEffect(() => {
    if (!open || selectionInitializedRef.current || loading || items.length === 0) return;
    const targetIds = new Set(selectedKey ? selectedKey.split(',') : []);
    const initial = new Map<string, AdminEntryDTO>();
    for (const item of items) {
      if (targetIds.has(item.id)) {
        initial.set(item.id, item);
      }
    }
    setSelectedMap(initial);
    selectionInitializedRef.current = true;
  }, [open, items, loading, selectedKey]);

  const toggleEntry = (entry: AdminEntryDTO) => {
    selectionInitializedRef.current = true;
    setSelectedMap((prev) => {
      const next = new Map(prev);
      if (multiple) {
        if (next.has(entry.id)) next.delete(entry.id);
        else next.set(entry.id, entry);
      } else {
        if (next.has(entry.id)) next.clear();
        else {
          next.clear();
          next.set(entry.id, entry);
        }
      }
      return next;
    });
  };

  return (
    <ModalDialog
      open={open}
      onClose={onClose}
      title={multiple ? 'Choose Referenced Entries' : 'Choose Referenced Entry'}
      description={
        allowedContentTypes?.length
          ? `Allowed content types: ${allowedContentTypes.join(', ')}`
          : 'Search and select an entry to link.'
      }
      size="lg"
      footer={
        <>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={selectedMap.size === 0}
            onClick={() => {
              onSelect(Array.from(selectedMap.values()));
              onClose();
            }}
          >
            <IconCheck size={16} />
            <span>{selectedMap.size > 0 ? `Select (${selectedMap.size})` : 'Select'}</span>
          </button>
        </>
      }
    >
      <div className="stack">
        <search className="row">
          <div className="field" style={{ flex: '2 1 220px' }}>
            <label htmlFor={searchId} className="visually-hidden">
              Search entries
            </label>
            <input
              id={searchId}
              type="search"
              className="field-control"
              placeholder="Search entries…"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
          {allowedContentTypes && allowedContentTypes.length > 1 ? (
            <div className="field" style={{ flex: '1 1 160px' }}>
              <label htmlFor={typeId} className="visually-hidden">
                Filter by content type
              </label>
              <select
                id={typeId}
                className="field-control"
                value={typeFilter}
                onChange={(e) => setTypeFilter(e.target.value)}
              >
                <option value="">All allowed types</option>
                {allowedContentTypes.map((apiId) => (
                  <option key={apiId} value={apiId}>
                    {apiId}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </search>

        {error ? (
          <div className="banner banner-danger" role="alert">
            <div className="banner-content">{error}</div>
          </div>
        ) : null}

        {loading ? (
          <div className="empty-state">
            <div className="spinner" aria-hidden="true" />
            <p className="muted">Loading entries…</p>
          </div>
        ) : items.length === 0 ? (
          <div className="empty-state">
            <p className="muted">No matching entries found.</p>
          </div>
        ) : (
          <div className="linked-list">
            {items.map((entry) => {
              const selected = selectedMap.has(entry.id);
              return (
                <button
                  key={entry.id}
                  type="button"
                  className="linked-card"
                  aria-pressed={selected}
                  onClick={() => toggleEntry(entry)}
                  style={{
                    cursor: 'pointer',
                    textAlign: 'start',
                    borderColor: selected ? 'var(--color-moss)' : undefined,
                    backgroundColor: selected ? 'var(--color-moss-soft)' : undefined,
                  }}
                >
                  <div className="linked-card-info">
                    <strong>{entry.displayValue}</strong>
                    <span className="xs-text muted">
                      {entry.contentTypeName}
                      {entry.slug ? ` · ${entry.slug}` : ''}
                    </span>
                  </div>
                  <StatusPill
                    tone={
                      entry.status === 'published' && entry.hasUnpublishedChanges
                        ? 'changed'
                        : entry.status
                    }
                  />
                </button>
              );
            })}
          </div>
        )}
      </div>
    </ModalDialog>
  );
}
