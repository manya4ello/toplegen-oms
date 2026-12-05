/**
 * BUG-168 — offer→purchase-order conversion atomicity.
 *
 * createPurchaseOrderFromOffer persists the new PO and flips the source offer
 * to `selected`. Those are two writes to two aggregates; they must commit in a
 * single DB transaction so a failure of the second never leaves an orphaned PO
 * or an offer that doesn't reflect its selection. In-memory caches are mutated
 * only after the tx commits.
 */

import { ProcurementService } from './procurement.service';
import type { AuthUser } from '../auth/auth.types';

const tenantId = 'tenant-1';
const mockTenantContext = { getTenantId: () => tenantId };
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
const mockHandoffs = { createHandoff: jest.fn().mockResolvedValue(null) };
const mockCompanies = {};

const salesOrderWorkspace = {
  order: { id: 'so-1', orderNo: 'SO-1', status: 'confirmed' },
  lines: [
    {
      id: 'so-line-1',
      requestedText: 'Widget',
      productName: 'Widget',
      procuredQty: 0,
      openQty: 10,
      reservedQty: 0,
      uom: 'pcs',
    },
  ],
};

const mockSalesOrders = {
  listSalesOrders: jest.fn().mockResolvedValue([{ id: 'so-1', orderNo: 'SO-1' }]),
  getSalesOrderWorkspace: jest.fn().mockResolvedValue(salesOrderWorkspace),
};

const actor = { id: 'u', login: 'a', displayName: 'A', tenantId } as unknown as AuthUser;

function makeOffer() {
  return {
    id: 'off-1',
    offerNo: 'OF-1',
    supplierCompanyName: 'Acme',
    linkedOrderNo: 'SO-1',
    totalAmount: 'USD 100.00',
    leadTimeDays: 7,
    currencyCode: 'USD',
    status: 'submitted',
  };
}

function makeService(mockPrisma: unknown) {
  const service = new ProcurementService(
    mockSalesOrders as any,
    mockPrisma as any,
    mockAudit as any,
    mockAlerts as any,
    mockTenantContext as any,
    mockHandoffs as any,
    mockCompanies as any,
  );
  return service;
}

function seedBucket(service: ProcurementService, offer: ReturnType<typeof makeOffer>) {
  (service as any).bucketByTenant.set(
    tenantId,
    Promise.resolve({ inquiries: [], offers: [offer], purchaseOrders: [] }),
  );
}

describe('offer→PO conversion atomicity (BUG-168)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('creates the PO and marks the offer selected (DB disabled → cache only)', async () => {
    const mockPrisma = { connectionEnabled: false, connectIfConfigured: jest.fn() };
    const service = makeService(mockPrisma);
    const offer = makeOffer();
    seedBucket(service, offer);

    const ws = await service.createPurchaseOrderFromOffer('off-1', actor);

    expect(ws.purchaseOrder.poNo).toMatch(/^PO-/);
    const bucket = await (service as any).getBucket();
    expect(bucket.purchaseOrders).toHaveLength(1);
    expect(offer.status).toBe('selected');
  });

  it('rolls back without leaving an orphaned PO when the offer-status write fails', async () => {
    const fakeTx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      procSupplierQualificationScope: { findFirst: jest.fn().mockResolvedValue(null) },
      procPurchaseOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(undefined),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      procSupplierOffer: {
        // Second write in the tx fails → Prisma rolls the whole tx back.
        updateMany: jest.fn().mockRejectedValue(new Error('offer write failed')),
      },
    };
    const mockPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn(),
      procDemandAward: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(fakeTx)),
    };
    const service = makeService(mockPrisma);
    const offer = makeOffer();
    seedBucket(service, offer);

    await expect(service.createPurchaseOrderFromOffer('off-1', actor)).rejects.toThrow(
      'offer write failed',
    );

    const bucket = await (service as any).getBucket();
    expect(bucket.purchaseOrders).toHaveLength(0); // rolled back — no orphan
    expect(offer.status).toBe('submitted'); // cache untouched
  });

  it('rolls back when the offer-status write is a silent no-op (0 rows updated)', async () => {
    const fakeTx = {
      $executeRaw: jest.fn().mockResolvedValue(1),
      procSupplierQualificationScope: { findFirst: jest.fn().mockResolvedValue(null) },
      procPurchaseOrder: {
        findUnique: jest.fn().mockResolvedValue(null),
        create: jest.fn().mockResolvedValue(undefined),
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
      },
      procSupplierOffer: {
        // 0 rows updated — the offer row is missing for this tenant. The tx must
        // roll back rather than commit a PO whose offer was never marked selected.
        updateMany: jest.fn().mockResolvedValue({ count: 0 }),
      },
    };
    const mockPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn(),
      procDemandAward: { findFirst: jest.fn().mockResolvedValue(null) },
      $transaction: jest.fn(async (cb: (tx: unknown) => Promise<unknown>) => cb(fakeTx)),
    };
    const service = makeService(mockPrisma);
    const offer = makeOffer();
    seedBucket(service, offer);

    await expect(service.createPurchaseOrderFromOffer('off-1', actor)).rejects.toThrow(
      /not found for the current tenant/,
    );

    const bucket = await (service as any).getBucket();
    expect(bucket.purchaseOrders).toHaveLength(0);
    expect(offer.status).toBe('submitted');
  });
});
