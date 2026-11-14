import { noIdempotencyEffect } from '../common/idempotency-retention';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { randomUUID } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { CaptureService } from '../capture/capture.service';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import type {
  InboxOutcomeResult,
  SetInboxOutcomeRequest,
} from './inbox.types';
import { InboxService } from './inbox.service';

@Injectable()
export class InboxOutcomeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly idempotency: IdempotencyService,
    private readonly inbox: InboxService,
    private readonly capture: CaptureService,
    private readonly tasks: TasksService,
    private readonly audit: AuditService,
  ) {}

  async setOutcome(
    threadId: string,
    input: SetInboxOutcomeRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<InboxOutcomeResult> {
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      throw new BadRequestException({
        code: 'INBOX_OUTCOME_INVALID',
        message: 'Inbox outcome body must be an object',
      });
    }
    if (input.outcome !== 'no_action_required') {
      throw new BadRequestException({
        code: 'INBOX_OUTCOME_UNSUPPORTED',
        message: 'This Inbox outcome is not available yet',
      });
    }
    const expectedVersion = parseExpectedVersion(input.expectedVersion);
    const reasonCode = parseOptionalText(input.reasonCode, 'reasonCode', 128);
    const reason = parseOptionalText(input.reason, 'reason', 2_000);
    const key = idempotencyKey?.trim();
    if (!key || key.length < 8) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key must contain at least 8 characters',
      });
    }
    await this.inbox.requireThreadCapabilities(threadId, actor, [
      'read',
      'manage',
    ]);
    let auditEvent: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    const run = await this.idempotency.run<InboxOutcomeResult>(
      {
        tenantId: this.tenantContext.getTenantId(),
        userId: actor.id,
        key,
        method: 'POST',
        path: `/inbox/threads/${threadId}/outcome`,
        requestBody: input,
      },
      async () => {
        if (!this.prisma.connectionEnabled) {
          throw noIdempotencyEffect(new ConflictException({
            code: 'INBOX_OUTCOME_DATABASE_REQUIRED',
            message: 'Inbox outcomes require durable database state',
          }));
        }
        const transaction = await this.prisma.$transaction(async (tx) => {
          const tenantId = this.tenantContext.getTenantId();
          await tx.$executeRaw(
            Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`inbox-outcome:${tenantId}:${threadId}`}))`,
          );
          const thread = await tx.salesIntakeThread.findFirst({
            where: { id: threadId, tenantId },
          });
          if (!thread) throw noIdempotencyEffect(new NotFoundException('Inbox thread not found'));
          if (thread.updatedAt.getTime() !== expectedVersion.getTime()) {
            throw noIdempotencyEffect(new ConflictException({
              code: 'INBOX_OUTCOME_VERSION_CONFLICT',
              message: 'The Inbox item changed; reload before choosing an outcome',
              threadId,
              currentVersion: thread.updatedAt.toISOString(),
              currentStatus: thread.status,
            }));
          }
          if (
            thread.linkedEntityType &&
            !['capture', 'task'].includes(thread.linkedEntityType)
          ) {
            throw noIdempotencyEffect(protectedDependency(
              threadId,
              'thread_business_linked',
              thread.linkedEntityType,
              thread.linkedEntityId,
            ));
          }
          const sourceMessage = await tx.salesIntakeMessage.findFirst({
            where: { threadId, direction: 'incoming' },
            orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
            select: { id: true },
          });
          const capture = await tx.captureRecord.findFirst({
            where: {
              tenantId,
              OR: [
                {
                  primaryEntityType: 'inbox_thread',
                  primaryEntityId: threadId,
                },
                ...(thread.linkedEntityType === 'capture' &&
                thread.linkedEntityId
                  ? [{ id: thread.linkedEntityId }]
                  : []),
              ],
            },
          });
          let canceledTaskId: string | null = null;
          let canceledHandoffIds: string[] = [];
          if (capture?.controlledTaskId) {
            await tx.$executeRaw(
              Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`capture:${tenantId}:${capture.id}`}))`,
            );
            const taskResult = await this.tasks.cancelFalsePositiveCaptureTask(
              {
                taskId: capture.controlledTaskId,
                captureId: capture.id,
                durableSourceId: sourceMessage?.id ?? null,
              },
              actor,
              tx,
            );
            if (taskResult.status === 'protected') {
              throw protectedDependency(
                threadId,
                taskResult.reasonCode,
                'task',
                taskResult.taskId,
              );
            }
            if (taskResult.status === 'canceled') {
              canceledTaskId = taskResult.taskId;
              canceledHandoffIds = taskResult.canceledHandoffIds;
            }
          }
          if (capture) {
            await this.capture.correctNonActionable(
              capture.id,
              {
                reasonCode: reasonCode || 'user_no_action_required',
                reason:
                  reason ||
                  'User confirmed that this Inbox item requires no business action',
              },
              {
                actorType: 'human',
                actorId: actor.id,
                actorName: actor.displayName,
                actorRoleCode: actor.roles[0] ?? null,
                canOverseeTasks: actor.permissions.includes('tasks.oversee'),
              },
              tx,
              { inboxThreadId: threadId },
            );
          }
          const updated = await tx.salesIntakeThread.updateMany({
            where: {
              id: threadId,
              tenantId,
              updatedAt: expectedVersion,
              status: { not: 'archived' },
            },
            data: { status: 'archived' },
          });
          if (updated.count !== 1) {
            throw new ConflictException({
              code: 'INBOX_OUTCOME_VERSION_CONFLICT',
              message: 'The Inbox item changed while the outcome was applied',
              threadId,
            });
          }
          const committed = await tx.salesIntakeThread.findFirst({
            where: { id: threadId, tenantId },
            select: { updatedAt: true },
          });
          if (!committed) throw new NotFoundException('Inbox thread not found');
          const result: InboxOutcomeResult = {
            threadId,
            outcome: 'no_action_required',
            threadStatus: 'archived',
            captureId: capture?.id ?? null,
            canceledTaskId,
            canceledHandoffIds,
            providerEffect: 'none',
            version: committed.updatedAt.toISOString(),
          };
          const durableAudit = await this.audit.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'inbox.outcome_set',
              entityType: 'inbox_thread',
              entityId: threadId,
              entityLabel: thread.subject ?? threadId,
              detail: {
                outcome: result.outcome,
                providerEffect: result.providerEffect,
                captureId: result.captureId,
                canceledTaskId: result.canceledTaskId,
                canceledHandoffIds: result.canceledHandoffIds,
                priorStatus: thread.status,
                resultingStatus: result.threadStatus,
                reasonCode:
                  reasonCode || 'user_no_action_required',
              },
            },
            randomUUID(),
            tx,
          );
          return { result, durableAudit };
        });
        auditEvent = transaction.durableAudit;
        return transaction.result;
      },
    );
    if (auditEvent) this.audit.rememberEvent(auditEvent);
    this.inbox.rememberCommittedOutcome(run.response);
    return run.response;
  }
}

function parseExpectedVersion(value: unknown): Date {
  if (typeof value !== 'string' || !value.trim()) {
    throw new BadRequestException({
      code: 'INBOX_OUTCOME_VERSION_REQUIRED',
      message: 'expectedVersion must be a valid Inbox thread version',
    });
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new BadRequestException({
      code: 'INBOX_OUTCOME_VERSION_REQUIRED',
      message: 'expectedVersion must be a valid Inbox thread version',
    });
  }
  return parsed;
}

function parseOptionalText(
  value: unknown,
  field: string,
  maxLength: number,
): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value !== 'string') {
    throw new BadRequestException({
      code: 'INBOX_OUTCOME_INVALID',
      message: `${field} must be a string`,
    });
  }
  const normalized = value.trim();
  if (normalized.length > maxLength) {
    throw new BadRequestException({
      code: 'INBOX_OUTCOME_INVALID',
      message: `${field} must contain at most ${maxLength} characters`,
    });
  }
  return normalized || undefined;
}

function protectedDependency(
  threadId: string,
  reasonCode: string,
  entityType: string,
  entityId: string | null,
): ConflictException {
  return new ConflictException({
    code: 'INBOX_OUTCOME_PROTECTED_DEPENDENCY',
    message: 'This Inbox item contains protected work and was not changed',
    threadId,
    reasonCode,
    dependency: { entityType, entityId },
  });
}
