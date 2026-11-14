import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import type { Prisma } from '@prisma/client';
import { TenantContextService } from '../common/tenant-context.service';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import {
  DEFAULT_SLA_HOURS,
  type CreateHandoffInput,
  type HandoffEntityType,
  type HandoffItem,
  type HandoffStatus,
  type HandoffWorkspace,
} from './handoffs.types';

@Injectable()
export class HandoffsService {
  private readonly logger = new Logger(HandoffsService.name);

  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly auditService: AuditService,
  ) {}

  private get tenantId(): string {
    return this.tenantContext.getTenantId();
  }

  private toItem(raw: Record<string, unknown>): HandoffItem {
    const createdAt = raw.createdAt as Date;
    const slaHours = raw.slaHours as number;
    const dueAt = raw.dueAt
      ? new Date(raw.dueAt as Date)
      : new Date(createdAt.getTime() + slaHours * 3_600_000);
    const status = raw.status as HandoffStatus;
    const isOverdue = status === 'pending' && dueAt.getTime() < Date.now();
    return {
      id: raw.id as string,
      entityType: raw.entityType as HandoffEntityType,
      entityId: raw.entityId as string,
      entityLabel: (raw.entityLabel as string | null) ?? null,
      fromUserId: (raw.fromUserId as string | null) ?? null,
      fromUserName: raw.fromUserName as string,
      fromRoleCode: (raw.fromRoleCode as string | null) ?? null,
      toUserId: (raw.toUserId as string | null) ?? null,
      toUserName: raw.toUserName as string,
      toRoleCode: (raw.toRoleCode as string | null) ?? null,
      controlledTaskId: (raw.controlledTaskId as string | null) ?? null,
      status,
      slaHours,
      createdAt: createdAt.toISOString(),
      acceptedAt: raw.acceptedAt
        ? (raw.acceptedAt as Date).toISOString()
        : null,
      acceptedByUserId: (raw.acceptedByUserId as string | null) ?? null,
      acceptedByUserName: (raw.acceptedByUserName as string | null) ?? null,
      escalatedAt: raw.escalatedAt
        ? (raw.escalatedAt as Date).toISOString()
        : null,
      canceledAt: raw.canceledAt
        ? (raw.canceledAt as Date).toISOString()
        : null,
      dueAt: dueAt.toISOString(),
      isOverdue,
      reason: (raw.reason as string | null) ?? null,
      escalationReason: (raw.escalationReason as string | null) ?? null,
    };
  }

  private async resolveUniqueUserByName(
    name: string,
    client: Prisma.TransactionClient | PrismaService = this.prismaService,
  ): Promise<{ id: string; displayName: string } | null> {
    const trimmed = name.trim();
    if (!trimmed) return null;
    const users = await client.authUser.findMany({
      where: { tenantId: this.tenantId, displayName: trimmed, isActive: true },
      select: { id: true, displayName: true },
      take: 2,
    });
    if (users.length !== 1) return null;
    return users[0] ?? null;
  }

  private async resolveRecipient(
    input: CreateHandoffInput,
    client: Prisma.TransactionClient | PrismaService,
  ): Promise<{ id: string | null; displayName: string }> {
    if (input.toUserId) {
      const user = await client.authUser.findFirst({
        where: {
          id: input.toUserId,
          tenantId: this.tenantId,
          isActive: true,
        },
        select: { id: true, displayName: true },
      });
      if (!user) {
        throw new BadRequestException(
          'Handoff recipient must be an active user in this organization',
        );
      }
      return user;
    }

    const displayName = input.toUserName.trim();
    const user = await this.resolveUniqueUserByName(displayName, client);
    return user ?? { id: null, displayName };
  }

  /**
   * Creates a pending handoff. Returns null when no handoff is needed (self-assignment
   * or empty recipient). Cancels any prior pending handoffs on the same entity so a
   * single entity has at most one active handoff at a time.
   */
  async createHandoff(
    input: CreateHandoffInput,
    options: { client?: Prisma.TransactionClient; strict?: boolean } = {},
  ): Promise<HandoffItem | null> {
    try {
      const tenantId = this.tenantId;
      const client = options.client ?? this.prismaService;
      if (
        client === this.prismaService &&
        !this.prismaService.connectionEnabled
      ) {
        return null;
      }
      const recipient = await this.resolveRecipient(input, client);
      const toName = recipient.displayName.trim();
      if (!toName) return null;

      const fromName = input.fromUserName.trim();
      if (
        (input.fromUserId && recipient.id === input.fromUserId) ||
        (!input.toUserId && fromName && toName === fromName)
      ) {
        return null;
      }

      await client.handoff.updateMany({
        where: {
          tenantId,
          entityType: input.entityType,
          entityId: input.entityId,
          status: 'pending',
        },
        data: { status: 'canceled', canceledAt: new Date(), pendingKey: null },
      });

      const toUserId = recipient.id;
      const slaHours =
        input.slaHours ?? DEFAULT_SLA_HOURS[input.entityType] ?? 24;
      const dueAt = new Date(Date.now() + slaHours * 3_600_000);

      const row = await client.handoff.create({
        data: {
          tenantId,
          entityType: input.entityType,
          entityId: input.entityId,
          entityLabel: input.entityLabel ?? null,
          fromUserId: input.fromUserId ?? null,
          fromUserName: fromName,
          fromRoleCode: input.fromRoleCode ?? null,
          toUserId,
          toUserName: toName,
          toRoleCode: input.toRoleCode ?? null,
          controlledTaskId: input.controlledTaskId ?? null,
          pendingKey: 'pending',
          status: 'pending',
          slaHours,
          dueAt,
          reason: input.reason?.trim() || null,
        },
      });
      if (input.controlledTaskId) {
        await client.taskEvent.create({
          data: {
            tenantId,
            taskId: input.controlledTaskId,
            eventType: 'handoff_created',
            actorType: input.fromUserId ? 'human' : 'system',
            actorId: input.fromUserId ?? null,
            actorName: fromName || 'Toplegen',
            actorRoleCode: input.fromRoleCode ?? null,
            detailJson: {
              handoffId: row.id,
              toUserId,
              toUserName: toName,
              toRoleCode: input.toRoleCode ?? null,
              slaHours,
              dueAt: dueAt.toISOString(),
              reason: input.reason ?? null,
            },
          },
        });
      }
      return this.toItem(row as unknown as Record<string, unknown>);
    } catch (err) {
      this.logger.error(
        `Failed to create handoff for ${input.entityType}/${input.entityId}: ${(err as Error).message}`,
      );
      if (options.strict) throw err;
      return null;
    }
  }

  async acceptHandoff(id: string, actor: AuthUser): Promise<HandoffItem> {
    const row = await this.prismaService.handoff.findFirst({
      where: { id, tenantId: this.tenantId },
    });
    if (!row) throw new NotFoundException('Handoff not found');
    if (row.status !== 'pending') {
      throw new ForbiddenException(
        `Cannot accept handoff in status "${row.status}"`,
      );
    }
    const legacyRecipient = row.toUserId
      ? null
      : await this.resolveUniqueUserByName(row.toUserName);
    const recipientId = row.toUserId ?? legacyRecipient?.id ?? null;
    const isRecipient = recipientId === actor.id;
    if (!isRecipient) {
      throw new ForbiddenException(
        'Only the assigned recipient can accept this handoff',
      );
    }
    const acceptedAt = new Date();
    const updated = await this.prismaService.$transaction(async (tx) => {
      const result = await tx.handoff.updateMany({
        where: { id, tenantId: this.tenantId, status: 'pending' },
        data: {
          status: 'accepted',
          acceptedAt,
          acceptedByUserId: actor.id,
          acceptedByUserName: actor.displayName,
          toUserId: recipientId,
          pendingKey: null,
        },
      });
      if (result.count !== 1) {
        throw new ForbiddenException('Handoff is no longer pending');
      }
      if (row.controlledTaskId) {
        await tx.taskEvent.create({
          data: {
            tenantId: this.tenantId,
            taskId: row.controlledTaskId,
            eventType: 'handoff_accepted',
            actorType: 'human',
            actorId: actor.id,
            actorName: actor.displayName,
            actorRoleCode: actor.roles[0] ?? null,
            detailJson: { handoffId: id, acceptedAt: acceptedAt.toISOString() },
          },
        });
      }
      return tx.handoff.findFirstOrThrow({
        where: { id, tenantId: this.tenantId },
      });
    });

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'handoff.accepted',
      entityType: 'Handoff',
      entityId: id,
      entityLabel: row.entityLabel,
      detail: {
        controlledTaskId: row.controlledTaskId,
        toRoleCode: row.toRoleCode,
      },
    });

    return this.toItem(updated as unknown as Record<string, unknown>);
  }

  async getMyWorkspace(actor: AuthUser): Promise<HandoffWorkspace> {
    const legacyRecipient = await this.resolveUniqueUserByName(
      actor.displayName,
    );
    const recipientFilters: Prisma.HandoffWhereInput[] = [
      { toUserId: actor.id },
    ];
    if (legacyRecipient?.id === actor.id) {
      recipientFilters.push({
        toUserId: null,
        toUserName: actor.displayName,
      });
    }
    const rows = await this.prismaService.handoff.findMany({
      where: {
        tenantId: this.tenantId,
        status: 'pending',
        OR: recipientFilters,
      },
      orderBy: { createdAt: 'desc' },
    });
    const items = rows.map((r) =>
      this.toItem(r as unknown as Record<string, unknown>),
    );
    return {
      items,
      totalPending: items.length,
      totalOverdue: items.filter((i) => i.isOverdue).length,
    };
  }

  async listForEntity(
    entityType: HandoffEntityType,
    entityId: string,
  ): Promise<HandoffItem[]> {
    const rows = await this.prismaService.handoff.findMany({
      where: { tenantId: this.tenantId, entityType, entityId },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) =>
      this.toItem(r as unknown as Record<string, unknown>),
    );
  }

  /**
   * Cancels any pending handoffs for an entity (e.g., on entity deletion or a
   * workflow branch that makes handoff obsolete).
   */
  async cancelPendingForEntity(
    entityType: HandoffEntityType,
    entityId: string,
    client: Prisma.TransactionClient | PrismaService = this.prismaService,
  ): Promise<number> {
    const result = await client.handoff.updateMany({
      where: {
        tenantId: this.tenantId,
        entityType,
        entityId,
        status: 'pending',
      },
      data: { status: 'canceled', canceledAt: new Date(), pendingKey: null },
    });
    return result.count;
  }

  /**
   * Runs hourly. Marks overdue pending handoffs as 'escalated'.
   * Runs outside request scope (no tenant context), so only performs
   * cross-tenant-safe DB updates; alerts are skipped here and surfaced
   * via the dashboard's PendingHandoffsCard which shows overdue items.
   */
  @Cron('0 */1 * * *')
  async escalateOverdueHandoffs(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    await this.tenantContext.runUnscoped(async () => {
      const now = new Date();
      const pending = await this.prismaService.handoff.findMany({
        where: {
          status: 'pending',
          OR: [{ dueAt: { lt: now } }, { dueAt: null }],
        },
        select: {
          id: true,
          tenantId: true,
          createdAt: true,
          dueAt: true,
          slaHours: true,
          controlledTaskId: true,
        },
      });

      const overdue = pending.filter((row) => {
        const dueAt =
          row.dueAt ??
          new Date(row.createdAt.getTime() + row.slaHours * 3_600_000);
        return dueAt < now;
      });
      if (overdue.length === 0) return;

      const escalatedCount = await this.prismaService.$transaction(
        async (tx) => {
          const events = [];
          let transitioned = 0;
          for (const row of overdue) {
            const result = await tx.handoff.updateMany({
              where: {
                id: row.id,
                tenantId: row.tenantId,
                status: 'pending',
              },
              data: {
                status: 'escalated',
                escalatedAt: now,
                escalationReason: 'Recipient acceptance SLA expired',
                pendingKey: null,
              },
            });
            if (result.count !== 1) continue;

            transitioned += 1;
            if (!row.controlledTaskId) continue;
            events.push({
              id: randomUUID(),
              tenantId: row.tenantId,
              taskId: row.controlledTaskId,
              eventType: 'escalated',
              actorType: 'system',
              actorId: null,
              actorName: 'Toplegen',
              actorRoleCode: null,
              detailJson: {
                handoffId: row.id,
                reason: 'Recipient acceptance SLA expired',
              },
            });
          }
          if (events.length > 0) {
            await tx.taskEvent.createMany({ data: events });
          }
          return transitioned;
        },
      );
      this.logger.log(`Escalated ${escalatedCount} overdue handoff(s)`);
    });
  }
}
