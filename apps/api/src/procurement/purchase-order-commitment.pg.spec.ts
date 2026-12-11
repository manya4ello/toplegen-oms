import { supplierTierBasis } from './supplier-price-tiers';
import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { AlertsService } from '../alerts/alerts.service';
import type { AuthUser } from '../auth/auth.types';
import { FinanceLedgerService } from '../balances/finance-ledger.service';
import { PrismaService } from '../database/prisma.service';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { LogisticsService } from '../logistics/logistics.service';
import { PurchaseOrderCommitmentService } from './purchase-order-commitment.service';
import { purchaseOrderInboundLockKey } from './purchase-order-inbound-lock';
import { ProcurementService } from './procurement.service';
import { stableStringify } from '../common/idempotency.service';
import { ProcurementComparisonService } from './comparison.service';
import { SupplierQualificationController } from './supplier-qualification.controller';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.U16_PURCHASE_ORDER_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('purchase-order commitment PostgreSQL contract', () => {
  const tenantId = `u16-purchase-order-pg-${randomUUID()}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u16-purchaser@example.test',
    displayName: 'U16 Purchaser',
    roles: ['purchaser'],
    permissions: [
      'purchase_order.read',
      'purchase_order.write',
      'tasks.read',
      'tasks.write',
    ],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const customerCompanyId = randomUUID();
  const supplierAId = randomUUID();
  const supplierBId = randomUUID();
  const orderId = randomUUID();
  const orderNo = `SO-U16-PG-${orderId}`;
  const demandGroupId = randomUUID();
  const demandItemIds = Array.from({ length: 4 }, () => randomUUID());
  const sourceOrderLineIds = Array.from({ length: 4 }, () => randomUUID());
  const inquiryIds = [randomUUID(), randomUUID()];
  const offerIds = [randomUUID(), randomUUID(), randomUUID()];
  const offerLineIds = Array.from({ length: 4 }, () => randomUUID());
  const awardOperationId = randomUUID();
  const graduatedBasis = supplierTierBasis({ mode: 'graduated', tiers: [{ fromQuantity: '1', unitPrice: '45' }, { fromQuantity: '6', unitPrice: '44.99' }] }, '6', 'EUR', 'USD', '1.2');
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;

  let prisma: PrismaService;
  let audit: AuditService;
  let alerts: AlertsService;
  const notify = jest.fn().mockResolvedValue(undefined);
  let service: PurchaseOrderCommitmentService;
  let purchaseOrders: Array<{
    id: string;
    supplierCompanyId: string | null;
    currencyCode: string;
  }> = [];

  beforeAll(async () => {
    process.env.DATABASE_URL = testPostgresUrl;
    process.env.DATABASE_AUTO_CONNECT = 'true';
    prisma = new PrismaService(tenantContext as never);
    await prisma.connectIfConfigured();
    audit = new AuditService(
      prisma,
      tenantContext as never,
      { get: () => undefined } as never,
    );
    const tasks = new TasksService(
      prisma,
      tenantContext as never,
      audit,
      {
        createHandoff: jest.fn(),
        cancelPendingForEntity: jest.fn(),
      } as never,
    );
    alerts = new AlertsService(prisma, audit, {} as never, { dispatch: notify } as never, tenantContext as never, tasks);
    service = new PurchaseOrderCommitmentService(
      prisma,
      tenantContext as never,
      audit,
      tasks,
      alerts,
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
    await prisma.crmCompany.createMany({
      data: [
        {
          id: customerCompanyId,
          tenantId,
          legalName: 'Disposable U16 Customer Ltd',
          displayName: 'Disposable U16 Customer',
        },
        {
          id: supplierAId,
          tenantId,
          legalName: 'Disposable Supplier A Ltd',
          displayName: 'Disposable Supplier A',
          defaultPaymentTerms: 'Net 30',
          defaultIncoterm: 'EXW',
        },
        {
          id: supplierBId,
          tenantId,
          legalName: 'Disposable Supplier B Ltd',
          displayName: 'Disposable Supplier B',
          defaultPaymentTerms: 'Net 45',
          defaultIncoterm: 'FCA',
        },
      ],
    });
    await prisma.salesOrder.create({
      data: {
        id: orderId,
        tenantId,
        orderNo,
        status: 'confirmed',
        companyId: customerCompanyId,
        customerCompanyName: 'Disposable U16 Customer',
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: 'USD 2000.00',
        promisedDate: '2099-09-30',
        linkedQuotationNo: '',
        linkedQuotationId: null,
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
        balanceSummary: 'Receivable projection exists.',
        nextAction: 'Source confirmed demand.',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: 'PO-U16-CUSTOMER-001',
        approvalContextJson: { decision: 'approved' },
        commitmentSnapshotJson: {
          currencyCode: 'USD',
          paymentTerms: 'Net 30',
          incoterm: 'EXW',
        },
        linesJson: demandItemIds.map((id, index) => ({
          id: sourceOrderLineIds[index],
          requestedText: `U16 source line ${index + 1}`,
          productName: `U16 product ${index + 1}`,
          quantity: [10, 4, 6, 8][index],
          uom: 'pcs',
          unitPrice: 'USD 50.00',
          lineTotal: 'USD 500.00',
          reservedQty: 0,
          procuredQty: 0,
          shippedQty: 0,
          deliveredQty: 0,
          openQty: [10, 4, 6, 8][index],
          backOrderQty: [10, 4, 6, 8][index],
        })),
        fulfillmentJson: {
          reservedQty: 0,
          procuredQty: 0,
          deliveredQty: 0,
          openQty: 28,
        },
        linkedQuotationJson: {},
        linkedShipmentsJson: [],
        timelineJson: [],
        confirmedAt: new Date('2099-01-01T10:00:00.000Z'),
        confirmedByUserId: actor.id,
        pricesLockedAt: new Date('2099-01-01T10:00:00.000Z'),
      },
    });
    await prisma.procDemandGroup.create({
      data: {
        id: demandGroupId,
        tenantId,
        label: 'U16 awarded demand',
        status: 'awarded',
        baseCurrency: 'USD',
        sourceSalesOrderId: orderId,
        sourceSalesOrderNoSnapshot: orderNo,
        awardedAt: new Date('2099-01-02T10:00:00.000Z'),
      },
    });
    const quantities = [10, 4, 6, 8];
    await prisma.procDemandGroupItem.createMany({
      data: demandItemIds.map((id, index) => ({
        id,
        demandGroupId,
        description: `U16 demand item ${index + 1}`,
        needQty: quantities[index]!,
        awardedQty: quantities[index]!,
        uom: 'pcs',
        sourceType: 'sales_order_line',
        sourceId: sourceOrderLineIds[index],
      })),
    });
    await prisma.procSupplierInquiry.createMany({
      data: [
        {
          id: inquiryIds[0],
          tenantId,
          inquiryNo: `INQ-U16-A-${inquiryIds[0]}`,
          status: 'answered',
          supplierCompanyName: 'Disposable Supplier A',
          supplierCompanyId: supplierAId,
          demandGroupId,
          linkedOrderNo: orderNo,
          responsibleUser: actor.displayName,
          requestedAt: new Date('2099-01-01T11:00:00.000Z'),
          linesCount: 3,
        },
        {
          id: inquiryIds[1],
          tenantId,
          inquiryNo: `INQ-U16-B-${inquiryIds[1]}`,
          status: 'answered',
          supplierCompanyName: 'Disposable Supplier B',
          supplierCompanyId: supplierBId,
          demandGroupId,
          linkedOrderNo: orderNo,
          responsibleUser: actor.displayName,
          requestedAt: new Date('2099-01-01T11:00:00.000Z'),
          linesCount: 1,
        },
      ],
    });
    await prisma.procSupplierOffer.createMany({
      data: [
        {
          id: offerIds[0],
          tenantId,
          offerNo: `OFF-U16-A-USD-${offerIds[0]}`,
          inquiryId: inquiryIds[0],
          supplierInquiryId: inquiryIds[0],
          supplierCompanyName: 'Disposable Supplier A',
          status: 'selected',
          totalAmount: 'USD 580.00',
          currencyCode: 'USD',
          leadTimeDays: 12,
          linkedOrderNo: orderNo,
          paymentTerms: 'Net 30',
          incoterm: 'EXW',
        },
        {
          id: offerIds[1],
          tenantId,
          offerNo: `OFF-U16-B-EUR-${offerIds[1]}`,
          inquiryId: inquiryIds[1],
          supplierInquiryId: inquiryIds[1],
          supplierCompanyName: 'Disposable Supplier B',
          status: 'selected',
          totalAmount: 'EUR 270.00',
          currencyCode: 'EUR',
          leadTimeDays: 18,
          linkedOrderNo: orderNo,
          paymentTerms: 'Net 45',
          incoterm: 'FCA',
        },
        {
          id: offerIds[2],
          tenantId,
          offerNo: `OFF-U16-A-EUR-${offerIds[2]}`,
          inquiryId: inquiryIds[0],
          supplierInquiryId: inquiryIds[0],
          supplierCompanyName: 'Disposable Supplier A',
          status: 'selected',
          totalAmount: 'EUR 360.00',
          currencyCode: 'EUR',
          leadTimeDays: 15,
          linkedOrderNo: orderNo,
          paymentTerms: 'Net 30',
          incoterm: 'EXW',
        },
      ],
    });
    await prisma.procSupplierOfferLine.createMany({
      data: [
        {
          id: offerLineIds[0],
          offerId: offerIds[0],
          demandItemId: demandItemIds[0],
          description: 'U16 demand item 1',
          unitPrice: 50,
          currency: 'USD',
          leadDays: 12,
        },
        {
          id: offerLineIds[1],
          offerId: offerIds[0],
          demandItemId: demandItemIds[1],
          description: 'U16 demand item 2',
          unitPrice: 20,
          currency: 'USD',
          leadDays: 12,
        },
        {
          id: offerLineIds[2],
          offerId: offerIds[1],
          demandItemId: demandItemIds[2],
          description: 'U16 demand item 3',
          unitPrice: 45,
          currency: 'EUR',
          leadDays: 18,
        },
        {
          id: offerLineIds[3],
          offerId: offerIds[2],
          demandItemId: demandItemIds[3],
          description: 'U16 demand item 4',
          unitPrice: 45,
          currency: 'EUR',
          leadDays: 15,
        },
      ],
    });
    await prisma.procDemandAwardOperation.create({
      data: {
        id: awardOperationId,
        tenantId,
        demandGroupId,
        actorUserId: actor.id,
        operationKeyHash: `u16-award-${randomUUID()}`,
        requestHash: `u16-award-request-${randomUUID()}`,
        responseJson: { demandGroupId },
      },
    });
    await prisma.procDemandAward.createMany({
      data: demandItemIds.map((demandItemId, index) => ({
        id: randomUUID(),
        tenantId,
        operationId: awardOperationId,
        demandGroupId,
        demandItemId,
        offerId: [offerIds[0], offerIds[0], offerIds[1], offerIds[2]][index]!,
        offerLineId: offerLineIds[index]!,
        quantity: quantities[index]!,
        unitPrice: index === 2 ? graduatedBasis.effectiveUnitPrice : [50, 20, 45, 45][index]!,
        ...(index === 2 ? { tierPricingBasis: graduatedBasis } : {}),
        currency: ['USD', 'USD', 'EUR', 'EUR'][index]!,
        baseCurrency: 'USD',
        supplierName:
          index === 2 ? 'Disposable Supplier B' : 'Disposable Supplier A',
        createdByUserId: actor.id,
      })),
    });
  });

  afterAll(async () => {
    if (prisma?.connectionEnabled) {
      await prisma.procPurchaseOrderCommunication.deleteMany({ where: { tenantId } });
      await prisma.finBalanceDiscrepancy.deleteMany({ where: { tenantId } });
      await prisma.finBalanceEvent.deleteMany({ where: { tenantId } });
      await prisma.finBalanceOperation.deleteMany({ where: { tenantId } });
      await prisma.finBalanceEntry.deleteMany({ where: { tenantId } });
      await prisma.sysAlert.deleteMany({ where: { tenantId } });
      await prisma.taskEvent.deleteMany({ where: { tenantId } });
      await prisma.task.deleteMany({ where: { tenantId } });
      await prisma.logInventoryMovement.deleteMany({ where: { tenantId } });
      await prisma.logShipment.deleteMany({ where: { tenantId } });
      await prisma.procPurchaseOrderLine.deleteMany({ where: { tenantId } });
      await prisma.procPurchaseOrderOperation.deleteMany({
        where: { tenantId, purchaseOrderId: { not: null } },
      });
      await prisma.procPurchaseOrder.deleteMany({ where: { tenantId } });
      await prisma.procPurchaseOrderOperation.deleteMany({ where: { tenantId } });
      await prisma.procDemandAward.deleteMany({ where: { tenantId } });
      await prisma.procDemandAwardOperation.deleteMany({ where: { tenantId } });
      await prisma.procSupplierOfferLine.deleteMany({
        where: { offer: { tenantId } },
      });
      await prisma.procSupplierOffer.deleteMany({ where: { tenantId } });
      await prisma.procSupplierInquiry.deleteMany({ where: { tenantId } });
      await prisma.procDemandGroupItem.deleteMany({ where: { demandGroup: { tenantId } } });
      await prisma.procDemandGroup.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.salesOrder.deleteMany({ where: { tenantId } });
      await prisma.procSupplierQualificationCheck.deleteMany({ where: { tenantId } });
      await prisma.procSupplierQualificationDecision.deleteMany({ where: { tenantId } });
      await prisma.procSupplierQualificationScope.deleteMany({ where: { tenantId } });
      await prisma.catalogProduct.deleteMany({ where: { tenantId } });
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

  it('converts immutable awards exactly once and splits POs by supplier and currency', async () => {
    const key = `u16-convert-${randomUUID()}`;
    const [first, replay] = await Promise.all([
      service.convertAwards(demandGroupId, actor, key),
      service.convertAwards(demandGroupId, actor, key),
    ]);

    expect(first.purchaseOrders).toHaveLength(3);
    expect(replay.purchaseOrders).toEqual(first.purchaseOrders);
    expect([first.replayed, replay.replayed].sort()).toEqual([false, true]);

    const rows = await prisma.procPurchaseOrder.findMany({
      where: { tenantId, sourceDemandGroupId: demandGroupId },
      include: { lines: true },
      orderBy: { poNo: 'asc' },
    });
    purchaseOrders = rows.map((row) => ({
      id: row.id,
      supplierCompanyId: row.supplierCompanyId,
      currencyCode: row.currencyCode,
    }));
    expect(rows).toHaveLength(3);
    expect(
      rows
        .map((row) => `${row.supplierCompanyId}:${row.currencyCode}`)
        .sort(),
    ).toEqual(
      [
        `${supplierAId}:EUR`,
        `${supplierAId}:USD`,
        `${supplierBId}:EUR`,
      ].sort(),
    );
    expect(rows.flatMap((row) => row.lines)).toHaveLength(4);
    const tierOrder = rows.find(row => row.supplierCompanyId === supplierBId)!;
    expect(tierOrder.totalAmount).toBe('EUR 269.99');
    const tierLine = tierOrder.lines[0]!;
    expect(tierLine.lineTotal.toFixed()).toBe('269.99');
    expect(tierLine.unitCost.toFixed()).toBe('44.998333');
    expect(tierLine.sourceEvidenceJson).toMatchObject({ tierPricingBasis: graduatedBasis });
    await prisma.procSupplierOfferLine.update({ where: { id: tierLine.sourceOfferLineId! }, data: { unitPrice: '99', priceSchedule: { mode: 'all_units', tiers: [{ fromQuantity: '1', unitPrice: '99' }] } } });
    const retained = await service.getWorkspace(tierOrder.id, actor);
    expect(retained.lines[0]).toMatchObject({ tierPricingBasis: graduatedBasis, lineTotal: 'EUR 269.99' });
    expect(
      rows
        .flatMap((row) => row.lines)
        .reduce((sum, line) => sum + line.quantity.toNumber(), 0),
    ).toBe(28);
    expect(await prisma.task.count({ where: { tenantId, sourceType: 'purchase_order' } })).toBe(3);
  });

  it('only reprices an amended quantity on request, preserving the award, replay safety and entered price boundaries', async () => {
    const po = await workspaceFor(supplierBId, 'EUR');
    const line = po.lines[0]!;
    const staff: AuthUser = { ...actor, permissions: [...actor.permissions, 'pricing.cost.read', 'pricing.supplier_terms.read'] };
    const request = { paymentTerms: po.purchaseOrder.paymentTerms, incoterm: po.purchaseOrder.incoterm, expectedRevision: po.purchaseOrder.revision!,
      reason: 'Accept supplier quantity and apply the awarded price grid', repriceLines: [{ lineId: line.id, quantity: '5' }] };
    await expect(service.amend(po.purchaseOrder.id, request, actor, randomUUID())).rejects.toMatchObject({ status: 403 });
    await expect(service.amend(po.purchaseOrder.id, { ...request, repriceLines: [{ lineId: line.id, quantity: '7' }] }, staff, randomUUID())).rejects.toMatchObject({ status: 409 });
    const key = randomUUID();
    const changed = await service.amend(po.purchaseOrder.id, request, staff, key);
    expect(changed.lines[0]).toMatchObject({ quantity: 5, lineTotal: 'EUR 225.00', tierPricingBasis: { appliedTier: { fromQuantity: '1', unitPrice: '45' } } });
    expect(changed.purchaseOrder.totalAmount).toBe('EUR 225.00');
    expect((await service.amend(po.purchaseOrder.id, request, staff, key)).purchaseOrder.revision).toBe(changed.purchaseOrder.revision);
    const award = await prisma.procDemandAward.findUniqueOrThrow({ where: { id: line.demandAwardId! } });
    expect(award.tierPricingBasis).toEqual(graduatedBasis);
    const restored = await service.amend(po.purchaseOrder.id, { ...request, expectedRevision: changed.purchaseOrder.revision!,
      repriceLines: [{ lineId: line.id, quantity: '6' }] }, staff, randomUUID());
    expect(restored.lines[0]?.lineTotal).toBe('EUR 269.99');
  });

  it('keeps partial confirmation exceptional, then creates one payable for full confirmation', async () => {
    const po = await workspaceFor(supplierAId, 'USD');
    await service.send(
      po.purchaseOrder.id,
      evidence(po.purchaseOrder.revision ?? 1, 'send-a-usd'),
      actor,
      `u16-send-${randomUUID()}`,
    );
    const partialLines = po.lines.map((line, index) => ({
      lineId: line.id,
      confirmedQty: index === 0 ? 0 : line.quantity,
    }));
    const partial = await service.confirm(
      po.purchaseOrder.id,
      {
        ...evidence(po.purchaseOrder.revision ?? 1, 'confirm-partial-a-usd'),
        paymentTerms: po.purchaseOrder.paymentTerms,
        incoterm: po.purchaseOrder.incoterm,
        lines: partialLines,
      },
      actor,
      `u16-partial-${randomUUID()}`,
    );
    expect(partial.purchaseOrder.status).toBe('supplier_exception');
    expect(partial.purchaseOrder.supplierException?.kind).toBe('partial_confirmation');
    expect(partial.payableIntent).toBeNull();
    expect(partial.controlledWork?.status).toBe('waiting');
    for (const [index, line] of po.lines.entries()) {
      const coverage = partial.sourceCoverage?.find(
        (item) => item.demandItemId === line.demandItemId,
      );
      expect(coverage).toMatchObject({
        confirmedQty: partialLines[index]!.confirmedQty,
        supplierOutstandingQty: line.quantity,
      });
    }

    const fullRequest = {
      ...evidence(po.purchaseOrder.revision ?? 1, 'confirm-full-a-usd'),
      paymentTerms: po.purchaseOrder.paymentTerms,
      incoterm: po.purchaseOrder.incoterm,
      lines: po.lines.map((line) => ({
        lineId: line.id,
        confirmedQty: line.quantity,
      })),
    };
    const fullKey = `u16-full-${randomUUID()}`;
    const confirmed = await service.confirm(
      po.purchaseOrder.id,
      fullRequest,
      actor,
      fullKey,
    );
    const canonicalIds = fullRequest.lines.map((line) => line.lineId).sort();
    const createdAt = Date.now();
    for (const [index, id] of canonicalIds.entries()) {
      await prisma.procPurchaseOrderLine.update({ where: { id }, data: { createdAt: new Date(createdAt + (canonicalIds.length - index) * 1000) } });
    }
    expect((await prisma.procPurchaseOrderLine.findMany({ where: { purchaseOrderId: po.purchaseOrder.id, tenantId }, orderBy: { createdAt: 'asc' } })).map((line) => line.id)).toEqual([...canonicalIds].reverse());
    await service.confirm(po.purchaseOrder.id, fullRequest, actor, fullKey);
    await service.confirm(
      po.purchaseOrder.id,
      fullRequest,
      actor,
      `u16-full-retry-${randomUUID()}`,
    );
    const saved = await prisma.procPurchaseOrder.findUniqueOrThrow({ where: { id: po.purchaseOrder.id } });
    const confirmation = saved.supplierConfirmationJson as unknown as Record<string, unknown> & { lines: Array<{ lineId: string; confirmedQty: string }> };
    expect(confirmation.lines.map((line) => line.lineId)).toEqual(canonicalIds);
    const legacyLines = [...confirmation.lines].reverse();
    const legacyHash = createHash('sha256').update(stableStringify({ paymentTerms: confirmation.paymentTerms, incoterm: confirmation.incoterm, expectedShipDate: confirmation.expectedShipDate ?? null, lines: legacyLines })).digest('hex');
    await prisma.procPurchaseOrder.update({ where: { id: saved.id }, data: { supplierConfirmationJson: { ...confirmation, lines: legacyLines, requestHash: legacyHash } as Prisma.InputJsonValue } });
    await service.confirm(po.purchaseOrder.id, fullRequest, actor, `u16-legacy-retry-${randomUUID()}`);
    await expect(service.confirm(po.purchaseOrder.id, { ...fullRequest, paymentTerms: 'Net 999' }, actor, `u16-terms-changed-${randomUUID()}`)).rejects.toThrow(/different supplier evidence/);
    const changedQuantity = { ...fullRequest, lines: fullRequest.lines.map((line, index) => ({ ...line, confirmedQty: index === 0 ? line.confirmedQty - 1 : line.confirmedQty })) };
    await expect(service.confirm(po.purchaseOrder.id, changedQuantity, actor, `u16-quantity-changed-${randomUUID()}`)).rejects.toThrow(/different supplier evidence/);
    await expect(service.confirm(po.purchaseOrder.id, changedQuantity, actor, fullKey)).rejects.toThrow();
    await prisma.procPurchaseOrder.update({ where: { id: saved.id }, data: { supplierConfirmationJson: { ...confirmation, lines: legacyLines, requestHash: '0'.repeat(64) } as Prisma.InputJsonValue } });
    await expect(service.confirm(po.purchaseOrder.id, fullRequest, actor, `u16-tampered-retry-${randomUUID()}`)).rejects.toThrow(/Stored supplier confirmation evidence is invalid/);
    await prisma.procPurchaseOrder.update({ where: { id: saved.id }, data: { supplierConfirmationJson: confirmation as Prisma.InputJsonValue } });

    expect(confirmed.purchaseOrder.status).toBe('confirmed_by_supplier');
    expect(confirmed.payableIntent).toMatchObject({
      status: 'current',
      currencyCode: 'USD',
    });
    expect(confirmed.controlledWork?.status).toBe('done');
    for (const line of po.lines) {
      const coverage = confirmed.sourceCoverage?.find(
        (item) => item.demandItemId === line.demandItemId,
      );
      expect(coverage).toMatchObject({
        confirmedQty: line.quantity,
        supplierOutstandingQty: line.quantity,
      });
    }
    expect(
      await prisma.finBalanceEntry.count({
        where: { tenantId, sourcePurchaseOrderId: po.purchaseOrder.id },
      }),
    ).toBe(1);
  });

  it('rolls back failed confirmation atomically and controls non-response and changed terms', async () => {
    const po = await workspaceFor(supplierBId, 'EUR');
    await service.send(
      po.purchaseOrder.id,
      evidence(po.purchaseOrder.revision ?? 1, 'send-b-eur'),
      actor,
      `u16-send-${randomUUID()}`,
    );
    const confirmation = {
      ...evidence(po.purchaseOrder.revision ?? 1, 'confirm-b-eur'),
      paymentTerms: po.purchaseOrder.paymentTerms,
      incoterm: po.purchaseOrder.incoterm,
      lines: po.lines.map((line) => ({
        lineId: line.id,
        confirmedQty: line.quantity,
      })),
    };
    const originalRecordEventDurably = audit.recordEventDurably.bind(audit);
    const auditSpy = jest
      .spyOn(audit, 'recordEventDurably')
      .mockImplementation(async (input, eventId, client) => {
        if (input.action === 'purchase_order.supplier_confirmed') {
          throw new Error('Injected durable audit failure');
        }
        return originalRecordEventDurably(input, eventId, client);
      });
    await expect(
      service.confirm(
        po.purchaseOrder.id,
        confirmation,
        actor,
        `u16-atomic-confirm-${randomUUID()}`,
      ),
    ).rejects.toThrow('Injected durable audit failure');
    auditSpy.mockRestore();

    const afterFailure = await service.getWorkspace(po.purchaseOrder.id, actor);
    expect(afterFailure.purchaseOrder.status).toBe('sent');
    expect(afterFailure.payableIntent).toBeNull();
    expect(afterFailure.lines.every((line) => line.confirmedQty === 0)).toBe(true);

    const nonResponse = await service.recordException(
      po.purchaseOrder.id,
      {
        ...evidence(po.purchaseOrder.revision ?? 1, 'non-response-b-eur'),
        kind: 'non_response',
        detail: 'Supplier did not answer before the agreed follow-up time.',
      },
      actor,
      `u16-non-response-${randomUUID()}`,
    );
    expect(nonResponse.purchaseOrder.supplierException?.kind).toBe('non_response');
    await service.send(
      po.purchaseOrder.id,
      evidence(po.purchaseOrder.revision ?? 1, 'resend-b-eur'),
      actor,
      `u16-resend-${randomUUID()}`,
    );
    const changedTerms = await service.confirm(
      po.purchaseOrder.id,
      {
        ...evidence(po.purchaseOrder.revision ?? 1, 'changed-terms-b-eur'),
        paymentTerms: 'Net 60',
        incoterm: po.purchaseOrder.incoterm,
        lines: confirmation.lines,
      },
      actor,
      `u16-changed-terms-${randomUUID()}`,
    );
    expect(changedTerms.purchaseOrder.supplierException?.kind).toBe('changed_terms');
    expect(changedTerms.payableIntent).toBeNull();

    const accepted = await service.confirm(
      po.purchaseOrder.id,
      {
        ...evidence(po.purchaseOrder.revision ?? 1, 'accepted-terms-b-eur'),
        paymentTerms: 'Net 60',
        incoterm: po.purchaseOrder.incoterm,
        acceptChangedTerms: true,
        lines: confirmation.lines,
      },
      actor,
      `u16-accept-terms-${randomUUID()}`,
    );
    expect(accepted.purchaseOrder.status).toBe('confirmed_by_supplier');
    expect(accepted.purchaseOrder.paymentTerms).toBe('Net 60');
    expect(
      await prisma.finBalanceEntry.count({
        where: { tenantId, sourcePurchaseOrderId: po.purchaseOrder.id },
      }),
    ).toBe(1);
  });

  it('rejects confirmation from draft and preserves cancellation across a late shipment summary', async () => {
    const po = await workspaceFor(supplierAId, 'EUR');
    await expect(
      service.confirm(
        po.purchaseOrder.id,
        {
          ...evidence(po.purchaseOrder.revision ?? 1, 'invalid-draft-confirm'),
          paymentTerms: po.purchaseOrder.paymentTerms,
          incoterm: po.purchaseOrder.incoterm,
          lines: po.lines.map((line) => ({
            lineId: line.id,
            confirmedQty: line.quantity,
          })),
        },
        actor,
        `u16-invalid-confirm-${randomUUID()}`,
      ),
    ).rejects.toThrow('cannot be confirmed from draft');

    const shipment = { id: randomUUID(), shipmentNo: 'PLANNED-U16', status: 'planned', etaDate: null, trackingRef: '' };
    await prisma.procPurchaseOrder.update({
      where: { id: po.purchaseOrder.id }, data: { linkedShipmentsJson: [shipment] },
    });
    const legacy = new ProcurementService({} as never, prisma, audit, {} as never, tenantContext as never, {} as never, {} as never);
    await legacy.getPurchaseOrderWorkspace(po.purchaseOrder.id);
    const canceled = await service.cancel(
      po.purchaseOrder.id,
      {
        expectedRevision: po.purchaseOrder.revision ?? 1,
        reason: 'Customer demand was withdrawn before supplier dispatch.',
      },
      actor,
      `u16-cancel-${randomUUID()}`,
    );
    expect(canceled.purchaseOrder.status).toBe('cancelled');
    expect(canceled.controlledWork?.status).toBe('done');
    expect(canceled.payableIntent).toBeNull();
    const where = { id: po.purchaseOrder.id };
    const persisted = await prisma.procPurchaseOrder.findUniqueOrThrow({ where });
    await legacy.syncShipmentSummary(po.purchaseOrder.id, { ...shipment, status: 'in_transit' });
    expect(await prisma.procPurchaseOrder.findUniqueOrThrow({ where })).toEqual(persisted);
    const current = await legacy.getPurchaseOrderWorkspace(po.purchaseOrder.id);
    expect(current.purchaseOrder.status).toBe('cancelled');

    // Observe completion of the real fire-and-forget persistence operation.
    const persist = legacy['persistPurchaseOrder'];
    const persistence = jest.spyOn(
      legacy as unknown as { persistPurchaseOrder: typeof persist },
      'persistPurchaseOrder',
    );
    try {
      await legacy.setLineSubstitution(po.purchaseOrder.id, current.lines[0]!.id, 'Alternative retained for history', actor);
      await persistence.mock.results[0]?.value;
    } finally {
      persistence.mockRestore();
    }
    expect(await prisma.procPurchaseOrder.findUniqueOrThrow({ where })).toMatchObject({
      status: 'cancelled',
      cancelReason: persisted.cancelReason,
      linesJson: expect.arrayContaining([
        expect.objectContaining({ id: current.lines[0]!.id, alternativeProductName: 'Alternative retained for history', isSubstitution: true }),
      ]),
    });

    const lateAlert = { entityType: 'purchase_order', entityId: po.purchaseOrder.id, category: 'new_payable' };
    const notificationsBefore = notify.mock.calls.length;
    await alerts.createAlert({
      ...lateAlert, severity: 'attention', title: 'Delayed supplier payable alert',
      detail: 'Confirmation alert producer ran after the purchase order was cancelled.', entityLabel: po.purchaseOrder.poNo,
    });
    expect(await prisma.sysAlert.count({ where: { tenantId, ...lateAlert } })).toBe(0);
    expect(notify).toHaveBeenCalledTimes(notificationsBefore);
  });

  it('cancels a confirmed PO and preserves its payable history without recording payment', async () => {
    const po = await workspaceFor(supplierAId, 'USD');
    const purchaseOrderId = po.purchaseOrder.id;
    const expectedRevision = po.purchaseOrder.revision!;
    const original = await prisma.finBalanceEntry.findUniqueOrThrow({
      where: { sourcePurchaseOrderId: purchaseOrderId },
      include: { events: true },
    });
    const openPayable = { tenantId, entityType: 'purchase_order', entityId: purchaseOrderId, category: 'new_payable', status: 'open' };
    const earlierAlert = await prisma.sysAlert.findFirstOrThrow({ where: openPayable });
    await alerts.acknowledgeAlert(earlierAlert.id, {}, { ...actor, permissions: [...actor.permissions, 'tasks.oversee'] });
    const acknowledged = await prisma.sysAlert.update({
      where: { id: earlierAlert.id },
      data: { acknowledgedAt: new Date(Date.now() - 48 * 3600 * 1000).toISOString() },
    });
    const acknowledgedTaskId = acknowledged.controlledTaskId!;
    expect(await prisma.task.findUniqueOrThrow({ where: { id: acknowledgedTaskId } })).toMatchObject({ status: 'open' });
    await alerts.createAlert({
      category: 'new_payable', entityType: 'purchase_order', entityId: purchaseOrderId,
      title: earlierAlert.title, detail: earlierAlert.detail, entityLabel: earlierAlert.entityLabel, severity: 'attention',
    });
    const payableAlert = await prisma.sysAlert.findFirstOrThrow({ where: openPayable });
    expect(payableAlert.controlledTaskId).toBe(acknowledgedTaskId);
    const alertTask = await prisma.task.findUniqueOrThrow({ where: { id: acknowledgedTaskId } });
    expect(alertTask).toMatchObject({ sourceType: 'system_alert', sourceId: acknowledged.id, status: 'open', controlVersion: 0 });
    const request = { expectedRevision, reason: 'Demand withdrawn before receipt' };
    await expect(service.cancel(purchaseOrderId, { ...request, expectedRevision: expectedRevision + 1 }, actor, randomUUID()))
      .rejects.toThrow(/revision/i);

    const originalAudit = audit.recordEventDurably.bind(audit);
    const auditSpy = jest.spyOn(audit, 'recordEventDurably').mockImplementation(async (input, id, client) => {
      if (input.action === 'purchase_order.canceled') throw new Error('Injected cancellation audit failure');
      return originalAudit(input, id, client);
    });
    try {
      await expect(service.cancel(purchaseOrderId, request, actor, randomUUID()))
        .rejects.toThrow('Injected cancellation audit failure');
    } finally {
      auditSpy.mockRestore();
    }
    expect(await service.getWorkspace(purchaseOrderId, actor)).toEqual(po);
    expect(await prisma.finBalanceEntry.findUniqueOrThrow({ where: { id: original.id }, include: { events: true } })).toEqual(original);
    expect(await prisma.sysAlert.findUniqueOrThrow({ where: { id: payableAlert.id } })).toEqual(payableAlert);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: alertTask.id } })).toEqual(alertTask);
    expect(await prisma.procPurchaseOrderOperation.count({ where: { tenantId, purchaseOrderId, kind: 'cancel' } })).toBe(0);

    const planned = await createManualShipment(purchaseOrderId, 'json');
    const { logistics, syncLinkedWorkspaces, createAlert } = manualLogistics();
    await logistics.getShipmentWorkspace(planned.id);
    let announceCancellation!: () => void;
    let releaseCancellation!: () => void;
    const cancellationWaiting = new Promise<void>((resolve) => { announceCancellation = resolve; });
    const letCancellationCommit = new Promise<void>((resolve) => { releaseCancellation = resolve; });
    const pause = jest.spyOn(audit, 'recordEventDurably').mockImplementation(async (input, id, client) => {
      if (input.action === 'purchase_order.canceled') {
        announceCancellation();
        await letCancellationCommit;
      }
      return originalAudit(input, id, client);
    });

    const attempts = [purchaseOrderId.toUpperCase(), purchaseOrderId].map((id) => ({ id, key: randomUUID() }));
    const firstCancel = service.cancel(attempts[0]!.id, request, actor, attempts[0]!.key);
    const firstOutcome = Promise.allSettled([firstCancel]);
    const race = await (async () => {
      try {
        const reachedLock = await Promise.race([cancellationWaiting.then(() => true), firstOutcome.then(() => false)]);
        if (!reachedLock) throw new Error('Cancellation completed before reaching the held audit');
        const dispatch = Promise.allSettled([logistics.updateShipmentStatus(planned.id, { status: 'dispatched' }, actor)]);
        const dispatchWaited = await observesPurchaseOrderLockWait(purchaseOrderId, dispatch);
        const second = attempts[1]!;
        return {
          dispatch, dispatchWaited,
          cancellations: Promise.allSettled([firstCancel, service.cancel(second.id, request, actor, second.key)]),
        };
      } finally {
        releaseCancellation();
        pause.mockRestore();
      }
    })();
    const results = await race.cancellations;
    expect(results.map((result) => result.status).sort()).toEqual(['fulfilled', 'rejected']);
    const winnerIndex = results.findIndex((result) => result.status === 'fulfilled');
    const winner = results[winnerIndex]!;
    if (winner.status !== 'fulfilled') throw winner.reason;
    const { id: winningId, key } = attempts[winnerIndex]!;
    const canceled = winner.value;
    expect(po.actions?.canCancel).toBe(true);
    expect(canceled.purchaseOrder).toMatchObject({ status: 'cancelled', revision: expectedRevision + 1 });
    expect(canceled.payableIntent).toMatchObject({ id: original.id, status: 'cancelled', amount: '0.00' });
    expect(canceled.controlledWork?.status).toBe('done');
    expect(canceled.actions?.canCancel).toBe(false);
    expect(await service.cancel(winningId, request, actor, key)).toEqual(canceled);
    await expect(service.cancel(winningId, { ...request, reason: 'Different reason' }, actor, key))
      .rejects.toThrow(/different/);

    const retained = await prisma.finBalanceEntry.findUniqueOrThrow({
      where: { id: original.id },
      include: { events: true },
    });
    expect(retained).toMatchObject({
      originalAmount: original.originalAmount,
      settledAmount: original.settledAmount,
      status: 'cancelled',
      resolutionOutcome: null,
      resolutionReason: null,
      revision: original.revision + 1,
    });
    expect(retained.openAmount.isZero()).toBe(true);
    expect(retained.events).toHaveLength(2);
    expect(retained.events).toContainEqual(original.events[0]);
    expect(retained.events.find((event) => event.eventType === 'obligation_cancelled')).toMatchObject({
      signedAmount: original.openAmount.negated(),
      openAmountAfter: new Prisma.Decimal(0),
      sourceType: 'purchase_order',
      sourceId: purchaseOrderId,
      actorUserId: actor.id,
      detailJson: expect.objectContaining({ reason: request.reason }),
    });
    expect(await prisma.authAuditEvent.count({
      where: { tenantId, entityId: purchaseOrderId, action: 'purchase_order.canceled' },
    })).toBe(1);
    expect(await prisma.procPurchaseOrderOperation.count({ where: { tenantId, purchaseOrderId, kind: 'cancel' } })).toBe(1);
    const ledger = new FinanceLedgerService(prisma, tenantContext as never, audit);
    await expect(ledger.updateStatus(retained.id, { status: 'settled', expectedRevision: retained.revision }, actor, randomUUID()))
      .rejects.toThrow(/cancelled balance entry is read-only/);
    expect(await prisma.finBalanceOperation.count({ where: { tenantId, balanceEntryId: retained.id } })).toBe(0);

    expect(await prisma.sysAlert.findUniqueOrThrow({ where: { id: payableAlert.id } })).toMatchObject({ status: 'acknowledged', dedupKey: null });
    expect(await prisma.task.findUniqueOrThrow({ where: { id: alertTask.id } })).toMatchObject({ status: 'canceled', controlVersion: 0 });
    expect(await prisma.taskEvent.count({ where: { tenantId, taskId: alertTask.id, eventType: 'status_changed', actorId: actor.id } })).toBe(1);
    expect((await alerts.listEntityAlerts('purchase_order', purchaseOrderId)).find((item) => item.id === payableAlert.id))
      .toMatchObject({ status: 'acknowledged' });
    expect(await prisma.sysAlert.findUniqueOrThrow({ where: { id: acknowledged.id } })).toEqual(acknowledged);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: acknowledgedTaskId } })).toMatchObject({ status: 'canceled' });

    const [dispatch] = await race.dispatch;
    expect(dispatch).toMatchObject({ status: 'rejected', reason: { message: 'Source purchase order is cancelled' } });
    expect(race.dispatchWaited).toBe(true);
    expect(await prisma.logShipment.findUniqueOrThrow({ where: { id: planned.id } })).toEqual(planned);
    expect(syncLinkedWorkspaces).not.toHaveBeenCalled();
    expect(createAlert).not.toHaveBeenCalled();
    expect(await prisma.authAuditEvent.count({ where: { tenantId, entityId: planned.id } })).toBe(0);
    await expect(logistics.updateShipmentStatus(planned.id, { status: 'closed' }, actor))
      .resolves.toMatchObject({ shipment: { status: 'closed' } });
  });

  it('refuses confirmed cancellation after manual shipment dispatch, including after explicit closure', async () => {
    const po = await workspaceFor(supplierBId, 'EUR');
    const purchaseOrderId = po.purchaseOrder.id;
    const neverDispatched = await createManualShipment(purchaseOrderId, 'json');
    const dispatched = await createManualShipment(purchaseOrderId, 'fk');
    const { logistics } = manualLogistics();
    const request = { expectedRevision: po.purchaseOrder.revision!, reason: 'Request after shipment status change' };
    try {
      await logistics.updateShipmentStatus(neverDispatched.id, { status: 'packed' }, actor);
      await logistics.updateShipmentStatus(neverDispatched.id, { status: 'closed' }, actor);
      expect((await service.getWorkspace(purchaseOrderId, actor)).actions?.canCancel).toBe(true);

      await logistics.updateShipmentStatus(dispatched.id, { status: 'dispatched' }, actor);
      expect(await prisma.logInventoryMovement.count({ where: { tenantId, purchaseOrderId } })).toBe(0);
      expect((await service.getWorkspace(purchaseOrderId, actor)).actions?.canCancel).toBe(false);
      await expect(service.cancel(purchaseOrderId, request, actor, randomUUID())).rejects.toThrow(/dispatch or receipt history/);

      await logistics.updateShipmentStatus(dispatched.id, { status: 'closed' }, actor);
      expect((await service.getWorkspace(purchaseOrderId, actor)).actions?.canCancel).toBe(false);
      await expect(service.cancel(purchaseOrderId, request, actor, randomUUID())).rejects.toThrow(/dispatch or receipt history/);

      // A stale legacy metadata write can send the old status and timeline.
      await prisma.logShipment.update({
        where: { id: dispatched.id }, data: { status: 'planned', timelineJson: [] },
      });
      expect((await service.getWorkspace(purchaseOrderId, actor)).actions?.canCancel).toBe(false);
      await expect(service.cancel(purchaseOrderId, request, actor, randomUUID())).rejects.toThrow(/dispatch or receipt history/);
    } finally {
      await prisma.logShipment.deleteMany({ where: { tenantId, id: { in: [neverDispatched.id, dispatched.id] } } });
    }
  });

  it('refuses an executed PO even with zero net received, or a payable whose open amount stayed unchanged after a finance action', async () => {
    const po = await workspaceFor(supplierBId, 'EUR');
    const purchaseOrderId = po.purchaseOrder.id;
    const payable = await prisma.finBalanceEntry.findUniqueOrThrow({ where: { sourcePurchaseOrderId: purchaseOrderId } });
    const request = { expectedRevision: po.purchaseOrder.revision!, reason: 'Request after execution' };
    const shipment = await prisma.logShipment.create({ data: {
      tenantId, sourcePurchaseOrderId: purchaseOrderId, shipmentNo: `OLD-${randomUUID()}`,
      status: 'planned', routeLabel: '', logisticsOwner: '', trackingRef: '', mode: '',
      carrierName: '', fromLocation: '', toLocation: '', customsState: '', completionSummary: '',
      nextAction: '', milestonesJson: [], loadsJson: [], receiptsJson: [], summaryJson: {}, timelineJson: [],
    } });
    const movementData = {
      tenantId, productId: 'legacy-u16-product', productName: 'Legacy U16 product', quantity: 1, uom: 'pcs',
      effectiveAt: new Date(), referenceLabel: 'U16 inbound execution evidence', note: '', actor: actor.displayName,
      inventoryEffect: '', productBalanceJson: {}, timelineJson: [],
    };
    for (const input of [
      { movementType: 'inbound_in_transit', linkedShipmentJson: { id: shipment.id } },
      { movementType: 'warehouse_receipt', linkedPurchaseOrderJson: { id: purchaseOrderId.toUpperCase() } },
      { movementType: 'purchase_order_receipt_import', purchaseOrderId },
    ]) {
      const movement = await prisma.logInventoryMovement.create({ data: { ...movementData, ...input, movementNo: randomUUID() } });
      try {
        const blocked = await service.getWorkspace(purchaseOrderId, actor);
        expect(blocked.lines.every((line) => line.receivedQty === 0)).toBe(true);
        expect(blocked.actions?.canCancel).toBe(false);
        await expect(service.cancel(purchaseOrderId, request, actor, randomUUID())).rejects.toThrow(/dispatch or receipt history/);
      } finally {
        await prisma.logInventoryMovement.delete({ where: { id: movement.id } });
      }
    }

    const ledger = new FinanceLedgerService(prisma, tenantContext as never, audit);
    const financeKey = randomUUID();
    const financeRequest = { status: 'current' as const, expectedRevision: payable.revision };
    const change = await ledger.updateStatus(payable.id.toUpperCase(), financeRequest, actor, financeKey);
    expect(await ledger.updateStatus(payable.id, financeRequest, actor, financeKey)).toEqual(change);
    const touched = await prisma.finBalanceEntry.findUniqueOrThrow({ where: { id: payable.id }, include: { events: true } });
    expect(touched.openAmount).toEqual(payable.originalAmount);
    expect((await service.getWorkspace(purchaseOrderId, actor)).actions?.canCancel).toBe(false);
    await expect(service.cancel(purchaseOrderId, request, actor, randomUUID())).rejects.toThrow(/untouched payable/);
    expect(await prisma.finBalanceEntry.findUniqueOrThrow({ where: { id: payable.id }, include: { events: true } })).toEqual(touched);
    expect(await prisma.procPurchaseOrderOperation.count({ where: { tenantId, purchaseOrderId, kind: 'cancel' } })).toBe(0);
  });

  it('checks the current decision at reviewed-line award, PO conversion and actual send, with atomic refusal and retry', async () => {
    const qualifications = new SupplierQualificationController(prisma, audit);
    const matrix = new ProcurementComparisonService(prisma, tenantContext as never, audit, {} as never);
    await prisma.crmCompanyRole.createMany({ data: [supplierAId,supplierBId].map((companyId) => ({companyId, roleType: 'supplier'})) });
    const sku = await prisma.catalogProduct.create({ data: { tenantId, defaultName: 'Qualification test valve', baseUomCode: 'pcs', categoryName: 'Valves' } });
    const orderId = randomUUID(), orderNo = 'SO-QUAL-' + orderId, sourceLineId = randomUUID();
    const sourceLine = {id:sourceLineId,requestedText:'Valve',productName:'Valve',productId:sku.id,quantity:1,
      openQty:1,reservedQty:0,procuredQty:0,uom:'pcs'};
    await prisma.salesOrder.create({data:{id:orderId,tenantId,orderNo,status:'confirmed',companyId:customerCompanyId,
      customerCompanyName:'Qualification customer',responsibleUserId:actor.id,responsibleUserName:actor.displayName,
      currencyCode:'USD',totalAmount:'USD 20.00',promisedDate:'2099-09-30',linkedQuotationNo:'',linkedRfqNo:'',
      paymentTerms:'Net 30',incoterm:'EXW',balanceSummary:'',nextAction:'Source valve',origin:'direct',
      sourceType:'customer_purchase_order',sourceReference:'QUAL-' + orderId,linesJson:[sourceLine],
      fulfillmentJson:{openQty:1},linkedQuotationJson:{},linkedShipmentsJson:[],timelineJson:[],confirmedAt:new Date()}});
    const group = await prisma.procDemandGroup.create({ data: { tenantId, label: 'Additional sourcing', status: 'open',
      baseCurrency: 'USD', sourceSalesOrderId: orderId, sourceSalesOrderNoSnapshot: orderNo } });
    const item = await prisma.procDemandGroupItem.create({ data: { demandGroupId: group.id, description: 'Valve', needQty: 1,
      awardedQty: 0, uom: 'pcs', sourceType: 'sales_order_line', sourceId: sourceLineId } });
    const inquiry = await prisma.procSupplierInquiry.create({ data: { tenantId, inquiryNo: randomUUID(), status: 'answered',
      supplierCompanyId: supplierAId, supplierCompanyName: 'Disposable Supplier A', linkedOrderNo: orderNo, demandGroupId: group.id,
      responsibleUser: actor.displayName, requestedAt: new Date(), linesCount: 1 } });
    const offer = await prisma.procSupplierOffer.create({ data: { tenantId, offerNo: randomUUID(), inquiryId: inquiry.id,
      supplierInquiryId: inquiry.id, supplierCompanyName: inquiry.supplierCompanyName, status: 'reviewed', totalAmount: 'USD 20.00',
      currencyCode: 'USD', leadTimeDays: 1, linkedOrderNo: orderNo, paymentTerms: 'Net 30', incoterm: 'EXW' } });
    const line = await prisma.procSupplierOfferLine.create({ data: {offerId: offer.id, demandItemId: item.id,
      description: 'Valve', unitPrice: 20, currency: 'USD'} });
    const scope = await qualifications.setScope({ kind: 'category', value: 'Valves', enabled: true,
      expectedRevision: 0, reason: 'Inspect safety-critical valves' },actor);
    const base = { scopeId: scope.id, criteria: 'Valve matches specification', evidence: 'Receiving Q-42',
      reason: 'Inspector decision', reviewDueAt: '2099-01-01T00:00:00Z' };
    const decide = (id: string, revision: number, outcome: string, dates = {}) => qualifications.recordDecision(id,
      { ...base, expectedRevision: revision, outcome, ...dates }, actor);
    const award = () => matrix.award(group.id, {awards: [{offerLineId: line.id, qty: 1}]}, actor, 'qualification-award');
    await expect(award()).rejects.toMatchObject({response: { reason: 'product_unverified' }});
    await prisma.procSupplierOfferLine.update({where: {id: line.id}, data: { productId: sku.id }});
    await decide(supplierBId,0,'approved');
    await expect(award()).rejects.toMatchObject({response: {reason: 'not_evaluated'}});
    const replacement = await prisma.catalogProduct.create({data: {tenantId,defaultName:'Alternative kit',categoryName:'Kits',baseUomCode:'pcs'}});
    await prisma.procDemandGroupItem.update({where: {id:item.id},data: {productId:sku.id}});
    await prisma.procSupplierOfferLine.update({where: {id:line.id},data: {alternativeProductId:replacement.id}});
    expect((await matrix.getComparison(group.id)).cells[0]?.qualification).toEqual({allowed:false,reason:'not_evaluated'});
    await expect(award()).rejects.toMatchObject({response:{reason:'not_evaluated'}});
    expect(await prisma.procDemandAward.count({where: {tenantId, demandGroupId: group.id}})).toBe(0);
    await decide(supplierAId,0,'approved');
    const awardResult = await award();
    expect(awardResult.awardIds).toHaveLength(1);
    await decide(supplierAId,1,'blocked');
    const convert = () => service.convertAwards(group.id,actor,'qualification-convert');
    await expect(convert()).rejects.toMatchObject({response: {reason:'blocked'}});
    expect(await prisma.procPurchaseOrder.count({where: {tenantId, sourceDemandGroupId: group.id}})).toBe(0);
    await decide(supplierAId,2,'exception',{validUntil: '2099-01-01T00:00:00Z'});
    const converted = await convert();
    expect(converted.purchaseOrders).toHaveLength(1);
    const poId = converted.purchaseOrders[0]!.id;
    const message = evidence(1,'qualification-send');
    const send = () => service.send(poId,message,actor,'qualification-send');
    // Let the same exception expire after conversion, without changing its revision.
    jest.useFakeTimers({ now: new Date('2099-01-01T00:00:00Z'), doNotFake: [
      'nextTick', 'queueMicrotask', 'setImmediate', 'clearImmediate', 'setTimeout', 'clearTimeout',
      'setInterval', 'clearInterval', 'hrtime', 'performance',
    ] });
    try {
      await expect(send()).rejects.toMatchObject({response: {reason: 'expired'}});
    } finally { jest.useRealTimers(); }
    const po = await prisma.procPurchaseOrder.findUniqueOrThrow({where: {id: poId}});
    const snapshots = po.linesJson as Prisma.InputJsonObject[];
    // A retained order can also contain a snapshot-only line without a catalogued substitute.
    await prisma.procPurchaseOrder.update({where: {id: poId}, data: {linesJson: [
      ...snapshots, {id: randomUUID(), productId: sku.id, isSubstitution: true, alternativeProductName: 'Unmapped kit'},
    ]}});
    await expect(send()).rejects.toMatchObject({response: {reason: 'product_unverified'}});
    expect(await prisma.procPurchaseOrderCommunication.count({where: {tenantId,purchaseOrderId:poId}})).toBe(0);

    const retainedAlternative = await prisma.catalogProduct.create({data: {tenantId,
      defaultName:'Retained alternate fitting',categoryName:'Fittings',baseUomCode:'pcs'}});
    const retainedOffer = await prisma.procSupplierOffer.create({ data: { tenantId, offerNo: randomUUID(), inquiryId: inquiry.id,
      supplierInquiryId: inquiry.id, supplierCompanyName: inquiry.supplierCompanyName, status: 'selected', totalAmount: 'USD 20.00',
      currencyCode: 'USD', leadTimeDays: 1, linkedOrderNo: orderNo, paymentTerms: 'Net 30', incoterm: 'EXW' } });
    const retainedOfferLine = await prisma.procSupplierOfferLine.create({data: {offerId:retainedOffer.id,
      productId:sku.id, alternativeProductId:retainedAlternative.id, description:'Alternate fitting',unitPrice:20}});
    const retainedScope = await qualifications.setScope({kind:'product',value:retainedAlternative.id,enabled:true,
      expectedRevision:0,reason:'Check the alternate fitting'},actor);
    await qualifications.recordDecision(supplierAId,{...base,scopeId:retainedScope.id,expectedRevision:0,outcome:'approved'},actor);
    await qualifications.recordDecision(supplierAId,{...base,scopeId:retainedScope.id,expectedRevision:1,outcome:'blocked'},actor);
    const mixedSnapshots = [...snapshots, {id: randomUUID(), productId: sku.id, isSubstitution: false,
      sourceOfferLineId: retainedOfferLine.id }];
    await prisma.procPurchaseOrder.update({where: {id: poId}, data: {linesJson: mixedSnapshots}});
    // A same-tenant offer outside the PO's sources cannot supply this line.
    await expect(send()).rejects.toMatchObject({response: {reason:'product_unverified'}});
    await prisma.procPurchaseOrder.update({where: {id: poId}, data: {sourceOfferJson: {
      ...(po.sourceOfferJson as Prisma.InputJsonObject), sources: [{id:offer.id},{id:retainedOffer.id}],
    }}});
    await expect(send()).rejects.toMatchObject({response: {code:'SUPPLIER_QUALIFICATION_REQUIRED',
      scopeKind:'product',scopeValue:retainedAlternative.id,reason:'blocked'}});
    expect(await prisma.procPurchaseOrder.findUnique({where: {id:poId}})).toMatchObject({status:'draft',sentAt:null});
    expect(await prisma.procPurchaseOrderOperation.count({where: {tenantId,purchaseOrderId:poId,kind:'send'}})).toBe(0);
    expect(await prisma.procPurchaseOrderCommunication.count({where: {tenantId,purchaseOrderId:poId}})).toBe(0);
    await prisma.procPurchaseOrder.update({where: {id: poId}, data: {linesJson: snapshots,
      sourceOfferJson: po.sourceOfferJson as Prisma.InputJsonObject }});
    await decide(supplierAId,3,'exception',{validFrom:'2020-01-01T00:00:00Z',validUntil:'2020-02-01T00:00:00Z'});
    await expect(send()).rejects.toMatchObject({response: {reason:'expired'}});
    expect(await prisma.procPurchaseOrderCommunication.count({where: {tenantId,purchaseOrderId:poId}})).toBe(0);
    // Hold the real decision transaction after its insert, before COMMIT.
    // The concurrent send must wait for the exclusive qualification lock.
    const reviewFirst = holdTransactionBeforeCommit();
    const heldReview = new SupplierQualificationController(reviewFirst.client,audit);
    const block = heldReview.recordDecision(supplierAId,{ ...base, expectedRevision:4, outcome:'blocked' },actor);
    await Promise.race([reviewFirst.staged,block]);
    const racingSend = send().then(() => null, (error: unknown) => error);
    try {
      expect(await observesAdvisoryLockWait('supplier-qualification:' + tenantId,racingSend)).toBe(true);
    } finally { reviewFirst.release(); }
    await block;
    expect(await racingSend).toMatchObject({response: {reason:'blocked'}});
    expect(await prisma.procSupplierQualificationCheck.count({where:{tenantId,subjectId:poId,action:'send'}})).toBe(0);
    expect(await prisma.procPurchaseOrderCommunication.count({where:{tenantId,purchaseOrderId:poId}})).toBe(0);
    await expect(send()).rejects.toMatchObject({response: {reason:'blocked'}});
    await decide(supplierAId,5,'exception',{validUntil:'2099-01-01T00:00:00Z'});
    // Reverse the order. The send has written its evidence in an uncommitted
    // real transaction; the next review cannot change the decision it used.
    const sendFirst = holdTransactionBeforeCommit();
    const heldSend = new PurchaseOrderCommitmentService(sendFirst.client,tenantContext as never,audit,
      new TasksService(prisma,tenantContext as never,audit,{createHandoff:jest.fn(),cancelPendingForEntity:jest.fn()} as never),alerts);
    const sending = heldSend.send(poId,message,actor,'qualification-send');
    await Promise.race([sendFirst.staged,sending]);
    const nextBlock = decide(supplierAId,6,'blocked');
    try {
      expect(await observesAdvisoryLockWait('supplier-qualification:' + tenantId,nextBlock)).toBe(true);
    } finally { sendFirst.release(); }
    await expect(sending).resolves.toMatchObject({purchaseOrder: {status:'sent'}});
    await nextBlock;
    const snapshot = await prisma.procSupplierQualificationCheck.findMany({where: {tenantId,subjectId: {in:[poId,...awardResult.awardIds]}}});
    expect(snapshot).toHaveLength(3);
    expect(snapshot).toEqual(expect.arrayContaining([
      expect.objectContaining({action:'award',evidenceJson:[expect.objectContaining({revision:1,result:'approved'})]}),
      expect.objectContaining({action:'create_from_award',evidenceJson:[expect.objectContaining({revision:3,result:'exception'})]}),
      expect.objectContaining({action:'send',evidenceJson:[expect.objectContaining({revision:6,result:'exception'})]}),
    ]));

    const legacyOffer = await prisma.procSupplierOffer.create({ data: { tenantId, offerNo: randomUUID(), inquiryId: inquiry.id,
      supplierCompanyName: inquiry.supplierCompanyName, status: 'reviewed', totalAmount: 'USD 20.00',
      currencyCode: 'USD', leadTimeDays: 1, linkedOrderNo: orderNo, paymentTerms: 'Net 30', incoterm: 'EXW' } });
    const salesProjection = { order: { id: orderId, orderNo, status: 'confirmed' }, lines: [sourceLine] };
    const legacy = new ProcurementService({ listSalesOrders: async () => [salesProjection.order],
      getSalesOrderWorkspace: async () => salesProjection } as never, prisma, audit, alerts, tenantContext as never,
      { createHandoff: jest.fn() } as never, {} as never);
    await expect(legacy.createPurchaseOrderFromOffer(legacyOffer.id,actor)).rejects.toMatchObject({response: {reason:'blocked'}});
    expect(await prisma.procPurchaseOrder.count({where: {tenantId,sourceOfferId:legacyOffer.id}})).toBe(0);
    await decide(supplierAId,7,'approved');
    const direct = await legacy.createPurchaseOrderFromOffer(legacyOffer.id,actor);
    expect(direct.purchaseOrder.status).toBe('draft');
    await decide(supplierAId,8,'blocked');
    await expect(legacy.updatePurchaseOrderStatus(direct.purchaseOrder.id,'sent',actor)).rejects.toMatchObject({response: {reason:'blocked'}});
    await decide(supplierAId,9,'approved');
    await expect(legacy.updatePurchaseOrderStatus(direct.purchaseOrder.id,'sent',actor)).resolves.toMatchObject({purchaseOrder: {status:'sent'}});
    await expect(legacy.setLineSubstitution(direct.purchaseOrder.id,direct.lines[0]!.id,'Unmapped substitute',actor))
      .rejects.toMatchObject({response: {reason:'product_unverified'}});
  });

  async function workspaceFor(supplierCompanyId: string, currencyCode: string) {
    const purchaseOrder = purchaseOrders.find(
      (row) =>
        row.supplierCompanyId === supplierCompanyId &&
        row.currencyCode === currencyCode,
    );
    if (!purchaseOrder) throw new Error(`Missing ${supplierCompanyId}/${currencyCode} PO`);
    return service.getWorkspace(purchaseOrder.id, actor);
  }

  function createManualShipment(purchaseOrderId: string, link: 'fk' | 'json') {
    return prisma.logShipment.create({ data: {
      tenantId, shipmentNo: `MANUAL-${randomUUID()}`, status: 'planned', direction: 'legacy',
      ...(link === 'fk' ? { sourcePurchaseOrderId: purchaseOrderId }
        : { linkedPurchaseOrderJson: { id: purchaseOrderId.toUpperCase() } }),
      routeLabel: '', logisticsOwner: '', trackingRef: '', mode: '', carrierName: '', fromLocation: '', toLocation: '',
      customsState: '', completionSummary: '', nextAction: '', milestonesJson: [], loadsJson: [], receiptsJson: [],
      summaryJson: {}, timelineJson: [],
    } });
  }

  function manualLogistics() {
    const syncLinkedWorkspaces = jest.fn();
    const createAlert = jest.fn().mockResolvedValue(undefined);
    const logistics = new LogisticsService(
      { hydrateShipmentWorkspace: (shipment: unknown) => shipment, syncLinkedWorkspaces } as never,
      {} as never, {} as never, {} as never, {} as never, {} as never, prisma, audit,
      { createAlert } as never, {} as never, tenantContext as never, {} as never,
    );
    return { logistics, syncLinkedWorkspaces, createAlert };
  }

  async function observesPurchaseOrderLockWait(purchaseOrderId: string, contender: Promise<unknown>) {
    return observesAdvisoryLockWait(purchaseOrderInboundLockKey(tenantId,purchaseOrderId),contender);
  }

  function holdTransactionBeforeCommit() {
    let stage!: () => void, release!: () => void;
    const staged = new Promise<void>((done) => { stage = done; });
    const barrier = new Promise<void>((done) => { release = done; });
    const client = new Proxy(prisma, { get(target,key) {
      if (key === '$transaction') return <T>(callback: (tx: Prisma.TransactionClient) => Promise<T>) =>
        target.$transaction(async (tx) => {
          const result = await callback(tx);
          stage();
          await barrier;
          return result;
        }, {timeout:30000});
      const value = Reflect.get(target,key,target);
      return typeof value === 'function' ? value.bind(target) : value;
    }});
    return {client,staged,release};
  }

  async function observesAdvisoryLockWait(lockKey: string, contender: Promise<unknown>) {
    let completed = false;
    void contender.then(() => { completed = true; }, () => { completed = true; });
    const deadline = Date.now() + 2_000;
    while (!completed && Date.now() < deadline) {
      const [result] = await prisma.$queryRaw<Array<{ waiting: boolean }>>(Prisma.sql`
        SELECT EXISTS (
          SELECT 1 FROM pg_locks
          WHERE locktype = 'advisory' AND NOT granted AND objsubid = 1
            AND database = (SELECT oid FROM pg_database WHERE datname = current_database())
            AND classid::bigint = ((hashtext(${lockKey})::bigint >> 32) & 4294967295::bigint)
            AND objid::bigint = (hashtext(${lockKey})::bigint & 4294967295::bigint)
        ) AS waiting
      `);
      if (result?.waiting) return true;
      await new Promise<void>((resolve) => setTimeout(resolve, 20));
    }
    return false;
  }

  function evidence(expectedRevision: number, externalRef: string) {
    return {
      expectedRevision,
      channel: 'email' as const,
      counterparty: 'supplier@example.test',
      occurredAt: new Date().toISOString(),
      externalRef,
      note: 'Disposable U16 PostgreSQL evidence.',
    };
  }
});
