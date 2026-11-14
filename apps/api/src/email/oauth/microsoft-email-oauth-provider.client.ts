import {
  createHash,
  createPublicKey,
  timingSafeEqual,
  verify as verifySignature,
} from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { EmailConnectorProvider } from '@prisma/client';
import type {
  EmailOAuthProviderClient,
  EmailOAuthProviderCredential,
  EmailOAuthProviderProfile,
  EmailOAuthVerifiedCandidate,
} from './email-oauth.types';

const MICROSOFT_ROOT = 'https://login.microsoftonline.com';
const MICROSOFT_GRAPH_ROOT = 'https://graph.microsoft.com/v1.0';
const MICROSOFT_TENANT_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MICROSOFT_SEND_SCOPE = 'https://graph.microsoft.com/Mail.Send';
const MICROSOFT_READ_SCOPE = 'https://graph.microsoft.com/Mail.Read';
const MICROSOFT_BASIC_READ_SCOPE = 'https://graph.microsoft.com/Mail.ReadBasic';
const MICROSOFT_SHARED_SEND_SCOPE =
  'https://graph.microsoft.com/Mail.Send.Shared';
const MICROSOFT_SHARED_READ_SCOPE =
  'https://graph.microsoft.com/Mail.Read.Shared';
const MICROSOFT_SHARED_BASIC_READ_SCOPE =
  'https://graph.microsoft.com/Mail.ReadBasic.Shared';
const MICROSOFT_USER_READ_SCOPE = 'https://graph.microsoft.com/User.Read';
const MICROSOFT_USER_BASIC_READ_SCOPE =
  'https://graph.microsoft.com/User.ReadBasic.All';
const MAX_TOKEN_LENGTH = 16_384;
const MAX_JSON_LENGTH = 1_048_576;
const PROVIDER_IO_TIMEOUT_MS = 5_000;
const CLOCK_SKEW_SECONDS = 60;

const KNOWN_SCOPES = new Map(
  [
    'openid',
    'email',
    'profile',
    'offline_access',
    MICROSOFT_SEND_SCOPE,
    MICROSOFT_READ_SCOPE,
    MICROSOFT_BASIC_READ_SCOPE,
    MICROSOFT_SHARED_SEND_SCOPE,
    MICROSOFT_SHARED_READ_SCOPE,
    MICROSOFT_SHARED_BASIC_READ_SCOPE,
    MICROSOFT_USER_READ_SCOPE,
    MICROSOFT_USER_BASIC_READ_SCOPE,
  ].map((scope) => [scope.toLowerCase(), scope]),
);

export interface MicrosoftOAuthTokenSet {
  accessToken: string;
  refreshToken?: string;
  idToken: string;
  expiresAt: Date;
  grantedScopes: readonly string[];
}

export interface MicrosoftOidcClaims {
  issuer: string;
  audience: string;
  tenantId: string;
  subject: string;
  objectId: string;
  nonce: string;
  email?: string;
  preferredUsername?: string;
}

export interface MicrosoftMailboxProfile {
  id: string;
  mail?: string | null;
  userPrincipalName?: string | null;
  proxyAddresses?: readonly string[];
}

export interface MicrosoftEmailOAuthProviderIo {
  exchangeCode(input: {
    code: string;
    pkceVerifier: string;
    clientId: string;
    tenantId: string;
    redirectUri: string;
    tokenEndpoint: string;
    signal: AbortSignal;
  }): Promise<MicrosoftOAuthTokenSet>;
  verifyIdToken(input: {
    idToken: string;
    clientId: string;
    tenantId: string;
    issuer: string;
    signal: AbortSignal;
  }): Promise<MicrosoftOidcClaims>;
  loadMailbox(input: {
    accessToken: string;
    mailbox: string;
    signal: AbortSignal;
  }): Promise<MicrosoftMailboxProfile>;
  probeSharedMailboxRead(input: {
    accessToken: string;
    providerMailboxId: string;
    signal: AbortSignal;
  }): Promise<boolean>;
}

export const MICROSOFT_EMAIL_OAUTH_PROVIDER_IO = Symbol(
  'MICROSOFT_EMAIL_OAUTH_PROVIDER_IO',
);

export class MicrosoftSharedMailboxAccessDeniedError extends Error {
  readonly code = 'MICROSOFT_SHARED_MAILBOX_ACCESS_DENIED';

  constructor() {
    super('Microsoft 365 did not allow access to the requested shared mailbox');
    this.name = 'MicrosoftSharedMailboxAccessDeniedError';
  }
}

export class MicrosoftProviderRevocationRequiresManualActionError extends Error {
  readonly code = 'MICROSOFT_PROVIDER_REVOCATION_REQUIRES_MANUAL_ACTION';

  constructor() {
    super(
      'Microsoft delegated credentials require explicit account or administrator revocation',
    );
    this.name = 'MicrosoftProviderRevocationRequiresManualActionError';
  }
}

@Injectable()
export class MicrosoftEmailOAuthProviderClient implements EmailOAuthProviderClient {
  readonly provider = 'microsoft' as const;
  private readonly io: MicrosoftEmailOAuthProviderIo;

  constructor(
    @Optional()
    @Inject(MICROSOFT_EMAIL_OAUTH_PROVIDER_IO)
    io?: MicrosoftEmailOAuthProviderIo,
  ) {
    this.io = io ?? new MicrosoftEmailOAuthProviderHttpIo();
  }

  async exchangeAndVerify(input: {
    code: string;
    pkceVerifier: string;
    expectedNonceHash: string;
    profile: EmailOAuthProviderProfile;
    targetMailbox?: string | null;
    signal: AbortSignal;
  }): Promise<EmailOAuthVerifiedCandidate> {
    assertMicrosoftProviderProfile(input.profile);
    assertOpaque(input.code, 4096);
    assertOpaque(input.pkceVerifier, 512);
    assertSha256(input.expectedNonceHash);
    input.signal.throwIfAborted();
    const targetMailbox = normalizeOptionalMailbox(input.targetMailbox);

    const tokens = await sanitizeProviderCall(() =>
      this.io.exchangeCode({
        code: input.code,
        pkceVerifier: input.pkceVerifier,
        clientId: input.profile.clientId,
        tenantId: input.profile.providerTenantId,
        redirectUri: input.profile.callbackUrl,
        tokenEndpoint: input.profile.tokenEndpoint,
        signal: input.signal,
      }),
    );
    validateTokenSet(tokens);

    const claims = await sanitizeProviderCall(() =>
      this.io.verifyIdToken({
        idToken: tokens.idToken,
        clientId: input.profile.clientId,
        tenantId: input.profile.providerTenantId,
        issuer: input.profile.issuer,
        signal: input.signal,
      }),
    );
    input.signal.throwIfAborted();
    assertVerifiedClaims(claims, input.profile, input.expectedNonceHash);

    const mailbox = await loadVerifiedMailbox(
      this.io,
      tokens.accessToken,
      targetMailbox,
      input.signal,
    );
    input.signal.throwIfAborted();
    const normalizedMailbox = normalizeMailboxProfile(mailbox);
    const sharedMailbox = targetMailbox !== null;
    if (sharedMailbox) {
      if (!normalizedMailbox.addresses.has(targetMailbox)) {
        throw verificationError();
      }
    } else if (normalizedMailbox.providerMailboxId !== claims.objectId) {
      throw verificationError();
    }

    const refreshToken = safeTokenValue(tokens.refreshToken);
    if (!refreshToken) throw verificationError();
    const grantedScopes = verifiedMicrosoftScopes(
      input.profile,
      tokens.grantedScopes,
      refreshToken,
    );
    assertRequiredScopes(input.profile, grantedScopes, sharedMailbox);
    if (
      sharedMailbox &&
      input.profile.requestedCapability === 'read_send' &&
      !(await probeSharedMailboxRead(
        this.io,
        tokens.accessToken,
        normalizedMailbox.providerMailboxId,
        input.signal,
      ))
    ) {
      throw new MicrosoftSharedMailboxAccessDeniedError();
    }

    const credentials: EmailOAuthProviderCredential[] = [
      {
        credentialType: 'oauth_token',
        purpose: 'access_token',
        value: { token: tokens.accessToken },
        expiresAt: tokens.expiresAt,
      },
      {
        credentialType: 'oauth_token',
        purpose: 'refresh_token',
        value: { token: refreshToken },
        expiresAt: null,
      },
    ];

    return {
      issuer: input.profile.issuer,
      clientId: claims.audience,
      nonce: claims.nonce,
      providerSubject: claims.subject,
      providerTenantId: claims.tenantId.toLowerCase(),
      providerMailboxId: normalizedMailbox.providerMailboxId,
      canonicalEmail: normalizedMailbox.canonicalEmail,
      verifiedAliases: normalizedMailbox.aliases,
      grantedScopes,
      capability: input.profile.requestedCapability,
      refreshTokenDisposition: 'replace',
      refreshCapable: true,
      credentials,
    };
  }

  revokeCandidate(
    _candidate: EmailOAuthVerifiedCandidate,
    signal: AbortSignal,
  ): Promise<void> {
    signal.throwIfAborted();
    // Entra's front-channel logout endpoint ends a browser session; it does
    // not revoke a confidential client's refresh token. Sending a credential
    // to it would be both ineffective and unsafe, so lifecycle cleanup must
    // retain the explicit manual/provider-admin action state.
    return Promise.reject(
      new MicrosoftProviderRevocationRequiresManualActionError(),
    );
  }
}

export class MicrosoftEmailOAuthProviderHttpIo implements MicrosoftEmailOAuthProviderIo {
  async exchangeCode(input: {
    code: string;
    pkceVerifier: string;
    clientId: string;
    tenantId: string;
    redirectUri: string;
    tokenEndpoint: string;
    signal: AbortSignal;
  }): Promise<MicrosoftOAuthTokenSet> {
    const endpoints = microsoftEndpoints(input.tenantId);
    if (input.tokenEndpoint !== endpoints.token) throw verificationError();
    const clientSecret = requireMicrosoftClientSecret();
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
      signal: boundedSignal(input.signal),
    });
    if (!response.ok) throw verificationError();
    const body = await readJsonRecord(response);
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
      expiresIn > 86_400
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
    tenantId: string;
    issuer: string;
    signal: AbortSignal;
  }): Promise<MicrosoftOidcClaims> {
    const endpoints = microsoftEndpoints(input.tenantId);
    if (input.issuer !== endpoints.issuer) throw verificationError();
    const jwt = parseJwt(input.idToken);
    const discoveryResponse = await fetch(endpoints.discovery, {
      redirect: 'error',
      cache: 'no-store',
      signal: boundedSignal(input.signal),
    });
    if (!discoveryResponse.ok) throw verificationError();
    const discovery = await readJsonRecord(discoveryResponse);
    if (
      discovery.issuer !== endpoints.issuer ||
      discovery.authorization_endpoint !== endpoints.authorization ||
      discovery.token_endpoint !== endpoints.token ||
      discovery.end_session_endpoint !== endpoints.logout ||
      discovery.jwks_uri !== endpoints.jwks
    ) {
      throw verificationError();
    }

    const jwksResponse = await fetch(endpoints.jwks, {
      redirect: 'error',
      cache: 'no-store',
      signal: boundedSignal(input.signal),
    });
    if (!jwksResponse.ok) throw verificationError();
    const jwks = await readJsonRecord(jwksResponse);
    const key = selectSigningKey(jwks.keys, jwt.kid, endpoints.issuer);
    const publicKey = createPublicKey({
      key: { kty: 'RSA', n: key.n, e: key.e },
      format: 'jwk',
    });
    if (
      !verifySignature(
        'RSA-SHA256',
        Buffer.from(jwt.signingInput, 'ascii'),
        publicKey,
        jwt.signature,
      )
    ) {
      throw verificationError();
    }

    return validateJwtClaims(jwt.claims, input);
  }

  async loadMailbox(input: {
    accessToken: string;
    mailbox: string;
    signal: AbortSignal;
  }): Promise<MicrosoftMailboxProfile> {
    const mailboxPath =
      input.mailbox === 'me'
        ? 'me'
        : `users/${encodeURIComponent(input.mailbox)}`;
    const url = `${MICROSOFT_GRAPH_ROOT}/${mailboxPath}?$select=id,mail,userPrincipalName,proxyAddresses`;
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${input.accessToken}` },
      redirect: 'error',
      cache: 'no-store',
      signal: boundedSignal(input.signal),
    });
    if (!response.ok) {
      if (input.mailbox !== 'me') {
        throw new MicrosoftSharedMailboxAccessDeniedError();
      }
      throw verificationError();
    }
    const body = await readJsonRecord(response);
    return parseMailboxProfile(body);
  }

  async probeSharedMailboxRead(input: {
    accessToken: string;
    providerMailboxId: string;
    signal: AbortSignal;
  }): Promise<boolean> {
    const mailboxId = encodeURIComponent(input.providerMailboxId);
    const url = `${MICROSOFT_GRAPH_ROOT}/users/${mailboxId}/mailFolders/inbox?$select=id`;
    const response = await fetch(url, {
      headers: { authorization: `Bearer ${input.accessToken}` },
      redirect: 'error',
      cache: 'no-store',
      signal: boundedSignal(input.signal),
    });
    if (!response.ok) return false;
    const body = await readJsonRecord(response);
    return safeText(body.id, 512);
  }
}

async function loadVerifiedMailbox(
  io: MicrosoftEmailOAuthProviderIo,
  accessToken: string,
  targetMailbox: string | null,
  signal: AbortSignal,
): Promise<MicrosoftMailboxProfile> {
  try {
    return await io.loadMailbox({
      accessToken,
      mailbox: targetMailbox ?? 'me',
      signal,
    });
  } catch (error) {
    if (error instanceof MicrosoftSharedMailboxAccessDeniedError) throw error;
    throw verificationError();
  }
}

async function probeSharedMailboxRead(
  io: MicrosoftEmailOAuthProviderIo,
  accessToken: string,
  providerMailboxId: string,
  signal: AbortSignal,
): Promise<boolean> {
  try {
    return await io.probeSharedMailboxRead({
      accessToken,
      providerMailboxId,
      signal,
    });
  } catch {
    return false;
  }
}

async function sanitizeProviderCall<T>(
  operation: () => Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch {
    throw verificationError();
  }
}

function assertMicrosoftProviderProfile(
  profile: EmailOAuthProviderProfile,
): void {
  if (!MICROSOFT_TENANT_PATTERN.test(profile.providerTenantId)) {
    throw verificationError();
  }
  const tenantId = profile.providerTenantId.toLowerCase();
  const endpoints = microsoftEndpoints(tenantId);
  if (
    profile.name !== 'microsoft' ||
    profile.provider !== EmailConnectorProvider.MICROSOFT ||
    profile.providerTenantId !== tenantId ||
    profile.issuer !== endpoints.issuer ||
    profile.authorizationEndpoint !== endpoints.authorization ||
    profile.tokenEndpoint !== endpoints.token ||
    !safeText(profile.clientId, 2048) ||
    !isExactHttpsCallback(profile.callbackUrl) ||
    !['send_only', 'read_send'].includes(profile.requestedCapability)
  ) {
    throw verificationError();
  }
}

function assertVerifiedClaims(
  claims: MicrosoftOidcClaims,
  profile: EmailOAuthProviderProfile,
  expectedNonceHash: string,
): void {
  if (
    claims.issuer !== profile.issuer ||
    claims.audience !== profile.clientId ||
    claims.tenantId.toLowerCase() !== profile.providerTenantId ||
    !safeText(claims.subject, 512) ||
    !safeText(claims.objectId, 512) ||
    !safeText(claims.nonce, 512) ||
    !hashEquals(sha256(claims.nonce), expectedNonceHash)
  ) {
    throw verificationError();
  }
}

function assertRequiredScopes(
  profile: EmailOAuthProviderProfile,
  grantedScopes: readonly string[],
  sharedMailbox: boolean,
): void {
  const granted = new Set(grantedScopes);
  const configured = normalizeScopes(profile.scopes);
  const required = sharedMailbox
    ? [
        MICROSOFT_USER_BASIC_READ_SCOPE,
        MICROSOFT_SHARED_SEND_SCOPE,
        profile.requestedCapability === 'read_send'
          ? MICROSOFT_SHARED_READ_SCOPE
          : MICROSOFT_SHARED_BASIC_READ_SCOPE,
      ]
    : [
        MICROSOFT_USER_READ_SCOPE,
        MICROSOFT_SEND_SCOPE,
        profile.requestedCapability === 'read_send'
          ? MICROSOFT_READ_SCOPE
          : MICROSOFT_BASIC_READ_SCOPE,
      ];
  if (
    required.some((scope) => !granted.has(scope)) ||
    configured.some((scope) => !granted.has(scope))
  ) {
    throw new Error('Microsoft mailbox authorization lacks required scopes');
  }
}

function verifiedMicrosoftScopes(
  profile: EmailOAuthProviderProfile,
  tokenScopes: readonly string[],
  refreshToken: string,
): readonly string[] {
  const configured = normalizeScopes(profile.scopes);
  const granted = new Set(
    tokenScopes.length === 0 ? configured : normalizeScopes(tokenScopes),
  );

  // Entra's token response scope describes the access token and can omit the
  // OIDC scopes. A verified ID token proves openid; the mandatory refresh
  // token proves offline_access; the verified identity and mailbox profile
  // satisfy the requested email/profile identity scopes.
  for (const scope of ['openid', 'email', 'profile']) {
    if (configured.includes(scope)) granted.add(scope);
  }
  if (configured.includes('offline_access') && refreshToken) {
    granted.add('offline_access');
  }
  return [...granted].sort();
}

function normalizeScopes(scopes: readonly string[]): readonly string[] {
  if (!Array.isArray(scopes) || scopes.length === 0 || scopes.length > 64) {
    throw new Error('Microsoft mailbox authorization lacks required scopes');
  }
  return Array.from(
    new Set(
      scopes.map((scope) => {
        if (!safeText(scope, 512)) {
          throw new Error(
            'Microsoft mailbox authorization lacks required scopes',
          );
        }
        const normalized = canonicalScope(scope);
        if (!normalized) {
          throw new Error(
            'Microsoft mailbox authorization lacks required scopes',
          );
        }
        return normalized;
      }),
    ),
  ).sort();
}

function canonicalScope(scope: string): string | null {
  const trimmed = scope.trim();
  const known = KNOWN_SCOPES.get(trimmed.toLowerCase());
  if (known) return known;
  const graphPrefix = 'https://graph.microsoft.com/';
  if (!trimmed.toLowerCase().startsWith(graphPrefix)) {
    const graphScope = KNOWN_SCOPES.get(
      `${graphPrefix}${trimmed}`.toLowerCase(),
    );
    if (graphScope) return graphScope;
  }
  return null;
}

function normalizeMailboxProfile(profile: MicrosoftMailboxProfile): {
  providerMailboxId: string;
  canonicalEmail: string;
  aliases: readonly string[];
  addresses: ReadonlySet<string>;
} {
  if (!safeText(profile.id, 512)) throw verificationError();
  if (
    profile.proxyAddresses !== undefined &&
    (!Array.isArray(profile.proxyAddresses) ||
      profile.proxyAddresses.length > 128)
  ) {
    throw verificationError();
  }
  const addresses = new Set<string>();
  let primaryProxy: string | null = null;
  for (const proxy of profile.proxyAddresses ?? []) {
    if (!safeText(proxy, 512)) throw verificationError();
    const separator = proxy.indexOf(':');
    if (separator < 1 || proxy.slice(0, separator).toLowerCase() !== 'smtp') {
      continue;
    }
    const address = normalizeEmail(proxy.slice(separator + 1));
    addresses.add(address);
    if (proxy.startsWith('SMTP:')) primaryProxy = address;
  }
  const mail = normalizeNullableEmail(profile.mail);
  const userPrincipalName = normalizeNullableEmail(profile.userPrincipalName);
  if (mail) addresses.add(mail);
  if (userPrincipalName) addresses.add(userPrincipalName);
  const canonicalEmail = primaryProxy ?? mail ?? userPrincipalName;
  if (!canonicalEmail) throw verificationError();
  return {
    providerMailboxId: profile.id,
    canonicalEmail,
    aliases: Array.from(addresses)
      .filter((address) => address !== canonicalEmail)
      .sort(),
    addresses,
  };
}

function parseMailboxProfile(
  body: Record<string, unknown>,
): MicrosoftMailboxProfile {
  const proxyAddresses = body.proxyAddresses;
  if (
    proxyAddresses !== undefined &&
    (!Array.isArray(proxyAddresses) ||
      proxyAddresses.some((value) => typeof value !== 'string'))
  ) {
    throw verificationError();
  }
  if (
    typeof body.id !== 'string' ||
    (body.mail !== undefined &&
      body.mail !== null &&
      typeof body.mail !== 'string') ||
    (body.userPrincipalName !== undefined &&
      body.userPrincipalName !== null &&
      typeof body.userPrincipalName !== 'string')
  ) {
    throw verificationError();
  }
  return {
    id: body.id,
    mail: body.mail,
    userPrincipalName: body.userPrincipalName,
    proxyAddresses,
  };
}

function validateTokenSet(tokens: MicrosoftOAuthTokenSet): void {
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

function validateJwtClaims(
  claims: Record<string, unknown>,
  input: {
    clientId: string;
    tenantId: string;
    issuer: string;
  },
): MicrosoftOidcClaims {
  const now = Math.floor(Date.now() / 1000);
  const issuedAt = finiteInteger(claims.iat);
  const notBefore = finiteInteger(claims.nbf);
  const expiresAt = finiteInteger(claims.exp);
  if (
    claims.iss !== input.issuer ||
    claims.aud !== input.clientId ||
    claims.tid !== input.tenantId ||
    claims.ver !== '2.0' ||
    !safeText(claims.sub, 512) ||
    !safeText(claims.oid, 512) ||
    !safeText(claims.nonce, 512) ||
    issuedAt === null ||
    notBefore === null ||
    expiresAt === null ||
    issuedAt > now + CLOCK_SKEW_SECONDS ||
    notBefore > now + CLOCK_SKEW_SECONDS ||
    expiresAt <= now - CLOCK_SKEW_SECONDS ||
    expiresAt - issuedAt > 86_400
  ) {
    throw verificationError();
  }
  return {
    issuer: claims.iss,
    audience: claims.aud,
    tenantId: claims.tid,
    subject: claims.sub,
    objectId: claims.oid,
    nonce: claims.nonce,
    email: safeText(claims.email, 320) ? claims.email : undefined,
    preferredUsername: safeText(claims.preferred_username, 320)
      ? claims.preferred_username
      : undefined,
  };
}

function parseJwt(value: string): {
  kid: string;
  signingInput: string;
  signature: Buffer;
  claims: Record<string, unknown>;
} {
  if (!safeTokenValue(value)) throw verificationError();
  const segments = value.split('.');
  if (
    segments.length !== 3 ||
    segments.some(
      (segment) => segment.length === 0 || !/^[A-Za-z0-9_-]+$/.test(segment),
    )
  ) {
    throw verificationError();
  }
  const header = decodeJsonRecord(segments[0]!);
  const claims = decodeJsonRecord(segments[1]!);
  if (
    header.alg !== 'RS256' ||
    header.typ !== 'JWT' ||
    !safeText(header.kid, 512)
  ) {
    throw verificationError();
  }
  let signature: Buffer;
  try {
    signature = Buffer.from(segments[2]!, 'base64url');
  } catch {
    throw verificationError();
  }
  if (signature.length < 128 || signature.length > 1024) {
    throw verificationError();
  }
  return {
    kid: header.kid,
    signingInput: `${segments[0]}.${segments[1]}`,
    signature,
    claims,
  };
}

function selectSigningKey(
  rawKeys: unknown,
  kid: string,
  issuer: string,
): { n: string; e: string } {
  if (!Array.isArray(rawKeys) || rawKeys.length === 0 || rawKeys.length > 32) {
    throw verificationError();
  }
  const matching = rawKeys.filter(
    (value): value is Record<string, unknown> =>
      isRecord(value) && value.kid === kid,
  );
  if (matching.length !== 1) throw verificationError();
  const key = matching[0]!;
  const keyIssuer = key.issuer;
  if (
    key.kty !== 'RSA' ||
    key.use !== 'sig' ||
    (key.alg !== undefined && key.alg !== 'RS256') ||
    !safeText(key.n, 8192) ||
    !safeText(key.e, 64) ||
    (keyIssuer !== undefined && keyIssuer !== issuer)
  ) {
    throw verificationError();
  }
  return { n: key.n, e: key.e };
}

function microsoftEndpoints(tenantId: string): {
  issuer: string;
  authorization: string;
  token: string;
  logout: string;
  discovery: string;
  jwks: string;
} {
  if (!MICROSOFT_TENANT_PATTERN.test(tenantId)) throw verificationError();
  const tenant = tenantId.toLowerCase();
  return {
    issuer: `${MICROSOFT_ROOT}/${tenant}/v2.0`,
    authorization: `${MICROSOFT_ROOT}/${tenant}/oauth2/v2.0/authorize`,
    token: `${MICROSOFT_ROOT}/${tenant}/oauth2/v2.0/token`,
    logout: `${MICROSOFT_ROOT}/${tenant}/oauth2/v2.0/logout`,
    discovery: `${MICROSOFT_ROOT}/${tenant}/v2.0/.well-known/openid-configuration`,
    jwks: `${MICROSOFT_ROOT}/${tenant}/discovery/v2.0/keys`,
  };
}

async function readJsonRecord(
  response: Response,
): Promise<Record<string, unknown>> {
  const length = response.headers.get('content-length');
  if (length && (!/^\d+$/.test(length) || Number(length) > MAX_JSON_LENGTH)) {
    throw verificationError();
  }
  const text = await response.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_JSON_LENGTH) {
    throw verificationError();
  }
  try {
    const value: unknown = JSON.parse(text);
    if (!isRecord(value)) throw verificationError();
    return value;
  } catch {
    throw verificationError();
  }
}

function decodeJsonRecord(value: string): Record<string, unknown> {
  try {
    const decoded = Buffer.from(value, 'base64url');
    if (decoded.length === 0 || decoded.length > MAX_TOKEN_LENGTH) {
      throw verificationError();
    }
    const parsed: unknown = JSON.parse(decoded.toString('utf8'));
    if (!isRecord(parsed)) throw verificationError();
    return parsed;
  } catch {
    throw verificationError();
  }
}

function normalizeOptionalMailbox(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined || value === '') return null;
  return normalizeEmail(value);
}

function normalizeNullableEmail(
  value: string | null | undefined,
): string | null {
  if (value === null || value === undefined || value === '') return null;
  return normalizeEmail(value);
}

function normalizeEmail(value: string): string {
  const normalized = value.trim().toLowerCase();
  if (
    normalized.length === 0 ||
    normalized.length > 320 ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(normalized)
  ) {
    throw verificationError();
  }
  return normalized;
}

function safeTokenValue(value: unknown): string | null {
  return safeText(value, MAX_TOKEN_LENGTH) ? value : null;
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

function finiteInteger(value: unknown): number | null {
  return typeof value === 'number' && Number.isSafeInteger(value)
    ? value
    : null;
}

function requireMicrosoftClientSecret(): string {
  const secret = process.env.MICROSOFT_CLIENT_SECRET?.trim();
  if (!safeText(secret, 2048)) throw verificationError();
  return secret;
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
      parsed.pathname === '/api/email/oauth/callback/microsoft'
    );
  } catch {
    return false;
  }
}

function boundedSignal(parent: AbortSignal): AbortSignal {
  parent.throwIfAborted();
  return AbortSignal.any([parent, AbortSignal.timeout(PROVIDER_IO_TIMEOUT_MS)]);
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
  return new Error('Microsoft mailbox authorization could not be verified');
}
