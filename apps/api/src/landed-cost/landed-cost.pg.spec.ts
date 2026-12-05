import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { LandedCostService } from './landed-cost.service';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.U18_LANDED_COST_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('landed-cost PostgreSQL contract', () => {
  const tenantId = `u18-landed-cost-pg-${randomUUID()}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u18-cost@example.test',
    displayName: 'U18 Cost Accountant',
    roles: ['finance'],
    permissions: ['landed_cost.manage', 'pricing.cost.read'],
  };
  const companyId = randomUUID();
  const salesOrderId = randomUUID();
  const shipmentId = randomUUID();
  const demandGroupId = randomUUID();
  const demandItemId = randomUUID();
  const inquiryId = randomUUID();
  const offerId = randomUUID();
  const offerLineId = randomUUID();
  const awardOperationId = randomUUID();
  const awardId = randomUUID();
  const purchaseOrderId = randomUUID();
  const purchaseOrderLineId = randomUUID();
  const tenantContext = { getTenantId: () => tenantId };
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;

  let prisma: PrismaService;
  let service: LandedCostService;
  let connected = false;

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    connected = true;
    const audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => undefined } as never,
    );
    const currencies = {
      getRateEvidenceForDate: jest.fn(
        async (from: string, to: string, date: string) => {
          if (from === to) return { rate: '1', rateDate: date, source: 'identity' };
          if (from === 'USD' && to === 'ILS') {
            const today = new Date().toISOString().slice(0, 10);
            return {
              rate: date === today ? '3.6' : '3.5',
              rateDate: date,
              source: 'u18_fixture',
            };
          }
          return null;
        },
      ),
    };
    service = new LandedCostService(
      prisma,
      tenantContext as never,
      currencies as never,
      audit,
    );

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
    await prisma.crmCompany.create({
      data: {
        id: companyId,
        tenantId,
        legalName: 'Disposable U18 Landed Customer Ltd',
        displayName: 'Disposable U18 Landed Customer',
      },
    });
    const firstLineId = randomUUID();
    const secondLineId = randomUUID();
    await prisma.salesOrder.create({
      data: {
        id: salesOrderId,
        tenantId,
        orderNo: `SO-U18-LC-${salesOrderId}`,
        status: 'confirmed',
        companyId,
        customerCompanyName: 'Disposable U18 Landed Customer',
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: 'USD 1000.00',
        promisedDate: '2099-12-31',
        linkedQuotationNo: '',
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'DAP',
        balanceSummary: 'Disposable U18 landed-cost context.',
        nextAction: 'Reconcile actual margin.',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: 'U18-LC-SOURCE',
        approvalContextJson: { decision: 'approved' },
        commitmentSnapshotJson: { total: 1000 },
        linesJson: [
          {
            id: firstLineId,
            quantity: 2,
            productName: 'U18 Product A',
            unitCostPrice: 'USD 100.00',
          },
          {
            id: secondLineId,
            quantity: 3,
            productName: 'U18 Product B',
            unitCostPrice: 'USD 100.00',
          },
        ],
        fulfillmentJson: {},
        linkedQuotationJson: { marginPct: 50 },
        linkedShipmentsJson: [],
        timelineJson: [],
        confirmedAt: new Date('2026-01-02T10:00:00.000Z'),
        confirmedByUserId: actor.id,
        pricesLockedAt: new Date(),
      },
    });
    await prisma.procDemandGroup.create({
      data: {
        id: demandGroupId,
        tenantId,
        label: 'Disposable U18 landed-cost demand',
        status: 'awarded',
        sourceSalesOrderId: salesOrderId,
        sourceSalesOrderNoSnapshot: `SO-U18-LC-${salesOrderId}`,
      },
    });
    await prisma.procDemandGroupItem.create({
      data: {
        id: demandItemId,
        demandGroupId,
        description: 'U18 sourced products',
        needQty: 5,
        awardedQty: 5,
        uom: 'pcs',
        sourceType: 'sales_order_line',
        sourceId: firstLineId,
      },
    });
    await prisma.procSupplierInquiry.create({
      data: {
        id: inquiryId,
        tenantId,
        inquiryNo: `INQ-U18-LC-${inquiryId}`,
        status: 'answered',
        supplierCompanyName: 'Disposable U18 Supplier',
        supplierCompanyId: companyId,
        demandGroupId,
        linkedOrderNo: `SO-U18-LC-${salesOrderId}`,
        responsibleUser: actor.displayName,
        requestedAt: new Date('2026-01-01T09:00:00.000Z'),
        linesCount: 1,
      },
    });
    await prisma.procSupplierOffer.create({
      data: {
        id: offerId,
        tenantId,
        offerNo: `OFF-U18-LC-${offerId}`,
        inquiryId,
        supplierInquiryId: inquiryId,
        supplierCompanyName: 'Disposable U18 Supplier',
        status: 'selected',
        totalAmount: 'USD 550.00',
        currencyCode: 'USD',
        leadTimeDays: 5,
        linkedOrderNo: `SO-U18-LC-${salesOrderId}`,
        paymentTerms: 'Net 30',
        incoterm: 'FCA',
      },
    });
    await prisma.procSupplierOfferLine.create({
      data: {
        id: offerLineId,
        offerId,
        demandItemId,
        description: 'U18 sourced products',
        unitPrice: 110,
        currency: 'USD',
        quotedQty: 5,
        uom: 'pcs',
      },
    });
    await prisma.procDemandAwardOperation.create({
      data: {
        id: awardOperationId,
        tenantId,
        demandGroupId,
        actorUserId: actor.id,
        operationKeyHash: `u18-lc-award-${randomUUID()}`,
        requestHash: `u18-lc-award-request-${randomUUID()}`,
        responseJson: { demandGroupId },
      },
    });
    await prisma.procDemandAward.create({
      data: {
        id: awardId,
        tenantId,
        operationId: awardOperationId,
        demandGroupId,
        demandItemId,
        offerId,
        offerLineId,
        quantity: 5,
        unitPrice: 110,
        currency: 'USD',
        baseCurrency: 'USD',
        supplierName: 'Disposable U18 Supplier',
        createdByUserId: actor.id,
      },
    });
    await prisma.procPurchaseOrder.create({
      data: {
        id: purchaseOrderId,
        tenantId,
        poNo: `PO-U18-LC-${purchaseOrderId}`,
        status: 'confirmed_by_supplier',
        supplierCompanyName: 'Disposable U18 Supplier',
        supplierCompanyId: companyId,
        responsibleUser: actor.displayName,
        linkedOrderNo: `SO-U18-LC-${salesOrderId}`,
        totalAmount: 'USD 550.00',
        etaDate: '2026-02-01',
        paymentTerms: 'Net 30',
        incoterm: 'FCA',
        nextAction: 'Receive remaining quantity.',
        linesJson: [],
        linkedSalesOrderJson: { id: salesOrderId },
        sourceOfferJson: { id: offerId },
        linkedShipmentsJson: [],
        timelineJson: [],
        sourceOfferId: offerId,
        currencyCode: 'USD',
        sourceDemandGroupId: demandGroupId,
        supplierConfirmedAt: new Date('2026-01-01T10:00:00.000Z'),
      },
    });
    await prisma.procPurchaseOrderLine.create({
      data: {
        id: purchaseOrderLineId,
        tenantId,
        purchaseOrderId,
        demandAwardId: awardId,
        demandItemId,
        sourceOfferLineId: offerLineId,
        sourceSalesOrderLineId: firstLineId,
        description: 'U18 sourced products',
        quantity: 5,
        confirmedQty: 5,
        receivedQty: 3,
        uom: 'pcs',
        unitCost: 110,
        currencyCode: 'USD',
        lineTotal: 550,
        sourceEvidenceJson: { awardId },
      },
    });
    await prisma.logShipment.create({
      data: {
        id: shipmentId,
        tenantId,
        shipmentNo: `SHP-U18-LC-${shipmentId}`,
        status: 'in_transit',
        direction: 'outgoing',
        routeLabel: 'Warehouse → customer',
        logisticsOwner: actor.displayName,
        linkedSalesOrderNo: `SO-U18-LC-${salesOrderId}`,
        sourceSalesOrderId: salesOrderId,
        trackingRef: '',
        mode: 'road',
        carrierName: 'U18 fixture carrier',
        fromLocation: 'Warehouse',
        toLocation: 'Customer',
        customsState: '',
        completionSummary: 'Fixture shipment.',
        nextAction: 'Deliver.',
        linkedSalesOrderJson: { id: salesOrderId },
        milestonesJson: [],
        loadsJson: [],
        receiptsJson: [],
        packagingJson: [],
        summaryJson: {},
        timelineJson: [],
      },
    });
    await prisma.logShipmentLine.createMany({
      data: [
        {
          id: randomUUID(),
          tenantId,
          shipmentId,
          sourceSalesOrderLineId: firstLineId,
          description: 'U18 Product A',
          quantity: 2,
          uom: 'pcs',
          sourceEvidenceJson: { weightKg: 2 },
        },
        {
          id: randomUUID(),
          tenantId,
          shipmentId,
          sourceSalesOrderLineId: secondLineId,
          description: 'U18 Product B',
          quantity: 3,
          uom: 'pcs',
          sourceEvidenceJson: { weightKg: 4 },
        },
      ],
    });
  });

  afterAll(async () => {
    if (connected) {
      await prisma.landedCostAllocation.deleteMany({ where: { tenantId } });
      await prisma.landedCostEntry.deleteMany({ where: { tenantId } });
      await prisma.finMarginSnapshot.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.logShipmentLine.deleteMany({ where: { tenantId } });
      await prisma.logShipment.deleteMany({ where: { tenantId } });
      await prisma.procPurchaseOrderLine.deleteMany({ where: { tenantId } });
      await prisma.procPurchaseOrder.deleteMany({ where: { tenantId } });
      await prisma.procDemandAward.deleteMany({ where: { tenantId } });
      await prisma.procDemandAwardOperation.deleteMany({ where: { tenantId } });
      await prisma.procSupplierOfferLine.deleteMany({ where: { offerId } });
      await prisma.procSupplierOffer.deleteMany({ where: { tenantId } });
      await prisma.procSupplierInquiry.deleteMany({ where: { tenantId } });
      await prisma.procDemandGroupItem.deleteMany({ where: { demandGroupId } });
      await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
      await prisma.salesOrder.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.$disconnect();
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  it('allocates and converts one landed cost exactly once under concurrency', async () => {
    const request = {
      linkedEntityType: 'shipment' as const,
      linkedEntityId: shipmentId,
      linkedEntityNo: 'client-supplied-no-is-not-authoritative',
      costType: 'freight' as const,
      description: 'International freight',
      amount: '100.00',
      currencyCode: 'USD',
      distributionMethod: 'by_weight' as const,
    };
    const [left, right] = await Promise.all([
      service.addEntry(request, actor, 'landed-u18-same-key'),
      service.addEntry(request, actor, 'landed-u18-same-key'),
    ]);
    expect(left.id).toBe(right.id);
    expect(left.linkedEntityNo).toBe(`SHP-U18-LC-${shipmentId}`);
    const [entries, allocations] = await Promise.all([
      prisma.landedCostEntry.findMany({ where: { tenantId } }),
      prisma.landedCostAllocation.findMany({ where: { tenantId } }),
    ]);
    expect(entries).toHaveLength(1);
    expect(allocations).toHaveLength(2);
    expect(
      allocations
        .reduce((sum, allocation) => sum + allocation.amount.toNumber(), 0)
        .toFixed(2),
    ).toBe('100.00');
    expect(
      allocations
        .reduce(
          (sum, allocation) => sum + (allocation.baseAmount?.toNumber() ?? 0),
          0,
        )
        .toFixed(2),
    ).toBe('360.00');
    expect(entries[0]!.fxRateSource).toBe('u18_fixture');

    const summary = await service.getLandedCostSummary('shipment', shipmentId);
    expect(summary.baseCurrencyCode).toBe('ILS');
    expect(summary.totalBaseLandedCost).toBe('360.00');
    expect(summary.unavailableEntryCount).toBe(0);
    expect(summary.marginSnapshot).toEqual(
      expect.objectContaining({
        currencyCode: 'ILS',
        revenueAmount: '3500.00',
        plannedCostAmount: '1750.00',
        expectedCostAmount: '1980.00',
        actualCostAmount: '1188.00',
        landedCostAmount: '360.00',
        currencyEffectAmount: '55.00',
        plannedMarginPct: '50.0000',
        expectedMarginPct: '33.1429',
        actualMarginPct: '55.7714',
        calculationState: 'available',
      }),
    );
  });

  it('keeps rounded base-currency allocations equal to the entry total', async () => {
    const entry = await service.addEntry(
      {
        linkedEntityType: 'shipment',
        linkedEntityId: shipmentId,
        linkedEntityNo: `SHP-U18-LC-${shipmentId}`,
        costType: 'handling',
        description: 'Small handling adjustment',
        amount: '0,02',
        currencyCode: 'USD',
        distributionMethod: 'equal',
      },
      actor,
      'landed-u18-base-rounding',
    );
    const [persisted, allocations] = await Promise.all([
      prisma.landedCostEntry.findUniqueOrThrow({ where: { id: entry.id } }),
      prisma.landedCostAllocation.findMany({
        where: { tenantId, landedCostEntryId: entry.id },
      }),
    ]);
    expect(persisted.amount.toFixed(2)).toBe('0.02');
    const allocatedBase = allocations.reduce(
      (sum, allocation) => sum.add(allocation.baseAmount ?? 0),
      new Prisma.Decimal(0),
    );
    expect(allocatedBase.toFixed(2)).toBe(persisted.baseAmount?.toFixed(2));
  });

  it('keeps missing FX unavailable instead of converting it as zero or 1:1', async () => {
    const entry = await service.addEntry(
      {
        linkedEntityType: 'shipment',
        linkedEntityId: shipmentId,
        linkedEntityNo: `SHP-U18-LC-${shipmentId}`,
        costType: 'customs',
        description: 'Customs fee without FX evidence',
        amount: '200.00',
        currencyCode: 'TRY',
        distributionMethod: 'equal',
      },
      actor,
      'landed-u18-missing-fx',
    );
    expect(entry.baseAmount).toBeNull();
    const summary = await service.getLandedCostSummary('shipment', shipmentId);
    expect(summary.totalBaseLandedCost).toBeNull();
    expect(summary.unavailableEntryCount).toBe(1);
    expect(summary.totalLandedCost).toBe('unavailable');
    expect(summary.distributionWarnings.join(' ')).toContain('FX unavailable');
  });

  it('voids without deleting allocation history', async () => {
    const entry = await prisma.landedCostEntry.findFirstOrThrow({
      where: { tenantId, currencyCode: 'USD' },
    });
    const allocationCount = await prisma.landedCostAllocation.count({
      where: { tenantId, landedCostEntryId: entry.id },
    });
    await service.deleteEntry(entry.id, actor, 'landed-u18-void');
    const voided = await prisma.landedCostEntry.findUniqueOrThrow({
      where: { id: entry.id },
    });
    expect(voided.status).toBe('voided');
    expect(voided.voidedByUserId).toBe(actor.id);
    expect(
      await prisma.landedCostAllocation.count({
        where: { tenantId, landedCostEntryId: entry.id },
      }),
    ).toBe(allocationCount);
  });
});
