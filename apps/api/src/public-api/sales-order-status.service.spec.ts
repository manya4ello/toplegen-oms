import { NotFoundException } from '@nestjs/common';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { SalesOrderStatusService } from './sales-order-status.service';

const ALL_READS: PermissionCode[] = [
  'sales_order.read',
  'shipment.read',
  'purchase_order.read',
  'tasks.read',
];

function actor(permissions: PermissionCode[] = ALL_READS): AuthUser {
  return {
    id: 'agent',
    tenantId: 'tenant-1',
    login: 'agent',
    displayName: 'Agent',
    roles: ['service_agent'],
    permissions,
    principalType: 'service',
  };
}

function line(overrides: Record<string, unknown> = {}) {
  return {
    id: 'line-1',
    requestedText: 'Synthetic insert',
    productName: 'Synthetic insert',
    quantity: 10,
    uom: 'pcs',
    unitPrice: '999.00',
    lineTotal: '9990.00',
    reservedQty: 0,
    procuredQty: 4,
    shippedQty: 4,
    deliveredQty: 2,
    openQty: 6,
    backOrderQty: 0,
    ...overrides,
  };
}

function workspace(overrides: Record<string, unknown> = {}) {
  return {
    order: {
      id: 'order-1',
      orderNo: 'SO-1',
      status: 'in_progress',
      companyId: 'company-1',
      customerCompanyName: 'Synthetic customer',
      origin: 'direct',
      sourceReference: 'PO-77',
      promisedDate: '2000-01-01',
      agreedShipDate: null,
      createdAt: '2026-01-01T00:00:00.000Z',
      nextAction: 'Book the carrier',
      totalAmount: '9990.00',
      ...overrides,
    },
    lines: [line()],
    linkedShipments: [
      { id: 'shipment-1', shipmentNo: 'SH-1', status: 'in_transit', etaDate: '2026-12-01', trackingRef: 'TRK' },
    ],
    timeline: [{ at: '2026-02-01T00:00:00.000Z', label: 'Created', actor: 'x' }],
  };
}

function build(options: {
  order?: ReturnType<typeof workspace>;
  shipmentError?: Error;
  purchaseOrders?: unknown[];
  tasks?: unknown[];
} = {}) {
  const logistics = {
    getShipmentWorkspace: options.shipmentError
      ? jest.fn().mockRejectedValue(options.shipmentError)
      : jest.fn().mockResolvedValue({
          shipment: {
            id: 'shipment-1',
            shipmentNo: 'SH-1',
            status: 'in_transit',
            direction: 'outgoing',
            mode: 'sea',
            carrierName: 'Synthetic carrier',
            trackingRef: 'TRK',
            fromLocation: 'Port A',
            toLocation: 'Port B',
            customsState: 'pending',
            etaDate: '2026-12-01',
            nextAction: 'Clear customs',
          },
          milestones: [
            { code: 'a', label: 'Left', at: '2026-03-01', status: 'done' },
            { code: 'b', label: 'At sea', at: '2026-03-02', status: 'current' },
          ],
        }),
  };
  const procurement = {
    listPurchaseOrders: jest.fn().mockResolvedValue(
      options.purchaseOrders ?? [
        { id: 'po-1', poNo: 'PO-1', status: 'sent', linkedOrderNo: 'SO-1', etaDate: '2026-11-01', expectedShipDate: null, supplierConfirmedAt: null, supplierException: null, supplierCompanyName: 'Hidden supplier', totalAmount: '500.00' },
        { id: 'po-2', poNo: 'PO-2', status: 'received', linkedOrderNo: 'SO-1', etaDate: '', expectedShipDate: null, supplierConfirmedAt: null, supplierException: null, supplierCompanyName: 'Hidden supplier', totalAmount: '500.00' },
        { id: 'po-3', poNo: 'PO-3', status: 'sent', linkedOrderNo: 'SO-11', etaDate: '', expectedShipDate: null, supplierConfirmedAt: null, supplierException: null, supplierCompanyName: 'Other', totalAmount: '1.00' },
      ],
    ),
  };
  const prisma = {
    connectionEnabled: true,
    salesOrder: { findFirst: jest.fn().mockResolvedValue({ updatedAt: new Date('2026-04-01T00:00:00.000Z') }) },
    logShipment: { findMany: jest.fn().mockResolvedValue([{ id: 'shipment-1', updatedAt: new Date('2026-05-01T00:00:00.000Z') }]) },
    procPurchaseOrder: { findMany: jest.fn().mockResolvedValue([{ updatedAt: new Date('2026-06-01T00:00:00.000Z') }]) },
    task: {
      findMany: jest.fn().mockResolvedValue(
        options.tasks ?? [
          { id: 'task-1', title: 'Chase payment', status: 'waiting', dueDate: null, waitingPartyType: 'customer', waitingPartyName: 'Synthetic customer', waitingReason: 'Awaiting prepayment' },
        ],
      ),
    },
  };
  const service = new SalesOrderStatusService(
    { getSalesOrderWorkspace: jest.fn().mockResolvedValue(options.order ?? workspace()) } as never,
    logistics as never,
    procurement as never,
    prisma as never,
    { getTenantId: () => 'tenant-1' } as never,
  );
  return { service, logistics, procurement, prisma };
}

describe('SalesOrderStatusService', () => {
  it('answers stage, shipped, place, waiting, next and freshness from one call', async () => {
    const { service } = build();
    const status = await service.getStatus('order-1', actor());

    expect(status.stage).toEqual({ status: 'in_progress', group: 'in_work', isLive: true });
    expect(status.order.customerReference).toBe('PO-77');
    expect(status.shipped).toMatchObject({ summary: 'partial', orderedQty: 10, shippedQty: 4, deliveredQty: 2, openQty: 6 });
    expect(status.location.shipments[0]).toMatchObject({
      fromLocation: 'Port A', toLocation: 'Port B', customsState: 'pending',
      currentMilestone: { code: 'b', label: 'At sea', at: '2026-03-02' },
      updatedAt: '2026-05-01T00:00:00.000Z', detailAvailable: true,
    });
    expect(status.waitingFor.items.map((item) => item.kind)).toEqual(['purchase_order', 'shipment', 'task']);
    expect(status.next).toMatchObject({ action: 'Book the carrier', promisedDateOverdue: true });
    expect(status.freshness.orderUpdatedAt).toBe('2026-04-01T00:00:00.000Z');
    expect(status.freshness.dataUpdatedAt).toBe('2026-06-01T00:00:00.000Z');
    expect(Date.parse(status.freshness.generatedAt)).not.toBeNaN();
  });

  it('counts only purchase orders of exactly this order, and only unfinished ones', async () => {
    const { service } = build();
    const status = await service.getStatus('order-1', actor());
    const purchaseOrders = status.waitingFor.items.filter((item) => item.kind === 'purchase_order');
    expect(purchaseOrders.map((item) => 'poNo' in item && item.poNo)).toEqual(['PO-1']);
  });

  it('carries no prices and hides the supplier without the supplier permission', async () => {
    const { service } = build();
    const text = JSON.stringify(await service.getStatus('order-1', actor()));
    expect(text).not.toContain('999.00');
    expect(text).not.toContain('9990.00');
    expect(text).not.toContain('500.00');
    expect(text).not.toContain('Hidden supplier');

    const withTerms = await service.getStatus('order-1', actor([...ALL_READS, 'pricing.supplier_terms.read']));
    expect(JSON.stringify(withTerms)).toContain('Hidden supplier');
  });

  it('hides who a task waits for unless it is a customer or internal', async () => {
    const task = (waitingPartyType: string | null) => ({
      id: 't', title: 'Chase Hidden supplier', status: 'waiting', dueDate: null,
      waitingPartyType, waitingPartyName: 'Hidden supplier', waitingReason: 'Hidden supplier is late',
    });
    for (const type of ['supplier', 'other', null]) {
      const { service } = build({ tasks: [task(type)] });
      const status = await service.getStatus('order-1', actor());
      expect(JSON.stringify(status)).not.toContain('Hidden supplier');
      expect(status.waitingFor.items.find((item) => item.kind === 'task')).toMatchObject({
        title: null, waitingPartyName: null, waitingReason: null, waitingPartyType: type,
      });
    }
    const { service } = build({ tasks: [task('customer')] });
    expect(JSON.stringify(await service.getStatus('order-1', actor()))).toContain('Hidden supplier');
  });

  it('hides the origin of anything that is not an outbound shipment', async () => {
    const { service, logistics } = build();
    expect((await service.getStatus('order-1', actor())).location.shipments[0]?.fromLocation).toBe('Port A');
    const workspace = await logistics.getShipmentWorkspace('shipment-1', actor());
    for (const direction of ['incoming', 'legacy']) {
      logistics.getShipmentWorkspace.mockResolvedValue({ ...workspace, shipment: { ...workspace.shipment, direction } });
      expect((await service.getStatus('order-1', actor())).location.shipments[0]?.fromLocation).toBeNull();
    }
  });

  it('refuses an order of another company exactly like a missing order', async () => {
    const { service } = build();
    await expect(service.getStatus('order-1', actor(), 'company-2')).rejects.toThrow(NotFoundException);
    await expect(service.getStatus('order-1', actor(), 'company-1')).resolves.toBeTruthy();
  });

  it('says a section is unavailable instead of showing it empty, and asserts nothing about sources', async () => {
    const { service, logistics, procurement } = build();
    const status = await service.getStatus('order-1', actor(['sales_order.read']));
    expect(status.location).toEqual({ available: false, shipments: [] });
    expect(status.waitingFor).toEqual({ available: false, items: [] });
    expect(logistics.getShipmentWorkspace).not.toHaveBeenCalled();
    expect(procurement.listPurchaseOrders).not.toHaveBeenCalled();
  });

  it('names open quantity with nothing behind it only when both sources were read', async () => {
    const order = workspace();
    order.linkedShipments = [];
    const { service } = build({ order, purchaseOrders: [], tasks: [] });
    const status = await service.getStatus('order-1', actor());
    expect(status.waitingFor.items).toEqual([{ kind: 'no_open_source', openQty: 6 }]);
  });

  it('does not call history or a finished order live', async () => {
    const history = build({ order: workspace({ origin: 'external_history', status: 'in_progress' }) });
    expect((await history.service.getStatus('order-1', actor())).stage.isLive).toBe(false);
    const closed = build({ order: workspace({ status: 'closed' }) });
    const status = await closed.service.getStatus('order-1', actor());
    expect(status.stage).toMatchObject({ group: 'closed', isLive: false });
    expect(status.next.promisedDateOverdue).toBe(false);
  });

  it('keeps a shipment the order names but that cannot be read, and marks it', async () => {
    const { service } = build({ shipmentError: new NotFoundException('gone') });
    const status = await service.getStatus('order-1', actor());
    expect(status.location.shipments[0]).toMatchObject({ shipmentNo: 'SH-1', detailAvailable: false, fromLocation: null });
  });

  it('lets a real failure surface instead of answering with less', async () => {
    const { service } = build({ shipmentError: new Error('database down') });
    await expect(service.getStatus('order-1', actor())).rejects.toThrow('database down');
  });
});

describe('SalesOrderStatusService task visibility (#41)', () => {
  it('reads only the tasks a reader without tasks.oversee is assignee, creator or executor of', async () => {
    const { service, prisma } = build();
    await service.getStatus('order-1', actor());

    const [args] = prisma.task.findMany.mock.calls[0] as [{ where: Record<string, unknown> }];
    expect(args.where).toMatchObject({
      tenantId: 'tenant-1',
      OR: [{ assigneeId: 'agent' }, { creatorId: 'agent' }, { executorId: 'agent' }],
    });
  });

  it('keeps every active task of the order for an overseer', async () => {
    const { service, prisma } = build();
    await service.getStatus('order-1', actor([...ALL_READS, 'tasks.oversee']));

    const [args] = prisma.task.findMany.mock.calls[0] as [{ where: Record<string, unknown> }];
    expect(args.where).not.toHaveProperty('OR');
    expect(args.where).toMatchObject({ tenantId: 'tenant-1' });
  });
});
