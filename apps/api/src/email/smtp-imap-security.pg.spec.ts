import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  EmailConnectorOwnership,
  EmailConnectorProvider,
  EmailSmtpSecurityMode,
  PrismaClient,
} from '@prisma/client';
import { encryptEmailCredential } from './email-credential-envelope';
import {
  SMTP_IMAP_CREDENTIAL_PURPOSE,
  SMTP_IMAP_CREDENTIAL_TYPE,
} from './smtp-imap-connector.adapter';

const schemaPath = resolve(__dirname, '../../prisma/schema.prisma');
const migrationPath = resolve(
  __dirname,
  '../../prisma/migrations/20260718050000_smtp_imap_connector/migration.sql',
);

describe('U23 SMTP/IMAP persistence schema', () => {
  const schema = readFileSync(schemaPath, 'utf8');
  const migration = readFileSync(migrationPath, 'utf8');

  it('keeps the new profile secret-free and tied to the connector provider', () => {
    const profile = schema.match(
      /model EmailSmtpImapProfile \{(?<body>[\s\S]*?)\n\}/u,
    )?.groups?.body;

    expect(profile).toBeDefined();
    expect(profile).not.toMatch(/pass(word)?|secret|token/iu);
    expect(profile).toContain(
      '@relation(fields: [tenantId, connectorId, provider], references: [tenantId, id, provider], onDelete: Restrict',
    );
    expect(migration).not.toMatch(
      /"[^"]*(?:pass(?:word)?|secret|token)[^"]*"\s+[A-Z]/iu,
    );
    expect(migration).toContain(
      'CONSTRAINT "email_smtp_imap_profiles_provider_check"',
    );
    expect(migration).toContain('"imapSecurityMode" = \'IMPLICIT_TLS\'');
    expect(migration).toContain('ON DELETE RESTRICT');
    expect(migration).toContain('email_smtp_imap_profiles_preserve_history');
  });
});

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.EMAIL_CONNECTION_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('U23 SMTP/IMAP PostgreSQL security contract', () => {
  let prisma: PrismaClient;
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const userA = randomUUID();
  const userB = randomUUID();

  beforeAll(async () => {
    prisma = new PrismaClient({
      datasources: { db: { url: testPostgresUrl! } },
    });
    await prisma.$connect();
    await prisma.authUser.createMany({
      data: [
        {
          id: userA,
          tenantId: tenantA,
          login: `u23-a-${userA}`,
          displayName: 'U23 A',
        },
        {
          id: userB,
          tenantId: tenantB,
          login: `u23-b-${userB}`,
          displayName: 'U23 B',
        },
      ],
    });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  it('stores personal and organization profiles without any secret column', async () => {
    const personal = await createConnector(prisma, {
      tenantId: tenantA,
      ownership: EmailConnectorOwnership.PERSONAL,
      ownerUserId: userA,
    });
    const organization = await createConnector(prisma, {
      tenantId: tenantA,
      ownership: EmailConnectorOwnership.ORGANIZATION,
    });

    const [personalProfile, organizationProfile] = await Promise.all([
      createProfile(prisma, tenantA, personal.id, 'personal'),
      createProfile(prisma, tenantA, organization.id, 'organization'),
    ]);

    expect(personalProfile.provider).toBe(EmailConnectorProvider.SMTP_IMAP);
    expect(organizationProfile.provider).toBe(EmailConnectorProvider.SMTP_IMAP);
    expect(personalProfile.imapSecurityMode).toBe(
      EmailSmtpSecurityMode.IMPLICIT_TLS,
    );
    expect(organizationProfile.smtpSecurityMode).toBe(
      EmailSmtpSecurityMode.STARTTLS_REQUIRED,
    );

    const columns = await prisma.$queryRaw<Array<{ column_name: string }>>`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'public'
        AND table_name = 'email_smtp_imap_profiles'
      ORDER BY ordinal_position
    `;
    expect(columns.map((column) => column.column_name)).not.toEqual(
      expect.arrayContaining([
        'smtpPass',
        'imapPass',
        'password',
        'secret',
        'accessToken',
        'refreshToken',
      ]),
    );
  });

  it('rejects wrong-provider and cross-tenant profile attachment', async () => {
    const google = await prisma.emailConnector.create({
      data: {
        tenantId: tenantA,
        provider: EmailConnectorProvider.GOOGLE,
        providerTenantId: 'u23-google',
        providerMailboxId: randomUUID(),
        canonicalEmail: `google-${randomUUID()}@example.test`,
        ownership: EmailConnectorOwnership.ORGANIZATION,
      },
    });
    await expect(
      createProfile(prisma, tenantA, google.id, 'wrong-provider'),
    ).rejects.toBeDefined();

    const smtp = await createConnector(prisma, {
      tenantId: tenantA,
      ownership: EmailConnectorOwnership.PERSONAL,
      ownerUserId: userA,
    });
    await expect(
      createProfile(prisma, tenantB, smtp.id, 'cross-tenant'),
    ).rejects.toBeDefined();
  });

  it.each([
    ['invalid SMTP port', { smtpPort: 0 }],
    ['invalid IMAP port', { imapPort: 65536 }],
    ['blank SMTP host', { smtpHost: '   ' }],
    ['blank IMAP user', { imapUser: '\t' }],
    ['negative failure counter', { consecutiveReadErrors: -1 }],
    ['paused without a failure', { readPollPaused: true }],
    [
      'IMAP downgrade mode',
      { imapSecurityMode: EmailSmtpSecurityMode.STARTTLS_REQUIRED },
    ],
  ])('rejects %s', async (_label, override) => {
    const connector = await createConnector(prisma, {
      tenantId: tenantA,
      ownership: EmailConnectorOwnership.ORGANIZATION,
    });
    await expect(
      prisma.emailSmtpImapProfile.create({
        data: {
          ...profileData(tenantA, connector.id, randomUUID()),
          ...override,
        },
      }),
    ).rejects.toBeDefined();
  });

  it('keeps profile history while disconnect erases usable credential custody', async () => {
    const connector = await createConnector(prisma, {
      tenantId: tenantA,
      ownership: EmailConnectorOwnership.PERSONAL,
      ownerUserId: userA,
      credentialGeneration: 1,
      lifecycle: 'ACTIVE',
    });
    await createProfile(prisma, tenantA, connector.id, 'disconnect');
    const secret = 'smtp-and-imap-app-password';
    const keyId = 'u23-pg-current';
    const envelope = encryptEmailCredential(
      { smtpPassword: secret, imapPassword: secret },
      {
        tenantId: tenantA,
        connectorId: connector.id,
        provider: EmailConnectorProvider.SMTP_IMAP,
        credentialType: SMTP_IMAP_CREDENTIAL_TYPE,
        purpose: SMTP_IMAP_CREDENTIAL_PURPOSE,
      },
      {
        currentKeyId: keyId,
        keys: { [keyId]: Buffer.alloc(32, 0x23).toString('base64') },
      },
    );
    await prisma.emailConnectorCredential.create({
      data: {
        tenantId: tenantA,
        connectorId: connector.id,
        credentialType: SMTP_IMAP_CREDENTIAL_TYPE,
        purpose: SMTP_IMAP_CREDENTIAL_PURPOSE,
        envelope,
        keyId,
        generation: 1,
      },
    });
    expect(envelope).not.toContain(secret);

    await prisma.$transaction([
      prisma.emailConnector.update({
        where: { id: connector.id },
        data: {
          lifecycle: 'DISCONNECTED',
          readHealth: 'BLOCKED',
          sendHealth: 'BLOCKED',
          disconnectedAt: new Date(),
          credentialGeneration: { increment: 1 },
          lifecycleGeneration: { increment: 1 },
        },
      }),
      prisma.emailConnectorCredential.deleteMany({
        where: { tenantId: tenantA, connectorId: connector.id },
      }),
    ]);

    await expect(
      prisma.emailConnectorCredential.count({
        where: { tenantId: tenantA, connectorId: connector.id },
      }),
    ).resolves.toBe(0);
    await expect(
      prisma.emailSmtpImapProfile.findUniqueOrThrow({
        where: {
          tenantId_connectorId: {
            tenantId: tenantA,
            connectorId: connector.id,
          },
        },
      }),
    ).resolves.toMatchObject({
      fromEmail: expect.stringMatching(/@example\.test$/u),
    });
    await expect(
      prisma.emailSmtpImapProfile.delete({
        where: {
          tenantId_connectorId: {
            tenantId: tenantA,
            connectorId: connector.id,
          },
        },
      }),
    ).rejects.toBeDefined();
    await expect(
      prisma.emailConnector.delete({ where: { id: connector.id } }),
    ).rejects.toBeDefined();
  });
});

async function createConnector(
  prisma: PrismaClient,
  input: {
    tenantId: string;
    ownership: EmailConnectorOwnership;
    ownerUserId?: string;
    credentialGeneration?: number;
    lifecycle?: 'STAGED' | 'ACTIVE';
  },
) {
  const identity = randomUUID();
  return prisma.emailConnector.create({
    data: {
      tenantId: input.tenantId,
      provider: EmailConnectorProvider.SMTP_IMAP,
      providerTenantId: 'installation-owned',
      providerMailboxId: `smtp-imap:${identity}`,
      canonicalEmail: `${identity}@example.test`,
      ownership: input.ownership,
      personalOwnerUserId:
        input.ownership === EmailConnectorOwnership.PERSONAL
          ? input.ownerUserId
          : null,
      credentialGeneration: input.credentialGeneration ?? 0,
      lifecycle: input.lifecycle ?? 'STAGED',
    },
  });
}

function createProfile(
  prisma: PrismaClient,
  tenantId: string,
  connectorId: string,
  suffix: string,
) {
  return prisma.emailSmtpImapProfile.create({
    data: profileData(tenantId, connectorId, suffix),
  });
}

function profileData(tenantId: string, connectorId: string, suffix: string) {
  return {
    tenantId,
    connectorId,
    provider: EmailConnectorProvider.SMTP_IMAP,
    smtpHost: `smtp-${suffix}.example.test`,
    smtpPort: 587,
    smtpSecurityMode: EmailSmtpSecurityMode.STARTTLS_REQUIRED,
    smtpUser: `smtp-${suffix}@example.test`,
    imapHost: `imap-${suffix}.example.test`,
    imapPort: 993,
    imapSecurityMode: EmailSmtpSecurityMode.IMPLICIT_TLS,
    imapUser: `imap-${suffix}@example.test`,
    fromName: 'U23 sender',
    fromEmail: `sender-${suffix}@example.test`,
  };
}
