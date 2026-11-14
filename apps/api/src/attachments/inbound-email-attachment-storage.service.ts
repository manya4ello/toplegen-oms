import { createHash, randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { validateInboundEmailAttachmentForStorage } from '../common/inbound-email-attachment-admission';
import { RemoteLegacyWordParser } from '../common/legacy-word-worker.client';
import {
  SUPPLIER_EVIDENCE_MAX_FILE_BYTES,
  SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES,
} from '../procurement/supplier-response-evidence.types';

const LEASE_MS = 60_000;
const CLEANUP_LIMIT = 100;

export interface StoreInboundEmailAttachmentInput {
  manifestId: string;
  manifestLeaseToken: string;
  threadId: string;
  messageId: string;
  providerIdentity: string;
  fileName: string;
  mimeType: string;
  buffer: Buffer;
  ownerUserId: string;
  uploadedBy: string;
}

export interface StoredInboundEmailAttachment {
  attachmentId: string;
  fileSize: number;
  contentHash: string;
  replayed: boolean;
}

interface AttachmentClaim {
  id: string;
  storageKey: string;
  fileSize: number;
  contentHash: string;
  uploadState: string;
  uploadLeaseToken: string | null;
  uploadLeaseUntil: Date | null;
  operationRequestHash: string | null;
  created: boolean;
}

@Injectable()
export class InboundEmailAttachmentStorageService implements OnModuleInit {
  private readonly logger = new Logger(
    InboundEmailAttachmentStorageService.name,
  );
  private readonly uploadsRoot = path.resolve(
    process.env.UPLOADS_DIR || path.join(process.cwd(), 'uploads'),
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    @Optional() private readonly wordParser?: RemoteLegacyWordParser,
  ) {}

  async onModuleInit(): Promise<void> {
    if (!(await this.prisma.connectIfConfigured())) return;
    await this.cleanupStaleRows();
  }

  async storeAndFinalize(
    input: StoreInboundEmailAttachmentInput,
  ): Promise<StoredInboundEmailAttachment> {
    if (input.buffer.length <= 0) {
      throw new BadRequestException({
        code: 'EMAIL_ATTACHMENT_EMPTY',
        message: 'Inbound email attachment is empty',
      });
    }
    if (input.buffer.length > SUPPLIER_EVIDENCE_MAX_FILE_BYTES) {
      throw new BadRequestException({
        code: 'SUPPLIER_EVIDENCE_FILE_SIZE_LIMIT',
        message: `Supplier evidence file cannot exceed ${SUPPLIER_EVIDENCE_MAX_FILE_BYTES} bytes`,
      });
    }
    // Bound allocation first, then own bytes before any asynchronous work.
    input = { ...input, buffer: Buffer.from(input.buffer) };
    await validateInboundEmailAttachmentForStorage(
      input.fileName,
      input.mimeType,
      input.buffer,
      this.wordParser,
    );

    const tenantId = this.tenantContext.getTenantId();
    const contentHash = createHash('sha256').update(input.buffer).digest('hex');
    const inboundEmailOperationKeyHash = createHash('sha256')
      .update(`inbound-email:v2:${tenantId}:${input.providerIdentity}`)
      .digest('hex');
    const operationRequestHash = createHash('sha256')
      .update(
        JSON.stringify({
          messageId: input.messageId,
          fileName: input.fileName.slice(0, 255),
          mimeType: input.mimeType.toLowerCase(),
          fileSize: input.buffer.length,
          contentHash,
        }),
      )
      .digest('hex');
    const dir = path.resolve(
      this.uploadsRoot,
      'attachments',
      tenantId,
      'sales_intake_message',
      input.messageId,
    );
    const storageKey = path.resolve(
      dir,
      `operation-${inboundEmailOperationKeyHash}.upload`,
    );
    const storageLeaseToken = randomUUID();
    this.assertLexicallyContained(storageKey);

    const claim = await this.claimAttachment({
      ...input,
      tenantId,
      contentHash,
      inboundEmailOperationKeyHash,
      operationRequestHash,
      storageKey,
      storageLeaseToken,
    });
    if (claim.uploadState === 'ready') {
      return {
        attachmentId: claim.id,
        fileSize: claim.fileSize,
        contentHash: claim.contentHash,
        replayed: true,
      };
    }

    try {
      this.writeAtomically(dir, storageKey, input.buffer);
      await this.finalizeDatabase({
        ...input,
        tenantId,
        attachmentId: claim.id,
        contentHash,
        storageLeaseToken,
      });
      return {
        attachmentId: claim.id,
        fileSize: input.buffer.length,
        contentHash,
        replayed: !claim.created,
      };
    } catch (error) {
      await this.cleanupClaim(claim, storageLeaseToken).catch((cleanupError) =>
        this.logger.warn(
          `Deferred cleanup for ${claim.id}: ${this.errorMessage(cleanupError)}`,
        ),
      );
      throw error;
    }
  }

  private async claimAttachment(
    input: StoreInboundEmailAttachmentInput & {
      tenantId: string;
      contentHash: string;
      inboundEmailOperationKeyHash: string;
      operationRequestHash: string;
      storageKey: string;
      storageLeaseToken: string;
    },
  ): Promise<AttachmentClaim> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        await this.lockParent(
          tx,
          input.tenantId,
          input.threadId,
          input.messageId,
        );
        const manifest = await tx.$queryRaw<
          Array<{ id: string; processingLeaseToken: string | null }>
        >(Prisma.sql`
          WITH locked AS MATERIALIZED (
            SELECT "id", "processingLeaseToken", "processingLeaseUntil"
            FROM "sales_intake_email_attachments"
            WHERE "id" = ${input.manifestId}::uuid
              AND "tenantId" = ${input.tenantId}
              AND "threadId" = ${input.threadId}::uuid
              AND "messageId" = ${input.messageId}::uuid
              AND "status" = 'observed'
            FOR UPDATE
          )
          SELECT "id", "processingLeaseToken" FROM locked
          WHERE "processingLeaseUntil" > clock_timestamp()
        `);
        if (manifest[0]?.processingLeaseToken !== input.manifestLeaseToken) {
          throw this.conflict(
            'EMAIL_ATTACHMENT_LEASE_LOST',
            'Inbound email attachment lease is no longer owned',
          );
        }

        const existing = await this.findByOperation(
          tx,
          input.tenantId,
          input.inboundEmailOperationKeyHash,
        );
        if (existing) {
          if (
            existing.operationRequestHash !== input.operationRequestHash ||
            existing.contentHash !== input.contentHash
          ) {
            throw this.conflict(
              'EMAIL_ATTACHMENT_PROVIDER_BYTE_DRIFT',
              'Provider attachment identity was replayed with changed bytes or metadata',
            );
          }
          if (existing.uploadState === 'ready') return existing;
          if (
            existing.uploadLeaseToken !== input.storageLeaseToken &&
            existing.uploadLeaseUntil &&
            existing.uploadLeaseUntil.getTime() > Date.now()
          ) {
            throw this.conflict(
              'IDEMPOTENCY_KEY_IN_PROGRESS',
              'Another worker is storing this attachment',
            );
          }
          await tx.attachment.update({
            where: { id: existing.id },
            data: {
              uploadState: 'pending',
              uploadLeaseToken: input.storageLeaseToken,
              uploadLeaseUntil: new Date(Date.now() + LEASE_MS),
            },
          });
          return {
            ...existing,
            uploadLeaseToken: input.storageLeaseToken,
            uploadLeaseUntil: new Date(Date.now() + LEASE_MS),
            created: false,
          };
        }

        const reserved = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
          UPDATE "tenants"
          SET "storageUsedBytes" = "storageUsedBytes" + ${BigInt(input.buffer.length)}
          WHERE "id" = ${input.tenantId}::uuid
            AND "storageUsedBytes" + ${BigInt(input.buffer.length)} <= "storageQuotaBytes"
          RETURNING "id"
        `);
        if (reserved.length !== 1) {
          throw new BadRequestException({
            code: 'STORAGE_QUOTA_EXCEEDED',
            message: 'Storage quota exceeded',
          });
        }

        const id = randomUUID();
        await tx.attachment.create({
          data: {
            id,
            tenantId: input.tenantId,
            entityType: 'sales_intake_message',
            entityId: input.messageId,
            fileName: input.fileName.slice(0, 255),
            fileSize: input.buffer.length,
            mimeType: input.mimeType.toLowerCase().slice(0, 255),
            category: 'correspondence',
            uploadedBy: input.uploadedBy.slice(0, 255),
            uploadedByUserId: input.ownerUserId.slice(0, 255),
            storageKey: input.storageKey,
            inboundEmailOperationKeyHash: input.inboundEmailOperationKeyHash,
            operationRequestHash: input.operationRequestHash,
            contentHash: input.contentHash,
            uploadState: 'pending',
            uploadLeaseToken: input.storageLeaseToken,
            uploadLeaseUntil: new Date(Date.now() + LEASE_MS),
          },
        });
        return {
          id,
          storageKey: input.storageKey,
          fileSize: input.buffer.length,
          contentHash: input.contentHash,
          uploadState: 'pending',
          uploadLeaseToken: input.storageLeaseToken,
          uploadLeaseUntil: new Date(Date.now() + LEASE_MS),
          operationRequestHash: input.operationRequestHash,
          created: true,
        };
      });
    } catch (error) {
      if (!this.isUniqueViolation(error)) throw error;
      const winner = await this.prisma.$transaction((tx) =>
        this.findByOperation(
          tx,
          input.tenantId,
          input.inboundEmailOperationKeyHash,
        ),
      );
      if (!winner) throw error;
      if (
        winner.operationRequestHash !== input.operationRequestHash ||
        winner.contentHash !== input.contentHash
      ) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_PROVIDER_BYTE_DRIFT',
          'Provider attachment identity was replayed with changed bytes or metadata',
        );
      }
      if (winner.uploadState !== 'ready') {
        throw this.conflict(
          'IDEMPOTENCY_KEY_IN_PROGRESS',
          'Another worker is storing this attachment',
        );
      }
      return winner;
    }
  }

  private async finalizeDatabase(
    input: StoreInboundEmailAttachmentInput & {
      tenantId: string;
      attachmentId: string;
      contentHash: string;
      storageLeaseToken: string;
    },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lockParent(
        tx,
        input.tenantId,
        input.threadId,
        input.messageId,
      );
      const manifests = await tx.$queryRaw<
        Array<{
          id: string;
          status: string;
          actualSize: number | null;
          processingLeaseToken: string | null;
          leaseAlive: boolean;
        }>
      >(Prisma.sql`
        WITH locked AS MATERIALIZED (
          SELECT "id", "status", "actualSize", "processingLeaseToken",
            "processingLeaseUntil", "ordinal"
          FROM "sales_intake_email_attachments"
          WHERE "tenantId" = ${input.tenantId}
            AND "threadId" = ${input.threadId}::uuid
            AND "messageId" = ${input.messageId}::uuid
          ORDER BY "ordinal"
          FOR UPDATE
        )
        SELECT "id", "status", "actualSize", "processingLeaseToken",
          "processingLeaseUntil" > clock_timestamp() AS "leaseAlive"
        FROM locked ORDER BY "ordinal"
      `);
      const current = manifests.find((row) => row.id === input.manifestId);
      if (
        !current ||
        current.status !== 'observed' ||
        !current.leaseAlive ||
        current.processingLeaseToken !== input.manifestLeaseToken
      ) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_LEASE_LOST',
          'Inbound email attachment lease was lost before finalization',
        );
      }
      const aggregate = manifests.reduce(
        (total, row) =>
          total + (row.status === 'stored' ? (row.actualSize ?? 0) : 0),
        input.buffer.length,
      );
      if (aggregate > SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES) {
        throw new BadRequestException({
          code: 'ATTACHMENT_BUNDLE_SIZE_LIMIT',
          message: `Inbound email attachments cannot exceed ${SUPPLIER_EVIDENCE_MAX_RESPONSE_BYTES} bytes`,
        });
      }

      const attachments = await tx.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`
          WITH locked AS MATERIALIZED (
            SELECT "id", "uploadLeaseUntil"
            FROM "attachments"
            WHERE "id" = ${input.attachmentId}::uuid
              AND "tenantId" = ${input.tenantId}
              AND "uploadState" = 'pending'
              AND "uploadLeaseToken" = ${input.storageLeaseToken}
            FOR UPDATE
          )
          SELECT "id" FROM locked WHERE "uploadLeaseUntil" > clock_timestamp()
        `,
      );
      if (attachments.length !== 1) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_STORAGE_FENCE_LOST',
          'Attachment storage lease was lost before finalization',
        );
      }
      const ready = await tx.$executeRaw(Prisma.sql`
        UPDATE "attachments"
        SET "uploadState" = 'ready', "uploadLeaseToken" = NULL, "uploadLeaseUntil" = NULL
        WHERE "id" = ${input.attachmentId}::uuid AND "tenantId" = ${input.tenantId}
          AND "uploadState" = 'pending' AND "uploadLeaseToken" = ${input.storageLeaseToken}
          AND "uploadLeaseUntil" > clock_timestamp()
      `);
      if (ready !== 1) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_STORAGE_FENCE_LOST',
          'Attachment storage lease expired during finalization',
        );
      }
      const completed = await tx.$executeRaw(Prisma.sql`
        UPDATE "sales_intake_email_attachments"
        SET "status" = 'stored', "attachmentId" = ${input.attachmentId}::uuid,
          "actualSize" = ${input.buffer.length}, "contentHash" = ${input.contentHash},
          "processingLeaseToken" = NULL, "processingLeaseUntil" = NULL,
          "failureCode" = NULL, "failureDetail" = NULL, "updatedAt" = clock_timestamp()
        WHERE "id" = ${input.manifestId}::uuid AND "tenantId" = ${input.tenantId}
          AND "status" = 'observed'
          AND "processingLeaseToken" = ${input.manifestLeaseToken}::uuid
          AND "processingLeaseUntil" > clock_timestamp()
      `);
      if (completed !== 1) {
        throw this.conflict(
          'EMAIL_ATTACHMENT_LEASE_LOST',
          'Inbound email attachment lease was lost during finalization',
        );
      }
    });
  }

  private async lockParent(
    tx: Prisma.TransactionClient,
    tenantId: string,
    threadId: string,
    messageId: string,
  ): Promise<void> {
    const threads = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "sales_intake_threads"
      WHERE "id" = ${threadId}::uuid AND "tenantId" = ${tenantId}
        AND "sourceType" = 'email'
      FOR UPDATE
    `);
    if (threads.length !== 1) {
      throw new BadRequestException('Inbound email thread not found');
    }
    const messages = await tx.$queryRaw<Array<{ id: string }>>(Prisma.sql`
      SELECT "id" FROM "sales_intake_messages"
      WHERE "id" = ${messageId}::uuid AND "threadId" = ${threadId}::uuid
        AND "direction" = 'incoming'
      FOR UPDATE
    `);
    if (messages.length !== 1) {
      throw new BadRequestException('Inbound email message not found');
    }
  }

  private async findByOperation(
    tx: Prisma.TransactionClient,
    tenantId: string,
    inboundEmailOperationKeyHash: string,
  ): Promise<AttachmentClaim | null> {
    const rows = await tx.$queryRaw<Omit<AttachmentClaim, 'created'>[]>(
      Prisma.sql`
        SELECT "id", "storageKey", "fileSize", "contentHash", "uploadState",
          "uploadLeaseToken", "uploadLeaseUntil", "operationRequestHash"
        FROM "attachments"
        WHERE "tenantId" = ${tenantId}
          AND "entityType" = 'sales_intake_message'
          AND "inboundEmailOperationKeyHash" = ${inboundEmailOperationKeyHash}
        FOR UPDATE
      `,
    );
    const row = rows[0];
    return row?.storageKey && row.contentHash
      ? { ...row, created: false }
      : null;
  }

  private async cleanupClaim(
    claim: AttachmentClaim,
    leaseToken: string,
  ): Promise<void> {
    const cleanupToken = randomUUID();
    const claimed = await this.prisma.attachment.updateMany({
      where: {
        id: claim.id,
        uploadState: 'pending',
        uploadLeaseToken: leaseToken,
      },
      data: {
        uploadState: 'cleanup',
        uploadLeaseToken: cleanupToken,
        uploadLeaseUntil: new Date(Date.now() + LEASE_MS),
      },
    });
    if (claimed.count !== 1) return;
    this.safeUnlink(claim.storageKey);
    await this.prisma.$transaction(async (tx) => {
      const removed = await tx.attachment.deleteMany({
        where: {
          id: claim.id,
          uploadState: 'cleanup',
          uploadLeaseToken: cleanupToken,
        },
      });
      if (removed.count === 1) {
        await tx.$executeRaw(Prisma.sql`
          UPDATE "tenants"
          SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(claim.fileSize)})
          WHERE "id" = ${this.tenantContext.getTenantId()}::uuid
        `);
      }
    });
  }

  private async cleanupStaleRows(): Promise<void> {
    const cutoff = new Date();
    for (;;) {
      const rows = await this.prisma.attachment.findMany({
        where: {
          entityType: 'sales_intake_message',
          uploadState: { in: ['pending', 'cleanup'] },
          OR: [
            { uploadLeaseUntil: null },
            { uploadLeaseUntil: { lte: cutoff } },
          ],
        },
        orderBy: { uploadedAt: 'asc' },
        take: CLEANUP_LIMIT,
      });
      if (rows.length === 0) return;
      for (const row of rows) {
        const token = randomUUID();
        const claimed = await this.prisma.attachment.updateMany({
          where: {
            id: row.id,
            uploadState: { in: ['pending', 'cleanup'] },
            OR: [
              { uploadLeaseUntil: null },
              { uploadLeaseUntil: { lte: cutoff } },
            ],
          },
          data: {
            uploadState: 'cleanup',
            uploadLeaseToken: token,
            uploadLeaseUntil: new Date(Date.now() + LEASE_MS),
          },
        });
        if (claimed.count !== 1) continue;
        try {
          if (row.storageKey) this.safeUnlink(row.storageKey);
          await this.prisma.$transaction(async (tx) => {
            const removed = await tx.attachment.deleteMany({
              where: {
                id: row.id,
                uploadState: 'cleanup',
                uploadLeaseToken: token,
              },
            });
            if (removed.count === 1) {
              await tx.$executeRaw(Prisma.sql`
              UPDATE "tenants"
              SET "storageUsedBytes" = GREATEST(0, "storageUsedBytes" - ${BigInt(row.fileSize)})
              WHERE "id" = ${row.tenantId}::uuid
            `);
            }
          });
        } catch (error) {
          this.logger.warn(
            `Deferred stale inbound attachment cleanup for ${row.id}: ${this.errorMessage(error)}`,
          );
        }
      }
      if (rows.length < CLEANUP_LIMIT) return;
    }
  }

  private writeAtomically(dir: string, target: string, buffer: Buffer): void {
    this.ensureSafeDirectory(dir);
    this.assertNoLinks(target, true);
    const temp = `${target}.${randomUUID()}.tmp`;
    this.assertNoLinks(temp, true);
    let descriptor: number | null = null;
    try {
      descriptor = fs.openSync(temp, 'wx');
      fs.writeFileSync(descriptor, buffer);
      fs.fsyncSync(descriptor);
      fs.closeSync(descriptor);
      descriptor = null;
      this.assertNoLinks(target, true);
      if (fs.existsSync(target)) {
        const stat = fs.lstatSync(target);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          throw new Error('Unsafe existing attachment target');
        }
        fs.unlinkSync(target);
      }
      fs.renameSync(temp, target);
    } catch (error) {
      if (descriptor !== null) fs.closeSync(descriptor);
      try {
        if (fs.existsSync(temp)) fs.unlinkSync(temp);
      } catch {
        // Sweeper will retry only persisted paths; temp names are unguessable.
      }
      throw error;
    }
  }

  private ensureSafeDirectory(dir: string): void {
    this.assertLexicallyContained(dir);
    fs.mkdirSync(this.uploadsRoot, { recursive: true });
    this.assertNoLinks(this.uploadsRoot, false);
    const relative = path.relative(this.uploadsRoot, dir);
    let current = this.uploadsRoot;
    for (const segment of relative.split(path.sep).filter(Boolean)) {
      current = path.join(current, segment);
      if (!fs.existsSync(current)) fs.mkdirSync(current);
      this.assertNoLinks(current, false);
    }
  }

  private safeUnlink(target: string): void {
    this.assertNoLinks(target, true);
    if (!fs.existsSync(target)) return;
    const stat = fs.lstatSync(target);
    if (stat.isSymbolicLink() || !stat.isFile()) {
      throw new Error('Unsafe attachment cleanup target');
    }
    fs.unlinkSync(target);
  }

  private assertNoLinks(target: string, leafMayBeMissing: boolean): void {
    this.assertLexicallyContained(target);
    const rootReal = fs.realpathSync.native(this.uploadsRoot);
    const relative = path.relative(this.uploadsRoot, target);
    let current = this.uploadsRoot;
    const segments = relative.split(path.sep).filter(Boolean);
    for (const [index, segment] of segments.entries()) {
      current = path.join(current, segment);
      if (!fs.existsSync(current)) {
        if (leafMayBeMissing && index === segments.length - 1) break;
        throw new Error('Attachment path component is missing');
      }
      const stat = fs.lstatSync(current);
      if (stat.isSymbolicLink())
        throw new Error('Attachment path contains a link');
      const currentReal = fs.realpathSync.native(current);
      if (
        currentReal !== rootReal &&
        !currentReal.startsWith(rootReal + path.sep)
      ) {
        throw new Error('Attachment path escapes the upload root');
      }
    }
  }

  private assertLexicallyContained(target: string): void {
    const resolved = path.resolve(target);
    if (
      resolved !== this.uploadsRoot &&
      !resolved.startsWith(this.uploadsRoot + path.sep)
    ) {
      throw new Error('Attachment path escapes the upload root');
    }
  }

  private conflict(code: string, message: string): ConflictException {
    return new ConflictException({ code, message });
  }

  private isUniqueViolation(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002',
    );
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
