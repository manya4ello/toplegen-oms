/**
 * Shipment state machine (BUG-149) regression gate.
 *
 * updateShipmentStatus previously assigned an arbitrary string with no
 * validation. Now it validates the transition against SHIPMENT_TRANSITIONS.
 */

import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { LogisticsService } from './logistics.service';
import type { AuthUser } from '../auth/auth.types';

const tenantId = 'tenant-1';
const mockTenantContext = { getTenantId: () => tenantId };
const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};
const mockBuilder = {
  hydrateShipmentWorkspace: jest.fn((x: any) => x),
  syncLinkedWorkspaces: jest.fn(),
};
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
const noop = {};

const actor = { id: 'u', login: 'a', displayName: 'A' } as unknown as AuthUser;

function makeService(): LogisticsService {
  return new LogisticsService(
    mockBuilder as any,
    noop as any, // procurement
    { getCompanyIdForOrder: jest.fn() } as any, // salesOrders
    noop as any, // products
    noop as any, // companies
    noop as any, // inventory
    mockPrisma as any,
    mockAudit as any,
    mockAlerts as any,
    noop as any, // messenger
    mockTenantContext as any,
    noop as any, // outbound email
  );
}

function seedShipment(service: LogisticsService, status: string) {
  const record: any = {
    shipment: {
      id: 'shp-1',
      shipmentNo: 'SHP-2026-0001',
      status,
      routeLabel: 'A → B',
      customsState: null,
      completionSummary: null,
      nextAction: null,
    },
    loads: [],
    linkedPurchaseOrder: null,
    linkedSalesOrder: null,
    packaging: [],
    timeline: [],
  };
  (service as any).shipmentsByTenant.set(tenantId, Promise.resolve([record]));
}

describe('Shipment state machine (BUG-149)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('allows a legal transition (planned → packed)', async () => {
    const service = makeService();
    seedShipment(service, 'planned');
    const ws = await service.updateShipmentStatus('shp-1', { status: 'packed' } as any, actor);
    expect(ws.shipment.status).toBe('packed');
  });

  it('rejects an illegal transition (delivered_to_customer → planned)', async () => {
    const service = makeService();
    seedShipment(service, 'delivered_to_customer');
    await expect(
      service.updateShipmentStatus('shp-1', { status: 'planned' } as any, actor),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects any change out of a closed shipment', async () => {
    const service = makeService();
    seedShipment(service, 'closed');
    await expect(
      service.updateShipmentStatus('shp-1', { status: 'in_transit' } as any, actor),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects an unknown status value', async () => {
    const service = makeService();
    seedShipment(service, 'planned');
    await expect(
      service.updateShipmentStatus('shp-1', { status: 'bogus' } as any, actor),
    ).rejects.toThrow(BadRequestException);
  });

  it('still 404s for an unknown shipment', async () => {
    const service = makeService();
    seedShipment(service, 'planned');
    await expect(
      service.updateShipmentStatus('nope', { status: 'packed' } as any, actor),
    ).rejects.toThrow(NotFoundException);
  });
});

// BUG-139: packaging changes were persisted to a payload that omitted
// packagingJson (so they vanished on restart) AND were fire-and-forget (a
// failed write was silently swallowed).
describe('Packaging persistence (BUG-139)', () => {
  beforeEach(() => jest.clearAllMocks());

  function makeDbService(updateMany: jest.Mock): LogisticsService {
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      $transaction: (run:(tx:unknown)=>unknown) => run({$executeRaw:jest.fn(),logShipment:{findFirst:async()=>({timelineJson:[]}),updateMany}}),
      logShipment: { updateMany },
    };
    return new LogisticsService(
      mockBuilder as any,
      noop as any,
      { getCompanyIdForOrder: jest.fn() } as any,
      noop as any,
      noop as any,
      noop as any,
      dbPrisma as any,
      mockAudit as any,
      mockAlerts as any,
      noop as any,
      mockTenantContext as any,
      noop as any,
    );
  }

  it('addPackagingUnit writes packagingJson in the update payload', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const service = makeDbService(updateMany);
    seedShipment(service, 'planned');

    const ws = await service.addPackagingUnit('shp-1', { type: 'box', label: 'Box 1' }, actor);

    expect(ws.packaging.some((u: any) => u.label === 'Box 1')).toBe(true);
    expect(updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          packagingJson: expect.arrayContaining([
            expect.objectContaining({ label: 'Box 1', type: 'box' }),
          ]),
        }),
      }),
    );
  });

  it('addPackagingUnit propagates a persist failure AND reverts the cache', async () => {
    const updateMany = jest.fn().mockRejectedValue(new Error('db down'));
    const service = makeDbService(updateMany);
    seedShipment(service, 'planned');

    await expect(
      service.addPackagingUnit('shp-1', { type: 'box', label: 'Box 1' }, actor),
    ).rejects.toThrow('db down');

    // The unit must NOT be left in the cache ahead of the DB.
    const rec = await (service as any).getRecordById('shp-1');
    expect(rec.packaging).toHaveLength(0);
  });

  it('addPackagingUnit reverts the cache on a no-op (0-row) write', async () => {
    const updateMany = jest.fn().mockResolvedValue({ count: 0 });
    const service = makeDbService(updateMany);
    seedShipment(service, 'planned');

    await expect(
      service.addPackagingUnit('shp-1', { type: 'box', label: 'Box 1' }, actor),
    ).rejects.toThrow(NotFoundException);

    const rec = await (service as any).getRecordById('shp-1');
    expect(rec.packaging).toHaveLength(0);
  });
});

// The single pairs above left the rest of SHIPMENT_TRANSITIONS unchecked, and a refusal was proved
// only by the exception, not by an unchanged shipment. These cases cover what the code comment and
// status_transition_tables.md §9 agree on: no move back along the pipeline (customs and transit are
// one stage and may alternate), nothing out of 'closed' or 'historical_executed'. Which forward
// jumps are allowed differs between the two and is product finding 58, so it is not pinned here.
const SHIPMENT_STAGES: string[][] = [
  ['planned'], ['packed'], ['dispatched'], ['in_transit', 'in_customs'], ['delivered_to_warehouse'],
  ['partially_delivered_to_customer'], ['delivered_to_customer'], ['closed'],
];
const stageOf = (status: string) => SHIPMENT_STAGES.findIndex((stage) => stage.includes(status));
const ALL_SHIPMENT = [...SHIPMENT_STAGES.flat(), 'historical_executed'];
const backwardShipmentMoves = ALL_SHIPMENT.flatMap((from) => ALL_SHIPMENT
  .filter((to) => to !== from && (from === 'closed' || from === 'historical_executed' || to === 'historical_executed' || stageOf(to) < stageOf(from)))
  .map((to) => [from, to] as const));

describe('Shipment state machine: no way back', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each(backwardShipmentMoves)('refuses %s → %s and leaves the shipment as it was', async (from, to) => {
    const service = makeService();
    seedShipment(service, from);
    // A historical shipment is refused earlier, as read-only.
    await expect(service.updateShipmentStatus('shp-1', { status: to } as any, actor)).rejects.toThrow(from === 'historical_executed' ? ConflictException : BadRequestException);
    const [record] = await (service as any).shipmentsByTenant.get(tenantId);
    expect(record.shipment.status).toBe(from);
    expect(record.timeline).toEqual([]);
    expect(mockAudit.recordEvent).not.toHaveBeenCalled();
  });

  it('covers both terminal states completely', () => {
    expect(backwardShipmentMoves.filter(([from]) => from === 'closed')).toHaveLength(ALL_SHIPMENT.length - 1);
    expect(backwardShipmentMoves.filter(([from]) => from === 'historical_executed')).toHaveLength(ALL_SHIPMENT.length - 1);
  });
});
