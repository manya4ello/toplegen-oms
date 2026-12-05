import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { ProcurementController } from '../procurement/procurement.controller';
import { InventoryController } from './inventory.controller';

describe('inventory controller permission boundary', () => {
  it('validates product UUID and clamps warehouse lookup pagination', () => {
    const options = { productOptions: jest.fn(), allocationOptions: jest.fn() };
    const controller = new InventoryController({} as never, {} as never, options as never);
    controller.productOptions('999', '-1');
    expect(options.productOptions).toHaveBeenCalledWith(200, 0);
    expect(() => controller.allocationOptions('foreign-or-invalid')).toThrow('Product is required');
    expect(options.allocationOptions).not.toHaveBeenCalled();
    controller.allocationOptions('11111111-1111-4111-8111-111111111111', '999', '2');
    expect(options.allocationOptions).toHaveBeenCalledWith('11111111-1111-4111-8111-111111111111', 200, 2);
  });
  it.each([
    ['createManualMovement', ['inventory.read', 'inventory.write']],
    ['allocateInventory', ['inventory.read', 'inventory.write']],
    ['disposeQuarantine', ['inventory.read', 'inventory.write', 'inventory.dispose_quarantine']],
    ['productOptions', ['inventory.read', 'inventory.write']],
    ['allocationOptions', ['inventory.read', 'inventory.write']],
  ] as const)('requires a warehouse write for %s', (method, expected) => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        InventoryController.prototype[method],
      ),
    ).toEqual(expected);
  });

  it.each([
    'listMovements',
    'getInventoryWorkspace',
    'getMovementWorkspace',
  ] as const)('keeps %s on the read boundary', (method) => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        InventoryController.prototype[method],
      ),
    ).toEqual(['inventory.read']);
  });

  it('does not leave a stock write reachable through a shipment permission', () => {
    // The allocation route used to ask for shipment.write, which stands in for
    // a warehouse write only while the two role sets happen to coincide.
    for (const method of ['createManualMovement', 'allocateInventory'] as const) {
      const required = Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        InventoryController.prototype[method],
      ) as string[];
      expect(required).not.toContain('shipment.write');
    }
  });

  it('asks for the same write where an Excel receipt applies stock', () => {
    // The import route writes inventory movements too; it is the same door.
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ProcurementController.prototype.confirmPurchaseOrderReceiptImport,
      ),
    ).toEqual([
      'purchase_order.read',
      'purchase_order.write',
      'inventory.read',
      'inventory.write',
    ]);
  });

  it('leaves previewing a receipt file on the read boundary', () => {
    // Staging a workbook moves no stock, so it stays where it was.
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ProcurementController.prototype.previewPurchaseOrderReceiptImport,
      ),
    ).not.toContain('inventory.write');
  });
});

describe('FEAT-041 who may see which customer received a unit', () => {
  const workspace = {
    movement: { id: 'mv-1', serialNumber: 'SER-1', batchNumber: null },
    linkedSalesOrder: { id: 'so-1', orderNo: 'SO-2026-0007', status: 'confirmed' },
    linkedShipment: { id: 'sh-1', shipmentNo: 'SHP-1', status: 'delivered' },
    linkedPurchaseOrder: { id: 'po-1', poNo: 'PO-1', status: 'closed' },
  };

  function controllerFor(permissions: string[]) {
    const controller = new InventoryController(
      { getMovementWorkspace: () => Promise.resolve(workspace) } as never,
      {} as never,
      {} as never,
    );
    return {
      controller,
      actor: { id: 'u-1', login: 'u', displayName: 'U', roles: [], permissions } as never,
    };
  }

  it('withholds the customer order from someone who may not open one', async () => {
    // The accountant and the technologist hold inventory.read and no right to
    // sales orders. Searching a serial would otherwise tell them which customer
    // received that exact unit.
    const { controller, actor } = controllerFor(['inventory.read']);

    const result = await controller.getMovementWorkspace('mv-1', actor);

    expect(result.linkedSalesOrder).toBeNull();
  });

  it('shows it to someone entitled to customer orders', async () => {
    const { controller, actor } = controllerFor([
      'inventory.read',
      'sales_order.read',
    ]);

    const result = await controller.getMovementWorkspace('mv-1', actor);

    expect(result.linkedSalesOrder).toMatchObject({ orderNo: 'SO-2026-0007' });
  });

  it('leaves the shipment and purchase-order links alone', async () => {
    // A logistician has shipment.read and no sales_order.read; taking their
    // shipment link away would remove part of their job to close somebody
    // else's hole.
    const { controller, actor } = controllerFor(['inventory.read', 'shipment.read']);

    const result = await controller.getMovementWorkspace('mv-1', actor);

    expect(result.linkedShipment).toMatchObject({ shipmentNo: 'SHP-1' });
    expect(result.linkedPurchaseOrder).toMatchObject({ poNo: 'PO-1' });
    expect(result.linkedSalesOrder).toBeNull();
  });

  it('still returns the movement itself, identity and all', async () => {
    // Withholding the counterparty must not blind the warehouse to its own
    // stock: the serial is why the register is searchable at all.
    const { controller, actor } = controllerFor(['inventory.read']);

    const result = await controller.getMovementWorkspace('mv-1', actor);

    expect(result.movement).toMatchObject({ serialNumber: 'SER-1' });
  });
});
