import { ConflictException } from '@nestjs/common';
import { EmailLegacyCutoverService } from './email-legacy-cutover.service';

const tenantId = 'tenant-a';
const ownerId = '11111111-1111-4111-8111-111111111111';
const gmailId = '22222222-2222-4222-8222-222222222222';
const smtpId = '33333333-3333-4333-8333-333333333333';

function makeService() {
  const emailConnectionQueries: Array<{
    select?: Record<string, unknown>;
  }> = [];
  const smtpConnectionQueries: Array<{ select?: Record<string, unknown> }> = [];
  const connectorCreateInputs: Array<Record<string, string>> = [];
  const connectors: Array<{
    id: string;
    provider: string;
    providerTenantId: string;
    providerMailboxId: string;
  }> = [];
  const aliases: Array<{
    aliasValue: string;
    connectorId: string;
    kind: string;
  }> = [];
  const profileUpsertInputs: unknown[] = [];
  const prisma = {
    authUser: {
      findMany: jest
        .fn()
        .mockResolvedValue([
          { id: ownerId, login: 'owner@example.com', isActive: true },
        ]),
    },
    emailConnection: {
      findMany: jest
        .fn()
        .mockImplementation(
          (query: { select?: Record<string, unknown> } = {}) => {
            emailConnectionQueries.push(query);
            return Promise.resolve([
              {
                id: gmailId,
                tenantId,
                userId: ownerId,
                accountEmail: 'Owner@Example.com',
                displayName: 'Owner',
                isActive: true,
                accessToken: 'must-never-be-read',
                refreshToken: 'must-never-be-read',
              },
            ]);
          },
        ),
    },
    smtpImapConnection: {
      findMany: jest
        .fn()
        .mockImplementation(
          (query: { select?: Record<string, unknown> } = {}) => {
            smtpConnectionQueries.push(query);
            return Promise.resolve([
              {
                id: smtpId,
                tenantId,
                userId: ownerId,
                fromEmail: 'Sales@Example.com',
                fromName: 'Sales',
                smtpHost: 'smtp.example.com',
                smtpPort: 587,
                smtpUser: 'sales@example.com',
                smtpPass: 'must-never-be-read',
                imapHost: 'imap.example.com',
                imapPort: 993,
                imapUser: 'sales@example.com',
                imapPass: 'must-never-be-read',
                lastImapOkAt: null,
                lastImapErrorAt: null,
                lastImapError: null,
                consecutiveImapErrors: 0,
                imapPollPaused: false,
                isActive: true,
              },
            ]);
          },
        ),
    },
    emailConnector: {
      findMany: jest.fn().mockImplementation(() => Promise.resolve(connectors)),
      findFirst: jest
        .fn()
        .mockImplementation(({ where }: { where: Record<string, string> }) =>
          Promise.resolve(
            connectors.find(
              (connector) =>
                connector.provider === where.provider &&
                connector.providerTenantId === where.providerTenantId &&
                connector.providerMailboxId === where.providerMailboxId,
            ) ?? null,
          ),
        ),
      create: jest
        .fn()
        .mockImplementation(({ data }: { data: Record<string, string> }) => {
          connectorCreateInputs.push(data);
          const created = { id: `connector-${connectors.length + 1}`, ...data };
          connectors.push(created);
          return Promise.resolve(created);
        }),
    },
    emailConnectorAlias: {
      findMany: jest.fn().mockImplementation(() =>
        Promise.resolve(
          aliases.map((alias) => ({
            ...alias,
            connector: connectors.find(
              (connector) => connector.id === alias.connectorId,
            ),
          })),
        ),
      ),
      createMany: jest
        .fn()
        .mockImplementation(
          ({ data }: { data: Array<(typeof aliases)[number]> }) => {
            let count = 0;
            for (const alias of data) {
              if (
                aliases.some(
                  (existing) => existing.aliasValue === alias.aliasValue,
                )
              ) {
                continue;
              }
              aliases.push(alias);
              count += 1;
            }
            return Promise.resolve({ count });
          },
        ),
    },
    emailSmtpImapProfile: {
      upsert: jest.fn().mockImplementation((input: unknown) => {
        profileUpsertInputs.push(input);
        return Promise.resolve({});
      }),
    },
  };
  Object.assign(prisma, {
    $transaction: jest.fn((callback: (client: typeof prisma) => unknown) =>
      callback(prisma),
    ),
  });
  return {
    service: new EmailLegacyCutoverService(prisma as never),
    prisma,
    connectors,
    aliases,
    emailConnectionQueries,
    smtpConnectionQueries,
    connectorCreateInputs,
    profileUpsertInputs,
  };
}

describe('EmailLegacyCutoverService', () => {
  it('builds a secret-free bijective inventory for both legacy identity forms', async () => {
    const { service, emailConnectionQueries, smtpConnectionQueries } =
      makeService();

    const result = await service.dryRun(tenantId);

    expect(result).toMatchObject({
      status: 'ready',
      legacyRows: 2,
      smtpImapLegacyRows: 1,
      smtpImapActiveSecretRows: 1,
      connectorCandidates: 2,
      aliasCandidates: 3,
      blockers: [],
    });
    expect(result.candidates.flatMap((candidate) => candidate.aliases)).toEqual(
      expect.arrayContaining([
        { kind: 'LEGACY_GMAIL_ID', value: `gmail:${gmailId}` },
        { kind: 'LEGACY_SMTP_USER', value: `smtp:${smtpId}` },
        { kind: 'LEGACY_SMTP_IMAP_USER', value: `smtp-imap:${ownerId}` },
      ]),
    );
    expect(JSON.stringify(result)).not.toContain('must-never-be-read');
    expect(result.compatibilityReaders).toEqual([]);
    expect(emailConnectionQueries[0]?.select).not.toHaveProperty(
      'refreshToken',
    );
    expect(smtpConnectionQueries[0]?.select).not.toHaveProperty('smtpPass');
  });

  it('blocks missing owners and alias collisions instead of guessing', async () => {
    const { service, prisma } = makeService();
    prisma.smtpImapConnection.findMany.mockResolvedValue([
      {
        id: smtpId,
        tenantId,
        userId: 'missing-owner',
        fromEmail: 'sales@example.com',
        fromName: 'Sales',
        isActive: true,
      },
    ]);
    prisma.emailConnectorAlias.findMany.mockResolvedValue([
      {
        aliasValue: `gmail:${gmailId}`,
        connectorId: 'other-connector',
        connector: {
          provider: 'GOOGLE',
          providerMailboxId: 'different-native-identity',
        },
      },
    ]);

    const result = await service.dryRun(tenantId);

    expect(result.status).toBe('blocked');
    expect(result.blockers.map((blocker) => blocker.code)).toEqual(
      expect.arrayContaining([
        'LEGACY_OWNER_MISSING',
        'LEGACY_ALIAS_COLLISION',
      ]),
    );
    await expect(service.stage(tenantId)).rejects.toBeInstanceOf(
      ConflictException,
    );
    expect(prisma.emailConnector.create).not.toHaveBeenCalled();
  });

  it('stages only non-secret metadata and all immutable aliases atomically', async () => {
    const { service, prisma, connectorCreateInputs, profileUpsertInputs } =
      makeService();

    await expect(service.stage(tenantId)).resolves.toMatchObject({
      status: 'staged',
      connectorsCreated: 2,
      connectorsReused: 0,
      aliasesCreated: 3,
    });
    for (const data of connectorCreateInputs) {
      const serialized = JSON.stringify(data);
      expect(serialized).not.toMatch(
        /accessToken|refreshToken|smtpPass|imapPass/,
      );
      expect(data).toMatchObject({
        tenantId,
        ownership: 'PERSONAL',
        lifecycle: 'REAUTH_REQUIRED',
        readHealth: 'BLOCKED',
        sendHealth: 'BLOCKED',
      });
    }
    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    expect(profileUpsertInputs).toHaveLength(1);
    expect(JSON.stringify(profileUpsertInputs)).not.toMatch(
      /smtpPass|imapPass|must-never-be-read/,
    );
    expect(profileUpsertInputs[0]).toEqual(
      expect.objectContaining({
        create: expect.objectContaining({
          smtpHost: 'smtp.example.com',
          imapHost: 'imap.example.com',
          fromEmail: 'sales@example.com',
        }),
      }),
    );
  });

  it('reuses an immutable legacy alias after the connector is rebound to its verified provider identity', async () => {
    const { service, prisma, connectors, aliases } = makeService();
    prisma.smtpImapConnection.findMany.mockResolvedValue([]);
    connectors.push({
      id: 'verified-connector',
      provider: 'GOOGLE',
      providerTenantId: 'verified-google-workspace',
      providerMailboxId: 'verified-google-subject',
    });
    aliases.push({
      aliasValue: `gmail:${gmailId}`,
      connectorId: 'verified-connector',
      kind: 'LEGACY_GMAIL_ID',
    });

    await expect(service.dryRun(tenantId)).resolves.toMatchObject({
      status: 'ready',
      candidates: [
        {
          existingConnectorId: 'verified-connector',
          providerTenantId: 'verified-google-workspace',
          providerMailboxId: 'verified-google-subject',
        },
      ],
    });
    await expect(service.stage(tenantId)).resolves.toMatchObject({
      connectorsCreated: 0,
      connectorsReused: 1,
      aliasesCreated: 0,
    });
    expect(prisma.emailConnector.create).not.toHaveBeenCalled();
    expect(aliases).toHaveLength(1);
    expect(aliases[0]?.connectorId).toBe('verified-connector');
  });

  it('keeps provider tenant and alias kind in collision decisions', async () => {
    const { service, prisma, connectors, aliases } = makeService();
    prisma.smtpImapConnection.findMany.mockResolvedValue([]);
    connectors.push({
      id: 'same-mailbox-other-provider-tenant',
      provider: 'GOOGLE',
      providerTenantId: 'verified-google-workspace',
      providerMailboxId: `legacy:gmail:${gmailId}`,
    });

    const ready = await service.dryRun(tenantId);
    expect(ready.status).toBe('ready');
    expect(ready.candidates[0]?.existingConnectorId).toBeNull();

    aliases.push({
      aliasValue: `gmail:${gmailId}`,
      connectorId: 'same-mailbox-other-provider-tenant',
      kind: 'LEGACY_SMTP_USER',
    });
    const blocked = await service.dryRun(tenantId);
    expect(blocked).toMatchObject({
      status: 'blocked',
      blockers: [
        expect.objectContaining({
          code: 'LEGACY_ALIAS_COLLISION',
          aliasValue: `gmail:${gmailId}`,
        }),
      ],
    });
  });

  it('retries a native-identity P2002 race and reuses the winning connector', async () => {
    const { service, prisma, connectors } = makeService();
    prisma.smtpImapConnection.findMany.mockResolvedValue([]);
    prisma.emailConnector.create.mockImplementationOnce(() => {
      connectors.push({
        id: 'race-winner',
        provider: 'GOOGLE',
        providerTenantId: 'legacy',
        providerMailboxId: `legacy:gmail:${gmailId}`,
      });
      return Promise.reject(
        Object.assign(new Error('native identity race'), {
          code: 'P2002',
          meta: {
            modelName: 'EmailConnector',
            target: 'email_connectors_native_identity_key',
          },
        }),
      );
    });

    await expect(service.stage(tenantId)).resolves.toMatchObject({
      status: 'staged',
      connectorsCreated: 0,
      connectorsReused: 1,
      aliasesCreated: 1,
    });
    expect(prisma.$transaction).toHaveBeenCalledTimes(2);
    expect(prisma.emailConnector.create).toHaveBeenCalledTimes(1);
  });

  it('returns a structured conflict when a staging race binds the alias to another connector', async () => {
    const { service, prisma, connectors, aliases } = makeService();
    prisma.smtpImapConnection.findMany.mockResolvedValue([]);
    connectors.push({
      id: 'placeholder-connector',
      provider: 'GOOGLE',
      providerTenantId: 'legacy',
      providerMailboxId: `legacy:gmail:${gmailId}`,
    });
    connectors.push({
      id: 'raced-connector',
      provider: 'GOOGLE',
      providerTenantId: 'other-workspace',
      providerMailboxId: `legacy:gmail:${gmailId}`,
    });
    prisma.emailConnectorAlias.findMany
      .mockImplementationOnce(() => Promise.resolve([]))
      .mockImplementationOnce(() => {
        aliases.push({
          aliasValue: `gmail:${gmailId}`,
          connectorId: 'raced-connector',
          kind: 'LEGACY_GMAIL_ID',
        });
        return Promise.resolve([
          {
            ...aliases[0]!,
            connector: connectors.find(
              (connector) => connector.id === 'raced-connector',
            ),
          },
        ]);
      });

    let caught: unknown;
    try {
      await service.stage(tenantId);
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ConflictException);
    expect((caught as ConflictException).getResponse()).toMatchObject({
      code: 'EMAIL_LEGACY_ALIAS_RACE',
      aliasValue: `gmail:${gmailId}`,
    });
    expect(aliases[0]?.connectorId).toBe('raced-connector');
  });
});
