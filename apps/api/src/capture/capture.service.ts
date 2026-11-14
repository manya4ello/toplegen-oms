import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { TasksService } from '../tasks/tasks.service';
import { ACTIVE_TASK_STATUS_SET } from '../tasks/tasks.types';
import {
  CAPTURE_ACTIONABILITY,
  CAPTURE_CLASSIFICATION_STATUSES,
  CAPTURE_DISPOSITIONS,
  CAPTURE_INTERVENTION_CAUSES,
  CAPTURE_SOURCE_TYPES,
  type CaptureActor,
  type CaptureAvailability,
  type CaptureBaselineDetail,
  type CaptureDbClient,
  type CaptureListQuery,
  type CaptureListResponse,
  type CaptureMetricItem,
  type CaptureMetricsQuery,
  type CaptureMetricsResponse,
  type CaptureReceiveInput,
  type CaptureReceiveResult,
  type CaptureRecordDetail,
  type CaptureRecordItem,
  type CaptureSourceType,
  type ClassifyCaptureInput,
  type EnsureControlledCaptureInput,
  type FreezeCaptureBaselineInput,
  type LinkCaptureOperationalInput,
  type MarkCaptureEscapedInput,
  type ObserveCaptureSourceBatchInput,
  type ObserveCaptureSourceBatchResult,
  type RecordCaptureInterventionInput,
  type VisibleCaptureFailureInput,
} from './capture.types';

const DEFINITION_VERSION = 'capture-baseline/v1';
const SOURCE_TYPES = new Set<string>(CAPTURE_SOURCE_TYPES);
const ACTIONABILITY = new Set<string>(CAPTURE_ACTIONABILITY);
const CLASSIFICATION = new Set<string>(CAPTURE_CLASSIFICATION_STATUSES);
const DISPOSITIONS = new Set<string>(CAPTURE_DISPOSITIONS);
const INTERVENTION_CAUSES = new Set<string>(CAPTURE_INTERVENTION_CAUSES);

type CaptureRow = Record<string, unknown> & {
  events?: Array<Record<string, unknown>>;
  operationalLinks?: Array<Record<string, unknown>>;
};

/** Internal source identity supplied by trusted intake services, never HTTP DTOs. */
export interface CaptureServiceContext {
  durableSourceId?: string | null;
}

export interface ReconcileEmailRequestFingerprintInput {
  sourceChannel: string;
  deduplicationKey: string;
  requestFingerprint: string;
  externalRef: string;
}

@Injectable()
export class CaptureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly tasksService: TasksService,
  ) {}

  private get tenantId(): string {
    return this.tenantContext.getTenantId();
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private parseDate(value: string | undefined, field: string): Date | null {
    if (!value) return null;
    const parsed = new Date(value);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be a valid date`);
    }
    return parsed;
  }

  private requireText(value: string | undefined, field: string): string {
    const normalized = value?.trim();
    if (!normalized) throw new BadRequestException(`${field} is required`);
    return normalized;
  }

  private isUniqueConflict(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002',
    );
  }

  private dedupNamespace(
    input: CaptureReceiveInput,
    actor: CaptureActor,
  ): string {
    const explicit = input.dedupNamespace?.trim();
    if (explicit) return explicit;
    const channel = input.sourceChannel?.trim() || input.sourceType;
    const principal =
      actor.actorId?.trim() || this.requireText(actor.actorName, 'actorName');
    return `${channel}|${actor.actorType}:${principal}`;
  }

  /**
   * One-way recovery for email captures observed with the legacy fingerprint.
   * Provider attachment access tokens are not stable across repeated mailbox
   * reads, so an orphaned materialized observation may need to adopt the
   * token-independent fingerprint before its inbox thread can be retried.
   */
  async reconcileEmailRequestFingerprint(
    input: ReconcileEmailRequestFingerprintInput,
    actor: CaptureActor,
  ): Promise<boolean> {
    const sourceChannel = this.requireText(
      input.sourceChannel,
      'sourceChannel',
    );
    const deduplicationKey = this.requireText(
      input.deduplicationKey,
      'deduplicationKey',
    );
    const externalRef = this.requireText(input.externalRef, 'externalRef');
    const requestHash = this.hash(
      this.requireText(input.requestFingerprint, 'requestFingerprint'),
    );
    const dedupNamespace = this.dedupNamespace(
      {
        sourceType: 'email',
        sourceChannel,
        deduplicationKey,
        requestFingerprint: input.requestFingerprint,
      },
      actor,
    );
    const dedupKeyHash = this.hash(deduplicationKey);

    return this.prisma.$transaction(async (tx) => {
      const lockKey = `${this.tenantId}:email-fingerprint:${dedupNamespace}:${dedupKeyHash}`;
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
      );
      const current = await tx.captureRecord.findFirst({
        where: {
          tenantId: this.tenantId,
          sourceType: 'email',
          dedupNamespace,
          dedupKeyHash,
        },
      });
      if (!current) return false;
      if (current.requestHash === requestHash) return true;
      if (
        current.sourceChannel !== sourceChannel ||
        current.externalRef !== externalRef ||
        current.requestHash === null ||
        current.materializedAt === null ||
        current.primaryEntityType !== null ||
        current.primaryEntityId !== null ||
        current.disposition !== null ||
        current.controlledTaskId !== null ||
        current.escapedDetectedAt !== null
      ) {
        return false;
      }
      const linked = await tx.captureOperationalLink.count({
        where: { tenantId: this.tenantId, captureId: current.id },
      });
      if (linked !== 0) return false;
      const updated = await tx.captureRecord.updateMany({
        where: {
          id: current.id,
          tenantId: this.tenantId,
          version: current.version,
          requestHash: current.requestHash,
          materializedAt: { not: null },
          primaryEntityType: null,
          primaryEntityId: null,
          disposition: null,
          controlledTaskId: null,
          escapedDetectedAt: null,
        },
        data: { requestHash, version: { increment: 1 } },
      });
      if (updated.count !== 1) return false;
      await tx.captureEvent.create({
        data: this.eventData(
          current.id,
          'request_fingerprint_reconciled',
          actor,
          {
            sourceType: 'email',
            fingerprintVersion: 'email/v2',
            reason: 'provider_attachment_token_rotated',
          },
        ),
      });
      return true;
    });
  }

  private async assertActorCaptureAccess(
    captureId: string,
    actor: CaptureActor,
    db: CaptureDbClient,
  ): Promise<void> {
    if (actor.actorType === 'system' || actor.canOverseeTasks) return;
    const actorId = actor.actorId?.trim();
    if (!actorId) throw new ForbiddenException('Capture access denied');
    const [received, task] = await Promise.all([
      db.captureEvent.findFirst({
        where: {
          tenantId: this.tenantId,
          captureId,
          eventType: 'received',
          actorId,
        },
        select: { id: true },
      }),
      db.task.findFirst({
        where: {
          tenantId: this.tenantId,
          captures: { some: { id: captureId } },
          OR: [
            { assigneeId: actorId },
            { creatorId: actorId },
            { executorId: actorId },
          ],
        },
        select: { id: true },
      }),
    ]);
    if (!received && !task)
      throw new ForbiddenException('Capture access denied');
  }

  private workerVisibility(actor: AuthUser): Prisma.CaptureRecordWhereInput {
    if (actor.permissions.includes('tasks.oversee')) return {};
    return {
      OR: [
        { events: { some: { eventType: 'received', actorId: actor.id } } },
        {
          controlledTask: {
            is: {
              OR: [
                { assigneeId: actor.id },
                { creatorId: actor.id },
                { executorId: actor.id },
              ],
            },
          },
        },
      ],
    };
  }

  private readRoles(value: unknown): string[] {
    return Array.isArray(value)
      ? value.filter((role): role is string => typeof role === 'string')
      : [];
  }

  private async validateControlledTask(
    taskId: string,
    actor: CaptureActor,
    db: CaptureDbClient,
    authorizeActor: boolean,
  ): Promise<void> {
    const task = await db.task.findFirst({
      where: { id: taskId, tenantId: this.tenantId },
      select: {
        id: true,
        status: true,
        controlVersion: true,
        assigneeId: true,
        creatorId: true,
        executorId: true,
        responsibleRoleCode: true,
        nextAction: true,
      },
    });
    if (
      !task ||
      Number(task.controlVersion) < 1 ||
      !ACTIVE_TASK_STATUS_SET.has(task.status as never) ||
      !task.assigneeId ||
      !task.responsibleRoleCode ||
      !task.nextAction?.trim()
    ) {
      throw new BadRequestException(
        'existingTaskId must identify active controlled work',
      );
    }
    if (
      authorizeActor &&
      actor.actorType !== 'system' &&
      !actor.canOverseeTasks &&
      actor.actorId !== task.assigneeId &&
      actor.actorId !== task.creatorId &&
      actor.actorId !== task.executorId
    ) {
      throw new ForbiddenException('Task control access denied');
    }
    const assignee = await db.authUser.findFirst({
      where: {
        id: task.assigneeId,
        tenantId: this.tenantId,
        isActive: true,
      },
      select: { rolesJson: true },
    });
    if (
      !assignee ||
      !this.readRoles(assignee.rolesJson).includes(task.responsibleRoleCode)
    ) {
      throw new BadRequestException(
        'Controlled task assignee must have the exact responsible role',
      );
    }
  }

  private async updateBeforeEscape(
    db: CaptureDbClient,
    current: { id: string; version: number },
    data: Prisma.CaptureRecordUncheckedUpdateManyInput,
  ) {
    const updated = await db.captureRecord.updateMany({
      where: {
        id: current.id,
        tenantId: this.tenantId,
        version: current.version,
        escapedDetectedAt: null,
        disposition: null,
      },
      data,
    });
    if (updated.count !== 1) {
      throw new ConflictException('Capture state changed or became escaped');
    }
    const row = await db.captureRecord.findFirst({
      where: { id: current.id, tenantId: this.tenantId },
    });
    if (!row) throw new NotFoundException('Capture not found');
    return row;
  }

  private eventData(
    captureId: string,
    eventType: string,
    actor: CaptureActor,
    detail: Record<string, unknown> = {},
    extra: {
      interventionCause?: string | null;
      priorDisposition?: string | null;
      newDisposition?: string | null;
    } = {},
  ) {
    return {
      id: randomUUID(),
      tenantId: this.tenantId,
      captureId,
      eventType,
      actorType: actor.actorType,
      actorId: actor.actorId ?? null,
      actorName: this.requireText(actor.actorName, 'actorName'),
      actorRoleCode: actor.actorRoleCode ?? null,
      interventionCause: extra.interventionCause ?? null,
      priorDisposition: extra.priorDisposition ?? null,
      newDisposition: extra.newDisposition ?? null,
      detailJson: detail as Prisma.InputJsonValue,
    };
  }

  private toItem(raw: CaptureRow): CaptureRecordItem {
    const iso = (value: unknown) =>
      value instanceof Date
        ? value.toISOString()
        : value
          ? new Date(value as string).toISOString()
          : null;
    return {
      id: raw.id as string,
      sourceType: raw.sourceType as CaptureRecordItem['sourceType'],
      sourceChannel: (raw.sourceChannel as string | null) ?? null,
      externalRef: (raw.externalRef as string | null) ?? null,
      sourceOccurredAt: iso(raw.sourceOccurredAt),
      observedAt: iso(raw.observedAt)!,
      materializedAt: iso(raw.materializedAt),
      clockStartedAt: iso(raw.clockStartedAt),
      clockBasis: (raw.clockBasis as string | null) ?? null,
      actionability: raw.actionability as CaptureRecordItem['actionability'],
      classificationStatus:
        raw.classificationStatus as CaptureRecordItem['classificationStatus'],
      intentCode: (raw.intentCode as string | null) ?? null,
      ambiguity: (raw.ambiguityJson as Record<string, unknown> | null) ?? null,
      disposition:
        (raw.disposition as CaptureRecordItem['disposition']) ?? null,
      dispositionReason: (raw.dispositionReason as string | null) ?? null,
      primaryEntityType: (raw.primaryEntityType as string | null) ?? null,
      primaryEntityId: (raw.primaryEntityId as string | null) ?? null,
      primaryEntityLabel: (raw.primaryEntityLabel as string | null) ?? null,
      controlledTaskId: (raw.controlledTaskId as string | null) ?? null,
      controlledAt: iso(raw.controlledAt),
      escapedDetectedAt: iso(raw.escapedDetectedAt),
      escapedReason: (raw.escapedReason as string | null) ?? null,
      createdAt: iso(raw.createdAt)!,
      updatedAt: iso(raw.updatedAt)!,
    };
  }

  private toDetail(raw: CaptureRow): CaptureRecordDetail {
    return {
      ...this.toItem(raw),
      events: (raw.events ?? []).map((event) => ({
        id: event.id as string,
        eventType: event.eventType as string,
        actorType:
          event.actorType as CaptureRecordDetail['events'][number]['actorType'],
        actorId: (event.actorId as string | null) ?? null,
        actorName: event.actorName as string,
        actorRoleCode: (event.actorRoleCode as string | null) ?? null,
        interventionCause:
          (event.interventionCause as CaptureRecordDetail['events'][number]['interventionCause']) ??
          null,
        detail: (event.detailJson as Record<string, unknown> | null) ?? null,
        occurredAt: (event.occurredAt as Date).toISOString(),
      })),
      operationalLinks: (raw.operationalLinks ?? []).map((link) => ({
        id: link.id as string,
        entityType: link.entityType as string,
        entityId: link.entityId as string,
        entityLabel: (link.entityLabel as string | null) ?? null,
        role: link.role as CaptureRecordDetail['operationalLinks'][number]['role'],
        createdAt: (link.createdAt as Date).toISOString(),
      })),
    };
  }

  async observeSourceBatch(
    input: ObserveCaptureSourceBatchInput,
    actor: CaptureActor,
  ): Promise<ObserveCaptureSourceBatchResult> {
    if (!SOURCE_TYPES.has(input.sourceType)) {
      throw new BadRequestException('sourceType is invalid');
    }
    if (input.observations.length === 0 || input.observations.length > 1000) {
      throw new BadRequestException(
        'observations must contain between 1 and 1000 items',
      );
    }
    const windowFrom = this.parseDate(input.windowFrom, 'windowFrom')!;
    const windowTo = this.parseDate(input.windowTo, 'windowTo')!;
    if (windowTo < windowFrom) {
      throw new BadRequestException('windowTo must be after windowFrom');
    }
    const channel = input.sourceChannel?.trim() || null;
    const principal =
      actor.actorId?.trim() || this.requireText(actor.actorName, 'actorName');
    const dedupNamespace =
      input.dedupNamespace?.trim() ||
      `${channel || input.sourceType}|${actor.actorType}:${principal}`;
    const normalized = input.observations.map((observation) => ({
      ...observation,
      deduplicationKey: this.requireText(
        observation.deduplicationKey,
        'deduplicationKey',
      ),
    }));
    if (
      new Set(normalized.map((entry) => entry.deduplicationKey)).size !==
      normalized.length
    ) {
      throw new BadRequestException('observation keys must be unique');
    }

    return this.prisma.$transaction(async (tx) => {
      const lockKey = `${this.tenantId}:capture-observe:${input.sourceType}:${dedupNamespace}`;
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
      );
      const pending: typeof normalized = [];
      for (const observation of normalized) {
        const exists = await tx.captureRecord.findFirst({
          where: {
            tenantId: this.tenantId,
            sourceType: input.sourceType,
            dedupNamespace,
            dedupKeyHash: this.hash(observation.deduplicationKey),
          },
          select: { id: true },
        });
        if (!exists) pending.push(observation);
      }
      if (pending.length === 0) {
        return { sourceRunId: null, observedDeduplicationKeys: [] };
      }

      const sourceRunId = randomUUID();
      const observedAt = new Date();
      await tx.captureSourceRun.create({
        data: {
          id: sourceRunId,
          tenantId: this.tenantId,
          sourceType: input.sourceType,
          sourceChannel: channel,
          coverageKind: this.requireText(input.coverageKind, 'coverageKind'),
          status: 'available',
          windowFrom,
          windowTo,
          observedCount: pending.length,
          materializedCount: 0,
          watermarkBefore: input.watermarkBefore?.trim() || null,
          watermarkAfter: input.watermarkAfter?.trim() || null,
          freshnessAt: observedAt,
          completedAt: null,
        },
      });
      for (const observation of pending) {
        const id = randomUUID();
        const sourceOccurredAt = this.parseDate(
          observation.sourceOccurredAt,
          'sourceOccurredAt',
        );
        await tx.captureRecord.create({
          data: {
            id,
            tenantId: this.tenantId,
            sourceType: input.sourceType,
            sourceChannel: channel,
            dedupNamespace,
            dedupKeyHash: this.hash(observation.deduplicationKey),
            requestHash: null,
            externalRef: observation.externalRef?.trim() || null,
            sourceOccurredAt,
            observedAt,
            materializedAt: null,
            clockStartedAt: sourceOccurredAt ?? observedAt,
            clockBasis: sourceOccurredAt
              ? 'source_occurred'
              : 'platform_observed',
            sourceRunId,
          },
        });
        await tx.captureEvent.create({
          data: this.eventData(id, 'observed', actor, {
            sourceType: input.sourceType,
            sourceChannel: channel,
            coverageKind: input.coverageKind,
          }),
        });
      }
      return {
        sourceRunId,
        observedDeduplicationKeys: pending.map(
          (entry) => entry.deduplicationKey,
        ),
      };
    });
  }

  async receive(
    input: CaptureReceiveInput,
    actor: CaptureActor,
    client?: CaptureDbClient,
  ): Promise<CaptureReceiveResult> {
    if (!SOURCE_TYPES.has(input.sourceType)) {
      throw new BadRequestException('sourceType is invalid');
    }
    const dedupKeyHash = this.hash(
      this.requireText(input.deduplicationKey, 'deduplicationKey'),
    );
    const requestHash = this.hash(
      this.requireText(input.requestFingerprint, 'requestFingerprint'),
    );
    const dedupNamespace = this.dedupNamespace(input, actor);
    const lookup = async (db: CaptureDbClient) =>
      db.captureRecord.findFirst({
        where: {
          tenantId: this.tenantId,
          sourceType: input.sourceType,
          dedupNamespace,
          dedupKeyHash,
        },
      });
    const id = randomUUID();
    const generatedSourceRunId = randomUUID();
    const sourceOccurredAt = this.parseDate(
      input.sourceOccurredAt,
      'sourceOccurredAt',
    );
    const observedAt = new Date();
    const observe = async (db: CaptureDbClient) => {
      const existing = await lookup(db);
      if (existing) {
        if (
          input.sourceRunId?.trim() &&
          existing.sourceRunId !== input.sourceRunId.trim()
        ) {
          throw new BadRequestException(
            'sourceRunId does not match the observed capture',
          );
        }
        if (existing.requestHash && existing.requestHash !== requestHash) {
          throw new ConflictException(
            'Capture key was already used with a different request',
          );
        }
        return { row: existing, created: false };
      }
      const sourceRunId = input.sourceRunId?.trim() || generatedSourceRunId;
      if (input.sourceRunId) {
        const run = await db.captureSourceRun.findFirst({
          where: { id: sourceRunId, tenantId: this.tenantId },
        });
        if (
          !run ||
          run.sourceType !== input.sourceType ||
          (run.sourceChannel?.trim() || null) !==
            (input.sourceChannel?.trim() || null) ||
          run.status === 'unavailable' ||
          run.observedCount === null ||
          run.materializedCount === null
        ) {
          throw new BadRequestException(
            'sourceRunId is not materializable for this source boundary',
          );
        }
        const linkedObservations = await db.captureRecord.count({
          where: { tenantId: this.tenantId, sourceRunId },
        });
        if (linkedObservations >= run.observedCount) {
          throw new ConflictException(
            'Source run observations cannot exceed observed count',
          );
        }
      } else {
        await db.captureSourceRun.create({
          data: {
            id: sourceRunId,
            tenantId: this.tenantId,
            sourceType: input.sourceType,
            sourceChannel: input.sourceChannel?.trim() || null,
            coverageKind: 'event',
            status: 'available',
            windowFrom: sourceOccurredAt ?? observedAt,
            windowTo: sourceOccurredAt ?? observedAt,
            observedCount: 1,
            materializedCount: 0,
            freshnessAt: observedAt,
            completedAt: null,
          },
        });
      }
      const row = await db.captureRecord.create({
        data: {
          id,
          tenantId: this.tenantId,
          sourceType: input.sourceType,
          sourceChannel: input.sourceChannel?.trim() || null,
          dedupNamespace,
          dedupKeyHash,
          requestHash,
          externalRef: input.externalRef?.trim() || null,
          sourceOccurredAt,
          observedAt,
          materializedAt: null,
          clockStartedAt:
            this.parseDate(input.clockStartedAt, 'clockStartedAt') ??
            sourceOccurredAt ??
            observedAt,
          clockBasis:
            input.clockBasis?.trim() ||
            (input.sourceOccurredAt ? 'source_occurred' : 'platform_observed'),
          sourceRunId,
        },
      });
      await db.captureEvent.create({
        data: this.eventData(id, 'observed', actor, {
          sourceType: input.sourceType,
          sourceChannel: input.sourceChannel ?? null,
        }),
      });
      return { row, created: true };
    };

    let observation: { row: Record<string, unknown>; created: boolean };
    try {
      observation = client
        ? await observe(client)
        : await this.prisma.$transaction((tx) => observe(tx));
    } catch (error) {
      if (!this.isUniqueConflict(error)) throw error;
      const raced = await lookup(client ?? this.prisma);
      if (!raced || (raced.requestHash && raced.requestHash !== requestHash)) {
        throw new ConflictException(
          'Capture key was already used with a different request',
        );
      }
      observation = { row: raced, created: false };
    }

    const materialize = async (db: CaptureDbClient) => {
      const current = await lookup(db);
      if (!current) throw new NotFoundException('Observed capture not found');
      if (current.requestHash && current.requestHash !== requestHash) {
        throw new ConflictException(
          'Capture key was already used with a different request',
        );
      }
      if (current.materializedAt) return current;
      const now = new Date();
      const updated = await db.captureRecord.updateMany({
        where: {
          id: current.id,
          tenantId: this.tenantId,
          materializedAt: null,
        },
        data: {
          requestHash,
          materializedAt: now,
          version: { increment: 1 },
        },
      });
      if (updated.count === 0) {
        const raced = await db.captureRecord.findFirst({
          where: { id: current.id, tenantId: this.tenantId },
        });
        if (!raced) throw new NotFoundException('Capture not found');
        if (raced.requestHash !== requestHash) {
          throw new ConflictException(
            'Capture key was already used with a different request',
          );
        }
        return raced;
      }
      const run = await db.captureSourceRun.findFirst({
        where: { id: current.sourceRunId!, tenantId: this.tenantId },
      });
      if (
        !run ||
        run.observedCount === null ||
        run.materializedCount === null ||
        run.materializedCount >= run.observedCount
      ) {
        throw new ConflictException(
          'Source run materialized count cannot exceed observed count',
        );
      }
      const runUpdated = await db.captureSourceRun.updateMany({
        where: {
          id: current.sourceRunId!,
          tenantId: this.tenantId,
          materializedCount: { lt: run.observedCount },
        },
        data: {
          materializedCount: { increment: 1 },
          freshnessAt: now,
        },
      });
      if (runUpdated.count !== 1) {
        throw new ConflictException('Capture source run is unavailable');
      }
      const materializedRun = await db.captureSourceRun.findFirst({
        where: { id: current.sourceRunId!, tenantId: this.tenantId },
        select: { observedCount: true, materializedCount: true },
      });
      if (
        materializedRun &&
        materializedRun.observedCount !== null &&
        materializedRun.materializedCount === materializedRun.observedCount
      ) {
        await db.captureSourceRun.updateMany({
          where: {
            id: current.sourceRunId!,
            tenantId: this.tenantId,
            completedAt: null,
          },
          data: { completedAt: now },
        });
      }
      await db.captureEvent.create({
        data: this.eventData(current.id, 'received', actor, {
          sourceType: input.sourceType,
          sourceChannel: input.sourceChannel ?? null,
        }),
      });
      const materialized = await db.captureRecord.findFirst({
        where: { id: current.id, tenantId: this.tenantId },
      });
      if (!materialized) throw new NotFoundException('Capture not found');
      if (materialized.requestHash !== requestHash) {
        throw new ConflictException(
          'Capture key was already used with a different request',
        );
      }
      return materialized;
    };
    const row = client
      ? await materialize(client)
      : await this.prisma.$transaction((tx) => materialize(tx));
    const capture = this.toItem(row as unknown as CaptureRow);
    return {
      capture,
      reserved: observation.created,
      duplicate: !observation.created,
      requiresProcessing: capture.disposition === null,
    };
  }

  async classify(
    captureId: string,
    input: ClassifyCaptureInput,
    actor: CaptureActor,
    client?: CaptureDbClient,
  ): Promise<CaptureRecordItem> {
    if (!ACTIONABILITY.has(input.actionability))
      throw new BadRequestException('actionability is invalid');
    if (!CLASSIFICATION.has(input.status))
      throw new BadRequestException('classification status is invalid');
    if (
      input.confidence !== undefined &&
      input.confidence !== null &&
      (input.confidence < 0 || input.confidence > 1)
    )
      throw new BadRequestException('confidence must be between 0 and 1');

    const write = async (db: CaptureDbClient) => {
      const current = await db.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!current) throw new NotFoundException('Capture not found');
      await this.assertActorCaptureAccess(captureId, actor, db);
      if (current.disposition !== null || current.escapedDetectedAt) {
        throw new ConflictException('Disposed capture is terminal');
      }
      const row = await this.updateBeforeEscape(db, current, {
        actionability: input.actionability,
        classificationStatus: input.status,
        intentCode: input.intentCode?.trim() || null,
        classificationMethod: input.method?.trim() || null,
        classificationVersion: input.version?.trim() || null,
        confidence: input.confidence ?? null,
        ambiguityJson: input.ambiguity
          ? (input.ambiguity as Prisma.InputJsonValue)
          : Prisma.JsonNull,
        classifiedAt: new Date(),
        ...(input.actionability === 'non_actionable'
          ? {
              disposition: 'non_actionable',
              dispositionReason: 'Classifier marked input non-actionable',
              disposedAt: new Date(),
            }
          : {}),
        version: { increment: 1 },
      });
      await db.captureEvent.create({
        data: this.eventData(captureId, 'classified', actor, {
          actionability: input.actionability,
          status: input.status,
          intentCode: input.intentCode ?? null,
          hasAmbiguity: Boolean(input.ambiguity),
        }),
      });
      return this.toItem(row as unknown as CaptureRow);
    };
    return client ? write(client) : this.prisma.$transaction((tx) => write(tx));
  }

  async correctNonActionable(
    captureId: string,
    input: { reasonCode: string; reason: string },
    actor: CaptureActor,
    client?: CaptureDbClient,
    authorization?: { inboxThreadId: string },
  ): Promise<CaptureRecordItem> {
    const reasonCode = this.requireText(input.reasonCode, 'reasonCode');
    const reason = this.requireText(input.reason, 'reason');
    const write = async (db: CaptureDbClient) => {
      const current = await db.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!current) throw new NotFoundException('Capture not found');
      if (authorization) {
        const linkedToAuthorizedThread =
          current.primaryEntityType === 'inbox_thread' &&
          current.primaryEntityId === authorization.inboxThreadId;
        if (!linkedToAuthorizedThread) {
          throw new ForbiddenException(
            'Capture is not linked to the authorized Inbox thread',
          );
        }
      } else {
        await this.assertActorCaptureAccess(captureId, actor, db);
      }
      if (current.escapedDetectedAt || current.disposition === 'escaped') {
        throw new ConflictException('Escaped capture cannot be corrected');
      }
      if (
        current.actionability === 'non_actionable' &&
        current.disposition === 'non_actionable'
      ) {
        return this.toItem(current as unknown as CaptureRow);
      }
      const now = new Date();
      const updated = await db.captureRecord.updateMany({
        where: {
          id: captureId,
          tenantId: this.tenantId,
          version: current.version,
          escapedDetectedAt: null,
        },
        data: {
          actionability: 'non_actionable',
          classificationStatus: 'not_required',
          intentCode: reasonCode,
          classificationMethod: 'inbox-outcome',
          classificationVersion: 'v1',
          confidence: null,
          ambiguityJson: Prisma.JsonNull,
          classifiedAt: now,
          disposition: 'non_actionable',
          dispositionReason: reason,
          disposedAt: now,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException('Capture changed while being corrected');
      }
      await db.captureEvent.create({
        data: this.eventData(
          captureId,
          'classification_corrected',
          actor,
          {
            priorActionability: current.actionability,
            actionability: 'non_actionable',
            reasonCode,
            reason,
          },
          {
            priorDisposition: current.disposition,
            newDisposition: 'non_actionable',
          },
        ),
      });
      const row = await db.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!row) throw new NotFoundException('Capture not found');
      return this.toItem(row as unknown as CaptureRow);
    };
    return client ? write(client) : this.prisma.$transaction((tx) => write(tx));
  }

  async resumeDeferredEmailHistory(
    captureId: string,
    actor: CaptureActor,
    client?: CaptureDbClient,
  ): Promise<CaptureRecordItem> {
    const write = async (db: CaptureDbClient) => {
      const current = await db.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!current) throw new NotFoundException('Capture not found');
      await this.assertActorCaptureAccess(captureId, actor, db);
      if (
        current.classificationStatus !== 'deferred' ||
        current.disposition !== 'history_deferred'
      ) {
        return this.toItem(current as unknown as CaptureRow);
      }
      const resumed = await db.captureRecord.updateMany({
        where: {
          id: captureId,
          tenantId: this.tenantId,
          version: current.version,
          classificationStatus: 'deferred',
          disposition: 'history_deferred',
        },
        data: {
          actionability: 'unknown',
          classificationStatus: 'pending',
          intentCode: null,
          classificationMethod: null,
          classificationVersion: null,
          confidence: null,
          ambiguityJson: Prisma.JsonNull,
          classifiedAt: null,
          disposition: null,
          dispositionReason: null,
          disposedAt: null,
          controlledTaskId: null,
          controlledAt: null,
          version: { increment: 1 },
        },
      });
      if (resumed.count !== 1) {
        throw new ConflictException('Deferred capture changed during resume');
      }
      const row = await db.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!row) throw new NotFoundException('Capture not found');
      await db.captureEvent.create({
        data: this.eventData(
          captureId,
          'history_resumed',
          actor,
          { reason: 'explicit_history_opt_in' },
          {
            priorDisposition: 'history_deferred',
            newDisposition: null,
          },
        ),
      });
      return this.toItem(row as unknown as CaptureRow);
    };
    return client ? write(client) : this.prisma.$transaction((tx) => write(tx));
  }

  async linkOperational(
    captureId: string,
    input: LinkCaptureOperationalInput,
    actor: CaptureActor,
    client?: CaptureDbClient,
  ): Promise<CaptureRecordItem> {
    const entityType = this.requireText(input.entityType, 'entityType');
    const entityId = this.requireText(input.entityId, 'entityId');
    if (!['source', 'primary', 'related', 'created'].includes(input.role))
      throw new BadRequestException('role is invalid');
    const write = async (db: CaptureDbClient) => {
      const capture = await db.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!capture) throw new NotFoundException('Capture not found');
      await this.assertActorCaptureAccess(captureId, actor, db);
      await db.captureOperationalLink.upsert({
        where: {
          tenantId_captureId_entityType_entityId_role: {
            tenantId: this.tenantId,
            captureId,
            entityType,
            entityId,
            role: input.role,
          },
        },
        create: {
          id: randomUUID(),
          tenantId: this.tenantId,
          captureId,
          entityType,
          entityId,
          entityLabel: input.entityLabel?.trim() || null,
          role: input.role,
        },
        update: { entityLabel: input.entityLabel?.trim() || null },
      });
      const row =
        input.role === 'primary' || input.role === 'created'
          ? await db.captureRecord.update({
              where: { id: captureId },
              data: {
                primaryEntityType: entityType,
                primaryEntityId: entityId,
                primaryEntityLabel: input.entityLabel?.trim() || null,
                version: { increment: 1 },
              },
            })
          : capture;
      await db.captureEvent.create({
        data: this.eventData(captureId, 'operational_linked', actor, {
          entityType,
          entityId,
          role: input.role,
        }),
      });
      return this.toItem(row as unknown as CaptureRow);
    };
    return client ? write(client) : this.prisma.$transaction((tx) => write(tx));
  }

  async ensureControlled(
    captureId: string,
    input: EnsureControlledCaptureInput,
    actor: CaptureActor,
    client?: CaptureDbClient,
    context: CaptureServiceContext = {},
  ): Promise<CaptureRecordItem> {
    const linksExistingTask = Boolean(input.existingTaskId?.trim());
    const disposition =
      input.disposition === 'clarification_visible'
        ? 'clarification_visible'
        : linksExistingTask
          ? 'controlled_existing'
          : 'controlled_new';
    if (
      ![
        'controlled_new',
        'controlled_existing',
        'clarification_visible',
      ].includes(disposition)
    )
      throw new BadRequestException('control disposition is invalid');
    if (
      input.disposition &&
      input.disposition !== 'clarification_visible' &&
      input.disposition !== disposition
    ) {
      throw new BadRequestException(
        'control disposition must match existingTaskId presence',
      );
    }
    const write = async (tx: CaptureDbClient) => {
      const capture = await tx.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!capture) throw new NotFoundException('Capture not found');
      await this.assertActorCaptureAccess(captureId, actor, tx);
      if (capture.disposition !== null || capture.escapedDetectedAt) {
        if (
          capture.controlledTaskId &&
          capture.disposition === disposition &&
          (!input.existingTaskId ||
            input.existingTaskId.trim() === capture.controlledTaskId)
        ) {
          return this.toItem(capture as unknown as CaptureRow);
        }
        throw new ConflictException('Disposed capture is terminal');
      }
      let taskId = input.existingTaskId?.trim() || null;
      if (taskId) {
        await this.validateControlledTask(taskId, actor, tx, true);
      } else {
        const task = await this.tasksService.ensureCaptureTask(
          {
            captureId,
            durableSourceId: context.durableSourceId,
            sourceType: capture.sourceType as CaptureSourceType,
            sourceLabel: input.sourceLabel?.trim() || capture.externalRef,
            title: this.requireText(input.title, 'title'),
            detail: input.detail ?? null,
            nextAction: this.requireText(input.nextAction, 'nextAction'),
            responsibleRoleCode: input.responsibleRoleCode ?? null,
            assigneeId: input.assigneeId ?? null,
            processKey: input.processKey ?? null,
            dueAt: input.dueAt ?? null,
            exceptionReason: input.exceptionReason ?? null,
            waitingPartyType: input.waitingPartyType ?? null,
            waitingPartyId: input.waitingPartyId ?? null,
            waitingPartyName: input.waitingPartyName ?? null,
            waitingReason: input.waitingReason ?? null,
            actorType: actor.actorType,
            actorId: actor.actorId ?? null,
            actorName: actor.actorName,
            actorRoleCode: actor.actorRoleCode ?? null,
          },
          tx,
        );
        taskId = task.id;
        await this.validateControlledTask(taskId, actor, tx, true);
      }
      const now = new Date();
      const row = await this.updateBeforeEscape(tx, capture, {
        controlledTaskId: taskId,
        controlledAt: now,
        disposition,
        dispositionReason: input.exceptionReason?.trim() || null,
        disposedAt: now,
        actionability: 'actionable',
        version: { increment: 1 },
      });
      await tx.captureEvent.create({
        data: this.eventData(
          captureId,
          'controlled',
          actor,
          { taskId },
          {
            priorDisposition: capture.disposition,
            newDisposition: disposition,
          },
        ),
      });
      return this.toItem(row as unknown as CaptureRow);
    };
    return client ? write(client) : this.prisma.$transaction((tx) => write(tx));
  }

  async markVisibleFailure(
    captureId: string,
    input: VisibleCaptureFailureInput,
    actor: CaptureActor,
    context: CaptureServiceContext = {},
  ): Promise<CaptureRecordItem> {
    const reason = this.requireText(input.reason, 'reason');
    try {
      return await this.ensureControlled(
        captureId,
        {
          title: input.title?.trim() || 'Capture requires manual clarification',
          nextAction:
            input.nextAction?.trim() ||
            'Review the failed capture and assign responsibility',
          detail: reason,
          sourceLabel: input.sourceLabel,
          responsibleRoleCode: input.responsibleRoleCode,
          assigneeId: input.assigneeId,
          processKey: input.processKey ?? 'capture',
          exceptionReason: reason,
          disposition: 'clarification_visible',
        },
        actor,
        undefined,
        context,
      );
    } catch (taskError) {
      if (
        taskError instanceof ForbiddenException ||
        taskError instanceof ConflictException
      ) {
        throw taskError;
      }
      return this.prisma.$transaction(async (tx) => {
        const current = await tx.captureRecord.findFirst({
          where: { id: captureId, tenantId: this.tenantId },
        });
        if (!current) throw new NotFoundException('Capture not found');
        const row = await this.updateBeforeEscape(tx, current, {
          actionability: 'actionable',
          classificationStatus: 'failed',
          disposition: 'failed_visible',
          dispositionReason: reason,
          disposedAt: new Date(),
          version: { increment: 1 },
        });
        await tx.captureEvent.create({
          data: this.eventData(
            captureId,
            'failed_visible',
            actor,
            {
              reason,
              taskCreationErrorCode:
                taskError instanceof BadRequestException
                  ? 'task_validation_failed'
                  : 'task_creation_failed',
            },
            {
              priorDisposition: current.disposition,
              newDisposition: 'failed_visible',
            },
          ),
        });
        return this.toItem(row as unknown as CaptureRow);
      });
    }
  }

  async markReservedVisibleFailure(
    captureId: string,
    classification: ClassifyCaptureInput,
    failure: VisibleCaptureFailureInput,
    actor: CaptureActor,
    context: CaptureServiceContext = {},
  ): Promise<CaptureRecordItem> {
    const reason = this.requireText(failure.reason, 'reason');
    const controlInput: EnsureControlledCaptureInput = {
      title: failure.title?.trim() || 'Capture requires manual clarification',
      nextAction:
        failure.nextAction?.trim() ||
        'Review the failed capture and assign responsibility',
      detail: reason,
      responsibleRoleCode: failure.responsibleRoleCode,
      assigneeId: failure.assigneeId,
      processKey: failure.processKey ?? 'capture',
      exceptionReason: reason,
      disposition: 'clarification_visible',
    };

    let taskFailure: unknown;
    try {
      return await this.prisma.$transaction(async (tx) => {
        const current = await tx.captureRecord.findFirst({
          where: { id: captureId, tenantId: this.tenantId },
        });
        if (!current) throw new NotFoundException('Capture not found');
        await this.assertActorCaptureAccess(captureId, actor, tx);
        if (
          current.disposition === 'clarification_visible' ||
          current.disposition === 'failed_visible'
        ) {
          return this.toItem(current as unknown as CaptureRow);
        }

        await this.classify(captureId, classification, actor, tx);
        try {
          return await this.ensureControlled(
            captureId,
            controlInput,
            actor,
            tx,
            context,
          );
        } catch (error) {
          taskFailure = error;
          throw error;
        }
      });
    } catch (error) {
      if (taskFailure === undefined) throw error;
    }

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!existing) throw new NotFoundException('Capture not found');
      await this.assertActorCaptureAccess(captureId, actor, tx);
      if (
        existing.disposition === 'clarification_visible' ||
        existing.disposition === 'failed_visible'
      ) {
        return this.toItem(existing as unknown as CaptureRow);
      }

      await this.classify(captureId, classification, actor, tx);
      const classified = await tx.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!classified) throw new NotFoundException('Capture not found');
      const row = await this.updateBeforeEscape(tx, classified, {
        actionability: 'actionable',
        classificationStatus: 'failed',
        disposition: 'failed_visible',
        dispositionReason: reason,
        disposedAt: new Date(),
        version: { increment: 1 },
      });
      await tx.captureEvent.create({
        data: this.eventData(
          captureId,
          'failed_visible',
          actor,
          {
            reason,
            taskCreationErrorCode:
              taskFailure instanceof BadRequestException
                ? 'task_validation_failed'
                : 'task_creation_failed',
          },
          {
            priorDisposition: classified.disposition,
            newDisposition: 'failed_visible',
          },
        ),
      });
      return this.toItem(row as unknown as CaptureRow);
    });
  }

  async recordIntervention(
    captureId: string,
    input: RecordCaptureInterventionInput,
    actor: CaptureActor,
  ): Promise<CaptureRecordItem> {
    if (!INTERVENTION_CAUSES.has(input.cause))
      throw new BadRequestException('intervention cause is invalid');
    return this.prisma.$transaction(async (tx) => {
      const row = await tx.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!row) throw new NotFoundException('Capture not found');
      await tx.captureEvent.create({
        data: this.eventData(
          captureId,
          'intervention_recorded',
          actor,
          input.detail ?? {},
          { interventionCause: input.cause },
        ),
      });
      return this.toItem(row as unknown as CaptureRow);
    });
  }

  async markEscaped(
    captureId: string,
    input: MarkCaptureEscapedInput,
    actor: CaptureActor,
  ): Promise<CaptureRecordItem> {
    const reason = this.requireText(input.reason, 'reason');
    const detectedAt =
      this.parseDate(input.detectedAt, 'detectedAt') ?? new Date();
    return this.prisma.$transaction(async (tx) => {
      const current = await tx.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!current) throw new NotFoundException('Capture not found');
      if (current.disposition === 'escaped' || current.escapedDetectedAt) {
        return this.toItem(current as unknown as CaptureRow);
      }
      const updated = await tx.captureRecord.updateMany({
        where: {
          id: captureId,
          tenantId: this.tenantId,
          version: current.version,
          disposition: null,
          escapedDetectedAt: null,
        },
        data: {
          actionability: 'actionable',
          disposition: 'escaped',
          dispositionReason: reason,
          disposedAt: detectedAt,
          escapedDetectedAt: detectedAt,
          escapedReason: reason,
          version: { increment: 1 },
        },
      });
      if (updated.count !== 1) {
        const raced = await tx.captureRecord.findFirst({
          where: { id: captureId, tenantId: this.tenantId },
        });
        if (raced?.disposition === 'escaped' || raced?.escapedDetectedAt) {
          return this.toItem(raced as unknown as CaptureRow);
        }
        throw new ConflictException('Capture state changed before escape');
      }
      const row = await tx.captureRecord.findFirst({
        where: { id: captureId, tenantId: this.tenantId },
      });
      if (!row) throw new NotFoundException('Capture not found');
      await tx.captureEvent.create({
        data: this.eventData(
          captureId,
          'escaped_detected',
          actor,
          { reason },
          {
            priorDisposition: current.disposition,
            newDisposition: 'escaped',
          },
        ),
      });
      return this.toItem(row as unknown as CaptureRow);
    });
  }

  private dateRange(query: CaptureMetricsQuery | CaptureListQuery) {
    const from = this.parseDate(query.from, 'from');
    const to = this.parseDate(query.to, 'to');
    if (!from || !to) throw new BadRequestException('from and to are required');
    if (to < from) throw new BadRequestException('to must be after from');
    return { from, to };
  }

  async list(
    query: CaptureListQuery,
    actor: AuthUser,
  ): Promise<CaptureListResponse> {
    const where: Prisma.CaptureRecordWhereInput = {
      tenantId: this.tenantId,
      ...this.workerVisibility(actor),
    };
    if (query.sourceType) where.sourceType = query.sourceType;
    if (query.disposition) {
      if (!DISPOSITIONS.has(query.disposition))
        throw new BadRequestException('disposition is invalid');
      where.disposition = query.disposition;
    }
    if (query.actionability) where.actionability = query.actionability;
    if (query.from || query.to) {
      where.observedAt = {
        ...(query.from ? { gte: this.parseDate(query.from, 'from')! } : {}),
        ...(query.to ? { lte: this.parseDate(query.to, 'to')! } : {}),
      };
    }
    const [rows, total] = await this.prisma.$transaction([
      this.prisma.captureRecord.findMany({
        where,
        orderBy: [{ observedAt: 'desc' }, { id: 'desc' }],
        take: query.limit,
        skip: query.offset,
      }),
      this.prisma.captureRecord.count({ where }),
    ]);
    return {
      items: rows.map((row) => this.toItem(row as unknown as CaptureRow)),
      total,
      limit: query.limit,
      offset: query.offset,
    };
  }

  async getDetail(id: string, actor: AuthUser): Promise<CaptureRecordDetail> {
    const row = await this.prisma.captureRecord.findFirst({
      where: {
        id,
        tenantId: this.tenantId,
        ...this.workerVisibility(actor),
      },
      include: {
        events: { orderBy: { occurredAt: 'asc' } },
        operationalLinks: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!row) throw new NotFoundException('Capture not found');
    return this.toDetail(row as unknown as CaptureRow);
  }

  private percentile(values: number[], percentile: number): number | null {
    if (values.length === 0) return null;
    const sorted = [...values].sort((a, b) => a - b);
    return sorted[Math.ceil((percentile / 100) * sorted.length) - 1] ?? null;
  }

  private unavailableMetric(
    code: string,
    unit: CaptureMetricItem['unit'],
    reason: string,
  ): CaptureMetricItem {
    return {
      code,
      availability: 'unavailable',
      value: null,
      unit,
      numerator: null,
      denominator: null,
      sampleSize: null,
      unavailableReason: reason,
      numeratorCaptureIds: [],
      denominatorCaptureIds: [],
      contributions: [],
    };
  }

  async getLiveMetrics(
    query: CaptureMetricsQuery,
  ): Promise<CaptureMetricsResponse> {
    const { from, to } = this.dateRange(query);
    const where: Prisma.CaptureRecordWhereInput = {
      tenantId: this.tenantId,
      observedAt: { gte: from, lte: to },
      ...(query.sourceType ? { sourceType: query.sourceType } : {}),
    };
    const [captures, runs] = await this.prisma.$transaction([
      this.prisma.captureRecord.findMany({
        where,
        include: { events: { where: { interventionCause: { not: null } } } },
      }),
      this.prisma.captureSourceRun.findMany({
        where: {
          tenantId: this.tenantId,
          windowFrom: { gte: from },
          windowTo: { lte: to },
          ...(query.sourceType ? { sourceType: query.sourceType } : {}),
        },
        include: { captures: { select: { id: true, materializedAt: true } } },
      }),
    ]);
    const actionable = captures.filter(
      (row) => row.actionability === 'actionable',
    );
    const actionableIds = actionable.map((row) => row.id);
    const controlled = actionable.filter((row) =>
      Boolean(row.controlledTaskId),
    );
    const escaped = actionable.filter((row) => row.disposition === 'escaped');
    const intervention = actionable.filter((row) => row.events.length > 0);
    const controlledDurations = controlled.flatMap((row) => {
      const start = row.clockStartedAt ?? row.observedAt;
      return row.controlledAt
        ? [
            {
              captureId: row.id,
              value: Math.max(0, row.controlledAt.getTime() - start.getTime()),
            },
          ]
        : [];
    });
    const uncontrolled = actionable
      .filter((row) => !row.controlledTaskId && row.disposition !== 'escaped')
      .map((row) => ({
        captureId: row.id,
        value: Math.max(
          0,
          to.getTime() - (row.clockStartedAt ?? row.observedAt).getTime(),
        ),
      }));

    const traceableRuns = runs.filter(
      (run) =>
        run.status === 'available' &&
        run.observedCount !== null &&
        run.materializedCount !== null &&
        run.materializedCount <= run.observedCount &&
        run.captures.length === run.observedCount &&
        run.captures.filter((capture) => capture.materializedAt !== null)
          .length === run.materializedCount,
    );
    const observed = traceableRuns.reduce(
      (sum, run) => sum + (run.observedCount ?? 0),
      0,
    );
    const materialized = traceableRuns.reduce(
      (sum, run) => sum + (run.materializedCount ?? 0),
      0,
    );
    const completenessNumeratorIds = traceableRuns.flatMap((run) =>
      run.captures
        .filter((capture) => capture.materializedAt !== null)
        .map((capture) => capture.id),
    );
    const completenessDenominatorIds = traceableRuns.flatMap((run) =>
      run.captures.map((capture) => capture.id),
    );
    const controlMetric =
      actionable.length === 0
        ? this.unavailableMetric(
            'control_coverage_rate',
            'ratio',
            'no_actionable_records',
          )
        : {
            code: 'control_coverage_rate',
            availability: 'available' as const,
            value: controlled.length / actionable.length,
            unit: 'ratio' as const,
            numerator: controlled.length,
            denominator: actionable.length,
            sampleSize: actionable.length,
            unavailableReason: null,
            numeratorCaptureIds: controlled.map((row) => row.id),
            denominatorCaptureIds: actionableIds,
            contributions: [],
          };
    const metrics: CaptureMetricItem[] = [
      observed === 0
        ? this.unavailableMetric(
            'capture_completeness_rate',
            'ratio',
            'no_traceable_source_coverage',
          )
        : {
            code: 'capture_completeness_rate',
            availability:
              traceableRuns.length === runs.length ? 'available' : 'partial',
            value: materialized / observed,
            unit: 'ratio',
            numerator: materialized,
            denominator: observed,
            sampleSize: observed,
            unavailableReason:
              traceableRuns.length === runs.length
                ? null
                : 'some_source_runs_untraceable',
            numeratorCaptureIds: completenessNumeratorIds,
            denominatorCaptureIds: completenessDenominatorIds,
            contributions: [],
          },
      controlMetric,
      actionable.length === 0
        ? this.unavailableMetric(
            'escaped_work_rate',
            'ratio',
            'no_actionable_records',
          )
        : {
            code: 'escaped_work_rate',
            availability: 'available',
            value: escaped.length / actionable.length,
            unit: 'ratio',
            numerator: escaped.length,
            denominator: actionable.length,
            sampleSize: actionable.length,
            unavailableReason: null,
            numeratorCaptureIds: escaped.map((row) => row.id),
            denominatorCaptureIds: actionableIds,
            contributions: [],
          },
      controlledDurations.length === 0
        ? this.unavailableMetric(
            'time_to_control_p50_ms',
            'milliseconds',
            'no_controlled_samples',
          )
        : {
            code: 'time_to_control_p50_ms',
            availability: 'available',
            value: this.percentile(
              controlledDurations.map((entry) => entry.value),
              50,
            ),
            unit: 'milliseconds',
            numerator: null,
            denominator: null,
            sampleSize: controlledDurations.length,
            unavailableReason: null,
            numeratorCaptureIds: controlledDurations.map(
              (entry) => entry.captureId,
            ),
            denominatorCaptureIds: controlledDurations.map(
              (entry) => entry.captureId,
            ),
            contributions: controlledDurations,
          },
      actionable.length === 0
        ? this.unavailableMetric(
            'manager_intervention_rate',
            'ratio',
            'no_actionable_records',
          )
        : {
            code: 'manager_intervention_rate',
            availability: 'available',
            value: intervention.length / actionable.length,
            unit: 'ratio',
            numerator: intervention.length,
            denominator: actionable.length,
            sampleSize: actionable.length,
            unavailableReason: null,
            numeratorCaptureIds: intervention.map((row) => row.id),
            denominatorCaptureIds: actionableIds,
            contributions: [],
          },
      uncontrolled.length === 0
        ? this.unavailableMetric(
            'uncontrolled_delay_p90_ms',
            'milliseconds',
            actionable.length === 0
              ? 'no_actionable_records'
              : 'no_uncontrolled_samples',
          )
        : {
            code: 'uncontrolled_delay_p90_ms',
            availability: 'available',
            value: this.percentile(
              uncontrolled.map((entry) => entry.value),
              90,
            )!,
            unit: 'milliseconds',
            numerator: uncontrolled.length,
            denominator: actionable.length,
            sampleSize: uncontrolled.length,
            unavailableReason: null,
            numeratorCaptureIds: uncontrolled.map((entry) => entry.captureId),
            denominatorCaptureIds: actionableIds,
            contributions: uncontrolled,
          },
    ];
    const availability: CaptureAvailability = metrics.every(
      (metric) => metric.availability === 'unavailable',
    )
      ? 'unavailable'
      : metrics.some((metric) => metric.availability !== 'available')
        ? 'partial'
        : 'available';
    const freshness = runs
      .flatMap((run) => (run.freshnessAt ? [run.freshnessAt] : []))
      .sort((a, b) => b.getTime() - a.getTime())[0];
    return {
      window: { from: from.toISOString(), to: to.toISOString() },
      availability,
      unavailableReason:
        availability === 'unavailable' ? 'no_eligible_measurement_data' : null,
      sourceFreshnessAt: freshness?.toISOString() ?? null,
      metrics,
    };
  }

  async freezeBaseline(
    input: FreezeCaptureBaselineInput,
    actor: AuthUser,
  ): Promise<CaptureBaselineDetail> {
    const label = this.requireText(input.label, 'label');
    const metrics = await this.getLiveMetrics(input);
    const baselineId = randomUUID();
    await this.prisma.$transaction(async (tx) => {
      await tx.captureBaseline.create({
        data: {
          id: baselineId,
          tenantId: this.tenantId,
          label,
          windowFrom: new Date(metrics.window.from),
          windowTo: new Date(metrics.window.to),
          scopeJson: input.sourceType
            ? ({ sourceType: input.sourceType } as Prisma.InputJsonValue)
            : Prisma.JsonNull,
          definitionVersion: DEFINITION_VERSION,
          availability: metrics.availability,
          unavailableReason: metrics.unavailableReason,
          frozenAt: new Date(),
          createdByUserId: actor.id,
          createdByName: actor.displayName,
        },
      });
      for (const metric of metrics.metrics) {
        const metricId = randomUUID();
        await tx.captureBaselineMetric.create({
          data: {
            id: metricId,
            tenantId: this.tenantId,
            baselineId,
            metricCode: metric.code,
            availability: metric.availability,
            value: metric.value,
            unit: metric.unit,
            numerator: metric.numerator,
            denominator: metric.denominator,
            sampleSize: metric.sampleSize,
            sourceFreshnessAt: metrics.sourceFreshnessAt
              ? new Date(metrics.sourceFreshnessAt)
              : null,
            unavailableReason: metric.unavailableReason,
            definitionVersion: DEFINITION_VERSION,
          },
        });
        const contributionMap = new Map(
          metric.contributions.map((entry) => [entry.captureId, entry.value]),
        );
        const evidenceIds = new Set([
          ...metric.numeratorCaptureIds,
          ...metric.denominatorCaptureIds,
          ...contributionMap.keys(),
        ]);
        if (evidenceIds.size > 0) {
          await tx.captureMetricEvidence.createMany({
            data: [...evidenceIds].map((captureId) => ({
              id: randomUUID(),
              tenantId: this.tenantId,
              metricId,
              captureId,
              evidenceKey: 'capture',
              inNumerator: metric.numeratorCaptureIds.includes(captureId),
              inDenominator: metric.denominatorCaptureIds.includes(captureId),
              contribution: contributionMap.get(captureId) ?? null,
            })),
          });
        }
      }
    });
    return this.getBaseline(baselineId);
  }

  async getBaseline(id: string): Promise<CaptureBaselineDetail> {
    const baseline = await this.prisma.captureBaseline.findFirst({
      where: { id, tenantId: this.tenantId },
      include: {
        metrics: {
          orderBy: { metricCode: 'asc' },
          include: { evidence: true },
        },
      },
    });
    if (!baseline) throw new NotFoundException('Capture baseline not found');
    return {
      id: baseline.id,
      label: baseline.label,
      windowFrom: baseline.windowFrom.toISOString(),
      windowTo: baseline.windowTo.toISOString(),
      definitionVersion: baseline.definitionVersion,
      availability: baseline.availability as CaptureAvailability,
      unavailableReason: baseline.unavailableReason,
      frozenAt: baseline.frozenAt?.toISOString() ?? null,
      createdAt: baseline.createdAt.toISOString(),
      createdByUserId: baseline.createdByUserId,
      createdByName: baseline.createdByName,
      metrics: baseline.metrics.map((metric) => ({
        code: metric.metricCode,
        availability: metric.availability as CaptureAvailability,
        value: metric.value === null ? null : Number(metric.value),
        unit: metric.unit as CaptureMetricItem['unit'],
        numerator: metric.numerator,
        denominator: metric.denominator,
        sampleSize: metric.sampleSize,
        unavailableReason: metric.unavailableReason,
        numeratorCaptureIds: metric.evidence
          .filter((entry) => entry.inNumerator)
          .map((entry) => entry.captureId),
        denominatorCaptureIds: metric.evidence
          .filter((entry) => entry.inDenominator)
          .map((entry) => entry.captureId),
        contributions: metric.evidence.flatMap((entry) =>
          entry.contribution === null
            ? []
            : [
                {
                  captureId: entry.captureId,
                  value: Number(entry.contribution),
                },
              ],
        ),
      })),
    };
  }
}
