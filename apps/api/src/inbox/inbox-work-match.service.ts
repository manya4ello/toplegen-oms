import {
  BadRequestException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isDeepStrictEqual } from 'node:util';
import type { AuthUser } from '../auth/auth.types';
import { CaptureService } from '../capture/capture.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { TasksService } from '../tasks/tasks.service';
import { assessEmail } from './inbox-work-evidence';
import { recheckSince, type WorkMatch } from './inbox-work-match';

const system = {
  actorType: 'system',
  actorName: 'Inbox matching',
  actorRoleCode: 'intake',
} as const;
const selectDecision = {
  workMatchJson: true,
  workMatchAppliedAt: true,
  workMatchRevokedAt: true,
};
export function matchWindow() {
  const days = Number(process.env.INBOX_MATCH_WORKDAYS ?? 3);
  return Number.isInteger(days) && days >= 1 && days <= 30 ? days : 3;
}
export function matchPeriod(from?: string, to?: string) {
  const end = new Date();
  const startStr =
      from ?? recheckSince(end, matchWindow()).toISOString().slice(0, 10),
    endStr = to ?? end.toISOString().slice(0, 10);
  const start = new Date(startStr + 'T00:00:00Z'),
    until = new Date(endStr + 'T23:59:59.999Z');
  if (
    ![startStr, endStr].every((s) => /^\d{4}-\d{2}-\d{2}$/.test(s)) ||
    !Number.isFinite(+start + +until) ||
    start > until ||
    +until - +start > 366 * 86400000
  )
    throw new BadRequestException('Invalid report period');
  return { gte: start, lte: until };
}
@Injectable()
export class InboxWorkMatchService {
  constructor(
    private readonly db: PrismaService,
    private readonly ctx: TenantContextService,
    private readonly capture: CaptureService,
    private readonly tasks: TasksService,
  ) {}
  private get tenantId() {
    return this.ctx.getTenantId();
  }
  async decision(id: string) {
    const d = await this.db.salesIntakeThread.findFirst({
      where: { tenantId: this.tenantId, id },
      select: selectDecision,
    });
    return d?.workMatchJson
      ? {
          ...(d.workMatchJson as unknown as WorkMatch),
          applied: !!d.workMatchAppliedAt,
          revoked: !!d.workMatchRevokedAt,
        }
      : null;
  }
  async evaluate(id: string, captureId: string, recheck = false) {
    const tenantId = this.tenantId;
    return this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'inbox-outcome:' + tenantId + ':' + id}))`,
        );
        const thread = await tx.salesIntakeThread.findFirstOrThrow({
          where: { id, tenantId },
          select: {
            ...selectDecision,
            status: true,
            linkedEntityType: true,
            updatedAt: true,
            messages: {
              where: { direction: 'incoming' },
              take: 2,
              select: { id: true },
            },
          },
        });
        if (thread.workMatchRevokedAt || (recheck && !thread.workMatchJson))
          return { closed: false };
        if (thread.workMatchAppliedAt) return { closed: true };
        if (thread.status === 'archived' || thread.messages.length !== 1)
          return { closed: false };
        const result = await assessEmail(tx, tenantId, id);
        const changed = !isDeepStrictEqual(thread.workMatchJson, result);
        const target = result.target;
        const apply =
          result.state === 'handled' &&
          !!target &&
          process.env.INBOX_MATCH_APPLY === 'true';
        if (!changed && !apply) return { closed: false, result };
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'capture:' + tenantId + ':' + captureId}))`,
        );
        const cap = await tx.captureRecord.findFirst({
          where: {
            id: captureId,
            tenantId,
            primaryEntityType: 'inbox_thread',
            primaryEntityId: id,
          },
        });
        let close =
          apply &&
          !!cap &&
          !cap.escapedDetectedAt &&
          ['new', 'open'].includes(thread.status) &&
          (!thread.linkedEntityType ||
            ['task', 'capture'].includes(thread.linkedEntityType));
        if (
          cap?.controlledTaskId &&
          target &&
          (apply || (changed && result.state === 'differences'))
        ) {
          const task = await tx.task.findFirst({
            where: { tenantId, id: cap.controlledTaskId },
            select: { status: true },
          });
          if (close && task?.status === 'open') {
            const actor: AuthUser = {
              id: 'inbox-match',
              tenantId,
              login: 'inbox-match',
              displayName: system.actorName,
              roles: ['intake'],
              permissions: [],
              principalType: 'service',
            };
            const canceled = await this.tasks.cancelFalsePositiveCaptureTask(
              {
                taskId: cap.controlledTaskId,
                captureId,
                durableSourceId: thread.messages[0]!.id,
              },
              actor,
              tx,
            );
            close = canceled.status === 'canceled';
          } else close = false;
          if (
            !close &&
            (changed ||
              !(await tx.taskEvent.findFirst({
                where: {
                  tenantId,
                  taskId: cap.controlledTaskId,
                  actorName: system.actorName,
                  detailJson: { path: ['match'], equals: result },
                },
                select: { id: true },
              })))
          )
            await tx.taskEvent.create({
              data: {
                tenantId,
                taskId: cap.controlledTaskId,
                eventType: 'updated',
                actorType: 'system',
                actorName: system.actorName,
                detailJson: { match: result },
              },
            });
        }
        if (close && cap)
          await this.capture.correctNonActionable(
            captureId,
            {
              reasonCode: 'already_handled',
              reason: target!.number + ' · ' + result.reasons.join(', '),
            },
            system,
            tx,
            { inboxThreadId: id },
          );
        if (changed || close) {
          const updated = await tx.salesIntakeThread.updateMany({
            where: {
              id,
              tenantId,
              updatedAt: thread.updatedAt,
              workMatchRevokedAt: null,
            },
            data: {
              workMatchState: result.state,
              workMatchJson: result,
              ...(close
                ? {
                    workMatchAppliedAt: new Date(),
                    status: 'archived',
                    linkedEntityType: target!.type,
                    linkedEntityId: target!.id,
                    linkedEntityRef: target!.number,
                  }
                : {}),
            },
          });
          if (updated.count !== 1)
            throw new ConflictException('Inbox item changed');
        }
        return { closed: close, changed, result };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }
  async undo(id: string, actor: AuthUser) {
    const tenantId = this.tenantId;
    await this.db.$transaction(
      async (tx) => {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'inbox-outcome:' + tenantId + ':' + id}))`,
        );
        const t = await tx.salesIntakeThread.findFirstOrThrow({
          where: { id, tenantId },
          select: {
            ...selectDecision,
            status: true,
            linkedEntityId: true,
            subject: true,
            messages: {
              where: { direction: 'incoming' },
              take: 2,
              select: { id: true },
            },
          },
        });
        if (t.workMatchRevokedAt) return;
        const target = (t.workMatchJson as unknown as WorkMatch | null)?.target;
        if (
          !t.workMatchAppliedAt ||
          t.status !== 'archived' ||
          t.messages.length !== 1 ||
          !target ||
          t.linkedEntityId !== target.id
        )
          throw new ConflictException('This match can no longer be undone');
        const cap = await tx.captureRecord.findFirstOrThrow({
          where: {
            tenantId,
            primaryEntityType: 'inbox_thread',
            primaryEntityId: id,
            intentCode: 'already_handled',
            disposition: 'non_actionable',
          },
        });
        const reset = await tx.captureRecord.updateMany({
          where: { tenantId, id: cap.id, version: cap.version },
          data: {
            actionability: 'actionable',
            classificationStatus: 'succeeded',
            intentCode: 'manual_review',
            classificationMethod: 'undo_work_match',
            disposition: null,
            dispositionReason: null,
            disposedAt: null,
            controlledTaskId: null,
            controlledAt: null,
            version: { increment: 1 },
          },
        });
        if (reset.count !== 1) throw new ConflictException('Capture changed');
        const restored = await this.capture.ensureControlled(
          cap.id,
          {
            title: t.subject || 'Review email',
            nextAction: 'Review the original email after a rejected match',
            responsibleRoleCode: 'sales',
            processKey: 'inbox',
          },
          system,
          tx,
          { durableSourceId: t.messages[0]!.id },
        );
        await tx.captureEvent.create({
          data: {
            tenantId,
            captureId: cap.id,
            eventType: 'classification_corrected',
            actorType: 'human',
            actorId: actor.id,
            actorName: actor.displayName,
            detailJson: { reasonCode: 'work_match_revoked', target },
          },
        });
        await tx.salesIntakeThread.update({
          where: { id, tenantId },
          data: {
            status: 'new',
            linkedEntityType: 'task',
            linkedEntityId: restored.controlledTaskId,
            linkedEntityRef: null,
            workMatchRevokedAt: new Date(),
          },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
  }
  async summary(from?: string, to?: string) {
    const period = matchPeriod(from, to),
      where = { tenantId: this.tenantId, sourceType: 'email' };
    const [handled, differences, revoked, preview] = await Promise.all([
      this.db.salesIntakeThread.count({
        where: { ...where, workMatchAppliedAt: period },
      }),
      this.db.salesIntakeThread.count({
        where: { ...where, createdAt: period, workMatchState: 'differences' },
      }),
      this.db.salesIntakeThread.count({
        where: { ...where, workMatchRevokedAt: period },
      }),
      this.db.salesIntakeThread.count({
        where: {
          ...where,
          createdAt: period,
          workMatchState: 'handled',
          workMatchAppliedAt: null,
        },
      }),
    ]);
    return {
      handled,
      differences,
      revoked,
      preview,
      from: period.gte,
      to: period.lte,
    };
  }
  async preview(from?: string, to?: string, after?: string) {
    if (after && !/^[\da-f-]{36}$/i.test(after))
      throw new BadRequestException('Invalid cursor');
    const threads = await this.db.salesIntakeThread.findMany({
      where: {
        tenantId: this.tenantId,
        sourceType: 'email',
        status: { not: 'archived' },
        createdAt: matchPeriod(from, to),
        ...(after ? { id: { gt: after } } : {}),
      },
      orderBy: { id: 'asc' },
      take: 26,
      select: { id: true },
    });
    const counts = { handled: 0, differences: 0, new: 0 };
    for (const t of threads.slice(0, 25))
      counts[(await assessEmail(this.db, this.tenantId, t.id)).state]++;
    return { counts, next: threads.length > 25 ? threads[24]!.id : null };
  }
}
