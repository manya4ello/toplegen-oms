import { REQUIRED_PERMISSIONS_KEY } from '../auth/permissions.decorator';
import { ProcurementController } from './procurement.controller';
import type { AuthUser } from '../auth/auth.types';
import type { PurchaseOrderWorkspace } from './procurement.types';

describe('U8 native PO workspace HTTP response projection', () => {
  it('sorts and paginates visible PO costs without exposing restricted cost ranking', async () => {
    const cached = [{ id: 'po-first', totalAmount: '25' }, { id: 'po-second', totalAmount: '10' }];
    const original = JSON.stringify(cached);
    const procurement = { listPurchaseOrders: jest.fn().mockResolvedValue(cached) };
    const controller = new ProcurementController(procurement as never, undefined as never, undefined as never,
      undefined as never, undefined as never, undefined as never, undefined as never, undefined as never);
    const reader = { id: 'unit-reader', tenantId: 'unit-tenant', login: 'unit-reader', displayName: 'Unit reader',
      roles: [], permissions: ['purchase_order.read'] } as AuthUser;
    for (const field of ['amount', 'totalAmount']) {
      for (const direction of ['asc', 'desc']) {
        for (const actor of [reader, { ...reader, permissions: ['purchase_order.read', 'pricing.supplier_terms.read'] } as AuthUser, undefined]) {
          const page = await controller.listPurchaseOrders(undefined, `${field}:${direction}`, '2', '0', actor);
          expect(page.items.map(item => item.id)).toEqual(['po-first', 'po-second']);
          expect(page.items.map(item => item.totalAmount)).toEqual([null, null]);
          const second = await controller.listPurchaseOrders(undefined, `${field}:${direction}`, '1', '1', actor);
          expect(second).toMatchObject({ total: 2, limit: 1, offset: 1 });
          expect(second.items.map(item => item.id)).toEqual(['po-second']);
        }
        for (const permissions of [['purchase_order.read', 'pricing.cost.read'], ['*']]) {
          const actor = { ...reader, permissions } as AuthUser;
          const page = await controller.listPurchaseOrders(undefined, `${field}:${direction}`, '2', '0', actor);
          expect(page.items.map(item => item.id)).toEqual(direction === 'asc' ? ['po-second', 'po-first'] : ['po-first', 'po-second']);
          expect(page.items.map(item => item.totalAmount)).toEqual(direction === 'asc' ? ['10', '25'] : ['25', '10']);
        }
      }
    }
    expect(JSON.stringify(cached)).toBe(original);
  });
  const cases = ['sourced', 'external_document', 'external_history'].flatMap(origin =>
    ['neither', 'cost', 'terms', 'both', 'wildcard', 'missing'].map(access => ({ origin, access })));
  it.each(cases)('$origin / $access preserves independent rights and the native record', async ({ origin, access }) => {
    const cost = ['cost', 'both', 'wildcard'].includes(access);
    const terms = ['terms', 'both', 'wildcard'].includes(access);
    const actor = access === 'missing' ? undefined : {
      id: 'unit-reader', tenantId: 'unit-tenant', login: 'unit-reader', displayName: 'Unit reader', roles: [],
      permissions: access === 'wildcard' ? ['*'] : [
        'purchase_order.read', ...(cost ? ['pricing.cost.read'] : []), ...(terms ? ['pricing.supplier_terms.read'] : []),
      ],
    } as AuthUser;
    // Deliberate unit DTO fixture, not native import or authentication evidence.
    const raw = {
      purchaseOrder: { id: 'unit-po', origin, paymentTerms: 'PRIVATE-TERMS', incoterm: 'PRIVATE-INCOTERM',
        totalAmount: 'PRIVATE-COST', currencyCode: 'PRIVATE-CURRENCY', supplierCompanyId: 'visible-supplier',
        externalSource: { reference: 'visible-source', issuedAt: null, snapshot: {
          input: { paymentTerms: 'PRIVATE-TERMS', incoterm: 'PRIVATE-INCOTERM', declaredTotal: 'PRIVATE-COST',
            currencyCode: 'PRIVATE-CURRENCY', lines: [{ unitPrice: 'PRIVATE-COST', quantity: '2' }],
            assertions: { opaque: 'OPAQUE-COMMERCIAL' } },
        } } },
      lines: [{ id: 'visible-line', quantity: 2, unitCost: 'PRIVATE-COST', lineTotal: 'PRIVATE-COST',
        nativeHistory: { input: { paymentTerms: 'PRIVATE-TERMS', incoterm: 'PRIVATE-INCOTERM', unitPrice: 'PRIVATE-COST' } } }],
      payableIntent: { id: 'visible-payable', amount: 'PRIVATE-COST', currencyCode: 'PRIVATE-CURRENCY' },
      sourceOffers: [{ id: 'visible-offer', paymentTerms: 'PRIVATE-TERMS', lines: [{ unitCost: 'PRIVATE-COST' }] }],
    } as unknown as PurchaseOrderWorkspace;
    const original = JSON.stringify(raw);
    const commitment = { getWorkspace: jest.fn().mockResolvedValue(raw) };
    const mixed = { purchaseOrders: [raw.purchaseOrder], unsourcedDemand: [{ totalAmount: 'UNRELATED-SALES' }],
      supplierInquiries: [], offersAwaitingSelection: [] };
    const procurement = { getProcurementWorkspace: jest.fn().mockResolvedValue(mixed),
      listPurchaseOrders: jest.fn().mockResolvedValue(mixed.purchaseOrders) };
    const controller = new ProcurementController(procurement as never, undefined as never, undefined as never,
      undefined as never, commitment as never, undefined as never, undefined as never, undefined as never);
    const view = await controller.getPurchaseOrderWorkspace('unit-po', actor as AuthUser);
    expect(commitment.getWorkspace).toHaveBeenCalledWith('unit-po', actor);
    const response = JSON.stringify(view);
    for (const marker of ['PRIVATE-COST', 'PRIVATE-CURRENCY']) expect(response.includes(marker)).toBe(cost);
    for (const marker of ['PRIVATE-TERMS', 'PRIVATE-INCOTERM']) expect(response.includes(marker)).toBe(terms);
    expect(response.includes('OPAQUE-COMMERCIAL')).toBe(cost && terms);
    expect(view.purchaseOrder.supplierCompanyId).toBe('visible-supplier');
    expect(view.lines[0].quantity).toBe(2);
    expect(view.purchaseOrder.paymentTerms).toBe(terms ? 'PRIVATE-TERMS' : null);
    expect(view.lines[0].unitCost).toBe(cost ? 'PRIVATE-COST' : null);
    expect(JSON.stringify(raw)).toBe(original);
    expect(JSON.stringify(await commitment.getWorkspace())).toBe(original);
    const overview = await controller.getProcurementWorkspace(undefined, actor);
    const page = await controller.listPurchaseOrders(undefined, undefined, '1', '0', actor);
    expect(page).toMatchObject({ total: 1, limit: 1, offset: 0 });
    for (const items of [overview.purchaseOrders, page.items]) {
      expect(items).toHaveLength(1); expect(items[0].id).toBe('unit-po');
      const json = JSON.stringify(items[0]);
      expect(json.includes('PRIVATE-TERMS')).toBe(terms);
      expect(json.includes('PRIVATE-INCOTERM')).toBe(terms);
      expect(json.includes('PRIVATE-COST')).toBe(cost);
      expect(json.includes('PRIVATE-CURRENCY')).toBe(cost);
      expect(json.includes('OPAQUE-COMMERCIAL')).toBe(cost && terms);
    }
    expect(overview.unsourcedDemand).toBe(mixed.unsourcedDemand);
    expect(JSON.stringify(raw)).toBe(original);
    const full = { ...actor, permissions: ['*'] } as AuthUser;
    expect((await controller.getProcurementWorkspace(undefined, full)).purchaseOrders).toEqual(mixed.purchaseOrders);
    expect((await controller.listPurchaseOrders(undefined, undefined, '1', '0', full)).items).toEqual(mixed.purchaseOrders);
    if (access === 'wildcard' || access === 'both') expect(view).toEqual(raw);
  });
});

describe('purchase-order commitment controller boundary', () => {
  it('requires purchase-order write permission for explicit catalog mapping', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, ProcurementController.prototype.mapExternalPurchaseOrderLine)).toEqual(['purchase_order.write']);
  });
  it('allows receipt history only with order and inventory visibility', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, ProcurementController.prototype.getPurchaseOrderReceiptImports)).toEqual(['purchase_order.read', 'inventory.read']);
  });

  it('requires order and stock mutation permissions for whole receipt reversal', () => {
    expect(Reflect.getMetadata(REQUIRED_PERMISSIONS_KEY, ProcurementController.prototype.reversePurchaseOrderReceiptImport)).toEqual(['purchase_order.read', 'purchase_order.write', 'inventory.read', 'inventory.write']);
  });
  it.each([
    ['convertDemandAwardsToPurchaseOrders', ['purchase_order.write', 'tasks.write']],
    ['sendPurchaseOrder', ['purchase_order.write', 'tasks.write']],
    ['amendPurchaseOrder', ['purchase_order.write', 'tasks.write']],
    ['confirmPurchaseOrder', ['purchase_order.write', 'tasks.write']],
    ['recordPurchaseOrderException', ['purchase_order.write', 'tasks.write']],
    ['cancelPurchaseOrder', ['purchase_order.write', 'tasks.write']],
  ] as const)('protects %s with purchase execution and controlled-work permissions', (method, expected) => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ProcurementController.prototype[method],
      ),
    ).toEqual(expected);
  });

  it('keeps the evidence workspace on the read-only permission boundary', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ProcurementController.prototype.getPurchaseOrderWorkspace,
      ),
    ).toEqual(['purchase_order.read']);
  });

  it('lets a receipt file be staged on PO mutation and warehouse visibility', () => {
    // Previewing parses a workbook and moves no stock.
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ProcurementController.prototype.previewPurchaseOrderReceiptImport,
      ),
    ).toEqual([
      'purchase_order.read',
      'purchase_order.write',
      'inventory.read',
    ]);
  });

  it('demands a warehouse write before a receipt is applied', () => {
    // Confirming writes inventory movements, which used to be reachable with
    // nothing more than the right to look at stock (BUG-211).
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

  it('protects sales-order demand sourcing with cross-module read and procurement write permissions', () => {
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ProcurementController.prototype.getEligibleDemandSuppliers,
      ),
    ).toEqual([
      'sales_order.read',
      'companies.read',
      'products.read',
      'purchase_order.read',
    ]);
    expect(
      Reflect.getMetadata(
        REQUIRED_PERMISSIONS_KEY,
        ProcurementController.prototype.createDemandSourcingInquiries,
      ),
    ).toEqual([
      'sales_order.read',
      'companies.read',
      'products.read',
      'purchase_order.read',
      'purchase_order.write',
    ]);
  });
});
