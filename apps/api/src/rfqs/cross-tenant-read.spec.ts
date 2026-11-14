/**
 * Cross-tenant READ isolation for RfqsService (BUG-135 Phase B regression gate).
 *
 * Mirrors auth/cross-tenant-read.spec.ts (ClaimsService reference): Phase B
 * replaces the single shared cache array + cachedTenantId with a per-tenant
 * Map<tenantId, Promise<Record[]>>, so a tenant's RFQ lookups only ever see its
 * own records — fixing the cross-tenant read leak.
 *
 * Runs in no-DB mode: getRfqs() returns a fresh per-tenant bucket, so an RFQ
 * created under tenant-A is absent from tenant-B's bucket.
 */

import { NotFoundException } from '@nestjs/common';
import { RfqsService } from './rfqs.service';
import type { AuthUser } from '../auth/auth.types';
import type { CreateRfqRequest } from './rfqs.types';

let currentTenantId = 'tenant-a';
const mockTenantContext = { getTenantId: () => currentTenantId };
function switchTenant(id: string) {
  currentTenantId = id;
}

const mockInbox = {
  getThreadRecord: jest.fn(),
  convertToRfq: jest.fn(),
};
const mockPrisma = {
  connectionEnabled: false,
  connectIfConfigured: jest.fn().mockResolvedValue(false),
};
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined) };
const mockHandoffs = { createHandoff: jest.fn().mockResolvedValue(null) };

const actor: AuthUser = {
  id: 'user-1',
  tenantId: 'tenant-a',
  login: 'admin',
  displayName: 'Admin',
  permissions: ['rfq.manage'],
} as unknown as AuthUser;

function makeCreateInput(): CreateRfqRequest {
  return {
    requesterCompanyName: 'Acme Corp',
    responsibleUser: 'admin',
    lines: [{ requestedText: 'Drill X200', quantity: 2, uom: 'pcs' }],
  } as CreateRfqRequest;
}

function makeService(prisma: any): RfqsService {
  return new RfqsService(
    mockInbox as any,
    prisma,
    mockAudit as any,
    mockAlerts as any,
    mockTenantContext as any,
    mockHandoffs as any,
  );
}

describe('Cross-tenant READ isolation — RfqsService (BUG-135/Phase B)', () => {
  let service: RfqsService;

  beforeEach(() => {
    jest.clearAllMocks();
    currentTenantId = 'tenant-a';
    service = makeService(mockPrisma);
  });

  async function seedRfqForTenantA(): Promise<string> {
    switchTenant('tenant-a');
    const ws = await service.createManual(makeCreateInput(), actor);
    return ws.rfq.id;
  }

  it('tenant-B cannot read an RFQ created by tenant-A; tenant-A can', async () => {
    const id = await seedRfqForTenantA();

    switchTenant('tenant-b');
    await expect(service.getRfqWorkspace(id)).rejects.toThrow(
      NotFoundException,
    );

    switchTenant('tenant-a');
    const found = await service.getRfqWorkspace(id);
    expect(found.rfq.id).toBe(id);
  });

  it("tenant-B's RFQ list does not include tenant-A's RFQ", async () => {
    const id = await seedRfqForTenantA();

    switchTenant('tenant-b');
    const list = await service.listRfqs();
    expect(list.some((r) => r.id === id)).toBe(false);
  });

  it('tenant-B cannot mutate (status) an RFQ created by tenant-A', async () => {
    const id = await seedRfqForTenantA();

    switchTenant('tenant-b');
    await expect(
      service.updateStatus(id, { status: 'under_review' } as any, actor),
    ).rejects.toThrow(NotFoundException);
  });

  it('concurrent cold getRfqs for one tenant share a single bucket', async () => {
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      salesRfq: { findMany: jest.fn().mockResolvedValue([]) },
      captureRecord: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const dbService = makeService(dbPrisma);
    switchTenant('tenant-x');
    const [a, b] = await Promise.all([
      (dbService as any).getRfqs(),
      (dbService as any).getRfqs(),
    ]);
    expect(a).toBe(b);
    expect(dbPrisma.salesRfq.findMany).toHaveBeenCalledTimes(1);
  });

  it('a failed cold load is dropped, not cached — next call retries', async () => {
    const findMany = jest
      .fn()
      .mockRejectedValueOnce(new Error('db down'))
      .mockResolvedValueOnce([]);
    const dbPrisma = {
      connectionEnabled: true,
      connectIfConfigured: jest.fn().mockResolvedValue(true),
      salesRfq: { findMany },
      captureRecord: { findMany: jest.fn().mockResolvedValue([]) },
    };
    const dbService = makeService(dbPrisma);
    switchTenant('tenant-y');
    await expect((dbService as any).getRfqs()).rejects.toThrow('db down');
    await expect((dbService as any).getRfqs()).resolves.toEqual([]);
    expect(findMany).toHaveBeenCalledTimes(2);
  });

  // BUG-139: a status change must persist reliably — a failed write should
  // surface to the caller, not be swallowed fire-and-forget and silently revert
  // on the next restart.
  it('updateStatus propagates a persist failure AND reverts the cache (BUG-139)', async () => {
    const id = await seedRfqForTenantA();
    const before = (await service.getRfqWorkspace(id)).rfq.status;
    mockPrisma.connectionEnabled = true;
    (mockPrisma as unknown as { salesRfq: unknown }).salesRfq = {
      updateMany: jest.fn().mockRejectedValue(new Error('db down')),
    };

    await expect(
      service.updateStatus(id, { status: 'under_review' } as never, actor),
    ).rejects.toThrow('db down');

    // The in-memory status must NOT be left ahead of the DB.
    const after = (await service.getRfqWorkspace(id)).rfq.status;
    expect(after).toBe(before);

    mockPrisma.connectionEnabled = false;
    delete (mockPrisma as unknown as { salesRfq?: unknown }).salesRfq;
  });

  it('updateStatus reverts the cache on a no-op (0-row) write (BUG-139)', async () => {
    const id = await seedRfqForTenantA();
    const before = (await service.getRfqWorkspace(id)).rfq.status;
    mockPrisma.connectionEnabled = true;
    (mockPrisma as unknown as { salesRfq: unknown }).salesRfq = {
      updateMany: jest.fn().mockResolvedValue({ count: 0 }),
    };

    await expect(
      service.updateStatus(id, { status: 'under_review' } as never, actor),
    ).rejects.toThrow(NotFoundException);

    const after = (await service.getRfqWorkspace(id)).rfq.status;
    expect(after).toBe(before);

    mockPrisma.connectionEnabled = false;
    delete (mockPrisma as unknown as { salesRfq?: unknown }).salesRfq;
  });

  // BUG-168: the rfq→quotation link write must fail-fast on a silent no-op so the
  // conversion transaction rolls back instead of committing a half-done link.
  it('persistQuotationLinkTx throws (rolls back) when the RFQ UPDATE writes 0 rows', async () => {
    const id = await seedRfqForTenantA();
    mockPrisma.connectionEnabled = true;
    const fakeTx = {
      salesRfq: { updateMany: jest.fn().mockResolvedValue({ count: 0 }) },
    };

    await expect(
      service.persistQuotationLinkTx(
        fakeTx as never,
        id,
        {
          id: 'qt-1',
          quotationNo: 'QT-1',
          status: 'draft',
          currentRevisionNo: 1,
        },
        new Date().toISOString(),
      ),
    ).rejects.toThrow(/not found for the current tenant/);

    mockPrisma.connectionEnabled = false;
  });
});
