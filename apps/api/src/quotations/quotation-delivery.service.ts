import { assertQuotationReadyForIssue, hasUnpricedRequestLines, hasUnresolvedQuotationQuantity, quotationPriceRequired, quotationQuantityRequired } from './quotation-quantity';
import { quotationMarginBreaches } from './quotation-margin-floor';
import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
  forwardRef,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { DocumentGenerationService } from '../document-generation/document-generation.service';
import { OutboundEmailGatewayService } from '../email/outbound-email-gateway.service';
import {
  classifyOutboundEmailError,
  type OutboundEmailIdentity,
  type OutboundEmailLookupResult,
  type OutboundEmailSendEvidence,
} from '../email/outbound-email.types';
import { RfqsService } from '../rfqs/rfqs.service';
import { AuditService } from '../users/audit.service';
import type {
  CreateQuotationDeliveryRequest,
  QuotationDeliveryContext,
  QuotationDeliveryLanguage,
  QuotationDeliveryLookupResult,
  QuotationDeliveryResult,
  QuotationDeliveryStatus,
  ResolveQuotationDeliveryRequest,
} from './quotation-delivery.types';
import { QUOTATION_DELIVERY_LANGUAGES } from './quotation-delivery.types';
import { QuotationsService } from './quotations.service';
import type {
  QuotationApprovalContext,
  QuotationRevision,
} from './quotations.types';
import { quotationRevisionSnapshotHash } from './quotation-revision-snapshot';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const EMAIL_PATTERN = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/;
const ACTIVE_STATES = new Set([
  'sending',
  'sent',
  'outcome_unknown',
  'confirmed_delivered',
  'legacy_unverified',
]);
const ATTEMPT_LEASE_MS = 5 * 60 * 1000;
const MAX_SUBJECT_LENGTH = 300;
const MAX_BODY_LENGTH = 200_000;
const MAX_EVIDENCE_LENGTH = 4_000;

type Tx = Prisma.TransactionClient;
type DurableAudit = Awaited<ReturnType<AuditService['recordEventDurably']>>;

interface RecipientCandidate {
  id: string;
  sourceType: 'contact' | 'channel';
  sourceId: string;
  email: string;
  displayName: string | null;
  isRecommended: boolean;
}

interface NormalizedCreateRequest {
  revisionId: string;
  revisionNo: number;
  generatedDocumentId: string;
  recipientCandidateId: string;
  senderIdentityId: string;
  language: QuotationDeliveryLanguage;
  subject: string;
  bodyText: string;
  bodyHtml: null;
}

interface ReservedDelivery {
  deliveryId: string;
  attemptId: string;
  quotationId: string;
  quotationNo: string;
  revisionId: string;
  revisionNo: number;
  documentId: string;
  documentSha256: string;
  attachmentFileName: string;
  attachmentBytes: Buffer;
  identity: OutboundEmailIdentity;
  recipient: RecipientCandidate;
  subject: string;
  bodyText: string;
  rfcMessageId: string;
  replay: QuotationDeliveryResult | null;
}

@Injectable()
export class QuotationDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly outboundEmail: OutboundEmailGatewayService,
    private readonly audit: AuditService,
    private readonly rfqs: RfqsService,
    private readonly quotations: QuotationsService,
    @Inject(forwardRef(() => DocumentGenerationService))
    private readonly documents: DocumentGenerationService,
  ) {}

  async getContext(
    quotationId: string,
    actor: AuthUser,
    requestedLanguage?: string,
  ): Promise<QuotationDeliveryContext> {
    this.assertActorTenant(actor);
    this.assertUuid(quotationId, 'quotationId');
    this.assertDatabase();
    const quotation = await this.loadQuotation(this.prisma, quotationId);
    const revision = this.currentRevision(quotation.revisionsJson);
    const approvalRequired = quotation.approvalRequired ||
      (await quotationMarginBreaches(this.prisma, this.tenantId, revision.lines)).size > 0;
    const revisionHash = this.revisionSnapshotHash(revision);
    const approval = this.approvalContext(quotation.approvalContextJson);
    const approvalValid = this.approvalValid(
      approvalRequired,
      quotation.approvalState,
      approval,
      revision,
      revisionHash,
    );
    const recipientCompanyId = revision.participants?.quoteRecipient.companyId ?? quotation.requesterCompanyId;
    const company = recipientCompanyId
      ? await this.loadCustomerCompany(this.prisma, recipientCompanyId)
      : null;
    const recipients = company ? this.recipientCandidates(company) : [];
    const identities = await this.outboundEmail.listIdentities(actor);
    const documentRows = await this.prisma.docGeneratedDocument.findMany({
      where: {
        tenantId: this.tenantId,
        entityType: 'quotation',
        entityId: quotation.id,
        documentType: 'quotation',
        sourceRevisionId: revision.revisionId,
        sourceRevisionNo: revision.revisionNo,
      },
      orderBy: [{ version: 'desc' }, { createdAt: 'desc' }],
    });
    const generatedDocuments = documentRows
      .filter((document) =>
        this.validArtifact(document, false, revisionHash),
      )
      .map((document) => ({
        id: document.id,
        title: document.title,
        language: document.language as QuotationDeliveryLanguage,
        sourceRevisionId: document.sourceRevisionId!,
        sourceRevisionNo: document.sourceRevisionNo!,
        artifactSha256: document.artifactSha256!,
        artifactSize: document.artifactSize!,
        sendStatus: document.sendStatus,
      }));
    const deliveryRows = await this.prisma.salesQuotationDelivery.findMany({
      where: { tenantId: this.tenantId, quotationId },
      include: { attempts: { orderBy: { attemptNo: 'desc' }, take: 1 } },
      orderBy: { createdAt: 'desc' },
      take: 25,
    });
    const currentDelivery = deliveryRows.find(
      (delivery) => delivery.id === quotation.currentDeliveryId,
    );
    const blockers: QuotationDeliveryContext['blockers'] = [];
    if (hasUnresolvedQuotationQuantity(revision.lines)) blockers.push(quotationQuantityRequired);
    if (hasUnpricedRequestLines(revision.lines)) blockers.push(quotationPriceRequired);
    if (!recipientCompanyId || !company) {
      blockers.push({
        code: 'CUSTOMER_COMPANY_REQUIRED',
        message: 'Quotation must reference an active customer company',
      });
    }
    if (!recipients.length) {
      blockers.push({
        code: 'RECIPIENT_NOT_AVAILABLE',
        message: 'Customer has no active email contact or channel',
      });
    }
    if (!identities.some((identity) => identity.ready)) {
      blockers.push({
        code: 'SENDER_IDENTITY_NOT_AVAILABLE',
        message: 'No ready actor-owned Gmail or SMTP identity is configured',
      });
    }
    if (!generatedDocuments.length) {
      blockers.push({
        code: 'CURRENT_REVISION_PDF_REQUIRED',
        message: 'Generate an immutable PDF for the exact current revision',
      });
    }
    if (!approvalValid) {
      blockers.push({
        code: 'CURRENT_REVISION_APPROVAL_REQUIRED',
        message: 'The exact current revision requires valid approval',
      });
    }
    if (!this.quotationStatusSendable(quotation.status, approvalRequired)) {
      blockers.push({
        code: 'QUOTATION_NOT_SENDABLE',
        message: 'Quotation state does not allow customer delivery',
      });
    }
    if (ACTIVE_STATES.has(quotation.deliveryState)) {
      blockers.push({
        code:
          quotation.deliveryState === 'outcome_unknown'
            ? 'DELIVERY_OUTCOME_UNKNOWN'
            : 'DELIVERY_ALREADY_ACTIVE',
        message:
          quotation.deliveryState === 'outcome_unknown'
            ? 'Resolve the unknown delivery outcome before another send'
            : 'Quotation already has an active or completed delivery',
      });
    }
    const defaultLanguage = this.normalizeLanguage(
      requestedLanguage ?? company?.communicationLanguage,
    );
    const draft = this.defaultDraft(
      defaultLanguage,
      quotation.quotationNo,
      company?.displayName ?? quotation.requesterCompanyName,
    );
    return {
      quotation: {
        id: quotation.id,
        quotationNo: quotation.quotationNo,
        status: quotation.status,
        deliveryState: quotation.deliveryState,
        currentRevision: {
          revisionId: revision.revisionId,
          revisionNo: revision.revisionNo,
          snapshotHash: revisionHash,
          approvalRequired,
          approvalValid,
        },
        customerCompanyId: recipientCompanyId,
        customerCompanyName: revision.participants?.quoteRecipient.name ?? quotation.requesterCompanyName,
      },
      recipients,
      senderIdentities: identities.map((identity) => ({
        id: identity.id,
        provider: identity.provider,
        fromEmail: identity.fromEmail,
        displayName: identity.displayName,
        ready: identity.ready,
        reason: identity.reason,
      })),
      generatedDocuments,
      deliveries: deliveryRows.map((delivery) => {
        const attempt = delivery.attempts[0];
        return {
          id: delivery.id,
          status: delivery.status as QuotationDeliveryStatus,
          revisionId: delivery.revisionId,
          revisionNo: delivery.revisionNo,
          generatedDocumentId: delivery.documentId,
          recipientEmail: delivery.recipientEmail,
          senderFromEmail: delivery.senderFromEmail,
          subjectSnapshot: delivery.subjectSnapshot,
          rfcMessageId: delivery.rfcMessageId,
          providerMessageId: attempt?.providerMessageId ?? null,
          failureCode: attempt?.failureCode ?? null,
          failureDetail: attempt?.failureDetail ?? null,
          createdAt: delivery.createdAt.toISOString(),
          updatedAt: delivery.updatedAt.toISOString(),
        };
      }),
      draft: { language: defaultLanguage, ...draft },
      actions: {
        canSend: blockers.length === 0 && this.canMutate(actor),
        canLookupProvider:
          quotation.deliveryState === 'outcome_unknown' &&
          this.canMutate(actor) &&
          actor.id === currentDelivery?.senderUserId,
        canResolveUnknown:
          quotation.deliveryState === 'outcome_unknown' &&
          this.canResolveUnknown(actor, currentDelivery?.senderUserId),
      },
      blockers,
    };
  }

  async createDelivery(
    quotationId: string,
    body: CreateQuotationDeliveryRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<QuotationDeliveryResult> {
    this.assertActor(actor);
    this.assertUuid(quotationId, 'quotationId');
    this.assertDatabase();
    const key = this.validateIdempotencyKey(idempotencyKey);
    const normalized = this.normalizeCreate(body);
    const keyHash = hash(key);
    const requestHash = this.sendRequestHash(quotationId, actor, normalized);
    const completed = await this.completedOperationReplay(
      quotationId,
      'send',
      keyHash,
      requestHash,
    );
    if (completed) return completed;
    await this.recoverExpiredSending(quotationId, actor);
    const identity = await this.outboundEmail.resolveIdentity(
      normalized.senderIdentityId,
      actor,
    );
    const reserved = await this.reserveDelivery(
      quotationId,
      normalized,
      actor,
      identity,
      key,
    );
    if (reserved.replay) return { ...reserved.replay, replayed: true };

    let evidence: OutboundEmailSendEvidence;
    try {
      evidence = await this.outboundEmail.send(
        {
          identityId: identity.id,
          expectedIdentity: this.expectedIdentity(identity),
          to: reserved.recipient.email,
          subject: reserved.subject,
          bodyText: reserved.bodyText,
          attachments: [
            {
              fileName: reserved.attachmentFileName,
              mimeType: 'application/pdf',
              content: reserved.attachmentBytes,
              sha256: reserved.documentSha256,
            },
          ],
          rfcMessageId: reserved.rfcMessageId,
        },
        actor,
      );
    } catch (error) {
      const phase = classifyOutboundEmailError(error);
      return this.finalizeFailure(
        reserved,
        actor,
        phase === 'before_submission'
          ? 'failed_before_send'
          : 'outcome_unknown',
        this.failureCode(error),
        this.safeFailure(error),
      );
    }

    try {
      return await this.retrySerialization(() =>
        this.finalizeSent(reserved, evidence, actor),
      );
    } catch (error) {
      try {
        await this.finalizeFailure(
          reserved,
          actor,
          'outcome_unknown',
          'POST_PROVIDER_FINALIZATION_FAILED',
          this.safeFailure(error),
        );
      } catch {
        // The persisted sending reservation and lease remain the no-resend gate.
      }
      throw new ServiceUnavailableException({
        code: 'DELIVERY_OUTCOME_UNKNOWN',
        message:
          'The provider accepted the request but durable finalization is uncertain; do not resend automatically',
      });
    }
  }

  async lookupDelivery(
    deliveryId: string,
    actor: AuthUser,
  ): Promise<QuotationDeliveryLookupResult> {
    this.assertActor(actor);
    this.assertUuid(deliveryId, 'deliveryId');
    this.assertDatabase();
    const delivery = await this.prisma.salesQuotationDelivery.findFirst({
      where: { id: deliveryId, tenantId: this.tenantId },
    });
    if (!delivery) throw new NotFoundException('Quotation delivery not found');
    if (delivery.senderUserId !== actor.id) {
      throw new ForbiddenException(
        'Only the recorded sender can query this provider identity',
      );
    }
    const lookup = await this.outboundEmail.findSentByMessageId(
      delivery.senderIdentityId,
      delivery.rfcMessageId,
      actor,
    );
    return {
      deliveryId,
      status: lookup.status,
      providerMessageId: lookup.providerMessageId,
      checkedAt: new Date().toISOString(),
    };
  }

  async resolveUnknown(
    deliveryId: string,
    body: ResolveQuotationDeliveryRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<QuotationDeliveryResult> {
    this.assertActor(actor);
    this.assertUuid(deliveryId, 'deliveryId');
    this.assertDatabase();
    const key = this.validateIdempotencyKey(idempotencyKey);
    const decision = body.decision;
    if (!['confirmed_delivered', 'confirmed_not_delivered'].includes(decision)) {
      throw new BadRequestException('decision is invalid');
    }
    const evidenceNote = body.evidenceNote?.trim();
    if (!evidenceNote || evidenceNote.length > MAX_EVIDENCE_LENGTH) {
      throw new BadRequestException(
        `evidenceNote is required and must be ${MAX_EVIDENCE_LENGTH} characters or less`,
      );
    }
    const delivery = await this.prisma.salesQuotationDelivery.findFirst({
      where: { id: deliveryId, tenantId: this.tenantId },
    });
    if (!delivery) throw new NotFoundException('Quotation delivery not found');
    if (!this.canResolveUnknown(actor, delivery.senderUserId)) {
      throw new ForbiddenException(
        'Only the recorded sender or a settings.manage break-glass actor can resolve this delivery',
      );
    }
    const keyHash = hash(key);
    const requestHash = this.resolveRequestHash(
      deliveryId,
      actor,
      decision,
      evidenceNote,
    );
    const completed = await this.completedOperationReplay(
      delivery.quotationId,
      'resolve',
      keyHash,
      requestHash,
    );
    if (completed) return completed;
    let lookup: OutboundEmailLookupResult = {
      status: 'unknown',
      providerMessageId: null,
    };
    if (delivery.senderUserId === actor.id) {
      lookup = await this.outboundEmail.findSentByMessageId(
        delivery.senderIdentityId,
        delivery.rfcMessageId,
        actor,
      );
    }
    if (
      decision === 'confirmed_not_delivered' &&
      lookup.status === 'confirmed_delivered'
    ) {
      throw new ConflictException({
        code: 'DELIVERY_RESOLUTION_CONTRADICTS_PROVIDER',
        message: 'Provider evidence confirms this message was delivered',
      });
    }
    const outcome = await this.retrySerialization(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(tx, `quotation-delivery:${this.tenantId}:${delivery.quotationId}`);
          const current = await tx.salesQuotationDelivery.findFirst({
            where: { id: deliveryId, tenantId: this.tenantId },
            include: {
              quotation: true,
              attempts: { orderBy: { attemptNo: 'desc' }, take: 1 },
            },
          });
          if (!current) throw new NotFoundException('Quotation delivery not found');
          const existing =
            await tx.salesQuotationDeliveryOperation.findUnique({
              where: {
                tenantId_quotationId_kind_operationKeyHash: {
                  tenantId: this.tenantId,
                  quotationId: current.quotationId,
                  kind: 'resolve',
                  operationKeyHash: keyHash,
                },
              },
            });
          if (existing) {
            if (existing.requestHash !== requestHash) this.idempotencyConflict();
            if (existing.responseJson) {
              return {
                result: {
                  ...(existing.responseJson as unknown as QuotationDeliveryResult),
                  replayed: true,
                },
                audit: null as DurableAudit | null,
                linkedRfqId: null as string | null,
              };
            }
          }
          if (current.status !== 'outcome_unknown') {
            throw new ConflictException({
              code: 'DELIVERY_NOT_UNKNOWN',
              message: 'Only an unknown quotation delivery can be resolved',
            });
          }
          const operationId = existing?.id ?? randomUUID();
          if (!existing) {
            await tx.salesQuotationDeliveryOperation.create({
              data: {
                id: operationId,
                tenantId: this.tenantId,
                quotationId: current.quotationId,
                deliveryId: current.id,
                kind: 'resolve',
                actorUserId: actor.id,
                operationKeyHash: keyHash,
                requestHash,
                status: 'running',
              },
            });
          }
          const now = new Date();
          const resolution = {
            resolvedByUserId: actor.id,
            resolvedByLogin: actor.login,
            resolvedAt: now,
            resolutionDecision: decision,
            resolutionEvidenceNote: evidenceNote,
            providerLookupStatus: lookup.status,
            providerLookupMessageId: lookup.providerMessageId,
          };
          let quotationStatus = current.quotation.status;
          let sentAt = current.quotation.sentAt;
          let linkedRfqId: string | null = null;
          if (decision === 'confirmed_delivered') {
            const finalized = await this.applyDeliveredDomainState(
              tx,
              current,
              now,
              'confirmed_delivered',
            );
            quotationStatus = finalized.quotationStatus;
            sentAt = now;
            linkedRfqId = finalized.linkedRfqId;
          } else {
            await tx.salesQuotation.updateMany({
              where: { id: current.quotationId, tenantId: this.tenantId },
              data: {
                deliveryState: 'confirmed_not_delivered',
                currentDeliveryId: current.id,
                sentAt: null,
                sentByUserId: null,
              },
            });
          }
          await tx.salesQuotationDelivery.update({
            where: { id: current.id },
            data: {
              status: decision,
              activeSlot: decision === 'confirmed_delivered' ? 'active' : null,
              ...resolution,
            },
          });
          const result = this.resultFrom({
            deliveryId: current.id,
            quotationId: current.quotationId,
            revisionId: current.revisionId,
            revisionNo: current.revisionNo,
            documentId: current.documentId,
            quotationStatus,
            deliveryState: decision,
            status: decision,
            recipientEmail: current.recipientEmail,
            senderFromEmail: current.senderFromEmail,
            providerMessageId:
              lookup.providerMessageId ?? current.attempts[0]?.providerMessageId ?? null,
            rfcMessageId: current.rfcMessageId,
            sentAt,
          });
          const audit = await this.audit.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'quotation.delivery_resolved',
              entityType: 'quotation',
              entityId: current.quotationId,
              entityLabel: current.quotation.quotationNo,
              detail: {
                deliveryId: current.id,
                decision,
                evidenceNote,
                providerLookupStatus: lookup.status,
                providerLookupMessageId: lookup.providerMessageId,
              },
            },
            operationId,
            tx,
          );
          await tx.salesQuotationDeliveryOperation.update({
            where: { id: operationId },
            data: { status: 'completed', responseJson: asJson(result) },
          });
          return { result, audit, linkedRfqId };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
    if (outcome.audit) this.audit.rememberEvent(outcome.audit);
    await this.refreshCaches(outcome.linkedRfqId);
    return outcome.result;
  }

  private async reserveDelivery(
    quotationId: string,
    body: NormalizedCreateRequest,
    actor: AuthUser,
    identity: OutboundEmailIdentity,
    idempotencyKey: string,
  ): Promise<ReservedDelivery> {
    const keyHash = hash(idempotencyKey);
    const requestHash = this.sendRequestHash(quotationId, actor, body);
    return this.retrySerialization(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(tx, `quotation-delivery:${this.tenantId}:${quotationId}`);
          const existing =
            await tx.salesQuotationDeliveryOperation.findUnique({
              where: {
                tenantId_quotationId_kind_operationKeyHash: {
                  tenantId: this.tenantId,
                  quotationId,
                  kind: 'send',
                  operationKeyHash: keyHash,
                },
              },
              include: {
                delivery: {
                  include: {
                    attempts: { orderBy: { attemptNo: 'desc' }, take: 1 },
                  },
                },
              },
            });
          if (existing) {
            if (existing.requestHash !== requestHash) this.idempotencyConflict();
            if (existing.responseJson && existing.delivery) {
              return this.emptyReserved(identity, {
                ...(existing.responseJson as unknown as QuotationDeliveryResult),
                replayed: true,
              });
            }
            throw new ConflictException({
              code: 'DELIVERY_IN_PROGRESS',
              message: 'This quotation delivery operation is already in progress',
              deliveryId: existing.deliveryId,
            });
          }
          const quotation = await this.loadQuotation(tx, quotationId);
          const revision = this.currentRevision(quotation.revisionsJson);
          assertQuotationReadyForIssue(revision.lines);
          const approvalRequired = quotation.approvalRequired ||
            (await quotationMarginBreaches(tx, this.tenantId, revision.lines)).size > 0;
          const revisionHash = this.revisionSnapshotHash(revision);
          if (
            revision.revisionId !== body.revisionId ||
            revision.revisionNo !== body.revisionNo
          ) {
            throw new ConflictException({
              code: 'QUOTATION_REVISION_CHANGED',
              message: 'Quotation revision changed; reload before sending',
            });
          }
          const approval = this.approvalContext(quotation.approvalContextJson);
          if (
            !this.approvalValid(
              approvalRequired,
              quotation.approvalState,
              approval,
              revision,
              revisionHash,
            )
          ) {
            throw new ConflictException({
              code: 'CURRENT_REVISION_APPROVAL_REQUIRED',
              message: 'The exact current revision is not validly approved',
            });
          }
          if (!this.quotationStatusSendable(quotation.status, approvalRequired)) {
            throw new ConflictException({
              code: 'QUOTATION_NOT_SENDABLE',
              message: 'Quotation state does not allow customer delivery',
            });
          }
          if (ACTIVE_STATES.has(quotation.deliveryState)) {
            throw new ConflictException({
              code:
                quotation.deliveryState === 'outcome_unknown'
                  ? 'DELIVERY_OUTCOME_UNKNOWN'
                  : 'DELIVERY_ALREADY_ACTIVE',
              message: 'Resolve the current delivery before another provider call',
            });
          }
          const recipientCompanyId = revision.participants?.quoteRecipient.companyId ?? quotation.requesterCompanyId;
          if (!recipientCompanyId) {
            throw new ConflictException({
              code: 'CUSTOMER_COMPANY_REQUIRED',
              message: 'Quotation has no server-authorized customer company',
            });
          }
          // Serialize exact selected-channel admission with personal channel erasure.
          // Re-read through the native active-channel query only AFTER the lock.
          if (body.recipientCandidateId.startsWith('channel:')) {
            const channelId = body.recipientCandidateId.slice('channel:'.length);
            await tx.$executeRaw`SELECT id FROM crm_company_channels WHERE id = ${channelId}::uuid AND "tenantId" = ${this.tenantId} AND "companyId" = ${recipientCompanyId}::uuid FOR UPDATE`;
          }
          const company = await this.loadCustomerCompany(
            tx,
            recipientCompanyId,
          );
          if (!company) {
            throw new ConflictException({
              code: 'CUSTOMER_COMPANY_REQUIRED',
              message: 'Quotation customer company is unavailable',
            });
          }
          const recipient = this.recipientCandidates(company).find(
            (candidate) => candidate.id === body.recipientCandidateId,
          );
          if (!recipient) {
            throw new ConflictException({
              code: 'RECIPIENT_NOT_AVAILABLE',
              message: 'Selected customer recipient is no longer authorized',
            });
          }
          const document = await tx.docGeneratedDocument.findFirst({
            where: {
              id: body.generatedDocumentId,
              tenantId: this.tenantId,
              entityType: 'quotation',
              entityId: quotation.id,
              documentType: 'quotation',
              sourceRevisionId: revision.revisionId,
              sourceRevisionNo: revision.revisionNo,
              language: body.language,
              sendStatus: 'created',
            },
          });
          if (
            !document ||
            !this.validArtifact(document, true, revisionHash)
          ) {
            throw new ConflictException({
              code: 'CURRENT_REVISION_PDF_REQUIRED',
              message:
                'Selected document is not an immutable PDF for this exact revision and tenant',
            });
          }
          const attachmentBytes = Buffer.from(document.pdfContent!);
          const deliveryId = randomUUID();
          const attemptId = randomUUID();
          const operationId = randomUUID();
          const rfcMessageId = `<quotation-${deliveryId}@${this.safeMessageDomain(
            this.tenantId,
          )}>`;
          const attachmentFileName = this.attachmentFileName(
            quotation.quotationNo,
            revision.revisionNo,
            body.language,
          );
          const documentSnapshot = {
            id: document.id,
            title: document.title,
            version: document.version,
            language: document.language,
            createdAt: document.createdAt.toISOString(),
            createdByLogin: document.createdByLogin,
            sourceRevisionId: document.sourceRevisionId,
            sourceRevisionNo: document.sourceRevisionNo,
            sourceRevisionSnapshotHash: revisionHash,
            artifactSha256: document.artifactSha256,
            artifactSize: document.artifactSize,
          };
          const payloadHash = hash(
            stableStringify({
              revisionHash,
              documentSnapshot,
              recipient: recipient.email,
              sender: identity.fingerprint,
              subject: body.subject,
              bodyText: body.bodyText,
              rfcMessageId,
            }),
          );
          const legalSnapshot =
            document.legalSnapshotJson &&
            typeof document.legalSnapshotJson === 'object' &&
            !Array.isArray(document.legalSnapshotJson)
              ? (document.legalSnapshotJson as Record<string, unknown>)
              : null;
          const preparerUserId =
            typeof legalSnapshot?.generatedByUserId === 'string' &&
            UUID_PATTERN.test(legalSnapshot.generatedByUserId)
              ? legalSnapshot.generatedByUserId
              : null;
          const approverUserId =
            approval?.state === 'approved' ? approval.decidedBy?.userId ?? null : null;
          const approverLogin =
            approval?.state === 'approved' ? approval.decidedBy?.login ?? null : null;
          await tx.salesQuotationDelivery.create({
            data: {
              id: deliveryId,
              tenantId: this.tenantId,
              quotationId: quotation.id,
              revisionId: revision.revisionId,
              revisionNo: revision.revisionNo,
              revisionSnapshotHash: revisionHash,
              revisionSnapshotJson: asJson(revision),
              approvalSnapshotJson: approval ? asJson(approval) : Prisma.DbNull,
              documentId: document.id,
              documentSha256: document.artifactSha256!,
              documentSize: document.artifactSize!,
              documentLanguage: document.language,
              documentTitle: document.title,
              documentSnapshotJson: asJson(documentSnapshot),
              attachmentFileName,
              status: 'sending',
              activeSlot: 'active',
              provider: identity.provider,
              senderIdentityId: identity.id,
              senderConnectionId: identity.connectionId,
              senderIdentityVersion: identity.version,
              senderIdentityFingerprint: identity.fingerprint,
              senderOwnership: identity.ownership,
              senderAuthorizationVersion: identity.authorizationVersion,
              senderAuthorizationFingerprint:
                identity.authorizationFingerprint,
              senderFromEmail: identity.fromEmail,
              senderDisplayName: identity.displayName,
              customerCompanyId: company.id,
              recipientSourceType: recipient.sourceType,
              recipientSourceId: recipient.sourceId,
              recipientContactId:
                recipient.sourceType === 'contact' ? recipient.sourceId : null,
              recipientChannelId:
                recipient.sourceType === 'channel' ? recipient.sourceId : null,
              recipientEmail: recipient.email,
              recipientDisplayName: recipient.displayName,
              language: body.language,
              subjectSnapshot: body.subject,
              bodyTextSnapshot: body.bodyText,
              bodyHtmlSnapshot: null,
              preparerUserId,
              preparerLogin: document.createdByLogin,
              editorUserId: actor.id,
              editorLogin: actor.login,
              approverUserId,
              approverLogin,
              senderUserId: actor.id,
              senderLogin: actor.login,
              payloadHash,
              requestHash,
              rfcMessageId,
              attempts: {
                create: {
                  id: attemptId,
                  attemptNo: 1,
                  status: 'sending',
                  leaseToken: randomUUID(),
                  leaseUntil: new Date(Date.now() + ATTEMPT_LEASE_MS),
                  provider: identity.provider,
                  identityId: identity.id,
                  fromEmail: identity.fromEmail,
                  rfcMessageId,
                  startedAt: new Date(),
                },
              },
            },
          });
          await tx.salesQuotationDeliveryOperation.create({
            data: {
              id: operationId,
              tenantId: this.tenantId,
              quotationId: quotation.id,
              deliveryId,
              kind: 'send',
              actorUserId: actor.id,
              operationKeyHash: keyHash,
              requestHash,
              status: 'running',
            },
          });
          const reserved = await tx.salesQuotation.updateMany({
            where: {
              id: quotation.id,
              tenantId: this.tenantId,
              currentRevisionNo: revision.revisionNo,
            },
            data: { deliveryState: 'sending', currentDeliveryId: deliveryId },
          });
          if (reserved.count !== 1) {
            throw new ConflictException('Quotation changed during delivery reservation');
          }
          return {
            deliveryId,
            attemptId,
            quotationId: quotation.id,
            quotationNo: quotation.quotationNo,
            revisionId: revision.revisionId,
            revisionNo: revision.revisionNo,
            documentId: document.id,
            documentSha256: document.artifactSha256!,
            attachmentFileName,
            attachmentBytes,
            identity,
            recipient,
            subject: body.subject,
            bodyText: body.bodyText,
            rfcMessageId,
            replay: null,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  private async finalizeSent(
    reserved: ReservedDelivery,
    evidence: OutboundEmailSendEvidence,
    actor: AuthUser,
  ): Promise<QuotationDeliveryResult> {
    this.assertEvidence(reserved, evidence);
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        await this.lock(
          tx,
          `quotation-delivery:${this.tenantId}:${reserved.quotationId}`,
        );
        const delivery = await tx.salesQuotationDelivery.findFirst({
          where: { id: reserved.deliveryId, tenantId: this.tenantId },
          include: {
            quotation: true,
            attempts: { orderBy: { attemptNo: 'desc' }, take: 1 },
          },
        });
        if (!delivery) throw new NotFoundException('Quotation delivery not found');
        const operation =
          await tx.salesQuotationDeliveryOperation.findFirstOrThrow({
            where: {
              tenantId: this.tenantId,
              deliveryId: delivery.id,
              kind: 'send',
            },
          });
        if (operation.responseJson) {
          return {
            result: operation.responseJson as unknown as QuotationDeliveryResult,
            audit: null as DurableAudit | null,
            linkedRfqId: null as string | null,
          };
        }
        if (delivery.status !== 'sending') {
          throw new ConflictException('Delivery is not awaiting finalization');
        }
        const sentAt = new Date(evidence.acceptedAt);
        const finalized = await this.applyDeliveredDomainState(
          tx,
          delivery,
          sentAt,
          'sent',
        );
        await tx.salesQuotationDelivery.update({
          where: { id: delivery.id },
          data: { status: 'sent', activeSlot: 'active' },
        });
        await tx.salesQuotationDeliveryAttempt.update({
          where: { id: reserved.attemptId },
          data: {
            status: 'sent',
            providerMessageId: evidence.providerMessageId,
            failureCode: null,
            failureDetail: null,
            leaseToken: null,
            leaseUntil: null,
            finishedAt: sentAt,
          },
        });
        const result = this.resultFrom({
          deliveryId: delivery.id,
          quotationId: delivery.quotationId,
          revisionId: delivery.revisionId,
          revisionNo: delivery.revisionNo,
          documentId: delivery.documentId,
          quotationStatus: finalized.quotationStatus,
          deliveryState: 'sent',
          status: 'sent',
          recipientEmail: delivery.recipientEmail,
          senderFromEmail: delivery.senderFromEmail,
          providerMessageId: evidence.providerMessageId,
          rfcMessageId: delivery.rfcMessageId,
          sentAt,
        });
        const audit = await this.audit.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'quotation.delivered',
            entityType: 'quotation',
            entityId: delivery.quotationId,
            entityLabel: delivery.quotation.quotationNo,
            detail: {
              deliveryId: delivery.id,
              revisionId: delivery.revisionId,
              revisionNo: delivery.revisionNo,
              revisionSnapshotHash: delivery.revisionSnapshotHash,
              generatedDocumentId: delivery.documentId,
              documentSha256: delivery.documentSha256,
              documentSize: delivery.documentSize,
              preparerUserId: delivery.preparerUserId,
              preparerLogin: delivery.preparerLogin,
              editorUserId: delivery.editorUserId,
              editorLogin: delivery.editorLogin,
              approverUserId: delivery.approverUserId,
              approverLogin: delivery.approverLogin,
              senderUserId: delivery.senderUserId,
              senderLogin: delivery.senderLogin,
              provider: evidence.provider,
              senderIdentityId: evidence.identityId,
              senderFromEmail: evidence.fromEmail,
              recipientSourceType: delivery.recipientSourceType,
              recipientSourceId: delivery.recipientSourceId,
              recipientEmail: delivery.recipientEmail,
              providerMessageId: evidence.providerMessageId,
              rfcMessageId: evidence.rfcMessageId,
              payloadHash: delivery.payloadHash,
            },
          },
          operation.id,
          tx,
        );
        await tx.salesQuotationDeliveryOperation.update({
          where: { id: operation.id },
          data: { status: 'completed', responseJson: asJson(result) },
        });
        return { result, audit, linkedRfqId: finalized.linkedRfqId };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    if (outcome.audit) this.audit.rememberEvent(outcome.audit);
    await this.refreshCaches(outcome.linkedRfqId);
    return outcome.result;
  }

  private async applyDeliveredDomainState(
    tx: Tx,
    delivery: {
      id: string;
      quotationId: string;
      revisionId: string;
      revisionNo: number;
      revisionSnapshotHash: string;
      documentId: string;
      documentSha256: string;
      documentSize: number;
      senderUserId: string;
      senderLogin: string;
      quotation: Prisma.SalesQuotationGetPayload<Record<string, never>>;
    },
    sentAt: Date,
    deliveryState: 'sent' | 'confirmed_delivered',
  ): Promise<{ quotationStatus: string; linkedRfqId: string | null }> {
    const revisions = this.revisions(delivery.quotation.revisionsJson);
    const revision = revisions.find(
      (candidate) =>
        candidate.revisionId === delivery.revisionId &&
        candidate.revisionNo === delivery.revisionNo,
    );
    if (
      !revision ||
      delivery.quotation.currentRevisionNo !== delivery.revisionNo ||
      this.revisionSnapshotHash(revision) !== delivery.revisionSnapshotHash
    ) {
      throw new ConflictException({
        code: 'QUOTATION_REVISION_CHANGED',
        message: 'Quotation changed after delivery reservation',
      });
    }
    revision.status = 'sent';
    revision.sentAt = sentAt.toISOString();
    const timeline = this.timeline(delivery.quotation.timelineJson);
    timeline.unshift({
      at: sentAt.toISOString(),
      label: `Revision ${revision.revisionNo} delivered to customer`,
      actor: delivery.senderLogin,
    });
    const documentUpdated = await tx.docGeneratedDocument.updateMany({
      where: {
        id: delivery.documentId,
        tenantId: this.tenantId,
        entityType: 'quotation',
        entityId: delivery.quotationId,
        sourceRevisionId: delivery.revisionId,
        sourceRevisionNo: delivery.revisionNo,
        artifactSha256: delivery.documentSha256,
        artifactSize: delivery.documentSize,
        sendStatus: 'created',
      },
      data: { sendStatus: 'sent', sentAt },
    });
    if (documentUpdated.count !== 1) {
      throw new ConflictException({
        code: 'QUOTATION_DOCUMENT_CHANGED',
        message: 'Generated PDF changed before delivery finalization',
      });
    }
    const quotationUpdated = await tx.salesQuotation.updateMany({
      where: {
        id: delivery.quotationId,
        tenantId: this.tenantId,
        currentRevisionNo: delivery.revisionNo,
      },
      data: {
        status: 'sent',
        revisionsJson: asJson(revisions),
        timelineJson: asJson(timeline),
        totalAmount: revision.totalAmount,
        validUntil: revision.validUntil,
        deliveryState,
        currentDeliveryId: delivery.id,
        sentAt,
        sentByUserId: delivery.senderUserId,
      },
    });
    if (quotationUpdated.count !== 1) {
      throw new ConflictException('Quotation changed before delivery finalization');
    }
    if (delivery.quotation.linkedRfqId) {
      await this.rfqs.persistQuotationLinkTx(
        tx,
        delivery.quotation.linkedRfqId,
        {
          id: delivery.quotationId,
          quotationNo: delivery.quotation.quotationNo,
          status: 'sent',
          currentRevisionNo: delivery.revisionNo,
        },
        sentAt.toISOString(),
      );
    }
    return {
      quotationStatus: 'sent',
      linkedRfqId: delivery.quotation.linkedRfqId,
    };
  }

  private async finalizeFailure(
    reserved: ReservedDelivery,
    actor: AuthUser,
    status: 'failed_before_send' | 'outcome_unknown',
    failureCode: string,
    failureDetail: string,
  ): Promise<QuotationDeliveryResult> {
    const outcome = await this.retrySerialization(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(
            tx,
            `quotation-delivery:${this.tenantId}:${reserved.quotationId}`,
          );
          const delivery = await tx.salesQuotationDelivery.findFirst({
            where: { id: reserved.deliveryId, tenantId: this.tenantId },
            include: {
              quotation: true,
              attempts: { orderBy: { attemptNo: 'desc' }, take: 1 },
            },
          });
          if (!delivery) throw new NotFoundException('Quotation delivery not found');
          const operation =
            await tx.salesQuotationDeliveryOperation.findFirstOrThrow({
              where: {
                tenantId: this.tenantId,
                deliveryId: delivery.id,
                kind: 'send',
              },
            });
          if (operation.responseJson) {
            return {
              result: operation.responseJson as unknown as QuotationDeliveryResult,
              audit: null as DurableAudit | null,
            };
          }
          await tx.salesQuotationDelivery.update({
            where: { id: delivery.id },
            data: {
              status,
              activeSlot: status === 'outcome_unknown' ? 'active' : null,
            },
          });
          await tx.salesQuotationDeliveryAttempt.update({
            where: { id: reserved.attemptId },
            data: {
              status,
              failureCode,
              failureDetail,
              leaseToken: null,
              leaseUntil: null,
              finishedAt: new Date(),
            },
          });
          await tx.salesQuotation.updateMany({
            where: { id: delivery.quotationId, tenantId: this.tenantId },
            data: {
              deliveryState: status,
              currentDeliveryId: delivery.id,
              sentAt: null,
              sentByUserId: null,
            },
          });
          const result = this.resultFrom({
            deliveryId: delivery.id,
            quotationId: delivery.quotationId,
            revisionId: delivery.revisionId,
            revisionNo: delivery.revisionNo,
            documentId: delivery.documentId,
            quotationStatus: delivery.quotation.status,
            deliveryState: status,
            status,
            recipientEmail: delivery.recipientEmail,
            senderFromEmail: delivery.senderFromEmail,
            providerMessageId: null,
            rfcMessageId: delivery.rfcMessageId,
            sentAt: delivery.quotation.sentAt,
          });
          const audit = await this.audit.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'quotation.delivery_failed',
              entityType: 'quotation',
              entityId: delivery.quotationId,
              entityLabel: delivery.quotation.quotationNo,
              detail: {
                deliveryId: delivery.id,
                status,
                failureCode,
                rfcMessageId: delivery.rfcMessageId,
              },
            },
            operation.id,
            tx,
          );
          await tx.salesQuotationDeliveryOperation.update({
            where: { id: operation.id },
            data: { status: 'completed', responseJson: asJson(result) },
          });
          return { result, audit };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
    if (outcome.audit) this.audit.rememberEvent(outcome.audit);
    await this.refreshCaches(null);
    return outcome.result;
  }

  private async recoverExpiredSending(
    quotationId: string,
    actor: AuthUser,
  ): Promise<void> {
    const expired = await this.prisma.salesQuotationDelivery.findFirst({
      where: {
        tenantId: this.tenantId,
        quotationId,
        status: 'sending',
        attempts: {
          some: { status: 'sending', leaseUntil: { lte: new Date() } },
        },
      },
      include: { attempts: { orderBy: { attemptNo: 'desc' }, take: 1 } },
    });
    if (!expired) return;
    let lookup: OutboundEmailLookupResult = {
      status: 'unknown',
      providerMessageId: null,
    };
    if (expired.senderUserId === actor.id) {
      lookup = await this.outboundEmail.findSentByMessageId(
        expired.senderIdentityId,
        expired.rfcMessageId,
        actor,
      );
    }
    await this.prisma.$transaction(
      async (tx) => {
        await this.lock(tx, `quotation-delivery:${this.tenantId}:${quotationId}`);
        const current = await tx.salesQuotationDelivery.findFirst({
          where: { id: expired.id, tenantId: this.tenantId, status: 'sending' },
          include: {
            quotation: true,
            attempts: { orderBy: { attemptNo: 'desc' }, take: 1 },
          },
        });
        const attempt = current?.attempts[0];
        if (!current || !attempt || !attempt.leaseUntil || attempt.leaseUntil > new Date()) {
          return;
        }
        const operation =
          await tx.salesQuotationDeliveryOperation.findFirstOrThrow({
            where: {
              tenantId: this.tenantId,
              deliveryId: current.id,
              kind: 'send',
            },
          });
        const finishedAt = new Date();
        await tx.salesQuotationDelivery.update({
          where: { id: current.id },
          data: {
            status: 'outcome_unknown',
            activeSlot: 'active',
            providerLookupStatus: lookup.status,
            providerLookupMessageId: lookup.providerMessageId,
          },
        });
        await tx.salesQuotationDeliveryAttempt.update({
          where: { id: attempt.id },
          data: {
            status: 'outcome_unknown',
            providerMessageId: lookup.providerMessageId,
            failureCode: 'DELIVERY_LEASE_EXPIRED',
            failureDetail:
              'Provider outcome was not durably finalized before the sending lease expired',
            leaseToken: null,
            leaseUntil: null,
            finishedAt,
          },
        });
        await tx.salesQuotation.updateMany({
          where: { id: quotationId, tenantId: this.tenantId },
          data: {
            deliveryState: 'outcome_unknown',
            currentDeliveryId: current.id,
            sentAt: null,
            sentByUserId: null,
          },
        });
        const result = this.resultFrom({
          deliveryId: current.id,
          quotationId,
          revisionId: current.revisionId,
          revisionNo: current.revisionNo,
          documentId: current.documentId,
          quotationStatus: current.quotation.status,
          deliveryState: 'outcome_unknown',
          status: 'outcome_unknown',
          recipientEmail: current.recipientEmail,
          senderFromEmail: current.senderFromEmail,
          providerMessageId: lookup.providerMessageId,
          rfcMessageId: current.rfcMessageId,
          sentAt: null,
        });
        await this.audit.recordEventDurably(
          {
            actorUserId: current.senderUserId,
            actorLogin: current.senderLogin,
            action: 'quotation.delivery_lease_expired',
            entityType: 'quotation',
            entityId: quotationId,
            entityLabel: current.quotation.quotationNo,
            detail: {
              deliveryId: current.id,
              rfcMessageId: current.rfcMessageId,
              providerLookupStatus: lookup.status,
              providerLookupMessageId: lookup.providerMessageId,
            },
          },
          operation.id,
          tx,
        );
        await tx.salesQuotationDeliveryOperation.update({
          where: { id: operation.id },
          data: { status: 'completed', responseJson: asJson(result) },
        });
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    await this.refreshCaches(null);
  }

  private async loadQuotation(client: Tx | PrismaService, quotationId: string) {
    const quotation = await client.salesQuotation.findFirst({
      where: { id: quotationId, tenantId: this.tenantId },
    });
    if (!quotation) throw new NotFoundException('Quotation not found');
    return quotation;
  }

  private async loadCustomerCompany(client: Tx | PrismaService, companyId: string) {
    return client.crmCompany.findFirst({
      where: { id: companyId, tenantId: this.tenantId, isActive: true },
      include: {
        contacts: {
          where: { isActive: true, email: { not: null } },
          orderBy: [{ isPrimary: 'desc' }, { fullName: 'asc' }],
        },
        channels: {
          where: { isActive: true, platform: 'email' },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
  }

  private recipientCandidates(
    company: NonNullable<Awaited<ReturnType<QuotationDeliveryService['loadCustomerCompany']>>>,
  ): RecipientCandidate[] {
    const result: RecipientCandidate[] = [];
    const seen = new Set<string>();
    for (const contact of company.contacts) {
      const email = contact.email?.trim().toLowerCase();
      if (!email || !this.validEmail(email) || seen.has(email)) continue;
      seen.add(email);
      result.push({
        id: `contact:${contact.id}`,
        sourceType: 'contact',
        sourceId: contact.id,
        email,
        displayName: contact.fullName,
        isRecommended: contact.isPrimary,
      });
    }
    for (const channel of company.channels) {
      const email = channel.externalId.trim().toLowerCase();
      if (!this.validEmail(email) || seen.has(email)) continue;
      seen.add(email);
      result.push({
        id: `channel:${channel.id}`,
        sourceType: 'channel',
        sourceId: channel.id,
        email,
        displayName: channel.label,
        isRecommended: result.length === 0,
      });
    }
    return result;
  }

  private validArtifact(
    document: {
      pdfContent: Uint8Array | null;
      artifactSha256: string | null;
      artifactSize: number | null;
      sourceRevisionId: string | null;
      sourceRevisionNo: number | null;
      language: string;
      sendStatus: string;
      legalSnapshotJson: Prisma.JsonValue | null;
      renderSnapshotJson: Prisma.JsonValue | null;
    },
    requireCreated: boolean,
    expectedRevisionSnapshotHash: string,
  ): boolean {
    if (
      !document.pdfContent ||
      !document.artifactSha256 ||
      !document.artifactSize ||
      !document.sourceRevisionId ||
      !document.sourceRevisionNo ||
      !QUOTATION_DELIVERY_LANGUAGES.includes(
        document.language as QuotationDeliveryLanguage,
      ) ||
      (requireCreated && document.sendStatus !== 'created')
    ) {
      return false;
    }
    const snapshotHash = this.documentRevisionSnapshotHash(document);
    if (snapshotHash !== expectedRevisionSnapshotHash) return false;
    const bytes = Buffer.from(document.pdfContent);
    return (
      bytes.length === document.artifactSize &&
      bytes.subarray(0, 5).toString('ascii') === '%PDF-' &&
      hashBytes(bytes) === document.artifactSha256
    );
  }

  private documentRevisionSnapshotHash(document: {
    legalSnapshotJson: Prisma.JsonValue | null;
    renderSnapshotJson: Prisma.JsonValue | null;
  }): string | null {
    const readHash = (value: Prisma.JsonValue | null): string | null => {
      if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
      const candidate = (value as Record<string, unknown>)[
        'sourceRevisionSnapshotHash'
      ];
      return typeof candidate === 'string' && /^[a-f0-9]{64}$/i.test(candidate)
        ? candidate
        : null;
    };
    const legalHash = readHash(document.legalSnapshotJson);
    const renderHash = readHash(document.renderSnapshotJson);
    return legalHash && renderHash && legalHash === renderHash
      ? legalHash
      : null;
  }

  private normalizeCreate(body: CreateQuotationDeliveryRequest): NormalizedCreateRequest {
    this.assertUuid(body.generatedDocumentId, 'generatedDocumentId');
    const revisionId = body.revisionId?.trim();
    if (!revisionId || revisionId.length > 200) {
      throw new BadRequestException('revisionId is invalid');
    }
    if (!Number.isInteger(body.revisionNo) || body.revisionNo < 1) {
      throw new BadRequestException('revisionNo is invalid');
    }
    const candidate = body.recipientCandidateId?.trim();
    if (!/^(contact|channel):[0-9a-f-]{36}$/i.test(candidate ?? '')) {
      throw new BadRequestException('recipientCandidateId is invalid');
    }
    const senderIdentityId = body.senderIdentityId?.trim();
    if (!senderIdentityId || senderIdentityId.length > 100) {
      throw new BadRequestException('senderIdentityId is invalid');
    }
    if (!QUOTATION_DELIVERY_LANGUAGES.includes(body.language)) {
      throw new BadRequestException('language is invalid');
    }
    const subject = body.subject?.trim();
    if (
      !subject ||
      subject.length > MAX_SUBJECT_LENGTH ||
      /[\r\n]/.test(subject)
    ) {
      throw new BadRequestException('subject is invalid');
    }
    const bodyText = body.bodyText?.trim();
    if (!bodyText || bodyText.length > MAX_BODY_LENGTH) {
      throw new BadRequestException('bodyText is invalid');
    }
    if (body.bodyHtml != null) {
      throw new BadRequestException(
        'Caller-supplied HTML is not accepted; use the bounded plain-text draft',
      );
    }
    return {
      revisionId,
      revisionNo: body.revisionNo,
      generatedDocumentId: body.generatedDocumentId.toLowerCase(),
      recipientCandidateId: candidate,
      senderIdentityId,
      language: body.language,
      subject,
      bodyText,
      bodyHtml: null,
    };
  }

  private approvalValid(
    approvalRequired: boolean,
    approvalState: string | null,
    approval: QuotationApprovalContext | null,
    revision: QuotationRevision,
    revisionHash: string,
  ): boolean {
    if (!approvalRequired) return true;
    return Boolean(
      approvalState === 'approved' &&
        approval?.state === 'approved' &&
        approval.revisionId === revision.revisionId &&
        approval.revisionNo === revision.revisionNo &&
        approval.revisionSnapshotHash === revisionHash &&
        approval.decidedBy?.userId &&
        approval.decidedBy.userId !== approval.requestedBy.userId,
    );
  }

  private quotationStatusSendable(status: string, approvalRequired: boolean) {
    return approvalRequired ? status === 'approved' : ['draft', 'approved'].includes(status);
  }

  private revisions(value: Prisma.JsonValue): QuotationRevision[] {
    if (!Array.isArray(value) || value.length === 0) {
      throw new ConflictException('Quotation revisions are unavailable');
    }
    return JSON.parse(JSON.stringify(value)) as QuotationRevision[];
  }

  private currentRevision(value: Prisma.JsonValue): QuotationRevision {
    const revisions = this.revisions(value);
    return revisions.reduce((latest, revision) =>
      revision.revisionNo > latest.revisionNo ? revision : latest,
    );
  }

  private revisionSnapshotHash(revision: QuotationRevision): string {
    return quotationRevisionSnapshotHash(revision);
  }

  private approvalContext(value: Prisma.JsonValue | null) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    return value as unknown as QuotationApprovalContext;
  }

  private timeline(value: Prisma.JsonValue): Array<{
    at: string;
    label: string;
    actor: string;
  }> {
    return Array.isArray(value)
      ? (JSON.parse(JSON.stringify(value)) as Array<{
          at: string;
          label: string;
          actor: string;
        }>)
      : [];
  }

  private defaultDraft(
    language: QuotationDeliveryLanguage,
    quotationNo: string,
    customerName: string,
  ): { subject: string; bodyText: string } {
    if (language === 'ru') {
      return {
        subject: `Коммерческое предложение ${quotationNo}`,
        bodyText: `${customerName}, добрый день!\n\nНаправляем согласованное коммерческое предложение ${quotationNo} во вложении.`,
      };
    }
    if (language === 'he') {
      return {
        subject: `הצעת מחיר ${quotationNo}`,
        bodyText: `${customerName}, שלום,\n\nהצעת המחיר המאושרת ${quotationNo} מצורפת להודעה זו.`,
      };
    }
    return {
      subject: `Quotation ${quotationNo}`,
      bodyText: `Dear ${customerName},\n\nPlease find the approved quotation ${quotationNo} attached.`,
    };
  }

  private normalizeLanguage(value?: string | null): QuotationDeliveryLanguage {
    const normalized = value?.trim().toLowerCase();
    return QUOTATION_DELIVERY_LANGUAGES.includes(
      normalized as QuotationDeliveryLanguage,
    )
      ? (normalized as QuotationDeliveryLanguage)
      : 'en';
  }

  private resultFrom(input: {
    deliveryId: string;
    quotationId: string;
    revisionId: string;
    revisionNo: number;
    documentId: string;
    quotationStatus: string;
    deliveryState: string;
    status: QuotationDeliveryStatus;
    recipientEmail: string;
    senderFromEmail: string;
    providerMessageId: string | null;
    rfcMessageId: string;
    sentAt: Date | null;
  }): QuotationDeliveryResult {
    return {
      deliveryId: input.deliveryId,
      quotationId: input.quotationId,
      revisionId: input.revisionId,
      revisionNo: input.revisionNo,
      generatedDocumentId: input.documentId,
      quotationStatus: input.quotationStatus,
      deliveryState: input.deliveryState,
      status: input.status,
      recipientEmail: input.recipientEmail,
      senderFromEmail: input.senderFromEmail,
      providerMessageId: input.providerMessageId,
      rfcMessageId: input.rfcMessageId,
      sentAt: input.sentAt?.toISOString() ?? null,
      replayed: false,
    };
  }

  private emptyReserved(
    identity: OutboundEmailIdentity,
    replay: QuotationDeliveryResult,
  ): ReservedDelivery {
    return {
      deliveryId: replay.deliveryId,
      attemptId: '',
      quotationId: replay.quotationId,
      quotationNo: '',
      revisionId: replay.revisionId,
      revisionNo: replay.revisionNo,
      documentId: replay.generatedDocumentId,
      documentSha256: '',
      attachmentFileName: '',
      attachmentBytes: Buffer.alloc(0),
      identity,
      recipient: {
        id: '',
        sourceType: 'contact',
        sourceId: '',
        email: replay.recipientEmail,
        displayName: null,
        isRecommended: false,
      },
      subject: '',
      bodyText: '',
      rfcMessageId: replay.rfcMessageId,
      replay,
    };
  }

  private expectedIdentity(identity: OutboundEmailIdentity) {
    return {
      provider: identity.provider,
      connectionId: identity.connectionId,
      fromEmail: identity.fromEmail,
      displayName: identity.displayName,
      version: identity.version,
      fingerprint: identity.fingerprint,
      ownership: identity.ownership,
      authorizationVersion: identity.authorizationVersion,
      authorizationFingerprint: identity.authorizationFingerprint,
    };
  }

  private assertEvidence(
    reserved: ReservedDelivery,
    evidence: OutboundEmailSendEvidence,
  ) {
    if (
      evidence.identityId !== reserved.identity.id ||
      evidence.provider !== reserved.identity.provider ||
      evidence.fromEmail.trim().toLowerCase() !==
        reserved.identity.fromEmail.trim().toLowerCase() ||
      evidence.rfcMessageId !== reserved.rfcMessageId
    ) {
      throw new ConflictException('Provider evidence does not match reservation');
    }
  }

  private async refreshCaches(linkedRfqId: string | null) {
    await Promise.allSettled([
      this.quotations.reloadFromDb(),
      this.documents.reloadFromDb(),
      ...(linkedRfqId ? [this.rfqs.reloadFromDb()] : []),
    ]);
  }

  private attachmentFileName(
    quotationNo: string,
    revisionNo: number,
    language: string,
  ) {
    const safe = quotationNo.replace(/[^a-z0-9_.-]+/gi, '-').slice(0, 120);
    return `${safe || 'quotation'}-R${revisionNo}-${language}.pdf`;
  }

  private safeMessageDomain(tenantId: string) {
    return `${tenantId.toLowerCase().replace(/[^a-z0-9.-]/g, '-')}.toplegen.local`;
  }

  private validateIdempotencyKey(value?: string) {
    const key = value?.trim();
    if (!key || key.length > 160 || /[\r\n]/.test(key)) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'A bounded Idempotency-Key is required for quotation delivery',
      });
    }
    return key;
  }

  private idempotencyConflict(): never {
    throw new ConflictException({
      code: 'IDEMPOTENCY_KEY_CONFLICT',
      message: 'Idempotency-Key was already used with a different request',
    });
  }

  private sendRequestHash(
    quotationId: string,
    actor: AuthUser,
    body: NormalizedCreateRequest,
  ) {
    return hash(
      stableStringify({ quotationId, actorUserId: actor.id, ...body }),
    );
  }

  private resolveRequestHash(
    deliveryId: string,
    actor: AuthUser,
    decision: ResolveQuotationDeliveryRequest['decision'],
    evidenceNote: string,
  ) {
    return hash(
      stableStringify({
        deliveryId,
        actorUserId: actor.id,
        decision,
        evidenceNote,
      }),
    );
  }

  private async completedOperationReplay(
    quotationId: string,
    kind: 'send' | 'resolve',
    operationKeyHash: string,
    requestHash: string,
  ): Promise<QuotationDeliveryResult | null> {
    const existing =
      await this.prisma.salesQuotationDeliveryOperation.findUnique({
        where: {
          tenantId_quotationId_kind_operationKeyHash: {
            tenantId: this.tenantId,
            quotationId,
            kind,
            operationKeyHash,
          },
        },
      });
    if (!existing) return null;
    if (existing.requestHash !== requestHash) this.idempotencyConflict();
    if (existing.status !== 'completed' || !existing.responseJson) return null;
    return {
      ...(existing.responseJson as unknown as QuotationDeliveryResult),
      replayed: true,
    };
  }

  private assertActorTenant(actor: AuthUser) {
    if (actor.tenantId !== this.tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
  }

  private assertActor(actor: AuthUser) {
    this.assertActorTenant(actor);
    this.assertUuid(actor.id, 'actor.id');
    if (!this.canMutate(actor)) {
      throw new ForbiddenException(
        'quotation.manage and email.send are required for delivery',
      );
    }
  }

  private canMutate(actor: AuthUser) {
    return ['quotation.manage', 'email.send'].every((permission) =>
      actor.permissions.includes(permission as never),
    );
  }

  private canResolveUnknown(actor: AuthUser, senderUserId: string | null | undefined) {
    return (
      this.canMutate(actor) &&
      (actor.id === senderUserId || actor.permissions.includes('settings.manage'))
    );
  }

  private assertUuid(
    value: string | null | undefined,
    field: string,
  ): asserts value is string {
    if (!value || !UUID_PATTERN.test(value)) {
      throw new BadRequestException(`${field} must be a valid UUID`);
    }
  }

  private assertDatabase() {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Persistent database connection is required for quotation delivery',
      );
    }
  }

  private validEmail(value: string) {
    return value.length <= 320 && !/[\r\n]/.test(value) && EMAIL_PATTERN.test(value);
  }

  private failureCode(error: unknown) {
    return typeof error === 'object' && error && 'code' in error
      ? String((error as { code?: unknown }).code).slice(0, 100)
      : 'EMAIL_DELIVERY_FAILED';
  }

  private safeFailure(error: unknown) {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/[\r\n]+/g, ' ').slice(0, 1000);
  }

  private async lock(tx: Tx, key: string) {
    await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`);
  }

  private async retrySerialization<T>(operation: () => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 3; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        lastError = error;
        if (
          typeof error !== 'object' ||
          error === null ||
          !('code' in error) ||
          (error as { code?: string }).code !== 'P2034' ||
          attempt === 2
        ) {
          throw error;
        }
      }
    }
    throw lastError;
  }

  private get tenantId() {
    return this.tenantContext.getTenantId();
  }
}

function hash(value: string) {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

function hashBytes(value: Uint8Array) {
  return createHash('sha256').update(value).digest('hex');
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}
