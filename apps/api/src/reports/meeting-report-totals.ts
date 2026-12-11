import { Prisma } from '@prisma/client';
import type { MeetingFact, MeetingGroup, MeetingSectionSummary, MeetingTotals } from './meeting-report.types';

export function meetingFactOrder(a: MeetingFact, b: MeetingFact) {
  return (b.date ?? '').localeCompare(a.date ?? '') || a.number.localeCompare(b.number) || a.rowId.localeCompare(b.rowId);
}

export function meetingTotals(rows: readonly MeetingFact[]): MeetingTotals {
  const native = new Map<string, Prisma.Decimal>();
  let ils: Prisma.Decimal | null = null;
  const coverage: MeetingTotals['coverage'] = { missingDate: 0, missingAmount: 0, missingCurrency: 0, missingRate: 0, review: 0 };
  for (const row of rows) {
    if (row.amount !== null && row.currency) native.set(row.currency, (native.get(row.currency) ?? new Prisma.Decimal(0)).add(row.amount));
    if (row.ilsAmount !== null) ils = (ils ?? new Prisma.Decimal(0)).add(row.ilsAmount);
    if (row.issues.includes('missing_date')) coverage.missingDate++;
    if (row.issues.includes('missing_amount')) coverage.missingAmount++;
    if (row.issues.includes('missing_currency')) coverage.missingCurrency++;
    if (row.issues.includes('missing_rate')) coverage.missingRate++;
    if (row.issues.includes('review')) coverage.review++;
  }
  return {
    documentCount: new Set(rows.map(row => `${row.source}:${row.documentId}`)).size,
    rowCount: rows.length,
    currencies: [...native].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amount]) => ({ currency, amount: amount.toFixed() })),
    ilsAmount: ils?.toFixed() ?? null,
    coverage,
  };
}

export function meetingGroupedSummary(rows: readonly MeetingFact[] | null): MeetingSectionSummary {
  if (!rows) return { status: 'permission_required' };
  const grouped = new Map<string, MeetingFact[]>();
  for (const row of rows) {
    const key = JSON.stringify([row.party.countryCode, row.party.id, row.party.id ? null : row.party.name, row.party.territory]);
    const group = grouped.get(key);
    if (group) group.push(row);
    else grouped.set(key, [row]);
  }
  const groups: MeetingGroup[] = [...grouped].map(([key, facts]) => {
    const party = facts[0]!.party;
    return { key, name: party.name, companyId: party.id, countryCode: party.countryCode, territory: party.territory, ...meetingTotals(facts) };
  });
  groups.sort((a, b) => (a.countryCode ?? '').localeCompare(b.countryCode ?? '') || (a.name ?? '').localeCompare(b.name ?? '') || a.key.localeCompare(b.key));
  const territories = (['israel', 'abroad', 'unknown_country', 'customer_unspecified'] as const).map(territory => ({
    territory, ...meetingTotals(rows.filter(row => row.party.territory === territory)),
  }));
  return { status: 'available', ...meetingTotals(rows), territories, groups };
}
