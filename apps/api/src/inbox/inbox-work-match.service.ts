import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import {
  Prisma,
  type CaptureRecord,
  type SalesIntakeThread,
} from '@prisma/client';
import { randomBytes } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import type { AuthUser } from '../auth/auth.types';
import { CaptureService } from '../capture/capture.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { decryptToken, encryptToken } from '../email/gmail.adapter';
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
const previewPageSize = 25;
const uuid = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
export function matchWindow() {
  const days = Number(process.env.INBOX_MATCH_WORKDAYS ?? 3);
  return Number.isInteger(days) && days >= 1 && days <= 30 ? days : 3;
}
export function matchPeriod(from?: string, to?: string) {
  const end = new Date();
  const startDay =
    from ?? recheckSince(end, matchWindow()).toISOString().slice(0, 10);
  const endDay = to ?? end.toISOString().slice(0, 10);
  const start = utcReportDate(startDay, '00:00:00.000');
  const until = utcReportDate(endDay, '23:59:59.999');
  if (start > until || +until - +start > 366 * 86400000)
    throw new BadRequestException('Invalid report period');
  return { gte: start, lte: until };
}

function utcReportDate(day: string, time: string) {
  if (
    typeof day !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}$/.test(day) ||
    day.startsWith('0000-')
  )
    throw new BadRequestException('Invalid report period');
  const date = new Date(`${day}T${time}Z`);
  if (!Number.isFinite(+date) || date.toISOString().slice(0, 10) !== day)
    throw new BadRequestException('Invalid report period');
  return date;
}

type PreviewItem = {
  threadId: string;
  subject: string | null;
  createdAt: Date;
  state: WorkMatch['state'];
  reasons: string[];
  targetNumber?: string;
  closure?: { eligible: true } | { eligible: false; reason: string };
};

type ClosableThread = Pick<
  SalesIntakeThread,
  'status' | 'linkedEntityType' | 'workMatchRevokedAt' | 'workMatchAppliedAt'
>;

function closureBlock(
  thread: ClosableThread,
  capture: Pick<CaptureRecord, 'disposition' | 'escapedDetectedAt'> | null,
) {
  if (thread.workMatchRevokedAt) return 'match_revoked';
  if (thread.workMatchAppliedAt) return 'match_already_applied';
  if (!['new', 'open'].includes(thread.status)) return 'thread_not_open';
  if (
    thread.linkedEntityType &&
    !['task', 'capture'].includes(thread.linkedEntityType)
  )
    return 'thread_already_linked';
  if (!capture) return 'capture_missing_or_ambiguous';
  if (capture.escapedDetectedAt || capture.disposition === 'escaped')
    return 'capture_escaped';
  if (capture.disposition && !['controlled_new', 'clarification_visible'].includes(capture.disposition))
    return 'capture_not_open';
  return null;
}

@Injectable()
export class InboxWorkMatchService {
  private readonly previewCursorKey = randomBytes(32).toString('hex');

  constructor(
    private readonly db: PrismaService,
    private readonly ctx: TenantContextService,
    private readonly capture: CaptureService,
    private readonly tasks: TasksService,
    private readonly emailAccess: EmailConnectorAccessService,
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
        let close = apply && !closureBlock(thread, cap);
        if (
          cap?.controlledTaskId &&
          target &&
          (apply || (changed && result.state === 'differences'))
        ) {
          if (close) {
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
                requireOpen: true,
              },
              actor,
              tx,
            );
            close = canceled.status === 'canceled';
          }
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
  async preview(actor: AuthUser, from?: string, to?: string, after?: string) {
    const tenantId = this.tenantId;
    if (actor.tenantId !== tenantId) throw new ForbiddenException('Invalid Inbox tenant');
    const period = matchPeriod(from, to);
    const scope = JSON.stringify([tenantId, actor.id, period.gte, period.lte]);
    let anchor = new Date();
    let lastId: string | undefined;
    if (after !== undefined) {
      try {
        if (typeof after !== 'string' || after.length > 1024) throw new Error();
        const cursor = JSON.parse(
          decryptToken(after, this.previewCursorKey),
        ) as {
          scope: string;
          anchor: string;
          lastId: string;
        };
        anchor = new Date(cursor.anchor);
        if (
          cursor.scope !== scope ||
          !uuid.test(cursor.lastId) ||
          !Number.isFinite(+anchor)
        )
          throw new Error();
        lastId = cursor.lastId;
      } catch {
        throw new BadRequestException('Invalid or expired cursor');
      }
    }
    const threads = await this.db.salesIntakeThread.findMany({
      where: {
        tenantId,
        sourceType: 'email',
        status: { not: 'archived' },
        createdAt: {
          gte: period.gte,
          lte: new Date(Math.min(+period.lte, +anchor)),
        },
        messages: { none: { direction: 'incoming', persistedAt: { gt: anchor } } },
        ...(lastId ? { id: { gt: lastId } } : {}),
      },
      orderBy: { id: 'asc' },
      take: previewPageSize + 1,
      select: {
        id: true,
        subject: true,
        createdAt: true,
        workMatchRevokedAt: true,
        workMatchAppliedAt: true,
        status: true,
        linkedEntityType: true,
        messages: {
          where: { direction: 'incoming' },
          take: 2,
          select: { id: true },
        },
      },
    });
    const page = threads.slice(0, previewPageSize);
    const readable = await this.emailAccess.filterReadableThreadIds(
      actor,
      page.map((thread) => thread.id),
    );
    const counts = { handled: 0, wouldClose: 0, differences: 0, new: 0 };
    const items: PreviewItem[] = [];
    for (const thread of page) {
      const result = await assessEmail(this.db, tenantId, thread.id).catch((error: unknown) => {
        if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2025') return null;
        throw error;
      });
      if (!result) continue;
      counts[result.state]++;
      let closure: PreviewItem['closure'];
      if (result.state === 'handled') {
        const reason = await this.previewClosureBlock(thread);
        closure = reason ? { eligible: false, reason } : { eligible: true };
        if (closure.eligible) counts.wouldClose++;
      }
      if (!readable.has(thread.id)) continue;
      items.push({
        threadId: thread.id,
        subject: thread.subject,
        createdAt: thread.createdAt,
        state: result.state,
        reasons: result.reasons,
        targetNumber: result.target?.number,
        closure,
      });
    }
    return {
      counts,
      items,
      from: period.gte,
      to: period.lte,
      next:
        threads.length > previewPageSize
          ? encryptToken(
              JSON.stringify({ scope, anchor, lastId: page.at(-1)!.id }),
              this.previewCursorKey,
            )
          : null,
    };
  }

  private async previewClosureBlock(
    thread: ClosableThread & { id: string; messages: { id: string }[] },
  ) {
    const records = await this.db.captureRecord.findMany({
      where: {
        tenantId: this.tenantId,
        primaryEntityType: 'inbox_thread',
        primaryEntityId: thread.id,
      },
      select: {
        id: true,
        disposition: true,
        escapedDetectedAt: true,
        controlledTaskId: true,
      },
      take: 2,
    });
    const capture = records.length === 1 ? records[0]! : null;
    const reason = closureBlock(thread, capture);
    if (reason) return reason;
    if (thread.messages.length !== 1) return 'multiple_messages';
    if (!capture?.controlledTaskId) return null;
    const task = await this.tasks.inspectFalsePositiveCaptureTask(
      {
        taskId: capture.controlledTaskId,
        captureId: capture.id,
        durableSourceId: thread.messages[0]!.id,
        requireOpen: true,
      },
      this.db,
    );
    return task.status === 'eligible' ? null : task.reasonCode;
  }
}
