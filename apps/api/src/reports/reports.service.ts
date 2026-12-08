import { isHistoricalSalesOrder } from '../sales-orders/sales-order-history';
import { effectivePromisedDate } from '../sales-orders/sales-order-promise';
import { isOpenConfirmedOrder } from '../sales-orders/sales-order-working-state';
import { Injectable } from '@nestjs/common';
import { AlertsService } from '../alerts/alerts.service';
import { BalancesService } from '../balances/balances.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { LogisticsService } from '../logistics/logistics.service';
import { QuotationsService } from '../quotations/quotations.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import type {
  ApReport,
  ApReportLine,
  ArReport,
  ArReportLine,
  DashboardWidgets,
  MarginReport,
  OpenObligationsReport,
  ReportFilter,
  ReportsWorkspace,
  RfqConversionReport,
  SalesReport,
  ShipmentDelayReport,
} from './reports.types';

@Injectable()
export class ReportsService {
  constructor(
    private readonly balancesService: BalancesService,
    private readonly currenciesService: CurrenciesService,
    private readonly logisticsService: LogisticsService,
    private readonly alertsService: AlertsService,
    private readonly rfqsService: RfqsService,
    private readonly quotationsService: QuotationsService,
    private readonly salesOrdersService: SalesOrdersService,
    private readonly prismaService: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async getReportsWorkspace(): Promise<ReportsWorkspace> {
    const balances = await this.balancesService.getBalancesWorkspace();
    const shipments = (await this.logisticsService.listShipments()).filter(
      shipment => shipment.origin !== 'external_history' && shipment.status !== 'historical_executed',
    );
    const alerts = await this.alertsService.getAlertsWorkspace();
    const rfqs = await this.rfqsService.listRfqs();
    const quotations = await this.quotationsService.listQuotations();
    const salesOrders = (await this.salesOrdersService.listSalesOrders()).filter(order => !isHistoricalSalesOrder(order));

    return {
      financialControl: {
        overdueReceivablesCount: balances.receivables.filter(
          (entry) => entry.status === 'overdue',
        ).length,
        overduePayablesCount: balances.payables.filter(
          (entry) => entry.status === 'overdue',
        ).length,
        scheduledAdvancesCount: balances.advances.filter(
          (entry) => entry.status === 'scheduled',
        ).length,
        goodsObligationsCount: balances.goodsObligations.length,
        criticalFollowUpsCount: balances.followUpQueue.filter(
          (entry) => entry.followUpPriority === 'critical',
        ).length,
        itemsWithoutOwnerCount: balances.overdueItems.filter(
          (entry) => !entry.followUpOwner,
        ).length,
        evidencePendingCount: balances.followUpQueue.filter(
          (entry) => entry.reconciliationState === 'evidence_pending',
        ).length,
        readyForResolutionCount: balances.followUpQueue.filter(
          (entry) =>
            entry.amount === '0' && entry.resolutionDocuments.length > 0,
        ).length,
        candidateMatchCount: balances.followUpQueue.filter(
          (entry) => entry.matchingCandidates.length > 0,
        ).length,
      },
      operations: {
        activeShipmentsCount: shipments.length,
        shipmentsAwaitingReceiptCount: shipments.filter(
          (shipment) =>
            shipment.status === 'in_transit' ||
            shipment.status === 'in_customs',
        ).length,
        partialDeliveryCount: shipments.filter(
          (shipment) => shipment.status === 'partially_delivered_to_customer',
        ).length,
        openAlertsCount: alerts.summary.open,
      },
      sales: {
        openRfqsCount: rfqs.filter((rfq) => rfq.status !== 'closed').length,
        quotationsPendingApprovalCount: quotations.filter(
          (quotation) => quotation.status === 'pending_approval',
        ).length,
        openSalesOrdersCount: salesOrders.filter(
          isOpenConfirmedOrder,
        ).length,
      },
      headline: [
        {
          label: 'Overdue receivables',
          value: String(
            balances.receivables.filter((entry) => entry.status === 'overdue')
              .length,
          ),
          tone:
            balances.receivables.filter((entry) => entry.status === 'overdue')
              .length > 0
              ? 'critical'
              : 'neutral',
        },
        {
          label: 'Critical follow-ups',
          value: String(
            balances.followUpQueue.filter(
              (entry) => entry.followUpPriority === 'critical',
            ).length,
          ),
          tone:
            balances.followUpQueue.filter(
              (entry) => entry.followUpPriority === 'critical',
            ).length > 0
              ? 'critical'
              : 'neutral',
        },
        {
          label: 'Evidence pending',
          value: String(
            balances.followUpQueue.filter(
              (entry) => entry.reconciliationState === 'evidence_pending',
            ).length,
          ),
          tone:
            balances.followUpQueue.filter(
              (entry) => entry.reconciliationState === 'evidence_pending',
            ).length > 0
              ? 'attention'
              : 'neutral',
        },
        {
          label: 'Ready to resolve',
          value: String(
            balances.followUpQueue.filter(
              (entry) =>
                entry.amount === '0' && entry.resolutionDocuments.length > 0,
            ).length,
          ),
          tone:
            balances.followUpQueue.filter(
              (entry) =>
                entry.amount === '0' && entry.resolutionDocuments.length > 0,
            ).length > 0
              ? 'attention'
              : 'neutral',
        },
        {
          label: 'Match candidates',
          value: String(
            balances.followUpQueue.filter(
              (entry) => entry.matchingCandidates.length > 0,
            ).length,
          ),
          tone:
            balances.followUpQueue.filter(
              (entry) => entry.matchingCandidates.length > 0,
            ).length > 0
              ? 'attention'
              : 'neutral',
        },
        {
          label: 'Alerts still open',
          value: String(alerts.summary.open),
          tone: alerts.summary.open > 0 ? 'attention' : 'neutral',
        },
        {
          label: 'Shipments awaiting receipt',
          value: String(
            shipments.filter(
              (shipment) =>
                shipment.status === 'in_transit' ||
                shipment.status === 'in_customs',
            ).length,
          ),
          tone:
            shipments.filter(
              (shipment) =>
                shipment.status === 'in_transit' ||
                shipment.status === 'in_customs',
            ).length > 0
              ? 'attention'
              : 'neutral',
        },
      ],
      quickLinks: [
        {
          label: 'Open balances',
          href: '/app/balances',
          helper: 'Jump straight into overdue and settlement control.',
        },
        {
          label: 'Review alerts',
          href: '/app/alerts',
          helper: 'Work the open blocker queue after report review.',
        },
        {
          label: 'Track shipments',
          href: '/app/shipments',
          helper: 'Inspect logistics backlog behind operations pressure.',
        },
      ],
    };
  }

  async getSalesReport(filter: ReportFilter): Promise<SalesReport> {
    const generatedAt = new Date().toISOString();

    if (!this.prismaService.connectionEnabled) {
      return { filter, lines: [], totals: {}, generatedAt };
    }

    const where: Record<string, unknown> = {
      tenantId: this.tenantContext.getTenantId(),
      status: { in: ['confirmed', 'partially_fulfilled', 'fulfilled', 'closed'] },
    };

    if (filter.dateFrom || filter.dateTo) {
      const createdAt: Record<string, Date> = {};
      if (filter.dateFrom) createdAt.gte = new Date(filter.dateFrom);
      if (filter.dateTo) {
        const end = new Date(filter.dateTo);
        end.setHours(23, 59, 59, 999);
        createdAt.lte = end;
      }
      where.createdAt = createdAt;
    }

    if (filter.managerName) {
      where.responsibleUserName = filter.managerName;
    }

    if (filter.companyName) {
      where.customerCompanyName = { contains: filter.companyName, mode: 'insensitive' };
    }

    const orders = await this.prismaService.salesOrder.findMany({ where: { ...where, origin: { not: 'external_history' } } });

    const lines = orders.map((o) => ({
      orderNo: o.orderNo,
      customerName: o.customerCompanyName,
      managerName: o.responsibleUserName,
      confirmedAt: o.createdAt.toISOString().substring(0, 10),
      totalAmount: o.totalAmount,
      currencyCode: o.currencyCode,
      status: o.status,
    }));

    const totalsCents: Record<string, number> = {};
    for (const o of orders) {
      const amtCents = Math.round((parseFloat(o.totalAmount) || 0) * 100);
      totalsCents[o.currencyCode] = (totalsCents[o.currencyCode] ?? 0) + amtCents;
    }

    return {
      filter,
      lines,
      totals: Object.fromEntries(
        Object.entries(totalsCents).map(([k, v]) => [k, (v / 100).toFixed(2)]),
      ),
      generatedAt,
    };
  }

  async getArReport(filter: ReportFilter): Promise<ArReport> {
    const generatedAt = new Date().toISOString();

    if (!this.prismaService.connectionEnabled) {
      return { filter, lines: [], totalOwed: '0.00', totalOverdue: '0.00', generatedAt };
    }

    const where: Record<string, unknown> = {
      tenantId: this.tenantContext.getTenantId(),
      kind: 'receivable',
      status: { not: 'settled' },
    };

    if (filter.companyName) {
      where.companyName = { contains: filter.companyName, mode: 'insensitive' };
    }

    const entries = await this.prismaService.finBalanceEntry.findMany({ where });

    const today = new Date().toISOString().substring(0, 10);

    // Group by companyName + currencyCode
    const grouped = new Map<
      string,
      {
        companyName: string;
        currencyCode: string;
        followUpOwner: string | null;
        totalCents: number;
        overdueCents: number;
        oldestDueDate: string;
      }
    >();

    for (const e of entries) {
      const key = `${e.companyName}::${e.currencyCode}`;
      const amtCents = Math.round((parseFloat(e.amount) || 0) * 100);
      const isOverdue = e.dueDate < today;

      if (!grouped.has(key)) {
        grouped.set(key, {
          companyName: e.companyName,
          currencyCode: e.currencyCode,
          followUpOwner: e.followUpOwner ?? null,
          totalCents: 0,
          overdueCents: 0,
          oldestDueDate: e.dueDate,
        });
      }

      const g = grouped.get(key)!;
      g.totalCents += amtCents;
      if (isOverdue) g.overdueCents += amtCents;
      if (e.dueDate < g.oldestDueDate) g.oldestDueDate = e.dueDate;
      if (!g.followUpOwner && e.followUpOwner) g.followUpOwner = e.followUpOwner;
    }

    const lines: ArReportLine[] = Array.from(grouped.values()).map((g) => ({
      companyName: g.companyName,
      totalOwed: (g.totalCents / 100).toFixed(2),
      overdueAmount: (g.overdueCents / 100).toFixed(2),
      oldestDueDate: g.oldestDueDate,
      currencyCode: g.currencyCode,
      followUpOwner: g.followUpOwner,
    }));

    const totalOwedCents = lines.reduce((s, l) => s + Math.round(parseFloat(l.totalOwed) * 100), 0);
    const totalOverdueCents = lines.reduce((s, l) => s + Math.round(parseFloat(l.overdueAmount) * 100), 0);

    return {
      filter,
      lines,
      totalOwed: (totalOwedCents / 100).toFixed(2),
      totalOverdue: (totalOverdueCents / 100).toFixed(2),
      generatedAt,
    };
  }

  async getApReport(filter: ReportFilter): Promise<ApReport> {
    const generatedAt = new Date().toISOString();

    if (!this.prismaService.connectionEnabled) {
      return { filter, lines: [], generatedAt };
    }

    const where: Record<string, unknown> = {
      tenantId: this.tenantContext.getTenantId(),
      kind: 'payable',
      status: { notIn: ['settled', 'cancelled'] },
    };

    if (filter.companyName) {
      where.companyName = { contains: filter.companyName, mode: 'insensitive' };
    }

    const entries = await this.prismaService.finBalanceEntry.findMany({ where });

    const today = new Date().toISOString().substring(0, 10);

    const grouped = new Map<
      string,
      {
        companyName: string;
        currencyCode: string;
        totalCents: number;
        overdueCents: number;
        oldestDueDate: string;
      }
    >();

    for (const e of entries) {
      const key = `${e.companyName}::${e.currencyCode}`;
      const amtCents = Math.round((parseFloat(e.amount) || 0) * 100);
      const isOverdue = e.dueDate < today;

      if (!grouped.has(key)) {
        grouped.set(key, {
          companyName: e.companyName,
          currencyCode: e.currencyCode,
          totalCents: 0,
          overdueCents: 0,
          oldestDueDate: e.dueDate,
        });
      }

      const g = grouped.get(key)!;
      g.totalCents += amtCents;
      if (isOverdue) g.overdueCents += amtCents;
      if (e.dueDate < g.oldestDueDate) g.oldestDueDate = e.dueDate;
    }

    const lines: ApReportLine[] = Array.from(grouped.values()).map((g) => ({
      companyName: g.companyName,
      totalOwed: (g.totalCents / 100).toFixed(2),
      overdueAmount: (g.overdueCents / 100).toFixed(2),
      oldestDueDate: g.oldestDueDate,
      currencyCode: g.currencyCode,
    }));

    return { filter, lines, generatedAt };
  }

  async getShipmentDelayReport(): Promise<ShipmentDelayReport> {
    const generatedAt = new Date().toISOString();

    if (!this.prismaService.connectionEnabled) {
      return { lines: [], generatedAt };
    }

    const today = new Date().toISOString().substring(0, 10);

    const orders = await this.prismaService.salesOrder.findMany({
      where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }],
        tenantId: this.tenantContext.getTenantId(),
        status: { notIn: ['fulfilled', 'closed', 'cancelled'] },
      },
    });

    const todayMs = new Date(today).getTime();

    const lines = orders
      .map(order => ({ ...order, promisedDate: effectivePromisedDate(order) }))
      .filter(o => o.promisedDate && o.promisedDate < today)
      .map((o) => {
        const promisedMs = new Date(o.promisedDate).getTime();
        const daysOverdue = Math.floor((todayMs - promisedMs) / 86400000);
        return {
          orderNo: o.orderNo,
          customerName: o.customerCompanyName,
          managerName: o.responsibleUserName,
          promisedDate: o.promisedDate,
          daysOverdue,
          shipmentStatus: o.status,
        };
      })
      .sort((a, b) => b.daysOverdue - a.daysOverdue);

    return { lines, generatedAt };
  }

  async getOpenObligationsReport(): Promise<{ lines: unknown[]; generatedAt: string }> {
    const generatedAt = new Date().toISOString();

    if (!this.prismaService.connectionEnabled) {
      return { lines: [], generatedAt };
    }

    const orders = await this.prismaService.salesOrder.findMany({
      where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }],
        tenantId: this.tenantContext.getTenantId(),
        status: { in: ['confirmed', 'partially_fulfilled'] },
      },
    });

    const lines: {
      orderNo: string;
      customerName: string;
      productName: string;
      openQty: number;
      uom: string;
      promisedDate: string;
    }[] = [];

    for (const order of orders) {
      const rawLines = order.linesJson as Array<{
        productName?: string | null;
        requestedText?: string;
        openQty?: number;
        uom?: string;
      }>;

      if (!Array.isArray(rawLines)) continue;

      for (const line of rawLines) {
        const openQty = line.openQty ?? 0;
        if (openQty <= 0) continue;

        lines.push({
          orderNo: order.orderNo,
          customerName: order.customerCompanyName,
          productName: line.productName ?? line.requestedText ?? '—',
          openQty,
          uom: line.uom ?? '',
          promisedDate: effectivePromisedDate(order),
        });
      }
    }

    return { lines, generatedAt };
  }

  async getRfqConversionReport(
    filter: ReportFilter,
  ): Promise<RfqConversionReport> {
    const generatedAt = new Date().toISOString();

    if (!this.prismaService.connectionEnabled) {
      return {
        filter,
        total: 0,
        inProgress: 0,
        won: 0,
        lost: 0,
        conversionRate: '0.0%',
        averageResponseHours: '0',
        generatedAt,
      };
    }

    const where: Record<string, unknown> = { tenantId: this.tenantContext.getTenantId() };

    if (filter.dateFrom || filter.dateTo) {
      const receivedAt: Record<string, Date> = {};
      if (filter.dateFrom) receivedAt.gte = new Date(filter.dateFrom);
      if (filter.dateTo) {
        const end = new Date(filter.dateTo);
        end.setHours(23, 59, 59, 999);
        receivedAt.lte = end;
      }
      where.receivedAt = receivedAt;
    }

    if (filter.managerName) {
      where.responsibleUserName = filter.managerName;
    }

    const rfqs = await this.prismaService.salesRfq.findMany({ where });

    const won = rfqs.filter((r) => r.outcomeType === 'won').length;
    const lost = rfqs.filter((r) => r.outcomeType === 'lost').length;
    const inProgress = rfqs.length - won - lost;

    const conversionBase = won + lost;
    const conversionRate =
      conversionBase > 0
        ? `${((won / conversionBase) * 100).toFixed(1)}%`
        : '0.0%';

    const responseTimes = rfqs
      .filter((r) => r.targetResponseAt !== null)
      .map((r) => {
        const diffMs =
          r.targetResponseAt!.getTime() - r.receivedAt.getTime();
        return diffMs / (1000 * 3600);
      })
      .filter((h) => h > 0);

    const averageResponseHours =
      responseTimes.length > 0
        ? (
            responseTimes.reduce((s, h) => s + h, 0) / responseTimes.length
          ).toFixed(1)
        : '0';

    return {
      filter,
      total: rfqs.length,
      inProgress,
      won,
      lost,
      conversionRate,
      averageResponseHours,
      generatedAt,
    };
  }

  async getDashboardWidgets(): Promise<DashboardWidgets> {
    if (!this.prismaService.connectionEnabled) {
      return {
        openRfqsCount: 0,
        overdueRfqsCount: 0,
        openOrdersCount: 0,
        overduePaymentsInCount: 0,
        overduePaymentsOutCount: 0,
        activeAlertsCount: 0,
        shipmentsInTransitCount: 0,
        totalArIls: 0,
        totalApIls: 0,
      };
    }

    const now = new Date();
    const today = now.toISOString().split('T')[0];

    const [
      openRfqsCount,
      overdueRfqsCount,
      openOrdersCount,
      overduePaymentsInCount,
      overduePaymentsOutCount,
      activeAlertsCount,
      shipmentsInTransitCount,
      arEntries,
      apEntries,
    ] = await Promise.all([
      this.prismaService.salesRfq.count({
        where: { tenantId: this.tenantContext.getTenantId(), outcomeType: null },
      }),
      this.prismaService.salesRfq.count({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          outcomeType: null,
          targetResponseAt: { lt: now },
        },
      }),
      this.prismaService.salesOrder.count({
        where: { AND: [{ origin: { not: 'external_history' } }, { status: { not: 'historical_executed' } }],
          tenantId: this.tenantContext.getTenantId(),
          status: { notIn: ['draft', 'fulfilled', 'closed', 'cancelled'] },
        },
      }),
      this.prismaService.finBalanceEntry.count({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          kind: 'receivable',
          status: 'overdue',
          dueDate: { lt: today },
        },
      }),
      this.prismaService.finBalanceEntry.count({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          kind: 'payable',
          status: 'overdue',
          dueDate: { lt: today },
        },
      }),
      this.prismaService.sysAlert.count({
        where: { tenantId: this.tenantContext.getTenantId(), status: 'open' },
      }),
      this.prismaService.logShipment.count({
        where: {
          tenantId: this.tenantContext.getTenantId(),
          status: { in: ['in_transit', 'in_customs'] },
        },
      }),
      this.prismaService.finBalanceEntry.findMany({
        where: { tenantId: this.tenantContext.getTenantId(), kind: 'receivable', status: { not: 'settled' } },
        select: { amount: true, currencyCode: true },
      }),
      this.prismaService.finBalanceEntry.findMany({
        where: { tenantId: this.tenantContext.getTenantId(), kind: 'payable', status: { notIn: ['settled', 'cancelled'] } },
        select: { amount: true, currencyCode: true },
      }),
    ]);

    // BUG-154: exclude unconvertible (no-rate) entries from the ILS totals
    // instead of counting them at rate≈1.0.
    let totalArIls = 0;
    for (const e of arEntries) {
      const ils = await this.currenciesService.convertToIls(parseFloat(e.amount) || 0, e.currencyCode);
      if (ils !== null) totalArIls += ils;
    }
    let totalApIls = 0;
    for (const e of apEntries) {
      const ils = await this.currenciesService.convertToIls(parseFloat(e.amount) || 0, e.currencyCode);
      if (ils !== null) totalApIls += ils;
    }

    return {
      openRfqsCount,
      overdueRfqsCount,
      openOrdersCount,
      overduePaymentsInCount,
      overduePaymentsOutCount,
      activeAlertsCount,
      shipmentsInTransitCount,
      totalArIls: parseFloat(totalArIls.toFixed(2)),
      totalApIls: parseFloat(totalApIls.toFixed(2)),
    };
  }

  async getMarginReport(filter: ReportFilter): Promise<MarginReport> {
    const generatedAt = new Date().toISOString();

    if (!this.prismaService.connectionEnabled) {
      return {
        filter,
        lines: [],
        avgPlannedMarginPct: null,
        avgExpectedMarginPct: null,
        avgActualMarginPct: null,
        partialCount: 0,
        unavailableCount: 0,
        generatedAt,
      };
    }

    const where: Record<string, unknown> = {
      tenantId: this.tenantContext.getTenantId(),
      status: {
        in: [
          'confirmed',
          'partially_sourced',
          'fully_sourced',
          'partially_fulfilled',
          'fulfilled',
          'closed',
        ],
      },
    };

    if (filter.dateFrom || filter.dateTo) {
      const createdAt: Record<string, Date> = {};
      if (filter.dateFrom) createdAt.gte = new Date(filter.dateFrom);
      if (filter.dateTo) {
        const end = new Date(filter.dateTo);
        end.setHours(23, 59, 59, 999);
        createdAt.lte = end;
      }
      where.createdAt = createdAt;
    }

    if (filter.managerName) {
      where.responsibleUserName = filter.managerName;
    }

    const orders = await this.prismaService.salesOrder.findMany({
      where: { ...where, origin: { not: 'external_history' } },
      include: { marginSnapshot: true },
      orderBy: { createdAt: 'desc' },
    });

    const lines = orders.map((o) => {
      const snapshot = o.marginSnapshot;
      const plannedMarginPct = snapshot?.plannedMarginPct?.toNumber() ?? null;
      const expectedMarginPct = snapshot?.expectedMarginPct?.toNumber() ?? null;
      const actualMarginPct = snapshot?.actualMarginPct?.toNumber() ?? null;
      const deviation =
        actualMarginPct != null && plannedMarginPct != null
          ? parseFloat((actualMarginPct - plannedMarginPct).toFixed(2))
          : null;
      const reasons = Array.isArray(snapshot?.unavailableReasonsJson)
        ? snapshot.unavailableReasonsJson.map(String)
        : snapshot
          ? []
          : ['margin_snapshot_missing'];
      const calculationState: 'available' | 'partial' | 'unavailable' =
        snapshot?.calculationState === 'available' ||
        snapshot?.calculationState === 'partial'
          ? snapshot.calculationState
          : 'unavailable';
      const amount = (value: { toFixed(digits: number): string } | null | undefined) =>
        value?.toFixed(2) ?? null;
      return {
        orderNo: o.orderNo,
        customerName: o.customerCompanyName,
        managerName: o.responsibleUserName,
        confirmedAt: (o.confirmedAt ?? o.createdAt).toISOString().slice(0, 10),
        totalAmount: o.totalAmount,
        currencyCode: o.currencyCode,
        baseCurrencyCode: snapshot?.currencyCode ?? null,
        revenueAmount: amount(snapshot?.revenueAmount),
        plannedCostAmount: amount(snapshot?.plannedCostAmount),
        expectedCostAmount: amount(snapshot?.expectedCostAmount),
        actualCostAmount: amount(snapshot?.actualCostAmount),
        landedCostAmount: amount(snapshot?.landedCostAmount),
        currencyEffectAmount: amount(snapshot?.currencyEffectAmount),
        returnCreditAmount: amount(snapshot?.returnCreditAmount),
        plannedMarginPct,
        expectedMarginPct,
        actualMarginPct,
        deviation,
        hasLandedCost: snapshot?.landedCostAmount?.gt(0) ?? false,
        calculationState,
        unavailableReasons: reasons,
        calculatedAt: snapshot?.calculatedAt.toISOString() ?? null,
      };
    });

    const withActual = lines.filter((l) => l.actualMarginPct != null);
    const avgActualMarginPct =
      withActual.length > 0
        ? parseFloat((withActual.reduce((s, l) => s + l.actualMarginPct!, 0) / withActual.length).toFixed(2))
        : null;

    const withPlanned = lines.filter((l) => l.plannedMarginPct != null);
    const avgPlannedMarginPct =
      withPlanned.length > 0
        ? parseFloat((withPlanned.reduce((s, l) => s + l.plannedMarginPct!, 0) / withPlanned.length).toFixed(2))
        : null;

    const withExpected = lines.filter((l) => l.expectedMarginPct != null);
    const avgExpectedMarginPct =
      withExpected.length > 0
        ? parseFloat(
            (
              withExpected.reduce((sum, line) => sum + line.expectedMarginPct!, 0) /
              withExpected.length
            ).toFixed(2),
          )
        : null;

    return {
      filter,
      lines,
      avgPlannedMarginPct,
      avgExpectedMarginPct,
      avgActualMarginPct,
      partialCount: lines.filter((line) => line.calculationState === 'partial').length,
      unavailableCount: lines.filter(
        (line) => line.calculationState === 'unavailable',
      ).length,
      generatedAt,
    };
  }
}
