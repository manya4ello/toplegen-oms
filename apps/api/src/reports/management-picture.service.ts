import { Injectable } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { FinanceSnapshotService } from '../balances/finance-snapshot.service';
import { CaptureService } from '../capture/capture.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { effectivePromisedDate } from '../sales-orders/sales-order-promise';
import { VatService } from '../vat/vat.service';
import { WorkItemsService } from '../work-items/work-items.service';
import { ReportsService } from './reports.service';
import type {
  ManagementDataState,
  ManagementLineage,
  ManagementMoneyTotal,
  ManagementPicture,
  ManagementPictureQuery,
  ManagementQuantityTotal,
} from './reports.types';

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
const DAY_MS = 86_400_000;
const INTERVENTION_CAUSES = [
  'product_failure',
  'missing_automation',
  'insufficient_permissions',
  'poor_model_output',
  'manager_decision',
] as const;

function normalizedManagementState(
  value: string | null | undefined,
  fallback: ManagementDataState = 'partial',
): ManagementDataState {
  return value === 'available' || value === 'partial' || value === 'unavailable'
    ? value
    : fallback;
}

function latestIso(values: Array<Date | string | null | undefined>): string | null {
  const timestamps = values.flatMap((value) => {
    if (!value) return [];
    const timestamp = new Date(value).getTime();
    return Number.isFinite(timestamp) ? [timestamp] : [];
  });
  return timestamps.length > 0
    ? new Date(Math.max(...timestamps)).toISOString()
    : null;
}

function moneyTotals(
  rows: Array<{ currencyCode: string; amount: number }>,
): ManagementMoneyTotal[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (!Number.isFinite(row.amount)) continue;
    totals.set(row.currencyCode, (totals.get(row.currencyCode) ?? 0) + row.amount);
  }
  return [...totals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([currencyCode, amount]) => ({
      currencyCode,
      amount: amount.toFixed(2),
    }));
}

function quantityTotals(
  rows: Array<{ uom: string; quantity: number }>,
): ManagementQuantityTotal[] {
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (!Number.isFinite(row.quantity)) continue;
    totals.set(row.uom, (totals.get(row.uom) ?? 0) + row.quantity);
  }
  return [...totals.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([uom, quantity]) => ({
      uom,
      quantity: Number(quantity.toFixed(6)),
    }));
}

function average(values: Array<number | null | undefined>): number | null {
  const present = values.filter(
    (value): value is number => value != null && Number.isFinite(value),
  );
  if (present.length === 0) return null;
  return Number(
    (present.reduce((sum, value) => sum + value, 0) / present.length).toFixed(2),
  );
}

function numericAmount(value: string): number {
  const matches = value.replace(/,/g, '').match(/-?\d+(?:\.\d+)?/g);
  if (!matches?.length) return 0;
  const amount = Number(matches[matches.length - 1]);
  return Number.isFinite(amount) ? amount : 0;
}

@Injectable()
export class ManagementPictureService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly workItems: WorkItemsService,
    private readonly captures: CaptureService,
    private readonly inventory: InventoryService,
    private readonly liquidity: FinanceSnapshotService,
    private readonly vat: VatService,
    private readonly reports: ReportsService,
  ) {}

  async getPicture(
    actor: AuthUser,
    query: ManagementPictureQuery,
  ): Promise<ManagementPicture> {
    const generatedAt = new Date().toISOString();
    const now = new Date(generatedAt);
    const tenantId = this.tenantContext.getTenantId();
    const from = query.dateFrom
      ? new Date(`${query.dateFrom}T00:00:00.000Z`)
      : new Date(now.getTime() - 29 * DAY_MS);
    const to = query.dateTo
      ? new Date(`${query.dateTo}T23:59:59.999Z`)
      : now;
    const filter: ManagementPictureQuery = {
      ...query,
      dateFrom: from.toISOString().slice(0, 10),
      dateTo: to.toISOString().slice(0, 10),
    };
    const connected = this.prisma.connectionEnabled;
    const today = generatedAt.slice(0, 10);

    const portfolioWhere: Record<string, unknown> = {
      tenantId,
      status: { notIn: ['fulfilled', 'closed', 'cancelled'] },
    };
    const intakeWhere: Record<string, unknown> = {
      tenantId,
      confirmedAt: { gte: from, lte: to },
      status: { notIn: ['cancelled'] },
    };
    for (const where of [portfolioWhere, intakeWhere]) {
      if (query.companyId) where.companyId = query.companyId;
      if (query.companyName) {
        where.customerCompanyName = {
          contains: query.companyName,
          mode: 'insensitive',
        };
      }
    }
    if (query.minMarginPct !== undefined || query.maxMarginPct !== undefined) {
      portfolioWhere.marginSnapshot = {
        is: {
          actualMarginPct: {
            ...(query.minMarginPct === undefined
              ? {}
              : { gte: query.minMarginPct }),
            ...(query.maxMarginPct === undefined
              ? {}
              : { lte: query.maxMarginPct }),
          },
        },
      };
    }

    const emptySummary = {
      total: 0,
      open: 0,
      waiting: 0,
      overdue: 0,
      stale: 0,
      exceptions: 0,
      uncontrolled: 0,
    };
    const [
      openWork,
      measurement,
      inventory,
      liquidity,
      vat,
      intakeRows,
      rawPortfolioRows,
      purchaseLines,
      receivables,
      taskLinks,
      captureInterventions,
      aiInterventions,
      vatSetting,
      margin,
    ] = await Promise.all([
      connected
        ? this.workItems.getWorkItems(actor, {
            scope: 'all',
            limit: query.workLimit,
            offset: query.workOffset,
            processKey: query.processKey,
            responsibleRoleCode: query.responsibleRoleCode,
            responsibleUserId: query.responsibleUserId,
            companyId: query.companyId,
            dueFrom: query.dueFrom,
            dueTo: query.dueTo,
            waitingPartyType: query.waitingPartyType,
            exception: query.exception,
            search: query.search ?? query.companyName,
          })
        : Promise.resolve({
            items: [],
            total: 0,
            limit: query.workLimit,
            offset: query.workOffset,
            summary: emptySummary,
          }),
      connected
        ? this.captures.getLiveMetrics({
            from: from.toISOString(),
            to: to.toISOString(),
          })
        : Promise.resolve({
            window: { from: from.toISOString(), to: to.toISOString() },
            availability: 'unavailable' as const,
            unavailableReason: 'database_unavailable',
            sourceFreshnessAt: null,
            metrics: [],
          }),
      connected
        ? this.inventory.getInventoryWorkspace()
        : Promise.resolve({ balances: [], movements: [] }),
      connected
        ? this.liquidity.getLiquidityPicture()
        : Promise.resolve({
            baseCurrencyCode: 'ILS',
            totalBaseAmount: null,
            state: 'unavailable' as const,
            accounts: [],
            generatedAt,
          }),
      connected
        ? this.vat.listRecoveries()
        : Promise.resolve({ items: [], availableSources: [], generatedAt }),
      connected
        ? this.prisma.salesOrder.findMany({
            where: { AND: [intakeWhere, { origin: { not: 'external_history' }, status: { not: 'historical_executed' } }] },
            include: { marginSnapshot: true },
            orderBy: { confirmedAt: 'desc' },
          })
        : Promise.resolve([]),
      connected
        ? this.prisma.salesOrder.findMany({
            where: { AND: [portfolioWhere, { origin: { not: 'external_history' }, status: { not: 'historical_executed' } }] },
            include: { marginSnapshot: true },
            orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          })
        : Promise.resolve([]),
      connected
        ? this.prisma.procPurchaseOrderLine.findMany({
            where: {
              tenantId,
              purchaseOrder: {
                status: { notIn: ['cancelled', 'historical_executed'] },
                origin: { not: 'external_history' },
                supplierConfirmedAt: { not: null },
              },
            },
            select: {
              id: true,
              uom: true,
              currencyCode: true,
              unitCost: true,
              confirmedQty: true,
              supplierDispatchedQty: true,
              receivedQty: true,
              updatedAt: true,
            },
          })
        : Promise.resolve([]),
      connected
        ? this.prisma.finBalanceEntry.findMany({
            where: {
              tenantId,
              kind: 'receivable',
              status: { not: 'settled' },
              ...(query.companyId ? { companyId: query.companyId } : {}),
              ...(query.companyName
                ? {
                    companyName: {
                      contains: query.companyName,
                      mode: 'insensitive',
                    },
                  }
                : {}),
            },
            orderBy: [{ dueDate: 'asc' }, { id: 'asc' }],
          })
        : Promise.resolve([]),
      connected
        ? this.prisma.task.findMany({
            where: {
              tenantId,
              status: { in: ['open', 'in_progress', 'waiting'] },
            },
            select: { id: true, companyId: true, salesOrderId: true },
          })
        : Promise.resolve([]),
      connected
        ? this.prisma.captureEvent.findMany({
            where: {
              tenantId,
              interventionCause: { not: null },
              occurredAt: { gte: from, lte: to },
            },
            select: {
              captureId: true,
              interventionCause: true,
              occurredAt: true,
            },
            orderBy: { occurredAt: 'desc' },
            take: 101,
          })
        : Promise.resolve([]),
      connected
        ? this.prisma.aiExecutionMetric.findMany({
            where: {
              tenantId,
              interventionReason: { not: null },
              createdAt: { gte: from, lte: to },
            },
            select: { id: true, interventionReason: true, createdAt: true },
            orderBy: { createdAt: 'desc' },
            take: 101,
          })
        : Promise.resolve([]),
      connected
        ? this.prisma.systemSettings.findUnique({
            where: {
              tenantId_key: { tenantId, key: 'management_vat_enabled' },
            },
          })
        : Promise.resolve(null),
      connected
        ? this.reports.getMarginReport({
            dateFrom: from.toISOString().slice(0, 10),
            dateTo: to.toISOString().slice(0, 10),
            companyId: query.companyId,
            companyName: query.companyName,
          })
        : Promise.resolve({
            filter: {},
            lines: [],
            avgPlannedMarginPct: null,
            avgExpectedMarginPct: null,
            avgActualMarginPct: null,
            partialCount: 0,
            unavailableCount: 0,
            generatedAt,
          }),
    ]);

    const intakeSnapshots = intakeRows.flatMap((row) =>
      row.marginSnapshot ? [row.marginSnapshot] : [],
    );
    const intakeAvailableSnapshots = intakeSnapshots.filter(
      (snapshot) => snapshot.calculationState === 'available',
    );
    const intakeState = this.completenessState(
      connected,
      intakeRows.length,
      intakeAvailableSnapshots.length,
    );
    const intakeBaseCurrencies = new Set(
      intakeSnapshots.map((snapshot) => snapshot.currencyCode),
    );
    const baseRevenueAmount =
      intakeRows.length === 0
        ? '0.00'
        : intakeAvailableSnapshots.length === intakeRows.length &&
            intakeBaseCurrencies.size === 1 &&
            intakeAvailableSnapshots.every(
              (snapshot) => snapshot.revenueAmount != null,
            )
          ? intakeSnapshots
              .reduce(
                (sum, snapshot) => sum + Number(snapshot.revenueAmount),
                0,
              )
              .toFixed(2)
          : null;

    // Sales orders are the authoritative rows for this section. Margin is
    // enrichment shown alongside each commitment, so an absent or incomplete
    // snapshot must not make a live portfolio unavailable.
    const portfolioState: ManagementDataState = connected
      ? 'available'
      : 'unavailable';
    const portfolioRows = rawPortfolioRows.map(row => {
      const promisedDate = effectivePromisedDate(row);
      return { ...row, promisedDate, overdue: Boolean(promisedDate) && promisedDate < today };
    }).filter(row => query.overdue === undefined || row.overdue === query.overdue);
    const portfolioPage = portfolioRows.slice(
      query.portfolioOffset,
      query.portfolioOffset + query.portfolioLimit,
    );

    const orderedNotShipped = purchaseLines.flatMap((line) => {
      const quantity =
        Number(line.confirmedQty) - Number(line.supplierDispatchedQty);
      return quantity > 0
        ? [
            {
              uom: line.uom,
              quantity,
              currencyCode: line.currencyCode,
              amount: quantity * Number(line.unitCost),
            },
          ]
        : [];
    });
    const inTransit = purchaseLines.flatMap((line) => {
      const quantity =
        Number(line.supplierDispatchedQty) - Number(line.receivedQty);
      return quantity > 0
        ? [
            {
              uom: line.uom,
              quantity,
              currencyCode: line.currencyCode,
              amount: quantity * Number(line.unitCost),
            },
          ]
        : [];
    });
    const slowCutoff = now.getTime() - 90 * DAY_MS;
    const allocated = inventory.balances.filter((item) => item.reservedQty > 0);
    const availableStock = inventory.balances.filter(
      (item) => item.availableQty > 0,
    );
    const slowStock = availableStock.filter(
      (item) => new Date(item.lastMovementAt).getTime() < slowCutoff,
    );
    const freeStock = availableStock.filter(
      (item) => new Date(item.lastMovementAt).getTime() >= slowCutoff,
    );
    const workingCapitalState: ManagementDataState = !connected
      ? 'unavailable'
      : inventory.balances.length > 0
        ? 'partial'
        : 'available';

    const vatEnabled = vatSetting?.value !== 'false';
    const interventionCounts = new Map<string, number>(
      INTERVENTION_CAUSES.map((cause) => [cause, 0]),
    );
    const evidence: ManagementPicture['interventions']['evidence'] = [];
    for (const event of captureInterventions) {
      const cause = event.interventionCause;
      if (!cause || !interventionCounts.has(cause)) continue;
      interventionCounts.set(cause, (interventionCounts.get(cause) ?? 0) + 1);
      evidence.push({
        sourceType: 'capture',
        sourceId: event.captureId,
        cause,
        occurredAt: event.occurredAt.toISOString(),
      });
    }
    for (const metric of aiInterventions) {
      const cause = metric.interventionReason;
      if (!cause || !interventionCounts.has(cause)) continue;
      interventionCounts.set(cause, (interventionCounts.get(cause) ?? 0) + 1);
      evidence.push({
        sourceType: 'ai_execution',
        sourceId: metric.id,
        cause,
        occurredAt: metric.createdAt.toISOString(),
      });
    }
    evidence.sort((left, right) =>
      right.occurredAt.localeCompare(left.occurredAt),
    );
    const interventionTruncated =
      captureInterventions.length > 100 || aiInterventions.length > 100;
    const interventionState: ManagementDataState = !connected
      ? 'unavailable'
      : interventionTruncated
        ? 'partial'
        : 'available';

    const marginState: ManagementDataState = !connected
      ? 'unavailable'
      : margin.lines.length === 0
        ? 'available'
        : margin.unavailableCount === margin.lines.length
          ? 'unavailable'
          : margin.partialCount > 0 || margin.unavailableCount > 0
            ? 'partial'
            : 'available';
    const sectionStates: Array<[string, ManagementDataState]> = [
      ['open_work', connected ? 'available' : 'unavailable'],
      ['order_intake', intakeState],
      ['unshipped_portfolio', portfolioState],
      ['working_capital', workingCapitalState],
      ['receivables', connected ? 'available' : 'unavailable'],
      ['vat_recovery', !vatEnabled || connected ? 'available' : 'unavailable'],
      ['liquidity', liquidity.state as ManagementDataState],
      ['margin', marginState],
      ['interventions', interventionState],
    ];
    const availableSections = sectionStates.filter(
      ([, state]) => state !== 'unavailable',
    ).length;
    const readinessState: ManagementDataState = !connected
      ? 'unavailable'
      : availableSections === sectionStates.length
        ? sectionStates.some(([, state]) => state === 'partial')
          ? 'partial'
          : 'available'
        : availableSections > 0
          ? 'partial'
          : 'unavailable';

    const stage = (
      code: ManagementPicture['workingCapital']['stages'][number]['code'],
      rows: Array<{ uom: string; quantity: number }>,
      valuedRows: Array<{
        currencyCode: string;
        amount: number;
      }>,
      reasons: string[],
      drilldownHref: string,
    ): ManagementPicture['workingCapital']['stages'][number] => ({
      code,
      state: !connected
        ? 'unavailable'
        : reasons.length > 0
          ? 'partial'
          : 'available',
      itemCount: rows.length,
      quantities: quantityTotals(rows),
      nativeAmounts: moneyTotals(valuedRows),
      unavailableReasons: !connected ? ['database_unavailable'] : reasons,
      drilldownHref,
    });

    return {
      filter,
      generatedAt,
      openWork: {
        lineage: this.lineage(
          connected ? 'available' : 'unavailable',
          generatedAt,
          latestIso(openWork.items.map((item) => item.updatedAt)),
          connected ? [] : ['database_unavailable'],
          [['tasks', 'Controlled task authority', '/app/my-work']],
        ),
        total: openWork.total,
        limit: openWork.limit,
        offset: openWork.offset,
        summary: openWork.summary,
        items: openWork.items.map((item) => ({
          id: item.id,
          taskNo: item.taskNo,
          title: item.title,
          status: item.status,
          priority: item.priority,
          processKey: item.processKey,
          responsibleRoleCode: item.responsibleRoleCode,
          assigneeName: item.assigneeName,
          waitingPartyType: item.waitingPartyType,
          waitingPartyName: item.waitingPartyName,
          waitingReason: item.waitingReason,
          dueDate: item.dueDate,
          isOverdue: item.isOverdue,
          isException: item.isException,
          exceptionReason: item.exceptionReason,
          nextAction: item.nextAction,
          companyName: item.companyName,
        })),
      },
      orderIntake: {
        lineage: this.lineage(
          intakeState,
          generatedAt,
          latestIso(
            intakeRows.map(
              (row) => row.marginSnapshot?.calculatedAt ?? row.updatedAt,
            ),
          ) ?? generatedAt,
          intakeState === 'available'
            ? []
            : connected
              ? ['margin_snapshot_incomplete']
              : ['database_unavailable'],
          [
            ['sales_orders', 'Confirmed sales orders', '/app/reports/sales'],
            ['margin_snapshots', 'Normalized margin snapshots', '/app/reports/margin'],
          ],
        ),
        count: intakeRows.length,
        nativeTotals: moneyTotals(
          intakeRows.map((row) => ({
            currencyCode: row.currencyCode,
            amount: numericAmount(row.totalAmount),
          })),
        ),
        baseCurrencyCode: [...intakeBaseCurrencies][0] ?? 'ILS',
        baseRevenueAmount,
        avgPlannedMarginPct: average(
          intakeSnapshots.map((row) => row.plannedMarginPct?.toNumber()),
        ),
        avgExpectedMarginPct: average(
          intakeSnapshots.map((row) => row.expectedMarginPct?.toNumber()),
        ),
        avgActualMarginPct: average(
          intakeSnapshots.map((row) => row.actualMarginPct?.toNumber()),
        ),
      },
      unshippedPortfolio: {
        lineage: this.lineage(
          portfolioState,
          generatedAt,
          // This section is queried from PostgreSQL for this response. An old
          // order update is business history, not an old report snapshot.
          connected ? generatedAt : null,
          portfolioState === 'available'
            ? []
            : connected
              ? ['portfolio_margin_incomplete']
              : ['database_unavailable'],
          [
            ['sales_orders', 'Open sales-order commitments', '/app/sales-orders'],
            ['margin_snapshots', 'Normalized margin snapshots', '/app/reports/margin'],
          ],
        ),
        total: portfolioRows.length,
        overdueCount: portfolioRows.filter((row) => row.overdue)
          .length,
        limit: query.portfolioLimit,
        offset: query.portfolioOffset,
        nativeTotals: moneyTotals(
          portfolioRows.map((row) => ({
            currencyCode: row.currencyCode,
            amount: numericAmount(row.totalAmount),
          })),
        ),
        items: portfolioPage.map((row) => ({
          id: row.id,
          orderNo: row.orderNo,
          customerName: row.customerCompanyName,
          status: row.status,
          ageDays: Math.max(
            0,
            Math.floor((now.getTime() - row.createdAt.getTime()) / DAY_MS),
          ),
          promisedDate: row.promisedDate,
          overdue: row.overdue,
          amount: numericAmount(row.totalAmount).toFixed(2),
          currencyCode: row.currencyCode,
          // A row without a usable margin snapshot still has a valid
          // sales-order commitment. Mark only the optional margin metadata as
          // partial so the portfolio remains visible and actionable.
          marginState:
            normalizedManagementState(row.marginSnapshot?.calculationState),
          plannedMarginPct:
            row.marginSnapshot?.plannedMarginPct?.toNumber() ?? null,
          expectedMarginPct:
            row.marginSnapshot?.expectedMarginPct?.toNumber() ?? null,
          actualMarginPct:
            row.marginSnapshot?.actualMarginPct?.toNumber() ?? null,
          calculatedAt: row.marginSnapshot?.calculatedAt.toISOString() ?? null,
        })),
      },
      workingCapital: {
        lineage: this.lineage(
          workingCapitalState,
          generatedAt,
          latestIso([
            ...purchaseLines.map((line) => line.updatedAt),
            ...inventory.balances.map((item) => item.lastMovementAt),
          ]) ?? generatedAt,
          !connected
            ? ['database_unavailable']
            : inventory.balances.length > 0
              ? ['received_stock_native_valuation_not_available']
              : [],
          [
            ['purchase_order_lines', 'Supplier-confirmed purchase-order quantities', '/app/purchase-orders'],
            ['inventory_movements', 'Immutable inventory movement projection', '/app/inventory-movements'],
          ],
        ),
        stages: [
          stage('ordered_not_shipped', orderedNotShipped, orderedNotShipped, [], '/app/purchase-orders'),
          stage('in_transit', inTransit, inTransit, [], '/app/shipments'),
          stage(
            'received_allocated',
            allocated.map((item) => ({ uom: item.uom || 'unit', quantity: item.reservedQty })),
            [],
            allocated.length > 0 ? ['native_valuation_unavailable'] : [],
            '/app/inventory-movements',
          ),
          stage(
            'free_stock',
            freeStock.map((item) => ({ uom: item.uom || 'unit', quantity: item.availableQty })),
            [],
            freeStock.length > 0 ? ['native_valuation_unavailable'] : [],
            '/app/inventory-movements',
          ),
          stage(
            'slow_or_excess_stock',
            slowStock.map((item) => ({ uom: item.uom || 'unit', quantity: item.availableQty })),
            [],
            slowStock.length > 0
              ? ['native_valuation_unavailable', 'excess_threshold_not_configured']
              : [],
            '/app/inventory-movements',
          ),
        ],
      },
      receivables: {
        lineage: this.lineage(
          connected ? 'available' : 'unavailable',
          generatedAt,
          latestIso(receivables.map((row) => row.updatedAt)) ?? generatedAt,
          connected ? [] : ['database_unavailable'],
          [
            ['balance_entries', 'Append-only receivable balance projection', '/app/balances'],
            ['tasks', 'Related controlled work', '/app/my-work'],
          ],
        ),
        nativeTotals: moneyTotals(
          receivables.map((row) => ({
            currencyCode: row.currencyCode,
            amount: Number(row.openAmount),
          })),
        ),
        overdueNativeTotals: moneyTotals(
          receivables
            .filter((row) => row.dueDate < today)
            .map((row) => ({
              currencyCode: row.currencyCode,
              amount: Number(row.openAmount),
            })),
        ),
        items: receivables.slice(0, 12).map((row) => ({
          id: row.id,
          referenceNo: row.referenceNo,
          customerName: row.companyName,
          dueDate: row.dueDate,
          overdue: row.dueDate < today,
          openAmount: row.openAmount.toFixed(2),
          currencyCode: row.currencyCode,
          owner: row.followUpOwner,
          relatedOpenWorkCount: taskLinks.filter(
            (task) =>
              task.companyId === row.companyId ||
              (row.sourceSalesOrderId !== null &&
                task.salesOrderId === row.sourceSalesOrderId),
          ).length,
        })),
      },
      vatRecovery: {
        lineage: this.lineage(
          connected ? 'available' : 'unavailable',
          generatedAt,
          latestIso(vat.items.map((item) => item.freshness.at)) ?? generatedAt,
          connected ? [] : ['database_unavailable'],
          [['vat_recoveries', 'Supplier fiscal-document VAT recovery ledger', '/app/balances']],
        ),
        enabled: vatEnabled,
        stages: vatEnabled
          ? [
              'calculated',
              'claimable',
              'submitted',
              'confirmed',
              'expected',
              'received',
              'unavailable',
            ].map((status) => {
              const items = vat.items.filter((item) => item.status === status);
              return {
                status,
                itemCount: items.length,
                nativeTotals: moneyTotals(
                  items.flatMap((item) =>
                    item.vatAmount == null
                      ? []
                      : [
                          {
                            currencyCode: item.currencyCode,
                            amount: Number(item.vatAmount),
                          },
                        ],
                  ),
                ),
              };
            })
          : [],
      },
      liquidity: {
        lineage: this.lineage(
          liquidity.state as ManagementDataState,
          generatedAt,
          latestIso(liquidity.accounts.map((item) => item.freshness.at)),
          liquidity.state === 'available'
            ? []
            : [`liquidity_snapshot_${liquidity.state}`],
          [['liquidity_snapshots', 'Manual or external bank/cash snapshots', '/app/balances']],
        ),
        state: liquidity.state as ManagementDataState,
        baseCurrencyCode: liquidity.baseCurrencyCode,
        totalBaseAmount: liquidity.totalBaseAmount,
        accounts: liquidity.accounts.map((item) => ({
          id: item.id,
          accountName: item.accountName,
          accountType: item.accountType,
          currencyCode: item.currencyCode,
          balanceAmount: item.balanceAmount,
          baseAmount: item.baseAmount,
          status: item.status,
          source: item.source,
          freshnessAt: item.freshness.at,
          stale: item.freshness.stale,
          unavailableReason: item.unavailableReason,
        })),
      },
      margin: {
        lineage: this.lineage(
          marginState,
          generatedAt,
          latestIso(margin.lines.map((line) => line.calculatedAt)),
          margin.unavailableCount > 0 ? ['margin_snapshot_incomplete'] : [],
          [['margin_snapshots', 'Normalized plan/expected/actual margin snapshots', '/app/reports/margin']],
        ),
        avgPlannedMarginPct: margin.avgPlannedMarginPct,
        avgExpectedMarginPct: margin.avgExpectedMarginPct,
        avgActualMarginPct: margin.avgActualMarginPct,
        partialCount: margin.partialCount,
        unavailableCount: margin.unavailableCount,
        ordersCount: margin.lines.length,
      },
      interventions: {
        lineage: this.lineage(
          interventionState,
          generatedAt,
          latestIso(evidence.map((item) => item.occurredAt)) ?? generatedAt,
          !connected
            ? ['database_unavailable']
            : interventionTruncated
              ? ['intervention_window_truncated']
              : [],
          [
            ['capture_events', 'Manager intervention events on captured work', '/app/my-work'],
            ['ai_execution_metrics', 'Bounded AI execution outcomes', '/app/settings/ai'],
          ],
        ),
        total: [...interventionCounts.values()].reduce(
          (sum, count) => sum + count,
          0,
        ),
        byCause: INTERVENTION_CAUSES.map((cause) => ({
          cause,
          count: interventionCounts.get(cause) ?? 0,
        })),
        evidence: evidence.slice(0, 20),
      },
      measurement: {
        lineage: this.lineage(
          measurement.availability,
          generatedAt,
          measurement.sourceFreshnessAt,
          measurement.unavailableReason ? [measurement.unavailableReason] : [],
          [['capture_metrics', 'Reproducible capture and control metrics', '/app/my-work']],
        ),
        window: measurement.window,
        metrics: measurement.metrics.map((metric) => ({
          code: metric.code,
          state: metric.availability,
          value: metric.value,
          unit: metric.unit,
          unavailableReason: metric.unavailableReason,
          sampleSize: metric.sampleSize,
        })),
        managementPictureReadiness: {
          state: readinessState,
          value: Number((availableSections / sectionStates.length).toFixed(4)),
          availableSections,
          requiredSections: sectionStates.length,
          unavailableSections: sectionStates
            .filter(([, state]) => state === 'unavailable')
            .map(([code]) => code),
        },
      },
    };
  }

  private completenessState(
    connected: boolean,
    total: number,
    complete: number,
  ): ManagementDataState {
    if (!connected) return 'unavailable';
    if (total === 0 || complete === total) return 'available';
    return complete > 0 ? 'partial' : 'unavailable';
  }

  private lineage(
    state: ManagementDataState,
    generatedAt: string,
    freshnessAt: string | null,
    unavailableReasons: string[],
    sources: Array<[string, string, string]>,
  ): ManagementLineage {
    return {
      state,
      generatedAt,
      freshnessAt,
      stale:
        freshnessAt !== null &&
        Date.now() - new Date(freshnessAt).getTime() > STALE_AFTER_MS,
      unavailableReasons,
      sources: sources.map(([code, label, drilldownHref]) => ({
        code,
        label,
        drilldownHref,
      })),
    };
  }
}
