export interface DialogFocusKeyEventLike {
  key: string;
  shiftKey?: boolean;
  altKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
}

export interface DialogFocusContext {
  activeIndex: number;
  focusableCount: number;
}

export type DialogFocusAction =
  | { type: 'close'; preventDefault: true }
  | { type: 'cycle'; nextIndex: number; preventDefault: true };

export function decideDialogFocusAction(
  event: DialogFocusKeyEventLike,
  context: DialogFocusContext,
): DialogFocusAction | null {
  if (event.altKey || event.ctrlKey || event.metaKey) return null;

  if (event.key === 'Escape') {
    return { type: 'close', preventDefault: true };
  }

  if (event.key !== 'Tab') return null;

  const { activeIndex, focusableCount } = context;
  if (focusableCount <= 0) {
    return { type: 'cycle', nextIndex: -1, preventDefault: true };
  }

  const lastIndex = focusableCount - 1;

  if (event.shiftKey) {
    if (activeIndex <= 0) {
      return { type: 'cycle', nextIndex: lastIndex, preventDefault: true };
    }
    return null;
  }

  if (activeIndex < 0 || activeIndex >= lastIndex) {
    return { type: 'cycle', nextIndex: 0, preventDefault: true };
  }

  return null;
}
