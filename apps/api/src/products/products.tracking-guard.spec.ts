import { ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { ProductsService } from './products.service';
import type { UpsertProductRequest } from './products.types';

const PRODUCT_ID = '11111111-1111-4111-8111-111111111111';

const actor = {
  id: 'u-1',
  login: 'operator',
  displayName: 'Operator',
} as never;

function productRow(overrides: Record<string, unknown> = {}) {
  return {
    id: PRODUCT_ID,
    internalCode: 'INS-001',
    defaultName: 'Insert CNMG 120408',
    manufacturerPartNumber: null,
    description: '',
    brandName: 'Sandvik',
    manufacturerName: 'Sandvik',
    categoryName: 'Inserts',
    baseUomCode: 'pcs',
    lifecycleStatus: 'active',
    completenessScore: 50,
    costPrice: null,
    costCurrencyCode: null,
    msrpPrice: null,
    msrpCurrencyCode: null,
    isActive: true,
    tracksSerial: false,
    tracksBatch: false,
    packagingJson: [],
    availabilityJson: null,
    procurementContextJson: null,
    identifiers: [],
    supplierLinks: [],
    ...overrides,
  };
}

function movement(movementType: string, quantity: number) {
  return {
    movementType,
    quantity: new Prisma.Decimal(quantity),
    fromBucket: null,
    toBucket: null,
  };
}

function createService(options: {
  ledger?: ReturnType<typeof movement>[];
  product?: Record<string, unknown>;
}) {
  const writes: unknown[] = [];
  let row = productRow(options.product);
  const prisma = {
    connectionEnabled: true,
    $executeRaw: jest.fn().mockResolvedValue(1),
    $transaction: async (work: (tx: unknown) => Promise<unknown>) => work(prisma),
    catalogProduct: {
      findFirst: () => Promise.resolve(row),
      updateMany: (args: { data: Record<string, unknown> }) => {
        writes.push(args);
        row = { ...row, ...args.data };
        return Promise.resolve({ count: 1 });
      },
    },
    logInventoryMovement: {
      findMany: () => Promise.resolve(options.ledger ?? []),
    },
    logInventoryAllocation: { findMany: () => Promise.resolve([]) },
  };
  const service = new ProductsService(
    prisma as never,
    { recordEvent: jest.fn(), recordEventDurably: jest.fn().mockResolvedValue({}), rememberEvent: jest.fn() } as never,
    { getTenantId: () => 'tenant-A' } as never,
  );
  return { service, writes };
}

const baseRequest: UpsertProductRequest = {
  internalCode: 'INS-001',
  defaultName: 'Insert CNMG 120408',
  brand: 'Sandvik',
  manufacturer: 'Sandvik',
  category: 'Inserts',
  baseUom: 'pcs',
  isActive: true,
};

describe('FEAT-041 tracking cannot be switched under stock', () => {
  it('refuses to relabel held quantities with another base unit', async () => {
    const { service, writes } = createService({ ledger: [movement('opening_balance', 5)] });
    await expect(service.updateProduct(PRODUCT_ID, { baseUom: 'kg' }, actor)).rejects.toMatchObject({
      response: { code: 'PRODUCT_UNIT_LOCKED_BY_STOCK' },
    });
    expect(writes).toEqual([]);
  });
  it('deactivates with a partial patch under held stock without changing tracking', async () => {
    const { service, writes } = createService({
      ledger: [movement('opening_balance', 10)], product: { tracksSerial: true },
    });
    const workspace = await service.updateProduct(PRODUCT_ID, { isActive: false }, actor);
    expect(workspace.product).toMatchObject({ isActive: false, tracksSerial: true, tracksBatch: false });
    expect(writes).toHaveLength(1);
  });
  it('turns tracking on for a product that holds nothing', async () => {
    const { service, writes } = createService({ ledger: [] });

    const workspace = await service.updateProduct(
      PRODUCT_ID,
      { ...baseRequest, tracksBatch: true },
      actor,
    );

    expect(workspace.product.tracksBatch).toBe(true);
    expect(writes).toHaveLength(1);
  });

  it('refuses while stock is on the shelf, and says how much', async () => {
    // Turning tracking on under untracked stock would make every unit already
    // on the shelf an exception the moment the flag flips.
    const { service, writes } = createService({
      ledger: [movement('opening_balance', 10), movement('customer_dispatch', 4)],
    });

    await expect(
      service.updateProduct(PRODUCT_ID, { ...baseRequest, tracksSerial: true }, actor),
    ).rejects.toThrow(ConflictException);
    expect(writes).toEqual([]);
  });

  it('names the quantity that is in the way', async () => {
    const { service } = createService({
      ledger: [movement('opening_balance', 6)],
    });

    await expect(
      service.updateProduct(PRODUCT_ID, { ...baseRequest, tracksBatch: true }, actor),
    ).rejects.toMatchObject({
      response: {
        code: 'PRODUCT_TRACKING_LOCKED_BY_STOCK',
        held: [{ bucket: 'onHand', quantity: '6' }],
      },
    });
  });

  it('counts quarantined stock as stock', async () => {
    // Nothing is on the shelf, but two units are sitting in quarantine with no
    // identity. Letting the flag flip would leave them permanently unattributable.
    const { service } = createService({
      ledger: [movement('opening_balance', 2), movement('damage_quarantine', 2)],
    });

    await expect(
      service.updateProduct(PRODUCT_ID, { ...baseRequest, tracksBatch: true }, actor),
    ).rejects.toMatchObject({
      response: { held: [{ bucket: 'quarantine', quantity: '2' }] },
    });
  });

  it('refuses to switch tracking off while tracked stock exists', async () => {
    // The other direction throws the attribution away and leaves movements
    // naming units the product no longer claims to have.
    const { service } = createService({
      ledger: [movement('opening_balance', 3)],
      product: { tracksBatch: true },
    });

    await expect(
      service.updateProduct(PRODUCT_ID, { ...baseRequest, tracksBatch: false }, actor),
    ).rejects.toThrow(ConflictException);
  });

  it('lets an unrelated edit through while stock is on the shelf', async () => {
    // The guard is about the tracking flags, not about editing a product that
    // happens to have stock — renaming one must stay possible.
    const { service, writes } = createService({
      ledger: [movement('opening_balance', 10)],
    });

    await service.updateProduct(
      PRODUCT_ID,
      { ...baseRequest, defaultName: 'Insert CNMG 120408 renamed' },
      actor,
    );

    expect(writes).toHaveLength(1);
  });

  it('treats an omitted flag as leaving it alone', async () => {
    const { service, writes } = createService({
      ledger: [movement('opening_balance', 10)],
      product: { tracksSerial: true },
    });

    const workspace = await service.updateProduct(PRODUCT_ID, baseRequest, actor);

    expect(workspace.product.tracksSerial).toBe(true);
    expect(writes).toHaveLength(1);
  });
});
