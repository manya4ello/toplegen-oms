/**
 * Cross-tenant READ isolation for SalesOrdersService (BUG-135 Phase B regression gate).
 *
 * Mirrors auth/cross-tenant-read.spec.ts (ClaimsService reference): Phase B
 * replaces the single shared cache array + cachedTenantId with a per-tenant
 * Map<tenantId, Promise<Record[]>>, so a tenant's sales-order lookups only ever
 * see its own records — fixing the cross-tenant read leak.
 *
 * Runs in no-DB mode: getSalesOrders() returns a fresh per-tenant bucket, so an
 * order created under tenant-A is absent from tenant-B's bucket.
 */

import { NotFoundException } from '@nestjs/common';
import { SalesOrdersService } from './sales-orders.service';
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
const mockLandedCost = { refreshOrderMargins: jest.fn().mockResolvedValue(undefined) };
const mockQuotations = {
  getQuotationWorkspace: jest.fn(),
  registerSalesOrder: jest.fn().mockResolvedValue(undefined),
};
const mockPortalNotification = {
  notifyOrderStatusChange: jest.fn().mockResolvedValue(undefined),
};
const mockHandoffs = { createHandoff: jest.fn().mockResolvedValue(null) };

const actor: AuthUser = {
  id: 'user-1',
  login: 'admin',
  displayName: 'Admin',
  roles: ['admin'],
  permissions: ['sales_order.manage'],
  tenantId: 'tenant-a',
} as unknown as AuthUser;

function makeService(prisma: any): SalesOrdersService {
  return new SalesOrdersService(
    prisma,
    mockQuotations as any,
    mockAudit as any,
    mockLandedCost as any,
    mockAlerts as any,
    mockTenantContext as any,
    mockPortalNotification as any,
    mockHandoffs as any,
  );
}

function makeDirectInput() {
  return {
    customerCompanyName: 'Acme Corp',
    customerCompanyId: '11111111-1111-4111-8111-111111111111',
    responsibleUser: 'admin',
    responsibleUserId: '22222222-2222-4222-8222-222222222222',
    currencyCode: 'USD',
    paymentTerms: 'Net 30',
    incoterm: 'EXW',
    sourceType: 'manual_commitment' as const,
    sourceReference: 'ACME-PO-1',
    approvalContext: {
      decision: 'not_required' as const,
      reason: 'Standard terms',
    },
    lines: [{ requestedText: 'Widget A', quantity: 10, uom: 'pcs', unitPrice: 50 }],
  };
}

describe('Cross-tenant READ isolation — SalesOrdersService (BUG-135/Phase B)', () => {
  let service: SalesOrdersService;

  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
    service = makeService(mockPrisma);
  });

  async function seedOrderForTenantA(): Promise<string> {
    switchTenant('tenant-a');
    const ws = await service.createDirect(
      makeDirectInput(),
      actor,
      'cross-tenant-read-key',
    );
    return ws.order.id;
  }

  it('tenant-B cannot read an order created by tenant-A; tenant-A can', async () => {
    const id = await seedOrderForTenantA();

    switchTenant('tenant-b');
    await expect(service.getSalesOrderWorkspace(id)).rejects.toThrow(
      NotFoundException,
    );

    switchTenant('tenant-a');
    const found = await service.getSalesOrderWorkspace(id);
    expect(found.order.id).toBe(id);
  });

  it("tenant-B's order list does not include tenant-A's order", async () => {
    const id = await seedOrderForTenantA();

    switchTenant('tenant-b');
    const list = await service.listSalesOrders();
    expect(list.some((o) => o.id === id)).toBe(false);
  });

  it('tenant-B cannot mutate (confirm) an order created by tenant-A', async () => {
    const id = await seedOrderForTenantA();

    switchTenant('tenant-b');
    await expect(service.confirmOrder(id, actor)).rejects.toThrow(
      NotFoundException,
    );
  });

  it('concurrent memory-only reads for one tenant share a single bucket', async () => {
    const [a, b] = await Promise.all([
      (service as any).getSalesOrders(),
      (service as any).getSalesOrders(),
    ]);
    expect(a).toBe(b);
    switchTenant('tenant-b');
    expect(await (service as any).getSalesOrders()).not.toBe(a);
  });

  it('concurrent connected reads take independent snapshots with the requesting tenant filter', async () => {
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      salesOrder: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const dbService = makeService(dbPrisma);
    switchTenant('tenant-x');
    const [a, b] = await Promise.all([
      (dbService as any).getSalesOrders(),
      (dbService as any).getSalesOrders(),
    ]);
    expect(a).toEqual([]);
    expect(b).toEqual([]);
    expect(a).not.toBe(b);
    expect(dbPrisma.salesOrder.findMany).toHaveBeenCalledTimes(2);
    for (const [query] of dbPrisma.salesOrder.findMany.mock.calls) {
      expect(query).toEqual({ where: { tenantId: 'tenant-x' }, orderBy: { orderNo: 'desc' } });
    }
    switchTenant('tenant-z');
    await (dbService as any).getSalesOrders();
    expect(dbPrisma.salesOrder.findMany).toHaveBeenLastCalledWith({
      where: { tenantId: 'tenant-z' }, orderBy: { orderNo: 'desc' },
    });
  });

  it('a failed cold load is dropped, not cached — next call retries', async () => {
    const findMany = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([]);
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      salesOrder: { findMany },
    };
    const dbService = makeService(dbPrisma);
    switchTenant('tenant-y');
    await expect((dbService as any).getSalesOrders()).rejects.toThrow('db down');
    await expect((dbService as any).getSalesOrders()).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
