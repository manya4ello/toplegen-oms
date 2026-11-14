import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { hashCommunicationValue } from './communication-codec';
import { CommunicationDraftWorkflow } from './communication-draft.workflow';
import { CommunicationPolicyService } from './communication-policy.service';
import {
  CommunicationTransportError,
  CommunicationTransportGateway,
  assertCommunicationDatabase,
} from './communication-transport.gateway';
import type {
  CommunicationChannel,
  ComposeOperationalEmailInput,
  ComposeOperationalEmailResult,
  CommunicationRiskLevel,
  CommunicationSendResult,
  CreateCommunicationDraftInput,
  SendCommunicationInput,
} from './communication.types';
import {
  COMMUNICATION_CHANNELS,
} from './communication.types';
import { OperationalEmailWorkflow } from './operational-email.workflow';

type Tx = Prisma.TransactionClient;

@Injectable()
export class CommunicationService {
  private readonly drafts: CommunicationDraftWorkflow;
  private readonly operationalEmail: OperationalEmailWorkflow;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly policies: CommunicationPolicyService,
    private readonly transport: CommunicationTransportGateway,
    private readonly audit: AuditService,
  ) {
    this.drafts = new CommunicationDraftWorkflow(
      prisma,
      tenantContext,
      policies,
      audit,
    );
    this.operationalEmail = new OperationalEmailWorkflow(
      prisma,
      tenantContext,
      policies,
      this.drafts,
      (threadId, input, actor, idempotencyKey) =>
        this.send(threadId, input, actor, idempotencyKey),
    );
  }

  async createDraft(
    threadId: string,
    input: CreateCommunicationDraftInput,
    actor: AuthUser,
    operation?: { draftId: string; requestHash: string; operationKeyHash: string },
  ) {
    return this.drafts.create(threadId, input, actor, operation);
  }

  async approveDraft(
    threadId: string,
    draftId: string,
    expectedRevision: number,
    actor: AuthUser,
  ) {
    return this.drafts.approve(threadId, draftId, expectedRevision, actor);
  }

  async updateDraft(
    threadId: string,
    draftId: string,
    expectedRevision: number,
    bodyValue: string,
    actor: AuthUser,
  ) {
    return this.drafts.update(
      threadId,
      draftId,
      expectedRevision,
      bodyValue,
      actor,
    );
  }

  async listEmailIdentities(actor: AuthUser) {
    this.assertActor(actor);
    return this.transport.listEmailIdentities(actor);
  }

  async composeOperationalEmail(
    input: ComposeOperationalEmailInput,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<ComposeOperationalEmailResult> {
    return this.operationalEmail.compose(input, actor, idempotencyKey);
  }

  async prepareAiEmailDraft(input: ComposeOperationalEmailInput, actor: AuthUser, tx: Tx, threadId?: string, riskLevel: CommunicationRiskLevel = 'normal') {
    return this.operationalEmail.prepareAiDraft(input, actor, tx, threadId, riskLevel);
  }

  async send(
    threadId: string,
    input: SendCommunicationInput,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<CommunicationSendResult> {
    assertCommunicationDatabase(this.prisma);
    this.assertActor(actor);
    this.assertUuid(threadId, 'threadId');
    this.assertChannel(input.channel);
    const operationKey = this.idempotencyKey(idempotencyKey);
    const operationKeyHash = hashCommunicationValue(operationKey);
    const bodyText = this.body(input.text);
    const thread = await this.loadThread(threadId);
    const riskLevel = this.risk(thread.riskLevel);
    const recipient = this.resolveRecipient(thread, input.channel, input.recipient);
    const requestHash = hashCommunicationValue(
      stableStringify({
        threadId,
        channel: input.channel,
        recipient,
        senderIdentityId: input.senderIdentityId ?? null,
        bodyText,
        draftId: input.draftId ?? null,
        draftRevision: input.expectedDraftRevision ?? null,
        operationalLinks: this.normalizeLinks(input.operationalLinks ?? []),
      }),
    );

    const replay = await this.findReplay(actor.id, operationKeyHash, requestHash);
    if (replay) return replay;

    const policy = await this.policies.resolve(actor, input.channel, 'reply', riskLevel);
    if (policy.autonomyMode === 'read_only') {
      throw new ForbiddenException({
        code: 'COMMUNICATION_POLICY_READ_ONLY',
        message: 'The configured role/channel/risk policy is read-only',
      });
    }
    if (policy.autonomyMode === 'draft_only') {
      throw new ForbiddenException({
        code: 'COMMUNICATION_POLICY_DRAFT_ONLY',
        message: 'The configured role/channel/risk policy allows drafts but not external sending',
      });
    }

    const draft = input.draftId
      ? await this.loadDraft(threadId, input.draftId)
      : null;
    this.assertDraftBoundary(draft, input, bodyText, policy.autonomyMode);

    let prepared;
    try {
      prepared = await this.transport.prepare({
        channel: input.channel,
        recipient,
        senderIdentityId: input.senderIdentityId,
        actor,
      });
    } catch (error) {
      const transportError = this.transportError(error);
      const failed = await this.reserveFailure({
        thread,
        draft,
        actor,
        input,
        bodyText,
        recipient,
        policyId: policy.id,
        autonomyMode: policy.autonomyMode,
        operationKeyHash,
        requestHash,
        error: transportError,
      });
      throw new ConflictException({
        code: transportError.code,
        message: transportError.message,
        state: failed.state,
        messageId: failed.messageId,
      });
    }

    const reserved = await this.reserveSend({
      thread,
      draft,
      actor,
      input,
      bodyText,
      prepared,
      policyId: policy.id,
      autonomyMode: policy.autonomyMode,
      operationKeyHash,
      requestHash,
    });
    if ('replayed' in reserved) return reserved;

    const rfcMessageId = `<communication-${reserved.messageId}@${this.messageDomain()}>`;
    try {
      const evidence = await this.transport.send({
        prepared,
        actor,
        subject: thread.subject?.trim() || 'Toplegen operational message',
        bodyText,
        rfcMessageId,
      });
      return await this.finalizeSent(
        reserved.messageId,
        reserved.attemptId,
        evidence.providerMessageId,
        actor,
        thread,
        input.channel,
        recipient,
      );
    } catch (error) {
      const transportError = this.transportError(error);
      const failed = await this.finalizeFailure(
        reserved.messageId,
        reserved.attemptId,
        transportError,
        actor,
        thread,
        input.channel,
        recipient,
      );
      throw new ServiceUnavailableException({
        code: transportError.code,
        message: transportError.message,
        state: failed.state,
        messageId: failed.messageId,
        retrySafe: transportError.kind === 'before_submission',
      });
    }
  }

  async getThreadState(threadId: string) {
    assertCommunicationDatabase(this.prisma);
    this.assertUuid(threadId, 'threadId');
    await this.loadThread(threadId);
    const tenantId = this.tenantContext.getTenantId();
    const [transports, drafts, attempts] = await Promise.all([
      this.prisma.communicationTransportBinding.findMany({
        where: { tenantId, threadId },
        orderBy: [{ isActive: 'desc' }, { updatedAt: 'desc' }],
      }),
      this.prisma.salesIntakeMessage.findMany({
        where: { threadId, direction: 'draft' },
        orderBy: { receivedAt: 'desc' },
      }),
      this.prisma.communicationDeliveryAttempt.findMany({
        where: { tenantId, threadId },
        orderBy: { createdAt: 'desc' },
        take: 50,
      }),
    ]);
    return {
      transports: transports.map((transport) => ({
        id: transport.id,
        channel: transport.channel,
        connectorId: transport.connectorId,
        externalThreadRef: transport.externalThreadRef,
        label: transport.label,
        isActive: transport.isActive,
        disabledAt: transport.disabledAt?.toISOString() ?? null,
      })),
      drafts: drafts.map((draft) => this.drafts.toResponse(draft)),
      attempts: attempts.map((attempt) => ({
        id: attempt.id,
        messageId: attempt.messageId,
        attemptNo: attempt.attemptNo,
        retryCount: attempt.retryCount,
        status: attempt.status,
        channel: attempt.channel,
        recipient: attempt.recipient,
        senderIdentityId: attempt.senderIdentityId,
        providerMessageId: attempt.providerMessageId,
        failureCode: attempt.failureCode,
        failureDetail: attempt.failureDetail,
        createdAt: attempt.createdAt.toISOString(),
        finishedAt: attempt.finishedAt?.toISOString() ?? null,
      })),
    };
  }

  async disableTransport(id: string, actor: AuthUser) {
    this.assertActor(actor);
    this.assertUuid(id, 'transportId');
    const tenantId = this.tenantContext.getTenantId();
    const auditEvent = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.communicationTransportBinding.updateMany({
        where: { id, tenantId, isActive: true },
        data: { isActive: false, disabledAt: new Date() },
      });
      if (updated.count !== 1) {
        throw new NotFoundException('Active communication transport not found');
      }
      return this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'communication.transport_disabled',
          entityType: 'communication_transport',
          entityId: id,
          detail: { transportId: id },
        },
        randomUUID(),
        tx,
      );
    });
    this.audit.rememberEvent(auditEvent);
    return { ok: true };
  }

  private async reserveSend(input: {
    thread: Awaited<ReturnType<CommunicationService['loadThread']>>;
    draft: Awaited<ReturnType<CommunicationService['loadDraft']>> | null;
    actor: AuthUser;
    input: SendCommunicationInput;
    bodyText: string;
    prepared: Awaited<ReturnType<CommunicationTransportGateway['prepare']>>;
    policyId: string | null;
    autonomyMode: string;
    operationKeyHash: string;
    requestHash: string;
  }): Promise<{ messageId: string; attemptId: string } | CommunicationSendResult> {
    const tenantId = this.tenantContext.getTenantId();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `${tenantId}:communication:${input.actor.id}:${input.operationKeyHash}`);
      const existing = await tx.communicationDeliveryAttempt.findUnique({
        where: {
          tenantId_actorUserId_operationKeyHash: {
            tenantId,
            actorUserId: input.actor.id,
            operationKeyHash: input.operationKeyHash,
          },
        },
        include: { message: true },
      });
      if (existing) return this.replayFromAttempt(existing, input.requestHash);

      const messageId = input.draft?.id ?? randomUUID();
      const attemptNo = input.draft
        ? (await tx.communicationDeliveryAttempt.count({ where: { messageId } })) + 1
        : 1;
      const messageData = {
        direction: 'outgoing',
        senderText: input.actor.displayName,
        bodyText: input.bodyText,
        channel: input.input.channel,
        connectorId: input.prepared.connectorId,
        channelId: input.prepared.recipient,
        contentType: 'text',
        state: 'sending',
        riskLevel: this.risk(input.thread.riskLevel),
        autonomyMode: input.autonomyMode,
        policyId: input.policyId,
        editorUserId: input.actor.id,
        editorLogin: input.actor.login,
        senderUserId: input.actor.id,
        senderLogin: input.actor.login,
        senderIdentityId: input.prepared.senderIdentityId,
        failureCode: null,
        failureDetail: null,
      } as const;
      if (input.draft) {
        const updated = await tx.salesIntakeMessage.updateMany({
          where: {
            id: input.draft.id,
            threadId: input.thread.id,
            revision: input.draft.revision,
            direction: 'draft',
          },
          data: {
            ...messageData,
            revision: { increment: 1 },
          },
        });
        if (updated.count !== 1) throw new ConflictException('Communication draft changed before send');
      } else {
        await tx.salesIntakeMessage.create({
          data: {
            id: messageId,
            threadId: input.thread.id,
            receivedAt: new Date(),
            preparerType: 'human',
            preparerUserId: input.actor.id,
            preparerLogin: input.actor.login,
            ...messageData,
          },
        });
      }
      const attemptId = randomUUID();
      await tx.communicationDeliveryAttempt.create({
        data: {
          id: attemptId,
          tenantId,
          threadId: input.thread.id,
          messageId,
          actorUserId: input.actor.id,
          operationKeyHash: input.operationKeyHash,
          requestHash: input.requestHash,
          attemptNo,
          status: 'sending',
          channel: input.input.channel,
          connectorId: input.prepared.connectorId,
          recipient: input.prepared.recipient,
          senderIdentityId: input.prepared.senderIdentityId,
          senderIdentityVersion: input.prepared.emailIdentity?.version ?? null,
          senderIdentityFingerprint:
            input.prepared.emailIdentity?.fingerprint ?? null,
          senderOwnership: input.prepared.emailIdentity?.ownership ?? null,
          senderAuthorizationVersion:
            input.prepared.emailIdentity?.authorizationVersion ?? null,
          senderAuthorizationFingerprint:
            input.prepared.emailIdentity?.authorizationFingerprint ?? null,
        },
      });
      await this.upsertTransport(
        tx,
        tenantId,
        input.thread.id,
        input.input.channel,
        input.prepared.connectorId,
        input.prepared.recipient,
      );
      await this.createLinks(
        tx,
        tenantId,
        messageId,
        input.thread,
        input.input.operationalLinks ?? [],
      );
      return { messageId, attemptId };
    });
    return outcome;
  }

  private async reserveFailure(input: {
    thread: Awaited<ReturnType<CommunicationService['loadThread']>>;
    draft: Awaited<ReturnType<CommunicationService['loadDraft']>> | null;
    actor: AuthUser;
    input: SendCommunicationInput;
    bodyText: string;
    recipient: string;
    policyId: string | null;
    autonomyMode: string;
    operationKeyHash: string;
    requestHash: string;
    error: CommunicationTransportError;
  }): Promise<CommunicationSendResult> {
    const tenantId = this.tenantContext.getTenantId();
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `${tenantId}:communication:${input.actor.id}:${input.operationKeyHash}`);
      const existing = await tx.communicationDeliveryAttempt.findUnique({
        where: {
          tenantId_actorUserId_operationKeyHash: {
            tenantId,
            actorUserId: input.actor.id,
            operationKeyHash: input.operationKeyHash,
          },
        },
        include: { message: true },
      });
      if (existing) return this.replayFromAttempt(existing, input.requestHash);
      const messageId = input.draft?.id ?? randomUUID();
      const attemptNo = input.draft
        ? (await tx.communicationDeliveryAttempt.count({ where: { messageId } })) + 1
        : 1;
      const data = {
        senderText: input.actor.displayName,
        bodyText: input.bodyText,
        channel: input.input.channel,
        channelId: input.recipient,
        contentType: 'text',
        state: 'failed_before_send',
        riskLevel: this.risk(input.thread.riskLevel),
        autonomyMode: input.autonomyMode,
        policyId: input.policyId,
        editorUserId: input.actor.id,
        editorLogin: input.actor.login,
        senderUserId: input.actor.id,
        senderLogin: input.actor.login,
        senderIdentityId: input.input.senderIdentityId ?? null,
        failureCode: input.error.code,
        failureDetail: input.error.message,
      } as const;
      if (input.draft) {
        const updated = await tx.salesIntakeMessage.updateMany({
          where: {
            id: messageId,
            threadId: input.thread.id,
            revision: input.draft.revision,
            direction: 'draft',
          },
          data: {
            ...data,
            revision: { increment: 1 },
          },
        });
        if (updated.count !== 1) {
          throw new ConflictException('Communication draft changed before delivery reservation');
        }
      } else {
        await tx.salesIntakeMessage.create({
          data: {
            id: messageId,
            threadId: input.thread.id,
            direction: 'outgoing',
            receivedAt: new Date(),
            preparerType: 'human',
            preparerUserId: input.actor.id,
            preparerLogin: input.actor.login,
            ...data,
          },
        });
      }
      const attemptId = randomUUID();
      await tx.communicationDeliveryAttempt.create({
        data: {
          id: attemptId,
          tenantId,
          threadId: input.thread.id,
          messageId,
          actorUserId: input.actor.id,
          operationKeyHash: input.operationKeyHash,
          requestHash: input.requestHash,
          attemptNo,
          status: 'failed_before_send',
          channel: input.input.channel,
          recipient: input.recipient,
          senderIdentityId: input.input.senderIdentityId ?? null,
          failureCode: input.error.code,
          failureDetail: input.error.message,
          finishedAt: new Date(),
        },
      });
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: input.actor.id,
          actorLogin: input.actor.login,
          action: 'communication.delivery_failed',
          entityType: 'inbox_thread',
          entityId: input.thread.id,
          entityLabel: input.thread.subject ?? input.thread.id,
          detail: {
            messageId,
            attemptId,
            channel: input.input.channel,
            recipient: input.recipient,
            state: 'failed_before_send',
            failureCode: input.error.code,
          },
        },
        randomUUID(),
        tx,
      );
      return {
        result: {
          messageId,
          threadId: input.thread.id,
          channel: input.input.channel,
          state: 'failed_before_send' as const,
          recipient: input.recipient,
          providerMessageId: null,
          replayed: false,
          sentAt: null,
        },
        auditEvent,
      };
    });
    if ('auditEvent' in outcome) {
      this.audit.rememberEvent(outcome.auditEvent);
      return outcome.result;
    }
    return outcome;
  }

  private async finalizeSent(
    messageId: string,
    attemptId: string,
    providerMessageId: string | null,
    actor: AuthUser,
    thread: Awaited<ReturnType<CommunicationService['loadThread']>>,
    channel: CommunicationChannel,
    recipient: string,
  ): Promise<CommunicationSendResult> {
    const now = new Date();
    const auditEvent = await this.prisma.$transaction(async (tx) => {
      await tx.salesIntakeMessage.update({
        where: { id: messageId },
        data: { state: 'sent', providerMessageId, sentAt: now },
      });
      await tx.communicationDeliveryAttempt.update({
        where: { id: attemptId },
        data: { status: 'sent', providerMessageId, finishedAt: now },
      });
      await tx.salesIntakeThread.update({
        where: { id: thread.id },
        data: { latestMessagePreview: (await tx.salesIntakeMessage.findUniqueOrThrow({ where: { id: messageId } })).bodyText.slice(0, 200) },
      });
      return this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'communication.sent',
          entityType: 'inbox_thread',
          entityId: thread.id,
          entityLabel: thread.subject ?? thread.id,
          detail: { messageId, attemptId, channel, recipient, providerMessageId },
        },
        randomUUID(),
        tx,
      );
    });
    this.audit.rememberEvent(auditEvent);
    return {
      messageId,
      threadId: thread.id,
      channel,
      state: 'sent',
      recipient,
      providerMessageId,
      replayed: false,
      sentAt: now.toISOString(),
    };
  }

  private async finalizeFailure(
    messageId: string,
    attemptId: string,
    error: CommunicationTransportError,
    actor: AuthUser,
    thread: Awaited<ReturnType<CommunicationService['loadThread']>>,
    channel: CommunicationChannel,
    recipient: string,
  ): Promise<CommunicationSendResult> {
    const state = error.kind === 'before_submission' ? 'failed_before_send' : 'outcome_unknown';
    const now = new Date();
    const auditEvent = await this.prisma.$transaction(async (tx) => {
      await tx.salesIntakeMessage.update({
        where: { id: messageId },
        data: { state, failureCode: error.code, failureDetail: error.message },
      });
      await tx.communicationDeliveryAttempt.update({
        where: { id: attemptId },
        data: { status: state, failureCode: error.code, failureDetail: error.message, finishedAt: now },
      });
      return this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'communication.delivery_failed',
          entityType: 'inbox_thread',
          entityId: thread.id,
          entityLabel: thread.subject ?? thread.id,
          detail: { messageId, attemptId, channel, recipient, state, failureCode: error.code },
        },
        randomUUID(),
        tx,
      );
    });
    this.audit.rememberEvent(auditEvent);
    return {
      messageId,
      threadId: thread.id,
      channel,
      state,
      recipient,
      providerMessageId: null,
      replayed: false,
      sentAt: null,
    };
  }

  private async findReplay(
    actorUserId: string,
    operationKeyHash: string,
    requestHash: string,
  ): Promise<CommunicationSendResult | null> {
    const existing = await this.prisma.communicationDeliveryAttempt.findUnique({
      where: {
        tenantId_actorUserId_operationKeyHash: {
          tenantId: this.tenantContext.getTenantId(),
          actorUserId,
          operationKeyHash,
        },
      },
      include: { message: true },
    });
    return existing ? this.replayFromAttempt(existing, requestHash) : null;
  }

  private replayFromAttempt(
    attempt: {
      requestHash: string;
      status: string;
      threadId: string;
      channel: string;
      recipient: string;
      providerMessageId: string | null;
      message: { id: string; sentAt: Date | null };
    },
    requestHash: string,
  ): CommunicationSendResult {
    if (attempt.requestHash !== requestHash) {
      throw new ConflictException({
        code: 'COMMUNICATION_IDEMPOTENCY_CONFLICT',
        message: 'Idempotency key was already used with a different request',
      });
    }
    if (attempt.status === 'sending') {
      throw new ConflictException({
        code: 'COMMUNICATION_SEND_IN_PROGRESS',
        message: 'The communication send is already in progress',
        messageId: attempt.message.id,
      });
    }
    return {
      messageId: attempt.message.id,
      threadId: attempt.threadId,
      channel: attempt.channel as CommunicationChannel,
      state: attempt.status as CommunicationSendResult['state'],
      recipient: attempt.recipient,
      providerMessageId: attempt.providerMessageId,
      replayed: true,
      sentAt: attempt.message.sentAt?.toISOString() ?? null,
    };
  }

  private assertDraftBoundary(
    draft: Awaited<ReturnType<CommunicationService['loadDraft']>> | null,
    input: SendCommunicationInput,
    bodyText: string,
    autonomyMode: string,
  ): void {
    if (!draft) {
      if (autonomyMode === 'approval_required') {
        throw new ConflictException({
          code: 'COMMUNICATION_APPROVAL_REQUIRED',
          message: 'This role/channel/risk policy requires an approved draft',
        });
      }
      return;
    }
    if (input.expectedDraftRevision !== draft.revision) {
      throw new ConflictException({
        code: 'COMMUNICATION_DRAFT_STALE',
        message: 'Draft revision changed before send',
        currentRevision: draft.revision,
      });
    }
    const approvalRequired =
      autonomyMode === 'approval_required' || draft.autonomyMode === 'approval_required';
    if (approvalRequired && draft.state !== 'approved') {
      throw new ConflictException({
        code: 'COMMUNICATION_APPROVAL_REQUIRED',
        message: 'The exact current draft requires approval before send',
      });
    }
    if (draft.state === 'approved' && bodyText !== draft.bodyText) {
      throw new ConflictException({
        code: 'COMMUNICATION_APPROVAL_STALE',
        message: 'Editing an approved draft requires a new approval',
      });
    }
    if (!['draft', 'approval_required', 'approved', 'failed_before_send'].includes(draft.state)) {
      throw new ConflictException('Communication draft is no longer sendable');
    }
  }

  private async loadThread(threadId: string) {
    const thread = await this.prisma.salesIntakeThread.findFirst({
      where: { id: threadId, tenantId: this.tenantContext.getTenantId() },
      include: { transportBindings: { where: { isActive: true }, orderBy: { updatedAt: 'desc' } } },
    });
    if (!thread) throw new NotFoundException('Inbox thread not found');
    return thread;
  }

  private async loadDraft(threadId: string, draftId: string) {
    this.assertUuid(draftId, 'draftId');
    const draft = await this.prisma.salesIntakeMessage.findFirst({
      where: { id: draftId, threadId, direction: 'draft' },
    });
    if (!draft) throw new NotFoundException('Communication draft not found');
    return draft;
  }

  private resolveRecipient(
    thread: Awaited<ReturnType<CommunicationService['loadThread']>>,
    channel: CommunicationChannel,
    requested?: string,
  ): string {
    const direct = requested?.trim();
    if (direct) return direct;
    const binding = thread.transportBindings.find((item) => item.channel === channel);
    if (binding) return binding.externalThreadRef;
    throw new BadRequestException({
      code: 'COMMUNICATION_RECIPIENT_REQUIRED',
      message: `No active ${channel} transport is bound to this conversation`,
    });
  }

  private async upsertTransport(
    tx: Tx,
    tenantId: string,
    threadId: string,
    channel: CommunicationChannel,
    connectorId: string | null,
    externalThreadRef: string,
  ): Promise<void> {
    await tx.communicationTransportBinding.upsert({
      where: {
        tenantId_threadId_channel_externalThreadRef: {
          tenantId,
          threadId,
          channel,
          externalThreadRef,
        },
      },
      update: { connectorId, isActive: true, disabledAt: null },
      create: {
        id: randomUUID(),
        tenantId,
        threadId,
        channel,
        connectorId,
        externalThreadRef,
        isActive: true,
      },
    });
  }

  private async createLinks(
    tx: Tx,
    tenantId: string,
    messageId: string,
    thread: Awaited<ReturnType<CommunicationService['loadThread']>>,
    requested: SendCommunicationInput['operationalLinks'],
  ): Promise<void> {
    const links = this.normalizeLinks([
      ...(thread.linkedEntityType && thread.linkedEntityId
        ? [{
            entityType: thread.linkedEntityType,
            entityId: thread.linkedEntityId,
            entityRef: thread.linkedEntityRef,
            role: 'thread_context',
          }]
        : []),
      ...(requested ?? []),
    ]);
    if (!links.length) return;
    await tx.communicationMessageLink.createMany({
      data: links.map((link) => ({
        id: randomUUID(),
        tenantId,
        threadId: thread.id,
        messageId,
        ...link,
      })),
      skipDuplicates: true,
    });
  }

  private normalizeLinks(links: NonNullable<SendCommunicationInput['operationalLinks']>) {
    const unique = new Map<string, { entityType: string; entityId: string; entityRef: string | null; role: string }>();
    for (const link of links) {
      const entityType = link.entityType?.trim().slice(0, 100);
      const entityId = link.entityId?.trim().slice(0, 200);
      const role = link.role?.trim().slice(0, 100) || 'context';
      if (!entityType || !entityId) throw new BadRequestException('Operational communication links require entityType and entityId');
      const normalized = { entityType, entityId, entityRef: link.entityRef?.trim().slice(0, 200) || null, role };
      unique.set(`${entityType}:${entityId}:${role}`, normalized);
    }
    return [...unique.values()];
  }

  private body(value: string): string {
    const body = value?.trim();
    if (!body) throw new BadRequestException('Communication body is required');
    if (body.length > 200_000) throw new BadRequestException('Communication body is too long');
    return body;
  }

  private risk(value: string | null): CommunicationRiskLevel {
    return value === 'attention' || value === 'urgent' ? value : 'normal';
  }

  private assertChannel(value: unknown): asserts value is CommunicationChannel {
    if (
      typeof value !== 'string' ||
      !COMMUNICATION_CHANNELS.includes(value as CommunicationChannel)
    ) {
      throw new BadRequestException('Unsupported communication channel');
    }
  }

  private idempotencyKey(value?: string): string {
    const key = value?.trim();
    if (!key || key.length < 8 || key.length > 200 || /[\r\n]/.test(key)) {
      throw new BadRequestException('Idempotency-Key must contain 8-200 safe characters');
    }
    return key;
  }

  private assertActor(actor: AuthUser): void {
    if (actor.tenantId !== this.tenantContext.getTenantId()) {
      throw new BadRequestException('Actor tenant does not match the active tenant');
    }
  }

  private assertUuid(value: string, field: string): void {
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value)) {
      throw new BadRequestException(`${field} must be a UUID`);
    }
  }

  private transportError(error: unknown): CommunicationTransportError {
    return error instanceof CommunicationTransportError
      ? error
      : new CommunicationTransportError(
          'outcome_unknown',
          'COMMUNICATION_TRANSPORT_OUTCOME_UNKNOWN',
          (error instanceof Error ? error.message : String(error)).replace(/[\r\n]+/g, ' ').slice(0, 500),
        );
  }

  private messageDomain(): string {
    return (process.env.EMAIL_MESSAGE_ID_DOMAIN ?? 'toplegen.local')
      .toLowerCase()
      .replace(/[^a-z0-9.-]/g, '') || 'toplegen.local';
  }

  private async lock(tx: Tx, key: string): Promise<void> {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }
}
