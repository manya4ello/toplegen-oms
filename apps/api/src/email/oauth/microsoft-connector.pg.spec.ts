import {
  EmailConnectorOwnership,
  EmailConnectorProvider,
  PrismaClient,
} from '@prisma/client';
import { UnauthorizedException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
const tenantDirectory = '11111111-1111-4111-8111-111111111111';

describePostgres('U22 Microsoft connector PostgreSQL contract', () => {
  let prisma: PrismaClient;
  const keyring = {
    currentKeyId: 'u22-key',
    keys: { 'u22-key': Buffer.alloc(32, 29).toString('base64') },
  };

  beforeAll(async () => {
    process.env.NODE_ENV = 'test';
    process.env.APP_URL = 'https://northwind.toplegen.com';
    process.env.EMAIL_MICROSOFT_ENABLED = 'true';
    process.env.EMAIL_RESTORE_GENERATION = '1';
    process.env.MICROSOFT_CLIENT_ID = 'microsoft-client-id';
    process.env.MICROSOFT_CLIENT_SECRET = 'microsoft-client-secret';
    process.env.MICROSOFT_TENANT_ID = tenantDirectory;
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
    delete process.env.EMAIL_MICROSOFT_ENABLED;
    delete process.env.EMAIL_RESTORE_GENERATION;
  });

  it('activates a tenant-bound personal mailbox without a shared target', async () => {
    const fixture = await createActor(randomUUID(), [
      'email.connections.personal.manage',
    ]);
    const provider = microsoftProvider();
    const service = makeService(provider.client);
    const initiated = await service.initiate(
      {
        provider: 'microsoft',
        ownership: 'personal',
        returnContext: 'personal-settings',
      },
      fixture.actor,
    );
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);

    const result = await service.complete(
      'microsoft',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'personal-code',
      },
      fixture.actor,
    );

    expect(result.status).toBe('connected');
    expect(provider.exchange).toHaveBeenCalledWith(
      expect.objectContaining({ targetMailbox: null }),
    );
    expect(
      await prisma.emailConnector.findUniqueOrThrow({
        where: { id: result.connectorId },
      }),
    ).toMatchObject({
      provider: EmailConnectorProvider.MICROSOFT,
      providerTenantId: tenantDirectory,
      providerMailboxId: 'personal-mailbox-id',
      canonicalEmail: 'operator@example.com',
      ownership: EmailConnectorOwnership.PERSONAL,
      personalOwnerUserId: fixture.actor.id,
      credentialGeneration: 1,
      oauthCapability: 'READ_SEND',
    });
  });

  it('persists and activates only the exact requested shared mailbox', async () => {
    const fixture = await createActor(randomUUID(), [
      'email.connections.organization.manage',
    ]);
    const provider = microsoftProvider();
    provider.setMailbox('shared-mailbox-id', 'Sales@Example.com');
    const service = makeService(provider.client);
    const initiated = await service.initiate(
      sharedIntent('sales@example.com'),
      fixture.actor,
    );
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);
    const pending = await prisma.emailOAuthAuthorization.findFirstOrThrow({
      where: { tenantId: fixture.actor.tenantId },
      orderBy: { createdAt: 'desc' },
    });

    expect(pending.requestedMailboxAddress).toBe('sales@example.com');
    const result = await service.complete(
      'microsoft',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'shared-code',
      },
      fixture.actor,
    );

    expect(result.status).toBe('connected');
    expect(provider.exchange).toHaveBeenCalledWith(
      expect.objectContaining({ targetMailbox: 'sales@example.com' }),
    );
    expect(
      await prisma.emailConnector.findUniqueOrThrow({
        where: { id: result.connectorId },
      }),
    ).toMatchObject({
      provider: EmailConnectorProvider.MICROSOFT,
      providerTenantId: tenantDirectory,
      providerMailboxId: 'shared-mailbox-id',
      canonicalEmail: 'sales@example.com',
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      providerSubject: 'authorizer-subject',
    });
  });

  it('rejects a shared mailbox mismatch without creating a connector', async () => {
    const fixture = await createActor(randomUUID(), [
      'email.connections.organization.manage',
    ]);
    const provider = microsoftProvider();
    provider.setMailbox('other-mailbox-id', 'other@example.com');
    const service = makeService(provider.client);
    const initiated = await service.initiate(
      sharedIntent('sales@example.com'),
      fixture.actor,
    );
    const url = new URL(initiated.authorizationUrl);
    provider.setNonce(url.searchParams.get('nonce')!);

    const result = await service.complete(
      'microsoft',
      {
        state: url.searchParams.get('state')!,
        correlation: initiated.correlation,
        code: 'wrong-mailbox-code',
      },
      fixture.actor,
    );

    expect(result.status).toBe('wrong_account');
    expect(provider.revoke).toHaveBeenCalledTimes(1);
    expect(
      await prisma.emailConnector.count({
        where: { tenantId: fixture.actor.tenantId },
      }),
    ).toBe(0);
  });

  it('rotates credentials independently from grants and permits a new shared-mailbox authorizer', async () => {
    const tenantId = randomUUID();
    const manager = await createActor(tenantId, [
      'email.connections.organization.manage',
    ]);
    const grantee = await createActor(tenantId, ['email.send']);
    const provider = microsoftProvider();
    provider.setMailbox('shared-mailbox-id', 'sales@example.com');
    const service = makeService(provider.client);
    const initial = await service.initiate(
      sharedIntent('sales@example.com'),
      manager.actor,
    );
    const initialUrl = new URL(initial.authorizationUrl);
    provider.setNonce(initialUrl.searchParams.get('nonce')!);
    const connected = await service.complete(
      'microsoft',
      {
        state: initialUrl.searchParams.get('state')!,
        correlation: initial.correlation,
        code: 'initial-code',
      },
      manager.actor,
    );
    const connectorId = connected.connectorId!;
    const firstRefresh =
      await prisma.emailConnectorCredential.findFirstOrThrow({
        where: { connectorId, purpose: 'refresh_token', retiredAt: null },
      });
    const grant = await prisma.emailConnectorGrant.create({
      data: {
        tenantId,
        connectorId,
        userId: grantee.actor.id,
        canRead: false,
        canSend: true,
        canManage: false,
        grantedByUserId: manager.actor.id,
      },
    });

    const reconnect = await service.initiate(
      {
        ...sharedIntent(),
        targetConnectorId: connectorId,
      },
      manager.actor,
    );
    await prisma.emailConnectorGrant.update({
      where: { id: grant.id },
      data: { version: { increment: 1 } },
    });
    provider.setSubject('replacement-authorizer-subject');
    provider.setRefresh('replacement-refresh-secret');
    const reconnectUrl = new URL(reconnect.authorizationUrl);
    provider.setNonce(reconnectUrl.searchParams.get('nonce')!);
    const reconnected = await service.complete(
      'microsoft',
      {
        state: reconnectUrl.searchParams.get('state')!,
        correlation: reconnect.correlation,
        code: 'reconnect-code',
      },
      manager.actor,
    );

    expect(reconnected).toMatchObject({ status: 'connected', connectorId });
    expect(provider.exchange).toHaveBeenLastCalledWith(
      expect.objectContaining({ targetMailbox: 'sales@example.com' }),
    );
    const connector = await prisma.emailConnector.findUniqueOrThrow({
      where: { id: connectorId },
    });
    const rotatedRefresh =
      await prisma.emailConnectorCredential.findFirstOrThrow({
        where: { connectorId, purpose: 'refresh_token', retiredAt: null },
      });
    expect(connector).toMatchObject({
      credentialGeneration: 2,
      providerSubject: 'replacement-authorizer-subject',
    });
    expect(rotatedRefresh.generation).toBe(2);
    expect(rotatedRefresh.envelope).not.toBe(firstRefresh.envelope);
    expect(
      await prisma.emailConnectorGrant.findUniqueOrThrow({
        where: { id: grant.id },
      }),
    ).toMatchObject({ version: 2, isActive: true });
  });

  async function createActor(
    tenantId: string,
    permissions: PermissionCode[],
  ) {
    const userId = randomUUID();
    const roleCode = `microsoft-${randomUUID()}`;
    await prisma.authRole.create({
      data: {
        code: roleCode,
        tenantId,
        displayName: 'Microsoft connector manager',
        description: 'U22 PostgreSQL fixture',
        permissionsJson: permissions,
      },
    });
    await prisma.authUser.create({
      data: {
        id: userId,
        tenantId,
        login: `microsoft-${userId}`,
        displayName: 'Microsoft connector user',
        rolesJson: [roleCode],
        permissionsJson: permissions,
      },
    });
    const actor: SessionBoundAuthUser = {
      id: userId,
      tenantId,
      login: `microsoft-${userId}`,
      displayName: 'Microsoft connector user',
      roles: [roleCode],
      permissions,
      sessionId: randomUUID(),
      authorizationEpoch: 0,
    };
    return { actor };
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

function sharedIntent(targetMailbox?: string) {
  return {
    provider: 'microsoft' as const,
    ownership: 'organization' as const,
    returnContext: 'organization-settings' as const,
    ...(targetMailbox ? { targetMailbox } : {}),
  };
}

function microsoftProvider() {
  let nonce = '';
  let mailboxId = 'personal-mailbox-id';
  let mailbox = 'operator@example.com';
  let subject = 'authorizer-subject';
  let refresh = 'refresh-secret';
  const exchange = jest.fn(
    async (input: {
      targetMailbox?: string | null;
    }): Promise<EmailOAuthVerifiedCandidate> => {
      const shared = Boolean(input.targetMailbox);
      return {
        issuer: `https://login.microsoftonline.com/${tenantDirectory}/v2.0`,
        clientId: 'microsoft-client-id',
        nonce,
        providerSubject: subject,
        providerTenantId: tenantDirectory,
        providerMailboxId: mailboxId,
        canonicalEmail: mailbox,
        verifiedAliases: [],
        grantedScopes: [
          'openid',
          'email',
          'profile',
          'offline_access',
          'https://graph.microsoft.com/User.Read',
          shared
            ? 'https://graph.microsoft.com/User.ReadBasic.All'
            : 'https://graph.microsoft.com/User.Read',
          shared
            ? 'https://graph.microsoft.com/Mail.Send.Shared'
            : 'https://graph.microsoft.com/Mail.Send',
          shared
            ? 'https://graph.microsoft.com/Mail.Read.Shared'
            : 'https://graph.microsoft.com/Mail.Read',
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
            value: { token: refresh },
          },
        ],
      };
    },
  );
  const revoke = jest.fn(() => Promise.resolve());
  return {
    setNonce: (value: string) => {
      nonce = value;
    },
    setMailbox: (id: string, address: string) => {
      mailboxId = id;
      mailbox = address;
    },
    setSubject: (value: string) => {
      subject = value;
    },
    setRefresh: (value: string) => {
      refresh = value;
    },
    exchange,
    revoke,
    client: {
      provider: 'microsoft' as const,
      exchangeAndVerify: exchange,
      revokeCandidate: revoke,
    },
  };
}
