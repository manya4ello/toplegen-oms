import { ForbiddenException, NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { EmailConnectorAccessService } from './email-connector-access.service';

const tenantId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const threadId = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const connectorId = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const messageId = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

function actor(overrides: Partial<AuthUser> = {}): AuthUser {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId,
    login: 'employee@example.com',
    displayName: 'Employee',
    roles: ['sales_manager'],
    permissions: [
      'inbox.read',
      'inbox.write',
      'communication.send',
      'email.send',
    ],
    ...overrides,
  };
}

function connector(overrides: Record<string, unknown> = {}) {
  return {
    id: connectorId,
    tenantId,
    provider: 'GOOGLE',
    providerTenantId: 'workspace-a',
    providerMailboxId: 'mailbox-a',
    canonicalEmail: 'sales@example.com',
    verifiedAliases: [],
    ownership: 'ORGANIZATION',
    personalOwnerUserId: null,
    authorizedByUserId: null,
    authorizedByLogin: null,
    lifecycle: 'ACTIVE',
    readHealth: 'HEALTHY',
    sendHealth: 'HEALTHY',
    readHealthCode: null,
    sendHealthCode: null,
    credentialGeneration: 1,
    lifecycleGeneration: 1,
    restoreGeneration: BigInt(0),
    oauthCapability: 'READ_SEND',
    disconnectedAt: null,
    createdAt: new Date('2026-07-18T00:00:00.000Z'),
    updatedAt: new Date('2026-07-18T00:00:00.000Z'),
    grants: [],
    ...overrides,
  };
}

function makeHarness(input?: {
  connectorRef?: string;
  connector?: ReturnType<typeof connector> | null;
  aliasConnector?: ReturnType<typeof connector> | null;
  aliasValue?: string;
  ownerUserId?: string | null;
}) {
  const connectorRef = input?.connectorRef ?? connectorId;
  const row = {
    id: threadId,
    sourceType: 'email',
    ownerUserId: input?.ownerUserId ?? null,
    messages: [{ connectorId: connectorRef }],
    transportBindings: [],
  };
  const prisma = {
    connectionEnabled: true,
    salesIntakeThread: {
      findMany: jest.fn().mockResolvedValue([row]),
    },
    salesIntakeMessage: {
      findFirst: jest.fn().mockResolvedValue({ threadId }),
    },
    emailConnector: {
      findFirst: jest.fn().mockResolvedValue(input?.connector ?? null),
      findMany: jest
        .fn()
        .mockResolvedValue(input?.connector ? [input.connector] : []),
    },
    emailConnectorAlias: {
      findFirst: jest.fn(),
      findMany: jest.fn().mockResolvedValue(
        input?.aliasConnector
          ? [
              {
                aliasValue: input.aliasValue ?? connectorRef,
                connector: input.aliasConnector,
              },
            ]
          : [],
      ),
    },
  };
  return {
    service: new EmailConnectorAccessService(prisma as never),
    prisma,
  };
}

describe('EmailConnectorAccessService Inbox boundary', () => {
  it('blocks live read access for a send-only personal connector', async () => {
    const personal = connector({
      ownership: 'PERSONAL',
      personalOwnerUserId: actor().id,
      oauthCapability: 'SEND_ONLY',
    });
    const { service } = makeHarness({ connector: personal });

    const error = await service
      .requireConnectorCapability(actor(), connectorId, 'read')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'EMAIL_CONNECTOR_CAPABILITY_NOT_READY',
      capability: 'read',
    });
  });

  it('hides a personal connector thread from a direct-ID read by another employee', async () => {
    const personal = connector({
      ownership: 'PERSONAL',
      personalOwnerUserId: '22222222-2222-4222-8222-222222222222',
      lifecycle: 'STAGED',
    });
    const { service } = makeHarness({ connector: personal });

    await expect(
      service.requireThreadCapability(actor(), threadId, 'read'),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.filterReadableThreadIds(actor(), [threadId]),
    ).resolves.toEqual(new Set());
  });

  it('requires the organization read grant even when inbox.read is present', async () => {
    const organization = connector({
      grants: [
        {
          id: 'grant-a',
          tenantId,
          connectorId,
          userId: actor().id,
          roleCode: null,
          canRead: false,
          canSend: true,
          canManage: false,
          isActive: true,
          version: 1,
          grantedByUserId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    const { service } = makeHarness({ connector: organization });

    const error = await service
      .requireThreadCapability(actor(), threadId, 'read')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'EMAIL_CONNECTOR_GRANT_REQUIRED',
      capability: 'read',
    });
  });

  it('resolves the raw legacy EmailConnection UUID through its prefixed immutable Gmail alias', async () => {
    const legacyEmailConnectionId = '22222222-2222-4222-8222-222222222222';
    const organization = connector({
      grants: [
        {
          id: 'grant-a',
          tenantId,
          connectorId,
          userId: null,
          roleCode: 'sales_manager',
          canRead: true,
          canSend: false,
          canManage: false,
          isActive: true,
          version: 1,
          grantedByUserId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    const { service } = makeHarness({
      connectorRef: legacyEmailConnectionId,
      aliasValue: `gmail:${legacyEmailConnectionId}`,
      aliasConnector: organization,
    });

    await expect(
      service.requireThreadCapability(actor(), threadId, 'read'),
    ).resolves.toBeUndefined();
  });

  it('applies the same owner boundary to direct email-attachment message IDs', async () => {
    const personal = connector({
      ownership: 'PERSONAL',
      personalOwnerUserId: '22222222-2222-4222-8222-222222222222',
    });
    const { service, prisma } = makeHarness({ connector: personal });

    await expect(
      service.requireMessageCapability(actor(), messageId, 'read'),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.salesIntakeMessage.findFirst).toHaveBeenCalledWith({
      where: { id: messageId, thread: { tenantId } },
      select: { threadId: true },
    });
  });

  it('checks send permission and grant before an organization mailbox operation', async () => {
    const organization = connector({
      grants: [
        {
          id: 'grant-a',
          tenantId,
          connectorId,
          userId: actor().id,
          roleCode: null,
          canRead: true,
          canSend: false,
          canManage: true,
          isActive: true,
          version: 1,
          grantedByUserId: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    const { service } = makeHarness({ connector: organization });

    const error = await service
      .requireThreadCapability(actor(), threadId, 'send')
      .catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ForbiddenException);
    expect((error as ForbiddenException).getResponse()).toMatchObject({
      code: 'EMAIL_CONNECTOR_GRANT_REQUIRED',
      capability: 'send',
    });
  });
});
