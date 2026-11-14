import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { CompaniesService } from '../companies/companies.service';
import { ProductsService } from '../products/products.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { QuotationsService } from '../quotations/quotations.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { LogisticsService } from '../logistics/logistics.service';
import { DirectTradeRecordService } from '../procurement/direct-trade-record.service';
import { ProcurementService } from '../procurement/procurement.service';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { normalizeSourceReference } from '../sales-orders/sales-order-source-reference';

export interface SearchResultItem {
  type:
    | 'company'
    | 'product'
    | 'rfq'
    | 'quotation'
    | 'order'
    | 'purchase_order'
    | 'shipment'
    | 'trade'
    | 'contract';
  id: string;
  title: string;
  subtitle: string;
  href: string;
  /** Set when the document exists but no longer counts — see the trade block. */
  badge?: 'voided';
}

const MAX_PER_TYPE = 4;

@Injectable()
export class SearchService {
  constructor(
    private readonly companiesService: CompaniesService,
    private readonly productsService: ProductsService,
    private readonly rfqsService: RfqsService,
    private readonly quotationsService: QuotationsService,
    private readonly salesOrdersService: SalesOrdersService,
    private readonly procurementService: ProcurementService,
    private readonly logisticsService: LogisticsService,
    private readonly directTradeRecordService: DirectTradeRecordService,
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
  ) {}

  async search(q: string, actor?: AuthUser): Promise<SearchResultItem[]> {
    const query = q.slice(0, 100).trim();
    if (!query || query.length < 2) return [];

    const results: SearchResultItem[] = [];

    const companies = actor?.permissions.includes('companies.read')
      ? (await this.companiesService.listCompanies(query, undefined, actor)).slice(0, MAX_PER_TYPE)
      : [];
    for (const c of companies) {
      results.push({
        type: 'company',
        id: c.id,
        title: c.displayName,
        subtitle: [c.legalName, c.countryCode].filter(Boolean).join(' · '),
        href: `/app/companies/${c.id}`,
      });
    }

    // Each source answers only to a reader the matching list route would admit
    // (rfq.read, quotation.read, sales_order.read, purchase_order.read):
    // dashboard.read opens the search box, not every register behind it.
    const rfqs = this.can(actor, 'rfq.read')
      ? (await this.rfqsService.listRfqs(query)).slice(0, MAX_PER_TYPE)
      : [];
    for (const r of rfqs) {
      results.push({
        type: 'rfq',
        id: r.id,
        title: r.rfqNo,
        subtitle: r.requesterCompanyName,
        href: `/app/rfqs/${r.id}`,
      });
    }

    const quotations = this.can(actor, 'quotation.read')
      ? (await this.quotationsService.listQuotations(query)).slice(0, MAX_PER_TYPE)
      : [];
    for (const q of quotations) {
      results.push({
        type: 'quotation',
        id: q.id,
        title: q.quotationNo,
        subtitle: q.requesterCompanyName,
        href: `/app/quotations/${q.id}`,
      });
    }

    const orders = this.can(actor, 'sales_order.read')
      ? (await this.salesOrdersService.listSalesOrders(query)).slice(0, MAX_PER_TYPE)
      : [];
    for (const o of orders) {
      results.push({
        type: 'order',
        id: o.id,
        title: o.orderNo,
        subtitle: o.customerCompanyName,
        href: `/app/sales-orders/${o.id}`,
      });
    }

    if (this.can(actor, 'purchase_order.read')) {
      const purchaseOrders = (await this.procurementService.listPurchaseOrders(query, actor)).slice(0, MAX_PER_TYPE);
      for (const po of purchaseOrders) {
        results.push({
          type: 'purchase_order',
          id: po.id,
          title: po.externalSource?.reference || po.poNo,
          subtitle: [po.externalSource?.reference ? po.poNo : null, po.supplierCompanyName].filter(Boolean).join(' · '),
          href: `/app/purchase-orders/${po.id}`,
        });
      }
    }

    // The register of direct and historical trades was never searched here at
    // all, so an operator looking for a supplier invoice they had entered by
    // hand was told the document does not exist — and the honest reading of
    // that answer is to enter it a second time. Voided rows are included on
    // purpose and marked: the register hides them, which is right for a list
    // and wrong for a search, where the whole question is whether a document
    // exists. "No matches" for a document that is sitting in the register,
    // voided, is the same wrong answer in a different disguise.
    // The register names the supplier and its invoice, so it follows the
    // purchase_order.read gate of /procurement/direct-trade-records.
    const trades = this.can(actor, 'purchase_order.read')
      ? await this.directTrades(query, actor)
      : [];
    for (const trade of trades) {
      results.push({
        type: 'trade',
        id: trade.id,
        title: trade.recordNo,
        subtitle: [
          trade.supplierCompanyName,
          trade.customerCompanyName,
          trade.purchaseReference,
        ]
          .filter(Boolean)
          .join(' · '),
        href: `/app/trade-records/${trade.id}`,
        ...(trade.status === 'voided' ? { badge: 'voided' as const } : {}),
      });
    }

    // Contracts inherit canonical company visibility (D5). Authorized
    // voided contracts remain findable and marked because the document
    // still exists, just as a voided trade does.
    for (const contract of await this.contracts(query, actor)) {
      results.push({
        type: 'contract',
        id: contract.id,
        title: contract.contractNo,
        subtitle: [contract.number, contract.company.displayName]
          .filter(Boolean)
          .join(' · '),
        href: `/app/contracts/${contract.id}`,
        ...(contract.status === 'voided' ? { badge: 'voided' as const } : {}),
      });
    }

    const products = (await this.productsService.listProducts(query)).slice(0, MAX_PER_TYPE);
    for (const p of products) {
      results.push({
        type: 'product',
        id: p.id,
        title: p.internalCode,
        subtitle: [p.defaultName, p.brand].filter(Boolean).join(' · '),
        href: `/app/products/${p.id}`,
      });
    }

    const shipments = (await this.logisticsService.listShipments(query)).slice(0, MAX_PER_TYPE);
    for (const s of shipments) {
      results.push({
        type: 'shipment',
        id: s.id,
        title: s.shipmentNo,
        subtitle: s.routeLabel,
        href: `/app/shipments/${s.id}`,
      });
    }

    return results;
  }

  private can(actor: AuthUser | undefined, permission: string): boolean {
    return !!actor?.permissions.some(
      (granted) => String(granted) === permission || String(granted) === '*',
    );
  }

  /**
   * The register needs PostgreSQL and says so by throwing. Every other source
   * here degrades quietly when the database is off, so one unavailable register
   * must not turn the whole search into an error page: the operator still gets
   * their companies, products and orders. A real failure still propagates.
   */
  private async directTrades(query: string, actor?: AuthUser) {
    try {
      return (
        await this.directTradeRecordService.list(query, undefined, true, undefined, actor)
      ).slice(0, MAX_PER_TYPE);
    } catch (error) {
      if (error instanceof ServiceUnavailableException) return [];
      throw error;
    }
  }

  /**
   * Contracts have no cross-company search of their own (ContractsService
   * only lists one company's contracts at a time — it needs a companyId),
   * so this queries Prisma directly. Degrades quietly to no results when the
   * database is off, the same way the trade register does above, rather
   * than throwing and failing the rest of the search.
   */
  private async contracts(query: string, actor?: AuthUser) {
    if (!actor?.permissions.includes('companies.read') || !this.prisma.connectionEnabled) return [];
    const visibleCompanyIds = await this.companiesService.listVisibleCompanyIds(actor);
    if (!visibleCompanyIds.length) return [];
    return this.prisma.crmContract.findMany({
      where: {
        tenantId: this.tenantContext.getTenantId(),
        companyId: { in: visibleCompanyIds },
        OR: this.contractSearchClauses(query),
      },
      include: { company: { select: { displayName: true } } },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: MAX_PER_TYPE,
    });
  }

  /**
   * contractNo is system-issued; number is the paper number the operator
   * typed in, compared normalized the same way a sales order's source
   * reference is (D2) so spacing and case do not hide a match.
   */
  private contractSearchClauses(
    query: string,
  ): Prisma.CrmContractWhereInput[] {
    const normalizedQuery = normalizeSourceReference(query);
    const clauses: Prisma.CrmContractWhereInput[] = [
      { contractNo: { contains: query, mode: 'insensitive' } },
      { company: { displayName: { contains: query, mode: 'insensitive' } } },
    ];
    if (normalizedQuery) {
      clauses.push({
        numberNormalized: { contains: normalizedQuery, mode: 'insensitive' },
      });
    }
    return clauses;
  }
}
