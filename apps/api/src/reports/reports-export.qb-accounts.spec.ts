import { ReportsExportService } from './reports-export.service';

// Risk: the QuickBooks CSV must carry the account codes configured by the
// acting organisation (tenant) - not the built-in defaults, and never another
// tenant's codes.

type Mapping = {
  salesRevenue: string;
  accountsReceivable: string;
  costOfGoods: string;
  freightLandedCost: string;
  accountsPayable: string;
  customerDeposits: string;
};

const MAPPING_A: Mapping = {
  salesRevenue: '4001',
  accountsReceivable: '1201',
  costOfGoods: '5001',
  freightLandedCost: '5101',
  accountsPayable: '2001',
  customerDeposits: '2101',
};
const MAPPING_B: Mapping = {
  salesRevenue: '4900',
  accountsReceivable: '1900',
  costOfGoods: '5900',
  freightLandedCost: '5990',
  accountsPayable: '2900',
  customerDeposits: '2990',
};

function build(mappings: Record<string, Mapping | null>) {
  let currentTenant = 'tenant-a';
  const prisma = {
    connectionEnabled: true,
    salesOrder: {
      findMany: jest.fn(async () => [
        {
          orderNo: 'SO-1',
          customerCompanyName: 'Acme',
          createdAt: new Date('2026-03-01T10:00:00Z'),
          totalAmount: '100.50',
          currencyCode: 'USD',
          paymentTerms: 'Net 30',
        },
      ]),
    },
    procPurchaseOrder: {
      findMany: jest.fn(async () => [
        {
          poNo: 'PO-1',
          supplierCompanyName: 'Supplier',
          createdAt: new Date('2026-03-02T10:00:00Z'),
          totalAmount: '40',
          currencyCode: 'EUR',
          sourceOfferJson: null,
        },
      ]),
    },
    finBalanceEntry: {
      findMany: jest.fn(async () => [
        {
          kind: 'receivable',
          referenceNo: 'R-1',
          referenceType: 'sales_order',
          companyName: 'Acme',
          updatedAt: new Date('2026-03-03T10:00:00Z'),
          amount: '10',
          currencyCode: 'USD',
        },
        {
          kind: 'payable',
          referenceNo: 'P-1',
          referenceType: 'purchase_order',
          companyName: 'Supplier',
          updatedAt: new Date('2026-03-04T10:00:00Z'),
          amount: '20',
          currencyCode: 'EUR',
        },
      ]),
    },
  };
  const getQbMapping = jest.fn(
    async (tenantId: string) => mappings[tenantId] ?? null,
  );
  const service = new ReportsExportService(
    {} as never,
    prisma as never,
    { getTenantId: () => currentTenant } as never,
    { getQbMapping } as never,
  );
  return {
    service,
    prisma,
    getQbMapping,
    asTenant: (id: string) => {
      currentTenant = id;
    },
  };
}

const cols = (csv: string, rowIndex: number) =>
  csv.split('\n')[rowIndex]!.split(',');

describe('ReportsExportService.getQbExportCsv account codes', () => {
  it('loads the mapping of the acting tenant', async () => {
    const { service, getQbMapping } = build({ 'tenant-a': MAPPING_A });
    await service.getQbExportCsv({ type: 'invoice' });
    expect(getQbMapping).toHaveBeenCalledTimes(1);
    expect(getQbMapping).toHaveBeenCalledWith('tenant-a');
  });

  it('invoice rows carry the tenant revenue and receivable accounts', async () => {
    const { service } = build({ 'tenant-a': MAPPING_A });
    const csv = await service.getQbExportCsv({ type: 'invoice' });
    expect(cols(csv, 1).slice(-2)).toEqual(['4001', '1201']);
  });

  it('bill rows carry the tenant cost-of-goods and payable accounts', async () => {
    const { service } = build({ 'tenant-a': MAPPING_A });
    const csv = await service.getQbExportCsv({ type: 'bill' });
    expect(cols(csv, 1).slice(-2)).toEqual(['5001', '2001']);
  });

  it('payment rows use the receivable account for customer payments and the payable account for bill payments', async () => {
    const { service } = build({ 'tenant-a': MAPPING_A });
    const csv = await service.getQbExportCsv({ type: 'payment' });
    expect(cols(csv, 1)[0]).toBe('Payment');
    expect(cols(csv, 1).at(-1)).toBe('1201');
    expect(cols(csv, 2)[0]).toBe('BillPayment');
    expect(cols(csv, 2).at(-1)).toBe('2001');
  });

  it('two tenants exporting the same data get their own codes, in either order', async () => {
    const { service, asTenant } = build({
      'tenant-a': MAPPING_A,
      'tenant-b': MAPPING_B,
    });

    asTenant('tenant-b');
    const csvB = await service.getQbExportCsv({ type: 'invoice' });
    asTenant('tenant-a');
    const csvA = await service.getQbExportCsv({ type: 'invoice' });

    expect(cols(csvB, 1).slice(-2)).toEqual(['4900', '1900']);
    expect(cols(csvA, 1).slice(-2)).toEqual(['4001', '1201']);
    expect(csvA).not.toContain('4900');
    expect(csvB).not.toContain('4001');
  });

  it('a tenant without its own mapping never receives another tenant codes', async () => {
    const { service, asTenant } = build({ 'tenant-a': MAPPING_A });
    asTenant('tenant-b');
    const csv = await service.getQbExportCsv({ type: 'invoice' });
    for (const code of Object.values(MAPPING_A))
      expect(csv).not.toContain(code);
  });

  it('reads source documents only for the acting tenant', async () => {
    const { service, prisma } = build({ 'tenant-a': MAPPING_A });
    await service.getQbExportCsv({ type: 'invoice' });
    await service.getQbExportCsv({ type: 'bill' });
    await service.getQbExportCsv({ type: 'payment' });
    for (const fn of [
      prisma.salesOrder.findMany,
      prisma.procPurchaseOrder.findMany,
      prisma.finBalanceEntry.findMany,
    ]) {
      expect(
        (fn.mock.calls[0] as unknown as [{ where: { tenantId: string } }])[0]
          .where.tenantId,
      ).toBe('tenant-a');
    }
  });
});
