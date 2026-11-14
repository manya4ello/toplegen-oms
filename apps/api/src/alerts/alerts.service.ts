import {
  Inject,
  Injectable,
  Logger,
  ForbiddenException,
  NotFoundException,
  OnModuleInit,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import { cloneDefaultAlerts, DEFAULT_ALERTS } from './alerts.seed';
import type {
  AcknowledgeAlertRequest,
  AlertListItem,
  AlertsWorkspace,
  CreateAlertInput,
} from './alerts.types';
import { MessengerService } from '../messenger/messenger.service';
import { NotificationsService } from '../notifications/notifications.service';
import { SseService } from '../events/sse.service';
import { TasksService } from '../tasks/tasks.service';

@Injectable()
export class AlertsService implements OnModuleInit {
  private readonly logger = new Logger(AlertsService.name);
  private alerts = cloneDefaultAlerts();
  private cachedTenantId: string | null = null;
  private cacheGeneration = 0;

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly messengerService: MessengerService,
    @Inject(forwardRef(() => NotificationsService))
    private readonly notificationsService: NotificationsService,
    private readonly tenantContext: TenantContextService,
    private readonly tasksService: TasksService,
    @Optional() private readonly sseService?: SseService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    this.alerts = await this.loadFromPrisma();
    await this.ensureControlledLinks();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      const generation = this.cacheGeneration;
      const alerts = await this.loadFromPrisma();
      await this.ensureControlledLinks(alerts);
      if (generation !== this.cacheGeneration) return this.ensureCache();
      this.alerts = alerts;
      this.cachedTenantId = tid;
    }
  }

  invalidateCache(): void {
    this.cacheGeneration += 1;
    this.cachedTenantId = null;
  }

  private isPurchaseOrderPayable(input: Pick<CreateAlertInput, 'entityType' | 'category'>): boolean {
    return input.entityType === 'purchase_order' && input.category === 'new_payable';
  }

  private async lockActivePayableOrder(tx: Prisma.TransactionClient, tenantId: string, purchaseOrderId: string) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, purchaseOrderId)}))`);
    const order = await tx.procPurchaseOrder.findFirst({
      where: { id: purchaseOrderId, tenantId }, select: { status: true },
    });
    return Boolean(order && order.status !== 'cancelled');
  }

  private alertDedupKey(
    input: Pick<CreateAlertInput, 'entityType' | 'entityId' | 'category'>,
  ): string {
    return [input.entityType, input.entityId, input.category]
      .map((value) => `${value.length}:${value}`)
      .join('|');
  }

  private isUniqueConflict(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002',
    );
  }

  private async assertCanAcknowledge(
    alert: AlertListItem,
    actor: AuthUser,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    if (actor.permissions.includes('tasks.oversee')) return;
    if (!alert.controlledTaskId) {
      throw new ForbiddenException(
        'Only a work overseer can acknowledge an unassigned alert',
      );
    }
    const visibleTask = await this.prismaService.task.findFirst({
      where: {
        id: alert.controlledTaskId,
        tenantId: this.tenantContext.getTenantId(),
        OR: [
          { assigneeId: actor.id },
          { creatorId: actor.id },
          { executorId: actor.id },
        ],
      },
      select: { id: true },
    });
    if (!visibleTask) {
      throw new ForbiddenException(
        'Only the task owner, executor, creator, or work overseer can acknowledge this alert',
      );
    }
  }

  async getAlertsWorkspace(): Promise<AlertsWorkspace> {
    await this.ensureCache();
    const openAlerts = this.alerts.filter((item) => item.status === 'open');

    return {
      summary: {
        critical: openAlerts.filter((item) => item.severity === 'critical')
          .length,
        attention: openAlerts.filter((item) => item.severity === 'attention')
          .length,
        info: openAlerts.filter((item) => item.severity === 'info').length,
        open: openAlerts.length,
        acknowledged: this.alerts.filter(
          (item) => item.status === 'acknowledged',
        ).length,
      },
      items: this.alerts,
    };
  }

  async listEntityAlerts(entityType: string, entityId: string) {
    await this.ensureCache();
    return this.alerts.filter(
      (item) => item.entityType === entityType && item.entityId === entityId,
    );
  }

  async acknowledgeAlert(
    alertId: string,
    _input: AcknowledgeAlertRequest,
    actor: AuthUser,
  ): Promise<{ alert: AlertListItem }> {
    await this.ensureCache();
    const alert = this.alerts.find((item) => item.id === alertId);

    if (!alert) {
      throw new NotFoundException('Alert not found');
    }
    await this.assertCanAcknowledge(alert, actor);

    const acknowledgedAt = new Date().toISOString();

    if (this.prismaService.connectionEnabled) {
      const result = await this.prismaService.sysAlert.updateMany({
        where: {
          id: alert.id,
          tenantId: this.tenantContext.getTenantId(),
          status: 'open',
        },
        data: {
          status: 'acknowledged',
          acknowledgedAt,
          acknowledgedBy: actor.displayName,
          dedupKey: null,
        },
      });
      if (result.count === 0) {
        throw new NotFoundException('Open alert not found');
      }
    }

    alert.status = 'acknowledged';
    alert.acknowledgedAt = acknowledgedAt;
    alert.acknowledgedBy = actor.displayName;

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'alert.acknowledged',
      entityType: 'alert',
      entityId: alert.id,
      entityLabel: alert.title,
      detail: {
        category: alert.category,
        entityType: alert.entityType,
        entityId: alert.entityId,
      },
    });

    const openCount = this.alerts.filter((a) => a.status === 'open').length;
    this.sseService?.emitAlertsCount(openCount);

    return { alert };
  }

  async createAlert(input: CreateAlertInput): Promise<void> {
    const cooldownMs = 24 * 3600 * 1000;
    const protectedPayable = this.prismaService.connectionEnabled && this.isPurchaseOrderPayable(input);
    if (!protectedPayable) {
      await this.ensureCache();
      // Ordinary alerts keep the existing open dedup and acknowledged cooldown.
      const duplicate = this.alerts.some((alert) => {
        if (alert.entityType !== input.entityType || alert.entityId !== input.entityId || alert.category !== input.category) return false;
        if (alert.status === 'open') return true;
        return alert.status === 'acknowledged' && alert.acknowledgedAt !== null
          && Date.now() - new Date(alert.acknowledgedAt).getTime() < cooldownMs;
      });
      if (duplicate) return;
    }

    const tenantId = this.tenantContext.getTenantId();
    const now = new Date().toISOString();
    const alertId = randomUUID();
    const alert: AlertListItem = {
      id: alertId,
      severity: input.severity,
      status: 'open',
      category: input.category,
      title: input.title,
      detail: input.detail,
      dueAt: input.dueAt ?? null,
      entityType: input.entityType,
      entityId: protectedPayable ? input.entityId.toLowerCase() : input.entityId,
      entityLabel: input.entityLabel,
      controlledTaskId: input.controlledTaskId ?? null,
      acknowledgedAt: null,
      acknowledgedBy: null,
      createdAt: now,
    };

    if (this.prismaService.connectionEnabled) {
      const dedupKey = this.alertDedupKey(alert);
      let persisted = false;
      let committedControlledTaskId = alert.controlledTaskId;

      for (let attempt = 1; attempt <= 3; attempt += 1) {
        try {
          let transactionControlledTaskId = alert.controlledTaskId;
          const created = await this.prismaService.$transaction(async (tx) => {
            if (protectedPayable) {
              if (!(await this.lockActivePayableOrder(tx, tenantId, alert.entityId))) return false;
              const duplicate = await tx.sysAlert.findFirst({
                where: {
                  tenantId,
                  category: alert.category,
                  entityType: alert.entityType,
                  entityId: { equals: alert.entityId, mode: 'insensitive' },
                  OR: [
                    { status: 'open' },
                    { status: 'acknowledged', acknowledgedAt: { gt: new Date(Date.now() - cooldownMs).toISOString() } },
                  ],
                },
                select: { id: true },
              });
              if (duplicate) return false;
            }
            const controlledTask = transactionControlledTaskId
              ? null
              : await this.tasksService.ensureAlertExceptionTask(
                  {
                    alertId,
                    title: alert.title,
                    detail: alert.detail,
                    severity: alert.severity,
                    category: alert.category,
                    entityType: alert.entityType,
                    entityId: alert.entityId,
                    entityLabel: alert.entityLabel,
                    dueAt: alert.dueAt,
                    responsibleUserId: input.responsibleUserId ?? null,
                  },
                  tx,
                );
            transactionControlledTaskId =
              transactionControlledTaskId ?? controlledTask?.id ?? null;
            await tx.sysAlert.create({
              data: {
                id: alertId,
                tenantId,
                dedupKey,
                severity: alert.severity,
                status: alert.status,
                category: alert.category,
                title: alert.title,
                detail: alert.detail,
                dueAt: alert.dueAt,
                entityType: alert.entityType,
                entityId: alert.entityId,
                entityLabel: alert.entityLabel,
                controlledTaskId: transactionControlledTaskId,
              },
            });
            return true;
          });
          if (!created) return;
          committedControlledTaskId = transactionControlledTaskId;
          persisted = true;
          break;
        } catch (err) {
          if (this.isUniqueConflict(err)) {
            const existing = await this.prismaService.sysAlert.findFirst({
              where: {
                tenantId,
                dedupKey,
                status: 'open',
              },
              select: { id: true },
            });
            if (existing) return;
            if (attempt < 3) continue;
          }

          this.logger.error(
            `Failed to persist alert (category=${alert.category}, entityId=${alert.entityId}): ${err instanceof Error ? err.message : String(err)}`,
          );
          return;
        }
      }

      if (!persisted) return;
      alert.controlledTaskId = committedControlledTaskId;
    }
    if (!protectedPayable) {
      this.alerts.unshift(alert);
      this.sseService?.emitAlertsCount(this.alerts.filter((a) => a.status === 'open').length);
    }
    try {
      if (protectedPayable) {
        // Cancellation may have committed since the alert insert. Do not
        // publish the insert snapshot into the cache or dispatch it from there.
        this.invalidateCache();
        const openCount = this.sseService && await this.prismaService.sysAlert.count({ where: { tenantId, status: 'open' } });
        const open = await this.prismaService.sysAlert.findFirst({ where: { id: alertId, tenantId, status: 'open' }, select: { id: true } });
        if (!open) return;
        if (openCount !== undefined) this.sseService?.emitAlertsCount(openCount);
      }
      await this.notificationsService.dispatch(input, alertId);
    } catch (err) {
      this.logger.error(
        `Failed to dispatch alert notification (alertId=${alertId}): ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  async resolveByEntity(
    entityType: string,
    entityId: string,
    category: string,
  ): Promise<void> {
    const now = new Date().toISOString();
    const matching = this.alerts.filter(
      (a) =>
        a.entityType === entityType &&
        a.entityId === entityId &&
        a.category === category &&
        a.status !== 'acknowledged',
    );

    if (matching.length === 0) {
      return;
    }

    if (this.prismaService.connectionEnabled) {
      await this.prismaService.sysAlert.updateMany({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          entityType,
          entityId,
          category,
          status: { not: 'acknowledged' },
        },
        data: {
          status: 'acknowledged',
          acknowledgedAt: now,
          dedupKey: null,
        },
      });
    }

    for (const alert of matching) {
      alert.status = 'acknowledged';
      alert.acknowledgedAt = now;
    }
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.sysAlert.count();

    if (
      !force &&
      process.env.DATABASE_BASELINE_SEED !== 'force' &&
      (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')
    ) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    for (const entry of DEFAULT_ALERTS) {
      await this.prismaService.sysAlert.upsert({
        where: { id: entry.id },
        update: {
          severity: entry.severity,
          status: entry.status,
          category: entry.category,
          title: entry.title,
          detail: entry.detail,
          dueAt: entry.dueAt,
          entityType: entry.entityType,
          entityId: entry.entityId,
          entityLabel: entry.entityLabel,
          acknowledgedAt: entry.acknowledgedAt,
          acknowledgedBy: entry.acknowledgedBy,
          controlledTaskId: entry.controlledTaskId,
          dedupKey: entry.status === 'open' ? this.alertDedupKey(entry) : null,
        },
        create: {
          id: entry.id,
          tenantId,
          severity: entry.severity,
          status: entry.status,
          category: entry.category,
          title: entry.title,
          detail: entry.detail,
          dueAt: entry.dueAt,
          entityType: entry.entityType,
          entityId: entry.entityId,
          entityLabel: entry.entityLabel,
          acknowledgedAt: entry.acknowledgedAt,
          acknowledgedBy: entry.acknowledgedBy,
          controlledTaskId: entry.controlledTaskId,
          dedupKey: entry.status === 'open' ? this.alertDedupKey(entry) : null,
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_ALERTS.map((e) => e.id);
    await this.prismaService.sysAlert.deleteMany({
      where: { id: { in: ids } },
    });
    this.alerts = await this.loadFromPrisma();
  }

  private async loadFromPrisma(): Promise<AlertListItem[]> {
    const alerts = await this.prismaService.sysAlert.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      orderBy: { dueAt: 'asc' },
    });

    return alerts.map((entry) => ({
      id: entry.id,
      severity: entry.severity as AlertListItem['severity'],
      status: entry.status as AlertListItem['status'],
      category: entry.category,
      title: entry.title,
      detail: entry.detail,
      dueAt: entry.dueAt,
      entityType: entry.entityType,
      entityId: entry.entityId,
      entityLabel: entry.entityLabel,
      controlledTaskId: entry.controlledTaskId,
      acknowledgedAt: entry.acknowledgedAt,
      acknowledgedBy: entry.acknowledgedBy,
      createdAt: entry.createdAt.toISOString(),
    }));
  }

  private async ensureControlledLinks(alerts = this.alerts): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    for (const alert of alerts) {
      if (alert.status !== 'open' || alert.controlledTaskId) continue;
      const input = {
        alertId: alert.id,
        title: alert.title,
        detail: alert.detail,
        severity: alert.severity,
        category: alert.category,
        entityType: alert.entityType,
        entityId: alert.entityId,
        entityLabel: alert.entityLabel,
        dueAt: alert.dueAt,
      };
      if (this.isPurchaseOrderPayable(alert)) {
        const tenantId = this.tenantContext.getTenantId();
        alert.controlledTaskId = await this.prismaService.$transaction(async (tx) => {
          if (!(await this.lockActivePayableOrder(tx, tenantId, alert.entityId))) return null;
          const [current] = await tx.$queryRaw<Array<{ controlledTaskId: string | null }>>(Prisma.sql`
            SELECT "controlledTaskId" FROM sys_alerts
            WHERE id = ${alert.id}::uuid AND "tenantId" = ${tenantId} AND status = 'open'
              AND category = ${alert.category} AND "entityType" = ${alert.entityType}
              AND lower("entityId") = ${alert.entityId.toLowerCase()}
            FOR UPDATE
          `);
          if (!current || current.controlledTaskId) return current?.controlledTaskId ?? null;
          const task = await this.tasksService.ensureAlertExceptionTask(input, tx);
          await tx.sysAlert.updateMany({ where: { id: alert.id, tenantId }, data: { controlledTaskId: task.id } });
          return task.id;
        });
        continue;
      }
      const task = await this.tasksService.ensureAlertExceptionTask(input);
      alert.controlledTaskId = task.id;
      await this.prismaService.sysAlert.updateMany({
        where: {
          id: alert.id,
          tenantId: this.tenantContext.getTenantId(),
          controlledTaskId: null,
        },
        data: { controlledTaskId: task.id },
      });
    }
  }
}
