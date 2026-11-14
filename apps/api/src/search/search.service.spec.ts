import { ServiceUnavailableException } from '@nestjs/common';
import { SearchService } from './search.service';
import { CompaniesService } from '../companies/companies.service';
import type { AuthUser } from '../auth/auth.types';
import type { AuditService } from '../users/audit.service';
import type { ProductsService } from '../products/products.service';
import type { RfqsService } from '../rfqs/rfqs.service';
import type { QuotationsService } from '../quotations/quotations.service';
import type { SalesOrdersService } from '../sales-orders/sales-orders.service';
import type { LogisticsService } from '../logistics/logistics.service';
import { DirectTradeRecordService } from '../procurement/direct-trade-record.service';
import { Prisma } from '@prisma/client';
import type { ProcurementService } from '../procurement/procurement.service';
import type { PrismaService } from '../database/prisma.service';
import type { TenantContextService } from '../common/tenant-context.service';

const CORVEX_INVOICE = 'БИ-00004242';

const AUTHORIZED_ACTOR: AuthUser = {
  id: 'reader-1', tenantId: 'tenant-1', login: 'reader', displayName: 'Reader',
  roles: ['system_admin'], permissions: ['companies.read'],
};

/** Holds what /procurement/direct-trade-records itself requires. */
const TRADE_READER: AuthUser = {
  ...AUTHORIZED_ACTOR,
  permissions: ['companies.read', 'purchase_order.read'],
};

function tradeRecord(overrides: Record<string, unknown> = {}) {
  return {
    id: 'trd-1',
    recordNo: 'TRD-2026-0162',
    status: 'recorded',
    supplierCompanyName: 'Vossberg',
    customerCompanyName: 'Northwind Supply',
    purchaseReference: CORVEX_INVOICE,
    purchaseTotalAmount: '6623.14',
    ...overrides,
  };
}

function contractRow(overrides: Record<string, unknown> = {}) {
  return {
    id: 'contract-1',
    contractNo: 'CTR-2026-0001',
    number: '220526-DEL',
    numberNormalized: '220526-del',
    status: 'active',
    company: { displayName: 'Belmont LLC' },
    ...overrides,
  };
}

function buildService(
  directTrades: Partial<DirectTradeRecordService>,
  companies: unknown[] = [],
  prisma: Record<string, unknown> = {},
  purchaseOrders: Partial<ProcurementService> = { listPurchaseOrders: async () => [] },
) {
  return new SearchService(
    {
      listCompanies: async () => companies,
      listVisibleCompanyIds: async () => ['company-1', 'c-1'],
    } as unknown as CompaniesService,
    { listProducts: async () => [] } as unknown as ProductsService,
    { listRfqs: async () => [] } as unknown as RfqsService,
    { listQuotations: async () => [] } as unknown as QuotationsService,
    { listSalesOrders: async () => [] } as unknown as SalesOrdersService,
    purchaseOrders as ProcurementService,
    { listShipments: async () => [] } as unknown as LogisticsService,
    directTrades as DirectTradeRecordService,
    {
      connectionEnabled: true,
      crmContract: { findMany: async () => [] },
      ...prisma,
    } as unknown as PrismaService,
    { getTenantId: () => 'tenant-1' } as unknown as TenantContextService,
  );
}

describe('global search finds imported supplier POs', () => {
  const reference = 'UAT-FEAT136-TEST-SPO-1';
  it('returns the original number and stable PO link only to an authorized reader', async () => {
    const listPurchaseOrders = jest.fn().mockResolvedValue([{ id: 'po-1', poNo: 'PO-EXT-1', supplierCompanyName: 'Supplier', externalSource: { reference } }]);
    const service = buildService(NO_TRADES, [], {}, { listPurchaseOrders });
    const reader = { ...AUTHORIZED_ACTOR, permissions: ['purchase_order.read'] };
    expect(await service.search(reference, reader)).toContainEqual({
      type: 'purchase_order', id: 'po-1', title: reference,
      subtitle: 'PO-EXT-1 · Supplier', href: '/app/purchase-orders/po-1',
    });
    expect(listPurchaseOrders).toHaveBeenCalledWith(reference, reader);
    listPurchaseOrders.mockClear();
    expect(await service.search(reference, { ...reader, permissions: [] })).toEqual([]);
    expect(listPurchaseOrders).not.toHaveBeenCalled();
  });
});

/** A directTrades stub that never matters for a contract-only test. */
const NO_TRADES = {
  list: (async () => []) as unknown as DirectTradeRecordService['list'],
};

describe('global search follows the permission of each register (#39)', () => {
  const rfq = { id: 'rfq-1', rfqNo: 'RFQ-2026-0001', requesterCompanyName: 'Customer Ltd' };
  const quotation = { id: 'q-1', quotationNo: 'QT-2026-0001', requesterCompanyName: 'Customer Ltd' };
  const order = { id: 'so-1', orderNo: 'SO-2026-0001', customerCompanyName: 'Customer Ltd' };

  function sources() {
    const listRfqs = jest.fn().mockResolvedValue([rfq]);
    const listQuotations = jest.fn().mockResolvedValue([quotation]);
    const listSalesOrders = jest.fn().mockResolvedValue([order]);
    const listTrades = jest.fn().mockResolvedValue([tradeRecord()]);
    const service = new SearchService(
      { listCompanies: async () => [], listVisibleCompanyIds: async () => [] } as unknown as CompaniesService,
      { listProducts: async () => [] } as unknown as ProductsService,
      { listRfqs } as unknown as RfqsService,
      { listQuotations } as unknown as QuotationsService,
      { listSalesOrders } as unknown as SalesOrdersService,
      { listPurchaseOrders: async () => [] } as unknown as ProcurementService,
      { listShipments: async () => [] } as unknown as LogisticsService,
      { list: listTrades } as unknown as DirectTradeRecordService,
      { connectionEnabled: true, crmContract: { findMany: async () => [] } } as unknown as PrismaService,
      { getTenantId: () => 'tenant-1' } as unknown as TenantContextService,
    );
    return { service, listRfqs, listQuotations, listSalesOrders, listTrades };
  }

  const actor = (permissions: string[]): AuthUser => ({
    ...AUTHORIZED_ACTOR,
    roles: ['logistician'],
    permissions: permissions as AuthUser['permissions'],
  });

  it('gives a reader with dashboard.read alone none of the RFQs, quotations, orders or trades', async () => {
    const h = sources();
    expect(await h.service.search('Customer', actor(['dashboard.read']))).toEqual([]);
    expect(h.listRfqs).not.toHaveBeenCalled();
    expect(h.listQuotations).not.toHaveBeenCalled();
    expect(h.listSalesOrders).not.toHaveBeenCalled();
    expect(h.listTrades).not.toHaveBeenCalled();
  });

  it('keeps supplier names and invoices of trades from a sales reader without purchase_order.read', async () => {
    const h = sources();
    const results = await h.service.search(CORVEX_INVOICE, actor([
      'dashboard.read', 'rfq.read', 'quotation.read', 'sales_order.read',
    ]));
    expect(results.map((r) => r.type)).toEqual(['rfq', 'quotation', 'order']);
    expect(JSON.stringify(results)).not.toContain('Vossberg');
    expect(h.listTrades).not.toHaveBeenCalled();
  });

  it('returns each register to a reader holding its own permission', async () => {
    const cases: Array<[string, string]> = [
      ['rfq.read', 'rfq'], ['quotation.read', 'quotation'],
      ['sales_order.read', 'order'], ['purchase_order.read', 'trade'],
    ];
    for (const [permission, type] of cases) {
      const h = sources();
      const results = await h.service.search('Customer', actor(['dashboard.read', permission]));
      expect(results.map((r) => r.type)).toEqual([type]);
    }
  });
});

describe('global search covers the trade register', () => {
  it('finds a recorded trade by the supplier invoice number on it', async () => {
    // The reported miss: the document was in the register and the search bar
    // — whose own placeholder offers to search documents — said No matches,
    // because this register was never one of the sources it queried.
    const seen: unknown[] = [];
    const service = buildService({
      list: (async (...args: unknown[]) => {
        seen.push(args);
        return [tradeRecord()];
      }) as DirectTradeRecordService['list'],
    });

    const results = await service.search(CORVEX_INVOICE, TRADE_READER);

    expect(seen).toEqual([[CORVEX_INVOICE, undefined, true, undefined, TRADE_READER]]);
    expect(results).toEqual([
      {
        type: 'trade',
        id: 'trd-1',
        title: 'TRD-2026-0162',
        subtitle: `Vossberg · Northwind Supply · ${CORVEX_INVOICE}`,
        href: '/app/trade-records/trd-1',
      },
    ]);
  });

  it('shows a voided trade rather than answering that nothing exists', async () => {
    // A voided document still exists, and "not found" would send the operator
    // off to record it a second time — which is how the duplicate that was
    // voided got created in the first place.
    const service = buildService({
      list: (async () => [
        tradeRecord({ status: 'voided' }),
      ]) as DirectTradeRecordService['list'],
    });

    const [result] = await service.search(CORVEX_INVOICE, TRADE_READER);

    expect(result).toMatchObject({ type: 'trade', badge: 'voided' });
  });

  it('does not mark a live trade', async () => {
    const service = buildService({
      list: (async () => [tradeRecord()]) as DirectTradeRecordService['list'],
    });

    const [result] = await service.search(CORVEX_INVOICE, TRADE_READER);

    expect(result).not.toHaveProperty('badge');
  });

  it('still answers from the other sources when the register needs a database', async () => {
    const service = buildService(
      {
        list: (async () => {
          throw new ServiceUnavailableException(
            'Direct trade records require PostgreSQL',
          );
        }) as DirectTradeRecordService['list'],
      },
      [{ id: 'c-1', displayName: 'Vossberg', legalName: 'Vossberg KG', countryCode: 'DE' }],
    );

    const results = await service.search('Vossberg', TRADE_READER);

    expect(results.map((r) => r.type)).toEqual(['company']);
  });

  it('does not swallow a real failure of the register', async () => {
    const service = buildService({
      list: (async () => {
        throw new Error('connection reset');
      }) as DirectTradeRecordService['list'],
    });

    await expect(service.search(CORVEX_INVOICE, TRADE_READER)).rejects.toThrow(
      'connection reset',
    );
  });

  it('asks for nothing on a query too short to mean anything', async () => {
    const service = buildService({
      list: (async () => {
        throw new Error('should not be called');
      }) as DirectTradeRecordService['list'],
    });

    expect(await service.search('a')).toEqual([]);
    expect(await service.search('   ')).toEqual([]);
  });
});

describe('global search covers contracts', () => {
  it('finds a contract and links to its detail page', async () => {
    const service = buildService(NO_TRADES, [], {
      crmContract: { findMany: async () => [contractRow()] },
    });

    const results = await service.search('220526-DEL', AUTHORIZED_ACTOR);

    expect(results).toEqual([
      {
        type: 'contract',
        id: 'contract-1',
        title: 'CTR-2026-0001',
        subtitle: '220526-DEL · Belmont LLC',
        href: '/app/contracts/contract-1',
      },
    ]);
  });

  it('matches contractNo, the paper number normalized, and the company name', async () => {
    // The reported concern D2 exists to avoid: an operator searching by the
    // paper number written on the contract — spacing or case entered
    // differently from how it was first typed in — must still find it.
    const seen: unknown[] = [];
    const service = buildService(NO_TRADES, [], {
      crmContract: {
        findMany: async (args: unknown) => {
          seen.push(args);
          return [];
        },
      },
    });

    await service.search(' 220526-del ', AUTHORIZED_ACTOR);

    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatchObject({
      where: {
        tenantId: 'tenant-1',
        OR: expect.arrayContaining([
          { contractNo: { contains: '220526-del', mode: 'insensitive' } },
          {
            company: {
              displayName: { contains: '220526-del', mode: 'insensitive' },
            },
          },
          {
            numberNormalized: {
              contains: '220526-del',
              mode: 'insensitive',
            },
          },
        ]),
      },
    });
  });

  it('shows a voided contract rather than answering that nothing exists', async () => {
    // Same reasoning as the voided trade above (D4): the file set survives a
    // void as evidence, so the contract itself must stay findable too.
    const service = buildService(NO_TRADES, [], {
      crmContract: {
        findMany: async () => [contractRow({ status: 'voided' })],
      },
    });

    const [result] = await service.search('220526-DEL', AUTHORIZED_ACTOR);

    expect(result).toMatchObject({ type: 'contract', badge: 'voided' });
  });

  it('does not mark a live contract', async () => {
    const service = buildService(NO_TRADES, [], {
      crmContract: { findMany: async () => [contractRow()] },
    });

    const [result] = await service.search('220526-DEL', AUTHORIZED_ACTOR);

    expect(result).not.toHaveProperty('badge');
  });

  it('returns no contracts when the database is unavailable, without failing the rest of the search', async () => {
    const service = buildService(
      NO_TRADES,
      [{ id: 'c-1', displayName: 'Vossberg', legalName: 'Vossberg KG', countryCode: 'DE' }],
      { connectionEnabled: false },
    );

    const results = await service.search('Vossberg', AUTHORIZED_ACTOR);

    expect(results.map((r) => r.type)).toEqual(['company']);
  });
});

describe('global search enforces canonical company visibility', () => {
  function company(id: string, managerUserId: string | null, displayName = `Search Co ${id}`) {
    return {
      id, tenantId: 'tenant-1', managerUserId, displayName,
      legalName: displayName, isActive: true, countryCode: 'IL',
      roles: [{ roleType: 'customer' }], contacts: [],
    };
  }

  const COMPANY_ROWS = [
    company('unassigned', null),
    company('other-managed', 'another-reader'),
    company('managed', 'reader-1'),
    company('e2e-visible', 'reader-1', 'E2E Contract Customer'),
  ];

  function row(id: string, companyId: string, createdAt: number, tenantId = 'tenant-1') {
    const parent = COMPANY_ROWS.find((company) => company.id === companyId)!;
    return {
      ...contractRow({ id }), companyId, tenantId, createdAt,
      contractNo: `CTR-${id}`, number: `PAPER-${id}`, numberNormalized: `paper-${id}`,
      company: { displayName: parent.displayName },
    };
  }

  const CONTRACT_ROWS = [
    ...Array.from({ length: 4 }, (_, i) => row(`hidden-${i}`, 'unassigned', 100 + i)),
    row('other-managed', 'other-managed', 99),
    ...Array.from({ length: 5 }, (_, i) => row(`allowed-${i}`, 'managed', 10 + i)),
    row('allowed-e2e', 'e2e-visible', 1),
    row('foreign', 'managed', 200, 'tenant-foreign'),
  ];

  function harness(rows = CONTRACT_ROWS, companyRows = COMPANY_ROWS) {
    const loadCompanies = jest.fn().mockResolvedValue(companyRows);
    const companies = new CompaniesService(
      {
        connectionEnabled: true, crmCompany: { findMany: loadCompanies },
      } as unknown as PrismaService,
      {} as AuditService,
      { getTenantId: () => 'tenant-1' } as TenantContextService,
    );
    const listCompanies = jest.spyOn(companies, 'listCompanies');
    // Emulate database predicates and limit, never the visibility policy.
    // The real CompaniesService must produce the allowed company IDs.
    const findMany = jest.fn(async (args: {
      where: { tenantId: string; companyId?: { in: string[] } };
      take: number;
    }) => rows
      .filter((row) => row.tenantId === args.where.tenantId)
      .filter((row) => !args.where.companyId || args.where.companyId.in.includes(row.companyId))
      .sort((a, b) => b.createdAt - a.createdAt || b.id.localeCompare(a.id))
      .slice(0, args.take));
    const products = { listProducts: jest.fn().mockResolvedValue([
      { id: 'product-1', internalCode: 'CTR-TOOL', defaultName: 'Tool', brand: 'Brand' },
    ]) };
    const trades = { list: jest.fn().mockResolvedValue([tradeRecord()]) };
    const prisma = { connectionEnabled: true, crmContract: { findMany } };
    const service = new SearchService(
      companies,
      products as unknown as ProductsService,
      { listRfqs: async () => [] } as unknown as RfqsService,
      { listQuotations: async () => [] } as unknown as QuotationsService,
      { listSalesOrders: async () => [] } as unknown as SalesOrdersService,
      { listPurchaseOrders: async () => [] } as unknown as ProcurementService,
      { listShipments: async () => [] } as unknown as LogisticsService,
      trades as unknown as DirectTradeRecordService,
      prisma as unknown as PrismaService,
      { getTenantId: () => 'tenant-1' } as TenantContextService,
    );
    return { service, companies, listCompanies, loadCompanies, findMany, products, trades, prisma };
  }

  const manager: AuthUser = { ...AUTHORIZED_ACTOR, roles: ['sales_manager'] };

  it.each([
    ['missing actor', undefined],
    ['technologist without permission', { ...manager, roles: ['technologist'], permissions: [] }],
    ['full-access role without permission', { ...AUTHORIZED_ACTOR, permissions: [] }],
  ] as Array<[string, AuthUser | undefined]>)('denies both protected slices for %s without querying them', async (_label, actor) => {
    const h = harness();
    const results = await h.service.search('Search Co', actor);

    expect(results.map((result) => result.type)).toEqual(['product']);
    expect(h.listCompanies).not.toHaveBeenCalled();
    expect(h.loadCompanies).not.toHaveBeenCalled();
    expect(h.findMany).not.toHaveBeenCalled();
    // Trades need purchase_order.read, which none of these readers hold (#39).
    expect(h.trades.list).not.toHaveBeenCalled();
    expect(h.products.listProducts).toHaveBeenCalledWith('Search Co');
  });

  it('filters company hits with the same actor before limiting and hides every unassigned field', async () => {
    const h = harness();
    const results = await h.service.search('Search Co', manager);

    expect(results.filter((result) => result.type === 'company')).toEqual([
      { type: 'company', id: 'managed', title: 'Search Co managed',
        subtitle: 'Search Co managed · IL', href: '/app/companies/managed' },
    ]);
    expect(h.listCompanies.mock.calls[0]).toEqual(['Search Co', undefined, manager]);
    expect(h.listCompanies.mock.calls[0][2]).toBe(manager);
    const serialized = JSON.stringify(results);
    for (const excluded of ['unassigned', 'other-managed', 'hidden-']) {
      expect(serialized).not.toContain(excluded);
    }
  });

  it('applies tenant and visible IDs before take so newer hidden rows do not starve allowed contracts', async () => {
    const h = harness();
    const results = await h.service.search('CTR-', manager);

    expect(results.filter((result) => result.type === 'contract').map((result) => result.id))
      .toEqual(['allowed-4', 'allowed-3', 'allowed-2', 'allowed-1']);
    expect(h.findMany).toHaveBeenCalledWith(expect.objectContaining({
      where: expect.objectContaining({
        tenantId: 'tenant-1', companyId: { in: ['managed', 'e2e-visible'] },
      }),
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: 4,
    }));
  });

  it('limits company hits only after filtering hidden earlier matches', async () => {
    const h = harness([], [
      ...Array.from({ length: 4 }, (_, i) => company(`hidden-company-${i}`, null)),
      ...Array.from({ length: 5 }, (_, i) => company(`visible-company-${i}`, manager.id)),
    ]);
    const results = await h.service.search('Search Co', manager);

    expect(results.filter((result) => result.type === 'company').map((result) => result.id))
      .toEqual(['visible-company-0', 'visible-company-1', 'visible-company-2', 'visible-company-3']);
  });

  it.each<[string, string[]]>([
    ['mixed full-access role', ['sales_manager', 'director']],
    ['custom read-only role', ['custom_reader']],
  ])('preserves canonical visibility for a permitted %s', async (_label, roles) => {
    const h = harness();
    const results = await h.service.search('Search Co', { ...manager, roles });

    expect(results.filter((result) => result.type === 'company').map((result) => result.id))
      .toEqual(['unassigned', 'other-managed', 'managed']);
    expect(results.filter((result) => result.type === 'contract').map((result) => result.id))
      .toEqual(['hidden-3', 'hidden-2', 'hidden-1', 'hidden-0']);
    expect(h.findMany.mock.calls[0][0].where.companyId?.in)
      .toEqual(['unassigned', 'other-managed', 'managed', 'e2e-visible']);
  });

  it('finds an allowed E2E company contract whose name does not match its paper number', async () => {
    const h = harness([row('allowed-e2e', 'e2e-visible', 1)]);
    const results = await h.service.search('PAPER-allowed-e2e', manager);

    expect(results.filter((result) => result.type === 'company')).toEqual([]);
    expect(results.filter((result) => result.type === 'contract')).toEqual([
      { type: 'contract', id: 'allowed-e2e', title: 'CTR-allowed-e2e',
        subtitle: 'PAPER-allowed-e2e · E2E Contract Customer', href: '/app/contracts/allowed-e2e' },
    ]);
  });

  it('does not query contracts when no parent company is visible', async () => {
    const h = harness(CONTRACT_ROWS, [company('unassigned', null)]);
    const results = await h.service.search('Search Co', manager);

    expect(results.map((result) => result.type)).toEqual(['product']);
    expect(h.findMany).not.toHaveBeenCalled();
  });

  it('does not query any source for a short or empty query', async () => {
    const h = harness();
    expect(await h.service.search('a', manager)).toEqual([]);
    expect(await h.service.search('   ', manager)).toEqual([]);
    expect(h.listCompanies).not.toHaveBeenCalled();
    expect(h.loadCompanies).not.toHaveBeenCalled();
    expect(h.findMany).not.toHaveBeenCalled();
    expect(h.products.listProducts).not.toHaveBeenCalled();
    expect(h.trades.list).not.toHaveBeenCalled();
  });

  it('keeps permitted companies and other sources when contract storage is disabled', async () => {
    const h = harness();
    h.prisma.connectionEnabled = false;
    const results = await h.service.search('Search Co', {
      ...manager, permissions: ['companies.read', 'purchase_order.read'],
    });

    expect(results.map((result) => result.type)).toEqual(['company', 'trade', 'product']);
    expect(h.findMany).not.toHaveBeenCalled();
  });

  it('propagates real contract delegate errors', async () => {
    const h = harness();
    h.findMany.mockRejectedValueOnce(new Error('contract query failed'));
    await expect(h.service.search('CTR-', manager)).rejects.toThrow('contract query failed');
  });
});
