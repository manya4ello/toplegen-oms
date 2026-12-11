import { resolveParticipants, type ParticipantsInput, type TransactionParticipants } from '../common/transaction-participants';
import { createHash, randomUUID } from 'node:crypto';
import { canonicalReviewJson } from '../inbox/extraction/inbox-extraction-review-snapshot';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  forwardRef,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';
import {
  normalizeRfqLineQuantity,
  DEFAULT_UOM_CODE,
} from './rfq-line-defaults';
import { InboxService } from '../inbox/inbox.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { HandoffsService } from '../handoffs/handoffs.service';
import { TenantContextService } from '../common/tenant-context.service';
import { stableStringify } from '../common/idempotency.service';
import { isPrivateReplayRedacted, noIdempotencyEffect } from '../common/idempotency-retention';
import { CaptureService } from '../capture/capture.service';
import type { CaptureActor, CaptureSourceType } from '../capture/capture.types';
import {
  correctionRfqId,
  parseParticipantCorrection,
  rfqParticipantCorrectionImpact,
  scopedRfqQuotations,
  type RfqParticipantCorrectionImpact,
} from './rfq-participant-correction';
import type {
  AppendRfqLinesRequest,
  CreateRfqRequest,
  LinkedQuotationSummary,
  ManualRfqSourceChannel,
  ReviewedRfqIntakeCommand,
  ReviewedRfqIntakeDraft,
  RfqIntakeIssue,
  RfqIntakePreview,
  RfqLine,
  RfqListItem,
  RfqWorkspace,
  UpdateRfqRequest,
  UpdateRfqStatusRequest,
} from './rfqs.types';
import { VALID_RFQ_STATUSES } from './rfqs.types';
import { cloneDefaultRfqs, DEFAULT_RFQS, type RfqRecord } from './rfqs.seed';
import {
  normalizeRfqIncotermPair,
  RfqIncotermValidationError,
} from './rfq-incoterms';

export interface RfqCaptureContext {
  sourceType: CaptureSourceType;
  sourceChannel: string;
  deduplicationKey: string;
  requestFingerprint: string;
  externalRef?: string;
  sourceNotes?: string;
  actor: CaptureActor;
}

import { MANUAL_RFQ_SOURCE_CHANNELS } from './rfqs.types';
import { MAX_SAVED_RFQ_LINES, normalizeRfqAppendCommand, rfqAppendId } from './rfq-append-lines';

export interface ReviewedRfqSourceContext {
  sourceType: CaptureSourceType;
  sourceChannel: string;
  label?: string;
}

/**
 * Resolves the source descriptor for a hand-entered request.
 *
 * Manual intake was hardcoded to `phone`, so a request that arrived by email
 * was filed as a phone lead and reporting inherited the wrong provenance
 * (BUG-208). An unknown or absent channel still falls back to `phone`, which is
 * what every existing client sends and what the endpoint has always meant.
 */
export function manualIntakeSource(
  channel: unknown,
): ReviewedRfqSourceContext & { label: string } {
  const resolved = MANUAL_RFQ_SOURCE_CHANNELS.includes(
    channel as ManualRfqSourceChannel,
  )
    ? (channel as ManualRfqSourceChannel)
    : 'phone';
  const label =
    resolved === 'email'
      ? 'Email intake'
      : resolved === 'offline'
        ? 'Offline intake'
        : 'Phone intake';
  return {
    sourceType: resolved,
    sourceChannel: `${resolved}:manual-intake`,
    label,
  };
}

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const COMPANY_RESTRICTED_ROLES = new Set(['sales_manager', 'technologist']);
const COMPANY_FULL_ACCESS_ROLES = new Set([
  'system_admin',
  'director',
  'commercial_director',
]);

const RFQ_PATCH_FIELDS = {
  dealerCompanyName: 'nullableText',
  endCustomerCompanyName: 'nullableText',
  responsibleUser: 'text',
  assignedPurchaser: 'text',
  targetResponseAt: 'dateOrEmpty',
  incotermCode: 'nullableText',
  incotermPlace: 'nullableText',
  notes: 'text',
  nextAction: 'text',
} as const satisfies Record<keyof UpdateRfqRequest, 'text' | 'nullableText' | 'dateOrEmpty'>;

@Injectable()
export class RfqsService implements OnModuleInit {
  private readonly logger = new Logger(RfqsService.name);
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId so a
  // tenant's RFQ lookups only ever see its own records — fixing the cross-tenant
  // read leak that the single shared array + cachedTenantId allowed. Stores the
  // load PROMISE so concurrent cold loads for the same tenant share one load and
  // a rejected load is never left cached. Mirrors ClaimsService.
  private rfqsByTenant = new Map<string, Promise<RfqRecord[]>>();
  private readonly appendLineQueues = new Map<string, Promise<void>>();
  private readonly updateRfqQueues = new Map<string, Promise<void>>();
  private readonly createFromThreadInFlight = new Map<
    string,
    Promise<RfqWorkspace>
  >();

  constructor(
    @Inject(forwardRef(() => InboxService))
    private readonly inboxService: InboxService,
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    @Inject(forwardRef(() => AlertsService))
    private readonly alertsService: AlertsService,
    private readonly tenantContext: TenantContextService,
    private readonly handoffsService: HandoffsService,
    @Optional() private readonly captureService?: CaptureService,
    @Optional() private readonly emailConnectorAccess?: EmailConnectorAccessService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    await this.seedIfNeeded();
    // Buckets load lazily per tenant via getRfqs(); the startup no-response sweep
    // runs for the startup-context tenant, as before.
    await this.raiseRfqNoResponseAlerts();
  }

  /**
   * The current tenant's RFQ bucket, loaded from the DB on first access. Every
   * read AND write goes through this, so all access is scoped to the requesting
   * tenant and never sees/mutates another tenant's RFQ (BUG-135 Phase B).
   */
  private getRfqs(): Promise<RfqRecord[]> {
    const tid = this.tenantContext.getTenantId();
    return this.rfqsByTenant.get(tid) ?? this.loadBucket(tid);
  }

  /**
   * Loads a tenant's bucket and caches the load PROMISE — set synchronously
   * before any await so concurrent cold callers share one load, and dropped on
   * failure so a rejected load is never left cached (the next call retries).
   */
  private loadBucket(tid: string): Promise<RfqRecord[]> {
    const bucket = (
      this.prismaService.connectionEnabled
        ? this.loadFromPrisma()
        : Promise.resolve(cloneDefaultRfqs())
    ).catch((err) => {
      this.rfqsByTenant.delete(tid);
      throw err;
    });
    this.rfqsByTenant.set(tid, bucket);
    return bucket;
  }

  private async raiseRfqNoResponseAlerts(): Promise<void> {
    const fourHoursAgo = new Date(Date.now() - 4 * 60 * 60 * 1000);
    const pendingStatuses = ['new', 'under_review'];

    const rfqs = await this.getRfqs();
    for (const { rfq } of rfqs) {
      if (!pendingStatuses.includes(rfq.status)) {
        continue;
      }

      const receivedAt = new Date(rfq.receivedAt);
      if (receivedAt > fourHoursAgo) {
        continue;
      }

      await this.alertsService.createAlert({
        severity: 'attention',
        category: 'rfq_no_response',
        title: `RFQ без ответа: ${rfq.rfqNo}`,
        detail: `Запрос от ${rfq.requesterCompanyName} ожидает ответа более 4 часов.`,
        dueAt: rfq.targetResponseAt ?? undefined,
        entityType: 'rfq',
        entityId: rfq.id,
        entityLabel: rfq.rfqNo,
      });
    }
  }

  async listRfqs(
    query?: string,
    status?: string,
    companyId?: string,
  ): Promise<RfqListItem[]> {
    const rfqs = await this.getRfqs();
    const normalizedQuery = query?.trim().toLowerCase();

    return rfqs
      .filter(({ rfq, lines }) => {
        if (status && rfq.status !== status) {
          return false;
        }

        if (companyId && rfq.requesterCompanyId !== companyId) {
          return false;
        }

        if (!normalizedQuery) {
          return true;
        }

        return [
          rfq.rfqNo,
          rfq.requesterCompanyName,
          rfq.requesterContactName ?? '',
          ...lines.map((line) => line.requestedText),
          ...lines.map((line) => line.productName ?? ''),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      })
      .map(({ rfq }) => rfq);
  }

  async getRfqWorkspace(rfqId: string, actor?: AuthUser): Promise<RfqWorkspace> {
    if (!this.prismaService.connectionEnabled || !actor ||
      actor.tenantId !== this.tenantContext.getTenantId() ||
      !actor.permissions.includes('rfq.read') || !actor.permissions.includes('companies.read')) {
      return this.getRfqRecord(rfqId);
    }
    const tenantId = this.tenantContext.getTenantId();
    const saved = await this.prismaService.salesRfq.findFirst({
      where: { id: rfqId, tenantId },
      include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] }, sourceThread: true },
    });
    if (!saved) throw new NotFoundException('RFQ not found');
    const capture = await this.prismaService.captureRecord.findFirst({
      where: { tenantId, primaryEntityType: 'rfq', primaryEntityId: rfqId },
      select: { id: true, sourceType: true },
    });
    const workspace = this.workspaceFromSavedRfq(saved, capture ?? undefined);
    const visibleCompany = saved.requesterCompanyId && await this.prismaService.crmCompany.findFirst({
      where: { id: saved.requesterCompanyId, tenantId, ...companyVisibilityWhere(actor) },
      select: { id: true },
    });
    if (visibleCompany) workspace.rfq.reviewedAppendTarget = {
      id: saved.id, updatedAt: saved.updatedAt.toISOString(),
      linesHash: createHash('sha256').update(canonicalReviewJson(JSON.parse(JSON.stringify(saved.lines)))).digest('hex'),
      lineIds: saved.lines.map(line => line.id),
    };
    return workspace;
  }

  private async createFromThread(
    threadId: string,
    actor: AuthUser,
  ): Promise<RfqWorkspace> {
    const tenantKey = `${this.tenantContext.getTenantId()}:${threadId}`;
    const inFlight = this.createFromThreadInFlight.get(tenantKey);
    if (inFlight) return inFlight;

    const operation = this.createFromThreadOnce(threadId, actor).finally(() => {
      this.createFromThreadInFlight.delete(tenantKey);
    });
    this.createFromThreadInFlight.set(tenantKey, operation);
    return operation;
  }

  private async createFromThreadOnce(
    threadId: string,
    actor: AuthUser,
    retryCount = 0,
  ): Promise<RfqWorkspace> {
    await this.inboxService.requireThreadCapabilities(threadId, actor, [
      'read',
      'manage',
    ]);
    const thread = await this.inboxService.getThreadRecordInternal(threadId);
    const rfqs = await this.getRfqs();

    if (thread.linkedRfqId) {
      return this.getRfqWorkspace(thread.linkedRfqId);
    }

    const existing = rfqs.find(
      (entry) => entry.rfq.sourceThreadId === threadId,
    );
    if (existing) {
      await this.inboxService.convertToRfq(threadId, existing.rfq.id);
      return existing;
    }

    const rfqId = randomUUID();
    // RFQ number: sequential within current in-memory list (non-UUID business number)
    const rfqNo = this.nextRfqNo(rfqs);
    const lines = this.buildLinesFromThread(
      thread.messages[0]?.bodyText ?? thread.thread.subject,
    );

    const rfqRecord: RfqRecord = {
      rfq: {
        id: rfqId,
        rfqNo,
        status: 'new',
        requesterCompanyId: thread.requesterCompanyId ?? null,
        requesterContactId: thread.requesterContactId ?? null,
        requesterCompanyName: thread.thread.companyName ?? 'Unlinked company',
        requesterContactName: thread.thread.contactName,
        responsibleUser: thread.thread.assignedUser ?? 'Sales Manager',
        assignedPurchaser: null,
        receivedAt: thread.thread.receivedAt,
        targetResponseAt: null,
        incotermCode: null,
        incotermPlace: null,
        linesCount: lines.length,
        dealerCompanyName: null,
        endCustomerCompanyName: null,
        sourceThreadId: thread.thread.id,
        notes: 'Created from inbox conversion flow.',
        nextAction: 'Review line mapping and move RFQ to under_review.',
      },
      lines,
      sourceThread: {
        id: thread.thread.id,
        subject: thread.thread.subject,
        sourceType: thread.thread.sourceType,
      },
      sourceCapture: null,
      linkedQuotations: [],
      timeline: [
        {
          at: new Date().toISOString(),
          label: 'RFQ created from inbox thread',
          actor: thread.thread.assignedUser ?? 'Sales Manager',
        },
      ],
    };

    // Persist FIRST (await + throws) so a failed insert surfaces to the user
    // instead of leaving a phantom RFQ that vanishes on restart (BUG-137).
    try {
      await this.insertNewRfq(rfqRecord);
    } catch (error) {
      if (
        !error ||
        typeof error !== 'object' ||
        !('code' in error) ||
        (error as { code?: string }).code !== 'P2002'
      ) {
        throw error;
      }
      this.rfqsByTenant.delete(this.tenantContext.getTenantId());
      const refreshed = await this.getRfqs();
      const converged = refreshed.find(
        (entry) => entry.rfq.sourceThreadId === threadId,
      );
      if (converged) {
        await this.inboxService.convertToRfq(threadId, converged.rfq.id);
        return converged;
      }
      if (retryCount >= 2) throw error;
      return this.createFromThreadOnce(threadId, actor, retryCount + 1);
    }

    rfqs.unshift(rfqRecord);
    await this.inboxService.convertToRfq(threadId, rfqId);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'rfq.created_from_thread',
      entityType: 'rfq',
      entityId: rfqRecord.rfq.id,
      entityLabel: rfqRecord.rfq.rfqNo,
      detail: { threadId, sourceSubject: thread.thread.subject },
    });

    return rfqRecord;
  }

  async createManual(
    body: CreateRfqRequest,
    actor: AuthUser,
    captureContext?: RfqCaptureContext,
  ): Promise<RfqWorkspace> {
    try {
      body = {
        ...body,
        ...normalizeRfqIncotermPair(body.incotermCode, body.incotermPlace),
      };
    } catch (error) {
      if (error instanceof RfqIncotermValidationError) {
        throw new BadRequestException({
          code: error.code,
          field: error.field,
          message: error.message,
        });
      }
      throw error;
    }

    const lines: RfqLine[] = (body.lines ?? []).map((line, index) => {
      const quantity = normalizeRfqLineQuantity(line.quantity);
      if (!quantity.ok) throw noIdempotencyEffect(new BadRequestException({
        code: 'RFQ_QUANTITY_INVALID',
        field: `lines[${index}].quantity`,
        message: quantity.reason,
      }));
      return {
        id: randomUUID(), requestedText: line.requestedText || '',
        productId: line.productId ?? null, productName: line.productName ?? null,
        quantity: quantity.value, uom: line.uom ?? DEFAULT_UOM_CODE,
        targetPrice: line.targetPrice ?? null, requestedDueDate: line.requestedDueDate ?? null,
      };
    });

    const capture =
      captureContext &&
      this.captureService &&
      this.prismaService.connectionEnabled
        ? await this.captureService.receive(
            {
              sourceType: captureContext.sourceType,
              sourceChannel: captureContext.sourceChannel,
              deduplicationKey: captureContext.deduplicationKey,
              requestFingerprint: captureContext.requestFingerprint,
              externalRef: captureContext.externalRef,
            },
            captureContext.actor,
          )
        : null;
    if (
      capture?.duplicate &&
      capture.capture.primaryEntityType === 'rfq' &&
      capture.capture.primaryEntityId
    ) {
      const existing = await this.getLinkedCaptureRfq(
        capture.capture.primaryEntityId,
      );
      if (captureContext && this.captureService) {
        const durableAudit = await this.prismaService.$transaction((tx) =>
          this.ensureCapturedRfqInvariants(
            capture.capture,
            existing,
            captureContext,
            body,
            actor,
            tx,
          ),
        );
        this.auditService.rememberEvent(durableAudit);
      }
      return existing;
    }
    if (capture?.duplicate && !capture.requiresProcessing) {
      throw new ConflictException(
        'RFQ capture was already completed without a linked RFQ',
      );
    }

    const rfqs = await this.getRfqs();
    const rfqId = randomUUID();
    const rfqNo = this.nextRfqNo(rfqs);

    if (lines.length === 0) {
      lines.push({
        id: randomUUID(),
        requestedText: body.notes ?? 'Manual RFQ',
        productId: null,
        productName: null,
        quantity: null,
        uom: DEFAULT_UOM_CODE,
        targetPrice: null,
        requestedDueDate: null,
      });
    }
    return this.finishCreateManual(
      body,
      actor,
      captureContext,
      capture,
      rfqs,
      rfqId,
      rfqNo,
      lines,
    );
  }

  async previewPhoneIntake(
    command: ReviewedRfqIntakeCommand,
    actor: AuthUser,
  ): Promise<RfqIntakePreview> {
    return this.preflightReviewedIntake(
      command,
      {
        type: 'phone',
        label: 'Phone intake',
      },
      actor,
    );
  }

  async previewThreadIntake(
    threadId: string,
    actor: AuthUser,
  ): Promise<RfqIntakePreview> {
    await this.inboxService.requireThreadCapabilities(threadId, actor, [
      'read',
      'manage',
    ]);
    const record = await this.inboxService.getThreadRecordInternal(threadId);
    this.assertThreadIntakeAccess(record.ownerUserId, actor);
    const body = record.messages[0]?.bodyText?.trim() || record.thread.subject;
    const sourceNotes = record.messages
      .map(
        (message) =>
          `[${message.receivedAt}] ${message.senderText || message.direction}: ${message.bodyText}`,
      )
      .join('\n\n');
    const owner = record.ownerUserId
      ? await this.prismaService.authUser.findFirst({
          where: {
            id: record.ownerUserId,
            tenantId: this.tenantContext.getTenantId(),
            isActive: true,
          },
          select: { id: true, displayName: true, rolesJson: true },
        })
      : null;
    const roles = this.readRoles(owner?.rolesJson);
    const quantityAndUom = this.extractQuantityAndUom(body);
    const command: ReviewedRfqIntakeCommand = {
      requesterCompanyId: record.requesterCompanyId ?? '',
      ...(record.requesterContactId
        ? { requesterContactId: record.requesterContactId }
        : {}),
      responsibleUserId: owner?.id ?? '',
      responsibleRoleCode: this.preferredSalesRole(roles),
      nextAction: 'Review the normalized request and start sourcing',
      sourceNotes: `Email subject: ${record.thread.subject}\n\n${sourceNotes || body}`,
      lines: [
        {
          requestedText: body,
          quantity: quantityAndUom?.quantity ?? null,
          uom: quantityAndUom?.uom ?? '',
        },
      ],
    };
    const source = {
      type: 'email' as const,
      threadId,
      label: record.thread.subject,
      receivedAt: record.thread.receivedAt,
    };
    const preview = await this.preflightReviewedIntake(command, source, actor);
    const capture = await this.findThreadCapture(threadId);
    if (!capture?.controlledTaskId || !this.captureService) {
      preview.issues.push({
        field: 'source',
        code: 'SOURCE_NOT_CONTROLLED',
        message: 'The email source does not have a controlled capture task',
      });
      preview.status = 'needs_clarification';
    }
    return preview;
  }

  async confirmPhoneIntake(
    command: ReviewedRfqIntakeCommand,
    actor: AuthUser,
    submissionId: string,
  ): Promise<RfqWorkspace> {
    return this.confirmReviewedIntake(
      command,
      actor,
      submissionId,
      manualIntakeSource(command.sourceChannel),
    );
  }

  async confirmReviewedIntake(
    command: ReviewedRfqIntakeCommand,
    actor: AuthUser,
    submissionId: string,
    source: ReviewedRfqSourceContext,
  ): Promise<RfqWorkspace> {
    const preview = await this.preflightReviewedIntake(
      command,
      {
        type: source.sourceType,
        label: source.label ?? source.sourceChannel,
      },
      actor,
    );
    this.assertReadyIntake(preview);
    const workspace = await this.createManual(
      this.createRequestFromDraft(preview.draft),
      actor,
      {
        sourceType: source.sourceType,
        sourceChannel: source.sourceChannel,
        deduplicationKey: submissionId,
        requestFingerprint: stableStringify(command),
        externalRef: submissionId,
        sourceNotes: preview.draft.sourceNotes.trim(),
        actor: {
          actorType: 'human',
          actorId: actor.id,
          actorName: actor.displayName || actor.login,
          actorRoleCode: preview.draft.responsibleRoleCode,
        },
      },
    );
    return workspace;
  }

  async capturePhoneIntake(
    command: ReviewedRfqIntakeCommand,
    actor: AuthUser,
    submissionId: string,
  ): Promise<RfqWorkspace | RfqIntakePreview> {
    const source = manualIntakeSource(command.sourceChannel);
    const preview = await this.preflightReviewedIntake(
      command,
      {
        type: source.sourceType,
        label: source.label,
      },
      actor,
    );
    if (preview.status === 'ready') {
      return this.confirmPhoneIntake(command, actor, submissionId);
    }
    if (!this.captureService || !this.prismaService.connectionEnabled) {
      throw new ConflictException({
        code: 'CAPTURE_UNAVAILABLE',
        message:
          'Phone clarification cannot be placed under operational control',
        ...preview,
      });
    }
    const captureActor = this.captureActorFromUser(
      actor,
      actor.roles?.[0] ?? 'sales_manager',
    );
    const capture = await this.captureService.receive(
      {
        // BUG-208: the channel the operator chose, not a hardcoded 'phone'.
        // The ready branch has honoured it since the fix; this one did not, so
        // a submission that needed clarification was still filed as a phone
        // call even when the request plainly arrived by email — and the record
        // of how it arrived is the one thing this screen exists to state.
        sourceType: source.sourceType,
        sourceChannel: source.sourceChannel,
        deduplicationKey: submissionId,
        requestFingerprint: stableStringify(command),
        externalRef: submissionId,
      },
      captureActor,
    );
    if (!capture.capture.disposition) {
      await this.captureService.classify(
        capture.capture.id,
        {
          actionability: 'actionable',
          status: 'needs_clarification',
          intentCode: 'rfq.create',
          method: 'phone:manual-intake',
          version: 'v1',
          ambiguity: { issues: preview.issues },
        },
        captureActor,
      );
      await this.captureService.markVisibleFailure(
        capture.capture.id,
        {
          reason: preview.issues
            .map((issue) => `${issue.field}: ${issue.message}`)
            .join('; '),
          title: 'Clarify phone RFQ intake',
          nextAction:
            'Resolve the RFQ intake issues and submit the reviewed request again',
          responsibleRoleCode: actor.roles?.[0] ?? 'sales_manager',
          assigneeId: actor.id,
          processKey: 'rfq',
        },
        captureActor,
      );
    }
    return preview;
  }

  async confirmThreadIntake(
    threadId: string, command: ReviewedRfqIntakeCommand, actor: AuthUser,
  ): Promise<RfqWorkspace> {
    const committed = await this.prismaService.$transaction(tx =>
      this.createReviewedThreadInTransaction(threadId, command, actor, tx));
    this.publishCommittedRfq(threadId);
    this.auditService.rememberEvent(committed.event);
    return committed.workspace;
  }

  /** Caller owns commit, late source checkpoint and detached publication. */
  async createReviewedThreadInTransaction(
    threadId: string, command: ReviewedRfqIntakeCommand, actor: AuthUser,
    tx: Prisma.TransactionClient, actionDetail: Record<string, unknown> = {},
  ) {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw noIdempotencyEffect(new ForbiddenException('Tenant mismatch'));
    if (!this.emailConnectorAccess) throw noIdempotencyEffect(new ForbiddenException('Thread capability service unavailable'));
    // Source before number/source FK, including ordinary intake.
    await this.emailConnectorAccess.requireThreadCapabilities(actor, threadId, ['read', 'manage'], tx);
    const row = await tx.salesIntakeThread.findFirst({ where: { tenantId, id: threadId } });
    if (!row) throw noIdempotencyEffect(new NotFoundException('Inbox thread not found'));
    const thread = { ...row, thread: { ...row, subject: row.subject ?? '', receivedAt: row.createdAt.toISOString() } };
    this.assertThreadIntakeAccess(thread.ownerUserId, actor);
    let capture = await this.findThreadCapture(threadId, tx);
    if (capture) {
      await tx.$queryRaw`SELECT id FROM capture_records WHERE "tenantId"=${tenantId} AND id=${capture.id}::uuid FOR SHARE`;
      const pinned = await this.findThreadCapture(threadId, tx);
      if (pinned?.id !== capture.id) throw noIdempotencyEffect(new ConflictException('Controlled email source changed'));
      capture = pinned;
    }
    const preview = await this.preflightReviewedIntake(
      command,
      {
        type: 'email',
        threadId,
        label: thread.thread.subject,
        receivedAt: thread.thread.receivedAt,
      },
      actor,
      tx,
    );
    if (!capture?.controlledTaskId || !this.captureService) {
      preview.issues.push({
        field: 'source',
        code: 'SOURCE_NOT_CONTROLLED',
        message: 'The email source does not have a controlled capture task',
      });
      preview.status = 'needs_clarification';
    }
    this.assertReadyIntake(preview);

    // Shared controlled_existing tasks serialize before any RFQ number lock;
    // upgrading two SHARE holders after number allocation would deadlock.
    await tx.$queryRaw`SELECT id FROM tasks WHERE "tenantId"=${tenantId} AND id=${capture!.controlledTaskId!}::uuid FOR UPDATE`;
    const task = await tx.task.findFirst({ where: { tenantId, id: capture!.controlledTaskId! } });
    if (!task || ['done', 'canceled'].includes(task.status)) throw noIdempotencyEffect(new ConflictException('Controlled email task is not active'));
    if (task.assigneeId && task.assigneeId !== actor.id && !actor.permissions.includes('tasks.oversee'))
      throw noIdempotencyEffect(new ForbiddenException('Controlled task ownership requires tasks.oversee'));
    const existing = await tx.salesRfq.findFirst({ where: { tenantId,
      OR: [{ sourceThreadId: threadId }, ...(row.linkedRfqId ? [{ id: row.linkedRfqId }] : [])] },
      include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] }, sourceThread: true } });
    // Inbox control persists its exact capture/task link before an RFQ exists.
    const controlledSourceLink =
      (row.linkedEntityType === 'task' && row.linkedEntityId === capture!.controlledTaskId) ||
      (row.linkedEntityType === 'capture' && row.linkedEntityId === capture!.id);
    const existingRfqLink = existing && row.linkedEntityType === 'rfq' && row.linkedEntityId === existing.id;
    const sourcePrimary = capture!.primaryEntityType === 'inbox_thread' && capture!.primaryEntityId === threadId;
    const existingPrimary = existing && capture!.primaryEntityType === 'rfq' && capture!.primaryEntityId === existing.id;
    if ((row.linkedEntityId && !controlledSourceLink && !existingRfqLink) || (!sourcePrimary && !existingPrimary))
      throw noIdempotencyEffect(new ConflictException('Inbox source already linked'));
    if (existing && (existing.requesterCompanyId !== command.requesterCompanyId ||
      existing.requesterContactId !== (command.requesterContactId ?? null)))
      throw noIdempotencyEffect(new ConflictException('Inbox source RFQ belongs to another customer/contact'));
    const lines = this.linesFromReviewedDraft(preview.draft);
    const rfqRecord: RfqRecord = existing ? this.workspaceFromSavedRfq(existing) : {
      rfq: {
        id: randomUUID(),
        rfqNo: '',
        status: 'new',
        requesterCompanyId: preview.draft.requesterCompanyId,
        requesterContactId: preview.draft.requesterContactId ?? null,
        requesterCompanyName: preview.draft.requesterCompanyName!,
        requesterContactName: preview.draft.requesterContactName,
        responsibleUser: preview.draft.responsibleUserName!,
        assignedPurchaser: null,
        receivedAt: thread.thread.receivedAt,
        targetResponseAt: preview.draft.targetResponseAt ?? null,
        incotermCode: preview.draft.incotermCode ?? null,
        incotermPlace: preview.draft.incotermPlace ?? null,
        linesCount: lines.length,
        dealerCompanyName: null,
        endCustomerCompanyName: null,
        sourceThreadId: threadId,
        notes: (preview.draft.notes ?? preview.draft.sourceNotes).trim(),
        nextAction: preview.draft.nextAction.trim(),
      },
      lines,
      sourceThread: {
        id: threadId,
        subject: thread.thread.subject,
        sourceType: thread.thread.sourceType,
      },
      sourceCapture: { id: capture!.id, sourceType: 'email' },
      linkedQuotations: [],
      timeline: [
        {
          at: new Date().toISOString(),
          label: 'RFQ created from reviewed inbox intake',
          actor: actor.displayName || actor.login,
        },
      ],
    };

        if (!existing) await this.insertNewRfq(rfqRecord, tx);
        const linked = await tx.salesIntakeThread.updateMany({
          where: { id: threadId, tenantId: this.tenantContext.getTenantId() },
          data: { linkedRfqId: rfqRecord.rfq.id, status: 'converted' },
        });
        if (linked.count !== 1) {
          throw new ConflictException(
            'Inbox thread could not be linked to RFQ',
          );
        }
        await this.captureService!.linkOperational(
          capture!.id,
          {
            entityType: 'rfq',
            entityId: rfqRecord.rfq.id,
            entityLabel: rfqRecord.rfq.rfqNo,
            role: 'primary',
          },
          this.captureActorFromUser(actor, preview.draft.responsibleRoleCode),
          tx,
        );
        await this.updateControlledTask(
          capture!.controlledTaskId!,
          rfqRecord,
          preview.draft,
          tx,
          this.captureActorFromUser(actor, preview.draft.responsibleRoleCode),
        );
        const auditInput = this.reviewedThreadAuditInput(rfqRecord, threadId, thread.thread.subject, actor);
        const durableAudit = await this.auditService.recordEventDurably(
          { ...auditInput, detail: { ...auditInput.detail, ...actionDetail } },
          capture!.id,
          tx,
        );
        await this.ensureReviewedRfqHandoff(
          rfqRecord,
          this.createRequestFromDraft(preview.draft),
          actor,
          capture!.controlledTaskId!,
          tx,
        );
    const saved = await tx.salesRfq.findFirstOrThrow({ where: { tenantId, id: rfqRecord.rfq.id } });
    return { workspace: rfqRecord, event: durableAudit,
      beforeVersion: existing?.updatedAt.toISOString() ?? null, afterVersion: saved.updatedAt.toISOString() };
  }

  publishCommittedRfq(sourceThreadId?: string): void {
    // Never publish a detached snapshot over a newer committed native update.
    this.rfqsByTenant.delete(this.tenantContext.getTenantId());
    if (sourceThreadId) this.inboxService.invalidateCommittedThreadCache(sourceThreadId);
  }

  /** Caller has acquired source, canon and exact header/ordered-line fences. */
  async appendReviewedLinesInTransaction(
    rfqId: string, lines: ReviewedRfqIntakeCommand['lines'], actor: AuthUser,
    tx: Prisma.TransactionClient, actionDetail: Record<string, unknown>,
  ) {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw new ForbiddenException('Tenant mismatch');
    await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE "tenantId"=${tenantId} AND id=${rfqId}::uuid FOR UPDATE`;
    const saved = await tx.salesRfq.findFirst({ where: { tenantId, id: rfqId },
      include: { lines: { orderBy: [{ lineNo: 'asc' }, { id: 'asc' }] }, sourceThread: true } });
    if (!saved) throw new NotFoundException('RFQ not found');
    if (['converted', 'lost', 'closed', 'cancelled'].includes(saved.status))
      throw new ConflictException({ code: 'RFQ_CLOSED' });
    if (saved.lines.length + lines.length > MAX_SAVED_RFQ_LINES)
      throw new BadRequestException({ code: 'RFQ_LINE_LIMIT' });
    const products = await tx.catalogProduct.findMany({ where: { tenantId, isActive: true,
      id: { in: [...new Set(lines.map(line => line.productId!))] } }, select: { id: true, defaultName: true } });
    const names = new Map(products.map(product => [product.id, product.defaultName]));
    if (lines.some(line => !line.productId || !names.has(line.productId) || !normalizeRfqLineQuantity(line.quantity).ok || !line.uom.trim()))
      throw new ConflictException('Reviewed RFQ catalog lines changed');
    const last = saved.lines.reduce((max, line) => Math.max(max, line.lineNo), 0);
    const added = lines.map((line, index) => ({ id: randomUUID(), rfqId, lineNo: last + index + 1,
      requestedText: line.requestedText, productId: line.productId!, productName: names.get(line.productId!)!,
      quantity: line.quantity ?? null, uomCode: line.uom }));
    await tx.salesRfqLine.createMany({ data: added });
    const updated = await tx.salesRfq.update({ where: { id: rfqId }, data: { updatedAt: new Date() } });
    const event = await this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login,
      action: 'rfq.lines_appended', entityType: 'rfq', entityId: rfqId, entityLabel: saved.rfqNo,
      detail: { ...actionDetail, lineIds: added.map(line => line.id), previousLineCount: saved.lines.length } }, randomUUID(), tx);
    const workspace = this.workspaceFromSavedRfq(saved);
    workspace.lines.push(...added.map(line => ({ id: line.id, requestedText: line.requestedText,
      productId: line.productId, productName: line.productName, quantity: line.quantity, uom: line.uomCode,
      targetPrice: null, requestedDueDate: null })));
    workspace.rfq.linesCount = workspace.lines.length;
    return { workspace, event, beforeVersion: saved.updatedAt.toISOString(), afterVersion: updated.updatedAt.toISOString(),
      addedLineIds: added.map(line => line.id) };
  }

  private async finishCreateManual(
    body: CreateRfqRequest,
    actor: AuthUser,
    captureContext: RfqCaptureContext | undefined,
    capture: import('../capture/capture.types').CaptureReceiveResult | null,
    rfqs: RfqRecord[],
    rfqId: string,
    rfqNo: string,
    lines: RfqLine[],
  ): Promise<RfqWorkspace> {
    const rfqRecord: RfqRecord = {
      rfq: {
        id: rfqId,
        rfqNo,
        status: 'new',
        requesterCompanyId: body.requesterCompanyId ?? null,
        requesterContactId: body.requesterContactId ?? null,
        requesterCompanyName: body.requesterCompanyName.trim(),
        requesterContactName: body.requesterContactName?.trim() ?? null,
        responsibleUser:
          body.responsibleUser?.trim() || actor.displayName || actor.login,
        assignedPurchaser: null,
        receivedAt: new Date().toISOString(),
        targetResponseAt: body.targetResponseAt ?? null,
        incotermCode: body.incotermCode ?? null,
        incotermPlace: body.incotermPlace ?? null,
        linesCount: lines.length,
        dealerCompanyName: null,
        endCustomerCompanyName: null,
        sourceThreadId: null,
        notes: body.notes?.trim() ?? '',
        nextAction:
          body.nextAction?.trim() ||
          'Review request details and start sourcing.',
      },
      lines,
      sourceThread: null,
      sourceCapture: capture
        ? { id: capture.capture.id, sourceType: captureContext!.sourceType }
        : null,
      linkedQuotations: [],
      timeline: [
        {
          at: new Date().toISOString(),
          label: 'RFQ created manually',
          actor: actor.displayName || actor.login,
        },
      ],
    };

    let durableAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;
    if (capture && captureContext && this.captureService) {
      await this.prismaService.$transaction(async (tx) => {
        await this.insertNewRfq(rfqRecord, tx);
        durableAudit = await this.ensureCapturedRfqInvariants(
          capture.capture,
          rfqRecord,
          captureContext,
          body,
          actor,
          tx,
        );
      });
    } else {
      // Persist FIRST (await + throws) so a failed insert surfaces to the user
      // instead of leaving a phantom RFQ that vanishes on restart (BUG-137).
      await this.insertNewRfq(rfqRecord);
    }

    if (durableAudit) this.auditService.rememberEvent(durableAudit);
    rfqs.unshift(rfqRecord);
    if (!capture) {
      await this.auditService.recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'rfq.created_manual',
        entityType: 'rfq',
        entityId: rfqId,
        entityLabel: rfqRecord.rfq.rfqNo,
        detail: { requesterCompanyName: body.requesterCompanyName },
      });
      await this.handoffsService.createHandoff({
        entityType: 'rfq',
        entityId: rfqId,
        entityLabel: rfqRecord.rfq.rfqNo,
        fromUserId: actor.id,
        fromUserName: actor.displayName || actor.login,
        toUserName: rfqRecord.rfq.responsibleUser,
      });
    }

    return rfqRecord;
  }

  private async ensureCapturedRfqInvariants(
    capture: import('../capture/capture.types').CaptureRecordItem,
    workspace: RfqWorkspace,
    context: RfqCaptureContext,
    body: CreateRfqRequest,
    actor: AuthUser,
    client: Prisma.TransactionClient,
  ): Promise<Awaited<ReturnType<AuditService['recordEventDurably']>>> {
    if (!this.captureService) {
      throw new ConflictException('Capture service is required');
    }
    await this.captureService.linkOperational(
      capture.id,
      {
        entityType: 'rfq',
        entityId: workspace.rfq.id,
        entityLabel: workspace.rfq.rfqNo,
        role: 'primary',
      },
      context.actor,
      client,
    );
    if (!capture.disposition && capture.classificationStatus !== 'succeeded') {
      await this.captureService.classify(
        capture.id,
        {
          actionability: 'actionable',
          status: 'succeeded',
          intentCode: 'rfq.create',
          method: context.sourceChannel,
          version: 'v1',
        },
        context.actor,
        client,
      );
    }
    const controlled = await this.captureService.ensureControlled(
      capture.id,
      {
        title: `Review RFQ ${workspace.rfq.rfqNo}`,
        detail: context.sourceNotes ?? workspace.rfq.notes,
        nextAction:
          workspace.rfq.nextAction ??
          'Review request details and start sourcing',
        responsibleRoleCode: body.responsibleRoleCode ?? 'sales',
        assigneeId: body.responsibleUserId,
        processKey: 'rfq',
        dueAt: body.targetResponseAt,
        waitingPartyType: body.waitingPartyType,
        waitingPartyId: body.waitingPartyId,
        waitingPartyName: body.waitingPartyName,
        waitingReason: body.waitingReason,
        disposition: 'controlled_new',
      },
      context.actor,
      client,
    );
    if (
      controlled.controlledTaskId &&
      body.responsibleUserId &&
      body.responsibleRoleCode
    ) {
      await this.updateControlledTask(
        controlled.controlledTaskId,
        workspace,
        {
          requesterCompanyId: workspace.rfq.requesterCompanyId ?? '',
          requesterContactId: body.requesterContactId,
          requesterCompanyName: workspace.rfq.requesterCompanyName,
          requesterContactName: workspace.rfq.requesterContactName,
          responsibleUserId: body.responsibleUserId,
          responsibleRoleCode: body.responsibleRoleCode,
          responsibleUserName: workspace.rfq.responsibleUser,
          nextAction: workspace.rfq.nextAction,
          targetResponseAt: body.targetResponseAt,
          waitingPartyType: body.waitingPartyType,
          waitingPartyId: body.waitingPartyId,
          waitingPartyName: body.waitingPartyName,
          waitingReason: body.waitingReason,
          sourceNotes: context.sourceNotes ?? workspace.rfq.notes,
          source: {
            type: context.sourceType,
            label: context.externalRef ?? context.sourceChannel,
          },
          lines: workspace.lines.map((line) => ({
            requestedText: line.requestedText,
            productId: line.productId ?? undefined,
            productName: line.productName,
            quantity: line.quantity ?? null,
            uom: line.uom,
            targetPrice: line.targetPrice ?? undefined,
            requestedDueDate: line.requestedDueDate ?? undefined,
          })),
        },
        client,
        context.actor,
      );
    }
    if (!controlled.controlledTaskId) {
      throw new ConflictException('Controlled RFQ task is required');
    }
    const durableAudit = await this.auditService.recordEventDurably(
      {
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'rfq.created_from_reviewed_intake',
        entityType: 'rfq',
        entityId: workspace.rfq.id,
        entityLabel: workspace.rfq.rfqNo,
        detail: {
          sourceType: context.sourceType,
          sourceChannel: context.sourceChannel,
          requesterCompanyName: workspace.rfq.requesterCompanyName,
        },
      },
      capture.id,
      client,
    );
    await this.ensureReviewedRfqHandoff(
      workspace,
      body,
      actor,
      controlled.controlledTaskId,
      client,
    );
    return durableAudit;
  }

  private async ensureReviewedRfqHandoff(
    workspace: RfqWorkspace,
    body: CreateRfqRequest,
    actor: AuthUser,
    controlledTaskId: string,
    client: Prisma.TransactionClient,
  ): Promise<void> {
    if (!body.responsibleUserId || body.responsibleUserId === actor.id) {
      return;
    }
    const existing = await client.handoff.findFirst({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        entityType: 'rfq',
        entityId: workspace.rfq.id,
        status: 'pending',
        toUserId: body.responsibleUserId,
      },
      select: { id: true },
    });
    if (existing) return;
    await this.handoffsService.createHandoff(
      {
        entityType: 'rfq',
        entityId: workspace.rfq.id,
        entityLabel: workspace.rfq.rfqNo,
        fromUserId: actor.id,
        fromUserName: actor.displayName || actor.login,
        toUserId: body.responsibleUserId,
        toUserName: workspace.rfq.responsibleUser,
        toRoleCode: body.responsibleRoleCode,
        controlledTaskId,
      },
      { client, strict: true },
    );
  }

  async updateStatus(
    rfqId: string,
    body: UpdateRfqStatusRequest,
    actor: AuthUser,
  ): Promise<RfqWorkspace> {
    return this.withRfqWriteLock(rfqId, () =>
      this.updateStatusLocked(rfqId, body, actor),
    );
  }

  private async updateStatusLocked(
    rfqId: string,
    body: UpdateRfqStatusRequest,
    actor: AuthUser,
  ): Promise<RfqWorkspace> {
    if (!VALID_RFQ_STATUSES.includes(body.status)) {
      throw noIdempotencyEffect(new BadRequestException(
        `Invalid status. Allowed: ${VALID_RFQ_STATUSES.join(', ')}`,
      ));
    }

    const rfq = await this.getRfqRecord(rfqId);
    const oldStatus = rfq.rfq.status;
    const entry = {
      at: new Date().toISOString(),
      label: `Status changed: ${oldStatus} → ${body.status}`,
      actor: actor.displayName || actor.login,
    };
    const nextNotes = body.notes ? body.notes.trim() : rfq.rfq.notes;

    // BUG-139 (BUG-137 invariant): write-before-cache. Persist a DRAFT first and
    // mutate the live cached record only after the write lands. A failed or
    // no-op (0-row) write leaves the cache untouched — so it never sits ahead of
    // the DB, and (unlike a snapshot-revert) a concurrent committed mutation is
    // never clobbered. persistRfq() stays the swallow-and-log wrapper for the
    // genuinely fire-and-forget callers.
    const written = await this.writeRfqWith(this.prismaService, {
      ...rfq,
      rfq: { ...rfq.rfq, status: body.status, notes: nextNotes },
      timeline: [entry, ...rfq.timeline],
    });
    if (written === 0) {
      throw new NotFoundException(
        `RFQ ${rfqId} not found for the current tenant`,
      );
    }

    rfq.rfq.status = body.status;
    if (body.notes) rfq.rfq.notes = nextNotes;
    rfq.timeline.unshift(entry);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'rfq.status_changed',
      entityType: 'rfq',
      entityId: rfqId,
      entityLabel: rfq.rfq.rfqNo,
      detail: { oldStatus, newStatus: body.status },
    });

    return rfq;
  }

  async appendLines(
    rfqId: string, body: AppendRfqLinesRequest, actor: AuthUser, key: string,
  ): Promise<RfqWorkspace> {
    const command = normalizeRfqAppendCommand(body);
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw noIdempotencyEffect(new ForbiddenException('Tenant mismatch'));
    if (!UUID_PATTERN.test(rfqId) || !key.trim()) throw noIdempotencyEffect(new BadRequestException('Invalid RFQ or operation key'));
    const queueKey = `${tenantId}:${rfqId}`;
    const previous = this.appendLineQueues.get(queueKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>(resolve => { release = resolve; });
    const tail = previous.then(() => gate);
    this.appendLineQueues.set(queueKey, tail);
    await previous;
    try {
      const rfq = await this.getRfqRecord(rfqId);
      const scope = JSON.stringify([tenantId, rfqId, actor.id, key]);
      const lines: RfqLine[] = command.lines.map((line, index) => ({
        ...line, quantity: line.quantity ?? null, id: rfqAppendId(scope, String(index)), productId: null,
        productName: null, targetPrice: null, requestedDueDate: null,
      }));
      const auditInput = {
        actorUserId: actor.id, actorLogin: actor.login, action: 'rfq.lines_appended',
        entityType: 'rfq', entityId: rfqId, entityLabel: rfq.rfq.rfqNo,
        detail: { lineIds: lines.map(line => line.id), previousLineCount: command.expectedLineCount },
      };
      const check = (existing: RfqLine[], status: string): boolean => {
        const matches = lines.map(line => existing.find(item => item.id === line.id));
        if (matches.some(Boolean)) {
          if (!matches.every((item, index) => item && item.requestedText === lines[index]!.requestedText
            && item.quantity === lines[index]!.quantity && item.uom === lines[index]!.uom)) {
            throw noIdempotencyEffect(new ConflictException({ code: 'RFQ_APPEND_CONFLICT', message: 'Operation does not match the saved lines.' }));
          }
          return false;
        }
        if (existing.length !== command.expectedLineCount) throw noIdempotencyEffect(new ConflictException({
          code: 'RFQ_LINES_CHANGED', message: 'The request lines changed. Reload before adding lines.',
        }));
        if (['converted', 'lost', 'closed', 'cancelled'].includes(status)) throw noIdempotencyEffect(new ConflictException({
          code: 'RFQ_CLOSED', message: 'Cannot add lines to a closed request.',
        }));
        if (existing.length + lines.length > MAX_SAVED_RFQ_LINES) throw noIdempotencyEffect(new BadRequestException({
          code: 'RFQ_LINE_LIMIT', message: 'A saved request can contain at most 500 lines.',
        }));
        return true;
      };
      if (this.prismaService.connectionEnabled) {
        const audit = await this.prismaService.$transaction(async tx => {
          await tx.$queryRaw(Prisma.sql`SELECT id FROM sales_rfqs WHERE id = ${rfqId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`);
          const saved = await tx.salesRfq.findFirst({ where: { id: rfqId, tenantId }, include: { lines: true } });
          if (!saved) throw noIdempotencyEffect(new NotFoundException('RFQ not found'));
          const existing = saved.lines.map(line => ({ ...line, quantity: line.quantity === null ? null : Number(line.quantity), uom: line.uomCode,
            targetPrice: line.targetPrice?.toString() ?? null, requestedDueDate: line.requestedDueDate?.toISOString() ?? null }));
          if (!check(existing, saved.status)) return null;
          const lastLineNo = saved.lines.reduce((max, line) => Math.max(max, line.lineNo), 0);
          await tx.salesRfqLine.createMany({ data: lines.map((line, index) => ({
            id: line.id, rfqId, lineNo: lastLineNo + index + 1, requestedText: line.requestedText,
            quantity: line.quantity ?? null, uomCode: line.uom,
          })) });
          await tx.salesRfq.updateMany({ where: { id: rfqId, tenantId }, data: { updatedAt: new Date() } });
          return this.auditService.recordEventDurably(auditInput, rfqAppendId(scope, 'audit'), tx);
        });
        if (audit) this.auditService.rememberEvent(audit);
      } else if (check(rfq.lines, rfq.rfq.status)) {
        await this.auditService.recordEvent(auditInput);
      }
      const missing = lines.filter(line => !rfq.lines.some(existing => existing.id === line.id));
      rfq.lines.push(...missing);
      rfq.rfq.linesCount = rfq.lines.length;
      // Durable audit is the source of the append history; avoid rewriting the
      // header/timeline JSON, which concurrent quotation/status writes also own.
      return rfq;
    } finally {
      release();
      if (this.appendLineQueues.get(queueKey) === tail) this.appendLineQueues.delete(queueKey);
    }
  }

  async updateRfq(
    rfqId: string,
    body: UpdateRfqRequest,
    actor: AuthUser,
    routePrefix: '' | '/api/v1' = '',
  ): Promise<RfqWorkspace> {
    this.validateRfqPatch(rfqId, body, routePrefix);
    return this.withRfqWriteLock(rfqId, () =>
      this.updateRfqLocked(rfqId, body, actor),
    );
  }

  async getParticipantCorrectionImpact(rfqId: string, actor: AuthUser): Promise<RfqParticipantCorrectionImpact> {
    this.authorizeParticipantCorrection(actor, 'rfq.read');
    const id = correctionRfqId(rfqId);
    return this.prismaService.$transaction(async tx => {
      const saved = await this.scopedCorrectionRfq(tx, id, actor);
      return rfqParticipantCorrectionImpact(tx, saved, actor);
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async correctParticipant(rfqId: string, body: unknown, actor: AuthUser, rawKey: string): Promise<RfqWorkspace> {
    this.authorizeParticipantCorrection(actor, 'rfq.write');
    const id = correctionRfqId(rfqId);
    const command = parseParticipantCorrection(body);
    const key = rawKey?.trim();
    if (!key || key.length > 160) throw noIdempotencyEffect(new BadRequestException({
      code: !key ? 'IDEMPOTENCY_KEY_REQUIRED' : 'IDEMPOTENCY_KEY_INVALID',
      message: 'Provide an Idempotency-Key of at most 160 characters.',
    }));
    const { tenantId } = actor;
    const digest = (value: string) => createHash('sha256').update(value).digest('hex');
    const operation = { tenantId, userId: actor.id, keyHash: digest(key) };
    const path = `/rfqs/${id}/participant-correction`;
    const requestHash = digest(stableStringify(body));
    return this.withRfqWriteLock(id, async () => {
      const event = await this.prismaService.$transaction(async tx => {
        // The same row also serializes full participant updates and quotation linking.
        await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE "tenantId"=${tenantId} AND id=${id}::uuid FOR UPDATE`;
        const saved = await this.scopedCorrectionRfq(tx, id, actor);
        const existing = await tx.apiIdempotencyKey.findUnique({ where: { tenantId_userId_keyHash: operation } });
        if (existing) {
          if (existing.method !== 'PATCH' || existing.path !== path || existing.requestHash !== requestHash) {
            throw noIdempotencyEffect(new ConflictException({ code: 'IDEMPOTENCY_KEY_REUSED', message: 'This key belongs to a different command.' }));
          }
          if (existing.statusCode === 0) {
            throw noIdempotencyEffect(new ConflictException({ code: 'IDEMPOTENCY_KEY_IN_PROGRESS',
              message: 'The prior operation has an uncertain outcome. Check the RFQ before retrying the same command.',
              suggestedActions: ['retry_later_with_the_same_idempotency_key'],
            }));
          }
          if (existing.statusCode !== 200 || isPrivateReplayRedacted(existing.responseJson)) {
            throw noIdempotencyEffect(new ConflictException({ code: 'IDEMPOTENCY_RESPONSE_REDACTED', message: 'The prior receipt is unavailable.' }));
          }
          await this.correctionCompany(tx, command.companyId, actor);
          return null;
        }
        if (saved.participantsVersion !== command.expectedVersion) {
          throw noIdempotencyEffect(new ConflictException({ code: 'RFQ_PARTICIPANT_VERSION_CHANGED', message: 'Participants changed. Reload the RFQ and review its impact again.' }));
        }
        const company = await this.correctionCompany(tx, command.companyId, actor, command.taxId);
        const requester = command.role === 'requester';
        const before = requester
          ? { id: saved.requesterCompanyId, name: saved.requesterCompanyName }
          : { id: saved.endCustomerCompanyId, name: saved.endCustomerCompanyName };
        if (before.id === company.id) {
          throw noIdempotencyEffect(new ConflictException({ code: 'RFQ_PARTICIPANT_CORRECTION_UNCHANGED', message: 'This company is already linked to the selected role.' }));
        }
        const version = command.expectedVersion + 1;
        const claimed = await tx.apiIdempotencyKey.createMany({ skipDuplicates: true, data: {
          ...operation, method: 'PATCH', path, requestHash, statusCode: 200,
          responseJson: { rfqId: id, participantsVersion: version }, expiresAt: new Date(Date.now() + 86_400_000),
        } });
        if (claimed.count !== 1) throw noIdempotencyEffect(new ConflictException({
          code: 'IDEMPOTENCY_KEY_REUSED', message: 'This key belongs to another command.',
        }));
        const label = requester ? 'RFQ requester company corrected' : 'RFQ end-customer company corrected';
        const timeline = Array.isArray(saved.timelineJson) ? saved.timelineJson : [];
        const updated = await tx.salesRfq.updateMany({
          where: { id, tenantId, participantsVersion: command.expectedVersion },
          data: {
            participantsVersion: version,
            ...(requester ? {
              requesterCompanyId: company.id, requesterCompanyName: company.displayName,
              requesterContactId: null, requesterContactName: null,
            } : { endCustomerCompanyId: company.id, endCustomerCompanyName: company.displayName }),
            timelineJson: [{ at: new Date().toISOString(), actor: actor.displayName || actor.login, label }, ...timeline],
          },
        });
        if (updated.count !== 1) throw noIdempotencyEffect(new ConflictException({
          code: 'RFQ_PARTICIPANT_VERSION_CHANGED', message: 'Participants changed. Reload the RFQ and review its impact again.',
        }));
        return this.auditService.recordEventDurably({
          actorUserId: actor.id, actorLogin: actor.login, action: 'rfq.participant_corrected',
          entityType: 'rfq', entityId: id, entityLabel: saved.rfqNo,
          detail: { role: command.role, before, after: { id: company.id, name: company.displayName },
            reason: command.reason, version, requesterContactCleared: requester && !!(saved.requesterContactId || saved.requesterContactName) },
        }, randomUUID(), tx);
      });
      if (event) {
        this.publishCommittedRfq();
        this.auditService.rememberEvent(event);
      }
      const workspace = await this.getRfqWorkspace(id, actor);
      if (workspace.linkedQuotations.length) {
        const visible = await scopedRfqQuotations(this.prismaService, {
          id, rfqNo: workspace.rfq.rfqNo, linkedQuotationsJson: workspace.linkedQuotations as unknown as Prisma.JsonValue,
        }, actor);
        const ids = new Set(visible?.map(quote => quote.id));
        workspace.linkedQuotations = workspace.linkedQuotations.filter(quote => ids.has(quote.id));
      }
      return workspace;
    });
  }

  private authorizeParticipantCorrection(actor: AuthUser, permission: 'rfq.read' | 'rfq.write') {
    if (!actor || actor.tenantId !== this.tenantContext.getTenantId() || !isHumanPrincipal(actor.principalType) ||
        actor.portalCompanyId || actor.portalRole || actor.roles.some(role => role.startsWith('customer_')) ||
        !actor.permissions.includes(permission) || !actor.permissions.includes('rfq.read') ||
        !actor.permissions.includes('companies.read')) throw new ForbiddenException();
    if (!this.prismaService.connectionEnabled) throw new ConflictException('RFQ participant correction requires database storage.');
  }

  private async scopedCorrectionRfq(tx: Prisma.TransactionClient, id: string, actor: AuthUser) {
    const saved = await tx.salesRfq.findFirst({ where: { id, tenantId: actor.tenantId } });
    const scope = companyVisibilityWhere(actor);
    if (!saved || (scope.managerUserId && saved.requesterCompanyId && !await tx.crmCompany.findFirst({
      where: { tenantId: actor.tenantId, id: saved.requesterCompanyId, ...scope }, select: { id: true },
    }))) throw new NotFoundException('RFQ not found');
    return saved;
  }

  private async correctionCompany(tx: Prisma.TransactionClient, id: string, actor: AuthUser, taxId?: string) {
    const company = await tx.crmCompany.findFirst({
      where: { tenantId: actor.tenantId, id, isActive: true, ...(taxId !== undefined && { taxId }), ...companyVisibilityWhere(actor) },
      select: { id: true, displayName: true },
    });
    if (!company) throw noIdempotencyEffect(new NotFoundException({
      code: 'RFQ_PARTICIPANT_COMPANY_UNAVAILABLE', message: 'Choose an available CRM card with the exact tax ID.',
    }));
    return company;
  }

  /** Shared only by RFQ header/status and quotation-association writes. */
  async updateParticipants(rfqId: string, command: { expectedVersion: number; participants: ParticipantsInput }, actor: AuthUser) {
    if (!this.prismaService.connectionEnabled) throw noIdempotencyEffect(new ConflictException('Participant changes require database storage'));
    if (actor.tenantId !== this.tenantContext.getTenantId()) throw noIdempotencyEffect(new ForbiddenException('Tenant mismatch'));
    if (!command || !Number.isInteger(command.expectedVersion) || command.expectedVersion < 0 || Object.keys(command).some(key => !['expectedVersion', 'participants'].includes(key))) throw noIdempotencyEffect(new BadRequestException('Expected participant version is required'));
    return this.withRfqWriteLock(rfqId, async () => {
      const event = await this.prismaService.$transaction(async tx => {
        await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE "tenantId"=${actor.tenantId} AND id=${rfqId}::uuid FOR UPDATE`;
        const saved = await tx.salesRfq.findFirst({ where: { id: rfqId, tenantId: actor.tenantId } });
        if (!saved) throw noIdempotencyEffect(new NotFoundException('RFQ not found'));
        if (saved.participantsVersion !== command.expectedVersion) throw noIdempotencyEffect(new ConflictException({
          code: 'RFQ_PARTICIPANT_VERSION_CHANGED', message: 'Participants changed; reload RFQ',
        }));
        if (['converted', 'lost', 'closed', 'cancelled'].includes(saved.status)) throw noIdempotencyEffect(new ConflictException('RFQ is not editable'));
        const participants = await resolveParticipants(tx, actor.tenantId, command.participants);
        await tx.salesRfq.updateMany({ where: { id: rfqId, tenantId: actor.tenantId, participantsVersion: command.expectedVersion }, data: {
          participantsJson: participants as unknown as Prisma.InputJsonValue, participantsVersion: { increment: 1 },
          dealerCompanyId: participants.dealer.companyId, dealerCompanyName: participants.dealer.name,
          endCustomerCompanyId: participants.endCustomer.companyId, endCustomerCompanyName: participants.endCustomer.name,
        } });
        return this.auditService.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: 'rfq.participants_updated', entityType: 'rfq', entityId: rfqId, entityLabel: saved.rfqNo,
          detail: { before: saved.participantsJson, after: participants, version: command.expectedVersion + 1 } }, randomUUID(), tx);
      }, { isolationLevel: Prisma.TransactionIsolationLevel.Serializable });
      this.publishCommittedRfq();
      this.auditService.rememberEvent(event);
      return this.getRfqWorkspace(rfqId);
    });
  }

  async withRfqWriteLock<T>(
    rfqId: string,
    operation: () => Promise<T>,
  ): Promise<T> {
    const queueKey = `${this.tenantContext.getTenantId()}:${rfqId}`;
    const previous = this.updateRfqQueues.get(queueKey) ?? Promise.resolve();
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const tail = previous.then(() => gate);
    this.updateRfqQueues.set(queueKey, tail);
    await previous;
    try {
      return await operation();
    } finally {
      release();
      if (this.updateRfqQueues.get(queueKey) === tail)
        this.updateRfqQueues.delete(queueKey);
    }
  }

  private validateRfqPatch(rfqId: string, body: unknown, routePrefix: string): asserts body is UpdateRfqRequest {
    if (!body || typeof body !== 'object' || Array.isArray(body)) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'RFQ_PATCH_BODY_INVALID',
        message: 'RFQ PATCH requires a metadata object.',
      }));
    }
    const entries = Object.entries(body);
    if (!entries.length) {
      throw noIdempotencyEffect(new BadRequestException({
        code: 'RFQ_PATCH_EMPTY',
        message: 'Supply at least one supported RFQ metadata field.',
      }));
    }
    for (const [field, value] of entries) {
      if (!Object.hasOwn(RFQ_PATCH_FIELDS, field)) {
        throw noIdempotencyEffect(new BadRequestException({
          code: 'RFQ_PATCH_FIELD_UNSUPPORTED',
          field,
          message: field === 'status'
            ? 'The entire RFQ PATCH was rejected. No fields were saved, including notes.'
            : field === 'lines'
            ? 'Saved RFQ line editing through PATCH is unsupported.'
            : `${field} cannot be changed through RFQ PATCH.`,
          recovery: this.rfqPatchRecovery(rfqId, field, routePrefix),
        }));
      }

      const rule = RFQ_PATCH_FIELDS[field as keyof UpdateRfqRequest];
      if (rule === 'nullableText' && value === null) continue;
      if (typeof value !== 'string' || (rule === 'dateOrEmpty' && value !== '' && !Number.isFinite(Date.parse(value)))) {
        const expected = rule === 'nullableText' ? 'a string or null' : rule === 'dateOrEmpty' ? 'a valid date or an empty string' : 'a string';
        throw noIdempotencyEffect(new BadRequestException({
          code: 'RFQ_PATCH_FIELD_INVALID',
          field,
          message: `${field} must be ${expected}.`,
        }));
      }
    }
  }

  private rfqPatchRecovery(rfqId: string, field: string, routePrefix: string) {
    if (field === 'status') {
      const path = `${routePrefix}/rfqs/${encodeURIComponent(rfqId)}`;
      return {
        message: 'Send the status to the status route and save notes separately through the metadata route.',
        routes: [{ method: 'PATCH', path: path + '/status' }, { method: 'PATCH', path }],
      };
    }
    if (field === 'requesterCompanyId' || field === 'endCustomerCompanyId') return {
      message: 'Use participant correction with one role, the CRM card ID and exact tax ID, the current version and a reason.',
      routes: [
        { method: 'GET', path: `/rfqs/${rfqId}/participant-correction/impact` },
        { method: 'PATCH', path: `/rfqs/${rfqId}/participant-correction` },
      ],
    };
    if (field === 'requesterContactId') return {
      message: 'Requester contact reassignment is unsupported through metadata PATCH.',
      routes: [],
    };
    if (field === 'sourceThreadId') return {
      message: 'Source provenance is managed by intake and cannot be reassigned. Preview and confirm the intended inbox thread through RFQ intake.',
      routes: [
        { method: 'POST', path: '/rfqs/from-thread/:threadId/preview' },
        { method: 'POST', path: '/rfqs/from-thread/:threadId/confirm' },
      ],
    };
    if (field === 'lines') return {
      message: 'Use notes or nextAction for an annotation; this does not correct a saved line. Append only genuinely new lines through the authenticated internal route with { expectedLineCount, lines: [{ requestedText, quantity, uom }] } and a mandatory Idempotency-Key. Appending does not replace saved lines or rewrite quotations or supplier inquiries.',
      routes: [{ method: 'POST', path: `/rfqs/${rfqId}/lines` }],
    };
    if (field === 'preferredSupplierCompanyId') return {
      message: 'Choose eligible suppliers and create inquiries using selections: [{ supplierCompanyId, rfqLineIds }].',
      routes: [
        { method: 'GET', path: `/procurement/rfqs/${rfqId}/eligible-suppliers` },
        { method: 'POST', path: `/procurement/rfqs/${rfqId}/inquiries` },
      ],
    };
    if (field.startsWith('linkedSalesOrder') || field === 'documentaryLink') return {
      message: 'Use the documentary link action on the existing sales order.',
      routes: [{ method: 'PATCH', path: '/sales-orders/:id/documentary-link' }],
    };
    return { message: 'Submit only supported RFQ metadata fields.', routes: [] };
  }

  private async updateRfqLocked(
    rfqId: string,
    body: UpdateRfqRequest,
    actor: AuthUser,
  ): Promise<RfqWorkspace> {
    const rfq = await this.getRfqRecord(rfqId);
    if ((body.dealerCompanyName !== undefined && rfq.rfq.participants) ||
        (body.endCustomerCompanyName !== undefined && (rfq.rfq.participants || rfq.rfq.endCustomerCompanyId))) {
      throw noIdempotencyEffect(new ConflictException('Use the participant editor for identified companies'));
    }
    const patch: Partial<RfqRecord['rfq']> = {};
    const metadataPatch: Pick<
      Partial<RfqRecord['rfq']>,
      'dealerCompanyName' | 'endCustomerCompanyName'
    > = {};
    const changes: string[] = [];
    let handoffTo: string | null = null;

    for (const [field, label] of [
      ['dealerCompanyName', 'dealer company'],
      ['endCustomerCompanyName', 'end customer company'],
    ] as const) {
      if (body[field] === undefined) continue;
      const value = body[field]?.trim() || null;
      metadataPatch[field] = value;
      patch[field] = value;
      if (value !== rfq.rfq[field])
        changes.push(`${label} → ${value ?? 'none'}`);
    }

    if (body.responsibleUser !== undefined) {
      patch.responsibleUser = body.responsibleUser.trim();
      changes.push(`responsible → ${patch.responsibleUser}`);
      if (
        patch.responsibleUser &&
        patch.responsibleUser !== rfq.rfq.responsibleUser
      ) {
        handoffTo = patch.responsibleUser;
      }
    }
    if (body.assignedPurchaser !== undefined) {
      patch.assignedPurchaser = body.assignedPurchaser.trim() || null;
      changes.push(`purchaser → ${patch.assignedPurchaser ?? 'unassigned'}`);
    }
    if (body.targetResponseAt !== undefined) {
      patch.targetResponseAt = body.targetResponseAt || null;
      changes.push(`target response → ${patch.targetResponseAt ?? 'none'}`);
    }
    if (body.incotermCode !== undefined || body.incotermPlace !== undefined) {
      try {
        const incoterm = normalizeRfqIncotermPair(
          body.incotermCode === undefined
            ? rfq.rfq.incotermCode
            : body.incotermCode,
          body.incotermPlace === undefined
            ? rfq.rfq.incotermPlace
            : body.incotermPlace,
        );
        patch.incotermCode = incoterm.incotermCode;
        patch.incotermPlace = incoterm.incotermPlace;
        if (
          patch.incotermCode !== rfq.rfq.incotermCode ||
          patch.incotermPlace !== rfq.rfq.incotermPlace
        ) {
          changes.push(
            `Incoterms → ${patch.incotermCode ? `${patch.incotermCode} ${patch.incotermPlace}` : 'none'}`,
          );
        }
      } catch (error) {
        if (error instanceof RfqIncotermValidationError) {
          throw noIdempotencyEffect(new BadRequestException({
            code: error.code,
            field: error.field,
            message: error.message,
          }));
        }
        throw error;
      }
    }
    if (body.notes !== undefined) {
      patch.notes = body.notes.trim();
    }
    if (body.nextAction !== undefined) {
      patch.nextAction = body.nextAction.trim();
    }

    const entry =
      changes.length > 0
        ? {
            at: new Date().toISOString(),
            label: `Updated: ${changes.join(', ')}`,
            actor: actor.displayName || actor.login,
          }
        : null;
    const hasIncotermPatch =
      body.incotermCode !== undefined || body.incotermPlace !== undefined;

    // BUG-139 (BUG-137 invariant): write-before-cache — persist a DRAFT first,
    // then apply ONLY the changed fields to the live record on success. A
    // failed/no-op write leaves the cache untouched (nothing to revert, nothing
    // to clobber); applying just the patch avoids overwriting a concurrent
    // change to a different field. The handoff fires only after a committed write.
    const written = await this.writeRfqWith(
      this.prismaService,
      {
        ...rfq,
        rfq: { ...rfq.rfq, ...patch },
        timeline: entry ? [entry, ...rfq.timeline] : rfq.timeline,
      },
      { includeIncoterms: hasIncotermPatch, metadataPatch },
    );
    if (written === 0) {
      throw new NotFoundException(
        `RFQ ${rfqId} not found for the current tenant`,
      );
    }

    Object.assign(rfq.rfq, patch);
    if (entry) rfq.timeline.unshift(entry);

    if (handoffTo) {
      void this.handoffsService.createHandoff({
        entityType: 'rfq',
        entityId: rfq.rfq.id,
        entityLabel: rfq.rfq.rfqNo,
        fromUserId: actor.id,
        fromUserName: actor.displayName || actor.login,
        toUserName: handoffTo,
      });
    }
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'rfq.updated',
      entityType: 'rfq',
      entityId: rfqId,
      entityLabel: rfq.rfq.rfqNo,
      detail: { changes },
    });

    return rfq;
  }

  async registerQuotation(rfqId: string, quotation: LinkedQuotationSummary) {
    return this.withRfqWriteLock(rfqId, () =>
      this.registerQuotationLocked(rfqId, quotation),
    );
  }

  private async registerQuotationLocked(
    rfqId: string,
    quotation: LinkedQuotationSummary,
  ) {
    const rfq = await this.getRfqRecord(rfqId);
    const existing = rfq.linkedQuotations.find(
      (item) => item.id === quotation.id,
    );

    if (existing) {
      existing.status = quotation.status;
      existing.currentRevisionNo = quotation.currentRevisionNo;
      existing.quotationNo = quotation.quotationNo;
    } else {
      rfq.linkedQuotations.unshift(quotation);
    }

    rfq.rfq.status = 'quoted';
    rfq.rfq.nextAction =
      'Follow the current quotation revision and customer response.';
    rfq.timeline.unshift({
      at: new Date().toISOString(),
      label: `Quotation ${quotation.quotationNo} linked`,
      actor: 'Sales Manager',
    });

    await this.persistRfq(rfq);
  }

  private buildLinesFromThread(bodyText: string): RfqLine[] {
    const extracted = this.extractQuantityAndUom(bodyText);
    return [
      {
        id: randomUUID(),
        requestedText: bodyText,
        productId: null,
        productName: null,
        quantity: extracted?.quantity ?? null,
        uom: extracted?.uom ?? DEFAULT_UOM_CODE,
        targetPrice: null,
        requestedDueDate: null,
      },
    ];
  }

  private async preflightReviewedIntake(
    command: ReviewedRfqIntakeCommand,
    source: ReviewedRfqIntakeDraft['source'],
    actor: AuthUser,
    client: Prisma.TransactionClient = this.prismaService,
  ): Promise<RfqIntakePreview> {
    const tenantId = this.tenantContext.getTenantId();
    const databaseConnected = this.prismaService.connectionEnabled;
    const issues: RfqIntakeIssue[] = [];
    const draft: ReviewedRfqIntakeDraft = {
      ...command,
      incotermCode: command.incotermCode ?? null,
      incotermPlace: command.incotermPlace ?? null,
      requesterCompanyName: null,
      requesterContactName: null,
      responsibleUserName: null,
      source,
      lines: (command.lines ?? []).map((line) => ({
        ...line,
        productName: null,
      })),
    };

    try {
      Object.assign(
        draft,
        normalizeRfqIncotermPair(command.incotermCode, command.incotermPlace),
      );
    } catch (error) {
      if (!(error instanceof RfqIncotermValidationError)) throw error;
      issues.push(this.issue(error.field, error.code, error.message));
    }

    const companyId = command.requesterCompanyId?.trim();
    let requesterCompanyResolved = false;
    if (!companyId) {
      issues.push(
        this.issue(
          'requesterCompanyId',
          'REQUIRED',
          'Requester company is required',
        ),
      );
    } else if (!UUID_PATTERN.test(companyId)) {
      issues.push(
        this.issue(
          'requesterCompanyId',
          'INVALID_UUID',
          'Requester company id must be a UUID',
        ),
      );
    } else if (!databaseConnected) {
      draft.requesterCompanyId = companyId;
      draft.requesterCompanyName =
        command.requesterCompanyName?.trim() || companyId;
      requesterCompanyResolved = true;
    } else {
      const restrictedCompanyVisibility =
        actor.roles?.some((role) => COMPANY_RESTRICTED_ROLES.has(role)) &&
        !actor.roles?.some((role) => COMPANY_FULL_ACCESS_ROLES.has(role));
      const company = await client.crmCompany.findFirst({
        where: {
          id: companyId,
          tenantId,
          isActive: true,
          ...(restrictedCompanyVisibility ? { managerUserId: actor.id } : {}),
        },
        select: { id: true, displayName: true },
      });
      if (!company) {
        issues.push(
          this.issue(
            'requesterCompanyId',
            'NOT_FOUND_OR_FOREIGN_TENANT',
            'Requester company was not found in the current tenant',
          ),
        );
      } else {
        draft.requesterCompanyId = company.id;
        draft.requesterCompanyName = company.displayName;
        requesterCompanyResolved = true;
      }
    }

    const contactId = command.requesterContactId?.trim();
    if (contactId && requesterCompanyResolved) {
      if (!UUID_PATTERN.test(contactId)) {
        issues.push(
          this.issue(
            'requesterContactId',
            'INVALID_UUID',
            'Requester contact id must be a UUID',
          ),
        );
      } else if (!databaseConnected) {
        draft.requesterContactId = contactId;
        draft.requesterContactName =
          command.requesterContactName?.trim() || contactId;
      } else {
        const contact = await client.crmContact.findFirst({
          where: {
            id: contactId,
            companyId,
            isActive: true,
            company: { tenantId, isActive: true },
          },
          select: { id: true, fullName: true },
        });
        if (!contact) {
          issues.push(
            this.issue(
              'requesterContactId',
              'NOT_FOUND_OR_FOREIGN_TENANT',
              'Requester contact was not found for the selected tenant company',
            ),
          );
        } else {
          draft.requesterContactId = contact.id;
          draft.requesterContactName = contact.fullName;
        }
      }
    }

    const responsibleUserId = command.responsibleUserId?.trim();
    const responsibleRoleCode = command.responsibleRoleCode?.trim();
    if (!responsibleUserId) {
      issues.push(
        this.issue(
          'responsibleUserId',
          'REQUIRED',
          'Responsible user is required',
        ),
      );
    } else if (!UUID_PATTERN.test(responsibleUserId)) {
      issues.push(
        this.issue(
          'responsibleUserId',
          'INVALID_UUID',
          'Responsible user id must be a UUID',
        ),
      );
    } else if (!databaseConnected) {
      draft.responsibleUserId = responsibleUserId;
      draft.responsibleUserName =
        command.responsibleUserName?.trim() ||
        (responsibleUserId === actor.id
          ? actor.displayName
          : responsibleUserId);
    } else {
      const user = await client.authUser.findFirst({
        where: { id: responsibleUserId, tenantId, isActive: true },
        select: { id: true, displayName: true, rolesJson: true },
      });
      if (!user) {
        issues.push(
          this.issue(
            'responsibleUserId',
            'NOT_FOUND_OR_FOREIGN_TENANT',
            'Responsible user was not found in the current tenant',
          ),
        );
      } else {
        draft.responsibleUserId = user.id;
        draft.responsibleUserName = user.displayName;
        if (
          responsibleRoleCode &&
          !this.readRoles(user.rolesJson).includes(responsibleRoleCode)
        ) {
          issues.push(
            this.issue(
              'responsibleRoleCode',
              'ROLE_NOT_ASSIGNED',
              'Responsible role must belong to the responsible user',
            ),
          );
        }
      }
    }
    if (!responsibleRoleCode) {
      issues.push(
        this.issue(
          'responsibleRoleCode',
          'REQUIRED',
          'Responsible role is required',
        ),
      );
    }
    if (!command.nextAction?.trim()) {
      issues.push(
        this.issue('nextAction', 'REQUIRED', 'Next action is required'),
      );
    }
    if (command.notes !== undefined && typeof command.notes !== 'string') {
      issues.push(this.issue('notes', 'INVALID_TYPE', 'Notes must be a string'));
    }
    if (!command.sourceNotes?.trim()) {
      issues.push(
        this.issue('sourceNotes', 'REQUIRED', 'Source notes are required'),
      );
    }
    if (
      command.targetResponseAt &&
      !this.isValidDate(command.targetResponseAt)
    ) {
      issues.push(
        this.issue(
          'targetResponseAt',
          'INVALID_DATE',
          'Target response date is invalid',
        ),
      );
    }

    const waitingContextPresent = Boolean(
      command.waitingPartyType ||
      command.waitingPartyId?.trim() ||
      command.waitingPartyName?.trim() ||
      command.waitingReason?.trim(),
    );
    if (
      waitingContextPresent &&
      !command.waitingReason?.trim() &&
      !(command.waitingPartyType && command.waitingPartyName?.trim())
    ) {
      issues.push(
        this.issue(
          'waitingReason',
          'WAITING_CONTEXT_INCOMPLETE',
          'Waiting work requires a reason or both waiting party type and name',
        ),
      );
    }

    if (!Array.isArray(command.lines) || command.lines.length === 0) {
      issues.push(
        this.issue('lines', 'REQUIRED', 'At least one RFQ line is required'),
      );
    }
    const productRefs: Array<{ index: number; id: string }> = [];
    for (const [index, line] of (command.lines ?? []).entries()) {
      if (!line.requestedText?.trim()) {
        issues.push(
          this.issue(
            `lines[${index}].requestedText`,
            'REQUIRED',
            'Requested text is required',
          ),
        );
      }
      const quantity = normalizeRfqLineQuantity(line.quantity);
      if (!quantity.ok) {
        issues.push(this.issue(`lines[${index}].quantity`, 'POSITIVE_FINITE_REQUIRED', quantity.reason));
      }
      if (!line.uom?.trim()) {
        issues.push(
          this.issue(
            `lines[${index}].uom`,
            'REQUIRED',
            'Unit of measure is required',
          ),
        );
      }
      if (line.requestedDueDate && !this.isValidDate(line.requestedDueDate)) {
        issues.push(
          this.issue(
            `lines[${index}].requestedDueDate`,
            'INVALID_DATE',
            'Requested due date is invalid',
          ),
        );
      }
      if (line.targetPrice) {
        const targetPrice = Number.parseFloat(
          line.targetPrice.replace(/[A-Z\s,]/gi, ''),
        );
        if (!Number.isFinite(targetPrice) || targetPrice < 0) {
          issues.push(
            this.issue(
              `lines[${index}].targetPrice`,
              'NON_NEGATIVE_NUMBER_REQUIRED',
              'Target price must contain a non-negative number',
            ),
          );
        }
      }
      const productId = line.productId?.trim();
      if (!productId) continue;
      if (!UUID_PATTERN.test(productId)) {
        issues.push(
          this.issue(
            `lines[${index}].productId`,
            'INVALID_UUID',
            'Product id must be a UUID',
          ),
        );
        continue;
      }
      productRefs.push({ index, id: productId });
    }
    if (productRefs.length > 0 && !databaseConnected) {
      for (const { index, id } of productRefs) {
        const draftLine = draft.lines[index];
        if (draftLine) {
          draftLine.productId = id;
          draftLine.productName =
            command.lines[index]?.productName?.trim() || id;
        }
      }
    } else if (productRefs.length > 0) {
      const products = await client.catalogProduct.findMany({
        where: {
          id: {
            in: [...new Set(productRefs.map((reference) => reference.id))],
          },
          tenantId,
          isActive: true,
        },
        select: { id: true, defaultName: true },
      });
      const productsById = new Map(
        products.map((product) => [product.id, product]),
      );
      for (const { index, id } of productRefs) {
        const product = productsById.get(id);
        if (!product) {
          issues.push(
            this.issue(
              `lines[${index}].productId`,
              'NOT_FOUND_OR_FOREIGN_TENANT',
              'Product was not found in the current tenant',
            ),
          );
        } else {
          const draftLine = draft.lines[index];
          if (draftLine) {
            draftLine.productId = product.id;
            draftLine.productName = product.defaultName;
          }
        }
      }
    }

    return {
      status: issues.length === 0 ? 'ready' : 'needs_clarification',
      draft,
      issues,
    };
  }

  private issue(field: string, code: string, message: string): RfqIntakeIssue {
    return { field, code, message };
  }

  private assertReadyIntake(preview: RfqIntakePreview): void {
    if (preview.status === 'ready' && preview.issues.length === 0) return;
    throw noIdempotencyEffect(new ConflictException({
      code: 'RFQ_INTAKE_NEEDS_CLARIFICATION',
      message: 'Resolve all RFQ intake issues before confirmation',
      ...preview,
    }));
  }

  private readRoles(value: unknown): string[] {
    return Array.isArray(value)
      ? value.filter((role): role is string => typeof role === 'string')
      : [];
  }

  private preferredSalesRole(roles: string[]): string {
    return (
      ['sales_manager', 'commercial_director', 'director', 'system_admin'].find(
        (role) => roles.includes(role),
      ) ??
      roles[0] ??
      ''
    );
  }

  private extractQuantityAndUom(
    text: string,
  ): { quantity: number; uom: string } | null {
    const matches = text.matchAll(
      /(?<![\p{L}\p{N}_.,+\/⁄−–—×-])(\d+(?:[.,]\d+)?)\s*(pcs?|pieces?|ea|units?|шт\.?|kg|кг|m|м)(?![\p{L}\p{N}_-])/giu,
    );
    const match = matches.next().value;
    if (!match || !matches.next().done) return null;
    const [, quantityText = '', uomText = ''] = match;
    const before = text.slice(0, match.index);
    // Free text has no locale or quantity grammar. Do not infer the last term
    // of a compound value or decide whether a separator groups thousands.
    const compound = /(?:\d(?:[^\S\r\n]*(?:[\/⁄.,+−–—×-]|(?<![\p{L}])(?:to|or|x|х)))?|[~≈<>≤≥+\/⁄−–—×-])[^\S\r\n]*$/iu.test(before);
    const englishQualifier = /\b(?:about|approx(?:imately)?\.?|up to|at least|at most|more than|less than)[^\S\r\n]*$/iu.test(before);
    const russianQualifier = /(?<![\p{L}])(?:около|до|от|примерно|приблизительно|менее|более|свыше|максимум|минимум)[^\S\r\n]*$/iu.test(before);
    const hebrewQualifier = /(?<![\p{L}])(?:כ־?|בערך|עד|לפחות|יותר מ|פחות מ|בין)[^\S\r\n]*$/u.test(before);
    const localeAmbiguous = /^\d{1,3}[.,]\d{3}$/u.test(quantityText) && !/^0+[.,]/u.test(quantityText);
    if (compound || englishQualifier || russianQualifier || hebrewQualifier || localeAmbiguous) return null;
    const quantity = normalizeRfqLineQuantity(quantityText.replace(',', '.'));
    if (!quantity.ok || quantity.value === null) return null;
    const rawUom = uomText.toLowerCase().replace('.', '');
    const uom = [
      'pc',
      'pcs',
      'piece',
      'pieces',
      'ea',
      'unit',
      'units',
      'шт',
    ].includes(rawUom)
      ? 'pcs'
      : ['kg', 'кг'].includes(rawUom)
        ? 'kg'
        : 'm';
    return { quantity: quantity.value, uom };
  }

  private isValidDate(value: string): boolean {
    return Boolean(value.trim()) && Number.isFinite(new Date(value).getTime());
  }

  private createRequestFromDraft(
    draft: ReviewedRfqIntakeDraft,
  ): CreateRfqRequest {
    return {
      requesterCompanyId: draft.requesterCompanyId,
      requesterContactId: draft.requesterContactId,
      requesterCompanyName: draft.requesterCompanyName!,
      requesterContactName: draft.requesterContactName ?? undefined,
      responsibleUserId: draft.responsibleUserId,
      responsibleRoleCode: draft.responsibleRoleCode,
      responsibleUser: draft.responsibleUserName!,
      targetResponseAt: draft.targetResponseAt,
      incotermCode: draft.incotermCode,
      incotermPlace: draft.incotermPlace,
      notes: draft.notes ?? draft.sourceNotes,
      nextAction: draft.nextAction,
      waitingPartyType: draft.waitingPartyType,
      waitingPartyId: draft.waitingPartyId,
      waitingPartyName: draft.waitingPartyName,
      waitingReason: draft.waitingReason,
      lines: draft.lines.map((line) => ({
        requestedText: line.requestedText,
        productId: line.productId,
        productName: line.productName ?? undefined,
        quantity: line.quantity ?? null,
        uom: line.uom,
        targetPrice: line.targetPrice,
        requestedDueDate: line.requestedDueDate,
      })),
    };
  }

  private linesFromReviewedDraft(draft: ReviewedRfqIntakeDraft): RfqLine[] {
    return draft.lines.map((line) => ({
      id: randomUUID(),
      requestedText: line.requestedText.trim(),
      productId: line.productId ?? null,
      productName: line.productName ?? null,
      quantity: line.quantity ?? null,
      uom: line.uom.trim(),
      targetPrice: line.targetPrice ?? null,
      requestedDueDate: line.requestedDueDate ?? null,
    }));
  }

  private async findThreadCapture(threadId: string, client: Prisma.TransactionClient = this.prismaService) {
    if (!this.prismaService.connectionEnabled) return null;
    return client.captureRecord.findFirst({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        OR: [
          { primaryEntityType: 'inbox_thread', primaryEntityId: threadId },
          {
            operationalLinks: {
              some: { entityType: 'inbox_thread', entityId: threadId },
            },
          },
        ],
      },
      select: { id: true, controlledTaskId: true, primaryEntityType: true, primaryEntityId: true },
    });
  }

  private captureActorFromUser(
    actor: AuthUser,
    roleCode: string,
  ): CaptureActor {
    return {
      actorType: 'human',
      actorId: actor.id,
      actorName: actor.displayName || actor.login,
      actorRoleCode: roleCode,
    };
  }

  private async updateControlledTask(
    taskId: string,
    workspace: RfqWorkspace,
    draft: ReviewedRfqIntakeDraft,
    client: Prisma.TransactionClient = this.prismaService,
    actor?: CaptureActor,
  ): Promise<void> {
    const hasWaitingContext = Boolean(
      draft.waitingPartyType ||
      draft.waitingPartyId?.trim() ||
      draft.waitingPartyName?.trim() ||
      draft.waitingReason?.trim(),
    );
    const updated = await client.task.updateMany({
      where: { id: taskId, tenantId: this.tenantContext.getTenantId() },
      data: {
        title: `Review RFQ ${workspace.rfq.rfqNo}`,
        status: hasWaitingContext ? 'waiting' : 'open',
        dueDate: draft.targetResponseAt
          ? new Date(draft.targetResponseAt)
          : null,
        notes: draft.sourceNotes.trim(),
        assigneeId: draft.responsibleUserId,
        assigneeName: draft.responsibleUserName,
        responsibleRoleCode: draft.responsibleRoleCode,
        executorType: 'human',
        executorId: draft.responsibleUserId,
        executorName: draft.responsibleUserName,
        nextAction: draft.nextAction.trim(),
        processKey: 'rfq',
        waitingPartyType: draft.waitingPartyType ?? null,
        waitingPartyId: draft.waitingPartyId?.trim() || null,
        waitingPartyName: draft.waitingPartyName?.trim() || null,
        waitingReason: draft.waitingReason?.trim() || null,
        rfqId: workspace.rfq.id,
        rfqNo: workspace.rfq.rfqNo,
        companyId: workspace.rfq.requesterCompanyId,
        companyName: workspace.rfq.requesterCompanyName,
      },
    });
    if (updated.count !== 1) {
      throw new ConflictException('Controlled RFQ task could not be linked');
    }
    await client.taskEvent.create({
      data: {
        id: randomUUID(),
        tenantId: this.tenantContext.getTenantId(),
        taskId,
        eventType: 'updated',
        actorType: actor?.actorType ?? 'human',
        actorId: actor?.actorId ?? null,
        actorName:
          actor?.actorName ?? draft.responsibleUserName ?? 'RFQ intake',
        actorRoleCode: actor?.actorRoleCode ?? draft.responsibleRoleCode,
        detailJson: {
          source: 'rfq_intake',
          rfqId: workspace.rfq.id,
          rfqNo: workspace.rfq.rfqNo,
          nextAction: draft.nextAction,
        },
      },
    });
  }

  private isUniqueViolation(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002',
    );
  }

  private assertThreadIntakeAccess(
    ownerUserId: string | null | undefined,
    actor: AuthUser,
  ): void {
    if (
      !ownerUserId ||
      ownerUserId === actor.id ||
      actor.permissions?.includes('tasks.oversee')
    ) {
      return;
    }
    throw new ForbiddenException(
      'Inbox thread belongs to another user; tasks.oversee is required',
    );
  }

  private reviewedThreadAuditInput(
    workspace: RfqWorkspace,
    threadId: string,
    sourceSubject: string,
    actor: AuthUser,
  ) {
    return {
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'rfq.created_from_reviewed_thread',
      entityType: 'rfq',
      entityId: workspace.rfq.id,
      entityLabel: workspace.rfq.rfqNo,
      detail: { threadId, sourceSubject },
    };
  }

  private async getRfqRecord(rfqId: string): Promise<RfqRecord> {
    const rfqs = await this.getRfqs();
    const rfq = rfqs.find((entry) => entry.rfq.id === rfqId);

    if (!rfq) {
      throw new NotFoundException('RFQ not found');
    }

    return rfq;
  }

  private async getLinkedCaptureRfq(rfqId: string): Promise<RfqRecord> {
    try {
      return await this.getRfqRecord(rfqId);
    } catch (error) {
      if (
        !(error instanceof NotFoundException) ||
        !this.prismaService.connectionEnabled
      ) {
        throw error;
      }
      this.rfqsByTenant.delete(this.tenantContext.getTenantId());
      return this.getRfqRecord(rfqId);
    }
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.salesRfq.count();

    if (
      !force &&
      process.env.DATABASE_BASELINE_SEED !== 'force' &&
      (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')
    ) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    const requestedSeedProductIds = [
      ...new Set(
        DEFAULT_RFQS.flatMap((entry) =>
          entry.lines.flatMap((line) =>
            line.productId ? [line.productId] : [],
          ),
        ),
      ),
    ];
    const availableSeedProducts =
      await this.prismaService.catalogProduct.findMany({
        where: {
          tenantId,
          id: { in: requestedSeedProductIds },
          isActive: true,
        },
        select: { id: true },
      });
    const availableSeedProductIds = new Set(
      availableSeedProducts.map((product) => product.id),
    );
    for (const entry of DEFAULT_RFQS) {
      const threadRecord = entry.rfq.sourceThreadId
        ? await this.findThreadRecord(entry.rfq.sourceThreadId)
        : null;
      const requesterCompany = await this.prismaService.crmCompany.findFirst({
        where: {
          tenantId,
          isActive: true,
          OR: [
            ...(threadRecord?.requesterCompanyId
              ? [{ id: threadRecord.requesterCompanyId }]
              : []),
            { displayName: entry.rfq.requesterCompanyName },
          ],
        },
        select: { id: true },
      });
      const requesterContact = requesterCompany
        ? await this.prismaService.crmContact.findFirst({
            where: {
              companyId: requesterCompany.id,
              isActive: true,
              company: { tenantId, isActive: true },
              OR: [
                ...(threadRecord?.requesterContactId
                  ? [{ id: threadRecord.requesterContactId }]
                  : []),
                ...(entry.rfq.requesterContactName
                  ? [{ fullName: entry.rfq.requesterContactName }]
                  : []),
              ],
            },
            select: { id: true },
          })
        : null;
      const sourceThreadId = threadRecord ? entry.rfq.sourceThreadId : null;
      const seedLines = entry.lines.map((line, index) => ({
        id: line.id,
        lineNo: index + 1,
        requestedText: line.requestedText,
        productId:
          line.productId && availableSeedProductIds.has(line.productId)
            ? line.productId
            : null,
        productName: line.productName,
        quantity: line.quantity,
        uomCode: line.uom,
        targetPrice: line.targetPrice
          ? Number.parseFloat(line.targetPrice.replace(/[A-Z\s,]/g, ''))
          : null,
        requestedDueDate: line.requestedDueDate
          ? new Date(`${line.requestedDueDate}T00:00:00.000Z`)
          : null,
      }));

      await this.prismaService.salesRfq.upsert({
        where: { id: entry.rfq.id },
        update: {
          rfqNo: entry.rfq.rfqNo,
          sourceThreadId,
          requesterCompanyId: requesterCompany?.id ?? null,
          requesterContactId: requesterContact?.id ?? null,
          dealerCompanyId: null,
          endCustomerCompanyId: null,
          requesterCompanyName: entry.rfq.requesterCompanyName,
          requesterContactName: entry.rfq.requesterContactName,
          dealerCompanyName: entry.rfq.dealerCompanyName,
          endCustomerCompanyName: entry.rfq.endCustomerCompanyName,
          responsibleUserName: entry.rfq.responsibleUser,
          status: entry.rfq.status,
          receivedAt: new Date(entry.rfq.receivedAt),
          targetResponseAt: entry.rfq.targetResponseAt
            ? new Date(entry.rfq.targetResponseAt)
            : null,
          notes: entry.rfq.notes,
          nextAction: entry.rfq.nextAction,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
          linkedQuotationsJson:
            entry.linkedQuotations as unknown as Prisma.InputJsonValue,
          lines: {
            upsert: seedLines.map(({ id, ...line }) => ({
              where: { id },
              update: line,
              create: { id, ...line },
            })),
          },
        },
        create: {
          id: entry.rfq.id,
          tenantId,
          rfqNo: entry.rfq.rfqNo,
          sourceThreadId,
          requesterCompanyId: requesterCompany?.id ?? null,
          requesterContactId: requesterContact?.id ?? null,
          dealerCompanyId: null,
          endCustomerCompanyId: null,
          requesterCompanyName: entry.rfq.requesterCompanyName,
          requesterContactName: entry.rfq.requesterContactName,
          dealerCompanyName: entry.rfq.dealerCompanyName,
          endCustomerCompanyName: entry.rfq.endCustomerCompanyName,
          responsibleUserName: entry.rfq.responsibleUser,
          status: entry.rfq.status,
          receivedAt: new Date(entry.rfq.receivedAt),
          targetResponseAt: entry.rfq.targetResponseAt
            ? new Date(entry.rfq.targetResponseAt)
            : null,
          notes: entry.rfq.notes,
          nextAction: entry.rfq.nextAction,
          timelineJson: entry.timeline as Prisma.InputJsonValue,
          linkedQuotationsJson:
            entry.linkedQuotations as unknown as Prisma.InputJsonValue,
          lines: {
            create: seedLines,
          },
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_RFQS.map((e) => e.rfq.id);
    await this.prismaService.salesRfq.deleteMany({
      where: { id: { in: ids } },
    });
    // Reload the current tenant's bucket via the shared helper (catch-on-failure
    // so a rejected reload is not left cached) and AWAIT it so callers see a fresh
    // cache when clearSeedData resolves.
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  /** Reload the current tenant's in-memory bucket from the DB. */
  async reloadFromDb(): Promise<void> {
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  private async loadFromPrisma(): Promise<RfqRecord[]> {
    const tenantId = this.tenantContext.getTenantId();
    const rfqs = await this.prismaService.salesRfq.findMany({
      where: { tenantId },
      include: {
        lines: {
          orderBy: { lineNo: 'asc' },
        },
        sourceThread: true,
      },
      orderBy: { receivedAt: 'desc' },
    });
    const sourceCaptures = await this.prismaService.captureRecord.findMany({
      where: {
        tenantId,
        primaryEntityType: 'rfq',
        primaryEntityId: { in: rfqs.map((rfq) => rfq.id) },
      },
      select: { id: true, sourceType: true, primaryEntityId: true },
    });
    const sourceCaptureByRfqId = new Map(
      sourceCaptures.map((capture) => [capture.primaryEntityId, capture]),
    );

    return rfqs.map(rfq => this.workspaceFromSavedRfq(rfq, sourceCaptureByRfqId.get(rfq.id)));
  }

  private workspaceFromSavedRfq(
    rfq: Prisma.SalesRfqGetPayload<{ include: { lines: true; sourceThread: true } }>,
    sourceCapture?: { id: string; sourceType: string },
  ): RfqRecord {
    return {
        piiRevision: rfq.piiRevision,
        rfq: {
          participants: rfq.participantsJson as TransactionParticipants | null,
          participantsVersion: rfq.participantsVersion,
          id: rfq.id,
          rfqNo: rfq.rfqNo,
          status: rfq.status as RfqWorkspace['rfq']['status'],
          requesterCompanyId: rfq.requesterCompanyId,
          requesterContactId: rfq.requesterContactId,
          requesterCompanyName: rfq.requesterCompanyName,
          requesterContactName: rfq.requesterContactName,
          responsibleUser: rfq.responsibleUserName,
          assignedPurchaser: rfq.assignedPurchaserName ?? null,
          receivedAt: rfq.receivedAt.toISOString(),
          targetResponseAt: rfq.targetResponseAt?.toISOString() ?? null,
          incotermCode: rfq.incotermCode ?? null,
          incotermPlace: rfq.incotermPlace ?? null,
          linesCount: rfq.lines.length,
          dealerCompanyName: rfq.dealerCompanyName,
          endCustomerCompanyId: rfq.endCustomerCompanyId,
          endCustomerCompanyName: rfq.endCustomerCompanyName,
          sourceThreadId: rfq.sourceThreadId,
          notes: rfq.notes ?? '',
          nextAction: rfq.nextAction ?? '',
        },
        lines: rfq.lines.map((line) => ({
          id: line.id,
          requestedText: line.requestedText,
          productId: line.productId,
          productName: line.productName,
          quantity: line.quantity === null ? null : Number(line.quantity),
          uom: line.uomCode,
          targetPrice:
            line.targetPrice !== null
              ? `USD ${line.targetPrice.toFixed(2)}`
              : null,
          requestedDueDate: line.requestedDueDate
            ? line.requestedDueDate.toISOString().slice(0, 10)
            : null,
        })),
        sourceThread: rfq.sourceThread
          ? {
              id: rfq.sourceThread.id,
              subject: rfq.sourceThread.subject ?? '',
              sourceType: rfq.sourceThread.sourceType,
            }
          : null,
        sourceCapture: sourceCapture
          ? {
              id: sourceCapture.id,
              sourceType: sourceCapture.sourceType,
            }
          : null,
        linkedQuotations:
          (rfq.linkedQuotationsJson as LinkedQuotationSummary[] | null) ?? [],
        timeline: (rfq.timelineJson as RfqWorkspace['timeline'] | null) ?? [],
      };
  }

  // Max-based per-tenant RFQ numbering (BUG-138) — replaces array-length, which
  // reused numbers after deletes/restart and raced under concurrency.
  private nextRfqNo(rfqs: RfqRecord[]): string {
    const year = new Date().getFullYear();
    const prefix = `RFQ-${year}-`;
    let max = 0;
    for (const entry of rfqs) {
      const no = entry.rfq.rfqNo;
      if (!no.startsWith(prefix)) continue;
      const n = parseInt(no.slice(prefix.length), 10);
      if (Number.isFinite(n) && n > max) max = n;
    }
    return `${prefix}${String(max + 1).padStart(4, '0')}`;
  }

  private async insertNewRfq(
    rfq: RfqRecord,
    client?: Prisma.TransactionClient,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      await this.insertRfq(rfq);
      return;
    }
    if (!client) {
      await this.prismaService.$transaction((tx) => this.insertNewRfq(rfq, tx));
      return;
    }
    const tenantId = this.tenantContext.getTenantId();
    const lockKey = `${tenantId}:rfq-number`;
    await client.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0::bigint))`,
    );
    const year = new Date().getFullYear();
    const prefix = `RFQ-${year}-`;
    const rows = await client.salesRfq.findMany({
      where: { tenantId, rfqNo: { startsWith: prefix } },
      select: { rfqNo: true },
    });
    const max = rows.reduce((current, row) => {
      const value = Number.parseInt(row.rfqNo.slice(prefix.length), 10);
      return Number.isFinite(value) ? Math.max(current, value) : current;
    }, 0);
    rfq.rfq.rfqNo = `${prefix}${String(max + 1).padStart(4, '0')}`;
    await this.insertRfq(rfq, client);
  }

  // INSERT a brand-new RFQ into the DB (used by createFromThread)
  private async insertRfq(
    rfq: RfqRecord,
    client: Prisma.TransactionClient = this.prismaService,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;

    const tenantId = this.tenantContext.getTenantId();
    // sourceThreadId must be a valid UUID (old threads used non-UUID IDs)
    const sourceThreadId =
      rfq.rfq.sourceThreadId && UUID_PATTERN.test(rfq.rfq.sourceThreadId)
        ? rfq.rfq.sourceThreadId
        : null;

    await client.salesRfq.create({
      data: {
        id: rfq.rfq.id,
        tenantId,
        rfqNo: rfq.rfq.rfqNo,
        status: rfq.rfq.status,
        requesterCompanyId: rfq.rfq.requesterCompanyId,
        requesterContactId: rfq.rfq.requesterContactId,
        requesterCompanyName: rfq.rfq.requesterCompanyName,
        requesterContactName: rfq.rfq.requesterContactName ?? null,
        responsibleUserName: rfq.rfq.responsibleUser ?? 'Sales Manager',
        receivedAt: new Date(rfq.rfq.receivedAt),
        targetResponseAt: rfq.rfq.targetResponseAt
          ? new Date(rfq.rfq.targetResponseAt)
          : null,
        incotermCode: rfq.rfq.incotermCode,
        incotermPlace: rfq.rfq.incotermPlace,
        sourceThreadId,
        notes: rfq.rfq.notes ?? null,
        nextAction: rfq.rfq.nextAction ?? null,
        timelineJson: rfq.timeline as Prisma.InputJsonValue,
        linkedQuotationsJson:
          rfq.linkedQuotations as unknown as Prisma.InputJsonValue,
        lines: {
          create: rfq.lines.map((line, index) => ({
            id: UUID_PATTERN.test(line.id) ? line.id : randomUUID(),
            lineNo: index + 1,
            requestedText: line.requestedText,
            productId: line.productId ?? null,
            productName: line.productName ?? null,
            quantity: line.quantity ?? null,
            uomCode: line.uom,
            targetPrice: line.targetPrice
              ? Number.parseFloat(line.targetPrice.replace(/[A-Z\s,]/g, ''))
              : null,
            requestedDueDate: line.requestedDueDate
              ? new Date(`${line.requestedDueDate}T00:00:00.000Z`)
              : null,
          })),
        },
      },
    });
  }

  // UPDATE an existing RFQ in the DB (used after status/quotation changes)
  private async persistRfq(rfq: RfqRecord): Promise<void> {
    try {
      await this.writeRfqWith(this.prismaService, rfq);
    } catch (err) {
      this.logger.error(
        `Failed to persist RFQ ${rfq.rfq.rfqNo}: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // BUG-168: client-injectable core write. Accepts the root PrismaService or an
  // interactive-transaction client so the RFQ's "quotation linked" update can
  // commit atomically with the quotation INSERT it stems from (createFromRfq).
  // Returns the number of rows written (updateMany count). The conversion
  // link-write below uses it to detect a silent no-op (count 0 → the RFQ row is
  // missing for this tenant) and roll the transaction back rather than commit a
  // half-done link (BUG-168).
  private async writeRfqWith(
    client: Prisma.TransactionClient,
    rfq: RfqRecord,
    options: {
      includeIncoterms?: boolean;
      metadataPatch?: Pick<
        Partial<RfqRecord['rfq']>,
        'dealerCompanyName' | 'endCustomerCompanyName'
      >;
    } = {},
  ): Promise<number> {
    if (!this.prismaService.connectionEnabled) {
      return 1;
    }
    // Tenant-scoped update (BUG-131/U1): updateMany affects 0 rows for a
    // foreign id, so a tenant can never persist onto another tenant's RFQ row.
    const res = await client.salesRfq.updateMany({
      where: { id: rfq.rfq.id, tenantId: this.tenantContext.getTenantId(), piiRevision: rfq.piiRevision ?? 0, participantsVersion: rfq.rfq.participantsVersion ?? 0 },
      data: {
        status: rfq.rfq.status,
        responsibleUserName: rfq.rfq.responsibleUser,
        assignedPurchaserName: rfq.rfq.assignedPurchaser,
        targetResponseAt: rfq.rfq.targetResponseAt
          ? new Date(rfq.rfq.targetResponseAt)
          : null,
        // Status/quotation snapshots may be stale relative to an explicit
        // Incoterm PATCH, so generic writes must not rewrite this pair.
        ...(options.includeIncoterms
          ? {
              incotermCode: rfq.rfq.incotermCode,
              incotermPlace: rfq.rfq.incotermPlace,
            }
          : {}),
        // Only an intentional metadata PATCH may write these display names.
        // Generic status/conversion snapshots must preserve fresh metadata.
        ...options.metadataPatch,
        notes: rfq.rfq.notes,
        nextAction: rfq.rfq.nextAction,
        linkedQuotationsJson:
          rfq.linkedQuotations as unknown as Prisma.InputJsonValue,
        timelineJson: rfq.timeline as Prisma.InputJsonValue,
      },
    });
    return res.count;
  }

  async getManualQuotationRfq(rfqId: string, requesterCompanyId?: string) {
    const { rfq } = await this.getRfqRecord(rfqId);
    this.validateManualQuotationRfq(rfq, requesterCompanyId);
    return rfq;
  }

  private validateManualQuotationRfq(
    rfq: { status: string; requesterCompanyId: string | null },
    requesterCompanyId?: string,
  ): void {
    if (
      ['converted', 'lost', 'closed', 'cancelled'].includes(rfq.status) ||
      !rfq.requesterCompanyId
    ) {
      throw new ConflictException(
        'RFQ is terminal or has no resolved requester company',
      );
    }
    if (
      typeof requesterCompanyId !== 'string' ||
      !requesterCompanyId.trim() ||
      requesterCompanyId !== rfq.requesterCompanyId
    ) {
      throw new BadRequestException(
        'requesterCompanyId must match the linked RFQ customer',
      );
    }
  }

  /** Caller holds the RFQ write queue until commit and both cache updates. */
  async persistManualQuotationLinkTx(
    tx: Prisma.TransactionClient | undefined,
    rfqId: string,
    requesterCompanyId: string | undefined,
    quotation: LinkedQuotationSummary,
    at: string,
    actor: string,
  ) {
    const cached = tx ? null : await this.getRfqRecord(rfqId);
    // The ordinary manual writer and reviewed writer share this database lock.
    // Lock before reading the JSON arrays so a concurrent link cannot be lost.
    if (tx) await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE "tenantId"=${this.tenantContext.getTenantId()} AND id=${rfqId}::uuid FOR UPDATE`;
    const saved = tx
      ? await tx.salesRfq.findFirst({
          where: { id: rfqId, tenantId: this.tenantContext.getTenantId() },
          select: {
            rfqNo: true,
            status: true,
            requesterCompanyId: true,
            linkedQuotationsJson: true,
            timelineJson: true,
          },
        })
      : {
          ...cached!.rfq,
          linkedQuotationsJson: cached!.linkedQuotations,
          timelineJson: cached!.timeline,
        };
    if (!saved)
      throw new NotFoundException('RFQ not found for the current tenant');
    this.validateManualQuotationRfq(saved, requesterCompanyId);
    const linkedQuotations = [
      quotation,
      ...((saved.linkedQuotationsJson as unknown as
        | LinkedQuotationSummary[]
        | null) ?? []),
    ];
    const timeline = [
      { at, label: `Quotation ${quotation.quotationNo} linked`, actor },
      ...((saved.timelineJson as unknown as RfqWorkspace['timeline'] | null) ??
        []),
    ];
    if (tx) {
      const written = await tx.salesRfq.updateMany({
        where: { id: rfqId, tenantId: this.tenantContext.getTenantId() },
        data: {
          linkedQuotationsJson:
            linkedQuotations as unknown as Prisma.InputJsonValue,
          timelineJson: timeline as Prisma.InputJsonValue,
        },
      });
      if (written.count === 0)
        throw new NotFoundException('RFQ not found for the current tenant');
    }
    return { rfqNo: saved.rfqNo, linkedQuotations, timeline };
  }

  async applyManualQuotationLinkToCache(
    rfqId: string,
    association: {
      linkedQuotations: LinkedQuotationSummary[];
      timeline: RfqWorkspace['timeline'];
    },
  ): Promise<void> {
    const cached = await this.getRfqRecord(rfqId);
    cached.linkedQuotations = association.linkedQuotations;
    cached.timeline = association.timeline;
  }

  // BUG-168: tx-aware half of the rfq→quotation link. Builds a patched clone of
  // the RFQ (link update-or-insert + status='quoted' + nextAction + timeline) and
  // writes it via the caller's transaction client, WITHOUT mutating the cache —
  // the caller applies the identical patch via applyQuotationLinkToCache only
  // after the tx commits, so a rollback never leaves the cache ahead of the DB.
  async persistQuotationLinkTx(
    tx: Prisma.TransactionClient,
    rfqId: string,
    quotation: LinkedQuotationSummary,
    at: string,
  ): Promise<void> {
    const rfq = await this.getRfqRecord(rfqId);
    const linked = [...rfq.linkedQuotations];
    const idx = linked.findIndex((item) => item.id === quotation.id);
    if (idx >= 0) {
      linked[idx] = { ...linked[idx], ...quotation };
    } else {
      linked.unshift(quotation);
    }
    const patched: RfqRecord = {
      ...rfq,
      rfq: {
        ...rfq.rfq,
        status: 'quoted',
        nextAction:
          'Follow the current quotation revision and customer response.',
      },
      linkedQuotations: linked,
      timeline: [
        {
          at,
          label: `Quotation ${quotation.quotationNo} linked`,
          actor: 'Sales Manager',
        },
        ...rfq.timeline,
      ],
    };
    const written = await this.writeRfqWith(tx, patched);
    // BUG-168: a 0-row UPDATE means the RFQ row is missing for this tenant —
    // committing now would leave the quotation linked to an RFQ that never
    // recorded the link. Throw so the whole transaction rolls back.
    if (written === 0) {
      throw new Error(
        `RFQ ${rfqId} not found for the current tenant — quotation conversion rolled back to avoid a silent no-op link write.`,
      );
    }
  }

  // BUG-168: in-memory half — apply the same link patch to the cached RFQ after
  // the conversion transaction commits (same `at` timestamp). Best-effort: a
  // no-op if the RFQ isn't in this tenant's cache.
  async applyQuotationLinkToCache(
    rfqId: string,
    quotation: LinkedQuotationSummary,
    at: string,
  ): Promise<void> {
    let rfq: RfqRecord;
    try {
      rfq = await this.getRfqRecord(rfqId);
    } catch {
      return;
    }
    const existing = rfq.linkedQuotations.find(
      (item) => item.id === quotation.id,
    );
    if (existing) {
      existing.status = quotation.status;
      existing.currentRevisionNo = quotation.currentRevisionNo;
      existing.quotationNo = quotation.quotationNo;
    } else {
      rfq.linkedQuotations.unshift(quotation);
    }
    rfq.rfq.status = 'quoted';
    rfq.rfq.nextAction =
      'Follow the current quotation revision and customer response.';
    rfq.timeline.unshift({
      at,
      label: `Quotation ${quotation.quotationNo} linked`,
      actor: 'Sales Manager',
    });
  }

  private async findThreadRecord(threadId: string) {
    try {
      return await this.inboxService.getThreadRecordInternal(threadId);
    } catch {
      return null;
    }
  }
}
