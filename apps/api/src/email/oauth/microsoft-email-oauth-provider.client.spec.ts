import {
  createHash,
  generateKeyPairSync,
  sign as signBytes,
  type KeyObject,
} from 'node:crypto';
import { EmailConnectorProvider } from '@prisma/client';
import {
  MicrosoftEmailOAuthProviderClient,
  MicrosoftEmailOAuthProviderHttpIo,
  type MicrosoftEmailOAuthProviderIo,
  type MicrosoftMailboxProfile,
  type MicrosoftOAuthTokenSet,
  type MicrosoftOidcClaims,
} from './microsoft-email-oauth-provider.client';
import type { EmailOAuthProviderProfile } from './email-oauth.types';

const tenantId = '11111111-1111-4111-8111-111111111111';
const clientId = '22222222-2222-4222-8222-222222222222';
const nonce = 'nonce-value-with-sufficient-entropy';

describe('MicrosoftEmailOAuthProviderClient', () => {
  it('exchanges with PKCE and normalizes the directly authorized mailbox', async () => {
    const io = makeIo();
    const client = new MicrosoftEmailOAuthProviderClient(io);

    const candidate = await client.exchangeAndVerify(input());

    expect(io.exchangeCode.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        code: 'authorization-code',
        pkceVerifier: 's256-verifier',
        redirectUri: profile().callbackUrl,
        tokenEndpoint: profile().tokenEndpoint,
      }),
    );
    expect(io.loadMailbox.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ mailbox: 'me' }),
    );
    expect(candidate).toEqual({
      issuer: profile().issuer,
      clientId,
      nonce,
      providerSubject: 'microsoft-subject-1',
      providerTenantId: tenantId,
      providerMailboxId: '33333333-3333-4333-8333-333333333333',
      canonicalEmail: 'ops@example.com',
      verifiedAliases: ['alias@example.com', 'ops-user@example.com'],
      grantedScopes: [
        'email',
        'https://graph.microsoft.com/Mail.Read',
        'https://graph.microsoft.com/Mail.Send',
        'https://graph.microsoft.com/User.Read',
        'offline_access',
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
    expect(io.probeSharedMailboxRead.mock.calls).toHaveLength(0);
  });

  it('resolves and probes the exact separately requested shared mailbox', async () => {
    const io = makeIo({
      mailbox: {
        id: '44444444-4444-4444-8444-444444444444',
        mail: 'Sales@Example.com',
        userPrincipalName: 'shared-sales@example.onmicrosoft.com',
        proxyAddresses: ['SMTP:sales@example.com', 'smtp:quotes@example.com'],
      },
      tokens: {
        grantedScopes: sharedScopes('read_send'),
      },
    });
    const client = new MicrosoftEmailOAuthProviderClient(io);

    const candidate = await client.exchangeAndVerify(
      input({
        profile: profile('read_send', true),
        targetMailbox: 'quotes@example.com',
      }),
    );

    expect(io.loadMailbox.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({ mailbox: 'quotes@example.com' }),
    );
    expect(io.probeSharedMailboxRead.mock.calls[0]?.[0]).toEqual(
      expect.objectContaining({
        providerMailboxId: '44444444-4444-4444-8444-444444444444',
      }),
    );
    expect(candidate).toMatchObject({
      providerSubject: 'microsoft-subject-1',
      providerMailboxId: '44444444-4444-4444-8444-444444444444',
      canonicalEmail: 'sales@example.com',
      verifiedAliases: [
        'quotes@example.com',
        'shared-sales@example.onmicrosoft.com',
      ],
      capability: 'read_send',
    });
  });

  it('supports least-privilege shared send-only consent without claiming a read probe', async () => {
    const io = makeIo({
      mailbox: sharedMailbox(),
      tokens: { grantedScopes: sharedScopes('send_only') },
    });
    const client = new MicrosoftEmailOAuthProviderClient(io);

    const candidate = await client.exchangeAndVerify(
      input({
        profile: profile('send_only', true),
        targetMailbox: 'shared@example.com',
      }),
    );

    expect(candidate.capability).toBe('send_only');
    expect(candidate.grantedScopes).toContain(
      'https://graph.microsoft.com/Mail.Send.Shared',
    );
    expect(candidate.grantedScopes).not.toContain(
      'https://graph.microsoft.com/Mail.Read.Shared',
    );
    expect(io.probeSharedMailboxRead.mock.calls).toHaveLength(0);
  });

  it('returns an actionable denial when the exact shared mailbox read probe fails', async () => {
    const io = makeIo({
      mailbox: sharedMailbox(),
      tokens: { grantedScopes: sharedScopes('read_send') },
      sharedReadAllowed: false,
    });
    const client = new MicrosoftEmailOAuthProviderClient(io);

    await expect(
      client.exchangeAndVerify(
        input({
          profile: profile('read_send', true),
          targetMailbox: 'shared@example.com',
        }),
      ),
    ).rejects.toMatchObject({
      code: 'MICROSOFT_SHARED_MAILBOX_ACCESS_DENIED',
      message:
        'Microsoft 365 did not allow access to the requested shared mailbox',
    });
  });

  it('rejects when Graph resolves a different shared mailbox identity', async () => {
    const client = new MicrosoftEmailOAuthProviderClient(
      makeIo({
        mailbox: sharedMailbox(),
        tokens: { grantedScopes: sharedScopes('read_send') },
      }),
    );

    await expect(
      client.exchangeAndVerify(
        input({
          profile: profile('read_send', true),
          targetMailbox: 'other@example.com',
        }),
      ),
    ).rejects.toThrow('Microsoft mailbox authorization could not be verified');
  });

  it.each([
    ['issuer', { issuer: 'https://login.microsoftonline.com/common/v2.0' }],
    ['client', { audience: 'wrong-client' }],
    ['tenant', { tenantId: 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa' }],
    ['nonce', { nonce: 'wrong-nonce' }],
    ['subject', { subject: '' }],
    ['object', { objectId: '' }],
  ] as const)('rejects a wrong or missing %s claim', async (_name, claims) => {
    const io = makeIo({ claims });
    const client = new MicrosoftEmailOAuthProviderClient(io);

    await expect(client.exchangeAndVerify(input())).rejects.toThrow(
      'Microsoft mailbox authorization could not be verified',
    );
    expect(io.loadMailbox.mock.calls).toHaveLength(0);
  });

  it('binds a personal Graph mailbox to the signed object id', async () => {
    const client = new MicrosoftEmailOAuthProviderClient(
      makeIo({ mailbox: { ...personalMailbox(), id: 'different-object-id' } }),
    );

    await expect(client.exchangeAndVerify(input())).rejects.toThrow(
      'Microsoft mailbox authorization could not be verified',
    );
  });

  it('rejects missing capability scopes and a missing replacement refresh token', async () => {
    const withoutRead = new MicrosoftEmailOAuthProviderClient(
      makeIo({
        tokens: {
          grantedScopes: baseScopes().concat(
            'https://graph.microsoft.com/User.Read',
            'https://graph.microsoft.com/Mail.Send',
          ),
        },
      }),
    );
    await expect(withoutRead.exchangeAndVerify(input())).rejects.toThrow(
      'Microsoft mailbox authorization lacks required scopes',
    );

    const withoutIdentityRead = new MicrosoftEmailOAuthProviderClient(
      makeIo({
        tokens: {
          grantedScopes: baseScopes().concat(
            'https://graph.microsoft.com/Mail.Send',
            'https://graph.microsoft.com/Mail.Read',
          ),
        },
      }),
    );
    await expect(
      withoutIdentityRead.exchangeAndVerify(input()),
    ).rejects.toThrow('Microsoft mailbox authorization lacks required scopes');

    const withoutRefresh = new MicrosoftEmailOAuthProviderClient(
      makeIo({ tokens: { refreshToken: undefined } }),
    );
    await expect(withoutRefresh.exchangeAndVerify(input())).rejects.toThrow(
      'Microsoft mailbox authorization could not be verified',
    );
  });

  it('accepts Microsoft token scopes that omit OIDC scopes after verifying their token evidence', async () => {
    const client = new MicrosoftEmailOAuthProviderClient(
      makeIo({
        tokens: {
          grantedScopes: [
            'https://graph.microsoft.com/User.Read',
            'https://graph.microsoft.com/Mail.Send',
            'https://graph.microsoft.com/Mail.Read',
          ],
        },
      }),
    );

    const candidate = await client.exchangeAndVerify(input());
    expect(candidate.grantedScopes).toEqual(
      expect.arrayContaining(baseScopes()),
    );
    expect(candidate.refreshCapable).toBe(true);
  });

  it('sanitizes provider failures and never repeats authorization material', async () => {
    const io = makeIo();
    io.exchangeCode.mockRejectedValueOnce(
      new Error('access-token refresh-token authorization-code'),
    );
    const client = new MicrosoftEmailOAuthProviderClient(io);

    await expect(client.exchangeAndVerify(input())).rejects.toThrow(
      'Microsoft mailbox authorization could not be verified',
    );
    await expect(client.exchangeAndVerify(input())).resolves.toBeDefined();
  });

  it('does not pretend that front-channel logout revokes a delegated refresh token', async () => {
    const client = new MicrosoftEmailOAuthProviderClient(makeIo());
    const candidate = await client.exchangeAndVerify(input());

    await expect(
      client.revokeCandidate(candidate, new AbortController().signal),
    ).rejects.toMatchObject({
      code: 'MICROSOFT_PROVIDER_REVOCATION_REQUIRES_MANUAL_ACTION',
    });
  });
});

describe('MicrosoftEmailOAuthProviderHttpIo', () => {
  const originalSecret = process.env.MICROSOFT_CLIENT_SECRET;

  afterEach(() => {
    jest.restoreAllMocks();
    if (originalSecret === undefined) {
      delete process.env.MICROSOFT_CLIENT_SECRET;
    } else {
      process.env.MICROSOFT_CLIENT_SECRET = originalSecret;
    }
  });

  it('validates a signed tenant-bound v2 ID token when the exact-issuer JWK omits alg', async () => {
    const { privateKey, publicKey } = generateKeyPairSync('rsa', {
      modulusLength: 2048,
    });
    const kid = 'test-signing-key';
    const now = Math.floor(Date.now() / 1000);
    const token = signedToken(privateKey, kid, {
      iss: issuer(),
      aud: clientId,
      tid: tenantId,
      sub: 'microsoft-subject-1',
      oid: '33333333-3333-4333-8333-333333333333',
      nonce,
      ver: '2.0',
      iat: now - 10,
      nbf: now - 10,
      exp: now + 300,
    });
    const jwk = publicKey.export({ format: 'jwk' });
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({
          issuer: issuer(),
          authorization_endpoint: authorizationEndpoint(),
          token_endpoint: tokenEndpoint(),
          end_session_endpoint: logoutEndpoint(),
          jwks_uri: jwksEndpoint(),
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          keys: [
            {
              ...jwk,
              kid,
              use: 'sig',
              issuer: issuer(),
            },
          ],
        }),
      );
    const io = new MicrosoftEmailOAuthProviderHttpIo();

    await expect(
      io.verifyIdToken({
        idToken: token,
        clientId,
        tenantId,
        issuer: issuer(),
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({
      issuer: issuer(),
      audience: clientId,
      tenantId,
      subject: 'microsoft-subject-1',
    });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      discoveryEndpoint(),
      jwksEndpoint(),
    ]);
  });

  it('uses only the pinned tenant token endpoint and sends the PKCE verifier', async () => {
    process.env.MICROSOFT_CLIENT_SECRET = 'deployment-secret';
    const fetchMock = jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        id_token: 'signed-id-token',
        expires_in: 3600,
        scope: profile().scopes.join(' '),
      }),
    );
    const io = new MicrosoftEmailOAuthProviderHttpIo();

    await io.exchangeCode({
      code: 'authorization-code',
      pkceVerifier: 's256-verifier',
      clientId,
      tenantId,
      redirectUri:
        'https://delta.example.com/api/email/oauth/callback/microsoft',
      tokenEndpoint: tokenEndpoint(),
      signal: new AbortController().signal,
    });

    const [url, request] = fetchMock.mock.calls[0]!;
    expect(url).toBe(tokenEndpoint());
    expect(request).toEqual(expect.objectContaining({ method: 'POST' }));
    expect(request?.body).toBeInstanceOf(URLSearchParams);
    const body = request?.body;
    if (!(body instanceof URLSearchParams)) throw new Error('invalid body');
    expect(body.get('code_verifier')).toBe('s256-verifier');
    expect(body.get('client_secret')).toBe('deployment-secret');
  });

  it('accepts an omitted token-response scope as the scopes from the authorization request', async () => {
    process.env.MICROSOFT_CLIENT_SECRET = 'deployment-secret';
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        access_token: 'access-token',
        refresh_token: 'refresh-token',
        id_token: 'signed-id-token',
        expires_in: 3600,
      }),
    );
    const io = new MicrosoftEmailOAuthProviderHttpIo();

    await expect(
      io.exchangeCode({
        code: 'authorization-code',
        pkceVerifier: 's256-verifier',
        clientId,
        tenantId,
        redirectUri:
          'https://delta.example.com/api/email/oauth/callback/microsoft',
        tokenEndpoint: tokenEndpoint(),
        signal: new AbortController().signal,
      }),
    ).resolves.toMatchObject({ grantedScopes: [] });
  });

  it('rejects an untrusted discovery endpoint profile generically', async () => {
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const now = Math.floor(Date.now() / 1000);
    const token = signedToken(privateKey, 'kid', {
      iss: issuer(),
      aud: clientId,
      tid: tenantId,
      sub: 'subject',
      oid: 'object',
      nonce,
      ver: '2.0',
      iat: now,
      nbf: now,
      exp: now + 300,
    });
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      jsonResponse({
        issuer: issuer(),
        authorization_endpoint: 'https://attacker.invalid/authorize',
        token_endpoint: tokenEndpoint(),
        end_session_endpoint: logoutEndpoint(),
        jwks_uri: jwksEndpoint(),
      }),
    );
    const io = new MicrosoftEmailOAuthProviderHttpIo();

    await expect(
      io.verifyIdToken({
        idToken: token,
        clientId,
        tenantId,
        issuer: issuer(),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('Microsoft mailbox authorization could not be verified');
  });

  it('rejects a token whose signature does not match the selected tenant key', async () => {
    const signer = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const trusted = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const kid = 'tenant-key';
    const now = Math.floor(Date.now() / 1000);
    const token = signedToken(signer.privateKey, kid, {
      iss: issuer(),
      aud: clientId,
      tid: tenantId,
      sub: 'subject',
      oid: '33333333-3333-4333-8333-333333333333',
      nonce,
      ver: '2.0',
      iat: now,
      nbf: now,
      exp: now + 300,
    });
    jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        jsonResponse({
          issuer: issuer(),
          authorization_endpoint: authorizationEndpoint(),
          token_endpoint: tokenEndpoint(),
          end_session_endpoint: logoutEndpoint(),
          jwks_uri: jwksEndpoint(),
        }),
      )
      .mockResolvedValueOnce(
        jsonResponse({
          keys: [
            {
              ...trusted.publicKey.export({ format: 'jwk' }),
              kid,
              use: 'sig',
              alg: 'RS256',
              issuer: issuer(),
            },
          ],
        }),
      );
    const io = new MicrosoftEmailOAuthProviderHttpIo();

    await expect(
      io.verifyIdToken({
        idToken: token,
        clientId,
        tenantId,
        issuer: issuer(),
        signal: new AbortController().signal,
      }),
    ).rejects.toThrow('Microsoft mailbox authorization could not be verified');
  });
});

function profile(
  capability: 'send_only' | 'read_send' = 'read_send',
  shared = false,
): EmailOAuthProviderProfile {
  return {
    name: 'microsoft',
    provider: EmailConnectorProvider.MICROSOFT,
    requestedCapability: capability,
    providerTenantId: tenantId,
    issuer: issuer(),
    clientId,
    authorizationEndpoint: authorizationEndpoint(),
    tokenEndpoint: tokenEndpoint(),
    callbackUrl: 'https://delta.example.com/api/email/oauth/callback/microsoft',
    scopes: shared ? sharedScopes(capability) : personalScopes(capability),
  };
}

function input(
  overrides: {
    profile?: EmailOAuthProviderProfile;
    targetMailbox?: string | null;
    signal?: AbortSignal;
  } = {},
) {
  return {
    code: 'authorization-code',
    pkceVerifier: 's256-verifier',
    expectedNonceHash: sha256(nonce),
    profile: overrides.profile ?? profile(),
    targetMailbox: overrides.targetMailbox ?? null,
    signal: overrides.signal ?? new AbortController().signal,
  };
}

function makeIo(
  overrides: {
    tokens?: Partial<MicrosoftOAuthTokenSet>;
    claims?: Partial<MicrosoftOidcClaims>;
    mailbox?: MicrosoftMailboxProfile;
    sharedReadAllowed?: boolean;
  } = {},
): jest.Mocked<MicrosoftEmailOAuthProviderIo> {
  const tokens: MicrosoftOAuthTokenSet = {
    accessToken: 'access-token',
    refreshToken: 'refresh-token',
    idToken: 'signed-id-token',
    expiresAt: new Date('2027-07-18T12:00:00.000Z'),
    grantedScopes: personalScopes('read_send'),
    ...overrides.tokens,
  };
  const claims: MicrosoftOidcClaims = {
    issuer: issuer(),
    audience: clientId,
    tenantId,
    subject: 'microsoft-subject-1',
    objectId: '33333333-3333-4333-8333-333333333333',
    nonce,
    email: 'Alias@Example.com',
    preferredUsername: 'Ops-User@Example.com',
    ...overrides.claims,
  };
  return {
    exchangeCode: jest.fn().mockResolvedValue(tokens),
    verifyIdToken: jest.fn().mockResolvedValue(claims),
    loadMailbox: jest
      .fn()
      .mockResolvedValue(overrides.mailbox ?? personalMailbox()),
    probeSharedMailboxRead: jest
      .fn()
      .mockResolvedValue(overrides.sharedReadAllowed ?? true),
  };
}

function personalMailbox(): MicrosoftMailboxProfile {
  return {
    id: '33333333-3333-4333-8333-333333333333',
    mail: 'Ops@Example.com',
    userPrincipalName: 'Ops-User@Example.com',
    proxyAddresses: ['SMTP:ops@example.com', 'smtp:alias@example.com'],
  };
}

function sharedMailbox(): MicrosoftMailboxProfile {
  return {
    id: '44444444-4444-4444-8444-444444444444',
    mail: 'Shared@Example.com',
    userPrincipalName: 'shared@example.com',
    proxyAddresses: ['SMTP:shared@example.com'],
  };
}

function baseScopes(): string[] {
  return ['openid', 'email', 'profile', 'offline_access'];
}

function personalScopes(capability: 'send_only' | 'read_send'): string[] {
  return baseScopes().concat(
    'https://graph.microsoft.com/User.Read',
    'https://graph.microsoft.com/Mail.Send',
    capability === 'read_send'
      ? 'https://graph.microsoft.com/Mail.Read'
      : 'https://graph.microsoft.com/Mail.ReadBasic',
  );
}

function sharedScopes(capability: 'send_only' | 'read_send'): string[] {
  return baseScopes().concat(
    'https://graph.microsoft.com/User.ReadBasic.All',
    'https://graph.microsoft.com/Mail.Send.Shared',
    capability === 'read_send'
      ? 'https://graph.microsoft.com/Mail.Read.Shared'
      : 'https://graph.microsoft.com/Mail.ReadBasic.Shared',
  );
}

function issuer(): string {
  return `https://login.microsoftonline.com/${tenantId}/v2.0`;
}

function authorizationEndpoint(): string {
  return `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/authorize`;
}

function tokenEndpoint(): string {
  return `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/token`;
}

function logoutEndpoint(): string {
  return `https://login.microsoftonline.com/${tenantId}/oauth2/v2.0/logout`;
}

function discoveryEndpoint(): string {
  return `https://login.microsoftonline.com/${tenantId}/v2.0/.well-known/openid-configuration`;
}

function jwksEndpoint(): string {
  return `https://login.microsoftonline.com/${tenantId}/discovery/v2.0/keys`;
}

function signedToken(
  privateKey: KeyObject,
  kid: string,
  payload: Record<string, unknown>,
): string {
  const header = encodeJson({ alg: 'RS256', typ: 'JWT', kid });
  const claims = encodeJson(payload);
  const signed = `${header}.${claims}`;
  const signature = signBytes('RSA-SHA256', Buffer.from(signed), privateKey);
  return `${signed}.${signature.toString('base64url')}`;
}

function encodeJson(value: unknown): string {
  return Buffer.from(JSON.stringify(value)).toString('base64url');
}

function jsonResponse(value: unknown): Response {
  return new Response(JSON.stringify(value), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

function sha256(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}
