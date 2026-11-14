import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { hashCommunicationValue } from './communication-codec';
import { CommunicationPolicyService } from './communication-policy.service';
import { assertCommunicationDatabase } from './communication-transport.gateway';
import {
  COMMUNICATION_CHANNELS,
  COMMUNICATION_RISK_LEVELS,
  type CreateCommunicationDraftInput,
} from './communication.types';

export interface CommunicationDraftOperation {
  draftId: string;
  requestHash: string;
  operationKeyHash: string;
}

export class CommunicationDraftWorkflow {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly policies: CommunicationPolicyService,
    private readonly audit: AuditService,
  ) {}

  async create(
    threadId: string,
    input: CreateCommunicationDraftInput,
    actor: AuthUser,
    operation?: CommunicationDraftOperation,
    transaction?: Prisma.TransactionClient,
  ) {
    assertCommunicationDatabase(this.prisma);
    this.assertActor(actor);
    this.assertUuid(threadId, 'threadId');
    this.assertChannel(input.channel);
    this.assertRiskLevel(input.riskLevel);
    const bodyText = this.body(input.bodyText);
    const thread = await this.loadThread(threadId, transaction);
    const policy = await this.policies.resolve(
      actor,
      input.channel,
      'reply',
      input.riskLevel,
    );
    if (policy.autonomyMode === 'read_only') {
      throw new ForbiddenException({
        code: 'COMMUNICATION_POLICY_READ_ONLY',
        message: 'The configured policy does not allow the assistant to prepare an external draft',
      });
    }
    const id = operation?.draftId ?? randomUUID();
    const initialHash = hashCommunicationValue(bodyText);
    const now = new Date();
    const state =
      policy.autonomyMode === 'approval_required'
        ? 'approval_required'
        : 'draft';
    const persist = async (tx: Prisma.TransactionClient) => {
      const message = await tx.salesIntakeMessage.create({
        data: {
          id,
          threadId,
          direction: 'draft',
          senderText:
            input.source === 'ai_assistant'
              ? 'Communication assistant'
              : actor.displayName,
          bodyText,
          receivedAt: now,
          channel: input.channel,
          contentType: 'text',
          state,
          riskLevel: input.riskLevel,
          autonomyMode: policy.autonomyMode,
          policyId: policy.id,
          revision: 1,
          originalDraftHash: initialHash,
          preparerType: input.source,
          preparerUserId: input.source === 'human' ? actor.id : null,
          preparerLogin:
            input.source === 'human' ? actor.login : 'communication-assistant',
          parsedJson: {
            communicationDraft: {
              requestedByUserId: actor.id,
              requestedByLogin: actor.login,
              originalBodyHash: initialHash,
              policySource: policy.source,
              ...(operation
                ? {
                    composeRequestHash: operation.requestHash,
                    composeOperationKeyHash: operation.operationKeyHash,
                  }
                : {}),
            },
          },
        },
      });
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'communication.draft_prepared',
          entityType: 'inbox_thread',
          entityId: threadId,
          entityLabel: thread.subject ?? threadId,
          detail: {
            messageId: id,
            preparerType: input.source,
            channel: input.channel,
            riskLevel: input.riskLevel,
            autonomyMode: policy.autonomyMode,
            policyId: policy.id,
            originalBodyHash: initialHash,
          },
        },
        randomUUID(),
        tx,
      );
      return { message, auditEvent };
    };
    const result = transaction ? await persist(transaction) : await this.prisma.$transaction(persist);
    if (!transaction) this.audit.rememberEvent(result.auditEvent);
    return this.toResponse(result.message);
  }

  async approve(
    threadId: string,
    draftId: string,
    expectedRevision: number,
    actor: AuthUser,
  ) {
    assertCommunicationDatabase(this.prisma);
    this.assertActor(actor);
    this.assertUuid(threadId, 'threadId');
    this.assertUuid(draftId, 'draftId');
    this.assertRevision(expectedRevision);
    const thread = await this.loadThread(threadId);
    const now = new Date();
    const result = await this.prisma.$transaction(async (tx) => {
      const updated = await tx.salesIntakeMessage.updateMany({
        where: {
          id: draftId,
          threadId,
          direction: 'draft',
          state: 'approval_required',
          revision: expectedRevision,
        },
        data: {
          state: 'approved',
          approverUserId: actor.id,
          approverLogin: actor.login,
          approvedAt: now,
        },
      });
      if (updated.count !== 1) {
        const current = await tx.salesIntakeMessage.findFirst({
          where: { id: draftId, threadId },
        });
        if (!current) throw new NotFoundException('Communication draft not found');
        throw new ConflictException({
          code: 'COMMUNICATION_DRAFT_STALE_OR_NOT_APPROVABLE',
          message: 'The draft changed or is no longer waiting for approval',
          currentRevision: current.revision,
          currentState: current.state,
        });
      }
      const message = await tx.salesIntakeMessage.findUniqueOrThrow({
        where: { id: draftId },
      });
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'communication.draft_approved',
          entityType: 'inbox_thread',
          entityId: threadId,
          entityLabel: thread.subject ?? threadId,
          detail: {
            messageId: draftId,
            revision: expectedRevision,
            bodyHash: hashCommunicationValue(message.bodyText),
          },
        },
        randomUUID(),
        tx,
      );
      return { message, auditEvent };
    });
    this.audit.rememberEvent(result.auditEvent);
    return this.toResponse(result.message);
  }

  async update(
    threadId: string,
    draftId: string,
    expectedRevision: number,
    bodyValue: string,
    actor: AuthUser,
  ) {
    assertCommunicationDatabase(this.prisma);
    this.assertActor(actor);
    this.assertUuid(threadId, 'threadId');
    this.assertUuid(draftId, 'draftId');
    this.assertRevision(expectedRevision);
    const bodyText = this.body(bodyValue);
    const thread = await this.loadThread(threadId);
    const result = await this.prisma.$transaction(async (tx) => {
      const current = await tx.salesIntakeMessage.findFirst({
        where: { id: draftId, threadId, direction: 'draft' },
      });
      if (!current) throw new NotFoundException('Communication draft not found');
      if (current.revision !== expectedRevision) {
        throw new ConflictException({
          code: 'COMMUNICATION_DRAFT_STALE',
          message: 'Draft revision changed before edit',
          currentRevision: current.revision,
        });
      }
      if (current.bodyText === bodyText) return { message: current, auditEvent: null };
      const nextState =
        current.autonomyMode === 'approval_required' ? 'approval_required' : 'draft';
      const updated = await tx.salesIntakeMessage.updateMany({
        where: {
          id: draftId,
          threadId,
          direction: 'draft',
          revision: expectedRevision,
        },
        data: {
          bodyText,
          revision: { increment: 1 },
          state: nextState,
          editorUserId: actor.id,
          editorLogin: actor.login,
          approverUserId: null,
          approverLogin: null,
          approvedAt: null,
          failureCode: null,
          failureDetail: null,
        },
      });
      if (updated.count !== 1) {
        throw new ConflictException({
          code: 'COMMUNICATION_DRAFT_STALE',
          message: 'Draft revision changed before edit',
        });
      }
      const message = await tx.salesIntakeMessage.findUniqueOrThrow({
        where: { id: draftId },
      });
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'communication.draft_edited',
          entityType: 'inbox_thread',
          entityId: threadId,
          entityLabel: thread.subject ?? threadId,
          detail: {
            messageId: draftId,
            previousRevision: expectedRevision,
            revision: message.revision,
            bodyHash: hashCommunicationValue(bodyText),
            approvalReset: current.state === 'approved',
          },
        },
        randomUUID(),
        tx,
      );
      return { message, auditEvent };
    });
    if (result.auditEvent) this.audit.rememberEvent(result.auditEvent);
    return this.toResponse(result.message);
  }

  private async loadThread(threadId: string, transaction?: Prisma.TransactionClient) {
    const thread = await (transaction ?? this.prisma).salesIntakeThread.findFirst({
      where: { id: threadId, tenantId: this.tenantContext.getTenantId() },
    });
    if (!thread) throw new NotFoundException('Inbox thread not found');
    return thread;
  }

  toResponse(message: {
    id: string;
    bodyText: string;
    channel: string | null;
    state: string;
    riskLevel: string | null;
    autonomyMode: string | null;
    revision: number;
    preparerType: string | null;
    preparerLogin: string | null;
    editorLogin: string | null;
    approverLogin: string | null;
    approvedAt: Date | null;
    receivedAt: Date;
  }) {
    return {
      id: message.id,
      bodyText: message.bodyText,
      channel: message.channel,
      state: message.state,
      riskLevel: message.riskLevel,
      autonomyMode: message.autonomyMode,
      revision: message.revision,
      preparerType: message.preparerType,
      preparerLogin: message.preparerLogin,
      editorLogin: message.editorLogin,
      approverLogin: message.approverLogin,
      approvedAt: message.approvedAt?.toISOString() ?? null,
      createdAt: message.receivedAt.toISOString(),
    };
  }

  private body(value: string): string {
    const body = value?.trim();
    if (!body) throw new BadRequestException('Communication body is required');
    if (body.length > 200_000) throw new BadRequestException('Communication body is too long');
    return body;
  }

  private assertRevision(value: number): void {
    if (!Number.isInteger(value) || value < 1) {
      throw new BadRequestException('expectedRevision must be a positive integer');
    }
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

  private assertChannel(value: unknown): void {
    if (typeof value !== 'string' || !COMMUNICATION_CHANNELS.includes(value as never)) {
      throw new BadRequestException('Unsupported communication channel');
    }
  }

  private assertRiskLevel(value: unknown): void {
    if (typeof value !== 'string' || !COMMUNICATION_RISK_LEVELS.includes(value as never)) {
      throw new BadRequestException('Unsupported communication risk level');
    }
  }
}
