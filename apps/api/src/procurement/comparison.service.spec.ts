/**
 * Unit tests for ProcurementComparisonService (FEAT-088).
 *
 * The service talks to Prisma; we use a hand-rolled in-memory fake of just
 * the bits the service touches (procDemandGroup, procDemandGroupItem,
 * procSupplierOfferLine, procSupplierOffer, $transaction). This keeps the
 * tests fast and free of a real DB while still exercising the validation
 * + audit paths end-to-end.
 */

import {
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { ProcurementComparisonService } from './comparison.service';
import type { AuthUser } from '../auth/auth.types';

interface DemandGroupRow {
  id: string;
  tenantId: string;
  label: string;
  status: string;
  baseCurrency: string;
  deadlineAt: Date | null;
  notes: string | null;
  sourceRfqIdsJson: unknown;
  sourceOrderLineIdsJson: unknown;
  awardedAt: Date | null;
  createdAt: Date;
}

interface DemandItemRow {
  id: string;
  demandGroupId: string;
  productId: string | null;
  sku: string | null;
  description: string;
  needQty: number;
  awardedQty: number;
  uom: string;
  dueDate: Date | null;
  sourceType: string | null;
  sourceId: string | null;
  createdAt: Date;
}

interface OfferLineRow {
  id: string;
  offerId: string;
  demandItemId: string | null;
  productId: string | null;
  sku: string | null;
  description: string | null;
  unitPrice: number;
  currency: string;
  unitPriceBase: number | null;
  leadDays: number | null;
  moq: number | null;
  multiples: number | null;
  validUntil: Date | null;
  alternativeProductId: string | null;
}

interface OfferRow {
  id: string;
  tenantId: string;
  offerNo: string;
  inquiryId: string;
  supplierCompanyName: string;
  status: string;
  totalAmount: string;
  currencyCode: string;
  leadTimeDays: number;
  validUntil: Date | null;
  linkedOrderNo: string;
  createdAt: Date;
}

interface PurchaseOrderRow {
  id: string;
  tenantId: string;
  poNo: string;
  status: string;
  supplierCompanyName: string;
  responsibleUser: string;
  linkedOrderNo: string;
  totalAmount: string;
  etaDate: string;
  paymentTerms: string;
  incoterm: string;
  nextAction: string;
  sourceOfferId: string;
  linesJson: unknown;
  linkedSalesOrderJson: unknown;
  sourceOfferJson: unknown;
  linkedShipmentsJson: unknown;
  timelineJson: unknown;
  createdAt: Date;
}

function makeFakePrisma() {
  const groups: DemandGroupRow[] = [];
  const items: DemandItemRow[] = [];
  const offerLines: OfferLineRow[] = [];
  const offers: OfferRow[] = [];
  const purchaseOrders: PurchaseOrderRow[] = [];

  let idCounter = 1;
  const newId = () => `id-${idCounter++}`;

  const procDemandGroupItem = {
    findMany: jest.fn(async (args: { where: { demandGroupId: string } }) =>
      items.filter((i) => i.demandGroupId === args.where.demandGroupId),
    ),
    update: jest.fn(async (args: {
      where: { id: string };
      data: { awardedQty?: { increment?: number } };
    }) => {
      const item = items.find((i) => i.id === args.where.id);
      if (!item) throw new Error(`Item ${args.where.id} not found`);
      if (args.data.awardedQty?.increment !== undefined) {
        item.awardedQty += args.data.awardedQty.increment;
      }
      return item;
    }),
  };

  const procDemandGroup = {
    create: jest.fn(async (args: {
      data: {
        tenantId: string;
        label: string;
        status: string;
        baseCurrency: string;
        deadlineAt: Date | null;
        notes: string | null;
        sourceRfqIdsJson: unknown;
        sourceOrderLineIdsJson: unknown;
        items: { create: Array<Omit<DemandItemRow, 'id' | 'demandGroupId' | 'createdAt' | 'awardedQty'>> };
      };
    }) => {
      const group: DemandGroupRow = {
        id: newId(),
        tenantId: args.data.tenantId,
        label: args.data.label,
        status: args.data.status,
        baseCurrency: args.data.baseCurrency,
        deadlineAt: args.data.deadlineAt,
        notes: args.data.notes,
        sourceRfqIdsJson: args.data.sourceRfqIdsJson,
        sourceOrderLineIdsJson: args.data.sourceOrderLineIdsJson,
        awardedAt: null,
        createdAt: new Date(),
      };
      groups.push(group);
      for (const itemInput of args.data.items.create) {
        items.push({
          id: newId(),
          demandGroupId: group.id,
          productId: itemInput.productId ?? null,
          sku: itemInput.sku ?? null,
          description: itemInput.description,
          needQty: itemInput.needQty,
          awardedQty: 0,
          uom: itemInput.uom,
          dueDate: itemInput.dueDate ?? null,
          sourceType: itemInput.sourceType ?? null,
          sourceId: itemInput.sourceId ?? null,
          createdAt: new Date(),
        });
      }
      return group;
    }),
    findFirst: jest.fn(async (args: {
      where: { id: string; tenantId: string };
      include?: { items?: unknown };
    }) => {
      const group = groups.find(
        (g) => g.id === args.where.id && g.tenantId === args.where.tenantId,
      );
      if (!group) return null;
      if (args.include?.items) {
        return { ...group, items: items.filter((i) => i.demandGroupId === group.id) };
      }
      return group;
    }),
    findUnique: jest.fn(async (args: { where: { id: string } }) =>
      groups.find((g) => g.id === args.where.id) ?? null,
    ),
    findMany: jest.fn(async (args: {
      where: { tenantId: string };
      orderBy?: unknown;
      include?: { _count?: { select?: { items?: boolean } } };
    }) => {
      const matching = groups.filter((g) => g.tenantId === args.where.tenantId);
      if (args.include?._count?.select?.items) {
        return matching.map((g) => ({
          ...g,
          _count: {
            items: items.filter((i) => i.demandGroupId === g.id).length,
          },
        }));
      }
      return matching;
    }),
    update: jest.fn(async (args: {
      where: { id: string };
      data: Partial<DemandGroupRow>;
    }) => {
      const group = groups.find((g) => g.id === args.where.id);
      if (!group) throw new Error(`Group ${args.where.id} not found`);
      Object.assign(group, args.data);
      return group;
    }),
  };

  const procSupplierOfferLine = {
    // The service calls findMany with two shapes: getComparison passes only
    // demandItemId; award() passes both offerId and demandItemId so it can
    // validate validUntil per (offer × item) pair.
    findMany: jest.fn(async (args: {
      where: {
        demandItemId?: { in: string[] };
        offerId?: { in: string[] };
      };
    }) =>
      offerLines.filter((l) => {
        if (l.demandItemId === null) return false;
        if (args.where.demandItemId && !args.where.demandItemId.in.includes(l.demandItemId)) {
          return false;
        }
        if (args.where.offerId && !args.where.offerId.in.includes(l.offerId)) {
          return false;
        }
        return true;
      }),
    ),
  };

  const procSupplierOffer = {
    findMany: jest.fn(async (args: {
      where: { id?: { in: string[] }; tenantId?: string };
    }) =>
      offers.filter((o) => {
        if (args.where.tenantId && o.tenantId !== args.where.tenantId) return false;
        if (args.where.id && !args.where.id.in.includes(o.id)) return false;
        return true;
      }),
    ),
  };

  const procPurchaseOrder = {
    create: jest.fn(async (args: { data: Omit<PurchaseOrderRow, 'createdAt'> }) => {
      const row: PurchaseOrderRow = { ...args.data, createdAt: new Date() };
      purchaseOrders.push(row);
      return row;
    }),
    count: jest.fn(async (args: { where: { tenantId: string } }) =>
      purchaseOrders.filter((p) => p.tenantId === args.where.tenantId).length,
    ),
    // BUG-138: fan-out now seeds the poNo sequence from the max existing suffix
    // (findMany) instead of count().
    findMany: jest.fn(async (args: {
      where: { tenantId: string; poNo?: { startsWith?: string } };
      select?: { poNo: true };
    }) =>
      purchaseOrders
        .filter(
          (p) =>
            p.tenantId === args.where.tenantId &&
            (args.where.poNo?.startsWith
              ? p.poNo.startsWith(args.where.poNo.startsWith)
              : true),
        )
        .map((p) => ({ poNo: p.poNo })),
    ),
  };

  return {
    connectionEnabled: true,
    procDemandGroup,
    procDemandGroupItem,
    procSupplierOfferLine,
    procSupplierOffer,
    procPurchaseOrder,
    // Lightweight $transaction that runs the callback against `this`
    // — we don't need real transaction semantics for unit tests.
    $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => {
      return cb({ procDemandGroupItem, procDemandGroup });
    }),
    // Test helpers — not on the real Prisma client
    _seed: { groups, items, offerLines, offers, purchaseOrders },
  };
}

const tenantContext = { getTenantId: () => 'tenant-A' };
const auditService = { recordEvent: jest.fn().mockResolvedValue(undefined) };
/**
 * Fake CurrenciesService — mirrors `convertCross` semantics with a small
 * static rate table. We only use what ProcurementComparisonService calls,
 * so missing methods are intentional.
 */
function makeFakeCurrencies(rates: Record<string, number> = {}) {
  return {
    getCrossRate: jest.fn(async (from: string, to: string) => {
      if (from === to) return 1;
      const fromRate = from === 'ILS' ? 1 : rates[from];
      const toRate = to === 'ILS' ? 1 : rates[to];
      if (fromRate === undefined || toRate === undefined || toRate === 0) return null;
      return fromRate / toRate;
    }),
    convertCross: jest.fn(async (amount: number, from: string, to: string) => {
      if (from === to) return amount;
      const fromRate = from === 'ILS' ? 1 : rates[from];
      const toRate = to === 'ILS' ? 1 : rates[to];
      if (fromRate === undefined || toRate === undefined || toRate === 0) return null;
      return parseFloat(((amount * fromRate) / toRate).toFixed(2));
    }),
  };
}
const actor: AuthUser = {
  id: 'user-1',
  tenantId: 'tenant-A',
  login: 'alice',
  displayName: 'Alice',
  roles: ['purchaser'],
  permissions: [],
};

describe('ProcurementComparisonService', () => {
  let prisma: ReturnType<typeof makeFakePrisma>;
  let currencies: ReturnType<typeof makeFakeCurrencies>;
  let service: ProcurementComparisonService;

  beforeEach(() => {
    jest.clearAllMocks();
    prisma = makeFakePrisma();
    // USD = 3.7 ILS, EUR = 4.0 ILS, GBP = 4.6 ILS — round numbers so the
    // arithmetic in tests is easy to verify by hand.
    currencies = makeFakeCurrencies({ USD: 3.7, EUR: 4.0, GBP: 4.6 });
    service = new ProcurementComparisonService(
      prisma as never,
      tenantContext as never,
      auditService as never,
      currencies as never,
    );
  });

  describe('createDemandGroup', () => {
    it('creates a group with items in a single transaction', async () => {
      const summary = await service.createDemandGroup(
        {
          label: 'Q4 sourcing',
          baseCurrency: 'EUR',
          items: [
            { description: 'Drill bits 5mm', needQty: 100, uom: 'pcs' },
            { description: 'Drill bits 8mm', needQty: 50, uom: 'pcs' },
          ],
        },
        actor,
      );
      expect(summary.label).toBe('Q4 sourcing');
      expect(summary.status).toBe('open');
      expect(summary.baseCurrency).toBe('EUR');
      expect(prisma._seed.items).toHaveLength(2);
      expect(auditService.recordEvent).toHaveBeenCalledWith(
        expect.objectContaining({ action: 'procurement.demand_group_created' }),
      );
    });

    it('rejects empty label', async () => {
      await expect(
        service.createDemandGroup({ label: '   ', items: [{ description: 'x', needQty: 1, uom: 'pcs' }] }, actor),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects empty items array', async () => {
      await expect(
        service.createDemandGroup({ label: 'X', items: [] }, actor),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects items with non-positive qty', async () => {
      await expect(
        service.createDemandGroup(
          { label: 'X', items: [{ description: 'd', needQty: 0, uom: 'pcs' }] },
          actor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects items missing description', async () => {
      await expect(
        service.createDemandGroup(
          { label: 'X', items: [{ description: '   ', needQty: 1, uom: 'pcs' }] },
          actor,
        ),
      ).rejects.toBeInstanceOf(BadRequestException);
    });

    it('rejects copying authoritative sales-order demand into a second group', async () => {
      await expect(
        service.createDemandGroup(
          {
            label: 'Duplicate order demand',
            items: [
              {
                description: 'Order line',
                needQty: 1,
                uom: 'pcs',
                sourceType: 'sales_order_line',
                sourceId: '00000000-0000-4000-8000-000000000001',
              },
            ],
          },
          actor,
        ),
      ).rejects.toThrow(/existing comparison/i);
    });

    it('rejects header-only sales-order lineage without creating a duplicate group', async () => {
      await expect(
        service.createDemandGroup(
          {
            label: 'Duplicate order demand from header lineage',
            sourceOrderLineIds: ['00000000-0000-4000-8000-000000000001'],
            items: [
              {
                description: 'Order line without item source metadata',
                needQty: 1,
                uom: 'pcs',
              },
            ],
          },
          actor,
        ),
      ).rejects.toThrow(/existing comparison/i);

      expect(prisma.procDemandGroup.create).not.toHaveBeenCalled();
      expect(prisma._seed.groups).toHaveLength(0);
      expect(prisma._seed.items).toHaveLength(0);
    });

    it('rejects duplicate non-null provenance before creating the group', async () => {
      const sourceId = '00000000-0000-4000-8000-000000000002';

      await expect(
        service.createDemandGroup(
          {
            label: 'Duplicate RFQ lineage',
            items: [
              {
                description: 'First sourced line',
                needQty: 1,
                uom: 'pcs',
                sourceType: 'rfq_line',
                sourceId,
              },
              {
                description: 'Repeated sourced line',
                needQty: 2,
                uom: 'pcs',
                sourceType: 'rfq_line',
                sourceId,
              },
            ],
          },
          actor,
        ),
      ).rejects.toThrow(/duplicate demand item provenance/i);

      expect(prisma.procDemandGroup.create).not.toHaveBeenCalled();
      expect(prisma._seed.groups).toHaveLength(0);
      expect(prisma._seed.items).toHaveLength(0);
    });
  });

  describe('getComparison', () => {
    it('returns the matrix with sparse cells (some pairs have no offer)', async () => {
      const summary = await service.createDemandGroup(
        {
          label: 'Test',
          items: [
            { description: 'Item A', needQty: 10, uom: 'pcs' },
            { description: 'Item B', needQty: 5, uom: 'pcs' },
          ],
        },
        actor,
      );
      const items = prisma._seed.items.filter((i) => i.demandGroupId === summary.id);

      // Seed two offers from different suppliers; only supplier 1 bid on item B.
      prisma._seed.offers.push({
        id: 'offer-1', tenantId: 'tenant-A', offerNo: 'OF-1',
        inquiryId: 'inq-1', supplierCompanyName: 'Acme Tools',
        status: 'received', totalAmount: 'USD 0', currencyCode: 'USD',
        leadTimeDays: 14, validUntil: null, linkedOrderNo: '',
        createdAt: new Date(),
      });
      prisma._seed.offers.push({
        id: 'offer-2', tenantId: 'tenant-A', offerNo: 'OF-2',
        inquiryId: 'inq-2', supplierCompanyName: 'Beta Supply',
        status: 'received', totalAmount: 'USD 0', currencyCode: 'USD',
        leadTimeDays: 21, validUntil: null, linkedOrderNo: '',
        createdAt: new Date(),
      });
      prisma._seed.offerLines.push({
        id: 'line-1', offerId: 'offer-1', demandItemId: items[0]!.id,
        productId: null, sku: null, description: null,
        unitPrice: 12.5, currency: 'USD', unitPriceBase: null,
        leadDays: 14, moq: null, multiples: null, validUntil: null, alternativeProductId: null,
      });
      prisma._seed.offerLines.push({
        id: 'line-2', offerId: 'offer-1', demandItemId: items[1]!.id,
        productId: null, sku: null, description: null,
        unitPrice: 30, currency: 'USD', unitPriceBase: null,
        leadDays: 14, moq: null, multiples: null, validUntil: null, alternativeProductId: null,
      });
      prisma._seed.offerLines.push({
        id: 'line-3', offerId: 'offer-2', demandItemId: items[0]!.id,
        productId: null, sku: null, description: null,
        unitPrice: 11, currency: 'USD', unitPriceBase: null,
        leadDays: 21, moq: null, multiples: null, validUntil: null, alternativeProductId: null,
      });

      const matrix = await service.getComparison(summary.id);
      expect(matrix.items).toHaveLength(2);
      expect(matrix.suppliers).toHaveLength(2);
      // Sparse: only 3 cells (Beta didn't bid on item B).
      expect(matrix.cells).toHaveLength(3);
      // Total per supplier = sum(unitPrice × itemQty).
      const acme = matrix.suppliers.find((s) => s.name === 'Acme Tools');
      expect(acme?.totalOffer).toBe('275.00'); // 12.5*10 + 30*5
      const beta = matrix.suppliers.find((s) => s.name === 'Beta Supply');
      expect(beta?.totalOffer).toBe('110.00'); // 11*10
    });

    it('throws NotFound for an unknown demand group', async () => {
      await expect(service.getComparison('does-not-exist')).rejects.toBeInstanceOf(
        NotFoundException,
      );
    });

    it('populates unitPriceBase via FX conversion for cross-currency cells', async () => {
      // Group is USD-base; one offer is EUR (cross-rate via ILS) and one is
      // USD (identity). With EUR=4.0 ILS and USD=3.7 ILS, 1 EUR = 4.0/3.7
      // USD ≈ 1.08108108. So 100 EUR ≈ 108.11 USD.
      const summary = await service.createDemandGroup(
        {
          label: 'FX',
          baseCurrency: 'USD',
          items: [{ description: 'Widget', needQty: 5, uom: 'pcs' }],
        },
        actor,
      );
      const it0 = prisma._seed.items.find((i) => i.demandGroupId === summary.id)!;
      prisma._seed.offers.push({
        id: 'offer-eur', tenantId: 'tenant-A', offerNo: 'OF-EUR',
        inquiryId: 'inq-1', supplierCompanyName: 'Euro Co',
        status: 'received', totalAmount: 'EUR 0', currencyCode: 'EUR',
        leadTimeDays: 14, validUntil: null, linkedOrderNo: '', createdAt: new Date(),
      });
      prisma._seed.offers.push({
        id: 'offer-usd', tenantId: 'tenant-A', offerNo: 'OF-USD',
        inquiryId: 'inq-2', supplierCompanyName: 'US Co',
        status: 'received', totalAmount: 'USD 0', currencyCode: 'USD',
        leadTimeDays: 7, validUntil: null, linkedOrderNo: '', createdAt: new Date(),
      });
      prisma._seed.offerLines.push({
        id: 'line-eur', offerId: 'offer-eur', demandItemId: it0.id,
        productId: null, sku: null, description: null,
        unitPrice: 100, currency: 'EUR', unitPriceBase: null,
        leadDays: 14, moq: null, multiples: null, validUntil: null, alternativeProductId: null,
      });
      prisma._seed.offerLines.push({
        id: 'line-usd', offerId: 'offer-usd', demandItemId: it0.id,
        productId: null, sku: null, description: null,
        unitPrice: 110, currency: 'USD', unitPriceBase: null,
        leadDays: 7, moq: null, multiples: null, validUntil: null, alternativeProductId: null,
      });

      const matrix = await service.getComparison(summary.id);
      const eurCell = matrix.cells.find((c) => c.offerId === 'offer-eur');
      const usdCell = matrix.cells.find((c) => c.offerId === 'offer-usd');
      // Same-currency identity — no FX call needed.
      expect(usdCell?.unitPriceBase).toBe(110);
      // Cross-currency: 100 EUR × (4.0 / 3.7) ≈ 108.11 USD.
      expect(eurCell?.unitPriceBase).toBeCloseTo(108.11, 2);
    });

    it('leaves unitPriceBase null when FX rate is missing', async () => {
      const summary = await service.createDemandGroup(
        {
          label: 'FX-missing',
          baseCurrency: 'USD',
          items: [{ description: 'Widget', needQty: 1, uom: 'pcs' }],
        },
        actor,
      );
      const it0 = prisma._seed.items.find((i) => i.demandGroupId === summary.id)!;
      prisma._seed.offers.push({
        id: 'offer-jpy', tenantId: 'tenant-A', offerNo: 'OF-JPY',
        inquiryId: 'inq-1', supplierCompanyName: 'JP Co',
        status: 'received', totalAmount: 'JPY 0', currencyCode: 'JPY',
        leadTimeDays: 30, validUntil: null, linkedOrderNo: '', createdAt: new Date(),
      });
      prisma._seed.offerLines.push({
        id: 'line-jpy', offerId: 'offer-jpy', demandItemId: it0.id,
        productId: null, sku: null, description: null,
        unitPrice: 5000, currency: 'JPY', unitPriceBase: null,
        leadDays: 30, moq: null, multiples: null, validUntil: null, alternativeProductId: null,
      });
      const matrix = await service.getComparison(summary.id);
      // JPY isn't in the fake rate table → convertCross returns null →
      // we fall back to the persisted DB value (also null here).
      expect(matrix.cells[0]?.unitPriceBase).toBeNull();
    });

    it('builds a bounded 100 x 5 matrix without repeated scans or per-cell FX lookups', async () => {
      const summary = await service.createDemandGroup(
        {
          label: 'Catalog-scale comparison',
          baseCurrency: 'USD',
          items: Array.from({ length: 100 }, (_, index) => ({
            description: `Item ${index + 1}`,
            needQty: index + 1,
            uom: 'pcs',
          })),
        },
        actor,
      );
      const demandItems = prisma._seed.items.filter(
        (item) => item.demandGroupId === summary.id,
      );
      const currenciesBySupplier = ['EUR', 'EUR', 'GBP', 'GBP', 'USD'];

      currenciesBySupplier.forEach((currency, supplierIndex) => {
        const offerId = `scale-offer-${supplierIndex + 1}`;
        prisma._seed.offers.push({
          id: offerId,
          tenantId: 'tenant-A',
          offerNo: `OF-SCALE-${supplierIndex + 1}`,
          inquiryId: `inq-scale-${supplierIndex + 1}`,
          supplierCompanyName: `Scale Supplier ${supplierIndex + 1}`,
          status: 'reviewed',
          totalAmount: `${currency} 0`,
          currencyCode: currency,
          leadTimeDays: 10 + supplierIndex,
          validUntil: null,
          linkedOrderNo: '',
          createdAt: new Date(),
        });
        demandItems.forEach((item, itemIndex) => {
          prisma._seed.offerLines.push({
            id: `scale-line-${supplierIndex + 1}-${itemIndex + 1}`,
            offerId,
            demandItemId: item.id,
            productId: null,
            sku: `SKU-${itemIndex + 1}`,
            description: null,
            unitPrice: supplierIndex + 1 + itemIndex / 100,
            currency,
            unitPriceBase: null,
            leadDays: 10 + supplierIndex,
            moq: null,
            multiples: null,
            validUntil: null,
            alternativeProductId: null,
          });
        });
      });

      const matrix = await service.getComparison(summary.id);

      expect(matrix.items).toHaveLength(100);
      expect(matrix.suppliers).toHaveLength(5);
      expect(matrix.cells).toHaveLength(500);
      expect(currencies.getCrossRate).toHaveBeenCalledTimes(2);
      expect(currencies.getCrossRate).toHaveBeenCalledWith('EUR', 'USD');
      expect(currencies.getCrossRate).toHaveBeenCalledWith('GBP', 'USD');
    });
  });

  describe('listDemandGroups', () => {
    it('returns empty list when there are no groups', async () => {
      const result = await service.listDemandGroups();
      expect(result.items).toEqual([]);
    });

    it('returns groups with denormalised item count', async () => {
      await service.createDemandGroup(
        { label: 'Group A', items: [{ description: 'A', needQty: 1, uom: 'pcs' }] },
        actor,
      );
      await service.createDemandGroup(
        {
          label: 'Group B',
          items: [
            { description: 'B1', needQty: 1, uom: 'pcs' },
            { description: 'B2', needQty: 1, uom: 'pcs' },
            { description: 'B3', needQty: 1, uom: 'pcs' },
          ],
        },
        actor,
      );
      const result = await service.listDemandGroups();
      expect(result.items).toHaveLength(2);
      const a = result.items.find((g) => g.label === 'Group A');
      const b = result.items.find((g) => g.label === 'Group B');
      expect(a?.itemCount).toBe(1);
      expect(b?.itemCount).toBe(3);
    });

    it('only returns groups for the current tenant', async () => {
      // Seed a group from another tenant directly into the fake DB.
      prisma._seed.groups.push({
        id: 'other-tenant-group',
        tenantId: 'tenant-B',
        label: 'Other tenant group',
        status: 'open',
        baseCurrency: 'USD',
        deadlineAt: null,
        notes: null,
        sourceRfqIdsJson: [],
        sourceOrderLineIdsJson: [],
        awardedAt: null,
        createdAt: new Date(),
      });
      await service.createDemandGroup(
        { label: 'Mine', items: [{ description: 'X', needQty: 1, uom: 'pcs' }] },
        actor,
      );
      const result = await service.listDemandGroups();
      expect(result.items.map((g) => g.label)).toEqual(['Mine']);
    });
  });

});
