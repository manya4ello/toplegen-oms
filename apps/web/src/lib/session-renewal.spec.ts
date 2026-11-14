import {
  RENEW_WHEN_REMAINING_SECONDS,
  isSessionActivityPath,
  readTokenExpiry,
  shouldRenewSession,
} from './session-renewal';

function tokenWithExp(exp: unknown): string {
  const payload = Buffer.from(JSON.stringify({ sub: 'u1', exp })).toString(
    'base64url',
  );
  return `${payload}.signature`;
}

const NOW = 1_800_000_000;

describe('BUG-207 deciding when to extend a session', () => {
  it('leaves a fresh session alone so renewal stays off the hot path', () => {
    const exp = NOW + 8 * 3600;

    expect(shouldRenewSession(tokenWithExp(exp), NOW)).toBe(false);
  });

  it('renews once less than half the token life remains', () => {
    const justInside = NOW + RENEW_WHEN_REMAINING_SECONDS - 1;
    const exactlyAtThreshold = NOW + RENEW_WHEN_REMAINING_SECONDS;
    const justOutside = NOW + RENEW_WHEN_REMAINING_SECONDS + 1;

    expect(shouldRenewSession(tokenWithExp(justInside), NOW)).toBe(true);
    expect(shouldRenewSession(tokenWithExp(exactlyAtThreshold), NOW)).toBe(true);
    expect(shouldRenewSession(tokenWithExp(justOutside), NOW)).toBe(false);
  });

  it('does not chase an already-expired token — that is the API to reject', () => {
    expect(shouldRenewSession(tokenWithExp(NOW), NOW)).toBe(false);
    expect(shouldRenewSession(tokenWithExp(NOW - 60), NOW)).toBe(false);
  });

  it('stays quiet on a token it cannot read rather than calling every time', () => {
    expect(shouldRenewSession('not-a-token', NOW)).toBe(false);
    expect(shouldRenewSession('', NOW)).toBe(false);
    expect(shouldRenewSession(tokenWithExp('soon'), NOW)).toBe(false);
    expect(shouldRenewSession(tokenWithExp(undefined), NOW)).toBe(false);
  });

  it('reads the expiry without pretending to verify the token', () => {
    // Signature is nonsense on purpose: this is a scheduling hint, and the API
    // is what actually verifies anything.
    expect(readTokenExpiry(tokenWithExp(NOW + 10))).toBe(NOW + 10);
    expect(readTokenExpiry('garbage.sig')).toBeNull();
  });
});

describe('which requests count as work', () => {
  it('counts the BFF the whole app fetches through', () => {
    // `lib/api` sends every client-side read and write here, so this is where
    // an operator working inside one screen becomes visible at all.
    expect(isSessionActivityPath('/api/proxy')).toBe(true);
    expect(isSessionActivityPath('/api/proxy/rfqs')).toBe(true);
    expect(isSessionActivityPath('/api/proxy/inbox/threads/t-1')).toBe(true);
  });

  it('leaves the routes that own a session cookie to write it themselves', () => {
    expect(isSessionActivityPath('/api/session')).toBe(false);
    expect(isSessionActivityPath('/api/session/claim')).toBe(false);
    expect(isSessionActivityPath('/api/portal-session')).toBe(false);
    expect(isSessionActivityPath('/api/internal-auth/login')).toBe(false);
  });

  it('does not mistake a lookalike prefix for the BFF', () => {
    expect(isSessionActivityPath('/api/proxying')).toBe(false);
    expect(isSessionActivityPath('/api/search')).toBe(false);
    expect(isSessionActivityPath('/app/rfqs')).toBe(false);
  });
});
