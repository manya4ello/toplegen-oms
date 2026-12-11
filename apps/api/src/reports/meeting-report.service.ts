import { BadRequestException, ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { MeetingClassificationService, type MeetingClassification } from './meeting-classification.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { meetingFiscalRows } from './meeting-icount';
import { meetingTradeReceipts } from './meeting-payments';
import { MeetingFunnelService } from './meeting-funnel.service';
import { meetingPeriod, MEETING_TIME_ZONE } from './meeting-period';
import { meetingFactOrder, meetingGroupedSummary, meetingTotals } from './meeting-report-totals';
import type { MeetingFact, MeetingIssue, MeetingSection, MeetingWindow } from './meeting-report.types';
import { MeetingShipmentsService } from './meeting-shipments.service';
import { TradeAnalyticsService, type AnalyticsQuery, type TradeFact } from './trade-analytics.service';
import type { TradeDocument } from './trade-facts';

const denied = { status: 'permission_required' } as const;
const sectionPermissions: Record<MeetingSection, PermissionCode[]> = {
  shipments: ['companies.read', 'shipment.read', 'sales_order.read'],
  invoices: ['companies.read', 'sales_order.read'],
  receipts: ['companies.read', 'balances.read'],
  tradeReceipts: ['companies.read', 'purchase_order.read', 'balances.read'],
  purchases: ['companies.read', 'purchase_order.read', 'pricing.cost.read'],
  funnel: ['companies.read', 'rfq.read', 'quotation.read', 'sales_order.read'],
};
const includes = (actor: AuthUser, permissions: PermissionCode[]) => permissions.every(permission => actor.permissions.includes(permission));
const documentSubject = (doc: TradeDocument) => ({
  id: doc.id, number: doc.number, labels: doc.partyLabels ?? [doc.company],
  companyIds: doc.involvedCompanyIds ?? (doc.companyId ? [doc.companyId] : []),
});
function fiscalState(data: Awaited<ReturnType<typeof meetingFiscalRows>>['receipts']) {
  return data.status === 'partial' ? { status: data.status, coveredThrough: data.coveredThrough } : { status: data.status };
}
function fiscalSummary(data: Awaited<ReturnType<typeof meetingFiscalRows>>['receipts'], undated = false) {
  if (!data.rows) return { status: data.status };
  const summary = meetingGroupedSummary(undated ? [] : data.rows);
  if (data.status === 'partial' && summary.status === 'available') return { ...summary, status: 'partial' as const, coveredThrough: data.coveredThrough };
  return summary;
}
function receiptReconciliation(receipts: Awaited<ReturnType<typeof meetingFiscalRows>>['receipts'], native: MeetingFact[] | null) {
  if (!native) return denied;
  if (!receipts.rows) return { status: receipts.status };
  const matches = receipts.matches ?? [];
  const matchedDocs = new Set(matches.map(match => match.receipt.documentId));
  const matchedPayments = new Set(matches.map(match => match.paymentId));
  const additional = receipts.rows.filter(row => !matchedDocs.has(row.documentId));
  const through = receipts.status === 'partial' ? receipts.coveredThrough : null;
  const payments = native.filter(row => !through || (row.date !== null && row.date <= through));
  const unresolved = additional.length > 0 && payments.some(row => !matchedPayments.has(row.documentId));
  return {
    ...fiscalState(receipts),
    linked: meetingTotals(matches.map(match => match.receipt)), additional: meetingTotals(additional),
    combined: unresolved ? null : meetingTotals([...additional, ...payments]),
    overlapStatus: unresolved ? 'unresolved' as const : 'reconciled' as const,
  };
}
function undatedSummary(rows: MeetingFact[] | null) {
  // An unassigned window has no amount total. Its rows still show recorded original amounts.
  return meetingGroupedSummary(rows?.map(row => ({ ...row, amount: null, ilsAmount: null })) ?? null);
}

@Injectable()
export class MeetingReportService {
  constructor(
    private readonly db: PrismaService,
    private readonly context: TenantContextService,
    private readonly classification: MeetingClassificationService,
    private readonly shipments: MeetingShipmentsService,
    private readonly trade: TradeAnalyticsService,
    private readonly funnel: MeetingFunnelService,
    private readonly fx: CurrenciesService,
  ) {}

  async read(actor: AuthUser, query: AnalyticsQuery) {
    return (await this.bundle(actor, query)).report;
  }

  async bundle(actor: AuthUser, query: AnalyticsQuery) {
    this.authorize(actor);
    const selected = meetingPeriod(query);
    const { period, anchor, includeUat } = selected;
    const scope = actor.permissions.includes('companies.read') ? await this.classification.context(actor, includeUat) : null;
    const [current, previous, undatedShipments] = await Promise.all([
      this.window(actor, selected.current, scope, includeUat),
      this.window(actor, selected.previous, scope, includeUat),
      scope && includes(actor, sectionPermissions.shipments) ? this.shipments.undated(actor, scope) : null,
    ]);
    const unallocated = {
      tradeReceipts: current.tradeReceipts ? [] : null, invoices: null, receipts: null,
      shipments: undatedShipments,
      purchases: current.purchases?.undated ?? null,
      funnel: current.funnel?.unallocated ?? null,
    };
    const windowView = (window: MeetingWindow, data: Awaited<ReturnType<MeetingReportService['window']>>) => ({
      ...window, invoices: fiscalSummary(data.fiscal.invoices), receipts: fiscalSummary(data.fiscal.receipts),
      receiptReconciliation: receiptReconciliation(data.fiscal.receipts, data.tradeReceipts),
      tradeReceipts: meetingGroupedSummary(data.tradeReceipts),
      shipments: meetingGroupedSummary(data.shipments),
      purchases: meetingGroupedSummary(data.purchases?.rows ?? null),
      funnel: data.funnel?.summary ?? denied,
    });
    return {
      report: {
        period, anchor, includeUat, timeZone: MEETING_TIME_ZONE,
        current: windowView(selected.current, current), previous: windowView(selected.previous, previous),
        unallocated: { invoices: fiscalSummary(current.fiscal.invoices, true), receipts: fiscalSummary(current.fiscal.receipts, true), tradeReceipts: undatedSummary(unallocated.tradeReceipts), shipments: undatedSummary(unallocated.shipments), purchases: undatedSummary(unallocated.purchases), funnel: undatedSummary(unallocated.funnel) },
        invoices: fiscalState(current.fiscal.invoices), receipts: fiscalState(current.fiscal.receipts),
        companiesWithoutCountry: scope
          ? { status: 'available' as const, total: scope.companiesWithoutCountry.length, rows: scope.companiesWithoutCountry }
          : { ...denied, total: 0, rows: [] },
        coverageSources: { legacyDirectTradeShipments: includes(actor, ['purchase_order.read', ...sectionPermissions.shipments]) ? 'unverified_dispatch_date' as const : 'permission_required' as const },
      },
      linkedReceiptRows: { current: current.fiscal.receipts.matches ?? [], previous: previous.fiscal.receipts.matches ?? [] },
      rows: {
        current: { invoices: current.fiscal.invoices.rows, receipts: current.fiscal.receipts.rows, tradeReceipts: current.tradeReceipts, shipments: current.shipments, purchases: current.purchases?.rows ?? null, funnel: current.funnel?.rows ?? null },
        previous: { invoices: previous.fiscal.invoices.rows, receipts: previous.fiscal.receipts.rows, tradeReceipts: previous.tradeReceipts, shipments: previous.shipments, purchases: previous.purchases?.rows ?? null, funnel: previous.funnel?.rows ?? null },
        unallocated,
      },
    };
  }

  async readRows(actor: AuthUser, query: AnalyticsQuery) {
    this.authorize(actor);
    const selected = meetingPeriod(query);
    const { section, issue, stage } = query;
    const comparison = query.comparison ?? 'current';
    const offset = Number(query.offset ?? 0);
    const limit = Number(query.limit ?? 50);
    if (section !== 'shipments' && section !== 'purchases' && section !== 'funnel' && section !== 'tradeReceipts' && section !== 'invoices' && section !== 'receipts') throw new BadRequestException('Invalid meeting section');
    if (comparison !== 'current' && comparison !== 'previous' && comparison !== 'unallocated') throw new BadRequestException('Invalid meeting comparison');
    if (issue && !['missing_date', 'missing_amount', 'missing_currency', 'missing_rate', 'review'].includes(issue)) throw new BadRequestException('Invalid meeting issue');
    if (stage !== undefined && (section !== 'funnel' || !['rfq', 'quote', 'order'].includes(stage))) {
      throw new BadRequestException('Invalid meeting funnel stage');
    }
    if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 200) throw new BadRequestException('Invalid meeting page');
    if (!includes(actor, sectionPermissions[section])) return { ...denied, total: 0, offset, limit, rows: [] };
    const scope = await this.classification.context(actor, selected.includeUat);
    const window = comparison === 'previous' ? selected.previous : selected.current;
    let rows: MeetingFact[];
    let coverage: { status: 'available' } | { status: 'partial'; coveredThrough: string } = { status: 'available' };
    if (section === 'invoices' || section === 'receipts') {
      const fiscal = (await meetingFiscalRows(this.db, this.fx, actor, window, scope))[section];
      if (!fiscal.rows) return { status: fiscal.status, total: 0, offset, limit, rows: [] };
      if (fiscal.status === 'partial') coverage = { status: 'partial', coveredThrough: fiscal.coveredThrough };
      rows = comparison === 'unallocated' ? [] : fiscal.rows;
    } else rows = await this.rowsFor(actor, section, comparison === 'unallocated', window, scope, selected.includeUat);
    const filtered = rows.filter(row => (!stage || row.stage === stage) && (!issue || row.issues.includes(issue as MeetingIssue)))
      .sort(meetingFactOrder);
    return { ...coverage, total: filtered.length, offset, limit, rows: filtered.slice(offset, offset + limit) };
  }

  private async rowsFor(actor: AuthUser, section: MeetingSection, undated: boolean, window: MeetingWindow, scope: MeetingClassification, includeUat: boolean) {
    if (section === 'tradeReceipts') return undated ? [] : meetingTradeReceipts(this.db, this.fx, actor, window, scope);
    if (section === 'shipments') return undated ? this.shipments.undated(actor, scope) : this.shipments.read(actor, window, scope);
    if (section === 'purchases') {
      const result = await this.purchases(actor, window, scope);
      return undated ? result.undated : result.rows;
    }
    const result = await this.funnel.read(actor, { ...window, includeUat }, scope);
    return undated ? result.unallocated : result.rows;
  }

  private async window(actor: AuthUser, window: MeetingWindow, scope: MeetingClassification | null, includeUat: boolean) {
    const [shipments, purchases, funnel, tradeReceipts, fiscal] = await Promise.all([
      scope && includes(actor, sectionPermissions.shipments) ? this.shipments.read(actor, window, scope) : null,
      scope && includes(actor, sectionPermissions.purchases) ? this.purchases(actor, window, scope) : null,
      scope && includes(actor, sectionPermissions.funnel) ? this.funnel.read(actor, { ...window, includeUat }, scope) : null,
      scope && includes(actor, sectionPermissions.tradeReceipts) ? meetingTradeReceipts(this.db, this.fx, actor, window, scope) : null,
      meetingFiscalRows(this.db, this.fx, actor, window, scope),
    ]);
    return { shipments, purchases, funnel, tradeReceipts, fiscal };
  }

  private async purchases(actor: AuthUser, window: MeetingWindow, scope: MeetingClassification): Promise<{ rows: MeetingFact[]; undated: MeetingFact[] }> {
    const result = await this.trade.facts(actor, 'purchases', window, {
      eligible: doc => !scope.excluded(documentSubject(doc)),
      includeUndatedDocuments: true, includeSelectedDocuments: true,
    });
    const documents = new Map((result.selectedDocuments ?? []).map(doc => [`${doc.source}:${doc.id}`, doc]));
    const rows = result.rows.map((fact, index) => this.purchaseFact(fact, index, documents.get(`${fact.source}:${fact.documentId}`), scope));
    const undated = (result.undatedDocuments ?? []).map((doc): MeetingFact => {
      const source = doc.source === 'TRD' ? 'direct_trade' : 'purchase_order';
      const party = scope.party(doc.companyId, doc.company);
      const markers = scope.markers(documentSubject(doc));
      return {
        rowId: doc.id, documentId: doc.id, number: doc.number, source,
        href: `/app/${source === 'direct_trade' ? 'trade-records' : 'purchase-orders'}/${doc.id}`,
        date: null, party, currency: doc.currency || null, amount: doc.total, ilsAmount: null,
        review: true, uat: markers.uat || party.uat,
        issues: ['missing_date', ...(doc.total === null && doc.lines.every(line => line.amount === null) ? ['missing_amount' as const] : []), 'review'],
        reasons: ['purchase_date_missing'],
      };
    });
    return { rows, undated };
  }

  private purchaseFact(fact: TradeFact, index: number, doc: TradeDocument | undefined, scope: MeetingClassification): MeetingFact {
    const party = scope.party(fact.companyId, fact.company);
    const markers = scope.markers(doc ? documentSubject(doc) : { id: fact.documentId, number: fact.number, companyIds: fact.companyId ? [fact.companyId] : [] });
    const review = party.review || markers.review || fact.possibleDuplicate || doc?.reviewStatus === 'needs_follow_up';
    const currency = /^[A-Z]{3}$/.test(fact.currency) ? fact.currency : null;
    const issues: MeetingFact['issues'] = [];
    const reasons: string[] = [];
    if (fact.amount === null) {
      issues.push('missing_amount');
      reasons.push(fact.source === 'TRD' ? 'direct_trade_purchase_amount_missing' : 'purchase_order_line_amount_missing');
    } else if (!currency) {
      issues.push('missing_currency');
      reasons.push('purchase_currency_missing');
    } else if (fact.rate === null) {
      issues.push('missing_rate');
      reasons.push('ils_rate_unavailable');
    }
    if (review) {
      issues.push('review');
      reasons.push(fact.possibleDuplicate ? 'possible_purchase_duplicate' : 'needs_review');
    }
    const fx = fact as TradeFact & { rateBasis?: MeetingFact['rateBasis']; rateSource?: string | null };
    return { rowId: `${fact.documentId}:${index}`, documentId: fact.documentId, number: fact.number, href: fact.href,
      source: fact.source === 'TRD' ? 'direct_trade' : 'purchase_order', date: fact.date, dateBasis: fact.dateSource,
      party, quantity: fact.quantity, uom: fact.uom, currency, amount: fact.amount,
      ilsAmount: currency ? fact.baseAmount : null, rate: currency ? fact.rate : null, rateDate: currency ? fact.rateDate : null, rateBasis: currency ? fx.rateBasis : null, rateSource: currency ? fx.rateSource : null,
      review, uat: party.uat || markers.uat, issues, reasons };
  }

  private authorize(actor: AuthUser) {
    if (!actor || actor.tenantId !== this.context.getTenantId() || (actor.principalType ?? 'human') !== 'human' ||
        actor.portalCompanyId || actor.portalRole || actor.roles.some(role => role.startsWith('customer_')) ||
        !actor.permissions.includes('dashboard.read')) throw new ForbiddenException();
    if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Meeting report database unavailable');
  }
}
