import { canReadSupplierTiers, MISSING_SUPPLIER_TIER_METHOD, projectSupplierTiers } from '../auth/supplier-tier-visibility';
import { readSupplierPriceSchedule, supplierTierBasis, type SupplierTierBasis } from '../procurement/supplier-price-tiers';
import { createHash, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  Optional,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ProcurementService } from '../procurement/procurement.service';
import { SupplierResponseEvidenceService } from '../procurement/supplier-response-evidence.service';
import {
  SUPPLIER_EVIDENCE_MAX_ARTIFACTS,
  SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES,
  type SupplierParserEvidenceBundle,
} from '../procurement/supplier-response-evidence.types';
import { supplierEvidenceRetentionUntil } from '../procurement/supplier-evidence-retention';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import {
  EmailConnectorAccessService,
  type EmailConnectorCapability,
} from '../email/email-connector-access.service';
import {
  InboxSupplierParserService,
  type SupplierOfferParseEvidenceInput,
} from './inbox-supplier-parser.service';
import type {
  CorrectSupplierOfferRevisionLineRequest,
  CorrectSupplierOfferRevisionRequest,
  CreateManualSupplierResponseRequest,
  CreateUploadedSupplierResponseRequest,
  CreateSupplierOfferParseRequest,
  ManualSupplierResponseResult,
  ReviewSupplierOfferRevisionResult,
  SupplierOfferContextResult,
  SupplierOfferParse,
  SupplierOfferRevision,
  UploadedSupplierResponseResult,
} from './inbox-supplier-offer.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const ISO_CURRENCY_PATTERN = /^[A-Z]{3}$/;
const OPERATION_LEASE_MS = 5 * 60 * 1000;
const PARSE_HEARTBEAT_MS = 30 * 1000;
const OPERATION_WAIT_MS = 30 * 1000;
const OPERATION_POLL_MS = 50;
const MAX_SERIALIZABLE_RETRIES = 3;
const ACTIVE_INQUIRY_STATUSES = ['draft', 'sent'];

type Transaction = Prisma.TransactionClient;
type AuditEvent = Awaited<ReturnType<AuditService['recordEventDurably']>>;

interface InquiryLineSnapshot {
  id: string;
  lineNo: number;
  requestedText: string;
  quantity: string;
  uom: string;
  requestedDueDate: string | null;
  supplierProductCode: string | null;
}

interface ParseReservation {
  operationId: string;
  responseId: string;
  leaseToken: string;
  replay: SupplierOfferParse | null;
  waitForCompletion?: boolean;
  leaderOperationId?: string;
  providerCheckpoint?: ParseProviderCheckpoint;
}

interface ParseProviderCheckpoint {
  responseId: string;
  evidenceManifestHash: string;
  bundleHash: string;
  parserInputHash: string;
  parserInputCanonical: string;
  parserInput: Record<string, unknown>;
  provider: string;
  providerResponseId: string;
  model: string;
  promptVersion: string;
  rawOutput: string;
  parsed: Awaited<
    ReturnType<InboxSupplierParserService['parseEvidence']>
  >['parsed'];
  evidenceBinding: ParseEvidenceBinding[];
}

interface ParseEvidenceBinding {
  ordinal: number;
  artifactId: string;
  artifactKind: string;
  byteHash: string;
  extractionId: string | null;
  extractionInputHash: string | null;
  extractionResultHash: string | null;
  textHash: string;
  extractorKind: string | null;
  extractorVersion: string | null;
}

interface ReviewTransactionResult {
  result: ReviewSupplierOfferRevisionResult;
  audit: AuditEvent | null;
  taskAudits?: AuditEvent[];
}

interface CorrectionTransactionResult {
  revision: SupplierOfferRevision;
  audit: AuditEvent | null;
}

interface ManualCaptureTransactionResult {
  result: ManualSupplierResponseResult;
  audit: AuditEvent | null;
}

interface UploadedFileManifest {
  ordinal: number;
  fileName: string;
  mimeType: string;
  byteSize: number;
  byteHash: string;
}

interface UploadedCaptureReservation {
  responseId: string;
  taskId: string;
  replayed: boolean;
}

interface ParseFinalizeOutcome {
  result: SupplierOfferParse;
  audits: AuditEvent[];
}

@Injectable()
export class InboxSupplierOfferWorkflowService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly parser: InboxSupplierParserService,
    private readonly auditService: AuditService,
    private readonly currenciesService: CurrenciesService,
    private readonly tasksService: TasksService,
    private readonly procurementService: ProcurementService,
    private readonly responseEvidence: SupplierResponseEvidenceService,
    private readonly attachmentsService: AttachmentsService,
    @Optional()
    private readonly emailConnectorAccess?: EmailConnectorAccessService,
  ) {}

  async getContext(
    threadId: string,
    actor: AuthUser,
  ): Promise<SupplierOfferContextResult> {
    const tenantId = this.prepare(actor, threadId);
    await this.requireThreadAccess(actor, threadId, 'read');
    const thread = await this.loadThread(threadId, tenantId);
    const inquiries = await this.prismaService.procSupplierInquiry.findMany({
      where: {
        tenantId,
        supplierCompanyId: thread.companyId!,
        status: { in: ACTIVE_INQUIRY_STATUSES },
      },
      orderBy: [{ requestedAt: 'desc' }, { inquiryNo: 'asc' }],
      include: { lines: { orderBy: { lineNo: 'asc' } } },
    });
    const parseHistory = await this.loadParseHistory(threadId, tenantId);
    return {
      thread: {
        id: thread.id,
        companyId: thread.companyId!,
        companyName: thread.company!.displayName,
        subject: thread.subject ?? '',
        senderText: thread.senderText ?? '',
      },
      inquiryCandidates: inquiries.map((inquiry) => ({
        id: inquiry.id,
        inquiryNo: inquiry.inquiryNo,
        status: inquiry.status,
        requestedAt: inquiry.requestedAt.toISOString(),
        demandGroupId: inquiry.demandGroupId,
        lines: inquiry.lines.map(toInquiryLineSnapshot),
      })),
      sourcePreview: [...thread.messages].reverse().map((message) => ({
        messageId: message.id,
        senderText: message.senderText ?? '',
        bodyText: message.bodyText,
        receivedAt: message.receivedAt.toISOString(),
      })),
      parseHistory,
    };
  }

  async getParseHistory(
    threadId: string,
    actor: AuthUser,
  ): Promise<SupplierOfferParse[]> {
    const tenantId = this.prepare(actor, threadId);
    await this.requireThreadAccess(actor, threadId, 'read');
    await this.loadThread(threadId, tenantId);
    return this.loadParseHistory(threadId, tenantId);
  }

  async createParse(
    threadId: string,
    body: CreateSupplierOfferParseRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<SupplierOfferParse> {
    const tenantId = this.prepare(actor, threadId);
    await this.requireThreadAccess(actor, threadId, 'read');
    await this.requireThreadAccess(actor, threadId, 'manage');
    this.assertUuid(body?.inquiryId, 'inquiryId');
    const operationKey = this.requireIdempotencyKey(idempotencyKey);
    const reservation = await this.reserveParse(
      tenantId,
      threadId,
      body.inquiryId,
      actor,
      operationKey,
    );
    return this.executeReservedParse(
      tenantId,
      reservation,
      actor,
      operationKey,
    );
  }

  private async executeReservedParse(
    tenantId: string,
    reservation: ParseReservation,
    actor: AuthUser,
    operationKey: string,
  ): Promise<SupplierOfferParse> {
    if (reservation.replay) return reservation.replay;
    if (reservation.waitForCompletion) {
      const result = await this.waitForParseCompletion(
        tenantId,
        reservation.leaderOperationId ?? reservation.operationId,
      );
      if (
        reservation.leaderOperationId &&
        reservation.leaderOperationId !== reservation.operationId
      ) {
        return this.completeFollowerParseOperation(
          tenantId,
          reservation.operationId,
          reservation.leaseToken,
          result,
        );
      }
      return result;
    }

    const response = await this.prismaService.procSupplierResponse.findFirst({
      where: { id: reservation.responseId, tenantId },
      include: {
        supplierInquiry: {
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        },
      },
    });
    if (!response) {
      throw new ServiceUnavailableException(
        'Reserved supplier response is unavailable',
      );
    }
    this.assertParseableResponseSource(response);
    let prepared: Awaited<
      ReturnType<SupplierResponseEvidenceService['prepareEmailParserEvidence']>
    >;
    try {
      prepared = await this.withParseLeaseHeartbeat(
        tenantId,
        reservation,
        () =>
          response.sourceKind === 'email'
            ? this.responseEvidence.prepareEmailParserEvidence({
                supplierInquiryId: response.supplierInquiryId,
                responseId: response.id,
                actorUserId: actor.id,
                operationKey,
              })
            : this.responseEvidence.prepareUploadedParserEvidence({
                supplierInquiryId: response.supplierInquiryId,
                responseId: response.id,
                actorUserId: actor.id,
                operationKey,
              }),
      );
    } catch (error) {
      return this.finalizeParseBlocked(
        tenantId,
        reservation,
        error instanceof Error ? error.message : String(error),
        actor,
        'failed',
      );
    }
    if (prepared.status !== 'ready') {
      return this.finalizeParseBlocked(
        tenantId,
        reservation,
        `${prepared.failureCode}: ${prepared.failureDetail}`,
        actor,
        prepared.status,
      );
    }

    let parsed: Awaited<
      ReturnType<InboxSupplierParserService['parseEvidence']>
    >;
    const parserInput = {
      untrustedEvidence: prepared.bundle,
      inquiry: {
        id: response.supplierInquiry.id,
        inquiryNo: response.supplierInquiry.inquiryNo,
        lines: response.supplierInquiry.lines.map((line) => ({
          lineNo: line.lineNo,
          requestedText: line.requestedText,
          quantity: String(line.quantity),
          uom: line.uom,
          supplierProductCode: line.supplierProductCode,
        })),
      },
    };
    if (reservation.providerCheckpoint) {
      try {
        this.assertCheckpointMatchesEvidence(
          reservation.providerCheckpoint,
          prepared.bundle,
          parserInput,
        );
      } catch (error) {
        return this.finalizeStaleParseCheckpoint(
          tenantId,
          reservation,
          `SUPPLIER_PARSE_EVIDENCE_CHANGED: ${error instanceof Error ? error.message : String(error)}`,
          actor,
        );
      }
      parsed = {
        parsed: reservation.providerCheckpoint.parsed,
        rawOutput: reservation.providerCheckpoint.rawOutput,
        provider: reservation.providerCheckpoint.provider,
        providerResponseId: reservation.providerCheckpoint.providerResponseId,
        model: reservation.providerCheckpoint.model,
        promptVersion: reservation.providerCheckpoint.promptVersion,
        parserInputHash: reservation.providerCheckpoint.parserInputHash,
        parserInputCanonical:
          reservation.providerCheckpoint.parserInputCanonical,
      };
    } else {
      try {
        const providerResult = await this.withParseLeaseHeartbeat(
          tenantId,
          reservation,
          () => this.parser.parseEvidence(parserInput),
        );
        const parserInputCanonical = stableStringify(parserInput);
        parsed = {
          ...providerResult,
          parserInputCanonical,
          parserInputHash: hash(parserInputCanonical),
        };
      } catch (error) {
        return this.finalizeParseFailure(
          tenantId,
          reservation,
          error instanceof Error ? error.message : String(error),
          actor,
        );
      }
      try {
        await this.checkpointParseProvider(
          tenantId,
          reservation,
          prepared.bundle,
          parsed,
        );
      } catch (error) {
        if (conflictHasCode(error, 'SUPPLIER_PARSE_LEASE_LOST')) {
          throw error;
        }
        return this.finalizeParseBlocked(
          tenantId,
          reservation,
          `SUPPLIER_PARSE_CHECKPOINT_SEAL_FAILED: ${error instanceof Error ? error.message : String(error)}`,
          actor,
          'failed',
        );
      }
    }
    // Provider success and transactional finalization are intentionally separate
    // failure domains. If canonicalization/audit/task finalization fails, leave
    // the durable pending reservation retryable; never mislabel it as a provider
    // parse failure or create a false manual-recovery task.
    try {
      return await this.finalizeParseSuccess(
        tenantId,
        reservation,
        response.supplierInquiry.lines.map(toInquiryLineSnapshot),
        prepared.bundle,
        parsed,
        actor,
      );
    } catch (error) {
      await this.expireCheckpointedParseLease(tenantId, reservation);
      throw error;
    }
  }

  async createUploadedResponse(
    inquiryId: string,
    body: CreateUploadedSupplierResponseRequest,
    files: Express.Multer.File[],
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<UploadedSupplierResponseResult> {
    const tenantId = this.prepare(actor, inquiryId);
    const operationKey = this.requireIdempotencyKey(idempotencyKey);
    const normalized = this.normalizeUploadedResponse(body);
    if (!Array.isArray(files) || files.length === 0) {
      throw new BadRequestException(
        'At least one supplier response file is required',
      );
    }
    if (files.length > SUPPLIER_EVIDENCE_MAX_ARTIFACTS) {
      throw new BadRequestException(
        `A supplier response can contain at most ${SUPPLIER_EVIDENCE_MAX_ARTIFACTS} files`,
      );
    }
    const validatedUploads: Array<{
      file: Express.Multer.File;
      descriptor: Omit<UploadedFileManifest, 'ordinal'>;
    }> = [];
    for (const file of files) {
      const buffer = await this.readUploadedFileBuffer(file);
      const validation = await this.responseEvidence.validateUploadedEvidence(
        file.originalname,
        file.mimetype,
        buffer,
      );
      validatedUploads.push({
        file,
        descriptor: {
          fileName: file.originalname,
          mimeType: file.mimetype,
          byteSize: validation.byteSize,
          byteHash: validation.byteHash,
        },
      });
    }
    validatedUploads.sort((left, right) =>
      stableStringify(left.descriptor).localeCompare(
        stableStringify(right.descriptor),
      ),
    );
    const orderedUploads = validatedUploads.map(
      ({ file, descriptor }, index) => ({
        file,
        manifest: { ordinal: index + 1, ...descriptor },
      }),
    );
    const manifests = orderedUploads.map(({ manifest }) => manifest);
    const totalBytes = manifests.reduce(
      (sum, manifest) => sum + manifest.byteSize,
      0,
    );
    if (totalBytes > SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES) {
      throw new BadRequestException(
        `Supplier response files cannot exceed ${SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES} bytes in total`,
      );
    }
    const canonicalFiles = manifests.map(
      ({ ordinal: _ordinal, ...manifest }) => manifest,
    );
    const sourceFingerprint = hash(
      stableStringify({
        tenantId,
        inquiryId,
        ...normalized,
        files: canonicalFiles,
      }),
    );
    const capture = await this.reserveUploadedResponseCapture(
      tenantId,
      inquiryId,
      normalized,
      sourceFingerprint,
      canonicalFiles,
      actor,
      operationKey,
    );

    for (const { file, manifest } of orderedUploads) {
      await this.prismaService.$transaction(
        async (tx) => {
          await this.lock(
            tx,
            `supplier-response-upload-file:${tenantId}:${capture.responseId}:${manifest.ordinal}`,
          );
          const alreadyLinked =
            await tx.procSupplierResponseEvidenceArtifact.findFirst({
              where: {
                tenantId,
                responseId: capture.responseId,
                kind: 'uploaded_file',
                captureStatus: 'ready',
                ordinal: manifest.ordinal,
              },
              select: {
                id: true,
                fileNameSnapshot: true,
                declaredMimeType: true,
                byteSize: true,
                byteHash: true,
              },
            });
          if (alreadyLinked) {
            this.assertUploadedArtifactMatchesManifest(alreadyLinked, manifest);
            return;
          }
          const buffer = await this.readUploadedFileBuffer(file);
          const fileOperationKey = `${operationKey}:file:${manifest.ordinal}:${manifest.byteHash}:${manifest.fileName}`;
          const requestFingerprint = {
            responseId: capture.responseId,
            ...manifest,
          };
          const attachment = await this.attachmentsService.uploadBinary(
            {
              entityType: 'proc_supplier_response',
              entityId: capture.responseId,
              entityLabel: normalized.senderSnapshot,
              category: 'correspondence',
              notes: normalized.attestationNote,
            },
            { ...file, size: buffer.length, buffer },
            actor,
            {
              keyHash: hash(fileOperationKey),
              requestHash: hash(stableStringify(requestFingerprint)),
              contentHash: manifest.byteHash,
            },
          );
          await this.responseEvidence.linkAttachment({
            supplierInquiryId: inquiryId,
            responseId: capture.responseId,
            attachmentId: attachment.id,
            ordinal: manifest.ordinal,
            kind: 'uploaded_file',
            actorUserId: actor.id,
            operationKey: `${fileOperationKey}:evidence`,
            provenance: {
              sourceChannel: normalized.sourceChannel,
              sourceOccurredAt: normalized.sourceOccurredAt,
              sourceExternalId: normalized.sourceExternalId,
              operatorFileOrdinal: manifest.ordinal,
            },
          });
        },
        { maxWait: OPERATION_WAIT_MS, timeout: OPERATION_LEASE_MS },
      );
    }
    await this.assertUploadedEvidenceSet(
      tenantId,
      capture.responseId,
      canonicalFiles,
    );
    const parseReservation = await this.reserveUploadedParse(
      tenantId,
      capture.responseId,
      actor,
      `${operationKey}:parse`,
    );
    const parse = await this.executeReservedParse(
      tenantId,
      parseReservation,
      actor,
      `${operationKey}:parse`,
    );
    return this.currentUploadedCaptureResult(
      tenantId,
      capture.responseId,
      parse,
      capture.replayed,
    );
  }

  async createManualResponse(
    inquiryId: string,
    body: CreateManualSupplierResponseRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<ManualSupplierResponseResult> {
    const tenantId = this.prepare(actor, inquiryId);
    const operationKey = this.requireIdempotencyKey(idempotencyKey);
    const normalized = this.normalizeManualResponse(body);
    const operationKeyHash = hash(operationKey);
    const requestHash = hash(
      stableStringify({ inquiryId, actorUserId: actor.id, ...normalized }),
    );
    const contentHash = hash(normalized.responseText);
    const sourceFingerprint = hash(
      stableStringify({
        tenantId,
        inquiryId,
        sourceChannel: normalized.sourceChannel,
        sourceOccurredAt: normalized.sourceOccurredAt,
        sourceExternalId: normalized.sourceExternalId,
        senderSnapshot: normalized.senderSnapshot,
        contentHash,
      }),
    );

    const outcome = await this.retryP2034(() =>
      this.prismaService.$transaction(
        async (tx): Promise<ManualCaptureTransactionResult> => {
          await this.lock(
            tx,
            `supplier-response-manual-source:${tenantId}:${sourceFingerprint}`,
          );
          await this.lock(
            tx,
            `supplier-response-manual:${tenantId}:${inquiryId}:${operationKeyHash}`,
          );
          const replay =
            await this.findOperationReplay<ManualSupplierResponseResult>(
              tx,
              tenantId,
              actor.id,
              'manual_capture',
              inquiryId,
              operationKeyHash,
              requestHash,
            );
          if (replay) {
            return {
              result: {
                ...(await this.currentManualCaptureResult(
                  tx,
                  tenantId,
                  replay.responseId,
                )),
                replayed: true,
              },
              audit: null,
            };
          }

          const existing = await tx.procSupplierResponse.findUnique({
            where: {
              tenantId_sourceFingerprint: { tenantId, sourceFingerprint },
            },
            select: { id: true },
          });
          if (existing) {
            const canonicalResult = await this.currentManualCaptureResult(
              tx,
              tenantId,
              existing.id,
            );
            await tx.procSupplierResponseOperation.create({
              data: {
                tenantId,
                actorUserId: actor.id,
                kind: 'manual_capture',
                subjectId: inquiryId,
                responseId: existing.id,
                operationKeyHash,
                requestHash,
                status: 'completed',
                responseJson: asJson(canonicalResult),
              },
            });
            return {
              result: { ...canonicalResult, replayed: true },
              audit: null,
            };
          }

          const inquiry = await tx.procSupplierInquiry.findFirst({
            where: {
              id: inquiryId,
              tenantId,
              status: { notIn: ['closed', 'cancelled'] },
            },
            include: { lines: { orderBy: { lineNo: 'asc' } } },
          });
          if (!inquiry)
            throw new NotFoundException('Supplier inquiry not found');

          const suppliedInquiryLineIds = normalized.lines.map(
            (line) => line.inquiryLineId,
          );
          const uniqueSuppliedInquiryLineIds = new Set(
            suppliedInquiryLineIds.filter((id): id is string => Boolean(id)),
          );
          if (
            suppliedInquiryLineIds.some((id) => !id) ||
            suppliedInquiryLineIds.length !== inquiry.lines.length ||
            uniqueSuppliedInquiryLineIds.size !== inquiry.lines.length ||
            inquiry.lines.some(
              (line) => !uniqueSuppliedInquiryLineIds.has(line.id),
            )
          ) {
            throw new BadRequestException({
              code: 'SUPPLIER_RESPONSE_FULL_LINE_COVERAGE_REQUIRED',
              message:
                'Manual supplier response must cover each inquiry line exactly once',
            });
          }

          await this.validateCorrectionReferences(
            tx,
            tenantId,
            inquiry.id,
            normalized.lines,
          );

          const responseId = randomUUID();
          const evidenceArtifactId = randomUUID();
          const occurredAt = new Date(normalized.sourceOccurredAt);
          const attestedAt = new Date();
          const initialManifestHash = hash(
            stableStringify({
              responseId,
              evidenceArtifactId,
              kind: 'manual_attestation',
              contentHash,
              actorUserId: actor.id,
            }),
          );

          await tx.procSupplierResponse.create({
            data: {
              id: responseId,
              tenantId,
              supplierInquiryId: inquiry.id,
              sourceThreadId: null,
              sourceMessageId: null,
              sourceKind: 'manual_entry',
              sourceAuthenticity: 'operator_attested',
              sourceChannel: normalized.sourceChannel,
              sourceExternalId: normalized.sourceExternalId,
              sourceOccurredAt: occurredAt,
              sourceFingerprint,
              evidenceManifestHash: initialManifestHash,
              attestedByUserId: actor.id,
              attestedAt,
              attestationNote: normalized.attestationNote,
              subjectSnapshot: `Manual ${normalized.sourceChannel} supplier response`,
              senderSnapshot: normalized.senderSnapshot,
              bodyTextSnapshot: normalized.responseText,
              receivedAtSnapshot: occurredAt,
              providerMessageIdSnapshot: null,
              contentHash,
              parseStatus: 'pending',
              parseFailure: null,
              createdByUserId: actor.id,
            },
          });
          await tx.procSupplierResponseEvidenceArtifact.create({
            data: {
              id: evidenceArtifactId,
              tenantId,
              responseId,
              ordinal: 0,
              kind: 'manual_attestation',
              attachmentId: null,
              providerAttachmentId: null,
              providerPartPath: null,
              fileNameSnapshot: null,
              declaredMimeType: null,
              detectedMimeType: null,
              byteSize: null,
              byteHash: contentHash,
              contentIdSnapshot: null,
              dispositionSnapshot: null,
              provenanceJson: asJson({
                sourceChannel: normalized.sourceChannel,
                sourceOccurredAt: normalized.sourceOccurredAt,
                sourceExternalId: normalized.sourceExternalId,
                attestationNote: normalized.attestationNote,
                attestedByUserId: actor.id,
              }),
              textSnapshot: normalized.responseText,
              captureStatus: 'ready',
              securityStatus: 'not_applicable',
              retentionUntil: supplierEvidenceRetentionUntil(attestedAt),
              capturedByUserId: actor.id,
              capturedAt: attestedAt,
            },
          });
          const revision = await tx.procSupplierResponseRevision.create({
            data: {
              tenantId,
              responseId,
              version: 1,
              kind: 'manual_correction',
              status: 'draft',
              supersedesRevisionId: null,
              supplierReference: normalized.supplierReference,
              currencyCode: normalized.currencyCode,
              validUntil: dateOrNull(normalized.validUntil),
              leadTimeDays: normalized.leadTimeDays,
              paymentTerms: normalized.paymentTerms,
              incoterm: normalized.incoterm,
              notes: normalized.notes,
              createdByUserId: actor.id,
              lines: {
                create: normalized.lines.map((line, index) =>
                  correctionLineData(tenantId, line, index + 1),
                ),
              },
            },
            include: { lines: { orderBy: { lineNo: 'asc' } } },
          });
          const refreshed = await tx.procSupplierResponse.findFirst({
            where: { id: responseId, tenantId },
            select: { evidenceManifestHash: true },
          });
          if (!refreshed?.evidenceManifestHash) {
            throw new ServiceUnavailableException(
              'Manual supplier evidence manifest was not sealed',
            );
          }

          const sourceType = controlledManualSourceType(
            normalized.sourceChannel,
          );
          const roleCode = actor.roles[0] ?? 'procurement_manager';
          const task = await this.tasksService.ensureCaptureTask(
            {
              captureId: responseId,
              durableSourceId: responseId,
              sourceType,
              sourceLabel: `${inquiry.inquiryNo} · ${normalized.senderSnapshot}`,
              title: 'Review supplier response',
              detail: normalized.attestationNote,
              nextAction:
                'Verify the attested supplier terms and review the offer',
              responsibleRoleCode: roleCode,
              assigneeId: actor.id,
              processKey: 'procurement_supplier_response',
              actorType: 'human',
              actorId: actor.id,
              actorName: actor.displayName,
              actorRoleCode: roleCode,
            },
            tx,
          );
          await tx.task.update({
            where: { id: task.id },
            data: {
              status: 'in_progress',
              priority: 'normal',
              assigneeId: actor.id,
              notes: normalized.attestationNote,
              nextAction:
                'Verify the attested supplier terms and review the offer',
              waitingPartyType: null,
              waitingPartyId: null,
              waitingPartyName: null,
              waitingReason: null,
              exceptionReason: null,
              completedAt: null,
            },
          });
          await tx.taskEvent.create({
            data: {
              id: randomUUID(),
              tenantId,
              taskId: task.id,
              eventType:
                task.status === 'in_progress' ? 'updated' : 'status_changed',
              actorType: 'human',
              actorId: actor.id,
              actorName: actor.displayName,
              actorRoleCode: roleCode,
              detailJson: {
                source: 'manual_supplier_response',
                supplierInquiryId: inquiry.id,
                supplierResponseId: responseId,
                sourceChannel: normalized.sourceChannel,
                priorStatus: task.status,
                newStatus: 'in_progress',
              },
            },
          });

          const result: ManualSupplierResponseResult = {
            responseId,
            inquiryId: inquiry.id,
            sourceChannel: normalized.sourceChannel,
            sourceOccurredAt: normalized.sourceOccurredAt,
            evidenceManifestHash: refreshed.evidenceManifestHash,
            taskId: task.id,
            revision: serializeRevision(revision),
            reviewed: null,
            replayed: false,
          };
          await tx.procSupplierResponseOperation.create({
            data: {
              tenantId,
              actorUserId: actor.id,
              kind: 'manual_capture',
              subjectId: inquiry.id,
              responseId,
              operationKeyHash,
              requestHash,
              status: 'completed',
              responseJson: asJson(result),
            },
          });
          const audit = await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'procurement.supplier_response_attested',
              entityType: 'supplier_response',
              entityId: responseId,
              entityLabel: inquiry.inquiryNo,
              detail: {
                supplierInquiryId: inquiry.id,
                revisionId: revision.id,
                taskId: task.id,
                sourceKind: 'manual_entry',
                sourceChannel: normalized.sourceChannel,
                sourceOccurredAt: normalized.sourceOccurredAt,
                sourceExternalId: normalized.sourceExternalId,
                evidenceManifestHash: refreshed.evidenceManifestHash,
                attestedByUserId: actor.id,
              },
            },
            randomUUID(),
            tx,
          );
          return { result, audit };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
    if (outcome.audit) this.auditService.rememberEvent(outcome.audit);
    return outcome.result;
  }

  async correctRevision(
    revisionId: string,
    body: CorrectSupplierOfferRevisionRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<SupplierOfferRevision> {
    const tenantId = this.prepare(actor, revisionId);
    const operationKey = this.requireIdempotencyKey(idempotencyKey);
    const normalized = this.normalizeCorrection(body);
    const requestHash = hash(stableStringify({ revisionId, ...normalized }));
    const operationKeyHash = hash(operationKey);

    const outcome = await this.retryP2034(() =>
      this.prismaService.$transaction(
        async (tx): Promise<CorrectionTransactionResult> => {
          await this.lock(
            tx,
            `supplier-response-edit:${tenantId}:${revisionId}`,
          );
          const replay = await this.findOperationReplay<SupplierOfferRevision>(
            tx,
            tenantId,
            actor.id,
            'edit',
            revisionId,
            operationKeyHash,
            requestHash,
          );
          if (replay) return { revision: replay, audit: null };

          const source = await tx.procSupplierResponseRevision.findFirst({
            where: { id: revisionId, tenantId },
            include: {
              response: { include: { supplierInquiry: true } },
            },
          });
          if (!source)
            throw new NotFoundException('Supplier offer revision not found');
          const latest = await tx.procSupplierResponseRevision.findFirst({
            where: { tenantId, responseId: source.responseId },
            orderBy: { version: 'desc' },
            include: { lines: { orderBy: { lineNo: 'asc' } } },
          });
          if (
            !latest ||
            latest.id !== source.id ||
            source.version !== normalized.expectedVersion ||
            source.status !== 'draft'
          ) {
            throw new ConflictException({
              code: 'STALE_SUPPLIER_OFFER_REVISION',
              message: 'Supplier offer revision is no longer editable',
              latestRevisionId: latest?.id ?? null,
              latestVersion: latest?.version ?? null,
              latestRevision: latest ? (canReadSupplierTiers(actor) ? serializeRevision(latest) : projectSupplierTiers(serializeRevision(latest))) : null,
            });
          }

          for (const oldLine of latest.lines ?? []) {
            if (oldLine.priceSchedule == null) continue;
            const replacement = body.lines.find(line => line.inquiryLineId === oldLine.inquiryLineId);
            if (!canReadSupplierTiers(actor) || replacement?.priceSchedule === undefined)
              throw new ConflictException('Explicitly replace or clear the complete supplier price schedule before saving');
          }
          await this.validateCorrectionReferences(
            tx,
            tenantId,
            source.response.supplierInquiryId,
            normalized.lines,
          );
          const created = await tx.procSupplierResponseRevision.create({
            data: {
              tenantId,
              responseId: source.responseId,
              version: source.version + 1,
              kind: 'manual_correction',
              status: 'draft',
              supersedesRevisionId: source.id,
              supplierReference: normalized.supplierReference,
              currencyCode: normalized.currencyCode,
              validUntil: dateOrNull(normalized.validUntil),
              leadTimeDays: normalized.leadTimeDays,
              paymentTerms: normalized.paymentTerms,
              incoterm: normalized.incoterm,
              notes: normalized.notes,
              createdByUserId: actor.id,
              lines: {
                create: normalized.lines.map((line, index) =>
                  correctionLineData(tenantId, line, index + 1),
                ),
              },
            },
            include: { lines: { orderBy: { lineNo: 'asc' } } },
          });
          const result = serializeRevision(created);
          await tx.procSupplierResponseOperation.create({
            data: {
              tenantId,
              actorUserId: actor.id,
              kind: 'edit',
              subjectId: revisionId,
              operationKeyHash,
              requestHash,
              status: 'completed',
              responseJson: asJson(result),
            },
          });
          const audit = await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'procurement.supplier_offer_revision_corrected',
              entityType: 'supplier_offer_revision',
              entityId: created.id,
              entityLabel: `Revision ${created.version}`,
              detail: {
                sourceRevisionId: source.id,
                supplierResponseId: source.responseId,
                supplierInquiryId: source.response.supplierInquiryId,
                lineCount: created.lines.length,
              },
            },
            randomUUID(),
            tx,
          );
          return { revision: result, audit };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
    if (outcome.audit) this.auditService.rememberEvent(outcome.audit);
    return outcome.revision;
  }

  async reviewRevision(
    revisionId: string,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<ReviewSupplierOfferRevisionResult> {
    const tenantId = this.prepare(actor, revisionId);
    const operationKey = this.requireIdempotencyKey(idempotencyKey);
    const operationKeyHash = hash(operationKey);
    const requestHash = hash(stableStringify({ revisionId }));
    const outcome = await this.retryP2034(() =>
      this.prismaService.$transaction(
        async (tx): Promise<ReviewTransactionResult> => {
          await this.lock(
            tx,
            `supplier-response-review:${tenantId}:${revisionId}`,
          );
          const replay =
            await this.findOperationReplay<ReviewSupplierOfferRevisionResult>(
              tx,
              tenantId,
              actor.id,
              'review',
              revisionId,
              operationKeyHash,
              requestHash,
            );
          if (replay) return { result: replay, audit: null };

          const revision = await tx.procSupplierResponseRevision.findFirst({
            where: { id: revisionId, tenantId },
            include: {
              lines: { orderBy: { lineNo: 'asc' } },
              response: {
                include: {
                  supplierInquiry: {
                    include: {
                      lines: { orderBy: { lineNo: 'asc' } },
                      demandGroup: { select: { baseCurrency: true } },
                    },
                  },
                  parsedOperation: {
                    select: {
                      id: true,
                      status: true,
                      providerResultHash: true,
                      providerCompletedAt: true,
                    },
                  },
                  evidenceArtifacts: {
                    where: { captureStatus: 'ready' },
                    orderBy: { ordinal: 'asc' },
                    select: {
                      kind: true,
                      textSnapshot: true,
                      capturedByUserId: true,
                      captureStatus: true,
                    },
                  },
                },
              },
              reviewedOffer: true,
            },
          });
          if (!revision)
            throw new NotFoundException('Supplier offer revision not found');
          this.assertReviewEvidenceBinding(revision.response);

          if (revision.reviewedOffer) {
            const result = await this.reviewResult(
              tx,
              revision,
              revision.reviewedOffer,
            );
            await this.createCompletedOperation(
              tx,
              tenantId,
              actor.id,
              'review',
              revisionId,
              operationKeyHash,
              requestHash,
              result,
            );
            return { result, audit: null };
          }

          const latest = await tx.procSupplierResponseRevision.findFirst({
            where: { tenantId, responseId: revision.responseId },
            orderBy: { version: 'desc' },
            select: { id: true, version: true },
          });
          if (latest?.id !== revision.id || revision.status !== 'draft') {
            throw new ConflictException({
              code: 'STALE_SUPPLIER_OFFER_REVISION',
              message: 'Only the latest draft revision can be reviewed',
              latestRevisionId: latest?.id ?? null,
              latestVersion: latest?.version ?? null,
            });
          }

          const inquiry = revision.response.supplierInquiry;
          const quotedLines = this.validateReview(revision, inquiry.lines);
          await this.validateAlternatives(
            tx,
            tenantId,
            quotedLines.map((line) => line.alternativeProductId),
          );
          const allNoBid = quotedLines.length === 0;
          const currencyCode = allNoBid
            ? (revision.currencyCode ??
              inquiry.demandGroup?.baseCurrency ??
              'USD')
            : this.reviewCurrency(revision, quotedLines);
          const baseCurrency =
            inquiry.demandGroup?.baseCurrency ?? currencyCode;
          const unitPriceBaseByLineId = new Map<string, Prisma.Decimal>();
          const tierBasisByLine = new Map<string, SupplierTierBasis>();
          for (const line of quotedLines) {
            if (line.priceSchedule != null) {
              const fxRate = await this.currenciesService.getDecimalCrossRate(line.currencyCode!, baseCurrency, tx);
              if (!fxRate || new Prisma.Decimal(fxRate).lte(0)) throw new ConflictException('Supplier tier exchange rate is unavailable');
              const basis = supplierTierBasis(readSupplierPriceSchedule(line.priceSchedule), line.quotedQty!.toFixed(), line.currencyCode!, baseCurrency, fxRate);
              tierBasisByLine.set(line.id, basis);
              unitPriceBaseByLineId.set(line.id, new Prisma.Decimal(basis.baseLineTotal).div(line.quotedQty!).toDecimalPlaces(6));
              continue;
            }
            const converted =
              line.currencyCode === baseCurrency
                ? Number(line.unitPrice)
                : await this.currenciesService.convertCross(
                    Number(line.unitPrice),
                    line.currencyCode!,
                    baseCurrency,
                  );
            if (
              converted === null ||
              !Number.isFinite(converted) ||
              converted <= 0
            ) {
              throw new ConflictException({
                code: 'SUPPLIER_OFFER_FX_UNAVAILABLE',
                message: `No ${line.currencyCode}/${baseCurrency} FX snapshot is available`,
              });
            }
            unitPriceBaseByLineId.set(line.id, new Prisma.Decimal(converted));
          }
          const totalAmount = quotedLines
            .reduce(
              (sum, line) =>
                sum.plus(
                  tierBasisByLine.get(line.id)?.lineTotal ?? new Prisma.Decimal(line.unitPrice!).mul(line.quotedQty!),
                ),
              new Prisma.Decimal(0),
            )
            .toString();
          const offerId = randomUUID();
          const offerNo = this.offerNumber(offerId);
          const now = new Date();
          const inquiryLineById = new Map(
            inquiry.lines.map((line) => [line.id, line]),
          );
          const offer = await tx.procSupplierOffer.create({
            data: {
              id: offerId,
              tenantId,
              offerNo,
              inquiryId: inquiry.id,
              supplierInquiryId: inquiry.id,
              supplierCompanyName: inquiry.supplierCompanyName,
              status: 'reviewed',
              totalAmount,
              currencyCode,
              leadTimeDays:
                revision.leadTimeDays ??
                (allNoBid
                  ? 0
                  : Math.max(
                      ...quotedLines.map((line) => line.leadTimeDays ?? 0),
                    )),
              validUntil: revision.validUntil,
              linkedOrderNo: inquiry.linkedOrderNo,
              reviewedRevisionId: revision.id,
              reviewedByUserId: actor.id,
              reviewedAt: now,
              supplierReference: revision.supplierReference,
              paymentTerms: revision.paymentTerms,
              incoterm: revision.incoterm,
              offerLines: {
                create: quotedLines.map((line) => {
                  const inquiryLine = inquiryLineById.get(line.inquiryLineId!);
                  if (!inquiryLine) {
                    throw new ConflictException(
                      'Supplier inquiry line changed',
                    );
                  }
                  return {
                    demandItemId: inquiryLine.demandItemId,
                    productId: inquiryLine.productId,
                    sku: inquiryLine.supplierProductCode,
                    description: inquiryLine.requestedText,
                    unitPrice: line.unitPrice!,
                    ...(tierBasisByLine.has(line.id) ? { priceSchedule: tierBasisByLine.get(line.id)!.schedule, tierFxRate: tierBasisByLine.get(line.id)!.fxRate } : {}),
                    currency: line.currencyCode!,
                    unitPriceBase: unitPriceBaseByLineId.get(line.id)!,
                    leadDays: line.leadTimeDays ?? revision.leadTimeDays,
                    moq: line.moq,
                    multiples: line.qtyMultiple,
                    validUntil: line.validUntil ?? revision.validUntil,
                    alternativeProductId: line.alternativeProductId,
                    sourceRevisionLineId: line.id,
                    quotedQty: line.quotedQty,
                    uom: line.uom,
                    supplierProductCode: line.supplierProductCode,
                    supplierNote: line.supplierNote,
                  };
                }),
              },
            },
            include: { offerLines: true },
          });
          await tx.procSupplierResponseRevision.update({
            where: { id: revision.id },
            data: { status: 'reviewed' },
          });
          const hasNoBid = revision.lines.some(
            (line) => line.disposition === 'no_bid',
          );
          await tx.procSupplierInquiry.updateMany({
            where: { id: inquiry.id, tenantId },
            data: {
              status:
                hasNoBid && quotedLines.length > 0
                  ? 'partially_answered'
                  : 'answered',
            },
          });
          const sourceTask =
            await this.tasksService.resolveControlledSourceTask(
              {
                sourceType: 'email',
                sourceId: inquiry.id,
                resolution: 'supplier_response_reviewed',
              },
              actor,
              tx,
            );
          const responseTask =
            await this.tasksService.resolveControlledSourceTask(
              {
                sourceType:
                  revision.response.sourceKind === 'manual_entry'
                    ? controlledManualSourceType(
                        revision.response.sourceChannel,
                      )
                    : revision.response.sourceKind === 'manual_upload'
                      ? controlledUploadedSourceType(
                          revision.response.sourceChannel,
                        )
                      : 'email',
                sourceId:
                  revision.response.sourceMessageId ?? revision.responseId,
                resolution: 'supplier_response_reviewed',
              },
              actor,
              tx,
            );

          const result: ReviewSupplierOfferRevisionResult = {
            revision: serializeRevision({ ...revision, status: 'reviewed' }),
            offer: {
              id: offer.id,
              offerNo: offer.offerNo,
              status: 'reviewed',
              inquiryId: inquiry.id,
              demandGroupId: inquiry.demandGroupId,
            },
          };
          await this.createCompletedOperation(
            tx,
            tenantId,
            actor.id,
            'review',
            revisionId,
            operationKeyHash,
            requestHash,
            result,
          );
          const audit = await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'procurement.supplier_offer_reviewed',
              entityType: 'supplier_offer',
              entityId: offer.id,
              entityLabel: offer.offerNo,
              detail: {
                supplierInquiryId: inquiry.id,
                supplierResponseId: revision.responseId,
                revisionId: revision.id,
                sourceKind: revision.response.sourceKind,
                sourceChannel: revision.response.sourceChannel,
                sourceOccurredAt:
                  revision.response.sourceOccurredAt.toISOString(),
                sourceFingerprint: revision.response.sourceFingerprint,
                evidenceManifestHash: revision.response.evidenceManifestHash,
                attestedByUserId: revision.response.attestedByUserId,
                attestedAt: revision.response.attestedAt?.toISOString() ?? null,
                parsedOperationId: revision.response.parsedOperationId,
                parseEvidenceManifestHash:
                  revision.response.parseEvidenceManifestHash,
                parseEvidenceBundleHash:
                  revision.response.parseEvidenceBundleHash,
                parseInputHash: revision.response.parseInputHash,
                parseProvider: revision.response.parseProvider,
                parseProviderResponseId:
                  revision.response.parseProviderResponseId,
                parseModel: revision.response.parseModel,
                parsePromptVersion: revision.response.parsePromptVersion,
                providerResultHash:
                  revision.response.parsedOperation?.providerResultHash,
                providerCompletedAt:
                  revision.response.parsedOperation?.providerCompletedAt?.toISOString(),
                quotedLineCount: quotedLines.length,
                noBidLineCount: revision.lines.length - quotedLines.length,
              },
            },
            randomUUID(),
            tx,
          );
          return {
            result,
            audit,
            taskAudits: [...responseTask.audits, ...sourceTask.audits],
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
    if (outcome.audit) this.auditService.rememberEvent(outcome.audit);
    outcome.taskAudits?.forEach((event) =>
      this.auditService.rememberEvent(event),
    );
    await this.procurementService.reloadFromDb();
    return outcome.result;
  }

  private async reserveUploadedResponseCapture(
    tenantId: string,
    inquiryId: string,
    normalized: ReturnType<
      InboxSupplierOfferWorkflowService['normalizeUploadedResponse']
    >,
    sourceFingerprint: string,
    canonicalFiles: Array<Omit<UploadedFileManifest, 'ordinal'>>,
    actor: AuthUser,
    operationKey: string,
  ): Promise<UploadedCaptureReservation> {
    const operationKeyHash = hash(operationKey);
    const requestHash = hash(
      stableStringify({
        inquiryId,
        actorUserId: actor.id,
        ...normalized,
        files: canonicalFiles,
      }),
    );
    const outcome = await this.retryP2034(() =>
      this.prismaService.$transaction(
        async (tx) => {
          await this.lock(
            tx,
            `supplier-response-upload-source:${tenantId}:${sourceFingerprint}`,
          );
          await this.lock(
            tx,
            `supplier-response-upload:${tenantId}:${actor.id}:${operationKeyHash}`,
          );
          const operation = await tx.procSupplierResponseOperation.findUnique({
            where: {
              tenantId_actorUserId_kind_subjectId_operationKeyHash: {
                tenantId,
                actorUserId: actor.id,
                kind: 'upload_capture',
                subjectId: inquiryId,
                operationKeyHash,
              },
            },
          });
          if (operation) {
            this.assertSameRequest(operation.requestHash, requestHash);
            const replay =
              operation.responseJson as unknown as UploadedCaptureReservation | null;
            if (operation.status !== 'completed' || !replay) {
              throw new ConflictException({
                code: 'SUPPLIER_UPLOAD_CAPTURE_IN_PROGRESS',
                message:
                  'The keyed supplier upload capture is still in progress',
              });
            }
            return {
              reservation: { ...replay, replayed: true },
              audit: null,
            };
          }

          const existing = await tx.procSupplierResponse.findUnique({
            where: {
              tenantId_sourceFingerprint: { tenantId, sourceFingerprint },
            },
          });
          if (existing) {
            this.assertUploadedResponseSource(existing);
            if (existing.supplierInquiryId !== inquiryId) {
              throw new ConflictException(
                'Uploaded supplier response belongs to another inquiry',
              );
            }
            const task = await tx.task.findFirst({
              where: {
                tenantId,
                sourceType: controlledUploadedSourceType(
                  existing.sourceChannel,
                ),
                sourceId: existing.id,
              },
              select: { id: true },
            });
            if (!task) {
              throw new ServiceUnavailableException(
                'Uploaded supplier response task is unavailable',
              );
            }
            const reservation: UploadedCaptureReservation = {
              responseId: existing.id,
              taskId: task.id,
              replayed: true,
            };
            await tx.procSupplierResponseOperation.create({
              data: {
                tenantId,
                actorUserId: actor.id,
                kind: 'upload_capture',
                subjectId: inquiryId,
                responseId: existing.id,
                operationKeyHash,
                requestHash,
                status: 'completed',
                responseJson: asJson(reservation),
              },
            });
            return { reservation, audit: null };
          }

          const inquiry = await tx.procSupplierInquiry.findFirst({
            where: {
              id: inquiryId,
              tenantId,
              status: { notIn: ['closed', 'cancelled'] },
            },
          });
          if (!inquiry)
            throw new NotFoundException('Supplier inquiry not found');

          const responseId = randomUUID();
          const evidenceArtifactId = randomUUID();
          const occurredAt = new Date(normalized.sourceOccurredAt);
          const attestedAt = new Date();
          const bodyHash = hash(normalized.attestationNote);
          await tx.procSupplierResponse.create({
            data: {
              id: responseId,
              tenantId,
              supplierInquiryId: inquiry.id,
              sourceThreadId: null,
              sourceMessageId: null,
              sourceKind: 'manual_upload',
              sourceAuthenticity: 'operator_uploaded',
              sourceChannel: normalized.sourceChannel,
              sourceExternalId:
                normalized.sourceExternalId ?? `upload:${sourceFingerprint}`,
              sourceOccurredAt: occurredAt,
              sourceFingerprint,
              evidenceManifestHash: hash(
                stableStringify({ responseId, evidenceArtifactId, bodyHash }),
              ),
              attestedByUserId: actor.id,
              attestedAt,
              attestationNote: normalized.attestationNote,
              subjectSnapshot: `Uploaded supplier response · ${normalized.sourceChannel}`,
              senderSnapshot: normalized.senderSnapshot,
              bodyTextSnapshot: normalized.attestationNote,
              receivedAtSnapshot: occurredAt,
              providerMessageIdSnapshot: null,
              contentHash: hash(stableStringify(canonicalFiles)),
              parseStatus: 'pending',
              createdByUserId: actor.id,
            },
          });
          await tx.procSupplierResponseEvidenceArtifact.create({
            data: {
              id: evidenceArtifactId,
              tenantId,
              responseId,
              ordinal: 0,
              kind: 'manual_attestation',
              provenanceJson: asJson({
                sourceChannel: normalized.sourceChannel,
                sourceOccurredAt: normalized.sourceOccurredAt,
                sourceExternalId:
                  normalized.sourceExternalId ?? `upload:${sourceFingerprint}`,
                attestationNote: normalized.attestationNote,
                attestedByUserId: actor.id,
                expectedFiles: canonicalFiles,
              }),
              textSnapshot: normalized.attestationNote,
              byteHash: bodyHash,
              captureStatus: 'ready',
              securityStatus: 'not_applicable',
              retentionUntil: supplierEvidenceRetentionUntil(attestedAt),
              capturedByUserId: actor.id,
              capturedAt: attestedAt,
            },
          });
          const sourceType = controlledUploadedSourceType(
            normalized.sourceChannel,
          );
          const roleCode = actor.roles[0] ?? 'procurement_manager';
          const task = await this.tasksService.ensureCaptureTask(
            {
              captureId: responseId,
              durableSourceId: responseId,
              sourceType,
              sourceLabel: `${inquiry.inquiryNo} · ${normalized.senderSnapshot}`,
              title: 'Review uploaded supplier response',
              detail: normalized.attestationNote,
              nextAction: 'Wait for extraction, then review the supplier offer',
              responsibleRoleCode: roleCode,
              assigneeId: actor.id,
              processKey: 'procurement_supplier_response',
              actorType: 'human',
              actorId: actor.id,
              actorName: actor.displayName,
              actorRoleCode: roleCode,
            },
            tx,
          );
          await tx.task.update({
            where: { id: task.id },
            data: {
              status: 'in_progress',
              priority: 'normal',
              assigneeId: actor.id,
              notes: normalized.attestationNote,
              nextAction: 'Wait for extraction, then review the supplier offer',
              waitingPartyType: null,
              waitingPartyId: null,
              waitingPartyName: null,
              waitingReason: null,
              exceptionReason: null,
              completedAt: null,
            },
          });
          const reservation: UploadedCaptureReservation = {
            responseId,
            taskId: task.id,
            replayed: false,
          };
          await tx.procSupplierResponseOperation.create({
            data: {
              tenantId,
              actorUserId: actor.id,
              kind: 'upload_capture',
              subjectId: inquiryId,
              responseId,
              operationKeyHash,
              requestHash,
              status: 'completed',
              responseJson: asJson(reservation),
            },
          });
          const audit = await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'procurement.supplier_response_uploaded',
              entityType: 'supplier_response',
              entityId: responseId,
              entityLabel: inquiry.inquiryNo,
              detail: {
                supplierInquiryId: inquiry.id,
                taskId: task.id,
                sourceKind: 'manual_upload',
                sourceChannel: normalized.sourceChannel,
                sourceOccurredAt: normalized.sourceOccurredAt,
                expectedFileCount: canonicalFiles.length,
                sourceFingerprint,
              },
            },
            randomUUID(),
            tx,
          );
          return { reservation, audit };
        },
        // The source advisory lock is the serialization authority. Read
        // committed refreshes the snapshot after a waiter acquires that lock,
        // allowing it to observe the winner instead of racing the source
        // fingerprint unique constraint with a stale serializable snapshot.
        { isolationLevel: Prisma.TransactionIsolationLevel.ReadCommitted },
      ),
    );
    if (outcome.audit) this.auditService.rememberEvent(outcome.audit);
    return outcome.reservation;
  }

  private async assertUploadedEvidenceSet(
    tenantId: string,
    responseId: string,
    expected: Array<Omit<UploadedFileManifest, 'ordinal'>>,
  ): Promise<void> {
    const artifacts =
      await this.prismaService.procSupplierResponseEvidenceArtifact.findMany({
        where: {
          tenantId,
          responseId,
          kind: 'uploaded_file',
          captureStatus: 'ready',
        },
        select: {
          fileNameSnapshot: true,
          declaredMimeType: true,
          byteSize: true,
          byteHash: true,
        },
      });
    const actual = artifacts
      .map((artifact) => ({
        fileName: artifact.fileNameSnapshot ?? '',
        mimeType: artifact.declaredMimeType ?? '',
        byteSize: artifact.byteSize ?? -1,
        byteHash: artifact.byteHash ?? '',
      }))
      .sort((left, right) =>
        stableStringify(left).localeCompare(stableStringify(right)),
      );
    if (stableStringify(actual) !== stableStringify(expected)) {
      throw new ConflictException({
        code: 'SUPPLIER_UPLOAD_EVIDENCE_SET_MISMATCH',
        message:
          'Stored supplier response files do not match the requested exact set',
      });
    }
  }

  private async reserveUploadedParse(
    tenantId: string,
    responseId: string,
    actor: AuthUser,
    operationKey: string,
  ): Promise<ParseReservation> {
    const operationKeyHash = hash(operationKey);
    const requestHash = hash(stableStringify({ responseId }));
    return this.retryP2034(() =>
      this.prismaService.$transaction(
        async (tx) => {
          await this.lock(
            tx,
            `supplier-response-parse:${tenantId}:${actor.id}:${operationKeyHash}`,
          );
          const existing = await tx.procSupplierResponseOperation.findUnique({
            where: {
              tenantId_actorUserId_kind_subjectId_operationKeyHash: {
                tenantId,
                actorUserId: actor.id,
                kind: 'parse',
                subjectId: responseId,
                operationKeyHash,
              },
            },
          });
          if (existing) {
            this.assertSameRequest(existing.requestHash, requestHash);
            if (
              ['completed', 'stale'].includes(existing.status) &&
              existing.responseJson
            ) {
              return {
                operationId: existing.id,
                responseId,
                leaseToken: '',
                replay: existing.responseJson as unknown as SupplierOfferParse,
              };
            }
            const checkpoint = parseProviderCheckpoint(
              existing.providerResultJson,
            );
            if (existing.leaseUntil && existing.leaseUntil > new Date()) {
              return {
                operationId: existing.id,
                responseId,
                leaseToken: existing.leaseToken ?? '',
                replay: null,
                waitForCompletion: true,
                leaderOperationId:
                  leaderOperationIdFromOperation(existing.responseJson) ??
                  undefined,
              };
            }
            const leaseToken = randomUUID();
            await tx.procSupplierResponseOperation.update({
              where: { id: existing.id },
              data: {
                status: 'running',
                leaseToken,
                leaseUntil: leaseUntil(),
                retryCount: { increment: 1 },
                responseJson: asJson({ responseId }),
              },
            });
            return {
              operationId: existing.id,
              responseId,
              leaseToken,
              replay: null,
              ...(checkpoint ? { providerCheckpoint: checkpoint } : {}),
            };
          }

          const response = await tx.procSupplierResponse.findFirst({
            where: { id: responseId, tenantId },
            include: {
              revisions: {
                orderBy: { version: 'desc' },
                take: 1,
                include: { lines: { orderBy: { lineNo: 'asc' } } },
              },
            },
          });
          if (!response)
            throw new NotFoundException('Supplier response not found');
          this.assertUploadedResponseSource(response);
          if (response.parseStatus === 'parsed') {
            const result = serializeParse(response);
            const completed = await tx.procSupplierResponseOperation.create({
              data: {
                tenantId,
                actorUserId: actor.id,
                kind: 'parse',
                subjectId: responseId,
                responseId,
                operationKeyHash,
                requestHash,
                status: 'completed',
                responseJson: asJson(result),
              },
            });
            return {
              operationId: completed.id,
              responseId,
              leaseToken: '',
              replay: result,
            };
          }
          if (response.parseStatus === 'failed') {
            await tx.procSupplierResponse.update({
              where: { id: responseId },
              data: {
                parseStatus: 'pending',
                parseFailure: null,
                parseModel: null,
                parsePromptVersion: null,
                parsedOperationId: null,
                parseEvidenceManifestHash: null,
                parseEvidenceBundleHash: null,
                parseInputHash: null,
                parseProvider: null,
                parseProviderResponseId: null,
                parseInputJson: Prisma.DbNull,
                parseRawOutput: null,
                parseResultJson: Prisma.DbNull,
              },
            });
          }
          await this.lock(
            tx,
            `supplier-response-finalize:${tenantId}:${responseId}`,
          );
          const leader = await this.findRunningParseLeader(
            tx,
            tenantId,
            responseId,
            responseId,
          );
          if (leader) {
            const followerId = randomUUID();
            const followerLeaseToken = randomUUID();
            await tx.procSupplierResponseOperation.create({
              data: {
                id: followerId,
                tenantId,
                actorUserId: actor.id,
                kind: 'parse',
                subjectId: responseId,
                responseId,
                operationKeyHash,
                requestHash,
                status: 'running',
                leaseToken: followerLeaseToken,
                leaseUntil: leader.leaseUntil ?? leaseUntil(),
                responseJson: asJson({
                  responseId,
                  leaderOperationId: leader.id,
                }),
              },
            });
            return {
              operationId: followerId,
              responseId,
              leaseToken: followerLeaseToken,
              replay: null,
              waitForCompletion: true,
              leaderOperationId: leader.id,
            };
          }
          const operation = await tx.procSupplierResponseOperation.create({
            data: {
              tenantId,
              actorUserId: actor.id,
              kind: 'parse',
              subjectId: responseId,
              responseId,
              operationKeyHash,
              requestHash,
              status: 'running',
              leaseToken: randomUUID(),
              leaseUntil: leaseUntil(),
              responseJson: asJson({ responseId }),
            },
          });
          return {
            operationId: operation.id,
            responseId,
            leaseToken: operation.leaseToken!,
            replay: null,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  private async reserveParse(
    tenantId: string,
    threadId: string,
    inquiryId: string,
    actor: AuthUser,
    operationKey: string,
  ): Promise<ParseReservation> {
    const operationKeyHash = hash(operationKey);
    const requestHash = hash(stableStringify({ threadId, inquiryId }));
    return this.retryP2034(() =>
      this.prismaService.$transaction(
        async (tx) => {
          await this.lock(
            tx,
            `supplier-response-parse:${tenantId}:${actor.id}:${operationKeyHash}`,
          );
          const existing = await tx.procSupplierResponseOperation.findUnique({
            where: {
              tenantId_actorUserId_kind_subjectId_operationKeyHash: {
                tenantId,
                actorUserId: actor.id,
                kind: 'parse',
                subjectId: threadId,
                operationKeyHash,
              },
            },
          });
          if (existing) {
            this.assertSameRequest(existing.requestHash, requestHash);
            if (
              (existing.status === 'completed' ||
                existing.status === 'stale') &&
              existing.responseJson
            ) {
              return {
                operationId: existing.id,
                responseId: '',
                leaseToken: '',
                replay: existing.responseJson as unknown as SupplierOfferParse,
              };
            }
            const checkpoint = parseProviderCheckpoint(
              existing.providerResultJson,
            );
            if (checkpoint) {
              if (existing.leaseUntil && existing.leaseUntil > new Date()) {
                return {
                  operationId: existing.id,
                  responseId: existing.responseId ?? checkpoint.responseId,
                  leaseToken: existing.leaseToken ?? '',
                  replay: null,
                  waitForCompletion: true,
                };
              }
              const responseId = existing.responseId;
              if (!responseId) {
                throw new ServiceUnavailableException(
                  'Checkpointed parse operation has no response',
                );
              }
              const leaseToken = randomUUID();
              await tx.procSupplierResponseOperation.update({
                where: { id: existing.id },
                data: {
                  status: 'running',
                  leaseToken,
                  leaseUntil: leaseUntil(),
                  retryCount: { increment: 1 },
                },
              });
              return {
                operationId: existing.id,
                responseId,
                leaseToken,
                replay: null,
                providerCheckpoint: checkpoint,
              };
            }
            if (existing.leaseUntil && existing.leaseUntil > new Date()) {
              const leaderOperationId = leaderOperationIdFromOperation(
                existing.responseJson,
              );
              return {
                operationId: existing.id,
                responseId:
                  existing.responseId ??
                  responseIdFromOperation(existing.responseJson) ??
                  '',
                leaseToken: existing.leaseToken ?? '',
                replay: null,
                waitForCompletion: true,
                leaderOperationId: leaderOperationId ?? undefined,
              };
            }
            const responseId =
              existing.responseId ??
              responseIdFromOperation(existing.responseJson);
            if (!responseId) {
              throw new ServiceUnavailableException(
                'Parse reservation is incomplete',
              );
            }
            const referencedLeaderId = leaderOperationIdFromOperation(
              existing.responseJson,
            );
            const referencedLeader = referencedLeaderId
              ? await tx.procSupplierResponseOperation.findFirst({
                  where: {
                    id: referencedLeaderId,
                    tenantId,
                    kind: 'parse',
                    responseId,
                    status: 'running',
                    leaseUntil: { gt: new Date() },
                  },
                  select: { id: true },
                })
              : null;
            const promoteFollower = Boolean(
              referencedLeaderId && !referencedLeader,
            );
            const leaseToken = randomUUID();
            await tx.procSupplierResponseOperation.update({
              where: { id: existing.id },
              data: {
                status: 'running',
                leaseToken,
                leaseUntil: leaseUntil(),
                retryCount: { increment: 1 },
                ...(promoteFollower
                  ? { responseJson: asJson({ responseId }) }
                  : {}),
              },
            });
            return {
              operationId: existing.id,
              responseId,
              leaseToken,
              replay: null,
              ...(referencedLeader
                ? {
                    waitForCompletion: true,
                    leaderOperationId: referencedLeader.id,
                  }
                : {}),
            };
          }

          const thread = await this.loadThreadWithClient(
            tx,
            threadId,
            tenantId,
          );
          const inquiry = await tx.procSupplierInquiry.findFirst({
            where: {
              id: inquiryId,
              tenantId,
              supplierCompanyId: thread.companyId!,
              status: { in: ACTIVE_INQUIRY_STATUSES },
            },
            include: { lines: { orderBy: { lineNo: 'asc' } } },
          });
          if (!inquiry) {
            throw new NotFoundException(
              'Active supplier inquiry not found for linked company',
            );
          }
          const sourceMessage = thread.messages[0];
          if (!sourceMessage) {
            throw new ConflictException({
              code: 'SUPPLIER_EMAIL_SOURCE_MISSING',
              message: 'Thread has no incoming email to parse',
            });
          }
          await this.lock(
            tx,
            `supplier-response-source:${tenantId}:${sourceMessage.id}`,
          );
          const existingResponse = await tx.procSupplierResponse.findFirst({
            where: { tenantId, sourceMessageId: sourceMessage.id },
            include: {
              revisions: {
                orderBy: { version: 'desc' },
                take: 1,
                include: { lines: { orderBy: { lineNo: 'asc' } } },
              },
            },
          });
          if (existingResponse) {
            this.assertEmailResponseSource(existingResponse, threadId);
            if (existingResponse.supplierInquiryId !== inquiryId) {
              throw new ConflictException({
                code: 'SUPPLIER_EMAIL_ALREADY_ASSIGNED',
                message:
                  'This email was already assigned to another supplier inquiry',
              });
            }
            if (existingResponse.parseStatus === 'parsed') {
              const result = serializeParse(existingResponse);
              const operation = await tx.procSupplierResponseOperation.create({
                data: {
                  tenantId,
                  actorUserId: actor.id,
                  kind: 'parse',
                  subjectId: threadId,
                  responseId: existingResponse.id,
                  operationKeyHash,
                  requestHash,
                  status: 'completed',
                  responseJson: asJson(result),
                },
              });
              return {
                operationId: operation.id,
                responseId: existingResponse.id,
                leaseToken: '',
                replay: result,
              };
            }
            if (existingResponse.parseStatus === 'failed') {
              // The old completed operation retains its immutable failed result.
              // A deliberate new key starts another attempt against the same
              // durable email evidence.
              await tx.procSupplierResponse.update({
                where: { id: existingResponse.id },
                data: {
                  parseStatus: 'pending',
                  parseFailure: null,
                  parseModel: null,
                  parsePromptVersion: null,
                  parsedOperationId: null,
                  parseEvidenceManifestHash: null,
                  parseEvidenceBundleHash: null,
                  parseInputHash: null,
                  parseProvider: null,
                  parseProviderResponseId: null,
                  parseInputJson: Prisma.DbNull,
                  parseRawOutput: null,
                  parseResultJson: Prisma.DbNull,
                },
              });
            }
            if (existingResponse.parseStatus === 'pending') {
              await this.lock(
                tx,
                `supplier-response-finalize:${tenantId}:${existingResponse.id}`,
              );
              const leader = await this.findRunningParseLeader(
                tx,
                tenantId,
                threadId,
                existingResponse.id,
              );
              if (leader) {
                const followerId = randomUUID();
                const followerLeaseToken = randomUUID();
                await tx.procSupplierResponseOperation.create({
                  data: {
                    id: followerId,
                    tenantId,
                    actorUserId: actor.id,
                    kind: 'parse',
                    subjectId: threadId,
                    responseId: existingResponse.id,
                    operationKeyHash,
                    requestHash,
                    status: 'running',
                    leaseToken: followerLeaseToken,
                    leaseUntil: leader.leaseUntil ?? leaseUntil(),
                    responseJson: asJson({
                      responseId: existingResponse.id,
                      leaderOperationId: leader.id,
                    }),
                  },
                });
                return {
                  operationId: followerId,
                  responseId: existingResponse.id,
                  leaseToken: followerLeaseToken,
                  replay: null,
                  waitForCompletion: true,
                  leaderOperationId: leader.id,
                };
              }
              this.completeExpiredParseOperations(
                tx,
                tenantId,
                threadId,
                existingResponse,
              );
            }
          }

          const responseId = existingResponse?.id ?? randomUUID();
          if (!existingResponse) {
            await tx.procSupplierResponse.create({
              data: {
                id: responseId,
                tenantId,
                supplierInquiryId: inquiryId,
                sourceThreadId: threadId,
                sourceMessageId: sourceMessage.id,
                subjectSnapshot: thread.subject,
                senderSnapshot:
                  sourceMessage.senderText ?? thread.senderText ?? '',
                bodyTextSnapshot: sourceMessage.bodyText,
                receivedAtSnapshot: sourceMessage.receivedAt,
                providerMessageIdSnapshot: thread.externalThreadRef,
                contentHash: hash(sourceMessage.bodyText),
                parseStatus: 'pending',
                createdByUserId: actor.id,
              },
            });
          }
          const operation = await tx.procSupplierResponseOperation.create({
            data: {
              tenantId,
              actorUserId: actor.id,
              kind: 'parse',
              subjectId: threadId,
              responseId,
              operationKeyHash,
              requestHash,
              status: 'running',
              leaseToken: randomUUID(),
              leaseUntil: leaseUntil(),
              responseJson: asJson({ responseId }),
            },
          });
          return {
            operationId: operation.id,
            responseId,
            leaseToken: operation.leaseToken!,
            replay: null,
          };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  private async finalizeParseSuccess(
    tenantId: string,
    reservation: ParseReservation,
    inquiryLines: InquiryLineSnapshot[],
    bundle: SupplierParserEvidenceBundle,
    parsedResult: Awaited<
      ReturnType<InboxSupplierParserService['parseEvidence']>
    >,
    actor: AuthUser,
  ): Promise<SupplierOfferParse> {
    const outcome = await this.retryP2034(() =>
      this.prismaService.$transaction(async (tx) => {
        await this.lock(
          tx,
          `supplier-response-finalize:${tenantId}:${reservation.responseId}`,
        );
        const response = await tx.procSupplierResponse.findFirst({
          where: { id: reservation.responseId, tenantId },
          include: {
            revisions: {
              orderBy: { version: 'desc' },
              take: 1,
              include: { lines: { orderBy: { lineNo: 'asc' } } },
            },
          },
        });
        if (!response)
          throw new ServiceUnavailableException(
            'Supplier response disappeared',
          );
        this.assertParseableResponseSource(response);
        const completedOperation =
          await tx.procSupplierResponseOperation.findFirst({
            where: { id: reservation.operationId, tenantId },
            select: {
              status: true,
              responseJson: true,
              leaseToken: true,
              leaseUntil: true,
              providerResultJson: true,
            },
          });
        if (
          completedOperation?.status === 'completed' &&
          completedOperation.responseJson
        ) {
          return {
            result:
              completedOperation.responseJson as unknown as SupplierOfferParse,
            audits: [],
          } satisfies ParseFinalizeOutcome;
        }
        if (
          completedOperation?.status !== 'running' ||
          completedOperation.leaseToken !== reservation.leaseToken ||
          !completedOperation.leaseUntil ||
          completedOperation.leaseUntil <= new Date()
        ) {
          this.throwStaleParseLease();
        }
        const checkpoint = parseProviderCheckpoint(
          completedOperation.providerResultJson,
        );
        if (!checkpoint) {
          throw new ServiceUnavailableException(
            'Supplier parse provider checkpoint is unavailable',
          );
        }
        this.assertCheckpointMatchesEvidence(checkpoint, bundle);
        if (
          response.evidenceManifestHash !== bundle.evidenceManifestHash ||
          checkpoint.parserInputHash !== parsedResult.parserInputHash ||
          checkpoint.providerResponseId !== parsedResult.providerResponseId
        ) {
          throw new ConflictException({
            code: 'SUPPLIER_PARSE_EVIDENCE_CHANGED',
            message:
              'Supplier evidence or provider result changed before finalization',
          });
        }
        if (response.parseStatus !== 'pending') {
          const result = serializeParse(response);
          const audits =
            response.parseStatus === 'parsed'
              ? await this.advanceParsedResponseTask(tx, response, actor)
              : [];
          await this.completeParseOperationAndFollowers(
            tx,
            tenantId,
            reservation.operationId,
            response.id,
            this.parseOperationSubject(response),
            result,
            reservation.leaseToken,
          );
          return { result, audits } satisfies ParseFinalizeOutcome;
        }

        const usedInquiryLineIds = new Set<string>();
        const inquiryLineByNo = new Map(
          inquiryLines.map((line) => [line.lineNo, line]),
        );
        const extractedLines = parsedResult.parsed.lines.map((line, index) => {
          const matched = line.inquiryLineNo
            ? inquiryLineByNo.get(line.inquiryLineNo)
            : undefined;
          const inquiryLine =
            matched && !usedInquiryLineIds.has(matched.id) ? matched : null;
          if (inquiryLine) usedInquiryLineIds.add(inquiryLine.id);
          const disposition = !inquiryLine || line.unconfirmedTiers
            ? 'unresolved'
            : line.notQuoted
              ? 'no_bid'
              : line.priceSchedule || (line.unitPrice !== null && line.unitPrice > 0)
                ? 'quoted'
                : 'unresolved';
          return {
            tenantId,
            lineNo: index + 1,
            inquiryLineId: inquiryLine?.id ?? null,
            disposition,
            descriptionSnapshot:
              line.productName ||
              inquiryLine?.requestedText ||
              line.supplierCode ||
              'Unresolved line',
            supplierProductCode: line.supplierCode || null,
            quotedQty: decimalOrNull(line.quantity),
            uom: line.uom,
            unitPrice: line.unconfirmedTiers ? null : decimalOrNull(line.priceSchedule?.tiers[0]!.unitPrice ?? line.unitPrice),
            ...(line.unconfirmedTiers ? { priceSchedule: { mode: null, tiers: line.unconfirmedTiers } }
              : line.priceSchedule ? { priceSchedule: line.priceSchedule } : {}),
            currencyCode: line.currencyCode,
            leadTimeDays: line.leadTimeDays,
            moq: decimalOrNull(line.moq),
            qtyMultiple: decimalOrNull(line.qtyMultiple),
            validUntil: dateOrNull(line.validUntil),
            supplierNote: line.unconfirmedTiers
              ? [line.supplierNote, MISSING_SUPPLIER_TIER_METHOD].filter(Boolean).join('\n')
              : line.supplierNote,
          };
        });
        const missingInquiryLines = inquiryLines
          .filter((line) => !usedInquiryLineIds.has(line.id))
          .map((line, index) => ({
            tenantId,
            lineNo: extractedLines.length + index + 1,
            inquiryLineId: line.id,
            disposition: 'unresolved',
            descriptionSnapshot: line.requestedText,
            supplierProductCode: line.supplierProductCode,
            quotedQty: new Prisma.Decimal(line.quantity),
            uom: line.uom,
            unitPrice: null,
            currencyCode: null,
            leadTimeDays: null,
            moq: null,
            qtyMultiple: null,
            validUntil: null,
            supplierNote: null,
          }));
        const revision = await tx.procSupplierResponseRevision.create({
          data: {
            tenantId,
            responseId: response.id,
            version: 1,
            kind: 'extracted',
            status: 'draft',
            supplierReference: parsedResult.parsed.supplierReference,
            currencyCode: parsedResult.parsed.currencyCode,
            validUntil: dateOrNull(parsedResult.parsed.validUntil),
            leadTimeDays: parsedResult.parsed.leadTimeDays,
            paymentTerms: parsedResult.parsed.paymentTerms,
            incoterm: parsedResult.parsed.incoterm,
            notes: parsedResult.parsed.notes,
            createdByUserId: actor.id,
            lines: {
              create: [...extractedLines, ...missingInquiryLines],
            },
          },
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        });
        const updated = await tx.procSupplierResponse.update({
          where: { id: response.id },
          data: {
            parseStatus: 'parsed',
            parsedOperationId: reservation.operationId,
            parseEvidenceManifestHash: bundle.evidenceManifestHash,
            parseEvidenceBundleHash: bundle.bundleHash,
            parseInputHash: parsedResult.parserInputHash,
            parseInputJson: asJson(checkpoint.parserInput),
            parseProvider: parsedResult.provider,
            parseProviderResponseId: parsedResult.providerResponseId,
            parseModel: parsedResult.model,
            parsePromptVersion: parsedResult.promptVersion,
            parseRawOutput: parsedResult.rawOutput,
            parseResultJson: asJson(parsedResult.parsed),
            parseFailure: null,
          },
        });
        this.assertParseableResponseSource(updated);
        const result = serializeParse({ ...updated, revisions: [revision] });
        const audits = await this.advanceParsedResponseTask(
          tx,
          response,
          actor,
        );
        await this.completeParseOperationAndFollowers(
          tx,
          tenantId,
          reservation.operationId,
          response.id,
          this.parseOperationSubject(response),
          result,
          reservation.leaseToken,
        );
        return { result, audits } satisfies ParseFinalizeOutcome;
      }),
    );
    for (const audit of outcome.audits) this.auditService.rememberEvent(audit);
    return outcome.result;
  }

  private async checkpointParseProvider(
    tenantId: string,
    reservation: ParseReservation,
    bundle: SupplierParserEvidenceBundle,
    parsedResult: Awaited<
      ReturnType<InboxSupplierParserService['parseEvidence']>
    >,
  ): Promise<void> {
    const evidenceBinding = this.parseEvidenceBinding(bundle);
    const checkpoint: ParseProviderCheckpoint = {
      responseId: bundle.responseId,
      evidenceManifestHash: bundle.evidenceManifestHash,
      bundleHash: bundle.bundleHash,
      parserInputHash: parsedResult.parserInputHash,
      parserInputCanonical: parsedResult.parserInputCanonical,
      parserInput: JSON.parse(parsedResult.parserInputCanonical) as Record<
        string,
        unknown
      >,
      provider: parsedResult.provider,
      providerResponseId: parsedResult.providerResponseId,
      model: parsedResult.model,
      promptVersion: parsedResult.promptVersion,
      rawOutput: parsedResult.rawOutput,
      parsed: parsedResult.parsed,
      evidenceBinding,
    };
    const checkpointCanonical = stableStringify(checkpoint);
    await this.retryP2034(() =>
      this.prismaService.$transaction(async (tx) => {
        await this.lock(
          tx,
          `supplier-response-finalize:${tenantId}:${reservation.responseId}`,
        );
        const owned = await tx.procSupplierResponseOperation.findFirst({
          where: {
            id: reservation.operationId,
            tenantId,
            responseId: reservation.responseId,
            kind: 'parse',
            status: 'running',
            leaseToken: reservation.leaseToken,
            leaseUntil: { gt: new Date() },
          },
          select: { providerResultJson: true },
        });
        if (!owned) this.throwStaleParseLease();
        if (owned.providerResultJson) {
          const existing = parseProviderCheckpoint(owned.providerResultJson);
          if (
            !existing ||
            stableStringify(existing) !== stableStringify(checkpoint)
          ) {
            throw new ConflictException({
              code: 'SUPPLIER_PARSE_CHECKPOINT_CONFLICT',
              message:
                'Provider checkpoint is already bound to different evidence',
            });
          }
          return;
        }
        await tx.procSupplierParseEvidenceBinding.createMany({
          data: evidenceBinding.map((binding) => ({
            tenantId,
            operationId: reservation.operationId,
            responseId: reservation.responseId,
            ...binding,
          })),
        });
        const checkpointed = await tx.procSupplierResponseOperation.updateMany({
          where: {
            id: reservation.operationId,
            tenantId,
            responseId: reservation.responseId,
            kind: 'parse',
            status: 'running',
            leaseToken: reservation.leaseToken,
            leaseUntil: { gt: new Date() },
            providerResultJson: { equals: Prisma.DbNull },
          },
          data: {
            providerResultJson: asJson(checkpoint),
            providerResultCanonicalText: checkpointCanonical,
            providerResultHash: hash(checkpointCanonical),
            providerCompletedAt: new Date(),
            providerResponseId: parsedResult.providerResponseId,
            leaseUntil: leaseUntil(),
          },
        });
        if (checkpointed.count !== 1) this.throwStaleParseLease();
      }),
    );
  }

  private parseEvidenceBinding(
    bundle: SupplierParserEvidenceBundle,
  ): ParseEvidenceBinding[] {
    const uploaded = bundle.sourceKind === 'manual_upload';
    return [
      {
        ordinal: 0,
        artifactId: bundle.body.artifactId,
        artifactKind: uploaded ? 'manual_attestation' : 'email_body',
        byteHash: bundle.body.byteHash,
        extractionId: null,
        extractionInputHash: null,
        extractionResultHash: null,
        textHash: bundle.body.textHash,
        extractorKind: null,
        extractorVersion: null,
      },
      ...bundle.attachments.map((artifact) => ({
        ordinal: artifact.ordinal,
        artifactId: artifact.artifactId,
        artifactKind: uploaded ? 'uploaded_file' : 'email_attachment',
        byteHash: artifact.byteHash,
        extractionId: artifact.extractionId,
        extractionInputHash: artifact.byteHash,
        extractionResultHash: artifact.extractionResultHash,
        textHash: artifact.textHash,
        extractorKind: artifact.extractorKind,
        extractorVersion: artifact.extractorVersion,
      })),
    ];
  }

  private assertCheckpointMatchesEvidence(
    checkpoint: ParseProviderCheckpoint,
    bundle: SupplierParserEvidenceBundle,
    parserInput?: SupplierOfferParseEvidenceInput,
  ): void {
    if (
      checkpoint.responseId !== bundle.responseId ||
      checkpoint.evidenceManifestHash !== bundle.evidenceManifestHash ||
      checkpoint.bundleHash !== bundle.bundleHash ||
      stableStringify(checkpoint.evidenceBinding) !==
        stableStringify(this.parseEvidenceBinding(bundle)) ||
      (parserInput !== undefined &&
        checkpoint.parserInputCanonical !== stableStringify(parserInput))
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_PARSE_EVIDENCE_CHANGED',
        message:
          'Supplier evidence changed after the provider checkpoint; no revision was created',
      });
    }
  }

  private assertReviewEvidenceBinding(response: {
    sourceKind: string;
    sourceAuthenticity: string;
    sourceChannel: string;
    bodyTextSnapshot: string;
    attestedByUserId: string | null;
    attestedAt: Date | null;
    attestationNote: string | null;
    parseStatus: string;
    parsedOperationId: string | null;
    evidenceManifestHash: string;
    parseEvidenceManifestHash: string | null;
    parseEvidenceBundleHash: string | null;
    parseInputHash: string | null;
    parseProvider: string | null;
    parseProviderResponseId: string | null;
    parseModel: string | null;
    parsePromptVersion: string | null;
    parsedOperation: {
      id: string;
      status: string;
      providerResultHash: string | null;
      providerCompletedAt: Date | null;
    } | null;
    evidenceArtifacts: Array<{
      kind: string;
      textSnapshot: string | null;
      capturedByUserId: string | null;
      captureStatus: string;
    }>;
  }): void {
    if (response.sourceKind === 'manual_entry') {
      const attestation = response.evidenceArtifacts[0];
      if (
        response.sourceAuthenticity === 'operator_attested' &&
        response.sourceChannel.trim().toLowerCase() !== 'email' &&
        Boolean(response.evidenceManifestHash.trim()) &&
        response.parseStatus === 'pending' &&
        Boolean(response.attestedByUserId) &&
        Boolean(response.attestedAt) &&
        Boolean(response.attestationNote?.trim()) &&
        response.evidenceArtifacts.length === 1 &&
        attestation?.kind === 'manual_attestation' &&
        attestation.captureStatus === 'ready' &&
        attestation.textSnapshot === response.bodyTextSnapshot &&
        attestation.capturedByUserId === response.attestedByUserId
      ) {
        return;
      }
      throw new ConflictException({
        code: 'SUPPLIER_OFFER_ATTESTED_EVIDENCE_STALE',
        message:
          'Manual supplier offer review requires the current operator attestation evidence',
      });
    }
    if (
      !['email', 'manual_upload'].includes(response.sourceKind) ||
      response.parseStatus !== 'parsed' ||
      !response.parsedOperationId ||
      response.parseEvidenceManifestHash !== response.evidenceManifestHash ||
      !response.parseEvidenceBundleHash ||
      !response.parseInputHash ||
      !response.parseProvider ||
      !response.parseProviderResponseId ||
      !response.parseModel ||
      !response.parsePromptVersion ||
      response.parsedOperation?.id !== response.parsedOperationId ||
      response.parsedOperation?.status !== 'completed' ||
      !response.parsedOperation?.providerResultHash ||
      !response.parsedOperation?.providerCompletedAt
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_OFFER_EVIDENCE_BINDING_STALE',
        message:
          'Supplier offer review requires the current sealed parse evidence binding',
      });
    }
  }

  private throwStaleParseLease(): never {
    throw new ConflictException({
      code: 'SUPPLIER_PARSE_LEASE_LOST',
      message: 'Supplier parse lease is no longer owned by this attempt',
    });
  }

  private async withParseLeaseHeartbeat<T>(
    tenantId: string,
    reservation: ParseReservation,
    work: () => Promise<T>,
  ): Promise<T> {
    let lost = false;
    let heartbeatPromise: Promise<void> | null = null;
    const heartbeat = (): Promise<void> => {
      if (lost) return Promise.resolve();
      if (heartbeatPromise) return heartbeatPromise;
      heartbeatPromise = (async () => {
        try {
          const owned =
            await this.prismaService.procSupplierResponseOperation.updateMany({
              where: {
                id: reservation.operationId,
                tenantId,
                responseId: reservation.responseId,
                kind: 'parse',
                status: 'running',
                leaseToken: reservation.leaseToken,
                leaseUntil: { gt: new Date() },
              },
              data: { leaseUntil: leaseUntil() },
            });
          if (owned.count !== 1) lost = true;
        } catch {
          lost = true;
        }
      })().finally(() => {
        heartbeatPromise = null;
      });
      return heartbeatPromise;
    };
    const timer = setInterval(() => void heartbeat(), PARSE_HEARTBEAT_MS);
    timer.unref?.();
    try {
      const result = await work();
      await heartbeat();
      if (lost) this.throwStaleParseLease();
      return result;
    } finally {
      clearInterval(timer);
    }
  }

  private async expireCheckpointedParseLease(
    tenantId: string,
    reservation: ParseReservation,
  ): Promise<void> {
    await this.prismaService.procSupplierResponseOperation.updateMany({
      where: {
        id: reservation.operationId,
        tenantId,
        responseId: reservation.responseId,
        kind: 'parse',
        status: 'running',
        leaseToken: reservation.leaseToken,
        leaseUntil: { gt: new Date() },
        providerResultJson: { not: Prisma.DbNull },
      },
      data: { leaseUntil: new Date(0) },
    });
  }

  private async finalizeParseFailure(
    tenantId: string,
    reservation: ParseReservation,
    failure: string,
    actor: AuthUser,
  ): Promise<SupplierOfferParse> {
    return this.finalizeParseBlocked(
      tenantId,
      reservation,
      failure,
      actor,
      'failed',
    );
  }

  private async finalizeStaleParseCheckpoint(
    tenantId: string,
    reservation: ParseReservation,
    failure: string,
    actor: AuthUser,
  ): Promise<SupplierOfferParse> {
    return this.retryP2034(() =>
      this.prismaService.$transaction(async (tx) => {
        await this.lock(
          tx,
          `supplier-response-finalize:${tenantId}:${reservation.responseId}`,
        );
        const response = await tx.procSupplierResponse.findFirst({
          where: { id: reservation.responseId, tenantId },
          include: {
            supplierInquiry: {
              select: {
                supplierCompanyId: true,
                supplierCompanyName: true,
              },
            },
            revisions: {
              orderBy: { version: 'desc' },
              take: 1,
              include: { lines: { orderBy: { lineNo: 'asc' } } },
            },
          },
        });
        if (!response) {
          throw new ServiceUnavailableException(
            'Supplier response disappeared',
          );
        }
        this.assertParseableResponseSource(response);
        const operation = await tx.procSupplierResponseOperation.findFirst({
          where: { id: reservation.operationId, tenantId },
          select: {
            status: true,
            responseJson: true,
            leaseToken: true,
            leaseUntil: true,
            providerResultJson: true,
          },
        });
        if (operation?.status === 'stale' && operation.responseJson) {
          return operation.responseJson as unknown as SupplierOfferParse;
        }
        if (
          operation?.status !== 'running' ||
          operation.leaseToken !== reservation.leaseToken ||
          !operation.leaseUntil ||
          operation.leaseUntil <= new Date() ||
          !operation.providerResultJson
        ) {
          this.throwStaleParseLease();
        }
        const terminal = await tx.procSupplierResponse.update({
          where: { id: response.id },
          data: {
            parseStatus: 'failed',
            parseFailure: failure.slice(0, 2000),
            parsedOperationId: null,
            parseEvidenceManifestHash: null,
            parseEvidenceBundleHash: null,
            parseInputHash: null,
            parseProvider: null,
            parseProviderResponseId: null,
            parseModel: null,
            parsePromptVersion: null,
            parseInputJson: Prisma.DbNull,
            parseRawOutput: null,
            parseResultJson: Prisma.DbNull,
          },
          include: {
            revisions: {
              orderBy: { version: 'desc' },
              take: 1,
              include: { lines: { orderBy: { lineNo: 'asc' } } },
            },
          },
        });
        this.assertParseableResponseSource(terminal);
        const result = serializeParse(terminal);
        await this.ensureParseFailureTask(
          tx,
          tenantId,
          terminal,
          failure,
          actor,
        );
        const revoked = await tx.procSupplierResponseOperation.updateMany({
          where: {
            id: reservation.operationId,
            tenantId,
            status: 'running',
            leaseToken: reservation.leaseToken,
            leaseUntil: { gt: new Date() },
            providerResultJson: { not: Prisma.DbNull },
          },
          data: {
            status: 'stale',
            leaseToken: null,
            leaseUntil: null,
            responseJson: asJson(result),
          },
        });
        if (revoked.count !== 1) this.throwStaleParseLease();
        return result;
      }),
    );
  }

  private async finalizeParseBlocked(
    tenantId: string,
    reservation: ParseReservation,
    failure: string,
    actor: AuthUser,
    blockStatus: 'failed' | 'needs_manual' | 'in_progress',
  ): Promise<SupplierOfferParse> {
    return this.retryP2034(() =>
      this.prismaService.$transaction(async (tx) => {
        await this.lock(
          tx,
          `supplier-response-finalize:${tenantId}:${reservation.responseId}`,
        );
        const response = await tx.procSupplierResponse.findFirst({
          where: { id: reservation.responseId, tenantId },
          include: {
            supplierInquiry: {
              select: {
                supplierCompanyId: true,
                supplierCompanyName: true,
              },
            },
            revisions: {
              orderBy: { version: 'desc' },
              take: 1,
              include: { lines: { orderBy: { lineNo: 'asc' } } },
            },
          },
        });
        if (!response) {
          throw new ServiceUnavailableException(
            'Supplier response disappeared',
          );
        }
        this.assertParseableResponseSource(response);
        const completedOperation =
          await tx.procSupplierResponseOperation.findFirst({
            where: { id: reservation.operationId, tenantId },
            select: {
              status: true,
              responseJson: true,
              leaseToken: true,
              leaseUntil: true,
            },
          });
        if (
          completedOperation?.status === 'completed' &&
          completedOperation.responseJson
        ) {
          return completedOperation.responseJson as unknown as SupplierOfferParse;
        }
        if (
          completedOperation?.status !== 'running' ||
          completedOperation.leaseToken !== reservation.leaseToken ||
          !completedOperation.leaseUntil ||
          completedOperation.leaseUntil <= new Date()
        ) {
          this.throwStaleParseLease();
        }
        const terminal =
          response.parseStatus === 'pending'
            ? await tx.procSupplierResponse.update({
                where: { id: response.id },
                data: {
                  parseStatus:
                    blockStatus === 'in_progress' ? 'pending' : 'failed',
                  parseFailure:
                    blockStatus === 'in_progress'
                      ? null
                      : failure.slice(0, 2000),
                  parsedOperationId: null,
                  parseEvidenceManifestHash: null,
                  parseEvidenceBundleHash: null,
                  parseInputHash: null,
                  parseProvider: null,
                  parseProviderResponseId: null,
                  parseModel: null,
                  parsePromptVersion: null,
                  parseInputJson: Prisma.DbNull,
                  parseRawOutput: null,
                  parseResultJson: Prisma.DbNull,
                },
                include: {
                  revisions: {
                    orderBy: { version: 'desc' },
                    take: 1,
                    include: { lines: { orderBy: { lineNo: 'asc' } } },
                  },
                },
              })
            : response;
        this.assertParseableResponseSource(terminal);
        const result = serializeParse(terminal);
        if (blockStatus === 'in_progress') {
          await this.ensureParseWaitingTask(
            tx,
            tenantId,
            terminal,
            failure,
            actor,
          );
        } else {
          await this.ensureParseFailureTask(
            tx,
            tenantId,
            terminal,
            failure,
            actor,
          );
        }
        await this.completeParseOperationAndFollowers(
          tx,
          tenantId,
          reservation.operationId,
          terminal.id,
          this.parseOperationSubject(terminal),
          result,
          reservation.leaseToken,
        );
        return result;
      }),
    );
  }

  private async loadThread(threadId: string, tenantId: string) {
    return this.loadThreadWithClient(this.prismaService, threadId, tenantId);
  }

  private async waitForParseCompletion(
    tenantId: string,
    operationId: string,
  ): Promise<SupplierOfferParse> {
    const deadline = Date.now() + OPERATION_WAIT_MS;
    while (Date.now() < deadline) {
      const operation =
        await this.prismaService.procSupplierResponseOperation.findFirst({
          where: { id: operationId, tenantId },
          select: {
            status: true,
            responseJson: true,
            leaseUntil: true,
          },
        });
      if (!operation) {
        throw new ServiceUnavailableException(
          'Supplier parse operation disappeared',
        );
      }
      if (
        (operation.status === 'completed' || operation.status === 'stale') &&
        operation.responseJson
      ) {
        return operation.responseJson as unknown as SupplierOfferParse;
      }
      if (operation.leaseUntil && operation.leaseUntil <= new Date()) break;
      await delay(OPERATION_POLL_MS);
    }
    throw new ConflictException({
      code: 'SUPPLIER_OFFER_PARSE_IN_PROGRESS',
      message: 'This supplier offer parse is still running',
    });
  }

  private async completeFollowerParseOperation(
    tenantId: string,
    operationId: string,
    leaseToken: string,
    result: SupplierOfferParse,
  ): Promise<SupplierOfferParse> {
    return this.retryP2034(() =>
      this.prismaService.$transaction(async (tx) => {
        await this.lock(
          tx,
          `supplier-response-follower:${tenantId}:${operationId}`,
        );
        const operation = await tx.procSupplierResponseOperation.findFirst({
          where: { id: operationId, tenantId },
        });
        if (!operation) {
          throw new ServiceUnavailableException(
            'Follower supplier parse operation disappeared',
          );
        }
        if (operation.status === 'completed' && operation.responseJson) {
          return operation.responseJson as unknown as SupplierOfferParse;
        }
        let completed = await tx.procSupplierResponseOperation.updateMany({
          where: {
            id: operationId,
            tenantId,
            status: 'running',
            leaseToken,
            leaseUntil: { gt: new Date() },
          },
          data: {
            status: 'completed',
            leaseToken: null,
            leaseUntil: null,
            responseJson: asJson(result),
          },
        });
        if (completed.count !== 1) {
          completed = await tx.procSupplierResponseOperation.updateMany({
            where: {
              id: operationId,
              tenantId,
              status: 'running',
              leaseToken,
              providerResultJson: { equals: Prisma.DbNull },
            },
            data: {
              status: 'completed',
              leaseToken: null,
              leaseUntil: null,
              responseJson: asJson(result),
            },
          });
        }
        if (completed.count !== 1) this.throwStaleParseLease();
        return result;
      }),
    );
  }

  private async completeParseOperationAndFollowers(
    tx: Transaction,
    tenantId: string,
    leaderOperationId: string,
    responseId: string,
    threadId: string,
    result: SupplierOfferParse,
    leaderLeaseToken: string,
  ): Promise<void> {
    const running = await tx.procSupplierResponseOperation.findMany({
      where: {
        tenantId,
        kind: 'parse',
        subjectId: threadId,
        status: 'running',
      },
      select: { id: true, responseJson: true, leaseToken: true },
    });
    const followers = running.filter((operation) => {
      return (
        operation.id !== leaderOperationId &&
        responseIdFromOperation(operation.responseJson) === responseId &&
        leaderOperationIdFromOperation(operation.responseJson) ===
          leaderOperationId
      );
    });
    const completedLeader = await tx.procSupplierResponseOperation.updateMany({
      where: {
        id: leaderOperationId,
        tenantId,
        status: 'running',
        leaseToken: leaderLeaseToken,
        leaseUntil: { gt: new Date() },
      },
      data: {
        status: 'completed',
        leaseToken: null,
        leaseUntil: null,
        responseJson: asJson(result),
      },
    });
    if (completedLeader.count !== 1) this.throwStaleParseLease();
    for (const follower of followers) {
      if (!follower.leaseToken) continue;
      let completedFollower = await tx.procSupplierResponseOperation.updateMany(
        {
          where: {
            id: follower.id,
            tenantId,
            status: 'running',
            leaseToken: follower.leaseToken,
            leaseUntil: { gt: new Date() },
          },
          data: {
            status: 'completed',
            leaseToken: null,
            leaseUntil: null,
            responseJson: asJson(result),
          },
        },
      );
      if (completedFollower.count !== 1) {
        completedFollower = await tx.procSupplierResponseOperation.updateMany({
          where: {
            id: follower.id,
            tenantId,
            status: 'running',
            leaseToken: follower.leaseToken,
            providerResultJson: { equals: Prisma.DbNull },
          },
          data: {
            status: 'completed',
            leaseToken: null,
            leaseUntil: null,
            responseJson: asJson(result),
          },
        });
      }
      if (completedFollower.count !== 1) this.throwStaleParseLease();
    }
  }

  private async ensureParseFailureTask(
    tx: Transaction,
    tenantId: string,
    response: {
      id: string;
      subjectSnapshot: string | null;
      senderSnapshot: string;
      sourceKind: string;
      sourceChannel: string;
      sourceMessageId?: string | null;
    },
    failure: string,
    actor: AuthUser,
  ): Promise<void> {
    const reason = failure.slice(0, 2000);
    const nextAction =
      'Review the supplier evidence, correct the cause, and retry offer extraction';
    const roleCode = actor.roles[0] ?? 'procurement_manager';
    const task = await this.tasksService.ensureCaptureTask(
      {
        captureId: response.id,
        durableSourceId: response.sourceMessageId ?? response.id,
        sourceType: controlledResponseSourceType(response),
        sourceLabel:
          response.subjectSnapshot?.trim() || response.senderSnapshot,
        title: 'Resolve supplier offer extraction failure',
        detail: reason,
        nextAction,
        responsibleRoleCode: roleCode,
        assigneeId: actor.id,
        processKey: 'procurement_supplier_response',
        exceptionReason: reason,
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName,
        actorRoleCode: roleCode,
      },
      tx,
    );
    const reopened = ['done', 'canceled'].includes(task.status);
    await tx.task.update({
      where: { id: task.id },
      data: {
        status: 'open',
        priority: 'high',
        assigneeId: actor.id,
        notes: reason,
        nextAction,
        exceptionReason: reason,
        waitingPartyType: null,
        waitingPartyId: null,
        waitingPartyName: null,
        waitingReason: null,
        completedAt: null,
      },
    });
    await tx.taskEvent.create({
      data: {
        id: randomUUID(),
        tenantId,
        taskId: task.id,
        eventType: reopened ? 'status_changed' : 'updated',
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName,
        actorRoleCode: roleCode,
        detailJson: {
          source: 'supplier_offer_parse',
          supplierResponseId: response.id,
          failure: reason,
          ...(reopened ? { priorStatus: task.status, newStatus: 'open' } : {}),
        },
      },
    });
  }

  private async ensureParseWaitingTask(
    tx: Transaction,
    tenantId: string,
    response: {
      id: string;
      subjectSnapshot: string | null;
      senderSnapshot: string;
      sourceKind: string;
      sourceChannel: string;
      sourceMessageId?: string | null;
    },
    waitingReason: string,
    actor: AuthUser,
  ): Promise<void> {
    const reason = waitingReason.slice(0, 2000);
    const nextAction =
      'Wait for supplier evidence extraction to finish, then retry offer parsing';
    const roleCode = actor.roles[0] ?? 'procurement_manager';
    const task = await this.tasksService.ensureCaptureTask(
      {
        captureId: response.id,
        durableSourceId: response.sourceMessageId ?? response.id,
        sourceType: controlledResponseSourceType(response),
        sourceLabel:
          response.subjectSnapshot?.trim() || response.senderSnapshot,
        title: 'Wait for supplier evidence extraction',
        detail: reason,
        nextAction,
        responsibleRoleCode: roleCode,
        assigneeId: actor.id,
        processKey: 'procurement_supplier_response',
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName,
        actorRoleCode: roleCode,
      },
      tx,
    );
    await tx.task.update({
      where: { id: task.id },
      data: {
        status: 'waiting',
        priority: 'normal',
        notes: reason,
        nextAction,
        waitingPartyType: 'system',
        waitingPartyId: null,
        waitingPartyName: 'Supplier evidence extraction',
        waitingReason: reason,
        exceptionReason: null,
        completedAt: null,
      },
    });
    await tx.taskEvent.create({
      data: {
        id: randomUUID(),
        tenantId,
        taskId: task.id,
        eventType: task.status === 'waiting' ? 'updated' : 'status_changed',
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName,
        actorRoleCode: roleCode,
        detailJson: {
          source: 'supplier_offer_parse',
          supplierResponseId: response.id,
          waitingReason: reason,
          priorStatus: task.status,
          newStatus: 'waiting',
        },
      },
    });
  }

  private attachmentSafetyFailure(
    message: {
      emailAttachmentDescriptorSealedAt: Date | null;
      emailAttachmentDescriptorStatus: string | null;
      emailAttachmentDescriptorCount: number | null;
      emailAttachments: Array<{
        status: string;
        attachmentId: string | null;
        actualSize: number | null;
        contentHash: string | null;
      }>;
    } | null,
  ): string | null {
    if (
      !message?.emailAttachmentDescriptorSealedAt ||
      message.emailAttachmentDescriptorStatus !== 'accepted' ||
      message.emailAttachmentDescriptorCount === null
    ) {
      return 'Supplier email attachment descriptor set is not sealed and accepted';
    }
    if (
      message.emailAttachments.length !==
        message.emailAttachmentDescriptorCount ||
      message.emailAttachments.some(
        (manifest) =>
          manifest.status !== 'stored' ||
          !manifest.attachmentId ||
          manifest.actualSize === null ||
          !manifest.contentHash,
      )
    ) {
      return 'Supplier email attachment set is not fully stored';
    }
    return null;
  }

  private async advanceParsedResponseTask(
    tx: Transaction,
    response: {
      id: string;
      sourceKind: string;
      sourceChannel: string;
      sourceMessageId?: string | null;
    },
    actor: AuthUser,
  ): Promise<AuditEvent[]> {
    const outcome = await this.tasksService.transitionControlledSourceTask(
      {
        sourceType: controlledResponseSourceType(response),
        sourceId: response.sourceMessageId ?? response.id,
        status: 'in_progress',
        nextAction:
          'Review the extracted supplier offer and confirm corrections',
        transition: 'supplier_offer_parsed',
      },
      actor,
      tx,
    );
    return outcome.audits;
  }

  private async findRunningParseLeader(
    tx: Transaction,
    tenantId: string,
    threadId: string,
    responseId: string,
  ): Promise<{ id: string; leaseUntil: Date | null } | null> {
    const operations = await tx.procSupplierResponseOperation.findMany({
      where: {
        tenantId,
        kind: 'parse',
        subjectId: threadId,
        status: 'running',
        leaseUntil: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, responseJson: true, leaseUntil: true },
    });
    return (
      operations.find(
        (operation) =>
          responseIdFromOperation(operation.responseJson) === responseId &&
          !leaderOperationIdFromOperation(operation.responseJson),
      ) ?? null
    );
  }

  private completeExpiredParseOperations(
    tx: Transaction,
    tenantId: string,
    threadId: string,
    response: Parameters<typeof serializeParse>[0],
  ): void {
    // Expiry revokes ownership; it does not authorize terminal mutation.
    // Same-key retry performs a fenced token rotation with retryCount+1.
    // Different-key retry may proceed beside the auditable expired attempt.
    void tx;
    void tenantId;
    void threadId;
    void response;
  }

  private async loadThreadWithClient(
    client: Pick<Transaction, 'salesIntakeThread'>,
    threadId: string,
    tenantId: string,
  ) {
    const thread = await client.salesIntakeThread.findFirst({
      where: { id: threadId, tenantId },
      include: {
        company: { select: { id: true, displayName: true } },
        messages: {
          where: { direction: 'incoming' },
          orderBy: { receivedAt: 'desc' },
          take: 3,
        },
      },
    });
    if (!thread) throw new NotFoundException('Inbox thread not found');
    if (thread.sourceType !== 'email') {
      throw new ConflictException({
        code: 'SUPPLIER_RESPONSE_EMAIL_ONLY',
        message: 'Supplier offer parsing currently supports email threads only',
      });
    }
    if (!thread.companyId || !thread.company) {
      throw new ConflictException({
        code: 'SUPPLIER_COMPANY_LINK_REQUIRED',
        message: 'Link the inbox thread to a supplier company first',
      });
    }
    return thread;
  }

  private async loadParseHistory(
    threadId: string,
    tenantId: string,
  ): Promise<SupplierOfferParse[]> {
    const responses = await this.prismaService.procSupplierResponse.findMany({
      where: { tenantId, sourceThreadId: threadId },
      orderBy: { createdAt: 'desc' },
      include: {
        revisions: {
          orderBy: { version: 'desc' },
          take: 1,
          include: { lines: { orderBy: { lineNo: 'asc' } } },
        },
      },
    });
    return responses.map((response) => {
      this.assertEmailResponseSource(response, threadId);
      return serializeParse(response);
    });
  }

  private assertParseableResponseSource(response: {
    id: string;
    sourceKind: string;
    sourceAuthenticity: string;
    sourceThreadId: string | null;
    sourceMessageId: string | null;
  }): void {
    if (response.sourceKind === 'email') {
      this.assertEmailResponseSource(response);
      return;
    }
    if (response.sourceKind === 'manual_upload') {
      this.assertUploadedResponseSource(response);
      return;
    }
    this.assertEmailResponseSource(response);
  }

  private assertUploadedResponseSource<
    T extends {
      id: string;
      sourceKind: string;
      sourceAuthenticity: string;
      sourceThreadId: string | null;
      sourceMessageId: string | null;
    },
  >(
    response: T,
  ): asserts response is T & {
    sourceKind: 'manual_upload';
    sourceAuthenticity: 'operator_uploaded';
    sourceThreadId: null;
    sourceMessageId: null;
  } {
    if (
      response.sourceKind === 'manual_upload' &&
      response.sourceAuthenticity === 'operator_uploaded' &&
      response.sourceThreadId === null &&
      response.sourceMessageId === null
    ) {
      return;
    }
    throw new ConflictException({
      code: 'SUPPLIER_RESPONSE_UPLOAD_SOURCE_REQUIRED',
      message: 'File parsing requires an operator-uploaded supplier response',
      supplierResponseId: response.id,
      sourceKind: response.sourceKind,
    });
  }

  private parseOperationSubject(response: {
    id: string;
    sourceThreadId: string | null;
  }): string {
    return response.sourceThreadId ?? response.id;
  }

  private assertEmailResponseSource<
    T extends {
      id: string;
      sourceKind: string;
      sourceThreadId: string | null;
      sourceMessageId: string | null;
    },
  >(
    response: T,
    expectedThreadId?: string,
  ): asserts response is T & {
    sourceKind: 'email';
    sourceThreadId: string;
    sourceMessageId: string;
  } {
    if (
      response.sourceKind === 'email' &&
      response.sourceThreadId &&
      response.sourceMessageId &&
      (!expectedThreadId || response.sourceThreadId === expectedThreadId)
    ) {
      return;
    }
    throw new ConflictException({
      code: 'SUPPLIER_RESPONSE_EMAIL_SOURCE_REQUIRED',
      message:
        'Email supplier offer parsing requires a linked source thread and message',
      supplierResponseId: response.id,
      sourceKind: response.sourceKind,
      suggestedActions: [
        'use_the_manual_supplier_response_workflow',
        'repair_the_email_source_link',
      ],
    });
  }

  private normalizeManualResponse(body: CreateManualSupplierResponseRequest) {
    if (
      !body ||
      !['phone', 'whatsapp', 'manual'].includes(body.sourceChannel)
    ) {
      throw new BadRequestException(
        'sourceChannel must be phone, whatsapp, or manual',
      );
    }
    const sourceOccurredAt = nullableDateText(
      body.sourceOccurredAt,
      'sourceOccurredAt',
    );
    if (!sourceOccurredAt) {
      throw new BadRequestException('sourceOccurredAt is required');
    }
    if (new Date(sourceOccurredAt).getTime() > Date.now() + 5 * 60 * 1000) {
      throw new BadRequestException('sourceOccurredAt cannot be in the future');
    }
    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      throw new BadRequestException(
        'A full supplier response line snapshot is required',
      );
    }
    return {
      sourceChannel: body.sourceChannel,
      sourceOccurredAt,
      sourceExternalId: boundedNullableText(
        body.sourceExternalId,
        'sourceExternalId',
        500,
      ),
      senderSnapshot: requiredBoundedText(
        body.senderSnapshot,
        'senderSnapshot',
        500,
      ),
      attestationNote: requiredBoundedText(
        body.attestationNote,
        'attestationNote',
        2000,
      ),
      responseText: requiredBoundedText(
        body.responseText,
        'responseText',
        2_000_000,
      ),
      supplierReference: boundedNullableText(
        body.supplierReference,
        'supplierReference',
        500,
      ),
      currencyCode: nullableUpper(body.currencyCode),
      validUntil: nullableDateText(body.validUntil, 'validUntil'),
      leadTimeDays: nullableNonNegativeInteger(
        body.leadTimeDays,
        'leadTimeDays',
      ),
      paymentTerms: boundedNullableText(
        body.paymentTerms,
        'paymentTerms',
        1000,
      ),
      incoterm: nullableUpper(body.incoterm),
      notes: boundedNullableText(body.notes, 'notes', 4000),
      lines: body.lines.map((line, index) =>
        normalizeCorrectionLine(line, index),
      ),
    };
  }

  private normalizeUploadedResponse(
    body: CreateUploadedSupplierResponseRequest,
  ) {
    if (!body || !['file', 'whatsapp', 'portal'].includes(body.sourceChannel)) {
      throw new BadRequestException(
        'sourceChannel must be file, whatsapp, or portal',
      );
    }
    const sourceOccurredAt = nullableDateText(
      body.sourceOccurredAt,
      'sourceOccurredAt',
    );
    if (!sourceOccurredAt) {
      throw new BadRequestException('sourceOccurredAt is required');
    }
    if (new Date(sourceOccurredAt).getTime() > Date.now() + 5 * 60 * 1000) {
      throw new BadRequestException('sourceOccurredAt cannot be in the future');
    }
    return {
      sourceChannel: body.sourceChannel,
      sourceOccurredAt,
      sourceExternalId: boundedNullableText(
        body.sourceExternalId,
        'sourceExternalId',
        500,
      ),
      senderSnapshot: requiredBoundedText(
        body.senderSnapshot,
        'senderSnapshot',
        500,
      ),
      attestationNote: requiredBoundedText(
        body.attestationNote,
        'attestationNote',
        2000,
      ),
    };
  }

  private async readUploadedFileBuffer(
    file: Express.Multer.File,
  ): Promise<Buffer> {
    const buffer = Buffer.isBuffer(file.buffer)
      ? file.buffer
      : file.path
        ? await readFile(file.path)
        : null;
    if (!buffer || buffer.length !== file.size) {
      throw new BadRequestException(
        'Uploaded supplier response file bytes are unavailable or incomplete',
      );
    }
    return buffer;
  }

  private assertUploadedArtifactMatchesManifest(
    artifact: {
      fileNameSnapshot: string | null;
      declaredMimeType: string | null;
      byteSize: number | null;
      byteHash: string | null;
    },
    manifest: UploadedFileManifest,
  ): void {
    if (
      artifact.fileNameSnapshot !== manifest.fileName ||
      artifact.declaredMimeType !== manifest.mimeType ||
      artifact.byteSize !== manifest.byteSize ||
      artifact.byteHash !== manifest.byteHash
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_UPLOAD_EVIDENCE_ORDINAL_CHANGED',
        message:
          'Stored supplier response file ordinal does not match the requested bytes',
      });
    }
  }

  private normalizeCorrection(body: CorrectSupplierOfferRevisionRequest) {
    if (
      !body ||
      !Number.isInteger(body.expectedVersion) ||
      body.expectedVersion < 1
    ) {
      throw new BadRequestException(
        'expectedVersion must be a positive integer',
      );
    }
    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      throw new BadRequestException(
        'A full corrected line snapshot is required',
      );
    }
    return {
      expectedVersion: body.expectedVersion,
      supplierReference: nullableText(body.supplierReference),
      currencyCode: nullableUpper(body.currencyCode),
      validUntil: nullableDateText(body.validUntil, 'validUntil'),
      leadTimeDays: nullableNonNegativeInteger(
        body.leadTimeDays,
        'leadTimeDays',
      ),
      paymentTerms: nullableText(body.paymentTerms),
      incoterm: nullableUpper(body.incoterm),
      notes: nullableText(body.notes),
      lines: body.lines.map((line, index) =>
        normalizeCorrectionLine(line, index),
      ),
    };
  }

  private async validateCorrectionReferences(
    tx: Transaction,
    tenantId: string,
    inquiryId: string,
    lines: ReturnType<typeof normalizeCorrectionLine>[],
  ): Promise<void> {
    const inquiryLineIds = lines.flatMap((line) =>
      line.inquiryLineId ? [line.inquiryLineId] : [],
    );
    if (new Set(inquiryLineIds).size !== inquiryLineIds.length) {
      throw new BadRequestException('Each inquiry line may appear only once');
    }
    const found = await tx.procSupplierInquiryLine.count({
      where: { tenantId, inquiryId, id: { in: inquiryLineIds } },
    });
    if (found !== inquiryLineIds.length) {
      throw new BadRequestException(
        'Correction contains a foreign supplier inquiry line',
      );
    }
    await this.validateAlternatives(
      tx,
      tenantId,
      lines.map((line) => line.alternativeProductId),
    );
  }

  private async validateAlternatives(
    tx: Transaction,
    tenantId: string,
    ids: Array<string | null>,
  ): Promise<void> {
    const unique = [...new Set(ids.filter((id): id is string => Boolean(id)))];
    if (!unique.length) return;
    const found = await tx.catalogProduct.count({
      where: { tenantId, id: { in: unique }, isActive: true },
    });
    if (found !== unique.length) {
      throw new BadRequestException(
        'Alternative product must belong to the active tenant catalog',
      );
    }
  }

  private validateReview(
    revision: {
      leadTimeDays: number | null;
      lines: Array<{
        id: string;
        inquiryLineId: string | null;
        disposition: string;
        priceSchedule?: Prisma.JsonValue;
        unitPrice: Prisma.Decimal | null;
        currencyCode: string | null;
        quotedQty: Prisma.Decimal | null;
        uom: string | null;
        moq: Prisma.Decimal | null;
        qtyMultiple: Prisma.Decimal | null;
        leadTimeDays: number | null;
        validUntil: Date | null;
        alternativeProductId: string | null;
        supplierProductCode: string | null;
        supplierNote: string | null;
      }>;
    },
    inquiryLines: Array<{ id: string }>,
  ) {
    if (revision.lines.some((line) => line.disposition === 'unresolved')) {
      throw new ConflictException({
        code: 'SUPPLIER_OFFER_UNRESOLVED_LINES',
        message: 'Resolve every extracted line before review',
      });
    }
    const allowed = new Set(['quoted', 'no_bid']);
    if (revision.lines.some((line) => !allowed.has(line.disposition))) {
      throw new ConflictException('Unsupported supplier response disposition');
    }
    const mappedIds = revision.lines.map((line) => line.inquiryLineId);
    if (
      mappedIds.some((id) => !id) ||
      new Set(mappedIds).size !== mappedIds.length
    ) {
      throw new ConflictException(
        'Each supplier inquiry line must be mapped exactly once',
      );
    }
    const expected = new Set(inquiryLines.map((line) => line.id));
    if (
      mappedIds.length !== expected.size ||
      mappedIds.some((id) => !expected.has(id!))
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_OFFER_INCOMPLETE_COVERAGE',
        message: 'Revision must cover every supplier inquiry line exactly once',
      });
    }
    const quoted = revision.lines.filter(
      (line) => line.disposition === 'quoted',
    );
    for (const line of quoted) {
      if (!line.unitPrice || line.unitPrice.lte(0)) {
        throw new BadRequestException(
          'Quoted unit price must be greater than zero',
        );
      }
      if (!line.quotedQty || line.quotedQty.lte(0)) {
        throw new BadRequestException(
          'Quoted quantity must be greater than zero',
        );
      }
      if (!line.uom?.trim())
        throw new BadRequestException('Quoted UOM is required');
      if (!line.currencyCode || !ISO_CURRENCY_PATTERN.test(line.currencyCode)) {
        throw new BadRequestException(
          'Quoted currency must be an ISO 4217 code',
        );
      }
      if (line.moq && line.moq.lte(0))
        throw new BadRequestException('MOQ must be positive');
      if (line.qtyMultiple && line.qtyMultiple.lte(0)) {
        throw new BadRequestException('Quantity multiple must be positive');
      }
      if (line.leadTimeDays !== null && line.leadTimeDays < 0) {
        throw new BadRequestException('Lead time cannot be negative');
      }
      if (line.leadTimeDays === null && revision.leadTimeDays === null) {
        throw new ConflictException({
          code: 'SUPPLIER_OFFER_LEAD_TIME_REQUIRED',
          message: 'Set an offer or quoted-line lead time before review',
        });
      }
    }
    return quoted;
  }

  private reviewCurrency(
    revision: { currencyCode: string | null },
    quoted: Array<{ currencyCode: string | null }>,
  ): string {
    const currencies = new Set(quoted.map((line) => line.currencyCode!));
    if (currencies.size !== 1) {
      throw new BadRequestException(
        'A reviewed supplier offer must use one currency',
      );
    }
    const currency = [...currencies][0];
    if (!currency) {
      throw new BadRequestException(
        'Reviewed supplier offer currency is missing',
      );
    }
    if (revision.currencyCode && revision.currencyCode !== currency) {
      throw new BadRequestException(
        'Offer currency does not match quoted line currency',
      );
    }
    return currency;
  }

  private async currentUploadedCaptureResult(
    tenantId: string,
    responseId: string,
    parse: SupplierOfferParse,
    replayed: boolean,
  ): Promise<UploadedSupplierResponseResult> {
    const response = await this.prismaService.procSupplierResponse.findFirst({
      where: {
        id: responseId,
        tenantId,
        sourceKind: 'manual_upload',
      },
      include: {
        supplierInquiry: { select: { id: true, demandGroupId: true } },
        evidenceArtifacts: {
          where: { kind: 'uploaded_file', captureStatus: 'ready' },
          select: { id: true },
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
    if (
      !response ||
      !['file', 'whatsapp', 'portal'].includes(response.sourceChannel)
    ) {
      throw new ServiceUnavailableException(
        'Existing uploaded supplier response is unavailable',
      );
    }
    const revision = response.revisions[0];
    const task = await this.prismaService.task.findFirst({
      where: {
        tenantId,
        sourceType: controlledUploadedSourceType(response.sourceChannel),
        sourceId: response.id,
      },
      select: { id: true },
    });
    if (!task || (revision?.status === 'reviewed' && !revision.reviewedOffer)) {
      throw new ServiceUnavailableException(
        'Existing uploaded supplier response is incomplete',
      );
    }
    const serializedRevision = revision ? serializeRevision(revision) : null;
    const reviewed: ReviewSupplierOfferRevisionResult | null =
      revision?.reviewedOffer && serializedRevision
        ? {
            revision: serializedRevision,
            offer: {
              id: revision.reviewedOffer.id,
              offerNo: revision.reviewedOffer.offerNo,
              status: 'reviewed',
              inquiryId: response.supplierInquiry.id,
              demandGroupId: response.supplierInquiry.demandGroupId,
            },
          }
        : null;
    return {
      responseId: response.id,
      inquiryId: response.supplierInquiry.id,
      sourceChannel:
        response.sourceChannel as UploadedSupplierResponseResult['sourceChannel'],
      sourceOccurredAt: response.sourceOccurredAt.toISOString(),
      evidenceManifestHash: response.evidenceManifestHash,
      taskId: task.id,
      fileCount: response.evidenceArtifacts.length,
      parse: { ...parse, latestRevision: serializedRevision },
      reviewed,
      replayed,
    };
  }

  private async currentManualCaptureResult(
    tx: Transaction,
    tenantId: string,
    responseId: string,
  ): Promise<ManualSupplierResponseResult> {
    const response = await tx.procSupplierResponse.findFirst({
      where: {
        id: responseId,
        tenantId,
        sourceKind: 'manual_entry',
      },
      include: {
        supplierInquiry: { select: { id: true, demandGroupId: true } },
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
    if (
      !response ||
      !['phone', 'whatsapp', 'manual'].includes(response.sourceChannel)
    ) {
      throw new ServiceUnavailableException(
        'Existing manual supplier response is unavailable',
      );
    }
    const revision = response.revisions[0];
    const task = await tx.task.findFirst({
      where: {
        tenantId,
        sourceType: controlledManualSourceType(response.sourceChannel),
        sourceId: response.id,
      },
      select: { id: true },
    });
    if (
      !revision ||
      !task ||
      (revision.status === 'reviewed' && !revision.reviewedOffer)
    ) {
      throw new ServiceUnavailableException(
        'Existing manual supplier response is incomplete',
      );
    }
    const serializedRevision = serializeRevision(revision);
    const reviewed: ReviewSupplierOfferRevisionResult | null =
      revision.reviewedOffer
        ? {
            revision: serializedRevision,
            offer: {
              id: revision.reviewedOffer.id,
              offerNo: revision.reviewedOffer.offerNo,
              status: 'reviewed',
              inquiryId: response.supplierInquiry.id,
              demandGroupId: response.supplierInquiry.demandGroupId,
            },
          }
        : null;
    return {
      responseId: response.id,
      inquiryId: response.supplierInquiry.id,
      sourceChannel:
        response.sourceChannel as ManualSupplierResponseResult['sourceChannel'],
      sourceOccurredAt: response.sourceOccurredAt.toISOString(),
      evidenceManifestHash: response.evidenceManifestHash,
      taskId: task.id,
      revision: serializedRevision,
      reviewed,
      replayed: false,
    };
  }

  private async reviewResult(
    tx: Transaction,
    revision: Parameters<typeof serializeRevision>[0],
    offer: {
      id: string;
      offerNo: string;
      status: string;
      supplierInquiryId: string | null;
    },
  ): Promise<ReviewSupplierOfferRevisionResult> {
    const inquiry = await tx.procSupplierInquiry.findFirst({
      where: { id: offer.supplierInquiryId!, tenantId: revision.tenantId },
      select: { id: true, demandGroupId: true },
    });
    if (!inquiry)
      throw new ServiceUnavailableException(
        'Reviewed supplier inquiry is unavailable',
      );
    return {
      revision: serializeRevision({ ...revision, status: 'reviewed' }),
      offer: {
        id: offer.id,
        offerNo: offer.offerNo,
        status: 'reviewed',
        inquiryId: inquiry.id,
        demandGroupId: inquiry.demandGroupId,
      },
    };
  }

  private async findOperationReplay<T>(
    tx: Transaction,
    tenantId: string,
    actorUserId: string,
    kind: string,
    subjectId: string,
    operationKeyHash: string,
    requestHash: string,
  ): Promise<T | null> {
    const existing = await tx.procSupplierResponseOperation.findUnique({
      where: {
        tenantId_actorUserId_kind_subjectId_operationKeyHash: {
          tenantId,
          actorUserId,
          kind,
          subjectId,
          operationKeyHash,
        },
      },
    });
    if (!existing) return null;
    this.assertSameRequest(existing.requestHash, requestHash);
    if (existing.status !== 'completed' || !existing.responseJson) {
      throw new ConflictException({
        code: 'SUPPLIER_RESPONSE_OPERATION_IN_PROGRESS',
        message: 'This supplier response operation is already running',
      });
    }
    return existing.responseJson as unknown as T;
  }

  private async createCompletedOperation<T>(
    tx: Transaction,
    tenantId: string,
    actorUserId: string,
    kind: string,
    subjectId: string,
    operationKeyHash: string,
    requestHash: string,
    result: T,
  ): Promise<void> {
    await tx.procSupplierResponseOperation.create({
      data: {
        tenantId,
        actorUserId,
        kind,
        subjectId,
        operationKeyHash,
        requestHash,
        status: 'completed',
        responseJson: asJson(result),
      },
    });
  }

  private assertSameRequest(actual: string, expected: string): void {
    if (actual !== expected) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'Idempotency-Key was already used with a different request',
      });
    }
  }

  private async requireThreadAccess(
    actor: AuthUser,
    threadId: string,
    capability: EmailConnectorCapability,
  ): Promise<void> {
    if (!this.emailConnectorAccess) {
      throw new ForbiddenException({
        code: 'EMAIL_CONNECTOR_ACCESS_UNAVAILABLE',
        message: 'Email connector authorization is unavailable',
      });
    }
    await this.emailConnectorAccess.requireThreadCapability(
      actor,
      threadId,
      capability,
    );
  }

  private prepare(actor: AuthUser, subjectId: string): string {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prismaService.connectionEnabled) {
      throw new ServiceUnavailableException(
        'Database connection required for supplier response workflow',
      );
    }
    if (actor.tenantId !== tenantId)
      throw new NotFoundException('Resource not found');
    this.assertUuid(actor.id, 'actor.id');
    this.assertUuid(subjectId, 'id');
    return tenantId;
  }

  private assertUuid(
    value: string | undefined,
    field: string,
  ): asserts value is string {
    if (!value || !UUID_PATTERN.test(value)) {
      throw new BadRequestException(`${field} must be a UUID`);
    }
  }

  private requireIdempotencyKey(value?: string): string {
    const key = value?.trim();
    if (!key) {
      throw new BadRequestException({
        code: 'IDEMPOTENCY_KEY_REQUIRED',
        message: 'Idempotency-Key is required for supplier response changes',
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

  private async lock(tx: Transaction, key: string): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`,
    );
  }

  private async retryP2034<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; ; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (!isP2034(error) || attempt >= MAX_SERIALIZABLE_RETRIES) throw error;
      }
    }
  }

  private offerNumber(id: string): string {
    return `OFR-${new Date().getUTCFullYear()}-${id.slice(0, 8).toUpperCase()}`;
  }
}

function toInquiryLineSnapshot(line: {
  id: string;
  lineNo: number;
  requestedText: string;
  quantity: Prisma.Decimal;
  uom: string;
  requestedDueDate: Date | null;
  supplierProductCode: string | null;
}): InquiryLineSnapshot {
  return {
    id: line.id,
    lineNo: line.lineNo,
    requestedText: line.requestedText,
    quantity: String(line.quantity),
    uom: line.uom,
    requestedDueDate: line.requestedDueDate?.toISOString() ?? null,
    supplierProductCode: line.supplierProductCode,
  };
}

function serializeParse(response: {
  id: string;
  supplierInquiryId: string;
  sourceThreadId: string | null;
  sourceMessageId: string | null;
  parseStatus: string;
  parseFailure: string | null;
  createdAt: Date;
  revisions?: Array<Parameters<typeof serializeRevision>[0]>;
}): SupplierOfferParse {
  return {
    id: response.id,
    inquiryId: response.supplierInquiryId,
    sourceThreadId: response.sourceThreadId,
    sourceMessageId: response.sourceMessageId,
    parseStatus: response.parseStatus as SupplierOfferParse['parseStatus'],
    parseFailure: response.parseFailure,
    createdAt: response.createdAt.toISOString(),
    latestRevision: response.revisions?.[0]
      ? serializeRevision(response.revisions[0])
      : null,
  };
}

function revisionLineTierEvidence(stored?: Prisma.JsonValue) {
  if (stored == null) return {};
  if (typeof stored === 'object' && !Array.isArray(stored) && stored.mode === null) {
    return { unconfirmedTiers: readSupplierPriceSchedule({ ...stored, mode: 'all_units' }).tiers };
  }
  return { priceSchedule: readSupplierPriceSchedule(stored) };
}

function serializeRevision(revision: {
  id: string;
  tenantId: string;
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
    priceSchedule?: Prisma.JsonValue;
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
      ...revisionLineTierEvidence(line.priceSchedule),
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

function normalizeCorrectionLine(
  line: CorrectSupplierOfferRevisionLineRequest,
  index: number,
) {
  if (!line || !['unresolved', 'quoted', 'no_bid'].includes(line.disposition)) {
    throw new BadRequestException(`lines[${index}].disposition is invalid`);
  }
  if (
    line.inquiryLineId !== null &&
    line.inquiryLineId !== undefined &&
    !UUID_PATTERN.test(line.inquiryLineId)
  ) {
    throw new BadRequestException(
      `lines[${index}].inquiryLineId must be a UUID or null`,
    );
  }
  const schedule = line.priceSchedule == null ? null : readSupplierPriceSchedule(line.priceSchedule);
  const unitPrice = nullableDecimalText(line.unitPrice, `lines[${index}].unitPrice`);
  if (schedule && (line.disposition !== 'quoted' || (unitPrice !== null && !new Prisma.Decimal(unitPrice).eq(schedule.tiers[0]!.unitPrice)))) {
    throw new BadRequestException('The quoted unit price must match the first supplier tier');
  }
  const description = nullableText(line.description);
  if (!description)
    throw new BadRequestException(`lines[${index}].description is required`);
  return {
    inquiryLineId: line.inquiryLineId ?? null,
    disposition: line.disposition,
    description,
    supplierProductCode: nullableText(line.supplierProductCode),
    quotedQty: nullableDecimalText(line.quotedQty, `lines[${index}].quotedQty`),
    uom: nullableText(line.uom),
    unitPrice: schedule?.tiers[0]!.unitPrice ?? unitPrice,
    ...(schedule ? { priceSchedule: schedule } : {}),
    currencyCode: nullableUpper(line.currencyCode),
    leadTimeDays: nullableNonNegativeInteger(
      line.leadTimeDays,
      `lines[${index}].leadTimeDays`,
    ),
    moq: nullableDecimalText(line.moq, `lines[${index}].moq`),
    qtyMultiple: nullableDecimalText(
      line.qtyMultiple,
      `lines[${index}].qtyMultiple`,
    ),
    validUntil: nullableDateText(line.validUntil, `lines[${index}].validUntil`),
    alternativeProductId: nullableUuid(
      line.alternativeProductId,
      `lines[${index}].alternativeProductId`,
    ),
    supplierNote: nullableText(line.supplierNote),
  };
}

function correctionLineData(
  tenantId: string,
  line: ReturnType<typeof normalizeCorrectionLine>,
  lineNo: number,
) {
  return {
    tenantId,
    inquiryLineId: line.inquiryLineId,
    lineNo,
    disposition: line.disposition,
    descriptionSnapshot: line.description,
    supplierProductCode: line.supplierProductCode,
    quotedQty: decimalOrNull(line.quotedQty),
    uom: line.uom,
    unitPrice: decimalOrNull(line.unitPrice),
    ...(line.priceSchedule ? { priceSchedule: line.priceSchedule } : {}),
    currencyCode: line.currencyCode,
    leadTimeDays: line.leadTimeDays,
    moq: decimalOrNull(line.moq),
    qtyMultiple: decimalOrNull(line.qtyMultiple),
    validUntil: dateOrNull(line.validUntil),
    alternativeProductId: line.alternativeProductId,
    supplierNote: line.supplierNote,
  };
}

function nullableText(value: unknown): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value !== 'string')
    throw new BadRequestException('Text value is invalid');
  return value.trim() || null;
}

function requiredBoundedText(
  value: unknown,
  field: string,
  maxLength: number,
): string {
  const normalized = nullableText(value);
  if (!normalized) throw new BadRequestException(`${field} is required`);
  if (normalized.length > maxLength) {
    throw new BadRequestException(
      `${field} must be ${maxLength} characters or less`,
    );
  }
  return normalized;
}

function boundedNullableText(
  value: unknown,
  field: string,
  maxLength: number,
): string | null {
  const normalized = nullableText(value);
  if (normalized && normalized.length > maxLength) {
    throw new BadRequestException(
      `${field} must be ${maxLength} characters or less`,
    );
  }
  return normalized;
}

function controlledManualSourceType(
  channel: string,
): 'phone' | 'messenger' | 'offline' {
  if (channel === 'phone') return 'phone';
  if (channel === 'whatsapp') return 'messenger';
  return 'offline';
}

function controlledUploadedSourceType(
  channel: string,
): 'file' | 'messenger' | 'portal' {
  if (channel === 'whatsapp') return 'messenger';
  if (channel === 'portal') return 'portal';
  return 'file';
}

function controlledResponseSourceType(response: {
  sourceKind: string;
  sourceChannel: string;
}): 'email' | 'file' | 'messenger' | 'portal' | 'phone' | 'offline' {
  if (response.sourceKind === 'manual_upload') {
    return controlledUploadedSourceType(response.sourceChannel);
  }
  if (response.sourceKind === 'manual_entry') {
    return controlledManualSourceType(response.sourceChannel);
  }
  return 'email';
}

function nullableUpper(value: unknown): string | null {
  return nullableText(value)?.toUpperCase() ?? null;
}

function nullableNonNegativeInteger(
  value: unknown,
  field: string,
): number | null {
  if (value === null || value === undefined) return null;
  if (!Number.isInteger(value) || Number(value) < 0) {
    throw new BadRequestException(
      `${field} must be a non-negative integer or null`,
    );
  }
  return Number(value);
}

function nullableDecimalText(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') {
    throw new BadRequestException(`${field} must be a decimal number or null`);
  }
  try {
    const parsed = new Prisma.Decimal(value);
    if (!parsed.isFinite()) throw new Error();
    return parsed.toString();
  } catch {
    throw new BadRequestException(`${field} must be a decimal number or null`);
  }
}

function nullableDateText(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || Number.isNaN(new Date(value).getTime())) {
    throw new BadRequestException(`${field} must be an ISO date or null`);
  }
  return new Date(value).toISOString();
}

function nullableUuid(value: unknown, field: string): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !UUID_PATTERN.test(value)) {
    throw new BadRequestException(`${field} must be a UUID or null`);
  }
  return value;
}

function decimalOrNull(
  value: string | number | null | undefined,
): Prisma.Decimal | null {
  return value === null || value === undefined
    ? null
    : new Prisma.Decimal(value);
}

function dateOrNull(value: string | null | undefined): Date | null {
  return value ? new Date(value) : null;
}

function asJson(value: unknown): Prisma.InputJsonValue {
  return value as Prisma.InputJsonValue;
}

function hash(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function leaseUntil(): Date {
  return new Date(Date.now() + OPERATION_LEASE_MS);
}

function conflictHasCode(error: unknown, code: string): boolean {
  if (!(error instanceof ConflictException)) return false;
  const response = error.getResponse();
  return (
    typeof response === 'object' &&
    response !== null &&
    'code' in response &&
    (response as { code?: unknown }).code === code
  );
}

function delay(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function responseIdFromOperation(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const id = (value as Record<string, unknown>).responseId;
  return typeof id === 'string' && UUID_PATTERN.test(id) ? id : null;
}

function parseProviderCheckpoint(
  value: Prisma.JsonValue | null,
): ParseProviderCheckpoint | undefined {
  if (!value || Array.isArray(value) || typeof value !== 'object') return;
  const row = value as Record<string, unknown>;
  const requiredStrings = [
    'responseId',
    'evidenceManifestHash',
    'bundleHash',
    'parserInputHash',
    'parserInputCanonical',
    'providerResponseId',
    'model',
    'promptVersion',
    'rawOutput',
  ] as const;
  if (
    row.provider !== 'openai' ||
    requiredStrings.some((key) => typeof row[key] !== 'string' || !row[key]) ||
    !row.parsed ||
    typeof row.parsed !== 'object' ||
    Array.isArray(row.parsed) ||
    !Array.isArray(row.evidenceBinding) ||
    !row.parserInput ||
    typeof row.parserInput !== 'object' ||
    Array.isArray(row.parserInput)
  ) {
    return;
  }
  return value as unknown as ParseProviderCheckpoint;
}

function leaderOperationIdFromOperation(value: unknown): string | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const id = (value as Record<string, unknown>).leaderOperationId;
  return typeof id === 'string' && UUID_PATTERN.test(id) ? id : null;
}

function isP2034(error: unknown): boolean {
  return (
    error instanceof Prisma.PrismaClientKnownRequestError &&
    error.code === 'P2034'
  );
}
