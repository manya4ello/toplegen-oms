export interface ComboboxKeyContext {
  open: boolean;
  activeIndex: number;
  optionCount: number;
  selectedIndex?: number;
}

export interface ComboboxKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export type ComboboxKeyAction =
  | { type: 'open'; activeIndex: number; preventDefault: true }
  | { type: 'move'; activeIndex: number; preventDefault: true }
  | { type: 'select'; activeIndex: number; preventDefault: true }
  | { type: 'close'; activeIndex: -1; preventDefault: boolean };

function clampIndex(index: number, optionCount: number): number {
  if (optionCount <= 0) return -1;
  return Math.max(0, Math.min(index, optionCount - 1));
}

function selectedOrFallback(selectedIndex: number | undefined, fallback: number, optionCount: number): number {
  if (typeof selectedIndex === 'number' && selectedIndex >= 0 && selectedIndex < optionCount) {
    return selectedIndex;
  }
  return clampIndex(fallback, optionCount);
}

export function decideComboboxKeyAction(
  event: ComboboxKeyEventLike,
  context: ComboboxKeyContext,
): ComboboxKeyAction | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;

  const { activeIndex, open, optionCount, selectedIndex } = context;

  if (event.key === 'Tab') {
    return open ? { type: 'close', activeIndex: -1, preventDefault: false } : null;
  }

  if (event.key === 'Escape') {
    return open ? { type: 'close', activeIndex: -1, preventDefault: true } : null;
  }

  if (event.key === 'Enter') {
    if (!open || activeIndex < 0 || activeIndex >= optionCount) return null;
    return { type: 'select', activeIndex, preventDefault: true };
  }

  if (event.key === 'Home') {
    return {
      type: open ? 'move' : 'open',
      activeIndex: clampIndex(0, optionCount),
      preventDefault: true,
    };
  }

  if (event.key === 'End') {
    return {
      type: open ? 'move' : 'open',
      activeIndex: clampIndex(optionCount - 1, optionCount),
      preventDefault: true,
    };
  }

  if (event.key === 'ArrowDown') {
    if (!open) {
      return {
        type: 'open',
        activeIndex: selectedOrFallback(selectedIndex, 0, optionCount),
        preventDefault: true,
      };
    }
    return {
      type: 'move',
      activeIndex: clampIndex(activeIndex < 0 ? 0 : activeIndex + 1, optionCount),
      preventDefault: true,
    };
  }

  if (event.key === 'ArrowUp') {
    if (!open) {
      return {
        type: 'open',
        activeIndex: selectedOrFallback(selectedIndex, optionCount - 1, optionCount),
        preventDefault: true,
      };
    }
    return {
      type: 'move',
      activeIndex: clampIndex(activeIndex < 0 ? optionCount - 1 : activeIndex - 1, optionCount),
      preventDefault: true,
    };
  }

  return null;
}
