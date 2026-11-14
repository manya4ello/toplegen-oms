import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import {
  deterministicCommunicationUuid,
  hashCommunicationValue,
} from './communication-codec';
import { CommunicationDraftWorkflow } from './communication-draft.workflow';
import { CommunicationPolicyService } from './communication-policy.service';
import { assertCommunicationDatabase } from './communication-transport.gateway';
import type {
  ComposeOperationalEmailInput,
  ComposeOperationalEmailResult,
  CommunicationRiskLevel,
  CommunicationSendResult,
  SendCommunicationInput,
} from './communication.types';

type Tx = Prisma.TransactionClient;

export class OperationalEmailWorkflow {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly policies: CommunicationPolicyService,
    private readonly drafts: CommunicationDraftWorkflow,
    private readonly sendCommunication: (
      threadId: string,
      input: SendCommunicationInput,
      actor: AuthUser,
      idempotencyKey: string,
    ) => Promise<CommunicationSendResult>,
  ) {}

  /** Draft-only entrypoint: never delegates to compose or send, even autonomous. */
  async prepareAiDraft(input: ComposeOperationalEmailInput, actor: AuthUser, tx: Tx, threadId?: string, riskLevel: CommunicationRiskLevel = 'normal') {
    this.assertActor(actor);
    const recipient = this.emailRecipient(input.recipient);
    const scope = this.operationalScope(input);
    const subject = this.operationalSubject(input.subject, scope.entityRef);
    const bodyText = this.body(input.text);
    // A new generation without an explicitly authorized thread gets its own
    // thread, so it cannot rename/reuse another operator's conversation.
    const thread = threadId ? { id: threadId } : await this.ensureThread({ ...scope, recipient, subject, bodyText, actor, operationKeyHash: hashCommunicationValue(randomUUID()) }, tx, true);
    const draft = await this.drafts.create(thread.id, { channel: 'email', bodyText, riskLevel, source: 'ai_assistant' }, actor, undefined, tx);
    return { threadId: thread.id, subject, ...draft };
  }

  async compose(
    input: ComposeOperationalEmailInput,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<ComposeOperationalEmailResult> {
    assertCommunicationDatabase(this.prisma);
    this.assertActor(actor);
    const operationKey = this.idempotencyKey(idempotencyKey);
    const operationKeyHash = hashCommunicationValue(operationKey);
    const recipient = this.emailRecipient(input.recipient);
    const bodyText = this.body(input.text);
    const { entityType, entityId, entityRef } = this.operationalScope(input);
    const subject = this.operationalSubject(input.subject, entityRef);
    const requestHash = hashCommunicationValue(
      stableStringify({
        recipient,
        subject,
        bodyText,
        senderIdentityId: input.senderIdentityId ?? null,
        entityType,
        entityId,
        entityRef,
      }),
    );
    const policy = await this.policies.resolve(actor, 'email', 'reply', 'normal');
    if (policy.autonomyMode === 'read_only') {
      throw new ForbiddenException({
        code: 'COMMUNICATION_POLICY_READ_ONLY',
        message: 'The configured role/email policy is read-only',
      });
    }

    const thread = await this.ensureThread({
      recipient,
      subject,
      bodyText,
      entityType,
      entityId,
      entityRef,
      actor,
      operationKeyHash,
    });

    if (policy.autonomyMode === 'autonomous') {
      const sent = await this.sendCommunication(
        thread.id,
        {
          channel: 'email',
          text: bodyText,
          recipient,
          senderIdentityId: input.senderIdentityId,
          operationalLinks: entityType && entityId
            ? [{ entityType, entityId, entityRef }]
            : [],
        },
        actor,
        operationKey,
      );
      return {
        ok: true,
        threadId: thread.id,
        messageId: sent.messageId,
        state: sent.state,
        sentAt: sent.sentAt,
        replayed: sent.replayed,
      };
    }

    const draftId = deterministicCommunicationUuid(
      `${this.tenantContext.getTenantId()}:${actor.id}:${operationKeyHash}`,
    );
    const existing = await this.prisma.salesIntakeMessage.findUnique({
      where: { id: draftId },
    });
    if (existing) return this.draftReplay(existing, thread.id, requestHash);

    try {
      const draft = await this.drafts.create(
        thread.id,
        {
          channel: 'email',
          bodyText,
          riskLevel: 'normal',
          source: 'human',
        },
        actor,
        { draftId, requestHash, operationKeyHash },
      );
      return {
        ok: true,
        threadId: thread.id,
        messageId: draft.id,
        state: draft.state as ComposeOperationalEmailResult['state'],
        sentAt: null,
        replayed: false,
      };
    } catch (error) {
      if (
        !(error instanceof Prisma.PrismaClientKnownRequestError) ||
        error.code !== 'P2002'
      ) {
        throw error;
      }
      const concurrent = await this.prisma.salesIntakeMessage.findUniqueOrThrow({
        where: { id: draftId },
      });
      return this.draftReplay(concurrent, thread.id, requestHash);
    }
  }

  private async ensureThread(input: {
    recipient: string;
    subject: string;
    bodyText: string;
    entityType: string | null;
    entityId: string | null;
    entityRef: string | null;
    actor: AuthUser;
    operationKeyHash: string;
  }, transaction?: Tx, newConversation = false): Promise<{ id: string }> {
    const tenantId = this.tenantContext.getTenantId();
    const ensure = async (tx: Tx) => {
      const standaloneThreadId = input.entityType
        ? null
        : deterministicCommunicationUuid(
            `${tenantId}:${input.actor.id}:${input.operationKeyHash}:standalone-email-thread`,
          );
      await this.lock(
        tx,
        input.entityType
          ? `${tenantId}:operational-email:${input.entityType}:${input.entityId}:${input.recipient}`
          : `${tenantId}:standalone-email:${input.actor.id}:${input.operationKeyHash}`,
      );
      const existing = newConversation ? null : input.entityType
        ? await tx.salesIntakeThread.findFirst({
            where: {
              tenantId,
              linkedEntityType: input.entityType,
              linkedEntityId: input.entityId,
              externalThreadRef: input.recipient,
            },
            select: { id: true },
            orderBy: { createdAt: 'asc' },
          })
        : await tx.salesIntakeThread.findUnique({
            where: { id: standaloneThreadId! },
            select: { id: true },
          });
      if (existing) return existing;
      return tx.salesIntakeThread.create({
        data: {
          id: standaloneThreadId ?? randomUUID(),
          tenantId,
          sourceType: 'operational_email',
          externalThreadRef: input.recipient,
          subject: input.subject,
          senderText: input.recipient,
          latestMessagePreview: input.bodyText.slice(0, 200),
          riskLevel: 'normal',
          ownerUserId: input.actor.id,
          assignedUserName: input.actor.displayName,
          linkedEntityType: input.entityType,
          linkedEntityId: input.entityId,
          linkedEntityRef: input.entityRef,
          status: 'open',
        },
        select: { id: true },
      });
    };
    return transaction ? ensure(transaction) : this.prisma.$transaction(ensure);
  }

  private draftReplay(
    message: {
      id: string;
      threadId: string;
      state: string;
      sentAt: Date | null;
      parsedJson: Prisma.JsonValue | null;
    },
    expectedThreadId: string,
    requestHash: string,
  ): ComposeOperationalEmailResult {
    const metadata = message.parsedJson as {
      communicationDraft?: { composeRequestHash?: string };
    } | null;
    if (
      message.threadId !== expectedThreadId ||
      metadata?.communicationDraft?.composeRequestHash !== requestHash
    ) {
      throw new ConflictException({
        code: 'COMMUNICATION_IDEMPOTENCY_CONFLICT',
        message: 'Idempotency key was already used with a different operational email',
      });
    }
    return {
      ok: true,
      threadId: message.threadId,
      messageId: message.id,
      state: message.state as ComposeOperationalEmailResult['state'],
      sentAt: message.sentAt?.toISOString() ?? null,
      replayed: true,
    };
  }

  private body(value: string): string {
    const body = value?.trim();
    if (!body) throw new BadRequestException('Communication body is required');
    if (body.length > 200_000) throw new BadRequestException('Communication body is too long');
    return body;
  }

  private emailRecipient(value: string): string {
    const recipient = value?.trim();
    if (!recipient || !/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(recipient) || /[\r\n]/.test(recipient)) {
      throw new BadRequestException('Recipient email is invalid');
    }
    return recipient;
  }

  private scopeValue(value: string, field: string, maxLength: number): string {
    const normalized = value?.trim();
    if (!normalized || normalized.length > maxLength || /[\r\n]/.test(normalized)) {
      throw new BadRequestException(`${field} is required and must not exceed ${maxLength} characters`);
    }
    return normalized;
  }

  private operationalSubject(value: string, entityRef: string | null): string {
    const subject = this.scopeValue(value, 'subject', 500);
    if (!entityRef || /\[ref:[^\]]+\]/i.test(subject)) return subject;
    const safeRef = entityRef.replace(/[\[\]\r\n]/g, '').trim().slice(0, 100);
    return safeRef ? `${subject} [ref:${safeRef}]` : subject;
  }

  private operationalScope(input: ComposeOperationalEmailInput): {
    entityType: string | null;
    entityId: string | null;
    entityRef: string | null;
  } {
    const hasEntityType = !!input.entityType?.trim();
    const hasEntityId = !!input.entityId?.trim();
    if (hasEntityType !== hasEntityId) {
      throw new BadRequestException('entityType and entityId must be supplied together');
    }
    if (!hasEntityType || !hasEntityId) {
      if (input.entityRef?.trim()) {
        throw new BadRequestException('entityRef requires entityType and entityId');
      }
      return { entityType: null, entityId: null, entityRef: null };
    }
    return {
      entityType: this.scopeValue(input.entityType!, 'entityType', 100),
      entityId: this.scopeValue(input.entityId!, 'entityId', 200),
      entityRef: input.entityRef?.trim().slice(0, 200) || null,
    };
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

  private async lock(tx: Tx, key: string): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
    );
  }
}
