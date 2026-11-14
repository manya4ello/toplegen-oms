import { Inject, Injectable, OnModuleInit } from '@nestjs/common';
import { PrismaService } from '../database/prisma.service';
import { decryptEmailCredential } from './email-credential-envelope';
import {
  EMAIL_CREDENTIAL_KEYRING_PROVIDER,
  type EmailCredentialKeyringProvider,
} from './email-credential-vault.service';

interface EmailDatabaseSecurityChecks {
  legacySecretRows: bigint;
  legacyActiveRows: bigint;
  aliasIntegrityBlockers: bigint;
  oauthEscrowRows: bigint;
}

const EMAIL_DATABASE_SECURITY_SQL = `
SELECT
  (
    (SELECT count(*) FROM "email_connections"
      WHERE "accessToken" IS NOT NULL OR "refreshToken" IS NOT NULL)
    +
    (SELECT count(*) FROM "smtp_imap_connections"
      WHERE "smtpPass" IS NOT NULL OR "imapPass" IS NOT NULL)
  )::bigint AS "legacySecretRows",
  (
    (SELECT count(*) FROM "email_connections" WHERE "isActive" = true)
    +
    (SELECT count(*) FROM "smtp_imap_connections" WHERE "isActive" = true)
  )::bigint AS "legacyActiveRows",
  (
    (SELECT count(*)
     FROM "email_connections" legacy
     LEFT JOIN "email_connector_aliases" alias
       ON alias."tenantId" = legacy."tenantId"
      AND alias."aliasValue" = 'gmail:' || legacy."id"::text
      AND alias."kind" = 'LEGACY_GMAIL_ID'
     LEFT JOIN "email_connectors" connector
       ON connector."tenantId" = alias."tenantId"
      AND connector."id" = alias."connectorId"
      AND connector."provider" = 'GOOGLE'
     WHERE alias."id" IS NULL OR connector."id" IS NULL)
    +
    (SELECT count(*)
     FROM "smtp_imap_connections" legacy
     LEFT JOIN "email_connector_aliases" smtp_alias
       ON smtp_alias."tenantId" = legacy."tenantId"
      AND smtp_alias."aliasValue" = 'smtp:' || legacy."id"
      AND smtp_alias."kind" = 'LEGACY_SMTP_USER'
     LEFT JOIN "email_connector_aliases" user_alias
       ON user_alias."tenantId" = legacy."tenantId"
      AND user_alias."aliasValue" = 'smtp-imap:' || legacy."userId"
      AND user_alias."kind" = 'LEGACY_SMTP_IMAP_USER'
     LEFT JOIN "email_connectors" connector
       ON connector."tenantId" = smtp_alias."tenantId"
      AND connector."id" = smtp_alias."connectorId"
      AND connector."provider" = 'SMTP_IMAP'
     WHERE smtp_alias."id" IS NULL OR user_alias."id" IS NULL
        OR smtp_alias."connectorId" <> user_alias."connectorId"
        OR connector."id" IS NULL)
    +
    (SELECT count(*)
     FROM "email_connector_aliases" alias
     LEFT JOIN "email_connectors" connector
       ON connector."tenantId" = alias."tenantId"
      AND connector."id" = alias."connectorId"
     WHERE connector."id" IS NULL)
  )::bigint AS "aliasIntegrityBlockers",
  (
    SELECT count(*) FROM "email_oauth_authorizations"
    WHERE ("status" IN ('PENDING', 'EXCHANGING') AND "expiresAt" <= CURRENT_TIMESTAMP)
       OR ("status" NOT IN ('PENDING', 'EXCHANGING') AND "pkceEnvelope" IS NOT NULL)
       OR ("status" IN ('PENDING', 'EXCHANGING') AND "pkceEnvelope" IS NULL)
       OR (("pkceEnvelope" IS NULL) <> ("pkceKeyId" IS NULL))
  )::bigint AS "oauthEscrowRows"
`;

@Injectable()
export class EmailInstallationSecurityService implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_CREDENTIAL_KEYRING_PROVIDER)
    private readonly keyringProvider: EmailCredentialKeyringProvider,
  ) {}

  async onModuleInit(): Promise<void> {
    if (process.env.DATABASE_AUTO_CONNECT !== 'true') return;
    await this.assertReady();
  }

  async assertReady(): Promise<{
    status: 'ready';
    restoreGeneration: number;
    tenants: number;
    connectors: number;
    activeCredentials: number;
  }> {
    const blockers: string[] = [];
    const restoreGeneration = readRestoreGeneration(blockers);
    const trustedKeyIds = readTrustedKeyIds(this.keyringProvider, blockers);

    const [tenants, states, connectors, credentials, databaseRows] =
      await Promise.all([
        this.prisma.tenant.findMany({ select: { id: true } }),
        this.prisma.emailSecurityState.findMany({
          select: {
            tenantId: true,
            restoreGeneration: true,
            forwardOnlyBoundary: true,
          },
        }),
        this.prisma.emailConnector.findMany({
          select: { id: true, tenantId: true, restoreGeneration: true },
        }),
        this.prisma.emailConnectorCredential.findMany({
          where: { retiredAt: null },
          select: {
            tenantId: true,
            connectorId: true,
            credentialType: true,
            purpose: true,
            envelope: true,
            keyId: true,
            connector: { select: { provider: true } },
          },
        }),
        this.prisma.$queryRawUnsafe<EmailDatabaseSecurityChecks[]>(
          EMAIL_DATABASE_SECURITY_SQL,
        ),
      ]);

    const tenantIds = new Set(tenants.map((tenant) => tenant.id));
    const stateByTenant = new Map(
      states.map((state) => [state.tenantId, state] as const),
    );
    if (
      states.length !== tenants.length ||
      states.some((state) => !tenantIds.has(state.tenantId))
    ) {
      blockers.push('DATABASE_SECURITY_STATE_INCOMPLETE');
    }
    if (
      states.some(
        (state) =>
          state.forwardOnlyBoundary !== 'EMAIL_SECURITY_V1' ||
          state.restoreGeneration !== BigInt(restoreGeneration),
      )
    ) {
      blockers.push('DATABASE_RESTORE_GENERATION_MISMATCH');
    }
    if (
      tenants.some(
        (tenant) =>
          stateByTenant.get(tenant.id)?.restoreGeneration !==
          BigInt(restoreGeneration),
      )
    ) {
      blockers.push('DATABASE_RESTORE_GENERATION_MISMATCH');
    }
    if (
      connectors.some(
        (connector) =>
          connector.restoreGeneration !== BigInt(restoreGeneration),
      )
    ) {
      blockers.push('CONNECTOR_RESTORE_GENERATION_MISMATCH');
    }

    const databaseChecks = databaseRows[0];
    if (!databaseChecks) {
      blockers.push('DATABASE_SECURITY_CHECK_UNAVAILABLE');
    } else {
      if (databaseChecks.legacySecretRows > 0n)
        blockers.push('LEGACY_SECRET_RESIDUE');
      if (databaseChecks.legacyActiveRows > 0n)
        blockers.push('LEGACY_READER_ACTIVE');
      if (databaseChecks.aliasIntegrityBlockers > 0n)
        blockers.push('LEGACY_ALIAS_INTEGRITY');
      if (databaseChecks.oauthEscrowRows > 0n)
        blockers.push('OAUTH_ESCROW_RESIDUE');
    }

    const keyring = safeKeyring(this.keyringProvider, blockers);
    for (const credential of credentials) {
      if (!trustedKeyIds.has(credential.keyId)) {
        blockers.push('CREDENTIAL_KEY_UNTRUSTED');
        continue;
      }
      if (!keyring) continue;
      try {
        decryptEmailCredential(
          credential.envelope,
          {
            tenantId: credential.tenantId,
            connectorId: credential.connectorId,
            provider: credential.connector.provider,
            credentialType: credential.credentialType,
            purpose: credential.purpose,
          },
          keyring,
        );
      } catch {
        blockers.push('CREDENTIAL_UNDECRYPTABLE');
      }
    }

    const uniqueBlockers = [...new Set(blockers)];
    if (uniqueBlockers.length > 0) {
      throw new Error(
        `Email installation security preflight failed: ${uniqueBlockers.join(',')}`,
      );
    }
    return {
      status: 'ready',
      restoreGeneration,
      tenants: tenants.length,
      connectors: connectors.length,
      activeCredentials: credentials.length,
    };
  }
}

export function readExternalEmailRestoreGeneration(): bigint {
  const generation = Number(process.env.EMAIL_RESTORE_GENERATION);
  if (Number.isSafeInteger(generation) && generation >= 1) {
    return BigInt(generation);
  }
  if (process.env.NODE_ENV === 'test') return 1n;
  throw new Error('Email installation continuity is not configured');
}

function readRestoreGeneration(blockers: string[]): number {
  const generation = Number(process.env.EMAIL_RESTORE_GENERATION);
  if (!Number.isSafeInteger(generation) || generation < 1) {
    blockers.push('EXTERNAL_RESTORE_GENERATION_INVALID');
    return 0;
  }
  return generation;
}

function readTrustedKeyIds(
  provider: EmailCredentialKeyringProvider,
  blockers: string[],
): Set<string> {
  try {
    const keyring = provider.getKeyring();
    const previous = JSON.parse(
      process.env.EMAIL_CREDENTIAL_PREVIOUS_KEY_IDS_JSON ?? '',
    ) as unknown;
    if (
      !Array.isArray(previous) ||
      previous.some((keyId) => typeof keyId !== 'string')
    ) {
      throw new Error('invalid');
    }
    return new Set([keyring.currentKeyId, ...previous]);
  } catch {
    blockers.push('CREDENTIAL_CUSTODY_INVALID');
    return new Set();
  }
}

function safeKeyring(
  provider: EmailCredentialKeyringProvider,
  blockers: string[],
) {
  try {
    return provider.getKeyring();
  } catch {
    blockers.push('CREDENTIAL_CUSTODY_INVALID');
    return null;
  }
}
