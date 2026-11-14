import { randomUUID } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { Prisma } from '@prisma/client';
import { AttachmentsService } from '../attachments/attachments.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';

const RETENTION_PURGE_BATCH_SIZE = 50;
const RETENTION_PURGE_MAX_CRON_BATCHES = 20;
const RETENTION_PURGE_LEASE_MS = 5 * 60 * 1000;
const FILE_EVIDENCE_KINDS = ['email_attachment', 'uploaded_file'];
const ACTIVE_EXTRACTION_STATUSES = ['running', 'provider_succeeded'];

interface RetentionPurgeCandidate {
  id: string;
  tenantId: string;
  storageKey: string | null;
  fileSize: number;
}

interface SupplierEvidenceRetentionSweepResult {
  examined: number;
  purged: number;
  deferred: number;
}

@Injectable()
export class SupplierEvidenceRetentionSweepService {
  private readonly logger = new Logger(
    SupplierEvidenceRetentionSweepService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly attachments: AttachmentsService,
    private readonly audit: AuditService,
  ) {}

  @Cron('15 3 * * *', { name: 'supplier-evidence-retention-purge' })
  async purgeExpiredCron(): Promise<void> {
    for (let batch = 0; batch < RETENTION_PURGE_MAX_CRON_BATCHES; batch += 1) {
      const result = await this.sweepExpired();
      if (result.examined < RETENTION_PURGE_BATCH_SIZE) return;
    }
  }

  async sweepExpired(
    now = new Date(),
  ): Promise<SupplierEvidenceRetentionSweepResult> {
    const candidates = await this.tenantContext.runUnscoped(() =>
      this.prisma.attachment.findMany({
        where: this.eligibleAttachmentWhere(now),
        orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
        take: RETENTION_PURGE_BATCH_SIZE,
        select: {
          id: true,
          tenantId: true,
          storageKey: true,
          fileSize: true,
        },
      }),
    );
    const result: SupplierEvidenceRetentionSweepResult = {
      examined: candidates.length,
      purged: 0,
      deferred: 0,
    };

    for (const candidate of candidates) {
      try {
        const outcome = await this.tenantContext.run(candidate.tenantId, () =>
          this.purgeCandidate(candidate, now),
        );
        if (outcome === 'purged') result.purged += 1;
        if (outcome === 'deferred') result.deferred += 1;
      } catch (error) {
        result.deferred += 1;
        this.logger.error(
          `Deferred supplier evidence retention claim for attachment ${candidate.id}: ${this.errorMessage(error)}`,
        );
      }
    }

    return result;
  }

  private eligibleAttachmentWhere(now: Date): Prisma.AttachmentWhereInput {
    const activeExtraction = {
      some: { status: { in: ACTIVE_EXTRACTION_STATUSES } },
    };
    return {
      AND: [
        {
          OR: [
            { uploadState: 'ready' },
            {
              uploadState: 'retention_purge_pending',
              OR: [
                { uploadLeaseUntil: null },
                { uploadLeaseUntil: { lte: now } },
              ],
            },
          ],
        },
        {
          supplierResponseEvidenceArtifacts: {
            some: {
              captureStatus: 'ready',
              kind: { in: FILE_EVIDENCE_KINDS },
              retentionUntil: { lte: now },
              rawBytesPurgedAt: null,
            },
            none: {
              captureStatus: 'ready',
              kind: { in: FILE_EVIDENCE_KINDS },
              rawBytesPurgedAt: null,
              OR: [
                { retentionUntil: { gt: now } },
                { extractions: activeExtraction },
                {
                  evidenceOperations: {
                    some: {
                      kind: 'extract',
                      status: 'running',
                      leaseUntil: { gt: now },
                    },
                  },
                },
              ],
            },
          },
        },
      ],
    };
  }

  private async purgeCandidate(
    candidate: RetentionPurgeCandidate,
    now: Date,
  ): Promise<'purged' | 'deferred' | 'contended'> {
    const leaseToken = randomUUID();
    const leaseUntil = new Date(now.getTime() + RETENTION_PURGE_LEASE_MS);
    const quotaReleaseBytes = candidate.storageKey
      ? BigInt(candidate.fileSize)
      : 0n;
    const claimed = await this.prisma.attachment.updateMany({
      where: {
        id: candidate.id,
        tenantId: candidate.tenantId,
        ...this.eligibleAttachmentWhere(now),
      },
      data: {
        uploadState: 'retention_purge_pending',
        uploadLeaseToken: leaseToken,
        uploadLeaseUntil: leaseUntil,
      },
    });
    if (claimed.count !== 1) return 'contended';

    try {
      await this.attachments.removeStoredBinaryForRetention(
        candidate.id,
        candidate.storageKey,
      );
    } catch (error) {
      this.logger.warn(
        `Deferred supplier evidence retention purge for attachment ${candidate.id}: ${this.errorMessage(error)}`,
      );
      return 'deferred';
    }

    try {
      const durableAudit = await this.prisma.$transaction(async (tx) => {
        const redacted =
          await tx.procSupplierResponseEvidenceArtifact.updateMany({
            where: {
              tenantId: candidate.tenantId,
              attachmentId: candidate.id,
              captureStatus: 'ready',
              kind: { in: FILE_EVIDENCE_KINDS },
              retentionUntil: { lte: now },
              rawBytesPurgedAt: null,
              extractions: {
                none: { status: { in: ACTIVE_EXTRACTION_STATUSES } },
              },
              evidenceOperations: {
                none: {
                  kind: 'extract',
                  status: 'running',
                  leaseUntil: { gt: now },
                },
              },
            },
            data: {
              rawBytesPurgedAt: now,
              rawBytesPurgeReason: 'retention_expired',
            },
          });
        if (redacted.count < 1) {
          throw new Error('No expired evidence artifact remained to redact');
        }

        const finalized = await tx.attachment.updateMany({
          where: {
            id: candidate.id,
            tenantId: candidate.tenantId,
            uploadState: 'retention_purge_pending',
            uploadLeaseToken: leaseToken,
          },
          data: {
            storageKey: null,
            uploadState: 'retention_purged',
            uploadLeaseToken: null,
            uploadLeaseUntil: null,
          },
        });
        if (finalized.count !== 1) {
          throw new Error('Retention purge lease was lost before finalization');
        }

        await tx.$executeRaw`
          UPDATE "tenants"
          SET "storageUsedBytes" = GREATEST(
            0,
            "storageUsedBytes" - ${quotaReleaseBytes}
          )
          WHERE "id" = ${candidate.tenantId}::uuid
        `;

        return this.audit.recordEventDurably(
          {
            action: 'supplier_evidence.raw_bytes_purged',
            entityType: 'attachment',
            entityId: candidate.id,
            detail: {
              attachmentId: candidate.id,
              artifactCount: redacted.count,
              byteSize: candidate.fileSize,
            },
          },
          randomUUID(),
          tx,
        );
      });
      this.audit.rememberEvent(durableAudit);
      return 'purged';
    } catch (error) {
      this.logger.error(
        `Deferred supplier evidence retention finalization for attachment ${candidate.id}: ${this.errorMessage(error)}`,
      );
      return 'deferred';
    }
  }

  private errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
  }
}
