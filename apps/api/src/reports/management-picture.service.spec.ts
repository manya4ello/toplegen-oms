import { ManagementPictureService } from './management-picture.service';

describe('ManagementPictureService', () => {
  const now = new Date('2026-07-15T12:00:00.000Z');

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(now);
  });

  afterEach(() => jest.useRealTimers());

  function setup(connectionEnabled = true) {
    const workItems = {
      getWorkItems: jest.fn().mockResolvedValue({
        total: 1,
        limit: 20,
        offset: 0,
        summary: {
          total: 1,
          open: 0,
          waiting: 1,
          overdue: 1,
          stale: 0,
          exceptions: 1,
          uncontrolled: 0,
        },
        items: [
          {
            id: 'task-1',
            taskNo: 'TASK-1',
            title: 'Supplier decision',
            status: 'waiting',
            priority: 'high',
            processKey: 'procurement',
            responsibleRoleCode: 'purchaser',
            assigneeName: 'Buyer',
            waitingPartyType: 'supplier',
            waitingPartyName: 'Supplier Ltd',
            waitingReason: 'Confirmation',
            dueDate: '2026-07-14T00:00:00.000Z',
            isOverdue: true,
            isException: true,
            exceptionReason: 'changed_terms',
            nextAction: 'Decide whether to accept',
            companyName: 'Customer Ltd',
            updatedAt: '2026-07-15T10:00:00.000Z',
          },
        ],
      }),
    };
    const captures = {
      getLiveMetrics: jest.fn().mockResolvedValue({
        window: {
          from: '2026-07-01T00:00:00.000Z',
          to: '2026-07-15T23:59:59.999Z',
        },
        availability: 'available',
        unavailableReason: null,
        sourceFreshnessAt: '2026-07-15T09:00:00.000Z',
        metrics: [
          {
            code: 'controlled_work_coverage_rate',
            availability: 'available',
            value: 0.9,
            unit: 'ratio',
            unavailableReason: null,
            sampleSize: 10,
          },
        ],
      }),
    };
    const inventory = {
      getInventoryWorkspace: jest.fn().mockResolvedValue({
        balances: [
          {
            productId: 'product-1',
            productName: 'Insert',
            uom: 'pcs',
            onHandQty: 10,
            reservedQty: 4,
            availableQty: 6,
            inboundQty: 2,
            outboundQty: 0,
            quarantineQty: 0,
            lastMovementAt: '2026-03-01T00:00:00.000Z',
          },
        ],
        movements: [],
      }),
    };
    const liquidity = {
      getLiquidityPicture: jest.fn().mockResolvedValue({
        baseCurrencyCode: 'ILS',
        totalBaseAmount: '1000.00',
        state: 'available',
        generatedAt: now.toISOString(),
        accounts: [
          {
            id: 'cash-1',
            accountName: 'Main bank',
            accountType: 'bank',
            currencyCode: 'ILS',
            balanceAmount: '1000.00',
            baseAmount: '1000.00',
            status: 'available',
            source: 'manual',
            freshness: {
              at: '2026-07-15T08:00:00.000Z',
              stale: false,
            },
            unavailableReason: null,
          },
        ],
      }),
    };
    const vat = {
      listRecoveries: jest.fn().mockResolvedValue({
        generatedAt: now.toISOString(),
        availableSources: [],
        items: [
          {
            status: 'claimable',
            currencyCode: 'ILS',
            vatAmount: '170.00',
            freshness: { at: '2026-07-15T08:30:00.000Z', stale: false },
          },
        ],
      }),
    };
    const marginSnapshot = {
      currencyCode: 'ILS',
      revenueAmount: { toString: () => '3600.00', valueOf: () => 3600 },
      plannedMarginPct: { toNumber: () => 40 },
      expectedMarginPct: { toNumber: () => 35 },
      actualMarginPct: { toNumber: () => 32 },
      calculationState: 'available',
      calculatedAt: new Date('2026-07-15T09:30:00.000Z'),
    };
    const order = {
      id: 'order-1',
      orderNo: 'SO-1',
      customerCompanyName: 'Customer Ltd',
      status: 'confirmed',
      createdAt: new Date('2026-07-01T00:00:00.000Z'),
      updatedAt: new Date('2026-07-15T09:30:00.000Z'),
      confirmedAt: new Date('2026-07-02T00:00:00.000Z'),
      promisedDate: '2026-07-10',
      totalAmount: 'USD 1000.00',
      currencyCode: 'USD',
      marginSnapshot,
    };
    const prisma = {
      connectionEnabled,
      salesOrder: {
        findMany: jest
          .fn()
          .mockResolvedValueOnce([order])
          .mockResolvedValueOnce([order]),
      },
      procPurchaseOrderLine: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'po-line-1',
            uom: 'pcs',
            currencyCode: 'USD',
            unitCost: 10,
            confirmedQty: 10,
            supplierDispatchedQty: 4,
            receivedQty: 2,
            updatedAt: new Date('2026-07-15T09:00:00.000Z'),
          },
        ]),
      },
      finBalanceEntry: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'balance-1',
            companyId: 'company-1',
            companyName: 'Customer Ltd',
            referenceNo: 'SO-1',
            sourceSalesOrderId: 'order-1',
            dueDate: '2026-07-10',
            openAmount: { toFixed: () => '500.00', valueOf: () => 500 },
            currencyCode: 'USD',
            followUpOwner: 'Finance',
            updatedAt: new Date('2026-07-15T08:00:00.000Z'),
          },
        ]),
      },
      task: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'task-1', companyId: 'company-1', salesOrderId: 'order-1' },
        ]),
      },
      captureEvent: {
        findMany: jest.fn().mockResolvedValue([
          {
            captureId: 'capture-1',
            interventionCause: 'manager_decision',
            occurredAt: new Date('2026-07-15T07:00:00.000Z'),
          },
        ]),
      },
      aiExecutionMetric: {
        findMany: jest.fn().mockResolvedValue([
          {
            id: 'ai-1',
            interventionReason: 'poor_model_output',
            createdAt: new Date('2026-07-15T07:30:00.000Z'),
          },
        ]),
      },
      systemSettings: {
        findUnique: jest.fn().mockResolvedValue(null),
      },
    };
    const reports = {
      getMarginReport: jest.fn().mockResolvedValue({
        lines: [{ calculatedAt: '2026-07-15T09:30:00.000Z' }],
        avgPlannedMarginPct: 40,
        avgExpectedMarginPct: 35,
        avgActualMarginPct: 32,
        partialCount: 0,
        unavailableCount: 0,
        generatedAt: now.toISOString(),
      }),
    };
    const service = new ManagementPictureService(
      prisma as never,
      { getTenantId: () => 'tenant-1' } as never,
      workItems as never,
      captures as never,
      inventory as never,
      liquidity as never,
      vat as never,
      reports as never,
    );
    return { service, prisma, workItems, order };
  }

  const actor = {
    id: 'user-1',
    tenantId: 'tenant-1',
    login: 'director@example.test',
    displayName: 'Director',
    roles: ['director'],
    permissions: ['tasks.oversee'],
  };

  const query = {
    dateFrom: '2026-07-01',
    dateTo: '2026-07-15',
    workLimit: 20,
    workOffset: 0,
    portfolioLimit: 20,
    portfolioOffset: 0,
    waitingPartyType: 'supplier' as const,
    exception: true,
  };

  it('reconciles operational stages and keeps drill-down, freshness and unavailable valuation explicit', async () => {
    const { service, workItems } = setup();

    const picture = await service.getPicture(actor, query);

    expect(workItems.getWorkItems).toHaveBeenCalledWith(
      actor,
      expect.objectContaining({
        scope: 'all',
        waitingPartyType: 'supplier',
        exception: true,
        search: undefined,
        dueFrom: undefined,
        dueTo: undefined,
      }),
    );
    expect(picture.orderIntake).toMatchObject({
      count: 1,
      nativeTotals: [{ currencyCode: 'USD', amount: '1000.00' }],
      baseCurrencyCode: 'ILS',
      baseRevenueAmount: '3600.00',
      avgActualMarginPct: 32,
    });
    expect(picture.unshippedPortfolio.items[0]).toMatchObject({
      orderNo: 'SO-1',
      overdue: true,
      marginState: 'available',
    });
    expect(picture.workingCapital.stages[0]).toMatchObject({
      code: 'ordered_not_shipped',
      quantities: [{ uom: 'pcs', quantity: 6 }],
      nativeAmounts: [{ currencyCode: 'USD', amount: '60.00' }],
    });
    expect(picture.workingCapital.stages[1]).toMatchObject({
      code: 'in_transit',
      quantities: [{ uom: 'pcs', quantity: 2 }],
      nativeAmounts: [{ currencyCode: 'USD', amount: '20.00' }],
    });
    expect(picture.workingCapital.stages[3]).toMatchObject({
      code: 'free_stock',
      itemCount: 0,
      quantities: [],
    });
    expect(picture.workingCapital.stages[4]).toMatchObject({
      code: 'slow_or_excess_stock',
      itemCount: 1,
      quantities: [{ uom: 'pcs', quantity: 6 }],
      unavailableReasons: [
        'native_valuation_unavailable',
        'excess_threshold_not_configured',
      ],
    });
    expect(picture.receivables.items[0]).toMatchObject({
      overdue: true,
      relatedOpenWorkCount: 1,
    });
    expect(picture.liquidity.lineage.stale).toBe(false);
    expect(picture.measurement.managementPictureReadiness).toMatchObject({
      state: 'partial',
      availableSections: 9,
      requiredSections: 9,
    });
  });

  it('counts a past-due open sales order as overdue in the portfolio', async () => {
    const { service } = setup();

    const picture = await service.getPicture(actor, query);

    // SO-1 is promised 2026-07-10 and still unshipped on 2026-07-15.
    expect(picture.unshippedPortfolio.items[0]).toMatchObject({
      orderNo: 'SO-1',
      overdue: true,
    });
    // Before BUG-191 a late order never reached any Overdue counter: the only
    // one on the page came from the task queue.
    expect(picture.unshippedPortfolio.overdueCount).toBe(1);
  });

  it('does not count an unshipped order whose promised date has not arrived', async () => {
    const { service, prisma, order } = setup();
    // Same order, promised after today (system time is 2026-07-15).
    const notYetDue = { ...order, promisedDate: '2026-07-20' };
    prisma.salesOrder.findMany
      .mockReset()
      .mockResolvedValueOnce([notYetDue])
      .mockResolvedValueOnce([notYetDue]);

    const picture = await service.getPicture(actor, query);

    expect(picture.unshippedPortfolio.items[0]).toMatchObject({
      overdue: false,
    });
    expect(picture.unshippedPortfolio.overdueCount).toBe(0);
  });

  it('filters and paginates the portfolio by its displayed overdue state', async () => {
    const { service, prisma, order } = setup();
    const customerPo = { ...order, origin: 'direct', sourceType: 'customer_purchase_order' };
    const orders = [
      { ...customerPo, id: 'new-unconfirmed', promisedDate: '', promisedDateConfirmed: false },
      { ...customerPo, id: 'past-confirmed', promisedDate: '2026-07-10', promisedDateConfirmed: true },
      { ...customerPo, id: 'legacy-unconfirmed', promisedDate: '2026-07-01', promisedDateConfirmed: null },
      { ...customerPo, id: 'future-confirmed', promisedDate: '2026-07-20', promisedDateConfirmed: true },
    ];
    prisma.salesOrder.findMany.mockReset().mockResolvedValue(orders);

    const all = (await service.getPicture(actor, query)).unshippedPortfolio;
    expect(all.items.map(({ id, promisedDate, overdue }) => ({ id, promisedDate, overdue }))).toEqual([
      { id: 'new-unconfirmed', promisedDate: '', overdue: false },
      { id: 'past-confirmed', promisedDate: '2026-07-10', overdue: true },
      { id: 'legacy-unconfirmed', promisedDate: '', overdue: false },
      { id: 'future-confirmed', promisedDate: '2026-07-20', overdue: false },
    ]);
    expect(all).toMatchObject({ total: 4, overdueCount: 1 });

    const overdue = (await service.getPicture(actor, { ...query, overdue: true })).unshippedPortfolio;
    expect(overdue).toMatchObject({ total: 1, overdueCount: 1 });
    expect(overdue.items).toEqual(all.items.filter(order => order.overdue));

    const current = (await service.getPicture(actor, { ...query, overdue: false })).unshippedPortfolio;
    expect(current).toMatchObject({ total: 3, overdueCount: 0 });
    expect(current.items).toEqual(all.items.filter(order => !order.overdue));

    const page = (await service.getPicture(actor, { ...query, overdue: false, portfolioLimit: 1, portfolioOffset: 1 })).unshippedPortfolio;
    expect(page).toMatchObject({ total: 3, overdueCount: 0, limit: 1, offset: 1, nativeTotals: current.nativeTotals });
    expect(page.items).toEqual(current.items.slice(1, 2));
    for (const index of [1, 3, 5, 7]) {
      expect(prisma.salesOrder.findMany.mock.calls[index]?.[0].where.AND[0]).not.toHaveProperty('promisedDate');
    }
  });

  it('keeps a freshly queried portfolio fresh even when its orders have not changed', async () => {
    const { service, prisma, order } = setup();
    const staleWithoutMargin = {
      ...order,
      marginSnapshot: null,
      updatedAt: new Date('2026-07-12T09:00:00.000Z'),
    };
    // The first query is order intake; the second is the unshipped portfolio.
    prisma.salesOrder.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([staleWithoutMargin]);

    const picture = await service.getPicture(actor, query);

    expect(picture.unshippedPortfolio.lineage).toMatchObject({
      state: 'available',
      stale: false,
      freshnessAt: now.toISOString(),
    });
    expect(picture.unshippedPortfolio.total).toBe(1);
    expect(picture.unshippedPortfolio.items[0]).toMatchObject({
      orderNo: 'SO-1',
      marginState: 'partial',
      plannedMarginPct: null,
      expectedMarginPct: null,
      actualMarginPct: null,
    });
    expect(picture.unshippedPortfolio.lineage.unavailableReasons).toEqual([]);
  });

  it('preserves unavailable margin metadata without hiding the live order', async () => {
    const { service, prisma, order } = setup();
    const unavailableMargin = {
      ...order,
      marginSnapshot: {
        ...order.marginSnapshot,
        calculationState: 'unavailable',
        plannedMarginPct: null,
        expectedMarginPct: null,
        actualMarginPct: null,
      },
    };
    prisma.salesOrder.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([unavailableMargin]);

    const picture = await service.getPicture(actor, query);

    expect(picture.unshippedPortfolio.lineage.state).toBe('available');
    expect(picture.unshippedPortfolio.items[0]).toMatchObject({
      orderNo: 'SO-1',
      marginState: 'unavailable',
      plannedMarginPct: null,
      expectedMarginPct: null,
      actualMarginPct: null,
    });
  });

  it('preserves an unavailable margin snapshot without hiding the sales order', async () => {
    const { service, prisma, order } = setup();
    const unavailableMargin = {
      ...order,
      marginSnapshot: {
        ...order.marginSnapshot,
        calculationState: 'unavailable',
        plannedMarginPct: null,
        expectedMarginPct: null,
        actualMarginPct: null,
      },
    };
    prisma.salesOrder.findMany
      .mockReset()
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([unavailableMargin]);

    const picture = await service.getPicture(actor, query);

    expect(picture.unshippedPortfolio.lineage.state).toBe('available');
    expect(picture.unshippedPortfolio.items[0]).toMatchObject({
      orderNo: 'SO-1',
      marginState: 'unavailable',
      plannedMarginPct: null,
      expectedMarginPct: null,
      actualMarginPct: null,
    });
  });

  it('attributes interventions to the five explicit causes without merging evidence sources', async () => {
    const { service } = setup();

    const picture = await service.getPicture(actor, query);

    expect(picture.interventions.total).toBe(2);
    expect(picture.interventions.byCause).toEqual(
      expect.arrayContaining([
        { cause: 'manager_decision', count: 1 },
        { cause: 'poor_model_output', count: 1 },
        { cause: 'product_failure', count: 0 },
      ]),
    );
    expect(picture.interventions.evidence.map((item) => item.sourceType)).toEqual([
      'ai_execution',
      'capture',
    ]);
  });

  it('marks intervention metrics partial instead of silently truncating a busy window', async () => {
    const { service, prisma } = setup();
    prisma.captureEvent.findMany.mockResolvedValue(
      Array.from({ length: 101 }, (_, index) => ({
        captureId: `capture-${index}`,
        interventionCause: 'manager_decision',
        occurredAt: new Date(now.getTime() - index * 1000),
      })),
    );

    const picture = await service.getPicture(actor, query);

    expect(prisma.captureEvent.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ take: 101 }),
    );
    expect(picture.interventions.lineage).toMatchObject({
      state: 'partial',
      unavailableReasons: ['intervention_window_truncated'],
    });
    expect(picture.measurement.managementPictureReadiness.state).toBe('partial');
  });

  it('reports every section as unavailable when the authoritative database is offline', async () => {
    const { service, prisma, workItems } = setup(false);

    const picture = await service.getPicture(actor, query);

    expect(workItems.getWorkItems).not.toHaveBeenCalled();
    expect(prisma.salesOrder.findMany).not.toHaveBeenCalled();
    expect(picture.openWork.lineage.state).toBe('unavailable');
    expect(picture.orderIntake.baseRevenueAmount).toBe('0.00');
    expect(picture.liquidity.totalBaseAmount).toBeNull();
    expect(picture.measurement.managementPictureReadiness).toMatchObject({
      state: 'unavailable',
      value: 0,
    });
  });
});
