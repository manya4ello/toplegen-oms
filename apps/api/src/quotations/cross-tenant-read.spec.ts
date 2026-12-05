/**
 * Cross-tenant READ isolation for QuotationsService (BUG-135 Phase B regression gate).
 *
 * Mirrors auth/cross-tenant-read.spec.ts (ClaimsService reference): Phase B
 * replaces the single shared cache array + cachedTenantId with a per-tenant
 * Map<tenantId, Promise<Record[]>>, so a tenant's quotation lookups only ever
 * see its own records — fixing the cross-tenant read leak.
 *
 * Runs in no-DB mode: getQuotations() returns a fresh per-tenant bucket, so a
 * quotation created under tenant-A is absent from tenant-B's bucket.
 */

import { NotFoundException } from '@nestjs/common';
import { QuotationsService } from './quotations.service';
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
const mockPricing = {
  getMinimumMarginPct: () => 10,
  getPricingForLine: jest.fn().mockReturnValue({
    sellingPrice: 100,
    markupPct: 25,
    marginPct: 20,
    belowMinMargin: false,
    appliedRule: null,
  }),
};
const mockRfqs = {
  getRfqWorkspace: jest.fn(),
  registerQuotation: jest.fn().mockResolvedValue(undefined),
};
const mockSalesOrders = { getQuotationWorkspace: jest.fn() };
const mockHandoffs = { createHandoff: jest.fn().mockResolvedValue(null) };
const mockCurrencies = {
  getRateForDate: jest.fn().mockResolvedValue('3.680000'),
};

const actor: AuthUser = {
  id: 'user-1',
  login: 'admin',
  displayName: 'Admin',
  roles: ['admin'],
  permissions: ['quotation.manage'],
  tenantId: 'tenant-a',
} as unknown as AuthUser;

function makeService(prisma: any): QuotationsService {
  return new QuotationsService(
    mockRfqs as any,
    prisma,
    mockSalesOrders as any,
    mockAudit as any,
    mockPricing as any,
    mockAlerts as any,
    mockTenantContext as any,
    mockHandoffs as any,
    mockCurrencies as any,
  );
}

function makeCreateReq() {
  return {
    requesterCompanyName: 'Acme Corp',
    responsibleUser: 'admin',
    lines: [{ requestedText: 'Widget A', quantity: 10, uom: 'pcs', unitPrice: 50 }],
  };
}

describe('Cross-tenant READ isolation — QuotationsService (BUG-135/Phase B)', () => {
  let service: QuotationsService;

  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
    service = makeService(mockPrisma);
  });

  async function seedQuotationForTenantA(): Promise<string> {
    switchTenant('tenant-a');
    const ws = await service.createQuotation(makeCreateReq(), actor);
    return ws.quotation.id;
  }

  it('tenant-B cannot read a quotation created by tenant-A; tenant-A can', async () => {
    const id = await seedQuotationForTenantA();

    switchTenant('tenant-b');
    await expect(service.getQuotationWorkspace(id)).rejects.toThrow(
      NotFoundException,
    );

    switchTenant('tenant-a');
    const found = await service.getQuotationWorkspace(id);
    expect(found.quotation.id).toBe(id);
  });

  it("tenant-B's quotation list does not include tenant-A's quotation", async () => {
    const id = await seedQuotationForTenantA();

    switchTenant('tenant-b');
    const list = await service.listQuotations();
    expect(list.some((q) => q.id === id)).toBe(false);
  });

  it('concurrent cold getQuotations for one tenant share a single bucket', async () => {
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      salesQuotation: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const dbService = makeService(dbPrisma);
    switchTenant('tenant-x');
    const [a, b] = await Promise.all([
      (dbService as any).getQuotations(),
      (dbService as any).getQuotations(),
    ]);
    expect(a).toBe(b);
    expect(dbPrisma.salesQuotation.findMany).toHaveBeenCalledTimes(1);
  });

  it('a failed cold load is dropped, not cached — next call retries', async () => {
    const findMany = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([]);
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      salesQuotation: { findMany },
    };
    const dbService = makeService(dbPrisma);
    switchTenant('tenant-y');
    await expect((dbService as any).getQuotations()).rejects.toThrow('db down');
    await expect((dbService as any).getQuotations()).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
