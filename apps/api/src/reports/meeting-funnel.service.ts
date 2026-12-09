import { ForbiddenException, Injectable, ServiceUnavailableException } from '@nestjs/common';
import { isHumanPrincipal, type AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { MeetingClassificationService, type MeetingClassification } from './meeting-classification.service';
import { localMeetingDay } from './meeting-period';
import { meetingFactOrder, meetingTotals } from './meeting-report-totals';
import type { MeetingFact, MeetingPartyView, MeetingWindow } from './meeting-report.types';
import { period } from './trade-analytics.service';
import { decimal } from './trade-facts';
import type { Prisma } from '@prisma/client';

const territories = ['israel', 'abroad', 'unknown_country', 'customer_unspecified'] as const;
const stages = ['rfq', 'quote', 'order'] as const;
type Stage = typeof stages[number];
const source = { rfq: 'rfq', quote: 'quotation', order: 'sales_order' } as const;
const path = { rfq: 'rfqs', quote: 'quotations', order: 'sales-orders' } as const;
const dateBasis = { rfq: 'rfq_received', quote: 'quotation_first_sent', order: 'order_confirmed' } as const;

// The first instant of a Jerusalem date is unambiguous even when midnight repeats or is skipped.
function meetingMidnight(date: string, advanceDays = 0): Date {
  const utc = new Date(date + 'T00:00:00Z');
  utc.setUTCDate(utc.getUTCDate() + advanceDays);
  const target = utc.toISOString().slice(0, 10);
  // In Jerusalem the calendar date starts between the preceding and current UTC midnights.
  let before = utc.getTime() - 86_400_000;
  let onDay = utc.getTime();
  while (onDay - before > 1) {
    const mid = before + Math.floor((onDay - before) / 2);
    if (localMeetingDay(new Date(mid)) < target) before = mid;
    else onDay = mid;
  }
  return new Date(onDay);
}

function revisionInstant(value: string): Date | null {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const day = new Date(value + 'T00:00:00Z');
    return Number.isFinite(+day) && day.toISOString().slice(0, 10) === value ? meetingMidnight(value) : null;
  }
  if (!/(?:Z|[+-]\d{2}:?\d{2})$/i.test(value)) return null;
  const instant = new Date(value);
  return Number.isFinite(+instant) ? instant : null;
}
type Marker = { review: boolean; uat: boolean };
type Money = { amount: string | null; currency: string | null; date: string | null };
interface FunnelItem {
  stage: Stage;
  id: string;
  number: string;
  date: string | null;
  party: MeetingPartyView;
  marker: Marker;
  money: Money;
  basis: string;
  valuationHref?: string;
}
const emptyMoney: Money = { amount: null, currency: null, date: null };
function nativeMoney(value: unknown, code: unknown, date: string | null): Money {
  const currency = typeof code === 'string' && /^[A-Z]{3}$/.test(code.trim()) ? code.trim() : null;
  const embeddedCurrencies = typeof value === 'string' ? value.match(/[A-Z]{3}|[₪$€£]/g) ?? [] : [];
  const symbols: Record<string, string> = { '₪': 'ILS', '$': 'USD', '€': 'EUR', '£': 'GBP' };
  const amount = decimal(value)?.toFixed() ?? null;
  return { currency: embeddedCurrencies.every(token => (symbols[token] ?? token) === currency) ? currency : null, amount, date };
}

interface QuoteEvidence {
  revisionsJson: Prisma.JsonValue;
  currentRevisionNo: number;
  sentAt: Date | null;
  documentSentAt: Date | null;
  totalAmount: string;
  currencyCode: string;
  status: string;
}
function quoteEvidence(q: QuoteEvidence, cutoff: string) {
  const revisions = Array.isArray(q.revisionsJson) ? q.revisionsJson : [];
  const sends = revisions.flatMap(revision => {
    if (!revision || typeof revision !== 'object' || Array.isArray(revision) || typeof revision.sentAt !== 'string') return [];
    const at = revisionInstant(revision.sentAt);
    if (!at) return [];
    return [{ at, money: nativeMoney(revision.totalAmount, revision.currencyCode, localMeetingDay(at)) }];
  }).sort((a, b) => +a.at - +b.at);
  const first = [sends[0]?.at, q.sentAt, q.documentSentAt].filter((at): at is Date => !!at).sort((a, b) => +a - +b)[0];
  if (first && localMeetingDay(first) > cutoff) return null;
  if (!first && !['sent', 'accepted', 'partially_revised'].includes(q.status)) return null;
  const latest = sends.filter(send => localMeetingDay(send.at) <= cutoff).at(-1);
  // The header price of a later editable revision is not evidence of what was sent.
  const legacyMoney = sends.length === 0 && q.currentRevisionNo === 1 && revisions.length <= 1
    ? nativeMoney(q.totalAmount, q.currencyCode, first ? localMeetingDay(first) : null) : emptyMoney;
  return { date: first ? localMeetingDay(first) : null, money: latest?.money ?? legacyMoney };
}

@Injectable()
export class MeetingFunnelService {
  constructor(private readonly db: PrismaService, private readonly ctx: TenantContextService,
    private readonly fx: CurrenciesService, private readonly classifier: MeetingClassificationService) {}

  async read(actor: AuthUser, query: MeetingWindow & { includeUat?: boolean }, supplied?: MeetingClassification) {
    const tenantId = this.ctx.getTenantId();
    if (actor.tenantId !== tenantId || !isHumanPrincipal(actor.principalType) || actor.portalRole || actor.portalCompanyId ||
      actor.roles.some(role => role.startsWith('customer_')) || !(['companies.read', 'rfq.read', 'quotation.read', 'sales_order.read'] as const)
        .every(permission => actor.permissions.includes(permission))) throw new ForbiddenException();
    if (!this.db.connectionEnabled) throw new ServiceUnavailableException('Meeting report database unavailable');
    const { from, to } = period({ from: query.from, to: query.to });
    const includeUat = query.includeUat === true;
    const ctx = supplied ?? await this.classifier.context(actor, includeUat);
    if (ctx.tenantId !== tenantId || ctx.actorId !== actor.id || ctx.includeUat !== includeUat) throw new ForbiddenException();
    const restricted = companyVisibilityWhere(actor).managerUserId !== undefined;
    const start = meetingMidnight(from), next = meetingMidnight(to, 1);
    const [rfqs, quotes, orders] = await Promise.all([
      this.db.salesRfq.findMany({ where: { tenantId, receivedAt: { lt: next },
        ...(restricted ? { requesterCompany: { tenantId, managerUserId: actor.id } } : {}) },
        select: { id: true, rfqNo: true, receivedAt: true, requesterCompanyId: true, requesterCompanyName: true,
          endCustomerCompanyId: true, endCustomerCompanyName: true } }),
      this.db.salesQuotation.findMany({ where: { tenantId, ...(restricted ? { responsibleUserName: actor.displayName } : {}) },
        select: { id: true, quotationNo: true, linkedRfqId: true, linkedRfqNo: true, requesterCompanyId: true, requesterCompanyName: true,
          status: true, currentRevisionNo: true, sentAt: true, documentSentAt: true, currencyCode: true, totalAmount: true, revisionsJson: true } }),
      this.db.salesOrder.findMany({ where: { tenantId, status: { in: ['confirmed', 'in_progress', 'completed', 'partially_sourced', 'fully_sourced', 'partially_fulfilled', 'fulfilled', 'closed'] },
        OR: [{ confirmedAt: { gte: start, lt: next } }, { confirmedAt: null }],
        ...(restricted ? { responsibleUserId: actor.id } : {}) },
        select: { id: true, orderNo: true, companyId: true, customerCompanyName: true, confirmedAt: true, currencyCode: true,
          totalAmount: true, linkedRfqNo: true, linkedQuotationId: true, linkedQuotationNo: true,
          documentaryLink: { select: { tenantId: true, rfqId: true, quotationId: true } } } }),
    ]);
    const byRfqId = new Map(rfqs.map(r => [r.id, r])), byRfqNo = new Map(rfqs.map(r => [r.rfqNo, r]));
    const byQuoteId = new Map(quotes.map(q => [q.id, q])), byQuoteNo = new Map(quotes.map(q => [q.quotationNo, q]));
    type Rfq = typeof rfqs[number];
    const rfqParty = (r: Rfq) => ctx.party(r.requesterCompanyId, r.requesterCompanyName, r.endCustomerCompanyId, r.endCustomerCompanyName);
    const downstreamParty = (id: string | null, name: string, r: Rfq | undefined) =>
      !id && !name.trim() && r ? rfqParty(r) : ctx.party(id, name, r?.endCustomerCompanyId, r?.endCustomerCompanyName);
    const rfqMarker = (r: Rfq) => ctx.markers({ number: r.rfqNo, companyIds: [r.requesterCompanyId, r.endCustomerCompanyId],
      labels: [r.requesterCompanyName, r.endCustomerCompanyId && !ctx.visibleCompany(r.endCustomerCompanyId) ? null : r.endCustomerCompanyName] });
    const quoteParent = (q: typeof quotes[number]) => q.linkedRfqId ? byRfqId.get(q.linkedRfqId) : byRfqNo.get(q.linkedRfqNo ?? '');
    const quoteMarker = (q: typeof quotes[number]) => ctx.markers({ number: q.quotationNo, companyIds: [q.requesterCompanyId], labels: [q.requesterCompanyName] });
    const merge = (...flags: (Marker | undefined)[]): Marker => ({ uat: flags.some(f => f?.uat), review: flags.some(f => f?.review) });
    const inPeriod = (date: string) => date >= from && date <= to;
    const items: FunnelItem[] = [];
    const prices = new Map<string, { money: Money; href: string }[]>();
    for (const q of quotes) {
      const r = quoteParent(q);
      if (restricted && ((q.requesterCompanyId && !ctx.visibleCompany(q.requesterCompanyId)) || ((q.linkedRfqId || q.linkedRfqNo) && !r))) continue;
      const evidence = quoteEvidence(q, to);
      if (!evidence) continue;
      const marker = merge(quoteMarker(q), r && rfqMarker(r));
      if (!includeUat && marker.uat) continue;
      if (r && evidence.date && evidence.date >= localMeetingDay(r.receivedAt)) {
        const list = prices.get(r.id) ?? [];
        list.push({ money: evidence.money, href: '/app/quotations/' + q.id });
        prices.set(r.id, list);
      }
      if (evidence.date && !inPeriod(evidence.date)) continue;
      items.push({ stage: 'quote', id: q.id, number: q.quotationNo, date: evidence.date,
        party: downstreamParty(q.requesterCompanyId, q.requesterCompanyName, r),
        marker, money: evidence.money, basis: 'sent_quotation' });
    }
    for (const r of rfqs) {
      const date = localMeetingDay(r.receivedAt);
      if (!inPeriod(date)) continue;
      const marker = rfqMarker(r);
      if (!includeUat && marker.uat) continue;
      const linked = prices.get(r.id) ?? [];
      const value = linked.length === 1 ? linked[0] : null;
      items.push({ stage: 'rfq', id: r.id, number: r.rfqNo, date, party: rfqParty(r), marker,
        money: value?.money ?? emptyMoney, basis: value ? 'linked_sent_quotation' : linked.length ? 'multiple_sent_quotations' : 'no_sent_quotation',
        valuationHref: value?.href });
    }
    for (const o of orders) {
      if (restricted && o.companyId && !ctx.visibleCompany(o.companyId)) continue;
      const documentary = o.documentaryLink?.tenantId === tenantId ? o.documentaryLink : null;
      const quoteId = o.linkedQuotationId ?? documentary?.quotationId;
      const q = quoteId ? byQuoteId.get(quoteId) : byQuoteNo.get(o.linkedQuotationNo);
      if (restricted && q?.requesterCompanyId && !ctx.visibleCompany(q.requesterCompanyId)) continue;
      const r = (q && quoteParent(q)) ?? (documentary?.rfqId ? byRfqId.get(documentary.rfqId) : byRfqNo.get(o.linkedRfqNo));
      if (restricted && ((quoteId && !q) || (q && (q.linkedRfqId || q.linkedRfqNo) && !quoteParent(q)) ||
        (documentary?.rfqId && !byRfqId.has(documentary.rfqId)))) continue;
      const date = o.confirmedAt ? localMeetingDay(o.confirmedAt) : null;
      const marker = merge(ctx.markers({ number: o.orderNo, companyIds: [o.companyId], labels: [o.customerCompanyName] }), q && quoteMarker(q), r && rfqMarker(r));
      if (!includeUat && marker.uat) continue;
      items.push({ stage: 'order', id: o.id, number: o.orderNo, date, marker, money: nativeMoney(o.totalAmount, o.currencyCode, date),
        party: downstreamParty(o.companyId, o.customerCompanyName, r), basis: 'order_total' });
    }
    const rates = await this.fx.reportRatesToIls([...new Set(items.flatMap(i => i.money.currency ? [i.money.currency] : []))], to);
    const facts = items.map(i => {
      const { amount, currency } = i.money;
      const fx = amount !== null && currency && i.money.date ? rates(currency, i.money.date) : null;
      const issues: MeetingFact['issues'] = [];
      if (!i.date) issues.push('missing_date');
      if (amount === null) issues.push('missing_amount');
      if (amount !== null && !currency) issues.push('missing_currency');
      if (amount !== null && currency && i.money.date && !fx) issues.push('missing_rate');
      if (i.marker.review || i.party.review) issues.push('review');
      return {
        stage: i.stage, source: source[i.stage], rowId: source[i.stage] + ':' + i.id, documentId: i.id,
        number: i.number, href: '/app/' + path[i.stage] + '/' + i.id, date: i.date, dateBasis: dateBasis[i.stage],
        party: i.party, uat: i.marker.uat, review: issues.includes('review'), issues, currency, amount,
        ilsAmount: fx && amount !== null ? decimal(amount)!.mul(fx.rate).toFixed() : null,
        rate: fx?.rate ?? null, rateDate: fx?.rateDate ?? null, rateSource: fx?.source ?? null,
        rateBasis: !fx ? null : currency === 'ILS' ? 'identity' as const : fx.rateDate === i.money.date ? 'same_day' as const : 'prior_day' as const,
        amountBasis: i.basis, valuationDate: i.money.date, valuationHref: i.valuationHref ?? null, reasons: [i.basis],
      } satisfies MeetingFact & { stage: Stage; amountBasis: string; valuationDate: string | null; valuationHref: string | null };
    }).sort(meetingFactOrder);
    const rows = facts.filter(fact => fact.date !== null);
    return { rows, unallocated: facts.filter(fact => fact.date === null),
      summary: { status: 'available' as const, stages: stages.map(stage => {
        const stageRows = rows.filter(row => row.stage === stage);
        return { stage, ...meetingTotals(stageRows), groups: territories.map(territory => ({
          territory, ...meetingTotals(stageRows.filter(row => row.party.territory === territory)),
        })) };
      }) } };
  }
}
