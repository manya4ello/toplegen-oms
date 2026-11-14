import { randomUUID } from 'node:crypto';
import { NotFoundException } from '@nestjs/common';
import { AuthService } from '../auth/auth.service';
import {
  EmailConnectorAliasKind,
  EmailConnectorOwnership,
  EmailConnectorProvider,
  PrismaClient,
} from '@prisma/client';
import { encryptEmailCredential } from './email-credential-envelope';
import { EmailCredentialVaultService } from './email-credential-vault.service';
import { EmailConnectionService } from './email-connection.service';
import { EmailConnectorAccessService } from './email-connector-access.service';
import type { PrismaService } from '../database/prisma.service';
import type { AuditService } from '../users/audit.service';
import type { AuthUser } from '../auth/auth.types';

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.EMAIL_CONNECTION_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('U19 email connector PostgreSQL contract', () => {
  let prisma: PrismaClient;
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const userA = randomUUID();
  const userA2 = randomUUID();
  const userB = randomUUID();
  const roleA = `u19-role-${randomUUID()}`;

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testPostgresUrl! } },
    });
    await prisma.$connect();
    await prisma.authUser.createMany({
      data: [
        { id: userA, tenantId: tenantA, login: `a-${userA}`, displayName: 'A' },
        {
          id: userA2,
          tenantId: tenantA,
          login: `a2-${userA2}`,
          displayName: 'A2',
        },
        { id: userB, tenantId: tenantB, login: `b-${userB}`, displayName: 'B' },
      ],
    });
    await prisma.authRole.create({
      data: {
        code: roleA,
        tenantId: tenantA,
        displayName: 'U19 role',
        description: 'PostgreSQL contract role',
        permissionsJson: ['inbox.read'],
      },
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('enforces ownership and immutable provider identity per tenant', async () => {
    const organization = await prisma.emailConnector.create({
      data: {
        tenantId: tenantA,
        provider: EmailConnectorProvider.GOOGLE,
        providerTenantId: 'workspace-a',
        providerMailboxId: 'mailbox-a',
        canonicalEmail: 'shared@example.com',
        ownership: EmailConnectorOwnership.ORGANIZATION,
      },
    });
    await prisma.emailConnector.create({
      data: {
        tenantId: tenantA,
        provider: EmailConnectorProvider.GOOGLE,
        providerTenantId: 'workspace-a',
        providerMailboxId: 'personal-a',
        canonicalEmail: 'personal@example.com',
        ownership: EmailConnectorOwnership.PERSONAL,
        personalOwnerUserId: userA,
      },
    });

    await expect(
      prisma.emailConnector.create({
        data: {
          tenantId: tenantA,
          provider: EmailConnectorProvider.GOOGLE,
          providerTenantId: 'workspace-a',
          providerMailboxId: 'mailbox-a',
          canonicalEmail: 'renamed@example.com',
          ownership: EmailConnectorOwnership.ORGANIZATION,
        },
      }),
    ).rejects.toMatchObject({ code: 'P2002' });
    await expect(
      prisma.emailConnector.create({
        data: {
          tenantId: tenantB,
          provider: EmailConnectorProvider.GOOGLE,
          providerTenantId: 'workspace-a',
          providerMailboxId: 'cross-owner',
          canonicalEmail: 'cross@example.com',
          ownership: EmailConnectorOwnership.PERSONAL,
          personalOwnerUserId: userA,
        },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.emailConnector.create({
        data: {
          tenantId: tenantB,
          provider: EmailConnectorProvider.GOOGLE,
          providerTenantId: 'workspace-a',
          providerMailboxId: 'mailbox-a',
          canonicalEmail: 'independent@example.com',
          ownership: EmailConnectorOwnership.ORGANIZATION,
        },
      }),
    ).resolves.toMatchObject({ tenantId: tenantB });
    expect(organization.tenantId).toBe(tenantA);
  });

  it('enforces exactly one grant subject, active capability and tenant-scoped FKs', async () => {
    const connector = await prisma.emailConnector.findFirstOrThrow({
      where: { tenantId: tenantA, providerMailboxId: 'mailbox-a' },
    });
    await expect(
      prisma.emailConnectorGrant.create({
        data: {
          tenantId: tenantA,
          connectorId: connector.id,
          userId: userA,
          roleCode: roleA,
          canRead: true,
        },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.emailConnectorGrant.create({
        data: {
          tenantId: tenantA,
          connectorId: connector.id,
          userId: userA,
        },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.emailConnectorGrant.create({
        data: {
          tenantId: tenantA,
          connectorId: connector.id,
          userId: userB,
          canRead: true,
        },
      }),
    ).rejects.toBeDefined();

    await expect(
      prisma.emailConnectorGrant.create({
        data: {
          tenantId: tenantA,
          connectorId: connector.id,
          userId: userA,
          canRead: true,
        },
      }),
    ).resolves.toMatchObject({ userId: userA, version: 1 });
    await expect(
      prisma.emailConnectorGrant.create({
        data: {
          tenantId: tenantA,
          connectorId: connector.id,
          roleCode: roleA,
          canSend: true,
        },
      }),
    ).resolves.toMatchObject({ roleCode: roleA, version: 1 });
  });

  it('makes compatibility aliases immutable, collision-safe and deletion-restrictive', async () => {
    const connector = await prisma.emailConnector.findFirstOrThrow({
      where: { tenantId: tenantA, providerMailboxId: 'mailbox-a' },
    });
    const alias = await prisma.emailConnectorAlias.create({
      data: {
        tenantId: tenantA,
        connectorId: connector.id,
        kind: EmailConnectorAliasKind.LEGACY_GMAIL_ID,
        aliasValue: `legacy-${randomUUID()}`,
      },
    });

    await expect(
      prisma.emailConnectorAlias.update({
        where: { id: alias.id },
        data: { aliasValue: `changed-${randomUUID()}` },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.emailConnectorAlias.delete({ where: { id: alias.id } }),
    ).rejects.toBeDefined();
    await expect(
      prisma.emailConnector.delete({ where: { id: connector.id } }),
    ).rejects.toBeDefined();
  });

  it('authorizes historical mail stored under a raw legacy Gmail id through its gmail:<id> alias connector', async () => {
    // Seed the state migration 20260719010000 leaves behind: a scrubbed,
    // inactive legacy row plus a secret-free PERSONAL connector in
    // REAUTH_REQUIRED that owns the immutable `gmail:<legacy id>` alias.
    const legacyTenant = randomUUID();
    const owner = randomUUID();
    const otherOwner = randomUUID();
    await prisma.authUser.createMany({
      data: [
        {
          id: owner,
          tenantId: legacyTenant,
          login: `legacy-owner-${owner}`,
          displayName: 'Legacy owner',
        },
        {
          id: otherOwner,
          tenantId: legacyTenant,
          login: `legacy-other-${otherOwner}`,
          displayName: 'Other legacy owner',
        },
      ],
    });
    const seedPostCutoverGmail = async (userId: string, login: string) => {
      const legacy = await prisma.emailConnection.create({
        data: {
          tenantId: legacyTenant,
          userId,
          accountEmail: `legacy-${userId}@example.com`,
          isActive: false,
          accessToken: null,
          refreshToken: null,
          tokenExpiresAt: null,
          webhookHistoryId: null,
        },
      });
      const connector = await prisma.emailConnector.create({
        data: {
          tenantId: legacyTenant,
          provider: EmailConnectorProvider.GOOGLE,
          providerTenantId: 'legacy',
          providerSubject: '',
          providerMailboxId: `legacy:gmail:${legacy.id}`,
          canonicalEmail: `legacy-${userId}@example.com`,
          ownership: EmailConnectorOwnership.PERSONAL,
          personalOwnerUserId: userId,
          authorizedByUserId: userId,
          authorizedByLogin: login,
          lifecycle: 'REAUTH_REQUIRED',
          readHealth: 'BLOCKED',
          sendHealth: 'BLOCKED',
          readHealthCode: 'LEGACY_REAUTH_REQUIRED',
          sendHealthCode: 'LEGACY_REAUTH_REQUIRED',
          restoreGeneration: BigInt(1),
        },
      });
      await prisma.emailConnectorAlias.create({
        data: {
          tenantId: legacyTenant,
          connectorId: connector.id,
          kind: EmailConnectorAliasKind.LEGACY_GMAIL_ID,
          aliasValue: `gmail:${legacy.id}`,
        },
      });
      return { legacy, connector };
    };
    const own = await seedPostCutoverGmail(owner, `legacy-owner-${owner}`);
    const other = await seedPostCutoverGmail(
      otherOwner,
      `legacy-other-${otherOwner}`,
    );

    // Historical mail captured by the pre-registry Gmail poller references
    // the raw EmailConnection.id, never the registry connector UUID. The
    // thread has no owner snapshot, so only connector resolution can
    // authorize it.
    const seedHistoricalThread = async (connectorRef: string) => {
      const threadId = randomUUID();
      await prisma.salesIntakeThread.create({
        data: {
          id: threadId,
          tenantId: legacyTenant,
          sourceType: 'email',
          externalThreadRef: `legacy-gmail:${connectorRef}`,
          subject: 'Historical Gmail thread',
          senderText: 'Legacy supplier',
          status: 'new',
        },
      });
      await prisma.salesIntakeMessage.create({
        data: {
          id: randomUUID(),
          threadId,
          direction: 'incoming',
          channel: 'email',
          connectorId: connectorRef,
          senderText: 'Legacy supplier',
          bodyText: 'Historical message captured before connector cutover',
          receivedAt: new Date(),
        },
      });
      return threadId;
    };
    const legacyThreadId = await seedHistoricalThread(own.legacy.id);
    const unaliasedThreadId = await seedHistoricalThread(randomUUID());

    const prismaService = prisma as unknown as PrismaService & {
      connectionEnabled: boolean;
    };
    Object.defineProperty(prismaService, 'connectionEnabled', {
      configurable: true,
      value: true,
    });
    const access = new EmailConnectorAccessService(prismaService);
    const actor = (id: string, login: string): AuthUser => ({
      id,
      tenantId: legacyTenant,
      login,
      displayName: login,
      roles: [],
      permissions: ['inbox.read'],
    });
    const ownerActor = actor(owner, `legacy-owner-${owner}`);
    const otherActor = actor(otherOwner, `legacy-other-${otherOwner}`);

    // The raw legacy id resolves to the owner's aliased connector: its owner
    // may read the history (even though the connector awaits re-auth) ...
    await expect(
      access.requireThreadCapability(ownerActor, legacyThreadId, 'read'),
    ).resolves.toBeUndefined();
    // ... while the owner of a different legacy connector is refused as for
    // any foreign personal connector, proving which connector was resolved.
    await expect(
      access.requireThreadCapability(otherActor, legacyThreadId, 'read'),
    ).rejects.toBeInstanceOf(NotFoundException);
    // A raw id without a gmail:<id> alias stays fail-closed.
    await expect(
      access.requireThreadCapability(ownerActor, unaliasedThreadId, 'read'),
    ).rejects.toMatchObject({
      response: { code: 'EMAIL_CONNECTOR_ACCESS_UNRESOLVED' },
    });

    // No usable legacy secret exists, and none can be written back.
    await expect(
      prisma.emailConnection.findMany({
        where: { tenantId: legacyTenant },
        select: { isActive: true, accessToken: true, refreshToken: true },
      }),
    ).resolves.toEqual([
      { isActive: false, accessToken: null, refreshToken: null },
      { isActive: false, accessToken: null, refreshToken: null },
    ]);
    await expect(
      prisma.emailConnectorCredential.count({
        where: {
          tenantId: legacyTenant,
          connectorId: { in: [own.connector.id, other.connector.id] },
        },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.emailConnection.update({
        where: { id: own.legacy.id },
        data: { refreshToken: `must-not-return-${randomUUID()}` },
      }),
    ).rejects.toThrow(/legacy email credential writes are disabled/);
  });

  it('stores no plaintext credential and fences concurrent generation claims', async () => {
    const connector = await prisma.emailConnector.findFirstOrThrow({
      where: { tenantId: tenantA, providerMailboxId: 'mailbox-a' },
    });
    const secret = `refresh-${randomUUID()}`;
    const keyId = 'pg-key-current';
    const envelope = encryptEmailCredential(
      { refreshToken: secret },
      {
        tenantId: tenantA,
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
      },
      {
        currentKeyId: keyId,
        keys: { [keyId]: Buffer.alloc(32, 9).toString('base64') },
      },
    );
    await prisma.emailConnectorCredential.create({
      data: {
        tenantId: tenantA,
        connectorId: connector.id,
        credentialType: 'oauth_token_set',
        purpose: 'provider_access',
        envelope,
        keyId,
      },
    });
    const stored = await prisma.emailConnectorCredential.findFirstOrThrow({
      where: { tenantId: tenantA, connectorId: connector.id },
    });
    expect(JSON.stringify(stored)).not.toContain(secret);

    const claims = await Promise.all([
      prisma.emailConnector.updateMany({
        where: { tenantId: tenantA, id: connector.id, credentialGeneration: 0 },
        data: { credentialGeneration: 1 },
      }),
      prisma.emailConnector.updateMany({
        where: { tenantId: tenantA, id: connector.id, credentialGeneration: 0 },
        data: { credentialGeneration: 1 },
      }),
    ]);
    expect(claims.map((claim) => claim.count).sort()).toEqual([0, 1]);

    const grant = await prisma.emailConnectorGrant.findFirstOrThrow({
      where: { tenantId: tenantA, connectorId: connector.id, userId: userA },
    });
    // Since U25 every connector starts at the installation restore
    // generation (schema default 1), so fence from the value actually read.
    const staleRestoreGeneration = connector.restoreGeneration;
    const [restoreFence, grantFence] = await Promise.all([
      prisma.emailConnector.updateMany({
        where: {
          tenantId: tenantA,
          id: connector.id,
          restoreGeneration: staleRestoreGeneration,
        },
        data: { restoreGeneration: staleRestoreGeneration + BigInt(1) },
      }),
      prisma.emailConnectorGrant.updateMany({
        where: { tenantId: tenantA, id: grant.id, version: grant.version },
        data: { version: { increment: 1 } },
      }),
    ]);
    expect(restoreFence.count).toBe(1);
    expect(grantFence.count).toBe(1);
    await expect(
      prisma.emailConnector.updateMany({
        where: {
          tenantId: tenantA,
          id: connector.id,
          restoreGeneration: staleRestoreGeneration,
        },
        data: { lifecycleGeneration: { increment: 1 } },
      }),
    ).resolves.toEqual({ count: 0 });
  });

  it('rotates a multi-purpose credential set without stranding an active purpose', async () => {
    const connector = await prisma.emailConnector.create({
      data: {
        tenantId: tenantA,
        provider: EmailConnectorProvider.SMTP_IMAP,
        providerTenantId: `smtp-${randomUUID()}`,
        providerMailboxId: `mailbox-${randomUUID()}`,
        canonicalEmail: `vault-${randomUUID()}@example.com`,
        ownership: EmailConnectorOwnership.ORGANIZATION,
      },
    });
    const staleLeaseToken = randomUUID();
    const checkpoint = await prisma.emailSyncCheckpoint.create({
      data: {
        tenantId: tenantA,
        connectorId: connector.id,
        folderKey: 'inbox',
        credentialGeneration: 0,
        connectorGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
        leaseOwner: 'stale-worker',
        leaseToken: staleLeaseToken,
        leaseEpoch: BigInt(1),
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const driftedCheckpoint = await prisma.emailSyncCheckpoint.create({
      data: {
        tenantId: tenantA,
        connectorId: connector.id,
        folderKey: 'archive',
        credentialGeneration: 7,
        connectorGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
        leaseOwner: 'drifted-worker',
        leaseToken: randomUUID(),
        leaseEpoch: BigInt(4),
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const keyId = 'pg-credential-set-current';
    const keyring = {
      currentKeyId: keyId,
      keys: { [keyId]: Buffer.alloc(32, 0x44).toString('base64') },
    };
    const vault = new EmailCredentialVaultService(
      prisma as unknown as PrismaService,
      { getKeyring: () => keyring },
    );

    await vault.writeCredentialSet({
      tenantId: tenantA,
      connectorId: connector.id,
      expectedConnectorGeneration: 0,
      expectedRestoreGeneration: connector.restoreGeneration,
      credentials: [
        {
          credentialType: 'smtp_password',
          purpose: 'provider_send',
          value: { password: 'initial-send-secret' },
        },
        {
          credentialType: 'imap_password',
          purpose: 'provider_read',
          value: { password: 'initial-read-secret' },
        },
      ],
    });

    await expect(
      prisma.emailSyncCheckpoint.findUniqueOrThrow({
        where: { id: checkpoint.id },
      }),
    ).resolves.toMatchObject({
      credentialGeneration: 1,
      leaseEpoch: BigInt(2),
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
    });
    await expect(
      prisma.emailSyncCheckpoint.findUniqueOrThrow({
        where: { id: driftedCheckpoint.id },
      }),
    ).resolves.toMatchObject({
      credentialGeneration: 1,
      leaseEpoch: BigInt(5),
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
    });

    await vault.writeCredential({
      tenantId: tenantA,
      connectorId: connector.id,
      credentialType: 'smtp_password',
      purpose: 'provider_send',
      expectedConnectorGeneration: 1,
      expectedRestoreGeneration: connector.restoreGeneration,
      value: { password: 'rotated-send-secret' },
    });

    const rows = await prisma.emailConnectorCredential.findMany({
      where: { tenantId: tenantA, connectorId: connector.id, retiredAt: null },
      orderBy: { purpose: 'asc' },
    });
    expect(rows).toHaveLength(2);
    expect(rows.every((row) => row.generation === 2)).toBe(true);
    expect(JSON.stringify(rows)).not.toContain('initial-send-secret');
    expect(JSON.stringify(rows)).not.toContain('initial-read-secret');
    expect(JSON.stringify(rows)).not.toContain('rotated-send-secret');
    await expect(
      vault.readCredential({
        tenantId: tenantA,
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: 'smtp_password',
        purpose: 'provider_send',
        expectedCredentialGeneration: 2,
        expectedRestoreGeneration: connector.restoreGeneration,
      }),
    ).resolves.toEqual({ password: 'rotated-send-secret' });
    await expect(
      vault.readCredential({
        tenantId: tenantA,
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: 'imap_password',
        purpose: 'provider_read',
        expectedCredentialGeneration: 2,
        expectedRestoreGeneration: connector.restoreGeneration,
      }),
    ).resolves.toEqual({ password: 'initial-read-secret' });
    await expect(
      vault.readCredential({
        tenantId: tenantA,
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: 'imap_password',
        purpose: 'provider_read',
        expectedCredentialGeneration: 1,
        expectedRestoreGeneration: connector.restoreGeneration,
      }),
    ).rejects.toThrow('Email credential not found');
    await expect(
      prisma.emailSyncCheckpoint.findUniqueOrThrow({
        where: { id: checkpoint.id },
      }),
    ).resolves.toMatchObject({
      credentialGeneration: 2,
      leaseEpoch: BigInt(3),
      leaseOwner: null,
      leaseToken: null,
    });
    await expect(
      prisma.emailSyncCheckpoint.updateMany({
        where: {
          tenantId: tenantA,
          id: checkpoint.id,
          leaseToken: staleLeaseToken,
          credentialGeneration: 0,
        },
        data: { cursor: 'must-not-cross-credential-set-rotation' },
      }),
    ).resolves.toEqual({ count: 0 });
  });

  it('offboards a user and their connector state in one PostgreSQL transaction', async () => {
    const offboardUserId = randomUUID();
    await prisma.authUser.create({
      data: {
        id: offboardUserId,
        tenantId: tenantA,
        login: `offboard-${offboardUserId}`,
        displayName: 'Offboard target',
      },
    });
    const organization = await prisma.emailConnector.findFirstOrThrow({
      where: { tenantId: tenantA, providerMailboxId: 'mailbox-a' },
    });
    const personal = await prisma.emailConnector.create({
      data: {
        tenantId: tenantA,
        provider: EmailConnectorProvider.MICROSOFT,
        providerTenantId: `entra-${randomUUID()}`,
        providerMailboxId: `personal-${randomUUID()}`,
        canonicalEmail: `offboard-${randomUUID()}@example.com`,
        ownership: EmailConnectorOwnership.PERSONAL,
        personalOwnerUserId: offboardUserId,
      },
    });
    const organizationGrant = await prisma.emailConnectorGrant.create({
      data: {
        tenantId: tenantA,
        connectorId: organization.id,
        userId: offboardUserId,
        canRead: true,
        grantedByUserId: userA,
      },
    });
    const credential = await prisma.emailConnectorCredential.create({
      data: {
        tenantId: tenantA,
        connectorId: personal.id,
        credentialType: 'oauth_refresh_token',
        purpose: 'provider_access',
        envelope: `u19-envelope-${randomUUID()}`,
        keyId: 'u19-current',
      },
    });
    const checkpoint = await prisma.emailSyncCheckpoint.create({
      data: {
        tenantId: tenantA,
        connectorId: personal.id,
        folderKey: `offboard-inbox-${randomUUID()}`,
        cursor: 'before-offboarding',
        // A worker holds the lease when the employee is offboarded.
        leaseOwner: 'worker-a',
        leaseToken: randomUUID(),
        leaseEpoch: BigInt(1),
        leaseExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const colleaguePersonal = await prisma.emailConnector.create({
      data: {
        tenantId: tenantA,
        provider: EmailConnectorProvider.MICROSOFT,
        providerTenantId: `entra-${randomUUID()}`,
        providerMailboxId: `colleague-${randomUUID()}`,
        canonicalEmail: `colleague-${randomUUID()}@example.com`,
        ownership: EmailConnectorOwnership.PERSONAL,
        personalOwnerUserId: userA2,
      },
    });
    const colleagueGrant = await prisma.emailConnectorGrant.create({
      data: { tenantId: tenantA, connectorId: organization.id, userId: userA2, canRead: true, grantedByUserId: userA },
    });
    const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
    const service = new EmailConnectionService(
      prisma as unknown as PrismaService,
      audit as unknown as AuditService,
      new EmailConnectorAccessService(prisma as unknown as PrismaService),
    );
    const manager: AuthUser = {
      id: userA,
      tenantId: tenantA,
      login: `a-${userA}`,
      displayName: 'A',
      roles: ['system_admin'],
      permissions: ['users.manage', 'email.connections.organization.manage'],
    };

    await expect(
      service.disableConnectionsForUser(
        manager,
        offboardUserId,
        async (transaction) => {
          await transaction.authUser.updateMany({
            where: { id: offboardUserId, tenantId: tenantA },
            data: { isActive: false },
          });
          throw new Error('abort employee mutation');
        },
      ),
    ).rejects.toThrow('abort employee mutation');
    await expect(
      prisma.authUser.findUniqueOrThrow({ where: { id: offboardUserId } }),
    ).resolves.toMatchObject({ isActive: true });
    await expect(
      prisma.emailConnector.findUniqueOrThrow({ where: { id: personal.id } }),
    ).resolves.toMatchObject({
      lifecycle: 'STAGED',
      credentialGeneration: 0,
      lifecycleGeneration: 0,
    });
    await expect(
      prisma.emailConnectorGrant.findUniqueOrThrow({
        where: { id: organizationGrant.id },
      }),
    ).resolves.toMatchObject({ isActive: true, version: 1 });
    await expect(
      prisma.emailConnectorCredential.findUniqueOrThrow({
        where: { id: credential.id },
      }),
    ).resolves.toMatchObject({ retiredAt: null });
    await expect(
      prisma.emailSyncCheckpoint.findUniqueOrThrow({
        where: { id: checkpoint.id },
      }),
    ).resolves.toMatchObject({ cursor: 'before-offboarding' });

    await expect(
      service.disableConnectionsForUser(
        manager,
        offboardUserId,
        async (transaction) => {
          const updated = await transaction.authUser.updateMany({
            where: { id: offboardUserId, tenantId: tenantA },
            data: { isActive: false },
          });
          expect(updated.count).toBe(1);
        },
      ),
    ).resolves.toEqual({ personalConnectors: 1, revokedGrants: 1 });

    await expect(
      prisma.authUser.findUniqueOrThrow({ where: { id: offboardUserId } }),
    ).resolves.toMatchObject({ isActive: false });
    await expect(
      prisma.emailConnector.findUniqueOrThrow({ where: { id: personal.id } }),
    ).resolves.toMatchObject({
      lifecycle: 'REVOCATION_PENDING',
      readHealth: 'BLOCKED',
      sendHealth: 'BLOCKED',
      credentialGeneration: 1,
      lifecycleGeneration: 1,
    });
    await expect(
      prisma.emailConnector.findUniqueOrThrow({
        where: { id: organization.id },
      }),
    ).resolves.toMatchObject({ ownership: 'ORGANIZATION' });
    await expect(
      prisma.emailConnectorGrant.findUniqueOrThrow({
        where: { id: organizationGrant.id },
      }),
    ).resolves.toMatchObject({ isActive: false, version: 2 });
    // Nothing of the colleague is touched: neither their personal connector nor their organization grant.
    await expect(
      prisma.emailConnector.findUniqueOrThrow({ where: { id: colleaguePersonal.id } }),
    ).resolves.toMatchObject({ lifecycle: colleaguePersonal.lifecycle, credentialGeneration: 0, readHealth: colleaguePersonal.readHealth });
    await expect(
      prisma.emailConnectorGrant.findUniqueOrThrow({ where: { id: colleagueGrant.id } }),
    ).resolves.toMatchObject({ isActive: true, version: 1 });
    const retiredCredential =
      await prisma.emailConnectorCredential.findUniqueOrThrow({
        where: { id: credential.id },
      });
    expect(retiredCredential.retiredAt).toBeInstanceOf(Date);
    await expect(
      prisma.emailSyncCheckpoint.findUniqueOrThrow({
        where: { id: checkpoint.id },
      }),
    ).resolves.toMatchObject({
      cursor: checkpoint.cursor,
      credentialGeneration: 1,
      connectorGeneration: 1,
      leaseOwner: null,
      leaseToken: null,
      leaseExpiresAt: null,
      leaseEpoch: BigInt(2),
    });
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'email.connector.user_offboarded',
        entityId: offboardUserId,
      }),
    );
  });

  it('turns delete into a committed deactivation when an organization grant must be retained', async () => {
    const targetUserId = randomUUID();
    const targetLogin = `retained-${targetUserId}`;
    await prisma.authUser.create({
      data: {
        id: targetUserId,
        tenantId: tenantA,
        login: targetLogin,
        email: `${targetUserId}@example.test`,
        displayName: 'Retained grant target',
        passwordHash: 'must-be-cleared',
        inviteToken: randomUUID(),
        inviteExpiresAt: new Date(Date.now() + 60_000),
      },
    });
    const organization = await prisma.emailConnector.findFirstOrThrow({
      where: { tenantId: tenantA, providerMailboxId: 'mailbox-a' },
    });
    const grant = await prisma.emailConnectorGrant.create({
      data: {
        tenantId: tenantA,
        connectorId: organization.id,
        userId: targetUserId,
        canRead: true,
        grantedByUserId: userA,
      },
    });
    const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
    const prismaService = prisma as unknown as PrismaService & {
      connectionEnabled: boolean;
    };
    Object.defineProperty(prismaService, 'connectionEnabled', {
      configurable: true,
      value: true,
    });
    const access = new EmailConnectorAccessService(prismaService);
    const offboarding = new EmailConnectionService(
      prismaService,
      audit as unknown as AuditService,
      access,
    );
    const auth = new AuthService(
      prismaService,
      audit as unknown as AuditService,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      undefined,
      { isSingleCompany: false } as never,
      offboarding,
    );
    const usersManager: AuthUser = {
      id: userA,
      tenantId: tenantA,
      login: `a-${userA}`,
      displayName: 'A',
      roles: ['user_admin'],
      permissions: ['users.manage'],
    };

    await expect(auth.deleteUser(targetUserId, usersManager)).resolves.toEqual({
      ok: true,
      disposition: 'deactivated',
    });

    await expect(
      prisma.authUser.findUniqueOrThrow({ where: { id: targetUserId } }),
    ).resolves.toMatchObject({
      id: targetUserId,
      tenantId: tenantA,
      login: targetLogin,
      isActive: false,
      passwordHash: null,
      inviteToken: null,
      inviteExpiresAt: null,
    });
    await expect(
      prisma.emailConnectorGrant.findUniqueOrThrow({ where: { id: grant.id } }),
    ).resolves.toMatchObject({
      userId: targetUserId,
      connectorId: organization.id,
      isActive: false,
      version: 2,
    });
    await expect(
      prisma.emailConnector.findUniqueOrThrow({
        where: { id: organization.id },
      }),
    ).resolves.toMatchObject({
      id: organization.id,
      ownership: EmailConnectorOwnership.ORGANIZATION,
    });
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'auth.user_deactivated',
        entityId: targetUserId,
        detail: expect.objectContaining({
          source: 'delete_request',
          reason: 'retained_email_history',
        }),
      }),
    );
  });

  it('allows exactly one sync lease owner and rejects a stale lease token', async () => {
    const connector = await prisma.emailConnector.findFirstOrThrow({
      where: { tenantId: tenantA, providerMailboxId: 'mailbox-a' },
    });
    const checkpoint = await prisma.emailSyncCheckpoint.create({
      data: {
        tenantId: tenantA,
        connectorId: connector.id,
        folderKey: `inbox-${randomUUID()}`,
        credentialGeneration: connector.credentialGeneration,
        connectorGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
      },
    });
    const tokenA = randomUUID();
    const tokenB = randomUUID();
    const expiresAt = new Date(Date.now() + 60_000);
    const claims = await Promise.all([
      prisma.emailSyncCheckpoint.updateMany({
        where: { tenantId: tenantA, id: checkpoint.id, leaseToken: null },
        data: {
          leaseOwner: 'worker-a',
          leaseToken: tokenA,
          leaseEpoch: { increment: BigInt(1) },
          leaseExpiresAt: expiresAt,
        },
      }),
      prisma.emailSyncCheckpoint.updateMany({
        where: { tenantId: tenantA, id: checkpoint.id, leaseToken: null },
        data: {
          leaseOwner: 'worker-b',
          leaseToken: tokenB,
          leaseEpoch: { increment: BigInt(1) },
          leaseExpiresAt: expiresAt,
        },
      }),
    ]);
    expect(claims.map((claim) => claim.count).sort()).toEqual([0, 1]);
    const leased = await prisma.emailSyncCheckpoint.findUniqueOrThrow({
      where: { id: checkpoint.id },
    });
    const staleToken = leased.leaseToken === tokenA ? tokenB : tokenA;
    await expect(
      prisma.emailSyncCheckpoint.updateMany({
        where: {
          tenantId: tenantA,
          id: checkpoint.id,
          leaseToken: staleToken,
          leaseEpoch: leased.leaseEpoch,
        },
        data: { cursor: 'must-not-commit' },
      }),
    ).resolves.toEqual({ count: 0 });
    await expect(
      prisma.emailSyncCheckpoint.updateMany({
        where: {
          tenantId: tenantA,
          id: checkpoint.id,
          leaseToken: leased.leaseToken,
          leaseEpoch: leased.leaseEpoch,
        },
        data: {
          cursor: 'captured-cursor',
          checkpointVersion: { increment: BigInt(1) },
        },
      }),
    ).resolves.toEqual({ count: 1 });
    await expect(
      prisma.emailSyncCheckpoint.findUniqueOrThrow({
        where: { id: checkpoint.id },
      }),
    ).resolves.toMatchObject({ cursor: 'captured-cursor' });
    await prisma.emailConnector.update({
      where: { id: connector.id },
      data: { credentialGeneration: { increment: 1 } },
    });
    await expect(
      prisma.emailSyncCheckpoint.updateMany({
        where: {
          tenantId: tenantA,
          id: checkpoint.id,
          leaseToken: leased.leaseToken,
          leaseEpoch: leased.leaseEpoch,
          credentialGeneration: connector.credentialGeneration,
          connector: {
            credentialGeneration: connector.credentialGeneration,
          },
        },
        data: { cursor: 'must-not-cross-credential-rotation' },
      }),
    ).resolves.toEqual({ count: 0 });
    const credentialRotatedConnector =
      await prisma.emailConnector.findUniqueOrThrow({
        where: { id: connector.id },
      });
    await prisma.emailSyncCheckpoint.update({
      where: { id: checkpoint.id },
      data: {
        credentialGeneration: credentialRotatedConnector.credentialGeneration,
      },
    });
    await prisma.emailConnector.update({
      where: { id: connector.id },
      data: { restoreGeneration: { increment: BigInt(1) } },
    });
    await expect(
      prisma.emailSyncCheckpoint.updateMany({
        where: {
          tenantId: tenantA,
          id: checkpoint.id,
          leaseToken: leased.leaseToken,
          leaseEpoch: leased.leaseEpoch,
          restoreGeneration: credentialRotatedConnector.restoreGeneration,
          connector: {
            restoreGeneration: credentialRotatedConnector.restoreGeneration,
          },
        },
        data: { cursor: 'must-not-cross-restore' },
      }),
    ).resolves.toEqual({ count: 0 });
  });

  it('rejects incoherent lease state at the database boundary', async () => {
    const connector = await prisma.emailConnector.findFirstOrThrow({
      where: { tenantId: tenantA, providerMailboxId: 'mailbox-a' },
    });
    await expect(
      prisma.emailSyncCheckpoint.create({
        data: {
          tenantId: tenantA,
          connectorId: connector.id,
          folderKey: 'inbox-invalid',
          leaseOwner: 'worker-without-token-or-expiry',
        },
      }),
    ).rejects.toBeDefined();
  });

  describe('connector operations on a private tenant', () => {
    const PERSONAL_MANAGE = 'email.connections.personal.manage';
    const ORGANIZATION_MANAGE = 'email.connections.organization.manage';

    /** A tenant of its own with a role that may manage personal mailboxes and two users holding it. */
    async function world() {
      const tenantId = randomUUID();
      const roleCode = `ops-role-${randomUUID()}`;
      await prisma.authRole.create({
        data: { code: roleCode, tenantId, displayName: 'Mailbox user', description: 'PostgreSQL contract role', permissionsJson: [PERSONAL_MANAGE, 'inbox.read'] },
      });
      const user = async (label: string): Promise<AuthUser> => {
        const id = randomUUID();
        await prisma.authUser.create({
          data: { id, tenantId, login: `${label}-${id}`, displayName: label, rolesJson: [roleCode] },
        });
        return { id, tenantId, login: `${label}-${id}`, displayName: label, roles: [roleCode], permissions: [PERSONAL_MANAGE, 'inbox.read', 'email.send'] };
      };
      const owner = await user('owner');
      const colleague = await user('colleague');
      const connector = (data: Record<string, unknown>) =>
        prisma.emailConnector.create({
          data: {
            tenantId, provider: EmailConnectorProvider.MICROSOFT, providerTenantId: `entra-${randomUUID()}`,
            providerMailboxId: `mailbox-${randomUUID()}`, canonicalEmail: `box-${randomUUID()}@example.com`,
            lifecycle: 'ACTIVE', ...data,
          } as never,
        });
      const audit = {
        recordEvent: jest.fn().mockResolvedValue(undefined),
        recordEventDurably: jest.fn().mockResolvedValue({ id: randomUUID() }),
        rememberEvent: jest.fn(),
      };
      const service = new EmailConnectionService(
        prisma as unknown as PrismaService, audit as unknown as AuditService,
        new EmailConnectorAccessService(prisma as unknown as PrismaService));
      return { tenantId, owner, colleague, connector, audit, service };
    }

    it('lists a personal connector only to its owner and an organization connector only to managers and users granted it', async () => {
      const w = await world();
      const own = await w.connector({ ownership: EmailConnectorOwnership.PERSONAL, personalOwnerUserId: w.owner.id });
      const colleagues = await w.connector({ ownership: EmailConnectorOwnership.PERSONAL, personalOwnerUserId: w.colleague.id });
      const granted = await w.connector({ ownership: EmailConnectorOwnership.ORGANIZATION });
      const ungranted = await w.connector({ ownership: EmailConnectorOwnership.ORGANIZATION });
      await prisma.emailConnectorGrant.create({ data: { tenantId: w.tenantId, connectorId: granted.id, userId: w.owner.id, canRead: true, grantedByUserId: w.colleague.id } });
      await prisma.emailConnectorGrant.create({ data: { tenantId: w.tenantId, connectorId: granted.id, userId: w.colleague.id, canRead: true, isActive: false, grantedByUserId: w.owner.id } });
      const idsFor = async (actor: AuthUser) => (await w.service.listConnectors(actor)).map((row) => row.id).sort();

      expect(await idsFor(w.owner)).toEqual([own.id, granted.id].sort());
      expect(await idsFor(w.colleague)).toEqual([colleagues.id]);
      expect(await idsFor({ ...w.owner, permissions: [ORGANIZATION_MANAGE] })).toEqual([granted.id, ungranted.id].sort());
      expect(await idsFor({ ...w.owner, tenantId: tenantB })).toEqual([]);
    });

    it('disconnecting erases the mailbox secrets, blocks it and clears its sync leases, together with its audit event or not at all', async () => {
      const w = await world();
      const mailbox = await w.connector({ ownership: EmailConnectorOwnership.PERSONAL, personalOwnerUserId: w.owner.id });
      const credential = await prisma.emailConnectorCredential.create({
        data: { tenantId: w.tenantId, connectorId: mailbox.id, credentialType: 'oauth_refresh_token', purpose: 'provider_access', envelope: `secret-${randomUUID()}`, keyId: 'current' },
      });
      const checkpoint = await prisma.emailSyncCheckpoint.create({
        data: {
          tenantId: w.tenantId, connectorId: mailbox.id, folderKey: `inbox-${randomUUID()}`, cursor: 'before-disconnect',
          credentialGeneration: mailbox.credentialGeneration, connectorGeneration: mailbox.lifecycleGeneration, restoreGeneration: mailbox.restoreGeneration,
          leaseOwner: 'worker-a', leaseToken: randomUUID(), leaseEpoch: BigInt(1), leaseExpiresAt: new Date(Date.now() + 60_000),
        },
      });

      w.audit.recordEventDurably.mockRejectedValueOnce(new Error('audit store unavailable'));
      await expect(w.service.disconnectConnector(w.owner, mailbox.id)).rejects.toThrow('audit store unavailable');
      await expect(prisma.emailConnector.findUniqueOrThrow({ where: { id: mailbox.id } })).resolves.toMatchObject({ lifecycle: 'ACTIVE', readHealth: mailbox.readHealth, disconnectedAt: null });
      await expect(prisma.emailConnectorCredential.findUniqueOrThrow({ where: { id: credential.id } })).resolves.toMatchObject({ retiredAt: null, keyId: 'current' });

      await expect(w.service.disconnectConnector(w.owner, mailbox.id)).resolves.toEqual({
        disconnected: true, providerRevocationRequired: true, lifecycle: 'MANUAL_ACTION_REQUIRED',
      });
      const disconnected = await prisma.emailConnector.findUniqueOrThrow({ where: { id: mailbox.id } });
      expect(disconnected).toMatchObject({
        lifecycle: 'MANUAL_ACTION_REQUIRED', readHealth: 'BLOCKED', sendHealth: 'BLOCKED',
        credentialGeneration: mailbox.credentialGeneration + 1, lifecycleGeneration: mailbox.lifecycleGeneration + 1,
      });
      expect(disconnected.disconnectedAt).toBeInstanceOf(Date);
      const erased = await prisma.emailConnectorCredential.findUniqueOrThrow({ where: { id: credential.id } });
      expect(erased).toMatchObject({ envelope: '', keyId: 'erased' });
      expect(erased.retiredAt).toBeInstanceOf(Date);
      await expect(prisma.emailSyncCheckpoint.findUniqueOrThrow({ where: { id: checkpoint.id } })).resolves.toMatchObject({
        cursor: 'before-disconnect', leaseOwner: null, leaseToken: null, leaseExpiresAt: null, leaseEpoch: BigInt(2),
        credentialGeneration: checkpoint.credentialGeneration + 1, connectorGeneration: checkpoint.connectorGeneration + 1,
      });
      expect(w.audit.recordEventDurably).toHaveBeenLastCalledWith(
        expect.objectContaining({ action: 'email.connector.disconnected', entityId: mailbox.id }), expect.any(String), expect.anything());
    });

    it('does not let a colleague disconnect someone else\'s personal connector', async () => {
      const w = await world();
      const mailbox = await w.connector({ ownership: EmailConnectorOwnership.PERSONAL, personalOwnerUserId: w.owner.id });

      await expect(w.service.disconnectConnector(w.colleague, mailbox.id)).rejects.toBeInstanceOf(NotFoundException);
      await expect(prisma.emailConnector.findUniqueOrThrow({ where: { id: mailbox.id } })).resolves.toMatchObject({ lifecycle: 'ACTIVE' });
    });

    it('retries history after a failed run, clearing the old failure', async () => {
      const w = await world();
      const mailbox = await w.connector({
        ownership: EmailConnectorOwnership.ORGANIZATION, historySyncState: 'FAILED', historyFailureCode: 'PROVIDER_TIMEOUT',
      });
      const manager: AuthUser = { ...w.owner, permissions: [ORGANIZATION_MANAGE, 'inbox.read'] };

      await expect(w.service.requestHistorySync(manager, mailbox.id)).resolves.toEqual({ requested: true, historySyncState: 'QUEUED' });

      await expect(prisma.emailConnector.findUniqueOrThrow({ where: { id: mailbox.id } })).resolves.toMatchObject({
        historySyncState: 'QUEUED', historyFailureCode: null, historyRequestedByUserId: manager.id,
      });
      expect(w.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    });

    it('acknowledging a manual provider revocation persists DISCONNECTED and moves the lifecycle generation on, once', async () => {
      const w = await world();
      const mailbox = await w.connector({
        ownership: EmailConnectorOwnership.PERSONAL, personalOwnerUserId: w.owner.id, lifecycle: 'MANUAL_ACTION_REQUIRED',
      });

      await expect(w.service.acknowledgeProviderRevocation(w.owner, mailbox.id)).resolves.toEqual({ acknowledged: true, lifecycle: 'DISCONNECTED' });
      await expect(prisma.emailConnector.findUniqueOrThrow({ where: { id: mailbox.id } })).resolves.toMatchObject({
        lifecycle: 'DISCONNECTED', lifecycleGeneration: mailbox.lifecycleGeneration + 1,
      });

      await expect(w.service.acknowledgeProviderRevocation(w.owner, mailbox.id)).resolves.toMatchObject({ acknowledged: false });
      await expect(prisma.emailConnector.findUniqueOrThrow({ where: { id: mailbox.id } })).resolves.toMatchObject({
        lifecycleGeneration: mailbox.lifecycleGeneration + 1,
      });
      expect(w.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    });

    it('offboarding also fences a personal connector that the caller\'s own security mutation created', async () => {
      const w = await world();
      const manager: AuthUser = { ...w.owner, permissions: ['users.manage', ORGANIZATION_MANAGE] };
      let created: { connectorId: string; credentialId: string; checkpointId: string } | undefined;

      await expect(w.service.disableConnectionsForUser(manager, w.colleague.id, async (transaction) => {
        const connector = await transaction.emailConnector.create({
          data: {
            tenantId: w.tenantId, provider: EmailConnectorProvider.MICROSOFT, providerTenantId: `entra-${randomUUID()}`,
            providerMailboxId: `late-${randomUUID()}`, canonicalEmail: `late-${randomUUID()}@example.com`,
            ownership: EmailConnectorOwnership.PERSONAL, personalOwnerUserId: w.colleague.id,
          },
        });
        const credential = await transaction.emailConnectorCredential.create({
          data: { tenantId: w.tenantId, connectorId: connector.id, credentialType: 'oauth_refresh_token', purpose: 'provider_access', envelope: `late-${randomUUID()}`, keyId: 'current' },
        });
        const checkpoint = await transaction.emailSyncCheckpoint.create({
          data: { tenantId: w.tenantId, connectorId: connector.id, folderKey: `late-${randomUUID()}`, cursor: 'late' },
        });
        created = { connectorId: connector.id, credentialId: credential.id, checkpointId: checkpoint.id };
      })).resolves.toEqual({ personalConnectors: 1, revokedGrants: 0 });

      expect(created).toBeDefined();
      await expect(prisma.emailConnector.findUniqueOrThrow({ where: { id: created!.connectorId } })).resolves.toMatchObject({ lifecycle: 'REVOCATION_PENDING' });
      expect((await prisma.emailConnectorCredential.findUniqueOrThrow({ where: { id: created!.credentialId } })).retiredAt).toBeInstanceOf(Date);
      await expect(prisma.emailSyncCheckpoint.findUniqueOrThrow({ where: { id: created!.checkpointId } })).resolves.toMatchObject({ credentialGeneration: 1, connectorGeneration: 1 });
    });

    it('queues mailbox history exactly once when two managers ask at the same time', async () => {
      const w = await world();
      const mailbox = await w.connector({ ownership: EmailConnectorOwnership.ORGANIZATION });
      const manager: AuthUser = { ...w.owner, permissions: [ORGANIZATION_MANAGE, 'inbox.read'] };

      const outcomes = await Promise.all([w.service.requestHistorySync(manager, mailbox.id), w.service.requestHistorySync(manager, mailbox.id)]);

      expect(outcomes.map((outcome) => outcome.requested).sort()).toEqual([false, true]);
      expect(outcomes.every((outcome) => outcome.historySyncState === 'QUEUED')).toBe(true);
      await expect(prisma.emailConnector.findUniqueOrThrow({ where: { id: mailbox.id } })).resolves.toMatchObject({
        historySyncState: 'QUEUED', historyRequestedByUserId: manager.id,
      });
      expect(w.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    });

    it('rejects a lost grant update and writes a grant with its audit event, or neither', async () => {
      const w = await world();
      const mailbox = await w.connector({ ownership: EmailConnectorOwnership.ORGANIZATION });
      await prisma.authRole.update({
        where: { code: w.owner.roles[0]! },
        data: { permissionsJson: [ORGANIZATION_MANAGE] },
      });
      const manager: AuthUser = { ...w.owner, permissions: [ORGANIZATION_MANAGE] };
      const grant = { subject: { userId: w.colleague.id }, canRead: true, canSend: false, canManage: false };

      w.audit.recordEventDurably.mockRejectedValueOnce(new Error('audit store unavailable'));
      await expect(w.service.setGrant(manager, mailbox.id, grant)).rejects.toThrow('audit store unavailable');
      expect(await prisma.emailConnectorGrant.count({ where: { connectorId: mailbox.id } })).toBe(0);

      const created = await w.service.setGrant(manager, mailbox.id, grant);
      expect(created).toMatchObject({ version: 1, userId: w.colleague.id });
      const concurrent = await Promise.allSettled([
        w.service.setGrant(manager, mailbox.id, { ...grant, canSend: true, expectedVersion: 1 }),
        w.service.setGrant(manager, mailbox.id, { ...grant, canManage: true, expectedVersion: 1 }),
      ]);
      expect(concurrent.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
      const lost = concurrent.find((outcome): outcome is PromiseRejectedResult => outcome.status === 'rejected');
      expect(lost?.reason).toMatchObject({ response: { code: 'EMAIL_CONNECTOR_GRANT_VERSION_CONFLICT' } });
      await expect(prisma.emailConnectorGrant.findUniqueOrThrow({ where: { id: created.id } })).resolves.toMatchObject({ version: 2 });
    });
  });
});
