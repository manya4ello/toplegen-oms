/**
 * Deciding when to ask the API to extend a session.
 *
 * The session used to expire a fixed eight hours after sign-in with nothing
 * anywhere re-issuing the token or the cookie, so a working day was interrupted
 * by a forced login (BUG-207). Navigation inside `/app` is the activity signal:
 * when the token is past half its life we ask the API for a renewal.
 *
 * Reading `exp` here is a scheduling hint only — it is deliberately NOT a
 * verification. The payload is unsigned as far as this code is concerned, and a
 * forged one buys nothing: the API verifies the signature, revalidates the actor
 * against the database and enforces the absolute deadline before issuing
 * anything. The worst a tampered `exp` can do is cause a pointless request.
 */

/** Renew once less than half of the eight-hour token life remains. */
export const RENEW_WHEN_REMAINING_SECONDS = 4 * 3600;

export function readTokenExpiry(token: string): number | null {
  const encodedPayload = token.split('.')[0];
  if (!encodedPayload) return null;
  try {
    const json = Buffer.from(encodedPayload, 'base64url').toString('utf8');
    const payload = JSON.parse(json) as { exp?: unknown };
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp)
      ? payload.exp
      : null;
  } catch {
    return null;
  }
}

export function shouldRenewSession(
  token: string,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): boolean {
  const exp = readTokenExpiry(token);
  // An unreadable token is left alone: it is the API's job to reject it, and
  // renewing on every navigation would put a network call in the hot path.
  if (exp === null) return false;
  const remaining = exp - nowSeconds;
  if (remaining <= 0) return false;
  return remaining <= RENEW_WHEN_REMAINING_SECONDS;
}

/**
 * Which requests count as work, for the purpose of keeping a session alive.
 *
 * Navigation is not the only way an operator works, and treating it as the
 * only activity signal is why the session still dropped after the first fix.
 * `lib/api` routes every client-side read and write through the same-origin
 * `/api/proxy` BFF, so someone who spends the afternoon inside one screen — an
 * inbox thread, a queue, a board — issues hundreds of authenticated requests
 * and not one navigation. Their token reached its eighth hour while they were
 * still typing.
 *
 * The rest of `/api` is deliberately excluded. Those routes mint, claim or
 * clear a session cookie themselves, and a renewal running alongside them would
 * be a second writer of the same `Set-Cookie`.
 */
export function isSessionActivityPath(pathname: string): boolean {
  return pathname === '/api/proxy' || pathname.startsWith('/api/proxy/');
}
