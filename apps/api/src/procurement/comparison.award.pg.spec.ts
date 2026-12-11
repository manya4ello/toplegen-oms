import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { ProcurementComparisonService } from './comparison.service';

jest.setTimeout(60_000);

const describePostgres =
  process.env.U14_AWARD_PG_TESTS === 'true' && process.env.DATABASE_URL
    ? describe
    : describe.skip;

describePostgres('supplier award PostgreSQL concurrency contract', () => {
  const tenantId = `u14-award-pg-${randomUUID()}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u14-award-pg@example.test',
    displayName: 'U14 Award PG User',
    roles: ['purchaser'],
    permissions: ['purchase_order.write'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  let prisma: PrismaService;
  let audit: AuditService;
  let service: ProcurementComparisonService;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    service = new ProcurementComparisonService(
      prisma,
      tenantContext as never,
      audit,
      {} as never,
    );
  });

  afterAll(async () => {
    await prisma.procDemandAward.deleteMany({ where: { tenantId } });
    await prisma.procDemandAwardOperation.deleteMany({ where: { tenantId } });
    await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
    const groups = await prisma.procDemandGroup.findMany({
      where: { tenantId },
      select: { id: true },
    });
    const groupIds = groups.map((group) => group.id);
    await prisma.procSupplierOfferLine.deleteMany({
      where: { demandItem: { demandGroupId: { in: groupIds } } },
    });
    await prisma.procSupplierOffer.deleteMany({ where: { tenantId } });
    await prisma.procDemandGroupItem.deleteMany({
      where: { demandGroupId: { in: groupIds } },
    });
    await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
    await prisma.$disconnect();
  });

  async function fixture(needQty: number) {
    const groupId = randomUUID();
    const itemId = randomUUID();
    const offerId = randomUUID();
    const offerLineId = randomUUID();
    await prisma.procDemandGroup.create({
      data: {
        id: groupId,
        tenantId,
        label: `PG award ${groupId}`,
        status: 'open',
        baseCurrency: 'USD',
        items: {
          create: {
            id: itemId,
            description: 'Disposable PG award item',
            needQty,
            awardedQty: 0,
            uom: 'pcs',
          },
        },
      },
    });
    await prisma.procSupplierOffer.create({
      data: {
        id: offerId,
        tenantId,
        offerNo: `PG-${offerId}`,
        inquiryId: randomUUID(),
        supplierCompanyName: 'Disposable Supplier',
        status: 'reviewed',
        totalAmount: 'USD 100.00',
        currencyCode: 'USD',
        leadTimeDays: 5,
        validUntil: new Date('2030-01-01T00:00:00.000Z'),
        linkedOrderNo: '',
        offerLines: {
          create: {
            id: offerLineId,
            demandItemId: itemId,
            description: 'Disposable PG award line',
            unitPrice: 10,
            currency: 'USD',
            moq: 1,
            multiples: 1,
            validUntil: new Date('2030-01-01T00:00:00.000Z'),
          },
        },
      },
    });
    return { groupId, itemId, offerLineId };
  }

  it('compares scalar and tiered offers at the same remaining demand after a partial award', async () => {
    const row = await fixture(20);
    await service.award(row.groupId, { awards: [{ offerLineId: row.offerLineId, qty: 10 }] }, actor, 'partial-for-comparison');
    const source = await prisma.procSupplierOfferLine.findUniqueOrThrow({ where: { id: row.offerLineId } });
    const offer = await prisma.procSupplierOffer.findUniqueOrThrow({ where: { id: source.offerId } });
    const otherOfferId = randomUUID();
    await prisma.procSupplierOffer.create({
      data: { ...offer, id: otherOfferId, offerNo: otherOfferId, inquiryId: randomUUID(),
        offerLines: { create: { demandItemId: row.itemId, description: 'Tiered offer', unitPrice: '10',
          currency: 'USD', tierFxRate: '1', priceSchedule: { mode: 'all_units', tiers: [
            { fromQuantity: '1', unitPrice: '10' }, { fromQuantity: '20', unitPrice: '8' }] } } } },
    });
    const comparison = await service.getComparison(row.groupId);
    expect(comparison.suppliers.map(supplier => supplier.totalOffer)).toEqual(['100.00', '100.00']);
  });

  it('prices the requested quantity, independently prices a split and freezes the award schedule', async () => {
    const row = await fixture(21);
    const schedule = { mode: 'graduated', tiers: [{ fromQuantity: '1', unitPrice: '12.5' }, { fromQuantity: '20', unitPrice: '11' }] };
    await prisma.procSupplierOfferLine.update({ where: { id: row.offerLineId }, data: { unitPrice: '12.5', priceSchedule: schedule, tierFxRate: '1' } });
    const matrix = await service.getComparison(row.groupId);
    expect(matrix.cells[0]?.tierPricingBasis).toMatchObject({ lineTotal: '259.5', appliedTier: schedule.tiers[1] });
    expect(matrix.suppliers[0]?.totalOffer).toBe('259.50');
    const command = { awards: [{ offerLineId: row.offerLineId, qty: 20 }] };
    const result = await service.award(row.groupId, command, actor, 'split-tier-award');
    await prisma.procSupplierOfferLine.update({ where: { id: row.offerLineId }, data: { priceSchedule: { ...schedule, mode: 'all_units' } } });
    expect(await service.award(row.groupId, command, actor, 'split-tier-award')).toEqual(result);
    const award = await prisma.procDemandAward.findUniqueOrThrow({ where: { id: result.awardIds[0] } });
    expect(award.unitPrice.toFixed()).toBe('12.425');
    expect(award.tierPricingBasis).toMatchObject({ schedule, quantity: '20', lineTotal: '248.5' });
  });

  it('serializes same-key calls, replays after service restart, and rejects key reuse', async () => {
    const row = await fixture(10);
    const command = { awards: [{ offerLineId: row.offerLineId, qty: 10 }] };

    const concurrent = await Promise.all([
      service.award(row.groupId, command, actor, 'same-key'),
      service.award(row.groupId, command, actor, 'same-key'),
    ]);
    expect(concurrent[1]).toEqual(concurrent[0]);

    const restarted = new ProcurementComparisonService(
      prisma,
      tenantContext as never,
      new AuditService(
        prisma,
        tenantContext as never,
        { get: () => null } as never,
      ),
      {} as never,
    );
    await expect(
      restarted.award(row.groupId, command, actor, 'same-key'),
    ).resolves.toEqual(concurrent[0]);
    await expect(
      restarted.award(
        row.groupId,
        { awards: [{ offerLineId: row.offerLineId, qty: 9 }] },
        actor,
        'same-key',
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      prisma.procDemandAwardOperation.count({
        where: { tenantId, demandGroupId: row.groupId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.procDemandAward.count({
        where: { tenantId, demandGroupId: row.groupId },
      }),
    ).resolves.toBe(1);
    await expect(
      prisma.authAuditEvent.count({
        where: {
          tenantId,
          entityId: row.groupId,
          action: 'procurement.demand_group_awarded',
        },
      }),
    ).resolves.toBe(1);
  });

  it('serializes different keys so concurrent partial awards cannot over-award', async () => {
    const row = await fixture(10);
    const command = { awards: [{ offerLineId: row.offerLineId, qty: 6 }] };
    const results = await Promise.allSettled([
      service.award(row.groupId, command, actor, 'different-key-a'),
      service.award(row.groupId, command, actor, 'different-key-b'),
    ]);

    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    await expect(
      prisma.procDemandGroupItem.findUniqueOrThrow({ where: { id: row.itemId } }),
    ).resolves.toEqual(expect.objectContaining({ awardedQty: expect.anything() }));
    const item = await prisma.procDemandGroupItem.findUniqueOrThrow({
      where: { id: row.itemId },
    });
    expect(item.awardedQty.toString()).toBe('6');
    await expect(
      prisma.procDemandAward.count({
        where: { tenantId, demandGroupId: row.groupId },
      }),
    ).resolves.toBe(1);
  });

  it('rolls back operation, award, quantity and audit when durable audit fails', async () => {
    const row = await fixture(10);
    const failing = new ProcurementComparisonService(
      prisma,
      tenantContext as never,
      {
        recordEventDurably: jest.fn().mockRejectedValue(new Error('audit unavailable')),
        rememberEvent: jest.fn(),
      } as never,
      {} as never,
    );

    await expect(
      failing.award(
        row.groupId,
        { awards: [{ offerLineId: row.offerLineId, qty: 10 }] },
        actor,
        'audit-failure',
      ),
    ).rejects.toThrow('audit unavailable');

    const [item, operations, awards, auditEvents] = await Promise.all([
      prisma.procDemandGroupItem.findUniqueOrThrow({ where: { id: row.itemId } }),
      prisma.procDemandAwardOperation.count({
        where: { tenantId, demandGroupId: row.groupId },
      }),
      prisma.procDemandAward.count({
        where: { tenantId, demandGroupId: row.groupId },
      }),
      prisma.authAuditEvent.count({
        where: { tenantId, entityId: row.groupId },
      }),
    ]);
    expect(item.awardedQty.toString()).toBe('0');
    expect({ operations, awards, auditEvents }).toEqual({
      operations: 0,
      awards: 0,
      auditEvents: 0,
    });
  });
});
