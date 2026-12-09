import { BadRequestException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AnalyticsQuery, TradeFact } from './trade-analytics.service';
import type { TradeAmountIssue } from './trade-facts';
export const tradeDimensions = [
  'company',
  'month',
  'product',
  'brand',
  'category',
  'manager',
  'country',
  'currency',
] as const;
export type Dimension = (typeof tradeDimensions)[number];

export function groupOf(
  row: TradeFact,
  dimension: Dimension,
): [string, string] {
  if (dimension === 'company')
    return [row.companyId ?? row.company, row.company];
  if (dimension === 'product')
    return [
      row.productId ?? row.sku ?? row.product ?? '',
      row.product ?? row.sku ?? '',
    ];
  if (dimension === 'month')
    return [row.date.slice(0, 7), row.date.slice(0, 7)];
  const value = row[dimension] ?? '';
  return [value, value];
}
export function sliceFacts(facts: TradeFact[], query: AnalyticsQuery) {
  const by = (query.by ?? 'company') as Dimension;
  if (!tradeDimensions.includes(by))
    throw new BadRequestException('Invalid grouping');
  if (
    query.coverage !== undefined &&
    !['missing_rate', 'missing_currency', 'missing_amount'].includes(
      query.coverage,
    )
  )
    throw new BadRequestException('Invalid coverage filter');
  if (
    query.amountIssue !== undefined &&
    (query.coverage !== 'missing_amount' ||
      ![
        'missing_trd_price',
        'missing_quantity',
        'missing_line_amount',
        'missing_document_amount',
      ].includes(query.amountIssue))
  ) {
    throw new BadRequestException('Invalid missing amount reason');
  }
  const term = query.q?.trim().toLocaleLowerCase();
  const searchBy = (query.searchBy ?? by) as Dimension;
  if (!tradeDimensions.includes(searchBy))
    throw new BadRequestException('Invalid search dimension');
  const searched = term
    ? facts.filter((row) =>
        groupOf(row, searchBy)[1].toLocaleLowerCase().includes(term),
      )
    : facts;
  const top =
    query.rank === 'others'
      ? new Set(
          groupedFacts(searched, 'company')
            .slice(0, 10)
            .map((g) => g.key),
        )
      : null;
  return searched.filter((row) => {
    const inGroup = top
      ? !top.has(groupOf(row, 'company')[0])
      : query.group === undefined || groupOf(row, by)[0] === query.group;
    if (!inGroup) return false;
    if (
      query.coverage === 'missing_rate' ||
      query.coverage === 'missing_currency'
    )
      return row.fxIssue === query.coverage;
    if (query.coverage === 'missing_amount')
      return (
        row.amount === null &&
        (query.amountIssue === undefined ||
          query.amountIssue === row.amountIssue)
      );
    return true;
  });
}

export function tradeMoneyCoverage(rows: TradeFact[]) {
  let missingRateLines = 0;
  let missingCurrencyLines = 0;
  let unknownAmountLines = 0;
  const amountIssues = new Map<TradeAmountIssue, number>();
  for (const row of rows) {
    if (row.fxIssue === 'missing_rate') missingRateLines++;
    if (row.fxIssue === 'missing_currency') missingCurrencyLines++;
    if (row.amount === null) {
      unknownAmountLines++;
      if (row.amountIssue)
        amountIssues.set(
          row.amountIssue,
          (amountIssues.get(row.amountIssue) ?? 0) + 1,
        );
    }
  }
  return {
    missingRateLines,
    missingCurrencyLines,
    unknownAmountLines,
    missingAmountReasons: [...amountIssues]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([reason, lines]) => ({ reason, lines })),
  };
}

export function countUndatedSales(facts: TradeFact[]) {
  return new Set(
    facts
      .filter((row) => row.dateSource === 'record_created_at')
      .map((row) => row.documentId),
  ).size;
}

export function groupedFacts(facts: TradeFact[], by: Dimension) {
  const groups = new Map<
    string,
    {
      label: string;
      amount: Prisma.Decimal;
      known: number;
      unpriced: number;
      documents: Set<string>;
      undatedSales: Set<string>;
      qty: Map<string, Prisma.Decimal>;
      native: Map<string, Prisma.Decimal>;
    }
  >();
  for (const row of facts) {
    const [key, label] = groupOf(row, by);
    const g = groups.get(key) ?? {
      label,
      amount: new Prisma.Decimal(0),
      known: 0,
      unpriced: 0,
      documents: new Set<string>(),
      undatedSales: new Set<string>(),
      qty: new Map<string, Prisma.Decimal>(),
      native: new Map<string, Prisma.Decimal>(),
    };
    g.documents.add(row.source + ':' + row.documentId);
    if (row.dateSource === 'record_created_at')
      g.undatedSales.add(row.documentId);
    if (row.baseAmount === null) g.unpriced++;
    else {
      g.amount = g.amount.add(row.baseAmount);
      g.known++;
    }
    if (row.quantity !== null && row.uom)
      g.qty.set(
        row.uom,
        (g.qty.get(row.uom) ?? new Prisma.Decimal(0)).add(row.quantity),
      );
    if (row.amount !== null)
      g.native.set(
        row.currency,
        (g.native.get(row.currency) ?? new Prisma.Decimal(0)).add(row.amount),
      );
    groups.set(key, g);
  }
  const total = [...groups.values()].reduce(
    (n, g) => n.add(g.amount),
    new Prisma.Decimal(0),
  );
  return [...groups]
    .sort(
      (a, b) => b[1].amount.comparedTo(a[1].amount) || a[0].localeCompare(b[0]),
    )
    .map(([key, g]) => ({
      key,
      label: g.label,
      amount: g.known ? g.amount.toFixed() : null,
      documents: g.documents.size,
      undatedSaleDocuments: g.undatedSales.size,
      average:
        g.unpriced === 0 ? g.amount.div(g.documents.size).toFixed(2) : null,
      share:
        g.known && !total.isZero()
          ? g.amount.times(100).div(total).toFixed(2)
          : null,
      unpriced: g.unpriced,
      quantities: Object.fromEntries(
        [...g.qty].map(([u, n]) => [u, n.toFixed()]),
      ),
      native: Object.fromEntries(
        [...g.native].map(([c, n]) => [c, n.toFixed()]),
      ),
    }));
}
