import { BadRequestException, ForbiddenException } from '@nestjs/common';
import {
  EmailConnectorOwnership,
  EmailConnectorProvider,
  EmailSmtpSecurityMode,
} from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import {
  ProtectedSmtpImapService,
  type ProtectedSmtpImapConfig,
} from './protected-smtp-imap.service';
import {
  SMTP_IMAP_CREDENTIAL_PURPOSE,
  SMTP_IMAP_CREDENTIAL_TYPE,
} from './smtp-imap-connector.adapter';

const tenantId = 'tenant-a';
const actorId = '11111111-1111-4111-8111-111111111111';
const connectorId = '22222222-2222-4222-8222-222222222222';

const actor = {
  id: actorId,
  tenantId,
  login: 'sales@example.com',
  displayName: 'Sales User',
  permissions: [
    'email.connections.personal.manage',
    'email.connections.organization.manage',
  ],
  roles: ['director'],
  principalType: 'human',
} as AuthUser;

function validConfig(
  overrides: Partial<ProtectedSmtpImapConfig> = {},
): ProtectedSmtpImapConfig {
  return {
    ownership: 'PERSONAL',
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpSecurityMode: 'STARTTLS_REQUIRED',
    smtpUser: 'sales@example.com',
    smtpPass: 'smtp-app-password',
    imapHost: 'imap.example.com',
    imapPort: 993,
    imapSecurityMode: 'IMPLICIT_TLS',
    imapUser: 'sales@example.com',
    imapPass: 'imap-app-password',
    fromName: 'Sales',
    fromEmail: 'sales@example.com',
    ...overrides,
  };
}

function makeService() {
  const connector = {
    id: connectorId,
    tenantId,
    provider: EmailConnectorProvider.SMTP_IMAP,
    providerTenantId: 'smtp:smtp.example.com:587|imap:imap.example.com:993',
    providerSubject: 'sales@example.com',
    providerMailboxId: 'sales@example.com',
    canonicalEmail: 'sales@example.com',
    verifiedAliases: ['sales@example.com'],
    oauthCapability: null,
    ownership: EmailConnectorOwnership.PERSONAL,
    personalOwnerUserId: actorId,
    authorizedByUserId: actorId,
    authorizedByLogin: actor.login,
    lifecycle: 'STAGED',
    readHealth: 'BLOCKED',
    sendHealth: 'BLOCKED',
    readHealthCode: null,
    sendHealthCode: null,
    credentialGeneration: 0,
    lifecycleGeneration: 0,
    restoreGeneration: 1n,
    disconnectedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    grants: [],
  };
  const prisma = {
    connectionEnabled: true,
    emailConnector: {
      create: jest.fn().mockResolvedValue(connector),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn(),
    },
    emailSmtpImapProfile: {
      create: jest.fn().mockResolvedValue({}),
      update: jest.fn().mockResolvedValue({}),
      upsert: jest.fn().mockResolvedValue({}),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      findFirst: jest.fn(),
    },
    emailConnectorGrant: { create: jest.fn().mockResolvedValue({}) },
    emailConnectorCredential: {
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    emailSyncCheckpoint: {
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  Object.assign(prisma, {
    $transaction: jest.fn(
      (callback: (client: typeof prisma) => Promise<unknown>) =>
        callback(prisma),
    ),
  });
  const vault = { writeCredential: jest.fn().mockResolvedValue({}) };
  const access = {
    requireConnectorCapability: jest.fn().mockResolvedValue(connector),
  };
  const endpoints = {
    'smtp.example.com': {
      hostname: 'smtp.example.com',
      port: 587,
      purpose: 'smtp_starttls',
      pinnedAddress: '1.1.1.1',
      family: 4,
      addressClass: 'public',
      tlsServername: 'smtp.example.com',
    },
    'imap.example.com': {
      hostname: 'imap.example.com',
      port: 993,
      purpose: 'imap_implicit_tls',
      pinnedAddress: '1.0.0.1',
      family: 4,
      addressClass: 'public',
      tlsServername: 'imap.example.com',
    },
  };
  const policy = {
    resolveForConnection: jest.fn(
      ({ hostname }: { hostname: keyof typeof endpoints }) =>
        Promise.resolve(endpoints[hostname]),
    ),
  };
  const prober = {
    probeSmtp: jest.fn().mockResolvedValue(undefined),
    probeImap: jest.fn().mockResolvedValue(undefined),
  };
  const audit = { recordEvent: jest.fn().mockResolvedValue({}) };
  return {
    service: new ProtectedSmtpImapService(
      prisma as never,
      vault as never,
      access as never,
      policy as never,
      audit as never,
      prober,
    ),
    prisma,
    vault,
    access,
    policy,
    prober,
    audit,
    connector,
  };
}

describe('ProtectedSmtpImapService', () => {
  const originalEnv = { ...process.env };

  beforeEach(() => {
    process.env.EMAIL_SMTP_IMAP_ENABLED = 'true';
    process.env.EMAIL_RESTORE_GENERATION = '1';
  });

  afterAll(() => {
    process.env = { ...originalEnv };
  });

  it('fails closed when the installation disables the fallback', async () => {
    process.env.EMAIL_SMTP_IMAP_ENABLED = 'false';
    const { service, prober } = makeService();

    await expect(service.testConnection(validConfig())).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'EMAIL_SMTP_IMAP_PROVIDER_NOT_CONFIGURED',
      }),
    });
    expect(prober.probeSmtp).not.toHaveBeenCalled();
    expect(prober.probeImap).not.toHaveBeenCalled();
  });

  it('probes a pinned STARTTLS SMTP endpoint and implicit-TLS IMAP endpoint', async () => {
    const { service, policy, prober } = makeService();

    await expect(service.testConnection(validConfig())).resolves.toEqual({
      ok: true,
      smtp: { ok: true },
      imap: { ok: true },
    });
    expect(policy.resolveForConnection).toHaveBeenNthCalledWith(1, {
      hostname: 'smtp.example.com',
      port: 587,
      purpose: 'smtp_starttls',
    });
    expect(policy.resolveForConnection).toHaveBeenNthCalledWith(2, {
      hostname: 'imap.example.com',
      port: 993,
      purpose: 'imap_implicit_tls',
    });
    expect(prober.probeSmtp).toHaveBeenCalledWith(
      expect.objectContaining({
        endpoint: expect.objectContaining({
          pinnedAddress: '1.1.1.1',
          tlsServername: 'smtp.example.com',
        }),
        securityMode: EmailSmtpSecurityMode.STARTTLS_REQUIRED,
      }),
    );
  });

  it('activates a personal connector only after encrypted vault custody', async () => {
    const { service, prisma, vault } = makeService();
    const config = validConfig();

    await expect(
      service.configureConnection(config, tenantId, actor),
    ).resolves.toEqual({ connectorId });

    const connectorData = prisma.emailConnector.create.mock.calls[0]![0].data;
    const profileData =
      prisma.emailSmtpImapProfile.create.mock.calls[0]![0].data;
    expect(
      JSON.stringify(
        { connectorData, profileData },
        (_key, value) => (typeof value === 'bigint' ? value.toString() : value),
      ),
    ).not.toMatch(
      /smtp-app-password|imap-app-password/u,
    );
    expect(connectorData).toMatchObject({
      ownership: EmailConnectorOwnership.PERSONAL,
      personalOwnerUserId: actorId,
      lifecycle: 'STAGED',
    });
    expect(vault.writeCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        connectorId,
        credentialType: SMTP_IMAP_CREDENTIAL_TYPE,
        purpose: SMTP_IMAP_CREDENTIAL_PURPOSE,
        value: {
          version: 1,
          smtpPassword: config.smtpPass,
          imapPassword: config.imapPass,
        },
      }),
    );
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          lifecycle: 'STAGED',
          credentialGeneration: 1,
        }),
        data: expect.objectContaining({ lifecycle: 'ACTIVE' }),
      }),
    );
  });

  it('creates an explicit managing grant for an organization connector', async () => {
    const { service, prisma, audit } = makeService();

    await service.configureConnection(
      validConfig({ ownership: 'ORGANIZATION' }),
      tenantId,
      actor,
    );

    expect(prisma.emailConnector.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          ownership: EmailConnectorOwnership.ORGANIZATION,
          personalOwnerUserId: null,
        }),
      }),
    );
    expect(prisma.emailConnectorGrant.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        connectorId,
        userId: actorId,
        canRead: true,
        canSend: true,
        canManage: true,
      }),
    });
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'email.connector.smtp_imap_configured',
        entityId: connectorId,
        entityLabel: 'sales@example.com',
        detail: expect.objectContaining({
          ownership: EmailConnectorOwnership.ORGANIZATION,
          smtpHost: 'smtp.example.com',
          smtpPort: 587,
          imapHost: 'imap.example.com',
          imapPort: 993,
        }),
      }),
    );
  });

  it('rejects organization setup before network I/O without the ownership permission', async () => {
    const { service, policy, prober, prisma, vault } = makeService();
    const personalOnlyActor = {
      ...actor,
      permissions: ['email.connections.personal.manage'],
    } as AuthUser;

    await expect(
      service.configureConnection(
        validConfig({ ownership: 'ORGANIZATION' }),
        tenantId,
        personalOnlyActor,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(policy.resolveForConnection).not.toHaveBeenCalled();
    expect(prober.probeSmtp).not.toHaveBeenCalled();
    expect(prisma.emailConnector.create).not.toHaveBeenCalled();
    expect(vault.writeCredential).not.toHaveBeenCalled();
  });

  it('does not stage or persist credentials after a partial probe failure', async () => {
    const { service, prisma, vault, prober } = makeService();
    prober.probeImap.mockRejectedValue(new Error('provider secret detail'));

    await expect(
      service.configureConnection(validConfig(), tenantId, actor),
    ).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.emailConnector.create).not.toHaveBeenCalled();
    expect(vault.writeCredential).not.toHaveBeenCalled();
    await expect(service.testConnection(validConfig())).resolves.toEqual({
      ok: false,
      smtp: { ok: true },
      imap: { ok: false, code: 'IMAP_CONNECTION_REJECTED' },
    });
  });

  it('rejects plaintext IMAP and mismatched sender identity before probing', async () => {
    const { service, policy } = makeService();
    await expect(
      service.testConnection(validConfig({ imapSsl: false })),
    ).resolves.toMatchObject({
      ok: false,
      imap: { code: 'IMAP_TLS_REQUIRED' },
    });
    await expect(
      service.testConnection(validConfig({ fromEmail: 'other@example.com' })),
    ).resolves.toMatchObject({
      ok: false,
      smtp: { code: 'FROM_EMAIL_MISMATCH' },
    });
    await expect(
      service.testConnection(
        validConfig({ smtpUser: 'account123', imapUser: 'account123' }),
      ),
    ).resolves.toMatchObject({
      ok: false,
      smtp: { code: 'FROM_EMAIL_MISMATCH' },
      imap: { code: 'FROM_EMAIL_MISMATCH' },
    });
    expect(policy.resolveForConnection).not.toHaveBeenCalled();
  });

  it('disconnects with generation fences, erases credentials, and preserves profile history', async () => {
    const { service, prisma, audit } = makeService();

    await expect(
      service.disconnect(tenantId, actor, connectorId),
    ).resolves.toEqual({ disconnected: true });
    expect(prisma.emailConnectorCredential.deleteMany).toHaveBeenCalledWith({
      where: { tenantId, connectorId },
    });
    expect(prisma.emailSyncCheckpoint.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { tenantId, connectorId },
        data: expect.objectContaining({
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
        }),
      }),
    );
    expect(prisma.emailSmtpImapProfile.updateMany).not.toHaveBeenCalled();
    expect(prisma.emailSmtpImapProfile).not.toHaveProperty('deleteMany');
    expect(audit.recordEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'email.connector.smtp_imap_disconnected',
        entityId: connectorId,
      }),
    );
  });

  it('stages connector metadata and profile changes in one transaction when reconfiguring', async () => {
    const { service, prisma } = makeService();

    await service.configureConnection(
      validConfig({ connectorId, fromName: 'Updated Sales' }),
      tenantId,
      actor,
    );

    expect(prisma.$transaction).toHaveBeenCalled();
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          id: connectorId,
          lifecycleGeneration: 0,
        }),
        data: expect.objectContaining({
          lifecycle: 'STAGED',
          lifecycleGeneration: { increment: 1 },
        }),
      }),
    );
    expect(prisma.emailSmtpImapProfile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          tenantId_connectorId: { tenantId, connectorId },
        },
        create: expect.objectContaining({ fromName: 'Updated Sales' }),
        update: expect.objectContaining({
          fromName: 'Updated Sales',
          consecutiveReadErrors: 0,
          readPollPaused: false,
        }),
      }),
    );
  });

  it('rotates the existing personal connector when the legacy POST omits connectorId', async () => {
    const { service, prisma, access, prober } = makeService();
    prisma.emailConnector.findFirst.mockResolvedValueOnce({ id: connectorId });

    await expect(
      service.configureConnection(validConfig(), tenantId, actor),
    ).resolves.toEqual({ connectorId });

    expect(access.requireConnectorCapability).toHaveBeenCalledWith(
      actor,
      connectorId,
      'manage',
    );
    expect(prisma.emailConnector.create).not.toHaveBeenCalled();
    expect(prisma.emailSmtpImapProfile.upsert).toHaveBeenCalled();
    expect(
      access.requireConnectorCapability.mock.invocationCallOrder[0],
    ).toBeLessThan(prober.probeSmtp.mock.invocationCallOrder[0]!);
  });

  it('canonicalizes DNS-equivalent hostnames before identity persistence', async () => {
    const { service, prisma } = makeService();

    await service.configureConnection(
      validConfig({
        smtpHost: 'SMTP.Example.COM.',
        imapHost: 'IMAP.Example.COM.',
      }),
      tenantId,
      actor,
    );

    expect(prisma.emailConnector.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          providerTenantId:
            'smtp:smtp.example.com:587|imap:imap.example.com:993',
        }),
      }),
    );
    expect(prisma.emailSmtpImapProfile.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          smtpHost: 'smtp.example.com',
          imapHost: 'imap.example.com',
        }),
      }),
    );
  });

  it('rejects endpoint or authenticated mailbox identity changes before probing', async () => {
    const { service, policy, prisma } = makeService();

    await expect(
      service.configureConnection(
        validConfig({ connectorId, smtpHost: 'smtp2.example.com' }),
        tenantId,
        actor,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'SMTP_IMAP_NATIVE_IDENTITY_IMMUTABLE',
      }),
    });

    expect(policy.resolveForConnection).not.toHaveBeenCalled();
    expect(prisma.emailConnector.updateMany).not.toHaveBeenCalled();
  });

  it('binds a staged legacy placeholder once while preserving its connector id', async () => {
    const { service, access, prisma, connector } = makeService();
    access.requireConnectorCapability.mockResolvedValueOnce({
      ...connector,
      providerTenantId: 'legacy',
      providerSubject: '',
      providerMailboxId:
        'legacy:smtp_imap:33333333-3333-4333-8333-333333333333',
      lifecycle: 'REAUTH_REQUIRED',
      readHealthCode: 'LEGACY_REAUTH_REQUIRED',
      sendHealthCode: 'LEGACY_REAUTH_REQUIRED',
    });

    await expect(
      service.configureConnection(
        validConfig({ connectorId }),
        tenantId,
        actor,
      ),
    ).resolves.toEqual({ connectorId });

    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          providerTenantId:
            'smtp:smtp.example.com:587|imap:imap.example.com:993',
          providerSubject: 'sales@example.com',
          providerMailboxId: 'sales@example.com',
        }),
      }),
    );
    expect(prisma.emailSmtpImapProfile.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ connectorId }),
      }),
    );
  });

  it.each([
    [null, null, false, 'untested'],
    [new Date('2026-07-18T12:00:00Z'), null, false, 'ok'],
    [
      new Date('2026-07-18T12:00:00Z'),
      new Date('2026-07-18T12:01:00Z'),
      false,
      'imap-failing',
    ],
    [null, new Date('2026-07-18T12:01:00Z'), true, 'paused'],
  ])(
    'preserves the legacy health response state %#',
    async (lastReadOkAt, lastReadErrorAt, readPollPaused, state) => {
      const { service, prisma, connector } = makeService();
      prisma.emailConnector.findFirst.mockResolvedValueOnce(connector);
      prisma.emailSmtpImapProfile.findFirst.mockResolvedValueOnce({
        smtpHost: 'smtp.example.com',
        smtpPort: 587,
        smtpSecurityMode: 'STARTTLS_REQUIRED',
        smtpUser: 'sales@example.com',
        imapHost: 'imap.example.com',
        imapPort: 993,
        imapSecurityMode: 'IMPLICIT_TLS',
        imapUser: 'sales@example.com',
        fromName: 'Sales',
        fromEmail: 'sales@example.com',
        lastReadOkAt,
        lastReadErrorAt,
        lastReadErrorCode: null,
        consecutiveReadErrors: readPollPaused ? 10 : 0,
        readPollPaused,
      });

      await expect(
        service.getConnection(tenantId, actor),
      ).resolves.toMatchObject({
        connectorId,
        state,
      });
    },
  );
});
