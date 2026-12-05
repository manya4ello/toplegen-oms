import { randomUUID } from 'node:crypto';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import {
  Prisma,
  type ExternalIntakePreview as StoredPreview,
} from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { AttachmentsService } from '../attachments/attachments.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { INTAKE_PERMISSIONS } from './external-intake.types';
import type {
  BeginIntakeApply,
  CompleteIntakeApply,
  CreateIntakePreview,
  ExternalIntakePreview,
  IntakeApplyRequest,
  IntakeCanonicalEntity,
  IntakeKind,
  IntakeLease,
  IntakeLeasedWrite,
  IntakeMultipartSource,
  IntakeReceipt,
  IntakeReceiptEntry,
  ReviewedIntakeSource,
} from './external-intake.types';
import {
  assertIntakeIdentifier,
  assertIntakeUuid,
  canonicalEntities,
  identifierList,
  intakeHash,
  INTAKE_HASH,
  INTAKE_LEASE_MS,
  INTAKE_PREVIEW_TTL_MS,
  jsonObject,
  normalizeReconciliation,
  normalizeSourceDescriptors,
  verifyMultipartSources,
} from './external-intake.validation';

@Injectable()
export class ExternalIntakeService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantContextService,
    private readonly attachments: AttachmentsService,
  ) {}

  /** Freezes evidence only. No adapter command/domain write is invoked here. */
  async createPreview(
    kind: IntakeKind,
    actor: AuthUser,
    request: CreateIntakePreview,
  ): Promise<ExternalIntakePreview> {
    const tenantId = this.authorize(kind, actor, 'read');
    const input = jsonObject(request?.input, 'input');
    const reconciliation = normalizeReconciliation(request?.reconciliation);
    const descriptors = normalizeSourceDescriptors(request?.files);
    const files: ReviewedIntakeSource[] = [];
    for (const descriptor of descriptors) {
      if (descriptor.upstreamAttachmentId) {
        const source = await this.attachments.readVerifiedInboundIntakeSource(
          descriptor.upstreamAttachmentId,
          actor,
          descriptor,
        );
        files.push({
          ...descriptor,
          origin: { kind: 'inbound_email', ...source.provenance },
        });
      } else files.push({ ...descriptor, origin: { kind: 'manual_upload' } });
    }
    const now = new Date();
    const id = randomUUID();
    const expiresAt = new Date(now.getTime() + INTAKE_PREVIEW_TTL_MS);
    const previewHash = intakeHash({
      id,
      kind,
      tenantId,
      actorUserId: actor.id,
      input,
      reconciliation,
      files,
      expiresAt: expiresAt.toISOString(),
    });
    const row = await this.prisma.externalIntakePreview.create({
      data: {
        id,
        tenantId,
        actorUserId: actor.id,
        kind,
        inputJson: input as Prisma.InputJsonValue,
        reconciliationJson: reconciliation as unknown as Prisma.InputJsonValue,
        filesJson: files as unknown as Prisma.InputJsonValue,
        previewHash,
        expiresAt,
        createdAt: now,
      },
    });
    return this.view(row);
  }

  /** Authorized recovery lookup; applied and applying rows survive preview TTL. */
  async lookup(
    kind: IntakeKind,
    actor: AuthUser,
    previewId: string,
  ): Promise<ExternalIntakePreview> {
    const tenantId = this.authorize(kind, actor, 'read');
    assertIntakeUuid(previewId, 'previewId');
    const row = await this.prisma.externalIntakePreview.findFirst({
      where: { id: previewId, tenantId, actorUserId: actor.id, kind },
    });
    if (!row)
      throw new NotFoundException(
        'Reviewed intake was not found for this actor and kind',
      );
    return this.view(row);
  }

  async loadReviewedSnapshot(
    kind: IntakeKind,
    actor: AuthUser,
    previewId: string,
    previewHash: string,
  ): Promise<ExternalIntakePreview> {
    if (typeof previewHash !== 'string' || !INTAKE_HASH.test(previewHash))
      throw new BadRequestException('previewHash must be SHA-256');
    const preview = await this.lookup(kind, actor, previewId);
    if (preview.previewHash !== previewHash)
      throw new ConflictException({
        code: 'INTAKE_PREVIEW_CHANGED',
        message: 'Apply must use the exact reviewed snapshot',
      });
    if (preview.status === 'expired')
      throw new ConflictException({
        code: 'INTAKE_PREVIEW_EXPIRED',
        message: 'Preview expired; create a new reconciliation before applying',
      });
    return preview;
  }

  /**
   * A domain adapter supplies live validation, then keeps its existing canonical
   * creation/source fence. This method neither creates nor transitions entities.
   * Keys bind before a lease is claimed, including a busy/retry response.
   */
  async beginApply(
    kind: IntakeKind,
    actor: AuthUser,
    request: IntakeApplyRequest,
    uploads: IntakeMultipartSource[],
    revalidate: (preview: ExternalIntakePreview) => Promise<void>,
  ): Promise<BeginIntakeApply> {
    const tenantId = this.authorize(kind, actor, 'manage');
    if (
      !request ||
      typeof request.operationKey !== 'string' ||
      !request.operationKey ||
      request.operationKey.length > 200 ||
      request.operationKey.trim() !== request.operationKey ||
      /[\x00-\x1f]/.test(request.operationKey)
    )
      throw new BadRequestException('A bounded operation key is required');
    const preview = await this.loadReviewedSnapshot(
      kind,
      actor,
      request.previewId,
      request.previewHash,
    );
    const acknowledgedLineIds = identifierList(
      request.acknowledgedLineIds,
      'acknowledgedLineIds',
    ).sort();
    const expected = [...preview.reconciliation.unmatchedLineIds].sort();
    if (intakeHash(acknowledgedLineIds) !== intakeHash(expected))
      throw new ConflictException({
        code: 'INTAKE_UNMATCHED_ACK_REQUIRED',
        message:
          'Acknowledge every named unmatched line, with no extra or duplicate line IDs',
      });
    if (preview.reconciliation.blockingReasons.length)
      throw new ConflictException({
        code: 'INTAKE_RECONCILIATION_BLOCKED',
        message: 'Resolve the reviewed conflicts before apply',
        reasons: preview.reconciliation.blockingReasons,
      });
    const requestHash = intakeHash({
      previewId: preview.id,
      previewHash: preview.previewHash,
      acknowledgedLineIds,
    });
    const operationKeyHash = intakeHash(request.operationKey);
    const binding = {
      tenantId,
      kind,
      operationKeyHash,
      actorUserId: actor.id,
      previewId: preview.id,
      requestHash,
    };
    const existing = await this.prisma.externalIntakeOperation.findFirst({
      where: { tenantId, kind, operationKeyHash },
    });
    if (existing) this.assertBinding(existing, binding);
    if (preview.status !== 'applied') {
      verifyMultipartSources(preview.files, uploads);
      await this.verifyUpstreamSources(preview.files, actor);
      if (typeof revalidate !== 'function')
        throw new BadRequestException(
          'An explicit kind adapter live validator is required',
        );
      await revalidate(preview);
    } else if (uploads?.length) verifyMultipartSources(preview.files, uploads);
    if (!existing) {
      try {
        await this.prisma.externalIntakeOperation.create({
          data: { id: randomUUID(), ...binding },
        });
      } catch (error) {
        if (!this.uniqueViolation(error)) throw error;
        const raced = await this.prisma.externalIntakeOperation.findFirst({
          where: { tenantId, kind, operationKeyHash },
        });
        if (!raced) throw error;
        this.assertBinding(raced, binding);
      }
    }
    if (preview.status === 'applied')
      return { status: 'applied', receipt: preview.receipt! };
    return this.prisma.$transaction(async (tx) => {
      const now = await this.databaseTime(tx);
      const token = randomUUID();
      const claimed = await tx.externalIntakePreview.updateMany({
        where: {
          id: preview.id,
          tenantId,
          actorUserId: actor.id,
          kind,
          AND: [
            {
              OR: [
                { status: 'previewed', expiresAt: { gt: now } },
                { status: 'applying' },
              ],
            },
            { OR: [{ leaseUntil: null }, { leaseUntil: { lte: now } }] },
          ],
        },
        data: {
          status: 'applying',
          leaseToken: token,
          leaseUntil: new Date(now.getTime() + INTAKE_LEASE_MS),
          leaseGeneration: { increment: 1 },
        },
      });
      const row = await tx.externalIntakePreview.findFirst({
        where: { id: preview.id, tenantId, actorUserId: actor.id, kind },
      });
      if (!row) throw new NotFoundException('Reviewed intake no longer exists');
      if (row.status === 'applied')
        return { status: 'applied', receipt: this.view(row).receipt! };
      if (!claimed.count)
        throw new ConflictException({
          code:
            row.status === 'previewed'
              ? 'INTAKE_PREVIEW_EXPIRED'
              : 'INTAKE_APPLY_IN_PROGRESS',
          message:
            'Another apply owns the lease; use authorized lookup and retry after its lease expires',
        });
      return {
        status: 'applying',
        preview: this.view(row),
        lease: {
          previewId: row.id,
          tenantId,
          actorUserId: actor.id,
          kind,
          token,
          generation: row.leaseGeneration,
        },
      };
    });
  }

  /** Optional atomic domain write hook; never run filesystem/provider work here. */
  async withLease<T>(
    lease: IntakeLease,
    write: IntakeLeasedWrite<T>,
  ): Promise<T> {
    return this.inLease(lease, async (_row, tx) => write(tx));
  }

  async renewLease(lease: IntakeLease): Promise<void> {
    await this.inLease(lease, async (_row, tx) => {
      const updated = await tx.externalIntakePreview.updateMany({
        where: this.leaseWhere(lease),
        data: { leaseUntil: new Date((await this.databaseTime(tx)).getTime() + INTAKE_LEASE_MS) },
      });
      if (updated.count !== 1) throw this.leaseLost();
    });
  }

  /** IDs are append-only by stable slot, never replaced after a partial apply. */
  async checkpointCanonical(
    lease: IntakeLease,
    entities: IntakeCanonicalEntity[],
    trustedTx?: Prisma.TransactionClient,
  ): Promise<IntakeCanonicalEntity[]> {
    const incoming = canonicalEntities(entities);
    const expectedType = {
      customer_po: 'sales_order',
      supplier_po: 'purchase_order',
      inbound_shipment: 'shipment',
    }[lease.kind];
    if (
      !expectedType ||
      incoming.some((entity) => entity.entityType !== expectedType)
    )
      throw new BadRequestException(
        'Canonical entity type does not match intake kind',
      );
    return this.inLease(
      lease,
      async (row, tx) => {
        const stored = this.view(row).canonicalEntities;
        const merged = [...stored];
        for (const entity of incoming) {
          const previous = stored.find(
            (candidate) => candidate.slot === entity.slot,
          );
          if (previous && intakeHash(previous) !== intakeHash(entity))
            throw new ConflictException({
              code: 'INTAKE_CANONICAL_ID_CHANGED',
              message:
                'Recover the existing canonical entity; its checkpoint cannot be replaced',
            });
          if (!previous) merged.push(entity);
        }
        canonicalEntities(merged);
        const updated = await tx.externalIntakePreview.updateMany({
          where: this.leaseWhere(lease),
          data: { canonicalJson: merged as unknown as Prisma.InputJsonValue },
        });
        if (updated.count !== 1) throw this.leaseLost();
        return merged;
      },
      trustedTx,
    );
  }

  /** Verifies actual stored bytes outside the transaction, then freezes receipt. */
  async completeApply(
    lease: IntakeLease,
    actor: AuthUser,
    result: CompleteIntakeApply,
    revalidate?: IntakeLeasedWrite<void>,
  ): Promise<IntakeReceipt> {
    this.authorize(lease.kind, actor, 'manage');
    if (actor.id !== lease.actorUserId || actor.tenantId !== lease.tenantId)
      throw new ForbiddenException('Intake lease belongs to another actor');
    const preview = await this.lookup(lease.kind, actor, lease.previewId);
    const entries = this.receiptEntries(result?.entries, preview);
    if (
      !Array.isArray(result?.sourceFiles) ||
      result.sourceFiles.length < 1 ||
      result.sourceFiles.length > 1_000
    )
      throw new BadRequestException(
        'Ready original source attachments are required',
      );
    const sourceKeys = new Set<string>();
    const files: IntakeReceipt['files'] = [];
    for (const source of result.sourceFiles) {
      assertIntakeIdentifier(source?.fileId, 'source.fileId');
      assertIntakeUuid(source?.attachmentId, 'source.attachmentId');
      const descriptor = preview.files.find(
        (file) => file.fileId === source.fileId,
      );
      const key = `${source.fileId}:${source.attachmentId}`;
      if (!descriptor || sourceKeys.has(key))
        throw new BadRequestException(
          'Unknown or duplicate ready source attachment',
        );
      sourceKeys.add(key);
      await this.attachments.readVerifiedStoredIntakeSource(
        source.attachmentId,
        actor,
        descriptor,
        preview.canonicalEntities,
      );
      files.push({
        ...descriptor,
        attachmentId: source.attachmentId,
        provenanceHash: intakeHash(descriptor.origin),
      });
    }
    if (
      preview.files.some(
        (file) => !files.some((ready) => ready.fileId === file.fileId),
      )
    )
      throw new ConflictException({
        code: 'INTAKE_SOURCE_FILES_PENDING',
        message:
          'Every reviewed original must be durably ready before terminal receipt',
      });
    await this.verifyUpstreamSources(preview.files, actor);
    return this.inLease(lease, async (row, tx) => {
      await revalidate?.(tx);
      const current = this.view(row);
      // Another same-lease task cannot change canonical IDs while file checks
      // ran outside the lock. The caller retries against the new checkpoint.
      if (
        intakeHash(current.canonicalEntities) !==
        intakeHash(preview.canonicalEntities)
      )
        throw new ConflictException(
          'Canonical checkpoint changed during source verification',
        );
      // Lock originals in deterministic order. Generic delete/retention uses
      // the same row fence before unlink, so neither can invalidate a receipt
      // between the preceding byte checks and the FK binding/terminal commit.
      for (const file of [...files].sort((a, b) =>
        a.attachmentId.localeCompare(b.attachmentId),
      )) {
        const ready = await tx.$queryRaw<Array<{ id: string }>>`
          SELECT id FROM attachments WHERE id = ${file.attachmentId}::uuid AND "tenantId" = ${lease.tenantId}
            AND "uploadState" = 'ready' AND "contentHash" = ${file.contentHash}
            AND "fileSize" = ${file.fileSize} AND "fileName" = ${file.fileName} AND "mimeType" = ${file.mimeType}
          FOR UPDATE`;
        if (ready.length !== 1)
          throw new ConflictException({
            code: 'INTAKE_SOURCE_FILES_PENDING',
            message:
              'Source was removed or ceased to be ready during finalization',
          });
        // A failed deletion transaction may have rolled back ready metadata
        // after unlinking. Re-read bytes under the shared row fence as well.
        await this.attachments.readVerifiedStoredIntakeSource(
          file.attachmentId,
          actor,
          file,
          current.canonicalEntities,
          tx,
        );
        await tx.externalIntakeSource.create({
          data: {
            id: randomUUID(),
            tenantId: lease.tenantId,
            previewId: current.id,
            fileId: file.fileId,
            attachmentId: file.attachmentId,
            contentHash: file.contentHash,
            fileSize: file.fileSize,
            fileName: file.fileName,
            mimeType: file.mimeType,
            provenanceHash: file.provenanceHash,
          },
        });
      }
      const counts = { created: 0, found: 0, unmatched: 0, skipped: 0 };
      for (const entry of entries) counts[entry.outcome] += 1;
      const paths = {
        sales_order: '/app/sales-orders',
        purchase_order: '/app/purchase-orders',
        shipment: '/app/shipments',
      };
      const links = current.canonicalEntities.map((entity) => ({
        ...entity,
        href: `${paths[entity.entityType]}/${entity.entityId}`,
      }));
      const receipt: IntakeReceipt = {
        previewId: current.id,
        previewHash: current.previewHash,
        kind: lease.kind,
        canonicalEntities: current.canonicalEntities,
        reconciliation: current.reconciliation,
        links,
        entries,
        counts,
        files,
        appliedAt: new Date().toISOString(),
      };
      const updated = await tx.externalIntakePreview.updateMany({
        where: this.leaseWhere(lease),
        data: {
          status: 'applied',
          receiptJson: receipt as unknown as Prisma.InputJsonValue,
          readyFilesJson: files as unknown as Prisma.InputJsonValue,
          appliedAt: new Date(receipt.appliedAt),
          leaseToken: null,
          leaseUntil: null,
        },
      });
      if (updated.count !== 1) throw this.leaseLost();
      return receipt;
    });
  }

  private async inLease<T>(
    lease: IntakeLease,
    write: (row: StoredPreview, tx: Prisma.TransactionClient) => Promise<T>,
    trustedTx?: Prisma.TransactionClient,
  ): Promise<T> {
    this.databaseRequired();
    assertIntakeUuid(lease?.previewId, 'lease.previewId');
    assertIntakeUuid(lease?.token, 'lease.token');
    if (
      lease.tenantId !== this.tenant.getTenantId() ||
      !Number.isSafeInteger(lease.generation) ||
      lease.generation < 1
    )
      throw this.leaseLost();
    const run = async (tx: Prisma.TransactionClient) => {
      const rows = await tx.$queryRaw<Array<{ id: string; leaseUntil: Date }>>`
        SELECT id, "leaseUntil" FROM external_intake_previews
        WHERE id = ${lease.previewId}::uuid AND "tenantId" = ${lease.tenantId}
          AND "actorUserId" = ${lease.actorUserId}::uuid AND kind = ${lease.kind}
          AND status = 'applying' AND "leaseToken" = ${lease.token}::uuid
          AND "leaseGeneration" = ${lease.generation} AND "leaseUntil" > clock_timestamp()
        FOR UPDATE`;
      const locked = rows[0];
      if (!locked) throw this.leaseLost();
      await tx.$queryRaw`SELECT set_config('toplegen.external_intake_lease_token', ${lease.token}, true), set_config('toplegen.external_intake_lease_generation', ${String(lease.generation)}, true)`;
      const row = await tx.externalIntakePreview.findFirst({
        where: { id: lease.previewId, tenantId: lease.tenantId },
      });
      if (!row) throw this.leaseLost();
      const result = await write(row, tx);
      const time = await tx.$queryRaw<
        Array<{ live: boolean }>
      >`SELECT clock_timestamp() < ${locked.leaseUntil}::timestamptz AS live`;
      if (!time[0]?.live) throw this.leaseLost();
      return result;
    };
    return trustedTx ? run(trustedTx) : this.prisma.$transaction(run);
  }

  private async databaseTime(tx: Prisma.TransactionClient): Promise<Date> {
    const [row] = await tx.$queryRaw<Array<{ now: Date }>>`SELECT clock_timestamp() AS now`;
    return row!.now;
  }

  private leaseWhere(lease: IntakeLease) {
    return {
      id: lease.previewId,
      tenantId: lease.tenantId,
      actorUserId: lease.actorUserId,
      kind: lease.kind,
      status: 'applying',
      leaseToken: lease.token,
      leaseGeneration: lease.generation,
      // inLease locks the row and checks its deadline against the database clock.
    };
  }
  private leaseLost() {
    return new ConflictException({
      code: 'INTAKE_LEASE_LOST',
      message:
        'This writer no longer owns the apply lease; recover from the stored canonical checkpoint',
    });
  }
  private assertBinding(
    stored: { actorUserId: string; previewId: string; requestHash: string },
    request: { actorUserId: string; previewId: string; requestHash: string },
  ): void {
    if (
      stored.actorUserId !== request.actorUserId ||
      stored.previewId !== request.previewId ||
      stored.requestHash !== request.requestHash
    )
      throw new ConflictException({
        code: 'INTAKE_OPERATION_KEY_REUSED',
        message:
          'Operation key is permanently bound to another actor, preview or apply body',
      });
  }
  private uniqueViolation(error: unknown): boolean {
    return (
      !!error &&
      typeof error === 'object' &&
      'code' in error &&
      error.code === 'P2002'
    );
  }
  private async verifyUpstreamSources(
    files: ReviewedIntakeSource[],
    actor: AuthUser,
  ): Promise<void> {
    for (const file of files)
      if (file.origin.kind === 'inbound_email' && file.upstreamAttachmentId) {
        const source = await this.attachments.readVerifiedInboundIntakeSource(
          file.upstreamAttachmentId,
          actor,
          file,
        );
        if (
          intakeHash({ kind: 'inbound_email', ...source.provenance }) !==
          intakeHash(file.origin)
        )
          throw new ConflictException({
            code: 'INTAKE_SOURCE_PROVENANCE_CHANGED',
            message:
              'Inbound source manifest changed; a new preview is required',
          });
      }
  }
  private receiptEntries(
    input: IntakeReceiptEntry[],
    preview: ExternalIntakePreview,
  ): IntakeReceiptEntry[] {
    if (!Array.isArray(input) || input.length < 1 || input.length > 4_000)
      throw new BadRequestException('Invalid receipt entry count');
    const entries = input.map((entry) => {
      if (
        !entry ||
        !['created', 'found', 'unmatched', 'skipped'].includes(entry.outcome)
      )
        throw new BadRequestException('Invalid receipt outcome');
      if (entry.lineId !== undefined)
        assertIntakeIdentifier(entry.lineId, 'receipt.lineId');
      if (
        entry.sourceReference !== undefined &&
        (typeof entry.sourceReference !== 'string' ||
          !entry.sourceReference ||
          entry.sourceReference.length > 255)
      )
        throw new BadRequestException('Invalid receipt source reference');
      if (
        entry.reason !== undefined &&
        (typeof entry.reason !== 'string' ||
          !entry.reason ||
          entry.reason.length > 1_000)
      )
        throw new BadRequestException('Invalid receipt reason');
      const entity = entry.entity
        ? canonicalEntities([entry.entity])[0]
        : undefined;
      if (
        entity &&
        !preview.canonicalEntities.some(
          (canonical) => intakeHash(entity) === intakeHash(canonical),
        )
      )
        throw new BadRequestException(
          'Receipt entity is outside the canonical checkpoint',
        );
      if (['created', 'found'].includes(entry.outcome) && !entity)
        throw new BadRequestException(
          'Created/found receipt entries require a canonical entity',
        );
      if (
        entry.outcome === 'unmatched' &&
        (!entry.lineId ||
          !entry.reason ||
          !preview.reconciliation.unmatchedLineIds.includes(entry.lineId))
      )
        throw new BadRequestException(
          'Unmatched receipt entry requires its reviewed line and reason',
        );
      if (entry.outcome === 'skipped' && !entry.reason)
        throw new BadRequestException(
          'Skipped receipt entry requires an explicit reason',
        );
      return {
        outcome: entry.outcome,
        ...(entry.lineId === undefined ? {} : { lineId: entry.lineId }),
        ...(entry.sourceReference === undefined
          ? {}
          : { sourceReference: entry.sourceReference }),
        ...(entry.reason === undefined ? {} : { reason: entry.reason }),
        ...(entity ? { entity } : {}),
      };
    });
    if (
      preview.reconciliation.unmatchedLineIds.some(
        (lineId) =>
          !entries.some(
            (entry) => entry.outcome === 'unmatched' && entry.lineId === lineId,
          ),
      )
    )
      throw new BadRequestException(
        'Receipt must retain every reviewed unmatched line',
      );
    return entries;
  }
  private authorize(
    kind: IntakeKind,
    actor: AuthUser,
    access: 'read' | 'manage',
  ): string {
    this.databaseRequired();
    const permission = INTAKE_PERMISSIONS[kind]?.[access];
    if (
      !permission ||
      !actor ||
      actor.tenantId !== this.tenant.getTenantId() ||
      !actor.permissions?.includes(permission)
    )
      throw new ForbiddenException(
        'Missing intake kind permission or tenant context',
      );
    assertIntakeUuid(actor.id, 'actor.id');
    return actor.tenantId;
  }
  private databaseRequired(): void {
    if (!this.prisma.connectionEnabled)
      throw new ServiceUnavailableException({
        code: 'INTAKE_STORAGE_UNAVAILABLE',
        message: 'External intake requires durable PostgreSQL storage',
      });
  }
  private view(row: StoredPreview): ExternalIntakePreview {
    return JSON.parse(
      JSON.stringify({
        id: row.id,
        kind: row.kind,
        tenantId: row.tenantId,
        actorUserId: row.actorUserId,
        input: row.inputJson,
        reconciliation: row.reconciliationJson,
        files: row.filesJson,
        previewHash: row.previewHash,
        expiresAt: row.expiresAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        status:
          row.status === 'previewed' && row.expiresAt.getTime() <= Date.now()
            ? 'expired'
            : row.status,
        canonicalEntities: row.canonicalJson,
        receipt: row.receiptJson,
      }),
    ) as ExternalIntakePreview;
  }
}
