import { createHash } from 'node:crypto';
import { EmailConnectorProvider } from '@prisma/client';
import {
  GoogleEmailOAuthProviderClient,
  type GoogleEmailOAuthProviderIo,
  type GoogleOAuthTokenSet,
  type GoogleOidcClaims,
} from './google-email-oauth-provider.client';
import type { EmailOAuthProviderProfile } from './email-oauth.types';

const nonce = 'nonce-value-with-sufficient-entropy';

describe('GoogleEmailOAuthProviderClient', () => {
  it('exchanges with the S256 verifier and exact redirect, then normalizes a read/send mailbox', async () => {
    const io = makeIo();
    const client = new GoogleEmailOAuthProviderClient(io);

    const candidate = await client.exchangeAndVerify(input());

    expect(io.exchangeCode.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        code: 'authorization-code',
        pkceVerifier: 's256-verifier',
        redirectUri: profile().callbackUrl,
        tokenEndpoint: profile().tokenEndpoint,
      }),
    );
    expect(candidate).toEqual({
      issuer: profile().issuer,
      clientId: profile().clientId,
      nonce,
      providerSubject: 'google-subject-1',
      providerTenantId: '',
      providerMailboxId: 'google-subject-1',
      canonicalEmail: 'ops@example.com',
      verifiedAliases: ['alias@example.com'],
      grantedScopes: [
        'email',
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.send',
        'openid',
        'profile',
      ],
      capability: 'read_send',
      refreshTokenDisposition: 'replace',
      refreshCapable: true,
      credentials: [
        {
          credentialType: 'oauth_token',
          purpose: 'access_token',
          value: { token: 'access-token' },
          expiresAt: new Date('2027-07-18T12:00:00.000Z'),
        },
        {
          credentialType: 'oauth_token',
          purpose: 'refresh_token',
          value: { token: 'refresh-token' },
          expiresAt: null,
        },
      ],
    });
  });

  it.each([
    ['issuer', { issuer: 'https://accounts.example.invalid' }],
    ['client', { audience: 'wrong-client' }],
    ['nonce', { nonce: 'wrong-nonce' }],
    ['subject', { subject: '' }],
  ] as const)('rejects a wrong or missing %s claim', async (_name, claims) => {
    const io = makeIo({ claims });
    const client = new GoogleEmailOAuthProviderClient(io);

    await expect(client.exchangeAndVerify(input())).rejects.toThrow(
      'Google mailbox authorization could not be verified',
    );
    expect(io.loadGmailProfile.mock.calls).toHaveLength(0);
  });

  it('canonicalizes the legacy Google issuer after signed-token verification', async () => {
    const client = new GoogleEmailOAuthProviderClient(
      makeIo({ claims: { issuer: 'accounts.google.com' } }),
    );

    await expect(client.exchangeAndVerify(input())).resolves.toMatchObject({
      issuer: 'https://accounts.google.com',
    });
  });

  it('rejects a missing Gmail profile', async () => {
    const client = new GoogleEmailOAuthProviderClient(
      makeIo({ mailboxEmail: '' }),
    );

    await expect(client.exchangeAndVerify(input())).rejects.toThrow(
      'Google mailbox authorization could not be verified',
    );
  });

  it('returns an explicit same-identity retention disposition when Google omits a replacement refresh token', async () => {
    const io = makeIo({ tokens: { refreshToken: undefined } });
    const client = new GoogleEmailOAuthProviderClient(io);

    const candidate = await client.exchangeAndVerify(input());

    expect(candidate.refreshTokenDisposition).toBe('retain_existing');
    expect(candidate.refreshCapable).toBe(true);
    expect(candidate.credentials).toEqual([
      expect.objectContaining({
        purpose: 'access_token',
        value: { token: 'access-token' },
      }),
    ]);
    expect(
      candidate.credentials.some(
        (credential) => credential.purpose === 'refresh_token',
      ),
    ).toBe(false);
  });

  it('rejects a read/send grant when the readonly scope is missing', async () => {
    const client = new GoogleEmailOAuthProviderClient(
      makeIo({
        tokens: {
          grantedScopes: [
            'openid',
            'email',
            'profile',
            'https://www.googleapis.com/auth/gmail.send',
          ],
        },
      }),
    );

    await expect(client.exchangeAndVerify(input())).rejects.toThrow(
      'Google mailbox authorization lacks required scopes',
    );
  });

  it('normalizes a send-only capability without requiring Gmail read access', async () => {
    const sendOnlyProfile = profile('send_only');
    const client = new GoogleEmailOAuthProviderClient(
      makeIo({
        tokens: {
          grantedScopes: [
            'openid',
            'email',
            'profile',
            'https://www.googleapis.com/auth/gmail.send',
          ],
        },
      }),
    );

    const candidate = await client.exchangeAndVerify(
      input({ profile: sendOnlyProfile }),
    );

    expect(candidate.capability).toBe('send_only');
    expect(candidate.grantedScopes).not.toContain(
      'https://www.googleapis.com/auth/gmail.readonly',
    );
  });

  it('revokes the refresh token candidate, falling back to the access token', async () => {
    const io = makeIo();
    const client = new GoogleEmailOAuthProviderClient(io);
    const signal = new AbortController().signal;
    const withRefresh = await client.exchangeAndVerify(input({ signal }));

    await client.revokeCandidate(withRefresh, signal);
    expect(io.revokeToken.mock.calls.at(-1)).toEqual(['refresh-token', signal]);

    const withoutRefresh = await new GoogleEmailOAuthProviderClient(
      makeIo({ tokens: { refreshToken: undefined } }),
    ).exchangeAndVerify(input({ signal }));
    await client.revokeCandidate(withoutRefresh, signal);
    expect(io.revokeToken.mock.calls.at(-1)).toEqual(['access-token', signal]);
  });
});

function profile(
  requestedCapability: 'send_only' | 'read_send' = 'read_send',
): EmailOAuthProviderProfile {
  return {
    name: 'google',
    provider: EmailConnectorProvider.GOOGLE,
    requestedCapability,
    providerTenantId: '',
    issuer: 'https://accounts.google.com',
    clientId: 'google-client-id',
    authorizationEndpoint: 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenEndpoint: 'https://oauth2.googleapis.com/token',
    callbackUrl: 'https://delta.example.com/api/email/oauth/callback/google',
    scopes: [
      'openid',
      'email',
      'profile',
      'https://www.googleapis.com/auth/gmail.send',
      ...(requestedCapability === 'read_send'
        ? ['https://www.googleapis.com/auth/gmail.readonly']
        : []),
    ],
  };
}

function input(
  overrides: {
    profile?: EmailOAuthProviderProfile;
    signal?: AbortSignal;
  } = {},
) {
  return {
    code: 'authorization-code',
    pkceVerifier: 's256-verifier',
    expectedNonceHash: sha256(nonce),
    profile: overrides.profile ?? profile(),
    signal: overrides.signal ?? new AbortController().signal,
  };
}

function makeIo(
  overrides: {
    tokens?: Partial<GoogleOAuthTokenSet>;
    claims?: Partial<GoogleOidcClaims>;
    mailboxEmail?: string;
  } = {},
): jest.Mocked<GoogleEmailOAuthProviderIo> {
  const tokens: GoogleOAuthTokenSet = {
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    idToken: 'signed-id-token',
    expiresAt: new Date('2027-07-18T12:00:00.000Z'),
    grantedScopes: [
      'openid',
      'https://www.googleapis.com/auth/userinfo.email',
      'https://www.googleapis.com/auth/userinfo.profile',
      'https://www.googleapis.com/auth/gmail.readonly',
      'https://www.googleapis.com/auth/gmail.send',
    ],
    ...overrides.tokens,
  };
  const claims: GoogleOidcClaims = {
    issuer: profile().issuer,
    audience: profile().clientId,
    nonce,
    subject: 'google-subject-1',
    email: 'Alias@Example.com',
    emailVerified: true,
    ...overrides.claims,
  };
  return {
    exchangeCode: jest.fn().mockResolvedValue(tokens),
    verifyIdToken: jest.fn().mockResolvedValue(claims),
    loadGmailProfile: jest.fn().mockResolvedValue({
      emailAddress: overrides.mailboxEmail ?? 'Ops@Example.com',
    }),
    revokeToken: jest.fn().mockResolvedValue(undefined),
  };
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
