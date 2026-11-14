/**
 * Risk P-12: loading / clearing demo data is allowed only with the settings right, and clearing must
 * never touch real (non-demo) data.
 *
 * Demo rows are recognised only by their fixed seed ids, so "clear" is safe exactly while every module's
 * clearSeedData() deletes by `id IN (seed ids)` and nothing wider.
 */
import 'reflect-metadata';
import { AdminController } from './admin.controller';
import { AdminService } from './admin.service';
import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { DEFAULT_ALERTS } from '../alerts/alerts.seed';
import { DEFAULT_BALANCE_ENTRIES } from '../balances/balances.seed';
import { DEFAULT_CLAIMS } from '../claims/claims.seed';
import { DEFAULT_COMPANIES } from '../companies/companies.seed';
import { DEFAULT_DOCUMENTS } from '../documents/documents.seed';
import { DEFAULT_THREADS } from '../inbox/inbox.seed';
import { DEFAULT_INVENTORY_MOVEMENTS } from '../inventory/inventory.seed';
import { DEFAULT_SHIPMENTS } from '../logistics/logistics.seed';
import {
  DEFAULT_OFFERS,
  DEFAULT_PURCHASE_ORDERS,
  DEFAULT_SUPPLIER_INQUIRIES,
} from '../procurement/procurement.seed';
import { DEFAULT_PRODUCTS } from '../products/products.seed';
import { DEFAULT_QUOTATIONS } from '../quotations/quotations.seed';
import { DEFAULT_RFQS } from '../rfqs/rfqs.seed';
import { DEFAULT_SALES_ORDERS } from '../sales-orders/sales-orders.seed';
import { DEFAULT_TRIAL_CASES } from '../trials/trials.seed';
import { AlertsService } from '../alerts/alerts.service';
import { BalancesService } from '../balances/balances.service';
import { ClaimsService } from '../claims/claims.service';
import { CompaniesService } from '../companies/companies.service';
import { DocumentsService } from '../documents/documents.service';
import { InboxService } from '../inbox/inbox.service';
import { InventoryService } from '../inventory/inventory.service';
import { LogisticsService } from '../logistics/logistics.service';
import { ProcurementService } from '../procurement/procurement.service';
import { ProductsService } from '../products/products.service';
import { QuotationsService } from '../quotations/quotations.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { TrialsService } from '../trials/trials.service';

function guardNames(target: object): string[] {
  const guards: unknown[] = Reflect.getMetadata('__guards__', target) ?? [];
  return guards.map((g) => (typeof g === 'function' ? g.name : String(g)));
}

describe('P-12 demo data endpoints need the settings right', () => {
  const handlers = ['getDemoStatus', 'loadDemoData', 'clearDemoData'] as const;

  it.each(handlers)(
    '%s requires authentication and exactly settings.manage',
    (name) => {
      const handler = AdminController.prototype[name];
      const guards = [...guardNames(AdminController), ...guardNames(handler)];
      expect(guards).toEqual(
        expect.arrayContaining(['AuthGuard', 'PermissionsGuard']),
      );
      expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, handler)).toEqual([
        'settings.manage',
      ]);
    },
  );
});

describe('P-12 clearing demo data only removes demo rows', () => {
  type Case = {
    name: string;
    service: { prototype: object };
    // prisma model -> seed ids that clearSeedData() may delete
    seeds: Record<string, string[]>;
  };

  const cases: Case[] = [
    {
      name: 'alerts',
      service: AlertsService,
      seeds: { sysAlert: DEFAULT_ALERTS.map((e) => e.id) },
    },
    {
      name: 'balances',
      service: BalancesService,
      seeds: { finBalanceEntry: DEFAULT_BALANCE_ENTRIES.map((e) => e.id) },
    },
    {
      name: 'claims',
      service: ClaimsService,
      seeds: { claim: DEFAULT_CLAIMS.map((e) => e.claim.id) },
    },
    {
      name: 'companies',
      service: CompaniesService,
      seeds: { crmCompany: DEFAULT_COMPANIES.map((e) => e.company.id) },
    },
    {
      name: 'documents',
      service: DocumentsService,
      seeds: { docLinkedDocument: DEFAULT_DOCUMENTS.map((e) => e.id) },
    },
    {
      name: 'inbox',
      service: InboxService,
      seeds: { salesIntakeThread: DEFAULT_THREADS.map((e) => e.thread.id) },
    },
    {
      name: 'inventory',
      service: InventoryService,
      seeds: {
        logInventoryMovement: DEFAULT_INVENTORY_MOVEMENTS.map(
          (e) => e.movement.id,
        ),
      },
    },
    {
      name: 'logistics',
      service: LogisticsService,
      seeds: { logShipment: DEFAULT_SHIPMENTS.map((e) => e.shipment.id) },
    },
    {
      name: 'procurement',
      service: ProcurementService,
      seeds: {
        procPurchaseOrder: DEFAULT_PURCHASE_ORDERS.map(
          (e) => e.purchaseOrder.id,
        ),
        procSupplierOffer: DEFAULT_OFFERS.map((e) => e.id),
        procSupplierInquiry: DEFAULT_SUPPLIER_INQUIRIES.map((e) => e.id),
      },
    },
    {
      name: 'products',
      service: ProductsService,
      seeds: { catalogProduct: DEFAULT_PRODUCTS.map((e) => e.product.id) },
    },
    {
      name: 'quotations',
      service: QuotationsService,
      seeds: { salesQuotation: DEFAULT_QUOTATIONS.map((e) => e.quotation.id) },
    },
    {
      name: 'rfqs',
      service: RfqsService,
      seeds: { salesRfq: DEFAULT_RFQS.map((e) => e.rfq.id) },
    },
    {
      name: 'sales-orders',
      service: SalesOrdersService,
      seeds: { salesOrder: DEFAULT_SALES_ORDERS.map((e) => e.order.id) },
    },
    {
      name: 'trials',
      service: TrialsService,
      seeds: { trialCase: DEFAULT_TRIAL_CASES.map((e) => e.trialCase.id) },
    },
  ];

  it.each(cases)(
    '$name: deleteMany is limited to the fixed seed ids',
    async ({ service, seeds }) => {
      const deletes: Array<{ model: string; where: Record<string, unknown> }> =
        [];
      // Any model/method answers with an empty result; deleteMany is recorded.
      const prisma = new Proxy(
        {},
        {
          get: (_t, model: string) =>
            new Proxy(
              {},
              {
                get:
                  (_m, method: string) =>
                  async (args?: { where?: Record<string, unknown> }) => {
                    if (method === 'deleteMany')
                      deletes.push({ model, where: args?.where ?? {} });
                    return method === 'count' ? 0 : [];
                  },
              },
            ),
        },
      );
      // Skip the constructor: only the fields clearSeedData() touches are provided.
      const instance = Object.create(service.prototype) as Record<
        string,
        unknown
      >;
      instance.prismaService = prisma;
      instance.tenantContext = { getTenantId: () => 'tenant-under-test' };
      instance.loadBucket = async () => undefined;
      instance.loadFromPrisma = async () => [];

      await (
        instance as unknown as { clearSeedData(): Promise<void> }
      ).clearSeedData();

      expect(deletes.map((d) => d.model).sort()).toEqual(
        Object.keys(seeds).sort(),
      );
      for (const { model, where } of deletes) {
        const expectedIds = seeds[model] ?? [];
        expect(expectedIds.length).toBeGreaterThan(0);
        // Only an id filter (optionally tenant-scoped): no unfiltered or wider delete.
        expect(
          Object.keys(where).every((k) => k === 'id' || k === 'tenantId'),
        ).toBe(true);
        expect((where.id as { in: string[] }).in.slice().sort()).toEqual(
          expectedIds.slice().sort(),
        );
      }
    },
  );
});

describe('P-12 AdminService demo status and orchestration', () => {
  const clearable = [
    'documentsService',
    'inventoryService',
    'balancesService',
    'alertsService',
    'procurementService',
    'logisticsService',
    'inboxService',
    'salesOrdersService',
    'quotationsService',
    'rfqsService',
    'claimsService',
    'trialsService',
    'productsService',
    'companiesService',
  ] as const;

  function makeService(counts: {
    demo: number;
    companies: number;
    rfqs: number;
    orders: number;
  }) {
    const prisma = {
      crmCompany: {
        count: jest.fn(async (args: { where: { id?: unknown } }) =>
          args.where.id ? counts.demo : counts.companies,
        ),
      },
      salesRfq: { count: jest.fn().mockResolvedValue(counts.rfqs) },
      salesOrder: { count: jest.fn().mockResolvedValue(counts.orders) },
    };
    const mocks = Object.fromEntries(
      clearable.map((k) => [
        k,
        {
          clearSeedData: jest.fn().mockResolvedValue(undefined),
          seedIfNeeded: jest.fn().mockResolvedValue(undefined),
        },
      ]),
    ) as Record<
      (typeof clearable)[number],
      { clearSeedData: jest.Mock; seedIfNeeded: jest.Mock }
    >;
    const service = new AdminService(
      prisma as never,
      { getTenantId: () => 'tenant-a' } as never,
      mocks.companiesService as never,
      mocks.productsService as never,
      mocks.rfqsService as never,
      mocks.quotationsService as never,
      mocks.salesOrdersService as never,
      mocks.procurementService as never,
      mocks.logisticsService as never,
      mocks.inboxService as never,
      mocks.alertsService as never,
      mocks.balancesService as never,
      mocks.trialsService as never,
      mocks.claimsService as never,
      mocks.documentsService as never,
      mocks.inventoryService as never,
    );
    return { service, prisma, mocks };
  }

  it('reports real data when anything exists beyond the demo companies, scoped to the tenant', async () => {
    const demo = DEFAULT_COMPANIES.length;
    expect(
      await makeService({
        demo,
        companies: demo,
        rfqs: 0,
        orders: 0,
      }).service.getDemoStatus(),
    ).toEqual({ hasDemoData: true, hasRealData: false });
    expect(
      (
        await makeService({
          demo,
          companies: demo + 1,
          rfqs: 0,
          orders: 0,
        }).service.getDemoStatus()
      ).hasRealData,
    ).toBe(true);
    expect(
      (
        await makeService({
          demo,
          companies: demo,
          rfqs: 1,
          orders: 0,
        }).service.getDemoStatus()
      ).hasRealData,
    ).toBe(true);
    expect(
      (
        await makeService({
          demo,
          companies: demo,
          rfqs: 0,
          orders: 1,
        }).service.getDemoStatus()
      ).hasRealData,
    ).toBe(true);

    const { service, prisma } = makeService({
      demo: 0,
      companies: 0,
      rfqs: 0,
      orders: 0,
    });
    await service.getDemoStatus();
    for (const call of [
      ...prisma.crmCompany.count.mock.calls,
      ...prisma.salesRfq.count.mock.calls,
      ...prisma.salesOrder.count.mock.calls,
    ]) {
      expect(call[0].where.tenantId).toBe('tenant-a');
    }
  });

  it('clearDemoData purges every module through clearSeedData and never seeds', async () => {
    const { service, mocks } = makeService({
      demo: 0,
      companies: 0,
      rfqs: 0,
      orders: 0,
    });
    await service.clearDemoData();
    for (const key of clearable) {
      expect(mocks[key].clearSeedData).toHaveBeenCalledTimes(1);
      expect(mocks[key].seedIfNeeded).not.toHaveBeenCalled();
    }
  });

  it('loadDemoData forces the seed in every module and never clears', async () => {
    const { service, mocks } = makeService({
      demo: 0,
      companies: 0,
      rfqs: 0,
      orders: 0,
    });
    await service.loadDemoData();
    for (const key of clearable) {
      expect(mocks[key].seedIfNeeded).toHaveBeenCalledWith(true);
      expect(mocks[key].clearSeedData).not.toHaveBeenCalled();
    }
  });
});
