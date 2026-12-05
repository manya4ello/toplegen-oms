import { Prisma } from '@prisma/client';
const day = 86400000;
const zero = () => new Prisma.Decimal(0);
function dateDays(s: string) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null;
  const n = Date.parse(s);
  return Number.isFinite(n) && new Date(n).toISOString().slice(0, 10) === s
    ? n / day
    : null;
}
export interface Debt {
  companyId: string;
  companyName: string;
  kind: string;
  dueDate: string;
  openAmount: Prisma.Decimal;
  currencyCode: string;
  createdAt: Date;
  events: {
    occurredAt: Date;
    sourceType: string;
    signedAmount: Prisma.Decimal;
    detailJson: Prisma.JsonValue;
  }[];
}
export function cashAnalytics(
  rows: Debt[],
  asOf: string,
  rate: (c: string, d: string) => { rate: string } | null,
) {
  const today = dateDays(asOf)!;
  const weeks = Array.from({ length: 8 }, (_, i) => ({
    from: new Date((today + 7 * i) * day).toISOString().slice(0, 10),
    to: new Date((today + 7 * i + 6) * day).toISOString().slice(0, 10),
    incoming: zero(),
    outgoing: zero(),
    missing: 0,
  }));
  const balances = new Map<
    string,
    { name: string; kind: string; values: Prisma.Decimal[]; missing: number }
  >();
  const terms = new Map<
    string,
    { name: string; days: number; contract: number; count: number }
  >();
  for (const row of rows) {
    const due = dateDays(row.dueDate),
      opened = Math.floor(+row.createdAt / day);
    if (row.openAmount.gt(0)) {
      const age = due === null ? null : today - due,
        bucket =
          age === null
            ? 5
            : age <= 0
              ? 0
              : age <= 30
                ? 1
                : age <= 60
                  ? 2
                  : age <= 90
                    ? 3
                    : 4;
      const key = row.companyId + ':' + row.kind,
        b = balances.get(key) ?? {
          name: row.companyName,
          kind: row.kind,
          values: Array.from({ length: 6 }, zero),
          missing: 0,
        };
      const fx = rate(row.currencyCode, asOf),
        amount = fx ? row.openAmount.times(fx.rate) : null;
      if (amount) b.values[bucket] = b.values[bucket]!.add(amount);
      else b.missing++;
      balances.set(key, b);
      const week =
        due === null ? undefined : weeks[Math.floor((due - today) / 7)];
      if (week) {
        if (!amount) week.missing++;
        else if (row.kind === 'receivable')
          week.incoming = week.incoming.add(amount);
        else week.outgoing = week.outgoing.add(amount);
      }
    }
    if (row.kind !== 'receivable' || due === null) continue;
    for (const event of row.events) {
      const detail =
        event.detailJson &&
        typeof event.detailJson === 'object' &&
        !Array.isArray(event.detailJson)
          ? event.detailJson
          : {};
      if (
        event.signedAmount.gte(0) ||
        !(event.sourceType === 'fiscal_document' || detail.outcome === 'paid')
      )
        continue;
      const paidDay = Math.floor(+event.occurredAt / day);
      if (paidDay < opened || paidDay > today) continue;
      const t = terms.get(row.companyId) ?? {
        name: row.companyName,
        days: 0,
        contract: 0,
        count: 0,
      };
      t.days += paidDay - opened;
      t.contract += due - opened;
      t.count++;
      terms.set(row.companyId, t);
    }
  }
  const totals = ['receivable', 'payable'].map((kind) => {
    const buckets = [...balances.values()].filter((b) => b.kind === kind);
    return {
      kind,
      values: Array.from({ length: 6 }, (_, i) =>
        buckets.reduce((n, b) => n.add(b.values[i]!), zero()).toFixed(),
      ),
      missing: buckets.reduce((n, b) => n + b.missing, 0),
    };
  });
  return {
    asOf,
    aging: [...balances.values()].map((b) => ({
      ...b,
      values: b.values.map((n) => n.toFixed()),
    })),
    totals,
    weeks: weeks.map((w) => ({
      ...w,
      incoming: w.incoming.toFixed(),
      outgoing: w.outgoing.toFixed(),
      net: w.missing ? null : w.incoming.minus(w.outgoing).toFixed(),
    })),
    terms: [...terms.values()].map((t) => ({
      name: t.name,
      actual: t.days / t.count,
      contract: t.contract / t.count,
      count: t.count,
    })),
  };
}
