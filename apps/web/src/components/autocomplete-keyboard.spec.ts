import {
  decideComboboxKeyAction,
  type ComboboxKeyContext,
  type ComboboxKeyEventLike,
} from './autocomplete-keyboard';

function ctx(overrides: Partial<ComboboxKeyContext> = {}): ComboboxKeyContext {
  return {
    open: false,
    activeIndex: -1,
    optionCount: 3,
    ...overrides,
  };
}

function key(overrides: Partial<ComboboxKeyEventLike>): ComboboxKeyEventLike {
  return {
    key: 'ArrowDown',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

describe('decideComboboxKeyAction', () => {
  it('opens on ArrowDown and activates the first option', () => {
    expect(decideComboboxKeyAction(key({ key: 'ArrowDown' }), ctx())).toEqual({
      type: 'open',
      activeIndex: 0,
      preventDefault: true,
    });
  });

  it('opens on ArrowUp and activates the last option', () => {
    expect(decideComboboxKeyAction(key({ key: 'ArrowUp' }), ctx())).toEqual({
      type: 'open',
      activeIndex: 2,
      preventDefault: true,
    });
  });

  it('uses the selected option as the initial active option when available', () => {
    expect(decideComboboxKeyAction(
      key({ key: 'ArrowDown' }),
      ctx({ selectedIndex: 1 }),
    )).toEqual({ type: 'open', activeIndex: 1, preventDefault: true });
  });

  it('moves down and clamps at the last option', () => {
    expect(decideComboboxKeyAction(
      key({ key: 'ArrowDown' }),
      ctx({ open: true, activeIndex: 2 }),
    )).toEqual({ type: 'move', activeIndex: 2, preventDefault: true });
  });

  it('moves up and clamps at the first option', () => {
    expect(decideComboboxKeyAction(
      key({ key: 'ArrowUp' }),
      ctx({ open: true, activeIndex: 0 }),
    )).toEqual({ type: 'move', activeIndex: 0, preventDefault: true });
  });

  it('Home and End jump to the list edges', () => {
    expect(decideComboboxKeyAction(
      key({ key: 'Home' }),
      ctx({ open: true, activeIndex: 2 }),
    )).toEqual({ type: 'move', activeIndex: 0, preventDefault: true });

    expect(decideComboboxKeyAction(
      key({ key: 'End' }),
      ctx({ open: true, activeIndex: 0 }),
    )).toEqual({ type: 'move', activeIndex: 2, preventDefault: true });
  });

  it('Enter selects the active option only while open', () => {
    expect(decideComboboxKeyAction(
      key({ key: 'Enter' }),
      ctx({ open: true, activeIndex: 1 }),
    )).toEqual({ type: 'select', activeIndex: 1, preventDefault: true });

    expect(decideComboboxKeyAction(
      key({ key: 'Enter' }),
      ctx({ open: false, activeIndex: 1 }),
    )).toBeNull();
  });

  it('Escape closes without selecting', () => {
    expect(decideComboboxKeyAction(
      key({ key: 'Escape' }),
      ctx({ open: true, activeIndex: 1 }),
    )).toEqual({ type: 'close', activeIndex: -1, preventDefault: true });
  });

  it('Tab closes without preventing native focus movement', () => {
    expect(decideComboboxKeyAction(
      key({ key: 'Tab' }),
      ctx({ open: true, activeIndex: 1 }),
    )).toEqual({ type: 'close', activeIndex: -1, preventDefault: false });
  });

  it('handles empty option lists without creating a fake active option', () => {
    expect(decideComboboxKeyAction(
      key({ key: 'ArrowDown' }),
      ctx({ optionCount: 0 }),
    )).toEqual({ type: 'open', activeIndex: -1, preventDefault: true });

    expect(decideComboboxKeyAction(
      key({ key: 'Enter' }),
      ctx({ open: true, optionCount: 0, activeIndex: -1 }),
    )).toBeNull();
  });
});
