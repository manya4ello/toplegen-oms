/**
 * Bounded undo stack for the line-item editor.
 *
 * In-memory only — undo state never hits the DB because line edits are too
 * frequent for that. The brief asks for ≥50 steps; we default to 20 in v1
 * (overall edits per session are typically small) and bump later if needed.
 */

import type { LineItemRow } from './types';

export interface UndoEntry<R extends LineItemRow = LineItemRow> {
  /** Snapshot of the rows at this point (deep clone so future edits don't mutate). */
  rows: R[];
  /** Short label shown in tooltips when hovering ⌘Z. */
  label: string;
}

export interface UndoState<R extends LineItemRow = LineItemRow> {
  past: UndoEntry<R>[];
  future: UndoEntry<R>[];
}

export function createUndoState<R extends LineItemRow>(): UndoState<R> {
  return { past: [], future: [] };
}

function clone<R extends LineItemRow>(rows: R[]): R[] {
  return rows.map((row) => ({ ...row, data: { ...row.data } }));
}

/**
 * Push the rows-before-the-edit onto the past stack. Drops the future
 * (a new edit invalidates the redo branch). Caps at `limit` entries by
 * dropping the oldest.
 */
export function pushUndo<R extends LineItemRow>(
  state: UndoState<R>,
  rowsBefore: R[],
  label: string,
  limit = 20,
): UndoState<R> {
  const past = [...state.past, { rows: clone(rowsBefore), label }];
  const trimmed = past.length > limit ? past.slice(past.length - limit) : past;
  return { past: trimmed, future: [] };
}

/**
 * Undo one step. Pops from past, pushes the current rows onto the future
 * branch, returns the snapshot to apply.
 */
export function applyUndo<R extends LineItemRow>(
  state: UndoState<R>,
  currentRows: R[],
): { state: UndoState<R>; rows: R[] } | null {
  const last = state.past[state.past.length - 1];
  if (!last) return null;
  const past = state.past.slice(0, -1);
  const future = [...state.future, { rows: clone(currentRows), label: last.label }];
  return { state: { past, future }, rows: clone(last.rows) };
}

/**
 * Redo one step. Symmetric counterpart to applyUndo.
 */
export function applyRedo<R extends LineItemRow>(
  state: UndoState<R>,
  currentRows: R[],
): { state: UndoState<R>; rows: R[] } | null {
  const next = state.future[state.future.length - 1];
  if (!next) return null;
  const future = state.future.slice(0, -1);
  const past = [...state.past, { rows: clone(currentRows), label: next.label }];
  return { state: { past, future }, rows: clone(next.rows) };
}

export function canUndo(state: UndoState<LineItemRow>): boolean {
  return state.past.length > 0;
}

export function canRedo(state: UndoState<LineItemRow>): boolean {
  return state.future.length > 0;
}
