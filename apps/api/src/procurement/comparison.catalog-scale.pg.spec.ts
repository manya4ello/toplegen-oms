import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { ProcurementComparisonService } from './comparison.service';

jest.setTimeout(60_000);

const ITEM_COUNT = 100;
const SUPPLIER_COUNT = 5;
const CELL_COUNT = ITEM_COUNT * SUPPLIER_COUNT;
const MAX_COMPARISON_MS = 5_000;
const describePostgres =
  process.env.U14_COMPARISON_SCALE_PG_TESTS === 'true' &&
  process.env.DATABASE_URL
    ? describe
    : describe.skip;

describePostgres('catalog-scale comparison PostgreSQL contract', () => {
  const tenantId = `u14-comparison-scale-${randomUUID()}`;
  const tenantContext = { getTenantId: () => tenantId };
  const currencies = {
    getCrossRate: jest.fn(async (from: string, to: string) => {
      if (from === to) return 1;
      if (from === 'EUR' && to === 'USD') return 1.08;
      if (from === 'GBP' && to === 'USD') return 1.25;
      return null;
    }),
  };
  let prisma: PrismaService;
  let service: ProcurementComparisonService;
  let groupId: string;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    service = new ProcurementComparisonService(
      prisma,
      tenantContext as never,
      {} as never,
      currencies as never,
    );

    groupId = randomUUID();
    await prisma.procDemandGroup.create({
      data: {
        id: groupId,
        tenantId,
        label: 'U14 bounded comparison fixture',
        status: 'open',
        baseCurrency: 'USD',
      },
    });
    const itemIds = Array.from({ length: ITEM_COUNT }, () => randomUUID());
    await prisma.procDemandGroupItem.createMany({
      data: itemIds.map((id, index) => ({
        id,
        demandGroupId: groupId,
        sku: `U14-SCALE-${String(index + 1).padStart(5, '0')}`,
        description: `U14 scale item ${index + 1}`,
        needQty: index + 1,
        awardedQty: 0,
        uom: 'pcs',
      })),
    });

    const offerIds = Array.from({ length: SUPPLIER_COUNT }, () => randomUUID());
    const supplierCurrencies = ['EUR', 'EUR', 'GBP', 'GBP', 'USD'];
    await prisma.procSupplierOffer.createMany({
      data: offerIds.map((id, index) => ({
        id,
        tenantId,
        offerNo: `U14-SCALE-${index + 1}-${id}`,
        inquiryId: randomUUID(),
        supplierCompanyName: `U14 Scale Supplier ${index + 1}`,
        status: 'reviewed',
        totalAmount: `${supplierCurrencies[index]} 0`,
        currencyCode: supplierCurrencies[index]!,
        leadTimeDays: 10 + index,
        linkedOrderNo: '',
      })),
    });
    await prisma.procSupplierOfferLine.createMany({
      data: offerIds.flatMap((offerId, supplierIndex) =>
        itemIds.map((demandItemId, itemIndex) => ({
          id: randomUUID(),
          offerId,
          demandItemId,
          sku: `U14-SCALE-${String(itemIndex + 1).padStart(5, '0')}`,
          description: `U14 scale item ${itemIndex + 1}`,
          unitPrice: supplierIndex + 1 + itemIndex / 100,
          currency: supplierCurrencies[supplierIndex]!,
          leadDays: 10 + supplierIndex,
          moq: 1,
          multiples: 1,
        })),
      ),
    });
  });

  afterAll(async () => {
    await prisma.procSupplierOfferLine.deleteMany({
      where: { offer: { tenantId } },
    });
    await prisma.procSupplierOffer.deleteMany({ where: { tenantId } });
    await prisma.procDemandGroupItem.deleteMany({ where: { demandGroupId: groupId } });
    await prisma.procDemandGroup.deleteMany({ where: { id: groupId, tenantId } });
    await prisma.$disconnect();
  });

  it(`returns ${ITEM_COUNT} items x ${SUPPLIER_COUNT} suppliers within ${MAX_COMPARISON_MS} ms`, async () => {
    const startedAt = performance.now();
    const matrix = await service.getComparison(groupId);
    const elapsedMs = performance.now() - startedAt;

    const versionRows = await prisma.$queryRaw<Array<{ version: string }>>`
      SELECT version()
    `;
    expect(matrix.items).toHaveLength(ITEM_COUNT);
    expect(matrix.suppliers).toHaveLength(SUPPLIER_COUNT);
    expect(matrix.cells).toHaveLength(CELL_COUNT);
    expect(currencies.getCrossRate).toHaveBeenCalledTimes(2);
    expect(elapsedMs).toBeLessThan(MAX_COMPARISON_MS);
    console.info(
      JSON.stringify({
        postgres: versionRows[0]?.version ?? 'unknown',
        items: ITEM_COUNT,
        suppliers: SUPPLIER_COUNT,
        cells: CELL_COUNT,
        elapsedMs: Number(elapsedMs.toFixed(1)),
        maxMs: MAX_COMPARISON_MS,
      }),
    );
  });
});
