import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { CurrenciesService } from '../currencies/currencies.service';
import { companyVisibilityWhere } from '../companies/company-visibility';
import type { AuthUser } from '../auth/auth.types';
import { period, type AnalyticsQuery } from './trade-analytics.service';
import { comparisonPeriod } from './trade-dashboard';
import { decimal } from './trade-facts';
import {
  funnelAnalytics,
  sentVersion,
  type FunnelEvent,
} from './funnel-analytics';
const iso = (d: Date) => d.toISOString().slice(0, 10);
@Injectable()
export class FunnelAnalyticsService {
  constructor(
    private readonly db: PrismaService,
    private readonly ctx: TenantContextService,
    private readonly fx: CurrenciesService,
  ) {}
  async read(actor: AuthUser, query: AnalyticsQuery) {
    const tenantId = this.ctx.getTenantId(),
      own = companyVisibilityWhere(actor).managerUserId !== undefined;
    if (
      tenantId !== actor.tenantId ||
      actor.portalCompanyId ||
      actor.portalRole ||
      actor.principalType === 'service' ||
      !actor.permissions.includes('rfq.read') ||
      !actor.permissions.includes('quotation.read') ||
      !actor.permissions.includes('sales_order.read')
    )
      throw new ForbiddenException();
    const { from, to } = period(query),
      by = query.by ?? 'manager';
    if (by !== 'manager' && by !== 'company')
      throw new BadRequestException('Unknown funnel grouping');
    const previous = comparisonPeriod(from, to, 'period');
    const rfqs = await this.db.salesRfq.findMany({
      where: {
        tenantId,
        receivedAt: {
          gte: new Date(previous.from),
          lte: new Date(to + 'T23:59:59.999Z'),
        },
        ...(own ? { requesterCompany: { managerUserId: actor.id } } : {}),
      },
      select: {
        id: true,
        rfqNo: true,
        receivedAt: true,
        requesterCompanyName: true,
        requesterCompanyId: true,
        responsibleUserName: true,
        outcomeType: true,
        lossReason: true,
        updatedAt: true,
      },
    });
    const quotes = await this.db.salesQuotation.findMany({
      where: {
        tenantId,
        OR: [
          { linkedRfqId: { in: rfqs.map((r) => r.id) } },
          { linkedRfqId: null, linkedRfqNo: { in: rfqs.map((r) => r.rfqNo) } },
        ],
        ...(own ? { responsibleUserName: actor.displayName } : {}),
      },
      select: {
        id: true,
        quotationNo: true,
        linkedRfqId: true,
        linkedRfqNo: true,
        sentAt: true,
        documentSentAt: true,
        revisionsJson: true,
        totalAmount: true,
        currencyCode: true,
        status: true,
        updatedAt: true,
      },
    });
    const orders = await this.db.salesOrder.findMany({
      where: {
        tenantId,
        status: { notIn: ['draft', 'cancelled', 'canceled'] },
        OR: [
          { linkedQuotationId: { in: quotes.map((q) => q.id) } },
          {
            linkedQuotationId: null,
            linkedQuotationNo: { in: quotes.map((q) => q.quotationNo) },
          },
        ],
        ...(own ? { responsibleUserId: actor.id } : {}),
      },
      select: {
        id: true,
        orderNo: true,
        currencyCode: true,
        totalAmount: true,
        linkedQuotationId: true,
        linkedQuotationNo: true,
        confirmedAt: true,
      },
    });
    const rates = await this.fx.reportRatesToIls(
      [...new Set([...quotes, ...orders].map((d) => d.currencyCode))],
      to,
    );
    const byId = new Map(rfqs.map((r) => [r.id, r])),
      byNo = new Map(rfqs.map((r) => [r.rfqNo, r])),
      qById = new Map(quotes.map((q) => [q.id, q])),
      qByNo = new Map(quotes.map((q) => [q.quotationNo, q]));
    function build(start: string, end: string) {
      const events: FunnelEvent[] = [],
        sources = new Map<string, FunnelEvent>(),
        sent = new Map<string, Date>();
      const rfqPrices = new Map<string, (string | null)[]>();
      for (const r of rfqs) {
        const date = iso(r.receivedAt);
        if (date < start || date > end) continue;
        const event: FunnelEvent = {
          stage: 'rfq',
          date,
          number: r.rfqNo,
          href: '/app/rfqs/' + r.id,
          manager: r.responsibleUserName,
          company: r.requesterCompanyName,
          companyId: r.requesterCompanyId,
          amount: null,
          days: null,
          loss:
            r.outcomeType === 'lost' && iso(r.updatedAt) <= end
              ? (r.lossReason ?? '')
              : null,
        };
        events.push(event);
        sources.set(r.id, event);
      }
      for (const q of quotes) {
        const r = q.linkedRfqId
          ? byId.get(q.linkedRfqId)
          : byNo.get(q.linkedRfqNo ?? '');
        const base = r && sources.get(r.id);
        if (!base || !r) continue;
        const version = sentVersion(
          q.revisionsJson,
          q.sentAt ?? q.documentSentAt,
          q.totalAmount,
          q.currencyCode,
          end,
        );
        if (!version || version.at < r.receivedAt) continue;
        sent.set(q.id, version.at);
        const fx = rates(version.currency, iso(version.pricedAt)),
          amount =
            fx && version.amount ? version.amount.mul(fx.rate).toFixed() : null;
        events.push({
          ...base,
          stage: 'quote',
          date: iso(version.at),
          number: q.quotationNo,
          href: '/app/quotations/' + q.id,
          amount,
          days: (+version.at - +r.receivedAt) / 86400000,
          loss:
            base.loss !== null
              ? base.loss
              : q.status === 'rejected' && iso(q.updatedAt) <= end
                ? ''
                : null,
        });
        const list = rfqPrices.get(r.id) ?? [];
        list.push(amount);
        rfqPrices.set(r.id, list);
      }
      for (const [id, list] of rfqPrices) {
        if (list.length === 1) sources.get(id)!.amount = list[0] ?? null;
      }
      for (const order of orders) {
        const q = order.linkedQuotationId
          ? qById.get(order.linkedQuotationId)
          : qByNo.get(order.linkedQuotationNo);
        if (!q) continue;
        const at = sent.get(q.id),
          date = order.confirmedAt;
        if (!at || !date || date < at || iso(date) > end) continue;
        const r = q.linkedRfqId
          ? byId.get(q.linkedRfqId)
          : byNo.get(q.linkedRfqNo ?? '');
        const base = r && sources.get(r.id);
        if (!base) continue;
        const fx = rates(order.currencyCode, iso(date)),
          price = decimal(order.totalAmount);
        events.push({
          ...base,
          stage: 'order',
          date: iso(date),
          number: order.orderNo,
          href: '/app/sales-orders/' + order.id,
          amount: fx && price ? price.mul(fx.rate).toFixed() : null,
          days: (+date - +at) / 86400000,
          loss: null,
        });
      }
      return funnelAnalytics(events, by as 'manager' | 'company');
    }
    return {
      from,
      to,
      previousPeriod: previous,
      current: build(from, to),
      prior: build(previous.from, previous.to),
    };
  }
}
