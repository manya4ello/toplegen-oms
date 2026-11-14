import { assertOperationalPurchaseOrder, assertOperationalShipment } from '../procurement/purchase-order-origin';
import { assertOperationalSalesOrder, isHistoricalSalesOrder } from '../sales-orders/sales-order-history';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
  Optional,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { stableStringify } from '../common/idempotency.service';
import { parseMoney } from '../common/money';
import type { AuthUser } from '../auth/auth.types';
import { CurrenciesService } from '../currencies/currencies.service';
import { AuditService } from '../users/audit.service';
import type {
  CreateLandedCostEntryRequest,
  DistributedCostLine,
  EntityLine,
  LandedCostEntryRecord,
  LandedCostPerLine,
  LandedCostSummary,
  LinkedEntityType,
} from './landed-cost.types';

type Tx = Prisma.TransactionClient;

interface NormalizedCostLine {
  lineKey: string;
  lineNo: number;
  productName: string;
  quantity: Prisma.Decimal;
  value: Prisma.Decimal;
  weight: Prisma.Decimal | null;
  salesOrderId: string | null;
  purchaseOrderId: string | null;
  purchaseOrderLineId: string | null;
  sourceSalesOrderLineId: string | null;
  productId: string | null;
}

@Injectable()
export class LandedCostService implements OnModuleInit {
  private readonly logger = new Logger(LandedCostService.name);
  private entries: LandedCostEntryRecord[] = [];
  private cachedTenantId: string | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    @Optional()
    private readonly currencies?: CurrenciesService,
    @Optional()
    private readonly auditService?: AuditService,
  ) {}

  // Fix 4: use OnModuleInit instead of fire-and-forget in constructor
  async onModuleInit(): Promise<void> {
    const isConnected = await this.prisma.connectIfConfigured();
    if (!isConnected) return;

    await this.loadFromDb();
  }

  private async loadFromDb(): Promise<void> {
    if (!this.prisma.connectionEnabled) return;

    try {
      const rows = await this.prisma.landedCostEntry.findMany({
        where: { tenantId: this.tenantContext.getTenantId() },
        orderBy: { createdAt: 'asc' },
        include: { allocations: { orderBy: { lineNo: 'asc' } } },
      });
      this.entries = rows.map((r) => this.toRecord(r));
    } catch {
      this.logger.warn('LandedCostService: DB unavailable, using in-memory store');
    }
  }

  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private toRecord(r: any): LandedCostEntryRecord {
    return {
      id: r.id,
      tenantId: r.tenantId ?? 'default',
      linkedEntityType: r.linkedEntityType,
      linkedEntityId: r.linkedEntityId,
      linkedEntityNo: r.linkedEntityNo,
      costType: r.costType,
      description: r.description,
      amount: r.amount?.toString() ?? '0',
      currencyCode: r.currencyCode,
      distributionMethod: r.distributionMethod,
      distributionMethodActual: r.distributionMethodActual ?? null,
      distributionWarning: r.distributionWarning ?? null,
      distributedJson: r.distributedJson ? (r.distributedJson as DistributedCostLine[]) : null,
      notes: r.notes ?? null,
      createdBy: r.createdBy,
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
      baseCurrencyCode: r.baseCurrencyCode ?? 'ILS',
      baseAmount: r.baseAmount?.toString() ?? null,
      fxRate: r.fxRate?.toString() ?? null,
      fxRateDate: r.fxRateDate instanceof Date
        ? r.fxRateDate.toISOString().slice(0, 10)
        : (r.fxRateDate ?? null),
      fxRateSource: r.fxRateSource ?? null,
      status: r.status ?? 'active',
      revision: r.revision ?? 1,
      allocations: Array.isArray(r.allocations)
        ? r.allocations.map((allocation: any) => ({
            id: allocation.id,
            lineKey: allocation.lineKey,
            lineNo: allocation.lineNo,
            productName: allocation.productName,
            quantity: allocation.quantity.toString(),
            allocationBasis: allocation.allocationBasis,
            allocationRatio: allocation.allocationRatio.toString(),
            amount: allocation.amount.toFixed(2),
            currencyCode: allocation.currencyCode,
            baseAmount: allocation.baseAmount?.toFixed(2) ?? null,
            baseCurrencyCode: allocation.baseCurrencyCode,
            salesOrderId: allocation.salesOrderId,
            purchaseOrderId: allocation.purchaseOrderId,
            purchaseOrderLineId: allocation.purchaseOrderLineId,
            sourceSalesOrderLineId: allocation.sourceSalesOrderLineId,
            productId: allocation.productId,
          }))
        : [],
    };
  }

  private async ensureCache(): Promise<void> {
    if (!this.prisma.connectionEnabled) return;
    const tid = this.tenantContext.getTenantId();
    if (tid !== this.cachedTenantId) {
      await this.loadFromDb();
      this.cachedTenantId = tid;
    }
  }

  async getEntriesForEntity(entityType: LinkedEntityType, entityId: string): Promise<LandedCostEntryRecord[]> {
    await this.ensureCache();
    return this.entries.filter(
      (e) => e.linkedEntityType === entityType && e.linkedEntityId === entityId,
    );
  }

  async getLandedCostSummary(entityType: LinkedEntityType, entityId: string): Promise<LandedCostSummary> {
    if (this.prisma.connectionEnabled) {
      return this.getDurableSummary(entityType, entityId);
    }
    await this.ensureCache();
    const entries = await this.getEntriesForEntity(entityType, entityId);
    const warnings: string[] = [];

    const entityNo = entries[0]?.linkedEntityNo ?? entityId;

    let lines: EntityLine[] = [];
    try {
      lines = await this.fetchEntityLines(entityType, entityId);
    } catch (err) {
      this.logger.warn(`LandedCostService: could not fetch lines for ${entityType}/${entityId}: ${err}`);
    }

    // Fix 5: integer arithmetic for money totals
    const totalLandedCostCents = entries.reduce(
      (sum, e) => sum + Math.round(parseFloat(e.amount) * 100),
      0,
    );
    const totalLandedCost = (totalLandedCostCents / 100).toFixed(2);

    let perLineSummary: LandedCostPerLine[] = [];
    if (lines.length > 0) {
      perLineSummary = lines.map((line) => {
        // Fix 5: accumulate costPerUnit in 1/10000 units to avoid float drift
        const totalAddedTenths = entries.reduce((sum, entry) => {
          const dist = entry.distributedJson?.find((d) => d.lineNo === line.lineNo);
          if (!dist) return sum;
          return sum + Math.round(parseFloat(dist.costPerUnit) * 10000);
        }, 0);
        const totalAddedPerUnit = (totalAddedTenths / 10000).toFixed(4);

        const poUnitPriceTenths = Math.round(parseMoney(line.unitPrice) * 10000);
        const totalLandedPerUnit = ((poUnitPriceTenths + totalAddedTenths) / 10000).toFixed(4);

        return {
          lineNo: line.lineNo,
          productName: line.productName,
          poUnitPrice: line.unitPrice,
          totalLandedCostPerUnit: totalLandedPerUnit,
          landedCostAdded: totalAddedPerUnit,
        };
      });
    }

    // Collect distribution warnings
    for (const entry of entries) {
      if (entry.distributionWarning) {
        warnings.push(entry.distributionWarning);
      } else if (entry.distributionMethod === 'by_weight' && lines.length > 0) {
        const hasWeights = lines.some((l) => (l.weightKg ?? 0) > 0);
        if (!hasWeights) {
          warnings.push(
            `Entry "${entry.description}" used equal distribution (no weight data available).`,
          );
        }
      }
    }

    return {
      linkedEntityType: entityType,
      linkedEntityId: entityId,
      linkedEntityNo: entityNo,
      entries,
      totalLandedCost,
      perLineSummary,
      distributionWarnings: warnings,
    };
  }

  private async fetchEntityLines(entityType: LinkedEntityType, entityId: string): Promise<EntityLine[]> {
    if (entityType === 'purchase_order') {
      const po = await this.prisma.procPurchaseOrder.findUnique({ where: { id: entityId } });
      if (!po || po.tenantId !== this.tenantContext.getTenantId()) {
        throw new NotFoundException();
      }
      const linesJson = po.linesJson as Array<{
        lineNo?: number;
        productName?: string;
        quantity?: number;
        unitCost?: string | number;
        unitPrice?: string | number;
        weightKg?: number;
      }>;
      if (!Array.isArray(linesJson)) return [];
      return linesJson.map((l, i) => ({
        lineNo: l.lineNo ?? i + 1,
        productName: l.productName ?? `Line ${i + 1}`,
        quantity: l.quantity ?? 1,
        // Fix 1: prefer unitCost (actual PO field name), fall back to unitPrice
        unitPrice: String(l.unitCost ?? l.unitPrice ?? '0'),
        weightKg: l.weightKg,
      }));
    }

    if (entityType === 'shipment') {
      const shipment = await this.prisma.logShipment.findUnique({ where: { id: entityId } });
      if (!shipment || shipment.tenantId !== this.tenantContext.getTenantId()) {
        throw new NotFoundException();
      }
      const loadsJson = shipment.loadsJson as Array<{
        lineNo?: number;
        productName?: string;
        quantity?: number;
        weightKg?: number;
      }>;
      if (!Array.isArray(loadsJson)) return [];
      return loadsJson.map((l, i) => ({
        lineNo: l.lineNo ?? i + 1,
        productName: l.productName ?? `Load ${i + 1}`,
        quantity: l.quantity ?? 1,
        unitPrice: '0', // Fix 1: shipment loads have no price field — by_value fallback handles this
        weightKg: l.weightKg,
      }));
    }

    return [];
  }

  async addEntry(
    input: CreateLandedCostEntryRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LandedCostEntryRecord> {
    if (this.prisma.connectionEnabled) {
      const entry = await this.addEntryDurably(input, actor, operationKey);
      await this.loadFromDb();
      return entry;
    }
    let lines: EntityLine[] = [];
    try {
      lines = await this.fetchEntityLines(input.linkedEntityType, input.linkedEntityId);
    } catch (err) {
      this.logger.warn(`LandedCostService.addEntry: could not fetch lines: ${err}`);
    }

    const id = randomUUID();
    const now = new Date().toISOString();
    const entry: LandedCostEntryRecord = {
      id,
      tenantId: this.tenantContext.getTenantId(),
      linkedEntityType: input.linkedEntityType,
      linkedEntityId: input.linkedEntityId,
      linkedEntityNo: input.linkedEntityNo,
      costType: input.costType,
      description: input.description,
      amount: input.amount,
      currencyCode: input.currencyCode,
      distributionMethod: input.distributionMethod,
      distributedJson: null,
      notes: input.notes ?? null,
      createdBy: actor.login,
      createdAt: now,
    };

    if (lines.length > 0) {
      entry.distributedJson = this.distributeEntry(entry, lines);
    }

    // Fix 3: persist first — if DB fails, we do not push to memory
    await this.persistEntry(entry);
    this.entries.push(entry);

    await this.triggerMarginRefreshForEntity(entry.linkedEntityType, entry.linkedEntityId);

    return entry;
  }

  private distributeEntry(entry: LandedCostEntryRecord, lines: EntityLine[]): DistributedCostLine[] {
    const amount = parseFloat(entry.amount);
    let method = entry.distributionMethod;

    // Fix 1: by_value is not meaningful for shipment loads (no price data) — apply fallback
    if (method === 'by_value' && entry.linkedEntityType === 'shipment') {
      const hasWeights = lines.some((l) => (l.weightKg ?? 0) > 0);
      if (hasWeights) {
        method = 'by_weight';
        entry.distributionMethodActual = 'by_weight';
        entry.distributionWarning = 'by_value not available for shipments, used by_weight instead';
      } else {
        method = 'equal';
        entry.distributionMethodActual = 'equal';
        entry.distributionWarning = 'by_value not available for shipments, used equal instead';
      }
      this.logger.warn(`LandedCostService: ${entry.distributionWarning} (entry ${entry.id})`);
      // Persist the actual method so it survives restarts
      void this.persistEntry(entry).catch((err) => this.logger.error(`Failed to persist landed cost entry ${entry.id}: ${err instanceof Error ? err.message : String(err)}`));
    }

    if (method === 'by_value') {
      const totalValueCents = lines.reduce(
        (sum, l) => sum + Math.round(parseMoney(l.unitPrice) * 100) * l.quantity,
        0,
      );
      if (totalValueCents === 0) return this.distributeEqual(amount, lines);

      const totalCents = Math.round(amount * 100);
      const shares = lines.map((l) => {
        const lineValueCents = Math.round(parseMoney(l.unitPrice) * 100) * l.quantity;
        return Math.round(totalCents * (lineValueCents / totalValueCents));
      });
      // Reconcile: add remainder to last line so sum == totalCents exactly
      const drift = totalCents - shares.reduce((a, b) => a + b, 0);
      shares[shares.length - 1]! += drift;
      return lines.map((l, i) => {
        const costShareCents = shares[i]!;
        return { lineNo: l.lineNo, productName: l.productName, quantity: l.quantity, costShare: (costShareCents / 100).toFixed(4), costPerUnit: (costShareCents / 100 / l.quantity).toFixed(4) };
      });
    }

    if (method === 'by_weight') {
      const totalWeightUnits = lines.reduce(
        (sum, l) => sum + Math.round((l.weightKg ?? 0) * 1000) * l.quantity,
        0,
      );
      if (totalWeightUnits === 0) {
        entry.distributionMethodActual = 'equal';
        entry.distributionWarning = 'by_weight not available (no weights), used equal instead';
        this.logger.warn(`LandedCostService: by_weight fallback to equal for entry ${entry.id}`);
        void this.persistEntry(entry).catch((err) => this.logger.error(`Failed to persist landed cost entry ${entry.id}: ${err instanceof Error ? err.message : String(err)}`));
        return this.distributeEqual(amount, lines);
      }

      const totalCents = Math.round(amount * 100);
      const shares = lines.map((l) => {
        const lineWeightUnits = Math.round((l.weightKg ?? 0) * 1000) * l.quantity;
        return Math.round(totalCents * (lineWeightUnits / totalWeightUnits));
      });
      // Reconcile: add remainder to last line so sum == totalCents exactly
      const drift = totalCents - shares.reduce((a, b) => a + b, 0);
      shares[shares.length - 1]! += drift;
      return lines.map((l, i) => {
        const costShareCents = shares[i]!;
        return { lineNo: l.lineNo, productName: l.productName, quantity: l.quantity, costShare: (costShareCents / 100).toFixed(4), costPerUnit: (costShareCents / 100 / l.quantity).toFixed(4) };
      });
    }

    // equal
    return this.distributeEqual(amount, lines);
  }

  private distributeEqual(amount: number, lines: EntityLine[]): DistributedCostLine[] {
    const totalCents = Math.round(amount * 100);
    const baseShare = Math.floor(totalCents / lines.length);
    const remainder = totalCents - baseShare * lines.length;
    // Last line absorbs the remainder (at most lines.length - 1 cents difference)
    return lines.map((l, i) => {
      const costShareCents = i === lines.length - 1 ? baseShare + remainder : baseShare;
      return { lineNo: l.lineNo, productName: l.productName, quantity: l.quantity, costShare: (costShareCents / 100).toFixed(4), costPerUnit: (costShareCents / 100 / l.quantity).toFixed(4) };
    });
  }

  // ---- Margin computation ----

  async computeActualMargin(orderId: string): Promise<{
    plannedMarginPct: number | null;
    actualMarginPct: number | null;
    totalRevenue: number;
    totalCost: number;
    totalLandedCost: number;
  }> {
    const empty = { plannedMarginPct: null, actualMarginPct: null, totalRevenue: 0, totalCost: 0, totalLandedCost: 0 };
    try {
      // Production reads are derived from the normalized, base-currency
      // snapshot. The legacy calculation below remains only for disconnected
      // unit-test/dev stores that do not have the U18 tables available.
      if (
        this.prisma.connectionEnabled &&
        typeof this.prisma.finMarginSnapshot?.findFirst === 'function'
      ) {
        const source = await this.prisma.salesOrder.findFirst({ where: { id: orderId, tenantId: this.tenantContext.getTenantId() } });
        if (!source || isHistoricalSalesOrder(source)) return empty;
        await this.refreshMarginSnapshot(orderId);
        const snapshot = await this.prisma.finMarginSnapshot.findFirst({
          where: {
            salesOrderId: orderId,
            tenantId: this.tenantContext.getTenantId(),
          },
        });
        if (!snapshot) return empty;
        return {
          plannedMarginPct: snapshot.plannedMarginPct?.toNumber() ?? null,
          actualMarginPct: snapshot.actualMarginPct?.toNumber() ?? null,
          totalRevenue: snapshot.revenueAmount?.toNumber() ?? 0,
          totalCost:
            snapshot.actualCostAmount?.toNumber() ??
            snapshot.expectedCostAmount?.toNumber() ??
            snapshot.plannedCostAmount?.toNumber() ??
            0,
          totalLandedCost: snapshot.landedCostAmount?.toNumber() ?? 0,
        };
      }

      const order = await this.prisma.salesOrder.findFirst({
        where: { id: orderId, tenantId: this.tenantContext.getTenantId() },
      });
      if (!order || isHistoricalSalesOrder(order)) return empty;

      // BUG-153: totalAmount/costs are currency-prefixed strings ("USD 720.00")
      // — parseFloat() returned NaN→0 so revenue was 0 and margin always null.
      const totalRevenue = parseMoney(order.totalAmount);

      // Base cost from linesJson: sum qty * unitCostPrice
      const lines = Array.isArray(order.linesJson) ? (order.linesJson as Array<Record<string, unknown>>) : [];
      let totalCost = 0;
      for (const line of lines) {
        const cost = parseMoney(String(line['unitCostPrice'] ?? line['costPrice'] ?? '0'));
        const qtyRaw = parseMoney(String(line['qty'] ?? line['quantity'] ?? '1'));
        const qty = qtyRaw > 0 ? qtyRaw : 1;
        totalCost += cost * qty;
      }

      // Landed costs via PO and Shipment links
      const linkedPos = await this.prisma.procPurchaseOrder.findMany({
        where: { tenantId: this.tenantContext.getTenantId(), linkedOrderNo: order.orderNo },
        select: { id: true },
      });
      const poIds = linkedPos.map((p) => p.id);

      const linkedShipments = await this.prisma.logShipment.findMany({
        where: { tenantId: this.tenantContext.getTenantId(), linkedSalesOrderNo: order.orderNo },
        select: { id: true },
      });
      const shipmentIds = linkedShipments.map((s) => s.id);

      // Disconnected fallback: test fixtures have no FX table. Never use this
      // branch when the database-backed U18 finance model is available.
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      const lcEntries = await (this.prisma as any).landedCostEntry.findMany({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          OR: [
            { linkedEntityType: 'purchase_order', linkedEntityId: { in: poIds } },
            { linkedEntityType: 'shipment', linkedEntityId: { in: shipmentIds } },
          ],
        },
        select: { amount: true },
      }) as Array<{ amount: unknown }>;
      const totalLandedCost = lcEntries.reduce((sum, e) => sum + (parseFloat(String(e.amount)) || 0), 0);

      // Planned margin: from linkedQuotationJson.marginPct if available, else compute from cost/revenue
      let plannedMarginPct: number | null = null;
      try {
        const qJson = order.linkedQuotationJson as Record<string, unknown> | null;
        if (qJson?.['marginPct'] != null) {
          plannedMarginPct = parseFloat(String(qJson['marginPct']));
        } else if (totalRevenue > 0 && totalCost > 0) {
          plannedMarginPct = parseFloat((((totalRevenue - totalCost) / totalRevenue) * 100).toFixed(2));
        }
      } catch { /* graceful */ }

      // Actual margin = (revenue - cost - landedCost) / revenue
      let actualMarginPct: number | null = null;
      if (totalRevenue > 0) {
        actualMarginPct = parseFloat((((totalRevenue - totalCost - totalLandedCost) / totalRevenue) * 100).toFixed(2));
      }

      return { plannedMarginPct, actualMarginPct, totalRevenue, totalCost, totalLandedCost };
    } catch (err) {
      this.logger.warn(`computeActualMargin: error for order ${orderId}: ${err}`);
      return empty;
    }
  }

  async refreshOrderMargins(orderNo: string): Promise<void> {
    try {
      const order = await this.prisma.salesOrder.findFirst({
        where: { orderNo, tenantId: this.tenantContext.getTenantId() },
      });
      if (!order || isHistoricalSalesOrder(order)) return;
      if (
        this.prisma.connectionEnabled &&
        typeof this.prisma.finMarginSnapshot?.findFirst === 'function'
      ) {
        await this.refreshMarginSnapshot(order.id);
        return;
      }
      const margins = await this.computeActualMargin(order.id);
      await this.prisma.salesOrder.update({
        where: { id: order.id },
        data: {
          plannedMarginPct: margins.plannedMarginPct,
          actualMarginPct: margins.actualMarginPct,
        },
      });
    } catch (err) {
      this.logger.warn(`refreshOrderMargins: error for orderNo ${orderNo}: ${err}`);
    }
  }

  // ---- End margin computation ----

  async deleteEntry(
    entryId: string,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<void> {
    if (this.prisma.connectionEnabled) {
      await this.voidEntryDurably(entryId, actor, operationKey);
      await this.loadFromDb();
      return;
    }
    await this.ensureCache();
    const idx = this.entries.findIndex((e) => e.id === entryId);
    if (idx === -1) {
      throw new NotFoundException(`LandedCostEntry not found: ${entryId}`);
    }
    const deleted = this.entries[idx]!;

    // Fix 3: persist deletion first — if DB fails, entry stays in memory (consistent state)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (this.prisma as any).landedCostEntry.delete({ where: { id: entryId } });
    this.entries.splice(idx, 1);

    // Recalculate distributedJson for remaining entries on the same entity
    const siblings = this.entries.filter(
      (e) => e.linkedEntityType === deleted.linkedEntityType && e.linkedEntityId === deleted.linkedEntityId,
    );
    if (siblings.length > 0) {
      let lines: EntityLine[] = [];
      try {
        lines = await this.fetchEntityLines(deleted.linkedEntityType, deleted.linkedEntityId);
      } catch {
        // graceful degradation — sibling distributions will be recalculated on next load
      }
      if (lines.length > 0) {
        for (const sibling of siblings) {
          sibling.distributedJson = this.distributeEntry(sibling, lines);
          await this.persistEntry(sibling);
        }
      }
    }

    this.logger.log(`LandedCostService: entry ${entryId} deleted by ${actor.login}`);

    await this.triggerMarginRefreshForEntity(deleted.linkedEntityType, deleted.linkedEntityId);
  }

  private async triggerMarginRefreshForEntity(entityType: string, entityId: string): Promise<void> {
    try {
      const tenantId = this.tenantContext.getTenantId();
      let orderNo: string | null = null;
      if (entityType === 'purchase_order') {
        const po = await this.prisma.procPurchaseOrder.findFirst({ where: { id: entityId, tenantId }, select: { linkedOrderNo: true } });
        orderNo = po?.linkedOrderNo ?? null;
      } else if (entityType === 'shipment') {
        const shipment = await this.prisma.logShipment.findFirst({ where: { id: entityId, tenantId }, select: { linkedSalesOrderNo: true } });
        orderNo = shipment?.linkedSalesOrderNo ?? null;
      }
      if (orderNo) {
        await this.refreshOrderMargins(orderNo);
      }
    } catch (err) {
      this.logger.warn(`triggerMarginRefreshForEntity: ${err}`);
    }
  }

  private async getDurableSummary(
    entityType: LinkedEntityType,
    entityId: string,
  ): Promise<LandedCostSummary> {
    const tenantId = this.tenantContext.getTenantId();
    const entries = await this.prisma.landedCostEntry.findMany({
      where: {
        tenantId,
        linkedEntityType: entityType,
        linkedEntityId: entityId,
        status: 'active',
      },
      include: { allocations: { orderBy: { lineNo: 'asc' } } },
      orderBy: { createdAt: 'asc' },
    });
    if (entries.length === 0) {
      await this.loadNormalizedLines(this.prisma as unknown as Tx, entityType, entityId);
    }
    const unavailableEntryCount = entries.filter(
      (entry) => entry.baseAmount === null,
    ).length;
    const totalBase = entries.reduce(
      (sum, entry) =>
        entry.baseAmount === null ? sum : sum.add(entry.baseAmount),
      new Prisma.Decimal(0),
    );
    const lineMap = new Map<
      string,
      {
        lineNo: number;
        productName: string;
        quantity: Prisma.Decimal;
        added: Prisma.Decimal;
      }
    >();
    for (const entry of entries) {
      for (const allocation of entry.allocations) {
        const current = lineMap.get(allocation.lineKey) ?? {
          lineNo: allocation.lineNo,
          productName: allocation.productName,
          quantity: allocation.quantity,
          added: new Prisma.Decimal(0),
        };
        if (allocation.baseAmount !== null) {
          current.added = current.added.add(allocation.baseAmount);
        }
        lineMap.set(allocation.lineKey, current);
      }
    }
    const salesOrderId = entries
      .flatMap((entry) => entry.allocations)
      .map((allocation) => allocation.salesOrderId)
      .find((value): value is string => Boolean(value));
    const marginSnapshot = salesOrderId
      ? await this.prisma.finMarginSnapshot.findFirst({
          where: { tenantId, salesOrderId },
        })
      : null;
    const warnings = entries
      .flatMap((entry) => [
        entry.distributionWarning,
        entry.baseAmount === null
          ? `FX unavailable for ${entry.currencyCode}/${entry.baseCurrencyCode}; ${entry.description} is excluded from the base-currency total.`
          : null,
      ])
      .filter((value): value is string => Boolean(value));
    return {
      linkedEntityType: entityType,
      linkedEntityId: entityId,
      linkedEntityNo: entries[0]?.linkedEntityNo ?? entityId,
      entries: entries.map((entry) => this.toRecord(entry)),
      totalLandedCost:
        unavailableEntryCount === 0 ? totalBase.toFixed(2) : 'unavailable',
      baseCurrencyCode: 'ILS',
      totalBaseLandedCost:
        unavailableEntryCount === 0 ? totalBase.toFixed(2) : null,
      unavailableEntryCount,
      perLineSummary: Array.from(lineMap.values()).map((line) => ({
        lineNo: line.lineNo,
        productName: line.productName,
        poUnitPrice: 'not-comparable',
        totalLandedCostPerUnit: line.quantity.isZero()
          ? '0.0000'
          : line.added.div(line.quantity).toFixed(4),
        landedCostAdded: line.quantity.isZero()
          ? '0.0000'
          : line.added.div(line.quantity).toFixed(4),
      })),
      distributionWarnings: warnings,
      marginSnapshot: marginSnapshot
        ? this.toMarginSnapshot(marginSnapshot)
        : null,
    };
  }

  private async addEntryDurably(
    input: CreateLandedCostEntryRequest,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<LandedCostEntryRecord> {
    const tenantId = this.assertActor(actor);
    if (!['purchase_order', 'shipment'].includes(input.linkedEntityType)) {
      throw new BadRequestException('Invalid landed-cost entity type');
    }
    if (!['freight', 'customs', 'insurance', 'handling', 'other'].includes(input.costType)) {
      throw new BadRequestException('Invalid landed-cost type');
    }
    if (!['by_value', 'by_weight', 'equal'].includes(input.distributionMethod)) {
      throw new BadRequestException('Invalid landed-cost distribution method');
    }
    const amount = this.requiredMoney(input.amount, 'amount');
    if (amount.lte(0)) {
      throw new BadRequestException('Landed-cost amount must be greater than zero');
    }
    const currencyCode = input.currencyCode.trim().toUpperCase();
    if (!/^[A-Z]{3}$/.test(currencyCode)) {
      throw new BadRequestException('currencyCode must be a 3-letter code');
    }
    const description = this.requiredText(input.description, 'description');
    const key = this.requiredOperationKey(operationKey);
    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(stableStringify(input));
    // Validate the real parent before FX provider work and before replay.
    await this.loadNormalizedLines(this.prisma as unknown as Tx, input.linkedEntityType, input.linkedEntityId);
    const fx = await this.resolveFx(currencyCode, 'ILS', this.today());
    const outcome = await this.serializable(async (tx) => {
      await this.lock(
        tx,
        `landed-cost-operation:${tenantId}:${actor.id}:${operationKeyHash}`,
      );
      const existing = await tx.landedCostEntry.findFirst({
        where: { tenantId, createdByUserId: actor.id, operationKeyHash },
        include: { allocations: { orderBy: { lineNo: 'asc' } } },
      });
      if (existing) {
        if (existing.requestHash !== requestHash) {
          throw new ConflictException(
            'Idempotency key was already used with a different landed-cost request',
          );
        }
        return {
          entryId: existing.id,
          salesOrderIds: Array.from(
            new Set(
              existing.allocations
                .map((allocation) => allocation.salesOrderId)
                .filter((value): value is string => Boolean(value)),
            ),
          ),
          audit: null,
        };
      }
      await this.lock(
        tx,
        `landed-cost-entity:${tenantId}:${input.linkedEntityType}:${input.linkedEntityId}`,
      );
      const source = await this.loadNormalizedLines(
        tx,
        input.linkedEntityType,
        input.linkedEntityId,
      );
      if (source.lines.length === 0) {
        throw new ConflictException(
          'Landed cost requires normalized source lines',
        );
      }
      for (const salesOrderId of new Set(source.lines.flatMap(line => line.salesOrderId ? [line.salesOrderId] : []))) {
        const order = await tx.salesOrder.findFirst({ where: { id: salesOrderId, tenantId } });
        if (!order) throw new NotFoundException('Source sales order not found');
        assertOperationalSalesOrder(order);
      }
      const distribution = this.distributeNormalized(
        amount,
        input.distributionMethod,
        source.lines,
      );
      const entryId = randomUUID();
      const baseAmount = fx ? amount.mul(fx.rate).toDecimalPlaces(2) : null;
      const baseAllocations = baseAmount
        ? this.distributeMoney(
            baseAmount,
            distribution.allocations.map((allocation) => allocation.ratio),
          )
        : [];
      await tx.landedCostEntry.create({
        data: {
          id: entryId,
          tenantId,
          linkedEntityType: input.linkedEntityType,
          linkedEntityId: input.linkedEntityId,
          linkedEntityNo: source.entityNo,
          costType: input.costType,
          description,
          amount,
          currencyCode,
          distributionMethod: input.distributionMethod,
          distributionMethodActual: distribution.method,
          distributionWarning: distribution.warning,
          distributedJson: distribution.allocations.map((allocation) => ({
            lineNo: allocation.line.lineNo,
            productName: allocation.line.productName,
            quantity: allocation.line.quantity.toString(),
            costShare: allocation.amount.toFixed(2),
            costPerUnit: allocation.line.quantity.isZero()
              ? '0.0000'
              : allocation.amount.div(allocation.line.quantity).toFixed(4),
          })),
          notes: input.notes?.trim() || null,
          createdBy: actor.login,
          createdByUserId: actor.id,
          operationKeyHash,
          requestHash,
          baseCurrencyCode: 'ILS',
          baseAmount,
          fxRate: fx?.rate ?? null,
          fxRateDate: fx ? new Date(`${fx.rateDate}T00:00:00.000Z`) : null,
          fxRateSource: fx?.source ?? null,
          sourceEvidenceJson: {
            sourceEntityType: input.linkedEntityType,
            sourceEntityId: input.linkedEntityId,
            sourceLineKeys: source.lines.map((line) => line.lineKey),
            fxState: fx ? 'available' : 'unavailable',
          },
          status: 'active',
          revision: 1,
        },
      });
      await tx.landedCostAllocation.createMany({
        data: distribution.allocations.map((allocation, index) => ({
          id: randomUUID(),
          tenantId,
          landedCostEntryId: entryId,
          salesOrderId: allocation.line.salesOrderId,
          purchaseOrderId: allocation.line.purchaseOrderId,
          purchaseOrderLineId: allocation.line.purchaseOrderLineId,
          sourceSalesOrderLineId: allocation.line.sourceSalesOrderLineId,
          productId: allocation.line.productId,
          lineKey: allocation.line.lineKey,
          lineNo: allocation.line.lineNo,
          productName: allocation.line.productName,
          quantity: allocation.line.quantity,
          allocationBasis: distribution.method,
          allocationRatio: allocation.ratio,
          amount: allocation.amount,
          currencyCode,
          baseAmount: baseAmount ? baseAllocations[index]! : null,
          baseCurrencyCode: 'ILS',
        })),
      });
      const salesOrderIds = Array.from(
        new Set(
          source.lines
            .map((line) => line.salesOrderId)
            .filter((value): value is string => Boolean(value)),
        ),
      );
      const audit = this.auditService
        ? await this.auditService.recordEventDurably(
            {
              actorUserId: actor.id,
              actorLogin: actor.login,
              action: 'landed_cost.created',
              entityType: 'landed_cost_entry',
              entityId: entryId,
              entityLabel: description,
              detail: {
                linkedEntityType: input.linkedEntityType,
                linkedEntityId: input.linkedEntityId,
                amount: amount.toFixed(2),
                currencyCode,
                baseAmount: baseAmount?.toFixed(2) ?? null,
                baseCurrencyCode: 'ILS',
                fxState: fx ? 'available' : 'unavailable',
              },
            },
            randomUUID(),
            tx,
          )
        : null;
      return { entryId, salesOrderIds, audit };
    });
    if (outcome.audit && this.auditService) {
      this.auditService.rememberEvent(outcome.audit);
    }
    for (const salesOrderId of outcome.salesOrderIds) {
      await this.refreshMarginSnapshot(salesOrderId);
    }
    const entry = await this.prisma.landedCostEntry.findFirst({
      where: { id: outcome.entryId, tenantId },
      include: { allocations: { orderBy: { lineNo: 'asc' } } },
    });
    if (!entry) throw new NotFoundException('Landed-cost entry not found');
    return this.toRecord(entry);
  }

  private async voidEntryDurably(
    entryId: string,
    actor: AuthUser,
    operationKey?: string,
  ): Promise<void> {
    const tenantId = this.assertActor(actor);
    this.requiredOperationKey(operationKey);
    const outcome = await this.serializable(async (tx) => {
      await this.lock(tx, `landed-cost-entry:${tenantId}:${entryId}`);
      const entry = await tx.landedCostEntry.findFirst({
        where: { id: entryId, tenantId },
        include: { allocations: true },
      });
      if (!entry) throw new NotFoundException('Landed-cost entry not found');
      if (entry.linkedEntityType === 'purchase_order' || entry.linkedEntityType === 'shipment') {
        await this.loadNormalizedLines(tx, entry.linkedEntityType, entry.linkedEntityId);
      }
      if (entry.status === 'voided') return { audit: null };
      await tx.landedCostEntry.update({
        where: { id: entry.id },
        data: {
          status: 'voided',
          voidedAt: new Date(),
          voidedByUserId: actor.id,
          revision: { increment: 1 },
        },
      });
      const audit = this.auditService
        ? await this.auditService.recordEventDurably(
          {
            actorUserId: actor.id,
            actorLogin: actor.login,
            action: 'landed_cost.voided',
            entityType: 'landed_cost_entry',
            entityId: entry.id,
            entityLabel: entry.description,
            detail: {
              linkedEntityType: entry.linkedEntityType,
              linkedEntityId: entry.linkedEntityId,
              previousRevision: entry.revision,
            },
          },
          randomUUID(),
          tx,
          )
        : null;
      return { audit };
    });
    if (outcome.audit && this.auditService) {
      this.auditService.rememberEvent(outcome.audit);
    }
    const affectedSalesOrders = await this.prisma.landedCostAllocation.findMany({
      where: { tenantId, landedCostEntryId: entryId, salesOrderId: { not: null } },
      select: { salesOrderId: true },
      distinct: ['salesOrderId'],
    });
    for (const { salesOrderId } of affectedSalesOrders) {
      if (salesOrderId) await this.refreshMarginSnapshot(salesOrderId);
    }
  }

  private async loadNormalizedLines(
    tx: Tx,
    entityType: LinkedEntityType,
    entityId: string,
  ): Promise<{ entityNo: string; lines: NormalizedCostLine[] }> {
    const tenantId = this.tenantContext.getTenantId();
    if (entityType === 'purchase_order') {
      const purchaseOrder = await tx.procPurchaseOrder.findFirst({
        where: { id: entityId, tenantId },
        include: {
          lines: { orderBy: { createdAt: 'asc' } },
          sourceDemandGroup: { select: { sourceSalesOrderId: true } },
        },
      });
      if (!purchaseOrder) throw new NotFoundException('Purchase order not found');
      assertOperationalPurchaseOrder(purchaseOrder);
      return {
        entityNo: purchaseOrder.poNo,
        lines: purchaseOrder.lines.map((line, index) => ({
          lineKey: `purchase_order_line:${line.id}`,
          lineNo: index + 1,
          productName: line.description,
          quantity: line.quantity,
          value: line.lineTotal,
          weight: this.weightFromEvidence(line.sourceEvidenceJson),
          salesOrderId: (purchaseOrder.origin ?? 'sourced') === 'sourced' ? purchaseOrder.sourceDemandGroup?.sourceSalesOrderId ?? null : null,
          purchaseOrderId: purchaseOrder.id,
          purchaseOrderLineId: line.id,
          sourceSalesOrderLineId: line.sourceSalesOrderLineId,
          productId: line.productId,
        })),
      };
    }
    const shipment = await tx.logShipment.findFirst({
      where: { id: entityId, tenantId },
      include: {
        lines: {
          orderBy: { createdAt: 'asc' },
          include: { purchaseOrderLine: true },
        },
      },
    });
    if (!shipment) throw new NotFoundException('Shipment not found');
    assertOperationalShipment(shipment);
    const legacyParent = shipment.linkedPurchaseOrderJson as { id?: string } | null;
    const purchaseOrderId = shipment.sourcePurchaseOrderId ?? legacyParent?.id;
    if (!purchaseOrderId && (shipment.origin ?? 'sourced') !== 'sourced') {
      throw new NotFoundException('Source purchase order not found');
    }
    if (purchaseOrderId) {
      const parent = await tx.procPurchaseOrder.findFirst({ where: { id: purchaseOrderId, tenantId } });
      if (!parent) throw new NotFoundException('Source purchase order not found');
      assertOperationalPurchaseOrder(parent);
    }
    return {
      entityNo: shipment.shipmentNo,
      lines: shipment.lines.map((line, index) => ({
        lineKey: `shipment_line:${line.id}`,
        lineNo: index + 1,
        productName: line.description,
        quantity: line.quantity,
        value: line.purchaseOrderLine
          ? line.quantity.mul(line.purchaseOrderLine.unitCost)
          : new Prisma.Decimal(0),
        weight: this.weightFromEvidence(line.sourceEvidenceJson),
        salesOrderId: shipment.sourceSalesOrderId,
        purchaseOrderId: shipment.sourcePurchaseOrderId,
        purchaseOrderLineId: line.purchaseOrderLineId,
        sourceSalesOrderLineId: line.sourceSalesOrderLineId,
        productId: line.productId,
      })),
    };
  }

  private distributeNormalized(
    amount: Prisma.Decimal,
    requestedMethod: CreateLandedCostEntryRequest['distributionMethod'],
    lines: NormalizedCostLine[],
  ) {
    let method = requestedMethod;
    let warning: string | null = null;
    let bases = lines.map(() => new Prisma.Decimal(1));
    if (method === 'by_value') {
      bases = lines.map((line) => line.value);
      if (bases.every((value) => value.isZero())) {
        method = 'equal';
        warning = 'by_value unavailable on normalized source lines; used equal';
        bases = lines.map(() => new Prisma.Decimal(1));
      }
    } else if (method === 'by_weight') {
      bases = lines.map((line) =>
        line.weight ? line.weight.mul(line.quantity) : new Prisma.Decimal(0),
      );
      if (bases.every((value) => value.isZero())) {
        method = 'equal';
        warning = 'by_weight unavailable on normalized source lines; used equal';
        bases = lines.map(() => new Prisma.Decimal(1));
      }
    }
    const totalBasis = bases.reduce(
      (sum, value) => sum.add(value),
      new Prisma.Decimal(0),
    );
    const ratios = bases.map((basis) => basis.div(totalBasis));
    const shares = this.distributeMoney(amount, ratios);
    const allocations = lines.map((line, index) => ({
      line,
      ratio: ratios[index]!,
      amount: shares[index]!,
    }));
    return { method, warning, allocations };
  }

  private distributeMoney(
    amount: Prisma.Decimal,
    ratios: Prisma.Decimal[],
  ): Prisma.Decimal[] {
    const totalCents = amount.mul(100).toDecimalPlaces(0);
    const parts = ratios.map((ratio, index) => {
      const rawCents = totalCents.mul(ratio);
      const cents = rawCents.floor();
      return { index, cents, remainder: rawCents.sub(cents) };
    });
    let remaining = totalCents.sub(
      parts.reduce(
        (sum, part) => sum.add(part.cents),
        new Prisma.Decimal(0),
      ),
    );
    const byRemainder = [...parts].sort(
      (left, right) =>
        right.remainder.comparedTo(left.remainder) || left.index - right.index,
    );
    for (let index = 0; remaining.greaterThan(0); index += 1) {
      const part = byRemainder[index % byRemainder.length]!;
      part.cents = part.cents.add(1);
      remaining = remaining.sub(1);
    }
    return parts.map((part) => part.cents.div(100));
  }

  private async refreshMarginSnapshot(salesOrderId: string): Promise<void> {
    const tenantId = this.tenantContext.getTenantId();
    const order = await this.prisma.salesOrder.findFirst({
      where: { id: salesOrderId, tenantId },
    });
    if (!order || isHistoricalSalesOrder(order)) return;
    const reasons: string[] = [];
    const evidence: Record<string, unknown> = {
      salesOrderId,
      salesOrderNo: order.orderNo,
      baseCurrencyCode: 'ILS',
      rates: [],
    };
    const revenueNative = new Prisma.Decimal(parseMoney(order.totalAmount));
    const revenueFx = await this.resolveFx(
      order.currencyCode,
      'ILS',
      (order.confirmedAt ?? order.createdAt).toISOString().slice(0, 10),
    );
    const revenue = revenueFx
      ? revenueNative.mul(revenueFx.rate).toDecimalPlaces(2)
      : null;
    if (!revenue) reasons.push(`revenue_fx_missing:${order.currencyCode}/ILS`);

    const orderLines = Array.isArray(order.linesJson)
      ? (order.linesJson as Array<Record<string, unknown>>)
      : [];
    let plannedNative = new Prisma.Decimal(0);
    let plannedObserved = false;
    for (const line of orderLines) {
      const quantity = new Prisma.Decimal(
        parseMoney(String(line['quantity'] ?? line['qty'] ?? 0)),
      );
      const unitCost = new Prisma.Decimal(
        parseMoney(
          String(
            line['unitCostPrice'] ??
              line['costPrice'] ??
              line['costBaseline'] ??
              0,
          ),
        ),
      );
      if (unitCost.gt(0) && quantity.gt(0)) {
        plannedObserved = true;
        plannedNative = plannedNative.add(unitCost.mul(quantity));
      }
    }
    const linkedQuotation =
      order.linkedQuotationJson && typeof order.linkedQuotationJson === 'object'
        ? (order.linkedQuotationJson as Record<string, unknown>)
        : null;
    const marginPct = Number(linkedQuotation?.['marginPct']);
    if (!plannedObserved && revenueNative.gt(0) && Number.isFinite(marginPct)) {
      plannedNative = revenueNative.mul(
        new Prisma.Decimal(1).sub(new Prisma.Decimal(marginPct).div(100)),
      );
      plannedObserved = true;
    }
    const plannedCost =
      plannedObserved && revenueFx
        ? plannedNative.mul(revenueFx.rate).toDecimalPlaces(2)
        : null;
    if (!plannedCost) reasons.push('planned_cost_unavailable');

    const purchaseLines = await this.prisma.procPurchaseOrderLine.findMany({
      where: {
        tenantId,
        purchaseOrder: {
          origin: 'sourced',
          sourceDemandGroup: { sourceSalesOrderId: salesOrderId },
        },
      },
      include: { purchaseOrder: true },
    });
    let expectedCost = new Prisma.Decimal(0);
    let actualCost = new Prisma.Decimal(0);
    let currencyEffect = new Prisma.Decimal(0);
    let expectedAvailable = purchaseLines.length > 0;
    for (const line of purchaseLines) {
      const commitmentDate = (
        line.purchaseOrder.supplierConfirmedAt ?? line.purchaseOrder.createdAt
      )
        .toISOString()
        .slice(0, 10);
      const commitmentFx = await this.resolveFx(
        line.currencyCode,
        'ILS',
        commitmentDate,
      );
      const currentFx = await this.resolveFx(
        line.currencyCode,
        'ILS',
        this.today(),
      );
      if (!commitmentFx || !currentFx) {
        expectedAvailable = false;
        reasons.push(`supplier_fx_missing:${line.currencyCode}/ILS`);
        continue;
      }
      const expectedQty = line.confirmedQty.gt(0)
        ? line.confirmedQty
        : line.quantity;
      const nativeExpected = expectedQty.mul(line.unitCost);
      const nativeActual = line.receivedQty.mul(line.unitCost);
      expectedCost = expectedCost.add(nativeExpected.mul(currentFx.rate));
      actualCost = actualCost.add(nativeActual.mul(currentFx.rate));
      currencyEffect = currencyEffect.add(
        nativeExpected.mul(currentFx.rate.sub(commitmentFx.rate)),
      );
      (evidence.rates as unknown[]).push({
        currencyCode: line.currencyCode,
        commitment: commitmentFx,
        current: currentFx,
        purchaseOrderId: line.purchaseOrderId,
      });
    }
    expectedCost = expectedCost.toDecimalPlaces(2);
    actualCost = actualCost.toDecimalPlaces(2);
    currencyEffect = currencyEffect.toDecimalPlaces(2);

    const landedRows = await this.prisma.landedCostAllocation.findMany({
      where: {
        tenantId,
        salesOrderId,
        landedCostEntry: { status: 'active' },
      },
      select: { baseAmount: true, landedCostEntryId: true },
    });
    const landedAvailable = landedRows.every((row) => row.baseAmount !== null);
    const landedCost = landedRows.reduce(
      (sum, row) =>
        row.baseAmount === null ? sum : sum.add(row.baseAmount),
      new Prisma.Decimal(0),
    );
    if (!landedAvailable) reasons.push('landed_cost_fx_unavailable');

    const returnEvents = await this.prisma.finBalanceEvent.findMany({
      where: {
        tenantId,
        eventType: 'return_credit',
        balanceEntry: { sourceSalesOrderId: salesOrderId },
      },
      select: { signedAmount: true, currencyCode: true },
    });
    let returnCredit = new Prisma.Decimal(0);
    for (const event of returnEvents) {
      const fx = await this.resolveFx(event.currencyCode, 'ILS', this.today());
      if (!fx) {
        reasons.push(`return_credit_fx_missing:${event.currencyCode}/ILS`);
        continue;
      }
      returnCredit = returnCredit.add(event.signedAmount.abs().mul(fx.rate));
    }
    returnCredit = returnCredit.toDecimalPlaces(2);

    const plannedMargin = revenue && plannedCost ? revenue.sub(plannedCost) : null;
    const expectedMargin =
      revenue && expectedAvailable && landedAvailable
        ? revenue.sub(expectedCost).sub(landedCost)
        : null;
    const actualRevenue = revenue ? revenue.sub(returnCredit) : null;
    const actualMargin =
      actualRevenue && expectedAvailable && landedAvailable
        ? actualRevenue.sub(actualCost).sub(landedCost)
        : null;
    const pct = (value: Prisma.Decimal | null, base: Prisma.Decimal | null) =>
      value && base && !base.isZero()
        ? value.div(base).mul(100).toDecimalPlaces(4)
        : null;
    const calculationState = !revenue
      ? 'unavailable'
      : reasons.length > 0 || !actualMargin
        ? 'partial'
        : 'available';
    const now = new Date();
    await this.prisma.finMarginSnapshot.upsert({
      where: { salesOrderId },
      create: {
        tenantId,
        salesOrderId,
        currencyCode: 'ILS',
        revenueAmount: revenue,
        plannedCostAmount: plannedCost,
        expectedCostAmount: expectedAvailable ? expectedCost : null,
        actualCostAmount: expectedAvailable ? actualCost : null,
        landedCostAmount: landedAvailable ? landedCost : null,
        currencyEffectAmount: expectedAvailable ? currencyEffect : null,
        returnCreditAmount: returnCredit,
        plannedMarginAmount: plannedMargin,
        expectedMarginAmount: expectedMargin,
        actualMarginAmount: actualMargin,
        plannedMarginPct: pct(plannedMargin, revenue),
        expectedMarginPct: pct(expectedMargin, revenue),
        actualMarginPct: pct(actualMargin, actualRevenue),
        calculationState,
        unavailableReasonsJson: reasons,
        evidenceJson: this.json(evidence),
        calculatedAt: now,
      },
      update: {
        currencyCode: 'ILS',
        revenueAmount: revenue,
        plannedCostAmount: plannedCost,
        expectedCostAmount: expectedAvailable ? expectedCost : null,
        actualCostAmount: expectedAvailable ? actualCost : null,
        landedCostAmount: landedAvailable ? landedCost : null,
        currencyEffectAmount: expectedAvailable ? currencyEffect : null,
        returnCreditAmount: returnCredit,
        plannedMarginAmount: plannedMargin,
        expectedMarginAmount: expectedMargin,
        actualMarginAmount: actualMargin,
        plannedMarginPct: pct(plannedMargin, revenue),
        expectedMarginPct: pct(expectedMargin, revenue),
        actualMarginPct: pct(actualMargin, actualRevenue),
        calculationState,
        unavailableReasonsJson: reasons,
        evidenceJson: this.json(evidence),
        calculatedAt: now,
      },
    });
    await this.prisma.salesOrder.updateMany({
      where: { id: salesOrderId, tenantId },
      data: {
        plannedMarginPct: pct(plannedMargin, revenue)?.toNumber() ?? null,
        actualMarginPct: pct(actualMargin, actualRevenue)?.toNumber() ?? null,
      },
    });
  }

  private toMarginSnapshot(snapshot: any) {
    const value = (amount: Prisma.Decimal | null | undefined) =>
      amount?.toFixed(2) ?? null;
    return {
      salesOrderId: snapshot.salesOrderId,
      currencyCode: snapshot.currencyCode,
      revenueAmount: snapshot.revenueAmount?.toFixed(2) ?? null,
      plannedCostAmount: value(snapshot.plannedCostAmount),
      expectedCostAmount: value(snapshot.expectedCostAmount),
      actualCostAmount: value(snapshot.actualCostAmount),
      landedCostAmount: value(snapshot.landedCostAmount),
      currencyEffectAmount: value(snapshot.currencyEffectAmount),
      returnCreditAmount: snapshot.returnCreditAmount.toFixed(2),
      plannedMarginAmount: value(snapshot.plannedMarginAmount),
      expectedMarginAmount: value(snapshot.expectedMarginAmount),
      actualMarginAmount: value(snapshot.actualMarginAmount),
      plannedMarginPct: snapshot.plannedMarginPct?.toFixed(4) ?? null,
      expectedMarginPct: snapshot.expectedMarginPct?.toFixed(4) ?? null,
      actualMarginPct: snapshot.actualMarginPct?.toFixed(4) ?? null,
      calculationState: snapshot.calculationState,
      unavailableReasons: Array.isArray(snapshot.unavailableReasonsJson)
        ? snapshot.unavailableReasonsJson.map(String)
        : [],
      calculatedAt: snapshot.calculatedAt.toISOString(),
    };
  }

  private weightFromEvidence(value: unknown): Prisma.Decimal | null {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const raw = (value as Record<string, unknown>)['weightKg'];
    if (typeof raw !== 'number' && typeof raw !== 'string') return null;
    try {
      const weight = new Prisma.Decimal(raw);
      return weight.gt(0) ? weight : null;
    } catch {
      return null;
    }
  }

  private async resolveFx(from: string, to: string, date: string) {
    if (from === to) {
      return {
        rate: new Prisma.Decimal(1),
        rateDate: date,
        source: 'identity',
      };
    }
    if (!this.currencies) return null;
    const evidence = await this.currencies.getRateEvidenceForDate(from, to, date);
    return evidence
      ? { ...evidence, rate: new Prisma.Decimal(evidence.rate) }
      : null;
  }

  private assertActor(actor: AuthUser): string {
    const tenantId = this.tenantContext.getTenantId();
    if (actor.tenantId !== tenantId) {
      throw new ForbiddenException('Actor tenant does not match active tenant');
    }
    if (!this.isUuid(actor.id)) {
      throw new BadRequestException('actor.id must be a UUID');
    }
    return tenantId;
  }

  private requiredMoney(value: unknown, field: string): Prisma.Decimal {
    const normalized = String(value ?? '').trim().replace(/,/g, '');
    if (!/^\d+(\.\d{1,2})?$/.test(normalized)) {
      throw new BadRequestException(
        `${field} must be a non-negative amount with at most 2 decimal places`,
      );
    }
    return new Prisma.Decimal(normalized);
  }

  private requiredText(value: unknown, field: string): string {
    if (typeof value !== 'string' || !value.trim()) {
      throw new BadRequestException(`${field} is required`);
    }
    return value.trim();
  }

  private requiredOperationKey(value?: string): string {
    const key = value?.trim();
    if (!key || key.length < 8 || key.length > 200) {
      throw new BadRequestException(
        'Idempotency-Key header must contain 8-200 characters',
      );
    }
    return key;
  }

  private async serializable<T>(handler: (tx: Tx) => Promise<T>): Promise<T> {
    let lastError: unknown;
    for (let attempt = 0; attempt < 4; attempt += 1) {
      try {
        return await this.prisma.$transaction(handler, {
          isolationLevel: Prisma.TransactionIsolationLevel.Serializable,
        });
      } catch (error) {
        lastError = error;
        const retryable =
          error instanceof Prisma.PrismaClientKnownRequestError &&
          (error.code === 'P2034' || error.code === 'P2002');
        if (!retryable || attempt === 3) throw error;
      }
    }
    throw lastError;
  }

  private async lock(tx: Tx, key: string): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtextextended(${key}, 0))`,
    );
  }

  private hash(value: string): string {
    return createHash('sha256').update(value, 'utf8').digest('hex');
  }

  private json(value: unknown): Prisma.InputJsonValue {
    return JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
  }

  private today(): string {
    return new Date().toISOString().slice(0, 10);
  }

  private isUuid(value: unknown): value is string {
    return (
      typeof value === 'string' &&
      /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(
        value,
      )
    );
  }

  private async persistEntry(entry: LandedCostEntryRecord): Promise<void> {
    // Fix 3: do not swallow errors — let them propagate so callers know persistence failed
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    await (this.prisma as any).landedCostEntry.upsert({
      where: { id: entry.id },
      create: {
        id: entry.id,
        tenantId: entry.tenantId,
        linkedEntityType: entry.linkedEntityType,
        linkedEntityId: entry.linkedEntityId,
        linkedEntityNo: entry.linkedEntityNo,
        costType: entry.costType,
        description: entry.description,
        amount: entry.amount,
        currencyCode: entry.currencyCode,
        distributionMethod: entry.distributionMethod,
        distributionMethodActual: entry.distributionMethodActual ?? undefined,
        distributionWarning: entry.distributionWarning ?? undefined,
        distributedJson: entry.distributedJson ?? undefined,
        notes: entry.notes ?? undefined,
        createdBy: entry.createdBy,
      },
      update: {
        distributionMethodActual: entry.distributionMethodActual ?? undefined,
        distributionWarning: entry.distributionWarning ?? undefined,
        distributedJson: entry.distributedJson ?? undefined,
        notes: entry.notes ?? undefined,
      },
    });
  }
}
