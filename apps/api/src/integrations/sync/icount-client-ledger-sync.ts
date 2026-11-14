import type { PrismaService } from '../../database/prisma.service';
import type { ICountClient, ICountSession } from '../icount/icount.client';
import { ICOUNT_LEDGER_LIMITS, LedgerClientLimitError, incompleteLedgerSummary, newClientLedgerReport, sealLedgerSummary, validateClientLedger,
  type ClientLedgerReport, type LedgerSummary } from '../icount/icount-client-ledger';

export function ledgerFailureCode(error: unknown): string {
  const message = error instanceof Error ? error.message : '';
  return /^ICOUNT_LEDGER_[A-Z_]{1,60}$/.test(message) ? message : 'ICOUNT_LEDGER_FETCH_FAILED';
}

async function readWithinDeadline<T>(read: () => Promise<T>, deadline: number): Promise<T> {
  if (Date.now() >= deadline) throw new Error('ICOUNT_LEDGER_DEADLINE');
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    // Reads have no side effects; a timed-out DB read cannot resume this collector
    // or issue later provider calls. The underlying Prisma read may finish later.
    return await Promise.race([read(), new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new Error('ICOUNT_LEDGER_DEADLINE')), Math.max(1, deadline - Date.now()));
    })]);
  } finally { if (timer) clearTimeout(timer); }
}

/** Read-only external statements; no CRM, document or native accounting writes. */
export async function collectClientLedger(db: PrismaService, client: ICountClient, session: ICountSession,
  tenantId: string, startDate: string, endDate: string): Promise<ClientLedgerReport> {
  const report = newClientLedgerReport(startDate, endDate);
  const budget = { deadline: Date.now() + ICOUNT_LEDGER_LIMITS.durationMs, requests: 0 };
  const reason = (value: string) => { if (!report.reasons.includes(value) && report.reasons.length < 10) report.reasons.push(value); };
  try {
    const ids = await client.getLedgerClientIds(session, budget);
    report.sourceClientCount = ids.length;
    const companies = await readWithinDeadline(() => db.crmCompany.findMany({ where: { tenantId, externalSource: 'icount', externalId: { in: ids } },
      select: { id: true, externalId: true, roles: { select: { roleType: true } } } }), budget.deadline);
    for (const id of ids) {
      if (Date.now() >= budget.deadline) { reason('ICOUNT_LEDGER_DEADLINE'); break; }
      const from = new Date().toISOString();
      report.attemptedCount++;
      const exact = companies.filter((company) => company.externalId === id);
      const customers = exact.filter((company) => company.roles.some((role) => role.roleType === 'customer'));
      const [customer] = customers;
      const uniqueCustomer = customers.length === 1 ? customer : undefined;
      const mapping = uniqueCustomer ? 'mapped' : customers.length > 1 ? 'ambiguous' : exact.length ? 'not_customer' : 'unmapped';
      const companyId = uniqueCustomer?.id ?? null;
      let summary: LedgerSummary;
      try {
        const raw = await client.getClientLedger(session, id, startDate, endDate, budget);
        const validated = validateClientLedger(raw, id, startDate, endDate, from);
        summary = validated.summary;
        if (report.entriesValidated + (summary.entryCount ?? 0) > ICOUNT_LEDGER_LIMITS.entries) throw new Error('ICOUNT_LEDGER_RUN_ENTRY_LIMIT');
        report.entriesValidated += summary.entryCount ?? 0;
        summary.mapping = mapping;
        summary.companyId = companyId;
        if (summary.mapping !== 'mapped') {
          summary.reasons.push(`ICOUNT_LEDGER_MAPPING_${summary.mapping.toUpperCase()}`);
          if (summary.outcome !== 'mismatch') summary.outcome = 'incomplete';
        }
        if (validated.documents.length) {
          const local = await readWithinDeadline(() => db.fiscalDocument.findMany({
            where: { tenantId, provider: 'icount', docNo: { in: [...new Set(validated.documents.map((doc) => doc.docNo))] } },
            select: { companyId: true, rawJson: true },
          }), budget.deadline);
          for (const doc of validated.documents) {
            const matches = local.filter((entry) => {
              const wrapper = entry.rawJson && typeof entry.rawJson === 'object' && !Array.isArray(entry.rawJson) ? entry.rawJson : {};
              const source = 'sourceData' in wrapper && wrapper.sourceData && typeof wrapper.sourceData === 'object' && !Array.isArray(wrapper.sourceData)
                ? wrapper.sourceData as Record<string, unknown> : wrapper as Record<string, unknown>;
              return String(source.client_id) === id && source.doctype === doc.docType && String(source.docnum) === doc.docNo &&
                entry.companyId === summary.companyId && summary.mapping === 'mapped';
            });
            if (!matches.length) summary.documentReferences.missing++;
            else if (matches.length > 1) summary.documentReferences.ambiguous++;
          }
          if (summary.documentReferences.missing || summary.documentReferences.ambiguous) {
            summary.reasons.push('ICOUNT_LEDGER_DOCUMENT_COVERAGE');
            if (summary.outcome !== 'mismatch') summary.outcome = 'incomplete';
          }
        }
        summary = sealLedgerSummary(summary);
      } catch (error) {
        const code = ledgerFailureCode(error);
        summary = incompleteLedgerSummary(id, from, code);
        summary.mapping = mapping; summary.companyId = companyId;
        summary = sealLedgerSummary(summary);
        reason(code);
      }
      report.clients.push(summary);
      if (Buffer.byteLength(JSON.stringify(report)) > ICOUNT_LEDGER_LIMITS.reportBytes) {
        // Keep exact mismatch counts, explicitly omit display details before failing the whole supported profile.
        for (const item of report.clients) {
          item.detailsOmitted += item.differences.length; item.differences = [];
          Object.assign(item, sealLedgerSummary(item));
        }
        if (Buffer.byteLength(JSON.stringify(report)) > ICOUNT_LEDGER_LIMITS.reportBytes) {
          report.clients.pop(); reason('ICOUNT_LEDGER_REPORT_LIMIT'); break;
        }
      }
      if (summary.reasons.some((code) => ['ICOUNT_LEDGER_RUN_ENTRY_LIMIT', 'ICOUNT_LEDGER_DEADLINE', 'ICOUNT_LEDGER_REQUEST_LIMIT'].includes(code))) break;
    }
    const after = await client.getLedgerClientIds(session, budget);
    report.clientSetStable = JSON.stringify(ids) === JSON.stringify(after);
    if (!report.clientSetStable) reason('ICOUNT_LEDGER_CLIENT_DRIFT');
  } catch (error) {
    if (error instanceof LedgerClientLimitError) report.sourceClientCount = error.sourceClientCount;
    reason(ledgerFailureCode(error));
  }
  report.notAttemptedCount = report.sourceClientCount === null ? null : Math.max(0, report.sourceClientCount - report.attemptedCount);
  report.requestsUsed = budget.requests;
  report.retrievedThrough = new Date().toISOString();
  const incomplete = report.reasons.length || report.notAttemptedCount !== 0 || report.sourceClientCount !== report.clients.length ||
    report.clientSetStable !== true || report.clients.some((summary) => summary.outcome === 'incomplete');
  report.outcome = incomplete ? 'incomplete' : report.clients.some((summary) => summary.outcome === 'mismatch') ? 'mismatch' : 'matched';
  return report;
}
