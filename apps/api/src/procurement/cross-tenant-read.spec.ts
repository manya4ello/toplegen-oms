/**
 * Cross-tenant READ isolation for ProcurementService (BUG-135 Phase B regression gate).
 *
 * Mirrors auth/cross-tenant-read.spec.ts (ClaimsService reference): Phase B
 * replaces the three startup-loaded shared arrays (inquiries/offers/
 * purchaseOrders) — which were NEVER reloaded per tenant, so every tenant saw the
 * startup tenant's data — with a single per-tenant Map<tenantId,
 * Promise<ProcurementBucket>>. A tenant's lookups only ever see its own records.
 *
 * Runs in no-DB mode: getBucket() returns a fresh per-tenant bucket, so an
 * inquiry created under tenant-A is absent from tenant-B's bucket.
 */

import { NotFoundException } from '@nestjs/common';
import { ProcurementService } from './procurement.service';
import type { AuthUser } from '../auth/auth.types';

let currentTenantId = 'tenant-a';
const mockTenantContext = { getTenantId: () => currentTenantId };
function switchTenant(id: string) {
  currentTenantId = id;
}

const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
const mockSalesOrders = {
  listSalesOrders: jest.fn().mockResolvedValue([]),
  getSalesOrderWorkspace: jest.fn(),
};
const mockHandoffs = { createHandoff: jest.fn().mockResolvedValue(null) };
const mockCompanies = { getCompanyWorkspace: jest.fn() };

const actor: AuthUser = {
  id: 'user-1',
  login: 'admin',
  displayName: 'Admin',
  permissions: ['purchase_order.manage'],
  tenantId: 'tenant-a',
} as unknown as AuthUser;

function makeService(prisma: any): ProcurementService {
  return new ProcurementService(
    mockSalesOrders as any,
    prisma,
    mockAudit as any,
    mockAlerts as any,
    mockTenantContext as any,
    mockHandoffs as any,
    mockCompanies as any,
  );
}

describe('Cross-tenant READ isolation — ProcurementService (BUG-135/Phase B)', () => {
  let service: ProcurementService;

  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
    service = makeService(mockPrisma);
  });

  async function seedInquiryForTenantA(): Promise<string> {
    switchTenant('tenant-a');
    const inq = await service.createInquiry(
      { supplierCompanyName: 'Acme Tools', responsibleUser: 'admin' },
      actor,
    );
    return inq.id;
  }

  it("tenant-B's procurement workspace does not include tenant-A's inquiry", async () => {
    const id = await seedInquiryForTenantA();

    switchTenant('tenant-a');
    const aWs = await service.getProcurementWorkspace();
    expect(aWs.supplierInquiries.some((i) => i.id === id)).toBe(true);

    switchTenant('tenant-b');
    const bWs = await service.getProcurementWorkspace();
    expect(bWs.supplierInquiries.some((i) => i.id === id)).toBe(false);
  });

  it("tenant-B cannot read a PO/offer created by tenant-A (separate buckets)", async () => {
    switchTenant('tenant-a');
    const offer = await service.createSupplierOffer(
      {
        supplierCompanyName: 'Acme Tools',
        totalAmount: 1000,
        currencyCode: 'USD',
        leadTimeDays: 14,
      },
      actor,
    );

    // Acting as a real tenant-B user: with tenant-A's actor the actor/tenant mismatch check threw
    // first, so the test passed even when both tenants shared one bucket.
    switchTenant('tenant-b');
    const tenantBActor = { ...actor, tenantId: 'tenant-b' } as AuthUser;
    await expect(
      service.updateOfferStatus(offer.id, { status: 'selected' } as any, tenantBActor),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('concurrent cold getBucket for one tenant share a single bucket', async () => {
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      procSupplierInquiry: { findMany: jest.fn().mockResolvedValue([]) },
      procSupplierOffer: { findMany: jest.fn().mockResolvedValue([]) },
      procPurchaseOrder: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const dbService = makeService(dbPrisma);
    switchTenant('tenant-x');
    const [a, b] = await Promise.all([
      (dbService as any).getBucket(),
      (dbService as any).getBucket(),
    ]);
    expect(a).toBe(b);
    expect(dbPrisma.procSupplierInquiry.findMany).toHaveBeenCalledTimes(1);
  });

  it('a failed cold load is dropped, not cached — next call retries', async () => {
    const inqFindMany = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([]);
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      procSupplierInquiry: { findMany: inqFindMany },
      procSupplierOffer: { findMany: jest.fn().mockResolvedValue([]) },
      procPurchaseOrder: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const dbService = makeService(dbPrisma);
    switchTenant('tenant-y');
    await expect((dbService as any).getBucket()).rejects.toThrow('db down');
    const bucket = await (dbService as any).getBucket();
    expect(bucket.inquiries).toEqual([]);
    expect(inqFindMany).toHaveBeenCalledTimes(2);
  });
});
