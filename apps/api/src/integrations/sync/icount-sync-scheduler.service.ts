import { Injectable, Logger } from '@nestjs/common';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AlertsService } from '../../alerts/alerts.service';
import { TenantContextService } from '../../common/tenant-context.service';
import { PrismaService } from '../../database/prisma.service';
import { SyncService } from './sync.service';
import { syncResultConfirmed } from './sync.types';

export function icountSyncSchedule() {
  const configured = Number(process.env.ICOUNT_AUTO_SYNC_INTERVAL_MINUTES ?? 60);
  return {
    enabled: process.env.ICOUNT_AUTO_SYNC_ENABLED === 'true',
    intervalMinutes: Number.isSafeInteger(configured) ? Math.min(1440, Math.max(15, configured)) : 60,
  };
}

@Injectable()
export class ICountSyncSchedulerService {
  private running = false;
  private readonly attemptedAt = new Map<string, number>();
  private readonly logger = new Logger(ICountSyncSchedulerService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly sync: SyncService,
    private readonly alerts: AlertsService,
  ) {}

  @Cron(CronExpression.EVERY_MINUTE, { name: 'icount-document-sync' })
  async tick(): Promise<void> {
    const schedule = icountSyncSchedule();
    if (!schedule.enabled || !this.prisma.connectionEnabled || this.running) return;
    this.running = true;
    try {
      const configs = await this.tenantContext.runUnscoped(() => this.prisma.integrationConfig.findMany({
        where: { provider: 'icount', isActive: true }, select: { tenantId: true }, orderBy: { tenantId: 'asc' },
      }));
      const activeTenants = new Set(configs.map((config) => config.tenantId));
      for (const id of this.attemptedAt.keys()) if (!activeTenants.has(id)) this.attemptedAt.delete(id);
      for (const config of configs) {
        await this.tenantContext.run(config.tenantId, async () => {
          try {
            if (Date.now() - (this.attemptedAt.get(config.tenantId) ?? 0) < schedule.intervalMinutes * 60_000) return;
            const last = await this.prisma.externalSyncLog.findFirst({
              where: { tenantId: config.tenantId, provider: 'icount', entityType: 'documents' },
              orderBy: { startedAt: 'desc' }, select: { startedAt: true },
            });
            if (last && Date.now() - last.startedAt.getTime() < schedule.intervalMinutes * 60_000) return;
            this.attemptedAt.set(config.tenantId, Date.now());
            const results = await this.sync.runSync(config.tenantId, ['documents']);
            const failed = results.length === 0 || results.some((result) => result.errorNote || result.receiptPersisted !== true);
            const report = results.find((result) => result.entityType === 'documents')?.report;
            if (!results.length || !results.every(syncResultConfirmed)) {
              await this.alerts.createAlert({
                severity: 'attention', category: 'integration_sync', entityType: 'integration', entityId: 'icount',
                entityLabel: 'iCount', title: failed ? 'iCount synchronization failed' : 'iCount document reconciliation needs review',
                detail: failed ? 'Review the latest synchronization result in /app/settings/icount.'
                  : `Document mirror: ${report?.outcome ?? 'incomplete'}; external statement: ${report?.clientLedger?.outcome ?? 'incomplete'}. Review /app/settings/icount; native balances are not compared.`,
              });
            } else {
              await this.alerts.resolveByEntity('integration', 'icount', 'integration_sync');
            }
          } catch (error) {
            // Manual and scheduled execution share the same tenant exclusion.
            if (error instanceof Error && error.message === 'ICOUNT_SYNC_ALREADY_RUNNING') return;
            this.logger.warn('ICOUNT_SCHEDULED_SYNC_FAILED');
            await this.alerts.createAlert({
              severity: 'attention', category: 'integration_sync', entityType: 'integration', entityId: 'icount',
              entityLabel: 'iCount', title: 'iCount synchronization failed',
              detail: 'Review the integration and latest synchronization result in /app/settings/icount.',
            });
          }
        });
      }
    } finally { this.running = false; }
  }
}
