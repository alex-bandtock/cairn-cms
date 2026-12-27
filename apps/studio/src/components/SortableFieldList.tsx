import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLiveAnnouncer } from './LiveAnnouncer';

export interface SortableItemControls {
  dragHandleProps: React.ButtonHTMLAttributes<HTMLButtonElement>;
  moveUpProps: React.ButtonHTMLAttributes<HTMLButtonElement>;
  moveDownProps: React.ButtonHTMLAttributes<HTMLButtonElement>;
  isDragging: boolean;
}

export interface SortableFieldListProps<T extends { id: string; name: string }> {
  items: readonly T[];
  onReorder: (nextItems: T[]) => void;
  disabled?: boolean;
  renderItem: (item: T, index: number, controls: SortableItemControls) => React.ReactNode;
}

export function SortableFieldList<T extends { id: string; name: string }>({
  items,
  onReorder,
  disabled = false,
  renderItem,
}: SortableFieldListProps<T>) {
  const { announce } = useLiveAnnouncer();
  const listRef = useRef<HTMLUListElement | null>(null);
  const focusRafRef = useRef<number | null>(null);
  const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
  const [dropIndex, setDropIndex] = useState<number | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    fromIndex: number;
    currentDrop: number;
  } | null>(null);

  const commitMove = useCallback(
    (fromIndex: number, toIndex: number) => {
      if (fromIndex === toIndex || fromIndex < 0 || toIndex < 0 || toIndex >= items.length) return;
      const movedItem = items[fromIndex];
      if (!movedItem) return;

      const next = [...items];
      const [removed] = next.splice(fromIndex, 1);
      if (!removed) return;
      next.splice(toIndex, 0, removed);
      onReorder(next);
      announce(`Moved ${movedItem.name} to position ${toIndex + 1} of ${next.length}`, 'polite', 150);
    },
    [items, onReorder, announce],
  );

  const clearDrag = useCallback(() => {
    dragStateRef.current = null;
    setDraggingIndex(null);
    setDropIndex(null);
    document.documentElement.classList.remove('cairn-dragging');
    const list = listRef.current;
    if (list) {
      delete list.dataset.drop;
      list.style.removeProperty('--drop-x');
      list.style.removeProperty('--drop-y');
      list.style.removeProperty('--drop-w');
    }
  }, []);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && dragStateRef.current) {
        clearDrag();
        announce('Reorder cancelled', 'polite', 50);
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      document.documentElement.classList.remove('cairn-dragging');
      if (focusRafRef.current !== null) {
        window.cancelAnimationFrame(focusRafRef.current);
        focusRafRef.current = null;
      }
    };
  }, [clearDrag, announce]);

  const computeDropTarget = useCallback((clientY: number) => {
    const list = listRef.current;
    if (!list) return 0;
    const itemEls = Array.from(list.querySelectorAll<HTMLLIElement>(':scope > li'));
    if (itemEls.length === 0) return 0;

    let target = itemEls.length;
    let markerY = 0;
    const listRect = list.getBoundingClientRect();

    for (let i = 0; i < itemEls.length; i += 1) {
      const el = itemEls[i];
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const mid = rect.top + rect.height / 2;
      if (clientY < mid) {
        target = i;
        markerY = rect.top - 4;
        break;
      }
      markerY = rect.bottom + 4;
    }

    list.dataset.drop = String(target);
    list.style.setProperty('--drop-x', `${Math.round(listRect.left)}px`);
    list.style.setProperty('--drop-y', `${Math.round(markerY)}px`);
    list.style.setProperty('--drop-w', `${Math.round(listRect.width)}px`);

    return target;
  }, []);

  const handlePointerDown = (index: number) => (e: React.PointerEvent<HTMLButtonElement>) => {
    if (disabled || e.button !== 0 || items.length < 2) return;
    e.preventDefault();
    e.currentTarget.setPointerCapture?.(e.pointerId);
    dragStateRef.current = {
      pointerId: e.pointerId,
      fromIndex: index,
      currentDrop: index,
    };
    setDraggingIndex(index);
    setDropIndex(index);
    document.documentElement.classList.add('cairn-dragging');
    computeDropTarget(e.clientY);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLButtonElement>) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    const nextDrop = computeDropTarget(e.clientY);
    state.currentDrop = nextDrop;
    setDropIndex(nextDrop);
  };

  const handlePointerUp = (e: React.PointerEvent<HTMLButtonElement>) => {
    const state = dragStateRef.current;
    if (!state || state.pointerId !== e.pointerId) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);

    const { fromIndex, currentDrop } = state;
    clearDrag();

    const adjustedTarget = currentDrop > fromIndex ? currentDrop - 1 : currentDrop;
    if (adjustedTarget !== fromIndex) {
      commitMove(fromIndex, adjustedTarget);
    }
  };

  const handleMoveKeyboard = (index: number, delta: -1 | 1) => {
    const target = index + delta;
    if (target < 0 || target >= items.length) return;
    const itemId = items[index]?.id;
    commitMove(index, target);
    if (!itemId) return;

    // Shift focus to opposite move button if the pressed button becomes disabled at boundary
    const hitsBoundary = (delta === -1 && target === 0) || (delta === 1 && target === items.length - 1);
    const targetDir: 'up' | 'down' = hitsBoundary
      ? (delta === -1 ? 'down' : 'up')
      : (delta === -1 ? 'up' : 'down');

    if (focusRafRef.current !== null) {
      window.cancelAnimationFrame(focusRafRef.current);
    }
    focusRafRef.current = window.requestAnimationFrame(() => {
      focusRafRef.current = null;
      const list = listRef.current;
      if (!list || !list.isConnected) return;
      const buttons = list.querySelectorAll<HTMLButtonElement>(
        `button[data-move-dir="${targetDir}"][data-move-id]`,
      );
      for (const btn of buttons) {
        if (btn.dataset.moveId === itemId) {
          btn.focus();
          break;
        }
      }
    });
  };

  return (
    <ul
      ref={listRef}
      className="sortable-list"
      data-drop-index={dropIndex ?? undefined}
    >
      {items.map((item, index) => {
        const isDragging = draggingIndex === index;
        return (
          <li
            key={item.id}
            className="sortable-item"
            data-dragging={isDragging ? 'true' : undefined}
          >
            {renderItem(item, index, {
              isDragging,
              dragHandleProps: {
                type: 'button',
                className: 'drag-handle',
                disabled: disabled || items.length < 2,
                'aria-label': `Drag to reorder ${item.name}`,
                title: 'Drag to reorder',
                onPointerDown: handlePointerDown(index),
                onPointerMove: handlePointerMove,
                onPointerUp: handlePointerUp,
                onPointerCancel: clearDrag,
              },
              moveUpProps: {
                type: 'button',
                className: 'btn btn-ghost btn-icon btn-sm',
                disabled: disabled || index === 0,
                'aria-label': `Move ${item.name} up`,
                title: 'Move up',
                onClick: () => handleMoveKeyboard(index, -1),
                ...({ 'data-move-id': item.id, 'data-move-dir': 'up' } as Record<string, string>),
              },
              moveDownProps: {
                type: 'button',
                className: 'btn btn-ghost btn-icon btn-sm',
                disabled: disabled || index === items.length - 1,
                'aria-label': `Move ${item.name} down`,
                title: 'Move down',
                onClick: () => handleMoveKeyboard(index, 1),
                ...({ 'data-move-id': item.id, 'data-move-dir': 'down' } as Record<string, string>),
              },
            })}
          </li>
        );
      })}
    </ul>
  );
}
