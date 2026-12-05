/**
 * LandedCostService, disconnected (in-memory) mode.
 *
 * Allocations are checked through addEntry / getLandedCostSummary, the way the
 * controller uses them. The durable allocation (rounding, FX, void, double
 * submit) runs on real PostgreSQL in landed-cost.pg.spec.ts.
 */
import { NotFoundException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { LandedCostService } from './landed-cost.service';
import type {
  CreateLandedCostEntryRequest,
  DistributionMethod,
  LandedCostEntryRecord,
} from './landed-cost.types';

const TENANT = 'default';
const actor = { login: 'buyer@example.com' } as AuthUser;

interface PoLine {
  quantity: number;
  unitCost?: string;
  unitPrice?: string;
  weightKg?: number;
}

function makeHarness() {
  const prisma = {
    connectionEnabled: false,
    connectIfConfigured: jest.fn().mockResolvedValue(false),
    procPurchaseOrder: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    logShipment: {
      findUnique: jest.fn().mockResolvedValue(null),
      findFirst: jest.fn().mockResolvedValue(null),
    },
    landedCostEntry: {
      findMany: jest.fn().mockResolvedValue([]),
      upsert: jest.fn().mockResolvedValue({}),
      delete: jest.fn().mockResolvedValue({}),
    },
  };
  const service = new LandedCostService(
    prisma as never,
    {
      getTenantId: () => TENANT,
    } as never,
  );
  return { service, prisma };
}

type Harness = ReturnType<typeof makeHarness>;

function purchaseOrderLines(h: Harness, lines: PoLine[], tenantId = TENANT) {
  h.prisma.procPurchaseOrder.findUnique.mockResolvedValue({
    id: 'po-1',
    tenantId,
    linesJson: lines.map((line, index) => ({
      lineNo: index + 1,
      productName: `Product ${index + 1}`,
      ...line,
    })),
  });
}

function shipmentLoads(
  h: Harness,
  loads: Array<{ quantity: number; weightKg?: number }>,
) {
  h.prisma.logShipment.findUnique.mockResolvedValue({
    id: 'shp-1',
    tenantId: TENANT,
    loadsJson: loads.map((load, index) => ({ lineNo: index + 1, ...load })),
  });
}

function request(
  overrides: Partial<CreateLandedCostEntryRequest> = {},
): CreateLandedCostEntryRequest {
  return {
    linkedEntityType: 'purchase_order',
    linkedEntityId: 'po-1',
    linkedEntityNo: 'PO-001',
    costType: 'freight',
    description: 'Sea freight',
    amount: '100',
    currencyCode: 'USD',
    distributionMethod: 'equal',
    ...overrides,
  };
}

function shares(entry: LandedCostEntryRecord): string[] {
  return (entry.distributedJson ?? []).map((line) => line.costShare);
}

const cents = (amounts: string[]) =>
  amounts.reduce(
    (sum, amount) => sum + Math.round(parseFloat(amount) * 100),
    0,
  );

describe('LandedCostService allocation (in-memory mode)', () => {
  describe('equal split', () => {
    it('distributes a decimal-comma amount in cents', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [{ quantity: 1 }, { quantity: 1 }]);
      const entry = await h.service.addEntry(request({ amount: '12,50' }), actor);
      expect(entry.amount).toBe('12.50');
      expect(shares(entry)).toEqual(['6.2500', '6.2500']);
    });

    it('splits evenly', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [{ quantity: 1 }, { quantity: 1 }]);

      const entry = await h.service.addEntry(request(), actor);

      expect(shares(entry)).toEqual(['50.0000', '50.0000']);
    });

    it.each([
      ['100.00', 3, ['33.3400', '33.3300', '33.3300']],
      ['0.01', 3, ['0.0100', '0.0000', '0.0000']],
      ['0.02', 3, ['0.0100', '0.0100', '0.0000']],
    ])(
      'spreads the odd cents of %s across %i lines in stable order',
      async (amount, lineCount, expected) => {
        const h = makeHarness();
        purchaseOrderLines(
          h,
          Array.from({ length: lineCount }, () => ({ quantity: 2 })),
        );

        const entry = await h.service.addEntry(request({ amount }), actor);

        expect(shares(entry)).toEqual(expected);
        expect(cents(shares(entry))).toBe(Math.round(parseFloat(amount) * 100));
      },
    );

    it('reports the cost added per unit, not per line', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [{ quantity: 4 }, { quantity: 2 }]);

      const entry = await h.service.addEntry(request({ amount: '60' }), actor);

      expect(entry.distributedJson?.map((line) => line.costPerUnit)).toEqual([
        '7.5000',
        '15.0000',
      ]);
    });
  });

  describe('by value', () => {
    const byValue = (amount: string) =>
      request({ amount, distributionMethod: 'by_value' });

    it('follows unit price times quantity', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [
        { quantity: 1, unitCost: '200' },
        { quantity: 2, unitCost: '50' },
        { quantity: 1, unitCost: '100' },
      ]);

      const entry = await h.service.addEntry(byValue('100'), actor);

      expect(shares(entry)).toEqual(['50.0000', '25.0000', '25.0000']);
    });

    it('prefers the purchase order unit cost over a unit price field', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [
        { quantity: 1, unitCost: '300', unitPrice: '100' },
        { quantity: 1, unitCost: '100', unitPrice: '100' },
      ]);

      const entry = await h.service.addEntry(byValue('100'), actor);

      expect(shares(entry)).toEqual(['75.0000', '25.0000']);
    });

    it('splits equally when no line has a price', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [
        { quantity: 1, unitCost: '0' },
        { quantity: 1, unitCost: '0' },
      ]);

      const entry = await h.service.addEntry(byValue('60'), actor);

      expect(shares(entry)).toEqual(['30.0000', '30.0000']);
    });

    it('breaks equal rounding remainders by line order', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [
        { quantity: 1, unitCost: '100' },
        { quantity: 1, unitCost: '100' },
        { quantity: 1, unitCost: '100' },
      ]);

      const entry = await h.service.addEntry(byValue('10.00'), actor);

      expect(shares(entry)).toEqual(['3.3400', '3.3300', '3.3300']);
    });
  });

  describe('by weight', () => {
    const byWeight = (amount: string) =>
      request({ amount, distributionMethod: 'by_weight' });

    it('follows weight times quantity', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [
        { quantity: 1, weightKg: 3 },
        { quantity: 2, weightKg: 0.5 },
      ]);

      const entry = await h.service.addEntry(byWeight('100'), actor);

      expect(shares(entry)).toEqual(['75.0000', '25.0000']);
    });

    it('keeps the shares equal to the amount to the cent', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [
        { quantity: 1, weightKg: 1 },
        { quantity: 1, weightKg: 2 },
        { quantity: 1, weightKg: 3 },
      ]);

      const entry = await h.service.addEntry(byWeight('99.99'), actor);

      expect(cents(shares(entry))).toBe(9999);
    });

    it('splits equally and warns when no line has a weight', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [{ quantity: 1 }, { quantity: 1 }]);

      const entry = await h.service.addEntry(byWeight('60'), actor);

      expect(shares(entry)).toEqual(['30.0000', '30.0000']);
      expect(entry.distributionMethodActual).toBe('equal');
      expect(entry.distributionWarning).toMatch(/no weights.*equal/);
      const summary = await h.service.getLandedCostSummary(
        'purchase_order',
        'po-1',
      );
      expect(summary.distributionWarnings).toEqual([entry.distributionWarning]);
    });
  });

  describe('shipments, which carry no prices', () => {
    const shipmentRequest = (distributionMethod: DistributionMethod) =>
      request({
        linkedEntityType: 'shipment',
        linkedEntityId: 'shp-1',
        distributionMethod,
      });

    it('turns a by-value request into by-weight when loads have weights', async () => {
      const h = makeHarness();
      shipmentLoads(h, [
        { quantity: 1, weightKg: 3 },
        { quantity: 1, weightKg: 1 },
      ]);

      const entry = await h.service.addEntry(
        shipmentRequest('by_value'),
        actor,
      );

      expect(entry.distributionMethodActual).toBe('by_weight');
      expect(entry.distributionWarning).toMatch(/by_value.*by_weight/);
      expect(shares(entry)).toEqual(['75.0000', '25.0000']);
    });

    it('turns a by-value request into an equal split when loads have no weights', async () => {
      const h = makeHarness();
      shipmentLoads(h, [{ quantity: 1 }, { quantity: 1 }]);

      const entry = await h.service.addEntry(
        shipmentRequest('by_value'),
        actor,
      );

      expect(entry.distributionMethodActual).toBe('equal');
      expect(shares(entry)).toEqual(['50.0000', '50.0000']);
    });

    it('keeps the by-value method on a purchase order', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [{ quantity: 1, unitCost: '10' }]);

      const entry = await h.service.addEntry(
        request({ distributionMethod: 'by_value' }),
        actor,
      );

      expect(entry.distributionMethodActual).toBeUndefined();
    });
  });

  describe('when the document lines cannot be used', () => {
    it('stores the entry without an allocation when the purchase order is not found', async () => {
      const h = makeHarness();

      const entry = await h.service.addEntry(request(), actor);

      expect(entry.distributedJson).toBeNull();
      await expect(
        h.service.getEntriesForEntity('purchase_order', 'po-1'),
      ).resolves.toEqual([entry]);
    });

    it("never reads the lines of another tenant's purchase order", async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [{ quantity: 1 }], 'other-tenant');

      const entry = await h.service.addEntry(request(), actor);

      expect(entry.distributedJson).toBeNull();
    });

    it("never reads the loads of another tenant's shipment", async () => {
      const h = makeHarness();
      shipmentLoads(h, [{ quantity: 1 }]);
      h.prisma.logShipment.findUnique.mockResolvedValue({
        id: 'shp-1',
        tenantId: 'other-tenant',
        loadsJson: [{ quantity: 1 }],
      });

      const entry = await h.service.addEntry(
        request({ linkedEntityType: 'shipment', linkedEntityId: 'shp-1' }),
        actor,
      );

      expect(entry.distributedJson).toBeNull();
    });
  });

  describe('saving', () => {
    it('does not list an entry the database refused to save', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [{ quantity: 1 }]);
      h.prisma.landedCostEntry.upsert.mockRejectedValue(new Error('db down'));

      await expect(h.service.addEntry(request(), actor)).rejects.toThrow(
        'db down',
      );

      await expect(
        h.service.getEntriesForEntity('purchase_order', 'po-1'),
      ).resolves.toEqual([]);
    });

    it('records who added the entry', async () => {
      const h = makeHarness();

      const entry = await h.service.addEntry(request(), actor);

      expect(entry).toMatchObject({
        createdBy: 'buyer@example.com',
        tenantId: TENANT,
      });
    });
  });

  describe('entries of one document', () => {
    it('are listed by document type and id together', async () => {
      const h = makeHarness();
      const wanted = await h.service.addEntry(request(), actor);
      await h.service.addEntry(request({ linkedEntityId: 'po-2' }), actor);
      await h.service.addEntry(
        request({ linkedEntityType: 'shipment', linkedEntityId: 'po-1' }),
        actor,
      );

      await expect(
        h.service.getEntriesForEntity('purchase_order', 'po-1'),
      ).resolves.toEqual([wanted]);
      await expect(
        h.service.getEntriesForEntity('purchase_order', 'po-999'),
      ).resolves.toEqual([]);
    });

    it('are loaded from the database for the current tenant when it is connected', async () => {
      const h = makeHarness();
      h.prisma.connectionEnabled = true;
      h.prisma.connectIfConfigured.mockResolvedValue(true);
      h.prisma.landedCostEntry.findMany.mockResolvedValue([
        {
          id: 'stored-1',
          tenantId: TENANT,
          linkedEntityType: 'purchase_order',
          linkedEntityId: 'po-1',
          linkedEntityNo: 'PO-001',
          costType: 'freight',
          description: 'Sea freight',
          amount: { toString: () => '120.50' },
          currencyCode: 'USD',
          distributionMethod: 'equal',
          createdBy: 'buyer@example.com',
          createdAt: new Date('2026-01-01T00:00:00.000Z'),
        },
      ]);

      await h.service.onModuleInit();
      const entries = await h.service.getEntriesForEntity(
        'purchase_order',
        'po-1',
      );

      expect(entries).toHaveLength(1);
      expect(entries[0]).toMatchObject({ id: 'stored-1', amount: '120.50' });
      expect(h.prisma.landedCostEntry.findMany).toHaveBeenCalledWith(
        expect.objectContaining({ where: { tenantId: TENANT } }),
      );
    });

    it('stay empty without a database connection', async () => {
      const h = makeHarness();

      await h.service.onModuleInit();

      expect(h.prisma.landedCostEntry.findMany).not.toHaveBeenCalled();
    });
  });

  describe('summary', () => {
    it('adds the entry amounts to the cent', async () => {
      const h = makeHarness();
      await h.service.addEntry(request({ amount: '0.1' }), actor);
      await h.service.addEntry(request({ amount: '0.2' }), actor);
      await h.service.addEntry(request({ amount: '100.50' }), actor);

      const summary = await h.service.getLandedCostSummary(
        'purchase_order',
        'po-1',
      );

      expect(summary.totalLandedCost).toBe('100.80');
    });

    it('shows the landed cost per unit of each line over all entries', async () => {
      const h = makeHarness();
      purchaseOrderLines(h, [
        { quantity: 2, unitCost: '10.00' },
        { quantity: 4, unitCost: '5.00' },
      ]);
      await h.service.addEntry(request({ amount: '12' }), actor);
      await h.service.addEntry(
        request({ amount: '24', costType: 'customs' }),
        actor,
      );

      const summary = await h.service.getLandedCostSummary(
        'purchase_order',
        'po-1',
      );

      expect(summary.perLineSummary).toEqual([
        {
          lineNo: 1,
          productName: 'Product 1',
          poUnitPrice: '10.00',
          landedCostAdded: '9.0000',
          totalLandedCostPerUnit: '19.0000',
        },
        {
          lineNo: 2,
          productName: 'Product 2',
          poUnitPrice: '5.00',
          landedCostAdded: '4.5000',
          totalLandedCostPerUnit: '9.5000',
        },
      ]);
    });

    it('has no per-line figures when the document lines are unknown', async () => {
      const h = makeHarness();
      await h.service.addEntry(request(), actor);

      const summary = await h.service.getLandedCostSummary(
        'purchase_order',
        'po-1',
      );

      expect(summary.perLineSummary).toEqual([]);
    });
  });

  describe('deleting an entry', () => {
    it('takes its amount out of the summary', async () => {
      const h = makeHarness();
      await h.service.addEntry(request({ amount: '40' }), actor);
      const doomed = await h.service.addEntry(request({ amount: '60' }), actor);

      await h.service.deleteEntry(doomed.id, actor);

      const summary = await h.service.getLandedCostSummary(
        'purchase_order',
        'po-1',
      );
      expect(summary.totalLandedCost).toBe('40.00');
      expect(h.prisma.landedCostEntry.delete).toHaveBeenCalledWith({
        where: { id: doomed.id },
      });
    });

    it('refuses an entry that does not exist', async () => {
      const h = makeHarness();

      await expect(
        h.service.deleteEntry('missing', actor),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(h.prisma.landedCostEntry.delete).not.toHaveBeenCalled();
    });

    it('keeps the entry when the database refuses the delete', async () => {
      const h = makeHarness();
      const entry = await h.service.addEntry(request(), actor);
      h.prisma.landedCostEntry.delete.mockRejectedValue(new Error('db down'));

      await expect(h.service.deleteEntry(entry.id, actor)).rejects.toThrow(
        'db down',
      );

      await expect(
        h.service.getEntriesForEntity('purchase_order', 'po-1'),
      ).resolves.toEqual([entry]);
    });
  });
});

describe('LandedCostService start-up', () => {
  it('reads saved entries from the database when it is connected', async () => {
    const h = makeHarness();
    h.prisma.connectIfConfigured.mockResolvedValue(true);
    h.prisma.connectionEnabled = true;
    await h.service.onModuleInit();
    expect(h.prisma.landedCostEntry.findMany).toHaveBeenCalledTimes(1);
  });

  it('does not touch the database when it is not connected', async () => {
    const h = makeHarness();
    await h.service.onModuleInit();
    expect(h.prisma.landedCostEntry.findMany).not.toHaveBeenCalled();
  });
});

describe('LandedCostService distribution warnings', () => {
  const shipment = (distributionMethod: DistributionMethod) =>
    request({ linkedEntityType: 'shipment', linkedEntityId: 'shp-1', distributionMethod });
  const warningsOf = async (h: Harness) =>
    (await h.service.getLandedCostSummary('shipment', 'shp-1')).distributionWarnings;

  it('leaves a by-weight request on a shipment with weights unchanged and silent', async () => {
    const h = makeHarness();
    shipmentLoads(h, [{ quantity: 1, weightKg: 3 }, { quantity: 1, weightKg: 1 }]);
    const entry = await h.service.addEntry(shipment('by_weight'), actor);
    expect(entry.distributionWarning ?? null).toBeNull();
    await expect(warningsOf(h)).resolves.toEqual([]);
  });

  it('warns that a by-weight request fell back to an equal split when loads have no weights', async () => {
    const h = makeHarness();
    shipmentLoads(h, [{ quantity: 1 }, { quantity: 1 }]);
    await h.service.addEntry(shipment('by_weight'), actor);
    await expect(warningsOf(h)).resolves.toEqual(['by_weight not available (no weights), used equal instead']);
  });

  it('a by-value request on a shipment says which method it really used', async () => {
    const withWeights = makeHarness();
    shipmentLoads(withWeights, [{ quantity: 1, weightKg: 1 }, { quantity: 1 }]);
    const byWeight = await withWeights.service.addEntry(shipment('by_value'), actor);
    expect(byWeight.distributionWarning).toBe('by_value not available for shipments, used by_weight instead');
    await expect(warningsOf(withWeights)).resolves.toEqual([byWeight.distributionWarning]);

    const withoutWeights = makeHarness();
    shipmentLoads(withoutWeights, [{ quantity: 1 }, { quantity: 1 }]);
    const equal = await withoutWeights.service.addEntry(shipment('by_value'), actor);
    expect(equal.distributionWarning).toBe('by_value not available for shipments, used equal instead');
  });

  it('the summary names the entity by its number once it has entries, by its id before that', async () => {
    const h = makeHarness();
    purchaseOrderLines(h, [{ quantity: 1, unitCost: '10' }]);
    expect((await h.service.getLandedCostSummary('purchase_order', 'po-1')).linkedEntityNo).toBe('po-1');
    await h.service.addEntry(request(), actor);
    expect((await h.service.getLandedCostSummary('purchase_order', 'po-1')).linkedEntityNo).toBe('PO-001');
  });
});
