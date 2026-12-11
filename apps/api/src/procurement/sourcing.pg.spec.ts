import { randomUUID } from 'node:crypto';
import { ConflictException } from '@nestjs/common';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { SalesOrderDemandSourcingService } from './sales-order-demand-sourcing.service';
import { ProcurementSourcingService } from './sourcing.service';
import type { CreateSourcingInquiriesResult } from './sourcing.types';

jest.setTimeout(90_000);

const describePostgres =
  process.env.U14_SOURCING_PG_TESTS === 'true' && process.env.DATABASE_URL
    ? describe
    : describe.skip;

describePostgres('supplier sourcing PostgreSQL transaction contract', () => {
  const tenantId = randomUUID();
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u14-sourcing-pg@example.test',
    displayName: 'U14 Sourcing PG User',
    roles: ['procurement_manager'],
    permissions: ['purchase_order.write'],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const originalAutoConnect = process.env.DATABASE_AUTO_CONNECT;
  let prisma: PrismaService;
  let audit: AuditService;
  let demandSourcingService: SalesOrderDemandSourcingService;
  let service: ProcurementSourcingService;
  let connected = false;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: 'U14 Sourcing PG Tenant',
        slug: `u14-sourcing-pg-${tenantId}`,
        defaultCurrency: 'USD',
        trialEndsAt: new Date('2030-01-01T00:00:00.000Z'),
        isTestTenant: true,
      },
    });
    await prisma.authUser.create({
      data: {
        id: actor.id,
        tenantId,
        login: actor.login,
        email: actor.login,
        displayName: actor.displayName,
        rolesJson: actor.roles,
        permissionsJson: actor.permissions,
      },
    });
    audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => null } as never,
    );
    demandSourcingService = new SalesOrderDemandSourcingService(
      prisma,
      tenantContext as never,
      audit,
    );
    service = new ProcurementSourcingService(
      prisma,
      tenantContext as never,
      audit,
      demandSourcingService,
    );
  });

  afterAll(async () => {
    try {
      if (!connected) return;
      await prisma.procSupplierInquiry.deleteMany({ where: { tenantId } });
      await prisma.procSourcingOperation.deleteMany({
        where: { tenantId, demandGroupId: { not: null } },
      });
      await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
      await prisma.procSourcingOperation.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.salesRfq.deleteMany({ where: { tenantId } });
      const companies = await prisma.crmCompany.findMany({
        where: { tenantId },
        select: { id: true },
      });
      await prisma.catalogSupplierProductLink.deleteMany({
        where: {
          supplierCompanyId: { in: companies.map((company) => company.id) },
        },
      });
      await prisma.catalogProduct.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.tenant.deleteMany({ where: { id: tenantId } });
    } finally {
      if (connected) await prisma.$disconnect();
      connected = false;
      process.env.DATABASE_AUTO_CONNECT = originalAutoConnect;
    }
  });

  async function fixture() {
    const fixtureId = randomUUID();
    const supplierCompanyId = randomUUID();
    const productIds = [randomUUID(), randomUUID()];
    const rfqId = randomUUID();
    const rfqLineIds = [randomUUID(), randomUUID()];

    await prisma.catalogProduct.createMany({
      data: productIds.map((id, index) => ({
        id,
        tenantId,
        internalCode: `U14-PG-${fixtureId}-${index + 1}`,
        defaultName: `U14 sourcing product ${index + 1}`,
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
      })),
    });
    await prisma.crmCompany.create({
      data: {
        id: supplierCompanyId,
        tenantId,
        legalName: `U14 Sourcing Supplier ${fixtureId}`,
        displayName: `U14 Sourcing Supplier ${fixtureId}`,
        roles: { create: { roleType: 'supplier' } },
      },
    });
    await prisma.catalogSupplierProductLink.createMany({
      data: productIds.map((productId, index) => ({
        id: randomUUID(),
        supplierCompanyId,
        productId,
        supplierProductCode: `SUP-${fixtureId}-${index + 1}`,
        moq: 1,
        qtyMultiple: 1,
        leadTimeDays: 7 + index,
        preferredFlag: true,
        lastKnownPrice: 10 + index,
        lastPriceCurrencyCode: 'USD',
        effectiveFrom: new Date('2026-01-01T00:00:00.000Z'),
      })),
    });
    await prisma.salesRfq.create({
      data: {
        id: rfqId,
        tenantId,
        rfqNo: `RFQ-U14-PG-${fixtureId}`,
        requesterCompanyName: 'Disposable PG Customer',
        responsibleUserName: actor.displayName,
        assignedPurchaserName: actor.displayName,
        status: 'under_review',
        receivedAt: new Date(),
        lines: {
          create: productIds.map((productId, index) => ({
            id: rfqLineIds[index],
            lineNo: index + 1,
            requestedText: `U14 sourcing request ${index + 1}`,
            productId,
            productName: `U14 sourcing product ${index + 1}`,
            quantity: 5 + index,
            uomCode: 'pcs',
            requestedDueDate: new Date('2026-09-01T00:00:00.000Z'),
          })),
        },
      },
    });

    return {
      rfqId,
      rfqLineIds,
      supplierCompanyId,
      command: {
        selections: [{ supplierCompanyId, rfqLineIds }],
        responsibleUser: actor.displayName,
        deadlineAt: '2026-08-15T00:00:00.000Z',
        notes: 'Disposable PostgreSQL sourcing proof',
      },
    };
  }

  async function cycleCounts(rfqId: string) {
    const [operations, groups, inquiries, lines, auditEvents] =
      await Promise.all([
        prisma.procSourcingOperation.count({ where: { tenantId, rfqId } }),
        prisma.procDemandGroup.count({
          where: { tenantId, sourceRfqId: rfqId },
        }),
        prisma.procSupplierInquiry.count({
          where: { tenantId, sourceRfqId: rfqId },
        }),
        prisma.procSupplierInquiryLine.count({
          where: {
            tenantId,
            inquiry: { tenantId, sourceRfqId: rfqId },
          },
        }),
        prisma.authAuditEvent.count({
          where: {
            tenantId,
            entityId: rfqId,
            action: 'procurement.sourcing_inquiries_created',
          },
        }),
      ]);
    return { operations, groups, inquiries, lines, auditEvents };
  }

  async function salesOrderDemandFixture() {
    const fixtureId = randomUUID();
    const customerCompanyId = randomUUID();
    const supplierCompanyId = randomUUID();
    const productId = randomUUID();
    const salesOrderId = randomUUID();
    const salesOrderLineId = randomUUID();
    const demandGroupId = randomUUID();
    const demandItemId = randomUUID();
    const orderNo = `SO-U16-SOURCE-${fixtureId}`;

    await prisma.crmCompany.createMany({
      data: [
        {
          id: customerCompanyId,
          tenantId,
          legalName: `U16 Demand Customer ${fixtureId}`,
          displayName: `U16 Demand Customer ${fixtureId}`,
        },
        {
          id: supplierCompanyId,
          tenantId,
          legalName: `U16 Demand Supplier ${fixtureId}`,
          displayName: `U16 Demand Supplier ${fixtureId}`,
        },
      ],
    });
    await prisma.crmCompanyRole.create({
      data: { companyId: supplierCompanyId, roleType: 'supplier' },
    });
    await prisma.catalogProduct.create({
      data: {
        id: productId,
        tenantId,
        internalCode: `U16-DEMAND-${fixtureId}`,
        defaultName: `U16 demand product ${fixtureId}`,
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
      },
    });
    await prisma.catalogSupplierProductLink.create({
      data: {
        supplierCompanyId,
        productId,
        supplierProductCode: `SUP-U16-${fixtureId}`,
        moq: 1,
        qtyMultiple: 1,
        leadTimeDays: 5,
        preferredFlag: true,
        lastKnownPrice: 25,
        lastPriceCurrencyCode: 'USD',
      },
    });
    await prisma.salesOrder.create({
      data: {
        id: salesOrderId,
        tenantId,
        orderNo,
        status: 'confirmed',
        companyId: customerCompanyId,
        customerCompanyName: `U16 Demand Customer ${fixtureId}`,
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: 'USD 150.00',
        promisedDate: '2099-09-01',
        linkedQuotationNo: '',
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
        balanceSummary: 'Disposable demand sourcing proof',
        nextAction: 'Source supplier',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: `CUSTOMER-${fixtureId}`,
        linesJson: [
          {
            id: salesOrderLineId,
            productId,
            requestedText: `U16 demand product ${fixtureId}`,
            productName: `U16 demand product ${fixtureId}`,
            quantity: 6,
            uom: 'pcs',
            unitPrice: 'USD 25.00',
            lineTotal: 'USD 150.00',
            reservedQty: 0,
            procuredQty: 0,
            shippedQty: 0,
            deliveredQty: 0,
            openQty: 6,
            backOrderQty: 0,
          },
        ],
        fulfillmentJson: {
          reservedQty: 0,
          procuredQty: 0,
          deliveredQty: 0,
          openQty: 6,
        },
        linkedQuotationJson: null,
        linkedShipmentsJson: [],
        timelineJson: [],
      },
    });
    await prisma.procDemandGroup.create({
      data: {
        id: demandGroupId,
        tenantId,
        label: `Demand for ${orderNo}`,
        status: 'open',
        baseCurrency: 'USD',
        sourceSalesOrderId: salesOrderId,
        sourceSalesOrderNoSnapshot: orderNo,
        sourceOrderLineIdsJson: [salesOrderLineId],
        items: {
          create: {
            id: demandItemId,
            productId,
            sku: `U16-DEMAND-${fixtureId}`,
            description: `U16 demand product ${fixtureId}`,
            needQty: 6,
            awardedQty: 0,
            uom: 'pcs',
            sourceType: 'sales_order_line',
            sourceId: salesOrderLineId,
          },
        },
      },
    });
    return {
      salesOrderId,
      demandGroupId,
      demandItemId,
      supplierCompanyId,
      productId,
      command: {
        selections: [{ supplierCompanyId, demandItemIds: [demandItemId] }],
        deadlineAt: '2026-08-15T00:00:00.000Z',
        notes: 'Disposable sales-order demand sourcing proof',
      },
    };
  }

  it('evaluates a catalog grid at each RFQ quantity and freezes the inquiry lines without leaking the grid', async () => {
    const row = await fixture();
    const schedule = { mode: 'all_units', tiers: [{ fromQuantity: '1', unitPrice: '12.5' }, { fromQuantity: '6', unitPrice: '11' }] };
    await prisma.catalogSupplierProductLink.updateMany({ where: { supplierCompanyId: row.supplierCompanyId }, data: { priceSchedule: schedule } });
    const staff: AuthUser = { ...actor, permissions: [...actor.permissions, 'pricing.cost.read', 'pricing.supplier_terms.read'] };
    const eligible = await service.getEligibleSuppliers(row.rfqId, staff);
    expect(eligible.lines.map(line => line.candidates[0]?.tierPricingBasis?.lineTotal).sort()).toEqual(['62.5', '66']);
    const limited = await service.getEligibleSuppliers(row.rfqId, actor);
    expect(limited.lines.every(line => line.candidates[0]?.tierPricingBasis === undefined)).toBe(true);
    await service.createInquiries(row.rfqId, row.command, staff, 'catalog-tiers');
    const inquiry = await prisma.procSupplierInquiry.findFirstOrThrow({ where: { tenantId, supplierCompanyId: row.supplierCompanyId }, include: { lines: true } });
    expect(inquiry.lines.map(line => line.lastKnownPrice?.toFixed()).sort()).toEqual(['11', '12.5']);
    expect(inquiry.lines.every(line => JSON.stringify(line.priceSchedule) === JSON.stringify(inquiry.lines[0]!.priceSchedule))).toBe(true);
    expect(inquiry.lines[0]!.priceSchedule).toEqual(schedule);
  });

  it('serializes concurrent same-key calls into one exact replay', async () => {
    const row = await fixture();

    const concurrent = await Promise.all([
      service.createInquiries(
        row.rfqId,
        row.command,
        actor,
        'same-key-concurrent',
      ),
      service.createInquiries(
        row.rfqId,
        row.command,
        actor,
        'same-key-concurrent',
      ),
    ]);

    expect(concurrent[1]).toEqual(concurrent[0]);
    await expect(cycleCounts(row.rfqId)).resolves.toEqual({
      operations: 1,
      groups: 1,
      inquiries: 1,
      lines: 2,
      auditEvents: 1,
    });
  });

  it('persists only included RFQ demand and restores the exclusion snapshot after reload', async () => {
    const row = await fixture();
    const reason = 'Customer will source this item independently';
    const result = await service.createInquiries(
      row.rfqId,
      {
        ...row.command,
        selections: [
          {
            supplierCompanyId: row.supplierCompanyId,
            rfqLineIds: [row.rfqLineIds[0]],
          },
        ],
        excludedLines: [{ rfqLineId: row.rfqLineIds[1], reason }],
      },
      actor,
      'excluded-rfq-line-pg',
    );
    const group = await prisma.procDemandGroup.findUnique({
      where: { id: result.demandGroupId, tenantId },
      include: { items: true },
    });

    expect(result.excludedLines).toEqual([
      {
        rfqLineId: row.rfqLineIds[1],
        requestedText: 'U14 sourcing request 2',
        reason,
      },
    ]);
    expect(group?.excludedRfqLinesJson).toEqual(result.excludedLines);
    expect(group?.items.map((item) => item.sourceId)).toEqual([
      row.rfqLineIds[0],
    ]);

    const reloaded = await service.getEligibleSuppliers(row.rfqId, actor);
    expect(reloaded.activeCycle?.excludedLines).toEqual(result.excludedLines);
    expect(reloaded.readiness).toBe('ready');
    expect(reloaded.catalogCoverage).toEqual({
      linesWithCandidates: 1,
      totalLines: 1,
    });
    await expect(cycleCounts(row.rfqId)).resolves.toEqual({
      operations: 1,
      groups: 1,
      inquiries: 1,
      lines: 1,
      auditEvents: 1,
    });
  });

  it('allows only one cycle when different keys race for the same RFQ', async () => {
    const row = await fixture();

    const results = await Promise.allSettled([
      service.createInquiries(
        row.rfqId,
        row.command,
        actor,
        'different-key-race-a',
      ),
      service.createInquiries(
        row.rfqId,
        row.command,
        actor,
        'different-key-race-b',
      ),
    ]);

    const fulfilled = results.find((result) => result.status === 'fulfilled');
    const rejected = results.find((result) => result.status === 'rejected');
    expect(fulfilled).toBeDefined();
    expect(rejected).toBeDefined();
    if (!fulfilled || fulfilled.status !== 'fulfilled') {
      throw new Error('Expected one successful sourcing cycle');
    }
    if (!rejected || rejected.status !== 'rejected') {
      throw new Error('Expected the duplicate sourcing cycle to be rejected');
    }
    expect(rejected.reason).toBeInstanceOf(ConflictException);
    const conflict = rejected.reason as ConflictException;
    expect(conflict.getStatus()).toBe(409);
    expect(conflict.getResponse()).toEqual(
      expect.objectContaining({
        code: 'RFQ_ALREADY_ROUTED',
        demandGroupId: fulfilled.value.demandGroupId,
      }),
    );
    await expect(cycleCounts(row.rfqId)).resolves.toEqual({
      operations: 1,
      groups: 1,
      inquiries: 1,
      lines: 2,
      auditEvents: 1,
    });
  });

  it('leaves zero writes for an invalid supplier and incomplete coverage', async () => {
    const row = await fixture();

    await expect(
      service.createInquiries(
        row.rfqId,
        {
          ...row.command,
          selections: [
            {
              supplierCompanyId: randomUUID(),
              rfqLineIds: row.rfqLineIds,
            },
          ],
        },
        actor,
        'invalid-supplier',
      ),
    ).rejects.toMatchObject({ status: 409 });
    await expect(
      service.createInquiries(
        row.rfqId,
        {
          ...row.command,
          selections: [
            {
              supplierCompanyId: row.supplierCompanyId,
              rfqLineIds: [row.rfqLineIds[0]],
            },
          ],
        },
        actor,
        'incomplete-coverage',
      ),
    ).rejects.toMatchObject({ status: 400 });

    await expect(cycleCounts(row.rfqId)).resolves.toEqual({
      operations: 0,
      groups: 0,
      inquiries: 0,
      lines: 0,
      auditEvents: 0,
    });
  });

  it('rolls back the whole cycle when durable audit fails after its write', async () => {
    const row = await fixture();
    const failingAudit = {
      recordEventDurably: jest.fn(
        async (...args: Parameters<AuditService['recordEventDurably']>) => {
          await audit.recordEventDurably(...args);
          throw new Error('durable audit unavailable');
        },
      ),
      rememberEvent: jest.fn(),
    };
    const failingService = new ProcurementSourcingService(
      prisma,
      tenantContext as never,
      failingAudit as never,
      demandSourcingService,
    );

    await expect(
      failingService.createInquiries(
        row.rfqId,
        row.command,
        actor,
        'audit-failure',
      ),
    ).rejects.toThrow('durable audit unavailable');

    await expect(cycleCounts(row.rfqId)).resolves.toEqual({
      operations: 0,
      groups: 0,
      inquiries: 0,
      lines: 0,
      auditEvents: 0,
    });
    expect(failingAudit.recordEventDurably).toHaveBeenCalledTimes(1);
    expect(failingAudit.rememberEvent).not.toHaveBeenCalled();
  });

  it('routes the original sales-order demand group and replays the same key exactly', async () => {
    const row = await salesOrderDemandFixture();
    const eligibility = await service.getEligibleDemandSuppliers(
      row.demandGroupId,
      actor,
    );
    expect(eligibility).toMatchObject({
      demandGroupId: row.demandGroupId,
      sourceSalesOrderId: row.salesOrderId,
      readiness: 'ready',
      lines: [
        {
          demandItemId: row.demandItemId,
          productId: row.productId,
          quantity: 6,
          candidates: [
            expect.objectContaining({
              supplierCompanyId: row.supplierCompanyId,
            }),
          ],
        },
      ],
    });

    const [first, replay] = await Promise.all([
      service.createDemandInquiries(
        row.demandGroupId,
        row.command,
        actor,
        'sales-demand-same-key',
      ),
      service.createDemandInquiries(
        row.demandGroupId,
        row.command,
        actor,
        'sales-demand-same-key',
      ),
    ]);
    expect(replay).toEqual(first);
    expect(first.demandGroupId).toBe(row.demandGroupId);

    const [groups, operations, inquiries, lines] = await Promise.all([
      prisma.procDemandGroup.findMany({
        where: { tenantId, sourceSalesOrderId: row.salesOrderId },
      }),
      prisma.procSourcingOperation.findMany({
        where: { tenantId, demandGroupId: row.demandGroupId },
      }),
      prisma.procSupplierInquiry.findMany({
        where: { tenantId, demandGroupId: row.demandGroupId },
      }),
      prisma.procSupplierInquiryLine.findMany({
        where: { tenantId, demandItemId: row.demandItemId },
      }),
    ]);
    expect(groups).toHaveLength(1);
    expect(groups[0]!.deadlineAt?.toISOString()).toBe(
      '2026-08-15T00:00:00.000Z',
    );
    expect(operations).toHaveLength(1);
    expect(operations[0].rfqId).toBeNull();
    expect(inquiries).toHaveLength(1);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      demandItemId: row.demandItemId,
      productId: row.productId,
    });
    expect(lines[0].quantity.toString()).toBe('6');
  });

  it('allows only one active sales-order sourcing cycle when different keys race', async () => {
    const row = await salesOrderDemandFixture();
    const results = await Promise.allSettled([
      service.createDemandInquiries(
        row.demandGroupId,
        row.command,
        actor,
        'sales-demand-race-a',
      ),
      service.createDemandInquiries(
        row.demandGroupId,
        row.command,
        actor,
        'sales-demand-race-b',
      ),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    await expect(
      prisma.procSupplierInquiry.count({
        where: { tenantId, demandGroupId: row.demandGroupId },
      }),
    ).resolves.toBe(1);
  });

  it.each([
    ['answered no-bid', 'answered', 0, 6],
    ['partially answered and awarded', 'partially_answered', 2, 4],
  ] as const)(
    'opens exactly one new cycle for outstanding demand after %s',
    async (_scenario, terminalStatus, awardedQty, expectedOutstandingQty) => {
      const row = await salesOrderDemandFixture();
      await service.createDemandInquiries(
        row.demandGroupId,
        row.command,
        actor,
        `sales-demand-initial-${terminalStatus}`,
      );
      await prisma.$transaction([
        prisma.procSupplierInquiry.updateMany({
          where: { tenantId, demandGroupId: row.demandGroupId },
          data: { status: terminalStatus },
        }),
        prisma.procDemandGroupItem.update({
          where: { id: row.demandItemId },
          data: { awardedQty },
        }),
      ]);

      const eligibility = await service.getEligibleDemandSuppliers(
        row.demandGroupId,
        actor,
      );
      expect(eligibility.activeCycle).toBeNull();
      expect(eligibility.lines).toEqual([
        expect.objectContaining({
          demandItemId: row.demandItemId,
          quantity: expectedOutstandingQty,
        }),
      ]);

      const attempts = await Promise.allSettled([
        service.createDemandInquiries(
          row.demandGroupId,
          row.command,
          actor,
          `sales-demand-next-a-${terminalStatus}`,
        ),
        service.createDemandInquiries(
          row.demandGroupId,
          row.command,
          actor,
          `sales-demand-next-b-${terminalStatus}`,
        ),
      ]);
      const fulfilled = attempts.filter(
        (result): result is PromiseFulfilledResult<CreateSourcingInquiriesResult> =>
          result.status === 'fulfilled',
      );
      expect(fulfilled).toHaveLength(1);
      expect(
        attempts.filter((result) => result.status === 'rejected'),
      ).toHaveLength(1);

      const nextInquiryId = fulfilled[0]!.value.inquiries[0]!.inquiryId;
      const [operationCount, inquiryCount, activeInquiryCount, nextLines] =
        await Promise.all([
          prisma.procSourcingOperation.count({
            where: { tenantId, demandGroupId: row.demandGroupId },
          }),
          prisma.procSupplierInquiry.count({
            where: { tenantId, demandGroupId: row.demandGroupId },
          }),
          prisma.procSupplierInquiry.count({
            where: {
              tenantId,
              demandGroupId: row.demandGroupId,
              status: {
                notIn: [
                  'answered',
                  'partially_answered',
                  'closed',
                  'cancelled',
                ],
              },
            },
          }),
          prisma.procSupplierInquiryLine.findMany({
            where: { tenantId, inquiryId: nextInquiryId },
          }),
        ]);
      expect(operationCount).toBe(2);
      expect(inquiryCount).toBe(2);
      expect(activeInquiryCount).toBe(1);
      expect(nextLines).toHaveLength(1);
      expect(nextLines[0]!.quantity.toString()).toBe(
        String(expectedOutstandingQty),
      );
    },
  );
});
