import {
  decideCreateMenuKeyAction,
  type CreateMenuKeyContext,
  type CreateMenuKeyEventLike,
} from './create-menu-keyboard';

function ctx(overrides: Partial<CreateMenuKeyContext> = {}): CreateMenuKeyContext {
  return {
    activeIndex: -1,
    itemCount: 4,
    open: false,
    source: 'trigger',
    ...overrides,
  };
}

function key(overrides: Partial<CreateMenuKeyEventLike>): CreateMenuKeyEventLike {
  return {
    key: 'ArrowDown',
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

describe('decideCreateMenuKeyAction', () => {
  it('opens from the trigger on Enter, Space, and ArrowDown', () => {
    for (const triggerKey of ['Enter', ' ', 'Spacebar', 'ArrowDown']) {
      expect(decideCreateMenuKeyAction(key({ key: triggerKey }), ctx())).toEqual({
        type: 'open',
        activeIndex: 0,
        preventDefault: true,
      });
    }
  });

  it('opens from the trigger on ArrowUp with the last item active', () => {
    expect(decideCreateMenuKeyAction(key({ key: 'ArrowUp' }), ctx())).toEqual({
      type: 'open',
      activeIndex: 3,
      preventDefault: true,
    });
  });

  it('moves focus through menu items and clamps at the edges', () => {
    expect(decideCreateMenuKeyAction(
      key({ key: 'ArrowDown' }),
      ctx({ source: 'menu', open: true, activeIndex: 1 }),
    )).toEqual({ type: 'move', activeIndex: 2, preventDefault: true });

    expect(decideCreateMenuKeyAction(
      key({ key: 'ArrowDown' }),
      ctx({ source: 'menu', open: true, activeIndex: 3 }),
    )).toEqual({ type: 'move', activeIndex: 3, preventDefault: true });

    expect(decideCreateMenuKeyAction(
      key({ key: 'ArrowUp' }),
      ctx({ source: 'menu', open: true, activeIndex: 0 }),
    )).toEqual({ type: 'move', activeIndex: 0, preventDefault: true });
  });

  it('Home and End jump to the first and last menu items', () => {
    expect(decideCreateMenuKeyAction(
      key({ key: 'Home' }),
      ctx({ source: 'menu', open: true, activeIndex: 2 }),
    )).toEqual({ type: 'move', activeIndex: 0, preventDefault: true });

    expect(decideCreateMenuKeyAction(
      key({ key: 'End' }),
      ctx({ source: 'menu', open: true, activeIndex: 1 }),
    )).toEqual({ type: 'move', activeIndex: 3, preventDefault: true });
  });

  it('closes on Escape and returns focus to the trigger', () => {
    expect(decideCreateMenuKeyAction(
      key({ key: 'Escape' }),
      ctx({ source: 'menu', open: true, activeIndex: 1 }),
    )).toEqual({
      type: 'close',
      activeIndex: -1,
      focusTrigger: true,
      preventDefault: true,
    });
  });

  it('closes on Tab without preventing native focus movement', () => {
    expect(decideCreateMenuKeyAction(
      key({ key: 'Tab' }),
      ctx({ source: 'menu', open: true, activeIndex: 1 }),
    )).toEqual({
      type: 'close',
      activeIndex: -1,
      focusTrigger: false,
      preventDefault: false,
    });
  });

  it('activates the focused menu item with Enter or Space', () => {
    for (const itemKey of ['Enter', ' ', 'Spacebar']) {
      expect(decideCreateMenuKeyAction(
        key({ key: itemKey }),
        ctx({ source: 'menu', open: true, activeIndex: 2 }),
      )).toEqual({ type: 'activate', activeIndex: 2, preventDefault: true });
    }
  });

  it('ignores modified keyboard shortcuts', () => {
    expect(decideCreateMenuKeyAction(key({ key: 'ArrowDown', ctrlKey: true }), ctx())).toBeNull();
    expect(decideCreateMenuKeyAction(
      key({ key: 'Escape', metaKey: true }),
      ctx({ source: 'menu', open: true }),
    )).toBeNull();
  });

  it('handles an empty menu without creating a fake active item', () => {
    expect(decideCreateMenuKeyAction(
      key({ key: 'ArrowDown' }),
      ctx({ itemCount: 0 }),
    )).toEqual({ type: 'open', activeIndex: -1, preventDefault: true });

    expect(decideCreateMenuKeyAction(
      key({ key: 'Enter' }),
      ctx({ source: 'menu', open: true, activeIndex: -1, itemCount: 0 }),
    )).toBeNull();
  });
});
