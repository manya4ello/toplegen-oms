import {
  BadRequestException,
  Controller,
  Get,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { Response } from 'express';
import { Workbook } from 'exceljs';
import { Prisma } from '@prisma/client';
import { AuthGuard } from '../auth/auth.guard';
import { CurrentUser } from '../auth/current-user.decorator';
import type { AuthUser } from '../auth/auth.types';
import { RequirePermissions } from '../auth/permissions.decorator';
import { PermissionsGuard } from '../auth/permissions.guard';
import { AllowServicePrincipal } from '../auth/service-principal.decorator';
import {
  countUndatedSales,
  groupedFacts,
  sliceFacts,
  tradeMoneyCoverage,
  type Dimension,
} from './analytics-slice';
import {
  TradeAnalyticsService,
  type AnalyticsQuery,
} from './trade-analytics.service';
import { purchasePrices } from './purchase-analytics';
import { FunnelAnalyticsService } from './funnel-analytics.service';
import { StockAnalyticsService } from './stock-analytics.service';
import { CashAnalyticsService } from './cash-analytics.service';
import type { TradeSide } from './trade-facts';

import {
  compareGroups,
  comparisonPeriod,
  tradeDashboard,
} from './trade-dashboard';

function excelNumber(value: string | null) {
  if (value === null) return null;
  const number = Number(value);
  return Number.isFinite(number) && new Prisma.Decimal(value).sd() <= 15
    ? number
    : value;
}

@Controller('api/v1/analytics')
@UseGuards(AuthGuard, PermissionsGuard)
export class TradeAnalyticsController {
  constructor(
    private readonly analytics: TradeAnalyticsService,
    private readonly cash: CashAnalyticsService,
    private readonly stock: StockAnalyticsService,
    private readonly funnel: FunnelAnalyticsService,
  ) {}

  @Get('funnel')
  @RequirePermissions('rfq.read', 'quotation.read', 'sales_order.read')
  pipeline(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser) {
    return this.funnel.read(actor, query);
  }

  @Get('stock')
  @RequirePermissions('inventory.read', 'pricing.cost.read')
  inventory(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser) {
    return this.stock.read(actor, query);
  }

  @Get('cash')
  @RequirePermissions('balances.read')
  money(@CurrentUser() actor: AuthUser) {
    return this.cash.read(actor);
  }

  @Get('margin')
  @RequirePermissions(
    'sales_order.read',
    'pricing.cost.read',
    'pricing.margin.read',
  )
  margins(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser) {
    return this.analytics.margins(actor, query);
  }

  @Get('customers')
  @RequirePermissions('sales_order.read')
  customers(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser) {
    return this.analytics.customers(actor, query);
  }

  @Get('trade/sales')
  @RequirePermissions('sales_order.read')
  @AllowServicePrincipal()
  sales(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser) {
    return this.read('sales', query, actor);
  }

  @Get('trade/purchases')
  @RequirePermissions('purchase_order.read', 'pricing.cost.read')
  purchases(@Query() query: AnalyticsQuery, @CurrentUser() actor: AuthUser) {
    return this.read('purchases', query, actor);
  }

  private async read(side: TradeSide, query: AnalyticsQuery, actor: AuthUser) {
    const { rows, ...meta } = await this.analytics.facts(actor, side, query);
    const filtered = sliceFacts(rows, query);
    const possible = filtered.filter((row) => row.possibleDuplicate);
    const knownPossible = possible.filter((row) => row.baseAmount !== null);
    const coverage = {
      undatedSaleDocuments: countUndatedSales(filtered),
      ...tradeMoneyCoverage(filtered),
      possibleDuplicateDocuments: new Set(possible.map((row) => row.documentId))
        .size,
      possibleDuplicateBaseAmount: knownPossible.length
        ? knownPossible
            .reduce(
              (sum, row) => sum.add(row.baseAmount!),
              new Prisma.Decimal(0),
            )
            .toFixed()
        : null,
    };
    if (query.view === 'facts') {
      const offset = Number(query.offset ?? 0),
        limit = Number(query.limit ?? 100);
      if (
        !Number.isSafeInteger(offset) ||
        offset < 0 ||
        !Number.isInteger(limit) ||
        limit < 1 ||
        limit > 500
      )
        throw new BadRequestException('Invalid page');
      return {
        ...meta,
        ...coverage,
        total: filtered.length,
        offset,
        limit,
        rows: filtered.slice(offset, offset + limit),
      };
    }
    if (query.view === 'profile') {
      if (!query.companyId) throw new BadRequestException('Company required');
      const { months, latest } = tradeDashboard(filtered);
      return {
        months,
        latest,
        ...coverage,
        products: groupedFacts(filtered, 'product'),
      };
    }
    if (query.view === 'dashboard') {
      const previousPeriod = comparisonPeriod(
        meta.from,
        meta.to,
        query.compare,
      );
      const annualPeriod = comparisonPeriod(meta.from, meta.to, 'year');
      const readPrevious = async (p: typeof previousPeriod) =>
        sliceFacts(
          (await this.analytics.facts(actor, side, { ...query, ...p })).rows,
          query,
        );
      const previous = readPrevious(previousPeriod);
      const annual =
        query.compare === 'year' ? previous : readPrevious(annualPeriod);
      const [priorRows, annualRows] = await Promise.all([previous, annual]);
      const by = (query.by ?? 'company') as Dimension;
      return {
        ...meta,
        ...coverage,
        ...tradeDashboard(filtered),
        ...(side === 'purchases'
          ? {
              outstanding: await this.analytics.outstandingPurchases(
                actor,
                query.companyId,
              ),
              prices: purchasePrices(filtered, query.productKey),
            }
          : {}),
        annualPeriod,
        previousPeriod,
        annualMonths: groupedFacts(annualRows, 'month'),
        groups: compareGroups(
          groupedFacts(filtered, by),
          groupedFacts(priorRows, by),
          by,
          meta.from,
          previousPeriod.from,
        ),
      };
    }
    if (query.view && query.view !== 'summary')
      throw new BadRequestException('Invalid view');
    return {
      ...meta,
      ...coverage,
      groups: groupedFacts(filtered, (query.by ?? 'company') as Dimension),
    };
  }

  @Get('trade/sales/excel')
  @RequirePermissions('sales_order.read')
  salesExcel(
    @Query() query: AnalyticsQuery,
    @CurrentUser() actor: AuthUser,
    @Res() res: Response,
  ) {
    return this.excel('sales', query, actor, res);
  }

  @Get('trade/purchases/excel')
  @RequirePermissions('purchase_order.read', 'pricing.cost.read')
  purchasesExcel(
    @Query() query: AnalyticsQuery,
    @CurrentUser() actor: AuthUser,
    @Res() res: Response,
  ) {
    return this.excel('purchases', query, actor, res);
  }

  private async excel(
    side: TradeSide,
    query: AnalyticsQuery,
    actor: AuthUser,
    res: Response,
  ) {
    const report = await this.analytics.facts(actor, side, query);
    const rows = sliceFacts(report.rows, query);
    const book = new Workbook();
    const groups = book.addWorksheet('Summary');
    groups.addRow([
      query.by ?? 'company',
      'ILS',
      'Documents',
      'Average ILS',
      'Share %',
      'Unknown lines',
    ]);
    const prior = comparisonPeriod(report.from, report.to, query.compare);
    const priorFacts = await this.analytics.facts(actor, side, {
      ...query,
      ...prior,
    });
    const by = (query.by ?? 'company') as Dimension;
    groups.getRow(1).getCell(7).value = 'Previous ILS';
    groups.getRow(1).getCell(8).value = 'Change ILS';
    if (side === 'purchases') {
      groups.getRow(1).getCell(9).value = 'Native amounts';
      groups.getRow(1).getCell(10).value = 'Quantities';
    } else {
      groups.getRow(1).getCell(9).value = 'Undated sales (documents)';
    }
    for (const g of compareGroups(
      groupedFacts(rows, by),
      groupedFacts(sliceFacts(priorFacts.rows, query), by),
      by,
      report.from,
      prior.from,
    ))
      groups.addRow([
        g.label,
        excelNumber(g.amount),
        g.documents,
        excelNumber(g.average),
        excelNumber(g.share),
        g.unpriced,
        excelNumber(g.previous),
        excelNumber(g.delta),
        ...(side === 'purchases'
          ? [
              Object.entries(g.native)
                .map(([c, n]) => n + ' ' + c)
                .join(', '),
              Object.entries(g.quantities)
                .map(([u, n]) => n + ' ' + u)
                .join(', '),
            ]
          : [g.undatedSaleDocuments]),
      ]);
    {
      const charts = tradeDashboard(rows);
      const annual = comparisonPeriod(report.from, report.to, 'year');
      const annualFacts =
        query.compare === 'year'
          ? priorFacts
          : await this.analytics.facts(actor, side, { ...query, ...annual });
      const monthly = book.addWorksheet('Months');
      monthly.addRow([
        'Period',
        'Month',
        'ILS',
        ...(side === 'sales' ? ['Undated sales (documents)'] : []),
      ]);
      for (const g of charts.months)
        monthly.addRow([
          'Current',
          g.key,
          excelNumber(g.amount),
          ...(side === 'sales' ? [g.undatedSaleDocuments] : []),
        ]);
      for (const g of groupedFacts(
        sliceFacts(annualFacts.rows, query),
        'month',
      ))
        monthly.addRow([
          'Last year',
          g.key,
          excelNumber(g.amount),
          ...(side === 'sales' ? [g.undatedSaleDocuments] : []),
        ]);
      const leaders = book.addWorksheet('Top 10');
      leaders.addRow([
        'Company',
        'ILS',
        ...(side === 'sales' ? ['Undated sales (documents)'] : []),
      ]);
      for (const g of charts.top)
        leaders.addRow([
          g.label,
          excelNumber(g.amount),
          ...(side === 'sales' ? [g.undatedSaleDocuments] : []),
        ]);
      if (charts.others)
        leaders.addRow([
          'Others',
          excelNumber(charts.others.amount),
          ...(side === 'sales' ? [charts.others.undatedSaleDocuments] : []),
        ]);
    }
    if (side === 'purchases') {
      const open = book.addWorksheet('Outstanding now');
      open.addRow([
        'PO',
        'Supplier',
        'Item',
        'ETA',
        'Quantity',
        'UOM',
        'Amount',
        'Currency',
      ]);
      for (const line of await this.analytics.outstandingPurchases(
        actor,
        query.companyId,
      ))
        open.addRow([
          line.number,
          line.company,
          line.product,
          line.eta,
          excelNumber(line.quantity),
          line.uom,
          excelNumber(line.amount),
          line.currency,
        ]);
      const prices = book.addWorksheet('Unit prices');
      prices.addRow(['Month', 'UOM', 'ILS per unit']);
      for (const row of purchasePrices(rows, query.productKey))
        prices.addRow([row.month, row.uom, excelNumber(row.unitPrice)]);
    }
    const sheet = book.addWorksheet('Facts');
    sheet.addRow([
      'Date',
      'Document',
      'Company',
      'Manager',
      'Item',
      'SKU',
      'Quantity',
      'UOM',
      'Amount',
      'Currency',
      'ILS',
      'FX date',
      'Possible duplicate',
      ...(side === 'sales' ? ['Date source'] : []),
      'ILS per native unit',
      'FX basis',
      'FX source',
      'Amount issue',
      'FX issue',
      'Source record',
    ]);
    for (const row of rows)
      sheet.addRow([
        row.date,
        row.number,
        row.company,
        row.manager,
        row.product,
        row.sku,
        excelNumber(row.quantity),
        row.uom,
        excelNumber(row.amount),
        row.currency,
        excelNumber(row.baseAmount),
        row.rateDate,
        row.possibleDuplicate,
        ...(side === 'sales'
          ? [
              row.dateSource
                ? 'Record created (UTC) – sale date not specified'
                : 'Source date',
            ]
          : []),
        excelNumber(row.rate),
        row.rateBasis ?? null,
        row.rateSource ?? null,
        row.amountIssue ?? null,
        row.fxIssue ?? null,
        row.href,
      ]);
    const money = tradeMoneyCoverage(rows);
    if (
      report.unassignedSaleCurrencyDocuments ||
      money.missingRateLines ||
      money.missingCurrencyLines ||
      money.unknownAmountLines
    ) {
      const coverage = book.addWorksheet('Coverage');
      if (report.unassignedSaleCurrencyDocuments > 0) {
        coverage.addRow([
          'Undated sales excluded for missing or invalid currency across all dates in the visible company scope',
          report.unassignedSaleCurrencyDocuments,
        ]);
      }
      coverage.addRow(['Priced lines without FX', money.missingRateLines]);
      coverage.addRow([
        'Priced lines without a valid currency',
        money.missingCurrencyLines,
      ]);
      coverage.addRow(['Lines without an amount', money.unknownAmountLines]);
      for (const reason of money.missingAmountReasons)
        coverage.addRow([reason.reason, reason.lines]);
    }
    res
      .type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .attachment('trade-' + side + '.xlsx')
      .send(Buffer.from(await book.xlsx.writeBuffer()));
  }
}
