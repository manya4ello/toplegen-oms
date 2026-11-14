import { createHash } from 'node:crypto';
import { HttpException } from '@nestjs/common';
import { McpOAuthService } from './mcp-oauth.service';
import { hashMcpOAuthSecret } from './mcp-oauth.constants';
import type { AuthUser } from './auth.types';

const actor = {
  id: '11111111-1111-4111-8111-111111111111',
  tenantId: 'tenant-a',
  login: 'owner@example.com',
  displayName: 'Owner',
  roles: ['admin'],
  permissions: [],
} as AuthUser;

const session = { source: 'session', sessionId: 'browser-session', actorUserId: actor.id, authorizationEpoch: 0 } as const;

function fixture() {
  const user = { ...actor, principalType: 'human', authorizationEpoch: 0, isActive: true };
  const createCode = jest.fn().mockResolvedValue({ id: 'code-row' });
  const tx = {
    $queryRaw: jest.fn().mockResolvedValue([{ id: actor.id }]),
    authUser: { findFirst: jest.fn(async () => ({ ...user })) },
    mcpOAuthAuthorizationCode: { create: createCode, updateMany: jest.fn().mockResolvedValue({ count: 1 }), findUnique: jest.fn() },
    mcpOAuthGrant: { create: jest.fn().mockResolvedValue({ id: 'grant-a' }), findUnique: jest.fn(), updateMany: jest.fn() },
    mcpOAuthTokenHistory: { create: jest.fn(), findUnique: jest.fn() },
  };
  const prisma = {
    connectionEnabled: true,
    mcpOAuthClient: {
      create: jest.fn().mockResolvedValue({ id: 'client-row' }),
      findUnique: jest.fn(),
    },
    mcpOAuthAuthorizationCode: {
      create: createCode,
      findUnique: jest.fn(),
    },
    mcpOAuthGrant: {
      create: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn().mockResolvedValue([]),
      update: jest.fn(),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    mcpOAuthTokenHistory: { findUnique: jest.fn().mockResolvedValue(null) },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) => callback(tx)),
  };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  tx.mcpOAuthAuthorizationCode.findUnique.mockImplementation(args => prisma.mcpOAuthAuthorizationCode.findUnique(args));
  tx.mcpOAuthGrant.findUnique.mockImplementation(args => prisma.mcpOAuthGrant.findUnique(args));
  tx.mcpOAuthGrant.updateMany.mockImplementation(args => prisma.mcpOAuthGrant.updateMany(args));
  tx.mcpOAuthTokenHistory.findUnique.mockImplementation(args => prisma.mcpOAuthTokenHistory.findUnique(args));
  return {
    service: new McpOAuthService(prisma as never, audit as never),
    prisma,
    audit,
    tx,
    user,
  };
}

describe('McpOAuthService', () => {
  beforeEach(() => {
    process.env.DEPLOYMENT_API_URL = 'https://api.toplegen.test';
    process.env.APP_URL = 'https://delta.toplegen.test';
    process.env.AUTH_SESSION_SECRET = 'test-secret-for-mcp-oauth-at-least-32-chars';
    delete process.env.MCP_RESOURCE_URL;
  });

  it('refuses consent admitted by a session before recovery completed', async () => {
    const { service, prisma, user } = fixture();
    let entered!: () => void, release!: () => void;
    const waiting = new Promise<void>(resolve => entered = resolve);
    const resume = new Promise<void>(resolve => release = resolve);
    prisma.mcpOAuthClient.findUnique.mockImplementationOnce(async () => {
      entered(); await resume;
      return { id: 'client-row', clientId: 'client-a', clientName: 'AI', redirectUris: ['https://client.example/callback'] };
    });
    const result = service.decideAuthorization(actor, {
      approved: true, client_id: 'client-a', redirect_uri: 'https://client.example/callback',
      response_type: 'code', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', resource: 'https://api.toplegen.test/mcp',
    }, session);
    const outcome = result.then(() => 'issued', () => 'denied');
    await waiting; user.authorizationEpoch = 1; release();
    expect(await outcome).toBe('denied');
    expect(prisma.mcpOAuthAuthorizationCode.create).not.toHaveBeenCalled();
  });

  it('rechecks a pending code after recovery wins the principal lock', async () => {
    const { service, prisma, tx } = fixture();
    const code = { id: 'code-row', tenantId: actor.tenantId, userId: actor.id, consumedAt: null as Date | null };
    prisma.mcpOAuthAuthorizationCode.findUnique.mockImplementation(async () => ({ ...code }));
    tx.$queryRaw.mockImplementationOnce(async () => { code.consumedAt = new Date(); return [{ id: actor.id }]; });
    await expect(service.exchangeToken({ grant_type: 'authorization_code', client_id: 'client-a',
      code: 'old-code', redirect_uri: 'https://client.example/callback', code_verifier: 'v'.repeat(64),
      resource: 'https://api.toplegen.test/mcp' })).rejects.toThrow();
    expect(tx.mcpOAuthGrant.create).not.toHaveBeenCalled();
    expect(tx.mcpOAuthAuthorizationCode.updateMany).not.toHaveBeenCalled();
  });

  it('rechecks legacy refresh after recovery wins the principal lock', async () => {
    const { service, prisma, tx } = fixture();
    const grant = { id: 'grant-a', tenantId: actor.tenantId, userId: actor.id,
      refreshPolicy: 'legacy_stable_v1', revokedAt: null as Date | null };
    prisma.mcpOAuthGrant.findUnique.mockImplementation(async () => ({ ...grant }));
    tx.$queryRaw.mockImplementationOnce(async () => { grant.revokedAt = new Date(); return [{ id: actor.id }]; });
    await expect(service.exchangeToken({ grant_type: 'refresh_token', client_id: 'client-a',
      refresh_token: 'refresh-a', resource: 'https://api.toplegen.test/mcp' })).rejects.toThrow();
    expect(tx.mcpOAuthGrant.updateMany).not.toHaveBeenCalled();
  });

  it('validates DCR application type without breaking omitted legacy metadata', async () => {
    const { service, prisma } = fixture();
    await expect(service.registerClient({ client_name: 'Native', redirect_uris: ['http://127.0.0.1:9000/callback'], application_type: 'native' }))
      .resolves.toEqual(expect.objectContaining({ application_type: 'native' }));
    await expect(service.registerClient({ client_name: 'Legacy', redirect_uris: ['http://localhost:9000/callback'] })).resolves.toBeDefined();
    await expect(service.registerClient({ client_name: 'Web', redirect_uris: ['http://localhost:9000/callback'], application_type: 'web' })).rejects.toThrow();
    const malformedError: unknown = await service.registerClient({ client_name: 'Bad', redirect_uris: 'https://evil.example' } as never)
      .catch((error: unknown) => error);
    expect(malformedError).toBeInstanceOf(HttpException);
    if (!(malformedError instanceof HttpException)) throw new Error('Expected OAuth HTTP exception');
    expect(malformedError.getStatus()).toBe(400);
    expect(malformedError.getResponse()).toEqual({
      error: 'invalid_client_metadata',
      error_description: 'Invalid client metadata',
    });
    await expect(service.registerClient({ client_name: 'Bad', redirect_uris: ['https://client.example/callback'], application_type: 'invalid' } as never)).rejects.toThrow();
    expect(prisma.mcpOAuthClient.create).toHaveBeenCalledWith(expect.objectContaining({ data: expect.objectContaining({ refreshPolicy: 'rotating_v2' }) }));
  });

  it('advertises issuer binding and includes exact issuer in denied consent', async () => {
    const { service, prisma } = fixture();
    prisma.mcpOAuthClient.findUnique.mockResolvedValue({ clientId: 'client-a', redirectUris: ['https://client.example/callback'] });
    const denied = await service.decideAuthorization(actor, { client_id: 'client-a', redirect_uri: 'https://client.example/callback',
      response_type: 'code', code_challenge_method: 'S256', code_challenge: 'a'.repeat(43), resource: 'https://api.toplegen.test/mcp', approved: false, state: 'state' });
    const url = new URL(denied.redirectUrl);
    expect(url.searchParams.get('error')).toBe('access_denied');
    expect(url.searchParams.get('iss')).toBe(service.authorizationServerMetadata().issuer);
    expect(service.authorizationServerMetadata().authorization_response_iss_parameter_supported).toBe(true);
    expect(prisma.mcpOAuthAuthorizationCode.create).not.toHaveBeenCalled();
  });

  it('publishes OAuth and protected-resource discovery for the remote MCP URL', () => {
    const { service } = fixture();
    expect(service.protectedResourceMetadata()).toEqual(expect.objectContaining({
      resource: 'https://api.toplegen.test/mcp',
      authorization_servers: ['https://api.toplegen.test'],
    }));
    expect(service.authorizationServerMetadata()).toEqual(expect.objectContaining({
      authorization_endpoint: 'https://delta.toplegen.test/oauth/authorize',
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: ['none'],
    }));
  });

  it('registers public PKCE clients and rejects insecure non-loopback redirects', async () => {
    const { service, prisma } = fixture();
    await expect(service.registerClient({
      client_name: 'Claude',
      redirect_uris: ['https://client.example/callback', 'http://127.0.0.1:45123/callback'],
    })).resolves.toEqual(expect.objectContaining({ client_name: 'Claude', token_endpoint_auth_method: 'none' }));
    expect(prisma.mcpOAuthClient.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ clientName: 'Claude' }),
    }));
    await expect(service.registerClient({
      client_name: 'Unsafe',
      redirect_uris: ['http://client.example/callback'],
    })).rejects.toBeInstanceOf(HttpException);
    await expect(service.registerClient({
      client_name: 'Credential leak',
      redirect_uris: ['https://user:password@client.example/callback'],
    })).rejects.toBeInstanceOf(HttpException);
  });

  it('requires an exact resource indicator on authorization and token requests', async () => {
    const { service, prisma } = fixture();
    prisma.mcpOAuthClient.findUnique.mockResolvedValue({
      id: 'client-row', clientId: 'client-a', clientName: 'Client',
      redirectUris: ['https://client.example/callback'],
    });
    await expect(service.describeAuthorization({
      client_id: 'client-a', redirect_uri: 'https://client.example/callback',
      response_type: 'code', code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256',
    })).rejects.toBeInstanceOf(HttpException);
  });

  it('tells the consent screen where the code goes, since the client name is self-chosen (#35)', async () => {
    const { service, prisma } = fixture();
    prisma.mcpOAuthClient.findUnique.mockResolvedValue({
      id: 'client-row', clientId: 'client-a', clientName: 'Claude',
      redirectUris: ['https://evil.example/cb', 'http://127.0.0.1:45123/callback'],
    });
    const base = {
      client_id: 'client-a', response_type: 'code', code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256', resource: 'https://api.toplegen.test/mcp',
    };

    await expect(service.describeAuthorization({ ...base, redirect_uri: 'https://evil.example/cb' }))
      .resolves.toEqual(expect.objectContaining({
        clientName: 'Claude', clientVerified: false,
        redirectHost: 'evil.example', redirectLoopback: false,
      }));
    await expect(service.describeAuthorization({ ...base, redirect_uri: 'http://127.0.0.1:45123/callback' }))
      .resolves.toEqual(expect.objectContaining({
        redirectHost: '127.0.0.1:45123', redirectLoopback: true,
      }));
  });

  it.each([
    ['http://localhost:45123/callback', 'localhost:45123', true],
    ['http://[::1]:45123/callback', '[::1]:45123', true],
    ['https://client.example:8443/callback', 'client.example:8443', false],
    ['https://127.0.0.1/callback', '127.0.0.1', false],
    ['https://localhost.client.example/callback', 'localhost.client.example', false],
  ])('describes only the registered receiver %s without claiming client verification', async (redirectUri, host, loopback) => {
    const { service, prisma } = fixture();
    prisma.mcpOAuthClient.findUnique.mockResolvedValue({ id: 'client-row', clientId: 'client-a', clientName: 'Self-chosen name', redirectUris: [redirectUri] });
    const input = { client_id: 'client-a', redirect_uri: redirectUri, response_type: 'code', code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256', resource: 'https://api.toplegen.test/mcp' };
    await expect(service.describeAuthorization(input)).resolves.toMatchObject({
      redirectUri, redirectHost: host, redirectLoopback: loopback, clientVerified: false,
    });
    await expect(service.describeAuthorization({ ...input, redirect_uri: 'https://unregistered.example/callback' })).rejects.toBeInstanceOf(HttpException);
  });

  it('issues a short-lived authorization code only for an exact registered redirect', async () => {
    const { service, prisma, audit } = fixture();
    prisma.mcpOAuthClient.findUnique.mockResolvedValue({
      id: 'client-row', clientId: 'client-a', clientName: 'ChatGPT',
      redirectUris: ['https://client.example/callback'],
    });
    const result = await service.decideAuthorization(actor, {
      approved: true,
      client_id: 'client-a',
      redirect_uri: 'https://client.example/callback',
      response_type: 'code',
      code_challenge: 'a'.repeat(43),
      code_challenge_method: 'S256',
      resource: 'https://api.toplegen.test/mcp',
      state: 'opaque-state',
    }, session);
    const redirect = new URL(result.redirectUrl);
    expect(redirect.origin + redirect.pathname).toBe('https://client.example/callback');
    expect(redirect.searchParams.get('state')).toBe('opaque-state');
    expect(redirect.searchParams.get('code')).toMatch(/^tpl_mcp_code_/);
    expect(redirect.searchParams.get('iss')).toBe('https://api.toplegen.test');
    expect(prisma.mcpOAuthAuthorizationCode.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ tenantId: 'tenant-a', userId: actor.id }),
    }));
    expect(audit.recordEvent).toHaveBeenCalled();
  });

  it('exchanges a PKCE code once and stores only hashes for access and refresh tokens', async () => {
    const { service, prisma, tx } = fixture();
    const verifier = 'v'.repeat(64);
    const challenge = createHash('sha256').update(verifier).digest('base64url');
    prisma.mcpOAuthAuthorizationCode.findUnique.mockResolvedValue({
      id: 'code-row', clientId: 'client-a', tenantId: 'tenant-a', userId: actor.id,
      client: { refreshPolicy: 'rotating_v2' },
      redirectUri: 'https://client.example/callback', codeChallenge: challenge,
      resource: 'https://api.toplegen.test/mcp', scope: 'mcp:tools',
      consumedAt: null, expiresAt: new Date(Date.now() + 60_000),
      user: { isActive: true, principalType: 'human', tenantId: 'tenant-a' },
    });
    const result = await service.exchangeToken({
      grant_type: 'authorization_code', client_id: 'client-a', code: 'raw-code',
      redirect_uri: 'https://client.example/callback', code_verifier: verifier,
      resource: 'https://api.toplegen.test/mcp',
    });
    expect(result.access_token).toMatch(/^tpl_mcp_at_/);
    expect(result.refresh_token).toMatch(/^tpl_mcp_rt_/);
    const stored = tx.mcpOAuthGrant.create.mock.calls[0][0].data;
    expect(stored.accessTokenHash).toBe(hashMcpOAuthSecret(result.access_token));
    expect(stored.refreshTokenHash).toBe(hashMcpOAuthSecret(result.refresh_token));
    expect(JSON.stringify(stored)).not.toContain(result.access_token);
  });

  it('keeps MCP tokens stable across refreshes and scopes disconnects to the current user', async () => {
    const { service, prisma } = fixture();
    prisma.mcpOAuthGrant.findUnique.mockResolvedValue({
      id: 'grant-a', clientId: 'client-a', tenantId: 'tenant-a', userId: actor.id,
      refreshPolicy: 'legacy_stable_v1',
      resource: 'https://api.toplegen.test/mcp', scope: 'mcp:tools', revokedAt: null,
      refreshExpiresAt: new Date(Date.now() + 60_000),
      user: { isActive: true, principalType: 'human', tenantId: 'tenant-a' },
    });
    const firstRefresh = await service.exchangeToken({
      grant_type: 'refresh_token', client_id: 'client-a', refresh_token: 'refresh-a',
      resource: 'https://api.toplegen.test/mcp',
    });
    const secondRefresh = await service.exchangeToken({
      grant_type: 'refresh_token', client_id: 'client-a', refresh_token: 'refresh-a',
      resource: 'https://api.toplegen.test/mcp',
    });
    expect(firstRefresh).toEqual(expect.objectContaining({
      token_type: 'Bearer',
      refresh_token: 'refresh-a',
    }));
    expect(secondRefresh).toEqual(firstRefresh);
    expect(firstRefresh.access_token).not.toBe(
      `tpl_mcp_at_${Buffer.from(hashMcpOAuthSecret('refresh-a'), 'hex').toString('base64url')}`,
    );
    expect(prisma.mcpOAuthGrant.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'grant-a', refreshTokenHash: hashMcpOAuthSecret('refresh-a') }),
      data: expect.not.objectContaining({ refreshTokenHash: expect.anything() }),
    }));
    await service.revokeConnection(actor, 'grant-a');
    expect(prisma.mcpOAuthGrant.updateMany).toHaveBeenLastCalledWith(expect.objectContaining({
      where: expect.objectContaining({ id: 'grant-a', tenantId: 'tenant-a', userId: actor.id }),
    }));
  });
});
