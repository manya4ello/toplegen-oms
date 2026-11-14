import { createHash, randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { OutboundEmailGatewayService } from '../email/outbound-email-gateway.service';
import {
  classifyOutboundEmailError,
  type OutboundEmailIdentity,
  type OutboundEmailSendEvidence,
} from '../email/outbound-email.types';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import type {
  ReviewSupplierOfferRevisionResult,
  SupplierOfferRevision,
} from '../inbox/inbox-supplier-offer.types';
import { ProcurementService } from './procurement.service';
import {
  SUPPLIER_INQUIRY_DELIVERY_LANGUAGES,
  type CreateSupplierInquiryDeliveryRequest,
  type ResolveSupplierInquiryDeliveryRequest,
  type SupplierInquiryDeliveryContext,
  type SupplierInquiryDeliveryLanguage,
  type SupplierInquiryDeliveryRecipient,
  type SupplierInquiryDeliveryResult,
  type SupplierInquiryDeliveryStatus,
  type SupplierInquiryResponseRecovery,
} from './supplier-inquiry-delivery.types';
import {
  renderSupplierInquiryTemplate,
  type RenderedSupplierInquiryTemplate,
} from './supplier-inquiry-template';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ACTIVE_DELIVERY_STATUSES = new Set([
  'reserved',
  'sending',
  'outcome_unknown',
  'sent',
  'confirmed_delivered',
]);
const RETRYABLE_DELIVERY_STATUSES = new Set([
  'failed_before_send',
  'confirmed_not_delivered',
]);
const MAX_NOTE_LENGTH = 4000;
const ATTEMPT_LEASE_MS = 5 * 60 * 1000;

type Tx = Prisma.TransactionClient;
type DurableAudit = Awaited<ReturnType<AuditService['recordEventDurably']>>;

interface InquirySnapshot {
  id: string;
  tenantId: string;
  inquiryNo: string;
  status: string;
  deliveryState: string;
  currentDeliveryId: string | null;
  supplierCompanyId: string | null;
  supplierCompanyName: string;
  sourceRfqId: string | null;
  updatedAt: Date;
  notes: string | null;
  supplierCompany: {
    id: string;
    displayName: string;
    communicationLanguage: string | null;
    channels: Array<{
      id: string;
      platform: string;
      externalId: string;
      label: string | null;
      capabilities: string[];
      isActive: boolean;
    }>;
    contacts: Array<{
      id: string;
      fullName: string;
      email: string | null;
      communicationLanguage: string | null;
      isPrimary: boolean;
      isActive: boolean;
    }>;
  } | null;
  sourceRfq: { id: string; rfqNo: string } | null;
  demandGroup: {
    deadlineAt: Date | null;
    sourceSalesOrderId: string | null;
    sourceSalesOrderNoSnapshot: string | null;
  } | null;
  lines: Array<{
    id: string;
    lineNo: number;
    requestedText: string;
    quantity: Prisma.Decimal;
    uom: string;
    requestedDueDate: Date | null;
    supplierProductCode: string | null;
  }>;
  linesCount: number;
}

interface ReservedDelivery {
  deliveryId: string;
  attemptId: string;
  inquiry: InquirySnapshot;
  identity: OutboundEmailIdentity;
  recipient: SupplierInquiryDeliveryRecipient;
  rendered: RenderedSupplierInquiryTemplate;
  rfcMessageId: string;
  replay: SupplierInquiryDeliveryResult | null;
}

@Injectable()
export class SupplierInquiryDeliveryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly outboundEmail: OutboundEmailGatewayService,
    private readonly tasks: TasksService,
    private readonly audit: AuditService,
    private readonly procurement: ProcurementService,
  ) {}

  async getContext(
    inquiryId: string,
    actor: AuthUser,
    requestedLanguage?: string,
  ): Promise<SupplierInquiryDeliveryContext> {
    this.assertActor(actor);
    this.assertUuid(inquiryId, 'inquiryId');
    this.assertDatabase();
    const inquiry = await this.loadInquiry(this.prisma, inquiryId);
    const recipients = this.recipientCandidates(inquiry);
    const identities = await this.outboundEmail.listIdentities(actor);
    const defaultLanguage = this.normalizeLanguage(
      requestedLanguage ?? inquiry.supplierCompany?.communicationLanguage,
    );
    const preview = await this.render(inquiry, defaultLanguage, null);
    const deliveryRows = await this.prisma.procSupplierInquiryDelivery.findMany(
      {
        where: { tenantId: this.tenantId, supplierInquiryId: inquiryId },
        include: { attempts: { orderBy: { attemptNo: 'desc' }, take: 1 } },
        orderBy: { revision: 'desc' },
        take: 25,
      },
    );
    const latestResponse = this.canRecoverResponse(actor)
      ? await this.loadLatestResponse(inquiryId)
      : null;
    const blockers: SupplierInquiryDeliveryContext['blockers'] = [];
    if (!this.isLineComplete(inquiry)) {
      blockers.push({
        code: 'INQUIRY_NOT_LINE_COMPLETE',
        message: 'Supplier inquiry must contain complete demand lines',
      });
    }
    if (!recipients.length) {
      blockers.push({
        code: 'RECIPIENT_NOT_AVAILABLE',
        message: 'Supplier has no active email contact or channel',
      });
    }
    if (!identities.some((identity) => identity.ready)) {
      blockers.push({
        code: 'SENDER_IDENTITY_NOT_AVAILABLE',
        message: 'No ready Gmail or SMTP sending identity is configured',
      });
    }
    if (inquiry.status !== 'draft') {
      blockers.push({
        code: 'INQUIRY_NOT_SENDABLE',
        message: 'Only a draft supplier inquiry can be sent initially',
      });
    }
    if (inquiry.deliveryState === 'legacy_unverified') {
      blockers.push({
        code: 'LEGACY_DELIVERY_UNVERIFIED',
        message:
          'Legacy sent state has no delivery evidence and cannot be resent automatically',
      });
    }
    if (ACTIVE_DELIVERY_STATUSES.has(inquiry.deliveryState)) {
      blockers.push({
        code:
          inquiry.deliveryState === 'outcome_unknown'
            ? 'DELIVERY_OUTCOME_UNKNOWN'
            : 'DELIVERY_ALREADY_ACTIVE',
        message:
          inquiry.deliveryState === 'outcome_unknown'
            ? 'Delivery outcome must be resolved before another send'
            : 'This inquiry already has an active or completed delivery',
      });
    }
    return {
      inquiry: {
        id: inquiry.id,
        inquiryNo: inquiry.inquiryNo,
        status: inquiry.status,
        deliveryState: inquiry.deliveryState,
        supplierCompanyId: inquiry.supplierCompanyId!,
        supplierCompanyName: inquiry.supplierCompanyName,
        sourceType: inquiry.sourceRfq ? 'rfq' : 'sales_order',
        sourceRfqId: inquiry.sourceRfqId,
        sourceRfqNo: inquiry.sourceRfq?.rfqNo ?? null,
        sourceSalesOrderId: inquiry.demandGroup?.sourceSalesOrderId ?? null,
        sourceSalesOrderNo:
          inquiry.demandGroup?.sourceSalesOrderNoSnapshot ?? null,
        sourceReferenceNo: this.sourceReferenceNo(inquiry),
        deadlineAt: inquiry.demandGroup?.deadlineAt?.toISOString() ?? null,
        updatedAt: inquiry.updatedAt.toISOString(),
        lines: inquiry.lines.map((line) => ({
          id: line.id,
          lineNo: line.lineNo,
          requestedText: line.requestedText,
          quantity: Number(line.quantity),
          uom: line.uom,
          requestedDueDate: line.requestedDueDate?.toISOString() ?? null,
          supplierProductCode: line.supplierProductCode,
        })),
      },
      recipients,
      senderIdentities: identities.map((identity) => ({
        id: identity.id,
        kind: identity.provider,
        fromEmail: identity.fromEmail,
        displayName: identity.displayName,
        ready: identity.ready,
        reason: identity.reason,
      })),
      languages: [...SUPPLIER_INQUIRY_DELIVERY_LANGUAGES],
      defaultLanguage,
      preview,
      deliveries: deliveryRows.map((delivery) => {
        const attempt = delivery.attempts[0];
        return {
          id: delivery.id,
          revision: delivery.revision,
          status: delivery.status as SupplierInquiryDeliveryStatus,
          provider: delivery.provider,
          senderFromEmail: delivery.senderFromEmail,
          recipientEmail: delivery.recipientEmail,
          subjectSnapshot: delivery.subjectSnapshot,
          providerMessageId: attempt?.providerMessageId ?? null,
          rfcMessageId: delivery.rfcMessageId,
          failureCode: attempt?.failureCode ?? null,
          failureDetail: attempt?.failureDetail ?? null,
          createdAt: delivery.createdAt.toISOString(),
          updatedAt: delivery.updatedAt.toISOString(),
        };
      }),
      latestResponse,
      actions: {
        canSend: blockers.length === 0 && this.canMutateDelivery(actor),
        canResolveUnknown:
          inquiry.deliveryState === 'outcome_unknown' &&
          this.canMutateDelivery(actor),
      },
      blockers,
    };
  }

  private async loadLatestResponse(
    inquiryId: string,
  ): Promise<SupplierInquiryResponseRecovery | null> {
    const response = await this.prisma.procSupplierResponse.findFirst({
      where: {
        tenantId: this.tenantId,
        supplierInquiryId: inquiryId,
        sourceKind: { in: ['manual_entry', 'manual_upload'] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      include: {
        supplierInquiry: { select: { id: true, demandGroupId: true } },
        evidenceArtifacts: {
          where: { kind: 'uploaded_file', captureStatus: 'ready' },
          orderBy: { ordinal: 'asc' },
          select: {
            fileNameSnapshot: true,
            byteSize: true,
            declaredMimeType: true,
            detectedMimeType: true,
            capturedAt: true,
          },
        },
        revisions: {
          orderBy: { version: 'desc' },
          take: 1,
          include: {
            lines: { orderBy: { lineNo: 'asc' } },
            reviewedOffer: {
              select: {
                id: true,
                offerNo: true,
                status: true,
                supplierInquiryId: true,
              },
            },
          },
        },
      },
    });
    if (!response) return null;

    const task = await this.prisma.task.findFirst({
      where: {
        tenantId: this.tenantId,
        sourceType: controlledResponseSourceType(response),
        sourceId: response.id,
      },
      select: { id: true },
    });
    if (!task) {
      throw new ServiceUnavailableException(
        'Persisted supplier response recovery task is unavailable',
      );
    }

    const revisionRow = response.revisions[0];
    if (
      revisionRow?.status === 'reviewed' &&
      !revisionRow.reviewedOffer
    ) {
      throw new ServiceUnavailableException(
        'Persisted supplier response reviewed offer is unavailable',
      );
    }
    const revision = revisionRow
      ? serializeResponseRevision(revisionRow)
      : null;
    const reviewed =
      revisionRow?.reviewedOffer && revision
        ? recoveredReview(
            response.supplierInquiry.id,
            response.supplierInquiry.demandGroupId,
            revision,
            revisionRow.reviewedOffer,
          )
        : null;

    if (response.sourceKind === 'manual_entry') {
      if (
        !revision ||
        !['phone', 'whatsapp', 'manual'].includes(response.sourceChannel)
      ) {
        throw new ServiceUnavailableException(
          'Persisted manual supplier response is incomplete',
        );
      }
      return {
        kind: 'manual',
        draft: {
          sourceChannel: response.sourceChannel as
            | 'phone'
            | 'whatsapp'
            | 'manual',
          sourceOccurredAt: response.sourceOccurredAt.toISOString(),
          sourceExternalId: response.sourceExternalId,
          senderSnapshot: response.senderSnapshot,
          attestationNote: response.attestationNote ?? '',
          responseText: response.bodyTextSnapshot,
          supplierReference: revision.supplierReference,
          currencyCode: revision.currencyCode,
          validUntil: revision.validUntil,
          leadTimeDays: revision.leadTimeDays,
          paymentTerms: revision.paymentTerms,
          incoterm: revision.incoterm,
          notes: revision.notes,
          lines: revision.lines.map((line) => ({
            inquiryLineId: line.inquiryLineId,
            disposition: line.disposition,
            description: line.descriptionSnapshot,
            supplierProductCode: line.supplierProductCode,
            quotedQty: line.quotedQty,
            uom: line.uom,
            unitPrice: line.unitPrice,
            currencyCode: line.currencyCode,
            leadTimeDays: line.leadTimeDays,
            moq: line.moq,
            qtyMultiple: line.qtyMultiple,
            validUntil: line.validUntil,
            alternativeProductId: line.alternativeProductId,
            supplierNote: line.supplierNote,
          })),
        },
        capture: {
          responseId: response.id,
          inquiryId: response.supplierInquiry.id,
          sourceChannel: response.sourceChannel as
            | 'phone'
            | 'whatsapp'
            | 'manual',
          sourceOccurredAt: response.sourceOccurredAt.toISOString(),
          evidenceManifestHash: response.evidenceManifestHash,
          taskId: task.id,
          revision,
          reviewed,
          replayed: true,
        },
      };
    }

    if (!['file', 'whatsapp', 'portal'].includes(response.sourceChannel)) {
      throw new ServiceUnavailableException(
        'Persisted uploaded supplier response is incomplete',
      );
    }
    const files = response.evidenceArtifacts.map((artifact, index) => ({
      name: artifact.fileNameSnapshot ?? `supplier-response-${index + 1}`,
      size: artifact.byteSize ?? 0,
      type:
        artifact.detectedMimeType ??
        artifact.declaredMimeType ??
        'application/octet-stream',
      lastModified: artifact.capturedAt.getTime(),
    }));
    return {
      kind: 'uploaded',
      draft: {
        sourceChannel: response.sourceChannel as
          | 'file'
          | 'whatsapp'
          | 'portal',
        sourceOccurredAt: response.sourceOccurredAt.toISOString(),
        sourceExternalId: response.sourceExternalId,
        senderSnapshot: response.senderSnapshot,
        attestationNote: response.attestationNote ?? '',
        files,
      },
      capture: {
        responseId: response.id,
        inquiryId: response.supplierInquiry.id,
        sourceChannel: response.sourceChannel as
          | 'file'
          | 'whatsapp'
          | 'portal',
        sourceOccurredAt: response.sourceOccurredAt.toISOString(),
        evidenceManifestHash: response.evidenceManifestHash,
        taskId: task.id,
        fileCount: files.length,
        parse: {
          id: response.id,
          inquiryId: response.supplierInquiry.id,
          sourceThreadId: response.sourceThreadId,
          sourceMessageId: response.sourceMessageId,
          parseStatus: response.parseStatus as
            | 'pending'
            | 'parsed'
            | 'failed',
          parseFailure: response.parseFailure,
          createdAt: response.createdAt.toISOString(),
          latestRevision: revision,
        },
        reviewed,
        replayed: true,
      },
    };
  }

  async createDelivery(
    inquiryId: string,
    body: CreateSupplierInquiryDeliveryRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<SupplierInquiryDeliveryResult> {
    this.assertActor(actor);
    this.assertUuid(inquiryId, 'inquiryId');
    this.assertDatabase();
    const key = this.validateIdempotencyKey(idempotencyKey);
    const normalized = this.normalizeCreateRequest(body);
    await this.recoverExpiredSending(inquiryId, actor);
    const identity = await this.outboundEmail.resolveIdentity(
      normalized.senderIdentityId,
      actor,
    );
    if (!identity.ready) {
      throw new ConflictException({
        code: 'SENDER_IDENTITY_NOT_AVAILABLE',
        message: identity.reason ?? 'Sending identity is not ready',
      });
    }
    const reserved = await this.reserveDelivery(
      inquiryId,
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
          expectedIdentity: {
            provider: identity.provider,
            connectionId: identity.connectionId,
            fromEmail: identity.fromEmail,
            displayName: identity.displayName,
            version: identity.version,
            fingerprint: identity.fingerprint,
            ownership: identity.ownership,
            authorizationVersion: identity.authorizationVersion,
            authorizationFingerprint: identity.authorizationFingerprint,
          },
          to: reserved.recipient.email,
          subject: reserved.rendered.subject,
          bodyText: reserved.rendered.bodyText,
          bodyHtml: reserved.rendered.bodyHtml,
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
      return await this.retryP2034(() =>
        this.finalizeSent(reserved, evidence, actor, 'sent'),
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
        // The durable sending lease remains the safety gate. A later context or
        // explicit retry sees it and must not invoke the provider again.
      }
      throw new ServiceUnavailableException({
        code: 'DELIVERY_OUTCOME_UNKNOWN',
        message:
          'The provider accepted the request but final delivery recording is uncertain; do not resend automatically',
      });
    }
  }

  async resolveUnknown(
    deliveryId: string,
    body: ResolveSupplierInquiryDeliveryRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<SupplierInquiryDeliveryResult> {
    this.assertActor(actor);
    this.assertUuid(deliveryId, 'deliveryId');
    this.assertDatabase();
    const key = this.validateIdempotencyKey(idempotencyKey);
    if (
      !['confirmed_delivered', 'confirmed_not_delivered'].includes(
        body.decision,
      )
    ) {
      throw new BadRequestException('decision is invalid');
    }
    const evidenceNote = body.evidenceNote?.trim();
    if (!evidenceNote) {
      throw new BadRequestException('evidenceNote is required');
    }
    if (evidenceNote.length > 4000) {
      throw new BadRequestException(
        'evidenceNote must be 4000 characters or less',
      );
    }
    const requestHash = hash(
      stableStringify({ deliveryId, ...body, evidenceNote }),
    );
    const keyHash = hash(key);
    const outcome = await this.retryP2034(() =>
      this.prisma.$transaction(
        async (tx) => {
          let delivery = await tx.procSupplierInquiryDelivery.findFirst({
            where: { id: deliveryId, tenantId: this.tenantId },
            include: {
              supplierInquiry: true,
              attempts: { orderBy: { attemptNo: 'desc' }, take: 1 },
            },
          });
          if (!delivery)
            throw new NotFoundException('Supplier inquiry delivery not found');
          await this.lock(
            tx,
            `inquiry-delivery:${this.tenantId}:${delivery.supplierInquiryId}`,
          );
          delivery = await tx.procSupplierInquiryDelivery.findFirstOrThrow({
            where: { id: deliveryId, tenantId: this.tenantId },
            include: {
              supplierInquiry: true,
              attempts: { orderBy: { attemptNo: 'desc' }, take: 1 },
            },
          });
          const existing =
            await tx.procSupplierInquiryDeliveryOperation.findUnique({
              where: {
                tenantId_supplierInquiryId_kind_operationKeyHash: {
                  tenantId: this.tenantId,
                  supplierInquiryId: delivery.supplierInquiryId,
                  kind: 'resolve',
                  operationKeyHash: keyHash,
                },
              },
            });
          if (existing) {
            if (existing.requestHash !== requestHash)
              this.idempotencyConflict();
            if (existing.responseJson) {
              return {
                result: {
                  ...(existing.responseJson as unknown as SupplierInquiryDeliveryResult),
                  replayed: true,
                },
                audits: [] as DurableAudit[],
              };
            }
          }
          if (delivery.status !== 'outcome_unknown') {
            throw new ConflictException({
              code: 'DELIVERY_NOT_UNKNOWN',
              message: 'Only an unknown delivery outcome can be resolved',
            });
          }
          const currentInquiry = await this.loadInquiry(
            tx,
            delivery.supplierInquiryId,
          );
          const responseAlreadyReviewed = [
            'answered',
            'partially_answered',
          ].includes(currentInquiry.status);
          if (
            body.decision === 'confirmed_not_delivered' &&
            responseAlreadyReviewed
          ) {
            throw new ConflictException({
              code: 'DELIVERY_RESOLUTION_CONTRADICTS_RESPONSE',
              message:
                'A reviewed supplier response already proves this inquiry was delivered',
            });
          }
          const operationId = existing?.id ?? randomUUID();
          if (!existing) {
            await tx.procSupplierInquiryDeliveryOperation.create({
              data: {
                id: operationId,
                tenantId: this.tenantId,
                supplierInquiryId: delivery.supplierInquiryId,
                deliveryId,
                kind: 'resolve',
                actorUserId: actor.id,
                operationKeyHash: keyHash,
                requestHash,
                status: 'running',
              },
            });
          }
          const sent = body.decision === 'confirmed_delivered';
          const now = new Date();
          await tx.procSupplierInquiryDelivery.update({
            where: { id: delivery.id },
            data: {
              status: body.decision,
              activeSlot: sent ? 'initial' : null,
            },
          });
          await tx.procSupplierInquiry.update({
            where: { id: delivery.supplierInquiryId },
            data: sent
              ? {
                  deliveryState: 'confirmed_delivered',
                  currentDeliveryId: delivery.id,
                  sentAt: delivery.supplierInquiry.sentAt ?? now,
                  sentByUserId: actor.id,
                  ...(currentInquiry.status === 'draft'
                    ? { status: 'sent' }
                    : {}),
                }
              : {
                  deliveryState: 'confirmed_not_delivered',
                  currentDeliveryId: delivery.id,
                },
          });
          const taskAudits = sent
            ? responseAlreadyReviewed
              ? await this.setRespondedTask(
                  tx,
                  delivery.supplierInquiryId,
                  actor,
                  currentInquiry.demandGroup?.deadlineAt ?? null,
                )
              : await this.setWaitingTask(
                  tx,
                  delivery.supplierInquiryId,
                  actor,
                  currentInquiry.demandGroup?.deadlineAt ?? null,
                )
            : await this.setFailureTask(
                tx,
                delivery.supplierInquiryId,
                actor,
                `Delivery confirmed not delivered: ${evidenceNote}`,
              );
          const audit = await this.audit.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'procurement.supplier_inquiry_delivery_resolved',
              entityType: 'supplier_inquiry',
              entityId: delivery.supplierInquiryId,
              detail: { deliveryId, decision: body.decision, evidenceNote },
            },
            operationId,
            tx,
          );
          const result = this.resultFrom(
            delivery.id,
            delivery.supplierInquiryId,
            currentInquiry.status === 'draft' && sent
              ? 'sent'
              : currentInquiry.status,
            body.decision,
            body.decision,
            delivery.attempts[0]?.providerMessageId ?? null,
            delivery.rfcMessageId,
            sent
              ? (delivery.supplierInquiry.sentAt ?? now)
              : delivery.supplierInquiry.sentAt,
          );
          await tx.procSupplierInquiryDeliveryOperation.update({
            where: { id: operationId },
            data: { status: 'completed', responseJson: asJson(result) },
          });
          return { result, audits: [audit, ...taskAudits] };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
    outcome.audits.forEach((event) => this.audit.rememberEvent(event));
    await this.procurement.reloadFromDb();
    return outcome.result;
  }

  private async reserveDelivery(
    inquiryId: string,
    body: ReturnType<SupplierInquiryDeliveryService['normalizeCreateRequest']>,
    actor: AuthUser,
    identity: OutboundEmailIdentity,
    idempotencyKey: string,
  ): Promise<ReservedDelivery> {
    const keyHash = hash(idempotencyKey);
    const requestHash = hash(stableStringify({ inquiryId, ...body }));
    return this.retryP2034(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(tx, `inquiry-delivery:${this.tenantId}:${inquiryId}`);
          const existing =
            await tx.procSupplierInquiryDeliveryOperation.findUnique({
              where: {
                tenantId_supplierInquiryId_kind_operationKeyHash: {
                  tenantId: this.tenantId,
                  supplierInquiryId: inquiryId,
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
                supplierInquiry: true,
              },
            });
          if (existing) {
            if (existing.requestHash !== requestHash)
              this.idempotencyConflict();
            if (existing.responseJson) {
              return {
                deliveryId: existing.deliveryId!,
                attemptId: existing.delivery?.attempts[0]?.id ?? randomUUID(),
                inquiry: await this.loadInquiry(tx, inquiryId),
                identity,
                recipient: this.emptyRecipient(
                  existing.delivery?.recipientEmail ?? '',
                ),
                rendered: this.emptyRendered(),
                rfcMessageId: existing.delivery?.rfcMessageId ?? '',
                replay: {
                  ...(existing.responseJson as unknown as SupplierInquiryDeliveryResult),
                  replayed: true,
                },
              };
            }
            throw new ConflictException({
              code: 'DELIVERY_IN_PROGRESS',
              message: 'This delivery operation is already in progress',
              deliveryId: existing.deliveryId,
            });
          }
          const inquiry = await this.loadInquiry(tx, inquiryId);
          if (inquiry.updatedAt.toISOString() !== body.expectedVersion) {
            throw new ConflictException({
              code: 'INQUIRY_VERSION_CONFLICT',
              message: 'Supplier inquiry changed; reload before sending',
              expectedVersion: inquiry.updatedAt.toISOString(),
            });
          }
          this.assertSendable(inquiry, body);
          const recipient = this.recipientCandidates(inquiry).find(
            (candidate) => candidate.id === body.recipientCandidateId,
          );
          if (!recipient) {
            throw new ConflictException({
              code: 'RECIPIENT_NOT_AVAILABLE',
              message: 'Selected supplier recipient is no longer available',
            });
          }
          const rendered = await this.render(inquiry, body.language, body.note);
          const previous = body.retryOfDeliveryId
            ? await tx.procSupplierInquiryDelivery.findFirst({
                where: {
                  id: body.retryOfDeliveryId,
                  tenantId: this.tenantId,
                  supplierInquiryId: inquiry.id,
                },
              })
            : null;
          if (body.retryOfDeliveryId && !previous) {
            throw new BadRequestException('retryOfDeliveryId is invalid');
          }
          if (
            inquiry.currentDeliveryId &&
            body.retryOfDeliveryId !== inquiry.currentDeliveryId
          ) {
            throw new ConflictException({
              code: 'DELIVERY_RETRY_LINEAGE_REQUIRED',
              message: 'retryOfDeliveryId must reference the current delivery',
              currentDeliveryId: inquiry.currentDeliveryId,
            });
          }
          if (!inquiry.currentDeliveryId && body.retryOfDeliveryId) {
            throw new ConflictException({
              code: 'DELIVERY_RETRY_LINEAGE_INVALID',
              message: 'Initial delivery cannot reference a prior delivery',
            });
          }
          if (
            previous &&
            (!RETRYABLE_DELIVERY_STATUSES.has(previous.status) ||
              (previous.status === 'confirmed_not_delivered' &&
                !body.confirmDuplicateRisk))
          ) {
            throw new ConflictException({
              code: 'DELIVERY_RETRY_NOT_CONFIRMED',
              message:
                'Retry requires a safe prior state and explicit duplicate-risk confirmation',
            });
          }
          const last = await tx.procSupplierInquiryDelivery.findFirst({
            where: { tenantId: this.tenantId, supplierInquiryId: inquiry.id },
            orderBy: { revision: 'desc' },
            select: { revision: true },
          });
          const deliveryId = randomUUID();
          const attemptId = randomUUID();
          const operationId = randomUUID();
          const rfcMessageId = `<supplier-inquiry-${deliveryId}@${this.safeMessageDomain(inquiry.tenantId)}>`;
          const lineSnapshot = inquiry.lines.map((line) => ({
            inquiryLineId: line.id,
            lineNo: line.lineNo,
            requestedText: line.requestedText,
            quantity: Number(line.quantity),
            uom: line.uom,
            requestedDueDate: line.requestedDueDate?.toISOString() ?? null,
            supplierProductCode: line.supplierProductCode,
          }));
          const payloadHash = hash(
            stableStringify({
              recipient: recipient.email,
              sender: identity.id,
              subject: rendered.subject,
              bodyText: rendered.bodyText,
              bodyHtml: rendered.bodyHtml,
              lineSnapshot,
            }),
          );
          await tx.procSupplierInquiryDelivery.create({
            data: {
              id: deliveryId,
              tenantId: this.tenantId,
              supplierInquiryId: inquiry.id,
              revision: (last?.revision ?? 0) + 1,
              status: 'sending',
              activeSlot: 'initial',
              supersedesDeliveryId: previous?.id ?? null,
              actorUserId: actor.id,
              provider: identity.provider,
              senderIdentityId: identity.id,
              senderIdentityVersion: identity.version,
              senderIdentityFingerprint: identity.fingerprint,
              senderOwnership: identity.ownership,
              senderAuthorizationVersion: identity.authorizationVersion,
              senderAuthorizationFingerprint:
                identity.authorizationFingerprint,
              senderConnectionId: this.connectionUuid(identity),
              senderFromEmail: identity.fromEmail,
              senderDisplayName: identity.displayName,
              recipientSourceType: recipient.sourceType,
              recipientSourceId: recipient.sourceId,
              recipientEmail: recipient.email,
              recipientDisplayName: recipient.displayName,
              language: body.language,
              templateVersion: rendered.templateVersion,
              subjectSnapshot: rendered.subject,
              bodyTextSnapshot: rendered.bodyText,
              bodyHtmlSnapshot: rendered.bodyHtml,
              lineSnapshotJson: lineSnapshot,
              payloadHash,
              rfcMessageId,
              attempts: {
                create: {
                  id: attemptId,
                  tenantId: this.tenantId,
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
          await tx.procSupplierInquiryDeliveryOperation.create({
            data: {
              id: operationId,
              tenantId: this.tenantId,
              supplierInquiryId: inquiry.id,
              deliveryId,
              kind: 'send',
              actorUserId: actor.id,
              operationKeyHash: keyHash,
              requestHash,
              status: 'running',
            },
          });
          await tx.procSupplierInquiry.update({
            where: { id: inquiry.id },
            data: { deliveryState: 'sending', currentDeliveryId: deliveryId },
          });
          return {
            deliveryId,
            attemptId,
            inquiry,
            identity,
            recipient,
            rendered,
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
    status: 'sent' | 'confirmed_delivered',
  ): Promise<SupplierInquiryDeliveryResult> {
    const outcome = await this.prisma.$transaction(
      async (tx) => {
        await this.lock(
          tx,
          `inquiry-delivery:${this.tenantId}:${reserved.inquiry.id}`,
        );
        const delivery = await tx.procSupplierInquiryDelivery.findFirstOrThrow({
          where: { id: reserved.deliveryId, tenantId: this.tenantId },
          include: { supplierInquiry: true },
        });
        if (['sent', 'confirmed_delivered'].includes(delivery.status)) {
          const operation =
            await tx.procSupplierInquiryDeliveryOperation.findFirstOrThrow({
              where: {
                tenantId: this.tenantId,
                deliveryId: delivery.id,
                kind: 'send',
              },
            });
          return {
            result:
              operation.responseJson as unknown as SupplierInquiryDeliveryResult,
            audits: [] as DurableAudit[],
          };
        }
        if (delivery.status !== 'sending') {
          throw new ConflictException(
            'Delivery is not awaiting provider finalization',
          );
        }
        const now = new Date(evidence.acceptedAt);
        await tx.procSupplierInquiryDelivery.update({
          where: { id: delivery.id },
          data: { status, activeSlot: 'initial' },
        });
        await tx.procSupplierInquiryDeliveryAttempt.update({
          where: { id: reserved.attemptId },
          data: {
            status: 'sent',
            providerMessageId: evidence.providerMessageId,
            failureCode: null,
            failureDetail: null,
            leaseToken: null,
            leaseUntil: null,
            finishedAt: now,
          },
        });
        const inquiryStatus =
          delivery.supplierInquiry.status === 'draft'
            ? 'sent'
            : delivery.supplierInquiry.status;
        await tx.procSupplierInquiry.update({
          where: { id: delivery.supplierInquiryId },
          data: {
            deliveryState: status,
            currentDeliveryId: delivery.id,
            sentAt: delivery.supplierInquiry.sentAt ?? now,
            sentByUserId: actor.id,
            status: inquiryStatus,
          },
        });
        const taskAudits = ['answered', 'partially_answered'].includes(
          inquiryStatus,
        )
          ? await this.setRespondedTask(
              tx,
              delivery.supplierInquiryId,
              actor,
              reserved.inquiry.demandGroup?.deadlineAt ?? null,
            )
          : await this.setWaitingTask(
              tx,
              delivery.supplierInquiryId,
              actor,
              reserved.inquiry.demandGroup?.deadlineAt ?? null,
            );
        const operation =
          await tx.procSupplierInquiryDeliveryOperation.findFirstOrThrow({
            where: {
              tenantId: this.tenantId,
              deliveryId: delivery.id,
              kind: 'send',
            },
          });
        const audit = await this.audit.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'procurement.supplier_inquiry_sent',
            entityType: 'supplier_inquiry',
            entityId: delivery.supplierInquiryId,
            entityLabel: reserved.inquiry.inquiryNo,
            detail: {
              deliveryId: delivery.id,
              provider: evidence.provider,
              senderIdentityId: evidence.identityId,
              senderFromEmail: evidence.fromEmail,
              recipientEmail: reserved.recipient.email,
              providerMessageId: evidence.providerMessageId,
              rfcMessageId: evidence.rfcMessageId,
              payloadHash: delivery.payloadHash,
            },
          },
          operation.id,
          tx,
        );
        const result = this.resultFrom(
          delivery.id,
          delivery.supplierInquiryId,
          inquiryStatus,
          status,
          status,
          evidence.providerMessageId,
          delivery.rfcMessageId,
          delivery.supplierInquiry.sentAt ?? now,
        );
        await tx.procSupplierInquiryDeliveryOperation.update({
          where: { id: operation.id },
          data: { status: 'completed', responseJson: asJson(result) },
        });
        return { result, audits: [audit, ...taskAudits] };
      },
      { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
    );
    outcome.audits.forEach((event) => this.audit.rememberEvent(event));
    await this.procurement.reloadFromDb();
    return outcome.result;
  }

  private async finalizeFailure(
    reserved: ReservedDelivery,
    actor: AuthUser,
    status: 'failed_before_send' | 'outcome_unknown',
    failureCode: string,
    failureDetail: string,
  ): Promise<SupplierInquiryDeliveryResult> {
    const outcome = await this.retryP2034(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(
            tx,
            `inquiry-delivery:${this.tenantId}:${reserved.inquiry.id}`,
          );
          const delivery =
            await tx.procSupplierInquiryDelivery.findFirstOrThrow({
              where: { id: reserved.deliveryId, tenantId: this.tenantId },
              include: { supplierInquiry: true },
            });
          if (delivery.status !== 'sending') {
            const operation =
              await tx.procSupplierInquiryDeliveryOperation.findFirstOrThrow({
                where: {
                  tenantId: this.tenantId,
                  deliveryId: delivery.id,
                  kind: 'send',
                },
              });
            if (operation.responseJson) {
              return {
                result:
                  operation.responseJson as unknown as SupplierInquiryDeliveryResult,
                audits: [] as DurableAudit[],
              };
            }
          }
          await tx.procSupplierInquiryDelivery.update({
            where: { id: delivery.id },
            data: {
              status,
              activeSlot: status === 'outcome_unknown' ? 'initial' : null,
            },
          });
          await tx.procSupplierInquiryDeliveryAttempt.update({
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
          await tx.procSupplierInquiry.update({
            where: { id: delivery.supplierInquiryId },
            data: { deliveryState: status, currentDeliveryId: delivery.id },
          });
          const taskAudits = await this.setFailureTask(
            tx,
            delivery.supplierInquiryId,
            actor,
            failureDetail,
          );
          const operation =
            await tx.procSupplierInquiryDeliveryOperation.findFirstOrThrow({
              where: {
                tenantId: this.tenantId,
                deliveryId: delivery.id,
                kind: 'send',
              },
            });
          const audit = await this.audit.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'procurement.supplier_inquiry_delivery_failed',
              entityType: 'supplier_inquiry',
              entityId: delivery.supplierInquiryId,
              entityLabel: reserved.inquiry.inquiryNo,
              detail: { deliveryId: delivery.id, status, failureCode },
            },
            operation.id,
            tx,
          );
          const result = this.resultFrom(
            delivery.id,
            delivery.supplierInquiryId,
            delivery.supplierInquiry.status,
            status,
            status,
            null,
            delivery.rfcMessageId,
            delivery.supplierInquiry.sentAt,
          );
          await tx.procSupplierInquiryDeliveryOperation.update({
            where: { id: operation.id },
            data: { status: 'completed', responseJson: asJson(result) },
          });
          return { result, audits: [audit, ...taskAudits] };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
    outcome.audits.forEach((event) => this.audit.rememberEvent(event));
    await this.procurement.reloadFromDb();
    return outcome.result;
  }

  private async setFailureTask(
    tx: Tx,
    inquiryId: string,
    actor: AuthUser,
    failure: string,
  ): Promise<DurableAudit[]> {
    const inquiry = await this.loadInquiry(tx, inquiryId);
    const role = actor.roles[0] ?? 'purchaser';
    await this.tasks.ensureCaptureTask(
      {
        captureId: inquiry.id,
        sourceType: 'email',
        sourceLabel: inquiry.inquiryNo,
        title: `Resolve supplier inquiry delivery ${inquiry.inquiryNo}`,
        detail: failure,
        nextAction:
          'Review the sending identity and delivery evidence before retrying',
        responsibleRoleCode: role,
        assigneeId: actor.id,
        processKey: 'procurement_supplier_inquiry',
        exceptionReason: failure,
        rfqId: inquiry.sourceRfqId,
        rfqNo: inquiry.sourceRfq?.rfqNo,
        salesOrderId: inquiry.demandGroup?.sourceSalesOrderId ?? undefined,
        salesOrderNo:
          inquiry.demandGroup?.sourceSalesOrderNoSnapshot ?? undefined,
        companyId: inquiry.supplierCompanyId,
        companyName: inquiry.supplierCompanyName,
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName,
        actorRoleCode: role,
      },
      tx,
    );
    const transitioned = await this.tasks.transitionControlledSourceTask(
      {
        sourceType: 'email',
        sourceId: inquiry.id,
        status: 'open',
        nextAction:
          'Review the sending identity and delivery evidence before retrying',
        transition: 'supplier_inquiry_delivery_failed',
        exceptionReason: failure,
      },
      actor,
      tx,
    );
    return transitioned.audits;
  }

  private async recoverExpiredSending(
    inquiryId: string,
    actor: AuthUser,
  ): Promise<void> {
    const outcome = await this.retryP2034(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(tx, `inquiry-delivery:${this.tenantId}:${inquiryId}`);
          const delivery = await tx.procSupplierInquiryDelivery.findFirst({
            where: {
              tenantId: this.tenantId,
              supplierInquiryId: inquiryId,
              status: 'sending',
              attempts: {
                some: {
                  status: 'sending',
                  leaseUntil: { lte: new Date() },
                },
              },
            },
            include: {
              supplierInquiry: true,
              attempts: {
                where: { status: 'sending' },
                orderBy: { attemptNo: 'desc' },
                take: 1,
              },
              operations: { where: { kind: 'send' }, take: 1 },
            },
          });
          const attempt = delivery?.attempts[0];
          const operation = delivery?.operations[0];
          if (!delivery || !attempt || !operation) {
            return { changed: false, audits: [] as DurableAudit[] };
          }
          const failureDetail =
            'The sending lease expired before a durable provider result was recorded; delivery outcome is unknown';
          await tx.procSupplierInquiryDelivery.update({
            where: { id: delivery.id },
            data: { status: 'outcome_unknown', activeSlot: 'initial' },
          });
          await tx.procSupplierInquiryDeliveryAttempt.update({
            where: { id: attempt.id },
            data: {
              status: 'outcome_unknown',
              failureCode: 'DELIVERY_LEASE_EXPIRED',
              failureDetail,
              leaseToken: null,
              leaseUntil: null,
              finishedAt: new Date(),
            },
          });
          await tx.procSupplierInquiry.update({
            where: { id: inquiryId },
            data: {
              deliveryState: 'outcome_unknown',
              currentDeliveryId: delivery.id,
            },
          });
          const taskAudits = await this.setFailureTask(
            tx,
            inquiryId,
            actor,
            failureDetail,
          );
          const audit = await this.audit.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'procurement.supplier_inquiry_delivery_lease_expired',
              entityType: 'supplier_inquiry',
              entityId: inquiryId,
              entityLabel: delivery.supplierInquiry.inquiryNo,
              detail: {
                deliveryId: delivery.id,
                attemptId: attempt.id,
                rfcMessageId: delivery.rfcMessageId,
              },
            },
            operation.id,
            tx,
          );
          const result = this.resultFrom(
            delivery.id,
            inquiryId,
            delivery.supplierInquiry.status,
            'outcome_unknown',
            'outcome_unknown',
            attempt.providerMessageId,
            delivery.rfcMessageId,
            delivery.supplierInquiry.sentAt,
          );
          await tx.procSupplierInquiryDeliveryOperation.update({
            where: { id: operation.id },
            data: { status: 'completed', responseJson: asJson(result) },
          });
          return { changed: true, audits: [audit, ...taskAudits] };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
    if (!outcome.changed) return;
    outcome.audits.forEach((event) => this.audit.rememberEvent(event));
    await this.procurement.reloadFromDb();
  }

  private async setWaitingTask(
    tx: Tx,
    inquiryId: string,
    actor: AuthUser,
    dueAt: Date | null,
  ): Promise<DurableAudit[]> {
    const inquiry = await this.loadInquiry(tx, inquiryId);
    const role = actor.roles[0] ?? 'purchaser';
    const nextAction =
      'Wait for the supplier response and follow up by the due date';
    await this.tasks.ensureCaptureTask(
      {
        captureId: inquiry.id,
        sourceType: 'email',
        sourceLabel: inquiry.inquiryNo,
        title: `Await supplier response ${inquiry.inquiryNo}`,
        nextAction,
        responsibleRoleCode: role,
        assigneeId: actor.id,
        processKey: 'procurement_supplier_inquiry',
        initialStatus: 'waiting',
        dueAt: dueAt?.toISOString() ?? null,
        waitingPartyType: 'supplier',
        waitingPartyId: inquiry.supplierCompanyId,
        waitingPartyName: inquiry.supplierCompanyName,
        waitingReason: 'Supplier inquiry sent; response pending',
        rfqId: inquiry.sourceRfqId,
        rfqNo: inquiry.sourceRfq?.rfqNo,
        salesOrderId: inquiry.demandGroup?.sourceSalesOrderId ?? undefined,
        salesOrderNo:
          inquiry.demandGroup?.sourceSalesOrderNoSnapshot ?? undefined,
        companyId: inquiry.supplierCompanyId,
        companyName: inquiry.supplierCompanyName,
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName,
        actorRoleCode: role,
      },
      tx,
    );
    const transitioned = await this.tasks.transitionControlledSourceTask(
      {
        sourceType: 'email',
        sourceId: inquiry.id,
        status: 'waiting',
        nextAction,
        transition: 'supplier_inquiry_sent',
        dueAt: dueAt?.toISOString() ?? null,
        waitingPartyType: 'supplier',
        waitingPartyId: inquiry.supplierCompanyId,
        waitingPartyName: inquiry.supplierCompanyName,
        waitingReason: 'Supplier inquiry sent; response pending',
      },
      actor,
      tx,
    );
    return transitioned.audits;
  }

  private async setRespondedTask(
    tx: Tx,
    inquiryId: string,
    actor: AuthUser,
    dueAt: Date | null,
  ): Promise<DurableAudit[]> {
    const waitingAudits = await this.setWaitingTask(
      tx,
      inquiryId,
      actor,
      dueAt,
    );
    const resolved = await this.tasks.resolveControlledSourceTask(
      {
        sourceType: 'email',
        sourceId: inquiryId,
        resolution: 'supplier_response_already_present',
      },
      actor,
      tx,
    );
    return [...waitingAudits, ...resolved.audits];
  }

  private async loadInquiry(
    client: Pick<Tx, 'procSupplierInquiry'> | PrismaService,
    inquiryId: string,
  ): Promise<InquirySnapshot> {
    const inquiry = await client.procSupplierInquiry.findFirst({
      where: { id: inquiryId, tenantId: this.tenantId },
      include: {
        supplierCompany: {
          include: {
            channels: { where: { isActive: true } },
            contacts: { where: { isActive: true } },
          },
        },
        sourceRfq: { select: { id: true, rfqNo: true } },
        demandGroup: {
          select: {
            deadlineAt: true,
            sourceSalesOrderId: true,
            sourceSalesOrderNoSnapshot: true,
          },
        },
        lines: { orderBy: { lineNo: 'asc' } },
      },
    });
    if (!inquiry) throw new NotFoundException('Supplier inquiry not found');
    if (!inquiry.supplierCompanyId || !inquiry.supplierCompany) {
      throw new ConflictException({
        code: 'INQUIRY_SUPPLIER_REQUIRED',
        message:
          'Supplier inquiry must be linked to an active supplier company',
      });
    }
    if (
      (!inquiry.sourceRfqId || !inquiry.sourceRfq) &&
      (!inquiry.demandGroup?.sourceSalesOrderId ||
        !inquiry.demandGroup.sourceSalesOrderNoSnapshot)
    ) {
      throw new ConflictException({
        code: 'INQUIRY_SOURCE_REQUIRED',
        message:
          'Supplier inquiry must be linked to an RFQ or confirmed sales order',
      });
    }
    return inquiry as unknown as InquirySnapshot;
  }

  private recipientCandidates(
    inquiry: InquirySnapshot,
  ): SupplierInquiryDeliveryRecipient[] {
    const company = inquiry.supplierCompany!;
    const candidates: SupplierInquiryDeliveryRecipient[] = [];
    for (const channel of company.channels) {
      if (channel.platform.toLowerCase() !== 'email') continue;
      const email = this.validEmailOrNull(channel.externalId);
      if (!email) continue;
      const preferred = channel.capabilities.includes('supplier_inquiry');
      const compatible =
        preferred ||
        channel.capabilities.includes('general') ||
        channel.capabilities.includes('rfq_reply') ||
        channel.capabilities.length === 0;
      if (!compatible) continue;
      candidates.push({
        id: `channel:${channel.id}`,
        sourceType: 'channel',
        sourceId: channel.id,
        email,
        displayName: channel.label,
        isRecommended: preferred,
      });
    }
    for (const contact of company.contacts) {
      const email = this.validEmailOrNull(contact.email);
      if (!email) continue;
      candidates.push({
        id: `contact:${contact.id}`,
        sourceType: 'contact',
        sourceId: contact.id,
        email,
        displayName: contact.fullName,
        isRecommended: contact.isPrimary,
      });
    }
    const rank = (candidate: SupplierInquiryDeliveryRecipient) =>
      Number(candidate.isRecommended) * -10 +
      (candidate.sourceType === 'channel' ? 0 : 1);
    const deduped = new Map<string, SupplierInquiryDeliveryRecipient>();
    for (const candidate of candidates.sort(
      (left, right) =>
        rank(left) - rank(right) || left.email.localeCompare(right.email),
    )) {
      if (!deduped.has(candidate.email.toLowerCase())) {
        deduped.set(candidate.email.toLowerCase(), candidate);
      }
    }
    return [...deduped.values()].map((candidate, index) => ({
      ...candidate,
      isRecommended: index === 0,
    }));
  }

  private async render(
    inquiry: InquirySnapshot,
    language: SupplierInquiryDeliveryLanguage,
    note: string | null,
  ) {
    const tenant = await this.prisma.tenant.findUnique({
      where: { id: this.tenantId },
      select: { name: true },
    });
    if (!tenant)
      throw new ConflictException('Active tenant configuration is missing');
    return renderSupplierInquiryTemplate({
      language,
      inquiryNo: inquiry.inquiryNo,
      sourceReferenceNo: this.sourceReferenceNo(inquiry),
      supplierName: inquiry.supplierCompanyName,
      senderCompanyName: tenant.name,
      deadlineAt: inquiry.demandGroup?.deadlineAt ?? null,
      userNote: note,
      lines: inquiry.lines.map((line) => ({
        lineNo: line.lineNo,
        requestedText: line.requestedText,
        quantity: Number(line.quantity),
        uom: line.uom,
        requestedDueDate: line.requestedDueDate,
        supplierProductCode: line.supplierProductCode,
      })),
    });
  }

  private sourceReferenceNo(inquiry: InquirySnapshot): string {
    const reference =
      inquiry.sourceRfq?.rfqNo ??
      inquiry.demandGroup?.sourceSalesOrderNoSnapshot;
    if (!reference) {
      throw new ConflictException({
        code: 'INQUIRY_SOURCE_REQUIRED',
        message:
          'Supplier inquiry must be linked to an RFQ or confirmed sales order',
      });
    }
    return reference;
  }

  private assertSendable(
    inquiry: InquirySnapshot,
    body: ReturnType<SupplierInquiryDeliveryService['normalizeCreateRequest']>,
  ) {
    if (
      !['not_sent', 'failed_before_send', 'confirmed_not_delivered'].includes(
        inquiry.deliveryState,
      )
    ) {
      throw new ConflictException({
        code:
          inquiry.deliveryState === 'outcome_unknown'
            ? 'DELIVERY_OUTCOME_UNKNOWN'
            : 'DELIVERY_ALREADY_SENT',
        message:
          inquiry.deliveryState === 'outcome_unknown'
            ? 'Resolve the unknown delivery before retrying'
            : 'Supplier inquiry already has an active or completed delivery',
      });
    }
    if (inquiry.status !== 'draft') {
      throw new ConflictException({
        code: 'INQUIRY_NOT_SENDABLE',
        message: 'Only a draft supplier inquiry can be sent initially',
      });
    }
    if (!this.isLineComplete(inquiry)) {
      throw new ConflictException({
        code: 'INQUIRY_NOT_LINE_COMPLETE',
        message: 'Supplier inquiry lines are incomplete',
      });
    }
  }

  private isLineComplete(inquiry: InquirySnapshot): boolean {
    return (
      inquiry.lines.length > 0 &&
      inquiry.lines.length === inquiry.linesCount &&
      inquiry.lines.every(
        (line) =>
          line.lineNo > 0 &&
          line.requestedText.trim().length > 0 &&
          Number(line.quantity) > 0 &&
          line.uom.trim().length > 0,
      )
    );
  }

  private normalizeCreateRequest(body: CreateSupplierInquiryDeliveryRequest) {
    const expectedVersion = body.expectedVersion?.trim();
    if (!expectedVersion || Number.isNaN(new Date(expectedVersion).getTime())) {
      throw new BadRequestException(
        'expectedVersion must be a valid timestamp',
      );
    }
    const recipientCandidateId = body.recipientCandidateId?.trim();
    const senderIdentityId = body.senderIdentityId?.trim();
    if (!recipientCandidateId)
      throw new BadRequestException('recipientCandidateId is required');
    if (!senderIdentityId)
      throw new BadRequestException('senderIdentityId is required');
    if (!SUPPLIER_INQUIRY_DELIVERY_LANGUAGES.includes(body.language)) {
      throw new BadRequestException('language must be en, ru, or he');
    }
    const note = body.note?.trim() || null;
    if (note && note.length > MAX_NOTE_LENGTH) {
      throw new BadRequestException(
        `note must be ${MAX_NOTE_LENGTH} characters or less`,
      );
    }
    const retryOfDeliveryId = body.retryOfDeliveryId?.trim() || null;
    if (retryOfDeliveryId)
      this.assertUuid(retryOfDeliveryId, 'retryOfDeliveryId');
    return {
      expectedVersion: new Date(expectedVersion).toISOString(),
      recipientCandidateId,
      senderIdentityId,
      language: body.language,
      note,
      retryOfDeliveryId,
      confirmDuplicateRisk: body.confirmDuplicateRisk === true,
    };
  }

  private resultFrom(
    deliveryId: string,
    inquiryId: string,
    inquiryStatus: string,
    deliveryState: string,
    status: SupplierInquiryDeliveryStatus,
    providerMessageId: string | null,
    rfcMessageId: string,
    sentAt: Date | null,
  ): SupplierInquiryDeliveryResult {
    return {
      deliveryId,
      inquiryId,
      inquiryStatus,
      deliveryState,
      status,
      providerMessageId,
      rfcMessageId,
      sentAt: sentAt?.toISOString() ?? null,
      replayed: false,
    };
  }

  private validateIdempotencyKey(value?: string): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required',
      });
    }
    if (key.length > 160) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_INVALID',
        message: 'Idempotency-Key must be 160 characters or less',
      });
    }
    return key;
  }

  private idempotencyConflict(): never {
    throw new ConflictException({
      code: 'IDEMPOTENCY_CONFLICT',
      message: 'Idempotency-Key was already used with a different request',
    });
  }

  private normalizeLanguage(
    value?: string | null,
  ): SupplierInquiryDeliveryLanguage {
    const normalized = value?.trim().toLowerCase().split(/[-_]/)[0];
    return SUPPLIER_INQUIRY_DELIVERY_LANGUAGES.includes(
      normalized as SupplierInquiryDeliveryLanguage,
    )
      ? (normalized as SupplierInquiryDeliveryLanguage)
      : 'en';
  }

  private validEmailOrNull(value?: string | null): string | null {
    const email = value?.trim();
    if (!email || /[\r\n]/.test(email)) return null;
    if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return null;
    return email;
  }

  private connectionUuid(identity: OutboundEmailIdentity): string | null {
    return UUID_PATTERN.test(identity.connectionId)
      ? identity.connectionId
      : null;
  }

  private safeMessageDomain(tenantId: string): string {
    return `${tenantId.replace(/[^a-z0-9.-]/gi, '').toLowerCase()}.toplegen.local`;
  }

  private failureCode(error: unknown): string {
    if (!error || typeof error !== 'object' || !('code' in error)) {
      return 'EMAIL_DELIVERY_FAILED';
    }
    const code = (error as { code?: unknown }).code;
    return typeof code === 'string' || typeof code === 'number'
      ? String(code)
      : 'EMAIL_DELIVERY_FAILED';
  }

  private safeFailure(error: unknown): string {
    const message = error instanceof Error ? error.message : String(error);
    return message.replace(/[\r\n]+/g, ' ').slice(0, 2000);
  }

  private async lock(tx: Tx, key: string) {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`,
    );
  }

  private async retryP2034<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (!isP2034(error) || attempt === 3) throw error;
      }
    }
    throw new Error('Unreachable transaction retry state');
  }

  private assertActor(actor: AuthUser) {
    if (actor.tenantId !== this.tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    this.assertUuid(actor.id, 'actor.id');
  }

  private canMutateDelivery(actor: AuthUser): boolean {
    return ['purchase_order.write', 'email.send', 'tasks.write'].every(
      (permission) => actor.permissions.includes(permission as never),
    );
  }

  private canRecoverResponse(actor: AuthUser): boolean {
    return ['inbox.write', 'purchase_order.write', 'tasks.write'].every(
      (permission) => actor.permissions.includes(permission as never),
    );
  }

  private assertDatabase() {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for supplier inquiry delivery',
      );
    }
  }

  private assertUuid(
    value: string | undefined | null,
    field: string,
  ): asserts value is string {
    if (!value || !UUID_PATTERN.test(value)) {
      throw new BadRequestException(`${field} must be a valid UUID`);
    }
  }

  private get tenantId(): string {
    return this.tenantContext.getTenantId();
  }

  private emptyRecipient(email: string): SupplierInquiryDeliveryRecipient {
    return {
      id: '',
      sourceType: 'contact',
      sourceId: '',
      email,
      displayName: null,
      isRecommended: false,
    };
  }

  private emptyRendered(): RenderedSupplierInquiryTemplate {
    return {
      language: 'en',
      templateVersion: '',
      subject: '',
      bodyText: '',
      bodyHtml: '',
    };
  }
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function isP2034(error: unknown): error is { code: 'P2034' } {
  return Boolean(
    error &&
    typeof error === 'object' &&
    'code' in error &&
    (error as { code?: unknown }).code === 'P2034',
  );
}

function serializeResponseRevision(revision: {
  id: string;
  responseId: string;
  version: number;
  kind: string;
  status: string;
  supersedesRevisionId: string | null;
  supplierReference: string | null;
  currencyCode: string | null;
  validUntil: Date | null;
  leadTimeDays: number | null;
  paymentTerms: string | null;
  incoterm: string | null;
  notes: string | null;
  createdAt: Date;
  lines: Array<{
    id: string;
    inquiryLineId: string | null;
    lineNo: number;
    disposition: string;
    descriptionSnapshot: string;
    supplierProductCode: string | null;
    quotedQty: Prisma.Decimal | null;
    uom: string | null;
    unitPrice: Prisma.Decimal | null;
    currencyCode: string | null;
    leadTimeDays: number | null;
    moq: Prisma.Decimal | null;
    qtyMultiple: Prisma.Decimal | null;
    validUntil: Date | null;
    alternativeProductId: string | null;
    supplierNote: string | null;
  }>;
}): SupplierOfferRevision {
  return {
    id: revision.id,
    responseId: revision.responseId,
    version: revision.version,
    kind: revision.kind as SupplierOfferRevision['kind'],
    status: revision.status as SupplierOfferRevision['status'],
    supersedesRevisionId: revision.supersedesRevisionId,
    supplierReference: revision.supplierReference,
    currencyCode: revision.currencyCode,
    validUntil: revision.validUntil?.toISOString() ?? null,
    leadTimeDays: revision.leadTimeDays,
    paymentTerms: revision.paymentTerms,
    incoterm: revision.incoterm,
    notes: revision.notes,
    createdAt: revision.createdAt.toISOString(),
    lines: revision.lines.map((line) => ({
      id: line.id,
      inquiryLineId: line.inquiryLineId,
      lineNo: line.lineNo,
      disposition:
        line.disposition as SupplierOfferRevision['lines'][number]['disposition'],
      descriptionSnapshot: line.descriptionSnapshot,
      supplierProductCode: line.supplierProductCode,
      quotedQty: line.quotedQty?.toString() ?? null,
      uom: line.uom,
      unitPrice: line.unitPrice?.toString() ?? null,
      currencyCode: line.currencyCode,
      leadTimeDays: line.leadTimeDays,
      moq: line.moq?.toString() ?? null,
      qtyMultiple: line.qtyMultiple?.toString() ?? null,
      validUntil: line.validUntil?.toISOString() ?? null,
      alternativeProductId: line.alternativeProductId,
      supplierNote: line.supplierNote,
    })),
  };
}

function recoveredReview(
  inquiryId: string,
  demandGroupId: string | null,
  revision: SupplierOfferRevision,
  offer: { id: string; offerNo: string },
): ReviewSupplierOfferRevisionResult {
  return {
    revision,
    offer: {
      id: offer.id,
      offerNo: offer.offerNo,
      status: 'reviewed',
      inquiryId,
      demandGroupId,
    },
  };
}

function controlledResponseSourceType(response: {
  sourceKind: string;
  sourceChannel: string;
}): 'file' | 'messenger' | 'portal' | 'phone' | 'offline' {
  if (response.sourceKind === 'manual_upload') {
    if (response.sourceChannel === 'whatsapp') return 'messenger';
    if (response.sourceChannel === 'portal') return 'portal';
    return 'file';
  }
  if (response.sourceChannel === 'phone') return 'phone';
  if (response.sourceChannel === 'whatsapp') return 'messenger';
  return 'offline';
}
