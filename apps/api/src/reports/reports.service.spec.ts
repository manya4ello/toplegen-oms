import { Prisma } from '@prisma/client';
import { ReportsService } from './reports.service';

describe('ReportsService open payables', () => {
  const tenantId = 'open-payables-tenant';
  const payable = { tenantId, kind: 'payable', currencyCode: 'USD', amount: '0.00', dueDate: '2099-04-01' };
  const rows = [
    { ...payable, status: 'scheduled', companyName: 'Supplier', amount: '25.00', dueDate: '2099-04-02' },
    { ...payable, status: 'cancelled', companyName: 'Supplier' },
    { ...payable, status: 'cancelled', companyName: 'Cancelled only', currencyCode: 'ILS' },
    { ...payable, status: 'settled', companyName: 'Settled only', currencyCode: 'ILS' },
  ];

  function build() {
    // Emulate the status predicate at the database boundary, so the assertions
    // exercise the public projections rather than prescribing a query shape.
    const findMany = jest.fn(async ({ where }: {
      where: { tenantId: string; kind: string; status?: { not?: string; notIn?: string[] } };
    }) => rows.filter((row) =>
      row.tenantId === where.tenantId && row.kind === where.kind &&
      row.status !== where.status?.not && !where.status?.notIn?.includes(row.status),
    ));
    const count = jest.fn().mockResolvedValue(0);
    const convertToIls = jest.fn(async (amount: number, currency: string) =>
      currency === 'USD' ? amount * 4 : amount,
    );
    const service = new ReportsService(
      {} as never,
      { convertToIls } as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
      {
        connectionEnabled: true,
        finBalanceEntry: { count, findMany },
        salesRfq: { count },
        salesOrder: { count },
        sysAlert: { count },
        logShipment: { count },
      } as never,
      { getTenantId: () => tenantId } as never,
    );
    return { service, convertToIls };
  }

  it('omits cancelled payables from supplier groups and their oldest due dates', async () => {
    const { service } = build();
    await expect(service.getApReport({})).resolves.toMatchObject({
      lines: [{ companyName: 'Supplier', currencyCode: 'USD', totalOwed: '25.00', oldestDueDate: '2099-04-02' }],
    });
  });

  it('totals only open payables in the dashboard currency conversion', async () => {
    const { service, convertToIls } = build();
    await expect(service.getDashboardWidgets()).resolves.toMatchObject({ totalApIls: 100 });
    expect(convertToIls.mock.calls).toEqual([[25, 'USD']]);
  });
});

describe('ReportsService U18 margin report', () => {
  const tenantId = 'u18-reports-tenant';
  const salesOrderFindMany = jest.fn();
  const service = new ReportsService(
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {} as never,
    {
      connectionEnabled: true,
      salesOrder: { findMany: salesOrderFindMany },
    } as never,
    { getTenantId: () => tenantId } as never,
  );

  beforeEach(() => salesOrderFindMany.mockReset());

  it('uses the normalized base-currency snapshot for planned, expected and actual margin', async () => {
    salesOrderFindMany.mockResolvedValue([
      {
        orderNo: 'SO-U18-REPORT-1',
        customerCompanyName: 'Margin Customer',
        responsibleUserName: 'Finance Owner',
        confirmedAt: new Date('2026-07-01T10:00:00.000Z'),
        createdAt: new Date('2026-06-30T10:00:00.000Z'),
        totalAmount: 'USD 1000.00',
        currencyCode: 'USD',
        marginSnapshot: {
          currencyCode: 'ILS',
          revenueAmount: new Prisma.Decimal('3600.00'),
          plannedCostAmount: new Prisma.Decimal('1800.00'),
          expectedCostAmount: new Prisma.Decimal('2070.00'),
          actualCostAmount: new Prisma.Decimal('1980.00'),
          landedCostAmount: new Prisma.Decimal('180.00'),
          currencyEffectAmount: new Prisma.Decimal('70.00'),
          returnCreditAmount: new Prisma.Decimal('100.00'),
          plannedMarginPct: new Prisma.Decimal('50.0000'),
          expectedMarginPct: new Prisma.Decimal('37.5000'),
          actualMarginPct: new Prisma.Decimal('40.5714'),
          calculationState: 'available',
          unavailableReasonsJson: [],
          calculatedAt: new Date('2026-07-14T10:00:00.000Z'),
        },
      },
    ]);

    const report = await service.getMarginReport({});
    expect(report.lines[0]).toEqual(
      expect.objectContaining({
        baseCurrencyCode: 'ILS',
        revenueAmount: '3600.00',
        expectedCostAmount: '2070.00',
        landedCostAmount: '180.00',
        currencyEffectAmount: '70.00',
        plannedMarginPct: 50,
        expectedMarginPct: 37.5,
        actualMarginPct: 40.5714,
        calculationState: 'available',
      }),
    );
    expect(report.avgExpectedMarginPct).toBe(37.5);
    expect(report.partialCount).toBe(0);
    expect(report.unavailableCount).toBe(0);
    expect(salesOrderFindMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({ tenantId }),
        include: { marginSnapshot: true },
      }),
    );
  });

  it('reports a missing snapshot as unavailable rather than inventing zero margin', async () => {
    salesOrderFindMany.mockResolvedValue([
      {
        orderNo: 'SO-U18-REPORT-2',
        customerCompanyName: 'Unavailable Customer',
        responsibleUserName: 'Finance Owner',
        confirmedAt: null,
        createdAt: new Date('2026-07-02T10:00:00.000Z'),
        totalAmount: 'TRY 500.00',
        currencyCode: 'TRY',
        marginSnapshot: null,
      },
    ]);

    const report = await service.getMarginReport({});
    expect(report.lines[0]).toEqual(
      expect.objectContaining({
        revenueAmount: null,
        plannedMarginPct: null,
        expectedMarginPct: null,
        actualMarginPct: null,
        calculationState: 'unavailable',
        unavailableReasons: ['margin_snapshot_missing'],
      }),
    );
    expect(report.avgActualMarginPct).toBeNull();
    expect(report.unavailableCount).toBe(1);
  });
});
