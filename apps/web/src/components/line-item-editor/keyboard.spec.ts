import { decideKeyAction, type KeyContext, type KeyEventLike } from './keyboard';

function ctx(over: Partial<KeyContext> = {}): KeyContext {
  return {
    cursor: { row: 0, col: 0 },
    rowCount: 5,
    colCount: 4,
    editing: false,
    isMod: false,
    cursorCellEditable: true,
    ...over,
  };
}

function key(over: Partial<KeyEventLike>): KeyEventLike {
  return {
    key: 'a',
    altKey: false,
    shiftKey: false,
    ctrlKey: false,
    metaKey: false,
    ...over,
  };
}

describe('decideKeyAction — navigation', () => {
  it('moves down on ArrowDown', () => {
    expect(decideKeyAction(key({ key: 'ArrowDown' }), ctx())).toEqual({
      type: 'move',
      cursor: { row: 1, col: 0 },
    });
  });

  it('clamps at the bottom edge', () => {
    expect(decideKeyAction(
      key({ key: 'ArrowDown' }),
      ctx({ cursor: { row: 4, col: 0 } }),
    )).toBeNull();
  });

  it('moves right with Tab', () => {
    expect(decideKeyAction(key({ key: 'Tab' }), ctx())).toEqual({
      type: 'move',
      cursor: { row: 0, col: 1 },
    });
  });

  it('Tab wraps to next row at the right edge', () => {
    expect(decideKeyAction(
      key({ key: 'Tab' }),
      ctx({ cursor: { row: 0, col: 3 } }),
    )).toEqual({ type: 'move', cursor: { row: 1, col: 0 } });
  });

  it('Shift+Tab wraps backwards at the left edge', () => {
    expect(decideKeyAction(
      key({ key: 'Tab', shiftKey: true }),
      ctx({ cursor: { row: 1, col: 0 } }),
    )).toEqual({ type: 'move', cursor: { row: 0, col: 3 } });
  });

  it('arrow keys are no-ops while editing (textbox owns them)', () => {
    expect(decideKeyAction(
      key({ key: 'ArrowDown' }),
      ctx({ editing: true }),
    )).toBeNull();
  });
});

describe('decideKeyAction — edit lifecycle', () => {
  it('F2 enters edit at the cursor when editable', () => {
    expect(decideKeyAction(key({ key: 'F2' }), ctx())).toEqual({
      type: 'edit',
      cursor: { row: 0, col: 0 },
    });
  });

  it('F2 is a no-op when the cell is read-only', () => {
    expect(decideKeyAction(
      key({ key: 'F2' }),
      ctx({ cursorCellEditable: false }),
    )).toBeNull();
  });

  it('Enter while editing commits and moves down', () => {
    expect(decideKeyAction(
      key({ key: 'Enter' }),
      ctx({ editing: true }),
    )).toEqual({ type: 'commit-and-move', cursor: { row: 1, col: 0 } });
  });

  it('Enter while not editing enters edit', () => {
    expect(decideKeyAction(key({ key: 'Enter' }), ctx())).toEqual({
      type: 'edit',
      cursor: { row: 0, col: 0 },
    });
  });

  it('Esc cancels an active edit', () => {
    expect(decideKeyAction(
      key({ key: 'Escape' }),
      ctx({ editing: true }),
    )).toEqual({ type: 'cancel-edit' });
  });

  it('Esc is a no-op when not editing (host can use it for other things)', () => {
    expect(decideKeyAction(key({ key: 'Escape' }), ctx())).toBeNull();
  });
});

describe('decideKeyAction — row mutations', () => {
  it('Alt+Enter inserts a row below', () => {
    expect(decideKeyAction(
      key({ key: 'Enter', altKey: true }),
      ctx({ cursor: { row: 2, col: 0 } }),
    )).toEqual({ type: 'insert-row', afterIndex: 2 });
  });

  it('Alt+ArrowUp reorders the row up', () => {
    expect(decideKeyAction(
      key({ key: 'ArrowUp', altKey: true }),
      ctx({ cursor: { row: 2, col: 0 } }),
    )).toEqual({ type: 'reorder', from: 2, to: 1 });
  });

  it('Alt+ArrowDown at the bottom edge is a no-op', () => {
    expect(decideKeyAction(
      key({ key: 'ArrowDown', altKey: true }),
      ctx({ cursor: { row: 4, col: 0 } }),
    )).toBeNull();
  });

  it('Mod+- deletes the current row', () => {
    expect(decideKeyAction(
      key({ key: '-' }),
      ctx({ cursor: { row: 1, col: 0 }, isMod: true }),
    )).toEqual({ type: 'delete-row', index: 1 });
  });

  it('Mod+- is a no-op when there are no rows', () => {
    expect(decideKeyAction(
      key({ key: '-' }),
      ctx({ rowCount: 0, isMod: true }),
    )).toBeNull();
  });
});

describe('decideKeyAction — undo/redo', () => {
  it('Mod+Z undoes when not editing', () => {
    expect(decideKeyAction(
      key({ key: 'z' }),
      ctx({ isMod: true }),
    )).toEqual({ type: 'undo' });
  });

  it('Mod+Shift+Z redoes', () => {
    expect(decideKeyAction(
      key({ key: 'Z', shiftKey: true }),
      ctx({ isMod: true }),
    )).toEqual({ type: 'redo' });
  });

  it('Mod+Z is a no-op while editing (textbox owns native undo)', () => {
    expect(decideKeyAction(
      key({ key: 'z' }),
      ctx({ editing: true, isMod: true }),
    )).toBeNull();
  });
});

describe('decideKeyAction — fill-down', () => {
  it('Mod+D triggers fill-down at the cursor', () => {
    expect(decideKeyAction(
      key({ key: 'd' }),
      ctx({ cursor: { row: 1, col: 2 }, isMod: true }),
    )).toEqual({ type: 'fill-down', col: 2, fromRow: 1 });
  });

  it('Mod+D is a no-op at the bottom row (nothing below to fill)', () => {
    expect(decideKeyAction(
      key({ key: 'd' }),
      ctx({ cursor: { row: 4, col: 0 }, isMod: true }),
    )).toBeNull();
  });

  it('Mod+D is a no-op while editing', () => {
    expect(decideKeyAction(
      key({ key: 'd' }),
      ctx({ editing: true, isMod: true }),
    )).toBeNull();
  });
});
