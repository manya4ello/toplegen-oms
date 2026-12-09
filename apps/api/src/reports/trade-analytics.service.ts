import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { TenantContextService } from '../common/tenant-context.service';
import {
  CurrenciesService,
  type ReportRate,
  type ReportRateBasis,
} from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import {
  decimal,
  reconcileTradeDocuments,
  reconcileTradeLines,
  tradeLines,
  type TradeAmountIssue,
  type TradeDocument,
  type TradeFxIssue,
  type TradeSide,
} from './trade-facts';

import { marginAnalytics, type MarginSource } from './margin-analytics';
import {
  countUndatedSales,
  tradeMoneyCoverage,
  type Dimension,
} from './analytics-slice';
import { customerAnalytics } from './customer-analytics';
import {
  purchaseOwnerWhere,
  outstandingPurchaseStatuses,
} from '../procurement/open-purchase-orders';
import { remainingPurchaseLines } from './purchase-analytics';

export type AnalyticsQuery = Record<string, string | undefined>;
export type TradeFactOptions = {
  eligible?: (document: TradeDocument) => boolean;
  includeUndatedDocuments?: boolean;
  includeSelectedDocuments?: boolean;
};
export function parseDate(value: string) {
  const date = new Date(value + 'T00:00:00Z');
  if (
    !/^\d{4}-\d{2}-\d{2}$/.test(value) ||
    Number.isNaN(+date) ||
    date.toISOString().slice(0, 10) !== value
  )
    throw new BadRequestException('Expected a calendar date (YYYY-MM-DD)');
  return value;
}
export function period(query: AnalyticsQuery) {
  const today = new Date().toISOString().slice(0, 10);
  const from = parseDate(query.from ?? today.slice(0, 4) + '-01-01');
  const to = parseDate(query.to ?? today);
  if (from > to) throw new BadRequestException('Period starts after its end');
  return { from, to };
}
const iso = (d: Date | null) => d?.toISOString().slice(0, 10) ?? '';
export function requireTradeRead(actor: AuthUser, side: TradeSide) {
  if (
    !actor ||
    actor.portalCompanyId ||
    actor.portalRole ||
    actor.roles.some((role) => role.startsWith('customer_'))
  )
    throw new ForbiddenException();
  if (side === 'sales' && actor.permissions.includes('sales_order.read'))
    return;
  if (
    side === 'purchases' &&
    (actor.principalType ?? 'human') === 'human' &&
    actor.permissions.includes('purchase_order.read') &&
    actor.permissions.includes('pricing.cost.read')
  )
    return;
  throw new ForbiddenException();
}
export interface TradeFact {
  side: TradeSide;
  source: TradeDocument['source'] | 'invoice';
  documentId: string;
  number: string;
  href: string;
  date: string;
  dateSource?: TradeDocument['dateSource'];
  companyId: string | null;
  company: string;
  manager: string | null;
  country: string | null;
  productId: string | null;
  product: string | null;
  sku: string | null;
  brand: string | null;
  category: string | null;
  quantity: string | null;
  uom: string | null;
  amount: string | null;
  amountIssue?: TradeAmountIssue;
  currency: string;
  baseAmount: string | null;
  rate: string | null;
  rateDate: string | null;
  rateBasis?: ReportRateBasis | null;
  rateSource?: string | null;
  fxIssue?: TradeFxIssue;
  possibleDuplicate: boolean;
}
function conversion(
  amount: string | null,
  currency: string,
  evidence: ReportRate | null,
) {
  const value = amount === null ? null : new Prisma.Decimal(amount);
  const needsFx = value !== null && !value.isZero();
  return {
    rate: evidence?.rate ?? null,
    rateDate: evidence?.rateDate ?? null,
    rateBasis: evidence?.basis ?? null,
    rateSource: evidence?.source ?? null,
    baseAmount: value?.isZero()
      ? '0'
      : evidence && value
        ? value.times(evidence.rate).toFixed()
        : null,
    ...(!evidence && needsFx
      ? {
          fxIssue: /^[a-z]{3}$/i.test(currency.trim())
            ? ('missing_rate' as const)
            : ('missing_currency' as const),
        }
      : {}),
  };
}

const hrefFor = (doc: TradeDocument) =>
  '/app/' +
  { SO: 'sales-orders', PO: 'purchase-orders', TRD: 'trade-records' }[
    doc.source
  ] +
  '/' +
  doc.id;

@Injectable()
export class TradeAnalyticsService {
  constructor(
    private readonly db: PrismaService,
    private readonly ctx: TenantContextService,
    private readonly fx: CurrenciesService,
  ) {}

  async facts(actor: AuthUser, side: TradeSide, query: AnalyticsQuery, options: TradeFactOptions = {}) {
    if (side !== 'sales' && side !== 'purchases')
      throw new BadRequestException('Unknown trade side');
    requireTradeRead(actor, side);
    if (!this.db.connectionEnabled)
      throw new ServiceUnavailableException('Analytics database unavailable');
    const tenantId = this.ctx.getTenantId();
    if (actor.tenantId !== tenantId) throw new ForbiddenException();
    const { from, to } = period(query);
    const own = companyVisibilityWhere(actor).managerUserId !== undefined;
    const basis = query.basis ?? 'commitment';
    if (!['commitment', 'invoices'].includes(basis))
      throw new BadRequestException('Unknown reporting basis');
    const invoiceEnabled = !!(await this.db.integrationConfig.findFirst({
      where: { tenantId, provider: 'icount', isActive: true },
      select: { id: true },
    }));
    const invoices = basis === 'invoices';
    if (invoices && (!invoiceEnabled || side !== 'sales'))
      throw new BadRequestException('Sales invoice basis unavailable');
    if (
      query.companyId &&
      !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(query.companyId)
    )
      throw new BadRequestException('Invalid company ID');
    const candidates = await this.documents(tenantId, side, actor, own, query.companyId);
    const documents = options.eligible ? candidates.filter(options.eligible) : candidates;
    const reconciled = reconcileTradeDocuments(documents);
    const dateLess = reconciled.documents.filter(
      (d) => !d.date && (!query.companyId || d.companyId === query.companyId),
    );
    const unassignedSaleCurrencyDocuments =
      invoices || side !== 'sales'
        ? 0
        : dateLess.filter(
            (d) =>
              d.source === 'TRD' &&
              d.total !== null &&
              !/^[A-Z]{3}$/.test(d.currency),
          ).length;
    const selected = reconciled.documents.filter(
      (d) =>
        d.date >= from &&
        d.date <= to &&
        (!query.companyId || d.companyId === query.companyId),
    );
    const sourceOrders = new Map(
      documents.filter((d) => d.source === 'SO').map((d) => [d.id, d]),
    );
    const billRows = invoices
      ? await this.db.fiscalDocument.findMany({
          where: {
            tenantId,
            provider: 'icount',
            status: 'issued',
            docType: { in: ['tax_invoice', 'tax_invoice_receipt'] },
            ...(own
              ? {
                  entityType: 'sales_order',
                  entityId: { in: [...sourceOrders.keys()] },
                }
              : {}),
            ...(query.companyId ? { companyId: query.companyId } : {}),
            issuedAt: {
              gte: new Date(from + 'T00:00:00Z'),
              lte: new Date(to + 'T23:59:59.999Z'),
            },
          },
          select: {
            id: true,
            entityId: true,
            entityType: true,
            companyId: true,
            companyName: true,
            docNo: true,
            totalAmount: true,
            currencyCode: true,
            issuedAt: true,
          },
        })
      : [];
    const catalogIds = [
      ...new Set(
        selected.flatMap((d) => d.lines.flatMap((l) => l.productId ?? [])),
      ),
    ].filter((id) => /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id));
    const companyIds = [
      ...new Set([...selected, ...billRows].flatMap((d) => d.companyId ?? [])),
    ];
    const [products, companies] = await Promise.all([
      this.db.catalogProduct.findMany({
        where: { tenantId, id: { in: catalogIds } },
        select: {
          id: true,
          internalCode: true,
          brandName: true,
          categoryName: true,
          defaultName: true,
        },
      }),
      this.db.crmCompany.findMany({
        where: { tenantId, id: { in: companyIds } },
        select: { id: true, countryCode: true },
      }),
    ]);
    const catalog = new Map(products.map((p) => [p.id, p]));
    const countries = new Map(companies.map((c) => [c.id, c.countryCode]));
    const rateFor = await this.fx.reportRatesToIls(
      [
        ...new Set([
          ...selected.map((d) => d.currency),
          ...billRows.map((d) => d.currencyCode),
        ]),
      ],
      to,
    );
    const rows: TradeFact[] = [];
    for (const doc of invoices ? [] : selected) {
      const evidence = rateFor(doc.currency, doc.date);
      for (const line of reconcileTradeLines(doc)) {
        const product = catalog.get(line.productId ?? '');
        rows.push({
          side,
          source: doc.source,
          documentId: doc.id,
          number: doc.number,
          href: hrefFor(doc),
          date: doc.date,
          ...(doc.dateSource && (options.includeSelectedDocuments || doc.dateSource === 'record_created_at') ? { dateSource: doc.dateSource } : {}),
          companyId: doc.companyId,
          company: doc.company,
          manager: doc.manager,
          country: countries.get(doc.companyId ?? '') ?? null,
          ...line,
          product: product?.defaultName ?? line.product,
          sku: product?.internalCode ?? line.sku,
          brand: product?.brandName ?? null,
          category: product?.categoryName ?? null,
          currency: doc.currency,
          ...conversion(line.amount, doc.currency, evidence),
          possibleDuplicate: reconciled.review.has(doc),
        });
      }
    }
    for (const bill of billRows) {
      const date = iso(bill.issuedAt),
        evidence = rateFor(bill.currencyCode, date);
      const owner =
        bill.entityType === 'sales_order'
          ? sourceOrders.get(bill.entityId ?? '')
          : undefined;
      rows.push({
        side,
        source: 'invoice',
        documentId: bill.id,
        number: bill.docNo,
        href: owner ? hrefFor(owner) : '/app/documents',
        date,
        companyId: bill.companyId,
        company: bill.companyName ?? owner?.company ?? '',
        manager: owner?.manager ?? null,
        country: countries.get(bill.companyId ?? '') ?? null,
        product: null,
        productId: null,
        sku: null,
        brand: null,
        category: null,
        quantity: null,
        uom: null,
        amount: bill.totalAmount.toFixed(),
        currency: bill.currencyCode,
        ...conversion(bill.totalAmount.toFixed(), bill.currencyCode, evidence),
        possibleDuplicate: false,
      });
    }
    rows.sort(
      (a, b) =>
        a.date.localeCompare(b.date) ||
        a.number.localeCompare(b.number) ||
        a.documentId.localeCompare(b.documentId),
    );
    return {
      side,
      from,
      to,
      basis,
      baseCurrency: 'ILS',
      invoiceEnabled: invoiceEnabled && side === 'sales',
      missingDateDocuments: invoices ? 0 : dateLess.length,
      ...(options.includeUndatedDocuments && { undatedDocuments: invoices ? [] : dateLess }),
      ...(options.includeSelectedDocuments && { selectedDocuments: invoices ? [] : selected }),
      unassignedSaleCurrencyDocuments,
      undatedSaleDocuments: countUndatedSales(rows),
      ...tradeMoneyCoverage(rows),
      rows,
    };
  }

  async margins(actor: AuthUser, query: AnalyticsQuery) {
    if (
      (actor.principalType ?? 'human') !== 'human' ||
      !actor.permissions.includes('pricing.cost.read') ||
      !actor.permissions.includes('pricing.margin.read')
    )
      throw new ForbiddenException();
    const by = query.by ?? 'company',
      threshold = Number(query.threshold ?? 10);
    if (
      !['company', 'product', 'brand', 'manager', 'month'].includes(by) ||
      !Number.isFinite(threshold)
    )
      throw new BadRequestException('Invalid margin grouping or threshold');
    const { rows, to } = await this.facts(actor, 'sales', {
      ...query,
      basis: 'commitment',
    });
    const ids = (type: string) => [
      ...new Set(
        rows.filter((r) => r.source === type).map((r) => r.documentId),
      ),
    ];
    const [snapshots, trades] = await Promise.all([
      this.db.finMarginSnapshot.findMany({
        where: { tenantId: actor.tenantId, salesOrderId: { in: ids('SO') } },
        select: {
          salesOrderId: true,
          currencyCode: true,
          calculationState: true,
          revenueAmount: true,
          returnCreditAmount: true,
          actualMarginAmount: true,
        },
      }),
      this.db.procDirectTradeRecord.findMany({
        where: { tenantId: actor.tenantId, id: { in: ids('TRD') } },
        select: {
          id: true,
          purchaseTotalAmount: true,
          purchaseCurrencyCode: true,
          purchaseDate: true,
          saleTotalAmount: true,
          saleCurrencyCode: true,
          saleDate: true,
        },
      }),
    ]);
    const sources = new Map<string, MarginSource>(
      snapshots.map((s) => [
        'SO:' + s.salesOrderId,
        {
          state: s.currencyCode === 'ILS' ? s.calculationState : 'unavailable',
          revenue: s.revenueAmount?.minus(s.returnCreditAmount) ?? null,
          margin: s.actualMarginAmount,
        },
      ]),
    );
    const lastDate = trades.reduce(
      (latest, t) =>
        iso(t.purchaseDate) > latest ? iso(t.purchaseDate) : latest,
      to,
    );
    const rateFor = await this.fx.reportRatesToIls(
      [
        ...new Set(
          trades.flatMap((t) => [
            t.purchaseCurrencyCode,
            t.saleCurrencyCode ?? '',
          ]),
        ),
      ],
      lastDate,
    );
    for (const t of trades) {
      const buy =
          t.purchaseDate &&
          rateFor(t.purchaseCurrencyCode, iso(t.purchaseDate)),
        sell = t.saleDate && rateFor(t.saleCurrencyCode ?? '', iso(t.saleDate));
      const revenue =
        sell && t.saleTotalAmount ? t.saleTotalAmount.times(sell.rate) : null;
      const cost =
        buy && t.purchaseTotalAmount
          ? t.purchaseTotalAmount.times(buy.rate)
          : null;
      const margin = revenue && cost ? revenue.minus(cost) : null;
      sources.set('TRD:' + t.id, {
        state: margin ? 'available' : 'unavailable',
        revenue,
        margin,
      });
    }
    return {
      ...marginAnalytics(rows, sources, by as Dimension, threshold),
      undatedSaleDocuments: countUndatedSales(rows),
    };
  }

  async customers(actor: AuthUser, query: AnalyticsQuery) {
    const { from, to } = period(query),
      factor = Number(query.factor ?? 2);
    if (!Number.isFinite(factor) || factor <= 0 || factor > 100)
      throw new BadRequestException('Invalid interval multiplier');
    const facts = await this.facts(actor, 'sales', { from: '0001-01-01', to });
    const data = customerAnalytics(facts.rows, from, to, factor);
    if (query.view === 'kpis')
      return {
        lapsed: data.lapsed.length,
        fresh: data.fresh.length,
        top10: data.concentration.top10,
        undatedSaleDocuments: data.undatedSaleDocuments,
      };
    const companies = await this.db.crmCompany.findMany({
      where: {
        tenantId: actor.tenantId,
        ...companyVisibilityWhere(actor),
        id: { in: data.lapsed.flatMap((c) => c.id ?? []) },
      },
      select: { id: true, managerName: true, managerUserId: true },
    });
    const owners = new Map(companies.map((c) => [c.id, c]));
    const canAssign =
      actor.permissions.includes('tasks.write') &&
      actor.principalType !== 'service';
    const managers = canAssign
      ? await this.db.authUser.findMany({
          where: {
            tenantId: actor.tenantId,
            isActive: true,
            principalType: 'human',
            id: {
              in: companies
                .flatMap((c) => c.managerUserId ?? [])
                .filter((id) => /^[a-f0-9-]{36}$/i.test(id)),
            },
          },
          select: { id: true, rolesJson: true },
        })
      : [];
    const roles = new Map(
      managers.map((m) => [
        m.id,
        Array.isArray(m.rolesJson)
          ? m.rolesJson.filter((r): r is string => typeof r === 'string')
          : [],
      ]),
    );
    return {
      ...data,
      from,
      to,
      factor,
      lapsed: data.lapsed.map((c) => {
        const owner = owners.get(c.id ?? ''),
          managerId = owner?.managerUserId ?? '',
          available = roles.get(managerId) ?? [];
        return {
          ...c,
          manager: owner?.managerName ?? c.manager,
          assigneeId: available.length ? managerId : null,
          role: available.includes('sales_manager')
            ? 'sales_manager'
            : (available[0] ?? null),
        };
      }),
    };
  }

  async outstandingPurchases(actor: AuthUser, companyId?: string) {
    requireTradeRead(actor, 'purchases');
    const tenantId = this.ctx.getTenantId();
    if (actor.tenantId !== tenantId) throw new ForbiddenException();
    const orders = await this.db.procPurchaseOrder.findMany({
      where: {
        tenantId,
        status: {
          in: outstandingPurchaseStatuses,
        },
        ...(companyId ? { supplierCompanyId: companyId } : {}),
        ...(await purchaseOwnerWhere(this.db, tenantId, actor)),
      },
      select: {
        id: true,
        poNo: true,
        supplierCompanyName: true,
        etaDate: true,
        currencyCode: true,
        linesJson: true,
        lines: {
          where: { tenantId },
          select: {
            productId: true,
            description: true,
            uom: true,
            quantity: true,
            unitCost: true,
            receivedQty: true,
          },
        },
      },
      orderBy: [{ etaDate: 'asc' }, { id: 'asc' }],
    });
    return orders.flatMap((po) =>
      remainingPurchaseLines(po.lines.length ? po.lines : po.linesJson).map(
        (line) => ({
          ...line,
          documentId: po.id,
          number: po.poNo,
          href: '/app/purchase-orders/' + po.id,
          company: po.supplierCompanyName,
          currency: po.currencyCode,
          eta: po.etaDate || null,
        }),
      ),
    );
  }

  private async documents(
    tenantId: string,
    side: TradeSide,
    actor: AuthUser,
    own: boolean,
    companyId?: string,
  ): Promise<TradeDocument[]> {
    const sales = side === 'sales';
    const trds = await this.db.procDirectTradeRecord.findMany({
      where: {
        tenantId,
        status: { in: ['recorded', 'needs_follow_up'] },
        ...(companyId
          ? sales
            ? { customerCompanyId: companyId }
            : { supplierCompanyId: companyId }
          : {}),
        ...(own ? { createdByUserId: actor.id } : {}),
      },
      select: {
        id: true,
        recordNo: true,
        status: true,
        mode: true,
        trackingStage: true,
        linesJson: true,
        createdByName: true,
        createdAt: true,
        customerCompanyId: true,
        customerCompanyName: true,
        supplierCompanyId: true,
        supplierCompanyName: true,
        saleDate: true,
        purchaseDate: true,
        saleReference: true,
        purchaseReference: true,
        saleCurrencyCode: true,
        purchaseCurrencyCode: true,
        saleTotalAmount: true,
        purchaseTotalAmount: true,
      },
    });
    const docs: TradeDocument[] = trds
      .filter((t) => {
        if (
          t.mode === 'direct_active' &&
          (t.trackingStage === 'quoted' ||
            (!sales && t.trackingStage === 'client_confirmed'))
        )
          return false;
        return sales
          ? !!(t.saleDate || t.saleTotalAmount || t.saleReference)
          : !!(t.purchaseDate || t.purchaseTotalAmount || t.purchaseReference);
      })
      .map((t) => {
        const undatedSale =
          sales &&
          !t.saleDate &&
          t.saleTotalAmount !== null &&
          /^[A-Z]{3}$/.test(t.saleCurrencyCode ?? '');
        return {
          side,
          source: 'TRD',
          id: t.id,
          number: t.recordNo,
          date: iso(
            sales
              ? (t.saleDate ?? (undatedSale ? t.createdAt : null))
              : t.purchaseDate,
          ),
          ...(undatedSale ? { dateSource: 'record_created_at' as const } : !sales && t.purchaseDate ? { dateSource: 'purchase_date' as const } : {}),
          companyId: sales ? t.customerCompanyId : t.supplierCompanyId,
          company:
            (sales ? t.customerCompanyName : t.supplierCompanyName) ?? '',
          manager: t.createdByName,
          currency: (sales ? t.saleCurrencyCode : t.purchaseCurrencyCode) ?? '',
          reference: sales ? t.saleReference : t.purchaseReference,
          involvedCompanyIds: [t.customerCompanyId, t.supplierCompanyId].filter((id): id is string => Boolean(id)),
          reviewStatus: t.status,
          partyLabels: [t.customerCompanyName, t.supplierCompanyName],
          total:
            (sales ? t.saleTotalAmount : t.purchaseTotalAmount)?.toFixed() ??
            null,
          lines: tradeLines(t.linesJson, side, 'TRD'),
        };
      });
    if (sales) {
      const orders = await this.db.salesOrder.findMany({
        where: {
          tenantId,
          status: {
            notIn: ['draft', 'cancelled', 'canceled', 'pending_approval'],
          },
          ...(companyId ? { companyId } : {}),
          ...(own ? { responsibleUserId: actor.id } : {}),
        },
        select: {
          id: true,
          orderNo: true,
          origin: true,
          status: true,
          sourceIssuedAt: true,
          confirmedAt: true,
          companyId: true,
          customerCompanyName: true,
          responsibleUserName: true,
          currencyCode: true,
          totalAmount: true,
          sourceReference: true,
          linesJson: true,
        },
      });
      for (const o of orders)
        docs.push({
          side,
          source: 'SO',
          id: o.id,
          number: o.orderNo,
          date: iso(
            o.origin === 'external_history' ? o.sourceIssuedAt : o.confirmedAt,
          ),
          companyId: o.companyId,
          company: o.customerCompanyName,
          manager: o.responsibleUserName,
          currency: o.currencyCode,
          total: decimal(o.totalAmount)?.toFixed() ?? null,
          reference: o.sourceReference,
          lines: tradeLines(o.linesJson, side, 'SO'),
        });
    } else {
      const orders = await this.db.procPurchaseOrder.findMany({
        where: {
          tenantId,
          status: { notIn: ['draft', 'cancelled', 'canceled'] },
          ...(companyId ? { supplierCompanyId: companyId } : {}),
          ...(await purchaseOwnerWhere(this.db, tenantId, actor)),
        },
        select: {
          id: true,
          poNo: true,
          status: true,
          origin: true,
          externalSourceIssuedAt: true,
          supplierConfirmedAt: true,
          sentAt: true,
          externalSourceReference: true,
          supplierCompanyId: true,
          supplierCompanyName: true,
          responsibleUser: true,
          currencyCode: true,
          totalAmount: true,
          linesJson: true,
          lines: {
            where: { tenantId },
            select: {
              productId: true,
              description: true,
              quantity: true,
              uom: true,
              unitCost: true,
              lineTotal: true,
            },
          },
        },
      });
      for (const o of orders)
        docs.push({
          side,
          source: 'PO',
          id: o.id,
          number: o.poNo,
          date:
            o.origin === 'external_history'
              ? (o.externalSourceIssuedAt ?? '')
              : iso(o.supplierConfirmedAt ?? o.sentAt),
          dateSource: o.origin === 'external_history'
            ? o.externalSourceIssuedAt ? 'source_issued_at' : undefined
            : o.supplierConfirmedAt ? 'supplier_confirmed_at' : o.sentAt ? 'sent_at' : undefined,
          companyId: o.supplierCompanyId,
          company: o.supplierCompanyName,
          manager: o.responsibleUser,
          currency: o.currencyCode,
          total: decimal(o.totalAmount)?.toFixed() ?? null,
          reference: o.externalSourceReference,
          reviewStatus: o.status,
          partyLabels: [o.supplierCompanyName],
          lines: tradeLines(o.lines.length ? o.lines : o.linesJson, side, 'PO'),
        });
    }
    return docs;
  }
}
