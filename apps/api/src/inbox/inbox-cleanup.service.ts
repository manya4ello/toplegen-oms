import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { createHash, randomBytes } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import type { IncomingEmailMachineFacts } from '../email/email.types';
import { InboxMachineMessagePolicyService } from './inbox-machine-message-policy.service';
import { InboxOutcomeService } from './inbox-outcome.service';

const PREVIEW_TTL_MS = 15 * 60 * 1000;
const MAX_PREVIEW_ITEMS = 10_000;
const MAX_APPLY_PAGE = 100;

export interface InboxCleanupPreviewRequest {
  before?: string;
  limit?: number;
}

export interface InboxCleanupApplyRequest {
  previewToken: string;
  limit?: number;
  cursor?: string;
}

@Injectable()
export class InboxCleanupService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly policy: InboxMachineMessagePolicyService,
    private readonly outcomes: InboxOutcomeService,
  ) {}

  async preview(input: InboxCleanupPreviewRequest, actor: AuthUser) {
    this.requireManager(actor);
    this.requireDatabase();
    const request = parsePreviewRequest(input);
    const tenantId = this.tenantContext.getTenantId();
    const snapshotWatermark = new Date();
    const before = parseBefore(request.before, snapshotWatermark);
    const limit = clamp(request.limit, 1, MAX_PREVIEW_ITEMS, MAX_PREVIEW_ITEMS);
    const rawToken = randomBytes(32).toString('base64url');
    const previewExpiresAt = new Date(snapshotWatermark.getTime() + PREVIEW_TTL_MS);

    const threads = await this.prisma.salesIntakeThread.findMany({
      where: {
        tenantId,
        status: { not: 'archived' },
        createdAt: { lte: before },
        updatedAt: { lte: snapshotWatermark },
      },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: limit,
      include: {
        messages: {
          where: { direction: 'incoming' },
          orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
          take: 1,
          select: { senderText: true, parsedJson: true },
        },
      },
    });
    const threadIds = threads.map((thread) => thread.id);
    const captures = threadIds.length
      ? await this.prisma.captureRecord.findMany({
          where: {
            tenantId,
            primaryEntityType: 'inbox_thread',
            primaryEntityId: { in: threadIds },
          },
          include: {
            controlledTask: {
              include: {
                events: {
                  where: { actorType: 'human', eventType: { not: 'created' } },
                  take: 1,
                  select: { eventType: true, actorType: true },
                },
                handoffs: {
                  where: { status: { in: ['accepted', 'escalated'] } },
                  take: 1,
                  select: { status: true },
                },
              },
            },
          },
        })
      : [];
    const captureByThread = new Map(
      captures.map((capture) => [capture.primaryEntityId, capture]),
    );

    const candidates = threads.flatMap((thread) => {
      const message = thread.messages[0];
      const metadata = readStoredEmailMetadata(message?.parsedJson);
      const decision = this.policy.classify({
        fromEmail: extractEmail(message?.senderText ?? thread.senderText ?? ''),
        subject: thread.subject ?? '',
        bodyText: '',
        machineFacts: metadata.machineFacts,
      });
      const capture = captureByThread.get(thread.id);
      const reasonCode =
        metadata.machineReasonCode ??
        (decision.kind === 'machine_notification' ? decision.reasonCode : null) ??
        (isHistoricalProviderFailure(capture)
          ? 'historical_classifier_failure'
          : null);
      if (!reasonCode) return [];
      const exclusionReason = protectionReason(thread, capture?.controlledTask);
      return [
        {
          tenantId,
          threadId: thread.id,
          captureId: capture?.id ?? null,
          controlledTaskId: capture?.controlledTaskId ?? null,
          reasonCode,
          previewStatus: exclusionReason ? 'excluded' : 'eligible',
          exclusionReason,
          previewVersion: thread.updatedAt,
          subject: thread.subject ?? '',
          sender: thread.senderText ?? '',
          priorStateJson: {
            threadStatus: thread.status,
            threadVersion: thread.updatedAt.toISOString(),
            captureDisposition: capture?.disposition ?? null,
            captureVersion: capture?.version ?? null,
            controlledTaskStatus: capture?.controlledTask?.status ?? null,
          },
        },
      ];
    });
    const eligibleCount = candidates.filter(
      (candidate) => candidate.previewStatus === 'eligible',
    ).length;
    const excludedCount = candidates.length - eligibleCount;

    const run = await this.prisma.$transaction(async (tx) => {
      const created = await tx.inboxCleanupRun.create({
        data: {
          tenantId,
          createdByUserId: actor.id,
          createdByName: actor.displayName,
          filtersJson: {
            before: before.toISOString(),
            limit,
            candidateReasons: [
              'delivery_status_notification',
              'automatic_reply',
              'historical_classifier_failure',
            ],
          },
          snapshotWatermark,
          previewExpiresAt,
          previewTokenHash: hashToken(rawToken),
          eligibleCount,
          excludedCount,
        },
      });
      if (candidates.length) {
        await tx.inboxCleanupItem.createMany({
          data: candidates.map(({ subject: _subject, sender: _sender, ...candidate }) => ({
            ...candidate,
            runId: created.id,
            priorStateJson: candidate.priorStateJson as Prisma.InputJsonValue,
          })),
        });
      }
      return created;
    });

    return {
      runId: run.id,
      previewToken: rawToken,
      expiresAt: previewExpiresAt.toISOString(),
      snapshotWatermark: snapshotWatermark.toISOString(),
      scannedCount: threads.length,
      candidateCount: candidates.length,
      eligibleCount,
      excludedCount,
      truncated: threads.length === limit,
      samples: candidates.slice(0, 20).map((candidate) => ({
        threadId: candidate.threadId,
        subject: candidate.subject,
        sender: candidate.sender,
        reasonCode: candidate.reasonCode,
        status: candidate.previewStatus,
        exclusionReason: candidate.exclusionReason,
      })),
      providerEffect: 'none' as const,
    };
  }

  async apply(runId: string, input: InboxCleanupApplyRequest, actor: AuthUser) {
    this.requireManager(actor);
    this.requireDatabase();
    const request = parseApplyRequest(input);
    const tenantId = this.tenantContext.getTenantId();
    const run = await this.prisma.inboxCleanupRun.findFirst({
      where: { id: runId, tenantId },
    });
    if (!run) throw new NotFoundException('Inbox cleanup preview not found');
    if (run.createdByUserId !== actor.id) {
      throw new ForbiddenException('Only the preview author can apply it');
    }
    if (hashToken(request.previewToken.trim()) !== run.previewTokenHash) {
      throw new ForbiddenException('Invalid Inbox cleanup preview token');
    }
    if (run.previewExpiresAt.getTime() <= Date.now()) {
      throw new ConflictException({
        code: 'INBOX_CLEANUP_PREVIEW_EXPIRED',
        message: 'Cleanup preview expired; create a new preview before applying',
      });
    }
    const limit = clamp(request.limit, 1, MAX_APPLY_PAGE, 50);
    const items = await this.prisma.inboxCleanupItem.findMany({
      where: {
        tenantId,
        runId,
        previewStatus: 'eligible',
        applyStatus: 'pending',
        ...(request.cursor ? { id: { gt: request.cursor } } : {}),
      },
      orderBy: { id: 'asc' },
      take: limit,
    });
    if (run.status === 'previewed') {
      await this.prisma.inboxCleanupRun.update({
        where: { id: run.id },
        data: { status: 'applying', startedAt: new Date() },
      });
    }

    const pageResults: Array<{
      itemId: string;
      threadId: string;
      status: string;
      reasonCode?: string;
    }> = [];
    for (const item of items) {
      try {
        const result = await this.outcomes.setOutcome(
          item.threadId,
          {
            outcome: 'no_action_required',
            expectedVersion: item.previewVersion.toISOString(),
            reasonCode: item.reasonCode,
            reason: `Historical Inbox cleanup ${run.id}`,
          },
          actor,
          `cleanup:${run.id}:${item.id}`,
        );
        await this.prisma.inboxCleanupItem.update({
          where: { id: item.id },
          data: {
            applyStatus: 'applied',
            appliedAt: new Date(),
            resultStateJson: result as unknown as Prisma.InputJsonValue,
          },
        });
        pageResults.push({ itemId: item.id, threadId: item.threadId, status: 'applied' });
      } catch (error) {
        const code = readErrorCode(error);
        const excluded =
          code === 'INBOX_OUTCOME_PROTECTED_DEPENDENCY' ||
          code === 'INBOX_OUTCOME_VERSION_CONFLICT';
        await this.prisma.inboxCleanupItem.update({
          where: { id: item.id },
          data: {
            applyStatus: excluded ? 'excluded_at_apply' : 'failed',
            errorCode: code,
            appliedAt: new Date(),
            resultStateJson: { code } as Prisma.InputJsonValue,
          },
        });
        pageResults.push({
          itemId: item.id,
          threadId: item.threadId,
          status: excluded ? 'excluded' : 'failed',
          reasonCode: code,
        });
      }
    }
    const lastCursor = items.at(-1)?.id ?? request.cursor ?? run.lastCursor;
    const grouped = await this.prisma.inboxCleanupItem.groupBy({
      by: ['applyStatus'],
      where: { tenantId, runId },
      _count: { _all: true },
    });
    const counts = Object.fromEntries(
      grouped.map((row) => [row.applyStatus, row._count._all]),
    );
    const remaining = await this.prisma.inboxCleanupItem.count({
      where: {
        tenantId,
        runId,
        previewStatus: 'eligible',
        applyStatus: 'pending',
      },
    });
    await this.prisma.inboxCleanupRun.update({
      where: { id: run.id },
      data: {
        status: remaining ? 'applying' : 'completed',
        appliedCount: counts.applied ?? 0,
        alreadyDoneCount: counts.already_applied ?? 0,
        failedCount: counts.failed ?? 0,
        lastCursor,
        completedAt: remaining ? null : new Date(),
      },
    });
    return {
      runId,
      processedCount: items.length,
      remainingCount: remaining,
      nextCursor: remaining ? lastCursor : null,
      counts,
      results: pageResults,
      providerEffect: 'none' as const,
    };
  }

  private requireManager(actor: AuthUser) {
    if (
      !actor.permissions.includes('tasks.oversee') ||
      !actor.permissions.includes('inbox.write')
    ) {
      throw new ForbiddenException(
        'Permissions tasks.oversee and inbox.write are required',
      );
    }
  }

  private requireDatabase() {
    if (!this.prisma.connectionEnabled) {
      throw new ConflictException('Inbox cleanup requires durable database state');
    }
  }
}

function protectionReason(
  thread: { linkedEntityType: string | null },
  task?: {
    status: string;
    creatorId: string | null;
    events: Array<{ eventType: string; actorType: string }>;
    handoffs: Array<{ status: string }>;
  } | null,
): string | null {
  if (thread.linkedEntityType && !['capture', 'task'].includes(thread.linkedEntityType)) {
    return 'thread_business_linked';
  }
  if (!task) return null;
  if (task.creatorId) return 'task_has_human_creator';
  if (['done', 'completed'].includes(task.status)) return 'task_already_completed';
  if (task.events.some((event) => event.actorType === 'human' && event.eventType !== 'created')) {
    return 'task_has_human_activity';
  }
  if (task.handoffs.some((handoff) => ['accepted', 'escalated'].includes(handoff.status))) {
    return 'task_handoff_accepted';
  }
  return null;
}

function readStoredEmailMetadata(value: Prisma.JsonValue | null | undefined): {
  machineReasonCode: string | null;
  machineFacts?: IncomingEmailMachineFacts;
} {
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    return { machineReasonCode: null };
  }
  const record = value as Record<string, unknown>;
  const facts = record.machineFacts;
  return {
    machineReasonCode:
      typeof record.machineReasonCode === 'string' ? record.machineReasonCode : null,
    machineFacts: normalizeMachineFacts(facts),
  };
}

function normalizeMachineFacts(value: unknown): IncomingEmailMachineFacts | undefined {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  const recipients =
    record.recipients && typeof record.recipients === 'object' && !Array.isArray(record.recipients)
      ? (record.recipients as Record<string, unknown>)
      : {};
  const strings = (item: unknown) =>
    Array.isArray(item) ? item.filter((entry): entry is string => typeof entry === 'string') : [];
  const optional = (item: unknown) => (typeof item === 'string' ? item : null);
  return {
    recipients: { to: strings(recipients.to), cc: strings(recipients.cc) },
    autoSubmitted: optional(record.autoSubmitted),
    contentType: optional(record.contentType),
    reportType: optional(record.reportType),
    inReplyTo: optional(record.inReplyTo),
    references: strings(record.references),
  };
}

function isHistoricalProviderFailure(
  capture: { classificationStatus: string; ambiguityJson: Prisma.JsonValue | null } | undefined,
): boolean {
  if (!capture || capture.classificationStatus !== 'failed') return false;
  const value = capture.ambiguityJson;
  return Boolean(
    value && !Array.isArray(value) && typeof value === 'object' &&
      (value as Record<string, unknown>).failureCause === 'provider_error',
  );
}

function extractEmail(value: string): string {
  return value.match(/<([^>]+)>/)?.[1] ?? value;
}

function hashToken(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function parseBefore(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new BadRequestException('before must be a valid date');
  return parsed;
}

function parsePreviewRequest(value: unknown): InboxCleanupPreviewRequest {
  if (!isRecord(value)) throw new BadRequestException('Cleanup preview body must be an object');
  if (value.before !== undefined && typeof value.before !== 'string') {
    throw new BadRequestException('before must be a string');
  }
  return {
    before: value.before as string | undefined,
    limit: parseOptionalNumber(value.limit, 'limit'),
  };
}

function parseApplyRequest(value: unknown): InboxCleanupApplyRequest {
  if (!isRecord(value)) throw new BadRequestException('Cleanup apply body must be an object');
  if (typeof value.previewToken !== 'string' || !value.previewToken.trim()) {
    throw new BadRequestException('previewToken is required');
  }
  if (value.cursor !== undefined && typeof value.cursor !== 'string') {
    throw new BadRequestException('cursor must be a string');
  }
  return {
    previewToken: value.previewToken,
    cursor: value.cursor as string | undefined,
    limit: parseOptionalNumber(value.limit, 'limit'),
  };
}

function parseOptionalNumber(value: unknown, field: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new BadRequestException(`${field} must be a finite number`);
  }
  return value;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function clamp(value: number | undefined, min: number, max: number, fallback: number): number {
  const normalized = value == null ? fallback : Math.floor(value);
  if (!Number.isFinite(normalized)) return fallback;
  return Math.min(max, Math.max(min, normalized));
}

function readErrorCode(error: unknown): string {
  if (error instanceof HttpException) {
    const response = error.getResponse();
    if (response && typeof response === 'object' && 'code' in response) {
      return String(response.code);
    }
  }
  return error instanceof Error ? error.name : 'INBOX_CLEANUP_FAILED';
}
