import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { ProcurementComparisonService } from './comparison.service';

const actor: AuthUser = {
  id: 'user-1',
  tenantId: 'tenant-A',
  login: 'purchaser@example.com',
  displayName: 'Purchaser',
  roles: ['purchaser'],
  permissions: ['purchase_order.write'],
};

function makeHarness() {
  const group = {
    id: '11111111-1111-4111-8111-111111111111',
    tenantId: 'tenant-A',
    label: 'RFQ sourcing',
    status: 'open',
    baseCurrency: 'USD',
    deadlineAt: null,
    notes: null,
    sourceRfqIdsJson: [],
    sourceOrderLineIdsJson: [],
    awardedAt: null,
    createdAt: new Date('2026-07-12T00:00:00.000Z'),
  };
  const item = {
    id: '22222222-2222-4222-8222-222222222222',
    demandGroupId: group.id,
    productId: null,
    sku: 'SKU-1',
    description: 'Test item',
    needQty: 10,
    awardedQty: 0,
    uom: 'pcs',
    dueDate: null,
    sourceType: 'rfq_line',
    sourceId: null,
    createdAt: new Date('2026-07-12T00:00:00.000Z'),
  };
  const offer = {
    id: '33333333-3333-4333-8333-333333333333',
    tenantId: 'tenant-A',
    offerNo: 'OFF-2026-0001',
    inquiryId: '44444444-4444-4444-8444-444444444444',
    supplierCompanyName: 'Reviewed Supplier',
    status: 'reviewed',
    totalAmount: 'USD 100.00',
    currencyCode: 'USD',
    leadTimeDays: 7,
    validUntil: new Date('2099-01-01T00:00:00.000Z'),
    linkedOrderNo: '',
    createdAt: new Date('2026-07-12T00:00:00.000Z'),
  };
  const offerLine = {
    id: '55555555-5555-4555-8555-555555555555',
    offerId: offer.id,
    demandItemId: item.id,
    productId: null,
    sku: 'SKU-1',
    description: 'Test item',
    unitPrice: 10,
    currency: 'USD',
    unitPriceBase: 10,
    leadDays: 7,
    moq: 5,
    multiples: 5,
    validUntil: new Date('2099-01-01T00:00:00.000Z'),
    alternativeProductId: null,
    offer,
    demandItem: item,
  };
  const operations: Array<Record<string, unknown>> = [];
  const awards: Array<Record<string, unknown>> = [];

  const tx = {
    procSupplierQualificationScope: { findMany: jest.fn().mockResolvedValue([]) },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([{ id: group.id }]),
    procDemandAwardOperation: {
      findUnique: jest.fn(async ({ where }: { where: Record<string, Record<string, string>> }) => {
        const key = Object.values(where)[0]!;
        return operations.find(
          (row) =>
            row.tenantId === key.tenantId &&
            row.actorUserId === key.actorUserId &&
            row.operationKeyHash === key.operationKeyHash,
        ) ?? null;
      }),
      create: jest.fn(async ({ data }: { data: Record<string, unknown> }) => {
        operations.push(data);
        return data;
      }),
    },
    procDemandAward: {
      createMany: jest.fn(async ({ data }: { data: Array<Record<string, unknown>> }) => {
        awards.push(...data);
        return { count: data.length };
      }),
    },
    procDemandGroup: {
      findFirst: jest.fn(async () => ({ ...group, items: [item] })),
      update: jest.fn(async ({ data }: { data: { status: string; awardedAt: Date } }) => {
        group.status = data.status;
        group.awardedAt = data.awardedAt;
        return group;
      }),
    },
    procDemandGroupItem: {
      update: jest.fn(async ({ data }: { data: { awardedQty: { increment: number } } }) => {
        item.awardedQty += Number(data.awardedQty.increment);
        return item;
      }),
      findMany: jest.fn(async () => [item]),
    },
    procSupplierOfferLine: {
      findMany: jest.fn(async ({ where }: { where: { id: { in: string[] } } }) =>
        where.id.in.includes(offerLine.id) ? [offerLine] : [],
      ),
    },
    authAuditEvent: {
      upsert: jest.fn(),
    },
  };
  const prisma = {
    connectionEnabled: true,
    $transaction: jest.fn(async (fn: (client: typeof tx) => Promise<unknown>) => fn(tx)),
  };
  const auditService = {
    recordEvent: jest.fn(),
    recordEventDurably: jest.fn(async (input: Record<string, unknown>, id: string) => ({
      id,
      tenantId: 'tenant-A',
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
  const service = new ProcurementComparisonService(
    prisma as never,
    { getTenantId: () => 'tenant-A' } as never,
    auditService as never,
    { convertCross: jest.fn() } as never,
  );

  return { service, prisma, tx, group, item, offer, offerLine, operations, awards, auditService };
}

describe('ProcurementComparisonService award contract', () => {
  it('persists a server-authoritative split award without creating a purchase order', async () => {
    const harness = makeHarness();

    const result = await (harness.service.award as unknown as (
      groupId: string,
      body: { awards: Array<{ offerLineId: string; qty: number }> },
      actor: AuthUser,
      operationKey: string,
    ) => Promise<{ awardIds: string[]; demandGroupStatus: string }>)(
      harness.group.id,
      { awards: [{ offerLineId: harness.offerLine.id, qty: 10 }] },
      actor,
      'award-operation-1',
    );

    expect(result.awardIds).toHaveLength(1);
    expect(result.demandGroupStatus).toBe('awarded');
    expect(harness.awards).toEqual([
      expect.objectContaining({
        demandGroupId: harness.group.id,
        demandItemId: harness.item.id,
        offerId: harness.offer.id,
        offerLineId: harness.offerLine.id,
        quantity: expect.anything(),
        unitPrice: expect.anything(),
        currency: 'USD',
        unitPriceBase: expect.anything(),
      }),
    ]);
    expect(String(harness.awards[0]?.unitPrice)).toBe('10');
    expect(harness.awards[0]?.currency).toBe('USD');
    expect((harness.tx as Record<string, unknown>).procPurchaseOrder).toBeUndefined();
    expect(harness.auditService.recordEventDurably).toHaveBeenCalledTimes(1);
  });

  it('rejects a ghost offer line without changing demand', async () => {
    const harness = makeHarness();

    await expect(
      (harness.service.award as unknown as (
        groupId: string,
        body: { awards: Array<{ offerLineId: string; qty: number }> },
        actor: AuthUser,
        operationKey: string,
      ) => Promise<unknown>)(
        harness.group.id,
        { awards: [{ offerLineId: '66666666-6666-4666-8666-666666666666', qty: 10 }] },
        actor,
        'award-operation-ghost',
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    expect(harness.item.awardedQty).toBe(0);
    expect(harness.awards).toHaveLength(0);
  });

  it.each(['received', 'under_review']) (
    'rejects an offer that is still %s',
    async (status) => {
      const harness = makeHarness();
      harness.offer.status = status;

      await expect(
        (harness.service.award as unknown as (
          groupId: string,
          body: { awards: Array<{ offerLineId: string; qty: number }> },
          actor: AuthUser,
          operationKey: string,
        ) => Promise<unknown>)(
          harness.group.id,
          { awards: [{ offerLineId: harness.offerLine.id, qty: 10 }] },
          actor,
          `award-operation-${status}`,
        ),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(harness.item.awardedQty).toBe(0);
      expect(harness.awards).toHaveLength(0);
    },
  );
});
