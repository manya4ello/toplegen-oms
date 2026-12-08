import { Prisma } from '@prisma/client';
import { groupedFacts } from './analytics-slice';
import type { TradeFact } from './trade-analytics.service';

export function comparisonPeriod(
  from: string,
  to: string,
  mode: string | undefined,
) {
  const day = 86400000;
  function shiftYear(value: string) {
    const date = new Date(value + 'T00:00:00Z');
    const y = date.getUTCFullYear() - 1,
      m = date.getUTCMonth();
    return new Date(
      Date.UTC(
        y,
        m,
        Math.min(
          date.getUTCDate(),
          new Date(Date.UTC(y, m + 1, 0)).getUTCDate(),
        ),
      ),
    )
      .toISOString()
      .slice(0, 10);
  }
  if (mode === 'year') return { from: shiftYear(from), to: shiftYear(to) };
  const start = Date.parse(from),
    end = Date.parse(to);
  return {
    from: new Date(start - (end - start + day)).toISOString().slice(0, 10),
    to: new Date(start - day).toISOString().slice(0, 10),
  };
}
export function tradeDashboard(rows: TradeFact[]) {
  const companies = groupedFacts(rows, 'company');
  const tail = companies.slice(10),
    known = tail.flatMap((row) => (row.amount === null ? [] : [row.amount]));
  return {
    months: groupedFacts(rows, 'month').sort((a, b) =>
      a.key.localeCompare(b.key),
    ),
    top: companies.slice(0, 10),
    others: tail.length
      ? {
          count: tail.length,
          undatedSaleDocuments: tail.reduce(
            (count, row) => count + row.undatedSaleDocuments,
            0,
          ),
          amount: known.length
            ? known
                .reduce((sum, n) => sum.add(n), new Prisma.Decimal(0))
                .toFixed()
            : null,
        }
      : null,
    latest:
      rows.reduce<TradeFact | null>(
        (last, row) =>
          !row.dateSource && (!last || row.date > last.date) ? row : last,
        null,
      )?.date ?? null,
  };
}
export function compareGroups(
  current: ReturnType<typeof groupedFacts>,
  previous: ReturnType<typeof groupedFacts>,
  by: string,
  from: string,
  previousFrom: string,
) {
  const monthIndex = (s: string) =>
    Number(s.slice(0, 4)) * 12 + Number(s.slice(5, 7));
  const prior = new Map(
    previous.map((g) => [
      by === 'month'
        ? String(monthIndex(g.key) - monthIndex(previousFrom))
        : g.key,
      g,
    ]),
  );
  return current.map((g) => {
    const other = prior.get(
      by === 'month' ? String(monthIndex(g.key) - monthIndex(from)) : g.key,
    );
    const before = other ? other.amount : '0';
    const delta =
      g.unpriced || other?.unpriced || g.amount === null || before === null
        ? null
        : new Prisma.Decimal(g.amount).minus(before);
    return { ...g, previous: before, delta: delta?.toFixed() ?? null };
  });
}
