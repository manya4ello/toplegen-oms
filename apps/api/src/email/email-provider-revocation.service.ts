import {
  Inject,
  Injectable,
  Logger,
  OnModuleDestroy,
  OnModuleInit,
} from '@nestjs/common';
import {
  EmailConnectorLifecycle,
  EmailConnectorProvider,
  Prisma,
  type EmailConnector,
} from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import {
  decryptEmailCredential,
  encryptEmailCredential,
} from './email-credential-envelope';
import {
  EMAIL_CREDENTIAL_KEYRING_PROVIDER,
  type EmailCredentialKeyringProvider,
  EmailCredentialVaultService,
} from './email-credential-vault.service';

const REVOCATION_PURPOSE = 'revocation_escrow';
const REFRESH_PURPOSE = 'refresh_token';
const GOOGLE_REVOCATION_ENDPOINT = 'https://oauth2.googleapis.com/revoke';
const MAX_ATTEMPTS = 3;
const ESCROW_TTL_MS = 24 * 60 * 60 * 1_000;
const POLL_INTERVAL_MS = 60_000;
const RETRY_DELAYS_MS = [60_000, 5 * 60_000, 30 * 60_000] as const;

export const EMAIL_PROVIDER_REVOCATION_CLIENT = Symbol(
  'EMAIL_PROVIDER_REVOCATION_CLIENT',
);

export interface EmailProviderRevocationClient {
  revokeGoogle(token: string, signal: AbortSignal): Promise<void>;
}

@Injectable()
export class DefaultEmailProviderRevocationClient implements EmailProviderRevocationClient {
  async revokeGoogle(token: string, signal: AbortSignal): Promise<void> {
    const response = await fetch(GOOGLE_REVOCATION_ENDPOINT, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      body: new URLSearchParams({ token }),
      signal,
    });
    if (!response.ok) throw new Error('Google credential revocation failed');
  }
}

type DisconnectConnector = Pick<
  EmailConnector,
  | 'id'
  | 'tenantId'
  | 'provider'
  | 'lifecycle'
  | 'credentialGeneration'
  | 'lifecycleGeneration'
  | 'restoreGeneration'
>;

/**
 * Owns the only post-disconnect path allowed to retain an OAuth credential.
 * Google refresh tokens are re-wrapped with revocation-specific AEAD context,
 * fenced from read/send generations, retried a bounded number of times, and
 * erased on success, expiry, restore, or manual-action escalation.
 */
@Injectable()
export class EmailProviderRevocationService
  implements OnModuleInit, OnModuleDestroy
{
  private readonly logger = new Logger(EmailProviderRevocationService.name);
  private pollInterval: ReturnType<typeof setInterval> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EmailCredentialVaultService,
    @Inject(EMAIL_CREDENTIAL_KEYRING_PROVIDER)
    private readonly keyringProvider: EmailCredentialKeyringProvider,
    @Inject(EMAIL_PROVIDER_REVOCATION_CLIENT)
    private readonly providerClient: EmailProviderRevocationClient,
  ) {}

  onModuleInit(): void {
    if (process.env.DATABASE_AUTO_CONNECT !== 'true') return;
    this.pollInterval = setInterval(() => {
      void this.processDueJobs().catch(() => {
        this.logger.error('Email provider revocation pass failed');
      });
    }, POLL_INTERVAL_MS);
    this.pollInterval.unref?.();
    void this.processDueJobs().catch(() => {
      this.logger.error('Initial email provider revocation pass failed');
    });
  }

  onModuleDestroy(): void {
    if (this.pollInterval) clearInterval(this.pollInterval);
    this.pollInterval = null;
  }

  async prepareGoogleDisconnect(
    tx: Prisma.TransactionClient,
    connector: DisconnectConnector,
    now: Date,
  ): Promise<{
    count: number;
    lifecycle: 'REVOCATION_PENDING' | 'MANUAL_ACTION_REQUIRED';
  }> {
    if (connector.provider !== EmailConnectorProvider.GOOGLE) {
      throw new Error(
        'Provider does not support automated credential revocation',
      );
    }
    const refreshCredential = await tx.emailConnectorCredential.findFirst({
      where: {
        tenantId: connector.tenantId,
        connectorId: connector.id,
        purpose: REFRESH_PURPOSE,
        retiredAt: null,
      },
    });
    if (!refreshCredential) {
      const count = await this.markManualWithoutEscrow(tx, connector, now);
      return { count, lifecycle: 'MANUAL_ACTION_REQUIRED' };
    }

    const keyring = this.keyringProvider.getKeyring();
    const credential = decryptEmailCredential(
      refreshCredential.envelope,
      {
        tenantId: connector.tenantId,
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: refreshCredential.credentialType,
        purpose: REFRESH_PURPOSE,
      },
      keyring,
    );
    requireToken(credential);

    const nextCredentialGeneration = connector.credentialGeneration + 1;
    const nextLifecycleGeneration = connector.lifecycleGeneration + 1;
    const expiresAt = new Date(now.getTime() + ESCROW_TTL_MS);
    const envelope = encryptEmailCredential(
      credential,
      {
        tenantId: connector.tenantId,
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: refreshCredential.credentialType,
        purpose: REVOCATION_PURPOSE,
      },
      keyring,
    );
    const escrow = await tx.emailConnectorCredential.upsert({
      where: {
        tenantId_connectorId_credentialType_purpose: {
          tenantId: connector.tenantId,
          connectorId: connector.id,
          credentialType: refreshCredential.credentialType,
          purpose: REVOCATION_PURPOSE,
        },
      },
      create: {
        tenantId: connector.tenantId,
        connectorId: connector.id,
        credentialType: refreshCredential.credentialType,
        purpose: REVOCATION_PURPOSE,
        envelope,
        envelopeVersion: 1,
        keyId: keyring.currentKeyId,
        generation: nextCredentialGeneration,
        expiresAt,
      },
      update: {
        envelope,
        envelopeVersion: 1,
        keyId: keyring.currentKeyId,
        generation: nextCredentialGeneration,
        expiresAt,
        retiredAt: null,
      },
    });
    await eraseCredentialsExcept(
      tx,
      connector,
      escrow.id,
      nextCredentialGeneration,
      now,
    );
    const updated = await tx.emailConnector.updateMany({
      where: {
        tenantId: connector.tenantId,
        id: connector.id,
        lifecycle: connector.lifecycle,
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
      },
      data: {
        lifecycle: EmailConnectorLifecycle.REVOCATION_PENDING,
        readHealth: 'BLOCKED',
        sendHealth: 'BLOCKED',
        readHealthCode: 'PROVIDER_REVOCATION_PENDING',
        sendHealthCode: 'PROVIDER_REVOCATION_PENDING',
        credentialGeneration: nextCredentialGeneration,
        lifecycleGeneration: nextLifecycleGeneration,
        revocationAttemptCount: 0,
        revocationNextAttemptAt: now,
        revocationExpiresAt: expiresAt,
        revocationFailureCode: null,
        disconnectedAt: now,
      },
    });
    if (updated.count === 1) {
      await fenceCheckpoints(
        tx,
        connector.tenantId,
        connector.id,
        nextCredentialGeneration,
      );
    }
    return { count: updated.count, lifecycle: 'REVOCATION_PENDING' };
  }

  async processDueJobs(
    now = new Date(),
    limit = 10,
  ): Promise<{
    processed: number;
    succeeded: number;
    manualActionRequired: number;
    pending: number;
  }> {
    const result = {
      processed: 0,
      succeeded: 0,
      manualActionRequired: 0,
      pending: 0,
    };
    if (!this.prisma.connectionEnabled) return result;
    const due = await this.prisma.emailConnector.findMany({
      where: {
        lifecycle: EmailConnectorLifecycle.REVOCATION_PENDING,
        revocationNextAttemptAt: { lte: now },
      },
      orderBy: { revocationNextAttemptAt: 'asc' },
      take: Math.max(1, Math.min(limit, 50)),
    });
    for (const connector of due) {
      const outcome = await this.processOne(connector, now);
      if (!outcome) continue;
      result.processed += 1;
      result[outcome] += 1;
    }
    return result;
  }

  private async processOne(
    connector: EmailConnector,
    now: Date,
  ): Promise<'succeeded' | 'manualActionRequired' | 'pending' | null> {
    const expiresAt = connector.revocationExpiresAt;
    const expired = !expiresAt || expiresAt <= now;
    if (expired) {
      await this.finishManual(connector, 'REVOCATION_ESCROW_EXPIRED', now);
      return 'manualActionRequired';
    }
    const attempt = connector.revocationAttemptCount + 1;
    const retryDelay =
      attempt <= 1
        ? RETRY_DELAYS_MS[0]
        : attempt === 2
          ? RETRY_DELAYS_MS[1]
          : RETRY_DELAYS_MS[2];
    const nextAttemptAt = new Date(now.getTime() + retryDelay);
    const claimed = await this.prisma.emailConnector.updateMany({
      where: {
        tenantId: connector.tenantId,
        id: connector.id,
        lifecycle: EmailConnectorLifecycle.REVOCATION_PENDING,
        lifecycleGeneration: connector.lifecycleGeneration,
        credentialGeneration: connector.credentialGeneration,
        restoreGeneration: connector.restoreGeneration,
        revocationAttemptCount: connector.revocationAttemptCount,
        revocationNextAttemptAt: { lte: now },
      },
      data: {
        revocationAttemptCount: attempt,
        revocationNextAttemptAt: nextAttemptAt,
      },
    });
    if (claimed.count !== 1) return null;

    try {
      if (connector.provider !== EmailConnectorProvider.GOOGLE) {
        throw new Error('Provider requires manual revocation');
      }
      const credential = await this.vault.readCredential<unknown>({
        tenantId: connector.tenantId,
        connectorId: connector.id,
        provider: connector.provider,
        credentialType: 'oauth_token',
        purpose: REVOCATION_PURPOSE,
        expectedCredentialGeneration: connector.credentialGeneration,
        expectedRestoreGeneration: connector.restoreGeneration,
      });
      const token = requireToken(credential);
      await this.providerClient.revokeGoogle(
        token,
        AbortSignal.timeout(15_000),
      );
      await this.finishSuccess(connector, now);
      return 'succeeded';
    } catch {
      if (attempt >= MAX_ATTEMPTS || nextAttemptAt >= expiresAt) {
        await this.finishManual(connector, 'PROVIDER_REVOCATION_FAILED', now);
        return 'manualActionRequired';
      }
      await this.prisma.emailConnector.updateMany({
        where: {
          tenantId: connector.tenantId,
          id: connector.id,
          lifecycle: EmailConnectorLifecycle.REVOCATION_PENDING,
          lifecycleGeneration: connector.lifecycleGeneration,
          credentialGeneration: connector.credentialGeneration,
          restoreGeneration: connector.restoreGeneration,
          revocationAttemptCount: attempt,
        },
        data: { revocationFailureCode: 'PROVIDER_REVOCATION_RETRY' },
      });
      return 'pending';
    }
  }

  private async finishSuccess(connector: EmailConnector, now: Date) {
    await this.finish(
      connector,
      EmailConnectorLifecycle.DISCONNECTED,
      null,
      now,
    );
  }

  private async finishManual(
    connector: EmailConnector,
    code: string,
    now: Date,
  ) {
    await this.finish(
      connector,
      EmailConnectorLifecycle.MANUAL_ACTION_REQUIRED,
      code,
      now,
    );
  }

  private async finish(
    connector: EmailConnector,
    lifecycle: 'DISCONNECTED' | 'MANUAL_ACTION_REQUIRED',
    failureCode: string | null,
    now: Date,
  ) {
    await this.prisma.$transaction(async (tx) => {
      const updated = await tx.emailConnector.updateMany({
        where: {
          tenantId: connector.tenantId,
          id: connector.id,
          lifecycle: EmailConnectorLifecycle.REVOCATION_PENDING,
          lifecycleGeneration: connector.lifecycleGeneration,
          credentialGeneration: connector.credentialGeneration,
          restoreGeneration: connector.restoreGeneration,
        },
        data: {
          lifecycle,
          lifecycleGeneration: { increment: 1 },
          revocationNextAttemptAt: null,
          revocationExpiresAt: null,
          revocationFailureCode: failureCode,
        },
      });
      if (updated.count !== 1) return;
      await tx.emailConnectorCredential.updateMany({
        where: {
          tenantId: connector.tenantId,
          connectorId: connector.id,
          retiredAt: null,
        },
        data: {
          envelope: '',
          keyId: 'erased',
          retiredAt: now,
          generation: { increment: 1 },
        },
      });
    });
  }

  private async markManualWithoutEscrow(
    tx: Prisma.TransactionClient,
    connector: DisconnectConnector,
    now: Date,
  ) {
    const updated = await tx.emailConnector.updateMany({
      where: {
        tenantId: connector.tenantId,
        id: connector.id,
        lifecycle: connector.lifecycle,
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
      },
      data: {
        lifecycle: EmailConnectorLifecycle.MANUAL_ACTION_REQUIRED,
        readHealth: 'BLOCKED',
        sendHealth: 'BLOCKED',
        readHealthCode: 'PROVIDER_REVOCATION_MANUAL',
        sendHealthCode: 'PROVIDER_REVOCATION_MANUAL',
        credentialGeneration: { increment: 1 },
        lifecycleGeneration: { increment: 1 },
        revocationFailureCode: 'REVOCATION_CREDENTIAL_MISSING',
        disconnectedAt: now,
      },
    });
    if (updated.count === 1) {
      await tx.emailConnectorCredential.updateMany({
        where: {
          tenantId: connector.tenantId,
          connectorId: connector.id,
          retiredAt: null,
        },
        data: {
          envelope: '',
          keyId: 'erased',
          retiredAt: now,
          generation: { increment: 1 },
        },
      });
      await fenceCheckpoints(
        tx,
        connector.tenantId,
        connector.id,
        connector.credentialGeneration + 1,
      );
    }
    return updated.count;
  }
}

async function eraseCredentialsExcept(
  tx: Prisma.TransactionClient,
  connector: DisconnectConnector,
  escrowId: string,
  generation: number,
  now: Date,
) {
  await tx.emailConnectorCredential.updateMany({
    where: {
      tenantId: connector.tenantId,
      connectorId: connector.id,
      id: { not: escrowId },
      retiredAt: null,
    },
    data: {
      envelope: '',
      keyId: 'erased',
      retiredAt: now,
      generation,
    },
  });
}

async function fenceCheckpoints(
  tx: Prisma.TransactionClient,
  tenantId: string,
  connectorId: string,
  credentialGeneration: number,
) {
  await tx.emailSyncCheckpoint.updateMany({
    where: { tenantId, connectorId },
    data: {
      credentialGeneration,
      connectorGeneration: { increment: 1 },
      leaseOwner: null,
      leaseToken: null,
      leaseEpoch: { increment: BigInt(1) },
      leaseExpiresAt: null,
    },
  });
}

function requireToken(value: unknown): string {
  const token =
    value && typeof value === 'object' && !Array.isArray(value)
      ? (value as { token?: unknown }).token
      : undefined;
  if (typeof token !== 'string' || token.length < 1 || token.length > 16_384) {
    throw new Error('Revocation credential is invalid');
  }
  return token;
}
