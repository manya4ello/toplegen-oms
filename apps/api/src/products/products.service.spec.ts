import { ProductsService } from './products.service';
import { DEFAULT_PRODUCTS } from './products.seed';
import { BadRequestException, NotFoundException } from '@nestjs/common';

const TENANT_ID = 'tenant-selected';

const ACTOR = {
  id: 'actor-1', tenantId: TENANT_ID, login: 'admin', displayName: 'Admin',
  roles: ['system_admin'], permissions: ['products.write'],
};

describe('product create input and publication', () => {
  it('accepts the reported short payload without optional metadata', async () => {
    const { service, prisma, audit } = createHarness();
    const workspace = await service.createProduct({
      code: ' test-short ', name: ' Test short ', uom: ' PCS ', isActive: true,
    } as never, ACTOR);
    expect(workspace.product).toMatchObject({
      internalCode: 'TEST-SHORT', defaultName: 'Test short', baseUom: 'pcs',
      brand: '', manufacturer: '', category: '', description: '', isActive: true,
    });
    expect(prisma.catalogProduct.upsert).toHaveBeenCalledTimes(1);
    expect(audit.recordEvent).toHaveBeenCalledTimes(1);
  });

  it('accepts a minimal canonical payload with nullable metadata', async () => {
    const { service } = createHarness();
    const workspace = await service.createProduct({
      defaultName: ' Canonical ', baseUom: ' PCS ', isActive: false,
      brand: null, manufacturer: null, category: null, description: null,
    } as never, ACTOR);
    expect(workspace.product).toMatchObject({
      internalCode: '', defaultName: 'Canonical', baseUom: 'pcs', isActive: false,
      brand: '', manufacturer: '', category: '', description: '',
      manufacturerPartNumber: null, tracksSerial: false, tracksBatch: false,
    });
  });

  it.each([null, [], 'text', 17, {},
    { defaultName: 'Name', baseUom: 'pcs', isActive: 'true' },
    { defaultName: 'Name', baseUom: 'pcs', isActive: true, brand: 12 },
    { defaultName: 'Name', name: 'Other', baseUom: 'pcs', isActive: true },
  ])('rejects invalid input before persistence, cache or audit: %j', async (input) => {
    const { service, prisma, audit } = createHarness();
    const publish = jest.spyOn(service, 'publishCreatedProduct');
    await expect(service.createProduct(input as never, ACTOR)).rejects.toBeInstanceOf(BadRequestException);
    expect(prisma.catalogProduct.upsert).not.toHaveBeenCalled();
    expect(publish).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('does not publish or audit a rejected database save', async () => {
    const { service, prisma, audit } = createHarness();
    prisma.catalogProduct.upsert.mockRejectedValue(new Error('save failed'));
    const publish = jest.spyOn(service, 'publishCreatedProduct');
    await expect(service.createProduct(productInput(), ACTOR)).rejects.toThrow('save failed');
    expect(publish).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it('publishes only after the database save resolves', async () => {
    const { service, prisma, audit } = createHarness();
    let resolveSave!: (value: object) => void;
    prisma.catalogProduct.upsert.mockImplementation(() => new Promise((resolve) => { resolveSave = resolve; }));
    const pending = service.createProduct(productInput(), ACTOR);
    expect(audit.recordEvent).not.toHaveBeenCalled();
    resolveSave({});
    await pending;
    expect(audit.recordEvent).toHaveBeenCalledTimes(1);
  });

  it('normalizes transaction creates without publishing before caller commit', async () => {
    const { service, audit } = createHarness();
    const client = { catalogProduct: { upsert: jest.fn().mockResolvedValue({}) } };
    const workspace = await service.createProductInTransaction({
      code: ' tx ', name: 'Transaction', uom: 'PCS', isActive: true,
    } as never, client as never);
    expect(workspace.product).toMatchObject({ internalCode: 'TX', baseUom: 'pcs' });
    expect(client.catalogProduct.upsert).toHaveBeenCalledTimes(1);
    expect(audit.recordEvent).not.toHaveBeenCalled();
    await expect(service.createProductInTransaction(null as never, client as never)).rejects.toBeInstanceOf(BadRequestException);
    expect(client.catalogProduct.upsert).toHaveBeenCalledTimes(1);
  });

  it('publishes an already audited committed product without writing another audit', async () => {
    const { service, audit } = createHarness();
    service.publishCommittedProduct();
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });
});

function databaseProduct(id: string, name: string) {
  return {
    id,
    internalCode: id,
    defaultName: name,
    manufacturerPartNumber: null,
    brandName: '',
    manufacturerName: '',
    categoryName: '',
    baseUomCode: 'pcs',
    lifecycleStatus: 'active',
    completenessScore: 100,
    costPrice: null,
    costCurrencyCode: null,
    msrpPrice: null,
    msrpCurrencyCode: null,
    isActive: true,
    identifiers: [],
    supplierLinks: [],
    description: null,
    packagingJson: [],
    availabilityJson: { onHand: 0, reserved: 0, available: 0 },
    procurementContextJson: {
      activeRfqs: 0,
      openPurchaseOrders: 0,
      pendingSupplierOffers: 0,
    },
  };
}

function createHarness() {
  const prisma = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn().mockResolvedValue(true),
    catalogProduct: {
      count: jest.fn().mockResolvedValue(0),
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({}),
      deleteMany: jest.fn(),
    },
    crmCompany: {
      findFirst: jest.fn().mockResolvedValue(null),
    },
    catalogSupplierProductLink: {
      deleteMany: jest.fn().mockResolvedValue({ count: 0 }),
      createMany: jest.fn().mockResolvedValue({ count: 0 }),
    },
  };
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const tenantContext = { getTenantId: jest.fn().mockReturnValue(TENANT_ID) };
  const service = new ProductsService(
    prisma as never,
    audit as never,
    tenantContext as never,
  );
  return { service, prisma, audit, tenantContext };
}

function productInput() {
  return {
    internalCode: 'OWN-001',
    defaultName: 'Owned product',
    description: '',
    brand: 'Own Brand',
    manufacturer: 'Own Maker',
    category: 'Tools',
    baseUom: 'pcs',
    isActive: true,
  };
}

describe('product partial update and publication', () => {
  function patchHarness() {
    const { service, prisma, audit } = createHarness();
    let row = { ...databaseProduct('11111111-1111-4111-8111-111111111111', 'Original'),
      description: 'Keep description', tracksSerial: true, tracksBatch: false,
      identifiers: [{ identifierType: 'barcode', identifierValue: 'PATCH-BARCODE', isPrimary: true, company: null }] };
    const db = prisma as any;
    db.$executeRaw = jest.fn().mockResolvedValue(1);
    db.catalogProduct.findFirst = jest.fn(async () => ({ ...row }));
    db.catalogProduct.updateMany = jest.fn(async ({ data }) => {
      row = { ...row, ...data };
      return { count: 1 };
    });
    db.$transaction = jest.fn(async (work) => {
      const before = { ...row };
      try { return await work(db); } catch (error) { row = before; throw error; }
    });
    const events = audit as any;
    events.recordEventDurably = jest.fn(async (input) => input);
    events.rememberEvent = jest.fn();
    return { service, prisma: db, audit: events, row: () => row };
  }

  it('deactivates with only isActive and preserves every omitted workspace field', async () => {
    const { service, row, prisma } = patchHarness();
    const before = await service.getProductWorkspace(row().id);
    const result = await service.updateProduct(row().id, { isActive: false } as never, ACTOR);
    expect(result).toEqual({ ...before, product: { ...before.product, isActive: false } });
    expect(row().isActive).toBe(false);
    expect(prisma.catalogProduct.updateMany).toHaveBeenCalledWith({
      where: { id: row().id, tenantId: TENANT_ID }, data: { isActive: false },
    });
    expect(prisma.catalogProduct.upsert).not.toHaveBeenCalled();
    expect((await service.updateProduct(row().id, { isActive: false } as never, ACTOR)).product.isActive).toBe(false);
  });

  it('renames without clearing omitted metadata or tracking', async () => {
    const { service, row } = patchHarness();
    const before = await service.getProductWorkspace(row().id);
    expect(await service.updateProduct(row().id, { defaultName: ' Renamed ' } as never, ACTOR))
      .toEqual({ ...before, product: { ...before.product, defaultName: 'Renamed' } });
  });

  it.each([null, [], 'text', { isActive: 'false' }, { tracksBatch: null },
    { defaultName: ' ' }, { baseUom: '' }, { brand: 7 }])
  ('rejects invalid partial input before writing or publishing: %j', async (input) => {
    const { service, row, prisma, audit } = patchHarness();
    const before = await service.getProductWorkspace(row().id);
    await expect(service.updateProduct(row().id, input as never, ACTOR)).rejects.toBeInstanceOf(BadRequestException);
    expect(await service.getProductWorkspace(row().id)).toEqual(before);
    expect(prisma.catalogProduct.updateMany).not.toHaveBeenCalled();
    expect(prisma.catalogProduct.upsert).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect(audit.rememberEvent).not.toHaveBeenCalled();
  });

  it.each([{}, { unexpected: 'ignored' }])('returns unchanged workspace for a no-op: %j', async (input) => {
    const { service, row, prisma, audit } = patchHarness();
    const before = await service.getProductWorkspace(row().id);
    expect(await service.updateProduct(row().id, input as never, ACTOR)).toEqual(before);
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
  });

  it.each(['write', 'audit'])('rolls back %s failure and retains cached reads', async (failure) => {
    const { service, row, prisma, audit } = patchHarness();
    const before = await service.getProductWorkspace(row().id);
    prisma.catalogProduct.findMany.mockImplementation(async () => [row()]);
    await service.findProductsByBarcode('PATCH-BARCODE');
    if (failure === 'write') prisma.catalogProduct.updateMany.mockRejectedValue(new Error('write failed'));
    else audit.recordEventDurably.mockRejectedValue(new Error('audit failed'));
    await expect(service.updateProduct(row().id, productInput(), ACTOR)).rejects.toThrow(`${failure} failed`);
    expect(await service.getProductWorkspace(row().id)).toEqual(before);
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect(audit.rememberEvent).not.toHaveBeenCalled();
    expect((await service.findProductsByBarcode('PATCH-BARCODE'))[0].defaultName).toBe('Original');
  });

  it('invalidates cache and remembers audit only after transaction commit', async () => {
    const { service, row, prisma, audit } = patchHarness();
    prisma.catalogProduct.findMany.mockImplementation(async () => [row()]);
    await service.findProductsByBarcode('PATCH-BARCODE');
    let commit!: () => void;
    prisma.$transaction.mockImplementation(async (work) => {
      const result = await work(prisma);
      await new Promise<void>((resolve) => { commit = resolve; });
      return result;
    });
    const pending = service.updateProduct(row().id, productInput(), ACTOR);
    await new Promise((resolve) => setImmediate(resolve));
    expect((await service.findProductsByBarcode('PATCH-BARCODE'))[0].defaultName).toBe('Original');
    expect(audit.rememberEvent).not.toHaveBeenCalled();
    commit();
    await pending;
    expect((await service.findProductsByBarcode('PATCH-BARCODE'))[0].defaultName).toBe('Owned product');
    expect(audit.rememberEvent).toHaveBeenCalledTimes(1);
  });

  it('does not create a missing or concurrently removed product', async () => {
    const { service, row, prisma, audit } = patchHarness();
    prisma.catalogProduct.findFirst.mockResolvedValueOnce(null);
    await expect(service.updateProduct(row().id, productInput(), ACTOR)).rejects.toBeInstanceOf(NotFoundException);
    prisma.catalogProduct.updateMany.mockResolvedValue({ count: 0 });
    await expect(service.updateProduct(row().id, productInput(), ACTOR)).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.catalogProduct.upsert).not.toHaveBeenCalled();
    expect(audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('publishes a detached fallback candidate without changing a previously returned workspace', async () => {
    const { service, prisma } = createHarness();
    prisma.connectionEnabled = false;
    const id = DEFAULT_PRODUCTS[0].product.id;
    const before = await service.getProductWorkspace(id);
    const snapshot = structuredClone(before);
    const result = await service.updateProduct(id, { isActive: false } as never, ACTOR);
    expect(before).toEqual(snapshot);
    expect(result).toEqual({ ...snapshot, product: { ...snapshot.product, isActive: false } });
    expect(result.product.identifiers).not.toBe(before.product.identifiers);
    expect(await service.getProductWorkspace(id)).toEqual(result);
  });
});

describe('ProductsService tenant ownership', () => {
  it('retrieves a deep catalog page with tenant-scoped database search and count', async () => {
    const { service, prisma } = createHarness();
    const deepProduct = databaseProduct(
      '20000000-0000-4000-8000-000000020000',
      'Deep catalog product',
    );
    prisma.catalogProduct.count.mockResolvedValue(20_001);
    prisma.catalogProduct.findMany.mockResolvedValue([
      { ...deepProduct, _count: { supplierLinks: 0 } },
    ]);

    const page = await service.listProductPage({
      query: 'SKU-20000',
      status: 'active',
      sort: 'code:desc',
      limit: 50,
      offset: 20_000,
    });

    expect(page).toMatchObject({
      total: 20_001,
      limit: 50,
      offset: 20_000,
      items: [{ id: deepProduct.id, defaultName: deepProduct.defaultName }],
    });
    const expectedWhere = expect.objectContaining({
      tenantId: TENANT_ID,
      isActive: true,
      OR: expect.arrayContaining([
        expect.objectContaining({
          internalCode: expect.objectContaining({ contains: 'SKU-20000' }),
        }),
      ]),
    });
    expect(prisma.catalogProduct.count).toHaveBeenCalledWith({
      where: expectedWhere,
    });
    expect(prisma.catalogProduct.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expectedWhere,
        skip: 20_000,
        take: 50,
        orderBy: [{ internalCode: 'desc' }, { id: 'asc' }],
      }),
    );
  });

  it('scopes seed inventory and every clean seed create to the selected tenant', async () => {
    const { service, prisma } = createHarness();

    await service.seedIfNeeded(true);

    expect(prisma.catalogProduct.count).toHaveBeenCalledWith({
      where: { tenantId: TENANT_ID },
    });
    expect(prisma.catalogProduct.upsert).toHaveBeenCalledTimes(
      DEFAULT_PRODUCTS.length,
    );
    for (const [args] of prisma.catalogProduct.upsert.mock.calls) {
      expect(args.create.tenantId).toBe(TENANT_ID);
    }
  });

  it('refuses a foreign-owned fixed seed id before writing anything', async () => {
    const { service, prisma } = createHarness();
    prisma.catalogProduct.findMany.mockResolvedValue([
      { id: DEFAULT_PRODUCTS[0].product.id, tenantId: 'foreign-tenant' },
    ]);

    await expect(service.seedIfNeeded(true)).rejects.toThrow('foreign-tenant');
    expect(prisma.catalogProduct.upsert).not.toHaveBeenCalled();
  });

  it('reloads only products belonging to the selected tenant', async () => {
    const { service, prisma } = createHarness();
    const own = databaseProduct(
      '11111111-1111-4111-8111-111111111111',
      'Own product',
    );
    const foreign = databaseProduct(
      '22222222-2222-4222-8222-222222222222',
      'Foreign product',
    );
    prisma.catalogProduct.findMany.mockImplementation((args) =>
      Promise.resolve(
        (args.where?.tenantId === TENANT_ID ? [own] : [own, foreign]).map(
          (product) => ({ ...product, _count: { supplierLinks: 0 } }),
        ),
      ),
    );

    const products = await service.listProducts();

    expect(products.map((product) => product.id)).toEqual([own.id]);
    expect(prisma.catalogProduct.findMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { tenantId: TENANT_ID } }),
    );
  });

  it('persists a normally created product with the selected tenant id', async () => {
    const { service, prisma } = createHarness();

    await service.createProduct(productInput(), {
      id: 'actor-1',
      tenantId: TENANT_ID,
      login: 'admin',
      displayName: 'Admin',
      roles: ['system_admin'],
      permissions: ['admin.write'],
    });

    expect(prisma.catalogProduct.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        create: expect.objectContaining({ tenantId: TENANT_ID }),
      }),
    );
  });

  it('resolves a supplier link from the active supplier directory in the selected tenant', async () => {
    const { service, prisma } = createHarness();
    const supplierCompanyId = '33333333-3333-4333-8333-333333333333';
    prisma.crmCompany.findFirst.mockResolvedValue({
      id: supplierCompanyId,
      displayName: 'Current tenant supplier',
    });

    const link = await (service as any).buildSupplierLink({
      supplierCompanyId,
      supplierProductCode: ' SUP-001 ',
      moq: 5,
      qtyMultiple: 5,
      leadTimeDays: 14,
      preferred: true,
      lastKnownPrice: 'USD 55.00',
    });

    expect(prisma.crmCompany.findFirst).toHaveBeenCalledWith({
      where: {
        id: supplierCompanyId,
        tenantId: TENANT_ID,
        isActive: true,
        roles: { some: { roleType: 'supplier' } },
      },
      select: { id: true, displayName: true },
    });
    expect(link).toMatchObject({
      supplierCompanyId,
      supplierCompanyName: 'Current tenant supplier',
      supplierProductCode: 'SUP-001',
    });
  });

  it('rejects an inactive, foreign, or non-supplier company link', async () => {
    const { service } = createHarness();

    await expect(
      (service as any).buildSupplierLink({
        supplierCompanyId: '44444444-4444-4444-8444-444444444444',
        supplierProductCode: 'SUP-002',
        moq: 1,
        qtyMultiple: 1,
        leadTimeDays: 1,
        preferred: false,
        lastKnownPrice: 'USD 10.00',
      }),
    ).rejects.toThrow(
      'Active supplier company not found in the current organization',
    );
  });

  it('rejects a malformed supplier UUID before querying Prisma', async () => {
    const { service, prisma } = createHarness();

    await expect(
      (service as any).buildSupplierLink({
        supplierCompanyId: 'not-a-uuid',
        supplierProductCode: 'SUP-INVALID',
        moq: 1,
        qtyMultiple: 1,
        leadTimeDays: 1,
        preferred: false,
        lastKnownPrice: 'USD 10.00',
      }),
    ).rejects.toThrow('Supplier company id must be a valid UUID');

    expect(prisma.crmCompany.findFirst).not.toHaveBeenCalled();
  });

  it('records supplier-link updates durably against a valid product UUID', async () => {
    const { service, prisma, audit } = createHarness();
    const productId = '55555555-5555-4555-8555-555555555555';
    const oldSupplierId = '66666666-6666-4666-8666-666666666666';
    const newSupplierId = '77777777-7777-4777-8777-777777777777';
    const before = { id: '88888888-8888-4888-8888-888888888888', productId, supplierCompanyId: oldSupplierId, notes: 'preserved' };
    const tx = {
      $queryRaw: jest.fn().mockResolvedValue([]), $executeRaw: jest.fn().mockResolvedValue(1),
      crmCompany: { findFirst: jest.fn().mockResolvedValue({ id: newSupplierId }) },
      catalogProduct: { findFirst: jest.fn().mockResolvedValue({ id: productId }) },
      refCurrency: { findUnique: jest.fn().mockResolvedValue({ code: 'USD' }) },
      catalogSupplierProductLink: { findMany: jest.fn().mockResolvedValue([before]),
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve({ ...before, ...data })) },
    };
    Object.assign(prisma.catalogSupplierProductLink, { findFirst: jest.fn().mockResolvedValue(before) });
    Object.assign(prisma, { $transaction: jest.fn((fn: any) => fn(tx)) });
    const durableAudit = jest.fn().mockResolvedValue({ id: 'event' });
    const remember = jest.fn();
    Object.assign(audit, { recordEventDurably: durableAudit, rememberEvent: remember });
    jest.spyOn(service as any, 'buildSupplierLink').mockResolvedValue({ supplierCompanyId: newSupplierId,
      supplierCompanyName: 'New supplier', supplierProductCode: 'NEW', moq: 2, qtyMultiple: 2,
      leadTimeDays: 2, preferred: true, lastKnownPrice: 'USD 2.00' });
    await service.updateSupplierLink(productId, oldSupplierId, { supplierCompanyId: newSupplierId,
      supplierProductCode: 'NEW', moq: 2, qtyMultiple: 2, leadTimeDays: 2, preferred: true, lastKnownPrice: 'USD 2.00' }, ACTOR);
    expect(tx.catalogSupplierProductLink.update).toHaveBeenCalledWith(expect.objectContaining({ where: { id: before.id } }));
    expect(prisma.catalogSupplierProductLink.deleteMany).not.toHaveBeenCalled();
    expect(durableAudit).toHaveBeenCalledWith(expect.objectContaining({ action: 'supplier_link.updated',
      entityId: productId, detail: expect.objectContaining({ supplierCompanyId: newSupplierId }) }), expect.any(String), tx);
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect(remember).toHaveBeenCalledWith({ id: 'event' });
  });
});

