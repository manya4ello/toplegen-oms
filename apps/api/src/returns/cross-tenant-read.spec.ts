/**
 * Cross-tenant READ isolation for ReturnsService (BUG-135 Phase B regression gate).
 *
 * Mirrors auth/cross-tenant-read.spec.ts (ClaimsService reference): Phase B
 * replaces the single shared cache array + cachedTenantId with a per-tenant
 * Map<tenantId, Promise<Record[]>>, so a tenant's return lookups only ever see
 * its own records — fixing the cross-tenant read leak.
 *
 * Runs in no-DB mode: getReturns() returns a fresh per-tenant bucket, so a
 * return created under tenant-A is absent from tenant-B's bucket.
 */

import { NotFoundException } from '@nestjs/common';
import { ReturnsService } from './returns.service';
import type { AuthUser } from '../auth/auth.types';
import type { CreateReturnRequest } from './returns.types';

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
// BUG-156: createReturn validates against the linked order. Return a workspace
// with the product delivered in ample quantity so seeding a return succeeds.
const mockSalesOrders = {
  getSalesOrderWorkspace: jest.fn().mockResolvedValue({
    order: { orderNo: 'SO-2026-0001', currencyCode: 'USD' },
    lines: [
      {
        productName: 'Drill X200',
        requestedText: 'Drill X200',
        deliveredQty: 100,
        unitPrice: 'USD 10.00',
        quantity: 100,
      },
    ],
  }),
};

const actor: AuthUser = {
  id: 'user-1',
  tenantId: 'tenant-a',
  login: 'admin',
  displayName: 'Admin',
  permissions: ['sales_order.manage'],
} as unknown as AuthUser;

function makeCreateInput(): CreateReturnRequest {
  return {
    linkedOrderId: 'order-1',
    linkedOrderNo: 'SO-2026-0001',
    customerCompanyName: 'Acme Corp',
    responsibleUser: 'admin',
    lines: [
      { productName: 'Drill X200', quantity: 2, uom: 'pcs', reason: 'defect' },
    ],
  };
}

describe('Cross-tenant READ isolation — ReturnsService (BUG-135/Phase B)', () => {
  let service: ReturnsService;

  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
    service = new ReturnsService(
      mockPrisma as any,
      mockAudit as any,
      mockAlerts as any,
      mockTenantContext as any,
      mockSalesOrders as any,
    );
  });

  async function seedReturnForTenantA(): Promise<string> {
    switchTenant('tenant-a');
    const ws = await service.createReturn(makeCreateInput(), actor);
    return ws.returnRequest.id;
  }

  it('tenant-B cannot read a return created by tenant-A; tenant-A can', async () => {
    const id = await seedReturnForTenantA();

    switchTenant('tenant-b');
    await expect(service.getReturnWorkspace(id)).rejects.toThrow(
      NotFoundException,
    );

    switchTenant('tenant-a');
    const found = await service.getReturnWorkspace(id);
    expect(found.returnRequest.id).toBe(id);
  });

  it("tenant-B's return list does not include tenant-A's return", async () => {
    const id = await seedReturnForTenantA();

    switchTenant('tenant-b');
    const list = await service.listReturns();
    expect(list.some((r) => r.id === id)).toBe(false);
  });

  it('tenant-B cannot mutate (status) a return created by tenant-A', async () => {
    const id = await seedReturnForTenantA();

    switchTenant('tenant-b');
    await expect(
      service.updateReturnStatus(id, 'approved', actor),
    ).rejects.toThrow(NotFoundException);
  });

  // Regression gate for the cold-load race: two concurrent first-access loads for
  // the same tenant must share ONE bucket, or a later load would overwrite a
  // bucket a just-created return was unshifted into. Needs a DB-enabled prisma
  // (async loadFromPrisma) to open the race window.
  it('concurrent cold getReturns for one tenant share a single bucket', async () => {
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      returnRequest: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const dbService = new ReturnsService(
      dbPrisma as any,
      mockAudit as any,
      mockAlerts as any,
      mockTenantContext as any,
      mockSalesOrders as any,
    );
    switchTenant('tenant-x');
    const [a, b] = await Promise.all([
      (dbService as any).getReturns(),
      (dbService as any).getReturns(),
    ]);
    expect(a).toBe(b);
    expect(dbPrisma.returnRequest.findMany).toHaveBeenCalledTimes(1);
  });

  // A failed load must NOT stay cached as a rejected promise: the next call
  // retries instead of failing forever.
  it('a failed cold load is dropped, not cached — next call retries', async () => {
    const findMany = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([]);
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      returnRequest: { findMany },
    };
    const dbService = new ReturnsService(
      dbPrisma as any,
      mockAudit as any,
      mockAlerts as any,
      mockTenantContext as any,
      mockSalesOrders as any,
    );
    switchTenant('tenant-y');
    await expect((dbService as any).getReturns()).rejects.toThrow('db down');
    await expect((dbService as any).getReturns()).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
