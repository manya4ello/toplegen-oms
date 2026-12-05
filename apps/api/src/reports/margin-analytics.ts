import { Prisma } from '@prisma/client';
import { groupOf, type Dimension } from './analytics-slice';
import type { TradeFact } from './trade-analytics.service';
export type MarginSource = {
  state: string;
  revenue: Prisma.Decimal | null;
  margin: Prisma.Decimal | null;
};
type Bucket = {
  label: string;
  revenue: Prisma.Decimal;
  margin: Prisma.Decimal;
  docs: Set<string>;
};
const zero = () => new Prisma.Decimal(0);
const pct = (amount: Prisma.Decimal, revenue: Prisma.Decimal) =>
  revenue.gt(0) ? amount.times(100).div(revenue).toFixed(2) : null;
export function marginAnalytics(
  rows: TradeFact[],
  sources: Map<string, MarginSource>,
  dimension: Dimension,
  threshold: number,
) {
  const docs = new Map<string, TradeFact[]>();
  for (const row of rows) {
    const key = row.source + ':' + row.documentId;
    const lines = docs.get(key) ?? [];
    lines.push(row);
    docs.set(key, lines);
  }
  const groups = new Map<string, Bucket>(),
    months = new Map<string, Bucket>(),
    clients = new Map<string, Bucket>();
  const coverage = new Map<
    string,
    {
      state: string;
      documents: number;
      amount: Prisma.Decimal;
      unknown: number;
    }
  >();
  const low: {
    number: string;
    href: string;
    label: string;
    revenue: string;
    margin: string;
    percent: string;
  }[] = [];
  function put(
    map: Map<string, Bucket>,
    key: string,
    label: string,
    id: string,
    revenue: Prisma.Decimal,
    margin: Prisma.Decimal,
  ) {
    const g = map.get(key) ?? {
      label,
      revenue: zero(),
      margin: zero(),
      docs: new Set<string>(),
    };
    g.revenue = g.revenue.add(revenue);
    g.margin = g.margin.add(margin);
    g.docs.add(id);
    map.set(key, g);
  }
  for (const [id, lines] of docs) {
    const first = lines[0]!,
      s = sources.get(id);
    const unknown = lines.some((r) => r.baseAmount === null),
      total = lines.reduce((n, r) => n.add(r.baseAmount ?? 0), zero());
    const state =
      s?.state === 'available' && (!s.margin || !s.revenue)
        ? 'partial'
        : (s?.state ?? 'unavailable');
    const distribution = dimension === 'product' || dimension === 'brand';
    if (
      state !== 'available' ||
      !s?.margin ||
      !s.revenue ||
      (distribution && (unknown || total.isZero()))
    ) {
      const reason = state === 'available' ? 'partial' : state;
      const c = coverage.get(reason) ?? {
        state: reason,
        documents: 0,
        amount: zero(),
        unknown: 0,
      };
      c.documents++;
      if (unknown) c.unknown++;
      else c.amount = c.amount.add(total);
      coverage.set(reason, c);
      continue;
    }
    const m = first.date.slice(0, 7);
    put(months, m, m, id, s.revenue, s.margin);
    const [customerKey, customer] = groupOf(first, 'company');
    put(clients, customerKey, customer, id, s.revenue, s.margin);
    const ratio = pct(s.margin, s.revenue);
    if (ratio !== null && new Prisma.Decimal(ratio).lt(threshold))
      low.push({
        number: first.number,
        href: first.href,
        label: first.company,
        revenue: s.revenue.toFixed(),
        margin: s.margin.toFixed(),
        percent: ratio,
      });
    if (distribution) {
      let rev = s.revenue,
        margin = s.margin;
      lines.forEach((line, i) => {
        const weight = new Prisma.Decimal(line.baseAmount!).div(total);
        const portion =
            i === lines.length - 1
              ? rev
              : s.revenue!.mul(weight).toDecimalPlaces(6),
          profit =
            i === lines.length - 1
              ? margin
              : s.margin!.mul(weight).toDecimalPlaces(6);
        const [key, label] = groupOf(line, dimension);
        put(groups, key, label, id, portion, profit);
        rev = rev.sub(portion);
        margin = margin.sub(profit);
      });
    } else {
      const [key, label] = groupOf(first, dimension);
      put(groups, key, label, id, s.revenue, s.margin);
    }
  }
  const serialize = (map: Map<string, Bucket>) =>
    [...map].map(([key, g]) => ({
      key,
      label: g.label,
      revenue: g.revenue.toFixed(),
      margin: g.margin.toFixed(),
      percent: pct(g.margin, g.revenue),
      documents: g.docs.size,
    }));
  return {
    groups: serialize(groups),
    months: serialize(months).sort((a, b) => a.key.localeCompare(b.key)),
    low,
    lowCustomers: serialize(clients).filter(
      (c) => c.percent !== null && Number(c.percent) < threshold,
    ),
    coverage: [...coverage.values()].map((g) => ({
      ...g,
      amount: g.amount.toFixed(),
    })),
  };
}
