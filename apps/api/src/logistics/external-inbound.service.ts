import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { DEFAULT_ROLE_CATALOG } from '../auth/auth.seed';
import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CompaniesService } from '../companies/companies.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ExternalIntakeService } from '../external-intake/external-intake.service';
import {
  assertIntakeUuid,
  intakeHash,
  jsonObject,
  verifyMultipartSources,
} from '../external-intake/external-intake.validation';
import type {
  ExternalIntakePreview,
  IntakeApplyRequest,
  IntakeCanonicalEntity,
  IntakeMultipartSource,
  IntakeReconciliation,
  ReviewedIntakeSource,
} from '../external-intake/external-intake.types';
import { assertUploadBytesSafe } from '../common/upload-byte-safety';
import {
  assertFileTypeAllowed,
  ATTACHMENTS_ANY_POLICY,
} from '../common/upload-safety';
import { AuditService } from '../users/audit.service';
import { normalizeSourceReference } from '../sales-orders/sales-order-source-reference';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import { isHistoricalPurchaseOrder } from '../procurement/purchase-order-origin';
import { LogisticsMovementService } from './logistics-movement.service';
import { LogisticsService } from './logistics.service';
import { externalInboundSourceView } from './external-inbound-source-view';
import {
  normalizeExternalInbound,
  inboundSourceHash,
  type ExternalInboundInput,
  type NormalizedExternalInbound,
} from './external-inbound.types';
type Db = Prisma.TransactionClient | PrismaService;
type Originals = Array<ReviewedIntakeSource & { storageIdentity: string }>;

@Injectable()
export class ExternalInboundService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenant: TenantContextService,
    private readonly intake: ExternalIntakeService,
    private readonly attachments: AttachmentsService,
    private readonly movement: LogisticsMovementService,
    private readonly logistics: LogisticsService,
    private readonly audit: AuditService,
  ) {}
  async preview(raw: ExternalInboundInput, actor: AuthUser) {
    this.authorize(actor, false);
    const input = normalizeExternalInbound(raw);
    const files: ReviewedIntakeSource[] = [];
    for (const descriptor of input.files) {
      const upstream = descriptor.upstreamAttachmentId
        ? await this.attachments.readVerifiedInboundIntakeSource(
            descriptor.upstreamAttachmentId,
            actor,
            descriptor,
          )
        : null;
      files.push({
        ...descriptor,
        origin: upstream
          ? { kind: 'inbound_email', ...upstream.provenance }
          : { kind: 'manual_upload' },
      });
    }
    const reconciliation = await this.reconcile(
      input,
      files,
      actor,
      this.prisma,
    );
    const saved = await this.intake.createPreview('inbound_shipment', actor, {
      input: jsonObject(input, 'inbound'),
      files: input.files,
      reconciliation,
    });
    if (intakeHash(saved.files) !== intakeHash(files)) throw this.conflict();
    return this.view(saved, actor);
  }

  async lookup(previewId: string, actor: AuthUser) {
    this.authorize(actor, false);
    const saved = await this.intake.lookup(
      'inbound_shipment',
      actor,
      previewId,
    );
    await this.currentActor(actor, this.prisma);
    const input = saved.input as unknown as NormalizedExternalInbound;
    await this.supplier(input.supplierCompanyId, actor, this.prisma, true);
    // Applied/no-multipart lookup still checks every actual parent and leg.
    await this.parents(input, actor, this.prisma, true);
    for (const entity of saved.canonicalEntities) {
      const leg = await this.prisma.logShipment.findFirst({
        where: {
          id: entity.entityId,
          tenantId: actor.tenantId,
          sourcePurchaseOrderId: entity.parentPurchaseOrderId,
        },
        include: { externalGroup: true },
      });
      if (
        !leg?.externalGroup ||
        leg.externalGroup.sourceHash !== inboundSourceHash(input, saved.files)
      )
        throw new NotFoundException('Canonical leg is not visible');
    }
    await this.verifyCanonicalOriginals(
      saved, actor, this.prisma, saved.status === 'applied',
    );
    await this.verifyUpstreamOriginals(saved, actor);
    return this.view(saved, actor);
  }

  async apply(
    request: IntakeApplyRequest,
    sources: IntakeMultipartSource[],
    actor: AuthUser,
  ) {
    this.authorize(actor, true);
    if (
      !request ||
      Object.keys(request).some(
        (key) =>
          ![
            'previewId',
            'previewHash',
            'operationKey',
            'acknowledgedLineIds',
          ].includes(key),
      )
    )
      throw new BadRequestException(
        'Apply accepts only reviewed preview, key and acknowledgements',
      );
    for (const { file } of sources ?? []) {
      assertFileTypeAllowed(file, ATTACHMENTS_ANY_POLICY);
      await assertUploadBytesSafe(file, 25 * 1024 * 1024);
    }
    const started = await this.intake.beginApply(
      'inbound_shipment',
      actor,
      request,
      sources,
      (preview) => this.revalidate(preview, actor, this.prisma),
    );
    if (started.status === 'applied')
      return (await this.lookup(request.previewId, actor)).receipt!;
    const { preview, lease } = started;
    const input = preview.input as unknown as NormalizedExternalInbound;
    const identity = this.identity(input, actor);
    const sourceHash = inboundSourceHash(input, preview.files);
    const files: Originals = preview.files.map((descriptor) => {
      const { fileId: _local, ...original } = descriptor;
      return {
        ...descriptor,
        storageIdentity: intakeHash({ identity, original }),
      };
    });
    const audits: Awaited<ReturnType<AuditService['recordEventDurably']>>[] =
      [];
    const native = await this.intake.withLease(lease, async (tx) => {
      await this.lockSource(tx, input, actor);
      await this.revalidate(preview, actor, tx);
      await this.verifyFiles(preview, sources, actor, tx);
      let group = await this.findGroup(input, actor, tx);
      if (group && group.sourceHash !== sourceHash) throw this.conflict();
      if (!group)
        group = await tx.externalInboundGroup.create({
          data: {
            id: randomUUID(),
            tenantId: actor.tenantId,
            supplierCompanyId: input.supplierCompanyId,
            referenceNormalized: input.normalizedReference,
            sourceHash,
            sourceJson: {
              input,
              files,
              createdByPreviewId: preview.id,
            } as unknown as Prisma.InputJsonValue,
          },
        });
      const parents = await this.parents(input, actor, tx);
      const entities: IntakeCanonicalEntity[] = [];
      for (const parent of parents) {
        let leg = await tx.logShipment.findFirst({
          where: {
            externalGroupId: group.id,
            sourcePurchaseOrderId: parent.id,
            tenantId: actor.tenantId,
          },
        });
        if (!leg) {
          const snapshot = {
            ...(group.sourceJson as Record<string, unknown>),
            parentPurchaseOrderId: parent.id,
          };
          if (input.executionAssessment === 'historical') {
            leg = await tx.logShipment.create({
              data: {
                id: randomUUID(),
                tenantId: actor.tenantId,
                shipmentNo: `SHP-HIST-${randomUUID()}`,
                externalGroupId: group.id,
                externalSourceJson:
                  snapshot as unknown as Prisma.InputJsonValue,
                origin: 'external_history',
                status: 'historical_executed',
                direction: 'incoming',
                historicalFactsJson: { sourceHash } as Prisma.InputJsonValue,
                sourcePurchaseOrderId: parent.id,
                linkedPurchaseOrderNo: parent.poNo,
                linkedPurchaseOrderJson: {
                  id: parent.id,
                  poNo: parent.poNo,
                  status: parent.status,
                  supplierCompanyName: parent.supplierCompanyName,
                },
                linkedSalesOrderJson: Prisma.JsonNull,
                routeLabel: '',
                logisticsOwner: '',
                etaDate: input.etaDate ?? null,
                trackingRef: input.trackingRef ?? '',
                containerNo: input.containerNo ?? null,
                billOfLadingNo: input.billOfLadingNo ?? null,
                mode: '',
                carrierName: '',
                fromLocation: '',
                toLocation: '',
                customsState: '',
                completionSummary:
                  'Source history only; no native execution asserted',
                nextAction: '',
                milestonesJson: [],
                loadsJson: [],
                receiptsJson: [],
                packagingJson: [],
                summaryJson: {},
                timelineJson: [],
              },
            });
            audits.push(
              await this.audit.recordEventDurably(
                {
                  actorUserId: actor.id,
                  actorLogin: actor.login,
                  action: 'shipment.external_history_recorded',
                  entityType: 'shipment',
                  entityId: leg.id,
                  entityLabel: leg.shipmentNo,
                  detail: { sourceHash, parentPurchaseOrderId: parent.id },
                },
                randomUUID(),
                tx,
              ),
            );
          } else {
            const created =
              await this.movement.createExternalInboundInTransaction(
                tx,
                parent.id,
                {
                  lines: input.lines
                    .filter((line) => line.purchaseOrderId === parent.id)
                    .map((line) => ({
                      sourceLineId: line.sourceLineId,
                      quantity: new Prisma.Decimal(line.quantity!).toNumber(),
                    })),
                  trackingRef: input.trackingRef ?? undefined,
                  etaDate: input.etaDate ?? undefined,
                },
                actor,
                {
                  externalGroupId: group.id,
                  externalSourceJson:
                    snapshot as unknown as Prisma.InputJsonValue,
                  containerNo: input.containerNo ?? null,
                  billOfLadingNo: input.billOfLadingNo ?? null,
                },
              );
            audits.push(...created.audits);
            leg = await tx.logShipment.findFirstOrThrow({
              where: {
                id: created.response.shipmentId,
                tenantId: actor.tenantId,
              },
            });
          }
        }
        entities.push({
          slot: parent.id,
          entityType: 'shipment',
          entityId: leg.id,
          parentPurchaseOrderId: parent.id,
          externalReference: input.sourceReference,
        });
        await this.intake.checkpointCanonical(lease, entities, tx);
      }
      return {
        group,
        entities,
        created:
          (group.sourceJson as { createdByPreviewId?: string })
            .createdByPreviewId === preview.id,
      };
    });
    this.logistics.invalidateTenantCache();
    for (const audit of audits) this.audit.rememberEvent(audit);
    const authorizeOriginal = async (tx: Prisma.TransactionClient) => {
      await this.intake.checkpointCanonical(lease, native.entities, tx);
      await this.lockSource(tx, input, actor);
      await this.revalidate(preview, actor, tx);
      await this.verifyFiles(preview, sources, actor, tx);
    };
    try {
      const ready: Array<{ fileId: string; attachmentId: string }> = [];
      // One exact set of originals, attached to the stable first PO leg. Every
      // leg is enumerated alongside that set in the group receipt and snapshot.
      const anchor = native.entities[0]!;
      for (const descriptor of files) {
        await this.intake.renewLease(lease);
        const file = sources.find(
          (source) => source.fileId === descriptor.fileId,
        )!.file;
        const attachment = await this.attachments.uploadBinary(
          {
            entityType: 'shipment',
            entityId: anchor.entityId,
            category: 'other',
            notes:
              'External inbound original; assertions are not stock or settlement events.',
          },
          file,
          actor,
          {
            keyHash: descriptor.storageIdentity,
            sharedOperationKeyHash: descriptor.storageIdentity,
            requestHash: intakeHash({
              entityId: anchor.entityId,
              sourceHash,
              storageIdentity: descriptor.storageIdentity,
            }),
            contentHash: descriptor.contentHash,
            sourceContract: 'inbound_shipment_original',
            validateHistoricalOriginal: () =>
              this.prisma.$transaction(authorizeOriginal),
            authorizeInTransaction: authorizeOriginal,
          },
        );
        await this.attachments.readVerifiedStoredIntakeSource(
          attachment.id,
          actor,
          descriptor,
          native.entities,
        );
        ready.push({ fileId: descriptor.fileId, attachmentId: attachment.id });
      }
      return await this.intake.completeApply(
        lease,
        actor,
        {
          entries: [
            ...native.entities.map((entity) => ({
              outcome: native.created
                ? ('created' as const)
                : ('found' as const),
              entity,
              sourceReference: input.sourceReference,
            })),
            ...preview.reconciliation.unmatchedLineIds.map((lineId) => ({
              outcome: 'unmatched' as const,
              lineId,
              sourceReference: input.sourceReference,
              reason: 'Unknown SKU remains null; no stock identity created',
            })),
          ],
          sourceFiles: ready,
        },
        authorizeOriginal,
      );
    } catch (error) {
      if (
        error instanceof ConflictException ||
        error instanceof ForbiddenException ||
        error instanceof NotFoundException
      )
        throw error;
      throw new ServiceUnavailableException({
        code: 'INBOUND_SOURCE_PENDING',
        previewId: preview.id,
        canonicalEntities: native.entities,
        retryAfterSeconds: 60,
        message:
          'Native group is durable; retry exact originals after lease expiry',
      });
    }
  }

  private identity(input: NormalizedExternalInbound, actor: AuthUser) {
    return intakeHash({
      tenantId: actor.tenantId,
      supplierCompanyId: input.supplierCompanyId,
      reference: input.normalizedReference,
    });
  }
  private findGroup(input: NormalizedExternalInbound, actor: AuthUser, db: Db) {
    return db.externalInboundGroup.findFirst({
      where: {
        tenantId: actor.tenantId,
        supplierCompanyId: input.supplierCompanyId,
        referenceNormalized: input.normalizedReference,
      },
    });
  }
  private async parents(
    input: NormalizedExternalInbound,
    actor: AuthUser,
    db: Db,
    readOnly = false,
  ) {
    const ids = [
      ...new Set(input.lines.map((line) => line.purchaseOrderId)),
    ].sort();
    const parents = await db.procPurchaseOrder.findMany({
      where: {
        tenantId: actor.tenantId,
        id: { in: ids },
        supplierCompanyId: input.supplierCompanyId,
      },
      include: { lines: true },
      orderBy: { id: 'asc' },
    });
    if (parents.length !== ids.length)
      throw new NotFoundException(
        'Every leg must name a visible actual supplier PO',
      );
    for (const parent of parents) {
      if (readOnly) continue;
      const historical = isHistoricalPurchaseOrder(parent);
      if (historical !== (input.executionAssessment === 'historical'))
        throw new ConflictException(
          'Mixed active/history parents are not allowed',
        );
      if (
        !historical &&
        (!parent.supplierConfirmedAt ||
          ![
            'confirmed_by_supplier',
            'in_transit',
            'partially_received',
          ].includes(parent.status))
      )
        throw new ConflictException(
          'Authoritative native supplier confirmation required',
        );
      const snapshot = parent.externalSourceJson as {
        input?: {
          lines?: Array<{
            lineId: string;
            productId?: string | null;
            uom?: string | null;
          }>;
        };
      } | null;
      if (
        historical &&
        (!parent.externalSourceHash || !Array.isArray(snapshot?.input?.lines))
      )
        throw new ConflictException(
          'Historical parent requires its proven immutable source',
        );
      for (const line of input.lines.filter(
        (line) => line.purchaseOrderId === parent.id,
      )) {
        const source = historical
          ? snapshot!.input!.lines!.find(
              (item) => item.lineId === line.sourceLineId,
            )
          : parent.lines.find((item) => item.id === line.sourceLineId);
        if (!source)
          throw new ConflictException(
            'Selected line does not belong to its actual PO',
          );
        if (
          (source.productId ?? null) !== line.productId ||
          (source.uom ?? null) !== line.uom
        )
          throw new ConflictException(
            'Source product/UOM changed; review actual source',
          );
        if (!historical && !source.productId)
          throw new ConflictException({
            code: 'INBOUND_PARENT_PRODUCT_UNMAPPED',
            message: 'Map unknown product before active inbound reservation',
            purchaseOrderId: parent.id,
            lineId: line.sourceLineId,
          });
      }
    }
    return parents;
  }
  private async reconcile(
    input: NormalizedExternalInbound,
    files: ReviewedIntakeSource[],
    actor: AuthUser,
    db: Db,
  ): Promise<IntakeReconciliation> {
    const supplier = await this.supplier(input.supplierCompanyId, actor, db);
    const authority = await this.currentActor(actor, db);
    const parents = await this.parents(input, actor, db);
    const ids = [
      ...new Set(
        input.lines.flatMap((line) => (line.productId ? [line.productId] : [])),
      ),
    ].sort();
    const products = await db.catalogProduct.findMany({
      where: { tenantId: actor.tenantId, id: { in: ids }, isActive: true },
      select: { id: true, baseUomCode: true, defaultName: true },
      orderBy: { id: 'asc' },
    });
    if (products.length !== ids.length)
      throw new NotFoundException(
        'Selected products must be currently visible',
      );
    const group = await this.findGroup(input, actor, db);
    const blockingReasons: string[] = [];
    if (input.executionAssessment === 'unknown')
      blockingReasons.push('execution_not_confirmed');
    if (group && group.sourceHash !== inboundSourceHash(input, files))
      blockingReasons.push('source_reference_conflict');
    const supplierOrders = await db.procPurchaseOrder.findMany({
      where: {
        tenantId: actor.tenantId,
        supplierCompanyId: input.supplierCompanyId,
      },
      select: { poNo: true },
    });
    const legacy = await db.logShipment.findMany({
      where: {
        tenantId: actor.tenantId,
        externalGroupId: null,
        OR: [
          {
            sourcePurchaseOrder: { supplierCompanyId: input.supplierCompanyId },
          },
          {
            linkedPurchaseOrderNo: { in: supplierOrders.map((po) => po.poNo) },
          },
        ],
      },
      select: {
        id: true,
        shipmentNo: true,
        billOfLadingNo: true,
        trackingRef: true,
      },
    });
    const related = legacy.filter((leg) =>
      [leg.shipmentNo, leg.billOfLadingNo, leg.trackingRef].some(
        (reference) =>
          reference &&
          normalizeSourceReference(reference) === input.normalizedReference,
      ),
    );
    const trades = await db.procDirectTradeRecord.findMany({
      where: {
        tenantId: actor.tenantId,
        supplierCompanyId: input.supplierCompanyId,
      },
      select: {
        id: true,
        recordNo: true,
        purchaseReference: true,
        trackingRef: true,
      },
    });
    const relatedTrades = trades.filter((trade) =>
      [trade.recordNo, trade.purchaseReference, trade.trackingRef].some(
        (reference) =>
          reference &&
          normalizeSourceReference(reference) === input.normalizedReference,
      ),
    );
    if (related.length || relatedTrades.length)
      blockingReasons.push('unproven_related_source');
    const reservations =
      input.executionAssessment === 'active'
        ? await db.logShipmentLine.findMany({
            where: {
              tenantId: actor.tenantId,
              purchaseOrderLineId: {
                in: input.lines.map((line) => line.sourceLineId),
              },
              shipment: {
                direction: 'incoming',
                origin: { not: 'external_history' },
                status: { notIn: ['closed', 'historical_executed'] },
                ...(group
                  ? {
                      OR: [
                        { externalGroupId: null },
                        { externalGroupId: { not: group.id } },
                      ],
                    }
                  : {}),
              },
            },
            select: {
              purchaseOrderLineId: true,
              quantity: true,
              shortageQty: true,
              receivedQty: true,
            },
          })
        : [];
    for (const line of input.lines)
      if (input.executionAssessment === 'active') {
        const source = parents
          .find((po) => po.id === line.purchaseOrderId)!
          .lines.find((item) => item.id === line.sourceLineId)!;
        const allocated = reservations
          .filter((item) => item.purchaseOrderLineId === line.sourceLineId)
          .reduce(
            (sum, item) =>
              sum.add(
                Prisma.Decimal.max(
                  0,
                  item.quantity.sub(item.shortageQty).sub(item.receivedQty),
                ),
              ),
            new Prisma.Decimal(0),
          );
        if (
          new Prisma.Decimal(line.quantity!).gt(
            Prisma.Decimal.max(
              0,
              source.confirmedQty.sub(source.receivedQty).sub(allocated),
            ),
          )
        )
          blockingReasons.push(
            `insufficient_confirmed_quantity:${line.lineId}`,
          );
      }
    return {
      unmatchedLineIds: input.lines
        .filter((line) => !line.productId)
        .map((line) => line.lineId),
      blockingReasons,
      details: jsonObject(
        {
          supplier,
          authority,
          products,
          parents: parents.map((parent) => ({
            id: parent.id,
            poNo: parent.poNo,
            origin: parent.origin,
            sourceHash: parent.externalSourceHash,
            // Digests bind the full authoritative snapshot without exposing prices.
            sourceDigest: intakeHash(parent.externalSourceJson),
            linesDigest: intakeHash(
              parent.lines
                .map((line) => ({
                  id: line.id,
                  productId: line.productId,
                  uom: line.uom,
                  confirmedQty: line.confirmedQty.toString(),
                }))
                .sort((a, b) => a.id.localeCompare(b.id)),
            ),
          })),
          canonical: group
            ? {
                id: group.id,
                sourceHash: group.sourceHash,
                differences:
                  group.sourceHash === inboundSourceHash(input, files)
                    ? []
                    : this.differences(group.sourceJson, input, actor),
              }
            : null,
          related,
          relatedTrades,
        },
        'inbound reconciliation',
      ),
    };
  }
  private async revalidate(
    preview: ExternalIntakePreview,
    actor: AuthUser,
    db: Db,
  ) {
    this.authorize(actor, true);
    await this.currentActor(actor, db, true);
    const input = preview.input as unknown as NormalizedExternalInbound;
    const current = await this.reconcile(input, preview.files, actor, db);
    if (
      current.blockingReasons.length ||
      ['supplier', 'authority', 'products', 'parents'].some(
        (key) =>
          intakeHash(current.details[key]) !==
          intakeHash(preview.reconciliation.details[key]),
      )
    )
      throw new ConflictException({
        code: 'INBOUND_PREVIEW_STALE',
        reasons: current.blockingReasons,
      });
    await this.verifyCanonicalOriginals(preview, actor, db);
  }
  private async verifyCanonicalOriginals(
    preview: ExternalIntakePreview,
    actor: AuthUser,
    db: Db,
    requireReady = false,
  ) {
    const input = preview.input as unknown as NormalizedExternalInbound;
    const group = await this.findGroup(input, actor, db);
    if (group) {
      const legs = await db.logShipment.findMany({
        where: { externalGroupId: group.id, tenantId: actor.tenantId },
        orderBy: { sourcePurchaseOrderId: 'asc' },
      });
      for (const expected of preview.canonicalEntities)
        if (
          !legs.some(
            (leg) =>
              leg.id === expected.entityId &&
              leg.sourcePurchaseOrderId === expected.parentPurchaseOrderId,
          )
        )
          throw this.conflict();
      for (const original of (
        group.sourceJson as unknown as { files: Originals }
      ).files) {
        const ready = await db.attachment.findFirst({
          where: {
            tenantId: actor.tenantId,
            sharedOperationKeyHash: original.storageIdentity,
            uploadState: 'ready',
          },
          select: { id: true },
        });
        if (!ready && requireReady)
          throw new ConflictException('Canonical original is not ready');
        if (ready)
          await this.attachments.readVerifiedStoredIntakeSource(
            ready.id,
            actor,
            original,
            legs.map((leg) => ({
              entityType: 'shipment' as const,
              entityId: leg.id,
            })),
            db === this.prisma ? undefined : (db as Prisma.TransactionClient),
          );
      }
    }
  }
  private async lockSource(
    tx: Prisma.TransactionClient,
    input: NormalizedExternalInbound,
    actor: AuthUser,
  ) {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${`external-inbound:${this.identity(input, actor)}`}, 0::bigint))`,
    );
    if (!(await lockAuthUserActorFence(tx, actor.tenantId, actor.id)))
      throw new ForbiddenException('Current actor unavailable');
    for (const role of [...actor.roles].sort())
      await tx.$queryRaw(
        Prisma.sql`SELECT code FROM auth_roles WHERE code = ${role} AND "tenantId" = ${actor.tenantId} FOR SHARE`,
      );
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM crm_companies WHERE id = ${input.supplierCompanyId}::uuid AND "tenantId" = ${actor.tenantId} FOR SHARE`,
    );
    await tx.$queryRaw(
      Prisma.sql`SELECT id FROM crm_company_roles WHERE "companyId" = ${input.supplierCompanyId}::uuid FOR SHARE`,
    );
    for (const id of [
      ...new Set(input.lines.map((line) => line.purchaseOrderId)),
    ].sort()) {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(actor.tenantId!, id)}))`,
      );
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM proc_purchase_orders WHERE id = ${id}::uuid AND "tenantId" = ${actor.tenantId} FOR SHARE`,
      );
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM proc_purchase_order_lines WHERE "purchaseOrderId" = ${id}::uuid AND "tenantId" = ${actor.tenantId} ORDER BY id FOR SHARE`,
      );
    }
    for (const id of [
      ...new Set(
        input.lines.flatMap((line) => (line.productId ? [line.productId] : [])),
      ),
    ].sort())
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM catalog_products WHERE id = ${id}::uuid AND "tenantId" = ${actor.tenantId} FOR SHARE`,
      );
  }
  private conflict() {
    return new ConflictException({
      code: 'INBOUND_SOURCE_CONFLICT',
      message:
        'Supplier/shipment reference has different or unproven facts/originals',
    });
  }
  private differences(
    snapshot: unknown,
    input: NormalizedExternalInbound,
    actor: AuthUser,
  ) {
    const project = (source: unknown) =>
      externalInboundSourceView(
        {
          reference: input.sourceReference,
          issuedAt: input.sourceIssuedAt ?? null,
          snapshot: source as Record<string, unknown>,
        },
        actor,
      )!.snapshot.input as Record<string, unknown>;
    const existing = project(snapshot);
    const incoming = project({ input });
    return [...new Set([...Object.keys(existing), ...Object.keys(incoming)])]
      .filter(
        (field) =>
          intakeHash(existing[field] ?? null) !==
          intakeHash(incoming[field] ?? null),
      )
      .map((field) => ({
        field,
        existing: existing[field] ?? null,
        incoming: incoming[field] ?? null,
      }));
  }
  private view(preview: ExternalIntakePreview, actor: AuthUser) {
    const input = preview.input as unknown as NormalizedExternalInbound;
    const source = externalInboundSourceView(
      {
        reference: input.sourceReference,
        issuedAt: input.sourceIssuedAt ?? null,
        snapshot: { input },
      },
      actor,
    )!;
    // Re-project stored differences after any field-permission change. Neither
    // the ledger nor the tenant cache is mutated by a restricted response.
    const reconciliation = JSON.parse(
      JSON.stringify(preview.reconciliation),
    ) as IntakeReconciliation;
    const canonical = reconciliation.details.canonical;
    if (
      canonical &&
      typeof canonical === 'object' &&
      !Array.isArray(canonical) &&
      Array.isArray(canonical.differences)
    ) {
      const permitted = new Set(Object.keys(source.snapshot.input as object));
      canonical.differences = canonical.differences.filter((difference) => {
        if (
          !difference ||
          typeof difference !== 'object' ||
          Array.isArray(difference) ||
          typeof difference.field !== 'string'
        )
          return false;
        const cost = actor.permissions.includes('pricing.cost.read');
        const terms = actor.permissions.includes('pricing.supplier_terms.read');
        // A line-array difference may include source prices; show only with cost.
        return (
          permitted.has(difference.field) &&
          (!['currencyCode', 'declaredTotal', 'lines'].includes(
            difference.field,
          ) ||
            cost) &&
          (!['paymentTerms', 'incoterm'].includes(difference.field) || terms) &&
          (difference.field !== 'assertions' || (cost && terms))
        );
      });
    }
    return {
      previewId: preview.id,
      previewHash: preview.previewHash,
      expiresAt: preview.expiresAt,
      ledgerStatus: preview.status,
      input: source.snapshot.input,
      reconciliation,
      files: preview.files,
      canonicalEntities: preview.canonicalEntities,
      receipt: preview.receipt ? { ...preview.receipt, reconciliation } : null,
    };
  }

  private authorize(actor: AuthUser, write: boolean) {
    if (
      !actor ||
      actor.tenantId !== this.tenant.getTenantId() ||
      !actor.permissions.includes('shipment.read') ||
      (write && !actor.permissions.includes('shipment.write'))
    )
      throw new ForbiddenException('Missing shipment permission or tenant');
    if (!this.prisma.connectionEnabled)
      throw new ServiceUnavailableException({
        code: 'INTAKE_STORAGE_UNAVAILABLE',
        message: 'External intake requires durable PostgreSQL storage',
      });
    assertIntakeUuid(actor.id, 'actor.id');
  }
  private async currentActor(actor: AuthUser, db: Db, write = false) {
    const user = await db.authUser.findFirst({
      where: { id: actor.id, tenantId: actor.tenantId, isActive: true },
      select: {
        id: true,
        rolesJson: true,
        permissionsJson: true,
        authorizationEpoch: true,
      },
    });
    if (!user)
      throw new ForbiddenException('Current intake actor is unavailable');
    const roles = Array.isArray(user.rolesJson)
      ? user.rolesJson.filter(
          (role): role is string => typeof role === 'string',
        )
      : [];
    let stored = await db.authRole.findMany({
      where: { tenantId: actor.tenantId, code: { in: roles } },
      orderBy: { code: 'asc' },
    });
    if (db !== this.prisma && stored.length) {
      // Freeze the discovered positive role rows before they authorize effects;
      // a row inserted after discovery cannot enter this authorization decision.
      stored = await db.$queryRaw<
        typeof stored
      >(Prisma.sql`SELECT * FROM auth_roles
        WHERE "tenantId" = ${actor.tenantId} AND code IN (${Prisma.join(stored.map((role) => role.code))}) ORDER BY code FOR SHARE`);
    }
    const permissions = new Set(
      roles.flatMap((code) => {
        const value = stored.find(
          (role) => role.code === code,
        )?.permissionsJson;
        return Array.isArray(value)
          ? value.filter((entry): entry is string => typeof entry === 'string')
          : (DEFAULT_ROLE_CATALOG.find((role) => role.code === code)
              ?.permissions ?? []);
      }),
    );
    if (
      !permissions.has('shipment.read') ||
      (write && !permissions.has('shipment.write'))
    )
      throw new ForbiddenException(
        'Current actor no longer has shipment authority',
      );
    if (intakeHash([...roles].sort()) !== intakeHash([...actor.roles].sort()))
      throw new ForbiddenException(
        'Actor role state changed; refresh authentication',
      );
    return { ...user, rolePermissions: [...permissions].sort() };
  }
  private async supplier(
    id: string,
    actor: AuthUser,
    db: Db,
    inspection = false,
  ) {
    const supplier = await db.crmCompany.findFirst({
      where: {
        id,
        tenantId: actor.tenantId,
        ...(inspection
          ? {}
          : { isActive: true, roles: { some: { roleType: 'supplier' } } }),
      },
      select: { id: true, displayName: true, managerUserId: true },
    });
    if (!supplier || !CompaniesService.isVisibleTo(supplier, actor))
      throw new NotFoundException('Active visible supplier not found');
    return supplier;
  }
  private async verifyFiles(
    preview: ExternalIntakePreview,
    sources: IntakeMultipartSource[],
    actor: AuthUser,
    tx: Prisma.TransactionClient,
  ) {
    verifyMultipartSources(preview.files, sources);
    await this.attachments.fenceInboundIntakeSources(
      preview.files.flatMap((file) =>
        file.upstreamAttachmentId ? [file.upstreamAttachmentId] : [],
      ),
      actor,
      tx,
    );
    await this.verifyUpstreamOriginals(preview, actor, tx);
  }
  private async verifyUpstreamOriginals(
    preview: ExternalIntakePreview,
    actor: AuthUser,
    tx?: Prisma.TransactionClient,
  ) {
    for (const file of preview.files)
      if (file.upstreamAttachmentId) {
        const upstream = await this.attachments.readVerifiedInboundIntakeSource(
          file.upstreamAttachmentId,
          actor,
          file,
          tx,
        );
        if (
          intakeHash({ kind: 'inbound_email', ...upstream.provenance }) !==
          intakeHash(file.origin)
        )
          throw this.conflict();
      }
  }
}
