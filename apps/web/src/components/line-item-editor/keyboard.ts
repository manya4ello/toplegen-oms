/**
 * Pure keyboard helpers for the line-item editor — separated so they can be
 * unit-tested without rendering the grid. The component layer wires these
 * to the DOM.
 *
 * Conventions:
 *   - `cursor` = { row, col } indices into the visible row/column arrays.
 *   - Returning `null` means the key was not handled here (fall through).
 *   - `null`-returning callers should stopPropagation only on handled keys.
 *
 * Key bindings supported in this iteration (full brief list left for follow-ups):
 *   - ↑ ↓ ← →                  — move cursor
 *   - Tab / Shift+Tab          — move cursor horizontally, wrap to next row
 *   - Enter                    — commit edit + move down (or enter edit if not editing)
 *   - F2                       — enter edit mode at current cursor
 *   - Esc                      — exit edit mode without committing
 *   - Alt+↑ / Alt+↓            — move row up/down
 *   - Alt+Enter                — insert new product row below
 *   - ⌘− / Ctrl+−              — delete current row
 *   - ⌘Z / ⌘⇧Z                 — undo / redo
 */

export interface Cursor {
  row: number;
  col: number;
}

export type KeyAction =
  | { type: 'move'; cursor: Cursor }
  | { type: 'edit'; cursor: Cursor }
  | { type: 'commit-and-move'; cursor: Cursor }
  | { type: 'cancel-edit' }
  | { type: 'reorder'; from: number; to: number }
  | { type: 'insert-row'; afterIndex: number }
  | { type: 'delete-row'; index: number }
  | { type: 'undo' }
  | { type: 'redo' }
  | { type: 'fill-down'; col: number; fromRow: number };

export interface KeyContext {
  cursor: Cursor;
  rowCount: number;
  colCount: number;
  /** True when an inline editor is open at the cursor cell. */
  editing: boolean;
  /** OS-aware mod key — ⌘ on macOS, Ctrl elsewhere. */
  isMod: boolean;
  /** When true, the cell at the cursor is known to be non-editable. */
  cursorCellEditable?: boolean;
}

export interface KeyEventLike {
  key: string;
  altKey: boolean;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/**
 * Decide what to do for a given keydown.
 * Returns null when the key isn't ours — caller lets the event bubble.
 */
export function decideKeyAction(
  event: KeyEventLike,
  ctx: KeyContext,
): KeyAction | null {
  const { cursor, rowCount, colCount, editing, isMod } = ctx;

  // Esc — cancel inline edit. Always handled when editing.
  if (event.key === 'Escape') {
    return editing ? { type: 'cancel-edit' } : null;
  }

  // Mod+Z / Mod+Shift+Z — undo / redo. Only when not editing (avoid
  // hijacking native textbox undo).
  if (isMod && (event.key === 'z' || event.key === 'Z') && !editing) {
    return event.shiftKey ? { type: 'redo' } : { type: 'undo' };
  }

  // Mod+− / Ctrl+− — delete current row. Disabled while editing.
  if (isMod && event.key === '-' && !editing) {
    if (rowCount === 0) return null;
    return { type: 'delete-row', index: cursor.row };
  }

  // Mod+D — fill the cursor cell's value down to all rows below in the same
  // column. Skipped while editing so the native textbox keeps its own
  // shortcuts where applicable.
  if (isMod && (event.key === 'd' || event.key === 'D') && !editing) {
    if (rowCount === 0 || cursor.row >= rowCount - 1) return null;
    return { type: 'fill-down', col: cursor.col, fromRow: cursor.row };
  }

  // Alt+Enter — insert blank product row below the cursor.
  if (event.altKey && event.key === 'Enter' && !editing) {
    return { type: 'insert-row', afterIndex: cursor.row };
  }

  // Alt+↑ / Alt+↓ — move the current row.
  if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown') && !editing) {
    const dir = event.key === 'ArrowUp' ? -1 : 1;
    const target = cursor.row + dir;
    if (target < 0 || target >= rowCount) return null;
    return { type: 'reorder', from: cursor.row, to: target };
  }

  // F2 — enter edit at the current cell when allowed.
  if (event.key === 'F2' && !editing && ctx.cursorCellEditable !== false) {
    return { type: 'edit', cursor };
  }

  // Enter — when editing: commit and step down. When not editing: enter edit.
  if (event.key === 'Enter') {
    if (editing) {
      const nextRow = clamp(cursor.row + 1, 0, Math.max(0, rowCount - 1));
      return { type: 'commit-and-move', cursor: { row: nextRow, col: cursor.col } };
    }
    if (ctx.cursorCellEditable !== false) {
      return { type: 'edit', cursor };
    }
    return null;
  }

  // Tab / Shift+Tab — horizontal navigation, wrap to next/prev row at edges.
  if (event.key === 'Tab') {
    const dir = event.shiftKey ? -1 : 1;
    let nextCol = cursor.col + dir;
    let nextRow = cursor.row;
    if (nextCol >= colCount) {
      nextCol = 0;
      nextRow = clamp(cursor.row + 1, 0, Math.max(0, rowCount - 1));
    } else if (nextCol < 0) {
      nextCol = Math.max(0, colCount - 1);
      nextRow = clamp(cursor.row - 1, 0, Math.max(0, rowCount - 1));
    }
    if (editing) {
      return { type: 'commit-and-move', cursor: { row: nextRow, col: nextCol } };
    }
    return { type: 'move', cursor: { row: nextRow, col: nextCol } };
  }

  // Arrow keys — only fire when NOT editing (the native textbox owns them).
  if (!editing && (event.key === 'ArrowUp' || event.key === 'ArrowDown' ||
                   event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
    let { row, col } = cursor;
    if (event.key === 'ArrowUp') row = clamp(row - 1, 0, Math.max(0, rowCount - 1));
    if (event.key === 'ArrowDown') row = clamp(row + 1, 0, Math.max(0, rowCount - 1));
    if (event.key === 'ArrowLeft') col = clamp(col - 1, 0, Math.max(0, colCount - 1));
    if (event.key === 'ArrowRight') col = clamp(col + 1, 0, Math.max(0, colCount - 1));
    if (row === cursor.row && col === cursor.col) return null;
    return { type: 'move', cursor: { row, col } };
  }

  return null;
}
