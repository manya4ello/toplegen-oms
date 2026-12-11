import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import type { CurrenciesService } from '../currencies/currencies.service';
import type { PrismaService } from '../database/prisma.service';
import type { MeetingClassification } from './meeting-classification.service';
import type { MeetingFact, MeetingWindow } from './meeting-report.types';

export async function meetingTradeReceipts(
  db: PrismaService, fx: CurrenciesService, actor: AuthUser, window: MeetingWindow, scope: MeetingClassification,
): Promise<MeetingFact[]> {
  const tenantId = actor.tenantId;
  const own = companyVisibilityWhere(actor).managerUserId !== undefined;
  // A payment remains one receipt whether unallocated or linked to a balance event.
  const payments = await db.procDirectTradePayment.findMany({
    where: { tenantId, direction: 'incoming', paymentDate: { gte: new Date(window.from), lte: new Date(window.to) },
      record: { tenantId, ...(own && { createdByUserId: actor.id }) } },
    select: { id: true, paymentDate: true, currencyCode: true, amount: true,
      record: { select: { id: true, recordNo: true, status: true, customerCompanyId: true, customerCompanyName: true,
        supplierCompanyId: true, supplierCompanyName: true } } },
  });
  const rateFor = await fx.reportRatesToIls([...new Set(payments.map(p => p.currencyCode))], window.to);
  const rows: MeetingFact[] = [];
  for (const payment of payments) {
    const trade = payment.record;
    const subject = { id: trade.id, number: trade.recordNo, labels: [trade.customerCompanyName, trade.supplierCompanyName],
      companyIds: [trade.customerCompanyId, trade.supplierCompanyId] };
    if (scope.excluded(subject)) continue;
    const markers = scope.markers(subject);
    const party = scope.party(trade.customerCompanyId, trade.customerCompanyName);
    const review = markers.review || party.review || trade.status !== 'recorded';
    const date = payment.paymentDate.toISOString().slice(0, 10);
    const rate = rateFor(payment.currencyCode, date);
    rows.push({
      rowId: payment.id, documentId: payment.id, number: trade.recordNo, href: '/app/trade-records/' + trade.id,
      source: 'direct_trade_payment', date, dateBasis: 'recorded_payment_date', party,
      amount: payment.amount.toFixed(), currency: payment.currencyCode,
      ilsAmount: rate ? new Prisma.Decimal(payment.amount).times(rate.rate).toFixed() : null,
      rate: rate?.rate, rateDate: rate?.rateDate, rateSource: rate?.source,
      rateBasis: !rate ? null : rate.source === 'identity' ? 'identity' : rate.rateDate === date ? 'same_day' : 'prior_day',
      review, uat: markers.uat || party.uat,
      issues: [...(!rate ? ['missing_rate' as const] : []), ...(review ? ['review' as const] : [])],
      reasons: [...(!rate ? ['ils_rate_unavailable'] : []), ...(review ? ['needs_review'] : [])],
    });
  }
  return rows;
}
