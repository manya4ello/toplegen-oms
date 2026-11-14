import { ForbiddenException, Injectable } from '@nestjs/common';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { toTaskItem } from '../tasks/task-mapper';
import { ACTIVE_TASK_STATUSES } from '../tasks/tasks.types';
import type {
  WorkItem,
  WorkItemsQuery,
  WorkItemsResponse,
} from './work-items.types';

@Injectable()
export class WorkItemsService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  private date(value: string | undefined): Date | undefined {
    if (!value) return undefined;
    const parsed = new Date(value);
    return Number.isNaN(parsed.getTime()) ? undefined : parsed;
  }

  /**
   * `exception` and `stale` are themselves summary counters. Applying them to
   * the summary made each one its own denominator — "Exceptions only" turned
   * Open work into Exceptions and the ratio could never move (BUG-190). The
   * summary therefore describes the queue the filter is applied *to*, while
   * every other filter still scopes it.
   */
  private baseWhere(
    actor: AuthUser,
    query: WorkItemsQuery,
    options: { includeStatus?: boolean; includeSummaryDimensions?: boolean } = {},
  ): Prisma.TaskWhereInput {
    const includeStatus = options.includeStatus ?? true;
    const includeSummaryDimensions = options.includeSummaryDimensions ?? true;
    const where: Prisma.TaskWhereInput = {
      tenantId: this.tenantContext.getTenantId(),
    };
    const conditions: Prisma.TaskWhereInput[] = [];
    const canSeeAll = actor.permissions.includes('tasks.oversee');
    if (query.scope === 'all' && !canSeeAll) {
      throw new ForbiddenException(
        'tasks.oversee is required for all-work scope',
      );
    }
    if (query.scope !== 'all' || !canSeeAll) {
      where.OR = [
        { assigneeId: actor.id },
        { creatorId: actor.id },
        { executorId: actor.id },
      ];
    }

    if (includeStatus) {
      where.status = {
        in: query.status?.length ? query.status : ACTIVE_TASK_STATUSES,
      };
    }
    if (query.processKey) where.processKey = query.processKey;
    if (query.responsibleRoleCode)
      where.responsibleRoleCode = query.responsibleRoleCode;
    if (query.responsibleUserId) where.assigneeId = query.responsibleUserId;
    if (query.companyId) where.companyId = query.companyId;
    if (query.waitingPartyType) where.waitingPartyType = query.waitingPartyType;
    if (includeSummaryDimensions) {
      if (query.exception === true) {
        conditions.push({
          OR: [
            { exceptionReason: { not: null } },
            { alerts: { some: { status: 'open' } } },
          ],
        });
      }
      if (query.exception === false) {
        conditions.push({
          exceptionReason: null,
          alerts: { none: { status: 'open' } },
        });
      }
      if (query.stale === true) where.staleAt = { lte: new Date() };
      if (query.stale === false) {
        conditions.push({
          OR: [{ staleAt: null }, { staleAt: { gt: new Date() } }],
        });
      }
    }

    const dueFrom = this.date(query.dueFrom);
    const dueTo = this.date(query.dueTo);
    const dueToExclusive = dueTo
      ? new Date(
          Date.UTC(
            dueTo.getUTCFullYear(),
            dueTo.getUTCMonth(),
            dueTo.getUTCDate() + 1,
          ),
        )
      : undefined;
    if (dueFrom || dueTo) {
      where.dueDate = {
        ...(dueFrom ? { gte: dueFrom } : {}),
        ...(dueToExclusive ? { lt: dueToExclusive } : {}),
      };
    }

    const search = query.search?.trim();
    if (search) {
      conditions.push({
        OR: [
          { taskNo: { contains: search, mode: 'insensitive' } },
          { title: { contains: search, mode: 'insensitive' } },
          { nextAction: { contains: search, mode: 'insensitive' } },
          { sourceLabel: { contains: search, mode: 'insensitive' } },
          { companyName: { contains: search, mode: 'insensitive' } },
          { rfqNo: { contains: search, mode: 'insensitive' } },
          { quotationNo: { contains: search, mode: 'insensitive' } },
          { salesOrderNo: { contains: search, mode: 'insensitive' } },
          { purchaseOrderNo: { contains: search, mode: 'insensitive' } },
          { shipmentNo: { contains: search, mode: 'insensitive' } },
          { claimNo: { contains: search, mode: 'insensitive' } },
        ],
      });
    }
    if (conditions.length) where.AND = conditions;
    return where;
  }

  async getWorkItems(
    actor: AuthUser,
    query: WorkItemsQuery,
  ): Promise<WorkItemsResponse> {
    const where = this.baseWhere(actor, query);
    const summaryWhere = this.baseWhere(actor, query, {
      includeStatus: false,
      includeSummaryDimensions: false,
    });
    const now = new Date();
    const todayStart = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()),
    );

    const [
      rows,
      total,
      summaryTotal,
      open,
      waiting,
      overdue,
      stale,
      exceptions,
      uncontrolled,
    ] = await this.prismaService.$transaction([
      this.prismaService.task.findMany({
        where,
        include: {
          alerts: { where: { status: 'open' }, select: { id: true } },
        },
        orderBy: [
          { exceptionReason: { sort: 'desc', nulls: 'last' } },
          { dueDate: { sort: 'asc', nulls: 'last' } },
          { updatedAt: 'desc' },
          { id: 'asc' },
        ],
        take: query.limit,
        skip: query.offset,
      }),
      // `total` sizes the current page; `summaryTotal` is the queue the summary
      // describes, so "Exceptions only" can no longer make Open work equal
      // Exceptions (BUG-190).
      this.prismaService.task.count({ where }),
      this.prismaService.task.count({
        where: { ...summaryWhere, status: { in: ACTIVE_TASK_STATUSES } },
      }),
      this.prismaService.task.count({
        where: { ...summaryWhere, status: { in: ['open', 'in_progress'] } },
      }),
      this.prismaService.task.count({
        where: { ...summaryWhere, status: 'waiting' },
      }),
      this.prismaService.task.count({
        where: {
          ...summaryWhere,
          status: { in: ACTIVE_TASK_STATUSES },
          dueDate: { lt: todayStart },
        },
      }),
      this.prismaService.task.count({
        where: {
          ...summaryWhere,
          status: { in: ACTIVE_TASK_STATUSES },
          staleAt: { lte: now },
        },
      }),
      this.prismaService.task.count({
        where: {
          ...summaryWhere,
          status: { in: ACTIVE_TASK_STATUSES },
          AND: [
            ...(Array.isArray(summaryWhere.AND) ? summaryWhere.AND : []),
            {
              OR: [
                { exceptionReason: { not: null } },
                { alerts: { some: { status: 'open' } } },
              ],
            },
          ],
        },
      }),
      this.prismaService.task.count({
        where: {
          ...summaryWhere,
          status: { in: ACTIVE_TASK_STATUSES },
          controlVersion: 0,
        },
      }),
    ]);

    const sourceCaptures = rows.length
      ? await this.prismaService.captureRecord.findMany({
          where: {
            tenantId: this.tenantContext.getTenantId(),
            primaryEntityType: 'inbox_thread',
            controlledTaskId: { in: rows.map((row) => row.id) },
          },
          select: { primaryEntityId: true, controlledTaskId: true },
          orderBy: { updatedAt: 'desc' },
        })
      : [];
    const sourceThreadByTask = new Map<string, string>();
    for (const capture of sourceCaptures) {
      if (
        capture.controlledTaskId &&
        capture.primaryEntityId &&
        !sourceThreadByTask.has(capture.controlledTaskId)
      ) {
        sourceThreadByTask.set(
          capture.controlledTaskId,
          capture.primaryEntityId,
        );
      }
    }

    return {
      items: rows.map((entry) => ({
        ...toTaskItem(
          {
            ...(entry as unknown as Record<string, unknown>),
            sourceThreadId: sourceThreadByTask.get(entry.id) ?? null,
          },
          now,
        ),
        kind: 'task',
      })) as WorkItem[],
      total,
      limit: query.limit,
      offset: query.offset,
      summary: {
        total: summaryTotal,
        open,
        waiting,
        overdue,
        stale,
        exceptions,
        uncontrolled,
      },
    };
  }
}
