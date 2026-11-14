import {
  COMMAND_ACTIONS,
  scoreCommand,
  searchCommands,
  type CommandAction,
} from './command-palette-actions';

const fakeCmd = (over: Partial<CommandAction> = {}): CommandAction => ({
  id: 'test',
  group: 'Misc',
  label: 'Test command',
  keywords: ['hello', 'world'],
  run: () => undefined,
  ...over,
});

describe('scoreCommand', () => {
  it('exact label match scores 100', () => {
    expect(scoreCommand(fakeCmd({ label: 'Sign out' }), 'sign out')).toBe(100);
  });

  it('label-prefix match scores 80', () => {
    expect(scoreCommand(fakeCmd({ label: 'Sign out' }), 'sign')).toBe(80);
  });

  it('label-substring match scores 60', () => {
    expect(scoreCommand(fakeCmd({ label: 'Go to Sales Orders' }), 'orders')).toBe(60);
  });

  it('keyword-substring match scores 40 when label does not match', () => {
    expect(scoreCommand(fakeCmd({ label: 'Sign out', keywords: ['logout'] }), 'logout')).toBe(40);
  });

  it('returns 0 for no match', () => {
    expect(scoreCommand(fakeCmd({ label: 'Foo', keywords: ['bar'] }), 'baz')).toBe(0);
  });

  it('returns 0 for an empty query', () => {
    expect(scoreCommand(fakeCmd(), '')).toBe(0);
    expect(scoreCommand(fakeCmd(), '   ')).toBe(0);
  });

  it('is case-insensitive', () => {
    expect(scoreCommand(fakeCmd({ label: 'Toggle Theme' }), 'TOGGLE')).toBe(80);
    expect(scoreCommand(fakeCmd({ label: 'Toggle Theme' }), 'tOgGlE')).toBe(80);
  });
});

describe('searchCommands', () => {
  it('returns nothing for an empty query', () => {
    expect(searchCommands('')).toEqual([]);
  });

  it('returns commands whose label contains the query', () => {
    const matches = searchCommands('orders');
    const ids = matches.map((c) => c.id);
    expect(ids).toContain('nav.orders');
  });

  it('orders results by score', () => {
    const matches = searchCommands('sign');
    // "Sign out" label-prefix should outrank any keyword-only match.
    expect(matches[0]?.id).toBe('account.signout');
  });

  it('honours the limit parameter', () => {
    const matches = searchCommands('go', 3);
    expect(matches.length).toBeLessThanOrEqual(3);
  });

  it('finds commands by keyword when label does not match', () => {
    // "Sign out" has keyword "logout"
    const matches = searchCommands('logout');
    expect(matches.some((c) => c.id === 'account.signout')).toBe(true);
  });
});

describe('COMMAND_ACTIONS', () => {
  it('every action has a stable id', () => {
    const ids = new Set<string>();
    for (const cmd of COMMAND_ACTIONS) {
      expect(cmd.id).toMatch(/^[a-z]+\.[a-z][\w-]*$/);
      expect(ids.has(cmd.id)).toBe(false);
      ids.add(cmd.id);
    }
  });

  it('every action has a label', () => {
    for (const cmd of COMMAND_ACTIONS) {
      expect(cmd.label.length).toBeGreaterThan(0);
    }
  });

  it('every action has a runnable function', () => {
    for (const cmd of COMMAND_ACTIONS) {
      expect(typeof cmd.run).toBe('function');
    }
  });
});
