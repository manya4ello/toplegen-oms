import { assertOperationalSalesOrder } from '../sales-orders/sales-order-history';
import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma, type PrismaClient } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import type { AuthUser } from '../auth/auth.types';
import { toTaskItem } from './task-mapper';
import { canReviewQuality, resolveQualitySource, startQuality, transitionQuality, type QualityRecord, type QualityStart } from './corrective-action';
import {
  ACTIVE_TASK_STATUSES,
  ACTIVE_TASK_STATUS_SET,
  TASK_EXECUTOR_TYPES,
  TASK_PRIORITIES,
  TASK_SOURCE_TYPES,
  TASK_STATUSES,
  TASK_WAITING_PARTY_TYPES,
  type TaskStatus,
  type ActivateControlledTaskRequest,
  type CreateAlertExceptionTaskInput,
  type CreateCaptureTaskInput,
  type CreateTaskRequest,
  type TaskDetail,
  type TaskAssigneeItem,
  type TaskItem,
  type TasksWorkspace,
  type TransitionControlledSourceTaskInput,
  type UpdateTaskRequest,
} from './tasks.types';

const EXECUTOR_TYPES = new Set(TASK_EXECUTOR_TYPES);
const PRIORITIES = new Set(TASK_PRIORITIES);
const PUBLIC_SOURCE_TYPES = new Set(
  TASK_SOURCE_TYPES.filter(
    (sourceType) =>
      sourceType !== 'legacy' &&
      sourceType !== 'sales_order' &&
      sourceType !== 'purchase_order' &&
      sourceType !== 'shipment' &&
      sourceType !== 'system_alert',
  ),
);
const STATUSES = new Set(TASK_STATUSES);
const WAITING_PARTY_TYPES = new Set(TASK_WAITING_PARTY_TYPES);

type DbClient = Prisma.TransactionClient | PrismaService | PrismaClient;

type FalsePositiveCaptureTask = {
  taskId: string;
  captureId: string;
  durableSourceId?: string | null;
  requireOpen?: boolean;
};

type CaptureTaskProtection = {
  status: 'already_terminal' | 'protected';
  taskId: string;
  reasonCode: string;
  canceledHandoffIds: string[];
};
type DurableAuditEvent = Awaited<
  ReturnType<AuditService['recordEventDurably']>
>;

@Injectable()
export class TasksService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly auditService: AuditService,
    private readonly handoffsService: HandoffsService,
  ) {}

  private get tenantId(): string {
    return this.tenantContext.getTenantId();
  }

  private async nextTaskNumber(
    client: DbClient,
  ): Promise<{ taskNo: string; taskSeq: number }> {
    await client.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${this.tenantId}, 0::bigint))`,
    );
    const last = await client.task.findFirst({
      where: { tenantId: this.tenantId },
      orderBy: { taskSeq: 'desc' },
      select: { taskSeq: true },
    });
    const taskSeq = (last?.taskSeq ?? 0) + 1;
    return {
      taskSeq,
      taskNo: `TASK-${String(taskSeq).padStart(3, '0')}`,
    };
  }

  private actorRole(actor: AuthUser): string | null {
    return actor.roles[0] ?? null;
  }

  private eventData(
    taskId: string,
    eventType: string,
    actor: Pick<AuthUser, 'id' | 'displayName' | 'roles' | 'principalType'>,
    detail: Record<string, unknown> = {},
  ) {
    return {
      id: randomUUID(),
      tenantId: this.tenantId,
      taskId,
      eventType,
      actorType: actor.principalType === 'service' ? 'system' : 'human',
      actorId: actor.id,
      actorName: actor.displayName,
      actorRoleCode: actor.roles[0] ?? null,
      detailJson: detail as Prisma.InputJsonValue,
    };
  }

  private systemEventData(
    taskId: string,
    eventType: string,
    detail: Record<string, unknown>,
  ) {
    return {
      id: randomUUID(),
      tenantId: this.tenantId,
      taskId,
      eventType,
      actorType: 'system',
      actorId: null,
      actorName: 'Toplegen',
      actorRoleCode: null,
      detailJson: detail as Prisma.InputJsonValue,
    };
  }

  private isTaskNumberConflict(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002',
    );
  }

  private parseDate(
    value: string | null | undefined,
    field: string,
  ): Date | null | undefined {
    if (value === undefined) return undefined;
    if (value === null || value === '') return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be a valid date`);
    }
    return parsed;
  }

  private readRoles(value: unknown): string[] {
    return Array.isArray(value)
      ? value.filter((role): role is string => typeof role === 'string')
      : [];
  }

  private assertEnumValue(
    value: unknown,
    allowed: ReadonlySet<string>,
    field: string,
  ): void {
    if (
      value !== undefined &&
      value !== null &&
      (typeof value !== 'string' || !allowed.has(value))
    ) {
      throw new BadRequestException(`${field} is invalid`);
    }
  }

  private visibilityWhere(actor: AuthUser): Prisma.TaskWhereInput {
    if (actor.permissions.includes('tasks.oversee')) return {};
    return {
      OR: [
        { assigneeId: actor.id },
        { creatorId: actor.id },
        { executorId: actor.id },
      ],
    };
  }

  private async resolveAssignee(
    assigneeId: string,
    client: DbClient = this.prismaService,
  ) {
    const user = await client.authUser.findFirst({
      where: { id: assigneeId, tenantId: this.tenantId, isActive: true },
      select: { id: true, displayName: true, rolesJson: true },
    });
    if (!user)
      throw new BadRequestException(
        'assigneeId must identify an active tenant user',
      );
    return {
      id: user.id,
      name: user.displayName,
      roles: this.readRoles(user.rolesJson),
    };
  }

  private assertRoleAssignment(
    roleCode: string,
    assigneeRoles: string[],
  ): void {
    if (!roleCode.trim())
      throw new BadRequestException('responsibleRoleCode is required');
    if (!assigneeRoles.includes(roleCode)) {
      throw new BadRequestException(
        'responsibleRoleCode must belong to the responsible user',
      );
    }
  }

  private normalizeCaptureRoleCode(
    roleCode: string | null | undefined,
  ): string {
    const normalized = roleCode?.trim() || 'sales_manager';
    return normalized === 'sales' ? 'sales_manager' : normalized;
  }

  private async resolveCaptureAssignment(
    input: CreateCaptureTaskInput,
    client: DbClient,
  ): Promise<{ id: string; name: string; roleCode: string }> {
    const requestedRole = this.normalizeCaptureRoleCode(
      input.responsibleRoleCode,
    );
    if (input.assigneeId) {
      const explicit = await this.resolveAssignee(input.assigneeId, client);
      this.assertRoleAssignment(requestedRole, explicit.roles);
      return { id: explicit.id, name: explicit.name, roleCode: requestedRole };
    }

    const requestedAlias = input.responsibleRoleCode?.trim() || null;
    const fallbackRoles =
      requestedAlias === null || requestedAlias === 'sales'
        ? [requestedRole, 'commercial_director', 'director', 'system_admin']
        : [requestedRole];
    const users = (
      await client.authUser.findMany({
        where: { tenantId: this.tenantId, isActive: true },
        select: { id: true, displayName: true, rolesJson: true },
      })
    )
      .map((user) => ({
        id: user.id,
        name: user.displayName,
        roles: this.readRoles(user.rolesJson),
      }))
      .sort(
        (left, right) =>
          left.name.localeCompare(right.name) ||
          left.id.localeCompare(right.id),
      );

    const actorCandidate = input.actorId
      ? users.find((user) => user.id === input.actorId)
      : null;
    if (actorCandidate?.roles.includes(requestedRole)) {
      return {
        id: actorCandidate.id,
        name: actorCandidate.name,
        roleCode: requestedRole,
      };
    }

    for (const roleCode of fallbackRoles) {
      const candidate = users.find((user) => user.roles.includes(roleCode));
      if (candidate) {
        return { id: candidate.id, name: candidate.name, roleCode };
      }
    }
    throw new BadRequestException(
      'No active tenant user has a supported capture responsibility role',
    );
  }

  private assertNextAction(nextAction: string | null | undefined): string {
    const value = nextAction?.trim();
    if (!value)
      throw new BadRequestException(
        'nextAction is required for active controlled work',
      );
    return value;
  }

  private assertWaitingContext(input: {
    waitingPartyType?: string | null;
    waitingPartyName?: string | null;
    waitingReason?: string | null;
  }): void {
    const completeParty = Boolean(
      input.waitingPartyType?.trim() && input.waitingPartyName?.trim(),
    );
    if (!completeParty && !input.waitingReason?.trim()) {
      throw new BadRequestException(
        'Waiting work requires a waiting party or reason',
      );
    }
  }

  private canManage(task: TaskItem, actor: AuthUser): boolean {
    return (
      actor.id === task.assigneeId ||
      actor.id === task.creatorId ||
      actor.id === task.executorId ||
      actor.permissions.includes('tasks.oversee')
    );
  }

  private updateEventType(
    request: UpdateTaskRequest,
    currentStatus: TaskStatus,
  ): string {
    if (request.status && request.status !== currentStatus)
      return 'status_changed';
    if (
      request.executorType ||
      request.executorId !== undefined ||
      request.executorName !== undefined
    ) {
      return 'executor_changed';
    }
    return 'updated';
  }

  private async createWithTaskNumber<T>(
    callback: (
      tx: Prisma.TransactionClient,
      taskNumber: { taskNo: string; taskSeq: number },
    ) => Promise<T>,
  ): Promise<T> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await this.prismaService.$transaction(async (tx) => {
          const taskNumber = await this.nextTaskNumber(tx);
          return callback(tx, taskNumber);
        });
      } catch (error) {
        if (!this.isTaskNumberConflict(error) || attempt === 2) throw error;
      }
    }
    throw new ConflictException('Could not allocate a task number');
  }

  async getMyTasks(
    actorId: string,
    includeCompleted = false,
  ): Promise<TasksWorkspace> {
    const rows = await this.prismaService.task.findMany({
      where: {
        tenantId: this.tenantId,
        ...(includeCompleted ? {} : { status: { in: ACTIVE_TASK_STATUSES } }),
        OR: [
          { assigneeId: actorId },
          { creatorId: actorId },
          { executorId: actorId },
        ],
      },
      include: { alerts: { where: { status: 'open' }, select: { id: true } } },
      orderBy: [{ dueDate: 'asc' }, { createdAt: 'asc' }],
    });

    const items = rows.map((entry) =>
      toTaskItem(entry as unknown as Record<string, unknown>),
    );
    const now = new Date();
    const todayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );
    const tomorrowStart = new Date(todayStart);
    tomorrowStart.setUTCDate(tomorrowStart.getUTCDate() + 1);

    return {
      summary: {
        overdue: items.filter((task) => task.isOverdue).length,
        dueToday: items.filter((task) => {
          if (!task.dueDate || task.isOverdue || task.status === 'waiting')
            return false;
          const due = new Date(task.dueDate);
          return due >= todayStart && due < tomorrowStart;
        }).length,
        upcoming: items.filter((task) => {
          if (!task.dueDate || task.isOverdue || task.status === 'waiting')
            return false;
          return new Date(task.dueDate) >= tomorrowStart;
        }).length,
        waiting: items.filter((task) => task.status === 'waiting').length,
        noDate: items.filter(
          (task) => !task.dueDate && ACTIVE_TASK_STATUS_SET.has(task.status),
        ).length,
        total: items.length,
      },
      items,
    };
  }

  async listAssignees(humansOnly = false): Promise<{ items: TaskAssigneeItem[] }> {
    const rows = await this.prismaService.authUser.findMany({
      where: { tenantId: this.tenantId, isActive: true, principalType: humansOnly ? 'human' : { not: 'service' } },
      select: {
        id: true,
        login: true,
        displayName: true,
        rolesJson: true,
      },
      orderBy: [{ displayName: 'asc' }, { id: 'asc' }],
    });
    return {
      items: rows.map((user) => ({
        id: user.id,
        login: user.login,
        displayName: user.displayName,
        roles: this.readRoles(user.rolesJson),
      })),
    };
  }

  async getTasksByEntity(
    filters: {
      rfqId?: string;
      quotationId?: string;
      salesOrderId?: string;
      purchaseOrderId?: string;
      shipmentId?: string;
      companyId?: string;
      claimId?: string;
      inventoryMovementId?: string;
      supportTicketId?: string;
    },
    actor: AuthUser,
  ): Promise<TaskItem[]> {
    const { inventoryMovementId, supportTicketId, ...entityFilters } = filters;
    if (inventoryMovementId && supportTicketId) throw new BadRequestException('Select one corrective-action source');
    const sourceId = inventoryMovementId || supportTicketId;
    if (sourceId && !actor.permissions.includes(inventoryMovementId ? 'inventory.read' : 'dashboard.read')) {
      throw new ForbiddenException('Permission to read the source is required');
    }
    const rows = await this.prismaService.task.findMany({
      where: {
        tenantId: this.tenantId,
        ...entityFilters,
        ...(sourceId && { AND: [
          { correctiveActionJson: { path: ['sourceKind'], equals: inventoryMovementId ? 'inventory_movement' : 'support_ticket' } },
          { correctiveActionJson: { path: ['reference'], equals: sourceId } },
        ] }),
        ...this.visibilityWhere(actor),
      },
      include: { alerts: { where: { status: 'open' }, select: { id: true } } },
      orderBy: [{ status: 'asc' }, { dueDate: 'asc' }, { createdAt: 'asc' }],
    });
    return rows.map((entry) =>
      toTaskItem(entry as unknown as Record<string, unknown>),
    );
  }

  async getTask(id: string, actor?: AuthUser): Promise<TaskDetail> {
    const row = await this.prismaService.task.findFirst({
      where: {
        id,
        tenantId: this.tenantId,
        ...(actor ? this.visibilityWhere(actor) : {}),
      },
      include: {
        events: { orderBy: { createdAt: 'desc' }, take: 100 },
        handoffs: { orderBy: { createdAt: 'desc' }, take: 50 },
        alerts: { orderBy: { createdAt: 'desc' }, take: 50 },
        captures: {
          where: { primaryEntityType: 'inbox_thread' },
          select: { primaryEntityId: true },
          orderBy: { updatedAt: 'desc' },
          take: 1,
        },
      },
    });
    if (!row) throw new NotFoundException(`Task ${id} not found`);
    const item = toTaskItem({
      ...(row as unknown as Record<string, unknown>),
      sourceThreadId: row.captures?.[0]?.primaryEntityId ?? null,
    });
    const history = new Map((row.events ?? []).map(event => [event.id, event]));
    if (item.correctiveAction && history.size >= 100) {
      const qualityEvents = await this.prismaService.taskEvent.findMany({
        where: { tenantId: this.tenantId, taskId: id, eventType: { startsWith: 'corrective_action_' } },
      });
      for (const event of qualityEvents) history.set(event.id, event);
    }
    return {
      ...item,
      canManageCorrectiveAction: Boolean(actor?.permissions.includes('tasks.write') && this.canManage(item, actor)),
      canReviewCorrectiveAction: Boolean(actor && item.correctiveAction && canReviewQuality(actor, item.assigneeId, item.correctiveAction.sourceKind)),
      history: [...history.values()].sort((a,b) => b.createdAt.getTime() - a.createdAt.getTime()).map((event) => ({
        id: event.id,
        eventType: event.eventType,
        actorType: event.actorType,
        actorId: event.actorId,
        actorName: event.actorName,
        actorRoleCode: event.actorRoleCode,
        detail: event.detailJson as Record<string, unknown> | null,
        createdAt: event.createdAt.toISOString(),
      })),
      handoffs: (row.handoffs ?? []).map((handoff) => ({
        id: handoff.id,
        fromUserId: handoff.fromUserId,
        fromUserName: handoff.fromUserName,
        fromRoleCode: handoff.fromRoleCode,
        toUserId: handoff.toUserId,
        toUserName: handoff.toUserName,
        toRoleCode: handoff.toRoleCode,
        status: handoff.status,
        reason: handoff.reason,
        dueAt: handoff.dueAt?.toISOString() ?? null,
        acceptedAt: handoff.acceptedAt?.toISOString() ?? null,
        acceptedByUserId: handoff.acceptedByUserId,
        acceptedByUserName: handoff.acceptedByUserName,
        escalatedAt: handoff.escalatedAt?.toISOString() ?? null,
        escalationReason: handoff.escalationReason,
        createdAt: handoff.createdAt.toISOString(),
      })),
      alerts: (row.alerts ?? []).map((alert) => ({
        id: alert.id,
        severity: alert.severity,
        status: alert.status,
        category: alert.category,
        title: alert.title,
        detail: alert.detail,
        dueAt: alert.dueAt,
        createdAt: alert.createdAt.toISOString(),
      })),
    };
  }

  private async getTaskState(id: string): Promise<TaskItem> {
    const row = await this.prismaService.task.findFirst({
      where: { id, tenantId: this.tenantId },
    });
    if (!row) throw new NotFoundException(`Task ${id} not found`);
    return toTaskItem(row as unknown as Record<string, unknown>);
  }

  private async assertActiveSalesOrder(id: string, db: DbClient = this.prismaService): Promise<void> {
    const order = await db.salesOrder.findFirst({ where: { id, tenantId: this.tenantId } });
    if (!order) throw new NotFoundException('Sales order not found');
    assertOperationalSalesOrder(order);
  }

  async createTask(
    request: CreateTaskRequest,
    actor: AuthUser,
  ): Promise<TaskItem> {
    if ('salesOrderId' in request && typeof request.salesOrderId === 'string') await this.assertActiveSalesOrder(request.salesOrderId);
    const title = request.title?.trim();
    if (!title) throw new BadRequestException('title is required');
    if (!request.assigneeId)
      throw new BadRequestException('assigneeId is required');
    this.assertEnumValue(request.priority, PRIORITIES, 'priority');
    this.assertEnumValue(request.executorType, EXECUTOR_TYPES, 'executorType');
    this.assertEnumValue(request.sourceType, PUBLIC_SOURCE_TYPES, 'sourceType');
    const nextAction = this.assertNextAction(request.nextAction);
    if (request.processKey?.trim() === 'corrective_action' && !request.correctiveAction) {
      throw new BadRequestException('Start a corrective-action assessment to use this process');
    }
    const assignee = await this.resolveAssignee(request.assigneeId);
    this.assertRoleAssignment(request.responsibleRoleCode, assignee.roles);
    const executorType = request.executorType ?? 'human';

    const row = await this.createWithTaskNumber(async (tx, taskNumber) => {
      let quality: QualityRecord | undefined;
      if (request.correctiveAction !== undefined) {
        this.assertQualityTask(request.sourceType ?? 'manual', request.sourceId);
        quality = await startQuality(request.correctiveAction, this.tenantId, actor, tx);
        this.assertQualityClaim(quality, request.claimId, request.claimNo);
      }
      const task = await tx.task.create({
        data: {
          id: randomUUID(),
          tenantId: this.tenantId,
          ...taskNumber,
          title,
          status: 'open',
          priority: request.priority ?? 'normal',
          dueDate: this.parseDate(request.dueDate, 'dueDate') ?? null,
          notes: request.notes?.trim() || null,
          assigneeId: assignee.id,
          assigneeName: assignee.name,
          creatorId: actor.id,
          creatorName: actor.displayName,
          controlVersion: 1,
          processKey: request.processKey?.trim() || 'general',
          responsibleRoleCode: request.responsibleRoleCode.trim(),
          executorType,
          executorId:
            request.executorId ??
            (executorType === 'human' ? assignee.id : null),
          executorName:
            request.executorName?.trim() ||
            (executorType === 'human' ? assignee.name : null),
          nextAction,
          sourceType: request.sourceType ?? 'manual',
          sourceId: request.sourceId?.trim() || null,
          sourceLabel: request.sourceLabel?.trim() || null,
          exceptionReason: request.exceptionReason?.trim() || null,
          staleAt: this.parseDate(request.staleAt, 'staleAt') ?? null,
          activatedAt: new Date(),
          rfqId: request.rfqId || null,
          rfqNo: request.rfqNo || null,
          quotationId: request.quotationId || null,
          quotationNo: request.quotationNo || null,
          salesOrderId: request.salesOrderId || null,
          salesOrderNo: request.salesOrderNo || null,
          purchaseOrderId: request.purchaseOrderId || null,
          purchaseOrderNo: request.purchaseOrderNo || null,
          shipmentId: request.shipmentId || null,
          shipmentNo: request.shipmentNo || null,
          companyId: request.companyId || null,
          companyName: request.companyName || null,
          claimId: quality?.sourceKind === 'claim' ? quality.reference : request.claimId || null,
          claimNo: quality?.sourceKind === 'claim' ? quality.label : request.claimNo || null,
          ...(quality && { correctiveActionJson: quality, processKey: 'corrective_action' }),
        },
      });
      await tx.taskEvent.create({
        data: this.eventData(task.id, 'created', actor, {
          responsibleRoleCode: request.responsibleRoleCode,
          executorType,
          nextAction,
          sourceType: request.sourceType ?? 'manual',
          ...(quality && { correctiveAction: quality }),
        }),
      });
      if (task.assigneeId && task.assigneeId !== actor.id) {
        await this.handoffsService.createHandoff(
          {
            entityType: 'task',
            entityId: task.id,
            entityLabel: task.taskNo,
            controlledTaskId: task.id,
            fromUserId: actor.id,
            fromUserName: actor.displayName,
            fromRoleCode: this.actorRole(actor),
            toUserId: task.assigneeId,
            toUserName: task.assigneeName ?? assignee.name,
            toRoleCode: task.responsibleRoleCode,
            reason: 'Initial task assignment',
          },
          { client: tx, strict: true },
        );
      }
      return task;
    });

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'task.created',
      entityType: 'Task',
      entityId: row.id,
      entityLabel: row.taskNo,
      detail: {
        responsibleRoleCode: row.responsibleRoleCode,
        executorType: row.executorType,
      },
    });

    return this.getTask(row.id, actor);
  }

  private assertQualityTask(sourceType: string, sourceId?: string | null) {
    if (sourceType !== 'manual' || sourceId) throw new BadRequestException('Use a manually controlled task for a corrective action');
  }

  private assertQualityClaim(record: QualityRecord, claimId?: string | null, claimNo?: string | null) {
    if (record.sourceKind !== 'claim' && (claimId || claimNo)) {
      throw new BadRequestException('A secondary claim link is not supported on this quality task');
    }
    if (claimId && record.reference !== claimId) {
      throw new BadRequestException('The quality source must match the linked claim');
    }
  }

  async updateTask(
    id: string,
    request: UpdateTaskRequest,
    actor: AuthUser,
  ): Promise<TaskItem> {
    const existing = await this.getTaskState(id);
    if (existing.salesOrderId) await this.assertActiveSalesOrder(existing.salesOrderId);
    if (!this.canManage(existing, actor)) {
      throw new ForbiddenException(
        'Only the responsible user, creator, or work overseer can update this task',
      );
    }

    this.assertEnumValue(request.status, STATUSES, 'status');
    this.assertEnumValue(request.priority, PRIORITIES, 'priority');
    this.assertEnumValue(request.executorType, EXECUTOR_TYPES, 'executorType');
    this.assertEnumValue(
      request.waitingPartyType,
      WAITING_PARTY_TYPES,
      'waitingPartyType',
    );

    if (existing.controlVersion === 0) {
      const transitionFields = [
        request.status,
        request.assigneeId,
        request.responsibleRoleCode,
        request.executorType,
        request.nextAction,
      ];
      if (transitionFields.some((value) => value !== undefined)) {
        throw new BadRequestException(
          'Legacy or exception work must be activated before transition',
        );
      }
    }

    let quality: QualityRecord | undefined;
    let qualityDueDate: Date | undefined;
    let qualityStatus: TaskStatus | undefined;
    if (request.processKey?.trim() === 'corrective_action' && !existing.correctiveAction) {
      throw new BadRequestException('Start a corrective-action assessment to use this process');
    }
    if (request.correctiveAction !== undefined) {
      if (Object.keys(request).some(key => key !== 'correctiveAction')) throw new BadRequestException('Submit the corrective-action decision separately');
      if (!existing.controlVersion || !ACTIVE_TASK_STATUS_SET.has(existing.status) || !existing.assigneeId) throw new ConflictException('An active, assigned task is required');
      this.assertQualityTask(existing.sourceType, existing.sourceId);
      if (existing.correctiveAction) {
        if ((request.correctiveAction?.action === 'verify' || request.correctiveAction?.action === 'not_required')
          && !canReviewQuality(actor, existing.assigneeId, existing.correctiveAction.sourceKind)) {
          throw new ForbiddenException('An assigned human or work overseer with access to the source must review this decision');
        }
        const result = transitionQuality(existing.correctiveAction, request.correctiveAction, actor);
        quality = result.record;
        qualityDueDate = result.dueDate;
        qualityStatus = result.status;
      }
    } else if (existing.correctiveAction) {
      const terminal = existing.correctiveAction.phase === 'closed';
      if ((request.status && (['done', 'canceled'].includes(request.status) || (terminal && request.status !== existing.status)))
        || (request.processKey !== undefined && request.processKey !== 'corrective_action')
        || (existing.correctiveAction.plan && request.dueDate !== undefined
          && this.parseDate(request.dueDate, 'dueDate')?.toISOString() !== existing.dueDate)) {
        throw new ConflictException('Use the corrective-action assessment or verification to complete this task');
      }
    }
    const targetStatus = qualityStatus ?? request.status ?? existing.status;
    if (!quality && existing.status === 'waiting' && targetStatus === 'done') {
      throw new BadRequestException('Resume waiting work before completing it');
    }

    const data: Record<string, unknown> = {};
    if (request.title !== undefined) {
      const title = request.title.trim();
      if (!title) throw new BadRequestException('title is required');
      data.title = title;
    }
    if (request.priority !== undefined) data.priority = request.priority;
    if (request.notes !== undefined) data.notes = request.notes?.trim() || null;
    if (request.dueDate !== undefined)
      data.dueDate = this.parseDate(request.dueDate, 'dueDate');
    if (request.processKey !== undefined)
      data.processKey = request.processKey.trim() || 'general';
    if (request.nextAction !== undefined)
      data.nextAction = this.assertNextAction(request.nextAction);
    if (request.exceptionReason !== undefined)
      data.exceptionReason = request.exceptionReason?.trim() || null;
    if (request.staleAt !== undefined)
      data.staleAt = this.parseDate(request.staleAt, 'staleAt');

    const responsibleRoleCode =
      request.responsibleRoleCode?.trim() || existing.responsibleRoleCode;
    let assigneeId = existing.assigneeId;
    let assigneeName = existing.assigneeName;
    let assigneeRoles: string[] | null = null;
    if (
      request.assigneeId !== undefined &&
      request.assigneeId !== existing.assigneeId
    ) {
      const assignee = await this.resolveAssignee(request.assigneeId);
      assigneeId = assignee.id;
      assigneeName = assignee.name;
      assigneeRoles = assignee.roles;
      data.assigneeId = assignee.id;
      data.assigneeName = assignee.name;
    }
    if (request.responsibleRoleCode !== undefined || assigneeRoles) {
      if (!responsibleRoleCode)
        throw new BadRequestException('responsibleRoleCode is required');
      const roles =
        assigneeRoles ?? (await this.resolveAssignee(assigneeId ?? '')).roles;
      this.assertRoleAssignment(responsibleRoleCode, roles);
      data.responsibleRoleCode = responsibleRoleCode;
    }

    if (request.executorType !== undefined) {
      data.executorType = request.executorType;
    }
    if (request.executorId !== undefined)
      data.executorId = request.executorId?.trim() || null;
    if (request.executorName !== undefined)
      data.executorName = request.executorName?.trim() || null;

    if (targetStatus === 'waiting') {
      const waiting = {
        waitingPartyType: request.waitingPartyType ?? existing.waitingPartyType,
        waitingPartyName: request.waitingPartyName ?? existing.waitingPartyName,
        waitingReason: request.waitingReason ?? existing.waitingReason,
      };
      this.assertWaitingContext(waiting);
      data.waitingPartyType = waiting.waitingPartyType;
      data.waitingPartyId = request.waitingPartyId ?? existing.waitingPartyId;
      data.waitingPartyName = waiting.waitingPartyName?.trim() || null;
      data.waitingReason = waiting.waitingReason?.trim() || null;
    } else if (
      existing.status === 'waiting' ||
      request.waitingPartyType !== undefined ||
      request.waitingReason !== undefined
    ) {
      data.waitingPartyType = null;
      data.waitingPartyId = null;
      data.waitingPartyName = null;
      data.waitingReason = null;
    }

    if (targetStatus !== existing.status) {
      data.status = targetStatus;
      data.completedAt = targetStatus === 'done' ? new Date() : null;
    }

    const resultingNextAction =
      (data.nextAction as string | undefined) ?? existing.nextAction;
    if (
      existing.controlVersion >= 1 &&
      ACTIVE_TASK_STATUS_SET.has(targetStatus)
    ) {
      this.assertNextAction(resultingNextAction);
    }

    const eventType = request.correctiveAction ? 'corrective_action_' + request.correctiveAction.action : this.updateEventType(request, existing.status);

    const row = await this.prismaService.$transaction(async (tx) => {
      if (request.correctiveAction !== undefined && !quality) {
        quality = await startQuality(request.correctiveAction as QualityStart, this.tenantId, actor, tx);
        this.assertQualityClaim(quality, existing.claimId, existing.claimNo);
        if (quality.sourceKind === 'claim') {
          data.claimId = quality.reference;
          data.claimNo = quality.label;
        }
      }
      if (quality) {
        if (request.correctiveAction?.action === 'verify' || request.correctiveAction?.action === 'not_required') {
          const source = await resolveQualitySource(quality.sourceKind, quality.reference, this.tenantId, actor, tx);
          if (source.reference !== quality.reference) throw new ConflictException('The original source reference has changed');
        }
        data.correctiveActionJson = quality;
        data.processKey = 'corrective_action';
        if (qualityDueDate) data.dueDate = qualityDueDate;
      }
      const write = await tx.task.updateMany({
        where: {
          id,
          tenantId: this.tenantId,
          updatedAt: new Date(existing.updatedAt),
          correctiveActionJson: existing.correctiveAction
            ? { equals: existing.correctiveAction }
            : { equals: Prisma.DbNull },
          controlVersion: existing.controlVersion,
          status: existing.status,
        },
        data: data as Prisma.TaskUncheckedUpdateManyInput,
      });
      if (write.count !== 1) {
        throw new ConflictException(
          'Task changed while it was being updated; reload and try again',
        );
      }
      const updated = await tx.task.findFirstOrThrow({
        where: { id, tenantId: this.tenantId },
      });
      await tx.taskEvent.create({
        data: this.eventData(id, eventType, actor, {
          previousStatus: existing.status,
          ...(quality && { correctiveAction: quality, dueDate: updated.dueDate?.toISOString() ?? null, assigneeId: updated.assigneeId }),
          status: updated.status,
          responsibleRoleCode: updated.responsibleRoleCode,
          executorType: updated.executorType,
          nextAction: updated.nextAction,
        }),
      });
      if (
        data.assigneeId !== undefined &&
        updated.assigneeId &&
        updated.assigneeId !== actor.id
      ) {
        await this.handoffsService.createHandoff(
          {
            entityType: 'task',
            entityId: updated.id,
            entityLabel: updated.taskNo,
            controlledTaskId: updated.id,
            fromUserId: actor.id,
            fromUserName: actor.displayName,
            fromRoleCode: this.actorRole(actor),
            toUserId: updated.assigneeId,
            toUserName:
              updated.assigneeName ?? assigneeName ?? updated.assigneeId,
            toRoleCode: updated.responsibleRoleCode,
            reason: 'Task reassignment',
          },
          { client: tx, strict: true },
        );
      }
      if (data.status === 'done' || data.status === 'canceled') {
        await this.handoffsService.cancelPendingForEntity(
          'task',
          updated.id,
          tx,
        );
      }
      return updated;
    });

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: `task.${eventType}`,
      entityType: 'Task',
      entityId: id,
      entityLabel: row.taskNo,
      detail: {
        status: row.status,
        responsibleRoleCode: row.responsibleRoleCode,
        executorType: row.executorType,
      },
    });

    return this.getTask(row.id, actor);
  }

  async activateControlledTask(
    id: string,
    request: ActivateControlledTaskRequest,
    actor: AuthUser,
  ): Promise<TaskItem> {
    const existing = await this.getTaskState(id);
    if (existing.salesOrderId) await this.assertActiveSalesOrder(existing.salesOrderId);
    if (!this.canManage(existing, actor)) {
      throw new ForbiddenException(
        'Only the responsible user, creator, or work overseer can activate this task',
      );
    }
    if (existing.controlVersion >= 1)
      throw new ConflictException('Task is already controlled');
    if (request.processKey?.trim() === 'corrective_action') throw new BadRequestException('Start the assessment on an active manual task');
    this.assertEnumValue(request.status, STATUSES, 'status');
    this.assertEnumValue(request.priority, PRIORITIES, 'priority');
    this.assertEnumValue(request.executorType, EXECUTOR_TYPES, 'executorType');
    this.assertEnumValue(
      request.waitingPartyType,
      WAITING_PARTY_TYPES,
      'waitingPartyType',
    );
    const nextAction = this.assertNextAction(request.nextAction);
    const assignee = await this.resolveAssignee(request.assigneeId);
    this.assertRoleAssignment(request.responsibleRoleCode, assignee.roles);
    const executorType = request.executorType ?? 'human';
    const targetStatus = request.status ?? existing.status;
    if (!ACTIVE_TASK_STATUS_SET.has(targetStatus)) {
      throw new BadRequestException(
        'Activated work must start in an active status',
      );
    }
    if (targetStatus === 'waiting') this.assertWaitingContext(request);
    if ('salesOrderId' in request && typeof request.salesOrderId === 'string') await this.assertActiveSalesOrder(request.salesOrderId);
    const title = request.title?.trim();
    if (request.title !== undefined && !title)
      throw new BadRequestException('title is required');

    const row = await this.prismaService.$transaction(async (tx) => {
      const write = await tx.task.updateMany({
        where: {
          id,
          tenantId: this.tenantId,
          updatedAt: new Date(existing.updatedAt),
          controlVersion: 0,
          status: existing.status,
        },
        data: {
          controlVersion: 1,
          ...(title ? { title } : {}),
          ...(request.notes !== undefined
            ? { notes: request.notes?.trim() || null }
            : {}),
          ...(request.priority ? { priority: request.priority } : {}),
          status: targetStatus,
          processKey: request.processKey.trim() || 'general',
          assigneeId: assignee.id,
          assigneeName: existing.assigneeId === assignee.id ? existing.assigneeName : assignee.name,
          responsibleRoleCode: request.responsibleRoleCode.trim(),
          executorType,
          executorId:
            request.executorId ??
            (executorType === 'human' ? assignee.id : null),
          executorName:
            request.executorName?.trim() ||
            (executorType === 'human' ? (existing.executorId === assignee.id ? existing.executorName : assignee.name) : null),
          nextAction,
          dueDate: this.parseDate(request.dueDate, 'dueDate'),
          waitingPartyType: request.waitingPartyType ?? null,
          waitingPartyId: request.waitingPartyId ?? null,
          waitingPartyName: request.waitingPartyName?.trim() || null,
          waitingReason: request.waitingReason?.trim() || null,
          staleAt: this.parseDate(request.staleAt, 'staleAt'),
          exceptionReason: request.exceptionReason?.trim() || null,
          activatedAt: new Date(),
        },
      });
      if (write.count !== 1) {
        throw new ConflictException(
          'Task changed while it was being activated; reload and try again',
        );
      }
      const updated = await tx.task.findFirstOrThrow({
        where: { id, tenantId: this.tenantId },
      });
      await tx.taskEvent.create({
        data: this.eventData(id, 'activated', actor, {
          responsibleRoleCode: request.responsibleRoleCode,
          executorType,
          nextAction,
        }),
      });
      if (
        updated.assigneeId &&
        updated.assigneeId !== actor.id &&
        updated.assigneeId !== existing.assigneeId
      ) {
        await this.handoffsService.createHandoff(
          {
            entityType: 'task',
            entityId: updated.id,
            entityLabel: updated.taskNo,
            controlledTaskId: updated.id,
            fromUserId: actor.id,
            fromUserName: actor.displayName,
            fromRoleCode: this.actorRole(actor),
            toUserId: updated.assigneeId,
            toUserName: updated.assigneeName ?? assignee.name,
            toRoleCode: updated.responsibleRoleCode,
            reason: 'Controlled-work activation',
          },
          { client: tx, strict: true },
        );
      }
      return updated;
    });

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'task.activated',
      entityType: 'Task',
      entityId: id,
      entityLabel: row.taskNo,
    });
    return this.getTask(row.id, actor);
  }

  async ensureAlertExceptionTask(
    input: CreateAlertExceptionTaskInput,
    client?: DbClient,
  ): Promise<TaskItem> {
    const db = client ?? this.prismaService;
    if (input.entityType === 'sales_order') await this.assertActiveSalesOrder(input.entityId, db);
    const existingBySource = await db.task.findFirst({
      where: {
        tenantId: this.tenantId,
        sourceType: 'system_alert',
        sourceId: input.alertId,
      },
    });
    if (existingBySource)
      return toTaskItem(existingBySource as unknown as Record<string, unknown>);

    const entityField: Record<string, keyof Prisma.TaskWhereInput> = {
      rfq: 'rfqId',
      quotation: 'quotationId',
      sales_order: 'salesOrderId',
      purchase_order: 'purchaseOrderId',
      shipment: 'shipmentId',
      company: 'companyId',
      claim: 'claimId',
    };
    const field = entityField[input.entityType];
    if (field) {
      const linked = await db.task.findFirst({
        where: {
          tenantId: this.tenantId,
          status: { in: ACTIVE_TASK_STATUSES },
          [field]: input.entityId,
        },
        orderBy: { createdAt: 'desc' },
      });
      if (linked)
        return toTaskItem(linked as unknown as Record<string, unknown>);
    }

    const createExceptionTask = async (
      taskClient: DbClient,
      taskNumber: { taskNo: string; taskSeq: number },
    ) => {
      const entityData: Record<string, string> = {};
      if (field) {
        entityData[field as string] = input.entityId;
        if (field === 'companyId') {
          entityData.companyName = input.entityLabel;
        } else {
          const labelField = `${String(field).slice(0, -2)}No`;
          if (
            labelField in
            {
              rfqNo: true,
              quotationNo: true,
              salesOrderNo: true,
              purchaseOrderNo: true,
              shipmentNo: true,
              claimNo: true,
            }
          ) {
            entityData[labelField] = input.entityLabel;
          }
        }
      }
      const task = await taskClient.task.create({
        data: {
          id: randomUUID(),
          tenantId: this.tenantId,
          ...taskNumber,
          title: input.title.trim(),
          status: 'open',
          priority: input.severity === 'critical' ? 'high' : 'normal',
          dueDate: this.parseDate(input.dueAt, 'dueAt') ?? null,
          notes: input.detail,
          assigneeId: input.responsibleUserId ?? null,
          assigneeName: null,
          creatorId: null,
          creatorName: 'Toplegen',
          controlVersion: 0,
          processKey: input.entityType,
          nextAction: 'Review the alert and assign controlled responsibility',
          sourceType: 'system_alert',
          sourceId: input.alertId,
          sourceLabel: input.entityLabel,
          exceptionReason: `${input.category}: ${input.detail}`,
          ...entityData,
        } as Prisma.TaskUncheckedCreateInput,
      });
      await taskClient.taskEvent.create({
        data: this.systemEventData(task.id, 'created', {
          sourceType: 'system_alert',
          alertId: input.alertId,
          category: input.category,
        }),
      });
      return task;
    };

    const row = client
      ? await createExceptionTask(client, await this.nextTaskNumber(client))
      : await this.createWithTaskNumber(createExceptionTask);
    return toTaskItem(row as unknown as Record<string, unknown>);
  }

  async ensureCaptureTask(
    input: CreateCaptureTaskInput,
    client?: DbClient,
  ): Promise<TaskItem> {
    if (!client) {
      return this.prismaService.$transaction((tx) =>
        this.ensureCaptureTask(input, tx),
      );
    }
    const db = client;
    const sourceType = input.sourceType;
    const sourceId = input.durableSourceId?.trim() || input.captureId;
    if (input.salesOrderId) await this.assertActiveSalesOrder(input.salesOrderId, db);
    if (sourceType === 'sales_order') await this.assertActiveSalesOrder(sourceId, db);
    await db.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${this.tenantId}, 0::bigint))`,
    );
    const existing = await db.task.findFirst({
      where: {
        tenantId: this.tenantId,
        sourceType,
        sourceId,
      },
    });
    let existingAssignmentValid = false;
    if (
      existing &&
      Number(existing.controlVersion ?? 0) >= 1 &&
      ACTIVE_TASK_STATUS_SET.has(existing.status as TaskStatus) &&
      existing.assigneeId &&
      existing.responsibleRoleCode &&
      existing.nextAction
    ) {
      try {
        const validated = await this.resolveCaptureAssignment(
          {
            ...input,
            assigneeId: existing.assigneeId,
            responsibleRoleCode: existing.responsibleRoleCode,
          },
          db,
        );
        existingAssignmentValid =
          validated.id === existing.assigneeId &&
          validated.roleCode === existing.responsibleRoleCode;
      } catch (error) {
        if (!(error instanceof BadRequestException)) throw error;
      }
      if (existingAssignmentValid) {
        return toTaskItem(existing as unknown as Record<string, unknown>);
      }
    }

    const assignment = await this.resolveCaptureAssignment(
      existing && !existingAssignmentValid
        ? { ...input, assigneeId: undefined }
        : input,
      db,
    );
    if (existing) {
      const activatedAt = new Date();
      const task = await db.task.update({
        where: { id: existing.id, tenantId: this.tenantId, updatedAt: existing.updatedAt },
        data: {
          status: input.initialStatus ?? 'open',
          completedAt: null,
          controlVersion: 1,
          assigneeId: assignment.id,
          assigneeName: existing.assigneeId === assignment.id ? existing.assigneeName : assignment.name,
          responsibleRoleCode: assignment.roleCode,
          executorType: 'human',
          executorId: assignment.id,
          executorName: existing.executorId === assignment.id ? existing.executorName : assignment.name,
          nextAction: input.nextAction.trim(),
          activatedAt,
        },
      });
      await db.taskEvent.create({
        data: {
          id: randomUUID(),
          tenantId: this.tenantId,
          taskId: task.id,
          eventType: 'activated',
          actorType: input.actorType,
          actorId: input.actorId ?? null,
          actorName: input.actorName,
          actorRoleCode: input.actorRoleCode ?? null,
          detailJson: {
            source: 'capture',
            captureId: input.captureId,
            responsibleRoleCode: assignment.roleCode,
          },
        },
      });
      return toTaskItem(task as unknown as Record<string, unknown>);
    }

    const createTask = async (
      taskClient: DbClient,
      taskNumber: { taskNo: string; taskSeq: number },
    ) => {
      const task = await taskClient.task.create({
        data: {
          id: randomUUID(),
          tenantId: this.tenantId,
          ...taskNumber,
          title: input.title.trim(),
          status: input.initialStatus ?? 'open',
          priority: input.exceptionReason ? 'high' : 'normal',
          dueDate: this.parseDate(input.dueAt, 'dueAt') ?? null,
          notes: input.detail?.trim() || null,
          assigneeId: assignment.id,
          assigneeName: assignment.name,
          creatorId:
            input.actorType === 'human' ? (input.actorId ?? null) : null,
          creatorName: input.actorName,
          controlVersion: 1,
          processKey: input.processKey?.trim() || 'capture',
          responsibleRoleCode: assignment.roleCode,
          executorType: 'human',
          executorId: assignment.id,
          executorName: assignment.name,
          nextAction: input.nextAction.trim(),
          sourceType,
          sourceId,
          sourceLabel: input.sourceLabel?.trim() || null,
          exceptionReason: input.exceptionReason?.trim() || null,
          waitingPartyType: input.waitingPartyType ?? null,
          waitingPartyId: input.waitingPartyId?.trim() || null,
          waitingPartyName: input.waitingPartyName?.trim() || null,
          waitingReason: input.waitingReason?.trim() || null,
          rfqId: input.rfqId ?? null,
          rfqNo: input.rfqNo?.trim() || null,
          salesOrderId: input.salesOrderId ?? null,
          salesOrderNo: input.salesOrderNo?.trim() || null,
          companyId: input.companyId ?? null,
          companyName: input.companyName?.trim() || null,
          activatedAt: new Date(),
        },
      });
      await taskClient.taskEvent.create({
        data: {
          id: randomUUID(),
          tenantId: this.tenantId,
          taskId: task.id,
          eventType: 'created',
          actorType: input.actorType,
          actorId: input.actorId ?? null,
          actorName: input.actorName,
          actorRoleCode: input.actorRoleCode ?? null,
          detailJson: {
            source: 'capture',
            captureId: input.captureId,
            sourceType: input.sourceType,
          },
        },
      });
      return task;
    };

    const row = await createTask(db, await this.nextTaskNumber(db));
    return toTaskItem(row as unknown as Record<string, unknown>);
  }

  async transitionControlledSourceTask(
    input: TransitionControlledSourceTaskInput,
    actor: AuthUser,
    client?: DbClient,
  ): Promise<{ task: TaskItem | null; audits: DurableAuditEvent[] }> {
    if (!client) {
      return this.prismaService.$transaction((tx) =>
        this.transitionControlledSourceTask(input, actor, tx),
      );
    }
    const db = client;
    await db.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`task-source:${this.tenantId}:${input.sourceType}:${input.sourceId}`}))`,
    );
    const task = await db.task.findFirst({
      where: {
        tenantId: this.tenantId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
      },
    });
    if (!task) return { task: null, audits: [] };
    if (Number(task.controlVersion ?? 0) < 1) {
      throw new ConflictException(
        'Uncontrolled task cannot be transitioned by an operational workflow',
      );
    }
    const nextAction = input.nextAction.trim();
    if (input.status !== 'done') this.assertNextAction(nextAction);
    if (input.status === 'waiting') {
      this.assertWaitingContext({
        waitingPartyType: input.waitingPartyType,
        waitingPartyName: input.waitingPartyName,
        waitingReason: input.waitingReason,
      });
    }
    const completedAt = input.status === 'done' ? new Date() : null;
    const write = await db.task.updateMany({
      where: {
        id: task.id,
        tenantId: this.tenantId,
        status: task.status,
        updatedAt: task.updatedAt,
        controlVersion: { gte: 1 },
      },
      data: {
        status: input.status,
        nextAction: input.status === 'done' ? task.nextAction : nextAction,
        dueDate: this.parseDate(input.dueAt, 'dueAt'),
        waitingPartyType:
          input.status === 'waiting' ? input.waitingPartyType : null,
        waitingPartyId:
          input.status === 'waiting'
            ? input.waitingPartyId?.trim() || null
            : null,
        waitingPartyName:
          input.status === 'waiting'
            ? input.waitingPartyName?.trim() || null
            : null,
        waitingReason:
          input.status === 'waiting'
            ? input.waitingReason?.trim() || null
            : null,
        exceptionReason: input.exceptionReason?.trim() || null,
        completedAt,
      },
    });
    if (write.count !== 1) {
      throw new ConflictException(
        'Task changed while source workflow state was being updated',
      );
    }
    const updated = await db.task.findFirstOrThrow({
      where: { id: task.id, tenantId: this.tenantId },
    });
    await db.taskEvent.create({
      data: this.eventData(task.id, 'status_changed', actor, {
        previousStatus: task.status,
        status: updated.status,
        transition: input.transition,
      }),
    });
    const audit = await this.auditService.recordEventDurably(
      {
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'task.status_changed',
        entityType: 'Task',
        entityId: task.id,
        entityLabel: task.taskNo,
        detail: {
          previousStatus: task.status,
          status: updated.status,
          transition: input.transition,
        },
      },
      randomUUID(),
      db,
    );
    return {
      task: toTaskItem(updated as unknown as Record<string, unknown>),
      audits: [audit],
    };
  }

  /**
   * Resolve controlled work by durable source identity inside the caller's
   * transaction. Waiting work is explicitly resumed before completion so
   * internal workflows cannot bypass the same state-machine invariant enforced
   * by updateTask().
   */
  async resolveControlledSourceTask(
    input: {
      sourceType: string;
      sourceId: string;
      resolution: string;
    },
    actor: AuthUser,
    client?: DbClient,
  ): Promise<{ task: TaskItem | null; audits: DurableAuditEvent[] }> {
    if (!client) {
      return this.prismaService.$transaction((tx) =>
        this.resolveControlledSourceTask(input, actor, tx),
      );
    }
    const db = client;
    await db.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`task-source:${this.tenantId}:${input.sourceType}:${input.sourceId}`}))`,
    );
    let task = await db.task.findFirst({
      where: {
        tenantId: this.tenantId,
        sourceType: input.sourceType,
        sourceId: input.sourceId,
      },
    });
    if (!task) return { task: null, audits: [] };
    // This method is a narrowly scoped source-workflow transition, not the
    // general user task editor. Controller permission + tenant checks happen in
    // the owning workflow; source identity and controlled-state checks below are
    // the authority boundary. The actual human initiator is still recorded in
    // TaskEvent and AuthAuditEvent, even when another permitted purchaser owns
    // the recovery attempt.
    if (task.status === 'done' || task.status === 'canceled') {
      return {
        task: toTaskItem(task as unknown as Record<string, unknown>),
        audits: [],
      };
    }
    if (Number(task.controlVersion ?? 0) < 1) {
      throw new ConflictException(
        'Uncontrolled task cannot be resolved by an operational workflow',
      );
    }
    const audits: DurableAuditEvent[] = [];
    if (task.status === 'waiting') {
      const resumed = await db.task.updateMany({
        where: {
          id: task.id,
          tenantId: this.tenantId,
          status: 'waiting',
          controlVersion: { gte: 1 },
        },
        data: {
          status: 'in_progress',
          completedAt: null,
          waitingPartyType: null,
          waitingPartyId: null,
          waitingPartyName: null,
          waitingReason: null,
        },
      });
      if (resumed.count !== 1) {
        throw new ConflictException(
          'Task changed while waiting work was being resumed',
        );
      }
      await db.taskEvent.create({
        data: this.eventData(task.id, 'status_changed', actor, {
          previousStatus: 'waiting',
          status: 'in_progress',
          transition: 'resumed',
          resolution: input.resolution,
        }),
      });
      audits.push(
        await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'task.status_changed',
            entityType: 'Task',
            entityId: task.id,
            entityLabel: task.taskNo,
            detail: {
              previousStatus: 'waiting',
              status: 'in_progress',
              transition: 'resumed',
              resolution: input.resolution,
            },
          },
          randomUUID(),
          db,
        ),
      );
      task = await db.task.findFirstOrThrow({
        where: { id: task.id, tenantId: this.tenantId },
      });
    }
    if (task.status !== 'open' && task.status !== 'in_progress') {
      throw new ConflictException(
        `Task status ${task.status} cannot be completed by this workflow`,
      );
    }
    const completedAt = new Date();
    const completed = await db.task.updateMany({
      where: {
        id: task.id,
        tenantId: this.tenantId,
        status: task.status,
        controlVersion: { gte: 1 },
      },
      data: { status: 'done', completedAt },
    });
    if (completed.count !== 1) {
      throw new ConflictException('Task changed while it was being completed');
    }
    const row = await db.task.findFirstOrThrow({
      where: { id: task.id, tenantId: this.tenantId },
    });
    await db.taskEvent.create({
      data: this.eventData(task.id, 'status_changed', actor, {
        previousStatus: task.status,
        status: 'done',
        resolution: input.resolution,
      }),
    });
    audits.push(
      await this.auditService.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'task.status_changed',
          entityType: 'Task',
          entityId: task.id,
          entityLabel: task.taskNo,
          detail: {
            previousStatus: task.status,
            status: 'done',
            resolution: input.resolution,
          },
        },
        randomUUID(),
        db,
      ),
    );
    await this.handoffsService.cancelPendingForEntity('task', task.id, db);
    return {
      task: toTaskItem(row as unknown as Record<string, unknown>),
      audits,
    };
  }

  async resolveObsoletePayableAlertTask(
    alertId: string,
    linkedTaskId: string | null,
    actor: AuthUser,
    db: DbClient,
  ): Promise<DurableAuditEvent[]> {
    const source = { sourceType: 'system_alert', sourceId: alertId };
    const resolution = 'Supplier payable was cancelled with the purchase order';
    const task = await db.task.findFirst({
      where: { tenantId: this.tenantId, ...source, ...(linkedTaskId && { id: linkedTaskId }) },
    });
    if (!task || !ACTIVE_TASK_STATUS_SET.has(task.status as TaskStatus)) return [];
    if (task.controlVersion >= 1) {
      return (await this.resolveControlledSourceTask({ ...source, resolution }, actor, db)).audits;
    }
    // Unactivated automatic triage is obsolete, rather than completed work.
    if (task.controlVersion !== 0 || task.status !== 'open' || task.activatedAt
      || task.creatorId || task.assigneeId || task.executorId) return [];
    const result = await db.task.updateMany({
      where: {
        id: task.id, tenantId: this.tenantId, ...source, status: 'open', controlVersion: 0,
        updatedAt: task.updatedAt, activatedAt: null, creatorId: null, assigneeId: null, executorId: null,
      },
      data: { status: 'canceled', completedAt: new Date() },
    });
    if (result.count !== 1) throw new ConflictException('Payable alert task changed while it was being cancelled');
    const detail = { previousStatus: task.status, status: 'canceled', resolution, alertId };
    await db.taskEvent.create({ data: this.eventData(task.id, 'status_changed', actor, detail) });
    await this.handoffsService.cancelPendingForEntity('task', task.id, db);
    return [await this.auditService.recordEventDurably({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'task.status_changed',
      entityType: 'Task',
      entityId: task.id,
      entityLabel: task.taskNo,
      detail,
    }, randomUUID(), db)];
  }

  async inspectFalsePositiveCaptureTask(
    input: FalsePositiveCaptureTask,
    db: DbClient,
  ): Promise<
    CaptureTaskProtection | { status: 'eligible'; taskStatus: string; pendingHandoffIds: string[] }
  > {
    const task = await db.task.findFirst({
      where: { id: input.taskId, tenantId: this.tenantId },
    });
    if (!task) {
      return {
        status: 'protected',
        taskId: input.taskId,
        reasonCode: 'task_missing',
        canceledHandoffIds: [],
      };
    }
    if (task.status === 'canceled') {
      return {
        status: 'already_terminal',
        taskId: task.id,
        reasonCode: 'task_already_canceled',
        canceledHandoffIds: [],
      };
    }
    if (task.status === 'done') {
      return {
        status: 'protected',
        taskId: task.id,
        reasonCode: 'task_already_completed',
        canceledHandoffIds: [],
      };
    }
    if (input.requireOpen && task.status !== 'open') {
      return {
        status: 'protected',
        taskId: task.id,
        reasonCode: 'task_not_open',
        canceledHandoffIds: [],
      };
    }
    const sourceIds = new Set(
      [input.captureId, input.durableSourceId].filter(
        (value): value is string => Boolean(value),
      ),
    );
    if (
      Number(task.controlVersion ?? 0) < 1 ||
      task.sourceType !== 'email' ||
      !sourceIds.has(task.sourceId ?? '') ||
      task.processKey !== 'inbox' ||
      task.creatorId
    ) {
      return {
        status: 'protected',
        taskId: task.id,
        reasonCode: 'task_non_inbox_source',
        canceledHandoffIds: [],
      };
    }
    if (
      task.rfqId ||
      task.quotationId ||
      task.salesOrderId ||
      task.purchaseOrderId ||
      task.shipmentId ||
      task.companyId ||
      task.claimId
    ) {
      return {
        status: 'protected',
        taskId: task.id,
        reasonCode: 'task_business_linked',
        canceledHandoffIds: [],
      };
    }
    const [events, handoffs] = await Promise.all([
      db.taskEvent.findMany({
        where: { tenantId: this.tenantId, taskId: task.id },
        select: { eventType: true, actorType: true },
      }),
      db.handoff.findMany({
        where: {
          tenantId: this.tenantId,
          entityType: 'task',
          entityId: task.id,
          status: { in: ['pending', 'accepted', 'escalated'] },
        },
        select: { id: true, status: true },
      }),
    ]);
    if (events.some((event) => event.actorType === 'human')) {
      return {
        status: 'protected',
        taskId: task.id,
        reasonCode: 'task_human_modified',
        canceledHandoffIds: [],
      };
    }
    if (handoffs.some((handoff) => handoff.status !== 'pending')) {
      return {
        status: 'protected',
        taskId: task.id,
        reasonCode: 'task_protected_handoff',
        canceledHandoffIds: [],
      };
    }
    return {
      status: 'eligible',
      taskStatus: task.status,
      pendingHandoffIds: handoffs.map((handoff) => handoff.id),
    };
  }

  async cancelFalsePositiveCaptureTask(
    input: FalsePositiveCaptureTask,
    actor: AuthUser,
    client?: DbClient,
  ): Promise<CaptureTaskProtection | {
    status: 'canceled';
    taskId: string;
    reasonCode: string;
    canceledHandoffIds: string[];
  }> {
    if (!client) {
      return this.prismaService.$transaction((tx) =>
        this.cancelFalsePositiveCaptureTask(input, actor, tx),
      );
    }
    const db = client;
    await db.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`task:${this.tenantId}:${input.taskId}`}))`,
    );
    const inspection = await this.inspectFalsePositiveCaptureTask(input, db);
    if (inspection.status !== 'eligible') return inspection;

    const { taskId } = input;
    const { taskStatus, pendingHandoffIds } = inspection;
    const updated = await db.task.updateMany({
      where: {
        id: taskId,
        tenantId: this.tenantId,
        status: taskStatus,
        controlVersion: { gte: 1 },
      },
      data: {
        status: 'canceled',
        completedAt: new Date(),
        waitingPartyType: null,
        waitingPartyId: null,
        waitingPartyName: null,
        waitingReason: null,
      },
    });
    if (updated.count !== 1) {
      throw new ConflictException(
        'Task changed while false-positive work was being canceled',
      );
    }
    await db.taskEvent.create({
      data: this.eventData(taskId, 'status_changed', actor, {
        previousStatus: taskStatus,
        status: 'canceled',
        reasonCode: 'false_positive_inbox_capture',
        captureId: input.captureId,
      }),
    });
    await this.handoffsService.cancelPendingForEntity('task', taskId, db);
    return {
      status: 'canceled',
      taskId,
      reasonCode: 'false_positive_inbox_capture',
      canceledHandoffIds: pendingHandoffIds,
    };
  }
}
