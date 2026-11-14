import {
  BadRequestException,
  ConflictException,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import type { EmailConnectorProvider } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  decryptEmailCredential,
  encryptEmailCredential,
  type EmailCredentialKeyring,
} from './email-credential-envelope';

export const EMAIL_CREDENTIAL_KEYRING_PROVIDER = Symbol(
  'EMAIL_CREDENTIAL_KEYRING_PROVIDER',
);

export interface EmailCredentialKeyringProvider {
  getKeyring(): EmailCredentialKeyring;
}

export interface WriteEmailCredentialInput {
  tenantId: string;
  connectorId: string;
  credentialType: string;
  purpose: string;
  expectedConnectorGeneration: number;
  expectedRestoreGeneration: bigint;
  value: unknown;
  expiresAt?: Date | null;
}

export interface EmailCredentialSetItem {
  credentialType: string;
  purpose: string;
  value: unknown;
  expiresAt?: Date | null;
}

export interface WriteEmailCredentialSetInput {
  tenantId: string;
  connectorId: string;
  expectedConnectorGeneration: number;
  expectedRestoreGeneration: bigint;
  credentials: readonly EmailCredentialSetItem[];
}

export interface ReadEmailCredentialInput {
  tenantId: string;
  connectorId: string;
  provider: EmailConnectorProvider;
  credentialType: string;
  purpose: string;
  expectedCredentialGeneration: number;
  expectedRestoreGeneration: bigint;
}

@Injectable()
export class EmailCredentialVaultService {
  constructor(
    private readonly prisma: PrismaService,
    @Inject(EMAIL_CREDENTIAL_KEYRING_PROVIDER)
    private readonly keyringProvider: EmailCredentialKeyringProvider,
  ) {}

  async writeCredential(input: WriteEmailCredentialInput) {
    const [metadata] = await this.writeCredentialSet({
      tenantId: input.tenantId,
      connectorId: input.connectorId,
      expectedConnectorGeneration: input.expectedConnectorGeneration,
      expectedRestoreGeneration: input.expectedRestoreGeneration,
      credentials: [
        {
          credentialType: input.credentialType,
          purpose: input.purpose,
          value: input.value,
          expiresAt: input.expiresAt,
        },
      ],
    });
    return metadata;
  }

  async writeCredentialSet(input: WriteEmailCredentialSetInput) {
    const replacementCredentials = indexCredentialSet(input.credentials);

    return this.prisma.$transaction(async (tx) => {
      const connector = await tx.emailConnector.findFirst({
        where: { tenantId: input.tenantId, id: input.connectorId },
        select: { id: true, provider: true, credentialGeneration: true },
      });
      if (!connector) throw new NotFoundException('Email connector not found');

      const keyring = this.keyringProvider.getKeyring();
      const nextGeneration = input.expectedConnectorGeneration + 1;
      const claimed = await tx.emailConnector.updateMany({
        where: {
          tenantId: input.tenantId,
          id: input.connectorId,
          credentialGeneration: input.expectedConnectorGeneration,
          restoreGeneration: input.expectedRestoreGeneration,
        },
        data: { credentialGeneration: nextGeneration },
      });
      if (claimed.count !== 1) {
        throw credentialGenerationConflict();
      }

      // The connector generation fences the complete active credential set, not
      // one row. Re-wrap every untouched purpose in the same transaction so a
      // partial token/password rotation cannot silently strand it at the old
      // generation. A missing historical key aborts the transaction fail-closed.
      const activeCredentials = await tx.emailConnectorCredential.findMany({
        where: {
          tenantId: input.tenantId,
          connectorId: input.connectorId,
          retiredAt: null,
        },
      });

      if (
        activeCredentials.some(
          (credential) =>
            credential.generation > input.expectedConnectorGeneration,
        )
      ) {
        throw credentialGenerationConflict();
      }

      const nextCredentialSet = new Map(replacementCredentials);
      for (const activeCredential of activeCredentials) {
        const key = credentialSetKey(
          activeCredential.credentialType,
          activeCredential.purpose,
        );
        if (nextCredentialSet.has(key)) continue;

        const value = decryptEmailCredential(
          activeCredential.envelope,
          {
            tenantId: input.tenantId,
            connectorId: input.connectorId,
            provider: connector.provider,
            credentialType: activeCredential.credentialType,
            purpose: activeCredential.purpose,
          },
          keyring,
        );
        nextCredentialSet.set(key, {
          credentialType: activeCredential.credentialType,
          purpose: activeCredential.purpose,
          value,
          expiresAt: activeCredential.expiresAt,
        });
      }

      const metadataByKey = new Map<
        string,
        ReturnType<typeof safeCredentialMetadata>
      >();
      for (const credential of nextCredentialSet.values()) {
        const envelope = encryptEmailCredential(
          credential.value,
          {
            tenantId: input.tenantId,
            connectorId: input.connectorId,
            provider: connector.provider,
            credentialType: credential.credentialType,
            purpose: credential.purpose,
          },
          keyring,
        );
        const row = await tx.emailConnectorCredential.upsert({
          where: {
            tenantId_connectorId_credentialType_purpose: {
              tenantId: input.tenantId,
              connectorId: input.connectorId,
              credentialType: credential.credentialType,
              purpose: credential.purpose,
            },
          },
          create: {
            tenantId: input.tenantId,
            connectorId: input.connectorId,
            credentialType: credential.credentialType,
            purpose: credential.purpose,
            envelope,
            envelopeVersion: 1,
            keyId: keyring.currentKeyId,
            generation: nextGeneration,
            expiresAt: credential.expiresAt ?? null,
          },
          update: {
            envelope,
            envelopeVersion: 1,
            keyId: keyring.currentKeyId,
            generation: nextGeneration,
            expiresAt: credential.expiresAt ?? null,
            retiredAt: null,
          },
        });
        metadataByKey.set(
          credentialSetKey(credential.credentialType, credential.purpose),
          safeCredentialMetadata(row),
        );
      }

      await tx.emailSyncCheckpoint.updateMany({
        where: {
          tenantId: input.tenantId,
          connectorId: input.connectorId,
        },
        data: {
          credentialGeneration: nextGeneration,
          leaseEpoch: { increment: BigInt(1) },
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });

      return input.credentials.map((credential) => {
        const metadata = metadataByKey.get(
          credentialSetKey(credential.credentialType, credential.purpose),
        );
        if (!metadata) throw credentialGenerationConflict();
        return metadata;
      });
    });
  }

  async readCredential<T = unknown>(
    input: ReadEmailCredentialInput,
  ): Promise<T> {
    const connector = await this.prisma.emailConnector.findFirst({
      where: {
        tenantId: input.tenantId,
        id: input.connectorId,
        credentialGeneration: input.expectedCredentialGeneration,
        restoreGeneration: input.expectedRestoreGeneration,
      },
      select: { provider: true },
    });
    if (!connector || connector.provider !== input.provider) {
      throw new NotFoundException('Email credential not found');
    }
    const row = await this.prisma.emailConnectorCredential.findFirst({
      where: {
        tenantId: input.tenantId,
        connectorId: input.connectorId,
        credentialType: input.credentialType,
        purpose: input.purpose,
        generation: input.expectedCredentialGeneration,
        retiredAt: null,
      },
    });
    if (!row) throw new NotFoundException('Email credential not found');

    return decryptEmailCredential<T>(
      row.envelope,
      {
        tenantId: input.tenantId,
        connectorId: input.connectorId,
        provider: connector.provider,
        credentialType: input.credentialType,
        purpose: input.purpose,
      },
      this.keyringProvider.getKeyring(),
    );
  }
}

function indexCredentialSet(credentials: readonly EmailCredentialSetItem[]) {
  if (credentials.length === 0) {
    throw new BadRequestException('At least one email credential is required');
  }
  const indexed = new Map<string, EmailCredentialSetItem>();
  for (const credential of credentials) {
    if (
      credential.credentialType.trim().length === 0 ||
      credential.purpose.trim().length === 0
    ) {
      throw new BadRequestException(
        'Email credential type and purpose are required',
      );
    }
    const key = credentialSetKey(credential.credentialType, credential.purpose);
    if (indexed.has(key)) {
      throw new BadRequestException(
        'Email credential set contains a duplicate purpose',
      );
    }
    indexed.set(key, credential);
  }
  return indexed;
}

export function credentialSetKey(credentialType: string, purpose: string) {
  return `${credentialType.length}:${credentialType}${purpose}`;
}

function credentialGenerationConflict() {
  return new ConflictException({
    code: 'EMAIL_CREDENTIAL_GENERATION_CONFLICT',
    message: 'The mailbox credential changed; reconnect before retrying',
  });
}

export function loadEmailCredentialKeyringFromEnv(): EmailCredentialKeyring {
  try {
    const currentKeyId = process.env.EMAIL_CREDENTIAL_CURRENT_KEY_ID;
    const keysJson = process.env.EMAIL_CREDENTIAL_KEYS_JSON;
    if (!currentKeyId || !keysJson) throw new Error('missing');
    const parsed = JSON.parse(keysJson) as unknown;
    if (
      !parsed ||
      Array.isArray(parsed) ||
      typeof parsed !== 'object' ||
      !(currentKeyId in parsed)
    ) {
      throw new Error('invalid');
    }
    for (const value of Object.values(parsed)) {
      if (typeof value !== 'string') throw new Error('invalid');
    }
    return {
      currentKeyId,
      keys: parsed as Record<string, string>,
    };
  } catch {
    // Keep configuration failures generic: logs must never contain key material.
    throw new Error('Email credential custody is not configured');
  }
}

function safeCredentialMetadata(row: {
  id: string;
  credentialType: string;
  purpose: string;
  envelopeVersion: number;
  keyId: string;
  generation: number;
  expiresAt: Date | null;
  retiredAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}) {
  return {
    id: row.id,
    credentialType: row.credentialType,
    purpose: row.purpose,
    envelopeVersion: row.envelopeVersion,
    keyId: row.keyId,
    generation: row.generation,
    expiresAt: row.expiresAt,
    retiredAt: row.retiredAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
