import { Prisma } from '@prisma/client';
import { decimal } from './trade-facts';
type Stage = 'rfq' | 'quote' | 'order';
export interface FunnelEvent {
  stage: Stage;
  date: string;
  number: string;
  href: string;
  manager: string;
  company: string;
  companyId: string | null;
  amount: string | null;
  days: number | null;
  loss: string | null;
}
export function funnelAnalytics(
  events: FunnelEvent[],
  by: 'manager' | 'company',
) {
  const stages: Stage[] = ['rfq', 'quote', 'order'];
  const make = () => ({
    count: 0,
    value: new Prisma.Decimal(0),
    known: 0,
    unknown: 0,
    duration: 0,
    timed: 0,
  });
  const groups = new Map<
    string,
    { label: string; stages: Record<Stage, ReturnType<typeof make>> }
  >();
  const totals = { rfq: make(), quote: make(), order: make() };
  function accumulate(s: ReturnType<typeof make>, e: FunnelEvent) {
    s.count++;
    if (e.amount === null) s.unknown++;
    else {
      s.known++;
      s.value = s.value.add(e.amount);
    }
    if (e.days !== null) {
      s.timed++;
      s.duration += e.days;
    }
  }
  for (const e of events) {
    const key = by === 'company' ? (e.companyId ?? e.company) : e.manager;
    const g = groups.get(key) ?? {
      label: by === 'company' ? e.company : e.manager,
      stages: { rfq: make(), quote: make(), order: make() },
    };
    accumulate(g.stages[e.stage], e);
    accumulate(totals[e.stage], e);
    groups.set(key, g);
  }
  const format = (s: ReturnType<typeof make>) => ({
    count: s.count,
    amount: s.known ? s.value.toFixed() : null,
    unknown: s.unknown,
    days: s.timed ? s.duration / s.timed : null,
  });
  const project = (g: typeof totals) =>
    stages.map((stage) => ({ stage, ...format(g[stage]) }));
  return {
    totals: project(totals),
    groups: [...groups].map(([key, g]) => ({
      key,
      label: g.label,
      stages: project(g.stages),
    })),
    lost: events.filter((e) => e.loss !== null),
  };
}
export function sentVersion(
  revisions: Prisma.JsonValue,
  fallbackDate: Date | null,
  total: string,
  currency: string,
  through: string,
) {
  const versions = (Array.isArray(revisions) ? revisions : [])
    .flatMap((r) => {
      if (
        !r ||
        typeof r !== 'object' ||
        Array.isArray(r) ||
        typeof r.sentAt !== 'string'
      )
        return [];
      const at = new Date(r.sentAt);
      if (!Number.isFinite(+at) || at.toISOString().slice(0, 10) > through)
        return [];
      return [
        {
          at,
          amount: decimal(r.totalAmount),
          currency:
            typeof r.currencyCode === 'string' ? r.currencyCode : currency,
        },
      ];
    })
    .sort((a, b) => +a.at - +b.at);
  const current = versions[versions.length - 1];
  if (current)
    return {
      at: versions[0]!.at,
      pricedAt: current.at,
      amount: current.amount,
      currency: current.currency,
    };
  if (!fallbackDate || fallbackDate.toISOString().slice(0, 10) > through)
    return null;
  return {
    at: fallbackDate,
    pricedAt: fallbackDate,
    amount: decimal(total),
    currency,
  };
}
