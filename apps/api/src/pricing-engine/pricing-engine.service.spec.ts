import { PricingEngineService } from './pricing-engine.service';

// Database-free: Prisma is a stub that returns the floors under test.
function makeService(opts: { supplierFloor?: number | null; globalFloor?: number | null }) {
  const prisma = {
    connectionEnabled: true,
    crmCompany: { findFirst: jest.fn().mockResolvedValue(null) },
    contractPrice: { findMany: jest.fn().mockResolvedValue([]) },
    supplierMarginFloor: {
      findUnique: jest.fn().mockResolvedValue(
        opts.supplierFloor == null ? null : { minMarginPct: opts.supplierFloor },
      ),
    },
    tenant: {
      findUnique: jest.fn().mockResolvedValue({ globalMinMarginPct: opts.globalFloor ?? null }),
    },
    priceCalculationLog: { create: jest.fn().mockResolvedValue({}) },
  };
  const service = new PricingEngineService(prisma as never, { getTenantId: () => 'tenant-1' } as never);
  return { service, prisma };
}

const base = { msrpCurrency: 'USD', companyId: 'c1', supplierCompanyId: 's1' };

describe('PricingEngineService margin floor', () => {
  it('supplier floor beats the tenant global floor', async () => {
    // margin 20%: breaches a 25% supplier floor even though the global 10% would pass
    const { service } = makeService({ supplierFloor: 25, globalFloor: 10 });
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 80 });
    expect(r.marginFloorPct).toBe(25);
    expect(r.floorBreached).toBe(true);
  });

  it('supplier floor lower than global lets a margin pass that global would breach', async () => {
    const { service } = makeService({ supplierFloor: 5, globalFloor: 30 });
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 80 });
    expect(r.marginFloorPct).toBe(5);
    expect(r.floorBreached).toBe(false);
  });

  it('falls back to the global floor when the supplier has none', async () => {
    const { service, prisma } = makeService({ supplierFloor: null, globalFloor: 25 });
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 80 });
    expect(prisma.supplierMarginFloor.findUnique).toHaveBeenCalled();
    expect(r.marginFloorPct).toBe(25);
    expect(r.floorBreached).toBe(true);
  });

  it('does not look up a supplier floor when no supplier is given', async () => {
    const { service, prisma } = makeService({ supplierFloor: 50, globalFloor: 10 });
    const r = await service.calculatePrice({ msrpCurrency: 'USD', companyId: 'c1', msrp: 100, cost: 80 });
    expect(prisma.supplierMarginFloor.findUnique).not.toHaveBeenCalled();
    expect(r.marginFloorPct).toBe(10);
  });

  it('is not breached when no floor is configured at all', async () => {
    const { service } = makeService({ supplierFloor: null, globalFloor: null });
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 99 });
    expect(r.marginFloorPct).toBeNull();
    expect(r.floorBreached).toBe(false);
  });

  it('strict <: margin exactly at the floor is not breached', async () => {
    const { service } = makeService({ supplierFloor: 20, globalFloor: null });
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 80 }); // (100-80)/100 = 20%
    expect(r.marginPct).toBe(20);
    expect(r.floorBreached).toBe(false);
  });

  it('margin just below the floor is breached', async () => {
    const { service } = makeService({ supplierFloor: 20, globalFloor: null });
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 80.01 }); // 19.99%
    expect(r.floorBreached).toBe(true);
    expect(r.steps.some((s) => s.type === 'floor_check')).toBe(true);
  });

  it('computes margin on price, not on cost', async () => {
    const { service } = makeService({ supplierFloor: 30, globalFloor: null });
    // markup on cost would be 25%, margin on price is 20%
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 80 });
    expect(r.marginPct).toBe(20);
  });

  it.each([0, 0.001])('requires approval if the final price rounds to zero with a positive cost (%p)', async (overridePrice) => {
    const { service } = makeService({ supplierFloor: 20 });
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 80, overridePrice });
    expect(r).toMatchObject({ finalPrice: 0, marginPct: null, floorBreached: true });
    expect(r.steps.at(-1)).toMatchObject({ type: 'floor_check', detail: expect.stringContaining('Zero selling price') });
  });

  it('keeps the margin undefined when zero pricing has no configured floor', async () => {
    const { service } = makeService({});
    const r = await service.calculatePrice({ ...base, msrp: 100, cost: 80, overridePrice: 0 });
    expect(r).toMatchObject({ marginPct: null, floorBreached: false });
  });
});
