import { Injectable, Logger, OnApplicationBootstrap } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import { Cron, CronExpression } from '@nestjs/schedule';
import { AlertsService } from '../alerts/alerts.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';

/** Hourly, restart-safe 30/7-day reminders, using the existing durable alert history. */
@Injectable()
export class ServiceAccountExpiryService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ServiceAccountExpiryService.name);
  private running = false;
  constructor(private readonly db: PrismaService, private readonly context: TenantContextService,
    private readonly modules: ModuleRef) {}

  async onApplicationBootstrap() {
    if (process.env.NODE_ENV !== 'test') await this.scheduledScan();
  }

  @Cron(CronExpression.EVERY_HOUR)
  async scheduledScan() {
    if (process.env.NODE_ENV === 'test') return;
    try { await this.scan(); } catch { this.logger.warn('Service account expiry scan failed; the next scheduled scan will retry'); }
  }

  async scan(now = new Date()): Promise<void> {
    if (this.running || !this.db.connectionEnabled) return;
    this.running = true;
    try {
      const tenantId = this.context.getTenantId();
      await this.context.run(tenantId, async () => {
        const alerts = this.modules.get(AlertsService, { strict: false });
        const [tokens, admins, openAlerts] = await Promise.all([
          this.db.apiToken.findMany({ where: { tenantId, revokedAt: null, expiresAt: { gt: now },
            user: { tenantId, principalType: 'service', isActive: true } },
            select: { id: true, name: true, expiresAt: true, user: { select: { displayName: true } } } }),
          this.db.authUser.findMany({ where: { tenantId, principalType: 'human', isActive: true,
            rolesJson: { array_contains: ['system_admin'] } }, select: { id: true }, orderBy: { id: 'asc' } }),
          this.db.sysAlert.findMany({ where: { tenantId, entityType: 'service_account', status: 'open',
            category: { in: ['service_token_expiry_30', 'service_token_expiry_7'] } },
            select: { entityId: true, category: true } }),
        ]);
        const active = new Set(tokens.map((token) => token.id));
        for (const alert of openAlerts) {
          if (!active.has(alert.entityId)) await alerts.resolveByEntity('service_account', alert.entityId, alert.category);
        }
        if (!admins.length) return;
        for (const token of tokens) {
          const remaining = (token.expiresAt.getTime() - now.getTime()) / 86_400_000;
          const milestone = remaining <= 7 ? 7 : remaining <= 30 ? 30 : null;
          if (!milestone) continue;
          const category = `service_token_expiry_${milestone}`;
          // An acknowledged alert is also proof: never recreate it after a restart or cooldown.
          const sent = await this.db.sysAlert.findFirst({ where: { tenantId, entityType: 'service_account', entityId: token.id, category }, select: { id: true } });
          if (sent) continue;
          await alerts.createAlert({ severity: milestone === 7 ? 'attention' : 'info', category,
            title: `Service account token expires within ${milestone} days`,
            detail: `${token.user.displayName}: ${token.name}. Valid until ${token.expiresAt.toISOString().slice(0, 10)}. Review /app/settings/service-accounts.`,
            dueAt: token.expiresAt.toISOString(), entityType: 'service_account', entityId: token.id,
            entityLabel: token.user.displayName, responsibleUserId: admins[0]!.id });
        }
      });
    } finally { this.running = false; }
  }
}
