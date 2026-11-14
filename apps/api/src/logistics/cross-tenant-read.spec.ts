/**
 * Cross-tenant READ isolation for LogisticsService (BUG-135 Phase B regression gate).
 *
 * Mirrors auth/cross-tenant-read.spec.ts (ClaimsService reference): Phase B
 * replaces the single shared cache array + cachedTenantId with a per-tenant
 * Map<tenantId, Promise<ShipmentRecord[]>> (hydrated), so a tenant's shipment
 * lookups only ever see its own records — fixing the cross-tenant read leak.
 */

import { NotFoundException } from '@nestjs/common';
import { LogisticsService } from './logistics.service';

let currentTenantId = 'tenant-a';
const mockTenantContext = { getTenantId: () => currentTenantId };
function switchTenant(id: string) {
  currentTenantId = id;
}

const mockBuilder = {
  hydrateShipmentWorkspace: jest.fn((x: any) => x),
  validateSeedLinks: jest.fn(),
  syncLinkedWorkspaces: jest.fn(),
};
const mockProcurement = {};
const mockSalesOrders = { getCompanyIdForOrder: jest.fn() };
const mockProducts = {};
const mockCompanies = { getCompanyWorkspace: jest.fn() };
const mockInventory = {};
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
const mockMessenger = {};

function makeService(prisma: any): LogisticsService {
  return new LogisticsService(
    mockBuilder as any,
    mockProcurement as any,
    mockSalesOrders as any,
    mockProducts as any,
    mockCompanies as any,
    mockInventory as any,
    prisma,
    mockAudit as any,
    mockAlerts as any,
    mockMessenger as any,
    mockTenantContext as any,
    {} as any,
  );
}

function makeShipmentRecord(id: string): any {
  return {
    shipment: {
      id,
      shipmentNo: `SHP-${id}`,
      status: 'draft',
      routeLabel: 'A → B',
      linkedPurchaseOrderNo: null,
      linkedSalesOrderNo: null,
      trackingRef: '',
      etaDate: null,
    },
    loads: [],
    linkedPurchaseOrder: null,
    linkedSalesOrder: null,
    packaging: [],
    timeline: [],
  };
}

describe('Cross-tenant READ isolation — LogisticsService (BUG-135/Phase B)', () => {
  const noDbPrisma = {
    connectionEnabled: false,
    connectIfConfigured: jest.fn().mockResolvedValue(false),
  };

  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
  });

  it('tenant-B cannot read a shipment seeded for tenant-A; tenant-A can', async () => {
    const service = makeService(noDbPrisma);
    const rec = makeShipmentRecord('shp-a');
    (service as any).shipmentsByTenant.set('tenant-a', Promise.resolve([rec]));

    switchTenant('tenant-b');
    await expect(service.getShipmentWorkspace('shp-a')).rejects.toThrow(
      NotFoundException,
    );

    switchTenant('tenant-a');
    const ws = await service.getShipmentWorkspace('shp-a');
    expect(ws.shipment.id).toBe('shp-a');
  });

  it("tenant-B's shipment list does not include tenant-A's shipment", async () => {
    const service = makeService(noDbPrisma);
    (service as any).shipmentsByTenant.set(
      'tenant-a',
      Promise.resolve([makeShipmentRecord('shp-a')]),
    );

    switchTenant('tenant-b');
    const list = await service.listShipments();
    expect(list.some((s) => s.id === 'shp-a')).toBe(false);
  });

  it('tenant-B cannot mutate (status) a shipment seeded for tenant-A', async () => {
    const service = makeService(noDbPrisma);
    (service as any).shipmentsByTenant.set(
      'tenant-a',
      Promise.resolve([makeShipmentRecord('shp-a')]),
    );

    switchTenant('tenant-b');
    await expect(
      service.updateShipmentStatus(
        'shp-a',
        { status: 'in_transit' } as any,
        { id: 'u', login: 'a', displayName: 'A' } as any,
      ),
    ).rejects.toThrow(NotFoundException);
  });

  it('concurrent cold getShipments for one tenant share a single bucket', async () => {
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      logShipment: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const service = makeService(dbPrisma);
    switchTenant('tenant-x');
    const [a, b] = await Promise.all([
      (service as any).getShipments(),
      (service as any).getShipments(),
    ]);
    expect(a).toBe(b);
    expect(dbPrisma.logShipment.findMany).toHaveBeenCalledTimes(1);
  });

  it('a failed cold load is dropped, not cached — next call retries', async () => {
    const findMany = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([]);
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      logShipment: { findMany },
    };
    const service = makeService(dbPrisma);
    switchTenant('tenant-y');
    await expect((service as any).getShipments()).rejects.toThrow('db down');
    await expect((service as any).getShipments()).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(2);
  });
});
