import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AttachmentsService } from '../attachments/attachments.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { SupplierDocumentExtractionService } from './supplier-document-extraction.service';
import { SupplierResponseOcrProvider } from './supplier-response-ocr.provider';
import {
  SupplierEvidenceMalwareScanner,
  type SupplierEvidenceMalwareScanOutcome,
} from './supplier-evidence-malware-scanner';
import { supplierEvidenceRetentionUntil } from './supplier-evidence-retention';
import {
  SUPPLIER_EVIDENCE_MAX_ARTIFACTS,
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
  SUPPLIER_EVIDENCE_MAX_PARSER_CHARS,
  SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES,
  type ExtractSupplierEvidenceInput,
  type LinkInboundEmailArtifactSetInput,
  type LinkSupplierEvidenceInput,
  type PrepareEmailParserEvidenceInput,
  type PrepareEmailParserEvidenceOutcome,
  type PrepareUploadedParserEvidenceInput,
  type PrepareUploadedParserEvidenceOutcome,
  type SupplierEmailEvidenceArtifactSetResult,
  type SupplierEmailEvidenceArtifactSnapshot,
  type SupplierEvidenceCaptureValidation,
  type SupplierEvidenceEnvelopeValidation,
  type SupplierEvidenceArtifactResult,
  type SupplierEvidenceExtractionOutcome,
  type SupplierEvidenceValidation,
} from './supplier-response-evidence.types';

const OPERATION_LEASE_MS = 60_000;
const EXTRACTION_LEASE_MS = 5 * 60_000;
const EXTRACTION_HEARTBEAT_MS = 30_000;

class EvidenceLeaseLostError extends Error {}

interface ReservedOperation {
  operationId: string;
  leaseToken: string;
  replay?: SupplierEvidenceExtractionOutcome;
}

type ReservedExtraction =
  | { state: 'owned'; extractionId: string; leaseToken: string }
  | { state: 'in_progress'; extractionId: string }
  | {
      state: 'terminal';
      extractionId: string;
      outcome: SupplierEvidenceExtractionOutcome;
    }
  | { state: 'checkpoint'; extractionId: string }
  | { state: 'operation_lost' };

interface InboundEmailManifestSnapshot {
  id: string;
  tenantId: string;
  threadId: string;
  messageId: string;
  provider: string;
  connectorId: string;
  providerMessageId: string;
  rfcMessageId: string | null;
  providerAttachmentId: string | null;
  providerPartPath: string;
  ordinal: number;
  fileName: string;
  mimeType: string;
  contentId: string | null;
  disposition: string | null;
  declaredSize: number;
  attachmentId: string | null;
  actualSize: number | null;
  contentHash: string | null;
  status: string;
  attachment: {
    id: string;
    entityType: string;
    entityId: string;
    fileSize: number;
    mimeType: string;
    contentHash: string | null;
    uploadState: string;
  } | null;
}

interface InboundEmailResponseSnapshot {
  id: string;
  supplierInquiryId: string;
  sourceKind: string;
  sourceAuthenticity: string;
  sourceThreadId: string | null;
  sourceMessageId: string | null;
  bodyTextSnapshot: string;
  subjectSnapshot: string | null;
  senderSnapshot: string;
  contentHash: string;
  evidenceManifestHash: string;
  sourceMessage: {
    emailAttachmentDescriptorHash: string | null;
    emailAttachmentDescriptorCount: number | null;
    emailAttachmentDeclaredTotalSize: bigint | null;
    emailAttachmentDescriptorSealedAt: Date | null;
    emailAttachmentDescriptorStatus: string | null;
    emailAttachments: InboundEmailManifestSnapshot[];
  } | null;
  evidenceArtifacts: Array<{
    id: string;
    responseId: string;
    ordinal: number;
    kind: string;
    attachmentId: string | null;
    providerAttachmentId: string | null;
    providerPartPath: string | null;
    fileNameSnapshot: string | null;
    declaredMimeType: string | null;
    detectedMimeType: string | null;
    byteSize: number | null;
    byteHash: string | null;
    contentIdSnapshot: string | null;
    dispositionSnapshot: string | null;
    provenanceJson: Prisma.JsonValue;
    textSnapshot: string | null;
    captureStatus: string;
    securityStatus: string;
    malwareScanStatus: string;
    malwareScanner: string | null;
    malwareScannerVersion: string | null;
    malwareThreat: string | null;
    malwareScannedAt: Date | null;
    retentionUntil: Date;
    capturedByUserId: string | null;
  }>;
}

interface PreparedInboundEmailManifest {
  manifest: InboundEmailManifestSnapshot;
  validation: SupplierEvidenceCaptureValidation;
  malwareScan: Exclude<
    SupplierEvidenceMalwareScanOutcome,
    { status: 'unavailable' }
  >;
  malwareScannedAt: Date;
  retentionUntil: Date;
}

interface PreparedInboundEmailArtifactSet {
  response: InboundEmailResponseSnapshot;
  manifests: PreparedInboundEmailManifest[];
  serverSnapshotHash: string;
}

@Injectable()
export class SupplierResponseEvidenceService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly attachments: AttachmentsService,
    private readonly documentExtraction: SupplierDocumentExtractionService,
    private readonly ocrProvider: SupplierResponseOcrProvider,
    private readonly malwareScanner: SupplierEvidenceMalwareScanner,
  ) {}

  async linkInboundEmailArtifactSet(
    input: LinkInboundEmailArtifactSetInput,
  ): Promise<SupplierEmailEvidenceArtifactSetResult> {
    this.requireDurableDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const operationKeyHash = this.hashKey(input.operationKey);
    const preflight = await this.prepareInboundEmailArtifactSet(
      tenantId,
      input.supplierInquiryId,
      input.responseId,
    );

    return this.retrySerializable(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(tx, `evidence-link:${tenantId}:${input.responseId}`);
          await this.lock(
            tx,
            `evidence-operation:${tenantId}:${input.responseId}:${operationKeyHash}`,
          );
          let response = await this.loadInboundEmailResponse(
            tx,
            tenantId,
            input.supplierInquiryId,
            input.responseId,
          );
          this.assertInboundEmailResponseSnapshot(response);
          const validationByManifestId = new Map(
            preflight.manifests.map((item) => [
              item.manifest.id,
              item.validation,
            ]),
          );
          const serverSnapshotHash = this.inboundEmailServerSnapshotHash(
            response,
            validationByManifestId,
          );
          if (serverSnapshotHash !== preflight.serverSnapshotHash) {
            throw new ConflictException({
              code: 'SUPPLIER_EVIDENCE_EMAIL_SOURCE_CHANGED',
              message:
                'Inbound email evidence changed after binary preflight; retry from the sealed source set',
            });
          }
          await this.promoteLegacyInboundArtifactScans(
            tx,
            tenantId,
            response,
            preflight,
          );
          response = await this.loadInboundEmailResponse(
            tx,
            tenantId,
            input.supplierInquiryId,
            input.responseId,
          );
          const requestHash = this.hashJson({
            supplierInquiryId: input.supplierInquiryId,
            responseId: input.responseId,
            serverSnapshotHash,
          });
          const existingOperation =
            await tx.procSupplierResponseEvidenceOperation.findUnique({
              where: {
                tenantId_subjectType_subjectId_kind_operationKeyHash: {
                  tenantId,
                  subjectType: 'response',
                  subjectId: input.responseId,
                  kind: 'capture',
                  operationKeyHash,
                },
              },
            });
          if (existingOperation) {
            this.assertSameRequest(existingOperation.requestHash, requestHash);
            if (
              existingOperation.status !== 'completed' ||
              !existingOperation.responseJson
            ) {
              throw new ConflictException({
                code: 'SUPPLIER_EVIDENCE_OPERATION_IN_PROGRESS',
                message:
                  'The keyed email evidence capture is already in progress',
              });
            }
            this.assertExactInboundEmailArtifactSet(
              response,
              validationByManifestId,
            );
            return this.emailArtifactSetResult(response, true);
          }

          const existingState = this.assertExactInboundEmailArtifactSet(
            response,
            validationByManifestId,
            true,
          );
          const leaseToken = randomUUID();
          const operation =
            await tx.procSupplierResponseEvidenceOperation.create({
              data: {
                tenantId,
                supplierInquiryId: input.supplierInquiryId,
                responseId: input.responseId,
                subjectType: 'response',
                subjectId: input.responseId,
                kind: 'capture',
                actorUserId: input.actorUserId,
                operationKeyHash,
                requestHash,
                status: 'running',
                leaseToken,
                leaseUntil: new Date(Date.now() + OPERATION_LEASE_MS),
              },
            });

          if (existingState === 'empty') {
            for (const item of preflight.manifests) {
              const manifest = item.manifest;
              await tx.procSupplierResponseEvidenceArtifact.create({
                data: {
                  tenantId,
                  responseId: input.responseId,
                  ordinal: manifest.ordinal + 1,
                  kind: 'email_attachment',
                  attachmentId: manifest.attachmentId!,
                  providerAttachmentId: manifest.providerAttachmentId,
                  providerPartPath: manifest.providerPartPath,
                  fileNameSnapshot: manifest.fileName,
                  declaredMimeType: manifest.mimeType,
                  detectedMimeType: item.validation.detectedMimeType,
                  byteSize: item.validation.byteSize,
                  byteHash: item.validation.byteHash,
                  contentIdSnapshot: manifest.contentId,
                  dispositionSnapshot: manifest.disposition,
                  provenanceJson: this.inboundEmailArtifactProvenance(
                    response,
                    manifest,
                  ) as Prisma.InputJsonValue,
                  captureStatus: 'ready',
                  securityStatus: item.validation.securityStatus,
                  ...this.malwarePersistence(
                    item.malwareScan,
                    item.malwareScannedAt,
                  ),
                  retentionUntil: item.retentionUntil,
                  capturedByUserId: null,
                },
              });
            }
          }

          const finalResponse = await this.loadInboundEmailResponse(
            tx,
            tenantId,
            input.supplierInquiryId,
            input.responseId,
          );
          this.assertInboundEmailResponseSnapshot(finalResponse);
          this.assertExactInboundEmailArtifactSet(
            finalResponse,
            validationByManifestId,
          );
          const result = this.emailArtifactSetResult(
            finalResponse,
            existingState === 'complete',
          );
          await tx.procSupplierResponseEvidenceOperation.update({
            where: { id: operation.id },
            data: {
              status: 'completed',
              responseJson: result as unknown as Prisma.InputJsonValue,
              leaseToken: null,
              leaseUntil: null,
              completedAt: new Date(),
            },
          });
          return result;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  async prepareEmailParserEvidence(
    input: PrepareEmailParserEvidenceInput,
  ): Promise<PrepareEmailParserEvidenceOutcome> {
    const linked = await this.linkInboundEmailArtifactSet(input);
    const tenantId = this.tenantContext.getTenantId();
    const response = await this.loadInboundEmailResponse(
      this.prisma,
      tenantId,
      input.supplierInquiryId,
      input.responseId,
    );
    this.assertInboundEmailResponseSnapshot(response);
    if (response.evidenceManifestHash !== linked.evidenceManifestHash) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_MANIFEST_CHANGED',
        message: 'Supplier evidence manifest changed before extraction',
      });
    }
    return this.prepareParserEvidence(
      input,
      response,
      'email_body',
      'email_attachment',
    );
  }

  async prepareUploadedParserEvidence(
    input: PrepareUploadedParserEvidenceInput,
  ): Promise<PrepareUploadedParserEvidenceOutcome> {
    this.requireDurableDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const response = await this.loadInboundEmailResponse(
      this.prisma,
      tenantId,
      input.supplierInquiryId,
      input.responseId,
    );
    if (
      response.sourceKind !== 'manual_upload' ||
      response.sourceAuthenticity !== 'operator_uploaded'
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_UPLOAD_SOURCE_REQUIRED',
        message:
          'Uploaded parser evidence requires an operator-uploaded response',
      });
    }
    if (
      !response.evidenceArtifacts.some(
        (artifact) =>
          artifact.kind === 'uploaded_file' &&
          artifact.captureStatus === 'ready',
      )
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_UPLOAD_SET_EMPTY',
        message: 'At least one uploaded supplier response file is required',
      });
    }
    return this.prepareParserEvidence(
      input,
      response,
      'manual_attestation',
      'uploaded_file',
    );
  }

  validateUploadedEvidence(
    fileName: string,
    declaredMimeType: string,
    buffer: Buffer,
  ): SupplierEvidenceEnvelopeValidation {
    return this.documentExtraction.validateEvidenceEnvelope(
      fileName,
      declaredMimeType,
      buffer,
    );
  }

  private async prepareParserEvidence(
    input: PrepareEmailParserEvidenceInput,
    response: InboundEmailResponseSnapshot,
    bodyKind: 'email_body' | 'manual_attestation',
    fileKind: 'email_attachment' | 'uploaded_file',
  ): Promise<PrepareEmailParserEvidenceOutcome> {
    const body = response.evidenceArtifacts.find(
      (artifact) => artifact.kind === bodyKind && artifact.ordinal === 0,
    );
    if (!body || body.textSnapshot === null || !body.byteHash?.trim()) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_BODY_INVALID',
        message: 'Supplier response text evidence is unavailable',
      });
    }

    const attachments = [];
    let allReplayed = true;
    for (const artifact of response.evidenceArtifacts
      .filter(
        (item) => item.kind === fileKind && item.captureStatus === 'ready',
      )
      .sort((left, right) => left.ordinal - right.ordinal)) {
      if (artifact.malwareScanStatus !== 'clean') {
        const infected = artifact.malwareScanStatus === 'infected';
        return {
          status: infected ? 'needs_manual' : 'failed',
          responseId: input.responseId,
          artifactId: artifact.id,
          failureCode: infected
            ? 'SUPPLIER_EVIDENCE_MALWARE_DETECTED'
            : 'SUPPLIER_EVIDENCE_MALWARE_SCAN_UNAVAILABLE',
          failureDetail: infected
            ? 'Supplier evidence was quarantined after malware detection'
            : 'Supplier evidence cannot be parsed until malware scanning succeeds',
          retryable: !infected,
          recoveryAction: infected ? 'security_review' : 'retry',
        };
      }
      const outcome = await this.extractArtifact({
        supplierInquiryId: input.supplierInquiryId,
        responseId: input.responseId,
        artifactId: artifact.id,
        actorUserId: input.actorUserId,
        operationKey: `${input.operationKey}:extract:${artifact.ordinal}:${artifact.byteHash ?? 'missing'}`,
      });
      allReplayed = allReplayed && outcome.replayed;
      if (outcome.status !== 'succeeded') {
        return {
          status: outcome.status,
          responseId: input.responseId,
          artifactId: artifact.id,
          failureCode:
            outcome.failureCode ??
            (outcome.status === 'in_progress'
              ? 'SUPPLIER_EVIDENCE_EXTRACTION_IN_PROGRESS'
              : 'SUPPLIER_EVIDENCE_EXTRACTION_FAILED'),
          failureDetail:
            outcome.failureDetail ??
            `Supplier evidence extraction is ${outcome.status}`,
          retryable: outcome.retryable,
          recoveryAction:
            outcome.recoveryAction ??
            (outcome.status === 'needs_manual'
              ? 'manual_transcription'
              : outcome.status === 'in_progress'
                ? 'wait'
                : 'retry'),
        };
      }
      const bindingProblems = [
        !artifact.byteHash && 'artifact_byte_hash',
        !outcome.extractionId && 'extraction_id',
        outcome.inputHash !== artifact.byteHash && 'input_hash',
        !outcome.resultHash && 'result_hash',
        !outcome.method && 'extractor_kind',
        !outcome.extractorVersion && 'extractor_version',
        outcome.text === undefined && 'text',
        !outcome.textHash && 'text_hash',
        outcome.text !== undefined &&
          !!outcome.textHash &&
          this.hash(outcome.text) !== outcome.textHash &&
          'text_hash_mismatch',
      ].filter((problem): problem is string => typeof problem === 'string');
      if (bindingProblems.length) {
        return {
          status: 'needs_manual',
          responseId: input.responseId,
          artifactId: artifact.id,
          failureCode: 'SUPPLIER_EVIDENCE_EXTRACTION_BINDING_INVALID',
          failureDetail: `Succeeded extraction is not exactly bound to the current evidence bytes and text (${bindingProblems.join(', ')})`,
          retryable: false,
          recoveryAction: 'manual_transcription',
        };
      }
      const byteHash = artifact.byteHash;
      const extractionId = outcome.extractionId;
      const text = outcome.text;
      const textHash = outcome.textHash;
      const extractionResultHash = outcome.resultHash;
      const extractorKind = outcome.method;
      const extractorVersion = outcome.extractorVersion;
      if (
        !byteHash ||
        !extractionId ||
        text === undefined ||
        !textHash ||
        !extractionResultHash ||
        !extractorKind ||
        !extractorVersion
      ) {
        return {
          status: 'needs_manual',
          responseId: input.responseId,
          artifactId: artifact.id,
          failureCode: 'SUPPLIER_EVIDENCE_EXTRACTION_BINDING_INVALID',
          failureDetail:
            'Succeeded extraction lost required binding fields before parser bundle creation',
          retryable: false,
          recoveryAction: 'manual_transcription',
        };
      }
      attachments.push({
        artifactId: artifact.id,
        extractionId,
        ordinal: artifact.ordinal,
        fileName: artifact.fileNameSnapshot,
        detectedMimeType: artifact.detectedMimeType,
        byteHash,
        text,
        textHash,
        extractionResultHash,
        extractorKind,
        extractorVersion,
        ...(outcome.provider ? { provider: outcome.provider } : {}),
        ...(outcome.model ? { model: outcome.model } : {}),
        ...(outcome.providerResponseId
          ? { providerResponseId: outcome.providerResponseId }
          : {}),
      });
    }

    const parserBodyText =
      response.sourceKind === 'manual_upload' ? '' : body.textSnapshot;
    const totalChars =
      parserBodyText.length +
      attachments.reduce((sum, artifact) => sum + artifact.text.length, 0);
    if (totalChars > SUPPLIER_EVIDENCE_MAX_PARSER_CHARS) {
      return {
        status: 'needs_manual',
        responseId: input.responseId,
        artifactId: body.id,
        failureCode: 'SUPPLIER_PARSE_EVIDENCE_LIMIT_EXCEEDED',
        failureDetail: `Supplier parser evidence exceeds ${SUPPLIER_EVIDENCE_MAX_PARSER_CHARS} characters and was not truncated`,
        retryable: false,
        recoveryAction: 'manual_transcription',
      };
    }
    const bundleHash = this.hashJson({
      sourceKind: response.sourceKind,
      evidenceManifestHash: response.evidenceManifestHash,
      bodyHash: body.byteHash,
      attachments: attachments.map((artifact) => ({
        ordinal: artifact.ordinal,
        byteHash: artifact.byteHash,
        textHash: artifact.textHash,
        extractorKind: artifact.extractorKind,
        extractorVersion: artifact.extractorVersion,
      })),
    });
    return {
      status: 'ready',
      replayedExtractions: attachments.length === 0 || allReplayed,
      bundle: {
        sourceKind: response.sourceKind as 'email' | 'manual_upload',
        responseId: input.responseId,
        evidenceManifestHash: response.evidenceManifestHash,
        bundleHash,
        subject: response.subjectSnapshot ?? '',
        senderText: response.senderSnapshot,
        body: {
          artifactId: body.id,
          // Operator attestation proves provenance but is never commercial
          // source material. Uploaded offers are extracted from files only.
          text: parserBodyText,
          byteHash: body.byteHash,
          textHash: body.byteHash,
        },
        attachments,
      },
    };
  }

  private async prepareInboundEmailArtifactSet(
    tenantId: string,
    supplierInquiryId: string,
    responseId: string,
  ): Promise<PreparedInboundEmailArtifactSet> {
    const response = await this.loadInboundEmailResponse(
      this.prisma,
      tenantId,
      supplierInquiryId,
      responseId,
    );
    this.assertInboundEmailResponseSnapshot(response);
    const manifests: PreparedInboundEmailManifest[] = [];
    for (const manifest of response.sourceMessage!.emailAttachments) {
      const binary = await this.attachments.readVerifiedEvidenceBinary({
        attachmentId: manifest.attachmentId!,
        responseId,
        kind: 'email_attachment',
        expectedSize: manifest.actualSize!,
        expectedHash: manifest.contentHash!,
      });
      const envelope = this.documentExtraction.validateEvidenceEnvelope(
        manifest.fileName,
        manifest.mimeType,
        binary.buffer,
      );
      if (
        envelope.byteSize !== manifest.actualSize ||
        envelope.byteHash !== manifest.contentHash
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_EMAIL_BINARY_CHANGED',
          message:
            'Validated attachment bytes do not match the sealed inbound manifest',
        });
      }
      const existingArtifact = response.evidenceArtifacts.find(
        (artifact) =>
          artifact.kind === 'email_attachment' &&
          artifact.ordinal === manifest.ordinal + 1 &&
          artifact.attachmentId === manifest.attachmentId &&
          artifact.byteSize === envelope.byteSize &&
          artifact.byteHash === envelope.byteHash,
      );
      let malwareScannedAt = new Date();
      let retentionUntil = supplierEvidenceRetentionUntil(malwareScannedAt);
      let malwareScan: Exclude<
        SupplierEvidenceMalwareScanOutcome,
        { status: 'unavailable' }
      >;
      if (
        existingArtifact?.malwareScanStatus === 'clean' &&
        existingArtifact.malwareScanner === 'clamav' &&
        existingArtifact.malwareScannerVersion &&
        existingArtifact.malwareScannedAt
      ) {
        malwareScannedAt = existingArtifact.malwareScannedAt;
        retentionUntil = existingArtifact.retentionUntil;
        malwareScan = {
          status: 'clean',
          scanner: 'clamav',
          scannerVersion: existingArtifact.malwareScannerVersion,
        };
      } else if (
        existingArtifact?.malwareScanStatus === 'infected' &&
        existingArtifact.malwareScanner === 'clamav' &&
        existingArtifact.malwareScannerVersion &&
        existingArtifact.malwareThreat &&
        existingArtifact.malwareScannedAt
      ) {
        malwareScannedAt = existingArtifact.malwareScannedAt;
        retentionUntil = existingArtifact.retentionUntil;
        malwareScan = {
          status: 'infected',
          scanner: 'clamav',
          scannerVersion: existingArtifact.malwareScannerVersion,
          threat: existingArtifact.malwareThreat,
        };
      } else {
        const scanned = await this.malwareScanner.scan(binary.buffer);
        this.assertMalwareScanAvailable(scanned);
        malwareScan = scanned;
      }
      const validation: SupplierEvidenceCaptureValidation =
        malwareScan.status === 'clean'
          ? await this.documentExtraction.validateCleanEvidence(
              envelope,
              binary.buffer,
            )
          : { ...envelope, securityStatus: 'quarantined' };
      manifests.push({
        manifest,
        validation,
        malwareScan,
        malwareScannedAt,
        retentionUntil,
      });
    }
    const validationByManifestId = new Map(
      manifests.map((item) => [item.manifest.id, item.validation]),
    );
    return {
      response,
      manifests,
      serverSnapshotHash: this.inboundEmailServerSnapshotHash(
        response,
        validationByManifestId,
      ),
    };
  }

  private async promoteLegacyInboundArtifactScans(
    tx: Prisma.TransactionClient,
    tenantId: string,
    response: InboundEmailResponseSnapshot,
    preflight: PreparedInboundEmailArtifactSet,
  ): Promise<void> {
    for (const item of preflight.manifests) {
      const artifact = response.evidenceArtifacts.find(
        (candidate) =>
          candidate.kind === 'email_attachment' &&
          candidate.ordinal === item.manifest.ordinal + 1,
      );
      if (!artifact || artifact.malwareScanStatus !== 'not_applicable') {
        continue;
      }
      if (
        artifact.attachmentId !== item.manifest.attachmentId ||
        artifact.byteSize !== item.validation.byteSize ||
        artifact.byteHash !== item.validation.byteHash
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_EMAIL_SET_DRIFT',
          message: 'Legacy supplier evidence does not match its sealed bytes',
        });
      }
      const promoted = await tx.procSupplierResponseEvidenceArtifact.updateMany(
        {
          where: {
            id: artifact.id,
            tenantId,
            malwareScanStatus: 'not_applicable',
          },
          data: {
            securityStatus: item.validation.securityStatus,
            ...this.malwarePersistence(item.malwareScan, item.malwareScannedAt),
          },
        },
      );
      if (promoted.count !== 1) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_SCAN_STATE_CHANGED',
          message: 'Supplier evidence scan state changed during retry',
        });
      }
    }
  }

  private async loadInboundEmailResponse(
    client: PrismaService | Prisma.TransactionClient,
    tenantId: string,
    supplierInquiryId: string,
    responseId: string,
  ): Promise<InboundEmailResponseSnapshot> {
    const response = await client.procSupplierResponse.findFirst({
      where: { id: responseId, tenantId, supplierInquiryId },
      select: {
        id: true,
        supplierInquiryId: true,
        sourceKind: true,
        sourceAuthenticity: true,
        sourceThreadId: true,
        sourceMessageId: true,
        bodyTextSnapshot: true,
        subjectSnapshot: true,
        senderSnapshot: true,
        contentHash: true,
        evidenceManifestHash: true,
        sourceMessage: {
          select: {
            emailAttachmentDescriptorHash: true,
            emailAttachmentDescriptorCount: true,
            emailAttachmentDeclaredTotalSize: true,
            emailAttachmentDescriptorSealedAt: true,
            emailAttachmentDescriptorStatus: true,
            emailAttachments: {
              where: { tenantId },
              orderBy: { ordinal: 'asc' },
              select: {
                id: true,
                tenantId: true,
                threadId: true,
                messageId: true,
                provider: true,
                connectorId: true,
                providerMessageId: true,
                rfcMessageId: true,
                providerAttachmentId: true,
                providerPartPath: true,
                ordinal: true,
                fileName: true,
                mimeType: true,
                contentId: true,
                disposition: true,
                declaredSize: true,
                attachmentId: true,
                actualSize: true,
                contentHash: true,
                status: true,
                attachment: {
                  select: {
                    id: true,
                    entityType: true,
                    entityId: true,
                    fileSize: true,
                    mimeType: true,
                    contentHash: true,
                    uploadState: true,
                  },
                },
              },
            },
          },
        },
        evidenceArtifacts: {
          orderBy: [{ ordinal: 'asc' }, { id: 'asc' }],
          select: {
            id: true,
            responseId: true,
            ordinal: true,
            kind: true,
            attachmentId: true,
            providerAttachmentId: true,
            providerPartPath: true,
            fileNameSnapshot: true,
            declaredMimeType: true,
            detectedMimeType: true,
            byteSize: true,
            byteHash: true,
            contentIdSnapshot: true,
            dispositionSnapshot: true,
            provenanceJson: true,
            textSnapshot: true,
            captureStatus: true,
            securityStatus: true,
            malwareScanStatus: true,
            malwareScanner: true,
            malwareScannerVersion: true,
            malwareThreat: true,
            malwareScannedAt: true,
            retentionUntil: true,
            capturedByUserId: true,
          },
        },
      },
    });
    if (!response) throw new NotFoundException('Supplier response not found');
    return response as InboundEmailResponseSnapshot;
  }

  private assertInboundEmailResponseSnapshot(
    response: InboundEmailResponseSnapshot,
  ): void {
    if (
      response.sourceKind !== 'email' ||
      response.sourceAuthenticity !== 'provider_observed' ||
      !response.sourceThreadId ||
      !response.sourceMessageId ||
      !response.sourceMessage
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_EMAIL_SOURCE_REQUIRED',
        message:
          'Supplier response is not backed by an exact provider-observed email message',
      });
    }
    const message = response.sourceMessage;
    if (
      !message.emailAttachmentDescriptorSealedAt ||
      message.emailAttachmentDescriptorStatus !== 'accepted' ||
      message.emailAttachmentDescriptorCount === null ||
      !message.emailAttachmentDescriptorHash?.trim()
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_EMAIL_SET_NOT_ACCEPTED',
        message:
          'Inbound email attachment descriptor set is not sealed and accepted',
      });
    }
    const descriptorCount = message.emailAttachmentDescriptorCount;
    if (
      !Number.isInteger(descriptorCount) ||
      descriptorCount < 0 ||
      descriptorCount > SUPPLIER_EVIDENCE_MAX_ARTIFACTS ||
      message.emailAttachments.length !== descriptorCount
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_EMAIL_SET_INCOMPLETE',
        message:
          'Inbound email attachment manifest count is incomplete or invalid',
      });
    }
    const declaredTotal = message.emailAttachmentDeclaredTotalSize;
    if (declaredTotal === null || declaredTotal < 0n) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_EMAIL_SET_SIZE_INVALID',
        message: 'Inbound email attachment declared size is unavailable',
      });
    }
    let manifestDeclaredTotal = 0;
    let manifestActualTotal = 0;
    for (const [index, manifest] of message.emailAttachments.entries()) {
      if (
        manifest.ordinal !== index ||
        manifest.threadId !== response.sourceThreadId ||
        manifest.messageId !== response.sourceMessageId
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_EMAIL_SET_NONCONTIGUOUS',
          message:
            'Inbound email attachment manifests must be contiguous and belong to the exact source message',
        });
      }
      if (
        manifest.status !== 'stored' ||
        !manifest.attachmentId ||
        manifest.actualSize === null ||
        !manifest.contentHash?.trim() ||
        !manifest.attachment ||
        manifest.attachment.id !== manifest.attachmentId ||
        manifest.attachment.entityType !== 'sales_intake_message' ||
        manifest.attachment.entityId !== response.sourceMessageId ||
        manifest.attachment.uploadState !== 'ready' ||
        manifest.attachment.fileSize !== manifest.actualSize ||
        manifest.attachment.contentHash !== manifest.contentHash
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_EMAIL_SET_NOT_STORED',
          message:
            'Every inbound email attachment must have exact ready bytes and a stored manifest',
        });
      }
      if (
        manifest.declaredSize < 0 ||
        manifest.declaredSize > SUPPLIER_EVIDENCE_MAX_FILE_BYTES ||
        manifest.actualSize < 0 ||
        manifest.actualSize > SUPPLIER_EVIDENCE_MAX_FILE_BYTES
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_FILE_SIZE_LIMIT',
          message: `Inbound supplier evidence file exceeds ${SUPPLIER_EVIDENCE_MAX_FILE_BYTES} bytes`,
        });
      }
      manifestDeclaredTotal += manifest.declaredSize;
      manifestActualTotal += manifest.actualSize;
    }
    if (
      declaredTotal !== BigInt(manifestDeclaredTotal) ||
      manifestDeclaredTotal > SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES ||
      manifestActualTotal > SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_BUNDLE_SIZE_LIMIT',
        message: `Inbound supplier evidence bundle cannot exceed ${SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES} bytes`,
      });
    }
    const bodyArtifacts = response.evidenceArtifacts.filter(
      (artifact) => artifact.kind === 'email_body',
    );
    const body = bodyArtifacts[0];
    if (
      bodyArtifacts.length !== 1 ||
      !body ||
      body.ordinal !== 0 ||
      body.captureStatus !== 'ready' ||
      body.securityStatus !== 'not_applicable' ||
      body.attachmentId !== null ||
      body.textSnapshot !== response.bodyTextSnapshot ||
      body.byteSize !== Buffer.byteLength(response.bodyTextSnapshot, 'utf8') ||
      body.byteHash !== response.contentHash
    ) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_EMAIL_BODY_INVALID',
        message:
          'Supplier response email body evidence is missing or inconsistent',
      });
    }
  }

  private inboundEmailServerSnapshotHash(
    response: InboundEmailResponseSnapshot,
    validationByManifestId: Map<string, SupplierEvidenceCaptureValidation>,
  ): string {
    const message = response.sourceMessage!;
    const manifests = message.emailAttachments.map((manifest) => {
      const validation = validationByManifestId.get(manifest.id);
      if (!validation) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_EMAIL_SOURCE_CHANGED',
          message: 'Inbound email manifest changed after binary preflight',
        });
      }
      return {
        id: manifest.id,
        tenantId: manifest.tenantId,
        threadId: manifest.threadId,
        messageId: manifest.messageId,
        provider: manifest.provider,
        connectorId: manifest.connectorId,
        providerMessageId: manifest.providerMessageId,
        rfcMessageId: manifest.rfcMessageId,
        providerAttachmentId: manifest.providerAttachmentId,
        providerPartPath: manifest.providerPartPath,
        ordinal: manifest.ordinal,
        fileName: manifest.fileName,
        mimeType: manifest.mimeType,
        contentId: manifest.contentId,
        disposition: manifest.disposition,
        declaredSize: manifest.declaredSize,
        attachmentId: manifest.attachmentId,
        actualSize: manifest.actualSize,
        contentHash: manifest.contentHash,
        status: manifest.status,
        attachment: manifest.attachment,
        validation,
      };
    });
    return this.hashJson({
      responseId: response.id,
      supplierInquiryId: response.supplierInquiryId,
      sourceKind: response.sourceKind,
      sourceAuthenticity: response.sourceAuthenticity,
      sourceThreadId: response.sourceThreadId,
      sourceMessageId: response.sourceMessageId,
      bodyTextSnapshot: response.bodyTextSnapshot,
      contentHash: response.contentHash,
      descriptorHash: message.emailAttachmentDescriptorHash,
      descriptorCount: message.emailAttachmentDescriptorCount,
      declaredTotalSize:
        message.emailAttachmentDeclaredTotalSize?.toString() ?? null,
      descriptorSealedAt:
        message.emailAttachmentDescriptorSealedAt?.toISOString() ?? null,
      descriptorStatus: message.emailAttachmentDescriptorStatus,
      manifests,
    });
  }

  private assertExactInboundEmailArtifactSet(
    response: InboundEmailResponseSnapshot,
    validationByManifestId: Map<string, SupplierEvidenceCaptureValidation>,
    allowEmpty = false,
  ): 'empty' | 'complete' {
    const existing = response.evidenceArtifacts.filter(
      (artifact) => artifact.kind === 'email_attachment',
    );
    const manifests = response.sourceMessage!.emailAttachments;
    if (existing.length === 0) {
      if (allowEmpty || manifests.length === 0) return 'empty';
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_EMAIL_SET_PARTIAL',
        message: 'Inbound email evidence artifact set is missing',
      });
    }
    if (existing.length !== manifests.length) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_EMAIL_SET_PARTIAL',
        message:
          'A partial or extra inbound email evidence artifact set cannot be completed',
      });
    }
    for (const [index, manifest] of manifests.entries()) {
      const artifact = existing[index];
      const validation = validationByManifestId.get(manifest.id);
      const expectedProvenance = this.inboundEmailArtifactProvenance(
        response,
        manifest,
      );
      if (
        !artifact ||
        !validation ||
        artifact.ordinal !== manifest.ordinal + 1 ||
        artifact.responseId !== response.id ||
        artifact.attachmentId !== manifest.attachmentId ||
        artifact.providerAttachmentId !== manifest.providerAttachmentId ||
        artifact.providerPartPath !== manifest.providerPartPath ||
        artifact.fileNameSnapshot !== manifest.fileName ||
        artifact.declaredMimeType !== manifest.mimeType ||
        artifact.detectedMimeType !== validation.detectedMimeType ||
        artifact.byteSize !== validation.byteSize ||
        artifact.byteHash !== validation.byteHash ||
        artifact.contentIdSnapshot !== manifest.contentId ||
        artifact.dispositionSnapshot !== manifest.disposition ||
        artifact.captureStatus !== 'ready' ||
        (artifact.malwareScanStatus === 'clean' &&
          artifact.securityStatus !== 'structurally_validated') ||
        (artifact.malwareScanStatus === 'infected' &&
          artifact.securityStatus !== 'quarantined') ||
        !['clean', 'infected'].includes(artifact.malwareScanStatus) ||
        !artifact.malwareScanner ||
        !artifact.malwareScannedAt ||
        artifact.capturedByUserId !== null ||
        this.stableJson(artifact.provenanceJson) !==
          this.stableJson(expectedProvenance)
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_EMAIL_SET_DRIFT',
          message:
            'Existing inbound email evidence artifacts do not match the sealed server manifest',
        });
      }
    }
    return 'complete';
  }

  private inboundEmailArtifactProvenance(
    response: InboundEmailResponseSnapshot,
    manifest: InboundEmailManifestSnapshot,
  ): Record<string, unknown> {
    return {
      source: 'sales_intake_email_attachment',
      manifestId: manifest.id,
      sourceThreadId: response.sourceThreadId,
      sourceMessageId: response.sourceMessageId,
      descriptorHash: response.sourceMessage!.emailAttachmentDescriptorHash,
      provider: manifest.provider,
      connectorId: manifest.connectorId,
      providerMessageId: manifest.providerMessageId,
      rfcMessageId: manifest.rfcMessageId,
    };
  }

  private emailArtifactSetResult(
    response: InboundEmailResponseSnapshot,
    replayed: boolean,
  ): SupplierEmailEvidenceArtifactSetResult {
    const artifacts: SupplierEmailEvidenceArtifactSnapshot[] =
      response.evidenceArtifacts
        .filter(
          (artifact) =>
            artifact.kind === 'email_body' ||
            artifact.kind === 'email_attachment',
        )
        .map((artifact) => ({
          artifactId: artifact.id,
          responseId: artifact.responseId,
          ordinal: artifact.ordinal,
          kind: artifact.kind as 'email_body' | 'email_attachment',
          attachmentId: artifact.attachmentId,
          providerAttachmentId: artifact.providerAttachmentId,
          providerPartPath: artifact.providerPartPath,
          fileName: artifact.fileNameSnapshot,
          declaredMimeType: artifact.declaredMimeType,
          detectedMimeType: artifact.detectedMimeType,
          byteSize: artifact.byteSize,
          byteHash: artifact.byteHash,
          contentId: artifact.contentIdSnapshot,
          disposition: artifact.dispositionSnapshot,
        }));
    return {
      responseId: response.id,
      evidenceManifestHash: response.evidenceManifestHash,
      replayed,
      artifacts,
    };
  }

  async linkAttachment(
    input: LinkSupplierEvidenceInput,
  ): Promise<SupplierEvidenceArtifactResult> {
    this.requireDurableDatabase();
    if (input.kind !== 'uploaded_file') {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_SERVER_DERIVED_EMAIL_REQUIRED',
        message:
          'Inbound email evidence must be linked from the stored server manifest',
      });
    }
    if (
      !Number.isInteger(input.ordinal) ||
      input.ordinal < 1 ||
      input.ordinal > SUPPLIER_EVIDENCE_MAX_ARTIFACTS
    ) {
      throw new BadRequestException('Uploaded evidence ordinal is invalid');
    }
    const operationKeyHash = this.hashKey(input.operationKey);
    const binary = await this.attachments.readVerifiedEvidenceBinary({
      attachmentId: input.attachmentId,
      responseId: input.responseId,
      kind: 'uploaded_file',
    });
    const envelope = this.documentExtraction.validateEvidenceEnvelope(
      binary.fileName,
      binary.mimeType,
      binary.buffer,
    );
    const malwareScannedAt = new Date();
    const malwareScan = await this.malwareScanner.scan(binary.buffer);
    let validation: SupplierEvidenceCaptureValidation | null = null;
    let malware: ReturnType<
      SupplierResponseEvidenceService['malwarePersistence']
    > | null = null;
    if (malwareScan.status !== 'unavailable') {
      validation =
        malwareScan.status === 'clean'
          ? await this.documentExtraction.validateCleanEvidence(
              envelope,
              binary.buffer,
            )
          : { ...envelope, securityStatus: 'quarantined' };
      malware = this.malwarePersistence(malwareScan, malwareScannedAt);
    }
    const retentionUntil = supplierEvidenceRetentionUntil(malwareScannedAt);
    const requestHash = this.hashJson({
      supplierInquiryId: input.supplierInquiryId,
      responseId: input.responseId,
      attachmentId: input.attachmentId,
      ordinal: input.ordinal,
      kind: input.kind,
      actorUserId: input.actorUserId,
      provenance: input.provenance,
      byteHash: envelope.byteHash,
    });
    const tenantId = this.tenantContext.getTenantId();

    return this.retrySerializable(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(tx, `evidence-link:${tenantId}:${input.responseId}`);
          await this.lock(
            tx,
            `evidence-operation:${tenantId}:${input.responseId}:${operationKeyHash}`,
          );
          const existing =
            await tx.procSupplierResponseEvidenceOperation.findUnique({
              where: {
                tenantId_subjectType_subjectId_kind_operationKeyHash: {
                  tenantId,
                  subjectType: 'response',
                  subjectId: input.responseId,
                  kind: 'capture',
                  operationKeyHash,
                },
              },
            });
          if (existing) {
            this.assertSameRequest(existing.requestHash, requestHash);
            if (existing.status === 'completed' && existing.responseJson) {
              return this.parseArtifactResult(existing.responseJson, true);
            }
            throw new ConflictException({
              code: 'SUPPLIER_EVIDENCE_OPERATION_IN_PROGRESS',
              message: 'The keyed evidence capture is already in progress',
            });
          }

          const response = await tx.procSupplierResponse.findFirst({
            where: {
              id: input.responseId,
              tenantId,
              supplierInquiryId: input.supplierInquiryId,
            },
            select: { id: true },
          });
          if (!response)
            throw new NotFoundException('Supplier response not found');

          const matchingArtifact =
            await tx.procSupplierResponseEvidenceArtifact.findFirst({
              where: {
                tenantId,
                responseId: input.responseId,
                kind: 'uploaded_file',
                captureStatus: 'ready',
                ordinal: input.ordinal,
              },
            });
          if (matchingArtifact) {
            if (
              matchingArtifact.byteHash !== envelope.byteHash ||
              matchingArtifact.fileNameSnapshot !== binary.fileName ||
              matchingArtifact.declaredMimeType !== binary.mimeType ||
              matchingArtifact.byteSize !== envelope.byteSize
            ) {
              throw new ConflictException({
                code: 'SUPPLIER_EVIDENCE_ORDINAL_CHANGED',
                message:
                  'Uploaded evidence ordinal is already bound to different bytes',
              });
            }
            let resultValidation: SupplierEvidenceCaptureValidation;
            if (matchingArtifact.malwareScanStatus === 'not_applicable') {
              this.assertMalwareScanAvailable(malwareScan);
              if (!validation || !malware) {
                throw new ServiceUnavailableException(
                  'Supplier evidence malware scan did not complete',
                );
              }
              const promoted =
                await tx.procSupplierResponseEvidenceArtifact.updateMany({
                  where: {
                    id: matchingArtifact.id,
                    tenantId,
                    malwareScanStatus: 'not_applicable',
                  },
                  data: {
                    securityStatus: validation.securityStatus,
                    ...malware,
                  },
                });
              if (promoted.count !== 1) {
                throw new ConflictException({
                  code: 'SUPPLIER_EVIDENCE_SCAN_STATE_CHANGED',
                  message: 'Supplier evidence scan state changed during retry',
                });
              }
              resultValidation = validation;
            } else if (matchingArtifact.malwareScanStatus === 'clean') {
              resultValidation =
                await this.documentExtraction.validateCleanEvidence(
                  envelope,
                  binary.buffer,
                );
            } else if (matchingArtifact.malwareScanStatus === 'infected') {
              resultValidation = {
                ...envelope,
                securityStatus: 'quarantined',
              };
            } else {
              throw new ConflictException({
                code: 'SUPPLIER_EVIDENCE_SCAN_STATE_INVALID',
                message: 'Supplier evidence has no terminal malware verdict',
              });
            }
            const result: SupplierEvidenceArtifactResult = {
              artifactId: matchingArtifact.id,
              responseId: matchingArtifact.responseId,
              ordinal: matchingArtifact.ordinal,
              replayed: true,
              validation: resultValidation,
            };
            const leaseToken = randomUUID();
            const operation =
              await tx.procSupplierResponseEvidenceOperation.create({
                data: {
                  tenantId,
                  supplierInquiryId: input.supplierInquiryId,
                  responseId: input.responseId,
                  subjectType: 'response',
                  subjectId: input.responseId,
                  kind: 'capture',
                  actorUserId: input.actorUserId,
                  operationKeyHash,
                  requestHash,
                  status: 'running',
                  leaseToken,
                  leaseUntil: new Date(Date.now() + OPERATION_LEASE_MS),
                },
              });
            await tx.procSupplierResponseEvidenceOperation.update({
              where: { id: operation.id },
              data: {
                status: 'completed',
                responseJson: result as unknown as Prisma.InputJsonValue,
                leaseToken: null,
                leaseUntil: null,
                completedAt: new Date(),
              },
            });
            return result;
          }

          const fileAggregate =
            await tx.procSupplierResponseEvidenceArtifact.aggregate({
              where: {
                tenantId,
                responseId: input.responseId,
                captureStatus: 'ready',
                kind: { in: ['email_attachment', 'uploaded_file'] },
              },
              _count: { id: true },
              _sum: { byteSize: true },
            });
          if (fileAggregate._count.id >= SUPPLIER_EVIDENCE_MAX_ARTIFACTS) {
            throw new ConflictException({
              code: 'SUPPLIER_EVIDENCE_ARTIFACT_LIMIT',
              message: `A supplier response can contain at most ${SUPPLIER_EVIDENCE_MAX_ARTIFACTS} file evidence artifacts`,
            });
          }
          if (
            (fileAggregate._sum.byteSize ?? 0) + envelope.byteSize >
            SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES
          ) {
            throw new ConflictException({
              code: 'SUPPLIER_EVIDENCE_BUNDLE_SIZE_LIMIT',
              message: `Supplier response evidence cannot exceed ${SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES} bytes`,
            });
          }
          this.assertMalwareScanAvailable(malwareScan);
          if (!validation || !malware) {
            throw new ServiceUnavailableException(
              'Supplier evidence malware scan did not complete',
            );
          }
          const leaseToken = randomUUID();
          const operation =
            await tx.procSupplierResponseEvidenceOperation.create({
              data: {
                tenantId,
                supplierInquiryId: input.supplierInquiryId,
                responseId: input.responseId,
                subjectType: 'response',
                subjectId: input.responseId,
                kind: 'capture',
                actorUserId: input.actorUserId,
                operationKeyHash,
                requestHash,
                status: 'running',
                leaseToken,
                leaseUntil: new Date(Date.now() + OPERATION_LEASE_MS),
              },
            });
          const artifact = await tx.procSupplierResponseEvidenceArtifact.create(
            {
              data: {
                tenantId,
                responseId: input.responseId,
                ordinal: input.ordinal,
                kind: input.kind,
                attachmentId: input.attachmentId,
                providerAttachmentId: null,
                providerPartPath: null,
                fileNameSnapshot: binary.fileName,
                declaredMimeType: binary.mimeType,
                detectedMimeType: validation.detectedMimeType,
                byteSize: validation.byteSize,
                byteHash: validation.byteHash,
                contentIdSnapshot: null,
                dispositionSnapshot: null,
                provenanceJson: input.provenance as Prisma.InputJsonValue,
                captureStatus: 'ready',
                securityStatus: validation.securityStatus,
                ...malware,
                retentionUntil,
                capturedByUserId: binary.uploadedByUserId,
              },
            },
          );
          const result: SupplierEvidenceArtifactResult = {
            artifactId: artifact.id,
            responseId: artifact.responseId,
            ordinal: artifact.ordinal,
            replayed: false,
            validation,
          };
          await tx.procSupplierResponseEvidenceOperation.update({
            where: { id: operation.id },
            data: {
              status: 'completed',
              responseJson: result as unknown as Prisma.InputJsonValue,
              leaseToken: null,
              leaseUntil: null,
              completedAt: new Date(),
            },
          });
          return result;
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  async extractArtifact(
    input: ExtractSupplierEvidenceInput,
  ): Promise<SupplierEvidenceExtractionOutcome> {
    this.requireDurableDatabase();
    const tenantId = this.tenantContext.getTenantId();
    const operationKeyHash = this.hashKey(input.operationKey);
    const requestHash = this.hashJson({
      supplierInquiryId: input.supplierInquiryId,
      responseId: input.responseId,
      artifactId: input.artifactId,
      actorUserId: input.actorUserId,
    });
    const reserved = await this.reserveOperation(
      input,
      operationKeyHash,
      requestHash,
    );
    if (reserved.replay) return reserved.replay;

    const artifact =
      await this.prisma.procSupplierResponseEvidenceArtifact.findFirst({
        where: {
          id: input.artifactId,
          tenantId,
          responseId: input.responseId,
          captureStatus: 'ready',
          securityStatus: 'structurally_validated',
          malwareScanStatus: 'clean',
          rawBytesPurgedAt: null,
        },
      });
    if (
      !artifact?.attachmentId ||
      !artifact.byteHash ||
      artifact.byteSize === null ||
      !['email_attachment', 'uploaded_file'].includes(artifact.kind)
    ) {
      return this.failOperation(
        reserved.operationId,
        reserved.leaseToken,
        'EVIDENCE_ARTIFACT_NOT_EXTRACTABLE',
        'Evidence artifact is not a ready structurally validated file',
      );
    }
    let binary: Awaited<
      ReturnType<AttachmentsService['readVerifiedEvidenceBinary']>
    >;
    try {
      binary = await this.attachments.readVerifiedEvidenceBinary({
        attachmentId: artifact.attachmentId,
        responseId: input.responseId,
        kind: artifact.kind as 'email_attachment' | 'uploaded_file',
        expectedSize: artifact.byteSize,
        expectedHash: artifact.byteHash,
      });
    } catch (error) {
      return this.failOperation(
        reserved.operationId,
        reserved.leaseToken,
        'EVIDENCE_BINARY_VERIFICATION_FAILED',
        error instanceof Error
          ? error.message
          : 'Evidence binary verification failed',
      );
    }
    let validation: SupplierEvidenceValidation;
    try {
      validation = await this.documentExtraction.validateEvidence(
        artifact.fileNameSnapshot ?? binary.fileName,
        artifact.declaredMimeType ?? binary.mimeType,
        binary.buffer,
      );
    } catch (error) {
      return this.failOperation(
        reserved.operationId,
        reserved.leaseToken,
        'EVIDENCE_REVALIDATION_FAILED',
        error instanceof Error ? error.message : 'Evidence revalidation failed',
      );
    }

    let native: Awaited<
      ReturnType<SupplierDocumentExtractionService['extractNative']>
    >;
    try {
      native = await this.documentExtraction.extractNative(
        validation,
        binary.buffer,
      );
    } catch (error) {
      return this.failOperation(
        reserved.operationId,
        reserved.leaseToken,
        'EVIDENCE_NATIVE_EXTRACTION_FAILED',
        error instanceof Error ? error.message : 'Native extraction failed',
      );
    }
    if (native.status === 'needs_manual') {
      const extraction = await this.reserveExtraction(
        input,
        reserved.operationId,
        reserved.leaseToken,
        artifact.byteHash,
        native.method,
        native.version,
        null,
        null,
      );
      if (extraction.state !== 'owned')
        return this.resolveReservedExtraction(
          extraction,
          reserved.operationId,
          reserved.leaseToken,
          input.artifactId,
        );
      const leaseToken = this.ownedLease(extraction);
      return this.finishManual(
        extraction.extractionId,
        leaseToken,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
        native.method,
        native.version,
        native.failureCode,
        native.failureDetail,
      );
    }

    if (native.status === 'succeeded') {
      const extraction = await this.reserveExtraction(
        input,
        reserved.operationId,
        reserved.leaseToken,
        artifact.byteHash,
        native.method,
        native.version,
        null,
        null,
      );
      if (extraction.state !== 'owned')
        return this.resolveReservedExtraction(
          extraction,
          reserved.operationId,
          reserved.leaseToken,
          input.artifactId,
        );
      const checkpointSaved = await this.saveCheckpoint({
        extractionId: extraction.extractionId,
        leaseToken: this.ownedLease(extraction),
        operationId: reserved.operationId,
        operationLeaseToken: reserved.leaseToken,
        artifactId: input.artifactId,
        method: native.method,
        version: native.version,
        text: native.text,
        pageMetadata: native.pageMetadata,
        segmentMetadata: native.segmentMetadata,
      });
      if (!checkpointSaved) {
        return this.resolveLostLease(
          extraction.extractionId,
          reserved.operationId,
          reserved.leaseToken,
          input.artifactId,
        );
      }
      return this.finalizeCheckpoint(
        extraction.extractionId,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
        false,
      );
    }

    let configuration: Awaited<
      ReturnType<SupplierResponseOcrProvider['getConfiguration']>
    >;
    try {
      configuration = await this.ocrProvider.getConfiguration();
    } catch (error) {
      return this.failOperation(
        reserved.operationId,
        reserved.leaseToken,
        'OCR_CONFIGURATION_FAILED',
        error instanceof Error ? error.message : 'OCR configuration failed',
      );
    }
    const extraction = await this.reserveExtraction(
      input,
      reserved.operationId,
      reserved.leaseToken,
      artifact.byteHash,
      native.method,
      native.version,
      'openai',
      configuration.status === 'available' ? configuration.model : null,
    );
    if (extraction.state !== 'owned')
      return this.resolveReservedExtraction(
        extraction,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
      );
    const extractionLeaseToken = this.ownedLease(extraction);
    if (configuration.status === 'needs_manual') {
      return this.finishManual(
        extraction.extractionId,
        extractionLeaseToken,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
        native.method,
        native.version,
        configuration.failureCode,
        configuration.failureDetail,
      );
    }

    let ocr: Awaited<ReturnType<SupplierResponseOcrProvider['transcribe']>>;
    let leaseLost = false;
    let heartbeatPromise: Promise<void> | null = null;
    const heartbeat = (): Promise<void> => {
      if (leaseLost) return Promise.resolve();
      if (heartbeatPromise) return heartbeatPromise;
      heartbeatPromise = (async () => {
        try {
          const owned = await this.renewExtractionOwnership(
            extraction.extractionId,
            extractionLeaseToken,
            reserved.operationId,
            reserved.leaseToken,
          );
          if (!owned) leaseLost = true;
        } catch {
          leaseLost = true;
        }
      })().finally(() => {
        heartbeatPromise = null;
      });
      return heartbeatPromise;
    };
    const heartbeatTimer = setInterval(
      () => void heartbeat(),
      EXTRACTION_HEARTBEAT_MS,
    );
    heartbeatTimer.unref?.();
    try {
      ocr = await this.ocrProvider.transcribe({
        buffer: binary.buffer,
        fileName: artifact.fileNameSnapshot ?? binary.fileName,
        mimeType: validation.detectedMimeType as
          | 'application/pdf'
          | 'image/png'
          | 'image/jpeg'
          | 'image/webp',
        inputHash: artifact.byteHash,
      });
    } catch {
      clearInterval(heartbeatTimer);
      await heartbeat();
      if (leaseLost) {
        return this.resolveLostLease(
          extraction.extractionId,
          reserved.operationId,
          reserved.leaseToken,
          input.artifactId,
        );
      }
      return this.finishFailed(
        extraction.extractionId,
        extractionLeaseToken,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
        native.method,
        native.version,
        'OCR_PROVIDER_UNCLASSIFIED',
        'OCR provider failed with an unclassified error',
        false,
      );
    }
    clearInterval(heartbeatTimer);
    await heartbeat();
    if (leaseLost) {
      return this.resolveLostLease(
        extraction.extractionId,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
      );
    }
    if (ocr.status === 'needs_manual') {
      return this.finishManual(
        extraction.extractionId,
        extractionLeaseToken,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
        native.method,
        native.version,
        ocr.failureCode,
        ocr.failureDetail,
      );
    }
    if (ocr.status === 'failed') {
      return this.finishFailed(
        extraction.extractionId,
        extractionLeaseToken,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
        native.method,
        native.version,
        ocr.failureCode,
        ocr.failureDetail,
        ocr.retryable,
      );
    }
    const checkpointSaved = await this.saveCheckpoint({
      extractionId: extraction.extractionId,
      leaseToken: extractionLeaseToken,
      operationId: reserved.operationId,
      operationLeaseToken: reserved.leaseToken,
      artifactId: input.artifactId,
      method: native.method,
      version: native.version,
      text: ocr.text,
      provider: ocr.provider,
      model: ocr.model,
      providerResponseId: ocr.responseId,
      pageMetadata: native.pageMetadata,
      rawOutputSanitized: ocr.text,
    });
    if (!checkpointSaved) {
      return this.resolveLostLease(
        extraction.extractionId,
        reserved.operationId,
        reserved.leaseToken,
        input.artifactId,
      );
    }
    return this.finalizeCheckpoint(
      extraction.extractionId,
      reserved.operationId,
      reserved.leaseToken,
      input.artifactId,
      false,
    );
  }

  private assertMalwareScanAvailable(
    outcome: SupplierEvidenceMalwareScanOutcome,
  ): asserts outcome is Exclude<
    SupplierEvidenceMalwareScanOutcome,
    { status: 'unavailable' }
  > {
    if (outcome.status !== 'unavailable') return;
    throw new ServiceUnavailableException({
      code: outcome.failureCode,
      message: outcome.failureDetail,
      retryable: true,
      recoveryAction: 'retry',
    });
  }

  private malwarePersistence(
    outcome: Exclude<
      SupplierEvidenceMalwareScanOutcome,
      { status: 'unavailable' }
    >,
    scannedAt: Date,
  ): {
    malwareScanStatus: 'clean' | 'infected';
    malwareScanner: string;
    malwareScannerVersion: string | null;
    malwareThreat: string | null;
    malwareScannedAt: Date;
  } {
    if (outcome.status === 'clean') {
      return {
        malwareScanStatus: 'clean',
        malwareScanner: outcome.scanner,
        malwareScannerVersion: outcome.scannerVersion,
        malwareThreat: null,
        malwareScannedAt: scannedAt,
      };
    }
    return {
      malwareScanStatus: 'infected',
      malwareScanner: outcome.scanner,
      malwareScannerVersion: outcome.scannerVersion,
      malwareThreat: outcome.threat,
      malwareScannedAt: scannedAt,
    };
  }

  private async reserveOperation(
    input: ExtractSupplierEvidenceInput,
    operationKeyHash: string,
    requestHash: string,
  ): Promise<ReservedOperation> {
    const tenantId = this.tenantContext.getTenantId();
    return this.retrySerializable(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(
            tx,
            `evidence-extract:${tenantId}:${input.artifactId}`,
          );
          const artifact =
            await tx.procSupplierResponseEvidenceArtifact.findFirst({
              where: {
                id: input.artifactId,
                tenantId,
                responseId: input.responseId,
                response: { supplierInquiryId: input.supplierInquiryId },
              },
              select: { id: true },
            });
          if (!artifact)
            throw new NotFoundException('Supplier evidence artifact not found');
          const existing =
            await tx.procSupplierResponseEvidenceOperation.findUnique({
              where: {
                tenantId_subjectType_subjectId_kind_operationKeyHash: {
                  tenantId,
                  subjectType: 'artifact',
                  subjectId: input.artifactId,
                  kind: 'extract',
                  operationKeyHash,
                },
              },
            });
          if (existing) {
            this.assertSameRequest(existing.requestHash, requestHash);
            if (existing.status === 'completed' && existing.responseJson) {
              return {
                operationId: existing.id,
                leaseToken: '',
                replay: this.parseExtractionOutcome(
                  existing.responseJson,
                  true,
                ),
              };
            }
            if (existing.status === 'failed') {
              return {
                operationId: existing.id,
                leaseToken: '',
                replay: {
                  status: 'failed',
                  artifactId: input.artifactId,
                  failureCode:
                    existing.failureCode ?? 'EXTRACTION_OPERATION_FAILED',
                  failureDetail: existing.failureDetail ?? undefined,
                  retryable: true,
                  recoveryAction: 'retry',
                  replayed: true,
                },
              };
            }

            const converged = await this.findConvergedExtraction(
              tx,
              tenantId,
              input.artifactId,
            );
            if (
              converged &&
              ['succeeded', 'needs_manual'].includes(converged.status)
            ) {
              const outcome = this.outcomeFromExtraction(
                converged,
                input.artifactId,
                true,
              );
              const completed = await this.completeOperation(
                tx,
                existing.id,
                existing.leaseToken ?? '',
                outcome,
              );
              if (completed) {
                return {
                  operationId: existing.id,
                  leaseToken: '',
                  replay: outcome,
                };
              }
            }
            if (converged?.status === 'provider_succeeded') {
              return {
                operationId: existing.id,
                leaseToken: existing.leaseToken ?? '',
              };
            }
            if (existing.leaseUntil && existing.leaseUntil > new Date()) {
              return {
                operationId: existing.id,
                leaseToken: existing.leaseToken ?? '',
                replay: this.inProgress(input.artifactId, true),
              };
            }
            const leaseToken = randomUUID();
            await tx.procSupplierResponseEvidenceOperation.update({
              where: { id: existing.id },
              data: {
                leaseToken,
                leaseUntil: new Date(Date.now() + OPERATION_LEASE_MS),
                retryCount: { increment: 1 },
              },
            });
            return { operationId: existing.id, leaseToken };
          }

          const converged = await this.findConvergedExtraction(
            tx,
            tenantId,
            input.artifactId,
          );
          const leaseToken = randomUUID();
          const operation =
            await tx.procSupplierResponseEvidenceOperation.create({
              data: {
                tenantId,
                supplierInquiryId: input.supplierInquiryId,
                responseId: input.responseId,
                artifactId: input.artifactId,
                subjectType: 'artifact',
                subjectId: input.artifactId,
                kind: 'extract',
                actorUserId: input.actorUserId,
                operationKeyHash,
                requestHash,
                status: 'running',
                leaseToken,
                leaseUntil: new Date(Date.now() + OPERATION_LEASE_MS),
              },
            });
          if (
            converged &&
            ['succeeded', 'needs_manual'].includes(converged.status)
          ) {
            const outcome = this.outcomeFromExtraction(
              converged,
              input.artifactId,
              true,
            );
            const completed = await this.completeOperation(
              tx,
              operation.id,
              leaseToken,
              outcome,
            );
            if (!completed) throw new EvidenceLeaseLostError();
            return {
              operationId: operation.id,
              leaseToken: '',
              replay: outcome,
            };
          }
          if (converged?.status === 'provider_succeeded') {
            return { operationId: operation.id, leaseToken };
          }
          if (
            converged?.status === 'running' &&
            converged.leaseUntil &&
            converged.leaseUntil > new Date()
          ) {
            return {
              operationId: operation.id,
              leaseToken,
              replay: this.inProgress(input.artifactId, false),
            };
          }
          return { operationId: operation.id, leaseToken };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  private async reserveExtraction(
    input: ExtractSupplierEvidenceInput,
    operationId: string,
    operationLeaseToken: string,
    inputHash: string,
    extractorKind: string,
    extractorVersion: string,
    provider: string | null,
    model: string | null,
  ): Promise<ReservedExtraction> {
    const tenantId = this.tenantContext.getTenantId();
    return this.retrySerializable(() =>
      this.prisma.$transaction(
        async (tx) => {
          await this.lock(
            tx,
            `evidence-extraction:${tenantId}:${input.artifactId}:${extractorKind}`,
          );
          const operationOwned =
            await tx.procSupplierResponseEvidenceOperation.updateMany({
              where: {
                id: operationId,
                status: 'running',
                leaseToken: operationLeaseToken,
                leaseUntil: { gt: new Date() },
              },
              data: {
                leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS),
              },
            });
          if (operationOwned.count !== 1) {
            return { state: 'operation_lost' };
          }
          const existing = await tx.procSupplierEvidenceExtraction.findFirst({
            where: {
              tenantId,
              artifactId: input.artifactId,
              inputHash,
              extractorKind,
            },
            orderBy: { attemptNo: 'desc' },
          });
          if (existing?.status === 'provider_succeeded') {
            return { state: 'checkpoint', extractionId: existing.id };
          }
          if (
            existing &&
            ['succeeded', 'needs_manual'].includes(existing.status)
          ) {
            return {
              state: 'terminal',
              extractionId: existing.id,
              outcome: this.outcomeFromExtraction(
                existing,
                input.artifactId,
                true,
              ),
            };
          }
          if (
            existing?.status === 'running' &&
            existing.leaseUntil &&
            existing.leaseUntil > new Date()
          ) {
            return { state: 'in_progress', extractionId: existing.id };
          }
          if (existing?.status === 'running') {
            const leaseToken = randomUUID();
            await tx.procSupplierEvidenceExtraction.update({
              where: { id: existing.id },
              data: {
                leaseToken,
                leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS),
              },
            });
            return { state: 'owned', extractionId: existing.id, leaseToken };
          }
          const maxAttempt = await tx.procSupplierEvidenceExtraction.aggregate({
            where: { artifactId: input.artifactId },
            _max: { attemptNo: true },
          });
          const leaseToken = randomUUID();
          const created = await tx.procSupplierEvidenceExtraction.create({
            data: {
              tenantId,
              artifactId: input.artifactId,
              attemptNo: (maxAttempt._max.attemptNo ?? 0) + 1,
              extractorKind,
              provider,
              model,
              extractorVersion,
              inputHash,
              status: 'running',
              leaseToken,
              leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS),
            },
          });
          return { state: 'owned', extractionId: created.id, leaseToken };
        },
        { isolationLevel: Prisma.TransactionIsolationLevel.Serializable },
      ),
    );
  }

  private async resolveReservedExtraction(
    reserved: ReservedExtraction,
    operationId: string,
    operationLeaseToken: string,
    artifactId: string,
  ): Promise<SupplierEvidenceExtractionOutcome> {
    if (reserved.state === 'operation_lost') {
      return this.resolveLostOperationLease(operationId, artifactId);
    }
    if (reserved.state === 'checkpoint') {
      const row =
        await this.prisma.procSupplierEvidenceExtraction.findUniqueOrThrow({
          where: { id: reserved.extractionId },
        });
      return this.finalizeCheckpoint(
        row.id,
        operationId,
        operationLeaseToken,
        row.artifactId,
        true,
      );
    }
    if (reserved.state === 'terminal' && reserved.outcome) {
      const completed = await this.completeOperationOutsideTransaction(
        operationId,
        operationLeaseToken,
        reserved.outcome,
      );
      return completed
        ? reserved.outcome
        : this.resolveLostOperationLease(operationId, artifactId);
    }
    const row =
      await this.prisma.procSupplierEvidenceExtraction.findUniqueOrThrow({
        where: { id: reserved.extractionId },
      });
    return this.inProgress(row.artifactId, true, row.id);
  }

  private async saveCheckpoint(input: {
    extractionId: string;
    leaseToken: string;
    operationId: string;
    operationLeaseToken: string;
    artifactId: string;
    method: string;
    version: string;
    text: string;
    provider?: string;
    model?: string;
    providerResponseId?: string;
    pageMetadata?: Record<string, unknown>;
    segmentMetadata?: Record<string, unknown>;
    rawOutputSanitized?: string;
  }): Promise<boolean> {
    const textHash = this.hash(input.text);
    const resultIdentity = this.hash(
      `${input.artifactId}:${input.method}:${input.version}:${input.providerResponseId ?? textHash}`,
    );
    const resultHash = this.hashJson({
      textHash,
      page: input.pageMetadata,
      segment: input.segmentMetadata,
    });
    try {
      return await this.prisma.$transaction(async (tx) => {
        const operationOwned =
          await tx.procSupplierResponseEvidenceOperation.updateMany({
            where: {
              id: input.operationId,
              status: 'running',
              leaseToken: input.operationLeaseToken,
              leaseUntil: { gt: new Date() },
            },
            data: { leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS) },
          });
        if (operationOwned.count !== 1) throw new EvidenceLeaseLostError();
        const updated = await tx.procSupplierEvidenceExtraction.updateMany({
          where: {
            id: input.extractionId,
            status: 'running',
            leaseToken: input.leaseToken,
            leaseUntil: { gt: new Date() },
          },
          data: {
            status: 'provider_succeeded',
            leaseToken: null,
            leaseUntil: null,
            resultIdentity,
            resultHash,
            providerCompletedAt: new Date(),
            extractedTextSnapshot: input.text,
            extractedTextHash: textHash,
            pageMetadataJson: input.pageMetadata as
              | Prisma.InputJsonValue
              | undefined,
            segmentMetadataJson: {
              ...(input.segmentMetadata ?? {}),
              ...(input.providerResponseId
                ? { providerResponseId: input.providerResponseId }
                : {}),
            } as Prisma.InputJsonValue,
            rawOutputSanitized: input.rawOutputSanitized ?? null,
          },
        });
        if (updated.count !== 1) throw new EvidenceLeaseLostError();
        return true;
      });
    } catch (error) {
      if (error instanceof EvidenceLeaseLostError) return false;
      throw error;
    }
  }

  private async renewExtractionOwnership(
    extractionId: string,
    extractionLeaseToken: string,
    operationId: string,
    operationLeaseToken: string,
  ): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const now = new Date();
        const operation =
          await tx.procSupplierResponseEvidenceOperation.updateMany({
            where: {
              id: operationId,
              status: 'running',
              leaseToken: operationLeaseToken,
              leaseUntil: { gt: now },
            },
            data: { leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS) },
          });
        if (operation.count !== 1) throw new EvidenceLeaseLostError();
        const extraction = await tx.procSupplierEvidenceExtraction.updateMany({
          where: {
            id: extractionId,
            status: 'running',
            leaseToken: extractionLeaseToken,
            leaseUntil: { gt: now },
          },
          data: { leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS) },
        });
        if (extraction.count !== 1) throw new EvidenceLeaseLostError();
        return true;
      });
    } catch (error) {
      if (error instanceof EvidenceLeaseLostError) return false;
      throw error;
    }
  }

  private async finalizeCheckpoint(
    extractionId: string,
    operationId: string,
    operationLeaseToken: string,
    artifactId: string,
    replayed: boolean,
  ): Promise<SupplierEvidenceExtractionOutcome> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const operationOwned =
          await tx.procSupplierResponseEvidenceOperation.updateMany({
            where: {
              id: operationId,
              status: 'running',
              leaseToken: operationLeaseToken,
              leaseUntil: { gt: new Date() },
            },
            data: { leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS) },
          });
        if (operationOwned.count !== 1) {
          throw new EvidenceLeaseLostError();
        }
        const row = await tx.procSupplierEvidenceExtraction.findUnique({
          where: { id: extractionId },
        });
        if (!row) throw new NotFoundException('Evidence extraction not found');
        if (row.status === 'succeeded') {
          const outcome = this.outcomeFromExtraction(row, artifactId, true);
          const completed = await this.completeOperation(
            tx,
            operationId,
            operationLeaseToken,
            outcome,
          );
          if (!completed) throw new EvidenceLeaseLostError();
          return outcome;
        }
        if (
          row.status !== 'provider_succeeded' ||
          !row.extractedTextSnapshot?.trim()
        ) {
          throw new ConflictException({
            code: 'SUPPLIER_EVIDENCE_CHECKPOINT_INVALID',
            message:
              'A non-empty provider checkpoint is required before success',
          });
        }
        const finalized = await tx.procSupplierEvidenceExtraction.updateMany({
          where: { id: row.id, status: 'provider_succeeded' },
          data: { status: 'succeeded', completedAt: new Date() },
        });
        if (finalized.count !== 1) {
          const winner = await tx.procSupplierEvidenceExtraction.findUnique({
            where: { id: row.id },
          });
          if (winner?.status === 'succeeded') {
            const outcome = this.outcomeFromExtraction(
              winner,
              artifactId,
              true,
            );
            const completed = await this.completeOperation(
              tx,
              operationId,
              operationLeaseToken,
              outcome,
            );
            if (!completed) throw new EvidenceLeaseLostError();
            return outcome;
          }
          throw new ConflictException({
            code: 'SUPPLIER_EVIDENCE_FINALIZER_OWNERSHIP_CHANGED',
            message: 'Evidence checkpoint finalization ownership changed',
          });
        }
        const outcome: SupplierEvidenceExtractionOutcome = {
          status: 'succeeded',
          extractionId: row.id,
          artifactId,
          method: row.extractorKind,
          extractorVersion: row.extractorVersion,
          text: row.extractedTextSnapshot,
          textHash: row.extractedTextHash ?? undefined,
          inputHash: row.inputHash,
          resultHash: row.resultHash ?? undefined,
          provider: row.provider ?? undefined,
          model: row.model ?? undefined,
          providerResponseId:
            this.readMetadataString(
              row.segmentMetadataJson,
              'providerResponseId',
            ) ?? undefined,
          pageMetadata: this.jsonObject(row.pageMetadataJson),
          segmentMetadata: this.jsonObject(row.segmentMetadataJson),
          retryable: false,
          replayed,
        };
        const completed = await this.completeOperation(
          tx,
          operationId,
          operationLeaseToken,
          outcome,
        );
        if (!completed) throw new EvidenceLeaseLostError();
        return outcome;
      });
    } catch (error) {
      if (error instanceof EvidenceLeaseLostError) {
        return this.resolveLostOperationLease(operationId, artifactId);
      }
      throw error;
    }
  }

  private async finishManual(
    extractionId: string,
    leaseToken: string,
    operationId: string,
    operationLeaseToken: string,
    artifactId: string,
    method: string,
    version: string,
    failureCode: string,
    failureDetail: string,
  ): Promise<SupplierEvidenceExtractionOutcome> {
    const outcome: SupplierEvidenceExtractionOutcome = {
      status: 'needs_manual',
      extractionId,
      artifactId,
      method,
      extractorVersion: version,
      failureCode,
      failureDetail: failureDetail.slice(0, 500),
      retryable: false,
      recoveryAction: 'manual_transcription',
      replayed: false,
    };
    let owned = false;
    try {
      owned = await this.prisma.$transaction(async (tx) => {
        const operationOwned =
          await tx.procSupplierResponseEvidenceOperation.updateMany({
            where: {
              id: operationId,
              status: 'running',
              leaseToken: operationLeaseToken,
              leaseUntil: { gt: new Date() },
            },
            data: { leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS) },
          });
        if (operationOwned.count !== 1) throw new EvidenceLeaseLostError();
        const updated = await tx.procSupplierEvidenceExtraction.updateMany({
          where: {
            id: extractionId,
            status: 'running',
            leaseToken,
            leaseUntil: { gt: new Date() },
          },
          data: {
            status: 'needs_manual',
            leaseToken: null,
            leaseUntil: null,
            failureCode,
            failureDetail: failureDetail.slice(0, 500),
            completedAt: new Date(),
          },
        });
        if (updated.count !== 1) throw new EvidenceLeaseLostError();
        const completed = await this.completeOperation(
          tx,
          operationId,
          operationLeaseToken,
          outcome,
        );
        if (!completed) throw new EvidenceLeaseLostError();
        return true;
      });
    } catch (error) {
      if (!(error instanceof EvidenceLeaseLostError)) throw error;
    }
    return owned
      ? outcome
      : this.resolveLostLease(
          extractionId,
          operationId,
          operationLeaseToken,
          artifactId,
        );
  }

  private async finishFailed(
    extractionId: string,
    leaseToken: string,
    operationId: string,
    operationLeaseToken: string,
    artifactId: string,
    method: string,
    version: string,
    failureCode: string,
    failureDetail: string,
    retryable: boolean,
  ): Promise<SupplierEvidenceExtractionOutcome> {
    const outcome: SupplierEvidenceExtractionOutcome = {
      status: 'failed',
      extractionId,
      artifactId,
      method,
      extractorVersion: version,
      failureCode,
      failureDetail: failureDetail.slice(0, 500),
      retryable,
      recoveryAction: retryable ? 'retry' : 'manual_transcription',
      replayed: false,
    };
    let owned = false;
    try {
      owned = await this.prisma.$transaction(async (tx) => {
        const operationOwned =
          await tx.procSupplierResponseEvidenceOperation.updateMany({
            where: {
              id: operationId,
              status: 'running',
              leaseToken: operationLeaseToken,
              leaseUntil: { gt: new Date() },
            },
            data: { leaseUntil: new Date(Date.now() + EXTRACTION_LEASE_MS) },
          });
        if (operationOwned.count !== 1) throw new EvidenceLeaseLostError();
        const updated = await tx.procSupplierEvidenceExtraction.updateMany({
          where: {
            id: extractionId,
            status: 'running',
            leaseToken,
            leaseUntil: { gt: new Date() },
          },
          data: {
            status: 'failed',
            leaseToken: null,
            leaseUntil: null,
            failureCode,
            failureDetail: failureDetail.slice(0, 500),
            completedAt: new Date(),
          },
        });
        if (updated.count !== 1) throw new EvidenceLeaseLostError();
        const completed = await this.completeOperation(
          tx,
          operationId,
          operationLeaseToken,
          outcome,
        );
        if (!completed) throw new EvidenceLeaseLostError();
        return true;
      });
    } catch (error) {
      if (!(error instanceof EvidenceLeaseLostError)) throw error;
    }
    return owned
      ? outcome
      : this.resolveLostLease(
          extractionId,
          operationId,
          operationLeaseToken,
          artifactId,
        );
  }

  private async resolveLostLease(
    extractionId: string,
    operationId: string,
    operationLeaseToken: string,
    artifactId: string,
  ): Promise<SupplierEvidenceExtractionOutcome> {
    const current = await this.prisma.procSupplierEvidenceExtraction.findUnique(
      {
        where: { id: extractionId },
      },
    );
    if (!current) throw new NotFoundException('Evidence extraction not found');
    if (current.status === 'provider_succeeded') {
      return this.finalizeCheckpoint(
        current.id,
        operationId,
        operationLeaseToken,
        artifactId,
        true,
      );
    }
    if (['succeeded', 'failed', 'needs_manual'].includes(current.status)) {
      const outcome = this.outcomeFromExtraction(current, artifactId, true);
      await this.completeOperationOutsideTransaction(
        operationId,
        operationLeaseToken,
        outcome,
      );
      return outcome;
    }
    return this.inProgress(artifactId, true, current.id);
  }

  private ownedLease(extraction: ReservedExtraction): string {
    if (extraction.state !== 'owned' || !extraction.leaseToken) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_EXTRACTION_NOT_OWNED',
        message: 'Extraction lease is required for this transition',
      });
    }
    return extraction.leaseToken;
  }

  private async resolveLostOperationLease(
    operationId: string,
    artifactId: string,
  ): Promise<SupplierEvidenceExtractionOutcome> {
    const operation =
      await this.prisma.procSupplierResponseEvidenceOperation.findUnique({
        where: { id: operationId },
      });
    if (operation?.status === 'completed' && operation.responseJson) {
      return this.parseExtractionOutcome(operation.responseJson, true);
    }
    if (operation?.status === 'failed') {
      return {
        status: 'failed',
        artifactId,
        failureCode: operation.failureCode ?? 'EXTRACTION_OPERATION_FAILED',
        failureDetail: operation.failureDetail ?? undefined,
        retryable: true,
        recoveryAction: 'retry',
        replayed: true,
      };
    }
    const tenantId = this.tenantContext.getTenantId();
    const converged =
      await this.prisma.procSupplierEvidenceExtraction.findFirst({
        where: { tenantId, artifactId },
        orderBy: { attemptNo: 'desc' },
      });
    if (
      converged &&
      ['succeeded', 'failed', 'needs_manual'].includes(converged.status)
    ) {
      return this.outcomeFromExtraction(converged, artifactId, true);
    }
    return this.inProgress(artifactId, true, converged?.id);
  }

  private async failOperation(
    operationId: string,
    operationLeaseToken: string,
    failureCode: string,
    failureDetail: string,
  ): Promise<SupplierEvidenceExtractionOutcome> {
    const operation =
      await this.prisma.procSupplierResponseEvidenceOperation.findUniqueOrThrow(
        {
          where: { id: operationId },
        },
      );
    const updated =
      await this.prisma.procSupplierResponseEvidenceOperation.updateMany({
        where: {
          id: operationId,
          status: 'running',
          leaseToken: operationLeaseToken,
          leaseUntil: { gt: new Date() },
        },
        data: {
          status: 'failed',
          leaseToken: null,
          leaseUntil: null,
          failureCode,
          failureDetail: failureDetail.slice(0, 500),
          completedAt: new Date(),
        },
      });
    if (updated.count !== 1) {
      return this.resolveLostOperationLease(operationId, operation.artifactId!);
    }
    return {
      status: 'failed',
      artifactId: operation.artifactId!,
      failureCode,
      failureDetail: failureDetail.slice(0, 500),
      retryable: true,
      recoveryAction: 'retry',
      replayed: false,
    };
  }

  private async findConvergedExtraction(
    tx: Prisma.TransactionClient,
    tenantId: string,
    artifactId: string,
  ) {
    return tx.procSupplierEvidenceExtraction.findFirst({
      where: { tenantId, artifactId },
      orderBy: { attemptNo: 'desc' },
    });
  }

  private outcomeFromExtraction(
    row: NonNullable<
      Awaited<
        ReturnType<
          Prisma.TransactionClient['procSupplierEvidenceExtraction']['findFirst']
        >
      >
    >,
    artifactId: string,
    replayed: boolean,
  ): SupplierEvidenceExtractionOutcome {
    if (row.status === 'succeeded') {
      return {
        status: 'succeeded',
        extractionId: row.id,
        artifactId,
        method: row.extractorKind,
        extractorVersion: row.extractorVersion,
        text: row.extractedTextSnapshot ?? undefined,
        textHash: row.extractedTextHash ?? undefined,
        inputHash: row.inputHash,
        resultHash: row.resultHash ?? undefined,
        provider: row.provider ?? undefined,
        model: row.model ?? undefined,
        providerResponseId:
          this.jsonObject(row.segmentMetadataJson)?.providerResponseId &&
          typeof this.jsonObject(row.segmentMetadataJson)
            ?.providerResponseId === 'string'
            ? (this.jsonObject(row.segmentMetadataJson)!
                .providerResponseId as string)
            : undefined,
        pageMetadata: this.jsonObject(row.pageMetadataJson),
        segmentMetadata: this.jsonObject(row.segmentMetadataJson),
        retryable: false,
        replayed,
      };
    }
    if (row.status === 'needs_manual') {
      return {
        status: 'needs_manual',
        extractionId: row.id,
        artifactId,
        method: row.extractorKind,
        extractorVersion: row.extractorVersion,
        failureCode: row.failureCode ?? 'MANUAL_TRANSCRIPTION_REQUIRED',
        failureDetail: row.failureDetail ?? undefined,
        retryable: false,
        recoveryAction: 'manual_transcription',
        replayed,
      };
    }
    if (row.status === 'failed') {
      return {
        status: 'failed',
        extractionId: row.id,
        artifactId,
        method: row.extractorKind,
        extractorVersion: row.extractorVersion,
        failureCode: row.failureCode ?? 'EXTRACTION_FAILED',
        failureDetail: row.failureDetail ?? undefined,
        retryable: true,
        recoveryAction: 'retry',
        replayed,
      };
    }
    return this.inProgress(artifactId, replayed, row.id);
  }

  private inProgress(
    artifactId: string,
    replayed: boolean,
    extractionId?: string,
  ): SupplierEvidenceExtractionOutcome {
    return {
      status: 'in_progress',
      extractionId,
      artifactId,
      retryable: true,
      recoveryAction: 'wait',
      replayed,
    };
  }

  private async completeOperationOutsideTransaction(
    operationId: string,
    operationLeaseToken: string,
    outcome: SupplierEvidenceExtractionOutcome,
  ): Promise<boolean> {
    return this.prisma.$transaction((tx) =>
      this.completeOperation(tx, operationId, operationLeaseToken, outcome),
    );
  }

  private async completeOperation(
    tx: Prisma.TransactionClient,
    operationId: string,
    operationLeaseToken: string,
    outcome: SupplierEvidenceExtractionOutcome,
  ): Promise<boolean> {
    const updated = await tx.procSupplierResponseEvidenceOperation.updateMany({
      where: {
        id: operationId,
        status: 'running',
        leaseToken: operationLeaseToken,
        leaseUntil: { gt: new Date() },
      },
      data: {
        status: 'completed',
        responseJson: outcome as unknown as Prisma.InputJsonValue,
        leaseToken: null,
        leaseUntil: null,
        completedAt: new Date(),
      },
    });
    return updated.count === 1;
  }

  private parseArtifactResult(
    value: Prisma.JsonValue,
    replayed: boolean,
  ): SupplierEvidenceArtifactResult {
    const parsed = value as unknown as SupplierEvidenceArtifactResult;
    return { ...parsed, replayed };
  }

  private parseExtractionOutcome(
    value: Prisma.JsonValue,
    replayed: boolean,
  ): SupplierEvidenceExtractionOutcome {
    const parsed = value as unknown as SupplierEvidenceExtractionOutcome;
    return { ...parsed, replayed };
  }

  private assertSameRequest(existingHash: string, requestHash: string): void {
    if (existingHash !== requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'Operation key was already used for different supplier evidence input',
      });
    }
  }

  private hashKey(key: string): string {
    if (!key?.trim()) throw new ConflictException('Operation key is required');
    return this.hash(key.trim());
  }

  private hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private hashJson(value: unknown): string {
    return this.hash(this.stableJson(value));
  }

  private stableJson(value: unknown): string {
    if (Array.isArray(value))
      return `[${value.map((item) => this.stableJson(item)).join(',')}]`;
    if (value && typeof value === 'object') {
      return `{${Object.entries(value as Record<string, unknown>)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, item]) => `${JSON.stringify(key)}:${this.stableJson(item)}`)
        .join(',')}}`;
    }
    return JSON.stringify(value);
  }

  private jsonObject(
    value: Prisma.JsonValue | null,
  ): Record<string, unknown> | undefined {
    if (!value || Array.isArray(value) || typeof value !== 'object')
      return undefined;
    return value as Record<string, unknown>;
  }

  private readMetadataString(
    value: Prisma.JsonValue | null,
    key: string,
  ): string | null {
    const object = this.jsonObject(value);
    return typeof object?.[key] === 'string' ? object[key] : null;
  }

  private async lock(tx: Prisma.TransactionClient, key: string): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`,
    );
  }

  private async retrySerializable<T>(operation: () => Promise<T>): Promise<T> {
    for (let attempt = 1; attempt <= 3; attempt += 1) {
      try {
        return await operation();
      } catch (error) {
        if (
          !(
            error &&
            typeof error === 'object' &&
            'code' in error &&
            error.code === 'P2034'
          ) ||
          attempt === 3
        ) {
          throw error;
        }
      }
    }
    throw new Error('Unreachable serialization retry state');
  }

  private requireDurableDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw new ConflictException({
        code: 'SUPPLIER_EVIDENCE_DATABASE_REQUIRED',
        message: 'Supplier evidence requires PostgreSQL persistence',
      });
    }
  }
}
