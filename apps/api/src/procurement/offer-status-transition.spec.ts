import type { AuthUser } from '../auth/auth.types';
import { ProcurementService } from './procurement.service';

const tenantId = 'tenant-A';
const actor: AuthUser = {
  id: 'user-1',
  tenantId,
  login: 'purchaser@example.com',
  displayName: 'Purchaser',
  roles: ['purchaser'],
  permissions: ['purchase_order.write'],
};

function makeHarness(writeResult: () => Promise<{ count: number }>) {
  const offer = {
    id: 'offer-1',
    offerNo: 'OFF-2026-0001',
    inquiryId: 'inquiry-1',
    supplierCompanyName: 'Supplier',
    status: 'under_review' as const,
    totalAmount: 'USD 100.00',
    currencyCode: 'USD',
    leadTimeDays: 7,
    validUntil: null,
    linkedOrderNo: '',
  };
  const tx = {
    procSupplierOffer: {
      updateMany: jest.fn(writeResult),
    },
    authAuditEvent: { upsert: jest.fn() },
  };
  const prisma = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn(),
    $transaction: jest.fn(async (callback: (client: typeof tx) => Promise<unknown>) =>
      callback(tx),
    ),
  };
  const audit = {
    recordEvent: jest.fn(),
    recordEventDurably: jest.fn(async (input: Record<string, unknown>, id: string) => ({
      id,
      tenantId,
      actorUserId: actor.id,
      actorLogin: actor.login,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId,
      entityLabel: input.entityLabel,
      detail: input.detail,
      createdAt: new Date().toISOString(),
    })),
    rememberEvent: jest.fn(),
  };
  const service = new ProcurementService(
    { listSalesOrders: jest.fn(), getSalesOrderWorkspace: jest.fn() } as never,
    prisma as never,
    audit as never,
    { createAlert: jest.fn() } as never,
    { getTenantId: () => tenantId } as never,
    { createHandoff: jest.fn() } as never,
    {} as never,
  );
  (service as unknown as { bucketByTenant: Map<string, Promise<unknown>> }).bucketByTenant.set(
    tenantId,
    Promise.resolve({ inquiries: [], offers: [offer], purchaseOrders: [] }),
  );
  return { service, offer, prisma, tx, audit };
}

describe('ProcurementService supplier offer review transition', () => {
  it('does not use a newer mutable cached status as the held original CAS expectation', async () => {
    const harness = makeHarness(() => Promise.resolve({ count: 0 }));
    let release!: () => void;
    let entered!: () => void;
    const held = new Promise<void>(resolve => { release = resolve; });
    const transactionEntered = new Promise<void>(resolve => { entered = resolve; });
    harness.prisma.$transaction.mockImplementationOnce(async callback => { entered(); await held; return callback(harness.tx); });
    const pending = harness.service.updateOfferStatus('offer-1', { status: 'reviewed' }, actor);
    const assertion = expect(pending).rejects.toThrow('changed concurrently');
    await transactionEntered;
    (harness.offer as { status: string }).status = 'rejected';
    release();
    await assertion;
    expect(harness.tx.procSupplierOffer.updateMany).toHaveBeenCalledWith({ where: { id: 'offer-1', tenantId, status: 'under_review' }, data: { status: 'reviewed' } });
    expect(harness.offer.status).toBe('rejected');
    expect(harness.audit.recordEventDurably).not.toHaveBeenCalled();
  });

  it('invalidates rather than overwrites a newer cache after delayed committed publication', async () => {
    const harness = makeHarness(() => Promise.resolve({ count: 1 }));
    const originalAudit = harness.audit.recordEventDurably.getMockImplementation()!;
    harness.audit.recordEventDurably.mockImplementation(async (input, id) => {
      const event = await originalAudit(input, id);
      (harness.offer as { status: string }).status = 'rejected';
      return event;
    });
    const invalidation = jest.spyOn(harness.service, 'invalidateCurrentTenantBucket');
    await expect(harness.service.updateOfferStatus('offer-1', { status: 'reviewed' }, actor)).resolves.toMatchObject({ offer: { status: 'reviewed' } });
    expect(harness.offer.status).toBe('rejected');
    expect(invalidation).toHaveBeenCalledTimes(1);
    expect(harness.audit.recordEventDurably).toHaveBeenCalledTimes(1);
  });

  it('persists under_review → reviewed and durable audit before changing cache', async () => {
    const harness = makeHarness(() => Promise.resolve({ count: 1 }));

    await expect(
      harness.service.updateOfferStatus('offer-1', { status: 'reviewed' }, actor),
    ).resolves.toEqual({ offer: expect.objectContaining({ status: 'reviewed' }) });

    expect(harness.tx.procSupplierOffer.updateMany).toHaveBeenCalledWith({
      where: { id: 'offer-1', tenantId, status: 'under_review' },
      data: { status: 'reviewed' },
    });
    expect(harness.audit.recordEventDurably).toHaveBeenCalledTimes(1);
    expect(harness.audit.rememberEvent).toHaveBeenCalledTimes(1);
    expect(harness.audit.recordEvent).not.toHaveBeenCalled();
    expect(harness.offer.status).toBe('reviewed');
  });

  it('leaves cache unchanged and returns failure when persistence fails', async () => {
    const harness = makeHarness(() => Promise.reject(new Error('database write failed')));

    await expect(
      harness.service.updateOfferStatus('offer-1', { status: 'reviewed' }, actor),
    ).rejects.toThrow('database write failed');

    expect(harness.offer.status).toBe('under_review');
    expect(harness.audit.recordEventDurably).not.toHaveBeenCalled();
    expect(harness.audit.recordEvent).not.toHaveBeenCalled();
  });
});
