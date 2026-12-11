import { readSupplierPriceSchedule, supplierTierBasis, type SupplierTierBasis } from './supplier-price-tiers';
import { assertExecutableSalesOrder } from '../sales-orders/sales-order-history';
import { checkPurchasingQualification, previewQualifications, qualificationProducts } from './supplier-qualification';
/**
 * Procurement comparison matrix service (FEAT-088 / Brief 2).
 *
 * Three responsibilities:
 *   1. Create a DemandGroup from a set of demand items (POST endpoint).
 *   2. Build the comparison matrix payload from existing demand items +
 *      offer lines that point at them.
 *   3. Award one or more demand items to specific offers, optionally
 *      splitting a single item across multiple suppliers, and return the
 *      ids of any PurchaseOrders that should be created from the award.
 *
 * Offers and offer lines are seeded by other procurement flows
 * (createInquiry → supplier responds → ProcSupplierOffer + lines). This
 * service only reads them — it does not generate fake offers itself.
 */

import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { AuditService } from '../users/audit.service';
import type {
  AwardComparisonRequest,
  AwardComparisonResult,
  ComparisonCell,
  ComparisonItem,
  ComparisonMatrix,
  ComparisonSupplier,
  CreateDemandGroupRequest,
  DemandGroupStatus,
  DemandGroupSummary,
} from './comparison.types';

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

@Injectable()
export class ProcurementComparisonService {
  constructor(
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly auditService: AuditService,
    private readonly currenciesService: CurrenciesService,
  ) {}

  /**
   * Create a new DemandGroup with its items in a single transaction so we
   * never end up with a header that has no rows on partial failure.
   */
  async createDemandGroup(
    body: CreateDemandGroupRequest,
    actor: AuthUser,
  ): Promise<DemandGroupSummary> {
    if (!body.label?.trim()) {
      throw new BadRequestException('Label is required');
    }
    if (!Array.isArray(body.items) || body.items.length === 0) {
      throw new BadRequestException('At least one demand item is required');
    }
    if ((body.sourceOrderLineIds?.length ?? 0) > 0) {
      throw new BadRequestException(
        'Confirmed sales-order demand is created by order confirmation; open its existing comparison instead of copying it',
      );
    }
    const provenanceTuples = new Set<string>();
    for (const item of body.items) {
      if (!item.description?.trim()) {
        throw new BadRequestException('Each item requires a description');
      }
      if (!Number.isFinite(item.needQty) || item.needQty <= 0) {
        throw new BadRequestException('Each item must have a positive needQty');
      }
      if (!item.uom?.trim()) {
        throw new BadRequestException('Each item requires a uom');
      }
      if (item.sourceType === 'sales_order_line') {
        throw new BadRequestException(
          'Confirmed sales-order demand is created by order confirmation; open its existing comparison instead of copying it',
        );
      }
      if (item.sourceType && item.sourceId) {
        const sourceId = item.sourceId.trim();
        if (!UUID_PATTERN.test(sourceId)) {
          throw new BadRequestException(
            'Demand item sourceId must be a valid UUID',
          );
        }
        const provenanceKey = `${item.sourceType}:${sourceId.toLowerCase()}`;
        if (provenanceTuples.has(provenanceKey)) {
          throw new BadRequestException(
            'Duplicate demand item provenance is not allowed',
          );
        }
        provenanceTuples.add(provenanceKey);
      }
    }

    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required to create demand groups',
      );
    }

    const tenantId = this.tenantContext.getTenantId();
    const baseCurrency = (body.baseCurrency ?? 'USD').toUpperCase();
    if (body.sourceRfqIds !== undefined && (!Array.isArray(body.sourceRfqIds) || body.sourceRfqIds.some(id => typeof id !== 'string' || !UUID_PATTERN.test(id)))) {
      throw new BadRequestException('Source RFQ IDs must be UUIDs');
    }
    const sourceRfqIds = [...new Set((body.sourceRfqIds ?? []).map(id => id.toLowerCase()))].sort();

    const create = (db: Pick<Prisma.TransactionClient, 'procDemandGroup'>) => db.procDemandGroup.create({
      data: {
        tenantId,
        label: body.label.trim(),
        status: 'open',
        baseCurrency,
        deadlineAt: body.deadlineAt ? new Date(body.deadlineAt) : null,
        notes: body.notes?.trim() ?? null,
        sourceRfqIdsJson: sourceRfqIds,
        sourceOrderLineIdsJson: body.sourceOrderLineIds ?? [],
        items: {
          create: body.items.map((item) => ({
            productId: item.productId ?? null,
            sku: item.sku ?? null,
            description: item.description.trim(),
            needQty: item.needQty,
            uom: item.uom.trim(),
            dueDate: item.dueDate ? new Date(item.dueDate) : null,
            sourceType: item.sourceType ?? null,
            sourceId: item.sourceId?.trim() ?? null,
          })),
        },
      },
    });
    const created = sourceRfqIds.length ? await this.prismaService.$transaction(async tx => {
      // Legacy JSON references have no FK. Share the source fence with native
      // sourcing and residual redaction before making the evidence link visible.
      for (const id of sourceRfqIds) {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtextextended(${`sourcing-rfq:${tenantId}:${id}`}, 0))`;
        if (!await tx.salesRfq.findFirst({ where: { id, tenantId }, select: { id: true } })) throw new NotFoundException('Source RFQ not found');
      }
      return create(tx);
    }) : await create(this.prismaService);

    await this.auditService.recordEvent({
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: 'procurement.demand_group_created',
      entityType: 'demand_group',
      entityId: created.id,
      entityLabel: created.label,
      detail: { itemCount: body.items.length, baseCurrency },
    });

    return this.toSummary(created);
  }

  /**
   * List all demand groups for the current tenant. Used by the procurement
   * workspace to surface in-flight comparisons in a sidebar / list, and by
   * the "Pick existing comparison" UI in the entry-point modal.
   *
   * Returns lightweight summaries (no items / cells) — clients fetch the
   * full matrix on demand via getComparison.
   */
  async listDemandGroups(): Promise<{
    items: Array<DemandGroupSummary & { itemCount: number }>;
  }> {
    if (!this.prismaService.connectionEnabled) {
      return { items: [] };
    }
    const tenantId = this.tenantContext.getTenantId();
    const groups = await this.prismaService.procDemandGroup.findMany({
      where: { tenantId },
      orderBy: [{ status: 'asc' }, { createdAt: 'desc' }],
      include: { _count: { select: { items: true } } },
    });
    return {
      items: groups.map((g) => ({
        ...this.toSummary(g),
        itemCount: g._count.items,
      })),
    };
  }

  /**
   * Fetch the full comparison payload for a demand group. Joins demand
   * items × supplier offer lines that point at them; supplier headers come
   * from the parent ProcSupplierOffer.
   */
  async getComparison(demandGroupId: string): Promise<ComparisonMatrix> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException(
        'Database connection required to view comparison matrix',
      );
    }
    const tenantId = this.tenantContext.getTenantId();
    const group = await this.prismaService.procDemandGroup.findFirst({
      where: { id: demandGroupId, tenantId },
      include: {
        items: { orderBy: { createdAt: 'asc' } },
      },
    });
    if (!group) throw new NotFoundException('Demand group not found');

    const items: ComparisonItem[] = group.items.map((item) => ({
      id: item.id,
      productId: item.productId,
      sku: item.sku,
      description: item.description,
      needQty: Number(item.needQty),
      awardedQty: Number(item.awardedQty),
      uom: item.uom,
      dueDate: item.dueDate ? item.dueDate.toISOString() : null,
      sourceType: item.sourceType as ComparisonItem['sourceType'],
      sourceId: item.sourceId,
    }));

    // Pull every offer line that points at any item in this group.
    const itemIds = items.map((i) => i.id);
    const offerLines = itemIds.length
      ? await this.prismaService.procSupplierOfferLine.findMany({
          where: { demandItemId: { in: itemIds }, offer: { tenantId } },
        })
      : [];

    // Group lines by offer to build the supplier headers.
    const offerIds = Array.from(new Set(offerLines.map((l) => l.offerId)));
    const offers = offerIds.length
      ? await this.prismaService.procSupplierOffer.findMany({
          where: { id: { in: offerIds }, tenantId },
          include: { supplierInquiry: { select: { supplierCompanyId: true } } },
        })
      : [];
    const itemById = new Map(items.map((item) => [item.id, item]));
    const parties = new Map(offers.map((offer) => [offer.id, offer.supplierInquiry?.supplierCompanyId ?? null]));
    const qualifications = await previewQualifications(this.prismaService, tenantId, offerLines.map((line) => ({
      id: line.id, supplierCompanyId: parties.get(line.offerId) ?? null,
      productIds: qualificationProducts(line.alternativeProductId ?? line.productId, itemById.get(line.demandItemId ?? '')?.productId),
    })));
    const linesByOffer = new Map<
      string,
      typeof offerLines
    >();
    for (const line of offerLines) {
      const existing = linesByOffer.get(line.offerId);
      if (existing) existing.push(line);
      else linesByOffer.set(line.offerId, [line]);
    }

    const offerById = new Map(offers.map((offer) => [offer.id, offer]));
    const basePrice = (line: typeof offerLines[number]) =>
      line.currency === group.baseCurrency ? line.unitPrice : line.unitPriceBase;

    const tierPreviews = new Map<string, { basis: SupplierTierBasis | null; unavailable: string | null }>();
    const quantityById = new Map(group.items.map(item => {
      const remaining = new Prisma.Decimal(item.needQty).minus(item.awardedQty);
      return [item.id, remaining.gt(0) ? remaining.toFixed() : item.needQty.toString()];
    }));
    for (const line of offerLines) {
      if (line.priceSchedule == null) continue;
      const quantity = quantityById.get(line.demandItemId ?? '');
      try {
        if (!quantity || !line.tierFxRate) throw new BadRequestException('Supplier quantity or exchange rate is unavailable');
        tierPreviews.set(line.id, { basis: supplierTierBasis(readSupplierPriceSchedule(line.priceSchedule), quantity, line.currency, group.baseCurrency, line.tierFxRate), unavailable: null });
      } catch (error) {
        if (!(error instanceof BadRequestException)) throw error;
        tierPreviews.set(line.id, { basis: null, unavailable: error.message });
      }
    }

    const suppliers: ComparisonSupplier[] = offers.map((offer) => {
      const linesForOffer = linesByOffer.get(offer.id) ?? [];
      const mixedCurrencies = linesForOffer.some((line) => line.currency !== offer.currencyCode);
      let total: Prisma.Decimal | null = new Prisma.Decimal(0);
      for (const line of linesForOffer) {
        const preview = tierPreviews.get(line.id);
        if (preview) {
          if (!preview.basis) { total = null; break; }
          total = total.add(mixedCurrencies ? preview.basis.baseLineTotal : preview.basis.lineTotal);
          continue;
        }
        const price = mixedCurrencies ? basePrice(line) : line.unitPrice;
        if (price == null) {
          total = null;
          break;
        }
        const quantity = quantityById.get(line.demandItemId ?? '') ?? '0';
        total = total.add(new Prisma.Decimal(price).mul(quantity));
      }
      const leadTimes = linesForOffer
        .map((l) => l.leadDays)
        .filter((v): v is number => v !== null && v !== undefined);
      const leadTimeAggregate = leadTimes.length ? Math.max(...leadTimes) : null;
      return {
        offerId: offer.id,
        inquiryId: offer.inquiryId,
        supplierCompanyId: parties.get(offer.id),
        name: offer.supplierCompanyName,
        currency: mixedCurrencies ? group.baseCurrency : offer.currencyCode,
        respondedAt: offer.createdAt.toISOString(),
        totalOffer: total?.toFixed(2) ?? null,
        leadTimeAggregate,
        status: offer.status,
      };
    });

    const cells: ComparisonCell[] = offerLines
      .filter((line) => line.demandItemId !== null)
      .map((line) => {
          const preview = tierPreviews.get(line.id);
          const basis = preview?.basis;
          const unitPrice = Number(basis?.effectiveUnitPrice ?? line.unitPrice);
          const snapshot = basePrice(line);
          const unitPriceBase = snapshot == null ? null : Number(snapshot);
          const offerExpiry = offerById.get(line.offerId)?.validUntil;
          const deadlines = [offerExpiry, line.validUntil].filter((date): date is Date => date != null);
          return {
            offerLineId: line.id,
            qualification: qualifications.get(line.id),
            demandItemId: line.demandItemId!,
            offerId: line.offerId,
            unitPrice,
            currency: line.currency,
            unitPriceBase: preview ? (basis ? new Prisma.Decimal(basis.baseLineTotal).div(basis.quantity).toNumber() : null) : unitPriceBase,
            ...(preview ? { tierPricingBasis: basis ?? null, tierPricingIssue: preview.unavailable } : {}),
            leadDays: line.leadDays,
            moq: line.moq ? Number(line.moq) : null,
            multiples: line.multiples ? Number(line.multiples) : null,
            validUntil: deadlines.length ? new Date(Math.min(...deadlines.map((d) => d.getTime()))).toISOString() : null,
            alternativeProductId: line.alternativeProductId,
          };
        });

    return {
      demandGroup: this.toSummary(group),
      items,
      suppliers,
      cells,
    };
  }

  /**
   * Persist immutable supplier awards from reviewed offer lines. The caller
   * supplies only offerLineId + quantity; every commercial value is loaded
   * from PostgreSQL and snapshotted server-side. U16 converts these durable
   * awards into purchase orders — this command deliberately creates no PO.
   */
  async award(
    demandGroupId: string,
    body: AwardComparisonRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<AwardComparisonResult> {
    if (!this.prismaService.connectionEnabled) {
      throw new BadRequestException('Database connection required to award');
    }
    if (!UUID_PATTERN.test(demandGroupId)) {
      throw new BadRequestException('demandGroupId must be a valid UUID');
    }
    const key = operationKey?.trim();
    if (!key) {
      throw new BadRequestException('Idempotency-Key is required to award demand');
    }
    if (key.length > 160) {
      throw new BadRequestException('Idempotency-Key must be 160 characters or less');
    }
    if (!Array.isArray(body.awards) || body.awards.length === 0) {
      throw new BadRequestException('At least one supplier award is required');
    }

    const normalized = body.awards.map((award) => {
      const offerLineId = award.offerLineId?.trim();
      if (!offerLineId) {
        throw new BadRequestException('Each award requires offerLineId');
      }
      if (!UUID_PATTERN.test(offerLineId)) {
        throw new BadRequestException('Each offerLineId must be a valid UUID');
      }
      if (typeof award.qty !== 'number' || !Number.isFinite(award.qty)) {
        throw new BadRequestException('Each award quantity must be finite');
      }
      const quantity = new Prisma.Decimal(award.qty.toString());
      if (quantity.lte(0) || quantity.decimalPlaces() > 6) {
        throw new BadRequestException(
          'Each award quantity must be positive with at most 6 decimal places',
        );
      }
      return { offerLineId, quantity };
    });
    const duplicateLine = normalized.find(
      (award, index) =>
        normalized.findIndex((candidate) => candidate.offerLineId === award.offerLineId) !==
        index,
    );
    if (duplicateLine) {
      throw new BadRequestException(
        `Offer line ${duplicateLine.offerLineId} appears more than once`,
      );
    }
    normalized.sort((a, b) => a.offerLineId.localeCompare(b.offerLineId));

    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(
      stableStringify({
        demandGroupId,
        awards: normalized.map((award) => ({
          offerLineId: award.offerLineId,
          qty: award.quantity.toString(),
        })),
      }),
    );
    let rememberedAudit: Awaited<
      ReturnType<AuditService['recordEventDurably']>
    > | null = null;

    const response = await this.prismaService.$transaction(async (tx) => {
      const operationIdentity = `${tenantId}:${actor.id}:${operationKeyHash}`;
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${operationIdentity}, 0::bigint))`,
      );

      const existing = await tx.procDemandAwardOperation.findUnique({
        where: {
          tenantId_actorUserId_operationKeyHash: {
            tenantId,
            actorUserId: actor.id,
            operationKeyHash,
          },
        },
      });
      if (existing) {
        if (
          existing.requestHash !== requestHash ||
          existing.demandGroupId !== demandGroupId
        ) {
          throw new ConflictException(
            'Idempotency-Key was already used for a different supplier award',
          );
        }
        return existing.responseJson as unknown as AwardComparisonResult;
      }

      const locked = await tx.$queryRaw<Array<{ id: string }>>(
        Prisma.sql`SELECT "id" FROM "proc_demand_groups" WHERE "id" = ${demandGroupId}::uuid AND "tenantId" = ${tenantId} FOR UPDATE`,
      );
      if (locked.length !== 1) {
        throw new NotFoundException('Demand group not found');
      }

      const group = await tx.procDemandGroup.findFirst({
        where: { id: demandGroupId, tenantId },
        include: { items: true },
      });
      if (!group) throw new NotFoundException('Demand group not found');
      if (group.sourceSalesOrderId) {
        const sourceOrder = await tx.salesOrder.findFirst({ where: { id: group.sourceSalesOrderId, tenantId } });
        if (!sourceOrder) throw new NotFoundException('Source sales order not found');
        assertExecutableSalesOrder(sourceOrder);
      }
      if (group.status !== 'open') {
        throw new ConflictException(
          `Demand group is ${group.status} — only open groups can be awarded`,
        );
      }

      const lines = await tx.procSupplierOfferLine.findMany({
        where: {
          id: { in: normalized.map((award) => award.offerLineId) },
          demandItem: { demandGroupId },
          offer: { tenantId },
        },
        include: { offer: { include: { supplierInquiry: { select: { supplierCompanyId: true } } } }, demandItem: true },
      });
      if (lines.length !== normalized.length) {
        throw new ConflictException(
          'One or more supplier offer lines are missing or outside this tenant/demand group',
        );
      }
      const lineById = new Map(lines.map((line) => [line.id, line]));
      const now = new Date();
      const totalsByItem = new Map<string, Prisma.Decimal>();
      const awardRows = normalized.map((award) => {
        const line = lineById.get(award.offerLineId)!;
        if (
          !line.demandItemId ||
          !line.demandItem ||
          line.demandItem.demandGroupId !== demandGroupId
        ) {
          throw new ConflictException(
            `Offer line ${line.id} is not linked to this demand group`,
          );
        }
        if (line.offer.status !== 'reviewed') {
          throw new ConflictException(
            `Supplier offer ${line.offer.offerNo} is ${line.offer.status}; only reviewed offers can be awarded`,
          );
        }
        const validityCandidates = [line.validUntil, line.offer.validUntil].filter(
          (value): value is Date => value !== null,
        );
        const validUntil = validityCandidates.length
          ? new Date(
              Math.min(...validityCandidates.map((value) => value.getTime())),
            )
          : null;
        if (validUntil && validUntil.getTime() <= now.getTime()) {
          throw new ConflictException(
            `Supplier offer line ${line.id} expired on ${validUntil.toISOString()}`,
          );
        }
        const moq = line.moq === null ? null : new Prisma.Decimal(line.moq);
        const multiples =
          line.multiples === null ? null : new Prisma.Decimal(line.multiples);
        if (moq && moq.lte(0)) {
          throw new ConflictException(
            `Supplier offer line ${line.id} has invalid non-positive MOQ`,
          );
        }
        if (multiples && multiples.lte(0)) {
          throw new ConflictException(
            `Supplier offer line ${line.id} has invalid non-positive quantity multiple`,
          );
        }
        if (moq && award.quantity.lt(moq)) {
          throw new ConflictException(
            `Award quantity for line ${line.id} is below MOQ ${moq.toString()}`,
          );
        }
        if (multiples && !award.quantity.mod(multiples).isZero()) {
          throw new ConflictException(
            `Award quantity for line ${line.id} must be a multiple of ${multiples.toString()}`,
          );
        }
        if (line.priceSchedule != null && !line.tierFxRate) throw new ConflictException('Supplier tier exchange rate is unavailable');
        const basis = line.priceSchedule == null ? null : supplierTierBasis(readSupplierPriceSchedule(line.priceSchedule), award.quantity.toFixed(), line.currency, group.baseCurrency, line.tierFxRate!);
        const unitPrice = new Prisma.Decimal(basis?.effectiveUnitPrice ?? line.unitPrice);
        if (unitPrice.lte(0)) {
          throw new ConflictException(
            `Supplier offer line ${line.id} has invalid non-positive unit price`,
          );
        }
        if (!/^[A-Z]{3}$/.test(line.currency)) {
          throw new ConflictException(
            `Supplier offer line ${line.id} has invalid currency`,
          );
        }
        const unitPriceBase = basis ? new Prisma.Decimal(basis.baseLineTotal).div(award.quantity).toDecimalPlaces(6) :
          line.currency === group.baseCurrency
            ? unitPrice
            : line.unitPriceBase === null
              ? null
              : new Prisma.Decimal(line.unitPriceBase);
        if (unitPriceBase === null) {
          throw new ConflictException(
            `Supplier offer line ${line.id} has no ${group.baseCurrency} price snapshot`,
          );
        }
        totalsByItem.set(
          line.demandItemId,
          (totalsByItem.get(line.demandItemId) ?? new Prisma.Decimal(0)).add(
            award.quantity,
          ),
        );
        return {
          id: randomUUID(),
          tenantId,
          demandGroupId,
          demandItemId: line.demandItemId,
          offerId: line.offerId,
          offerLineId: line.id,
          quantity: award.quantity,
          ...(basis ? { tierPricingBasis: { ...basis, supplierProductId: line.alternativeProductId ?? line.productId ?? line.demandItem.productId, validUntil: validUntil?.toISOString() ?? null } } : {}),
          unitPrice,
          currency: line.currency,
          unitPriceBase,
          baseCurrency: group.baseCurrency,
          validUntil,
          moq,
          multiples,
          supplierName: line.offer.supplierCompanyName,
          createdByUserId: actor.id,
        };
      });

      const itemById = new Map(group.items.map((item) => [item.id, item]));
      for (const [itemId, awardedNow] of totalsByItem) {
        const item = itemById.get(itemId);
        if (!item) {
          throw new ConflictException(`Demand item ${itemId} is unavailable`);
        }
        const remaining = new Prisma.Decimal(item.needQty).sub(item.awardedQty);
        if (awardedNow.gt(remaining)) {
          throw new ConflictException(
            `Supplier awards for item ${itemId} exceed remaining demand ${remaining.toString()}`,
          );
        }
      }

      const resultingStatus: DemandGroupStatus = group.items.every((item) => {
        const increment = totalsByItem.get(item.id) ?? new Prisma.Decimal(0);
        return new Prisma.Decimal(item.awardedQty).add(increment).gte(item.needQty);
      })
        ? 'awarded'
        : 'open';
      const operationId = randomUUID();
      const result: AwardComparisonResult = {
        awardIds: awardRows.map((row) => row.id),
        demandGroupStatus: resultingStatus,
      };

      for (const row of awardRows) {
        const line = lineById.get(row.offerLineId)!;
        await checkPurchasingQualification(tx, actor, { subjectId: row.id, action: 'award',
          supplierCompanyId: line.offer.supplierInquiry?.supplierCompanyId ?? null,
          productIds: qualificationProducts(line.alternativeProductId ?? line.productId, line.demandItem?.productId) });
      }

      await tx.procDemandAwardOperation.create({
        data: {
          id: operationId,
          tenantId,
          demandGroupId,
          actorUserId: actor.id,
          operationKeyHash,
          requestHash,
          responseJson: result as unknown as Prisma.InputJsonValue,
        },
      });
      await tx.procDemandAward.createMany({
        data: awardRows.map((row) => ({ ...row, operationId })),
      });
      for (const [itemId, awardedNow] of totalsByItem) {
        await tx.procDemandGroupItem.update({
          where: { id: itemId },
          data: { awardedQty: { increment: awardedNow } },
        });
      }
      if (resultingStatus === 'awarded') {
        await tx.procDemandGroup.update({
          where: { id: demandGroupId },
          data: { status: 'awarded', awardedAt: now },
        });
      }

      rememberedAudit = await this.auditService.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'procurement.demand_group_awarded',
          entityType: 'demand_group',
          entityId: demandGroupId,
          entityLabel: group.label,
          detail: {
            operationId,
            awardIds: result.awardIds,
            splitCount: awardRows.length,
            quantities: awardRows.map((row) => ({
              offerLineId: row.offerLineId,
              demandItemId: row.demandItemId,
              quantity: row.quantity.toString(),
            })),
          },
        },
        randomUUID(),
        tx,
      );
      return result;
    });

    if (rememberedAudit) this.auditService.rememberEvent(rememberedAudit);
    return response;
  }

  /* ── Helpers ───────────────────────────────────────────────────────── */

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  private toSummary(group: {
    id: string;
    label: string;
    status: string;
    baseCurrency: string;
    deadlineAt: Date | null;
    notes: string | null;
    sourceRfqIdsJson: unknown;
    sourceOrderLineIdsJson: unknown;
    sourceSalesOrderId?: string | null;
    sourceSalesOrderNoSnapshot?: string | null;
    createdAt: Date;
    awardedAt: Date | null;
  }): DemandGroupSummary {
    const sourceRfqIds = Array.isArray(group.sourceRfqIdsJson)
      ? (group.sourceRfqIdsJson as string[])
      : [];
    const sourceOrderLineIds = Array.isArray(group.sourceOrderLineIdsJson)
      ? (group.sourceOrderLineIdsJson as string[])
      : [];
    return {
      id: group.id,
      label: group.label,
      status: group.status as DemandGroupStatus,
      baseCurrency: group.baseCurrency,
      deadlineAt: group.deadlineAt ? group.deadlineAt.toISOString() : null,
      notes: group.notes,
      sourceRfqIds,
      sourceOrderLineIds,
      sourceSalesOrderId: group.sourceSalesOrderId ?? null,
      sourceSalesOrderNo: group.sourceSalesOrderNoSnapshot ?? null,
      createdAt: group.createdAt.toISOString(),
      awardedAt: group.awardedAt ? group.awardedAt.toISOString() : null,
    };
  }
}
