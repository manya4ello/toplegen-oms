import { Prisma } from '@prisma/client';
import type { TradeFact } from './trade-analytics.service';
import { countUndatedSales, groupedFacts } from './analytics-slice';
const day = 86400000;
export function concentration(rows: TradeFact[]) {
  const ranked = groupedFacts(rows, 'company');
  if (!ranked.length || ranked.some((g) => g.unpriced))
    return { top5: null, top10: null };
  const sum = (take: number) =>
    ranked
      .slice(0, take)
      .reduce((n, g) => n.add(g.amount ?? 0), new Prisma.Decimal(0));
  const total = sum(ranked.length);
  const share = (n: number) =>
    total.gt(0) ? sum(n).times(100).div(total).toFixed(2) : null;
  return { top5: share(5), top10: share(10) };
}
export function customerAnalytics(
  rows: TradeFact[],
  from: string,
  to: string,
  factor: number,
) {
  const groups = new Map<string, TradeFact[]>();
  const current = rows.filter((r) => r.date >= from && r.date <= to);
  for (const row of rows) {
    if (row.date > to) continue;
    const key = row.companyId ?? row.company;
    if (!key) continue;
    const group = groups.get(key) ?? [];
    group.push(row);
    groups.set(key, group);
  }
  type Company = {
    id: string | null;
    name: string;
    manager: string | null;
    last: string;
    first: string;
    firstHref: string;
    number: string;
    averageDays: number | null;
    priorYearAmount: string | null;
  };
  const lapsed: Company[] = [],
    fresh: Company[] = [];
  for (const turnover of groups.values()) {
    const history = turnover.filter((row) => !row.dateSource);
    if (!history.length) continue;
    history.sort(
      (a, b) =>
        a.date.localeCompare(b.date) || a.number.localeCompare(b.number),
    );
    const first = history[0]!,
      last = history[history.length - 1]!;
    const days = [...new Set(history.map((r) => r.date))];
    const averageDays =
      days.length >= 2
        ? (Date.parse(last.date) - Date.parse(first.date)) /
          day /
          (days.length - 1)
        : null;
    const prior = turnover.filter(
      (r) => Number(r.date.slice(0, 4)) === Number(to.slice(0, 4)) - 1,
    );
    const item = {
      id: last.companyId,
      name: last.company,
      manager: last.manager,
      last: last.date,
      first: first.date,
      firstHref: first.href,
      number: first.number,
      averageDays,
      priorYearAmount: prior.some((r) => r.baseAmount === null)
        ? null
        : prior
            .reduce((n, r) => n.add(r.baseAmount!), new Prisma.Decimal(0))
            .toFixed(),
    };
    if (first.date >= from) fresh.push(item);
    if (
      averageDays !== null &&
      Date.parse(to) - Date.parse(last.date) > factor * averageDays * day
    )
      lapsed.push(item);
  }
  const monthly = new Map<string, TradeFact[]>();
  for (const r of current) {
    const m = r.date.slice(0, 7);
    const b = monthly.get(m) ?? [];
    b.push(r);
    monthly.set(m, b);
  }
  return {
    lapsed: lapsed.sort((a, b) => a.last.localeCompare(b.last)),
    fresh: fresh.sort((a, b) => b.first.localeCompare(a.first)),
    concentration: concentration(current),
    undatedSaleDocuments: countUndatedSales(current),
    months: [...monthly]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([month, facts]) => ({ month, ...concentration(facts) })),
  };
}
