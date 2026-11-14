import {
  decideDialogFocusAction,
  type DialogFocusContext,
  type DialogFocusKeyEventLike,
} from './compose-email-focus';

function ctx(overrides: Partial<DialogFocusContext> = {}): DialogFocusContext {
  return {
    activeIndex: 0,
    focusableCount: 4,
    ...overrides,
  };
}

function key(overrides: Partial<DialogFocusKeyEventLike>): DialogFocusKeyEventLike {
  return {
    key: 'Tab',
    shiftKey: false,
    altKey: false,
    ctrlKey: false,
    metaKey: false,
    ...overrides,
  };
}

describe('decideDialogFocusAction', () => {
  it('lets native Tab move forward while focus is inside the dialog', () => {
    expect(decideDialogFocusAction(key({ key: 'Tab' }), ctx({ activeIndex: 1 }))).toBeNull();
  });

  it('cycles Tab from the last focusable control to the first', () => {
    expect(decideDialogFocusAction(key({ key: 'Tab' }), ctx({ activeIndex: 3 }))).toEqual({
      type: 'cycle',
      nextIndex: 0,
      preventDefault: true,
    });
  });

  it('cycles Tab to the first control when focus starts outside the dialog', () => {
    expect(decideDialogFocusAction(key({ key: 'Tab' }), ctx({ activeIndex: -1 }))).toEqual({
      type: 'cycle',
      nextIndex: 0,
      preventDefault: true,
    });
  });

  it('lets native Shift+Tab move backward while focus is inside the dialog', () => {
    expect(decideDialogFocusAction(
      key({ key: 'Tab', shiftKey: true }),
      ctx({ activeIndex: 2 }),
    )).toBeNull();
  });

  it('cycles Shift+Tab from the first focusable control to the last', () => {
    expect(decideDialogFocusAction(
      key({ key: 'Tab', shiftKey: true }),
      ctx({ activeIndex: 0 }),
    )).toEqual({
      type: 'cycle',
      nextIndex: 3,
      preventDefault: true,
    });
  });

  it('closes on Escape', () => {
    expect(decideDialogFocusAction(key({ key: 'Escape' }), ctx())).toEqual({
      type: 'close',
      preventDefault: true,
    });
  });

  it('ignores modified keyboard shortcuts', () => {
    expect(decideDialogFocusAction(key({ key: 'Tab', ctrlKey: true }), ctx())).toBeNull();
    expect(decideDialogFocusAction(key({ key: 'Escape', metaKey: true }), ctx())).toBeNull();
  });

  it('keeps focus on the dialog shell if no focusable controls are available', () => {
    expect(decideDialogFocusAction(key({ key: 'Tab' }), ctx({ focusableCount: 0 }))).toEqual({
      type: 'cycle',
      nextIndex: -1,
      preventDefault: true,
    });
  });
});
