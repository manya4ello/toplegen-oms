/**
 * Purchase-order state machine (BUG-149) regression gate.
 *
 * updatePurchaseOrderStatus previously validated only that the new value was a
 * known status, allowing illegal jumps (received→draft, closed→sent). Now it
 * validates the TRANSITION against PO_TRANSITIONS.
 */

import { BadRequestException, ForbiddenException } from '@nestjs/common';
import { ProcurementService } from './procurement.service';
import type { AuthUser } from '../auth/auth.types';

const tenantId = 'tenant-1';
const mockTenantContext = { getTenantId: () => tenantId };
const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};
const mockAudit = {
  recordEvent: jest.fn().mockResolvedValue(undefined),
  recordEventDurably: jest.fn(),
};
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
const mockSalesOrders = {};
const mockHandoffs = { createHandoff: jest.fn().mockResolvedValue(null) };
const mockCompanies = {};

const actor: AuthUser = {
  id: 'u', tenantId, login: 'a', displayName: 'A',
  roles: ['buyer'], permissions: ['purchase_order.write'],
};

function makeService(prisma: { connectionEnabled: boolean } = mockPrisma): ProcurementService {
  return new ProcurementService(
    mockSalesOrders as any,
    prisma as any,
    mockAudit as any,
    mockAlerts as any,
    mockTenantContext as any,
    mockHandoffs as any,
    mockCompanies as any,
  );
}

function seedPo(service: ProcurementService, status: string) {
  const record: any = {
    purchaseOrder: {
      id: 'po-1',
      poNo: 'PO-2026-0001',
      status,
      supplierCompanyName: 'Acme',
      responsibleUser: 'A',
      linkedOrderNo: 'SO-1',
      totalAmount: 'USD 100.00',
      etaDate: null,
      nextAction: '',
    },
    lines: [],
    linkedSalesOrder: null,
    sourceOffer: { id: 'off-1' },
    linkedShipments: [],
    timeline: [],
  };
  (service as any).bucketByTenant.set(
    tenantId,
    Promise.resolve({ inquiries: [], offers: [], purchaseOrders: [record] }),
  );
  return record;
}

function makeDatabaseFixture() {
  const tx = {
    $executeRaw: jest.fn(),
    procPurchaseOrder: {
      findFirst: jest.fn().mockResolvedValue({
        id: 'po-1', tenantId, status: 'received', sourceDemandGroupId: null,
      }),
      update: jest.fn(),
    },
    procSupplierQualificationScope: { findFirst: jest.fn().mockResolvedValue(null) },
  };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn(async (callback: (value: typeof tx) => unknown) => callback(tx)),
  };
  return { tx, service: makeService(prisma) };
}

describe('Purchase-order state machine (BUG-149)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('allows a legal transition (draft → sent)', async () => {
    const service = makeService();
    seedPo(service, 'draft');
    const ws = await service.updatePurchaseOrderStatus('po-1', 'sent', actor);
    expect(ws.purchaseOrder.status).toBe('sent');
  });

  it('rejects an illegal transition (received → draft)', async () => {
    const service = makeService();
    seedPo(service, 'received');
    await expect(
      service.updatePurchaseOrderStatus('po-1', 'draft', actor),
    ).rejects.toThrow(BadRequestException);
  });

  it('rejects any change out of a closed PO', async () => {
    const service = makeService();
    seedPo(service, 'closed');
    await expect(
      service.updatePurchaseOrderStatus('po-1', 'sent', actor),
    ).rejects.toThrow(BadRequestException);
  });

  it('still rejects an unknown status value', async () => {
    const service = makeService();
    seedPo(service, 'draft');
    await expect(
      service.updatePurchaseOrderStatus('po-1', 'bogus', actor),
    ).rejects.toThrow(BadRequestException);
  });

  it('validates the locked database status rather than a warm legacy cache', async () => {
    const { tx, service } = makeDatabaseFixture();
    const cached = seedPo(service, 'draft');
    await expect(service.updatePurchaseOrderStatus('po-1', 'sent', actor)).rejects.toThrow(/received.*sent/);
    expect(tx.procPurchaseOrder.findFirst).toHaveBeenCalledWith({ where: { id: 'po-1', tenantId } });
    expect(tx.procPurchaseOrder.update).not.toHaveBeenCalled();
    expect(tx.$executeRaw.mock.calls.flatMap(([sql]) => sql.values)).toContain(`purchase-order:${tenantId}:po-1`);
    expect(tx.$executeRaw.mock.invocationCallOrder[0]).toBeLessThan(tx.procPurchaseOrder.findFirst.mock.invocationCallOrder[0]!);
    expect(cached.purchaseOrder.status).toBe('draft');
    expect(cached.timeline).toEqual([]);
    expect(mockAudit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('refuses a buyer from another tenant before locking or reading the order', async () => {
    const { tx, service } = makeDatabaseFixture();
    await expect(service.updatePurchaseOrderStatus('po-1', 'sent', { ...actor, tenantId: 'tenant-2' }))
      .rejects.toThrow(ForbiddenException);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
    expect(tx.procPurchaseOrder.findFirst).not.toHaveBeenCalled();
    expect(tx.procPurchaseOrder.update).not.toHaveBeenCalled();
    expect(mockAudit.recordEventDurably).not.toHaveBeenCalled();
  });
});

// The single pairs above left the rest of PO_TRANSITIONS unchecked, and a refusal was proved only by
// the exception, not by an unchanged order. These cases cover what the code comment and
// status_transition_tables.md §8 agree on: no move back along the pipeline, nothing out of
// 'closed'. Which forward jumps are allowed (for example closing a draft) differs between the two
// and is product finding 58, so it is not pinned here.
const PO_PIPELINE = ['draft', 'sent', 'confirmed_by_supplier', 'partial_ready', 'in_transit', 'partially_received', 'received', 'closed'];
const backwardPoMoves = PO_PIPELINE.flatMap((from, rank) =>
  PO_PIPELINE.filter((to, toRank) => toRank < rank || (from === 'closed' && to !== from)).map((to) => [from, to] as const));

describe('Purchase-order state machine: no way back', () => {
  beforeEach(() => jest.clearAllMocks());

  it.each(backwardPoMoves)('refuses %s → %s and leaves the order as it was', async (from, to) => {
    const service = makeService();
    seedPo(service, from);
    await expect(service.updatePurchaseOrderStatus('po-1', to, actor)).rejects.toThrow(BadRequestException);
    const bucket = await (service as any).bucketByTenant.get(tenantId);
    expect(bucket.purchaseOrders[0].purchaseOrder.status).toBe(from);
    expect(bucket.purchaseOrders[0].timeline).toEqual([]);
    expect(mockAudit.recordEvent).not.toHaveBeenCalled();
  });

  it('covers every move back, including all of closed', () => {
    expect(backwardPoMoves).toHaveLength(PO_PIPELINE.length * (PO_PIPELINE.length - 1) / 2);
    expect(backwardPoMoves.filter(([from]) => from === 'closed')).toHaveLength(PO_PIPELINE.length - 1);
  });
});
