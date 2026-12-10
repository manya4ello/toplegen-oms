import { livePortalRfqWhere } from '../rfqs/rfq-portal-access';
import { assertOperationalSalesOrder } from '../sales-orders/sales-order-history';
import { assertOperationalPurchaseOrder } from '../procurement/purchase-order-origin';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma, type Attachment } from '@prisma/client';
import * as fs from 'node:fs';
import * as path from 'node:path';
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
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { TenantContextService } from '../common/tenant-context.service';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';
import {
  assertFileTypeAllowed,
  ATTACHMENTS_ANY_POLICY,
} from '../common/upload-safety';
import { StorageQuotaService } from '../storage-quota/storage-quota.service';
import { CompaniesService } from '../companies/companies.service';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import type {
  AttachmentCategory,
  AttachmentEntityType,
  AttachmentListResponse,
  AttachmentRecord,
  UploadAttachmentRequest,
  VerifiedAttachmentBinary,
  IntakeExpectedBinary,
  VerifiedInboundIntakeSource,
} from './attachments.types';
import { EmailConnectorAccessService } from '../email/email-connector-access.service';
import { parseAttachmentRegistration } from './attachment-registration.dto';

const MAX_FILE_SIZE = 25 * 1024 * 1024; // 25 MB
const VALID_ENTITY_TYPES: AttachmentEntityType[] = [
  'rfq',
  'quotation',
  'sales_order',
  'purchase_order',
  'direct_trade_record',
  'shipment',
  'claim',
  'return',
  'company',
  'product',
  'activity',
  'contract',
  'proc_supplier_response',
];
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UPLOAD_LEASE_MS = 60_000;
const STALE_PENDING_CLEANUP_LIMIT = 100;

type AttachmentAccess = 'read' | 'write';

export interface AttachmentUploadOperation {
  keyHash: string;
  requestHash: string;
  contentHash: string;
  /** Trusted server workflows only; generic client uploads remain actor-scoped. */
  sharedOperationKeyHash?: string;
  /** Internal adapter contract, never parsed from an upload DTO. */
  sourceContract?: 'customer_po_original' | 'supplier_po_original' | 'inbound_shipment_original';
  /** Revalidate the native source/lease on the reservation's own connection. */
  authorizeInTransaction?: (tx: Prisma.TransactionClient) => Promise<void>;
  /** Internal intake lease validation; never accepted from an HTTP DTO. */
  validateHistoricalOriginal?: () => Promise<unknown>;
}

interface PersistedAttachmentUpload {
  record: AttachmentRecord;
  state: 'pending' | 'recoverable' | 'ready';
  leaseToken: string | null;
  leaseUntil: Date | null;
}

const ENTITY_PERMISSIONS: Partial<
  Record<AttachmentEntityType, Record<AttachmentAccess, PermissionCode>>
> = {
  rfq: { read: 'rfq.read', write: 'rfq.write' },
  quotation: { read: 'quotation.read', write: 'quotation.manage' },
  sales_order: { read: 'sales_order.read', write: 'sales_order.manage' },
  purchase_order: {
    read: 'purchase_order.read',
    write: 'purchase_order.write',
  },
  direct_trade_record: {
    read: 'purchase_order.read',
    write: 'purchase_order.write',
  },
  shipment: { read: 'shipment.read', write: 'shipment.write' },
  claim: { read: 'claim.read', write: 'claim.write' },
  return: { read: 'sales_order.read', write: 'sales_order.manage' },
  company: { read: 'companies.read', write: 'companies.write' },
  product: { read: 'products.read', write: 'products.write' },
  activity: { read: 'companies.read', write: 'companies.write' },
  contract: { read: 'companies.read', write: 'companies.write' },
  proc_supplier_response: {
    read: 'purchase_order.read',
    write: 'purchase_order.write',
  },
};

@Injectable()
export class AttachmentsService implements OnModuleInit {
  private readonly logger = new Logger(AttachmentsService.name);
  private attachments: AttachmentRecord[] = [];
  private cachedTenantId: string | null = null;
  private readonly uploadsDir = path.resolve(
    process.env.UPLOADS_DIR || path.join(process.cwd(), 'uploads'),
  );

  constructor(
    private readonly prismaService: PrismaService,
    private readonly auditService: AuditService,
    private readonly tenantContext: TenantContextService,
    @Optional() private readonly storageQuota?: StorageQuotaService,
    @Optional()
    private readonly emailConnectorAccess?: EmailConnectorAccessService,
  ) {}

  async onModuleInit(): Promise<void> {
    const isConnected = await this.prismaService.connectIfConfigured();
    if (!isConnected) return;
    await this.cleanupStalePendingUploads();
    this.attachments = await this.loadFromPrisma();
  }

  private async ensureCache(): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      this.attachments = await this.loadFromPrisma();
      this.cachedTenantId = tid;
    }
  }

  async listByEntity(
    entityType: AttachmentEntityType,
    entityId: string,
    actor: AuthUser,
  ): Promise<AttachmentListResponse> {
    await this.assertEntityAccess(entityType, entityId, actor, 'read');
    await this.ensureCache();
    let items = this.attachments.filter(
      (a) => a.entityType === entityType && a.entityId === entityId,
    );
    if (this.prismaService.connectionEnabled) {
      const live = await this.prismaService.attachment.findMany({ where: { tenantId: actor.tenantId, entityType, entityId, piiErasureOperationId: null, uploadState: 'ready' }, select: { id: true } });
      const ids = new Set(live.map(row => row.id)); items = items.filter(row => ids.has(row.id));
    }
    return { items, totalCount: items.length };
  }

  /** Keyed source imports require durable lookup/replay state before order creation. */
  assertCustomerPoSourceStorageReady(): void {
    if (!this.prismaService.connectionEnabled) {
      throw new ServiceUnavailableException({
        code: 'CUSTOMER_PO_IMPORT_STORAGE_UNAVAILABLE',
        message:
          'Customer PO import requires the durable attachment store; no order was created.',
      });
    }
  }

  /**
   * Finds an already-attached source file across uploaders. The import path is
   * authorized as a write and verifies both the durable hash and current bytes
   * before treating a retry as complete.
   */
  async findReadyCustomerPoSourceAttachment(
    entityId: string,
    contentHash: string,
    notes: string | string[],
    actor: AuthUser,
    expected?: Pick<IntakeExpectedBinary, 'fileName' | 'mimeType' | 'fileSize'>,
  ): Promise<AttachmentRecord | null> {
    await this.assertEntityAccess('sales_order', entityId, actor, 'write', undefined, true);
    this.assertCustomerPoSourceStorageReady();
    const row = await this.prismaService.attachment.findFirst({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        entityType: 'sales_order',
        entityId,
        category: 'other',
        notes: Array.isArray(notes) ? { in: notes } : notes,
        contentHash,
        uploadState: 'ready',
        ...(expected ? { fileName: expected.fileName, mimeType: expected.mimeType, fileSize: expected.fileSize } : {}),
      },
      orderBy: { uploadedAt: 'asc' },
    });
    if (!row?.storageKey) return null;

    const storagePath = this.resolveWithinUploads(row.storageKey);
    if (!storagePath) {
      throw new ConflictException({
        code: 'CUSTOMER_PO_SOURCE_ATTACHMENT_PATH_INVALID',
        message: 'The recorded source file is outside approved storage.',
      });
    }
    let actualHash: string;
    try {
      actualHash = createHash('sha256')
        .update(await fs.promises.readFile(storagePath))
        .digest('hex');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
      throw error;
    }
    if (actualHash !== contentHash) return null;

    return {
      id: row.id,
      entityType: 'sales_order',
      entityId: row.entityId,
      entityLabel: row.entityLabel,
      fileName: row.fileName,
      fileSize: row.fileSize,
      mimeType: row.mimeType,
      category: (row.category ?? 'other') as AttachmentCategory,
      notes: row.notes,
      uploadedBy: row.uploadedBy,
      uploadedByUserId: row.uploadedByUserId,
      uploadedAt: row.uploadedAt.toISOString(),
      storageKey: row.storageKey,
    };
  }

  async findUploadByIdempotencyKey(
    entityType: AttachmentEntityType,
    entityId: string,
    idempotencyKey: string,
    actor: AuthUser,
  ): Promise<AttachmentRecord | null> {
    // This is the recovery path for an upload attempt, so use the same
    // authorization boundary as uploadBinary rather than requiring read access.
    await this.assertEntityAccess(entityType, entityId, actor, 'write');
    const row = await this.prismaService.attachment.findFirst({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        uploadedByUserId: actor.id,
        entityType,
        entityId,
        operationKeyHash: createHash('sha256')
          .update(idempotencyKey, 'utf8')
          .digest('hex'),
        uploadState: 'ready',
      },
    });
    if (!row) return null;

    return {
      id: row.id,
      entityType: row.entityType as AttachmentEntityType,
      entityId: row.entityId,
      entityLabel: row.entityLabel,
      fileName: row.fileName,
      fileSize: row.fileSize,
      mimeType: row.mimeType,
      category: (row.category ?? 'other') as AttachmentCategory,
      notes: row.notes,
      uploadedBy: row.uploadedBy,
      uploadedByUserId: row.uploadedByUserId,
      uploadedAt: row.uploadedAt.toISOString(),
      storageKey: row.storageKey,
    };
  }

  async getAttachment(
    attachmentId: string,
    actor: AuthUser,
  ): Promise<AttachmentRecord> {
    await this.ensureCache();
    const attachment = this.attachments.find((a) => a.id === attachmentId);
    if (!attachment) throw new NotFoundException('Attachment not found');
    if (attachment.entityType === 'activity' && this.prismaService.connectionEnabled) {
      const live = await this.prismaService.attachment.findFirst({ where: { id: attachmentId, tenantId: actor.tenantId, piiErasureOperationId: null, uploadState: 'ready' }, select: { id: true } });
      if (!live) throw new NotFoundException('Attachment unavailable');
    }
    await this.assertEntityAccess(
      attachment.entityType,
      attachment.entityId,
      actor,
      'read',
    );
    return attachment;
  }

  async registerAttachment(
    input: UploadAttachmentRequest,
    actor: AuthUser,
  ): Promise<AttachmentRecord> {
    input = parseAttachmentRegistration(input);
    await this.assertEntityAccess(
      input.entityType,
      input.entityId,
      actor,
      'write',
    );
    const id = randomUUID();
    const now = new Date().toISOString();

    const record: AttachmentRecord = {
      id,
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel?.trim() || null,
      fileName: input.fileName.trim().slice(0, 255),
      fileSize: input.fileSize,
      mimeType: input.mimeType || 'application/octet-stream',
      category: input.category || 'other',
      notes: input.notes?.trim().slice(0, 500) || null,
      uploadedBy: actor.displayName,
      uploadedByUserId: actor.id,
      uploadedAt: now,
      // Metadata-only registration never carries an on-disk path. Real files
      // are written (and their storageKey set) by uploadBinary(). A
      // client-supplied storageKey was an arbitrary-file-read hole (BUG-129).
      storageKey: null,
    };

    await this.persistAttachmentAndReserveQuota(record, undefined, undefined, undefined, actor.portalCompanyId);
    await this.notifyStorageQuotaThreshold();
    this.attachments.push(record);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'attachment.uploaded',
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel,
      detail: {
        attachmentId: id,
        fileName: record.fileName,
        fileSize: record.fileSize,
      },
    });

    return record;
  }

  /**
   * Real binary upload (FEAT-064) — accepts a multipart file, writes it to disk
   * under uploadsDir/attachments/<tenantId>/<entityType>/<entityId>/, and stores
   * the absolute storage path in the storageKey column. The metadata-only
   * registerAttachment() remains for callers that already have the file
   * elsewhere (S3 etc.).
   */
  async uploadBinary(
    input: {
      entityType: AttachmentEntityType;
      entityId: string;
      entityLabel?: string;
      category?: AttachmentCategory;
      notes?: string;
    },
    file: Express.Multer.File,
    actor: AuthUser,
    operation?: AttachmentUploadOperation,
  ): Promise<AttachmentRecord> {
    const trustedHistoricalOriginal = (operation?.sourceContract === 'customer_po_original' || operation?.sourceContract === 'supplier_po_original' || operation?.sourceContract === 'inbound_shipment_original') &&
      Boolean(operation.sharedOperationKeyHash && operation.validateHistoricalOriginal);
    if (trustedHistoricalOriginal) await operation!.validateHistoricalOriginal!();
    await this.assertEntityAccess(
      input.entityType,
      input.entityId,
      actor,
      'write',
      undefined,
      trustedHistoricalOriginal,
    );
    if (!VALID_ENTITY_TYPES.includes(input.entityType)) {
      throw new BadRequestException(`Invalid entity type: ${input.entityType}`);
    }
    if (!input.entityId) {
      throw new BadRequestException('entityId is required');
    }
    if (!file) {
      throw new BadRequestException('file is required');
    }
    if (file.size <= 0) {
      throw new BadRequestException('Empty file');
    }
    if (file.size > MAX_FILE_SIZE) {
      throw new BadRequestException(
        `File too large. Max: ${MAX_FILE_SIZE / 1024 / 1024}MB`,
      );
    }
    assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
    await assertUploadBytesSafe(file, MAX_FILE_SIZE);

    const tenantId = this.tenantContext.getTenantId();
    const id = randomUUID();
    const safeName = file.originalname.replace(/[^\w.\- ]/g, '_').slice(0, 200);
    const dir = this.resolveEntityUploadDir(
      tenantId,
      input.entityType,
      input.entityId,
    );
    const operationToken = operation
      ? createHash('sha256')
          .update(
            operation.sharedOperationKeyHash
              ? `shared:${tenantId}:${operation.sharedOperationKeyHash}`
              : `${actor.id}:${operation.keyHash}`,
            'utf8',
          )
          .digest('hex')
      : null;
    const storagePath = this.resolveWithinRoot(
      dir,
      path.resolve(
        dir,
        operationToken
          ? `operation-${operationToken}.upload`
          : `${id}-${safeName}`,
      ),
    );

    const now = new Date().toISOString();
    const record: AttachmentRecord = {
      id,
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel?.trim() || null,
      fileName: file.originalname.slice(0, 255),
      fileSize: file.size,
      mimeType: operation?.sourceContract && operation.sharedOperationKeyHash
        ? file.mimetype : file.mimetype || 'application/octet-stream',
      category: input.category || 'other',
      notes: input.notes?.trim().slice(0, 500) || null,
      uploadedBy: actor.displayName,
      uploadedByUserId: actor.id,
      uploadedAt: now,
      storageKey: storagePath, // reused as on-disk path for now
    };

    if (operation) {
      return this.completeKeyedUpload(
        record,
        file,
        actor,
        operation,
        dir,
        storagePath,
      );
    }

    let fileCommitted = false;
    try {
      fs.mkdirSync(dir, { recursive: true });
      this.writeFileAtomically(dir, storagePath, file.buffer);
      fileCommitted = true;
      await this.persistAttachmentAndReserveQuota(record, undefined, undefined,
        createHash('sha256').update(file.buffer).digest('hex'), actor.portalCompanyId);
      await this.notifyStorageQuotaThreshold();
    } catch (err) {
      if (fileCommitted) this.unlinkAfterFailedCreate(storagePath, id);
      throw err;
    }

    this.attachments.push(record);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'attachment.uploaded',
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel,
      detail: {
        attachmentId: id,
        fileName: record.fileName,
        fileSize: record.fileSize,
      },
    });

    return record;
  }

  /**
   * Resolve a stored path and confine it to uploadsDir (BUG-129). Returns null
   * when the path escapes uploadsDir (traversal or absolute path elsewhere), so
   * a malicious/legacy storageKey can neither be READ back nor DELETED from
   * disk. Used by every filesystem operation that touches a stored path.
   */
  private resolveWithinUploads(storageKey: string): string | null {
    const resolved = path.resolve(storageKey);
    if (
      resolved !== this.uploadsDir &&
      !resolved.startsWith(this.uploadsDir + path.sep)
    ) {
      return null;
    }
    return resolved;
  }

  /**
   * Remove only the physical bytes for a retention sweep. Durable evidence
   * metadata is finalized by the caller in the same lease protocol that
   * claimed the attachment. A missing file is an idempotent success.
   */
  async removeStoredBinaryForRetention(
    attachmentId: string,
    storageKey: string | null,
  ): Promise<void> {
    if (!storageKey) return;
    await this.assertNotPurchaseOrderReceiptEvidence(attachmentId);
    await this.assertNotExternalIntakeEvidence(attachmentId);
    await this.withIntakeSourceUnlinkFence(attachmentId, async (tx) => {
      const safePath = this.resolveWithinUploads(storageKey);
      if (!safePath) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_PATH_OUTSIDE_STORAGE',
          message: `Retention purge refused an out-of-bounds path for attachment ${attachmentId}`,
        });
      }
      if (!(await this.assertRetentionUnlinkTarget(safePath))) return;
      // A caller normally claimed a non-ready retention state already. If it
      // did not, never leave ready metadata pointing at deliberately purged bytes.
      if (tx)
        await tx.attachment.updateMany({
          where: {
            id: attachmentId,
            tenantId: this.tenantContext.getTenantId(),
            uploadState: 'ready',
          },
          data: { uploadState: 'recoverable' },
        });
      try {
        await fs.promises.unlink(safePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    });
  }

  private async assertRetentionUnlinkTarget(target: string): Promise<boolean> {
    const rootReal = await fs.promises.realpath(this.uploadsDir);
    const relative = path.relative(this.uploadsDir, target);
    let current = this.uploadsDir;
    const segments = relative.split(path.sep).filter(Boolean);
    for (const [index, segment] of segments.entries()) {
      current = path.join(current, segment);
      const isLeaf = index === segments.length - 1;
      let stat: fs.Stats;
      try {
        stat = await fs.promises.lstat(current);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        if (isLeaf) return false;
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_PATH_OUTSIDE_STORAGE',
          message: 'Retention purge path has a missing parent directory',
        });
      }
      if (stat.isSymbolicLink() || (isLeaf && !stat.isFile())) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_PATH_OUTSIDE_STORAGE',
          message: 'Retention purge path contains a link or non-file target',
        });
      }
      const currentReal = await fs.promises.realpath(current);
      if (
        currentReal !== rootReal &&
        !currentReal.startsWith(rootReal + path.sep)
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_PATH_OUTSIDE_STORAGE',
          message: 'Retention purge path escapes configured storage',
        });
      }
    }
    return true;
  }

  /**
   * Read binary back from disk for download. Returns null when the row exists
   * but the file is missing (could be for legacy metadata-only records).
   */
  async getBinary(
    attachmentId: string,
    actor: AuthUser,
  ): Promise<{ buffer: Buffer; fileName: string; mimeType: string } | null> {
    const att = await this.getAttachment(attachmentId, actor);
    if (this.prismaService.connectionEnabled) {
      const live = await this.prismaService.attachment.findFirst({ where: { id: attachmentId, tenantId: this.tenantContext.getTenantId() }, select: { piiErasureOperationId: true } });
      if (!live || live.piiErasureOperationId) throw new NotFoundException('Attachment unavailable');
    }
    if (att.entityType === 'proc_supplier_response') {
      const tenantId = this.tenantContext.getTenantId();
      const cleanEvidence = this.prismaService.connectionEnabled
        ? await this.prismaService.procSupplierResponseEvidenceArtifact.findFirst(
            {
              where: {
                tenantId,
                responseId: att.entityId,
                attachmentId: att.id,
                kind: 'uploaded_file',
                captureStatus: 'ready',
                securityStatus: 'structurally_validated',
                malwareScanStatus: 'clean',
              },
              select: { id: true, byteSize: true, byteHash: true },
            },
          )
        : null;
      if (!cleanEvidence) {
        throw new ForbiddenException(
          'Supplier evidence download requires a clean malware scan',
        );
      }
      if (cleanEvidence.byteSize === null || !cleanEvidence.byteHash) {
        throw new ForbiddenException(
          'Supplier evidence download requires immutable byte metadata',
        );
      }
      const verified = await this.readVerifiedEvidenceBinary({
        attachmentId: att.id,
        responseId: att.entityId,
        kind: 'uploaded_file',
        expectedSize: cleanEvidence.byteSize,
        expectedHash: cleanEvidence.byteHash,
      });
      return {
        buffer: verified.buffer,
        fileName: verified.fileName,
        mimeType: verified.mimeType,
      };
    }
    if (!att.storageKey) return null;
    const safePath = this.resolveWithinUploads(att.storageKey);
    if (!safePath) {
      this.logger.warn(
        `Blocked out-of-bounds attachment read for ${attachmentId} (storageKey outside uploadsDir)`,
      );
      return null;
    }
    if (!fs.existsSync(safePath)) return null;
    return {
      buffer: fs.readFileSync(safePath),
      fileName: att.fileName,
      mimeType: att.mimeType,
    };
  }

  /**
   * Internal evidence read with no cache or caller-supplied path. The durable
   * Attachment row, immutable evidence snapshots and on-disk bytes must all
   * agree before parsers or an external OCR provider can see the file.
   */
  async readVerifiedEvidenceBinary(input: {
    attachmentId: string;
    responseId: string;
    kind: 'email_attachment' | 'uploaded_file';
    expectedSize?: number;
    expectedHash?: string;
  }): Promise<VerifiedAttachmentBinary> {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prismaService.connectionEnabled) {
      throw new NotFoundException({
        code: 'SUPPLIER_EVIDENCE_STORAGE_UNAVAILABLE',
        message: 'Supplier evidence requires durable attachment storage',
      });
    }
    let attachment: Awaited<
      ReturnType<PrismaService['attachment']['findFirst']>
    >;
    if (input.kind === 'email_attachment') {
      const response = await this.prismaService.procSupplierResponse.findFirst({
        where: {
          id: input.responseId,
          tenantId,
          sourceKind: 'email',
          sourceAuthenticity: 'provider_observed',
        },
        select: {
          sourceThreadId: true,
          sourceMessageId: true,
        },
      });
      if (!response?.sourceThreadId || !response.sourceMessageId) {
        throw new NotFoundException({
          code: 'SUPPLIER_EVIDENCE_EMAIL_SOURCE_NOT_FOUND',
          message: 'Supplier response has no verified inbound email source',
        });
      }
      attachment = await this.prismaService.attachment.findFirst({
        where: {
          id: input.attachmentId,
          tenantId,
          entityType: 'sales_intake_message',
          entityId: response.sourceMessageId,
          uploadState: 'ready',
        },
      });
      const manifest =
        await this.prismaService.salesIntakeEmailAttachment.findFirst({
          where: {
            tenantId,
            threadId: response.sourceThreadId,
            messageId: response.sourceMessageId,
            attachmentId: input.attachmentId,
            status: 'stored',
          },
          select: {
            threadId: true,
            messageId: true,
            attachmentId: true,
            status: true,
            actualSize: true,
            contentHash: true,
          },
        });
      if (!attachment || !manifest) {
        throw new NotFoundException({
          code: 'SUPPLIER_EVIDENCE_ATTACHMENT_NOT_FOUND',
          message:
            'Stored inbound email attachment was not found on the response source message',
        });
      }
      if (
        manifest.actualSize !== attachment.fileSize ||
        !manifest.contentHash ||
        manifest.contentHash !== attachment.contentHash
      ) {
        throw new ConflictException({
          code: 'SUPPLIER_EVIDENCE_EMAIL_MANIFEST_MISMATCH',
          message:
            'Inbound email attachment does not match its immutable manifest',
        });
      }
    } else {
      attachment = await this.prismaService.attachment.findFirst({
        where: {
          id: input.attachmentId,
          tenantId,
          entityType: 'proc_supplier_response',
          entityId: input.responseId,
          uploadState: 'ready',
        },
      });
    }
    if (!attachment) {
      throw new NotFoundException({
        code: 'SUPPLIER_EVIDENCE_ATTACHMENT_NOT_FOUND',
        message:
          'Ready supplier-response attachment was not found in this tenant',
      });
    }
    return this.readStoredBinaryVerified(attachment, input);
  }

  /** Pin the reviewed upstream chain before native effects, in deterministic
   * parent-first order for the entire (at most ten-file) package. */
  async fenceInboundIntakeSources(attachmentIds: readonly string[], actor: AuthUser, tx: Prisma.TransactionClient): Promise<void> {
    const ids = [...new Set(attachmentIds)].sort();
    if (!ids.length) return;
    if (!this.emailConnectorAccess) throw new ForbiddenException('Mailbox authorization is unavailable');
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) throw new NotFoundException('Inbound source not found');
    const chain = () => tx.salesIntakeEmailAttachment.findMany({
      where: { tenantId, attachmentId: { in: ids }, status: 'stored' },
      select: { id: true, attachmentId: true, threadId: true, messageId: true },
      orderBy: { id: 'asc' },
    });
    const before = await chain();
    if (before.length !== ids.length) throw new NotFoundException('Ready inbound source chain not found');
    await this.emailConnectorAccess.fenceThreadAuthorityRows(actor, before.map(row => row.threadId), tx);
    await tx.$queryRaw(Prisma.sql`SELECT id FROM sales_intake_email_attachments WHERE "tenantId" = ${tenantId}
      AND id IN (${Prisma.join(before.map(row => Prisma.sql`${row.id}::uuid`))}) ORDER BY id FOR SHARE`);
    // Existing delete/retention takes FOR UPDATE before unlink: source bytes
    // cannot disappear between validation and the protected effect/receipt.
    await tx.$queryRaw(Prisma.sql`SELECT id FROM attachments WHERE "tenantId" = ${tenantId}
      AND id IN (${Prisma.join(ids.map(id => Prisma.sql`${id}::uuid`))}) ORDER BY id FOR SHARE`);
    if (JSON.stringify(await chain()) !== JSON.stringify(before))
      throw new ConflictException('Inbound source chain changed; review again');
  }

  /**
   * Client supplies only an attachment ID. Same-tenant message visibility,
   * ready manifest, provider provenance and exact bytes are all server-derived.
   */
  async readVerifiedInboundIntakeSource(
    attachmentId: string,
    actor: AuthUser,
    expected: IntakeExpectedBinary,
    tx?: Prisma.TransactionClient,
  ): Promise<VerifiedInboundIntakeSource> {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prismaService.connectionEnabled || actor.tenantId !== tenantId)
      throw new NotFoundException('Durable intake source is unavailable');
    if (!UUID_PATTERN.test(attachmentId))
      throw new BadRequestException('upstreamAttachmentId must be a UUID');
    if (tx) await this.fenceInboundIntakeSources([attachmentId], actor, tx);
    const manifest =
      await (tx ?? this.prismaService).salesIntakeEmailAttachment.findFirst({
        where: { tenantId, attachmentId, status: 'stored' },
      });
    if (!manifest)
      throw new NotFoundException(
        'Ready inbound attachment manifest not found',
      );
    await this.assertEntityAccess(
      'sales_intake_message',
      manifest.messageId,
      actor,
      'read',
      tx,
    );
    const message = await (tx ?? this.prismaService).salesIntakeMessage.findFirst({
      where: {
        id: manifest.messageId,
        threadId: manifest.threadId,
        direction: 'incoming',
        thread: { tenantId, sourceType: 'email' },
      },
      select: { id: true },
    });
    const attachment = await (tx ?? this.prismaService).attachment.findFirst({
      where: {
        id: attachmentId,
        tenantId,
        entityType: 'sales_intake_message',
        entityId: manifest.messageId,
        uploadState: 'ready',
      },
    });
    if (!message || !attachment)
      throw new NotFoundException(
        'Ready source bytes on the inbound message were not found',
      );
    if (
      !manifest.contentHash ||
      manifest.contentHash !== attachment.contentHash ||
      manifest.actualSize !== attachment.fileSize ||
      manifest.fileName !== attachment.fileName ||
      manifest.mimeType !== attachment.mimeType
    )
      throw new ConflictException({
        code: 'INTAKE_SOURCE_MANIFEST_MISMATCH',
        message: 'Inbound attachment does not match its immutable manifest',
      });
    this.assertIntakeMetadata(attachment, expected);
    const binary = this.readStoredBinaryVerified(
      attachment,
      { expectedSize: expected.fileSize, expectedHash: expected.contentHash },
      'INTAKE_SOURCE',
    );
    return {
      binary,
      provenance: {
        attachmentId,
        manifestId: manifest.id,
        threadId: manifest.threadId,
        messageId: manifest.messageId,
        provider: manifest.provider,
        connectorId: manifest.connectorId,
        providerMessageId: manifest.providerMessageId,
        providerAttachmentId: manifest.providerAttachmentId,
        providerPartPath: manifest.providerPartPath,
        rfcMessageId: manifest.rfcMessageId,
      },
    };
  }

  /** Terminal intake receipts require every original on its canonical entity. */
  async readVerifiedStoredIntakeSource(
    attachmentId: string,
    actor: AuthUser,
    expected: IntakeExpectedBinary,
    parents: ReadonlyArray<{
      entityType: 'sales_order' | 'purchase_order' | 'shipment';
      entityId: string;
    }>,
    tx?: Prisma.TransactionClient,
  ): Promise<VerifiedAttachmentBinary> {
    const tenantId = this.tenantContext.getTenantId();
    if (!this.prismaService.connectionEnabled || actor.tenantId !== tenantId)
      throw new NotFoundException('Durable intake source is unavailable');
    if (!UUID_PATTERN.test(attachmentId))
      throw new BadRequestException('attachmentId must be a UUID');
    const db = tx ?? this.prismaService;
    const attachment = await db.attachment.findFirst({
      where: { id: attachmentId, tenantId, uploadState: 'ready' },
    });
    const parent = attachment
      ? parents.find(
          (candidate) =>
            candidate.entityType === attachment.entityType &&
            candidate.entityId === attachment.entityId,
        )
      : undefined;
    if (!attachment || !parent)
      throw new NotFoundException(
        'Ready source attachment was not found on a canonical intake entity',
      );
    await this.assertEntityAccess(
      parent.entityType,
      parent.entityId,
      actor,
      'read',
      tx,
    );
    this.assertIntakeMetadata(attachment, expected);
    return this.readStoredBinaryVerified(
      attachment,
      { expectedSize: expected.fileSize, expectedHash: expected.contentHash },
      'INTAKE_SOURCE',
    );
  }

  private assertIntakeMetadata(
    attachment: Attachment,
    expected: IntakeExpectedBinary,
  ): void {
    if (
      attachment.fileName !== expected.fileName ||
      attachment.mimeType !== expected.mimeType ||
      attachment.fileSize !== expected.fileSize ||
      attachment.contentHash !== expected.contentHash
    )
      throw new ConflictException({
        code: 'INTAKE_SOURCE_METADATA_CHANGED',
        message:
          'Stored source metadata differs from the exact reviewed descriptor',
      });
  }

  /** Server-resolved document parent only. Portal authorization belongs to the publication service. */
  async readPublishedDocumentBinary(input: {
    tenantId: string; attachmentId: string; entityType: 'sales_order' | 'company'; entityId: string;
    expectedHash?: string; expectedSize?: number;
    reviewUnhashed?: boolean;
  }, actor?: AuthUser, tx?: Prisma.TransactionClient): Promise<VerifiedAttachmentBinary> {
    if (!this.prismaService.connectionEnabled || this.tenantContext.getTenantId() !== input.tenantId ||
        (actor && actor.tenantId !== input.tenantId)) throw new NotFoundException('Document file unavailable');
    const attachment = await (tx ?? this.prismaService).attachment.findFirst({ where: {
      id: input.attachmentId, tenantId: input.tenantId, entityType: input.entityType, entityId: input.entityId,
      uploadState: 'ready', piiErasureOperationId: null, retentionDeletionDigest: null,
    } });
    if (!attachment || attachment.mimeType !== 'application/pdf') throw new NotFoundException('Document file unavailable');
    if (actor) await this.assertEntityAccess(input.entityType, input.entityId, actor, 'read', tx);
    // Legacy ordinary uploads predate native hashes. Explicit preparation may
    // inspect them; subsequent access must match the publication's pinned hash.
    // Neither path changes attachment metadata, and existing hashes stay binding.
    const allowUnhashed = attachment.contentHash === null &&
      (Boolean(actor && input.reviewUnhashed) || Boolean(input.expectedHash && /^[a-f0-9]{64}$/.test(input.expectedHash)));
    const binary = this.readStoredBinaryVerified(attachment, input, 'DOCUMENT_ARTIFACT', allowUnhashed);
    if (binary.buffer.subarray(0, 5).toString('ascii') !== '%PDF-')
      throw new ConflictException({ code: 'DOCUMENT_ARTIFACT_INVALID', message: 'Document file is not a PDF' });
    return binary;
  }

  async assertDocumentParentRead(entityType: 'sales_order' | 'company', entityId: string, actor: AuthUser, tx?: Prisma.TransactionClient): Promise<void> {
    await this.assertEntityAccess(entityType, entityId, actor, 'read', tx);
  }

  private readStoredBinaryVerified(
    attachment: Attachment,
    input: { expectedSize?: number; expectedHash?: string },
    codePrefix = 'SUPPLIER_EVIDENCE',
    allowUnhashed = false,
  ): VerifiedAttachmentBinary {
    if (!attachment.storageKey || (!attachment.contentHash && !allowUnhashed)) {
      throw new ConflictException({
        code: `${codePrefix}_BINARY_INCOMPLETE`,
        message: 'Attachment has no durable path or content hash',
      });
    }
    const safePath = this.resolveWithinUploads(attachment.storageKey);
    if (!safePath) {
      throw new ConflictException({
        code: `${codePrefix}_PATH_OUTSIDE_STORAGE`,
        message: 'Attachment path is outside configured storage',
      });
    }

    let buffer: Buffer;
    try {
      const realRoot = fs.realpathSync(this.uploadsDir);
      const realFile = fs.realpathSync(safePath);
      if (realFile !== realRoot && !realFile.startsWith(realRoot + path.sep)) {
        throw new ConflictException({
          code: `${codePrefix}_PATH_OUTSIDE_STORAGE`,
          message: 'Attachment resolves outside configured storage',
        });
      }
      const stat = fs.statSync(safePath);
      if (!stat.isFile() || stat.size !== attachment.fileSize) {
        throw new ConflictException({
          code: `${codePrefix}_SIZE_MISMATCH`,
          message:
            'Stored supplier evidence size does not match its durable record',
        });
      }
      buffer = fs.readFileSync(safePath);
    } catch (error) {
      if (error instanceof ConflictException) throw error;
      throw new ConflictException({
        code: `${codePrefix}_BINARY_UNREADABLE`,
        message: 'Stored supplier evidence cannot be read',
      });
    }
    const actualHash = createHash('sha256').update(buffer).digest('hex');
    if (
      (attachment.contentHash !== null && actualHash !== attachment.contentHash) ||
      (input.expectedSize !== undefined &&
        input.expectedSize !== buffer.length) ||
      (input.expectedHash !== undefined && input.expectedHash !== actualHash)
    ) {
      throw new ConflictException({
        code: `${codePrefix}_HASH_MISMATCH`,
        message:
          'Stored supplier evidence bytes do not match immutable snapshots',
      });
    }
    return {
      attachmentId: attachment.id,
      tenantId: attachment.tenantId,
      entityType: attachment.entityType,
      entityId: attachment.entityId,
      fileName: attachment.fileName,
      fileSize: attachment.fileSize,
      mimeType: attachment.mimeType,
      contentHash: actualHash,
      uploadedByUserId: attachment.uploadedByUserId,
      buffer,
    };
  }

  async deleteAttachment(
    attachmentId: string,
    actor: AuthUser,
  ): Promise<{ ok: boolean }> {
    await this.ensureCache();
    const idx = this.attachments.findIndex((a) => a.id === attachmentId);
    if (idx < 0) throw new NotFoundException('Attachment not found');

    const removed = this.attachments[idx]!;
    await this.assertEntityAccess(
      removed.entityType,
      removed.entityId,
      actor,
      'write',
    );
    await this.assertNotPurchaseOrderReceiptEvidence(attachmentId);
    await this.assertNotExternalIntakeEvidence(attachmentId);

    // File-first makes EBUSY/EPERM retryable because row, quota and cache remain
    // untouched. If the following DB transaction fails, a retry accepts ENOENT
    // and completes the durable teardown.
    await this.withIntakeSourceUnlinkFence(attachmentId, async (tx) => {
      if (removed.storageKey) {
        const safePath = this.resolveWithinUploads(removed.storageKey);
        if (safePath) {
          try {
            fs.unlinkSync(safePath);
          } catch (err) {
            const code = (err as NodeJS.ErrnoException).code;
            if (code !== 'ENOENT') {
              throw err;
            }
          }
        } else {
          this.logger.warn(
            `Skipped out-of-bounds attachment unlink for ${attachmentId} (storageKey outside uploadsDir)`,
          );
        }
      }
      await this.deleteAttachmentAndReleaseQuota(removed, tx);
    });
    this.attachments.splice(idx, 1);

    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'attachment.deleted',
      entityType: removed.entityType,
      entityId: removed.entityId,
      entityLabel: removed.entityLabel,
      detail: { attachmentId, fileName: removed.fileName },
    });

    return { ok: true };
  }

  private async assertNotPurchaseOrderReceiptEvidence(
    attachmentId: string,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const model = this.prismaService.procPurchaseOrderReceiptImport;
    if (!model?.findFirst) return;
    const importEvidence = await model.findFirst({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        attachmentId,
      },
      select: { id: true, status: true },
    });
    if (!importEvidence) return;
    throw new ConflictException({
      code: 'PO_RECEIPT_EVIDENCE_IMMUTABLE',
      message:
        'A purchase-order receipt source workbook is immutable and cannot be deleted or purged',
      detail: { importId: importEvidence.id, status: importEvidence.status },
    });
  }

  private async assertNotExternalIntakeEvidence(
    attachmentId: string,
    tx?: Prisma.TransactionClient,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) return;
    const db = tx ?? this.prismaService;
    if (db.attachment?.findFirst) {
      const original = await db.attachment.findFirst({
        where: { id: attachmentId, tenantId: this.tenantContext.getTenantId() },
        include: { poBuyerOrders: { take: 1, select: { id: true } } },
      });
      if (original?.poBuyerOrders?.length)
        throw new ConflictException('Customer PO buyer evidence is retained with its resolution');
      if (original?.entityType === 'purchase_order' && original.sharedOperationKeyHash && db.procPurchaseOrder?.findFirst) {
        const po = await db.procPurchaseOrder.findFirst({ where: { id: original.entityId, tenantId: original.tenantId }, select: { externalSourceJson: true } });
        const files = (po?.externalSourceJson as { files?: Array<{ storageIdentity?: string }> } | null)?.files;
        if (files?.some(file => file.storageIdentity === original.sharedOperationKeyHash))
          throw new ConflictException({ code: 'INTAKE_SOURCE_EVIDENCE_IMMUTABLE', message: 'Canonical supplier original cannot be deleted or purged, including before terminal receipt' });
      }
    }
    const model = (tx ?? this.prismaService).externalIntakeSource;
    if (!model?.findFirst) return;
    const evidence = await model.findFirst({
      where: { tenantId: this.tenantContext.getTenantId(), attachmentId },
      select: { previewId: true },
    });
    if (evidence)
      throw new ConflictException({
        code: 'INTAKE_SOURCE_EVIDENCE_IMMUTABLE',
        message:
          'Applied external intake original files cannot be deleted or purged',
        detail: { previewId: evidence.previewId },
      });
  }

  private async withIntakeSourceUnlinkFence<T>(
    attachmentId: string,
    work: (tx?: Prisma.TransactionClient) => Promise<T>,
  ): Promise<T> {
    // Legacy isolated unit mocks have no intake delegate. Real generated Prisma
    // always has it; disconnected attachments cannot have durable intake rows.
    if (
      !this.prismaService.connectionEnabled ||
      !this.prismaService.externalIntakeSource?.findFirst
    )
      return work();
    return this.prismaService.$transaction(async (tx) => {
      const candidate = await tx.attachment.findFirst({ where: { id: attachmentId, tenantId: this.tenantContext.getTenantId() } });
      if (candidate?.entityType === 'activity' && UUID_PATTERN.test(candidate.entityId)) {
        await tx.$queryRaw`SELECT id FROM crm_activities WHERE id = ${candidate.entityId}::uuid AND "tenantId" = ${this.tenantContext.getTenantId()} FOR UPDATE`;
      }
      if (candidate && UUID_PATTERN.test(candidate.entityId)) {
        if (candidate.entityType === 'rfq') await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE id = ${candidate.entityId}::uuid AND "tenantId" = ${candidate.tenantId} FOR UPDATE`;
        if (candidate.entityType === 'quotation') await tx.$queryRaw`SELECT id FROM sales_quotations WHERE id = ${candidate.entityId}::uuid AND "tenantId" = ${candidate.tenantId} FOR UPDATE`;
        if (candidate.entityType === 'sales_intake_message') {
          await tx.$queryRaw`SELECT t.id FROM sales_intake_threads t JOIN sales_intake_messages m ON m."threadId" = t.id WHERE m.id = ${candidate.entityId}::uuid AND t."tenantId" = ${candidate.tenantId} FOR UPDATE OF t`;
          await tx.$queryRaw`SELECT id FROM sales_intake_messages WHERE id = ${candidate.entityId}::uuid FOR UPDATE`;
        }
      }
      const rows = await tx.$queryRaw<
        Array<{ id: string }>
      >`SELECT id FROM attachments WHERE id = ${attachmentId}::uuid AND "tenantId" = ${this.tenantContext.getTenantId()} FOR UPDATE`;
      if (!rows.length) throw new NotFoundException('Attachment not found');
      const live = await tx.attachment.findFirst({ where: { id: attachmentId, tenantId: this.tenantContext.getTenantId() } });
      if (!live || live.piiErasureOperationId) throw new ConflictException('Attachment erasure pending');
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
      await this.assertNotExternalIntakeEvidence(attachmentId, tx);
      return work(tx);
    });
  }

  private async cleanupStalePendingUploads(): Promise<void> {
    const now = new Date();
    const stale = await this.prismaService.attachment.findMany({
      where: {
        entityType: { not: 'sales_intake_message' },
        uploadState: { in: ['pending', 'cleanup'] },
        OR: [{ uploadLeaseUntil: null }, { uploadLeaseUntil: { lte: now } }],
      },
      orderBy: { uploadedAt: 'asc' },
      take: STALE_PENDING_CLEANUP_LIMIT,
    });

    for (const row of stale) {
      const cleanupToken = randomUUID();
      const claimed = await this.prismaService.attachment.updateMany({
        where: {
          id: row.id,
          entityType: { not: 'sales_intake_message' },
          uploadState: { in: ['pending', 'cleanup'] },
          OR: [{ uploadLeaseUntil: null }, { uploadLeaseUntil: { lte: now } }],
        },
        data: {
          uploadState: 'cleanup',
          uploadLeaseToken: cleanupToken,
          uploadLeaseUntil: new Date(Date.now() + UPLOAD_LEASE_MS),
        },
      });
      if (claimed.count !== 1) continue;

      let fileRemoved = true;
      if (row.storageKey) {
        const safePath = this.resolveWithinUploads(row.storageKey);
        if (safePath) {
          try {
            fs.unlinkSync(safePath);
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
              fileRemoved = false;
              this.logger.warn(
                `Deferred stale attachment cleanup for ${row.id}: ${error instanceof Error ? error.message : String(error)}`,
              );
            }
          }
        }
      }

      if (!fileRemoved) {
        await this.prismaService.attachment.updateMany({
          where: {
            id: row.id,
            entityType: { not: 'sales_intake_message' },
            uploadState: 'cleanup',
            uploadLeaseToken: cleanupToken,
          },
          data: {
            uploadState: 'pending',
            uploadLeaseToken: null,
            uploadLeaseUntil: new Date(0),
          },
        });
        continue;
      }

      try {
        await this.prismaService.$transaction(async (tx) => {
          const ownershipWhere = {
            id: row.id,
            tenantId: row.tenantId,
            entityType: { not: 'sales_intake_message' },
            uploadState: 'cleanup',
            uploadLeaseToken: cleanupToken,
          };
          if (row.sharedOperationKeyHash) {
            // Preserve the shared operation's original uploader and filename
            // as a metadata-only idempotency tombstone. Its binary was just
            // removed, so releasing quota here lets a later retry re-reserve
            // exactly once without losing the canonical source attribution.
            const recovered = await tx.attachment.updateMany({
              where: ownershipWhere,
              data: {
                uploadState: 'recoverable',
                uploadLeaseToken: null,
                uploadLeaseUntil: null,
              },
            });
            if (recovered.count !== 1) return;
          } else {
            const removed = await tx.attachment.deleteMany({
              where: ownershipWhere,
            });
            if (removed.count !== 1) return;
          }
          await tx.$executeRaw`
            UPDATE "tenants"
            SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(row.fileSize)})
            WHERE "id" = ${row.tenantId}::uuid
          `;
        });
      } catch (error) {
        this.logger.error(
          `Failed stale attachment DB cleanup for ${row.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
        await this.prismaService.attachment
          .updateMany({
            where: {
              id: row.id,
              entityType: { not: 'sales_intake_message' },
              uploadState: 'cleanup',
              uploadLeaseToken: cleanupToken,
            },
            data: {
              uploadState: 'pending',
              uploadLeaseToken: null,
              uploadLeaseUntil: new Date(0),
            },
          })
          .catch((resetError) =>
            this.logger.error(
              `Failed to reset stale attachment ${row.id} after cleanup failure: ${resetError instanceof Error ? resetError.message : String(resetError)}`,
            ),
          );
      }
    }
  }

  private async loadFromPrisma(): Promise<AttachmentRecord[]> {
    try {
      const rows = await this.prismaService.attachment.findMany({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          uploadState: 'ready',
        },
        orderBy: { uploadedAt: 'desc' },
      });

      return rows.map((row) => ({
        id: row.id,
        entityType: row.entityType as AttachmentEntityType,
        entityId: row.entityId,
        entityLabel: row.entityLabel,
        fileName: row.fileName,
        fileSize: row.fileSize,
        mimeType: row.mimeType,
        category: (row.category ?? 'other') as AttachmentCategory,
        notes: row.notes,
        uploadedBy: row.uploadedBy,
        uploadedByUserId: row.uploadedByUserId,
        uploadedAt: row.uploadedAt.toISOString(),
        storageKey: row.storageKey,
      }));
    } catch {
      return [];
    }
  }

  private async assertEntityAccess(
    entityType: AttachmentEntityType,
    entityId: string,
    actor: AuthUser,
    access: AttachmentAccess,
    tx?: Prisma.TransactionClient,
    trustedHistoricalOriginal = false,
  ): Promise<void> {
    if (entityType === 'sales_intake_message') {
      if (!this.emailConnectorAccess) {
        throw new ForbiddenException({
          code: 'EMAIL_CONNECTOR_ACCESS_UNAVAILABLE',
          message: 'Email attachment authorization is unavailable',
        });
      }
      await this.emailConnectorAccess.requireMessageCapability(
        actor,
        entityId,
        access === 'read' ? 'read' : 'manage',
        ...(tx ? [tx] as const : [] as const),
      );
      return;
    }
    const permission = ENTITY_PERMISSIONS[entityType]?.[access];
    if (!permission) {
      throw new ForbiddenException(
        `Attachments are not supported for entity type: ${entityType}`,
      );
    }
    const portalCanWriteRfq =
      entityType === 'rfq' &&
      access === 'write' &&
      !!actor.portalCompanyId &&
      actor.permissions.includes('portal.rfq_create');
    if (!actor.permissions.includes(permission) && !portalCanWriteRfq) {
      throw new ForbiddenException(`Missing permission: ${permission}`);
    }

    if (!UUID_PATTERN.test(entityId)) {
      throw new BadRequestException('entityId must be a UUID');
    }
    await this.assertEntityParent(entityType, entityId, actor, access, tx, trustedHistoricalOriginal);
  }

  private async assertEntityParent(
    entityType: AttachmentEntityType,
    entityId: string,
    actor: AuthUser,
    access: AttachmentAccess,
    tx?: Prisma.TransactionClient,
    trustedHistoricalOriginal = false,
  ): Promise<void> {
    if (!this.prismaService.connectionEnabled) {
      throw new NotFoundException('Attachment parent not found');
    }

    const db = tx ?? this.prismaService;
    const query = {
      where: { id: entityId, tenantId: this.tenantContext.getTenantId() },
      select: { id: true as const },
    };
    let parent: { id: string } | null;
    switch (entityType) {
      case 'rfq': {
        const where: Prisma.SalesRfqWhereInput = actor.portalCompanyId
          ? { ...query.where, ...livePortalRfqWhere(query.where.tenantId, actor.portalCompanyId) }
          : query.where;
        parent = await db.salesRfq.findFirst({ where, select: query.select });
        break;
      }
      case 'quotation':
        parent = await db.salesQuotation.findFirst(query);
        break;
      case 'sales_order': {
        const order = await db.salesOrder.findFirst({ where: query.where, select: { id: true, origin: true, status: true } });
        if (order && access === 'write' && !trustedHistoricalOriginal) assertOperationalSalesOrder(order);
        parent = order;
        break;
      }
      case 'purchase_order': {
        const order = await db.procPurchaseOrder.findFirst({ where: query.where,
          select: { id: true, origin: true, status: true, supplierCompany: { select: { managerUserId: true } } } });
        if (order && access === 'write' && !trustedHistoricalOriginal) assertOperationalPurchaseOrder(order);
        if (order?.supplierCompany && !CompaniesService.isVisibleTo(order.supplierCompany, actor))
          throw new NotFoundException('Attachment parent not found');
        parent = order;
        break;
      }
      case 'direct_trade_record': {
        // A voided record is kept as evidence, so its document set must stop
        // changing the moment it is voided (BUG-188).
        const record = await db.procDirectTradeRecord.findFirst({
          where: query.where,
          select: { id: true, status: true },
        });
        if (record && access === 'write' && record.status === 'voided') {
          throw new ConflictException(
            'Direct trade record is voided and its documents are read-only',
          );
        }
        parent = record ? { id: record.id } : null;
        break;
      }
      case 'shipment':
        parent = await db.logShipment.findFirst(query);
        break;
      case 'claim':
        parent = await db.claim.findFirst(query);
        break;
      case 'return':
        parent = await db.returnRequest.findFirst(query);
        break;
      case 'company':
        parent = await db.crmCompany.findFirst({
          where: {
            ...query.where,
            ...(this.hasRestrictedCompanyVisibility(actor)
              ? { managerUserId: actor.id }
              : {}),
          },
          select: query.select,
        });
        break;
      case 'product':
        parent = await db.catalogProduct.findFirst(query);
        break;
      case 'activity':
        parent = await db.crmActivity.findFirst({
          where: {
            ...query.where,
            ...(this.hasRestrictedCompanyVisibility(actor)
              ? {
                  company: {
                    tenantId: this.tenantContext.getTenantId(),
                    managerUserId: actor.id,
                  },
                }
              : {}),
          },
          select: query.select,
        });
        break;
      case 'contract': {
        // A contract belongs to its company: visible exactly when the
        // company is visible to the actor (D5), the same rule
        // ContractsService.get applies, and answered the same way — a
        // contract whose company the actor cannot see is a missing parent,
        // not a permission error. Like a voided direct trade record, a
        // voided contract's evidence stops changing the moment it is voided
        // (D4).
        const contract = await db.crmContract.findFirst({
          where: query.where,
          select: { id: true, status: true, companyId: true },
        });
        if (!contract) {
          parent = null;
          break;
        }
        const company = await db.crmCompany.findFirst({
          where: {
            id: contract.companyId,
            tenantId: this.tenantContext.getTenantId(),
          },
          select: { managerUserId: true },
        });
        if (!company || !CompaniesService.isVisibleTo(company, actor)) {
          parent = null;
          break;
        }
        if (access === 'write' && contract.status === 'voided') {
          throw new ConflictException(
            'Contract is voided and its documents are read-only',
          );
        }
        parent = { id: contract.id };
        break;
      }
      case 'sales_intake_message':
        parent = await db.salesIntakeMessage.findFirst({
          where: {
            id: entityId,
            thread: { tenantId: this.tenantContext.getTenantId() },
          },
          select: { id: true },
        });
        break;
      case 'proc_supplier_response':
        parent = await db.procSupplierResponse.findFirst(query);
        break;
    }
    if (!parent) {
      throw new NotFoundException('Attachment parent not found');
    }
  }

  private hasRestrictedCompanyVisibility(actor: AuthUser): boolean {
    const restricted = new Set(['sales_manager', 'technologist']);
    const fullAccess = new Set([
      'system_admin',
      'director',
      'commercial_director',
    ]);
    const roles = actor.roles ?? [];
    return (
      roles.some((role) => restricted.has(role)) &&
      !roles.some((role) => fullAccess.has(role))
    );
  }

  private resolveEntityUploadDir(
    tenantId: string,
    entityType: AttachmentEntityType,
    entityId: string,
  ): string {
    const attachmentsRoot = path.resolve(this.uploadsDir, 'attachments');
    const tenantRoot = this.resolveWithinRoot(
      attachmentsRoot,
      path.resolve(attachmentsRoot, tenantId),
    );
    const entityRoot = path.resolve(tenantRoot, entityType, entityId);
    return this.resolveWithinRoot(tenantRoot, entityRoot);
  }

  private resolveWithinRoot(root: string, candidate: string): string {
    const resolvedRoot = path.resolve(root);
    const resolvedCandidate = path.resolve(candidate);
    if (
      resolvedCandidate === resolvedRoot ||
      !resolvedCandidate.startsWith(`${resolvedRoot}${path.sep}`)
    ) {
      throw new BadRequestException('Attachment storage path is invalid');
    }
    return resolvedCandidate;
  }

  private async findPersistedUpload(
    operation: AttachmentUploadOperation,
    actor: AuthUser,
  ): Promise<PersistedAttachmentUpload | null> {
    if (!this.prismaService.connectionEnabled) return null;
    const row = await this.prismaService.attachment.findFirst({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        ...(operation.sharedOperationKeyHash
          ? { sharedOperationKeyHash: operation.sharedOperationKeyHash }
          : {
              uploadedByUserId: actor.id,
              operationKeyHash: operation.keyHash,
            }),
      },
    });
    if (!row) return null;
    if (row.operationRequestHash !== operation.requestHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message:
          'Idempotency-Key was already used for a different attachment upload',
        suggestedActions: [
          'use_a_new_idempotency_key',
          'retry_the_original_request',
        ],
      });
    }
    if (row.contentHash !== operation.contentHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'Attachment content hash does not match the keyed operation',
        suggestedActions: ['use_a_new_idempotency_key'],
      });
    }
    return {
      // A recovered row is only an idempotency tombstone: its bytes and quota
      // reservation were released, but its original attribution is retained.
      // cleanup remains transient GC ownership and must stay in-progress.
      state:
        row.uploadState === 'ready'
          ? 'ready'
          : row.uploadState === 'recoverable'
            ? 'recoverable'
            : 'pending',
      leaseToken: row.uploadLeaseToken,
      leaseUntil: row.uploadLeaseUntil,
      record: {
        id: row.id,
        entityType: row.entityType as AttachmentEntityType,
        entityId: row.entityId,
        entityLabel: row.entityLabel,
        fileName: row.fileName,
        fileSize: row.fileSize,
        mimeType: row.mimeType,
        category: (row.category ?? 'other') as AttachmentCategory,
        notes: row.notes,
        uploadedBy: row.uploadedBy,
        uploadedByUserId: row.uploadedByUserId,
        uploadedAt: row.uploadedAt.toISOString(),
        storageKey: row.storageKey,
      },
    };
  }

  private rememberAttachment(record: AttachmentRecord): AttachmentRecord {
    if (!this.attachments.some((attachment) => attachment.id === record.id)) {
      this.attachments.push(record);
    }
    return record;
  }

  private async rememberReadyUpload(
    record: AttachmentRecord,
  ): Promise<AttachmentRecord> {
    await this.notifyStorageQuotaThreshold();
    return this.rememberAttachment(record);
  }

  private async notifyStorageQuotaThreshold(): Promise<void> {
    if (!this.storageQuota) return;
    await this.storageQuota
      .notifyIfNearQuota()
      .catch((error) =>
        this.logger.error(
          `Failed to evaluate storage quota alert: ${error instanceof Error ? error.message : String(error)}`,
        ),
      );
  }

  private isUniqueViolation(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002',
    );
  }

  private async completeKeyedUpload(
    record: AttachmentRecord,
    file: Express.Multer.File,
    actor: AuthUser,
    operation: AttachmentUploadOperation,
    dir: string,
    storagePath: string,
  ): Promise<AttachmentRecord> {
    const leaseToken = randomUUID();
    let ownedRecord = record;
    let preserveRecoveredAttribution = operation.sourceContract === 'supplier_po_original' || operation.sourceContract === 'inbound_shipment_original';
    let existing = await this.findPersistedUpload(operation, actor);

    if (!existing) {
      try {
        await this.persistAttachmentAndReserveQuota(
          record,
          operation,
          leaseToken,
        );
      } catch (error) {
        if (!this.isUniqueViolation(error)) throw error;
        existing = await this.findPersistedUpload(operation, actor);
        if (!existing) throw error;
      }
    }

    if (existing?.state === 'ready') {
      await this.reconcileReadyBinary(
        existing.record,
        record,
        file,
        operation,
        dir,
        storagePath,
      );
      return this.rememberReadyUpload(existing.record);
    }

    if (existing?.state === 'pending') {
      const claimed = await this.claimPendingUpload(
        existing,
        operation,
        leaseToken,
      );
      if (!claimed) {
        const winner = await this.findPersistedUpload(operation, actor);
        if (winner?.state === 'ready') {
          await this.reconcileReadyBinary(
            winner.record,
            record,
            file,
            operation,
            dir,
            storagePath,
          );
          return this.rememberReadyUpload(winner.record);
        }
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_IN_PROGRESS',
          message: 'Attachment upload is being repaired by another request',
        });
      }
      ownedRecord = existing.record;
    }

    if (existing?.state === 'recoverable') {
      const claimed = await this.claimRecoverableUpload(
        existing,
        operation,
        leaseToken,
      );
      if (!claimed) {
        const winner = await this.findPersistedUpload(operation, actor);
        if (winner?.state === 'ready') {
          await this.reconcileReadyBinary(
            winner.record,
            record,
            file,
            operation,
            dir,
            storagePath,
          );
          return this.rememberReadyUpload(winner.record);
        }
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_IN_PROGRESS',
          message: 'Attachment upload is being repaired by another request',
        });
      }
      ownedRecord = existing.record;
      preserveRecoveredAttribution = true;
    }

    try {
      this.reconcileKeyedBinary(
        ownedRecord,
        record,
        file,
        operation,
        dir,
        storagePath,
      );
      const markedReady = await this.markKeyedUploadReady(
        ownedRecord,
        operation,
        leaseToken,
      );
      if (!markedReady) {
        const winner = await this.findPersistedUpload(operation, actor);
        if (winner?.state !== 'ready') {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_IN_PROGRESS',
            message: 'Attachment upload ownership changed during completion',
          });
        }
        await this.reconcileReadyBinary(
          winner.record,
          record,
          file,
          operation,
          dir,
          storagePath,
        );
        return this.rememberReadyUpload(winner.record);
      }
    } catch (error) {
      const rolledBack = await this.rollbackOwnedKeyedUpload(
        ownedRecord,
        operation,
        leaseToken,
        preserveRecoveredAttribution,
      );
      if (!rolledBack) {
        const winner = await this.findPersistedUpload(operation, actor);
        if (winner?.state === 'ready') {
          await this.reconcileReadyBinary(
            winner.record,
            record,
            file,
            operation,
            dir,
            storagePath,
          );
          return this.rememberReadyUpload(winner.record);
        }
      }
      throw error;
    }

    const completed = await this.rememberReadyUpload(ownedRecord);
    void this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'attachment.uploaded',
      entityType: completed.entityType,
      entityId: completed.entityId,
      entityLabel: completed.entityLabel ?? undefined,
      detail: {
        attachmentId: completed.id,
        fileName: completed.fileName,
        fileSize: completed.fileSize,
      },
    });
    return completed;
  }

  private async persistAttachmentAndReserveQuota(
    record: AttachmentRecord,
    operation?: AttachmentUploadOperation,
    leaseToken?: string,
    ordinaryContentHash?: string,
    portalCompanyId?: string | null,
  ): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    await this.prismaService.$transaction(async (tx) => {
      await operation?.authorizeInTransaction?.(tx);
      if (record.entityType === 'rfq' && portalCompanyId) {
        // Same RFQ row fence as participant correction. If a correction wins,
        // rollback quota/metadata and let the normal upload failure remove bytes.
        await tx.$queryRaw`SELECT id FROM sales_rfqs WHERE id = ${record.entityId}::uuid AND "tenantId" = ${tenantId} FOR SHARE`;
        const authorized = await tx.salesRfq.findFirst({
          where: { id: record.entityId, ...livePortalRfqWhere(tenantId, portalCompanyId) },
          select: { id: true },
        });
        if (!authorized) throw new NotFoundException('RFQ not found');
      }
      if (record.storageKey) {
        // Keep the parent-before-storage lock order used by erasure/row guards.
        if (record.entityType === 'activity') {
          await tx.$queryRaw`SELECT id FROM crm_activities WHERE id::text = ${record.entityId} AND "tenantId" = ${tenantId} FOR UPDATE`;
        }
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
        // Keyed uploads reserve pending metadata before writing bytes; they are
        // validated under this same fence when transitioning to ready below.
        if (!operation) {
          let stored: fs.Stats;
          try { stored = fs.statSync(record.storageKey); }
          catch { throw new ConflictException('File missing from storage'); }
          if (!stored.isFile() || stored.size !== record.fileSize) throw new ConflictException('File changed in storage');
        }
      }
      await tx.attachment.create({
        data: this.attachmentCreateData(record, operation, leaseToken, ordinaryContentHash),
      });
      const reserved = await tx.$executeRaw`
        UPDATE "tenants"
        SET "storageUsedBytes" = "storageUsedBytes" + ${BigInt(record.fileSize)}
        WHERE "id" = ${tenantId}::uuid
          AND "storageUsedBytes" + ${BigInt(record.fileSize)} <= "storageQuotaBytes"
      `;
      if (reserved !== 1) {
        throw new BadRequestException(
          'Storage quota exceeded. Free up space or contact support.',
        );
      }
    });
  }

  private async claimPendingUpload(
    existing: PersistedAttachmentUpload,
    operation: AttachmentUploadOperation,
    leaseToken: string,
  ): Promise<boolean> {
    const claimed = await this.prismaService.$transaction(async (tx) => {
      await operation.authorizeInTransaction?.(tx);
      return tx.attachment.updateMany({
      where: {
        id: existing.record.id,
        ...this.keyedUploadIdentityWhere(
          operation,
          existing.record.uploadedByUserId,
        ),
        uploadState: 'pending',
        uploadLeaseToken: existing.leaseToken,
        OR: [
          { uploadLeaseUntil: null },
          { uploadLeaseUntil: { lte: new Date() } },
        ],
      },
      data: {
        uploadLeaseToken: leaseToken,
        uploadLeaseUntil: new Date(Date.now() + UPLOAD_LEASE_MS),
      },
      });
    });
    return claimed.count === 1;
  }

  private async claimRecoverableUpload(
    existing: PersistedAttachmentUpload,
    operation: AttachmentUploadOperation,
    leaseToken: string,
  ): Promise<boolean> {
    const tenantId = this.tenantContext.getTenantId();
    return this.prismaService.$transaction(async (tx) => {
      await operation.authorizeInTransaction?.(tx);
      const claimed = await tx.attachment.updateMany({
        where: {
          id: existing.record.id,
          ...this.keyedUploadIdentityWhere(
            operation,
            existing.record.uploadedByUserId,
            tenantId,
          ),
          uploadState: 'recoverable',
          uploadLeaseToken: null,
        },
        data: {
          uploadState: 'pending',
          uploadLeaseToken: leaseToken,
          uploadLeaseUntil: new Date(Date.now() + UPLOAD_LEASE_MS),
        },
      });
      if (claimed.count !== 1) return false;

      const reserved = await tx.$executeRaw`
        UPDATE "tenants"
        SET "storageUsedBytes" = "storageUsedBytes" + ${BigInt(existing.record.fileSize)}
        WHERE "id" = ${tenantId}::uuid
          AND "storageUsedBytes" + ${BigInt(existing.record.fileSize)} <= "storageQuotaBytes"
      `;
      if (reserved !== 1) {
        throw new BadRequestException(
          'Storage quota exceeded. Free up space or contact support.',
        );
      }
      return true;
    });
  }

  private async markKeyedUploadReady(
    record: AttachmentRecord,
    operation: AttachmentUploadOperation,
    leaseToken: string,
  ): Promise<boolean> {
    const marked = await this.prismaService.$transaction(async (tx) => {
      await operation.authorizeInTransaction?.(tx);
      if (record.entityType === 'activity') {
        const tenantId = this.tenantContext.getTenantId();
        await tx.$queryRaw`SELECT id FROM crm_activities WHERE id::text = ${record.entityId} AND "tenantId" = ${tenantId} FOR UPDATE`;
      }
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
      if (!record.storageKey || !this.fileMatches(record.storageKey, record.fileSize, operation.contentHash)) {
        throw new ConflictException('File missing or changed in storage');
      }
      return tx.attachment.updateMany({
      where: {
        id: record.id,
        ...this.keyedUploadIdentityWhere(operation, record.uploadedByUserId),
        uploadState: 'pending',
        uploadLeaseToken: leaseToken,
      },
      data: {
        uploadState: 'ready',
        uploadLeaseToken: null,
        uploadLeaseUntil: null,
      },
      });
    });
    return marked.count === 1;
  }

  private async rollbackOwnedKeyedUpload(
    record: AttachmentRecord,
    operation: AttachmentUploadOperation,
    leaseToken: string,
    preserveRecoveredAttribution = false,
  ): Promise<boolean> {
    const tenantId = this.tenantContext.getTenantId();
    const ownershipWhere = {
      id: record.id,
      ...this.keyedUploadIdentityWhere(
        operation,
        record.uploadedByUserId,
        tenantId,
      ),
      uploadState: 'pending',
      uploadLeaseToken: leaseToken,
    };

    if (preserveRecoveredAttribution) {
      // Prevent a concurrent retry from writing bytes that this rollback deletes.
      const claimedForCleanup = await this.prismaService.attachment.updateMany({
        where: ownershipWhere,
        data: {
          uploadState: 'cleanup',
          // Startup cleanup can reclaim an interrupted cleanup immediately.
          uploadLeaseUntil: new Date(0),
        },
      });
      if (claimedForCleanup.count !== 1) return false;

      const cleanupWhere = {
        id: record.id,
        ...this.keyedUploadIdentityWhere(
          operation,
          record.uploadedByUserId,
          tenantId,
        ),
        uploadState: 'cleanup',
        uploadLeaseToken: leaseToken,
      };
      const retryWithReservation = async () => {
        try {
          await this.prismaService.attachment.updateMany({
            where: cleanupWhere,
            data: {
              uploadState: 'pending',
              uploadLeaseToken: null,
              uploadLeaseUntil: new Date(0),
            },
          });
        } catch {
          // The expired cleanup row remains charged for startup recovery.
        }
      };

      const safePath = record.storageKey
        ? this.resolveWithinUploads(record.storageKey)
        : null;
      if (record.storageKey && !safePath) {
        this.logger.warn(
          `Deferred recovered attachment cleanup for ${record.id}: stored path is outside approved storage`,
        );
        await retryWithReservation();
        return true;
      }
      if (safePath) {
        try {
          fs.unlinkSync(safePath);
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
            this.logger.warn(
              `Deferred recovered attachment cleanup for ${record.id}: ${error instanceof Error ? error.message : String(error)}`,
            );
            await retryWithReservation();
            return true;
          }
        }
      }

      try {
        return await this.prismaService.$transaction(async (tx) => {
          const recovered = await tx.attachment.updateMany({
            where: cleanupWhere,
            data: {
              uploadState: 'recoverable',
              uploadLeaseToken: null,
              uploadLeaseUntil: null,
            },
          });
          if (recovered.count !== 1) return false;
          await tx.$executeRaw`
            UPDATE "tenants"
            SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(record.fileSize)})
            WHERE "id" = ${tenantId}::uuid
          `;
          return true;
        });
      } catch (error) {
        // Bytes are gone but quota is still reserved. Prefer a retryable
        // pending row; if the DB remains unavailable, leave cleanup ownership
        // expired so startup cleanup can finalize it without charging twice.
        this.logger.warn(
          `Deferred recovered attachment finalization for ${record.id}: ${error instanceof Error ? error.message : String(error)}`,
        );
        await retryWithReservation();
        return true;
      }
    }

    return this.prismaService.$transaction(async (tx) => {
      const removed = await tx.attachment.deleteMany({ where: ownershipWhere });
      if (removed.count !== 1) return false;
      await tx.$executeRaw`
        UPDATE "tenants"
        SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(record.fileSize)})
        WHERE "id" = ${tenantId}::uuid
      `;
      return true;
    });
  }

  private async deleteAttachmentAndReleaseQuota(
    record: AttachmentRecord,
    transaction?: Prisma.TransactionClient,
  ): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    const remove = async (tx: Prisma.TransactionClient) => {
      const removed = await tx.attachment.deleteMany({
        where: { id: record.id, tenantId },
      });
      if (removed.count !== 1) {
        throw new NotFoundException('Attachment not found');
      }
      await tx.$executeRaw`
        UPDATE "tenants"
        SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(record.fileSize)})
        WHERE "id" = ${tenantId}::uuid
      `;
    };
    if (transaction) await remove(transaction);
    else await this.prismaService.$transaction(remove);
  }

  private keyedUploadIdentityWhere(
    operation: AttachmentUploadOperation,
    uploadedByUserId: string,
    tenantId = this.tenantContext.getTenantId(),
  ): Record<string, string> {
    return operation.sharedOperationKeyHash
      ? { tenantId, sharedOperationKeyHash: operation.sharedOperationKeyHash }
      : { tenantId, uploadedByUserId, operationKeyHash: operation.keyHash };
  }

  private async reconcileReadyBinary(
    existing: AttachmentRecord, expected: AttachmentRecord, file: Express.Multer.File,
    operation: AttachmentUploadOperation, dir: string, storagePath: string,
  ): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    await this.prismaService.$transaction(async tx => {
      await operation.authorizeInTransaction?.(tx);
      if (existing.entityType === 'activity') {
        await tx.$queryRaw`SELECT id FROM crm_activities WHERE id::text = ${existing.entityId} AND "tenantId" = ${tenantId} FOR UPDATE`;
      }
      await tx.$queryRaw`SELECT id FROM attachments WHERE id = ${existing.id}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended('pii-file-storage-identities', 0))`;
      const current = await tx.attachment.findFirst({ where: { id: existing.id, tenantId } });
      if (!current || current.uploadState !== 'ready' || current.piiErasureOperationId
        || current.storageKey !== existing.storageKey) throw new ConflictException('Attachment is no longer ready');
      this.reconcileKeyedBinary(existing, expected, file, operation, dir, storagePath);
    });
  }

  private reconcileKeyedBinary(
    existing: AttachmentRecord,
    expected: AttachmentRecord,
    file: Express.Multer.File,
    operation: AttachmentUploadOperation,
    dir: string,
    storagePath: string,
  ): void {
    if (
      existing.entityType !== expected.entityType ||
      existing.entityId !== expected.entityId ||
      existing.storageKey !== storagePath
    ) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'Attachment upload operation points to a different entity',
        suggestedActions: ['use_a_new_idempotency_key'],
      });
    }
    const suppliedHash = createHash('sha256').update(file.buffer).digest('hex');
    if (suppliedHash !== operation.contentHash) {
      throw new ConflictException({
        code: 'IDEMPOTENCY_KEY_REUSED',
        message: 'Retry file content does not match the keyed upload',
      });
    }
    if (this.fileMatches(storagePath, file.size, operation.contentHash)) return;

    fs.mkdirSync(dir, { recursive: true });
    this.writeFileAtomically(dir, storagePath, file.buffer);
    if (!this.fileMatches(storagePath, file.size, operation.contentHash)) {
      throw new ConflictException('Attachment file repair verification failed');
    }
  }

  private fileMatches(
    storagePath: string,
    expectedSize: number,
    expectedHash: string,
  ): boolean {
    if (!fs.existsSync(storagePath)) return false;
    try {
      if (fs.statSync(storagePath).size !== expectedSize) return false;
      const hash = createHash('sha256')
        .update(fs.readFileSync(storagePath))
        .digest('hex');
      return hash === expectedHash;
    } catch {
      return false;
    }
  }

  private writeFileAtomically(
    dir: string,
    storagePath: string,
    buffer: Buffer,
  ): void {
    const temporaryPath = this.resolveWithinRoot(
      dir,
      path.resolve(dir, `.${path.basename(storagePath)}.${randomUUID()}.tmp`),
    );
    try {
      fs.writeFileSync(temporaryPath, buffer);
      fs.renameSync(temporaryPath, storagePath);
    } catch (err) {
      try {
        fs.unlinkSync(temporaryPath);
      } catch (cleanupErr) {
        if ((cleanupErr as NodeJS.ErrnoException).code !== 'ENOENT') {
          this.logger.error(
            `Failed to clean temporary attachment file: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`,
          );
        }
      }
      throw err;
    }
  }

  private unlinkAfterFailedCreate(
    storagePath: string,
    attachmentId: string,
  ): void {
    try {
      fs.unlinkSync(storagePath);
    } catch (cleanupErr) {
      if ((cleanupErr as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.error(
          `Failed to clean up attachment file ${attachmentId}: ${cleanupErr instanceof Error ? cleanupErr.message : String(cleanupErr)}`,
        );
      }
    }
  }

  private attachmentCreateData(
    record: AttachmentRecord,
    operation?: AttachmentUploadOperation,
    leaseToken?: string,
    ordinaryContentHash?: string,
  ) {
    return {
      id: record.id,
      tenantId: this.tenantContext.getTenantId(),
      entityType: record.entityType,
      entityId: record.entityId,
      entityLabel: record.entityLabel,
      fileName: record.fileName,
      fileSize: record.fileSize,
      mimeType: record.mimeType,
      category: record.category,
      notes: record.notes,
      uploadedBy: record.uploadedBy,
      uploadedByUserId: record.uploadedByUserId,
      storageKey: record.storageKey,
      operationKeyHash: operation?.keyHash ?? null,
      sharedOperationKeyHash: operation?.sharedOperationKeyHash ?? null,
      operationRequestHash: operation?.requestHash ?? null,
      contentHash: operation?.contentHash ?? ordinaryContentHash ?? null,
      uploadState: operation ? 'pending' : 'ready',
      uploadLeaseToken: operation ? (leaseToken ?? null) : null,
      uploadLeaseUntil: operation
        ? new Date(Date.now() + UPLOAD_LEASE_MS)
        : null,
    };
  }
}
