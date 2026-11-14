import { createHash, timingSafeEqual } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { EmailConnectorProvider } from '@prisma/client';
import { google } from 'googleapis';
import type {
  EmailOAuthProviderClient,
  EmailOAuthProviderCredential,
  EmailOAuthProviderProfile,
  EmailOAuthVerifiedCandidate,
} from './email-oauth.types';

const GOOGLE_ISSUER = 'https://accounts.google.com';
const GOOGLE_LEGACY_ISSUER = 'accounts.google.com';
const GOOGLE_AUTHORIZATION_ENDPOINT =
  'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN_ENDPOINT = 'https://oauth2.googleapis.com/token';
const GOOGLE_REVOCATION_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const GMAIL_PROFILE_ENDPOINT =
  'https://gmail.googleapis.com/gmail/v1/users/me/profile';
const GMAIL_SEND_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const GMAIL_READ_SCOPE = 'https://www.googleapis.com/auth/gmail.readonly';
const GOOGLE_EMAIL_SCOPE = 'https://www.googleapis.com/auth/userinfo.email';
const GOOGLE_PROFILE_SCOPE = 'https://www.googleapis.com/auth/userinfo.profile';
const MAX_TOKEN_LENGTH = 16_384;

export interface GoogleOAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  idToken: string;
  expiresAt: Date;
  grantedScopes: readonly string[];
}

export interface GoogleOidcClaims {
  issuer: string;
  audience: string;
  nonce: string;
  subject: string;
  email?: string;
  emailVerified?: boolean;
}

export interface GoogleGmailProfile {
  emailAddress: string;
}

export interface GoogleEmailOAuthProviderIo {
  exchangeCode(input: {
    code: string;
    pkceVerifier: string;
    clientId: string;
    redirectUri: string;
    tokenEndpoint: string;
    signal: AbortSignal;
  }): Promise<GoogleOAuthTokenSet>;
  verifyIdToken(input: {
    idToken: string;
    clientId: string;
    signal: AbortSignal;
  }): Promise<GoogleOidcClaims>;
  loadGmailProfile(
    accessToken: string,
    signal: AbortSignal,
  ): Promise<GoogleGmailProfile>;
  revokeToken(token: string, signal: AbortSignal): Promise<void>;
}

export const GOOGLE_EMAIL_OAUTH_PROVIDER_IO = Symbol(
  'GOOGLE_EMAIL_OAUTH_PROVIDER_IO',
);

@Injectable()
export class GoogleEmailOAuthProviderClient implements EmailOAuthProviderClient {
  readonly provider = 'google' as const;
  private readonly io: GoogleEmailOAuthProviderIo;

  constructor(
    @Optional()
    @Inject(GOOGLE_EMAIL_OAUTH_PROVIDER_IO)
    io?: GoogleEmailOAuthProviderIo,
  ) {
    this.io = io ?? new GoogleEmailOAuthProviderHttpIo();
  }

  async exchangeAndVerify(input: {
    code: string;
    pkceVerifier: string;
    expectedNonceHash: string;
    profile: EmailOAuthProviderProfile;
    signal: AbortSignal;
  }): Promise<EmailOAuthVerifiedCandidate> {
    assertGoogleProviderProfile(input.profile);
    assertOpaque(input.code, 4096);
    assertOpaque(input.pkceVerifier, 512);
    assertSha256(input.expectedNonceHash);
    input.signal.throwIfAborted();

    const tokens = await this.io.exchangeCode({
      code: input.code,
      pkceVerifier: input.pkceVerifier,
      clientId: input.profile.clientId,
      redirectUri: input.profile.callbackUrl,
      tokenEndpoint: input.profile.tokenEndpoint,
      signal: input.signal,
    });
    validateTokenSet(tokens);

    const claims = await this.io.verifyIdToken({
      idToken: tokens.idToken,
      clientId: input.profile.clientId,
      signal: input.signal,
    });
    input.signal.throwIfAborted();
    assertVerifiedClaims(claims, input.profile, input.expectedNonceHash);
    const mailboxProfile = await this.io.loadGmailProfile(
      tokens.accessToken,
      input.signal,
    );
    input.signal.throwIfAborted();
    const canonicalEmail = normalizeEmail(mailboxProfile.emailAddress);
    const grantedScopes = normalizeScopes(tokens.grantedScopes);
    assertRequiredScopes(input.profile, grantedScopes);
    const verifiedAliases = normalizeVerifiedAliases(claims, canonicalEmail);
    const refreshToken = normalizeOptionalToken(tokens.refreshToken);
    const credentials: EmailOAuthProviderCredential[] = [
      {
        credentialType: 'oauth_token',
        purpose: 'access_token',
        value: { token: tokens.accessToken },
        expiresAt: tokens.expiresAt,
      },
    ];
    if (refreshToken) {
      credentials.push({
        credentialType: 'oauth_token',
        purpose: 'refresh_token',
        value: { token: refreshToken },
        expiresAt: null,
      });
    }

    return {
      issuer: GOOGLE_ISSUER,
      clientId: claims.audience,
      nonce: claims.nonce,
      providerSubject: claims.subject,
      providerTenantId: '',
      // Gmail has no separate immutable mailbox id in users.getProfile. For a
      // directly authorized mailbox, the signed Google subject is its stable
      // resource identity; the visible address remains mutable metadata.
      providerMailboxId: claims.subject,
      canonicalEmail,
      verifiedAliases,
      grantedScopes,
      capability: input.profile.requestedCapability,
      refreshTokenDisposition: refreshToken ? 'replace' : 'retain_existing',
      // On reconnect Google may omit a replacement token for an existing
      // offline grant. The service accepts this disposition only after its
      // same-subject/mailbox CAS proves an active stored refresh credential.
      refreshCapable: true,
      credentials,
    };
  }

  async revokeCandidate(
    candidate: EmailOAuthVerifiedCandidate,
    signal: AbortSignal,
  ): Promise<void> {
    const token = candidate.credentials.find(
      (credential) => credential.purpose === 'refresh_token',
    )?.value;
    const fallback = candidate.credentials.find(
      (credential) => credential.purpose === 'access_token',
    )?.value;
    const candidateToken =
      tokenFromCredentialValue(token) ?? tokenFromCredentialValue(fallback);
    if (!candidateToken) return;
    signal.throwIfAborted();
    await this.io.revokeToken(candidateToken, signal);
  }
}

class GoogleEmailOAuthProviderHttpIo implements GoogleEmailOAuthProviderIo {
  async exchangeCode(input: {
    code: string;
    pkceVerifier: string;
    clientId: string;
    redirectUri: string;
    tokenEndpoint: string;
    signal: AbortSignal;
  }): Promise<GoogleOAuthTokenSet> {
    if (input.tokenEndpoint !== GOOGLE_TOKEN_ENDPOINT) {
      throw verificationError();
    }
    const clientSecret = requireGoogleClientSecret();
    const response = await fetch(input.tokenEndpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({
        code: input.code,
        client_id: input.clientId,
        client_secret: clientSecret,
        code_verifier: input.pkceVerifier,
        redirect_uri: input.redirectUri,
        grant_type: 'authorization_code',
      }),
      redirect: 'error',
      signal: input.signal,
    });
    if (!response.ok) throw verificationError();
    const body: unknown = await response.json();
    if (!isRecord(body)) throw verificationError();

    const accessToken = safeTokenValue(body.access_token);
    const idToken = safeTokenValue(body.id_token);
    const refreshToken = safeTokenValue(body.refresh_token) ?? undefined;
    const expiresIn = body.expires_in;
    const scope = typeof body.scope === 'string' ? body.scope : '';
    if (
      !accessToken ||
      !idToken ||
      typeof expiresIn !== 'number' ||
      !Number.isFinite(expiresIn) ||
      expiresIn <= 0 ||
      expiresIn > 86_400 ||
      !scope.trim()
    ) {
      throw verificationError();
    }
    return {
      accessToken,
      refreshToken,
      idToken,
      expiresAt: new Date(Date.now() + Math.floor(expiresIn * 1000)),
      grantedScopes: scope.split(/\s+/).filter(Boolean),
    };
  }

  async verifyIdToken(input: {
    idToken: string;
    clientId: string;
    signal: AbortSignal;
  }): Promise<GoogleOidcClaims> {
    input.signal.throwIfAborted();
    const verifier = new google.auth.OAuth2(input.clientId);
    const ticket = await verifier.verifyIdToken({
      idToken: input.idToken,
      audience: input.clientId,
    });
    input.signal.throwIfAborted();
    const payload = ticket.getPayload();
    if (!payload) throw verificationError();
    return {
      issuer: payload.iss,
      audience: payload.aud,
      nonce: payload.nonce ?? '',
      subject: payload.sub,
      email: payload.email,
      emailVerified: payload.email_verified,
    };
  }

  async loadGmailProfile(
    accessToken: string,
    signal: AbortSignal,
  ): Promise<GoogleGmailProfile> {
    const response = await fetch(GMAIL_PROFILE_ENDPOINT, {
      headers: { authorization: `Bearer ${accessToken}` },
      redirect: 'error',
      cache: 'no-store',
      signal,
    });
    if (!response.ok) throw verificationError();
    const body: unknown = await response.json();
    if (!isRecord(body) || typeof body.emailAddress !== 'string') {
      throw verificationError();
    }
    return { emailAddress: body.emailAddress };
  }

  async revokeToken(token: string, signal: AbortSignal): Promise<void> {
    const response = await fetch(GOOGLE_REVOCATION_ENDPOINT, {
      method: 'POST',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      redirect: 'error',
      signal,
    });
    if (!response.ok) throw new Error('Google candidate revocation failed');
  }
}

function assertGoogleProviderProfile(profile: EmailOAuthProviderProfile): void {
  if (
    profile.name !== 'google' ||
    profile.provider !== EmailConnectorProvider.GOOGLE ||
    profile.providerTenantId !== '' ||
    profile.issuer !== GOOGLE_ISSUER ||
    profile.authorizationEndpoint !== GOOGLE_AUTHORIZATION_ENDPOINT ||
    profile.tokenEndpoint !== GOOGLE_TOKEN_ENDPOINT ||
    !safeText(profile.clientId, 2048) ||
    !isExactHttpsCallback(profile.callbackUrl) ||
    !['send_only', 'read_send'].includes(profile.requestedCapability)
  ) {
    throw verificationError();
  }
}

function assertVerifiedClaims(
  claims: GoogleOidcClaims,
  profile: EmailOAuthProviderProfile,
  expectedNonceHash: string,
): void {
  if (
    ![GOOGLE_ISSUER, GOOGLE_LEGACY_ISSUER].includes(claims.issuer) ||
    claims.audience !== profile.clientId ||
    !safeText(claims.subject, 512) ||
    !safeText(claims.nonce, 512) ||
    !hashEquals(sha256(claims.nonce), expectedNonceHash)
  ) {
    throw verificationError();
  }
}

function assertRequiredScopes(
  profile: EmailOAuthProviderProfile,
  grantedScopes: readonly string[],
): void {
  const granted = new Set(grantedScopes);
  const configured = normalizeScopes(profile.scopes);
  const required =
    profile.requestedCapability === 'read_send'
      ? [GMAIL_SEND_SCOPE, GMAIL_READ_SCOPE]
      : [GMAIL_SEND_SCOPE];
  if (
    required.some((scope) => !granted.has(scope)) ||
    configured.some((scope) => !granted.has(scope))
  ) {
    throw new Error('Google mailbox authorization lacks required scopes');
  }
}

function normalizeVerifiedAliases(
  claims: GoogleOidcClaims,
  canonicalEmail: string,
): readonly string[] {
  if (!claims.emailVerified || !claims.email) return [];
  const alias = normalizeEmail(claims.email);
  return alias === canonicalEmail ? [] : [alias];
}

function normalizeScopes(scopes: readonly string[]): readonly string[] {
  if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > 64) {
    throw new Error('Google mailbox authorization lacks required scopes');
  }
  const normalized = Array.from(
    new Set(
      scopes.map((scope) => {
        if (!safeText(scope, 512)) {
          throw new Error('Google mailbox authorization lacks required scopes');
        }
        return canonicalScope(scope.trim());
      }),
    ),
  );
  return normalized.sort();
}

function canonicalScope(scope: string): string {
  if (scope === GOOGLE_EMAIL_SCOPE) return 'email';
  if (scope === GOOGLE_PROFILE_SCOPE) return 'profile';
  return scope;
}

function validateTokenSet(tokens: GoogleOAuthTokenSet): void {
  if (
    !safeTokenValue(tokens.accessToken) ||
    !safeTokenValue(tokens.idToken) ||
    !(tokens.expiresAt instanceof Date) ||
    !Number.isFinite(tokens.expiresAt.getTime()) ||
    tokens.expiresAt.getTime() <= Date.now()
  ) {
    throw verificationError();
  }
}

function normalizeOptionalToken(value: string | undefined): string | null {
  if (value === undefined || value === '') return null;
  const token = safeTokenValue(value);
  if (!token) throw verificationError();
  return token;
}

function safeTokenValue(value: unknown): string | null {
  return safeText(value, MAX_TOKEN_LENGTH) ? value : null;
}

function tokenFromCredentialValue(value: unknown): string | null {
  return isRecord(value) ? safeTokenValue(value.token) : null;
}

function assertOpaque(
  value: unknown,
  maxLength: number,
): asserts value is string {
  if (!safeText(value, maxLength)) throw verificationError();
}

function assertSha256(value: string): void {
  if (!/^[a-f0-9]{64}$/.test(value)) throw verificationError();
}

function safeText(value: unknown, maxLength: number): value is string {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    value.length <= maxLength &&
    value.trim() === value &&
    !hasControlCharacter(value)
  );
}

function hasControlCharacter(value: string): boolean {
  for (const character of value) {
    const codePoint = character.codePointAt(0) ?? 0;
    if (codePoint <= 31 || codePoint === 127) return true;
  }
  return false;
}

function normalizeEmail(value: string): string {
  const normalized = value?.trim().toLowerCase();
  if (
    !normalized ||
    normalized.length > 320 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
  ) {
    throw verificationError();
  }
  return normalized;
}

function isExactHttpsCallback(value: string): boolean {
  try {
    const parsed = new URL(value);
    const developmentLoopback =
      process.env.NODE_ENV !== 'production' &&
      parsed.protocol === 'http:' &&
      ['localhost', '127.0.0.1', '[::1]'].includes(parsed.hostname);
    return (
      (parsed.protocol === 'https:' || developmentLoopback) &&
      !parsed.username &&
      !parsed.password &&
      !parsed.search &&
      !parsed.hash &&
      parsed.pathname === '/api/email/oauth/callback/google'
    );
  } catch {
    return false;
  }
}

function requireGoogleClientSecret(): string {
  const secret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!safeText(secret, 2048)) throw verificationError();
  return secret;
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashEquals(left: string, right: string): boolean {
  const leftBuffer = Buffer.from(left, 'utf8');
  const rightBuffer = Buffer.from(right, 'utf8');
  return (
    leftBuffer.length === rightBuffer.length &&
    timingSafeEqual(leftBuffer, rightBuffer)
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function verificationError(): Error {
  return new Error('Google mailbox authorization could not be verified');
}
