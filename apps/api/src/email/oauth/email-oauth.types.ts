import type { EmailConnectorProvider } from '@prisma/client';

export type EmailOAuthProviderName = 'google' | 'microsoft';
export type EmailOAuthCapabilityName = 'send_only' | 'read_send';
export type EmailOAuthOwnershipName = 'personal' | 'organization';
export type EmailOAuthReturnContextName =
  | 'personal-settings'
  | 'organization-setup'
  | 'organization-settings';

export interface EmailOAuthInitiateInput {
  provider: EmailOAuthProviderName;
  ownership: EmailOAuthOwnershipName;
  returnContext: EmailOAuthReturnContextName;
  capability?: EmailOAuthCapabilityName;
  targetConnectorId?: string;
  targetMailbox?: string;
}

export interface EmailOAuthCallbackInput {
  state: string;
  correlation: string;
  code?: string;
  error?: string;
}

export interface EmailOAuthProviderProfile {
  name: EmailOAuthProviderName;
  provider: EmailConnectorProvider;
  requestedCapability: EmailOAuthCapabilityName;
  providerTenantId: string;
  issuer: string;
  clientId: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  callbackUrl: string;
  scopes: readonly string[];
}

export interface EmailOAuthProviderCredential {
  credentialType: string;
  purpose: string;
  value: unknown;
  expiresAt?: Date | null;
}

export interface EmailOAuthVerifiedCandidate {
  issuer: string;
  clientId: string;
  nonce: string;
  providerSubject: string;
  providerTenantId: string;
  providerMailboxId: string;
  canonicalEmail: string;
  verifiedAliases?: readonly string[];
  grantedScopes?: readonly string[];
  capability?: EmailOAuthCapabilityName;
  refreshTokenDisposition?: 'replace' | 'retain_existing';
  refreshCapable: boolean;
  credentials: readonly EmailOAuthProviderCredential[];
}

export interface EmailOAuthProviderClient {
  readonly provider: EmailOAuthProviderName;
  exchangeAndVerify(input: {
    code: string;
    pkceVerifier: string;
    expectedNonceHash: string;
    profile: EmailOAuthProviderProfile;
    targetMailbox?: string | null;
    signal: AbortSignal;
  }): Promise<EmailOAuthVerifiedCandidate>;
  revokeCandidate(
    candidate: EmailOAuthVerifiedCandidate,
    signal: AbortSignal,
  ): Promise<void>;
}

export const EMAIL_OAUTH_PROVIDER_CLIENTS = Symbol(
  'EMAIL_OAUTH_PROVIDER_CLIENTS',
);
