import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { LogisticsService } from './logistics.service';

describe('legacy shipment movement ordering', () => {
  const actor = { id: 'actor', login: 'actor', displayName: 'Actor' } as AuthUser;
  function fixture(mode: 'dispatch' | 'receipt' | 'delivery' = 'delivery') {
    const dispatchedQty = mode === 'dispatch' ? 0 : 5;
    const receivedQty = mode === 'delivery' ? 5 : 0;
    const cached = {
      shipment: { id: 'shipment', shipmentNo: 'SHP-1', status: mode === 'delivery' ? 'received' : mode === 'dispatch' ? 'planned' : 'in_transit' },
      linkedSalesOrder: mode === 'delivery' ? { id: 'order' } : null,
      linkedPurchaseOrder: null,
      receipts: [], timeline: [],
      summary: { dispatchedQty, receivedQty, deliveredQty: 0, inTransitQty: dispatchedQty - receivedQty },
      loads: [{ id: 'load', loadRef: 'LOAD-1', productId: 'product', productName: 'Product',
        linkedSalesOrderLineId: 'line', linkedPurchaseOrderLineId: 'po-line', uom: 'pcs',
        quantity: 5, dispatchedQty, receivedQty, deliveredQty: 0,
        availableToDispatch: 5 - dispatchedQty, availableToReceive: dispatchedQty - receivedQty,
        availableToDeliver: receivedQty }],
    };
    const inventory = jest.fn().mockResolvedValue(undefined);
    const orderWrite = jest.fn().mockResolvedValue(undefined);
    const persist = jest.fn().mockResolvedValue(1);
    const audit = jest.fn().mockResolvedValue(undefined);
    const sync = jest.fn();
    const service = Object.assign(Object.create(LogisticsService.prototype), {
      getShipmentRecord: jest.fn().mockResolvedValue(cached),
      legacyShipmentMutationQueues: new Map(),
      prismaService: { connectionEnabled: false },
      tenantContext: { getTenantId: () => 'tenant' },
      persistShipment: persist,
      inventoryService: { createShipmentMovement: inventory },
      salesOrdersService: { registerShipmentDelivery: orderWrite,
        getSalesOrderWorkspace: jest.fn().mockResolvedValue({ order: { origin: 'direct', status: 'confirmed' } }) },
      auditService: { recordEvent: audit },
      workspaceBuilder: {
        hydrateShipmentWorkspace: (value: unknown) => value,
        buildCompletionSummary: () => 'Updated delivery',
        buildShipmentLink: (value: typeof cached) => ({ id: value.shipment.id, status: value.shipment.status }),
        syncLinkedWorkspaces: sync,
      },
    }) as LogisticsService;
    return { cached, service, inventory, orderWrite, persist, audit, sync };
  }

  it.each([new ConflictException('Sales order changed'), new Error('Database unavailable')])(
    'rejects without shipment persistence or published quantities after inventory: %s', async failure => {
      const f = fixture(); const before = structuredClone(f.cached);
      f.orderWrite.mockRejectedValueOnce(failure);
      await expect(f.service.registerDelivery('shipment', { loadId: 'load', quantity: 2, location: 'Customer' }, actor))
        .rejects.toBe(failure);
      expect(f.cached).toEqual(before);
      expect(f.inventory).toHaveBeenCalledTimes(1);
      expect(f.persist).not.toHaveBeenCalled();
      expect(f.sync).not.toHaveBeenCalled();
      expect(f.audit).not.toHaveBeenCalled();
    },
  );

  it('keeps delivery unpublished while the order write is pending, then publishes success once', async () => {
    const f = fixture(); const before = structuredClone(f.cached);
    let finish!: () => void; let entered!: () => void;
    const started = new Promise<void>(resolve => { entered = resolve; });
    f.orderWrite.mockImplementationOnce(() => { entered(); return new Promise<void>(resolve => { finish = resolve; }); });
    const result = f.service.registerDelivery('shipment', { loadId: 'load', quantity: 2, location: 'Customer' }, actor);
    await started;
    expect(f.cached).toEqual(before);
    expect(f.inventory).toHaveBeenCalledTimes(1);
    expect(f.persist).not.toHaveBeenCalled();
    finish();
    const workspace = await result;
    expect(workspace.summary.deliveredQty).toBe(2);
    expect(f.cached.loads[0].deliveredQty).toBe(2);
    expect(f.inventory).toHaveBeenCalledTimes(1);
    expect(f.persist).toHaveBeenCalledTimes(1);
    expect(f.audit).toHaveBeenCalledTimes(1);
  });

  it('preserves inventory-first ordering: inventory failure cannot update the sales order', async () => {
    const f = fixture(); const before = structuredClone(f.cached);
    const failure = new Error('Inventory write unavailable');
    f.inventory.mockRejectedValueOnce(failure);
    await expect(f.service.registerDelivery('shipment', { loadId: 'load', quantity: 2, location: 'Customer' }, actor))
      .rejects.toBe(failure);
    expect(f.orderWrite).not.toHaveBeenCalled();
    expect(f.persist).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
    expect(f.cached).toEqual(before);
  });

  it.each(['dispatch', 'receipt'] as const)('keeps the %s cache unchanged when inventory rejects it', async (mode) => {
    const f = fixture(mode);
    const before = structuredClone(f.cached);
    const cancelled = new ConflictException('Source purchase order is cancelled');
    const command = mode === 'dispatch' ? 'registerDispatch' : 'registerReceipt';
    f.inventory.mockRejectedValueOnce(cancelled);

    await expect(f.service[command]('shipment', { loadId: 'load', quantity: 2, location: 'Warehouse' }, actor))
      .rejects.toBe(cancelled);
    expect(f.cached).toEqual(before);
    expect(f.persist).not.toHaveBeenCalled();
    expect(f.sync).not.toHaveBeenCalled();
    expect(f.audit).not.toHaveBeenCalled();
  });

  it('keeps concurrent legacy dispatch within quantity after a workspace read refreshes the loads', async () => {
    const f = fixture('dispatch');
    let started!: () => void;
    let finish!: () => void;
    const entered = new Promise<void>((resolve) => { started = resolve; });
    f.inventory.mockImplementationOnce(() => {
      started();
      return new Promise<void>((resolve) => { finish = resolve; });
    });
    const request = { loadId: 'load', quantity: 3, location: 'Supplier' };
    const first = f.service.registerDispatch('shipment', request, actor);
    await entered;
    // Workspace hydration can replace the cached load object during the ledger wait.
    f.cached.loads = f.cached.loads.map((load) => ({ ...load }));
    const second = f.service.registerDispatch('shipment', request, actor);
    const secondResult = expect(second).rejects.toThrow('Dispatch quantity exceeds remaining quantity');
    finish();

    await expect(first).resolves.toMatchObject({ summary: { dispatchedQty: 3 } });
    await secondResult;
    expect(f.cached.loads[0]?.dispatchedQty).toBe(3);
    expect(f.inventory).toHaveBeenCalledTimes(1);
    expect(f.persist).toHaveBeenCalledTimes(1);
  });
});
