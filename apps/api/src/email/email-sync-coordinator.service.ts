import {
  ConflictException,
  HttpException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import type { EmailConnectorProvider, Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { EmailCredentialVaultService } from './email-credential-vault.service';
import {
  EMAIL_CONNECTOR_ADAPTERS,
  EmailConnectorReauthRequiredError,
  type EmailConnectorProviderAdapter,
  type EmailSyncMode,
} from './email-connector-provider.interface';
import { EmailInboundSyncSinkService } from './email-inbound-sync-sink.service';

const DEFAULT_LEASE_MS = 60_000;
const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGES_PER_RUN = 100;

export interface EmailSyncRequest {
  tenantId: string;
  connectorId: string;
  folderKey: string;
  workerId: string;
  mode?: EmailSyncMode;
  leaseMs?: number;
  pageSize?: number;
}

@Injectable()
export class EmailSyncCoordinatorService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: EmailCredentialVaultService,
    private readonly sink: EmailInboundSyncSinkService,
    @Inject(EMAIL_CONNECTOR_ADAPTERS)
    private readonly adapters: readonly EmailConnectorProviderAdapter[],
  ) {}

  async sync(input: EmailSyncRequest): Promise<{
    processed: number;
    controlledFailures: number;
    skippedOutsideWindow: number;
    complete: boolean;
    cursor: string | null;
  }> {
    const workerId = requireBoundedText(input.workerId, 'workerId');
    const folderKey = requireBoundedText(input.folderKey, 'folderKey');
    const mode = input.mode ?? 'live';
    const checkpointKey =
      mode === 'history' ? `${folderKey}:HISTORY` : folderKey;
    const leaseMs = boundedInteger(
      input.leaseMs ?? DEFAULT_LEASE_MS,
      5_000,
      300_000,
    );
    const pageSize = boundedInteger(
      input.pageSize ?? DEFAULT_PAGE_SIZE,
      1,
      100,
    );
    const connector = await this.prisma.emailConnector.findFirst({
      where: { tenantId: input.tenantId, id: input.connectorId },
      select: {
        id: true,
        tenantId: true,
        provider: true,
        providerTenantId: true,
        providerMailboxId: true,
        lifecycle: true,
        readHealth: true,
        oauthCapability: true,
        ownership: true,
        personalOwnerUserId: true,
        credentialGeneration: true,
        lifecycleGeneration: true,
        restoreGeneration: true,
        inboundCutoffAt: true,
      },
    });
    if (!connector) throw new NotFoundException('Email connector not found');
    if (
      !['ACTIVE', 'DEGRADED'].includes(connector.lifecycle) ||
      connector.readHealth === 'BLOCKED' ||
      connector.oauthCapability === 'SEND_ONLY'
    ) {
      throw new ConflictException({
        code: 'EMAIL_CONNECTOR_READ_NOT_READY',
        message: 'The mailbox is not ready for inbound synchronization',
      });
    }
    const adapter = this.adapters.find(
      (candidate) => candidate.provider === connector.provider,
    );
    if (!adapter) {
      throw new ServiceUnavailableException({
        code: 'EMAIL_CONNECTOR_PROVIDER_UNAVAILABLE',
        message: 'No provider adapter is available for this mailbox',
      });
    }

    let credentialGeneration = connector.credentialGeneration;
    let lease = await this.claimLease({
      tenantId: input.tenantId,
      connectorId: input.connectorId,
      folderKey: checkpointKey,
      workerId,
      credentialGeneration,
      connectorGeneration: connector.lifecycleGeneration,
      restoreGeneration: connector.restoreGeneration,
      leaseMs,
    });
    let cursor = lease.cursor;
    let processed = 0;
    let controlledFailures = 0;
    let skippedOutsideWindow = 0;
    let complete = false;
    let operationError: unknown;
    let outcome: {
      processed: number;
      controlledFailures: number;
      skippedOutsideWindow: number;
      complete: boolean;
      cursor: string | null;
    } | null = null;
    try {
      const durableCredential = await withSyncStage(
        'EMAIL_SYNC_CREDENTIAL_READ_FAILED',
        () =>
          this.vault.readCredential({
            tenantId: input.tenantId,
            connectorId: input.connectorId,
            provider: connector.provider,
            credentialType: adapter.credentialType,
            purpose: adapter.credentialPurpose,
            expectedCredentialGeneration: credentialGeneration,
            expectedRestoreGeneration: connector.restoreGeneration,
          }),
      );
      let credential: unknown = durableCredential;
      if (adapter.prepareCredential) {
        const prepared = await adapter.prepareCredential({
          connectorId: connector.id,
          providerTenantId: connector.providerTenantId,
          providerMailboxId: connector.providerMailboxId,
          ownership: connector.ownership,
          credential: durableCredential,
        });
        credential = prepared.credential;
        const replacement = prepared.replacementCredential;
        if (replacement) {
          if (
            replacement.credentialType !== adapter.credentialType ||
            replacement.purpose !== adapter.credentialPurpose
          ) {
            throw new ConflictException({
              code: 'EMAIL_CONNECTOR_CREDENTIAL_REPLACEMENT_INVALID',
              message: 'The provider returned an invalid credential rotation',
            });
          }
          await this.vault.writeCredential({
            tenantId: connector.tenantId,
            connectorId: connector.id,
            credentialType: replacement.credentialType,
            purpose: replacement.purpose,
            expectedConnectorGeneration: credentialGeneration,
            expectedRestoreGeneration: connector.restoreGeneration,
            value: replacement.value,
            expiresAt: replacement.expiresAt,
          });
          credentialGeneration += 1;
          // Vault rotation fences and releases every old-generation lease.
          // Reclaim before the first mailbox read under the replacement.
          lease = await this.claimLease({
            tenantId: connector.tenantId,
            connectorId: connector.id,
            folderKey: checkpointKey,
            workerId,
            credentialGeneration,
            connectorGeneration: connector.lifecycleGeneration,
            restoreGeneration: connector.restoreGeneration,
            leaseMs,
          });
          cursor = lease.cursor;
        }
      }
      for (let pageNo = 0; pageNo < MAX_PAGES_PER_RUN; pageNo += 1) {
        const cursorBeforePage = cursor;
        const assertCurrent = () =>
          this.assertLeaseCurrent({
            tenantId: input.tenantId,
            checkpointId: lease.id,
            leaseToken: lease.leaseToken,
            leaseEpoch: lease.leaseEpoch,
            credentialGeneration,
            connectorGeneration: connector.lifecycleGeneration,
            restoreGeneration: connector.restoreGeneration,
          });
        await assertCurrent();
        const page = await adapter.pullPage({
          tenantId: input.tenantId,
          connectorId: input.connectorId,
          providerTenantId: connector.providerTenantId,
          providerMailboxId: connector.providerMailboxId,
          ownership: connector.ownership,
          folderKey,
          mode,
          cutoffAt: connector.inboundCutoffAt,
          cursor,
          credential,
          credentialGeneration,
          lifecycleGeneration: connector.lifecycleGeneration,
          restoreGeneration: connector.restoreGeneration,
          assertCurrent,
          limit: pageSize,
        });
        try {
          for (const item of page.items) {
            const checkpointCursor = requireBoundedText(
              item.checkpointCursor,
              'checkpointCursor',
            );
            const result = await withSyncStage(
              'EMAIL_SYNC_CAPTURE_FAILED',
              () =>
                this.sink.capture({
                  tenantId: input.tenantId,
                  provider: connector.provider,
                  connectorId: input.connectorId,
                  ownership: connector.ownership,
                  personalOwnerUserId: connector.personalOwnerUserId,
                  mode,
                  cutoffAt: connector.inboundCutoffAt,
                  message: item.message,
                  assertCurrent,
                }),
            );
            await this.advanceCheckpoint({
              tenantId: input.tenantId,
              checkpointId: lease.id,
              leaseToken: lease.leaseToken,
              leaseEpoch: lease.leaseEpoch,
              credentialGeneration,
              connectorGeneration: connector.lifecycleGeneration,
              restoreGeneration: connector.restoreGeneration,
              cursor: checkpointCursor,
              leaseMs,
            });
            cursor = checkpointCursor;
            if (result !== 'skipped_outside_window') processed += 1;
            if (result === 'controlled_failure') controlledFailures += 1;
            if (result === 'skipped_outside_window') {
              skippedOutsideWindow += 1;
            }
          }
        } finally {
          await Promise.allSettled(
            page.items.map((item) => item.dispose?.() ?? Promise.resolve()),
          );
        }

        const pageCursor = page.nextCursor
          ? requireBoundedText(page.nextCursor, 'nextCursor')
          : null;
        if (pageCursor && pageCursor !== cursor) {
          await this.advanceCheckpoint({
            tenantId: input.tenantId,
            checkpointId: lease.id,
            leaseToken: lease.leaseToken,
            leaseEpoch: lease.leaseEpoch,
            credentialGeneration,
            connectorGeneration: connector.lifecycleGeneration,
            restoreGeneration: connector.restoreGeneration,
            cursor: pageCursor,
            leaseMs,
          });
          cursor = pageCursor;
        }
        if (!page.hasMore) {
          complete = true;
          break;
        }
        if (cursor === cursorBeforePage) {
          throw new ConflictException({
            code: 'EMAIL_SYNC_CURSOR_STALLED',
            message:
              'The provider returned another page without checkpoint progress',
          });
        }
      }
      await this.updateReadHealth(
        { ...connector, credentialGeneration },
        'HEALTHY',
        null,
      );
      outcome = {
        processed,
        controlledFailures,
        skippedOutsideWindow,
        complete,
        cursor,
      };
    } catch (error) {
      operationError = error;
      try {
        if (error instanceof EmailConnectorReauthRequiredError) {
          await this.markReauthRequired({
            ...connector,
            credentialGeneration,
          });
        } else {
          await this.updateReadHealth(
            { ...connector, credentialGeneration },
            'DEGRADED',
            syncFailureHealthCode(error),
          );
        }
      } catch {
        // Preserve the provider/capture failure. The next run retries the
        // generation-fenced health write instead of masking the root cause.
      }
    } finally {
      try {
        await this.releaseLease(input.tenantId, lease.id, lease.leaseToken);
      } catch (releaseError) {
        if (operationError === undefined) {
          operationError = releaseError;
        }
      }
    }
    if (operationError !== undefined) {
      if (operationError instanceof Error) throw operationError;
      throw new Error('Email sync failed', { cause: operationError });
    }
    if (!outcome) throw new Error('Email sync completed without an outcome');
    return outcome;
  }

  private async claimLease(input: {
    tenantId: string;
    connectorId: string;
    folderKey: string;
    workerId: string;
    credentialGeneration: number;
    connectorGeneration: number;
    restoreGeneration: bigint;
    leaseMs: number;
  }): Promise<{
    id: string;
    cursor: string | null;
    leaseToken: string;
    leaseEpoch: bigint;
  }> {
    const now = new Date();
    let checkpoint = await this.prisma.emailSyncCheckpoint.upsert({
      where: {
        tenantId_connectorId_folderKey: {
          tenantId: input.tenantId,
          connectorId: input.connectorId,
          folderKey: input.folderKey,
        },
      },
      create: {
        tenantId: input.tenantId,
        connectorId: input.connectorId,
        folderKey: input.folderKey,
        credentialGeneration: input.credentialGeneration,
        connectorGeneration: input.connectorGeneration,
        restoreGeneration: input.restoreGeneration,
      },
      update: {},
    });
    if (
      checkpoint.credentialGeneration !== input.credentialGeneration ||
      checkpoint.connectorGeneration !== input.connectorGeneration ||
      checkpoint.restoreGeneration !== input.restoreGeneration
    ) {
      const resetCursor =
        checkpoint.restoreGeneration !== input.restoreGeneration;
      const reset = await this.prisma.emailSyncCheckpoint.updateMany({
        where: {
          tenantId: input.tenantId,
          id: checkpoint.id,
          credentialGeneration: checkpoint.credentialGeneration,
          connectorGeneration: checkpoint.connectorGeneration,
          restoreGeneration: checkpoint.restoreGeneration,
          connector: {
            credentialGeneration: input.credentialGeneration,
            lifecycleGeneration: input.connectorGeneration,
            restoreGeneration: input.restoreGeneration,
          },
          OR: [{ leaseToken: null }, { leaseExpiresAt: { lt: now } }],
        },
        data: {
          ...(resetCursor ? { cursor: null } : {}),
          credentialGeneration: input.credentialGeneration,
          connectorGeneration: input.connectorGeneration,
          restoreGeneration: input.restoreGeneration,
          checkpointVersion: { increment: BigInt(1) },
          leaseOwner: null,
          leaseToken: null,
          leaseExpiresAt: null,
        },
      });
      if (reset.count !== 1) throw leaseConflict();
      checkpoint = {
        ...checkpoint,
        cursor: resetCursor ? null : checkpoint.cursor,
        credentialGeneration: input.credentialGeneration,
        connectorGeneration: input.connectorGeneration,
        restoreGeneration: input.restoreGeneration,
      };
    }

    const leaseToken = randomUUID();
    const claimed = await this.prisma.emailSyncCheckpoint.updateMany({
      where: {
        tenantId: input.tenantId,
        id: checkpoint.id,
        credentialGeneration: input.credentialGeneration,
        connectorGeneration: input.connectorGeneration,
        restoreGeneration: input.restoreGeneration,
        connector: {
          credentialGeneration: input.credentialGeneration,
          lifecycleGeneration: input.connectorGeneration,
          restoreGeneration: input.restoreGeneration,
        },
        OR: [{ leaseToken: null }, { leaseExpiresAt: { lt: now } }],
      },
      data: {
        leaseOwner: input.workerId,
        leaseToken,
        leaseEpoch: { increment: BigInt(1) },
        leaseExpiresAt: new Date(now.getTime() + input.leaseMs),
      },
    });
    if (claimed.count !== 1) throw leaseConflict();
    const leased = await this.prisma.emailSyncCheckpoint.findFirst({
      where: { tenantId: input.tenantId, id: checkpoint.id, leaseToken },
      select: { id: true, cursor: true, leaseToken: true, leaseEpoch: true },
    });
    if (!leased?.leaseToken) throw leaseConflict();
    return {
      id: leased.id,
      cursor: leased.cursor,
      leaseToken: leased.leaseToken,
      leaseEpoch: leased.leaseEpoch,
    };
  }

  private async advanceCheckpoint(input: {
    tenantId: string;
    checkpointId: string;
    leaseToken: string;
    leaseEpoch: bigint;
    credentialGeneration: number;
    connectorGeneration: number;
    restoreGeneration: bigint;
    cursor: string;
    leaseMs: number;
  }): Promise<void> {
    const now = new Date();
    const advanced = await this.prisma.emailSyncCheckpoint.updateMany({
      where: {
        tenantId: input.tenantId,
        id: input.checkpointId,
        leaseToken: input.leaseToken,
        leaseEpoch: input.leaseEpoch,
        credentialGeneration: input.credentialGeneration,
        connectorGeneration: input.connectorGeneration,
        restoreGeneration: input.restoreGeneration,
        connector: {
          credentialGeneration: input.credentialGeneration,
          lifecycleGeneration: input.connectorGeneration,
          restoreGeneration: input.restoreGeneration,
        },
        leaseExpiresAt: { gt: now },
      },
      data: {
        cursor: input.cursor,
        checkpointVersion: { increment: BigInt(1) },
        lastCapturedAt: now,
        leaseExpiresAt: new Date(now.getTime() + input.leaseMs),
      },
    });
    if (advanced.count !== 1) {
      throw new ConflictException({
        code: 'EMAIL_SYNC_LEASE_FENCED',
        message: 'The mailbox sync lease is no longer current',
      });
    }
  }

  private async assertLeaseCurrent(input: {
    tenantId: string;
    checkpointId: string;
    leaseToken: string;
    leaseEpoch: bigint;
    credentialGeneration: number;
    connectorGeneration: number;
    restoreGeneration: bigint;
  }): Promise<void> {
    const current = await this.prisma.emailSyncCheckpoint.findFirst({
      where: {
        tenantId: input.tenantId,
        id: input.checkpointId,
        leaseToken: input.leaseToken,
        leaseEpoch: input.leaseEpoch,
        credentialGeneration: input.credentialGeneration,
        connectorGeneration: input.connectorGeneration,
        restoreGeneration: input.restoreGeneration,
        leaseExpiresAt: { gt: new Date() },
        connector: {
          credentialGeneration: input.credentialGeneration,
          lifecycleGeneration: input.connectorGeneration,
          restoreGeneration: input.restoreGeneration,
          lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
          readHealth: { not: 'BLOCKED' },
        },
      },
      select: { id: true },
    });
    if (!current) {
      throw new ConflictException({
        code: 'EMAIL_SYNC_LEASE_FENCED',
        message: 'The mailbox sync lease is no longer current',
      });
    }
  }

  private async releaseLease(
    tenantId: string,
    checkpointId: string,
    leaseToken: string,
  ): Promise<void> {
    await this.prisma.emailSyncCheckpoint.updateMany({
      where: { tenantId, id: checkpointId, leaseToken },
      data: { leaseOwner: null, leaseToken: null, leaseExpiresAt: null },
    });
  }

  private async updateReadHealth(
    connector: {
      tenantId: string;
      id: string;
      provider: EmailConnectorProvider;
      credentialGeneration: number;
      lifecycleGeneration: number;
      restoreGeneration: bigint;
    },
    health: 'HEALTHY' | 'DEGRADED',
    code: string | null,
  ): Promise<void> {
    if (connector.provider === 'SMTP_IMAP') {
      await this.updateSmtpImapReadHealth(connector, health, code);
      return;
    }
    await this.prisma.emailConnector.updateMany({
      where: {
        tenantId: connector.tenantId,
        id: connector.id,
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
        lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
      },
      data: { readHealth: health, readHealthCode: code },
    });
  }

  private async updateSmtpImapReadHealth(
    connector: {
      tenantId: string;
      id: string;
      credentialGeneration: number;
      lifecycleGeneration: number;
      restoreGeneration: bigint;
    },
    health: 'HEALTHY' | 'DEGRADED',
    code: string | null,
  ): Promise<void> {
    const now = new Date();
    const profileWhere = {
      tenantId: connector.tenantId,
      connectorId: connector.id,
      connector: {
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
        lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
      },
    } satisfies Prisma.EmailSmtpImapProfileWhereInput;
    await this.prisma.$transaction(async (tx) => {
      if (health === 'HEALTHY') {
        await tx.emailSmtpImapProfile.updateMany({
          where: profileWhere,
          data: {
            lastReadOkAt: now,
            lastReadErrorCode: null,
            consecutiveReadErrors: 0,
            readPollPaused: false,
          },
        });
        await tx.emailConnector.updateMany({
          where: {
            tenantId: connector.tenantId,
            id: connector.id,
            credentialGeneration: connector.credentialGeneration,
            lifecycleGeneration: connector.lifecycleGeneration,
            restoreGeneration: connector.restoreGeneration,
            lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
          },
          data: { readHealth: 'HEALTHY', readHealthCode: null },
        });
        return;
      }

      await tx.emailSmtpImapProfile.updateMany({
        where: profileWhere,
        data: {
          lastReadErrorAt: now,
          lastReadErrorCode: code ?? 'EMAIL_SYNC_FAILED',
          consecutiveReadErrors: { increment: 1 },
        },
      });
      const profile = await tx.emailSmtpImapProfile.findFirst({
        where: profileWhere,
        select: { consecutiveReadErrors: true },
      });
      const paused = (profile?.consecutiveReadErrors ?? 0) >= 10;
      if (paused) {
        await tx.emailSmtpImapProfile.updateMany({
          where: profileWhere,
          data: { readPollPaused: true },
        });
      }
      await tx.emailConnector.updateMany({
        where: {
          tenantId: connector.tenantId,
          id: connector.id,
          credentialGeneration: connector.credentialGeneration,
          lifecycleGeneration: connector.lifecycleGeneration,
          restoreGeneration: connector.restoreGeneration,
          lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
        },
        data: {
          readHealth: paused ? 'BLOCKED' : 'DEGRADED',
          readHealthCode: paused ? 'SMTP_IMAP_READ_PAUSED' : code,
        },
      });
    });
  }

  private async markReauthRequired(connector: {
    tenantId: string;
    id: string;
    provider: EmailConnectorProvider;
    credentialGeneration: number;
    lifecycleGeneration: number;
    restoreGeneration: bigint;
  }): Promise<void> {
    await this.prisma.emailConnector.updateMany({
      where: {
        tenantId: connector.tenantId,
        id: connector.id,
        provider: connector.provider,
        credentialGeneration: connector.credentialGeneration,
        lifecycleGeneration: connector.lifecycleGeneration,
        restoreGeneration: connector.restoreGeneration,
        lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
      },
      data: {
        lifecycle: 'REAUTH_REQUIRED',
        lifecycleGeneration: { increment: 1 },
        readHealth: 'BLOCKED',
        sendHealth: 'BLOCKED',
        readHealthCode: 'EMAIL_CONNECTOR_REAUTH_REQUIRED',
        sendHealthCode: 'EMAIL_CONNECTOR_REAUTH_REQUIRED',
      },
    });
  }
}

function leaseConflict(): ConflictException {
  return new ConflictException({
    code: 'EMAIL_SYNC_LEASE_BUSY',
    message: 'Another worker currently owns this mailbox checkpoint',
  });
}

function requireBoundedText(value: string, field: string): string {
  if (typeof value !== 'string')
    throw new ConflictException(`${field} is invalid`);
  const normalized = value.trim();
  if (
    !normalized ||
    normalized.length > 4096 ||
    Array.from(normalized).some((character) => {
      const codePoint = character.codePointAt(0) ?? 0;
      return codePoint <= 31 || codePoint === 127;
    })
  ) {
    throw new ConflictException(`${field} is invalid`);
  }
  return normalized;
}

function boundedInteger(value: number, min: number, max: number): number {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConflictException('Email sync limit is invalid');
  }
  return value;
}

function syncFailureHealthCode(error: unknown): string {
  const status = providerStatus(error);
  if (status === 429) return 'EMAIL_PROVIDER_RATE_LIMITED';
  if (status !== null && [408, 425, 500, 502, 503, 504].includes(status)) {
    return 'EMAIL_PROVIDER_UNAVAILABLE';
  }
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (
      response &&
      typeof response === 'object' &&
      'code' in response &&
      typeof response.code === 'string' &&
      response.code.length <= 128
    ) {
      return response.code;
    }
  }
  return 'EMAIL_SYNC_FAILED';
}

async function withSyncStage<T>(
  code: string,
  operation: () => T | Promise<T>,
): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (
      error instanceof HttpException ||
      error instanceof EmailConnectorReauthRequiredError
    ) {
      throw error;
    }
    throw new ConflictException({
      code,
      message: 'Email synchronization could not complete this stage',
    });
  }
}

function providerStatus(error: unknown): number | null {
  if (!error || typeof error !== 'object') return null;
  if ('code' in error && typeof error.code === 'number') return error.code;
  if (
    'response' in error &&
    error.response &&
    typeof error.response === 'object'
  ) {
    const response = error.response;
    if ('status' in response && typeof response.status === 'number') {
      return response.status;
    }
    if (
      'providerStatus' in response &&
      typeof response.providerStatus === 'number'
    ) {
      return response.providerStatus;
    }
  }
  return null;
}
