import { createHmac } from 'node:crypto';
import {
  SESSION_ABSOLUTE_MAX_SECONDS,
  TOKEN_TTL_SECONDS,
  sessionRenewal,
  signToken,
  verifyToken,
} from './auth.token';
import type { AuthUser } from './auth.types';

const SECRET = 'test-session-secret';

const user: AuthUser = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-1',
  login: 'operator@example.test',
  displayName: 'Operator',
  roles: ['sales_manager'],
  permissions: ['rfq.read'] as AuthUser['permissions'],
};

describe('BUG-207 session renewal primitives', () => {
  it('requires a finite expiration timestamp', () => {
    const token = signToken(user, SECRET, 0, Number.NaN);
    expect(() => verifyToken(token, SECRET)).toThrow();
  });

  it('carries the original sign-in time so the cap is not reset by renewing', () => {
    const now = Math.floor(Date.now() / 1000);
    // Signed in six hours ago; this renewal must not pretend that just happened.
    const signedInAt = now - 6 * 3600;

    const renewed = signToken(user, SECRET, 0, TOKEN_TTL_SECONDS, {
      sessionId: '22222222-2222-4222-8222-222222222222',
      sessionStartedAt: signedInAt,
    });
    const verified = verifyToken(renewed, SECRET);

    expect(verified.sessionStartedAt).toBe(signedInAt);
    // Expiry moves forward from now, while the start stays where it was — that
    // is what stops renewal from resetting the absolute cap.
    expect(verified.expiresAt).toBeGreaterThanOrEqual(now + TOKEN_TTL_SECONDS - 5);
    expect(verified.expiresAt - verified.sessionStartedAt).toBeGreaterThan(
      TOKEN_TTL_SECONDS,
    );
  });

  it('keeps the session id, which binds in-flight flows like the email OAuth connect', () => {
    const sessionId = '22222222-2222-4222-8222-222222222222';

    const renewed = signToken(user, SECRET, 0, TOKEN_TTL_SECONDS, {
      sessionId,
      sessionStartedAt: 1_800_000_000,
    });

    expect(verifyToken(renewed, SECRET).sessionId).toBe(sessionId);
  });

  it('still mints a fresh session id for a real sign-in', () => {
    const first = verifyToken(signToken(user, SECRET), SECRET);
    const second = verifyToken(signToken(user, SECRET), SECRET);

    expect(first.sessionId).not.toBe(second.sessionId);
  });

  it('treats a token issued before this change as starting at its issue time', () => {
    // A token minted by the previous release has no `lif`. Sessions live in
    // browsers across a deploy, so those must keep working rather than 401.
    const issuedAt = Math.floor(Date.now() / 1000) - 3600;
    const legacyPayload = {
      sub: user.id,
      tenantId: user.tenantId,
      login: user.login,
      displayName: user.displayName,
      roles: user.roles,
      permissions: user.permissions,
      sid: '33333333-3333-4333-8333-333333333333',
      aep: 0,
      iat: issuedAt,
      exp: issuedAt + TOKEN_TTL_SECONDS,
    };
    const encoded = Buffer.from(JSON.stringify(legacyPayload)).toString(
      'base64url',
    );
    const signature = createHmac('sha256', SECRET)
      .update(encoded)
      .digest('base64url');

    const verified = verifyToken(`${encoded}.${signature}`, SECRET);

    expect(verified.sessionStartedAt).toBe(issuedAt);
    expect(
      sessionRenewal(verified, issuedAt + 60).renewable,
    ).toBe(true);
  });

  it('becomes due for renewal only past half the token life', () => {
    const startedAt = 2_000_000_000;
    const expiresAt = startedAt + TOKEN_TTL_SECONDS;

    const fresh = sessionRenewal({ sessionStartedAt: startedAt, expiresAt }, startedAt + 60);
    const halfway = sessionRenewal(
      { sessionStartedAt: startedAt, expiresAt },
      startedAt + TOKEN_TTL_SECONDS / 2,
    );

    expect(fresh.dueForRenewal).toBe(false);
    expect(halfway.dueForRenewal).toBe(true);
  });

  it('refuses to extend past the absolute deadline measured from sign-in', () => {
    const startedAt = 2_000_000_000;
    const expiresAt = startedAt + TOKEN_TTL_SECONDS;

    const inside = sessionRenewal(
      { sessionStartedAt: startedAt, expiresAt },
      startedAt + SESSION_ABSOLUTE_MAX_SECONDS - 60,
    );
    const atDeadline = sessionRenewal(
      { sessionStartedAt: startedAt, expiresAt },
      startedAt + SESSION_ABSOLUTE_MAX_SECONDS,
    );

    expect(inside.renewable).toBe(true);
    expect(atDeadline.renewable).toBe(false);
    expect(atDeadline.absoluteDeadline).toBe(
      startedAt + SESSION_ABSOLUTE_MAX_SECONDS,
    );
  });

  it('rejects a capped token at the exact expiry second', () => {
    const startedAt = 2_000_000_000;
    const deadline = startedAt + SESSION_ABSOLUTE_MAX_SECONDS;
    jest.useFakeTimers();
    try {
      jest.setSystemTime(new Date((startedAt + TOKEN_TTL_SECONDS) * 1000));
      const token = signToken(user, SECRET, 0, deadline - startedAt - TOKEN_TTL_SECONDS, {
        sessionId: '22222222-2222-4222-8222-222222222222',
        sessionStartedAt: startedAt,
      });

      jest.setSystemTime(new Date((deadline - 1) * 1000));
      expect(verifyToken(token, SECRET).expiresAt).toBe(deadline);

      jest.setSystemTime(new Date(deadline * 1000));
      expect(() => verifyToken(token, SECRET)).toThrow('Token expired');
    } finally {
      jest.useRealTimers();
    }
  });

  it('covers a working day: the cap is longer than one token life', () => {
    // Otherwise renewal could never actually extend anything.
    expect(SESSION_ABSOLUTE_MAX_SECONDS).toBeGreaterThan(TOKEN_TTL_SECONDS);
  });
});
