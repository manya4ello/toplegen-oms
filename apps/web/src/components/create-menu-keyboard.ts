export type CreateMenuKeySource = 'trigger' | 'menu';

export interface CreateMenuKeyContext {
  activeIndex: number;
  itemCount: number;
  open: boolean;
  source: CreateMenuKeySource;
}

export interface CreateMenuKeyEventLike {
  key: string;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export type CreateMenuKeyAction =
  | { type: 'open'; activeIndex: number; preventDefault: true }
  | { type: 'move'; activeIndex: number; preventDefault: true }
  | { type: 'activate'; activeIndex: number; preventDefault: true }
  | { type: 'close'; activeIndex: -1; focusTrigger: boolean; preventDefault: boolean };

function clampIndex(index: number, itemCount: number): number {
  if (itemCount <= 0) return -1;
  return Math.max(0, Math.min(index, itemCount - 1));
}

function isSpaceKey(key: string): boolean {
  return key === ' ' || key === 'Spacebar';
}

export function decideCreateMenuKeyAction(
  event: CreateMenuKeyEventLike,
  context: CreateMenuKeyContext,
): CreateMenuKeyAction | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;

  const { activeIndex, itemCount, open, source } = context;

  if (event.key === 'Escape') {
    return open
      ? { type: 'close', activeIndex: -1, focusTrigger: true, preventDefault: true }
      : null;
  }

  if (event.key === 'Tab') {
    return open
      ? { type: 'close', activeIndex: -1, focusTrigger: false, preventDefault: false }
      : null;
  }

  if (source === 'trigger') {
    if (event.key === 'Enter' || isSpaceKey(event.key) || event.key === 'ArrowDown') {
      return { type: 'open', activeIndex: clampIndex(0, itemCount), preventDefault: true };
    }

    if (event.key === 'ArrowUp') {
      return {
        type: 'open',
        activeIndex: clampIndex(itemCount - 1, itemCount),
        preventDefault: true,
      };
    }

    return null;
  }

  if (!open) return null;

  if (event.key === 'ArrowDown') {
    return {
      type: 'move',
      activeIndex: clampIndex(activeIndex < 0 ? 0 : activeIndex + 1, itemCount),
      preventDefault: true,
    };
  }

  if (event.key === 'ArrowUp') {
    return {
      type: 'move',
      activeIndex: clampIndex(activeIndex < 0 ? itemCount - 1 : activeIndex - 1, itemCount),
      preventDefault: true,
    };
  }

  if (event.key === 'Home') {
    return { type: 'move', activeIndex: clampIndex(0, itemCount), preventDefault: true };
  }

  if (event.key === 'End') {
    return {
      type: 'move',
      activeIndex: clampIndex(itemCount - 1, itemCount),
      preventDefault: true,
    };
  }

  if (event.key === 'Enter' || isSpaceKey(event.key)) {
    const nextIndex = clampIndex(activeIndex, itemCount);
    return nextIndex >= 0
      ? { type: 'activate', activeIndex: nextIndex, preventDefault: true }
      : null;
  }

  return null;
}
