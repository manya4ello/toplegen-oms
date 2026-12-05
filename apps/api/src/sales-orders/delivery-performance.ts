import { Prisma } from '@prisma/client';

export type CommitmentLine = {
  id: string;
  productId: string | null;
  description: string;
  quantity: string;
  uom: string;
  releaseCriteria: string | null;
};
export type PromiseVersion = {
  revision: number;
  agreedOn: string;
  dueDate: string;
  timeZone: string;
  recordedAt: Date;
  lines: CommitmentLine[];
};
type Evidence = {
  orderLineId: string;
  productId: string;
  uom: string;
  quantity: Prisma.Decimal;
  receivedOn: string;
};
export type PerformanceOutcome = 'on_time' | 'missed' | 'unknown';

export function calendarDay(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const value = (type: string) => parts.find((part) => part.type === type)?.value;
  return [value('year'), value('month'), value('day')].join('-');
}

/** A change entered after the governing deadline cannot move a missed order out of its period. */
export function governingPromise(
  versions: (Omit<PromiseVersion, 'dueDate' | 'timeZone'> & {
    dueDate: string | null;
    timeZone: string | null;
  })[],
  asOf: Date,
) {
  let governing: PromiseVersion | undefined;
  for (const candidate of versions) {
    if (candidate.recordedAt > asOf) continue;
    if (governing && calendarDay(candidate.recordedAt, governing.timeZone) > governing.dueDate) continue;
    governing =
      candidate.dueDate && candidate.timeZone
        ? { ...candidate, dueDate: candidate.dueDate, timeZone: candidate.timeZone }
        : undefined;
  }
  return governing;
}

export function deliveryOutcome(
  commitment: PromiseVersion,
  evidence: Evidence[],
  knownUndispatched: boolean,
): PerformanceOutcome {
  if (!commitment.lines.length || commitment.agreedOn > commitment.dueDate) return 'unknown';
  if (evidence.some((proof) => proof.receivedOn < commitment.agreedOn)) return 'unknown';
  let allOnTime = true;
  const byLine = new Map<string, { onTime: Prisma.Decimal; late: Prisma.Decimal }>();
  for (const proof of evidence) {
    const key = JSON.stringify([proof.orderLineId, proof.productId, proof.uom]);
    const totals = byLine.get(key) ?? { onTime: new Prisma.Decimal(0), late: new Prisma.Decimal(0) };
    if (proof.receivedOn <= commitment.dueDate) totals.onTime = totals.onTime.add(proof.quantity);
    else totals.late = totals.late.add(proof.quantity);
    byLine.set(key, totals);
  }
  let missed = false;
  for (const line of commitment.lines) {
    const totals = byLine.get(JSON.stringify([line.id, line.productId, line.uom]));
    const required = new Prisma.Decimal(line.quantity);
    if (totals && totals.onTime.add(totals.late).gt(required)) return 'unknown';
    if (totals?.onTime.gte(required)) continue;
    allOnTime = false;
    if (totals?.late.gt(0)) missed = true;
  }
  if (allOnTime) return 'on_time';
  return missed || (knownUndispatched && !evidence.length) ? 'missed' : 'unknown';
}

export function deliveryIndicators(outcomes: PerformanceOutcome[]) {
  const n = outcomes.length;
  const p = outcomes.filter((value) => value === 'on_time').length;
  const f = outcomes.filter((value) => value === 'missed').length;
  const u = n - p - f;
  const pct = (count: number) => (n ? (100 * count) / n : null);
  return {
    n,
    p,
    f,
    u,
    otifPct: u ? null : pct(p),
    lowerPct: pct(p),
    upperPct: pct(p + u),
    coveragePct: pct(p + f),
  };
}
