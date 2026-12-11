import { canReadSupplierTiers } from '../auth/supplier-tier-visibility';
import { supplierTierBasis, readSupplierPriceSchedule, type SupplierTierBasis } from './supplier-price-tiers';
import { assertOperationalPurchaseOrder, isHistoricalPurchaseOrder, type PurchaseOrderOrigin } from './purchase-order-origin';
import { checkPurchaseOrder, checkPurchasingQualification, qualificationProducts } from './supplier-qualification';
import { lockAuthUserActorFence } from '../auth/auth-user-fence';
import { DEFAULT_ROLE_CATALOG } from '../auth/auth.seed';
import { assertOperationalSalesOrder } from '../sales-orders/sales-order-history';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { externalOrderAmount } from './external-purchase-order.types';
import { externalPurchaseOrderSourceView } from './external-purchase-order-source-view';
import { Prisma, type ProcPurchaseOrder } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { lockFinanceEntry } from '../balances/finance-entry-lock';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { SHIPMENT_EXECUTION_STATUSES } from '../logistics/logistics.types';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { AlertsService } from '../alerts/alerts.service';
import { purchaseOrderInboundLockKey } from './purchase-order-inbound-lock';
import type {
  AmendPurchaseOrderRequest,
  MapExternalPurchaseOrderLineRequest,
  CancelPurchaseOrderRequest,
  ConfirmPurchaseOrderRequest,
  PurchaseOrderCommunicationChannel,
  PurchaseOrderCommunicationEvidence,
  PurchaseOrderConversionResult,
  PurchaseOrderSupplierException,
  PurchaseOrderWorkspace,
  RecordPurchaseOrderExceptionRequest,
  SendPurchaseOrderRequest,
} from './procurement.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const COMMUNICATION_CHANNELS = new Set<PurchaseOrderCommunicationChannel>([
  'email',
  'phone',
  'whatsapp',
  'portal',
  'other',
]);

type Tx = Prisma.TransactionClient;
const LEGACY_CANCEL_STATUSES = ['draft', 'sent', 'supplier_exception'];
type DemandCoverageRow = Prisma.ProcDemandGroupItemGetPayload<{
  include: {
    purchaseOrderLines: { include: { purchaseOrder: true } };
  };
}>;

@Injectable()
export class PurchaseOrderCommitmentService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly auditService: AuditService,
    private readonly tasksService: TasksService,
    @Inject(forwardRef(() => AlertsService))
    private readonly alertsService: AlertsService,
  ) {}

  /** Imported issue evidence starts waiting work without replaying send/SMTP. */
  async recordExternalIssueWork(tx: Tx, purchaseOrderId: string, actor: AuthUser) {
    const tenantId = this.assertActor(actor);
    const po = await tx.procPurchaseOrder.findFirst({ where: { id: purchaseOrderId, tenantId } });
    if (!po || po.origin !== 'external_document' || po.status !== 'sent' || !po.externalSourceHash)
      throw new ConflictException('External issue work requires a source-bound issued PO');
    await this.ensurePurchaseOrderTask(tx, po, actor);
    return this.tasksService.transitionControlledSourceTask({
      sourceType: 'purchase_order', sourceId: po.id, status: 'waiting',
      nextAction: 'Obtain explicit supplier confirmation or record non-response',
      transition: 'purchase_order.external_issue_recorded',
      waitingPartyType: 'supplier', waitingPartyId: po.supplierCompanyId,
      waitingPartyName: po.supplierCompanyName,
      waitingReason: 'Existing externally issued purchase order; supplier confirmation is not yet recorded',
    }, actor, tx);
  }

  async convertAwards(
    demandGroupId: string,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<PurchaseOrderConversionResult> {
    this.assertDatabase();
    this.assertUuid(demandGroupId, 'demandGroupId');
    const tenantId = this.assertActor(actor);
    const key = this.operationKey(operationKey);
    const kind = 'convert_awards';
    const requestHash = this.hash(stableStringify({ demandGroupId }));
    const rememberedAudits: Array<Awaited<
      ReturnType<AuditService['recordEventDurably']>
    >> = [];

    const result = await this.prisma.$transaction(async (tx) => {
      const replay = await this.reserveOperation(
        tx,
        { tenantId, actor, kind, key, requestHash, demandGroupId },
      );
      if (replay.existing) {
        return {
          ...(replay.response as unknown as PurchaseOrderConversionResult),
          replayed: true,
        };
      }

      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`po-convert:${tenantId}:${demandGroupId}`}))`,
      );
      const group = await tx.procDemandGroup.findFirst({
        where: { id: demandGroupId, tenantId },
        include: {
          sourceSalesOrder: true,
          items: true,
          demandAwards: {
            include: {
              purchaseOrderLine: { select: { purchaseOrderId: true } },
              demandItem: true,
              offerLine: true,
              offer: {
                include: {
                  supplierInquiry: {
                    include: { supplierCompany: true },
                  },
                },
              },
            },
            orderBy: { createdAt: 'asc' },
          },
        },
      });
      if (!group) throw new NotFoundException('Demand group not found');
      if (group.status !== 'awarded') {
        throw new ConflictException(
          `Demand group is ${group.status}; complete supplier awards before creating purchase orders`,
        );
      }
      if (!group.sourceSalesOrder || group.sourceSalesOrder.status !== 'confirmed') {
        throw new ConflictException(
          'Purchase orders require a confirmed source sales order',
        );
      }
      assertOperationalSalesOrder(group.sourceSalesOrder);
      if (group.demandAwards.length === 0) {
        throw new ConflictException('Demand group has no supplier awards');
      }
      for (const item of group.items) {
        const awardedQuantity = group.demandAwards
          .filter((award) => award.demandItemId === item.id)
          .reduce(
            (sum, award) => sum.add(award.quantity),
            new Prisma.Decimal(0),
          );
        const requiredQuantity = new Prisma.Decimal(item.needQty);
        if (awardedQuantity.lt(requiredQuantity)) {
          throw new ConflictException(
            `Demand item ${item.id} is not fully awarded`,
          );
        }
        if (awardedQuantity.gt(requiredQuantity)) {
          throw new ConflictException(
            `Demand item ${item.id} awards exceed the open quantity`,
          );
        }
        if (!new Prisma.Decimal(item.awardedQty).equals(awardedQuantity)) {
          throw new ConflictException(
            `Demand item ${item.id} award projection does not match immutable awards`,
          );
        }
      }

      const alreadyConvertedIds = new Set(
        group.demandAwards
          .map((award) => award.purchaseOrderLine?.purchaseOrderId)
          .filter((id): id is string => Boolean(id)),
      );
      const unconverted = group.demandAwards.filter(
        (award) => !award.purchaseOrderLine,
      );
      const createdIds: string[] = [];

      if (unconverted.length > 0) {
        await tx.$executeRaw(
          Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`po-number:${tenantId}:${new Date().getUTCFullYear()}`}))`,
        );
        let nextSequence = await this.nextPoSequence(tx, tenantId);
        const buckets = new Map<string, typeof unconverted>();
        for (const award of unconverted) {
          const supplierCompany = award.offer.supplierInquiry?.supplierCompany;
          if (!supplierCompany || !award.offer.supplierInquiry?.supplierCompanyId) {
            throw new ConflictException(
              `Supplier offer ${award.offer.offerNo} has no tenant-bound supplier company`,
            );
          }
          const paymentTerms =
            award.offer.paymentTerms?.trim() ||
            supplierCompany.defaultPaymentTerms?.trim() ||
            'Not supplied';
          const incoterm =
            award.offer.incoterm?.trim() ||
            supplierCompany.defaultIncoterm?.trim() ||
            'Not supplied';
          const bucketKey = stableStringify({
            supplierCompanyId: supplierCompany.id,
            currencyCode: award.currency,
            paymentTerms,
            incoterm,
          });
          const bucket = buckets.get(bucketKey) ?? [];
          bucket.push(award);
          buckets.set(bucketKey, bucket);
        }

        for (const awards of buckets.values()) {
          const first = awards[0]!;
          const inquiry = first.offer.supplierInquiry!;
          const supplier = inquiry.supplierCompany!;
          const currencyCode = first.currency;
          const paymentTerms =
            first.offer.paymentTerms?.trim() ||
            supplier.defaultPaymentTerms?.trim() ||
            'Not supplied';
          const incoterm =
            first.offer.incoterm?.trim() ||
            supplier.defaultIncoterm?.trim() ||
            'Not supplied';
          const poId = randomUUID();
          await checkPurchasingQualification(tx, actor, { subjectId: poId, action: 'create_from_award',
            supplierCompanyId: supplier.id, productIds: awards.flatMap((award) =>
              qualificationProducts(award.offerLine.alternativeProductId ?? award.offerLine.productId, award.demandItem.productId)) });
          const poNo = this.poNumber(nextSequence++);
          const now = new Date();
          const leadDays = Math.max(
            ...awards.map((award) => award.offer.leadTimeDays),
            0,
          );
          const etaDate = new Date(
            now.getTime() + leadDays * 86_400_000,
          )
            .toISOString()
            .slice(0, 10);
          const total = awards.reduce(
            (sum, award) =>
              sum.add(
                (award.tierPricingBasis as SupplierTierBasis | null)?.lineTotal ?? new Prisma.Decimal(award.quantity).mul(award.unitPrice),
              ),
            new Prisma.Decimal(0),
          );
          const sourceOffers = Array.from(
            new Map(
              awards.map((award) => [
                award.offerId,
                {
                  id: award.offerId,
                  offerNo: award.offer.offerNo,
                  supplierCompanyName: award.offer.supplierCompanyName,
                },
              ]),
            ).values(),
          );
          const lineSnapshots = awards.map((award) => {
            const quantity = new Prisma.Decimal(award.quantity);
            const unitCost = new Prisma.Decimal(award.unitPrice);
            const tierBasis = award.tierPricingBasis as SupplierTierBasis | null;
            if (tierBasis) {
              const exact = new Prisma.Decimal(tierBasis.lineTotal);
              if (exact.decimalPlaces() > 6 || exact.gte('1000000000000')) throw new ConflictException('The tier total exceeds the purchase-order line precision');
            }
            return {
              id: randomUUID(),
              demandAwardId: award.id,
              demandItemId: award.demandItemId,
              sourceOfferLineId: award.offerLineId,
              sourceSalesOrderLineId: award.demandItem.sourceId,
              productId: this.uuidOrNull(award.demandItem.productId),
              requestedText: award.demandItem.description,
              productName: award.demandItem.description,
              description: award.demandItem.description,
              quantity,
              confirmedQty: new Prisma.Decimal(0),
              receivedQty: new Prisma.Decimal(0),
              uom: award.demandItem.uom,
              unitCost,
              currencyCode,
              lineTotal: tierBasis ? new Prisma.Decimal(tierBasis.lineTotal) : quantity.mul(unitCost),
              sourceEvidence: {
                awardId: award.id,
                demandGroupId,
                demandItemId: award.demandItemId,
                offerId: award.offerId,
                offerNo: award.offer.offerNo,
                offerLineId: award.offerLineId,
                supplierReference: award.offer.supplierReference,
                validUntil: award.validUntil?.toISOString() ?? null,
                moq: award.moq?.toString() ?? null,
                multiples: award.multiples?.toString() ?? null,
                ...(tierBasis ? { tierPricingBasis: tierBasis } : {}),
                awardedByUserId: award.createdByUserId,
                awardedAt: award.createdAt.toISOString(),
              },
            };
          });
          const uiLines = lineSnapshots.map((line) => ({
            id: line.id,
            requestedText: line.requestedText,
            productName: line.productName,
            productId: line.productId,
            quantity: line.quantity.toNumber(),
            receivedQty: 0,
            confirmedQty: 0,
            uom: line.uom,
            unitCost: this.money(currencyCode, line.unitCost),
            lineTotal: this.money(currencyCode, line.lineTotal),
            freightCost: null,
            customsCost: null,
            brokerFee: null,
            otherCost: null,
            landedCostPerUnit: null,
            moq: null,
            moqWarning: null,
            alternativeProductName: null,
            isSubstitution: false,
            demandAwardId: line.demandAwardId,
            demandItemId: line.demandItemId,
            sourceOfferLineId: line.sourceOfferLineId,
            sourceSalesOrderLineId: line.sourceSalesOrderLineId,
          }));
          const timeline = [
            {
              at: now.toISOString(),
              label: 'Purchase order created from immutable supplier awards',
              actor: actor.displayName || actor.login,
            },
          ];

          await tx.procPurchaseOrder.create({
            data: {
              id: poId,
              tenantId,
              poNo,
              status: 'draft',
              supplierCompanyId: supplier.id,
              supplierCompanyName: supplier.displayName,
              responsibleUser: actor.displayName || actor.login,
              linkedOrderNo: group.sourceSalesOrder.orderNo,
              totalAmount: this.money(currencyCode, total),
              currencyCode,
              etaDate,
              paymentTerms,
              incoterm,
              nextAction:
                paymentTerms === 'Not supplied' || incoterm === 'Not supplied'
                  ? 'Resolve missing supplier terms before sending the purchase order.'
                  : 'Review source evidence and send the purchase order to the supplier.',
              linesJson: uiLines as unknown as Prisma.InputJsonValue,
              linkedSalesOrderJson: {
                id: group.sourceSalesOrder.id,
                orderNo: group.sourceSalesOrder.orderNo,
                status: group.sourceSalesOrder.status,
              },
              sourceOfferId: first.offerId,
              sourceOfferJson: {
                ...sourceOffers[0]!,
                sources: sourceOffers,
              },
              linkedShipmentsJson: [],
              timelineJson: timeline,
              sourceDemandGroupId: demandGroupId,
              conversionOperationId: replay.operationId,
              lines: {
                create: lineSnapshots.map((line) => ({
                  id: line.id,
                  tenantId,
                  demandAwardId: line.demandAwardId,
                  demandItemId: line.demandItemId,
                  sourceOfferLineId: line.sourceOfferLineId,
                  sourceSalesOrderLineId: line.sourceSalesOrderLineId,
                  productId: line.productId,
                  description: line.description,
                  quantity: line.quantity,
                  confirmedQty: line.confirmedQty,
                  receivedQty: line.receivedQty,
                  uom: line.uom,
                  unitCost: line.unitCost,
                  currencyCode,
                  lineTotal: line.lineTotal,
                  sourceEvidenceJson:
                    line.sourceEvidence as unknown as Prisma.InputJsonValue,
                })),
              },
            },
          });
          await tx.procSupplierOffer.updateMany({
            where: {
              tenantId,
              id: { in: sourceOffers.map((source) => source.id) },
              status: 'reviewed',
            },
            data: { status: 'selected' },
          });
          await this.tasksService.ensureCaptureTask(
            {
              captureId: poId,
              durableSourceId: poId,
              sourceType: 'purchase_order',
              sourceLabel: poNo,
              title: `Send ${poNo} to ${supplier.displayName}`,
              detail: `Created from awarded demand ${group.label}.`,
              nextAction:
                paymentTerms === 'Not supplied' || incoterm === 'Not supplied'
                  ? 'Resolve missing supplier terms before sending the PO'
                  : 'Review and send the PO to the supplier',
              responsibleRoleCode: 'purchaser',
              processKey: 'purchase_order_commitment',
              dueAt: group.deadlineAt?.toISOString() ?? null,
              actorType: 'human',
              actorId: actor.id,
              actorName: actor.displayName || actor.login,
              actorRoleCode: actor.roles[0] ?? null,
              companyId: supplier.id,
              companyName: supplier.displayName,
            },
            tx,
          );
          rememberedAudits.push(
            await this.auditService.recordEventDurably(
              {
                actorUserId: actor.id,
                actorLogin: actor.login,
                action: 'purchase_order.created_from_awards',
                entityType: 'purchase_order',
                entityId: poId,
                entityLabel: poNo,
                detail: {
                  demandGroupId,
                  awardIds: awards.map((award) => award.id),
                  supplierCompanyId: supplier.id,
                  currencyCode,
                  totalAmount: total.toFixed(2),
                },
              },
              randomUUID(),
              tx,
            ),
          );
          createdIds.push(poId);
        }
      }

      const purchaseOrderIds = Array.from(
        new Set([...alreadyConvertedIds, ...createdIds]),
      );
      const purchaseOrders = await tx.procPurchaseOrder.findMany({
        where: { tenantId, id: { in: purchaseOrderIds } },
        include: { lines: true },
        orderBy: { poNo: 'asc' },
      });
      const response: PurchaseOrderConversionResult = {
        demandGroupId,
        purchaseOrders: purchaseOrders.map((po) => ({
          id: po.id,
          poNo: po.poNo,
          supplierCompanyId: po.supplierCompanyId!,
          supplierCompanyName: po.supplierCompanyName,
          currencyCode: po.currencyCode,
          lineCount: po.lines.length,
          totalAmount: po.totalAmount,
        })),
        replayed: false,
      };
      await this.completeOperation(tx, replay.operationId, response);
      rememberedAudits.push(
        await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'procurement.demand_awards_converted',
            entityType: 'demand_group',
            entityId: demandGroupId,
            entityLabel: group.label,
            detail: {
              purchaseOrderIds,
              createdPurchaseOrderIds: createdIds,
            },
          },
          randomUUID(),
          tx,
        ),
      );
      return response;
    });

    for (const audit of rememberedAudits) this.auditService.rememberEvent(audit);
    return result;
  }

  async send(
    purchaseOrderId: string,
    body: SendPurchaseOrderRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<PurchaseOrderWorkspace> {
    this.assertEvidence(body);
    return this.mutatePurchaseOrder(
      'send',
      purchaseOrderId,
      body,
      actor,
      operationKey,
      async (tx, po, operationId, rememberedAudits) => {
        if (!['draft', 'supplier_exception'].includes(po.status)) {
          throw new ConflictException(
            `Purchase order cannot be sent from ${po.status}`,
          );
        }
        this.assertExpectedRevision(po.revision, body.expectedRevision);
        if (po.paymentTerms === 'Not supplied' || po.incoterm === 'Not supplied') {
          throw new ConflictException(
            'Resolve payment terms and Incoterm before sending the purchase order',
          );
        }
        const communicationId = await this.createCommunication(
          tx,
          po.id,
          operationId,
          'sent',
          'outbound',
          body,
          actor,
        );
        const now = new Date();
        const timeline = this.prependTimeline(po.timelineJson, {
          at: now.toISOString(),
          label: `Purchase order sent via ${body.channel}`,
          actor: actor.displayName || actor.login,
        });
        await tx.procPurchaseOrder.update({
          where: { id: po.id },
          data: {
            status: 'sent',
            sentAt: this.parseDate(body.occurredAt, 'occurredAt'),
            sentByUserId: actor.id,
            sentCommunicationJson: {
              communicationId,
              channel: body.channel,
              counterparty: body.counterparty.trim(),
              externalRef: body.externalRef.trim(),
            },
            supplierExceptionJson: Prisma.JsonNull,
            nextAction: 'Await supplier confirmation and record any exception.',
            timelineJson: timeline,
          },
        });
        await this.ensurePurchaseOrderTask(tx, po, actor);
        const taskTransition = await this.tasksService.transitionControlledSourceTask(
          {
            sourceType: 'purchase_order',
            sourceId: po.id,
            status: 'waiting',
            nextAction: 'Follow supplier confirmation or record non-response',
            transition: 'purchase_order.sent',
            waitingPartyType: 'supplier',
            waitingPartyId: po.supplierCompanyId,
            waitingPartyName: po.supplierCompanyName,
            waitingReason: 'Purchase order sent; supplier confirmation pending',
          },
          actor,
          tx,
        );
        rememberedAudits.push(...taskTransition.audits);
        rememberedAudits.push(
          await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'purchase_order.sent',
              entityType: 'purchase_order',
              entityId: po.id,
              entityLabel: po.poNo,
              detail: { communicationId, channel: body.channel },
            },
            randomUUID(),
            tx,
          ),
        );
      },
    );
  }

  async amend(
    purchaseOrderId: string,
    body: AmendPurchaseOrderRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<PurchaseOrderWorkspace> {
    const paymentTerms = this.requiredText(body.paymentTerms, 'paymentTerms');
    const incoterm = this.requiredText(body.incoterm, 'incoterm');
    const reason = this.requiredText(body.reason, 'reason');
    if (body.repriceLines !== undefined && (!Array.isArray(body.repriceLines) || !body.repriceLines.length))
      throw new BadRequestException('Specify the tier-priced lines to amend');
    if (body.repriceLines && !canReadSupplierTiers(actor)) throw new ForbiddenException('Supplier price schedule permissions are required');
    return this.mutatePurchaseOrder(
      'amend',
      purchaseOrderId,
      { ...body, paymentTerms, incoterm, reason },
      actor,
      operationKey,
      async (tx, po, _operationId, rememberedAudits) => {
        if (!['draft', 'sent', 'supplier_exception'].includes(po.status)) {
          throw new ConflictException(
            `Purchase order cannot be amended from ${po.status}`,
          );
        }
        this.assertExpectedRevision(po.revision, body.expectedRevision);
        const adjusted = body.repriceLines ? await this.repriceAmendment(tx, po, body.repriceLines) : null;
        const nextRevision = po.revision + 1;
        const timeline = this.prependTimeline(po.timelineJson, {
          at: new Date().toISOString(),
          label: `Purchase order amended to revision ${nextRevision}: ${reason}`,
          actor: actor.displayName || actor.login,
        });
        await tx.procPurchaseOrder.update({
          where: { id: po.id },
          data: {
            ...(adjusted && { linesJson: adjusted.linesJson, totalAmount: adjusted.totalAmount }),
            revision: nextRevision,
            status: 'draft',
            paymentTerms,
            incoterm,
            expectedShipDate: this.optionalDate(body.expectedShipDate),
            sentAt: null,
            sentByUserId: null,
            sentCommunicationJson: Prisma.JsonNull,
            supplierConfirmationJson: Prisma.JsonNull,
            supplierExceptionJson: Prisma.JsonNull,
            nextAction: 'Review and send the amended purchase order.',
            timelineJson: timeline,
          },
        });
        await tx.procPurchaseOrderLine.updateMany({
          where: { purchaseOrderId: po.id, tenantId: po.tenantId },
          data: { confirmedQty: new Prisma.Decimal(0) },
        });
        await this.ensurePurchaseOrderTask(tx, po, actor);
        const transition = await this.tasksService.transitionControlledSourceTask(
          {
            sourceType: 'purchase_order',
            sourceId: po.id,
            status: 'open',
            nextAction: 'Review and send the amended purchase order',
            transition: 'purchase_order.amended',
          },
          actor,
          tx,
        );
        rememberedAudits.push(...transition.audits);
        rememberedAudits.push(
          await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'purchase_order.amended',
              entityType: 'purchase_order',
              entityId: po.id,
              entityLabel: po.poNo,
              detail: { previousRevision: po.revision, revision: nextRevision, reason, ...(adjusted && { repricedLines: adjusted.audit }) },
            },
            randomUUID(),
            tx,
          ),
        );
      },
    );
  }

  private async repriceAmendment(tx: Tx, po: ProcPurchaseOrder, changes: NonNullable<AmendPurchaseOrderRequest['repriceLines']>) {
    const lines = await tx.procPurchaseOrderLine.findMany({ where: { tenantId: po.tenantId, purchaseOrderId: po.id }, include: { demandAward: true } });
    const updated = new Map<string, { quantity: Prisma.Decimal; unitCost: Prisma.Decimal; lineTotal: Prisma.Decimal }>();
    const audit = [];
    for (const change of changes) {
      const line = lines.find(item => item.id === change?.lineId);
      if (!line || updated.has(line.id) || !line.demandAward) throw new BadRequestException('Supply distinct awarded lines from this purchase order');
      const source = this.objectValue(line.sourceEvidenceJson);
      const award = line.demandAward;
      const frozen = award.tierPricingBasis as SupplierTierBasis | null;
      if (!frozen || !source.tierPricingBasis) throw new ConflictException('This line has no awarded supplier price schedule');
      if (award.validUntil && award.validUntil <= new Date()) throw new ConflictException('Supplier pricing has expired; obtain a new offer');
      if (line.supplierDispatchedQty.gt(0) || line.receivedQty.gt(0)) throw new ConflictException('The purchase-order line has inbound execution');
      const basis = { ...frozen, ...supplierTierBasis(readSupplierPriceSchedule(frozen.schedule), change.quantity, frozen.currency, frozen.baseCurrency, frozen.fxRate) };
      const quantity = new Prisma.Decimal(basis.quantity);
      if (quantity.gt(award.quantity) || (award.moq && quantity.lt(award.moq)) || (award.multiples && !quantity.mod(award.multiples).isZero()))
        throw new ConflictException('The amended quantity must satisfy the supplier MOQ, pack size and awarded quantity');
      const lineTotal = new Prisma.Decimal(basis.lineTotal);
      if (lineTotal.decimalPlaces() > 6 || lineTotal.gte('1000000000000')) throw new ConflictException('The tier total exceeds the purchase-order line precision');
      const newValues = { quantity, unitCost: new Prisma.Decimal(basis.effectiveUnitPrice), lineTotal };
      await tx.procPurchaseOrderLine.update({ where: { id: line.id }, data: { ...newValues, sourceEvidenceJson: { ...source, tierPricingBasis: basis } as Prisma.InputJsonValue } });
      updated.set(line.id, newValues);
      audit.push({ lineId: line.id, awardId: award.id, previousQuantity: line.quantity.toFixed(), quantity: basis.quantity,
        previousLineTotal: line.lineTotal.toFixed(), lineTotal: basis.lineTotal, currency: basis.currency });
    }
    const total = lines.reduce((sum, line) => sum.plus((updated.get(line.id) ?? line).lineTotal), new Prisma.Decimal(0));
    const snapshots = (this.arrayValue(po.linesJson) as PurchaseOrderWorkspace['lines']).map(line => {
      const row = updated.get(line.id);
      return row ? { ...line, quantity: row.quantity.toNumber(), unitCost: this.money(po.currencyCode, row.unitCost), lineTotal: this.money(po.currencyCode, row.lineTotal) } : line;
    });
    return { audit, linesJson: snapshots as unknown as Prisma.InputJsonValue, totalAmount: this.money(po.currencyCode, total) };
  }

  async mapExternalLineProduct(
    purchaseOrderId: string,
    lineId: string,
    body: MapExternalPurchaseOrderLineRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<PurchaseOrderWorkspace> {
    this.assertDatabase();
    this.assertUuid(purchaseOrderId, 'purchaseOrderId');
    this.assertUuid(lineId, 'lineId');
    this.assertUuid(body.productId, 'productId');
    const tenantId = this.assertActor(actor);
    if (!actor.permissions.includes('purchase_order.write') && !actor.permissions.some(permission => String(permission) === '*'))
      throw new ForbiddenException('Purchase order write permission required');
    const reason = this.requiredText(body.reason, 'reason');
    const key = this.operationKey(operationKey);
    const request = { lineId, productId: body.productId, expectedRevision: body.expectedRevision, reason };
    const requestHash = this.hash(stableStringify({ purchaseOrderId, request }));
    let rememberedAudit: Awaited<ReturnType<AuditService['recordEventDurably']>> | null = null;

    await this.prisma.$transaction(async (tx) => {
      // Inbound obtains the actor fence before the shared PO lock. Keep that
      // order so mapping and reservation cannot deadlock or use revoked rights.
      if (!(await lockAuthUserActorFence(tx, tenantId, actor.id)))
        throw new ForbiddenException('Current actor unavailable');
      const user = await tx.authUser.findFirst({
        where: { id: actor.id, tenantId, isActive: true },
        select: { rolesJson: true },
      });
      if (!user) throw new ForbiddenException('Current actor unavailable');
      const roles = Array.isArray(user.rolesJson)
        ? user.rolesJson.filter((role): role is string => typeof role === 'string')
        : [];
      if (stableStringify([...roles].sort()) !== stableStringify([...actor.roles].sort()))
        throw new ForbiddenException('Actor role state changed; refresh authentication');
      for (const role of [...roles].sort())
        await tx.$queryRaw(
          Prisma.sql`SELECT code FROM auth_roles WHERE code = ${role} AND "tenantId" = ${tenantId} FOR SHARE`,
        );
      const stored = await tx.authRole.findMany({
        where: { tenantId, code: { in: roles } },
      });
      const currentPermissions = new Set(roles.flatMap((code) => {
        const value = stored.find((role) => role.code === code)?.permissionsJson;
        return Array.isArray(value)
          ? value.filter((permission): permission is string => typeof permission === 'string')
          : (DEFAULT_ROLE_CATALOG.find((role) => role.code === code)?.permissions ?? []);
      }));
      if (!currentPermissions.has('purchase_order.write') && !currentPermissions.has('*'))
        throw new ForbiddenException('Current actor no longer has purchase order authority');

      const replay = await this.reserveOperation(tx, {
        tenantId, actor, kind: 'map_external_line_product', key, requestHash, purchaseOrderId,
      });
      if (replay.existing) return;
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, purchaseOrderId)}))`,
      );
      const po = await tx.procPurchaseOrder.findFirst({ where: { id: purchaseOrderId, tenantId } });
      if (!po) throw new NotFoundException('Purchase order not found');
      if (po.origin !== 'external_document' || !po.supplierConfirmedAt ||
        !['confirmed_by_supplier', 'in_transit', 'partially_received'].includes(po.status))
        throw new ConflictException('Only a confirmed active imported PO can map an unmatched line');
      this.assertExpectedRevision(po.revision, body.expectedRevision);
      const line = await tx.procPurchaseOrderLine.findFirst({
        where: { id: lineId, purchaseOrderId, tenantId },
      });
      if (!line) throw new NotFoundException('Purchase order line not found');
      if (line.productId || !line.receivedQty.isZero())
        throw new ConflictException('Only an unmatched, unreceived PO line can be mapped');
      await tx.$queryRaw(
        Prisma.sql`SELECT id FROM catalog_products WHERE id = ${body.productId}::uuid AND "tenantId" = ${tenantId} FOR SHARE`,
      );
      const product = await tx.catalogProduct.findFirst({
        where: { id: body.productId, tenantId, isActive: true },
        select: { baseUomCode: true },
      });
      if (!product) throw new NotFoundException('Active catalog product not found');
      if (product.baseUomCode.trim().toLowerCase() !== line.uom.trim().toLowerCase())
        throw new ConflictException('Catalog product UOM does not match the PO line');
      await checkPurchasingQualification(tx, actor, { subjectId: purchaseOrderId, action: 'identify_external_line',
        supplierCompanyId: po.supplierCompanyId, productIds: [body.productId], recordExistingFact: true });
      await tx.procPurchaseOrderLine.update({
        where: { id: lineId }, data: { productId: body.productId },
      });
      await tx.procPurchaseOrder.update({
        where: { id: purchaseOrderId },
        data: {
          revision: { increment: 1 },
          timelineJson: this.prependTimeline(po.timelineJson, {
            at: new Date().toISOString(),
            label: `Catalog product mapped to imported PO line: ${reason}`,
            actor: actor.displayName || actor.login,
          }),
        },
      });
      rememberedAudit = await this.auditService.recordEventDurably({
        actorUserId: actor.id,
        actorLogin: actor.login,
        action: 'purchase_order.external_line_product_mapped',
        entityType: 'purchase_order',
        entityId: purchaseOrderId,
        entityLabel: po.poNo,
        detail: { lineId, productId: body.productId, reason, previousRevision: po.revision, revision: po.revision + 1 },
      }, randomUUID(), tx);
      await this.completeOperation(tx, replay.operationId, { purchaseOrderId, lineId, productId: body.productId });
    });
    if (rememberedAudit) this.auditService.rememberEvent(rememberedAudit);
    return this.getWorkspace(purchaseOrderId, actor);
  }

  async confirm(
    purchaseOrderId: string,
    body: ConfirmPurchaseOrderRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<PurchaseOrderWorkspace> {
    this.assertEvidence(body);
    const paymentTerms = this.requiredText(body.paymentTerms, 'paymentTerms');
    const incoterm = this.requiredText(body.incoterm, 'incoterm');
    if (!Array.isArray(body.lines) || body.lines.length === 0) {
      throw new BadRequestException('Supplier confirmation requires line quantities');
    }
    const workspace = await this.mutatePurchaseOrder(
      'confirm',
      purchaseOrderId,
      { ...body, paymentTerms, incoterm },
      actor,
      operationKey,
      async (tx, po, operationId, rememberedAudits) => {
        this.assertExpectedRevision(po.revision, body.expectedRevision);
        const lines = await tx.procPurchaseOrderLine.findMany({
          where: { purchaseOrderId: po.id, tenantId: po.tenantId },
          orderBy: { createdAt: 'asc' },
        });
        if (lines.length === 0) {
          throw new ConflictException(
            'Supplier commitment requires normalized purchase-order lines',
          );
        }
        const normalized = this.confirmedQuantities(body.lines, lines)
          .sort((left, right) => left.line.id.localeCompare(right.line.id));
        const changedTerms =
          paymentTerms !== po.paymentTerms || incoterm !== po.incoterm;
        const partial = normalized.some(({ line, quantity }) =>
          quantity.lt(line.quantity),
        );
        const exactExternalAmount = po.origin === 'external_document' && !partial && (!changedTerms || body.acceptChangedTerms)
          ? externalOrderAmount(normalized.map(({ line, quantity }) => ({ quantity, unitPrice: line.unitCost })))
          : null;
        // Imported source precision is immutable. The existing finance ledger
        // stores cents; never silently round a literal external obligation.
        if (exactExternalAmount) {
          if (exactExternalAmount.decimalPlaces() > 2) throw new ConflictException({
            code: 'EXTERNAL_PO_PAYABLE_PRECISION_CONFLICT',
            message: 'The exact supplier obligation cannot be represented by the native two-decimal payable ledger',
          });
        }

        if (po.status === 'confirmed_by_supplier') {
          const existing = this.objectValue(po.supplierConfirmationJson);
          const existingHash =
            typeof existing.requestHash === 'string' ? existing.requestHash : null;
          const savedLines = existing.lines;
          const savedEvidence = {
            paymentTerms: existing.paymentTerms,
            incoterm: existing.incoterm,
            expectedShipDate: existing.expectedShipDate ?? null,
            lines: savedLines,
          };
          // Validate retained legacy evidence in its original array order before
          // comparing its meaning using the deterministic order used for new writes.
          if (!Array.isArray(savedLines) || savedLines.some((line) => !line || typeof line.lineId !== 'string' || typeof line.confirmedQty !== 'string') || existingHash !== this.hash(stableStringify(savedEvidence))) {
            throw new ConflictException('Stored supplier confirmation evidence is invalid');
          }
          const canonicalExistingHash = this.hash(stableStringify({
            ...savedEvidence,
            lines: [...savedLines].sort((left, right) => left.lineId.localeCompare(right.lineId)),
          }));
          const currentHash = this.hash(
            stableStringify({
              paymentTerms,
              incoterm,
              expectedShipDate: body.expectedShipDate ?? null,
              lines: normalized.map(({ line, quantity }) => ({
                lineId: line.id,
                confirmedQty: quantity.toString(),
              })),
            }),
          );
          if (canonicalExistingHash !== currentHash) {
            throw new ConflictException(
              'Purchase order is already confirmed with different supplier evidence',
            );
          }
          const payable = await tx.finBalanceEntry.findUnique({
            where: { sourcePurchaseOrderId: po.id },
          });
          if (!payable) {
            throw new ConflictException(
              'Confirmed purchase order has no payable intent',
            );
          }
          return;
        }
        if (!['sent', 'supplier_exception'].includes(po.status)) {
          throw new ConflictException(
            `Purchase order cannot be confirmed from ${po.status}`,
          );
        }
        // Recording a supplier reply is a fact. Accepting new terms creates a
        // fresh commitment and requires the current supplier qualification.
        const acceptNewTerms = !partial && changedTerms && Boolean(body.acceptChangedTerms);
        await checkPurchaseOrder(tx, po, actor, acceptNewTerms ? 'accept_changed_terms' : 'confirm', !acceptNewTerms);

        const communicationId = await this.createCommunication(
          tx,
          po.id,
          operationId,
          partial || changedTerms
            ? 'supplier_confirmation_exception'
            : 'supplier_confirmation',
          'inbound',
          body,
          actor,
        );
        for (const { line, quantity } of normalized) {
          await tx.procPurchaseOrderLine.update({
            where: { id: line.id },
            data: { confirmedQty: quantity },
          });
        }
        const confirmationHash = this.hash(
          stableStringify({
            paymentTerms,
            incoterm,
            expectedShipDate: body.expectedShipDate ?? null,
            lines: normalized.map(({ line, quantity }) => ({
              lineId: line.id,
              confirmedQty: quantity.toString(),
            })),
          }),
        );
        const confirmation = {
          communicationId,
          requestHash: confirmationHash,
          paymentTerms,
          incoterm,
          expectedShipDate: body.expectedShipDate ?? null,
          acceptedChangedTerms: Boolean(body.acceptChangedTerms),
          lines: normalized.map(({ line, quantity }) => ({
            lineId: line.id,
            confirmedQty: quantity.toString(),
          })),
        };

        if (partial || (changedTerms && !body.acceptChangedTerms)) {
          const kind: PurchaseOrderSupplierException['kind'] = partial
            ? 'partial_confirmation'
            : 'changed_terms';
          const detail = partial
            ? 'Supplier confirmed only part of the ordered quantity.'
            : 'Supplier proposed payment terms or Incoterm different from the sent PO.';
          const exception: PurchaseOrderSupplierException = {
            kind,
            recordedAt: new Date().toISOString(),
            detail,
            communicationId,
          };
          await tx.procPurchaseOrder.update({
            where: { id: po.id },
            data: {
              status: 'supplier_exception',
              supplierConfirmationJson:
                confirmation as unknown as Prisma.InputJsonValue,
              supplierExceptionJson:
                exception as unknown as Prisma.InputJsonValue,
              nextAction:
                kind === 'partial_confirmation'
                  ? 'Obtain full supplier confirmation or amend the PO under approval.'
                  : 'Review changed supplier terms and explicitly accept or request correction.',
              timelineJson: this.prependTimeline(po.timelineJson, {
                at: new Date().toISOString(),
                label: `Supplier confirmation exception: ${kind}`,
                actor: actor.displayName || actor.login,
              }),
            },
          });
          await this.ensurePurchaseOrderTask(tx, po, actor);
          const transition = await this.tasksService.transitionControlledSourceTask(
            {
              sourceType: 'purchase_order',
              sourceId: po.id,
              status: 'waiting',
              nextAction:
                kind === 'partial_confirmation'
                  ? 'Obtain full supplier quantity confirmation'
                  : 'Review changed terms and choose accept or correction',
              transition: `purchase_order.${kind}`,
              waitingPartyType: 'supplier',
              waitingPartyId: po.supplierCompanyId,
              waitingPartyName: po.supplierCompanyName,
              waitingReason: detail,
              exceptionReason: kind,
            },
            actor,
            tx,
          );
          rememberedAudits.push(...transition.audits);
          rememberedAudits.push(
            await this.auditService.recordEventDurably(
              {
                actorUserId: actor.id,
                actorLogin: actor.login,
                action: 'purchase_order.supplier_exception',
                entityType: 'purchase_order',
                entityId: po.id,
                entityLabel: po.poNo,
                detail: { kind, communicationId },
              },
              randomUUID(),
              tx,
            ),
          );
          return;
        }

        if (partial) {
          throw new ConflictException(
            'Partial supplier confirmation must remain a controlled exception',
          );
        }
        const amount = exactExternalAmount ?? normalized.reduce(
          (sum, { line, quantity }) => sum.add(this.objectValue(line.sourceEvidenceJson).tierPricingBasis ? line.lineTotal : quantity.mul(line.unitCost)),
          new Prisma.Decimal(0),
        );
        if (normalized.some(({ line }) => this.objectValue(line.sourceEvidenceJson).tierPricingBasis) && amount.decimalPlaces() > 2) {
          throw new ConflictException('The exact tier-priced obligation cannot be represented by the payable ledger');
        }
        if (!po.supplierCompanyId) {
          throw new ConflictException(
            'Supplier company link is required to create a payable intent',
          );
        }
        const existingPayable = await tx.finBalanceEntry.findUnique({
          where: { sourcePurchaseOrderId: po.id },
        });
        if (existingPayable) {
          throw new ConflictException(
            'Draft supplier commitment already has a payable intent',
          );
        }
        const confirmedAt = this.parseDate(body.occurredAt, 'occurredAt');
        const balanceEntryId = randomUUID();
        await tx.finBalanceEntry.create({
          data: {
            id: balanceEntryId,
            tenantId: po.tenantId,
            companyId: po.supplierCompanyId,
            companyName: po.supplierCompanyName,
            kind: 'payable',
            referenceType: 'purchase_order',
            referenceNo: po.poNo,
            currencyCode: po.currencyCode,
            amount: amount.toFixed(2),
            originalAmount: amount,
            openAmount: amount,
            settledAmount: 0,
            revision: 0,
            dueDate: this.payableDueDate(confirmedAt, paymentTerms),
            status: 'current',
            note: 'Payable intent created from authoritative supplier commitment.',
            followUpOwner: actor.displayName || actor.login,
            followUpPriority: 'normal',
            reconciliationState: 'open',
            sourcePurchaseOrderId: po.id,
          },
        });
        await tx.finBalanceEvent.create({
          data: {
            id: randomUUID(),
            tenantId: po.tenantId,
            balanceEntryId,
            eventType: 'obligation_created',
            signedAmount: amount,
            currencyCode: po.currencyCode,
            openAmountAfter: amount,
            sourceType: 'purchase_order',
            sourceId: po.id,
            sourceNo: po.poNo,
            actorUserId: actor.id,
            actorName: actor.displayName || actor.login,
            occurredAt: confirmedAt,
            detailJson: {
              transition: 'purchase_order.supplier_confirmed',
              authoritative: true,
            },
          },
        });
        await tx.procPurchaseOrder.update({
          where: { id: po.id },
          data: {
            status: 'confirmed_by_supplier',
            supplierConfirmedAt: confirmedAt,
            expectedShipDate: this.optionalDate(body.expectedShipDate),
            paymentTerms,
            incoterm,
            supplierConfirmationJson:
              confirmation as unknown as Prisma.InputJsonValue,
            supplierExceptionJson: Prisma.JsonNull,
            nextAction:
              'Coordinate supplier readiness and prepare inbound logistics.',
            timelineJson: this.prependTimeline(po.timelineJson, {
              at: confirmedAt.toISOString(),
              label: 'Supplier commitment confirmed; payable intent created',
              actor: actor.displayName || actor.login,
            }),
          },
        });
        const resolution = await this.tasksService.resolveControlledSourceTask(
          {
            sourceType: 'purchase_order',
            sourceId: po.id,
            resolution: 'Supplier commitment confirmed and payable intent created',
          },
          actor,
          tx,
        );
        rememberedAudits.push(...resolution.audits);
        rememberedAudits.push(
          await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'purchase_order.supplier_confirmed',
              entityType: 'purchase_order',
              entityId: po.id,
              entityLabel: po.poNo,
              detail: {
                communicationId,
                payableIntent: 'created',
                amount: amount.toFixed(2),
                currencyCode: po.currencyCode,
                acceptedChangedTerms: Boolean(body.acceptChangedTerms),
              },
            },
            randomUUID(),
            tx,
          ),
        );
      },
    );
    if (
      workspace.purchaseOrder.status === 'confirmed_by_supplier' &&
      workspace.payableIntent
    ) {
      await this.alertsService.createAlert({
        severity: 'attention',
        category: 'new_payable',
        title: `Supplier payable created for ${workspace.purchaseOrder.poNo}`,
        detail: `${workspace.purchaseOrder.supplierCompanyName} · ${workspace.payableIntent.currencyCode} ${workspace.payableIntent.amount}`,
        entityType: 'purchase_order',
        entityId: workspace.purchaseOrder.id,
        entityLabel: workspace.purchaseOrder.poNo,
      });
    }
    return workspace;
  }

  async recordException(
    purchaseOrderId: string,
    body: RecordPurchaseOrderExceptionRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<PurchaseOrderWorkspace> {
    this.assertEvidence(body);
    const detail = this.requiredText(body.detail, 'detail');
    return this.mutatePurchaseOrder(
      'record_exception',
      purchaseOrderId,
      { ...body, detail },
      actor,
      operationKey,
      async (tx, po, operationId, rememberedAudits) => {
        if (po.status !== 'sent') {
          throw new ConflictException(
            `Supplier non-response can only be recorded for a sent PO (current: ${po.status})`,
          );
        }
        this.assertExpectedRevision(po.revision, body.expectedRevision);
        const communicationId = await this.createCommunication(
          tx,
          po.id,
          operationId,
          'non_response',
          'observation',
          body,
          actor,
        );
        const exception: PurchaseOrderSupplierException = {
          kind: 'non_response',
          recordedAt: new Date().toISOString(),
          detail,
          communicationId,
        };
        await tx.procPurchaseOrder.update({
          where: { id: po.id },
          data: {
            status: 'supplier_exception',
            supplierExceptionJson:
              exception as unknown as Prisma.InputJsonValue,
            nextAction: 'Escalate supplier non-response, resend, or cancel the PO.',
            timelineJson: this.prependTimeline(po.timelineJson, {
              at: new Date().toISOString(),
              label: 'Supplier non-response recorded',
              actor: actor.displayName || actor.login,
            }),
          },
        });
        await this.ensurePurchaseOrderTask(tx, po, actor);
        const transition = await this.tasksService.transitionControlledSourceTask(
          {
            sourceType: 'purchase_order',
            sourceId: po.id,
            status: 'waiting',
            nextAction: 'Escalate supplier non-response, resend, or cancel the PO',
            transition: 'purchase_order.non_response',
            waitingPartyType: 'supplier',
            waitingPartyId: po.supplierCompanyId,
            waitingPartyName: po.supplierCompanyName,
            waitingReason: detail,
            exceptionReason: 'non_response',
          },
          actor,
          tx,
        );
        rememberedAudits.push(...transition.audits);
        rememberedAudits.push(
          await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'purchase_order.non_response',
              entityType: 'purchase_order',
              entityId: po.id,
              entityLabel: po.poNo,
              detail: { communicationId, detail },
            },
            randomUUID(),
            tx,
          ),
        );
      },
    );
  }

  async cancel(
    purchaseOrderId: string,
    body: CancelPurchaseOrderRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<PurchaseOrderWorkspace> {
    const reason = this.requiredText(body.reason, 'reason');
    let alertsChanged = false;
    return this.mutatePurchaseOrder(
      'cancel',
      purchaseOrderId,
      { ...body, reason },
      actor,
      operationKey,
      async (tx, po, _operationId, rememberedAudits) => {
        const confirmed = po.status === 'confirmed_by_supplier';
        if (!confirmed && !LEGACY_CANCEL_STATUSES.includes(po.status)) {
          throw new ConflictException(
            `Purchase order cannot be canceled from ${po.status}`,
          );
        }
        this.assertExpectedRevision(po.revision, body.expectedRevision);
        if (confirmed && (await this.hasInboundExecution(tx, po))) {
          throw new ConflictException('Purchase order with dispatch or receipt history cannot be canceled');
        }
        const payable = await tx.finBalanceEntry.findUnique({
          where: { sourcePurchaseOrderId: po.id },
          select: { id: true },
        });
        if (!confirmed && payable) {
          throw new ConflictException(
            'Purchase order with a payable intent requires finance reversal before cancellation',
          );
        }
        const now = new Date();
        let cancellationEventId: string | undefined;
        if (confirmed) {
          if (payable) await lockFinanceEntry(tx, po.tenantId, payable.id);
          const untouched = payable && await this.findUntouchedPayable(tx, po, payable.id);
          if (!untouched) {
            throw new ConflictException('Confirmed purchase order requires an untouched payable intent for cancellation');
          }
          await tx.finBalanceEntry.update({
            where: { id: untouched.id, tenantId: po.tenantId },
            data: {
              amount: '0.00',
              openAmount: 0,
              status: 'cancelled',
              reconciliationState: 'resolved',
              revision: { increment: 1 },
            },
          });
          const event = await tx.finBalanceEvent.create({
            data: {
              tenantId: po.tenantId,
              balanceEntryId: untouched.id,
              eventType: 'obligation_cancelled',
              signedAmount: untouched.openAmount.negated(),
              currencyCode: po.currencyCode,
              openAmountAfter: 0,
              sourceType: 'purchase_order',
              sourceId: po.id,
              sourceNo: po.poNo,
              actorUserId: actor.id,
              actorName: actor.displayName || actor.login,
              occurredAt: now,
              detailJson: {
                reason,
                summary: `Payable cancelled with the purchase order: ${reason}`,
                previousOpenAmount: untouched.openAmount.toFixed(2),
              },
            },
            select: { id: true },
          });
          cancellationEventId = event.id;
        }
        await tx.procPurchaseOrder.update({
          where: { id: po.id },
          data: {
            status: 'cancelled',
            ...(confirmed && { revision: { increment: 1 } }),
            canceledAt: now,
            canceledByUserId: actor.id,
            cancelReason: reason,
            nextAction: 'Review the uncovered demand and re-source if required.',
            timelineJson: this.prependTimeline(po.timelineJson, {
              at: now.toISOString(),
              label: `Purchase order canceled: ${reason}`,
              actor: actor.displayName || actor.login,
            }),
          },
        });
        const resolution = await this.tasksService.resolveControlledSourceTask(
          {
            sourceType: 'purchase_order',
            sourceId: po.id,
            resolution: `Purchase order canceled: ${reason}`,
          },
          actor,
          tx,
        );
        rememberedAudits.push(...resolution.audits);
        if (confirmed) {
          const where = {
            tenantId: po.tenantId,
            entityType: 'purchase_order',
            entityId: { equals: po.id, mode: 'insensitive' as const },
            category: 'new_payable',
          };
          const alerts = await tx.sysAlert.findMany({ where, select: { id: true, controlledTaskId: true } });
          if (alerts.length > 0) {
            const acknowledged = await tx.sysAlert.updateMany({
              where: { ...where, status: 'open' },
              data: {
                status: 'acknowledged', acknowledgedAt: now.toISOString(),
                acknowledgedBy: actor.displayName || actor.login, dedupKey: null,
              },
            });
            for (const alert of alerts) {
              rememberedAudits.push(...await this.tasksService.resolveObsoletePayableAlertTask(
                alert.id, alert.controlledTaskId, actor, tx,
              ));
            }
            alertsChanged = acknowledged.count > 0;
          }
        }
        rememberedAudits.push(
          await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'purchase_order.canceled',
              entityType: 'purchase_order',
              entityId: po.id,
              entityLabel: po.poNo,
              detail: { reason, ...(cancellationEventId && payable && { cancellationEventId, payableIntentId: payable.id }) },
            },
            randomUUID(),
            tx,
          ),
        );
      },
      () => { if (alertsChanged) this.alertsService.invalidateCache(); },
    );
  }

  private async hasInboundExecution(client: Tx, po: ProcPurchaseOrder): Promise<boolean> {
    // Only sourced orders used legacy stock and manual shipment execution.
    // Resolve the small shipment set once. The FK leg can use its tenant/PO
    // index, and only the legacy linkage needs a tenant-scoped JSON scan.
    const linkedShipments = po.origin === 'sourced' ? Prisma.sql`
      WITH linked_shipments AS MATERIALIZED (
        SELECT id, origin, status, "timelineJson" FROM log_shipments
        WHERE "tenantId" = ${po.tenantId} AND "sourcePurchaseOrderId" = ${po.id}::uuid
        UNION ALL
        SELECT id, origin, status, "timelineJson" FROM log_shipments
        WHERE "tenantId" = ${po.tenantId}
          AND "sourcePurchaseOrderId" IS DISTINCT FROM ${po.id}::uuid
          AND lower("linkedPurchaseOrderJson"->>'id') = ${po.id}
      )
    ` : Prisma.empty;
    const legacyEvidence = po.origin === 'sourced' ? Prisma.sql`
      UNION ALL
      SELECT 1 FROM log_inventory_movements AS movement
      WHERE movement."tenantId" = ${po.tenantId}
        AND movement."purchaseOrderId" IS NULL
        AND movement."movementType" IN ('inbound_in_transit', 'warehouse_receipt', 'damage_quarantine')
        AND (
          lower(movement."linkedPurchaseOrderJson"->>'id') = ${po.id}
          OR movement."shipmentId" IN (SELECT id FROM linked_shipments)
          OR lower(movement."linkedShipmentJson"->>'id') IN (SELECT id::text FROM linked_shipments)
        )
      UNION ALL
      SELECT 1 FROM linked_shipments AS shipment
      WHERE shipment.origin = 'sourced'
        AND (
          shipment.status IN (${Prisma.join(SHIPMENT_EXECUTION_STATUSES)})
          OR (shipment.status = 'closed' AND EXISTS (
            SELECT 1 FROM unnest(ARRAY[${Prisma.join(SHIPMENT_EXECUTION_STATUSES)}]::text[]) AS execution(status)
            WHERE shipment."timelineJson" @> jsonb_build_array(jsonb_build_object(
              'label', 'Shipment status updated from ' || execution.status || ' to closed'
            ))
          ))
        )
      UNION ALL
      SELECT 1 FROM linked_shipments AS shipment
      JOIN auth_audit_events AS audit ON audit."entityType" = 'shipment' AND audit."entityId" = shipment.id
      WHERE shipment.origin = 'sourced' AND audit."tenantId" = ${po.tenantId}
        AND audit.action = 'shipment.status_updated'
        AND audit."detailJson"->>'nextStatus' IN (${Prisma.join(SHIPMENT_EXECUTION_STATUSES)})
    ` : Prisma.empty;
    // Reversal preserves the original receipt movement and applied import row.
    const [result] = await client.$queryRaw<Array<{ executed: boolean }>>(Prisma.sql`
      ${linkedShipments}
      SELECT EXISTS (
        SELECT 1 FROM proc_purchase_order_lines AS line
        WHERE line."tenantId" = ${po.tenantId} AND line."purchaseOrderId" = ${po.id}::uuid
          AND line."receivedQty" <> 0
        UNION ALL
        SELECT 1 FROM proc_purchase_order_receipt_imports AS receipt
        WHERE receipt."tenantId" = ${po.tenantId} AND receipt."purchaseOrderId" = ${po.id}::uuid
          AND receipt.status = 'applied'
        UNION ALL
        SELECT 1 FROM log_inventory_movements AS movement
        WHERE movement."tenantId" = ${po.tenantId} AND movement."purchaseOrderId" = ${po.id}::uuid
          AND movement."movementType" IN ('inbound_in_transit', 'warehouse_receipt', 'damage_quarantine', 'purchase_order_receipt_import')
        ${legacyEvidence}
      ) AS executed
    `);
    return result?.executed ?? true;
  }

  private async findUntouchedPayable(client: Tx, po: ProcPurchaseOrder, entryId: string) {
    if (!po.supplierCompanyId || !po.supplierConfirmedAt) return null;
    const entry = await client.finBalanceEntry.findFirst({
      where: {
        id: entryId,
        tenantId: po.tenantId,
        sourcePurchaseOrderId: po.id,
        sourceSalesOrderId: null,
        companyId: po.supplierCompanyId,
        kind: 'payable',
        referenceType: 'purchase_order',
        referenceNo: po.poNo,
        currencyCode: po.currencyCode,
        status: 'current',
        revision: 0,
        settledAmount: 0,
        reconciliationState: 'open',
        resolutionOutcome: null,
        resolutionReason: null,
        resolutionDocumentId: null,
        resolutionDocumentNo: null,
        qbId: null,
        nextFollowUpAt: null,
        operations: { none: {} },
        discrepancies: { none: {} },
      },
      select: { id: true, amount: true, originalAmount: true, openAmount: true, reconciliationJson: true, events: { take: 2 } },
    });
    if (!entry || entry.originalAmount.lt(0) || !entry.openAmount.eq(entry.originalAmount)
      || entry.amount !== entry.openAmount.toFixed(2)
      || (entry.reconciliationJson !== null && !(Array.isArray(entry.reconciliationJson) && entry.reconciliationJson.length === 0))) {
      return null;
    }
    const [creation] = entry.events;
    if (entry.events.length !== 1 || !creation || creation.tenantId !== po.tenantId
      || creation.eventType !== 'obligation_created' || creation.sourceType !== 'purchase_order'
      || creation.sourceId !== po.id || creation.sourceNo !== po.poNo || creation.currencyCode !== po.currencyCode
      || !creation.signedAmount.eq(entry.originalAmount) || !creation.openAmountAfter.eq(entry.originalAmount)
      || creation.operationId || creation.sourceFiscalDocumentId || creation.sourceReturnId
      || creation.evidenceDocumentId || creation.evidenceDocumentNo) {
      return null;
    }
    const vatEvidence = await client.finVatRecovery.findFirst({
      where: { tenantId: po.tenantId, sourcePurchaseOrderId: po.id },
      select: { id: true },
    });
    return vatEvidence ? null : entry;
  }

  private async canCancelPurchaseOrder(po: ProcPurchaseOrder & { payableIntent: { id: string } | null }): Promise<boolean> {
    if (isHistoricalPurchaseOrder(po)) return false;
    if (LEGACY_CANCEL_STATUSES.includes(po.status)) return po.payableIntent === null;
    if (po.status !== 'confirmed_by_supplier' || !po.payableIntent) return false;
    const [executed, payable] = await Promise.all([
      this.hasInboundExecution(this.prisma, po),
      this.findUntouchedPayable(this.prisma, po, po.payableIntent.id),
    ]);
    return !executed && payable !== null;
  }

  async getWorkspace(
    purchaseOrderId: string,
    actor?: AuthUser,
  ): Promise<PurchaseOrderWorkspace> {
    this.assertDatabase();
    this.assertUuid(purchaseOrderId, 'purchaseOrderId');
    const tenantId = actor ? this.assertActor(actor) : this.tenantContext.getTenantId();
    const po = await this.prisma.procPurchaseOrder.findFirst({
      where: { id: purchaseOrderId, tenantId },
      include: {
        lines: { orderBy: { createdAt: 'asc' } },
        communications: { orderBy: [{ occurredAt: 'desc' }, { createdAt: 'desc' }] },
        payableIntent: true,
      },
    });
    if (!po) throw new NotFoundException('Purchase order not found');
    const [task, coverageRows, canCancel] = await Promise.all([
      this.prisma.task.findFirst({
        where: { tenantId, sourceType: 'purchase_order', sourceId: po.id },
        select: {
          id: true,
          taskNo: true,
          status: true,
          nextAction: true,
          exceptionReason: true,
        },
      }),
      (po.origin ?? 'sourced') === 'sourced' && po.sourceDemandGroupId
        ? this.prisma.procDemandGroupItem.findMany({
            where: {
              demandGroupId: po.sourceDemandGroupId,
              demandGroup: { tenantId },
            },
            include: {
              purchaseOrderLines: { include: { purchaseOrder: true } },
            },
            orderBy: { createdAt: 'asc' },
          })
        : Promise.resolve([] as DemandCoverageRow[]),
      this.canCancelPurchaseOrder(po),
    ]);
    return this.toWorkspace(po, task, canCancel, this.toSourceCoverage(coverageRows), actor);
  }

  private async mutatePurchaseOrder(
    kind: string,
    purchaseOrderId: string,
    request: unknown,
    actor: AuthUser,
    operationKey: string | undefined,
    mutate: (
      tx: Tx,
      po: Awaited<ReturnType<Tx['procPurchaseOrder']['findFirstOrThrow']>>,
      operationId: string,
      rememberedAudits: Array<Awaited<
        ReturnType<AuditService['recordEventDurably']>
      >>,
    ) => Promise<void>,
    afterCommit?: () => void,
  ): Promise<PurchaseOrderWorkspace> {
    this.assertDatabase();
    this.assertUuid(purchaseOrderId, 'purchaseOrderId');
    const tenantId = this.assertActor(actor);
    const key = this.operationKey(operationKey);
    const requestHash = this.hash(
      stableStringify({ purchaseOrderId, request }),
    );
    const rememberedAudits: Array<Awaited<
      ReturnType<AuditService['recordEventDurably']>
    >> = [];

    await this.prisma.$transaction(async (tx) => {
      const parent = await tx.procPurchaseOrder.findFirst({ where: { id: purchaseOrderId, tenantId } });
      if (!parent) throw new NotFoundException('Purchase order not found');
      assertOperationalPurchaseOrder(parent);
      const replay = await this.reserveOperation(tx, {
        tenantId,
        actor,
        kind,
        key,
        requestHash,
        purchaseOrderId,
      });
      if (replay.existing) return;
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, purchaseOrderId)}))`,
      );
      const po = await tx.procPurchaseOrder.findFirst({
        where: { id: purchaseOrderId, tenantId },
      });
      if (!po) throw new NotFoundException('Purchase order not found');
      assertOperationalPurchaseOrder(po);
      if (kind === 'send') {
        await checkPurchaseOrder(tx, po, actor, kind);
      }
      await mutate(tx, po, replay.operationId, rememberedAudits);
      await this.completeOperation(tx, replay.operationId, { purchaseOrderId });
    });

    afterCommit?.();
    for (const audit of rememberedAudits) this.auditService.rememberEvent(audit);
    return this.getWorkspace(purchaseOrderId, actor);
  }

  private async reserveOperation(
    tx: Tx,
    input: {
      tenantId: string;
      actor: AuthUser;
      kind: string;
      key: string;
      requestHash: string;
      demandGroupId?: string;
      purchaseOrderId?: string;
    },
  ): Promise<{
    existing: boolean;
    operationId: string;
    response: Prisma.JsonValue;
  }> {
    const operationKeyHash = this.hash(input.key);
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${`po-operation:${input.tenantId}:${input.actor.id}:${input.kind}:${operationKeyHash}`}))`,
    );
    const existing = await tx.procPurchaseOrderOperation.findUnique({
      where: {
        tenantId_actorUserId_kind_operationKeyHash: {
          tenantId: input.tenantId,
          actorUserId: input.actor.id,
          kind: input.kind,
          operationKeyHash,
        },
      },
    });
    if (existing) {
      if (
        existing.requestHash !== input.requestHash ||
        existing.demandGroupId !== (input.demandGroupId ?? null) ||
        existing.purchaseOrderId !== (input.purchaseOrderId?.toLowerCase() ?? null)
      ) {
        throw new ConflictException(
          'Idempotency-Key was already used for a different purchase-order command',
        );
      }
      return {
        existing: true,
        operationId: existing.id,
        response: existing.responseJson,
      };
    }
    const operationId = randomUUID();
    await tx.procPurchaseOrderOperation.create({
      data: {
        id: operationId,
        tenantId: input.tenantId,
        kind: input.kind,
        demandGroupId: input.demandGroupId ?? null,
        purchaseOrderId: input.purchaseOrderId ?? null,
        actorUserId: input.actor.id,
        operationKeyHash,
        requestHash: input.requestHash,
        responseJson: {},
      },
    });
    return { existing: false, operationId, response: {} };
  }

  private async completeOperation(
    tx: Tx,
    operationId: string,
    response: unknown,
  ): Promise<void> {
    await tx.procPurchaseOrderOperation.update({
      where: { id: operationId },
      data: { responseJson: response as Prisma.InputJsonValue },
    });
  }

  private async createCommunication(
    tx: Tx,
    purchaseOrderId: string,
    operationId: string,
    kind: string,
    direction: 'inbound' | 'outbound' | 'observation',
    evidence: PurchaseOrderCommunicationEvidence,
    actor: AuthUser,
  ): Promise<string> {
    const id = randomUUID();
    await tx.procPurchaseOrderCommunication.create({
      data: {
        id,
        tenantId: actor.tenantId,
        purchaseOrderId,
        operationId,
        kind,
        channel: evidence.channel,
        direction,
        counterparty: evidence.counterparty.trim(),
        occurredAt: this.parseDate(evidence.occurredAt, 'occurredAt'),
        externalRef: evidence.externalRef.trim(),
        note: evidence.note?.trim() || null,
        evidenceJson: {
          channel: evidence.channel,
          counterparty: evidence.counterparty.trim(),
          occurredAt: evidence.occurredAt,
          externalRef: evidence.externalRef.trim(),
          note: evidence.note?.trim() || null,
        },
        actorUserId: actor.id,
      },
    });
    return id;
  }

  private async ensurePurchaseOrderTask(
    tx: Tx,
    po: {
      origin?: string;
      id: string;
      poNo: string;
      supplierCompanyId: string | null;
      supplierCompanyName: string;
    },
    actor: AuthUser,
  ): Promise<void> {
    await this.tasksService.ensureCaptureTask(
      {
        captureId: po.id,
        durableSourceId: po.id,
        sourceType: 'purchase_order',
        sourceLabel: po.poNo,
        title: `Control supplier commitment for ${po.poNo}`,
        detail: `Supplier: ${po.supplierCompanyName}`,
        nextAction: po.origin === 'external_document' ? 'Obtain explicit supplier confirmation or resolve the supplier exception' : 'Review and send the purchase order to the supplier',
        responsibleRoleCode: 'purchaser',
        processKey: 'purchase_order_commitment',
        actorType: 'human',
        actorId: actor.id,
        actorName: actor.displayName || actor.login,
        actorRoleCode: actor.roles[0] ?? null,
        companyId: po.supplierCompanyId,
        companyName: po.supplierCompanyName,
      },
      tx,
    );
  }

  private confirmedQuantities(
    input: ConfirmPurchaseOrderRequest['lines'],
    lines: Array<{
      id: string;
      quantity: Prisma.Decimal;
      unitCost: Prisma.Decimal;
      lineTotal: Prisma.Decimal;
      sourceEvidenceJson: Prisma.JsonValue;
    }>,
  ): Array<{
    line: (typeof lines)[number];
    quantity: Prisma.Decimal;
  }> {
    if (input.length !== lines.length) {
      throw new BadRequestException(
        'Supplier confirmation must cover every purchase-order line exactly once',
      );
    }
    const byId = new Map(input.map((item) => [item.lineId, item]));
    if (byId.size !== input.length) {
      throw new BadRequestException('Supplier confirmation contains duplicate lines');
    }
    return lines.map((line) => {
      const item = byId.get(line.id);
      if (!item) {
        throw new BadRequestException(
          `Supplier confirmation is missing line ${line.id}`,
        );
      }
      if (
        typeof item.confirmedQty !== 'number' ||
        !Number.isFinite(item.confirmedQty)
      ) {
        throw new BadRequestException('Confirmed quantity must be finite');
      }
      const quantity = new Prisma.Decimal(item.confirmedQty.toString());
      if (quantity.lt(0) || quantity.gt(line.quantity)) {
        throw new BadRequestException(
          `Confirmed quantity for line ${line.id} must be >= 0 and <= ordered quantity`,
        );
      }
      return { line, quantity };
    });
  }

  private toWorkspace(
    po: Awaited<ReturnType<PrismaService['procPurchaseOrder']['findFirstOrThrow']>> & {
      lines?: Array<{
        id: string;
        demandAwardId: string | null;
        demandItemId: string | null;
        sourceOfferLineId: string | null;
        sourceSalesOrderLineId: string | null;
        productId: string | null;
        description: string;
        quantity: Prisma.Decimal;
        confirmedQty: Prisma.Decimal;
        receivedQty: Prisma.Decimal;
        uom: string;
        unitCost: Prisma.Decimal;
        currencyCode: string;
        lineTotal: Prisma.Decimal;
        sourceEvidenceJson: Prisma.JsonValue;
      }>;
      communications?: Array<{
        id: string;
        kind: string;
        channel: string;
        direction: string;
        counterparty: string;
        occurredAt: Date;
        externalRef: string;
        note: string | null;
      }>;
      payableIntent?: {
        id: string;
        status: string;
        currencyCode: string;
        amount: string;
        dueDate: string;
      } | null;
    },
    task: {
      id: string;
      taskNo: string;
      status: string;
      nextAction: string | null;
      exceptionReason: string | null;
    } | null,
    canCancel: boolean,
    sourceCoverage: NonNullable<PurchaseOrderWorkspace['sourceCoverage']> = [],
    actor?: AuthUser,
  ): PurchaseOrderWorkspace {
    const normalizedLines = po.lines ?? [];
    const legacyLines = this.arrayValue(po.linesJson) as PurchaseOrderWorkspace['lines'];
    const lines: PurchaseOrderWorkspace['lines'] = normalizedLines.length
      ? normalizedLines.map((line) => ({
          id: line.id,
          requestedText: line.description,
          productName: line.productId || (po.origin ?? 'sourced') === 'sourced' ? line.description : null,
          productId: line.productId,
          quantity: line.quantity.toNumber(),
          confirmedQty: line.confirmedQty.toNumber(),
          receivedQty: line.receivedQty.toNumber(),
          uom: line.uom,
          unitCost: po.origin === 'external_document' ? `${line.currencyCode} ${line.unitCost.toString()}` : this.money(line.currencyCode, line.unitCost),
          lineTotal: po.origin === 'external_document' ? `${line.currencyCode} ${line.lineTotal.toString()}` : this.money(line.currencyCode, line.lineTotal),
          freightCost: null,
          customsCost: null,
          brokerFee: null,
          otherCost: null,
          landedCostPerUnit: null,
          moq: null,
          moqWarning: null,
          ...(this.objectValue(line.sourceEvidenceJson).tierPricingBasis ? { tierPricingBasis: this.objectValue(line.sourceEvidenceJson).tierPricingBasis as SupplierTierBasis } : {}),
          alternativeProductName: null,
          isSubstitution: false,
          demandAwardId: line.demandAwardId,
          demandItemId: line.demandItemId,
          sourceOfferLineId: line.sourceOfferLineId,
          sourceSalesOrderLineId: line.sourceSalesOrderLineId,
        }))
      : legacyLines;
    const sourceOffer = (po.origin ?? 'sourced') === 'sourced' && po.sourceOfferId
      ? this.objectValue(po.sourceOfferJson) as unknown as NonNullable<PurchaseOrderWorkspace['sourceOffer']> & { sources?: PurchaseOrderWorkspace['sourceOffers'] }
      : null;
    const historical = isHistoricalPurchaseOrder(po);
    const exception = this.objectValue(
      po.supplierExceptionJson,
    ) as unknown as PurchaseOrderSupplierException;
    const status = po.status as PurchaseOrderWorkspace['purchaseOrder']['status'];
    return {
      purchaseOrder: {
        id: po.id,
        poNo: po.poNo,
        origin: (po.origin ?? 'sourced') as PurchaseOrderOrigin,
        externalSource: externalPurchaseOrderSourceView(po.externalSourceReference ? { reference: po.externalSourceReference,
          issuedAt: po.externalSourceIssuedAt, snapshot: po.externalSourceJson } : null, actor),
        status,
        supplierCompanyId: po.supplierCompanyId,
        supplierCompanyName: po.supplierCompanyName,
        responsibleUser: po.responsibleUser,
        linkedOrderNo: po.linkedOrderNo,
        totalAmount: po.totalAmount,
        currencyCode: po.currencyCode,
        etaDate: po.etaDate,
        supplierConfirmedAt: po.supplierConfirmedAt?.toISOString() ?? null,
        expectedShipDate: po.expectedShipDate,
        revision: po.revision,
        sentAt: po.sentAt?.toISOString() ?? null,
        supplierException:
          po.supplierExceptionJson && exception.kind ? exception : null,
        paymentTerms: po.paymentTerms,
        incoterm: po.incoterm,
        nextAction: po.nextAction,
      },
      lines,
      linkedSalesOrder:
        (po.origin ?? 'sourced') === 'sourced' && this.objectValue(po.linkedSalesOrderJson).id ? this.objectValue(po.linkedSalesOrderJson) as unknown as PurchaseOrderWorkspace['linkedSalesOrder'] : null,
      sourceOffer,
      sourceOffers: sourceOffer ? (Array.isArray(sourceOffer.sources) ? sourceOffer.sources : [sourceOffer]) : [],
      linkedShipments:
        this.arrayValue(po.linkedShipmentsJson) as PurchaseOrderWorkspace['linkedShipments'],
      timeline:
        this.arrayValue(po.timelineJson) as PurchaseOrderWorkspace['timeline'],
      communications: (po.communications ?? []).map((communication) => ({
        id: communication.id,
        kind: communication.kind,
        channel:
          communication.channel as PurchaseOrderCommunicationChannel,
        direction: communication.direction,
        counterparty: communication.counterparty,
        occurredAt: communication.occurredAt.toISOString(),
        externalRef: communication.externalRef,
        note: communication.note,
      })),
      payableIntent: historical ? null : po.payableIntent ?? null,
      controlledWork: historical ? null : task,
      actions: {
        canSend: !historical && ['draft', 'supplier_exception'].includes(status),
        canAmend: !historical && ['draft', 'sent', 'supplier_exception'].includes(status),
        canConfirm: !historical && ['sent', 'supplier_exception'].includes(status),
        canRecordNonResponse: !historical && status === 'sent',
        canCancel,
      },
      sourceCoverage,
    };
  }

  private toSourceCoverage(
    rows: DemandCoverageRow[],
  ): NonNullable<PurchaseOrderWorkspace['sourceCoverage']> {
    return rows.map((item) => {
      let orderedQty = new Prisma.Decimal(0);
      let confirmedQty = new Prisma.Decimal(0);
      let receivedQty = new Prisma.Decimal(0);
      let changedQty = new Prisma.Decimal(0);
      const purchaseOrders = new Map<
        string,
        NonNullable<PurchaseOrderWorkspace['sourceCoverage']>[number]['purchaseOrders'][number]
      >();

      for (const line of item.purchaseOrderLines) {
        const purchaseOrder = line.purchaseOrder;
        if ((purchaseOrder.origin ?? 'sourced') !== 'sourced' || isHistoricalPurchaseOrder(purchaseOrder)) continue;
        const active = purchaseOrder.status !== 'cancelled';
        const exception = this.objectValue(
          purchaseOrder.supplierExceptionJson,
        ) as unknown as Partial<PurchaseOrderSupplierException>;
        const exceptionKind =
          exception.kind === 'non_response' ||
          exception.kind === 'changed_terms' ||
          exception.kind === 'partial_confirmation'
            ? exception.kind
            : null;
        if (active) {
          orderedQty = orderedQty.add(line.quantity);
          confirmedQty = confirmedQty.add(line.confirmedQty);
          receivedQty = receivedQty.add(line.receivedQty);
          if (purchaseOrder.revision > 1 || exceptionKind) {
            changedQty = changedQty.add(line.quantity);
          }
        }

        const existing = purchaseOrders.get(purchaseOrder.id);
        const lineConfirmed = line.confirmedQty.toNumber();
        if (existing) {
          existing.orderedQty += line.quantity.toNumber();
          existing.confirmedQty += lineConfirmed;
          existing.receivedQty += line.receivedQty.toNumber();
        } else {
          purchaseOrders.set(purchaseOrder.id, {
            id: purchaseOrder.id,
            poNo: purchaseOrder.poNo,
            status:
              purchaseOrder.status as PurchaseOrderWorkspace['purchaseOrder']['status'],
            revision: purchaseOrder.revision,
            orderedQty: line.quantity.toNumber(),
            confirmedQty: lineConfirmed,
            receivedQty: line.receivedQty.toNumber(),
            exceptionKind,
          });
        }
      }

      const requiredQty = new Prisma.Decimal(item.needQty);
      return {
        demandItemId: item.id,
        salesOrderLineId: item.sourceId,
        description: item.description,
        uom: item.uom,
        requiredQty: requiredQty.toNumber(),
        awardedQty: item.awardedQty.toNumber(),
        orderedQty: orderedQty.toNumber(),
        confirmedQty: confirmedQty.toNumber(),
        receivedQty: receivedQty.toNumber(),
        unsourcedQty: Prisma.Decimal.max(
          new Prisma.Decimal(0),
          requiredQty.sub(orderedQty),
        ).toNumber(),
        changedQty: changedQty.toNumber(),
        supplierOutstandingQty: Prisma.Decimal.max(
          new Prisma.Decimal(0),
          orderedQty.sub(receivedQty),
        ).toNumber(),
        purchaseOrders: Array.from(purchaseOrders.values()),
      };
    });
  }

  private async nextPoSequence(tx: Tx, tenantId: string): Promise<number> {
    const year = new Date().getUTCFullYear();
    const prefix = `PO-${year}-`;
    const latest = await tx.procPurchaseOrder.findFirst({
      where: { tenantId, poNo: { startsWith: prefix } },
      orderBy: { poNo: 'desc' },
      select: { poNo: true },
    });
    const parsed = latest
      ? Number.parseInt(latest.poNo.slice(prefix.length), 10)
      : 0;
    return Number.isFinite(parsed) ? parsed + 1 : 1;
  }

  private poNumber(sequence: number): string {
    const year = new Date().getUTCFullYear();
    return `PO-${year}-${String(sequence).padStart(4, '0')}`;
  }

  private payableDueDate(confirmedAt: Date, paymentTerms: string): string {
    const match = /(?:net|within)\s*(\d{1,3})/i.exec(paymentTerms);
    const days = match ? Math.min(Number.parseInt(match[1]!, 10), 365) : 0;
    return new Date(confirmedAt.getTime() + days * 86_400_000)
      .toISOString()
      .slice(0, 10);
  }

  private assertEvidence(evidence: PurchaseOrderCommunicationEvidence): void {
    if (!COMMUNICATION_CHANNELS.has(evidence.channel)) {
      throw new BadRequestException('Unsupported communication channel');
    }
    this.requiredText(evidence.counterparty, 'counterparty');
    this.requiredText(evidence.externalRef, 'externalRef');
    this.parseDate(evidence.occurredAt, 'occurredAt');
  }

  private assertExpectedRevision(actual: number, expected: number): void {
    if (!Number.isInteger(expected) || expected < 1) {
      throw new BadRequestException('expectedRevision must be a positive integer');
    }
    if (actual !== expected) {
      throw new ConflictException(
        `Purchase order revision changed (expected ${expected}, current ${actual})`,
      );
    }
  }

  private assertDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required for purchase-order commitments',
      );
    }
  }

  private assertActor(actor: AuthUser): string {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    return tenantId;
  }

  private assertUuid(value: string, field: string): void {
    if (!UUID_PATTERN.test(value)) {
      throw new BadRequestException(`${field} must be a valid UUID`);
    }
  }

  private uuidOrNull(value: string | null): string | null {
    return value && UUID_PATTERN.test(value) ? value : null;
  }

  private operationKey(value: string | undefined): string {
    const key = value?.trim();
    if (!key) throw new BadRequestException('Idempotency-Key is required');
    if (key.length > 160) {
      throw new BadRequestException(
        'Idempotency-Key must be 160 characters or less',
      );
    }
    return key;
  }

  private requiredText(value: string | undefined, field: string): string {
    const normalized = value?.trim();
    if (!normalized) throw new BadRequestException(`${field} is required`);
    if (normalized.length > 1000) {
      throw new BadRequestException(`${field} is too long`);
    }
    return normalized;
  }

  private parseDate(value: string, field: string): Date {
    const parsed = new Date(value);
    if (!value || Number.isNaN(parsed.getTime())) {
      throw new BadRequestException(`${field} must be a valid date-time`);
    }
    return parsed;
  }

  private optionalDate(value: string | null | undefined): string | null {
    if (!value) return null;
    const parsed = new Date(`${value}T00:00:00.000Z`);
    if (Number.isNaN(parsed.getTime())) {
      throw new BadRequestException('expectedShipDate must be a valid date');
    }
    return value;
  }

  private money(currencyCode: string, value: Prisma.Decimal): string {
    return `${currencyCode} ${new Prisma.Decimal(value).toFixed(2)}`;
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private arrayValue(value: Prisma.JsonValue): unknown[] {
    return Array.isArray(value) ? value : [];
  }

  private objectValue(value: Prisma.JsonValue | null): Record<string, unknown> {
    return value && typeof value === 'object' && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : {};
  }

  private prependTimeline(
    value: Prisma.JsonValue,
    entry: { at: string; label: string; actor: string },
  ): Prisma.InputJsonValue {
    return [entry, ...this.arrayValue(value)] as Prisma.InputJsonValue;
  }
}
