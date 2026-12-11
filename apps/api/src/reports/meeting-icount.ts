import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import type { CurrenciesService } from '../currencies/currencies.service';
import type { PrismaService } from '../database/prisma.service';
import { parseClientLedgerReport } from '../integrations/icount/icount-client-ledger';
import { icountFinancialState } from '../integrations/icount/icount-document';
import { configurationRevision, mirrorDays, mirrorSelect, reversalDocument } from '../integrations/sync/document-mirror-evidence';
import { localMeetingDay } from './meeting-period';
import type { MeetingClassification } from './meeting-classification.service';
import type { MeetingFact, MeetingWindow } from './meeting-report.types';

export type FiscalSection = 'invoices' | 'receipts';
type FiscalRows = ({ status: 'available'; rows: MeetingFact[] } | { status: 'partial'; coveredThrough: string; rows: MeetingFact[] } |
  { status: 'permission_required' | 'source_disconnected' | 'source_unverified'; rows: null }) &
  { matches?: { receipt: MeetingFact; paymentId: string }[] };

export async function meetingFiscalRows(db: PrismaService, fx: CurrenciesService, actor: AuthUser, window: MeetingWindow,
  scope: MeetingClassification | null): Promise<Record<FiscalSection, FiscalRows>> {
  const tenantId = actor.tenantId;
  const sales = scope !== null && actor.permissions.includes('sales_order.read');
  const finance = scope !== null && actor.permissions.includes('balances.read');
  const unavailable = (status: 'source_disconnected' | 'source_unverified' | 'permission_required') => ({
    invoices: { status: sales ? status : 'permission_required', rows: null } as FiscalRows,
    receipts: { status: finance ? status : 'permission_required', rows: null } as FiscalRows,
  });
  if (!scope || (!sales && !finance)) return unavailable('permission_required');
  const snapshot = await db.$transaction(async tx => {
    const config = await tx.integrationConfig.findUnique({ where: { tenantId_provider: { tenantId, provider: 'icount' } },
      select: { id: true, credentialsJson: true, isActive: true } });
    if (!config?.isActive) return { status: 'source_disconnected' } as const;
    const log = await tx.externalSyncLog.findFirst({ where: { tenantId, provider: 'icount', entityType: 'documents' },
      orderBy: [{ startedAt: 'desc' }, { id: 'desc' }], select: { status: true, finishedAt: true, reportJson: true } });
    const proof = log?.reportJson;
    if (log?.status !== 'done' || !log.finishedAt || !proof || typeof proof !== 'object' || Array.isArray(proof) ||
        proof.version !== 1 || proof.scope !== 'imported_document_mirror' || proof.outcome !== 'matched' ||
        proof.configurationRevision !== configurationRevision(config.id, config.credentialsJson) ||
        typeof proof.fromDate !== 'string' || proof.fromDate > window.from || typeof proof.throughDate !== 'string' || proof.throughDate < window.from ||
        proof.nativeLedgerCompared !== false || typeof proof.sourceCount !== 'number' || proof.localCount !== proof.sourceCount ||
        proof.missingCount !== 0 || proof.unexpectedCount !== 0 || proof.unknownFinancialCount !== 0 || proof.documentMismatchCount !== 0 ||
        !proof.mirrorDays || typeof proof.mirrorDays !== 'object' || Array.isArray(proof.mirrorDays)) return { status: 'source_unverified' } as const;
    const ledger = parseClientLedgerReport(proof.clientLedger);
    if (ledger?.phase !== 'verified' || ledger.outcome !== 'matched' || ledger.clientSetStable !== true ||
        ledger.requestedPeriod.startDate !== proof.fromDate || ledger.requestedPeriod.endDate !== proof.throughDate) return { status: 'source_unverified' } as const;
    const partial = proof.throughDate < window.to;
    const today = localMeetingDay(new Date());
    if (partial && (window.from > today || window.to < today || proof.throughDate > today)) return { status: 'source_unverified' } as const;
    const coveredThrough = partial ? proof.throughDate : window.to;
    const end = new Date(coveredThrough);
    end.setUTCDate(end.getUTCDate() + 1);
    const canReadTrade = finance && actor.permissions.includes('purchase_order.read');
    const docs = await tx.fiscalDocument.findMany({ where: { tenantId, provider: 'icount',
      issuedAt: { gte: new Date(window.from), lt: end } }, select: { ...mirrorSelect, balanceEvents: { where: { tenantId, sourceType: 'fiscal_document', eventType: 'settled',
        tradePayment: { tenantId, direction: 'incoming', record: { tenantId, ...(companyVisibilityWhere(actor).managerUserId !== undefined && { createdByUserId: actor.id }) } },
        ...(!canReadTrade && { id: { in: [] } }) },
        select: { signedAmount: true, currencyCode: true, tradePayment: { select: { id: true, amount: true, currencyCode: true,
          record: { select: { id: true, recordNo: true, customerCompanyId: true, customerCompanyName: true, supplierCompanyId: true, supplierCompanyName: true } } } } } } } });
    const expected = Object.entries(proof.mirrorDays).filter(([date]) => date >= window.from && date <= coveredThrough);
    const actual = mirrorDays(docs);
    if (Object.keys(actual).length !== expected.length || expected.some(([day, digest]) => actual[day] !== digest)) {
      return { status: 'source_unverified' } as const;
    }
    return { status: 'available', docs, coveredThrough, partial } as const;
  }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  if (snapshot.status !== 'available') return unavailable(snapshot.status);

  const invoices: MeetingFact[] = [], receipts: MeetingFact[] = [];
  const matches: { receipt: MeetingFact; paymentId: string }[] = [];
  const own = companyVisibilityWhere(actor).managerUserId !== undefined;
  const rates = await fx.reportRatesToIls([...new Set(snapshot.docs.map(doc => doc.currencyCode))], window.to);
  for (const doc of snapshot.docs) {
    if (doc.status === 'cancelled' || icountFinancialState(doc.rawJson).cancellation === 'cancelled' || reversalDocument(doc.rawJson)) continue;
    const invoice = sales && (doc.docType === 'tax_invoice' || doc.docType === 'credit_note' || doc.docType === 'tax_invoice_receipt');
    const receipt = finance && (doc.docType === 'receipt' || doc.docType === 'tax_invoice_receipt');
    if ((!invoice && !receipt) || (own && (!doc.companyId || !scope.visibleCompany(doc.companyId)))) continue;
    const subject = { id: doc.id, number: doc.docNo, companyIds: [doc.companyId], labels: [doc.companyName] };
    if (scope.excluded(subject)) continue;
    if (doc.status !== 'issued' || icountFinancialState(doc.rawJson).cancellation !== 'active') return unavailable('source_unverified');
    const linkedPayment = doc.balanceEvents.find(event => {
      const payment = event.tradePayment;
      if (!payment || payment.currencyCode !== doc.currencyCode || event.currencyCode !== doc.currencyCode ||
          !payment.amount.eq(doc.totalAmount) || !event.signedAmount.eq(payment.amount.negated())) return false;
      const trade = payment.record;
      return doc.companyId !== null && doc.companyId === trade.customerCompanyId &&
        !scope.excluded({ id: trade.id, number: trade.recordNo, companyIds: [trade.customerCompanyId, trade.supplierCompanyId],
          labels: [trade.customerCompanyName, trade.supplierCompanyName] });
    })?.tradePayment;
    const amount = doc.docType === 'credit_note' ? doc.totalAmount.abs().negated() : doc.totalAmount;
    const party = scope.party(doc.companyId, doc.companyName);
    const date = doc.issuedAt.toISOString().slice(0, 10);
    const rate = rates(doc.currencyCode, date);
    const markers = scope.markers(subject);
    const row: MeetingFact = {
      rowId: doc.id, documentId: doc.id, number: doc.docNo, source: 'fiscal_document', date, dateBasis: 'fiscal_issue_date',
      href: party.id ? '/app/companies/' + party.id + '?tab=documents' : '/app/documents',
      party, currency: doc.currencyCode, amount: amount.toFixed(),
      ilsAmount: rate ? amount.times(rate.rate).toFixed() : null, rate: rate?.rate, rateSource: rate?.source, rateDate: rate?.rateDate,
      rateBasis: !rate ? null : rate.source === 'identity' ? 'identity' : rate.rateDate === date ? 'same_day' : 'prior_day',
      review: markers.review || party.review, uat: markers.uat || party.uat,
      issues: [...(!rate ? ['missing_rate' as const] : []), ...(markers.review || party.review ? ['review' as const] : [])],
      reasons: !rate ? ['ils_rate_unavailable'] : [],
    };
    if (invoice) invoices.push(row);
    if (receipt) {
      receipts.push(row);
      if (linkedPayment) matches.push({ receipt: row, paymentId: linkedPayment.id });
    }
  }
  const view = (allowed: boolean, rows: MeetingFact[]): FiscalRows => {
    if (!allowed) return { status: 'permission_required', rows: null };
    return snapshot.partial ? { status: 'partial', coveredThrough: snapshot.coveredThrough, rows } : { status: 'available', rows };
  };
  return { invoices: view(sales, invoices), receipts: { ...view(finance, receipts), matches } };
}
