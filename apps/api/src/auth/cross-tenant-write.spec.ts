/**
 * Cross-tenant WRITE isolation (BUG-131 Phase A / U1, regression gate U7A)
 * + Phase B read-gate isolation (BUG-135).
 *
 * Connected reads use fresh tenant-scoped persisted aggregates. Memory-only
 * mode retains tenant buckets. Cross-tenant mutations are blocked at the read
 * gate, and the persisted writer independently rejects a foreign target before
 * any DB mutation or notification. Same-tenant writes retain timestamp CAS.
 */

import { NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import type { AuthUser } from '../auth/auth.types';

// --- shared tenant context (switchable) ------------------------------------
let currentTenantId = 'tenant-a';
const mockTenantContext = { getTenantId: () => currentTenantId };
function switchTenant(id: string) {
  currentTenantId = id;
}

// --- in-memory DB store with tenant-aware writes ---------------------------
type Row = Record<string, any>;
let store: Row[] = [];

function persistedFields(data: Row): Row {
  // Prisma returns both SQL NULL and JSON null as null, never the write sentinel.
  // Undefined update fields are omitted rather than clearing persisted values.
  return Object.fromEntries(Object.entries(data)
    .filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key,
      value === Prisma.DbNull || value === Prisma.JsonNull ? null : structuredClone(value),
    ]));
}

function buildMockPrisma() {
  // BUG-205: createDirect now decides replay/duplicate inside one transaction,
  // so the fake has to answer the same questions the real client would.
  const operations: Row[] = [];
  const client: Record<string, unknown> = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn().mockResolvedValue(true),
    $transaction: jest.fn().mockImplementation((fn: (tx: unknown) => unknown) =>
      Promise.resolve(fn(client)),
    ),
    $executeRaw: jest.fn().mockResolvedValue(1),
    // BUG-210: order-number allocation takes a transaction-scoped advisory
    // lock before reading the current tenant's order numbers.
    $queryRaw: jest.fn().mockResolvedValue([{ pg_advisory_xact_lock: null }]),
    crmCompany: {
      findFirst: jest.fn().mockImplementation(({ where }: { where: Row }) =>
        Promise.resolve(
          where.tenantId === 'tenant-a' &&
            where.id === '11111111-1111-4111-8111-111111111111'
            ? { id: where.id }
            : null,
        ),
      ),
    },
    salesOrderDirectOperation: {
      findUnique: jest.fn().mockImplementation(({ where }: { where: Row }) => {
        const key = where.tenantId_actorUserId_operationKeyHash as Row;
        return Promise.resolve(
          operations.find(
            (op) =>
              op.tenantId === key.tenantId &&
              op.actorUserId === key.actorUserId &&
              op.operationKeyHash === key.operationKeyHash,
          ) ?? null,
        );
      }),
      upsert: jest.fn().mockImplementation(({ create }: { create: Row }) => {
        operations.push({ ...create });
        return Promise.resolve(create);
      }),
    },
    salesOrder: {
      // The duplicate lookup: same tenant, same customer, same canonical number.
      findFirst: jest.fn().mockImplementation(({ where }: { where: Row }) =>
        Promise.resolve(
          store.find(
            (o) =>
              o.tenantId === where.tenantId &&
              o.origin === where.origin &&
              o.companyId === where.companyId &&
              o.sourceReferenceNormalized === where.sourceReferenceNormalized,
          ) ?? null,
        ),
      ),
      // seedIfNeeded: non-zero count → skip seeding.
      count: jest.fn().mockResolvedValue(5),
      // startup/load: only the requesting tenant's rows (store empty at init).
      findMany: jest.fn().mockImplementation(({ where }: { where: Row }) =>
        Promise.resolve(store.filter((o) => o.tenantId === where.tenantId &&
          (!where.id || o.id === where.id)).map((o) => structuredClone(o))),
      ),
      // writeSalesOrder existence check — by id, any tenant.
      findUnique: jest.fn().mockImplementation(({ where }: { where: Row }) =>
        Promise.resolve(structuredClone(store.find((o) => o.id === where.id) ?? null)),
      ),
      create: jest.fn().mockImplementation(({ data }: { data: Row }) => {
        // Model DB-owned timestamps and detached query results, including JSON.
        const row = { ...persistedFields(data), createdAt: new Date(), updatedAt: new Date() };
        store.push(row);
        return Promise.resolve(structuredClone(row));
      }),
      // The U1 contract: scoped by BOTH id AND tenantId → 0 rows for a foreign id.
      updateMany: jest.fn().mockImplementation(({ where, data }: { where: Row; data: Row }) => {
        const row = store.find((o) => o.id === where.id && o.tenantId === where.tenantId &&
          (!where.updatedAt || o.updatedAt.getTime() === where.updatedAt.getTime()));
        if (row) {
          Object.assign(row, persistedFields(data), { updatedAt: new Date(row.updatedAt.getTime() + 1) });
          return Promise.resolve({ count: 1 });
        }
        return Promise.resolve({ count: 0 });
      }),
    },
  };
  return client;
}

let seedCounter = 0;

// Each mock fn is distinct (do NOT share one jest.fn() — toHaveBeenCalled()
// assertions on a shared fn would see calls from unrelated collaborators).
const mockAudit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
const mockAlerts = { createAlert: jest.fn().mockResolvedValue(undefined), resolveByEntity: jest.fn().mockResolvedValue(undefined) };
const mockLandedCost = { refreshOrderMargins: jest.fn().mockResolvedValue(undefined) };
const mockPortalNotification = { notifyOrderStatusChange: jest.fn().mockResolvedValue(undefined) };
const mockHandoffs = { createHandoff: jest.fn().mockResolvedValue(null), cancelPendingForEntity: jest.fn().mockResolvedValue(0) };
const mockQuotations = { getQuotationWorkspace: jest.fn(), registerSalesOrder: jest.fn() };

const actor: AuthUser = {
  id: 'user-1', tenantId: 'tenant-a', login: 'alice', displayName: 'Alice',
  roleCode: 'director', permissions: ['sales_order.manage'],
} as unknown as AuthUser;

describe('Cross-tenant WRITE isolation (BUG-131/U1)', () => {
  let service: SalesOrdersService;
  let mockPrisma: ReturnType<typeof buildMockPrisma>;

  async function seedOrderForTenantA(): Promise<string> {
    switchTenant('tenant-a');
    const ws = await service.createDirect(
      {
        customerCompanyName: 'A Co',
        customerCompanyId: '11111111-1111-4111-8111-111111111111',
        responsibleUser: 'Alice',
        responsibleUserId: '22222222-2222-4222-8222-222222222222',
        currencyCode: 'USD',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
        sourceType: 'manual_commitment',
        sourceReference: 'A-PO-1',
        approvalContext: {
          decision: 'not_required',
          reason: 'Standard terms',
        },
        lines: [{ requestedText: 'Widget', quantity: 1, unitPrice: 10 }],
      },
      actor,
      `seed-${(seedCounter += 1)}`,
    );
    return ws.order.id;
  }

  beforeEach(async () => {
    jest.clearAllMocks();
    store = [];
    currentTenantId = 'tenant-a';
    mockPrisma = buildMockPrisma();
    service = new SalesOrdersService(
      mockPrisma as any,
      mockQuotations as any,
      mockAudit as any,
      mockLandedCost as any,
      mockAlerts as any,
      mockTenantContext as any,
      mockPortalNotification as any,
      mockHandoffs as any,
    );
    await service.onModuleInit();
  });

  it('tenant-A create persists with tenantId=tenant-a', async () => {
    const id = await seedOrderForTenantA();
    const row = store.find((o) => o.id === id);
    expect(row).toBeDefined();
    expect(row!.tenantId).toBe('tenant-a');
  });

  it('tenant-B cannot overwrite tenant-A order legal status — blocked at the read gate', async () => {
    const id = await seedOrderForTenantA();

    // Phase B: tenant-B's bucket does not contain tenant-A's order, so the
    // lookup throws BEFORE any write is attempted.
    switchTenant('tenant-b');
    await expect(
      service.updateDocumentLegalStatus(id, { documentStatusLegal: 'issued' } as any, actor),
    ).rejects.toThrow(NotFoundException);

    // No write was even attempted against tenant-A's row.
    expect(mockPrisma.salesOrder.updateMany).not.toHaveBeenCalled();
    const row = store.find((o) => o.id === id);
    expect(row!.tenantId).toBe('tenant-a');
    expect(row!.documentStatusLegal).toBeUndefined();
  });

  it('tenant-A CAN update its own order legal status (same-tenant → count 1)', async () => {
    const id = await seedOrderForTenantA();

    switchTenant('tenant-a');
    await service.updateDocumentLegalStatus(id, { documentStatusLegal: 'issued' } as any, actor);

    const row = store.find((o) => o.id === id);
    expect(row!.documentStatusLegal).toBe('issued');
  });

  // --- COMMON persist path: writeSalesOrder (findUnique → updateMany | create),
  //     reached via the main mutation methods (confirm/cancel/...) -------------
  it('tenant-B cannot cancel tenant-A order via the common persist path — blocked at the read gate', async () => {
    const id = await seedOrderForTenantA();
    const before = store.find((o) => o.id === id)!.status;

    // Phase B: cancelOrder's getSalesOrderRecord reads tenant-B's bucket, which
    // does not contain tenant-A's order, so it throws before mutating/persisting.
    switchTenant('tenant-b');
    await expect(service.cancelOrder(id, actor)).rejects.toThrow(NotFoundException);

    const row = store.find((o) => o.id === id)!;
    expect(row.tenantId).toBe('tenant-a');
    expect(row.status).toBe(before); // untouched — no write attempted
    expect(mockPrisma.salesOrder.updateMany).not.toHaveBeenCalled();
    // Side-effect isolation: no portal notification to the victim tenant.
    expect(mockPortalNotification.notifyOrderStatusChange).not.toHaveBeenCalled();
  });

  it('persisted writer rejects a foreign target before any mutation or side effect', async () => {
    const id = await seedOrderForTenantA();
    const before = structuredClone(store.find((o) => o.id === id)!);
    const leakedRecord = await (service as any).getSalesOrderRecord(id);
    leakedRecord.order.status = 'cancelled';
    mockPrisma.salesOrder.create.mockClear();
    mockAudit.recordEvent.mockClear();

    // Bypass the read gate deliberately, exercising the writer's own defense.
    switchTenant('tenant-b');
    await expect((service as any).writeSalesOrder(leakedRecord)).rejects.toThrow(NotFoundException);

    expect(mockPrisma.salesOrder.findUnique).toHaveBeenLastCalledWith({ where: { id } });
    expect(mockPrisma.salesOrder.updateMany).not.toHaveBeenCalled();
    expect(mockPrisma.salesOrder.create).not.toHaveBeenCalled();
    expect(store.find((o) => o.id === id)).toEqual(before);
    expect(mockPortalNotification.notifyOrderStatusChange).not.toHaveBeenCalled();
    expect(mockAudit.recordEvent).not.toHaveBeenCalled();
  });

  it('a later connected read observes persisted changes while another tenant remains isolated', async () => {
    const id = await seedOrderForTenantA();
    const first = await service.getSalesOrderWorkspace(id);
    const row = store.find((o) => o.id === id)!;
    row.customerCompanyName = 'Changed in database';
    row.updatedAt = new Date(row.updatedAt.getTime() + 1);

    const fresh = await service.getSalesOrderWorkspace(id);
    expect(first.order.customerCompanyName).toBe('A Co');
    expect(fresh.order.customerCompanyName).toBe('Changed in database');
    switchTenant('tenant-b');
    await expect(service.getSalesOrderWorkspace(id)).rejects.toThrow(NotFoundException);
  });

  it('tenant-A CAN cancel its own order via the common persist path (count 1)', async () => {
    const id = await seedOrderForTenantA();
    const originalTimestamp = store.find((o) => o.id === id)!.updatedAt.getTime();

    switchTenant('tenant-a');
    await service.cancelOrder(id, actor);

    expect(store.find((o) => o.id === id)!.status).toBe('cancelled');
    expect(mockPrisma.salesOrder.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: expect.objectContaining({ id, tenantId: 'tenant-a' }) }),
    );
    // structuredClone dates can come from a different Jest VM realm. Compare
    // the actual CAS value to the persisted pre-write timestamp, not instanceof.
    const [{ where }] = mockPrisma.salesOrder.updateMany.mock.calls[0];
    expect(where.updatedAt.getTime()).toBe(originalTimestamp);
  });
});
