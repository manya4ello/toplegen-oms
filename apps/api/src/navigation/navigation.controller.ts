import { Controller, Get, Logger, UseGuards } from '@nestjs/common';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { RequirePermissions } from '../auth/permissions.decorator';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { InboxService } from '../inbox/inbox.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { AlertsService } from '../alerts/alerts.service';
import { TasksService } from '../tasks/tasks.service';
import { SupportService } from '../support/support.service';
import { ClaimsService } from '../claims/claims.service';

@Controller('navigation')
@UseGuards(AuthGuard, PermissionsGuard)
export class NavigationController {
  private readonly logger = new Logger(NavigationController.name);

  constructor(
    private readonly tenantContext: TenantContextService,
    private readonly inboxService: InboxService,
    private readonly rfqsService: RfqsService,
    private readonly alertsService: AlertsService,
    private readonly tasksService: TasksService,
    private readonly supportService: SupportService,
    private readonly claimsService: ClaimsService,
  ) {}

  /**
   * Helper: run a badge counter, swallow any error, log it.
   * Keeps a single sub-count failure from breaking the whole endpoint (the
   * cause of the 500s observed in BUG-097 during company creation).
   */
  private async safeCount(
    label: string,
    fn: () => Promise<number>,
  ): Promise<number> {
    try {
      return await fn();
    } catch (err) {
      this.logger.warn(
        `badges.${label} failed: ${err instanceof Error ? err.message : err}`,
      );
      return 0;
    }
  }

  @Get('badges')
  @RequirePermissions('dashboard.read')
  async getBadges(@CurrentUser() actor: AuthUser) {
    const tenantId = this.tenantContext.getTenantId();

    // Each count is independent — a failure in one must NOT take down the rest.
    // Badge endpoints hit six services; in-memory caches can be cold, tenants
    // can have weird state, etc. Always return a number, never a 500.
    const [
      inboxCount,
      alertsCount,
      rfqCount,
      tasksCount,
      supportCount,
      claimsCount,
    ] = await Promise.all([
      this.safeCount('inbox', async () => {
        if (!actor.permissions.includes('inbox.read')) return 0;
        return (await this.inboxService.getThreadMetrics(actor)).untriaged;
      }),
      this.safeCount('alerts', async () => {
        const ws = await this.alertsService.getAlertsWorkspace();
        return ws.summary.open;
      }),
      this.safeCount('rfqs', async () => {
        const rfqs = await this.rfqsService.listRfqs();
        return rfqs.filter(
          (r) => r.status === 'new' || r.status === 'under_review',
        ).length;
      }),
      this.safeCount('tasks', async () => {
        const ws = await this.tasksService.getMyTasks(actor.id);
        return (ws.summary?.overdue ?? 0) + (ws.summary?.dueToday ?? 0);
      }),
      this.safeCount('support', async () => {
        const tickets = await this.supportService.listTickets(
          { tenantId, createdById: actor.id },
          actor.id,
          'tenant',
        );
        return tickets.items.filter((t) => t.hasUnread).length;
      }),
      this.safeCount('claims', async () => {
        const claims = await this.claimsService.listClaims();
        return claims.filter(
          (c) => c.status === 'open' || c.status === 'under_review',
        ).length;
      }),
    ]);

    return {
      inbox: inboxCount,
      alerts: alertsCount,
      rfqs: rfqCount,
      tasks: tasksCount,
      support: supportCount,
      claims: claimsCount,
    };
  }
}
