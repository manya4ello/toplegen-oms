import { createHash, randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Optional,
} from '@nestjs/common';
import { Prisma, type SalesIntakeEmailAttachment } from '@prisma/client';
import type {
  IncomingEmailAttachmentContent,
  IncomingEmailAttachmentEnvelope,
  IncomingEmailAttachmentLoader,
} from '../email/email.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RemoteLegacyWordParser } from '../common/legacy-word-worker.client';
import { InboundEmailAttachmentStorageService } from '../attachments/inbound-email-attachment-storage.service';
import {
  SUPPLIER_EVIDENCE_MAX_ARTIFACTS,
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
  SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES,
} from '../procurement/supplier-response-evidence.types';
import { SupplierDocumentExtractionService } from '../procurement/supplier-document-extraction.service';
import { SupplierEvidenceMalwareScanner } from '../procurement/supplier-evidence-malware-scanner';
import {
  validateCleanInboundEmailAttachment,
  validateInboundEmailAttachmentEnvelope,
} from '../common/inbound-email-attachment-admission';

import { admitExtraction } from './extraction/inbox-extraction-admission';

const MANIFEST_LEASE_MS = 60_000;
const LOSER_WAIT_ATTEMPTS = 20;
const LOSER_WAIT_MS = 50;
const MAX_BASE64URL_LENGTH =
  Math.ceil(SUPPLIER_EVIDENCE_MAX_FILE_BYTES / 3) * 4;

export interface IngestInboundEmailAttachmentsInput {
  threadId: string;
  messageId: string;
  provider: 'gmail' | 'microsoft' | 'imap';
  connectorId: string;
  providerMessageId: string;
  rfcMessageId?: string | null;
  ownerUserId: string;
  ordinaryArrival?: boolean;
  attachments: readonly IncomingEmailAttachmentEnvelope[];
  loadAttachment?: IncomingEmailAttachmentLoader;
}

export interface IngestInboundEmailAttachmentsResult {
  stored: number;
  failed: number;
  replayed: number;
  pending: number;
}

interface SealedDescriptor {
  providerAttachmentId: string | null;
  providerPartPath: string;
  ordinal: number;
  fileName: string;
  mimeType: string;
  contentId: string | null;
  disposition: string | null;
  declaredSize: number;
}

interface DescriptorSetInspection {
  descriptorHash: string;
  descriptorCount: number;
  declaredTotal: bigint;
  status: 'accepted' | 'rejected';
  failureCode: string | null;
  failureDetail: string | null;
  acceptedDescriptors: readonly SealedDescriptor[];
}

interface SealedDescriptorSet {
  status: 'accepted' | 'rejected';
  descriptorCount: number;
  replayed: boolean;
  manifests: SalesIntakeEmailAttachment[];
}

@Injectable()
export class InboxEmailAttachmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly storage: InboundEmailAttachmentStorageService,
    private readonly documentExtraction: SupplierDocumentExtractionService,
    private readonly malwareScanner: SupplierEvidenceMalwareScanner,
    @Optional() private readonly wordParser?: RemoteLegacyWordParser,
  ) {}

  async ingest(
    input: IngestInboundEmailAttachmentsInput,
  ): Promise<IngestInboundEmailAttachmentsResult> {
    const inspection = this.inspectDescriptorSet(input);
    const sealed = await this.sealDescriptorSet(input, inspection);
    const result: IngestInboundEmailAttachmentsResult = {
      stored: 0,
      failed: 0,
      replayed: 0,
      pending: 0,
    };

    if (sealed.status === 'rejected') {
      return {
        ...result,
        failed: sealed.descriptorCount,
        replayed: sealed.replayed ? sealed.descriptorCount : 0,
      };
    }

    const descriptors = inspection.acceptedDescriptors;
    const manifests = sealed.manifests;

    for (const manifest of manifests) {
      if (manifest.status === 'stored') {
        result.stored += 1;
        result.replayed += 1;
        continue;
      }
      if (manifest.status === 'failed' || manifest.status === 'quarantined') {
        result.failed += 1;
        result.replayed += 1;
        continue;
      }

      const token = await this.claimManifest(manifest.id);
      if (!token) {
        await this.convergeManifestResult(manifest.id, result);
        continue;
      }

      if (!input.loadAttachment) {
        const failed = await this.failOwned(
          manifest.id,
          token,
          'PROVIDER_ATTACHMENT_FETCH_UNAVAILABLE',
          'Provider did not supply an attachment byte loader',
        );
        if (failed) result.failed += 1;
        else await this.convergeManifestResult(manifest.id, result);
        continue;
      }

      let buffer: Buffer;
      try {
        const descriptor = descriptors[manifest.ordinal]!;
        buffer = this.decodeLoadedContent(
          await input.loadAttachment(descriptor),
        );
        await this.validateAttachmentBytes(descriptor, buffer);
      } catch (error) {
        const failure = this.classifyFailure(error);
        if (failure.retryable) {
          const released = await this.releaseOwned(
            manifest.id,
            token,
            failure.code,
            failure.message,
          );
          if (released) result.pending += 1;
          else await this.convergeManifestResult(manifest.id, result);
          continue;
        }
        const failed = await this.failOwned(
          manifest.id,
          token,
          failure.code,
          failure.message,
          failure.quarantined,
        );
        if (failed) result.failed += 1;
        else await this.convergeManifestResult(manifest.id, result);
        continue;
      }

      try {
        const descriptor = descriptors[manifest.ordinal]!;
        const stored = await this.storage.storeAndFinalize({
          manifestId: manifest.id,
          manifestLeaseToken: token,
          threadId: input.threadId,
          messageId: input.messageId,
          providerIdentity: `${input.provider}:${input.connectorId}:${input.providerMessageId}:${descriptor.providerPartPath}`,
          fileName: descriptor.fileName,
          mimeType: descriptor.mimeType,
          buffer,
          ownerUserId: input.ownerUserId,
          uploadedBy: `Inbound ${input.provider.toUpperCase()} connector`,
        });
        result.stored += 1;
        if (stored.replayed) result.replayed += 1;
      } catch (error) {
        const failure = this.classifyFailure(error);
        if (
          failure.code === 'IDEMPOTENCY_KEY_IN_PROGRESS' ||
          failure.code === 'EMAIL_ATTACHMENT_LEASE_LOST'
        ) {
          await this.convergeManifestResult(manifest.id, result);
          continue;
        }
        const failed = await this.failOwned(
          manifest.id,
          token,
          failure.code,
          failure.message,
          failure.quarantined,
          buffer,
        );
        if (failed) result.failed += 1;
        else await this.convergeManifestResult(manifest.id, result);
      }
    }

    return result;
  }

  private inspectDescriptorSet(
    input: IngestInboundEmailAttachmentsInput,
  ): DescriptorSetInspection {
    const descriptorCount = input.attachments.length;
    const acceptedDescriptors: SealedDescriptor[] = [];
    const acceptedPaths = new Set<string>();
    let declaredTotal = 0n;
    let failureCode: string | null =
      descriptorCount > SUPPLIER_EVIDENCE_MAX_ARTIFACTS
        ? 'ATTACHMENT_COUNT_LIMIT'
        : null;
    let failureDetail: string | null = failureCode
      ? `An inbound email can contain at most ${SUPPLIER_EVIDENCE_MAX_ARTIFACTS} files`
      : null;
    const descriptorHasher = createHash('sha256');
    descriptorHasher.update(
      JSON.stringify({
        provider: input.provider,
        connectorId: input.connectorId,
        providerMessageId: input.providerMessageId,
        rfcMessageId: input.rfcMessageId?.trim() || null,
      }),
    );

    for (const [index, attachment] of input.attachments.entries()) {
      const providerPartPath = attachment.providerPartPath.trim();
      if (attachment.ordinal !== index) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_DESCRIPTOR_ORDER_DRIFT',
          'Attachment ordinals must be contiguous and match provider order',
        );
      }
      if (!providerPartPath) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_DESCRIPTOR_IDENTITY_INVALID',
          'Attachment provider part paths must be non-empty',
        );
      }
      if (
        !Number.isSafeInteger(attachment.declaredSize) ||
        attachment.declaredSize < 0
      ) {
        throw new BadRequestException({
          code: 'EMAIL_ATTACHMENT_DECLARED_SIZE_INVALID',
          message: 'Attachment declared size must be a non-negative integer',
        });
      }
      const descriptor: SealedDescriptor = {
        providerAttachmentId: attachment.providerAttachmentId?.trim() || null,
        providerPartPath,
        ordinal: index,
        fileName:
          attachment.fileName.trim().slice(0, 1024) ||
          `unnamed-attachment-${index}`,
        mimeType:
          attachment.mimeType.trim().toLowerCase().slice(0, 255) ||
          'application/octet-stream',
        contentId: attachment.contentId?.trim().slice(0, 1024) || null,
        disposition:
          attachment.disposition?.trim().toLowerCase().slice(0, 255) || null,
        declaredSize: attachment.declaredSize,
      };
      descriptorHasher.update('\n');
      descriptorHasher.update(JSON.stringify(descriptor));
      declaredTotal += BigInt(descriptor.declaredSize);

      if (descriptorCount <= SUPPLIER_EVIDENCE_MAX_ARTIFACTS) {
        if (acceptedPaths.has(providerPartPath)) {
          throw this.conflict(
            'EMAIL_ATTACHMENT_DESCRIPTOR_IDENTITY_INVALID',
            'Attachment provider part paths must be unique',
          );
        }
        acceptedPaths.add(providerPartPath);
        acceptedDescriptors.push(descriptor);
      }
      if (
        failureCode === null &&
        descriptor.declaredSize > SUPPLIER_EVIDENCE_MAX_FILE_BYTES
      ) {
        failureCode = 'SUPPLIER_EVIDENCE_FILE_SIZE_LIMIT';
        failureDetail = `Supplier evidence file cannot exceed ${SUPPLIER_EVIDENCE_MAX_FILE_BYTES} bytes`;
      }
    }

    if (
      failureCode === null &&
      declaredTotal > BigInt(SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES)
    ) {
      failureCode = 'ATTACHMENT_BUNDLE_SIZE_LIMIT';
      failureDetail = `Inbound email attachments cannot exceed ${SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES} bytes`;
    }
    return {
      descriptorHash: descriptorHasher.digest('hex'),
      descriptorCount,
      declaredTotal,
      status: failureCode ? 'rejected' : 'accepted',
      failureCode,
      failureDetail,
      acceptedDescriptors: failureCode ? [] : acceptedDescriptors,
    };
  }

  private async sealDescriptorSet(
    input: IngestInboundEmailAttachmentsInput,
    inspection: DescriptorSetInspection,
  ): Promise<SealedDescriptorSet> {
    const tenantId = this.tenantContext.getTenantId();
    const rfcMessageId = input.rfcMessageId?.trim() || null;
    return this.prisma.$transaction(async (tx) => {
      const threads = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
        SELECT "id" FROM "sales_intake_threads"
        WHERE "id" = ${input.threadId}::uuid AND "tenantId" = ${tenantId}
          AND "sourceType" = 'email'
        FOR UPDATE
      `);
      if (threads.length !== 1) {
        throw new BadRequestException('Inbound email thread not found');
      }
      const messages = await tx.$queryRaw<
        Array<{
          id: string;
          emailAttachmentDescriptorHash: string | null;
          emailAttachmentDescriptorCount: number | null;
          emailAttachmentDeclaredTotalSize: bigint | null;
          emailAttachmentDescriptorStatus: string | null;
          emailAttachmentFailureCode: string | null;
        }>
      >(Prisma.sql`
        SELECT "id", "emailAttachmentDescriptorHash",
          "emailAttachmentDescriptorCount", "emailAttachmentDeclaredTotalSize",
          "emailAttachmentDescriptorStatus", "emailAttachmentFailureCode"
        FROM "sales_intake_messages"
        WHERE "id" = ${input.messageId}::uuid
          AND "threadId" = ${input.threadId}::uuid
          AND "direction" = 'incoming'
        FOR UPDATE
      `);
      const message = messages[0];
      if (!message)
        throw new BadRequestException('Inbound email message not found');

      const replayed = message.emailAttachmentDescriptorHash !== null;
      if (!replayed) {
        await tx.salesIntakeMessage.update({
          where: { id: input.messageId },
          data: {
            emailAttachmentDescriptorHash: inspection.descriptorHash,
            emailAttachmentDescriptorCount: inspection.descriptorCount,
            emailAttachmentDeclaredTotalSize: inspection.declaredTotal,
            emailAttachmentDescriptorSealedAt: new Date(),
            emailAttachmentDescriptorStatus: inspection.status,
            emailAttachmentFailureCode: inspection.failureCode,
            emailAttachmentFailureDetail: inspection.failureDetail,
          },
        });
        if (input.ordinaryArrival && inspection.status === 'accepted' && inspection.descriptorCount === 0) {
          await admitExtraction(tx, tenantId, { threadId: input.threadId, messageId: input.messageId }, 'automatic');
        }
        if (
          inspection.status === 'accepted' &&
          inspection.descriptorCount > 0
        ) {
          await tx.salesIntakeEmailAttachment.createMany({
            data: inspection.acceptedDescriptors.map((descriptor) => ({
              id: randomUUID(),
              tenantId,
              threadId: input.threadId,
              messageId: input.messageId,
              provider: input.provider,
              connectorId: input.connectorId,
              providerMessageId: input.providerMessageId,
              rfcMessageId,
              ...descriptor,
              status: 'observed',
            })),
          });
        }
      } else if (
        message.emailAttachmentDescriptorHash !== inspection.descriptorHash ||
        message.emailAttachmentDescriptorCount !== inspection.descriptorCount ||
        message.emailAttachmentDeclaredTotalSize !== inspection.declaredTotal ||
        message.emailAttachmentDescriptorStatus !== inspection.status ||
        message.emailAttachmentFailureCode !== inspection.failureCode
      ) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_DESCRIPTOR_SET_DRIFT',
          'Provider replay changed the sealed attachment descriptor set',
        );
      }

      const rows = await tx.salesIntakeEmailAttachment.findMany({
        where: {
          tenantId,
          threadId: input.threadId,
          messageId: input.messageId,
        },
        orderBy: { ordinal: 'asc' },
      });
      const expectedRows =
        inspection.status === 'accepted' ? inspection.descriptorCount : 0;
      if (rows.length !== expectedRows) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_DESCRIPTOR_SET_CORRUPT',
          'Stored attachment manifest does not match the sealed descriptor count',
        );
      }
      return {
        status: inspection.status,
        descriptorCount: inspection.descriptorCount,
        replayed,
        manifests: rows,
      };
    });
  }

  private async claimManifest(id: string): Promise<string | null> {
    const token = randomUUID();
    const claimed = await this.prisma.salesIntakeEmailAttachment.updateMany({
      where: {
        id,
        tenantId: this.tenantContext.getTenantId(),
        status: 'observed',
        OR: [
          { processingLeaseToken: null },
          { processingLeaseUntil: { lt: new Date() } },
        ],
      },
      data: {
        processingLeaseToken: token,
        processingLeaseUntil: new Date(Date.now() + MANIFEST_LEASE_MS),
      },
    });
    return claimed.count === 1 ? token : null;
  }

  private async waitForTerminal(
    id: string,
  ): Promise<SalesIntakeEmailAttachment | null> {
    for (let attempt = 0; attempt < LOSER_WAIT_ATTEMPTS; attempt += 1) {
      const row = await this.prisma.salesIntakeEmailAttachment.findUnique({
        where: { id },
      });
      if (!row || row.status !== 'observed') return row;
      await delay(LOSER_WAIT_MS);
    }
    return this.prisma.salesIntakeEmailAttachment.findUnique({ where: { id } });
  }

  private async failOwned(
    id: string,
    leaseToken: string,
    code: string,
    message: string,
    quarantined = false,
    buffer?: Buffer,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.lockManifestParents(tx, id))) return false;
      const updated = await tx.$executeRaw(Prisma.sql`
      WITH locked AS MATERIALIZED (
        SELECT "id" FROM "sales_intake_email_attachments"
        WHERE "id" = ${id}::uuid AND "tenantId" = ${this.tenantContext.getTenantId()}
          AND "status" = 'observed' AND "processingLeaseToken" = ${leaseToken}::uuid
        FOR UPDATE
      )
      UPDATE "sales_intake_email_attachments" target
      SET "status" = ${quarantined ? 'quarantined' : 'failed'},
        "failureCode" = ${code}, "failureDetail" = ${message.slice(0, 2000)},
        "actualSize" = COALESCE(${buffer?.length ?? null}, "actualSize"),
        "contentHash" = COALESCE(${buffer ? createHash('sha256').update(buffer).digest('hex') : null}, "contentHash"),
        "processingLeaseToken" = NULL, "processingLeaseUntil" = NULL,
        "updatedAt" = clock_timestamp()
      FROM locked WHERE target."id" = locked."id"
        AND target."status" = 'observed' AND target."processingLeaseToken" = ${leaseToken}::uuid
        AND target."processingLeaseUntil" > clock_timestamp()
      `);
      return updated === 1;
    });
  }

  private async releaseOwned(
    id: string,
    leaseToken: string,
    code: string,
    message: string,
  ): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      if (!(await this.lockManifestParents(tx, id))) return false;
      const updated = await tx.$executeRaw(Prisma.sql`
      WITH locked AS MATERIALIZED (
        SELECT "id" FROM "sales_intake_email_attachments"
        WHERE "id" = ${id}::uuid AND "tenantId" = ${this.tenantContext.getTenantId()}
          AND "status" = 'observed' AND "processingLeaseToken" = ${leaseToken}::uuid
        FOR UPDATE
      )
      UPDATE "sales_intake_email_attachments" target
      SET "failureCode" = ${code}, "failureDetail" = ${message.slice(0, 2000)},
        "processingLeaseToken" = NULL, "processingLeaseUntil" = NULL,
        "updatedAt" = clock_timestamp()
      FROM locked WHERE target."id" = locked."id"
        AND target."status" = 'observed' AND target."processingLeaseToken" = ${leaseToken}::uuid
        AND target."processingLeaseUntil" > clock_timestamp()
      `);
      return updated === 1;
    });
  }

  private async lockManifestParents(tx: Prisma.TransactionClient, manifestId: string): Promise<boolean> {
    const tenantId = this.tenantContext.getTenantId();
    const threads = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT thread."id" FROM "sales_intake_threads" thread
      JOIN "sales_intake_email_attachments" manifest
        ON manifest."threadId" = thread."id" AND manifest."tenantId" = thread."tenantId"
      WHERE manifest."id" = ${manifestId}::uuid AND manifest."tenantId" = ${tenantId}
        AND thread."sourceType" = 'email'
      FOR UPDATE OF thread
    `);
    if (threads.length !== 1) return false;
    const messages = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT message."id" FROM "sales_intake_messages" message
      JOIN "sales_intake_email_attachments" manifest
        ON manifest."messageId" = message."id" AND manifest."threadId" = message."threadId"
      WHERE manifest."id" = ${manifestId}::uuid AND manifest."tenantId" = ${tenantId}
        AND message."direction" = 'incoming'
      FOR UPDATE OF message
    `);
    return messages.length === 1;
  }

  private async convergeManifestResult(
    id: string,
    result: IngestInboundEmailAttachmentsResult,
  ): Promise<void> {
    const terminal = await this.waitForTerminal(id);
    if (terminal?.status === 'stored') {
      result.stored += 1;
      result.replayed += 1;
    } else if (
      terminal?.status === 'failed' ||
      terminal?.status === 'quarantined'
    ) {
      result.failed += 1;
      result.replayed += 1;
    } else {
      result.pending += 1;
    }
  }

  private decodeLoadedContent(content: IncomingEmailAttachmentContent): Buffer {
    if (content.encoding === 'buffer') {
      if (content.data.length > SUPPLIER_EVIDENCE_MAX_FILE_BYTES) {
        throw new BadRequestException({
          code: 'SUPPLIER_EVIDENCE_FILE_SIZE_LIMIT',
          message: `Supplier evidence file cannot exceed ${SUPPLIER_EVIDENCE_MAX_FILE_BYTES} bytes`,
        });
      }
      return Buffer.from(content.data);
    }
    const encoded = content.data.trim();
    if (!encoded || encoded.length > MAX_BASE64URL_LENGTH) {
      throw new BadRequestException({
        code: 'SUPPLIER_EVIDENCE_FILE_SIZE_LIMIT',
        message: 'Encoded provider attachment exceeds the maximum size',
      });
    }
    if (!/^[A-Za-z0-9_-]*={0,2}$/u.test(encoded)) {
      throw new BadRequestException({
        code: 'EMAIL_ATTACHMENT_INVALID_BASE64URL',
        message: 'Provider attachment bytes are not valid base64url',
      });
    }
    const buffer = Buffer.from(encoded, 'base64url');
    if (buffer.length > SUPPLIER_EVIDENCE_MAX_FILE_BYTES) {
      throw new BadRequestException({
        code: 'SUPPLIER_EVIDENCE_FILE_SIZE_LIMIT',
        message: `Supplier evidence file cannot exceed ${SUPPLIER_EVIDENCE_MAX_FILE_BYTES} bytes`,
      });
    }
    return buffer;
  }

  private async validateAttachmentBytes(
    descriptor: SealedDescriptor,
    buffer: Buffer,
  ): Promise<void> {
    let envelope: ReturnType<typeof validateInboundEmailAttachmentEnvelope>;
    try {
      envelope = validateInboundEmailAttachmentEnvelope(
        descriptor.fileName,
        descriptor.mimeType,
        buffer,
        this.documentExtraction,
      );
    } catch (error) {
      throw AttachmentContentVerdictError.quarantined(error);
    }

    const scan = await this.malwareScanner.scan(buffer);
    if (scan.status === 'unavailable') {
      throw new AttachmentContentVerdictError(
        scan.failureCode,
        scan.failureDetail,
        false,
        true,
      );
    }
    if (scan.status === 'infected') {
      throw new AttachmentContentVerdictError(
        'EMAIL_ATTACHMENT_MALWARE_DETECTED',
        `Malware scanner rejected the attachment: ${scan.threat}`,
        true,
        false,
      );
    }

    try {
      await validateCleanInboundEmailAttachment(
        envelope,
        buffer,
        this.documentExtraction,
        this.wordParser,
      );
    } catch (error) {
      throw AttachmentContentVerdictError.quarantined(error);
    }
  }

  private classifyFailure(error: unknown): {
    code: string;
    message: string;
    quarantined: boolean;
    retryable: boolean;
  } {
    if (error instanceof AttachmentContentVerdictError) {
      return {
        code: error.code,
        message: error.message,
        quarantined: error.quarantined,
        retryable: error.retryable,
      };
    }
    const response =
      error instanceof BadRequestException || error instanceof ConflictException
        ? error.getResponse()
        : null;
    const payload =
      response && typeof response === 'object'
        ? (response as { code?: string; message?: string })
        : null;
    const code = payload?.code ?? 'PROVIDER_ATTACHMENT_FETCH_FAILED';
    return {
      code,
      message:
        payload?.message ??
        (error instanceof Error ? error.message : String(error)),
      quarantined:
        code === 'SUPPLIER_EVIDENCE_TYPE_MISMATCH' ||
        code === 'EMAIL_ATTACHMENT_INVALID_BASE64URL',
      retryable: false,
    };
  }

  private conflict(code: string, message: string): ConflictException {
    return new ConflictException({ code, message });
  }
}

class AttachmentContentVerdictError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly quarantined: boolean,
    readonly retryable: boolean,
  ) {
    super(message);
  }

  static quarantined(error: unknown): AttachmentContentVerdictError {
    const response =
      error instanceof BadRequestException || error instanceof ConflictException
        ? error.getResponse()
        : null;
    const payload =
      response && typeof response === 'object'
        ? (response as { code?: string; message?: string })
        : null;
    return new AttachmentContentVerdictError(
      payload?.code ?? 'EMAIL_ATTACHMENT_CONTENT_INVALID',
      payload?.message ??
        (error instanceof Error
          ? error.message
          : 'Attachment content validation failed'),
      true,
      false,
    );
  }
}
