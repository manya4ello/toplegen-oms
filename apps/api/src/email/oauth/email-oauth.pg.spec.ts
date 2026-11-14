import {
  EmailConnectorOwnership,
  EmailConnectorProvider,
  EmailOAuthAuthorizationStatus,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { UnauthorizedException } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { AuthService } from '../../auth/auth.service';
import type {
  AuthUser,
  PermissionCode,
  SessionBoundAuthUser,
} from '../../auth/auth.types';
import type { PrismaService } from '../../database/prisma.service';
import type { EmailConnectionService } from '../email-connection.service';
import { EmailOAuthConfigService } from './email-oauth-config.service';
import { EmailOAuthService } from './email-oauth.service';
import type {
  EmailOAuthProviderClient,
  EmailOAuthVerifiedCandidate,
} from './email-oauth.types';

const postgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.EMAIL_OAUTH_PG_TESTS === 'true' && postgresUrl
    ? describe
    : describe.skip;

describePostgres('U20 email OAuth PostgreSQL security contract', () => {
  let prisma: PrismaClient;
  const keyring = {
    currentKeyId: 'u20-key',
    keys: { 'u20-key': Buffer.alloc(32, 23).toString('base64') },
  };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.APP_URL = 'https://northwind.toplegen.com';
    process.env.EMAIL_GOOGLE_ENABLED = 'true';
    process.env.EMAIL_RESTORE_GENERATION = '1';
    process.env.GOOGLE_CLIENT_ID = 'google-client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'google-client-secret';
    prisma = new PrismaClient({
      datasources: { db: { url: postgresUrl! } },
    });
    await prisma.$connect();
    Object.defineProperty(prisma, 'connectionEnabled', {
      value: true,
      configurable: true,
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
    delete process.env.EMAIL_GOOGLE_ENABLED;
    delete process.env.EMAIL_RESTORE_GENERATION;
  });

  it('survives a service restart, proves S256/nonce and consumes exactly once without plaintext', async () => {
    const fixture = await createFixture();
    const provider = providerClient();
    const firstService = makeService(provider.client);
    const initiated = await firstService.initiate(
      personalIntent(),
      fixture.actor,
    );
    const authorizationUrl = new URL(initiated.authorizationUrl);
    provider.setNonce(authorizationUrl.searchParams.get('nonce')!);
    const state = authorizationUrl.searchParams.get('state')!;
    const pending = await prisma.emailOAuthAuthorization.findUniqueOrThrow({
      where: { stateHash: sha256Hex(state) },
    });

    expect(pending.status).toBe(EmailOAuthAuthorizationStatus.PENDING);
    expect(pending.stateHash).not.toContain(state);
    expect(pending.correlationHash).not.toContain(initiated.correlation);
    expect(pending.pkceEnvelope).not.toContain('pkce');

    // A new service instance proves state survives an API restart.
    const restartedService = makeService(provider.client);
    const result = await restartedService.complete(
      'google',
      { state, correlation: initiated.correlation, code: 'provider-code' },
      fixture.actor,
    );

    expect(result).toMatchObject({ status: 'connected', provider: 'google' });
    expect(provider.exchange).toHaveBeenCalledTimes(1);
    const verifier = provider.exchange.mock.calls[0]![0].pkceVerifier;
    expect(sha256Base64Url(verifier)).toBe(
      authorizationUrl.searchParams.get('code_challenge'),
    );
    const connector = await prisma.emailConnector.findUniqueOrThrow({
      where: { id: result.connectorId },
      include: { credentials: true },
    });
    expect(connector).toMatchObject({
      provider: EmailConnectorProvider.GOOGLE,
      providerSubject: 'google-subject',
      providerMailboxId: 'google-mailbox',
      ownership: EmailConnectorOwnership.PERSONAL,
      personalOwnerUserId: fixture.actor.id,
      lifecycle: 'ACTIVE',
      credentialGeneration: 1,
      oauthCapability: 'READ_SEND',
    });
    expect(connector.credentials).toHaveLength(2);
    for (const credential of connector.credentials) {
      expect(credential.envelope).not.toContain('access-secret');
      expect(credential.envelope).not.toContain('refresh-secret');
    }
    const completed = await prisma.emailOAuthAuthorization.findUniqueOrThrow({
      where: { id: pending.id },
    });
    expect(completed).toMatchObject({
      status: EmailOAuthAuthorizationStatus.COMPLETED,
      correlationHash: null,
      pkceEnvelope: null,
      pkceKeyId: null,
      nonceHash: null,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    await expect(
      restartedService.complete(
        'google',
        { state, correlation: initiated.correlation, code: 'replay-code' },
        fixture.actor,
      ),
    ).rejects.toThrow('already finished');
    expect(provider.exchange).toHaveBeenCalledTimes(1);
  });

  it('rejects wrong session, correlation and provider before provider exchange', async () => {
    const fixture = await createFixture();
    const wrongActor = await createPersistedActor(fixture.actor.tenantId);
    const wrongTenantActor = await createPersistedActor(randomUUID());
    const provider = providerClient();
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);
    const state = url.searchParams.get('state')!;

    await expect(
      service.complete(
        'google',
        { state, correlation: initiated.correlation, code: 'code' },
        { ...fixture.actor, sessionId: randomUUID() },
      ),
    ).rejects.toThrow('could not be verified');
    await expect(
      service.complete(
        'google',
        { state, correlation: initiated.correlation, code: 'code' },
        wrongActor.actor,
      ),
    ).rejects.toThrow('could not be verified');
    await expect(
      service.complete(
        'google',
        { state, correlation: initiated.correlation, code: 'code' },
        wrongTenantActor.actor,
      ),
    ).rejects.toThrow('could not be verified');
    await expect(
      service.complete(
        'google',
        { state, correlation: 'wrong-correlation', code: 'code' },
        fixture.actor,
      ),
    ).rejects.toThrow('could not be verified');
    await expect(
      service.complete(
        'microsoft',
        { state, correlation: initiated.correlation, code: 'code' },
        fixture.actor,
      ),
    ).rejects.toThrow('could not be verified');
    expect(provider.exchange).not.toHaveBeenCalled();
  });

  it('expires pending state and erases authorization secrets without exchange', async () => {
    const fixture = await createFixture();
    const provider = providerClient();
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const state = new URL(initiated.authorizationUrl).searchParams.get(
      'state',
    )!;
    await prisma.emailOAuthAuthorization.update({
      where: { stateHash: sha256Hex(state) },
      data: { expiresAt: new Date(Date.now() - 1_000) },
    });

    await expect(
      service.complete(
        'google',
        { state, correlation: initiated.correlation, code: 'code' },
        fixture.actor,
      ),
    ).rejects.toThrow('expired');

    const expired = await prisma.emailOAuthAuthorization.findUniqueOrThrow({
      where: { stateHash: sha256Hex(state) },
    });
    expect(expired).toMatchObject({
      status: EmailOAuthAuthorizationStatus.EXPIRED,
      correlationHash: null,
      pkceEnvelope: null,
      nonceHash: null,
    });
    expect(provider.exchange).not.toHaveBeenCalled();
  });

  it('allows only one live exchange lease for concurrent callbacks', async () => {
    const fixture = await createFixture();
    const gate = deferred<EmailOAuthVerifiedCandidate>();
    const provider = providerClient(gate.promise);
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);
    const input = {
      state: url.searchParams.get('state')!,
      correlation: initiated.correlation,
      code: 'provider-code',
    };

    const winner = service.complete('google', input, fixture.actor);
    await waitFor(() => provider.exchange.mock.calls.length === 1);
    await expect(
      service.complete('google', input, fixture.actor),
    ).rejects.toThrow('already being completed');
    gate.resolve(provider.candidate());
    await expect(winner).resolves.toMatchObject({ status: 'connected' });
    expect(provider.exchange).toHaveBeenCalledTimes(1);
  });

  it('re-checks permission at activation, writes no connector and revokes the losing candidate', async () => {
    const fixture = await createFixture();
    const provider = providerClient();
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);
    await prisma.authRole.update({
      where: { code: fixture.roleCode },
      data: { permissionsJson: [] },
    });

    const result = await service.complete(
      'google',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'provider-code',
      },
      fixture.actor,
    );

    expect(result.status).toBe('failed');
    expect(provider.revoke).toHaveBeenCalledTimes(1);
    await expect(
      prisma.emailConnector.findFirstOrThrow({
        where: { tenantId: fixture.actor.tenantId },
      }),
    ).rejects.toBeDefined();
  });

  it('rejects a database authorization epoch mismatch after exchange and revokes the candidate', async () => {
    const fixture = await createFixture();
    const gate = deferred<EmailOAuthVerifiedCandidate>();
    const provider = providerClient(gate.promise);
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);
    const completion = service.complete(
      'google',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'provider-code',
      },
      fixture.actor,
    );
    await waitFor(() => provider.exchange.mock.calls.length === 1);
    await prisma.authUser.update({
      where: { id: fixture.actor.id },
      data: { authorizationEpoch: { increment: 1 } },
    });
    gate.resolve(provider.candidate());

    await expect(completion).resolves.toMatchObject({ status: 'failed' });
    expect(provider.exchange).toHaveBeenCalledTimes(1);
    expect(provider.revoke).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailConnector.count({
        where: { tenantId: fixture.actor.tenantId },
      }),
    ).toBe(0);
  });

  it('rejects activation when the authorization expires at the final CAS boundary', async () => {
    const fixture = await createFixture();
    const gate = deferred<EmailOAuthVerifiedCandidate>();
    const provider = providerClient(gate.promise);
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);
    const state = url.searchParams.get('state')!;
    const completion = service.complete(
      'google',
      { state, correlation: initiated.correlation, code: 'provider-code' },
      fixture.actor,
    );
    await waitFor(() => provider.exchange.mock.calls.length === 1);
    await prisma.$executeRaw`
      UPDATE "email_oauth_authorizations"
      SET "expiresAt" = ${new Date(Date.now() - 1_000)}
      WHERE "stateHash" = ${sha256Hex(state)}
    `;
    gate.resolve(provider.candidate());

    await expect(completion).resolves.toMatchObject({ status: 'failed' });
    expect(provider.revoke).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailConnector.count({
        where: { tenantId: fixture.actor.tenantId },
      }),
    ).toBe(0);
  });

  it('serializes activation behind a durable actor row lock so revocation wins without a connector', async () => {
    const fixture = await createFixture();
    const candidateGate = deferred<EmailOAuthVerifiedCandidate>();
    const provider = providerClient(candidateGate.promise);
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);
    const completion = service.complete(
      'google',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'provider-code',
      },
      fixture.actor,
    );
    await waitFor(() => provider.exchange.mock.calls.length === 1);

    const revocationLocked = deferred<void>();
    const releaseRevocation = deferred<void>();
    const revocation = prisma.$transaction(async (transaction) => {
      const locked = await transaction.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`
          SELECT "id"
          FROM "auth_users"
          WHERE "id" = ${fixture.actor.id}::uuid
            AND "tenantId" = ${fixture.actor.tenantId}
          FOR UPDATE
        `,
      );
      expect(locked).toHaveLength(1);
      await transaction.authUser.update({
        where: { id: fixture.actor.id },
        data: {
          isActive: false,
          authorizationEpoch: { increment: 1 },
        },
      });
      revocationLocked.resolve();
      await releaseRevocation.promise;
    });
    await revocationLocked.promise;
    candidateGate.resolve(provider.candidate());

    await Promise.race([
      waitForAsync(
        async () =>
          (await prisma.emailConnector.count({
            where: { tenantId: fixture.actor.tenantId },
          })) > 0,
        150,
      ),
      delay(150),
    ]);
    releaseRevocation.resolve();
    await revocation;

    await expect(completion).resolves.toMatchObject({ status: 'failed' });
    expect(provider.revoke).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailConnector.count({
        where: { tenantId: fixture.actor.tenantId },
      }),
    ).toBe(0);
  });

  it('terminalizes consent denial without exchanging or creating a connector', async () => {
    const fixture = await createFixture();
    const provider = providerClient();
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const state = new URL(initiated.authorizationUrl).searchParams.get(
      'state',
    )!;

    const result = await service.complete(
      'google',
      {
        state,
        correlation: initiated.correlation,
        error: 'access_denied',
      },
      fixture.actor,
    );

    expect(result.status).toBe('denied');
    expect(provider.exchange).not.toHaveBeenCalled();
    expect(
      await prisma.emailOAuthAuthorization.findUniqueOrThrow({
        where: { stateHash: sha256Hex(state) },
      }),
    ).toMatchObject({
      status: EmailOAuthAuthorizationStatus.DENIED,
      pkceEnvelope: null,
      correlationHash: null,
    });
  });

  it.each([
    [
      'wrong OIDC nonce',
      (candidate: EmailOAuthVerifiedCandidate) => ({
        ...candidate,
        nonce: 'wrong-nonce',
      }),
    ],
    [
      'missing refresh capability',
      (candidate: EmailOAuthVerifiedCandidate) => ({
        ...candidate,
        refreshCapable: false,
        credentials: candidate.credentials.filter(
          (credential) => credential.purpose !== 'refresh_token',
        ),
      }),
    ],
    [
      'missing requested Gmail scope',
      (candidate: EmailOAuthVerifiedCandidate) => ({
        ...candidate,
        grantedScopes: candidate.grantedScopes?.filter(
          (scope) => scope !== 'https://www.googleapis.com/auth/gmail.readonly',
        ),
      }),
    ],
    [
      'a capability different from the initiated transaction',
      (candidate: EmailOAuthVerifiedCandidate) => ({
        ...candidate,
        capability: 'send_only' as const,
      }),
    ],
  ])('rejects %s with no partial connector', async (_label, transform) => {
    const fixture = await createFixture();
    const provider = providerClient();
    provider.setTransform(transform);
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);

    const result = await service.complete(
      'google',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'provider-code',
      },
      fixture.actor,
    );

    expect(result.status).toBe('failed');
    expect(provider.revoke).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailConnector.count({
        where: { tenantId: fixture.actor.tenantId },
      }),
    ).toBe(0);
  });

  it('retains the existing Google refresh token only for a same-identity reconnect', async () => {
    const fixture = await createFixture();
    const provider = providerClient();
    const service = makeService(provider.client);
    const initial = await service.initiate(personalIntent(), fixture.actor);
    const initialUrl = new URL(initial.authorizationUrl);
    provider.setNonce(initialUrl.searchParams.get('nonce')!);
    const connected = await service.complete(
      'google',
      {
        state: initialUrl.searchParams.get('state')!,
        correlation: initial.correlation,
        code: 'initial-code',
      },
      fixture.actor,
    );
    expect(connected.status).toBe('connected');
    const connectorId = connected.connectorId!;
    const originalRefresh =
      await prisma.emailConnectorCredential.findFirstOrThrow({
        where: { connectorId, purpose: 'refresh_token', retiredAt: null },
      });

    provider.setTransform((candidate) => ({
      ...candidate,
      refreshTokenDisposition: 'retain_existing',
      credentials: candidate.credentials.filter(
        (credential) => credential.purpose !== 'refresh_token',
      ),
    }));
    const reconnect = await service.initiate(
      { ...personalIntent(), targetConnectorId: connectorId },
      fixture.actor,
    );
    const reconnectUrl = new URL(reconnect.authorizationUrl);
    provider.setNonce(reconnectUrl.searchParams.get('nonce')!);
    const reconnected = await service.complete(
      'google',
      {
        state: reconnectUrl.searchParams.get('state')!,
        correlation: reconnect.correlation,
        code: 'reconnect-code',
      },
      fixture.actor,
    );

    expect(reconnected).toMatchObject({
      status: 'connected',
      connectorId,
    });
    const retained = await prisma.emailConnectorCredential.findFirstOrThrow({
      where: { connectorId, purpose: 'refresh_token', retiredAt: null },
    });
    expect(retained).toMatchObject({
      id: originalRefresh.id,
      envelope: originalRefresh.envelope,
      generation: 2,
    });
    expect(
      await prisma.emailConnector.findUniqueOrThrow({
        where: { id: connectorId },
      }),
    ).toMatchObject({ credentialGeneration: 2, oauthCapability: 'READ_SEND' });
  });

  it('rejects Google refresh-token omission on an initial connection', async () => {
    const fixture = await createFixture();
    const provider = providerClient();
    provider.setTransform((candidate) => ({
      ...candidate,
      refreshTokenDisposition: 'retain_existing',
      credentials: candidate.credentials.filter(
        (credential) => credential.purpose !== 'refresh_token',
      ),
    }));
    const service = makeService(provider.client);
    const initiated = await service.initiate(personalIntent(), fixture.actor);
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);

    const result = await service.complete(
      'google',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'provider-code',
      },
      fixture.actor,
    );

    expect(result.status).toBe('failed');
    expect(provider.revoke).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailConnector.count({
        where: { tenantId: fixture.actor.tenantId },
      }),
    ).toBe(0);
  });

  it('activates a directly authorized organization mailbox with send-only scope', async () => {
    const fixture = await createPersistedActor(randomUUID(), [
      'email.connections.organization.manage',
    ]);
    const provider = providerClient();
    provider.setTransform((candidate) => ({
      ...candidate,
      capability: 'send_only',
      grantedScopes: candidate.grantedScopes?.filter(
        (scope) => scope !== 'https://www.googleapis.com/auth/gmail.readonly',
      ),
    }));
    const service = makeService(provider.client);
    const initiated = await service.initiate(
      {
        provider: 'google',
        ownership: 'organization',
        returnContext: 'organization-settings',
        capability: 'send_only',
      },
      fixture.actor,
    );
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);

    const result = await service.complete(
      'google',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'organization-code',
      },
      fixture.actor,
    );

    expect(result.status).toBe('connected');
    expect(
      await prisma.emailConnector.findUniqueOrThrow({
        where: { id: result.connectorId },
      }),
    ).toMatchObject({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      oauthCapability: 'SEND_ONLY',
      providerSubject: 'google-subject',
      providerMailboxId: 'google-mailbox',
    });
  });

  it('cannot replace a connector after its generation changes mid-flow', async () => {
    const fixture = await createFixture();
    const target = await prisma.emailConnector.create({
      data: {
        tenantId: fixture.actor.tenantId,
        provider: EmailConnectorProvider.GOOGLE,
        providerTenantId: 'workspace-a',
        providerSubject: 'google-subject',
        providerMailboxId: 'google-mailbox',
        canonicalEmail: 'old@example.com',
        ownership: EmailConnectorOwnership.PERSONAL,
        personalOwnerUserId: fixture.actor.id,
        lifecycle: 'REAUTH_REQUIRED',
        credentialGeneration: 4,
        lifecycleGeneration: 3,
      },
    });
    const provider = providerClient();
    const service = makeService(provider.client);
    const initiated = await service.initiate(
      { ...personalIntent(), targetConnectorId: target.id },
      fixture.actor,
    );
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);
    await prisma.emailConnector.update({
      where: { id: target.id },
      data: { credentialGeneration: { increment: 1 } },
    });

    const result = await service.complete(
      'google',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'provider-code',
      },
      fixture.actor,
    );

    expect(result.status).toBe('failed');
    expect(provider.revoke).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailConnector.findUniqueOrThrow({
        where: { id: target.id },
      }),
    ).toMatchObject({
      lifecycle: 'REAUTH_REQUIRED',
      credentialGeneration: 5,
      canonicalEmail: 'old@example.com',
    });
    expect(
      await prisma.emailConnectorCredential.count({
        where: { connectorId: target.id },
      }),
    ).toBe(0);
  });

  async function createFixture() {
    return createPersistedActor(randomUUID());
  }

  async function createPersistedActor(
    tenantId: string,
    permissions: PermissionCode[] = ['email.connections.personal.manage'],
  ) {
    const userId = randomUUID();
    const roleCode = `oauth-${randomUUID()}`;
    await prisma.authRole.create({
      data: {
        code: roleCode,
        tenantId,
        displayName: 'OAuth manager',
        description: 'U20 PostgreSQL fixture',
        permissionsJson: permissions,
      },
    });
    await prisma.authUser.create({
      data: {
        id: userId,
        tenantId,
        login: `oauth-${userId}`,
        displayName: 'OAuth user',
        rolesJson: [roleCode],
        permissionsJson: permissions,
      },
    });
    const actor: SessionBoundAuthUser = {
      id: userId,
      tenantId,
      login: `oauth-${userId}`,
      displayName: 'OAuth user',
      roles: [roleCode],
      permissions,
      sessionId: randomUUID(),
      authorizationEpoch: 0,
    };
    return { actor, roleCode };
  }

  function makeService(client: EmailOAuthProviderClient) {
    const auth = {
      revalidateSessionActor: jest.fn(async (actor: SessionBoundAuthUser) => {
        if (!actor.sessionId) throw new UnauthorizedException();
        const user = await prisma.authUser.findFirst({
          where: {
            id: actor.id,
            tenantId: actor.tenantId,
            isActive: true,
            principalType: 'human',
            authorizationEpoch: actor.authorizationEpoch,
          },
        });
        if (!user) throw new UnauthorizedException();
        return actor;
      }),
    };
    return new EmailOAuthService(
      prisma as unknown as PrismaService,
      auth as unknown as AuthService,
      {
        requireCapability: jest.fn(
          async (actor: AuthUser, connectorId: string) =>
            prisma.emailConnector.findFirstOrThrow({
              where: { tenantId: actor.tenantId, id: connectorId },
              include: { grants: true },
            }),
        ),
      } as unknown as EmailConnectionService,
      new EmailOAuthConfigService(),
      { getKeyring: () => keyring },
      [client],
    );
  }
});

function personalIntent() {
  return {
    provider: 'google' as const,
    ownership: 'personal' as const,
    returnContext: 'personal-settings' as const,
  };
}

function providerClient(
  exchangePromise?: Promise<EmailOAuthVerifiedCandidate>,
) {
  let nonce = '';
  let transform = (value: EmailOAuthVerifiedCandidate) => value;
  const candidate = (): EmailOAuthVerifiedCandidate => ({
    issuer: 'https://accounts.google.com',
    clientId: 'google-client-id',
    nonce,
    providerSubject: 'google-subject',
    providerTenantId: 'workspace-a',
    providerMailboxId: 'google-mailbox',
    canonicalEmail: 'user@example.com',
    verifiedAliases: ['alias@example.com'],
    grantedScopes: [
      'openid',
      'email',
      'profile',
      'https://www.googleapis.com/auth/gmail.send',
      'https://www.googleapis.com/auth/gmail.readonly',
    ],
    capability: 'read_send',
    refreshTokenDisposition: 'replace',
    refreshCapable: true,
    credentials: [
      {
        credentialType: 'oauth_token',
        purpose: 'access_token',
        value: { token: 'access-secret' },
        expiresAt: new Date(Date.now() + 3_600_000),
      },
      {
        credentialType: 'oauth_token',
        purpose: 'refresh_token',
        value: { token: 'refresh-secret' },
      },
    ],
  });
  const exchange = jest.fn(async () =>
    exchangePromise ? exchangePromise : transform(candidate()),
  );
  const revoke = jest.fn(() => Promise.resolve());
  return {
    setNonce: (value: string) => {
      nonce = value;
    },
    setTransform: (
      value: (
        candidate: EmailOAuthVerifiedCandidate,
      ) => EmailOAuthVerifiedCandidate,
    ) => {
      transform = value;
    },
    candidate,
    exchange,
    revoke,
    client: {
      provider: 'google' as const,
      exchangeAndVerify: exchange,
      revokeCandidate: revoke,
    },
  };
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

async function waitFor(predicate: () => boolean): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    if (predicate()) return;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  throw new Error('condition not reached');
}

async function waitForAsync(
  predicate: () => Promise<boolean>,
  timeoutMs: number,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await predicate()) return;
    await delay(5);
  }
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function sha256Hex(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function sha256Base64Url(value: string): string {
  return createHash('sha256').update(value, 'ascii').digest('base64url');
}
