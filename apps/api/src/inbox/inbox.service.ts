import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { CompaniesService } from '../companies/companies.service';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import { truncateUnicodeText } from '../common/unicode-text';
import type {
  IntakeMessage,
  InboxOutcomeResult,
  InboxThreadMetrics,
  InboxThreadListItem,
  InboxThreadWorkspace,
  CreateThreadFromEmailInput,
  ReplyRequest,
} from './inbox.types';
import {
  cloneDefaultThreads,
  DEFAULT_THREADS,
  type InboxThreadRecord,
} from './inbox.seed';
import type { IncomingMessengerMessage } from '../messenger/messenger.interface';
import { SseService } from '../events/sse.service';
import { InboxClassifierService } from './inbox-classifier.service';
import { InboxWorkMatchService, matchWindow } from './inbox-work-match.service';
import { recheckSince, type WorkMatch } from './inbox-work-match';
import { InboxEntityLinkService } from './inbox-entity-link.service';
import { CaptureService } from '../capture/capture.service';
import type {
  CaptureActor,
  CaptureReceiveInput,
  CaptureReceiveResult,
} from '../capture/capture.types';
import { InboxEmailAttachmentService } from './inbox-email-attachment.service';
import { CommunicationService } from '../communication/communication.service';
import type { CommunicationChannel } from '../communication/communication.types';
import {
  deterministicCommunicationUuid,
  hashCommunicationValue,
} from '../communication/communication-codec';
import { stableStringify } from '../common/idempotency.service';
import {
  EmailConnectorAccessService,
  type EmailConnectorCapability,
} from '../email/email-connector-access.service';
import { InboxMachineMessagePolicyService } from './inbox-machine-message-policy.service';

@Injectable()
export class InboxService implements OnModuleInit {
  private readonly logger = new Logger(InboxService.name);
  // Per-tenant in-memory store (BUG-135 Phase B): one bucket per tenantId so a
  // tenant's thread lookups only ever see its own records — fixing the
  // cross-tenant read leak that the single shared array + cachedTenantId allowed.
  // Stores the load PROMISE so concurrent cold loads for the same tenant share
  // one load and a rejected load is never left cached. Mirrors ClaimsService.
  private threadsByTenant = new Map<string, Promise<InboxThreadRecord[]>>();
  private readonly inMemoryThreadReads = new Map<string, Date>();
  private readonly inboundCaptureInFlight = new Map<
    string,
    {
      fingerprint: string;
      promise: Promise<{ threadId: string }>;
    }
  >();

  constructor(
    private readonly companiesService: CompaniesService,
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly tenantContext: TenantContextService,
    private readonly classifierService: InboxClassifierService,
    @Optional() private readonly captureService?: CaptureService,
    @Optional() private readonly entityLinkService?: InboxEntityLinkService,
    @Optional() private readonly sseService?: SseService,
    @Optional()
    private readonly emailAttachmentService?: InboxEmailAttachmentService,
    @Optional()
    private readonly communicationService?: CommunicationService,
    @Optional()
    private readonly emailConnectorAccess?: EmailConnectorAccessService,
    @Optional()
    private readonly machineMessagePolicy?: InboxMachineMessagePolicyService,
    @Optional() private readonly workMatches?: InboxWorkMatchService,
  ) {}

  private readonly captureActor: CaptureActor = {
    actorType: 'system',
    actorName: 'Toplegen intake',
    actorRoleCode: 'intake',
  };

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();

    if (!isConnected) {
      return;
    }

    // Buckets load lazily per tenant via getThreads(); only seed at startup.
    await this.seedIfNeeded();
    if(this.workMatches && process.env.NODE_ENV !== 'test') {
      this.matchTimer=setInterval(()=>{void this.recheckWork().catch(()=>this.logger.warn('Inbox work recheck deferred'));},600000);
      this.matchTimer.unref();
    }
  }

  /**
   * The current tenant's thread bucket, loaded from the DB on first access. Every
   * read AND write goes through this, so all access is scoped to the requesting
   * tenant and never sees/mutates another tenant's thread (BUG-135 Phase B).
   */
  private matchTimer?: NodeJS.Timeout;
  private matching = false;
  onModuleDestroy(){ if(this.matchTimer) clearInterval(this.matchTimer); }
  private async recheckWork(){
    if(this.matching||!this.workMatches) return;
    this.matching=true;
    try {
      const since=recheckSince(new Date(),matchWindow());
      const tenants=await this.prismaService.tenant.findMany({where:{status:{in:['active','trial_active']}},select:{id:true}});
      for(const tenant of tenants) await this.tenantContext.run(tenant.id,async()=>{
        let after:string|undefined;
        for(;;){
          const threads=await this.prismaService.salesIntakeThread.findMany({where:{tenantId:tenant.id,sourceType:'email',status:{not:'archived'},createdAt:{gte:since},workMatchState:{not:null},workMatchRevokedAt:null,workMatchAppliedAt:null,...(after?{id:{gt:after}}:{})},select:{id:true},orderBy:{id:'asc'},take:50});
          if(!threads.length)break;
          const captures=await this.prismaService.captureRecord.findMany({where:{tenantId:tenant.id,sourceType:'email',primaryEntityType:'inbox_thread',primaryEntityId:{in:threads.map(t=>t.id)},disposition:{in:['controlled_new','clarification_visible']}},select:{id:true,primaryEntityId:true}});
          for(const c of captures){if(!c.primaryEntityId)continue;
            try {const decision=await this.workMatches!.evaluate(c.primaryEntityId,c.id,true);if(decision.closed||decision.changed)this.invalidateCommittedThreadCache(c.primaryEntityId);}
            catch {this.logger.warn('Inbox work recheck deferred for capture '+c.id);}
          }
          if(threads.length<50)break;
          after=threads[threads.length-1]!.id;
        }
      });
    }finally{this.matching=false;}
  }

  private getThreads(): Promise<InboxThreadRecord[]> {
    const tid = this.tenantContext.getTenantId();
    return this.threadsByTenant.get(tid) ?? this.loadBucket(tid);
  }

  /**
   * Loads a tenant's bucket and caches the load PROMISE — set synchronously
   * before any await so concurrent cold callers share one load, and dropped on
   * failure so a rejected load is never left cached (the next call retries).
   */
  private loadBucket(tid: string): Promise<InboxThreadRecord[]> {
    const bucket = (
      this.prismaService.connectionEnabled
        ? this.loadFromPrisma()
        : Promise.resolve(cloneDefaultThreads())
    ).catch((err) => {
      this.threadsByTenant.delete(tid);
      throw err;
    });
    this.threadsByTenant.set(tid, bucket);
    return bucket;
  }

  async listThreads(
    actor: AuthUser,
    query?: string,
    status?: string,
    source?: string,
  ): Promise<InboxThreadListItem[]> {
    const threads = await this.getThreads();
    const normalizedQuery = query?.trim().toLowerCase();
    const normalizedSource = source?.trim().toLowerCase();

    let visible = threads.filter(
      ({ thread, messages, ownerUserId: threadOwner }) => {
        if (
          thread.sourceType !== 'email' &&
          threadOwner &&
          threadOwner !== actor.id
        ) {
          return false;
        }

        if (status) {
          if (thread.status !== status) return false;
        } else {
          if (thread.status === 'archived') return false;
        }

        if (
          normalizedSource &&
          thread.sourceType?.toLowerCase() !== normalizedSource
        ) {
          return false;
        }

        if (!normalizedQuery) {
          return true;
        }

        return [
          thread.subject,
          thread.senderText,
          thread.companyName ?? '',
          thread.contactName ?? '',
          ...messages.map((message) => message.bodyText),
        ]
          .join(' ')
          .toLowerCase()
          .includes(normalizedQuery);
      },
    );
    if (this.prismaService.connectionEnabled) {
      if (!this.emailConnectorAccess) throw emailConnectorAccessUnavailable();
      const allowedIds =
        await this.emailConnectorAccess.filterReadableThreadIds(
          actor,
          visible.map(({ thread }) => thread.id),
        );
      visible = visible.filter(({ thread }) => allowedIds.has(thread.id));
    }
    const latestInboundAtByThread = new Map(
      visible.map(({ thread, messages }) => [
        thread.id,
        this.latestInboundWatermark(messages, thread.receivedAt),
      ] as const),
    );
    const readIds = await this.readThreadIds(
      actor,
      latestInboundAtByThread,
    );
    return visible.map(({ thread, messages }) => {
      const latestMessage = messages.at(-1);
      return {
        ...thread,
        latestDirection: latestMessage?.direction,
        latestRecipients: latestMessage?.recipients?.to ?? [],
        isUnread: !readIds.has(thread.id),
      };
    });
  }

  async getThreadMetrics(actor: AuthUser): Promise<InboxThreadMetrics> {
    const visible = await this.listThreads(actor);
    const threadIds = visible.map((thread) => thread.id);

    let actionRequired = 0;
    if (this.prismaService.connectionEnabled && threadIds.length > 0) {
      const captures = await this.prismaService.captureRecord.findMany({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          primaryEntityType: 'inbox_thread',
          primaryEntityId: { in: threadIds },
          controlledTaskId: { not: null },
        },
        select: { controlledTaskId: true },
      });
      const linkedTaskIds = [
        ...new Set(
          captures
            .map((capture) => capture.controlledTaskId)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      if (linkedTaskIds.length === 0) {
        return {
          unread: visible.filter((thread) => thread.isUnread).length,
          untriaged: visible.filter((thread) => thread.status === 'new').length,
          actionRequired: 0,
        };
      }
      actionRequired = await this.prismaService.task.count({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          id: { in: linkedTaskIds },
          status: { in: ['open', 'in_progress', 'waiting'] },
          OR: [
            { assigneeId: actor.id },
            { creatorId: actor.id },
            { executorId: actor.id },
          ],
        },
      });
    }

    return {
      unread: visible.filter((thread) => thread.isUnread).length,
      untriaged: visible.filter((thread) => thread.status === 'new').length,
      actionRequired,
    };
  }

  async getThreadWorkspace(
    threadId: string,
    actor: AuthUser,
  ): Promise<InboxThreadWorkspace> {
    await this.requireThreadCapability(threadId, actor, 'read');
    const workspace = await this.getThreadWorkspaceInternal(threadId);
    const observedInboundWatermark = this.latestInboundWatermark(
      workspace.messages,
      workspace.thread.receivedAt,
    );
    await this.markThreadRead(threadId, actor, observedInboundWatermark);
    workspace.thread.isUnread = false;
    if(workspace.thread.sourceType==='email' && this.workMatches && this.prismaService.connectionEnabled){
      workspace.workMatch=await this.workMatches.decision(threadId);
    }
    return workspace;
  }

  private latestInboundWatermark(
    messages: readonly IntakeMessage[],
    fallback: string,
  ): Date {
    const latest = messages
      .filter((message) => message.direction === 'incoming')
      .reduce(
        (watermark, message) => {
          const arrival = message.persistedAt ?? message.receivedAt;
          return Date.parse(arrival) > Date.parse(watermark)
            ? arrival
            : watermark;
        },
        fallback,
      );
    return new Date(latest);
  }

  private readKey(threadId: string, actor: AuthUser): string {
    return `${this.tenantContext.getTenantId()}:${actor.id}:${threadId}`;
  }

  private async readThreadIds(
    actor: AuthUser,
    latestInboundAtByThread: ReadonlyMap<string, Date>,
  ): Promise<Set<string>> {
    const threadIds = [...latestInboundAtByThread.keys()];
    if (threadIds.length === 0) return new Set();
    if (!this.prismaService.connectionEnabled) {
      return new Set(
        threadIds.filter((threadId) => {
          const readAt = this.inMemoryThreadReads.get(
            this.readKey(threadId, actor),
          );
          const latestInboundAt = latestInboundAtByThread.get(threadId);
          return Boolean(
            readAt && latestInboundAt && readAt >= latestInboundAt,
          );
        }),
      );
    }
    const rows = await this.prismaService.inboxThreadRead.findMany({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        userId: actor.id,
        threadId: { in: [...threadIds] },
      },
      select: { threadId: true, readAt: true },
    });
    return new Set(
      rows
        .filter((row) => {
          const latestInboundAt = latestInboundAtByThread.get(row.threadId);
          return latestInboundAt && row.readAt >= latestInboundAt;
        })
        .map((row) => row.threadId),
    );
  }

  private async markThreadRead(
    threadId: string,
    actor: AuthUser,
    observedInboundWatermark: Date,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      const key = this.readKey(threadId, actor);
      const current = this.inMemoryThreadReads.get(key);
      if (!current || observedInboundWatermark > current) {
        this.inMemoryThreadReads.set(key, observedInboundWatermark);
      }
      return;
    }
    const tenantId = this.tenantContext.getTenantId();
    await this.prismaService.$executeRaw(
      Prisma.sql`
        INSERT INTO "inbox_thread_reads" (
          "id", "tenantId", "threadId", "userId", "readAt", "createdAt", "updatedAt"
        ) VALUES (
          gen_random_uuid(), ${tenantId}, ${threadId}::uuid, ${actor.id}::uuid,
          ${observedInboundWatermark}, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
        )
        ON CONFLICT ("tenantId", "threadId", "userId") DO UPDATE SET
          "readAt" = GREATEST("inbox_thread_reads"."readAt", EXCLUDED."readAt"),
          "updatedAt" = CURRENT_TIMESTAMP
      `,
    );
  }

  private async getThreadWorkspaceInternal(
    threadId: string,
  ): Promise<InboxThreadWorkspace> {
    const thread = await this.getThreadRecordInternal(threadId);
    const messages = await this.withReadyAttachments(thread.messages);
    const communication =
      this.communicationService && this.prismaService.connectionEnabled
        ? await this.communicationService.getThreadState(threadId)
        : null;

    const controlledTaskId = this.prismaService.connectionEnabled
      ? (
          await this.prismaService.captureRecord.findFirst({
            where: {
              tenantId: this.tenantContext.getTenantId(),
              primaryEntityType: 'inbox_thread',
              primaryEntityId: threadId,
              controlledTaskId: { not: null },
            },
            select: { controlledTaskId: true },
            orderBy: { updatedAt: 'desc' },
          })
        )?.controlledTaskId ?? null
      : thread.thread.linkedEntityType === 'task'
        ? thread.thread.linkedEntityId
        : null;

    return {
      thread: thread.thread,
      messages,
      linkedRfqId: thread.linkedRfqId,
      controlledTaskId,
      availableCompanies: [],
      ...(communication
        ? {
            drafts: communication.drafts,
            transports: communication.transports,
            deliveryAttempts: communication.attempts,
          }
        : {}),
    };
  }

  /**
   * Attachment ingestion finishes after the message is published to the
   * in-memory inbox bucket. Enrich the workspace from durable storage on every
   * read so newly scanned files appear without an API restart, while exposing
   * neither storage keys nor files that have not reached the ready state.
   */
  private async withReadyAttachments(
    messages: InboxThreadWorkspace['messages'],
  ): Promise<InboxThreadWorkspace['messages']> {
    if (!this.prismaService.connectionEnabled || messages.length === 0) {
      return messages;
    }

    const attachments = await this.prismaService.attachment.findMany({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        entityType: 'sales_intake_message',
        entityId: { in: messages.map((message) => message.id) },
        uploadState: 'ready',
      },
      select: {
        id: true,
        entityId: true,
        fileName: true,
        fileSize: true,
        mimeType: true,
      },
      orderBy: { uploadedAt: 'asc' },
    });

    const byMessageId = new Map<
      string,
      Array<{
        id: string;
        fileName: string;
        fileSize: number;
        mimeType: string;
      }>
    >();
    for (const attachment of attachments) {
      const list = byMessageId.get(attachment.entityId) ?? [];
      list.push({
        id: attachment.id,
        fileName: attachment.fileName,
        fileSize: attachment.fileSize,
        mimeType: attachment.mimeType,
      });
      byMessageId.set(attachment.entityId, list);
    }

    return messages.map((message) => ({
      ...message,
      attachments: byMessageId.get(message.id) ?? [],
    }));
  }

  async approveCommunicationDraft(
    threadId: string,
    draftId: string,
    expectedRevision: number,
    actor: AuthUser,
  ) {
    await this.requireThreadCapabilities(threadId, actor, ['read', 'send']);
    if (!this.communicationService) {
      throw new ServiceUnavailableException(
        'Operational communication service is unavailable',
      );
    }
    return this.communicationService.approveDraft(
      threadId,
      draftId,
      expectedRevision,
      actor,
    );
  }

  async updateCommunicationDraft(
    threadId: string,
    draftId: string,
    expectedRevision: number,
    bodyText: string,
    actor: AuthUser,
  ) {
    await this.requireThreadCapabilities(threadId, actor, ['read', 'send']);
    if (!this.communicationService) {
      throw new ServiceUnavailableException(
        'Operational communication service is unavailable',
      );
    }
    return this.communicationService.updateDraft(
      threadId,
      draftId,
      expectedRevision,
      bodyText,
      actor,
    );
  }

  async assignThread(
    threadId: string,
    assignedUser: string,
    actor: AuthUser,
  ): Promise<InboxThreadWorkspace> {
    await this.requireThreadCapabilities(threadId, actor, ['read', 'manage']);
    const thread = await this.getThreadRecordInternal(threadId);
    thread.thread.assignedUser = assignedUser;

    if (thread.thread.status === 'new') {
      thread.thread.status = 'assigned';
    }

    void this.persistThread(thread).catch((err) =>
      this.logger.error('Failed to persist thread', err),
    );
    void this.auditService
      .recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'inbox.thread_assigned',
        entityType: 'inbox_thread',
        entityId: thread.thread.id,
        entityLabel: thread.thread.subject,
        detail: { assignedUser },
      })
      .catch((err) => this.logger.error('Audit event failed', err));

    return this.getThreadWorkspaceInternal(threadId);
  }

  async linkCompany(
    threadId: string,
    companyId: string,
    actor: AuthUser,
  ): Promise<InboxThreadWorkspace> {
    await this.requireThreadCapabilities(threadId, actor, ['read', 'manage']);
    const thread = await this.getThreadRecordInternal(threadId);
    const company = (await this.companiesService.getCompanyWorkspace(companyId))
      .company;

    thread.requesterCompanyId = companyId;
    thread.thread.companyName = company.displayName;
    thread.thread.status = thread.linkedRfqId ? 'converted' : 'linked';

    void this.persistThread(thread).catch((err) =>
      this.logger.error('Failed to persist thread', err),
    );
    void this.auditService
      .recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'inbox.thread_company_linked',
        entityType: 'inbox_thread',
        entityId: thread.thread.id,
        entityLabel: thread.thread.subject,
        detail: { companyId, companyName: company.displayName },
      })
      .catch((err) => this.logger.error('Audit event failed', err));

    return this.getThreadWorkspaceInternal(threadId);
  }

  async createFromMessenger(
    msg: IncomingMessengerMessage,
  ): Promise<{ threadId: string }> {
    const captureKey = `messenger:${msg.connectorId}:${msg.externalUpdateId}`;
    const requestFingerprint = JSON.stringify({
      connectorId: msg.connectorId,
      updateId: msg.externalUpdateId,
      messageId: msg.externalMessageId,
      channelId: msg.channelId,
      senderId: msg.externalSenderId,
      contentType: msg.contentType,
      text: msg.text,
      contentMetadata: msg.contentMetadata ?? null,
    });
    return this.coalesceInboundCapture(captureKey, requestFingerprint, () =>
      this.createFromMessengerOnce(msg, requestFingerprint),
    );
  }

  private async createFromMessengerOnce(
    msg: IncomingMessengerMessage,
    requestFingerprint: string,
  ): Promise<{ threadId: string }> {
    const capture = await this.reserveInboundCapture({
      sourceType: 'messenger',
      sourceChannel: `${msg.platform}:${msg.connectorId}`,
      deduplicationKey: `${msg.connectorId}:${msg.externalUpdateId}`,
      requestFingerprint,
      externalRef: msg.externalUpdateId,
      sourceOccurredAt: msg.receivedAt,
    });
    const threadId = randomUUID();
    const msgId = randomUUID();
    const now = msg.receivedAt;

    const newRecord: InboxThreadRecord = {
      thread: {
        id: threadId,
        sourceType: msg.platform,
        subject: `[${msg.platform}] ${msg.senderName}`,
        senderText: msg.senderName,
        status: 'new',
        assignedUser: null,
        companyName: null,
        contactName: null,
        receivedAt: now,
        latestMessagePreview: truncateUnicodeText(msg.text, 200),
        externalThreadRef: msg.channelId,
        riskLevel: 'normal',
        suggestedCompanyName: null,
        intakeType: null,
        linkedEntityType: capture ? 'capture' : null,
        linkedEntityId: capture?.capture.id ?? null,
        linkedEntityRef: capture?.capture.externalRef ?? null,
      },
      requesterCompanyId: null,
      requesterContactId: null,
      linkedRfqId: null,
      messages: [
        {
          id: msgId,
          direction: 'incoming',
          senderText: msg.senderName,
          bodyText: msg.text,
          receivedAt: now,
        },
      ],
      availableCompanies: [],
    };

    const persisted = await this.persistInboundThread(
      capture,
      threadId,
      newRecord.thread.subject,
      {
        id: threadId,
        tenantId: this.tenantContext.getTenantId(),
        sourceType: msg.platform,
        externalThreadRef: msg.channelId,
        subject: newRecord.thread.subject,
        senderText: msg.senderName,
        latestMessagePreview: newRecord.thread.latestMessagePreview,
        status: 'new',
        linkedEntityType: capture ? 'capture' : null,
        linkedEntityId: capture?.capture.id ?? null,
        linkedEntityRef: capture?.capture.externalRef ?? null,
        messages: {
          create: [
            {
              id: msgId,
              direction: 'incoming',
              senderText: msg.senderName,
              bodyText: msg.text,
              receivedAt: new Date(now),
              parsedJson: {
                messengerSource: {
                  platform: msg.platform,
                  connectorId: msg.connectorId,
                  channelId: msg.channelId,
                  externalUpdateId: msg.externalUpdateId,
                  externalMessageId: msg.externalMessageId,
                  externalSenderId: msg.externalSenderId,
                  contentType: msg.contentType,
                  contentMetadata: msg.contentMetadata
                    ? {
                        fileId: msg.contentMetadata.fileId,
                        fileUniqueId: msg.contentMetadata.fileUniqueId,
                        fileName: msg.contentMetadata.fileName ?? null,
                        mimeType: msg.contentMetadata.mimeType ?? null,
                        fileSize: msg.contentMetadata.fileSize ?? null,
                        width: msg.contentMetadata.width ?? null,
                        height: msg.contentMetadata.height ?? null,
                        durationSeconds:
                          msg.contentMetadata.durationSeconds ?? null,
                      }
                    : null,
                },
              },
              channel: 'telegram',
              connectorId: msg.connectorId,
              channelId: msg.channelId,
              externalUpdateId: msg.externalUpdateId,
              externalMessageId: msg.externalMessageId,
              externalSenderId: msg.externalSenderId,
              contentType: msg.contentType,
              state: msg.contentType === 'text' ? 'received' : 'unsupported',
            },
          ],
        },
        transportBindings: {
          create: {
            id: randomUUID(),
            channel: 'telegram',
            connectorId: msg.connectorId,
            externalThreadRef: msg.channelId,
            label: msg.senderName,
          },
        },
      },
    );
    newRecord.thread.version = persisted.version;

    if (!persisted.created) {
      await this.finalizeCapturedThread(capture, {
        threadId: persisted.threadId,
        senderLabel: msg.senderName,
        text: msg.text,
        sourceType: msg.platform,
        contentType: msg.contentType,
        durableSourceId: msgId,
      });
      return { threadId: persisted.threadId };
    }

    // Publish to the in-memory view and SSE only after durable persistence succeeds.
    const threads = await this.getThreads();
    threads.unshift(newRecord);

    const newCount = threads.filter((t) => t.thread.status === 'new').length;
    this.sseService?.emitInboxNew(newCount, threadId);

    await this.finalizeCapturedThread(capture, {
      threadId,
      record: newRecord,
      senderLabel: msg.senderName,
      text: msg.text,
      sourceType: msg.platform,
      contentType: msg.contentType,
      durableSourceId: msgId,
    });

    return { threadId };
  }

  async searchCompanies(
    query: string,
  ): Promise<Array<{ id: string; displayName: string }>> {
    const q = query.trim().toLowerCase();
    if (!q) return [];
    return (await this.companiesService.listCompanies())
      .filter((c) => c.displayName.toLowerCase().includes(q))
      .slice(0, 10)
      .map((c) => ({ id: c.id, displayName: c.displayName }));
  }

  async convertToRfq(
    threadId: string,
    rfqId: string,
  ): Promise<InboxThreadWorkspace> {
    const thread = await this.getThreadRecordInternal(threadId);
    thread.linkedRfqId = rfqId;
    thread.thread.status = 'converted';

    await this.persistThread(thread);

    return this.getThreadWorkspaceInternal(threadId);
  }

  /** Trusted module-to-module read after the owning workflow's own authority. */
  async getThreadRecordInternal(threadId: string): Promise<InboxThreadRecord> {
    const threads = await this.getThreads();
    const thread = threads.find((entry) => entry.thread.id === threadId);

    if (!thread) {
      throw new NotFoundException('Inbox thread not found');
    }

    return thread;
  }

  async requireThreadCapability(
    threadId: string,
    actor: AuthUser,
    capability: EmailConnectorCapability,
  ): Promise<void> {
    return this.requireThreadCapabilities(threadId, actor, [capability]);
  }

  async requireThreadCapabilities(
    threadId: string,
    actor: AuthUser,
    capabilities: readonly EmailConnectorCapability[],
  ): Promise<void> {
    if (this.prismaService.connectionEnabled) {
      if (!this.emailConnectorAccess) throw emailConnectorAccessUnavailable();
      await this.emailConnectorAccess.requireThreadCapabilities(
        actor,
        threadId,
        capabilities,
      );
      return;
    }
    const record = await this.getThreadRecordInternal(threadId);
    if (
      record.thread.sourceType === 'email' &&
      record.ownerUserId &&
      record.ownerUserId !== actor.id
    ) {
      throw new NotFoundException('Inbox thread not found');
    }
  }

  async seedIfNeeded(force = false): Promise<void> {
    const existingCount = await this.prismaService.salesIntakeThread.count();

    if (
      !force &&
      process.env.DATABASE_BASELINE_SEED !== 'force' &&
      (existingCount > 0 || process.env.DATABASE_BASELINE_SEED === 'false')
    ) {
      return;
    }

    const tenantId = this.tenantContext.getTenantId();
    for (const entry of DEFAULT_THREADS) {
      await this.prismaService.salesIntakeThread.upsert({
        where: { id: entry.thread.id },
        update: {
          sourceType: entry.thread.sourceType,
          externalThreadRef: entry.thread.externalThreadRef,
          companyId: entry.requesterCompanyId,
          contactId: entry.requesterContactId,
          subject: entry.thread.subject,
          senderText: entry.thread.senderText,
          latestMessagePreview: entry.thread.latestMessagePreview,
          riskLevel: entry.thread.riskLevel,
          suggestedCompanyName: entry.thread.suggestedCompanyName,
          assignedUserName: entry.thread.assignedUser,
          linkedRfqId: entry.linkedRfqId,
          status: entry.thread.status,
          createdAt: new Date(entry.thread.receivedAt),
          updatedAt: new Date(entry.thread.receivedAt),
        },
        create: {
          id: entry.thread.id,
          tenantId,
          sourceType: entry.thread.sourceType,
          externalThreadRef: entry.thread.externalThreadRef,
          companyId: entry.requesterCompanyId,
          contactId: entry.requesterContactId,
          subject: entry.thread.subject,
          senderText: entry.thread.senderText,
          latestMessagePreview: entry.thread.latestMessagePreview,
          riskLevel: entry.thread.riskLevel,
          suggestedCompanyName: entry.thread.suggestedCompanyName,
          assignedUserName: entry.thread.assignedUser,
          linkedRfqId: entry.linkedRfqId,
          status: entry.thread.status,
          createdAt: new Date(entry.thread.receivedAt),
          updatedAt: new Date(entry.thread.receivedAt),
          messages: {
            create: entry.messages.map((message) => ({
              id: message.id,
              direction: message.direction,
              senderText: message.senderText,
              bodyText: message.bodyText,
              receivedAt: new Date(message.receivedAt),
            })),
          },
        },
      });
    }
  }

  async clearSeedData(): Promise<void> {
    const ids = DEFAULT_THREADS.map((e) => e.thread.id);
    await this.prismaService.salesIntakeThread.deleteMany({
      where: { id: { in: ids } },
    });
    // Reload the current tenant's bucket via the shared helper (catch-on-failure
    // so a rejected reload is not left cached) and AWAIT it so callers see a fresh
    // cache when clearSeedData resolves.
    await this.loadBucket(this.tenantContext.getTenantId());
  }

  private async loadFromPrisma(): Promise<InboxThreadRecord[]> {
    const threads = await this.prismaService.salesIntakeThread.findMany({
      where: { tenantId: this.tenantContext.getTenantId() },
      include: {
        company: true,
        contact: true,
        messages: {
          orderBy: { receivedAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return threads.map((thread) => ({
      piiRevision: thread.piiRevision,
      thread: {
        id: thread.id,
        sourceType: thread.sourceType,
        subject: thread.subject ?? '',
        senderText: thread.senderText ?? '',
        status: thread.status as InboxThreadWorkspace['thread']['status'],
        assignedUser: thread.assignedUserName,
        companyName: thread.company?.displayName ?? null,
        contactName: thread.contact?.fullName ?? null,
        receivedAt: thread.createdAt.toISOString(),
        version: thread.updatedAt.toISOString(),
        latestMessagePreview: thread.latestMessagePreview ?? '',
        externalThreadRef: thread.externalThreadRef ?? '',
        riskLevel:
          (thread.riskLevel as InboxThreadWorkspace['thread']['riskLevel']) ??
          'normal',
        suggestedCompanyName: thread.suggestedCompanyName ?? null,
        intakeType:
          (thread.intakeType as InboxThreadWorkspace['thread']['intakeType']) ??
          null,
        linkedEntityType: thread.linkedEntityType ?? null,
        linkedEntityId: thread.linkedEntityId ?? null,
        linkedEntityRef: thread.linkedEntityRef ?? null,
      },
      requesterCompanyId: thread.companyId,
      requesterContactId: thread.contactId,
      linkedRfqId: thread.linkedRfqId,
      ownerUserId: thread.ownerUserId ?? null,
      messages: thread.messages
        .filter((message) => message.direction !== 'draft')
        .map((message) => {
          const emailMetadata = readEmailMessageMetadata(message.parsedJson);
          const recipients =
            emailMetadata.recipients ??
            (message.direction === 'outgoing' && message.channelId
              ? { to: [message.channelId], cc: [] }
              : null);
          return {
            id: message.id,
            direction: message.direction as 'incoming' | 'outgoing' | 'note',
            senderText: message.senderText ?? '',
            bodyText: message.bodyText,
            receivedAt: message.receivedAt.toISOString(),
            persistedAt: message.persistedAt.toISOString(),
            recipients,
            machineReasonCode: emailMetadata.machineReasonCode,
            channel: message.channel,
            contentType: message.contentType,
            state: message.state,
            preparerType: message.preparerType,
            preparerLogin: message.preparerLogin,
            editorLogin: message.editorLogin,
            approverLogin: message.approverLogin,
            senderLogin: message.senderLogin,
            providerMessageId: message.providerMessageId,
            failureCode: message.failureCode,
            failureDetail: message.failureDetail,
          };
        }),
      availableCompanies: [],
    }));
  }

  async createThreadFromEmail(
    data: CreateThreadFromEmailInput,
    ownerUserId?: string,
  ): Promise<{ threadId: string }> {
    const provider = data.provider ?? 'gmail';
    const providerMessageId = data.providerMessageId.trim();
    if (!providerMessageId) {
      throw new BadRequestException('Provider message identity is required');
    }
    const connectorId = data.connectorId ?? ownerUserId ?? 'email:default';
    const captureKey = `email:${provider}:${connectorId}:${providerMessageId}`;
    const requestFingerprint = this.emailRequestFingerprint(data, {
      provider,
      providerMessageId,
      connectorId,
    });
    return this.coalesceInboundCapture(captureKey, requestFingerprint, () =>
      this.createThreadFromEmailOnce(
        data,
        ownerUserId,
        {
          provider,
          providerMessageId,
          connectorId,
        },
        requestFingerprint,
      ),
    );
  }

  private async createThreadFromEmailOnce(
    data: CreateThreadFromEmailInput,
    ownerUserId: string | undefined,
    identity: {
      provider: 'gmail' | 'microsoft' | 'imap';
      providerMessageId: string;
      connectorId: string;
    },
    requestFingerprint: string,
  ): Promise<{ threadId: string }> {
    const captureInput = {
      sourceType: 'email',
      sourceChannel: `${identity.provider}:${identity.connectorId}`,
      deduplicationKey: `${identity.connectorId}:${identity.providerMessageId}`,
      requestFingerprint,
      externalRef: identity.providerMessageId,
      sourceOccurredAt: data.receivedAt,
      sourceRunId: data.sourceRunId,
    } as const;
    let capture: CaptureReceiveResult | null;
    try {
      capture = await this.reserveInboundCapture(captureInput);
    } catch (error) {
      if (!this.captureService || !isCaptureRequestFingerprintConflict(error)) {
        throw error;
      }
      const reconciled =
        await this.captureService.reconcileEmailRequestFingerprint(
          {
            sourceChannel: captureInput.sourceChannel,
            deduplicationKey: captureInput.deduplicationKey,
            requestFingerprint,
            externalRef: identity.providerMessageId,
          },
          this.captureActor,
        );
      if (!reconciled) throw error;
      capture = await this.reserveInboundCapture(captureInput);
    }
    const threadId = randomUUID();
    const messageId = randomUUID();
    const preview = truncateUnicodeText(data.bodyText, 200);

    const newThread: InboxThreadRecord = {
      thread: {
        id: threadId,
        sourceType: 'email',
        externalThreadRef: identity.providerMessageId,
        subject: data.subject || '(no subject)',
        senderText: data.fromName
          ? `${data.fromName} <${data.fromEmail}>`
          : data.fromEmail,
        status: 'new',
        assignedUser: null,
        companyName: null,
        contactName: null,
        receivedAt: data.receivedAt,
        latestMessagePreview: preview,
        riskLevel: 'normal',
        suggestedCompanyName: null,
        intakeType: null,
        linkedEntityType: capture ? 'capture' : null,
        linkedEntityId: capture?.capture.id ?? null,
        linkedEntityRef: capture?.capture.externalRef ?? null,
      },
      requesterCompanyId: null,
      requesterContactId: null,
      linkedRfqId: null,
      ownerUserId: ownerUserId ?? null,
      messages: [
        {
          id: messageId,
          direction: 'incoming',
          senderText: data.fromName
            ? `${data.fromName} <${data.fromEmail}>`
            : data.fromEmail,
          bodyText: data.bodyText,
          receivedAt: data.receivedAt,
          recipients: data.machineFacts?.recipients ?? null,
        },
      ],
      availableCompanies: [],
    };

    const persisted = await this.persistInboundThread(
      capture,
      threadId,
      newThread.thread.subject,
      {
        id: threadId,
        tenantId: this.tenantContext.getTenantId(),
        sourceType: 'email',
        externalThreadRef: identity.providerMessageId,
        subject: newThread.thread.subject,
        senderText: newThread.thread.senderText,
        latestMessagePreview: preview,
        status: 'new',
        ownerUserId: ownerUserId ?? null,
        linkedEntityType: capture ? 'capture' : null,
        linkedEntityId: capture?.capture.id ?? null,
        linkedEntityRef: capture?.capture.externalRef ?? null,
        createdAt: new Date(data.receivedAt),
        updatedAt: new Date(data.receivedAt),
        messages: {
          create: [
            {
              id: messageId,
              direction: 'incoming',
              senderText: newThread.thread.senderText,
              bodyText: data.bodyText,
              receivedAt: new Date(data.receivedAt),
              parsedJson: {
                emailSource: {
                  provider: identity.provider,
                  connectorId: identity.connectorId,
                  providerMessageId: identity.providerMessageId,
                  providerThreadId: data.providerThreadId ?? null,
                  rfcMessageId: data.rfcMessageId ?? null,
                },
                recipients: data.machineFacts?.recipients ?? null,
                machineFacts: data.machineFacts
                  ? {
                      recipients: {
                        to: [...data.machineFacts.recipients.to],
                        cc: [...data.machineFacts.recipients.cc],
                      },
                      autoSubmitted: data.machineFacts.autoSubmitted,
                      contentType: data.machineFacts.contentType,
                      reportType: data.machineFacts.reportType,
                      inReplyTo: data.machineFacts.inReplyTo,
                      references: [...data.machineFacts.references],
                    }
                  : null,
              },
              channel: 'email',
              connectorId: identity.connectorId,
              channelId: data.fromEmail,
              externalUpdateId: identity.providerMessageId,
              externalMessageId: identity.providerMessageId,
              externalSenderId: data.fromEmail,
              contentType: 'text',
              state: 'received',
            },
          ],
        },
        transportBindings: {
          create: {
            id: randomUUID(),
            channel: 'email',
            connectorId: identity.connectorId,
            externalThreadRef: data.fromEmail,
            label: data.fromName,
          },
        },
      },
    );
    newThread.thread.version = persisted.version;
    const persistedMessageId = persisted.created
      ? messageId
      : await this.resolveSingleIncomingMessageId(persisted.threadId);

    if (
      capture?.capture.classificationStatus === 'deferred' &&
      capture.capture.disposition === 'history_deferred' &&
      this.captureService
    ) {
      await this.captureService.resumeDeferredEmailHistory(
        capture.capture.id,
        this.captureActor,
      );
    }

    if (this.emailAttachmentService) {
      let attachmentFailure: {
        failed?: number;
        pending?: number;
        reason: string;
      } | null = null;
      try {
        const attachmentResult = await this.emailAttachmentService.ingest({
          threadId: persisted.threadId,
          messageId: persistedMessageId,
          provider: identity.provider,
          connectorId: identity.connectorId,
          providerMessageId: identity.providerMessageId,
          rfcMessageId: data.rfcMessageId ?? null,
          ownerUserId: ownerUserId ?? `connector:${identity.connectorId}`,
          ordinaryArrival: capture?.capture.disposition !== 'history_deferred' &&
            this.machineMessagePolicy?.classify(data).kind === 'ordinary',
          attachments: data.attachments ?? [],
          loadAttachment: data.attachmentLoader,
        });
        if (attachmentResult.failed > 0 || attachmentResult.pending > 0) {
          attachmentFailure = {
            failed: attachmentResult.failed,
            pending: attachmentResult.pending,
            reason: `Email attachment intake incomplete: ${attachmentResult.failed} failed, ${attachmentResult.pending} pending`,
          };
        }
      } catch (error) {
        if (!capture || !this.captureService) throw error;
        attachmentFailure = { reason: 'Email attachment intake failed' };
      }
      if (attachmentFailure) {
        await this.handleEmailAttachmentFailure({
          capture,
          identity,
          failure: attachmentFailure,
          messageId: persistedMessageId,
          persisted,
          thread: newThread,
        });
        return { threadId: persisted.threadId };
      }
    }

    if (!persisted.created) {
      await this.finalizeCapturedThread(capture, {
        threadId: persisted.threadId,
        senderLabel: data.fromEmail,
        text: data.bodyText,
        sourceType: 'email',
        durableSourceId: persistedMessageId,
        contentType: 'text',
        machineFacts: data.machineFacts,
      });
      return { threadId: persisted.threadId };
    }

    // Do not expose a thread through cache/SSE until durable persistence succeeds.
    await this.publishPersistedThread(newThread, threadId, messageId, true);

    await this.finalizeCapturedThread(capture, {
      threadId,
      record: newThread,
      senderLabel: data.fromEmail,
      text: data.bodyText,
      sourceType: 'email',
      durableSourceId: persistedMessageId,
      contentType: 'text',
      machineFacts: data.machineFacts,
    });

    // Auto-link if subject contains a [ref:TYPE-NUMBER] marker
    if (data.subject && this.entityLinkService && (!this.prismaService.connectionEnabled || !(await this.workMatches?.decision(persisted.threadId))?.applied)) {
      this.entityLinkService
        .autoLinkFromSubject(threadId, data.subject)
        .catch((err) =>
          this.logger.warn(`autoLink failed for ${threadId}: ${err}`),
        );
    }

    return { threadId };
  }

  private async handleEmailAttachmentFailure(input: {
    capture: CaptureReceiveResult | null;
    identity: {
      provider: 'gmail' | 'microsoft' | 'imap';
      providerMessageId: string;
      connectorId: string;
    };
    failure: { failed?: number; pending?: number; reason: string };
    messageId: string;
    persisted: { threadId: string; created: boolean };
    thread: InboxThreadRecord;
  }): Promise<void> {
    if (!input.capture || !this.captureService) {
      throw new ConflictException({
        code: 'EMAIL_ATTACHMENT_INTAKE_INCOMPLETE',
        message: 'Email attachment intake requires controlled recovery',
      });
    }
    const controlled = await this.captureService.markReservedVisibleFailure(
      input.capture.capture.id,
      {
        actionability: 'actionable',
        status: 'failed',
        method: `${input.identity.provider}-attachment-intake`,
        version: 'v1',
        ambiguity: {
          failureCause: 'message_materialization_failed',
          ...(input.failure.failed === undefined
            ? {}
            : { failed: input.failure.failed }),
          ...(input.failure.pending === undefined
            ? {}
            : { pending: input.failure.pending }),
        },
      },
      {
        reason: input.failure.reason,
        title: 'Review an email whose attachments could not be stored',
        nextAction: 'Open the source mailbox and inspect the original message',
        processKey: 'inbox',
      },
      this.captureActor,
      { durableSourceId: input.messageId },
    );
    if (controlled.controlledTaskId) {
      await this.linkThreadToControlledTask(
        input.persisted.threadId,
        controlled.controlledTaskId,
      );
      input.thread.thread.linkedEntityType = 'task';
      input.thread.thread.linkedEntityId = controlled.controlledTaskId;
      input.thread.thread.linkedEntityRef = null;
    }
    await this.publishPersistedThread(
      input.thread,
      input.persisted.threadId,
      input.messageId,
      input.persisted.created,
    );
  }

  private async publishPersistedThread(
    record: InboxThreadRecord,
    threadId: string,
    messageId: string,
    created: boolean,
  ): Promise<void> {
    record.thread.id = threadId;
    const incoming = record.messages.find(
      (message) => message.direction === 'incoming',
    );
    if (incoming) {
      incoming.id = messageId;
      incoming.persistedAt = new Date().toISOString();
    }
    const threads = await this.getThreads();
    const existing = threads.find((entry) => entry.thread.id === threadId);
    if (existing) {
      existing.thread.linkedEntityType = record.thread.linkedEntityType;
      existing.thread.linkedEntityId = record.thread.linkedEntityId;
      existing.thread.linkedEntityRef = record.thread.linkedEntityRef;
    } else {
      threads.unshift(record);
    }
    if (created) {
      const newCount = threads.filter(
        (entry) => entry.thread.status === 'new',
      ).length;
      this.sseService?.emitInboxNew(newCount, threadId);
    }
  }

  private async resolveSingleIncomingMessageId(
    threadId: string,
  ): Promise<string> {
    const messages = await this.prismaService.salesIntakeMessage.findMany({
      where: { threadId, direction: 'incoming' },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
      select: { id: true },
      take: 2,
    });
    if (messages.length !== 1) {
      throw new ConflictException({
        code: 'EMAIL_ATTACHMENT_MESSAGE_IDENTITY_AMBIGUOUS',
        message:
          'Provider replay cannot resolve one exact incoming message for attachment recovery',
      });
    }
    return messages[0]!.id;
  }

  async sendReply(
    threadId: string,
    req: ReplyRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<InboxThreadWorkspace> {
    const kind = req.kind === 'note' ? 'note' : 'reply';
    await this.requireThreadCapabilities(
      threadId,
      actor,
      kind === 'note' ? ['read', 'manage'] : ['read', 'send'],
    );
    const record = await this.getThreadRecordInternal(threadId);
    if (kind === 'note') {
      return this.addInternalNote(
        threadId,
        req.text,
        actor,
        idempotencyKey,
        record,
      );
    }
    if (kind === 'reply' && this.communicationService) {
      const channel = this.communicationChannel(
        req.channel ?? record.thread.sourceType,
      );
      const delivery = await this.communicationService.send(
        threadId,
        {
          channel,
          text: req.text,
          recipient: req.recipient,
          senderIdentityId: req.senderIdentityId,
          draftId: req.draftId,
          expectedDraftRevision: req.expectedDraftRevision,
          operationalLinks: req.operationalLinks,
        },
        actor,
        idempotencyKey,
      );
      const existing = record.messages.find(
        (message) => message.id === delivery.messageId,
      );
      if (!existing) {
        record.messages.push({
          id: delivery.messageId,
          direction: 'outgoing',
          senderText: actor.displayName ?? 'Toplegen',
          bodyText: req.text.trim(),
          receivedAt: delivery.sentAt ?? new Date().toISOString(),
          channel,
          contentType: 'text',
          state: delivery.state,
          senderLogin: actor.login,
          providerMessageId: delivery.providerMessageId,
          recipients: delivery.recipient
            ? { to: [delivery.recipient], cc: [] }
            : null,
        });
      } else if (!existing.recipients && delivery.recipient) {
        existing.recipients = { to: [delivery.recipient], cc: [] };
      }
      record.thread.latestMessagePreview = truncateUnicodeText(
        req.text.trim(),
        200,
      );
      return {
        ...(await this.getThreadWorkspaceInternal(threadId)),
        lastDelivery: delivery,
      };
    }
    const msgId = randomUUID();
    const now = new Date().toISOString();
    const direction = 'outgoing' as const;

    const message = {
      id: msgId,
      direction,
      senderText: actor.displayName ?? 'Toplegen',
      bodyText: req.text.trim(),
      receivedAt: now,
      recipients: req.recipient ? { to: [req.recipient], cc: [] } : null,
    };

    record.messages.push(message);
    record.thread.latestMessagePreview = truncateUnicodeText(
      message.bodyText,
      200,
    );

    // Only persist to DB if this thread was created with a proper UUID id.
    // Threads created by older code used a non-UUID format (thread-tg-...) which
    // Postgres rejects on the @db.Uuid column.
    const isUuidId =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        threadId,
      );
    if (this.prismaService.connectionEnabled && isUuidId) {
      await this.prismaService.salesIntakeMessage.create({
        data: {
          id: msgId,
          threadId,
          direction,
          senderText: message.senderText,
          bodyText: message.bodyText,
          receivedAt: new Date(now),
          parsedJson: message.recipients
            ? { recipients: message.recipients }
            : undefined,
        },
      });
      await this.prismaService.salesIntakeThread.updateMany({
        where: { id: threadId, tenantId: this.tenantContext.getTenantId() },
        data: { latestMessagePreview: record.thread.latestMessagePreview },
      });
    }

    void this.auditService
      .recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'inbox.replied',
        entityType: 'inbox_thread',
        entityId: threadId,
        entityLabel: record.thread.subject,
        detail: {
          channel: req.channel ?? record.thread.sourceType,
          length: message.bodyText.length,
          kind,
        },
      })
      .catch((err) => this.logger.error('Audit event failed', err));

    return this.getThreadWorkspaceInternal(threadId);
  }

  private async addInternalNote(
    threadId: string,
    value: string,
    actor: AuthUser,
    idempotencyKey: string | undefined,
    record: InboxThreadRecord,
  ): Promise<InboxThreadWorkspace> {
    const bodyText = value?.trim();
    if (!bodyText)
      throw new BadRequestException('Internal note text is required');
    if (bodyText.length > 200_000) {
      throw new BadRequestException('Internal note text is too long');
    }
    const operationKey = idempotencyKey?.trim() || null;
    if (
      operationKey &&
      (operationKey.length < 8 ||
        operationKey.length > 200 ||
        /[\r\n]/.test(operationKey))
    ) {
      throw new BadRequestException(
        'Idempotency-Key must contain 8-200 safe characters',
      );
    }
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new BadRequestException(
        'Actor tenant does not match the active tenant',
      );
    }
    const operationKeyHash = operationKey
      ? hashCommunicationValue(operationKey)
      : null;
    const requestHash = hashCommunicationValue(
      stableStringify({ threadId, bodyText, actorUserId: actor.id }),
    );
    const messageId = operationKeyHash
      ? deterministicCommunicationUuid(
          `${tenantId}:${actor.id}:internal-note:${operationKeyHash}`,
        )
      : randomUUID();
    const now = new Date();
    const isUuidId =
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(
        threadId,
      );
    let persistedMessage = {
      id: messageId,
      direction: 'note' as const,
      senderText: actor.displayName ?? actor.login,
      bodyText,
      receivedAt: now.toISOString(),
      channel: 'internal',
      contentType: 'text',
      state: 'sent',
      senderLogin: actor.login,
    };

    if (this.prismaService.connectionEnabled && isUuidId) {
      const outcome = await this.prismaService.$transaction(async (tx) => {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`${tenantId}:internal-note:${messageId}`}, 0))`,
        );
        const existing = await tx.salesIntakeMessage.findUnique({
          where: { id: messageId },
        });
        if (existing) {
          const metadata = existing.parsedJson as {
            internalNote?: { requestHash?: string };
          } | null;
          if (
            existing.threadId !== threadId ||
            existing.direction !== 'note' ||
            metadata?.internalNote?.requestHash !== requestHash
          ) {
            throw new ConflictException({
              code: 'COMMUNICATION_IDEMPOTENCY_CONFLICT',
              message:
                'Idempotency key was already used with a different internal note',
            });
          }
          return { message: existing, auditEvent: null };
        }

        const created = await tx.salesIntakeMessage.create({
          data: {
            id: messageId,
            threadId,
            direction: 'note',
            senderText: persistedMessage.senderText,
            bodyText,
            receivedAt: now,
            channel: 'internal',
            contentType: 'text',
            state: 'sent',
            senderUserId: actor.id,
            senderLogin: actor.login,
            parsedJson: {
              internalNote: {
                requestHash,
                operationKeyHash,
              },
            },
          },
        });
        const auditEvent = await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'inbox.note_added',
            entityType: 'inbox_thread',
            entityId: threadId,
            entityLabel: record.thread.subject,
            detail: {
              channel: 'internal',
              length: bodyText.length,
              kind: 'note',
            },
          },
          deterministicCommunicationUuid(`${messageId}:audit:note-added`),
          tx,
        );
        return { message: created, auditEvent };
      });
      if (outcome.auditEvent)
        this.auditService.rememberEvent(outcome.auditEvent);
      persistedMessage = {
        id: outcome.message.id,
        direction: 'note',
        senderText: outcome.message.senderText ?? actor.login,
        bodyText: outcome.message.bodyText,
        receivedAt: outcome.message.receivedAt.toISOString(),
        channel: outcome.message.channel ?? 'internal',
        contentType: outcome.message.contentType,
        state: outcome.message.state,
        senderLogin: outcome.message.senderLogin ?? actor.login,
      };
    } else {
      await this.auditService.recordEvent({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'inbox.note_added',
        entityType: 'inbox_thread',
        entityId: threadId,
        entityLabel: record.thread.subject,
        detail: { channel: 'internal', length: bodyText.length, kind: 'note' },
      });
    }

    if (
      !record.messages.some((message) => message.id === persistedMessage.id)
    ) {
      record.messages.push(persistedMessage);
    }
    return this.getThreadWorkspaceInternal(threadId);
  }

  private communicationChannel(value: string): CommunicationChannel {
    const channel = value.trim().toLowerCase();
    if (
      channel === 'email' ||
      channel === 'telegram' ||
      channel === 'whatsapp'
    ) {
      return channel;
    }
    throw new BadRequestException(
      `Unsupported communication channel: ${value}`,
    );
  }

  private async applyClassification(
    threadId: string,
    result: import('./inbox-classifier.service').ClassificationResult,
    captureId?: string,
    durableSourceId?: string,
    workMatch?: WorkMatch,
  ): Promise<void> {
    if (result.status === 'failed') {
      if (captureId && this.captureService) {
        const record = (await this.getThreads()).find(
          (entry) => entry.thread.id === threadId,
        );
        const sender = truncateUnicodeText(
          record?.thread.senderText?.trim() || 'unknown sender',
          60,
        );
        const subject = truncateUnicodeText(
          record?.thread.subject?.trim() || 'no subject',
          90,
        );
        await this.captureService.classify(
          captureId,
          {
            actionability: 'unknown',
            status: 'failed',
            method: 'inbox-ai-classifier',
            version: 'v1',
            ambiguity: { failureCause: result.failureCause },
          },
          this.captureActor,
        );
        const failedCapture = await this.captureService.markVisibleFailure(
          captureId,
          {
            reason: `${result.failureCause}: ${result.failureMessage}. Source: ${sender}; subject: ${subject}.`,
            title: `Review message from ${sender}: ${subject}`,
            sourceLabel: `${sender} — ${subject}`,
            nextAction: workMatch?.state==='differences' ? [workMatch.target?.number,...workMatch.reasons].join(' · ') :
              'Open the source thread and choose: no action required, link existing work, or create an RFQ',
            processKey: 'inbox',
          },
          this.captureActor,
          { durableSourceId },
        );
        if (failedCapture.controlledTaskId) {
          if (record) {
            record.thread.linkedEntityType = 'task';
            record.thread.linkedEntityId = failedCapture.controlledTaskId;
            record.thread.linkedEntityRef = null;
          }
          await this.linkThreadToControlledTask(
            threadId,
            failedCapture.controlledTaskId,
          );
        }
      }
      this.logger.warn(
        `Inbox classification outcome for ${threadId}: ${result.failureCause}: ${result.failureMessage}`,
      );
      return;
    }

    if (captureId && this.captureService) {
      await this.captureService.classify(
        captureId,
        {
          actionability: 'actionable',
          status: 'succeeded',
          intentCode: result.intakeType,
          method: 'inbox-ai-classifier',
          version: 'v1',
        },
        this.captureActor,
      );
    }

    const threads = await this.getThreads();
    const record = threads.find((t) => t.thread.id === threadId);
    if (record) {
      record.thread.intakeType = result.intakeType;
      if (result.suggestedCompanyName && !record.thread.suggestedCompanyName) {
        record.thread.suggestedCompanyName = result.suggestedCompanyName;
      }
      if (result.urgency === 'high') record.thread.riskLevel = 'urgent';
    }

    if (this.prismaService.connectionEnabled) {
      // updateMany silently skips if thread was deleted or already archived
      await this.prismaService.salesIntakeThread.updateMany({
        where: {
          id: threadId,
          tenantId: this.tenantContext.getTenantId(),
          status: { not: 'archived' },
        },
        data: {
          intakeType: result.intakeType,
          ...(result.suggestedCompanyName
            ? { suggestedCompanyName: result.suggestedCompanyName }
            : {}),
          ...(result.urgency === 'high' ? { riskLevel: 'urgent' } : {}),
        },
      });
    }
  }

  private async persistThread(thread: InboxThreadRecord): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      return;
    }

    // Tenant-scoped update (BUG-131/U1): foreign-id write affects 0 rows.
    const saved = await this.prismaService.salesIntakeThread.updateMany({
      where: {
        id: thread.thread.id,
        tenantId: this.tenantContext.getTenantId(),
        piiRevision: thread.piiRevision ?? 0,
      },
      data: {
        companyId: thread.requesterCompanyId,
        contactId: thread.requesterContactId,
        status: thread.thread.status,
        assignedUserName: thread.thread.assignedUser,
        linkedRfqId: thread.linkedRfqId,
        latestMessagePreview: thread.thread.latestMessagePreview,
        suggestedCompanyName: thread.thread.suggestedCompanyName,
        linkedEntityType: thread.thread.linkedEntityType,
        linkedEntityId: thread.thread.linkedEntityId,
        linkedEntityRef: thread.thread.linkedEntityRef,
      },
    });
    if (saved.count !== 1) {
      this.invalidateCommittedThreadCache(thread.thread.id);
      throw new ConflictException('Thread changed; reload before editing');
    }
  }

  private emailRequestFingerprint(
    data: CreateThreadFromEmailInput,
    identity: {
      provider: 'gmail' | 'microsoft' | 'imap';
      providerMessageId: string;
      connectorId: string;
    },
  ): string {
    return JSON.stringify({
      fingerprintVersion: 'email/v2',
      provider: identity.provider,
      connectorId: identity.connectorId,
      messageId: identity.providerMessageId,
      rfcMessageId: data.rfcMessageId?.trim() || null,
      fromEmail: data.fromEmail.trim().toLowerCase(),
      subject: data.subject,
      bodyText: data.bodyText,
      receivedAt: data.receivedAt,
      attachments: (data.attachments ?? []).map((attachment) => ({
        providerPartPath: attachment.providerPartPath.trim(),
        ordinal: attachment.ordinal,
        fileName: attachment.fileName.trim().slice(0, 1024),
        mimeType: attachment.mimeType.trim().toLowerCase().slice(0, 255),
        contentId: attachment.contentId?.trim().slice(0, 1024) || null,
        disposition:
          attachment.disposition?.trim().toLowerCase().slice(0, 255) || null,
        declaredSize: attachment.declaredSize,
      })),
    });
  }

  private coalesceInboundCapture(
    key: string,
    fingerprint: string,
    operation: () => Promise<{ threadId: string }>,
  ): Promise<{ threadId: string }> {
    const scopedKey = `${this.tenantContext.getTenantId()}:${key}`;
    const inFlight = this.inboundCaptureInFlight.get(scopedKey);
    if (inFlight) {
      if (inFlight.fingerprint !== fingerprint) {
        return Promise.reject(
          new ConflictException(
            'Capture key was already used with a different request',
          ),
        );
      }
      return inFlight.promise;
    }
    const promise = operation().finally(() => {
      this.inboundCaptureInFlight.delete(scopedKey);
    });
    this.inboundCaptureInFlight.set(scopedKey, { fingerprint, promise });
    return promise;
  }

  private async reserveInboundCapture(
    input: CaptureReceiveInput,
  ): Promise<CaptureReceiveResult | null> {
    if (!this.prismaService.connectionEnabled) return null;
    if (!this.captureService) {
      throw new ServiceUnavailableException('Capture service is unavailable');
    }
    return this.captureService.receive(input, this.captureActor);
  }

  async observeEmailBatch(input: {
    provider: 'imap';
    connectorId: string;
    providerMessageIds: string[];
    observedAt: string;
    watermarkBefore?: string;
    watermarkAfter?: string;
  }): Promise<{
    sourceRunId: string | null;
    observedProviderMessageIds: string[];
  }> {
    if (!this.prismaService.connectionEnabled || !this.captureService) {
      return { sourceRunId: null, observedProviderMessageIds: [] };
    }
    const sourceChannel = `${input.provider}:${input.connectorId}`;
    const result = await this.captureService.observeSourceBatch(
      {
        sourceType: 'email',
        sourceChannel,
        coverageKind: 'provider_poll',
        windowFrom: input.observedAt,
        windowTo: input.observedAt,
        watermarkBefore: input.watermarkBefore,
        watermarkAfter: input.watermarkAfter,
        observations: input.providerMessageIds.map((providerMessageId) => ({
          deduplicationKey: `${input.connectorId}:${providerMessageId}`,
          externalRef: providerMessageId,
        })),
      },
      this.captureActor,
    );
    const observedKeys = new Set(result.observedDeduplicationKeys);
    return {
      sourceRunId: result.sourceRunId,
      observedProviderMessageIds: input.providerMessageIds.filter((id) =>
        observedKeys.has(`${input.connectorId}:${id}`),
      ),
    };
  }

  async failObservedEmail(input: {
    provider?: 'gmail' | 'microsoft' | 'imap';
    connectorId: string;
    providerMessageId: string;
    sourceRunId?: string;
    sourceOccurredAt?: string;
    reasonCode:
      | 'message_parse_failed'
      | 'message_materialization_failed'
      | 'message_quarantined';
    failureCode?: string;
  }): Promise<void> {
    if (!this.prismaService.connectionEnabled || !this.captureService) return;
    const capture = await this.captureService.receive(
      {
        sourceType: 'email',
        sourceChannel: `${input.provider ?? 'imap'}:${input.connectorId}`,
        deduplicationKey: `${input.connectorId}:${input.providerMessageId}`,
        requestFingerprint: `${input.reasonCode}:${input.providerMessageId}`,
        externalRef: input.providerMessageId,
        sourceRunId: input.sourceRunId,
        sourceOccurredAt: input.sourceOccurredAt,
      },
      this.captureActor,
    );
    if (capture.capture.disposition !== null) return;
    await this.captureService.classify(
      capture.capture.id,
      {
        actionability: 'actionable',
        status: 'failed',
        method: `${input.provider ?? 'imap'}-intake`,
        version: 'v1',
        ambiguity: {
          failureCause: input.reasonCode,
          ...(input.failureCode ? { failureCode: input.failureCode } : {}),
        },
      },
      this.captureActor,
    );
    await this.captureService.markVisibleFailure(
      capture.capture.id,
      {
        reason:
          input.reasonCode === 'message_parse_failed'
            ? input.provider === 'imap' || input.provider === undefined
              ? 'IMAP message parsing failed'
              : 'Email message parsing failed'
            : input.reasonCode === 'message_quarantined'
              ? 'Email content was quarantined by the inbound safety policy'
              : 'Email intake failed',
        title:
          input.reasonCode === 'message_parse_failed'
            ? 'Review an email that could not be parsed'
            : input.reasonCode === 'message_quarantined'
              ? 'Review a quarantined email safely in the source mailbox'
              : 'Review an email that could not be processed',
        nextAction: 'Open the source mailbox and inspect the original message',
        processKey: 'inbox',
      },
      this.captureActor,
    );
  }

  private async persistInboundThread(
    result: CaptureReceiveResult | null,
    threadId: string,
    subject: string,
    data: Prisma.SalesIntakeThreadCreateArgs['data'],
  ): Promise<{ threadId: string; created: boolean; version: string }> {
    if (!this.prismaService.connectionEnabled) {
      return {
        threadId,
        created: true,
        version: resolveCreateVersion(data),
      };
    }
    if (!result || !this.captureService) {
      const created = await this.prismaService.salesIntakeThread.create({
        data,
        select: { updatedAt: true },
      });
      return {
        threadId,
        created: true,
        version:
          created?.updatedAt instanceof Date
            ? created.updatedAt.toISOString()
            : resolveCreateVersion(data),
      };
    }

    const tenantId = this.tenantContext.getTenantId();
    return this.prismaService.$transaction(async (tx) => {
      // PostgreSQL transaction-scoped advisory locking serializes all workers
      // handling the same durable capture. Unlike the in-memory coalescer this
      // also covers retries landing on another process or instance.
      const lockKey = `${tenantId}:inbox-capture:${result.capture.id}`;
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${lockKey}, 0))`,
      );

      const current = await tx.captureRecord.findFirst({
        where: { id: result.capture.id, tenantId },
        select: {
          primaryEntityType: true,
          primaryEntityId: true,
          disposition: true,
        },
      });
      if (!current) {
        throw new ServiceUnavailableException(
          'Reserved capture is unavailable',
        );
      }

      let existing =
        current.primaryEntityType === 'inbox_thread' && current.primaryEntityId
          ? await tx.salesIntakeThread.findFirst({
              where: { id: current.primaryEntityId, tenantId },
              select: { id: true, subject: true, updatedAt: true },
            })
          : null;
      existing ??= await tx.salesIntakeThread.findFirst({
        where: {
          tenantId,
          linkedEntityType: 'capture',
          linkedEntityId: result.capture.id,
        },
        select: { id: true, subject: true, updatedAt: true },
      });

      if (existing) {
        await this.captureService!.linkOperational(
          result.capture.id,
          {
            entityType: 'inbox_thread',
            entityId: existing.id,
            entityLabel: existing.subject,
            role: 'primary',
          },
          this.captureActor,
          tx,
        );
        return {
          threadId: existing.id,
          created: false,
          version:
            existing.updatedAt instanceof Date
              ? existing.updatedAt.toISOString()
              : resolveCreateVersion(data),
        };
      }
      if (current.disposition !== null) {
        throw new ConflictException({
          code: 'CAPTURE_ALREADY_TERMINAL',
          message:
            'The source event was already processed without an inbox thread.',
        });
      }

      const created = await tx.salesIntakeThread.create({
        data,
        select: { updatedAt: true },
      });
      await this.captureService!.linkOperational(
        result.capture.id,
        {
          entityType: 'inbox_thread',
          entityId: threadId,
          entityLabel: subject,
          role: 'primary',
        },
        this.captureActor,
        tx,
      );
      return {
        threadId,
        created: true,
        version:
          created?.updatedAt instanceof Date
            ? created.updatedAt.toISOString()
            : resolveCreateVersion(data),
      };
    });
  }

  private async finalizeCapturedThread(
    capture: CaptureReceiveResult | null,
    input: {
      threadId: string;
      record?: InboxThreadRecord;
      senderLabel: string;
      text: string;
      sourceType: string;
      durableSourceId?: string;
      contentType: IncomingMessengerMessage['contentType'] | 'text';
      machineFacts?: import('../email/email.types').IncomingEmailMachineFacts;
    },
  ): Promise<void> {
    if (input.contentType !== 'text') {
      if (!capture || !this.captureService) return;
      if (
        capture.capture.classificationStatus === 'needs_clarification' &&
        capture.capture.controlledTaskId &&
        capture.capture.disposition === 'clarification_visible'
      ) {
        return;
      }
      try {
        await this.captureService.classify(
          capture.capture.id,
          {
            actionability: 'actionable',
            status: 'needs_clarification',
            intentCode: 'unsupported_content',
            method: 'telegram-content-type',
            version: 'v1',
            ambiguity: { contentType: input.contentType },
          },
          this.captureActor,
        );
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        const current = await this.captureFinalizationState(capture.capture.id);
        if (current && current.disposition !== null) return;
        if (current?.classificationStatus !== 'needs_clarification') {
          throw error;
        }
      }
      try {
        await this.captureService.markVisibleFailure(
          capture.capture.id,
          {
            reason: `Telegram content type ${input.contentType} requires manual review`,
            title: `Review ${input.contentType} message from ${input.senderLabel}`,
            nextAction:
              'Open the inbox thread and inspect the original Telegram message',
            processKey: 'inbox',
          },
          this.captureActor,
          { durableSourceId: input.durableSourceId },
        );
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        const current = await this.captureFinalizationState(capture.capture.id);
        if (!current || current.disposition !== 'clarification_visible') {
          throw error;
        }
      }
      return;
    }

    const machineDecision = this.machineMessagePolicy?.classify({
      fromEmail: input.senderLabel,
      subject: input.record?.thread.subject ?? '',
      bodyText: input.text,
      machineFacts: input.machineFacts,
    });
    if (machineDecision?.kind === 'machine_notification') {
      if (capture && this.captureService && capture.capture.disposition === null) {
        await this.captureService.classify(
          capture.capture.id,
          {
            actionability: 'non_actionable',
            status: 'not_required',
            intentCode: machineDecision.reasonCode,
            method: 'inbox-machine-message-policy',
            version: 'v1',
            ambiguity: {
              correlationReferences: machineDecision.correlationReferences,
            },
          },
          this.captureActor,
        );
      }
      if (this.prismaService.connectionEnabled) {
        await this.prismaService.$transaction(async (tx) => {
          await tx.salesIntakeThread.updateMany({
            where: {
              id: input.threadId,
              tenantId: this.tenantContext.getTenantId(),
            },
            data: { status: 'archived', intakeType: 'other' },
          });
          const message = await tx.salesIntakeMessage.findFirst({
            where: {
              id: input.durableSourceId,
              thread: { tenantId: this.tenantContext.getTenantId() },
            },
            select: { parsedJson: true },
          });
          if (message) {
            const parsed = isJsonObject(message.parsedJson)
              ? message.parsedJson
              : {};
            await tx.salesIntakeMessage.update({
              where: { id: input.durableSourceId },
              data: {
                parsedJson: {
                  ...parsed,
                  machineReasonCode: machineDecision.reasonCode,
                },
              },
            });
          }
          const correlatedMessageId =
            machineDecision.reasonCode === 'delivery_status_notification'
              ? communicationMessageId(
                  machineDecision.correlationReferences,
                )
              : null;
          if (correlatedMessageId && input.durableSourceId) {
            const outbound = await tx.salesIntakeMessage.findFirst({
              where: {
                id: correlatedMessageId,
                thread: { tenantId: this.tenantContext.getTenantId() },
                direction: 'outgoing',
              },
              select: { id: true },
            });
            const existingLink = outbound
              ? await tx.communicationMessageLink.findFirst({
                  where: {
                    tenantId: this.tenantContext.getTenantId(),
                    messageId: input.durableSourceId,
                    entityType: 'communication_message',
                    entityId: outbound.id,
                    role: 'delivery_failure',
                  },
                })
              : null;
            if (outbound && !existingLink) {
              await tx.communicationMessageLink.create({
                data: {
                  id: randomUUID(),
                  tenantId: this.tenantContext.getTenantId(),
                  threadId: input.threadId,
                  messageId: input.durableSourceId,
                  entityType: 'communication_message',
                  entityId: outbound.id,
                  role: 'delivery_failure',
                },
              });
            }
          }
        });
      }
      const threads = await this.getThreads();
      const record =
        input.record ?? threads.find((entry) => entry.thread.id === input.threadId);
      if (record) {
        record.thread.status = 'archived';
        record.thread.intakeType = 'other';
      }
      return;
    }

    if (
      capture?.capture.classificationStatus === 'succeeded' &&
      capture.capture.controlledTaskId &&
      capture.capture.disposition === 'controlled_new'
    ) {
      return;
    }

    let workMatch:WorkMatch|undefined;
    const checkWork=async()=>{
      if(input.sourceType!=='email'||!capture||!this.workMatches||!this.prismaService.connectionEnabled)return false;
      try{
        const decision=await this.workMatches.evaluate(input.threadId,capture.capture.id);
        workMatch=decision.result;
        if(decision.closed||decision.changed)this.invalidateCommittedThreadCache(input.threadId);
        return decision.closed;
      }catch{this.logger.warn('Inbox matching deferred; keeping the item visible');return false;}
    };
    if (!capture || capture.capture.classificationStatus !== 'succeeded') {
      const classification = await this.classifierService.classify(
        input.text,
        input.sourceType,
      );
      if(await checkWork())return;
      try {
        await this.applyClassification(
          input.threadId,
          classification,
          capture?.capture.id,
          input.durableSourceId,
          workMatch,
        );
      } catch (error) {
        if (!(error instanceof ConflictException) || !capture) throw error;
        const current = await this.captureFinalizationState(capture.capture.id);
        if (current && current.disposition !== null) return;
        if (current?.classificationStatus !== 'succeeded') throw error;
      }
      if (classification.status === 'failed') return;
    } else if(await checkWork())return;

    if (capture) {
      try {
        await this.controlCapturedThread(
          capture.capture.id,
          input.record,
          input.senderLabel,
          input.threadId,
          input.durableSourceId,
          workMatch,
        );
      } catch (error) {
        if (!(error instanceof ConflictException)) throw error;
        const current = await this.captureFinalizationState(capture.capture.id);
        if (!current?.controlledTaskId || current.disposition === null) {
          throw error;
        }
      }
    }
  }

  private async captureFinalizationState(captureId: string) {
    if (!this.prismaService.connectionEnabled) return null;
    return this.prismaService.captureRecord.findFirst({
      where: {
        id: captureId,
        tenantId: this.tenantContext.getTenantId(),
      },
      select: {
        classificationStatus: true,
        disposition: true,
        controlledTaskId: true,
      },
    });
  }

  private async controlCapturedThread(
    captureId: string,
    record: InboxThreadRecord | undefined,
    senderLabel: string,
    existingThreadId?: string,
    durableSourceId?: string,
    match?: WorkMatch,
  ): Promise<void> {
    if (!this.captureService) return;
    const threadId = record?.thread.id ?? existingThreadId;
    if (!threadId)
      throw new Error('Inbox thread id is required for capture control');
    const controlled = await this.captureService.ensureControlled(
      captureId,
      {
        title:
          record?.thread.subject ?? `Review inbox message from ${senderLabel}`,
        detail: match?.target && match.state==='differences' ? [record?.thread.latestMessagePreview,match.target.number,...match.reasons].filter(Boolean).join(' · ') : record?.thread.latestMessagePreview,
        nextAction:
          'Review and classify the inbound request, then complete or hand off its operational task',
        responsibleRoleCode: 'sales',
        processKey: 'inbox',
        disposition: 'controlled_new',
      },
      this.captureActor,
      undefined,
      { durableSourceId },
    );
    if (!controlled.controlledTaskId) return;

    if (record) {
      record.thread.linkedEntityType = 'task';
      record.thread.linkedEntityId = controlled.controlledTaskId;
      record.thread.linkedEntityRef = null;
    }
    await this.linkThreadToControlledTask(
      threadId,
      controlled.controlledTaskId,
    );
  }

  private async linkThreadToControlledTask(
    threadId: string,
    controlledTaskId: string | null,
  ): Promise<void> {
    if (!controlledTaskId || !this.prismaService.connectionEnabled) return;
    const result = await this.prismaService.salesIntakeThread.updateMany({
      where: { id: threadId, tenantId: this.tenantContext.getTenantId() },
      data: {
        linkedEntityType: 'task',
        linkedEntityId: controlledTaskId,
        linkedEntityRef: null,
      },
    });
    if (result.count !== 1) {
      throw new ConflictException({
        code: 'INBOX_THREAD_TASK_LINK_CONFLICT',
        message: 'Inbox thread could not be linked to its recovery task',
        threadId,
        controlledTaskId,
      });
    }
  }

  rememberCommittedOutcome(result: InboxOutcomeResult): void {
    const tenantId = this.tenantContext.getTenantId();
    const bucket = this.threadsByTenant.get(tenantId);
    if (!bucket) return;
    void bucket.then((threads) => {
      const record = threads.find(
        (entry) => entry.thread.id === result.threadId,
      );
      if (!record) return;
      record.thread.status = result.threadStatus;
      record.thread.version = result.version;
    });
  }

  invalidateCommittedThreadCache(_threadId: string): void {
    // The cache stores one promise per tenant, not individual thread entries.
    // Drop only the calling tenant's snapshot; the next read loads committed DB state.
    this.threadsByTenant.delete(this.tenantContext.getTenantId());
  }
}

function readEmailMessageMetadata(value: unknown): {
  recipients: { to: string[]; cc: string[] } | null;
  machineReasonCode: string | null;
} {
  if (!isJsonObject(value)) {
    return { recipients: null, machineReasonCode: null };
  }

  const recipients = isJsonObject(value.recipients)
    ? {
        to: jsonStringArray(value.recipients.to),
        cc: jsonStringArray(value.recipients.cc),
      }
    : null;
  return {
    recipients,
    machineReasonCode:
      typeof value.machineReasonCode === 'string'
        ? value.machineReasonCode
        : null,
  };
}

function resolveCreateVersion(
  data: Prisma.SalesIntakeThreadCreateArgs['data'],
): string {
  const value = data.updatedAt;
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'string') return new Date(value).toISOString();
  return new Date().toISOString();
}

function isJsonObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function jsonStringArray(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((entry): entry is string => typeof entry === 'string')
    : [];
}

function communicationMessageId(references: readonly string[]): string | null {
  for (const reference of references) {
    const match =
      /^<communication-([0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12})@/i.exec(
        reference,
      );
    if (match?.[1]) return match[1].toLowerCase();
  }
  return null;
}

function isCaptureRequestFingerprintConflict(error: unknown): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  const message =
    typeof response === 'string'
      ? response
      : response &&
          typeof response === 'object' &&
          'message' in response &&
          typeof response.message === 'string'
        ? response.message
        : null;
  return message === 'Capture key was already used with a different request';
}

function emailConnectorAccessUnavailable(): ForbiddenException {
  return new ForbiddenException({
    code: 'EMAIL_CONNECTOR_ACCESS_UNAVAILABLE',
    message: 'Email connector authorization is unavailable',
  });
}
