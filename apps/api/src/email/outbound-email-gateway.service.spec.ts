import { NotFoundException } from '@nestjs/common';
import {
  EmailConnectorHealth,
  EmailConnectorLifecycle,
  EmailConnectorOwnership,
  EmailConnectorProvider,
} from '@prisma/client';
import { createHash } from 'node:crypto';
import { createTransport } from 'nodemailer';
import type { AuthUser } from '../auth/auth.types';
import { EmailConnectorAccessService } from './email-connector-access.service';
import { encryptToken, GmailAdapter } from './gmail.adapter';
import {
  MicrosoftGraphOutboundClient,
  MicrosoftGraphProviderError,
  OutboundEmailGatewayService,
} from './outbound-email-gateway.service';
import {
  classifyOutboundEmailError,
  OutboundEmailGatewayError,
  type OutboundEmailIdentity,
} from './outbound-email.types';

jest.mock('nodemailer', () => ({ createTransport: jest.fn() }));

const TENANT_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '22222222-2222-4222-8222-222222222222';
const GMAIL_ID = '33333333-3333-4333-8333-333333333333';
const SMTP_ID = '44444444-4444-4444-8444-444444444444';
const GOOGLE_CONNECTOR_ID = '55555555-5555-4555-8555-555555555555';
const OTHER_USER_ID = '66666666-6666-4666-8666-666666666666';
const MICROSOFT_CONNECTOR_ID = '88888888-8888-4888-8888-888888888888';
const MICROSOFT_TENANT_ID = '99999999-9999-4999-8999-999999999999';
const SMTP_CONNECTOR_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SECRET = 'outbound-test-secret';

const actor: AuthUser = {
  id: USER_ID,
  tenantId: TENANT_ID,
  login: 'purchaser@example.test',
  displayName: 'Purchaser',
  roles: ['purchaser'],
  permissions: ['email.send'],
};

function gmailRow(overrides: Record<string, unknown> = {}) {
  return {
    id: GMAIL_ID,
    tenantId: TENANT_ID,
    userId: USER_ID,
    accountEmail: 'gmail-sender@example.test',
    displayName: 'Gmail Sender',
    accessToken: encryptToken('access-token', SECRET),
    refreshToken: encryptToken('refresh-token', SECRET),
    tokenExpiresAt: new Date(Date.now() + 3_600_000),
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date('2026-07-12T10:00:00.000Z'),
    ...overrides,
  };
}

function smtpRow(overrides: Record<string, unknown> = {}) {
  return {
    id: SMTP_ID,
    tenantId: TENANT_ID,
    userId: USER_ID,
    smtpHost: 'smtp.example.test',
    smtpPort: 587,
    smtpUser: 'smtp-user',
    smtpPass: 'smtp-password',
    fromName: 'SMTP Sender',
    fromEmail: 'smtp-sender@example.test',
    isActive: true,
    createdAt: new Date(),
    updatedAt: new Date('2026-07-12T10:00:00.000Z'),
    ...overrides,
  };
}

function googleConnector(overrides: Record<string, unknown> = {}) {
  return {
    id: GOOGLE_CONNECTOR_ID,
    tenantId: TENANT_ID,
    provider: EmailConnectorProvider.GOOGLE,
    providerTenantId: '',
    providerSubject: 'google-subject-1',
    providerMailboxId: 'google-subject-1',
    canonicalEmail: 'google-connector@example.test',
    verifiedAliases: [],
    ownership: EmailConnectorOwnership.PERSONAL,
    personalOwnerUserId: USER_ID,
    authorizedByUserId: USER_ID,
    authorizedByLogin: actor.login,
    lifecycle: EmailConnectorLifecycle.ACTIVE,
    readHealth: EmailConnectorHealth.HEALTHY,
    sendHealth: EmailConnectorHealth.HEALTHY,
    readHealthCode: null,
    sendHealthCode: null,
    credentialGeneration: 3,
    lifecycleGeneration: 4,
    restoreGeneration: BigInt(5),
    disconnectedAt: null,
    createdAt: new Date('2026-07-18T10:00:00.000Z'),
    updatedAt: new Date('2026-07-18T10:05:00.000Z'),
    grants: [],
    ...overrides,
  };
}

function microsoftConnector(overrides: Record<string, unknown> = {}) {
  return {
    ...googleConnector(),
    id: MICROSOFT_CONNECTOR_ID,
    provider: EmailConnectorProvider.MICROSOFT,
    providerTenantId: MICROSOFT_TENANT_ID,
    providerSubject: 'microsoft-authorizer-subject',
    providerMailboxId: 'shared-mailbox-resource-id',
    canonicalEmail: 'shared-mailbox@example.test',
    oauthCapability: 'READ_SEND',
    ...overrides,
  };
}

function smtpConnector(overrides: Record<string, unknown> = {}) {
  return {
    ...googleConnector(),
    id: SMTP_CONNECTOR_ID,
    provider: EmailConnectorProvider.SMTP_IMAP,
    providerTenantId: 'smtp:smtp.example.com:587|imap:imap.example.com:993',
    providerSubject: 'smtp-registry@example.test',
    providerMailboxId: 'smtp-registry@example.test',
    canonicalEmail: 'smtp-registry@example.test',
    oauthCapability: null,
    smtpImapProfile: smtpProfile(),
    ...overrides,
  };
}

function smtpProfile(overrides: Record<string, unknown> = {}) {
  return {
    tenantId: TENANT_ID,
    connectorId: SMTP_CONNECTOR_ID,
    provider: EmailConnectorProvider.SMTP_IMAP,
    smtpHost: 'smtp.example.com',
    smtpPort: 587,
    smtpSecurityMode: 'STARTTLS_REQUIRED',
    smtpUser: 'smtp-registry@example.test',
    imapHost: 'imap.example.com',
    imapPort: 993,
    imapSecurityMode: 'IMPLICIT_TLS',
    imapUser: 'smtp-registry@example.test',
    fromName: 'Registry SMTP',
    fromEmail: 'smtp-registry@example.test',
    lastVerifiedAt: new Date('2026-07-18T10:00:00.000Z'),
    lastReadOkAt: null,
    lastReadErrorAt: null,
    lastReadErrorCode: null,
    consecutiveReadErrors: 0,
    readPollPaused: false,
    createdAt: new Date('2026-07-18T10:00:00.000Z'),
    updatedAt: new Date('2026-07-18T10:05:00.000Z'),
    ...overrides,
  };
}

function organizationGrant(overrides: Record<string, unknown> = {}) {
  return {
    id: '77777777-7777-4777-8777-777777777777',
    tenantId: TENANT_ID,
    connectorId: GOOGLE_CONNECTOR_ID,
    userId: USER_ID,
    roleCode: null,
    canRead: true,
    canSend: true,
    canManage: false,
    isActive: true,
    version: 1,
    grantedByUserId: OTHER_USER_ID,
    createdAt: new Date('2026-07-18T10:00:00.000Z'),
    updatedAt: new Date('2026-07-18T10:00:00.000Z'),
    ...overrides,
  };
}

function harness(
  connector: Record<string, unknown> = googleConnector(),
  networkPolicy?: { resolveForConnection: jest.Mock },
  requestContext?: { get: jest.Mock },
) {
  const connectorUpdateMany = jest
    .fn<Promise<{ count: number }>, [Record<string, unknown>]>()
    .mockResolvedValue({ count: 1 });
  const prisma = {
    connectionEnabled: true,
    emailConnection: {
      findMany: jest.fn().mockResolvedValue([gmailRow()]),
      findFirst: jest.fn().mockResolvedValue(gmailRow()),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    smtpImapConnection: {
      findMany: jest.fn().mockResolvedValue([smtpRow()]),
      findFirst: jest.fn().mockResolvedValue(smtpRow()),
    },
    emailConnector: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirst: jest.fn().mockResolvedValue(connector),
      updateMany: connectorUpdateMany,
    },
    emailSmtpImapProfile: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          connector.provider === EmailConnectorProvider.SMTP_IMAP
            ? (connector.smtpImapProfile ?? smtpProfile())
            : null,
        ),
    },
    authUser: {
      findFirst: jest.fn().mockResolvedValue({
        id: USER_ID,
        tenantId: TENANT_ID,
        login: actor.login,
        displayName: actor.displayName,
        avatarUrl: null,
        position: null,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
        principalType: 'human',
        portalCompanyId: null,
        portalRole: null,
        isActive: true,
        authorizationEpoch: 1,
      }),
    },
    authRole: {
      findMany: jest.fn().mockResolvedValue([
        { permissionsJson: actor.permissions },
      ]),
    },
    apiToken: { findFirst: jest.fn().mockResolvedValue({ id: 'token-a' }) },
  };
  const tenant = { getTenantId: jest.fn().mockReturnValue(TENANT_ID) };
  const vault = {
    readCredential: jest
      .fn()
      .mockResolvedValue({ token: 'registry-refresh-token' }),
    writeCredential: jest.fn().mockResolvedValue({ generation: 4 }),
  };
  const access = new EmailConnectorAccessService(prisma as never);
  return {
    prisma,
    vault,
    service: new OutboundEmailGatewayService(
      prisma as never,
      tenant as never,
      access,
      vault as never,
      networkPolicy as never,
      requestContext as never,
    ),
  };
}

function registrySmtpHarness() {
  const networkPolicy = {
    resolveForConnection: jest.fn().mockResolvedValue({
      hostname: 'smtp.example.com',
      port: 587,
      purpose: 'smtp_starttls',
      pinnedAddress: '1.1.1.1',
      family: 4,
      addressClass: 'public',
      tlsServername: 'smtp.example.com',
    }),
  };
  const result = harness(smtpConnector(), networkPolicy);
  result.vault.readCredential.mockResolvedValue({
    version: 1,
    smtpPassword: 'vault-smtp-password',
    imapPassword: 'vault-imap-password',
  });
  return { ...result, networkPolicy };
}

function expectedIdentity(identity: OutboundEmailIdentity) {
  return {
    provider: identity.provider,
    connectionId: identity.connectionId,
    fromEmail: identity.fromEmail,
    displayName: identity.displayName,
    version: identity.version,
    fingerprint: identity.fingerprint,
    ownership: identity.ownership,
    authorizationVersion: identity.authorizationVersion,
    authorizationFingerprint: identity.authorizationFingerprint,
  };
}

describe('OutboundEmailGatewayService', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    process.env.EMAIL_GOOGLE_ENABLED = 'true';
    process.env.EMAIL_MICROSOFT_ENABLED = 'true';
    process.env.EMAIL_SMTP_IMAP_ENABLED = 'true';
    process.env.GOOGLE_CLIENT_ID = 'client-id';
    process.env.GOOGLE_CLIENT_SECRET = 'client-secret';
    process.env.MICROSOFT_CLIENT_ID = 'microsoft-client-id';
    process.env.MICROSOFT_CLIENT_SECRET = 'microsoft-client-secret';
    process.env.MICROSOFT_TENANT_ID = MICROSOFT_TENANT_ID;
    process.env.APP_URL = 'https://delta.example.test';
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  afterAll(() => {
    delete process.env.EMAIL_GOOGLE_ENABLED;
    delete process.env.EMAIL_MICROSOFT_ENABLED;
    delete process.env.EMAIL_SMTP_IMAP_ENABLED;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.MICROSOFT_CLIENT_ID;
    delete process.env.MICROSOFT_CLIENT_SECRET;
    delete process.env.MICROSOFT_TENANT_ID;
    delete process.env.APP_URL;
  });

  it('does not advertise legacy identities in new sender selectors', async () => {
    const { service, prisma } = harness();

    await expect(service.listIdentities(actor)).resolves.toEqual([]);
    expect(prisma.emailConnection.findMany).not.toHaveBeenCalled();
    expect(prisma.smtpImapConnection.findMany).not.toHaveBeenCalled();
  });

  it('keeps legacy rows out of selectors even when their credentials are broken', async () => {
    const { service, prisma } = harness();
    prisma.emailConnection.findMany.mockResolvedValue([gmailRow()]);

    const identities = await service.listIdentities(actor);

    expect(identities).toEqual([]);
  });

  it('rejects a cross-tenant actor before identity lookup', async () => {
    const { service, prisma } = harness();

    await expect(
      service.resolveIdentity(`smtp:${SMTP_ID}`, {
        ...actor,
        tenantId: '55555555-5555-4555-8555-555555555555',
      }),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'ACTOR_TENANT_MISMATCH',
    });
    expect(prisma.smtpImapConnection.findFirst).not.toHaveBeenCalled();
  });

  it('sends through the explicitly selected SMTP identity with the stable Message-ID', async () => {
    const sendMail = jest
      .fn()
      .mockResolvedValue({ messageId: '<provider-id>' });
    jest.mocked(createTransport).mockReturnValue({ sendMail } as never);
    const { service } = registrySmtpHarness();
    const identity = await service.resolveIdentity(
      `smtp:${SMTP_CONNECTOR_ID}`,
      actor,
    );

    const evidence = await service.send(
      {
        identityId: `smtp:${SMTP_CONNECTOR_ID}`,
        expectedIdentity: expectedIdentity(identity),
        to: 'supplier@example.test',
        subject: 'Supplier inquiry',
        bodyText: 'Please quote.',
        rfcMessageId: '<delivery-1@toplegen.local>',
      },
      actor,
    );

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'supplier@example.test',
        messageId: '<delivery-1@toplegen.local>',
      }),
    );
    expect(evidence).toMatchObject({
      provider: 'smtp',
      identityId: `smtp:${SMTP_CONNECTOR_ID}`,
      fromEmail: 'smtp-registry@example.test',
      rfcMessageId: '<delivery-1@toplegen.local>',
      providerMessageId: '<provider-id>',
    });
  });

  it('sends a registry SMTP connector only to the policy-pinned IP with TLS hostname verification', async () => {
    const sendMail = jest
      .fn()
      .mockResolvedValue({ messageId: '<smtp-registry-id>' });
    jest.mocked(createTransport).mockReturnValue({ sendMail } as never);
    const networkPolicy = {
      resolveForConnection: jest.fn().mockResolvedValue({
        hostname: 'smtp.example.com',
        port: 587,
        purpose: 'smtp_starttls',
        pinnedAddress: '1.1.1.1',
        family: 4,
        addressClass: 'public',
        tlsServername: 'smtp.example.com',
      }),
    };
    const { service, vault, prisma } = harness(smtpConnector(), networkPolicy);
    vault.readCredential.mockResolvedValue({
      version: 1,
      smtpPassword: 'vault-smtp-password',
      imapPassword: 'vault-imap-password',
    });
    const identity = await service.resolveIdentity(
      `smtp:${SMTP_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: `smtp:${SMTP_CONNECTOR_ID}`,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Protected SMTP',
          bodyText: 'Please quote.',
          rfcMessageId: '<protected-smtp@toplegen.local>',
        },
        actor,
      ),
    ).resolves.toMatchObject({
      provider: 'smtp',
      identityId: `smtp:${SMTP_CONNECTOR_ID}`,
      providerMessageId: '<smtp-registry-id>',
    });

    expect(vault.readCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: SMTP_CONNECTOR_ID,
        provider: EmailConnectorProvider.SMTP_IMAP,
        credentialType: 'SMTP_IMAP_PASSWORDS',
        purpose: 'mail-access',
      }),
    );
    expect(networkPolicy.resolveForConnection).toHaveBeenCalledWith({
      hostname: 'smtp.example.com',
      port: 587,
      purpose: 'smtp_starttls',
    });
    expect(createTransport).toHaveBeenCalledWith(
      expect.objectContaining({
        host: '1.1.1.1',
        port: 587,
        secure: false,
        requireTLS: true,
        auth: {
          user: 'smtp-registry@example.test',
          pass: 'vault-smtp-password',
        },
        tls: expect.objectContaining({
          servername: 'smtp.example.com',
          minVersion: 'TLSv1.2',
          rejectUnauthorized: true,
        }),
      }),
    );
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { sendHealth: 'HEALTHY', sendHealthCode: null },
      }),
    );
  });

  it('blocks registry SMTP before submission when endpoint policy fails', async () => {
    const networkPolicy = {
      resolveForConnection: jest
        .fn()
        .mockRejectedValue(new Error('private DNS detail')),
    };
    const { service, vault } = harness(smtpConnector(), networkPolicy);
    vault.readCredential.mockResolvedValue({
      version: 1,
      smtpPassword: 'vault-smtp-password',
      imapPassword: 'vault-imap-password',
    });
    const identity = await service.resolveIdentity(
      `smtp:${SMTP_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: `smtp:${SMTP_CONNECTOR_ID}`,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Blocked SMTP',
          bodyText: 'Please quote.',
          rfcMessageId: '<blocked-smtp@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'SMTP_NETWORK_POLICY_BLOCKED',
    });
    expect(createTransport).not.toHaveBeenCalled();
  });

  it('submits immutable attachment bytes and metadata through SMTP', async () => {
    const sendMail = jest
      .fn()
      .mockResolvedValue({ messageId: '<provider-attachment-id>' });
    jest.mocked(createTransport).mockReturnValue({ sendMail } as never);
    const { service } = registrySmtpHarness();
    const identity = await service.resolveIdentity(
      `smtp:${SMTP_CONNECTOR_ID}`,
      actor,
    );
    const pdf = Buffer.from('%PDF-1.7 quotation artifact %%EOF');

    await service.send(
      {
        identityId: `smtp:${SMTP_CONNECTOR_ID}`,
        expectedIdentity: expectedIdentity(identity),
        to: 'customer@example.test',
        subject: 'Approved quotation',
        bodyText: 'Please find the quotation attached.',
        attachments: [
          {
            fileName: 'QT-2026-0001-R1.pdf',
            mimeType: 'application/pdf',
            content: pdf,
            sha256: createHash('sha256').update(pdf).digest('hex'),
          },
        ],
        rfcMessageId: '<quotation-delivery-1@toplegen.local>',
      },
      actor,
    );

    expect(sendMail).toHaveBeenCalledWith(
      expect.objectContaining({
        attachments: [
          expect.objectContaining({
            filename: 'QT-2026-0001-R1.pdf',
            contentType: 'application/pdf',
            content: pdf,
          }),
        ],
      }),
    );
  });

  it('rejects attachment digest drift before provider submission', async () => {
    const { service } = registrySmtpHarness();
    const identity = await service.resolveIdentity(
      `smtp:${SMTP_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: `smtp:${SMTP_CONNECTOR_ID}`,
          expectedIdentity: expectedIdentity(identity),
          to: 'customer@example.test',
          subject: 'Approved quotation',
          bodyText: 'Please find the quotation attached.',
          attachments: [
            {
              fileName: 'quotation.pdf',
              mimeType: 'application/pdf',
              content: Buffer.from('%PDF-1.7'),
              sha256: '0'.repeat(64),
            },
          ],
          rfcMessageId: '<quotation-delivery-drift@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_ATTACHMENT_INVALID',
    });
    expect(createTransport).not.toHaveBeenCalled();
  });

  it('classifies every SMTP exception after sendMail starts as outcome unknown', async () => {
    const sendMail = jest
      .fn()
      .mockRejectedValue(
        new Error('535 auth failed for secret-user@example.com:super-secret'),
      );
    jest.mocked(createTransport).mockReturnValue({ sendMail } as never);
    const { service } = registrySmtpHarness();
    const identity = await service.resolveIdentity(
      `smtp:${SMTP_CONNECTOR_ID}`,
      actor,
    );

    const request = service.send(
      {
        identityId: `smtp:${SMTP_CONNECTOR_ID}`,
        expectedIdentity: expectedIdentity(identity),
        to: 'supplier@example.test',
        subject: 'Supplier inquiry',
        bodyText: 'Please quote.',
        rfcMessageId: '<delivery-2@toplegen.local>',
      },
      actor,
    );

    await expect(request).rejects.toMatchObject({
      phase: 'outcome_unknown',
      code: 'SMTP_SEND_OUTCOME_UNKNOWN',
      message: 'SMTP submission outcome is unknown; do not retry automatically',
    });
    await request.catch((error: unknown) => {
      expect(classifyOutboundEmailError(error)).toBe('outcome_unknown');
    });
  });

  it('never claims SMTP non-delivery without an authoritative lookup', async () => {
    const { service } = registrySmtpHarness();

    await expect(
      service.findSentByMessageId(
        `smtp:${SMTP_CONNECTOR_ID}`,
        '<delivery-3@toplegen.local>',
        actor,
      ),
    ).resolves.toEqual({ status: 'unknown', providerMessageId: null });
  });

  it('resolves a personal Google registry identity only for its human owner', async () => {
    const { service, prisma } = harness();

    await expect(
      service.resolveIdentity(`google:${GOOGLE_CONNECTOR_ID}`, actor),
    ).resolves.toMatchObject({
      id: `google:${GOOGLE_CONNECTOR_ID}`,
      provider: 'gmail',
      connectionId: GOOGLE_CONNECTOR_ID,
      actorUserId: USER_ID,
      fromEmail: 'google-connector@example.test',
      version: '3:4:5:2026-07-18T10:05:00.000Z',
      ready: true,
    });

    prisma.emailConnector.findFirst.mockResolvedValue(
      googleConnector({ personalOwnerUserId: OTHER_USER_ID }),
    );
    await expect(
      service.resolveIdentity(`google:${GOOGLE_CONNECTOR_ID}`, actor),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_IDENTITY_NOT_FOUND',
    });
  });

  it('enforces current organization send grants when listing and resolving Google identities', async () => {
    const allowed = googleConnector({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [organizationGrant()],
    });
    const denied = googleConnector({
      id: '88888888-8888-4888-8888-888888888888',
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [organizationGrant({ canSend: false })],
    });
    const { service, prisma } = harness(allowed);
    prisma.emailConnector.findMany.mockResolvedValue([allowed, denied]);

    const identities = await service.listIdentities(actor);

    expect(identities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: `google:${GOOGLE_CONNECTOR_ID}` }),
      ]),
    );
    expect(identities).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: `google:${denied.id}` }),
      ]),
    );

    prisma.emailConnector.findFirst.mockResolvedValue(denied);
    await expect(
      service.resolveIdentity(`google:${denied.id}`, actor),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_IDENTITY_NOT_AUTHORIZED',
    });
  });

  it('rejects a stale expected Google registry identity before vault or provider access', async () => {
    const refresh = jest
      .spyOn(GmailAdapter.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-access-token',
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    const providerSend = jest
      .spyOn(GmailAdapter.prototype, 'sendEmail')
      .mockResolvedValue({ messageId: 'gmail-provider-id' });
    const { service, vault } = harness();
    const identity = await service.resolveIdentity(
      `google:${GOOGLE_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: {
            ...expectedIdentity(identity),
            fingerprint: '0'.repeat(64),
          },
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<google-stale@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_IDENTITY_CHANGED',
    });
    expect(vault.readCredential).not.toHaveBeenCalled();
    expect(refresh).not.toHaveBeenCalled();
    expect(providerSend).not.toHaveBeenCalled();
  });

  it('fences a session authorization epoch change before vault or provider access', async () => {
    const requestContext = {
      get: jest.fn().mockReturnValue({
        auth: {
          source: 'session',
          sessionId: 'session-a',
          authorizationEpoch: 1,
        },
      }),
    };
    const { service, prisma, vault } = harness(
      googleConnector(),
      undefined,
      requestContext,
    );
    const identity = await service.resolveIdentity(
      `google:${GOOGLE_CONNECTOR_ID}`,
      actor,
    );
    prisma.authUser.findFirst.mockResolvedValue({
      isActive: true,
      authorizationEpoch: 2,
    });

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<epoch-fenced@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_ACTOR_AUTHORIZATION_CHANGED',
    });
    expect(vault.readCredential).not.toHaveBeenCalled();
  });

  it('reloads background actor roles and permissions before provider access', async () => {
    const allowed = googleConnector({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [organizationGrant()],
    });
    const { service, prisma, vault } = harness(allowed);
    const identity = await service.resolveIdentity(
      `google:${GOOGLE_CONNECTOR_ID}`,
      actor,
    );
    prisma.authRole.findMany.mockResolvedValue([{ permissionsJson: [] }]);

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<background-role-fenced@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({ phase: 'before_submission' });
    expect(vault.readCredential).not.toHaveBeenCalled();
  });

  it('rejects a request principal bound to a different actor', async () => {
    const requestContext = {
      get: jest.fn().mockReturnValue({
        auth: {
          source: 'api_token',
          actorUserId: OTHER_USER_ID,
          tokenId: 'token-a',
        },
      }),
    };
    const { service, vault } = harness(
      googleConnector(),
      undefined,
      requestContext,
    );

    await expect(
      service.send(
        {
          identityId: `google:${GOOGLE_CONNECTOR_ID}`,
          expectedIdentity: {
            provider: 'gmail',
            connectionId: GOOGLE_CONNECTOR_ID,
            fromEmail: 'google-connector@example.test',
            displayName: null,
            version: 'untrusted',
            fingerprint: '0'.repeat(64),
            ownership: 'personal',
            authorizationVersion: 'untrusted',
            authorizationFingerprint: '0'.repeat(64),
          },
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<principal-mismatch@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_ACTOR_AUTHORIZATION_CHANGED',
    });
    expect(vault.readCredential).not.toHaveBeenCalled();
  });

  it('fences a revoked organization grant between resolution and provider access', async () => {
    const allowed = googleConnector({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [organizationGrant()],
    });
    const revoked = googleConnector({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [organizationGrant({ isActive: false })],
    });
    const refresh = jest
      .spyOn(GmailAdapter.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-access-token',
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    const providerSend = jest.spyOn(GmailAdapter.prototype, 'sendEmail');
    const { service, prisma, vault } = harness(allowed);
    prisma.emailConnector.findFirst
      .mockResolvedValueOnce(allowed)
      .mockResolvedValueOnce(allowed)
      .mockResolvedValueOnce(revoked);
    const identity = await service.resolveIdentity(
      `google:${GOOGLE_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<google-revoked@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_IDENTITY_NOT_AUTHORIZED',
    });
    expect(vault.readCredential).toHaveBeenCalledTimes(1);
    expect(refresh).not.toHaveBeenCalled();
    expect(providerSend).not.toHaveBeenCalled();
  });

  it('fences lifecycle or credential generation drift before provider access', async () => {
    const current = googleConnector();
    const changed = googleConnector({
      credentialGeneration: 4,
      lifecycleGeneration: 5,
    });
    const refresh = jest.spyOn(GmailAdapter.prototype, 'refreshAccessToken');
    const providerSend = jest.spyOn(GmailAdapter.prototype, 'sendEmail');
    const { service, prisma } = harness(current);
    prisma.emailConnector.findFirst
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(changed);
    const identity = await service.resolveIdentity(
      `google:${GOOGLE_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<google-generation@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_IDENTITY_CHANGED',
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(providerSend).not.toHaveBeenCalled();
  });

  it('sends Google registry mail with attachments and performs sent evidence lookup', async () => {
    const refresh = jest
      .spyOn(GmailAdapter.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-access-token',
        expiresAt: new Date(Date.now() + 3_600_000),
      });
    const providerSend = jest
      .spyOn(GmailAdapter.prototype, 'sendEmail')
      .mockResolvedValue({ messageId: 'gmail-provider-id' });
    const providerLookup = jest
      .spyOn(GmailAdapter.prototype, 'findSentByMessageId')
      .mockResolvedValue({ messageId: 'gmail-provider-id' });
    const { service, vault, prisma } = harness();
    const identity = await service.resolveIdentity(
      `google:${GOOGLE_CONNECTOR_ID}`,
      actor,
    );
    const attachment = Buffer.from('immutable quotation bytes');

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          attachments: [
            {
              fileName: 'inquiry.pdf',
              mimeType: 'application/pdf',
              content: attachment,
              sha256: createHash('sha256').update(attachment).digest('hex'),
            },
          ],
          rfcMessageId: '<google-send@toplegen.local>',
        },
        actor,
      ),
    ).resolves.toMatchObject({
      provider: 'gmail',
      identityId: `google:${GOOGLE_CONNECTOR_ID}`,
      fromEmail: 'google-connector@example.test',
      rfcMessageId: '<google-send@toplegen.local>',
      providerMessageId: 'gmail-provider-id',
    });
    expect(providerSend).toHaveBeenCalledWith(
      'supplier@example.test',
      'Supplier inquiry',
      expect.any(String),
      expect.objectContaining({
        messageId: '<google-send@toplegen.local>',
        attachments: [
          expect.objectContaining({
            filename: 'inquiry.pdf',
            contentBase64: attachment.toString('base64'),
          }),
        ],
      }),
    );

    await expect(
      service.findSentByMessageId(
        identity.id,
        '<google-send@toplegen.local>',
        actor,
      ),
    ).resolves.toEqual({
      status: 'confirmed_delivered',
      providerMessageId: 'gmail-provider-id',
    });
    expect(vault.readCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: GOOGLE_CONNECTOR_ID,
        credentialType: 'oauth_token',
        purpose: 'refresh_token',
        expectedCredentialGeneration: 3,
        expectedRestoreGeneration: BigInt(5),
      }),
    );
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(providerLookup).toHaveBeenCalledWith('<google-send@toplegen.local>');
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { sendHealth: 'HEALTHY', sendHealthCode: null },
      }),
    );
  });

  it('fails closed on a missing or revoked Google refresh credential', async () => {
    const refresh = jest.spyOn(GmailAdapter.prototype, 'refreshAccessToken');
    const providerSend = jest.spyOn(GmailAdapter.prototype, 'sendEmail');
    const { service, vault } = harness();
    const identity = await service.resolveIdentity(
      `google:${GOOGLE_CONNECTOR_ID}`,
      actor,
    );
    vault.readCredential.mockRejectedValue(
      new NotFoundException('Email credential not found'),
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<google-missing-credential@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_CREDENTIALS_INVALID',
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(providerSend).not.toHaveBeenCalled();
  });

  it('keeps Google submission exceptions outcome-unknown and never retries', async () => {
    jest.spyOn(GmailAdapter.prototype, 'refreshAccessToken').mockResolvedValue({
      accessToken: 'ephemeral-access-token',
      expiresAt: new Date(Date.now() + 3_600_000),
    });
    const providerSend = jest
      .spyOn(GmailAdapter.prototype, 'sendEmail')
      .mockRejectedValue(new Error('connection reset after submit'));
    const { service, prisma } = harness();
    const identity = await service.resolveIdentity(
      `google:${GOOGLE_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<google-unknown@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'outcome_unknown',
      code: 'GMAIL_SEND_OUTCOME_UNKNOWN',
    });
    expect(providerSend).toHaveBeenCalledTimes(1);
    expect(prisma.emailConnector.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: {
          sendHealth: 'DEGRADED',
          sendHealthCode: 'GMAIL_SEND_OUTCOME_UNKNOWN',
        },
      }),
    );
  });

  it('lists Microsoft as a distinct personal connector identity', async () => {
    const connector = microsoftConnector({
      providerMailboxId: 'personal-mailbox-resource-id',
      canonicalEmail: 'personal-mailbox@example.test',
    });
    const { service, prisma } = harness(connector);
    prisma.emailConnector.findMany.mockResolvedValue([connector]);

    await expect(service.listIdentities(actor)).resolves.toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: `microsoft:${MICROSOFT_CONNECTOR_ID}`,
          provider: 'microsoft',
          connectionId: MICROSOFT_CONNECTOR_ID,
          fromEmail: 'personal-mailbox@example.test',
          ready: true,
        }),
      ]),
    );
  });

  it('keeps one organization Microsoft reservation stable across authorized resolvers', async () => {
    const connector = microsoftConnector({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [
        organizationGrant({
          connectorId: MICROSOFT_CONNECTOR_ID,
          userId: null,
          roleCode: 'purchaser',
        }),
      ],
    });
    const { service } = harness(connector);
    const first = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );
    const replacementResolver = { ...actor, id: OTHER_USER_ID };

    const second = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      replacementResolver,
    );

    expect(second).toMatchObject({
      id: first.id,
      version: first.version,
      fingerprint: first.fingerprint,
      actorUserId: OTHER_USER_ID,
    });
  });

  it('sends from the exact shared Microsoft mailbox only with a current grant', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: null,
      });
    const providerSend = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'sendMail')
      .mockResolvedValue({ messageId: null });
    const connector = microsoftConnector({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [organizationGrant({ connectorId: MICROSOFT_CONNECTOR_ID })],
    });
    const { service } = harness(connector);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );

    await service.send(
      {
        identityId: identity.id,
        expectedIdentity: expectedIdentity(identity),
        to: 'supplier@example.test',
        subject: 'Shared mailbox inquiry',
        bodyText: 'Please quote.',
        rfcMessageId: '<microsoft-shared@toplegen.local>',
      },
      actor,
    );

    expect(providerSend).toHaveBeenCalledTimes(1);
    const [, targetMailboxId, mimeBase64] = providerSend.mock.calls[0]!;
    expect(targetMailboxId).toBe('shared-mailbox-resource-id');
    expect(Buffer.from(mimeBase64, 'base64').toString('utf8')).toContain(
      'From: shared-mailbox@example.test',
    );
  });

  it('sends Microsoft personal mail through the exact target mailbox with stable MIME evidence', async () => {
    const refresh = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: null,
      });
    const providerSend = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'sendMail')
      .mockResolvedValue({ messageId: null });
    const connector = microsoftConnector({
      providerMailboxId: 'personal-mailbox-resource-id',
      canonicalEmail: 'personal-mailbox@example.test',
    });
    const { service, vault } = harness(connector);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );
    const attachment = Buffer.from('immutable graph attachment');

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Microsoft supplier inquiry',
          bodyText: 'Please quote.',
          attachments: [
            {
              fileName: "O'Reilly (final)*!.pdf",
              mimeType: 'application/pdf',
              content: attachment,
              sha256: createHash('sha256').update(attachment).digest('hex'),
            },
          ],
          rfcMessageId: '<microsoft-send@toplegen.local>',
        },
        actor,
      ),
    ).resolves.toMatchObject({
      provider: 'microsoft',
      identityId: `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      fromEmail: 'personal-mailbox@example.test',
      rfcMessageId: '<microsoft-send@toplegen.local>',
      providerMessageId: null,
    });

    expect(vault.readCredential).toHaveBeenCalledWith(
      expect.objectContaining({
        connectorId: MICROSOFT_CONNECTOR_ID,
        provider: EmailConnectorProvider.MICROSOFT,
        expectedCredentialGeneration: 3,
        expectedRestoreGeneration: BigInt(5),
      }),
    );
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(providerSend).toHaveBeenCalledTimes(1);
    const [accessToken, targetMailboxId, mimeBase64] =
      providerSend.mock.calls[0]!;
    expect(accessToken).toBe('ephemeral-graph-access-token');
    expect(targetMailboxId).toBe('personal-mailbox-resource-id');
    const mime = Buffer.from(mimeBase64, 'base64').toString('utf8');
    expect(mime).toContain('Message-ID: <microsoft-send@toplegen.local>');
    expect(mime).toContain('From: personal-mailbox@example.test');
    expect(mime).toContain('To: supplier@example.test');
    expect(mime).toContain(
      "filename*=UTF-8''O%27Reilly%20%28final%29%2A%21.pdf",
    );
    expect(mime).toContain(attachment.toString('base64'));
  });

  it('fences a changed Microsoft connector before Graph submission', async () => {
    const current = microsoftConnector({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [organizationGrant({ connectorId: MICROSOFT_CONNECTOR_ID })],
    });
    const changed = microsoftConnector({
      ...current,
      providerMailboxId: 'different-mailbox-resource-id',
    });
    const refresh = jest.spyOn(
      MicrosoftGraphOutboundClient.prototype,
      'refreshAccessToken',
    );
    const providerSend = jest.spyOn(
      MicrosoftGraphOutboundClient.prototype,
      'sendMail',
    );
    const { service, prisma } = harness(current);
    prisma.emailConnector.findFirst
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(current)
      .mockResolvedValueOnce(changed);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<microsoft-generation@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_IDENTITY_CHANGED',
    });
    expect(refresh).not.toHaveBeenCalled();
    expect(providerSend).not.toHaveBeenCalled();
  });

  it('persists a replacement Microsoft refresh token with generation CAS before send', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: 'rotated-refresh-token',
      });
    const providerSend = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'sendMail')
      .mockResolvedValue({ messageId: null });
    const connector = microsoftConnector();
    const rotated = microsoftConnector({ credentialGeneration: 4 });
    const { service, prisma, vault } = harness(connector);
    prisma.emailConnector.findFirst
      .mockResolvedValueOnce(connector)
      .mockResolvedValueOnce(connector)
      .mockResolvedValueOnce(connector)
      .mockResolvedValueOnce(rotated);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );

    await service.send(
      {
        identityId: identity.id,
        expectedIdentity: expectedIdentity(identity),
        to: 'supplier@example.test',
        subject: 'Supplier inquiry',
        bodyText: 'Please quote.',
        rfcMessageId: '<microsoft-rotation@toplegen.local>',
      },
      actor,
    );

    expect(vault.writeCredential).toHaveBeenCalledWith({
      tenantId: TENANT_ID,
      connectorId: MICROSOFT_CONNECTOR_ID,
      credentialType: 'oauth_token',
      purpose: 'refresh_token',
      expectedConnectorGeneration: 3,
      expectedRestoreGeneration: BigInt(5),
      value: { token: 'rotated-refresh-token' },
    });
    expect(providerSend).toHaveBeenCalledTimes(1);
    expect(
      prisma.emailConnector.updateMany.mock.calls.at(-1)?.[0],
    ).toMatchObject({
      where: {
        tenantId: TENANT_ID,
        id: MICROSOFT_CONNECTOR_ID,
        provider: EmailConnectorProvider.MICROSOFT,
        credentialGeneration: 4,
        lifecycleGeneration: 4,
        restoreGeneration: BigInt(5),
      },
      data: {
        sendHealth: 'HEALTHY',
        sendHealthCode: null,
      },
    });
  });

  it('marks Microsoft reauthorization required before send on conditional-access token failure', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockRejectedValue(
        new MicrosoftGraphProviderError(400, 'interaction_required', null),
      );
    const providerSend = jest.spyOn(
      MicrosoftGraphOutboundClient.prototype,
      'sendMail',
    );
    const connector = microsoftConnector();
    const { service, prisma } = harness(connector);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<microsoft-conditional-access@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'MICROSOFT_REAUTH_REQUIRED',
    });
    expect(providerSend).not.toHaveBeenCalled();
    const reauthUpdate = prisma.emailConnector.updateMany.mock.calls[0]?.[0] as
      | {
          where: Record<string, unknown>;
          data: Record<string, unknown>;
        }
      | undefined;
    expect(reauthUpdate).toMatchObject({
      where: {
        id: MICROSOFT_CONNECTOR_ID,
        credentialGeneration: 3,
        lifecycleGeneration: 4,
        restoreGeneration: BigInt(5),
      },
      data: { lifecycle: 'REAUTH_REQUIRED' },
    });
  });

  it('marks a personal Microsoft connector reauthorization-required on a deterministic sendMail 401', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: null,
      });
    const providerSend = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'sendMail')
      .mockRejectedValue(
        new MicrosoftGraphProviderError(
          401,
          'InvalidAuthenticationToken',
          null,
        ),
      );
    const connector = microsoftConnector({
      ownership: EmailConnectorOwnership.PERSONAL,
      personalOwnerUserId: actor.id,
      providerMailboxId: 'personal-mailbox-resource-id',
      canonicalEmail: 'personal-mailbox@example.test',
    });
    const { service, prisma } = harness(connector);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<microsoft-send-reauth@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'MICROSOFT_REAUTH_REQUIRED',
    });
    expect(providerSend).toHaveBeenCalledTimes(1);
    expect(
      prisma.emailConnector.updateMany.mock.calls.at(-1)?.[0],
    ).toMatchObject({
      where: {
        id: MICROSOFT_CONNECTOR_ID,
        credentialGeneration: 3,
        lifecycleGeneration: 4,
        restoreGeneration: BigInt(5),
      },
      data: {
        lifecycle: 'REAUTH_REQUIRED',
        sendHealthCode: 'MICROSOFT_REAUTH_REQUIRED',
      },
    });
  });

  it('reports shared Exchange Send As denial as a known manual-action failure', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: null,
      });
    const providerSend = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'sendMail')
      .mockRejectedValue(
        new MicrosoftGraphProviderError(403, 'ErrorSendAsDenied', null),
      );
    const connector = microsoftConnector({
      ownership: EmailConnectorOwnership.ORGANIZATION,
      personalOwnerUserId: null,
      grants: [organizationGrant({ connectorId: MICROSOFT_CONNECTOR_ID })],
    });
    const { service, prisma } = harness(connector);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Shared mailbox inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<microsoft-shared-denied@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'MICROSOFT_SHARED_MAILBOX_PERMISSION_REQUIRED',
      message:
        'Microsoft 365 rejected the shared mailbox send; an administrator must verify Exchange Send As or Send on Behalf permission',
    });
    expect(providerSend).toHaveBeenCalledTimes(1);
    expect(
      prisma.emailConnector.updateMany.mock.calls.at(-1)?.[0],
    ).toMatchObject({
      data: {
        sendHealth: 'BLOCKED',
        sendHealthCode: 'MICROSOFT_SHARED_MAILBOX_PERMISSION_REQUIRED',
      },
    });
  });

  it('treats a deterministic Microsoft 503 response as a known provider refusal', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: null,
      });
    const providerSend = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'sendMail')
      .mockRejectedValue(
        new MicrosoftGraphProviderError(503, 'service_unavailable', '1'),
      );
    const connector = microsoftConnector();
    const { service } = harness(connector);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<microsoft-unknown@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'before_submission',
      code: 'MICROSOFT_SEND_PROVIDER_REJECTED',
    });
    expect(providerSend).toHaveBeenCalledTimes(1);
  });

  it('keeps only a Microsoft transport exception after POST outcome-unknown and never retries', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: null,
      });
    const providerSend = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'sendMail')
      .mockRejectedValue(new TypeError('fetch failed'));
    const connector = microsoftConnector();
    const { service } = harness(connector);
    const identity = await service.resolveIdentity(
      `microsoft:${MICROSOFT_CONNECTOR_ID}`,
      actor,
    );

    await expect(
      service.send(
        {
          identityId: identity.id,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<microsoft-network-unknown@toplegen.local>',
        },
        actor,
      ),
    ).rejects.toMatchObject({
      phase: 'outcome_unknown',
      code: 'MICROSOFT_SEND_OUTCOME_UNKNOWN',
    });
    expect(providerSend).toHaveBeenCalledTimes(1);
  });

  it('looks up Microsoft Sent Items through the saved connector target', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: null,
      });
    const providerLookup = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'findSentByMessageId')
      .mockResolvedValue({ messageId: 'graph-message-id' });
    const connector = microsoftConnector();
    const { service } = harness(connector);

    await expect(
      service.findSentByMessageId(
        `microsoft:${MICROSOFT_CONNECTOR_ID}`,
        '<microsoft-lookup@toplegen.local>',
        actor,
      ),
    ).resolves.toEqual({
      status: 'confirmed_delivered',
      providerMessageId: 'graph-message-id',
    });
    expect(providerLookup).toHaveBeenCalledWith(
      'ephemeral-graph-access-token',
      'shared-mailbox-resource-id',
      '<microsoft-lookup@toplegen.local>',
    );
  });

  it('keeps an empty Microsoft Sent Items settlement window unknown without resending', async () => {
    jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'refreshAccessToken')
      .mockResolvedValue({
        accessToken: 'ephemeral-graph-access-token',
        replacementRefreshToken: null,
      });
    const providerLookup = jest
      .spyOn(MicrosoftGraphOutboundClient.prototype, 'findSentByMessageId')
      .mockResolvedValue(null);
    const providerSend = jest.spyOn(
      MicrosoftGraphOutboundClient.prototype,
      'sendMail',
    );
    const connector = microsoftConnector();
    const { service } = harness(connector);

    await expect(
      service.findSentByMessageId(
        `microsoft:${MICROSOFT_CONNECTOR_ID}`,
        '<microsoft-unsettled@toplegen.local>',
        actor,
      ),
    ).resolves.toEqual({
      status: 'unknown',
      providerMessageId: null,
    });
    expect(providerLookup).toHaveBeenCalledTimes(1);
    expect(providerSend).not.toHaveBeenCalled();
  });

  it('polls bounded Microsoft Sent Items empties until the submitted message appears', async () => {
    const wait = jest.fn().mockResolvedValue(undefined);
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ value: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ value: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ value: [{ id: 'graph-message-id' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const client = new MicrosoftGraphOutboundClient({
      tenantId: MICROSOFT_TENANT_ID,
      clientId: 'microsoft-client-id',
      clientSecret: 'microsoft-client-secret',
      refreshToken: 'registry-refresh-token',
      wait,
    });

    await expect(
      client.findSentByMessageId(
        'ephemeral-access-token',
        'shared-mailbox-resource-id',
        '<microsoft-eventual@toplegen.local>',
      ),
    ).resolves.toEqual({ messageId: 'graph-message-id' });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[500], [1_500]]);
  });

  it('ends a permanently empty Microsoft settlement window without proving non-delivery', async () => {
    const wait = jest.fn().mockResolvedValue(undefined);
    const fetchMock = jest.spyOn(global, 'fetch');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      fetchMock.mockResolvedValueOnce(
        new Response(JSON.stringify({ value: [] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    }
    const client = new MicrosoftGraphOutboundClient({
      tenantId: MICROSOFT_TENANT_ID,
      clientId: 'microsoft-client-id',
      clientSecret: 'microsoft-client-secret',
      refreshToken: 'registry-refresh-token',
      wait,
    });

    await expect(
      client.findSentByMessageId(
        'ephemeral-access-token',
        'shared-mailbox-resource-id',
        '<microsoft-unsettled-empty@toplegen.local>',
      ),
    ).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(wait.mock.calls).toEqual([[500], [1_500]]);
  });

  it('retries only a throttled Microsoft lookup using bounded Retry-After', async () => {
    const wait = jest.fn().mockResolvedValue(undefined);
    const fetchMock = jest
      .spyOn(global, 'fetch')
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ error: { code: 'TooManyRequests' } }), {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '2' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(JSON.stringify({ value: [{ id: 'graph-message-id' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      );
    const client = new MicrosoftGraphOutboundClient({
      tenantId: MICROSOFT_TENANT_ID,
      clientId: 'microsoft-client-id',
      clientSecret: 'microsoft-client-secret',
      refreshToken: 'registry-refresh-token',
      wait,
    });

    await expect(
      client.findSentByMessageId(
        'ephemeral-access-token',
        'shared-mailbox-resource-id',
        '<microsoft-throttle@toplegen.local>',
      ),
    ).resolves.toEqual({ messageId: 'graph-message-id' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(wait).toHaveBeenCalledTimes(1);
    expect(wait).toHaveBeenCalledWith(2_000);
  });

  it('fails closed when Microsoft refresh omits the replacement token', async () => {
    jest.spyOn(global, 'fetch').mockResolvedValueOnce(
      new Response(
        JSON.stringify({
          access_token: 'ephemeral-access-token',
          token_type: 'Bearer',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
    );
    const client = new MicrosoftGraphOutboundClient({
      tenantId: MICROSOFT_TENANT_ID,
      clientId: 'microsoft-client-id',
      clientSecret: 'microsoft-client-secret',
      refreshToken: 'registry-refresh-token',
    });

    await expect(client.refreshAccessToken()).rejects.toMatchObject({
      status: 200,
      providerCode: 'invalid_token_response',
    });
  });

  it('fails before provider submission when the identity changes after reservation', async () => {
    const { service, prisma } = registrySmtpHarness();
    prisma.emailConnector.findFirst
      .mockResolvedValueOnce(smtpConnector())
      .mockResolvedValueOnce(
        smtpConnector({
          updatedAt: new Date('2026-07-18T10:10:00.000Z'),
        }),
      );
    const reservedIdentity = await service.resolveIdentity(
      `smtp:${SMTP_CONNECTOR_ID}`,
      actor,
    );

    const error = await service
      .send(
        {
          identityId: `smtp:${SMTP_CONNECTOR_ID}`,
          expectedIdentity: expectedIdentity(reservedIdentity),
          to: 'supplier@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<delivery-race@toplegen.local>',
        },
        actor,
      )
      .catch((value: unknown) => value);

    expect(error).toMatchObject({
      phase: 'before_submission',
      code: 'EMAIL_IDENTITY_CHANGED',
    });
    expect(classifyOutboundEmailError(error)).toBe('before_submission');
    expect(createTransport).not.toHaveBeenCalled();
  });

  it('classifies malformed commands before provider submission', async () => {
    const { service } = registrySmtpHarness();
    const identity = await service.resolveIdentity(
      `smtp:${SMTP_CONNECTOR_ID}`,
      actor,
    );
    const error = await service
      .send(
        {
          identityId: `smtp:${SMTP_CONNECTOR_ID}`,
          expectedIdentity: expectedIdentity(identity),
          to: 'supplier@example.test\r\nBcc: attacker@example.test',
          subject: 'Supplier inquiry',
          bodyText: 'Please quote.',
          rfcMessageId: '<delivery-4@toplegen.local>',
        },
        actor,
      )
      .catch((value: unknown) => value);

    expect(error).toBeInstanceOf(OutboundEmailGatewayError);
    expect(classifyOutboundEmailError(error)).toBe('before_submission');
    expect(createTransport).not.toHaveBeenCalled();
  });
});
