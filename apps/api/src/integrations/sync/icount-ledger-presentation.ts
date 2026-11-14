import type { Prisma } from '@prisma/client';
import type { PrismaService } from '../../database/prisma.service';
import { ICOUNT_LEDGER_LIMITS, parseClientLedgerReport } from '../icount/icount-client-ledger';

export interface AdminLedgerPresentation {
  binding: 'confirmed' | 'unmapped' | 'ambiguous' | 'changed' | 'not_checked';
  companyDisplayName: string | null;
  companyId: string | null;
}

/** Admin read DTO only. Current labels never enter a stored financial receipt/hash. */
export async function presentAdminLedgerLogs<T extends { reportJson: Prisma.JsonValue | null }>(
  db: PrismaService, tenantId: string, rows: T[],
): Promise<T[]> {
  const reports = rows.map((row) => row.reportJson && typeof row.reportJson === 'object' && !Array.isArray(row.reportJson)
    ? parseClientLedgerReport(row.reportJson.clientLedger) : null);
  // Latest rows are first. Older history beyond this single bounded batch stays
  // explicitly unchecked, rather than growing a predicate with 100*200 IDs.
  const ids = [...new Set(reports.flatMap((report) => report?.clients.map((client) => client.sourceClientId) ?? []))].slice(0, ICOUNT_LEDGER_LIMITS.clients);
  const checked = new Set(ids);
  const companies = ids.length ? await db.crmCompany.findMany({
    where: { tenantId, externalSource: 'icount', externalId: { in: ids }, roles: { some: { roleType: 'customer' } } },
    select: { id: true, externalId: true, displayName: true },
  }) : [];
  const bySource = new Map<string, typeof companies>();
  for (const company of companies) {
    if (company.externalId) bySource.set(company.externalId, [...(bySource.get(company.externalId) ?? []), company]);
  }
  return rows.map((row, index) => {
    if (!row.reportJson || typeof row.reportJson !== 'object' || Array.isArray(row.reportJson) || !('clientLedger' in row.reportJson)) return row;
    const report = reports[index];
    const clientLedger = report ? { ...report, clients: report.clients.map((client) => {
      const current = bySource.get(client.sourceClientId) ?? [];
      const [candidate] = current;
      const confirmedCompany = current.length === 1 && candidate && client.mapping === 'mapped' && candidate.id === client.companyId ? candidate : null;
      const binding: AdminLedgerPresentation['binding'] = !checked.has(client.sourceClientId) ? 'not_checked' : current.length > 1 ? 'ambiguous'
        : confirmedCompany ? 'confirmed'
          : current.length || client.companyId ? 'changed' : 'unmapped';
      const presentation: AdminLedgerPresentation = { binding,
        companyDisplayName: binding === 'confirmed' && confirmedCompany ? confirmedCompany.displayName : null,
        companyId: binding === 'confirmed' && confirmedCompany ? confirmedCompany.id : null };
      return { ...client, presentation };
    }) } : null;
    return { ...row, reportJson: { ...row.reportJson, clientLedger } } as unknown as T;
  });
}
