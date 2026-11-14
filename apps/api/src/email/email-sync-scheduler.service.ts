import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { EmailSyncCoordinatorService } from './email-sync-coordinator.service';

const INBOX_FOLDER = 'INBOX';

@Injectable()
export class EmailSyncSchedulerService {
  private readonly logger = new Logger(EmailSyncSchedulerService.name);
  private readonly workerId = `email-sync-${randomUUID()}`;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly coordinator: EmailSyncCoordinatorService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'email-inbound-sync' })
  async runScheduledSync(): Promise<void> {
    if (!this.prisma.connectionEnabled || this.running) return;
    this.running = true;
    try {
      const connectors = await this.tenantContext.runUnscoped(() =>
        this.prisma.emailConnector.findMany({
          where: {
            lifecycle: { in: ['ACTIVE', 'DEGRADED'] },
            readHealth: { not: 'BLOCKED' },
            OR: [
              { oauthCapability: null },
              { oauthCapability: { not: 'SEND_ONLY' } },
            ],
          },
          select: {
            id: true,
            tenantId: true,
            historySyncState: true,
          },
          orderBy: [{ tenantId: 'asc' }, { id: 'asc' }],
        }),
      );

      for (const connector of connectors) {
        try {
          await this.tenantContext.run(connector.tenantId, () =>
            this.coordinator.sync({
              tenantId: connector.tenantId,
              connectorId: connector.id,
              folderKey: INBOX_FOLDER,
              workerId: this.workerId,
              mode: 'live',
            }),
          );
        } catch (error) {
          this.logger.warn(
            `Email sync failed for connector ${connector.id}: ${safeErrorCode(error)}`,
          );
        }
        if (
          connector.historySyncState === 'QUEUED' ||
          connector.historySyncState === 'RUNNING'
        ) {
          await this.runHistorySync(connector);
        }
      }
    } finally {
      this.running = false;
    }
  }

  private async runHistorySync(connector: {
    id: string;
    tenantId: string;
    historySyncState: string;
  }): Promise<void> {
    if (connector.historySyncState === 'QUEUED') {
      const claimed = await this.tenantContext.run(connector.tenantId, () =>
        this.prisma.emailConnector.updateMany({
          where: {
            tenantId: connector.tenantId,
            id: connector.id,
            historySyncState: 'QUEUED',
          },
          data: {
            historySyncState: 'RUNNING',
            historyStartedAt: new Date(),
            historyFailureCode: null,
          },
        }),
      );
      if (claimed.count !== 1) return;
    }

    try {
      const result = await this.tenantContext.run(connector.tenantId, () =>
        this.coordinator.sync({
          tenantId: connector.tenantId,
          connectorId: connector.id,
          folderKey: INBOX_FOLDER,
          workerId: `${this.workerId}-history`,
          mode: 'history',
        }),
      );
      await this.tenantContext.run(connector.tenantId, () =>
        this.prisma.emailConnector.updateMany({
          where: {
            tenantId: connector.tenantId,
            id: connector.id,
            historySyncState: 'RUNNING',
          },
          data: {
            historyProcessedCount: { increment: result.processed },
            ...(result.complete
              ? {
                  historySyncState: 'COMPLETED' as const,
                  historyCompletedAt: new Date(),
                  historyFailureCode: null,
                }
              : {}),
          },
        }),
      );
    } catch (error) {
      const code = safeErrorCode(error);
      if (code === 'EMAIL_SYNC_LEASE_BUSY') return;
      await this.tenantContext.run(connector.tenantId, () =>
        this.prisma.emailConnector.updateMany({
          where: {
            tenantId: connector.tenantId,
            id: connector.id,
            historySyncState: 'RUNNING',
          },
          data: {
            historySyncState: 'FAILED',
            historyFailureCode: code,
          },
        }),
      );
      this.logger.warn(
        `Email history sync failed for connector ${connector.id}: ${code}`,
      );
    }
  }
}

function safeErrorCode(error: unknown): string {
  if (error && typeof error === 'object') {
    if ('code' in error && typeof error.code === 'string') return error.code;
    if ('getResponse' in error && typeof error.getResponse === 'function') {
      const response = error.getResponse();
      if (
        response &&
        typeof response === 'object' &&
        'code' in response &&
        typeof response.code === 'string'
      ) {
        return response.code;
      }
    }
  }
  return error instanceof Error ? error.name : 'UNKNOWN_ERROR';
}
