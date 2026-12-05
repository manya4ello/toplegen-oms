/**
 * Stateless JWT-like token utilities.
 *
 * Uses HMAC-SHA256 over a base64url-encoded JSON payload — no external
 * JWT library required. Extracted from AuthService so the logic is
 * independently testable and keeps AuthService focused on user/session concerns.
 */

import { createHmac, randomUUID } from 'node:crypto';
import { timingSafeEqual } from 'node:crypto';
import { UnauthorizedException } from '@nestjs/common';
import type { AuthUser, SessionBoundAuthUser } from './auth.types';
import type { PermissionCode } from './auth.types';

export interface TokenPayload {
  sub: string;
  tenantId: string;
  login: string;
  displayName: string;
  roles: string[];
  permissions: PermissionCode[];
  sid: string;
  aep: number;
  iat: number; // Unix timestamp (seconds)
  exp: number; // Unix timestamp (seconds)
  /**
   * When this session began, preserved across renewals so the absolute cap is
   * measured from the real sign-in rather than from the last renewal. Absent on
   * tokens issued before BUG-207; those fall back to `iat`.
   */
  lif?: number;
}

export const TOKEN_TTL_SECONDS = 8 * 3600; // 8 hours

/**
 * A session may be extended by activity, but not forever. After this much time
 * from the original sign-in a real login is required again (BUG-207).
 */
export const SESSION_ABSOLUTE_MAX_SECONDS = 12 * 3600; // 12 hours

/** Renew once the token is past half its life, so a working day never stalls. */
export const SESSION_RENEW_AFTER_SECONDS = TOKEN_TTL_SECONDS / 2;
const SESSION_ID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface SignTokenOptions {
  /**
   * Reuse an existing session id when renewing. A renewal must keep the same
   * session: `sid` binds in-flight flows such as the email OAuth connect, which
   * compares the hashed session id and would break under a fresh one.
   */
  sessionId?: string;
  /** Original sign-in time, carried through renewals for the absolute cap. */
  sessionStartedAt?: number;
}

export function signToken(
  user: AuthUser,
  secret: string,
  authorizationEpoch = 0,
  ttlSeconds = TOKEN_TTL_SECONDS,
  options: SignTokenOptions = {},
): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: TokenPayload = {
    sub: user.id,
    tenantId: user.tenantId,
    login: user.login,
    displayName: user.displayName,
    roles: user.roles,
    permissions: user.permissions,
    sid: options.sessionId ?? randomUUID(),
    aep: authorizationEpoch,
    iat: now,
    exp: now + ttlSeconds,
    lif: options.sessionStartedAt ?? now,
  };
  const encodedPayload = toBase64Url(JSON.stringify(payload));
  const signature = signValue(encodedPayload, secret);
  return `${encodedPayload}.${signature}`;
}

/**
 * Sign-in and expiry timings carried by a verified token. Kept off
 * `SessionBoundAuthUser` because a principal reconstructed from request context
 * (email OAuth, for one) has no token to read them from — only a freshly
 * verified token can state them honestly.
 */
export interface VerifiedSessionTiming {
  sessionStartedAt: number;
  expiresAt: number;
}

export type VerifiedSession = SessionBoundAuthUser & VerifiedSessionTiming;

export function verifyToken(
  token: string,
  secret: string,
): VerifiedSession {
  const [encodedPayload, signature] = token.split('.');

  if (!encodedPayload || !signature) {
    throw new UnauthorizedException('Invalid token');
  }

  const expectedSignature = signValue(encodedPayload, secret);
  const providedBuffer = Buffer.from(signature);
  const expectedBuffer = Buffer.from(expectedSignature);

  if (
    providedBuffer.length !== expectedBuffer.length ||
    !timingSafeEqual(providedBuffer, expectedBuffer)
  ) {
    throw new UnauthorizedException('Invalid token signature');
  }

  const payload = JSON.parse(
    Buffer.from(encodedPayload, 'base64url').toString('utf8'),
  ) as TokenPayload;

  const nowSec = Math.floor(Date.now() / 1000);
  if (!Number.isSafeInteger(payload.exp) || payload.exp <= nowSec) {
    throw new UnauthorizedException('Token expired');
  }

  if (!payload.tenantId) {
    throw new UnauthorizedException('Token missing tenantId');
  }

  if (
    typeof payload.sid !== 'string' ||
    !SESSION_ID_PATTERN.test(payload.sid) ||
    !Number.isInteger(payload.aep) ||
    payload.aep < 0
  ) {
    throw new UnauthorizedException('Token missing session binding');
  }

  return {
    id: payload.sub,
    tenantId: payload.tenantId,
    login: payload.login,
    displayName: payload.displayName,
    roles: payload.roles,
    permissions: payload.permissions,
    sessionId: payload.sid,
    authorizationEpoch: payload.aep,
    sessionStartedAt: payload.lif ?? payload.iat,
    expiresAt: payload.exp,
  };
}

/**
 * A session is renewable while it is past half its life but still inside the
 * absolute cap measured from the original sign-in (BUG-207).
 */
export function sessionRenewal(
  session: VerifiedSessionTiming,
  nowSeconds: number = Math.floor(Date.now() / 1000),
): { renewable: boolean; dueForRenewal: boolean; absoluteDeadline: number } {
  const absoluteDeadline =
    session.sessionStartedAt + SESSION_ABSOLUTE_MAX_SECONDS;
  const renewable = nowSeconds < absoluteDeadline;
  const dueForRenewal =
    session.expiresAt - nowSeconds <= SESSION_RENEW_AFTER_SECONDS;
  return { renewable, dueForRenewal, absoluteDeadline };
}

function signValue(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

function toBase64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}
