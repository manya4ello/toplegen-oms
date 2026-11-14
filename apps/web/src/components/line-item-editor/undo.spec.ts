import {
  applyRedo,
  applyUndo,
  canRedo,
  canUndo,
  createUndoState,
  pushUndo,
} from './undo';
import type { LineItemRow } from './types';

function row(id: string, value: string): LineItemRow {
  return { id, type: 'product', data: { name: value } };
}

describe('createUndoState', () => {
  it('starts with empty past and future', () => {
    const state = createUndoState<LineItemRow>();
    expect(state.past).toEqual([]);
    expect(state.future).toEqual([]);
    expect(canUndo(state)).toBe(false);
    expect(canRedo(state)).toBe(false);
  });
});

describe('pushUndo', () => {
  it('appends a snapshot to past and clears future', () => {
    let state = createUndoState<LineItemRow>();
    state = pushUndo(state, [row('1', 'a')], 'edit a');
    expect(state.past).toHaveLength(1);
    expect(state.future).toEqual([]);
    expect(state.past[0]?.label).toBe('edit a');
  });

  it('drops future on a new push (redo branch is invalidated)', () => {
    let state = createUndoState<LineItemRow>();
    state = pushUndo(state, [row('1', 'a')], 'edit a');
    state.future = [{ rows: [row('1', 'b')], label: 'edit b' }]; // simulate after undo

    state = pushUndo(state, [row('1', 'c')], 'edit c');
    expect(state.future).toEqual([]);
  });

  it('caps the past stack at the limit by dropping the oldest entry', () => {
    let state = createUndoState<LineItemRow>();
    for (let i = 0; i < 5; i++) {
      state = pushUndo(state, [row('1', `v${i}`)], `edit ${i}`, 3);
    }
    expect(state.past).toHaveLength(3);
    expect(state.past[0]?.label).toBe('edit 2');
    expect(state.past[2]?.label).toBe('edit 4');
  });

  it('deep-clones the snapshot so later mutations do not leak', () => {
    let state = createUndoState<LineItemRow>();
    const live = [row('1', 'a')];
    state = pushUndo(state, live, 'edit a');
    live[0]!.data.name = 'mutated';
    expect((state.past[0]?.rows[0]?.data as { name: string }).name).toBe('a');
  });
});

describe('applyUndo', () => {
  it('returns null when there is nothing to undo', () => {
    const state = createUndoState<LineItemRow>();
    expect(applyUndo(state, [row('1', 'a')])).toBeNull();
  });

  it('pops the latest past snapshot and pushes current onto future', () => {
    let state = createUndoState<LineItemRow>();
    const v1 = [row('1', 'a')];
    state = pushUndo(state, v1, 'edit a');
    const current = [row('1', 'b')];
    const result = applyUndo(state, current);
    expect(result).not.toBeNull();
    expect(result!.rows).toEqual(v1);
    expect(result!.state.past).toEqual([]);
    expect(result!.state.future).toHaveLength(1);
    expect((result!.state.future[0]?.rows[0]?.data as { name: string }).name).toBe('b');
  });
});

describe('applyRedo', () => {
  it('returns null when there is nothing to redo', () => {
    const state = createUndoState<LineItemRow>();
    expect(applyRedo(state, [row('1', 'a')])).toBeNull();
  });

  it('pops the latest future snapshot and pushes current onto past', () => {
    let state = createUndoState<LineItemRow>();
    state = pushUndo(state, [row('1', 'a')], 'edit a');
    const undone = applyUndo(state, [row('1', 'b')])!;
    const result = applyRedo(undone.state, undone.rows);
    expect(result).not.toBeNull();
    expect((result!.rows[0]?.data as { name: string }).name).toBe('b');
  });
});

describe('canUndo / canRedo', () => {
  it('reports availability based on stack lengths', () => {
    let state = createUndoState<LineItemRow>();
    expect(canUndo(state)).toBe(false);
    expect(canRedo(state)).toBe(false);
    state = pushUndo(state, [row('1', 'a')], 'edit');
    expect(canUndo(state)).toBe(true);
    const undone = applyUndo(state, [row('1', 'b')])!;
    expect(canUndo(undone.state)).toBe(false);
    expect(canRedo(undone.state)).toBe(true);
  });
});
