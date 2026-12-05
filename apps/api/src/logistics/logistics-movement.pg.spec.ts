import { randomUUID } from 'node:crypto';
import { ConflictException, ForbiddenException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TasksService } from '../tasks/tasks.service';
import { AuditService } from '../users/audit.service';
import { PurchaseOrderReceiptImportService } from '../procurement/purchase-order-receipt-import.service';
import { InventoryService } from '../inventory/inventory.service';
import { purchaseOrderInboundLockKey } from '../procurement/purchase-order-inbound-lock';
import { LogisticsMovementService } from './logistics-movement.service';
import { DeliveryQualityService } from './delivery-quality.service';

jest.setTimeout(90_000);

const testPostgresUrl = process.env.TEST_POSTGRES_URL;
const describePostgres =
  process.env.U17_LOGISTICS_PG_TESTS === 'true' && testPostgresUrl
    ? describe
    : describe.skip;

describePostgres('logistics movement PostgreSQL contract', () => {
  const tenantId = `u17-logistics-pg-${randomUUID()}`;
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId,
    login: 'u17-logistician@example.test',
    displayName: 'U17 Logistician',
    roles: ['logistician'],
    permissions: [
      'shipment.read',
      'shipment.write',
      'inventory.read',
      'tasks.read',
      'tasks.write',
    ],
  };
  const tenantContext = { getTenantId: () => tenantId };
  const customerCompanyId = randomUUID();
  const supplierCompanyId = randomUUID();
  const productId = randomUUID();
  const salesOrderId = randomUUID();
  const salesOrderLineId = randomUUID();
  const demandGroupId = randomUUID();
  const demandItemId = randomUUID();
  const inquiryId = randomUUID();
  const offerId = randomUUID();
  const offerLineId = randomUUID();
  const awardOperationId = randomUUID();
  const demandAwardId = randomUUID();
  const purchaseOrderId = randomUUID();
  const purchaseOrderLineId = randomUUID();
  const originalDatabaseUrl = process.env.DATABASE_URL;
  const originalDatabaseAutoConnect = process.env.DATABASE_AUTO_CONNECT;

  let prisma: PrismaService;
  let service: LogisticsMovementService;
  let receiptService: PurchaseOrderReceiptImportService;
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
    const tasks = new TasksService(
      prisma,
      tenantContext as never,
      audit,
      {
        createHandoff: jest.fn(),
        cancelPendingForEntity: jest.fn(),
      } as never,
    );
    service = new LogisticsMovementService(
      prisma,
      tenantContext as never,
      audit,
      tasks,
      { createAlert: jest.fn().mockResolvedValue(undefined) } as never,
      { invalidateCache: jest.fn() } as never,
    );
    receiptService = new PurchaseOrderReceiptImportService(
      prisma,
      tenantContext as never,
      {} as never,
      audit,
      { invalidateCache: jest.fn() } as never,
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
          legalName: 'Disposable U17 Customer Ltd',
          displayName: 'Disposable U17 Customer',
        },
        {
          id: supplierCompanyId,
          tenantId,
          legalName: 'Disposable U17 Supplier Ltd',
          displayName: 'Disposable U17 Supplier',
        },
      ],
    });
    await prisma.catalogProduct.create({
      data: {
        id: productId,
        tenantId,
        internalCode: `U17-${productId}`,
        defaultName: 'Disposable U17 Product',
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
      },
    });
    await prisma.salesOrder.create({
      data: {
        id: salesOrderId,
        tenantId,
        orderNo: `SO-U17-${salesOrderId}`,
        status: 'confirmed',
        companyId: customerCompanyId,
        customerCompanyName: 'Disposable U17 Customer',
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: 'USD 1000.00',
        promisedDate: '2099-12-31',
        linkedQuotationNo: '',
        linkedQuotationId: null,
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'DAP',
        balanceSummary: 'Disposable U17 receivable context.',
        nextAction: 'Receive and allocate stock.',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: 'U17-CUSTOMER-PO',
        approvalContextJson: { decision: 'approved' },
        commitmentSnapshotJson: { quantity: 10 },
        linesJson: [
          {
            id: salesOrderLineId,
            productId,
            requestedText: 'Disposable U17 Product',
            productName: 'Disposable U17 Product',
            quantity: 10,
            uom: 'pcs',
            unitPrice: 'USD 100.00',
            lineTotal: 'USD 1000.00',
            reservedQty: 0,
            procuredQty: 10,
            shippedQty: 0,
            deliveredQty: 0,
            openQty: 10,
            backOrderQty: 10,
          },
        ],
        fulfillmentJson: { deliveredQty: 0, openQty: 10 },
        linkedQuotationJson: {},
        linkedShipmentsJson: [],
        timelineJson: [],
        confirmedAt: new Date(),
        confirmedByUserId: actor.id,
        pricesLockedAt: new Date(),
      },
    });
    await prisma.procDemandGroup.create({
      data: {
        id: demandGroupId,
        tenantId,
        label: 'Disposable U17 demand',
        status: 'awarded',
        sourceSalesOrderId: salesOrderId,
        sourceSalesOrderNoSnapshot: `SO-U17-${salesOrderId}`,
      },
    });
    await prisma.procDemandGroupItem.create({
      data: {
        id: demandItemId,
        demandGroupId,
        productId,
        description: 'Disposable U17 Product',
        needQty: 10,
        awardedQty: 10,
        uom: 'pcs',
        sourceType: 'sales_order_line',
        sourceId: salesOrderLineId,
      },
    });
    await prisma.procSupplierInquiry.create({
      data: {
        id: inquiryId,
        tenantId,
        inquiryNo: `INQ-U17-${inquiryId}`,
        status: 'answered',
        supplierCompanyName: 'Disposable U17 Supplier',
        supplierCompanyId,
        demandGroupId,
        linkedOrderNo: `SO-U17-${salesOrderId}`,
        responsibleUser: actor.displayName,
        requestedAt: new Date(),
        linesCount: 1,
      },
    });
    await prisma.procSupplierOffer.create({
      data: {
        id: offerId,
        tenantId,
        offerNo: `OFF-U17-${offerId}`,
        inquiryId,
        supplierInquiryId: inquiryId,
        supplierCompanyName: 'Disposable U17 Supplier',
        status: 'selected',
        totalAmount: 'USD 500.00',
        currencyCode: 'USD',
        leadTimeDays: 5,
        linkedOrderNo: `SO-U17-${salesOrderId}`,
        paymentTerms: 'Net 30',
        incoterm: 'FCA',
      },
    });
    await prisma.procSupplierOfferLine.create({
      data: {
        id: offerLineId,
        offerId,
        demandItemId,
        productId,
        description: 'Disposable U17 Product',
        unitPrice: 50,
        currency: 'USD',
        quotedQty: 10,
        uom: 'pcs',
      },
    });
    await prisma.procDemandAwardOperation.create({
      data: {
        id: awardOperationId,
        tenantId,
        demandGroupId,
        actorUserId: actor.id,
        operationKeyHash: `u17-award-${randomUUID()}`,
        requestHash: `u17-award-request-${randomUUID()}`,
        responseJson: { demandGroupId },
      },
    });
    await prisma.procDemandAward.create({
      data: {
        id: demandAwardId,
        tenantId,
        operationId: awardOperationId,
        demandGroupId,
        demandItemId,
        offerId,
        offerLineId,
        quantity: 10,
        unitPrice: 50,
        currency: 'USD',
        baseCurrency: 'USD',
        supplierName: 'Disposable U17 Supplier',
        createdByUserId: actor.id,
      },
    });
    await prisma.procPurchaseOrder.create({
      data: {
        id: purchaseOrderId,
        tenantId,
        poNo: `PO-U17-${purchaseOrderId}`,
        status: 'confirmed_by_supplier',
        supplierCompanyName: 'Disposable U17 Supplier',
        supplierCompanyId,
        responsibleUser: actor.displayName,
        linkedOrderNo: `SO-U17-${salesOrderId}`,
        totalAmount: 'USD 500.00',
        etaDate: '2099-12-01',
        paymentTerms: 'Net 30',
        incoterm: 'FCA',
        nextAction: 'Create inbound shipment.',
        linesJson: [],
        linkedSalesOrderJson: {
          id: salesOrderId,
          orderNo: `SO-U17-${salesOrderId}`,
        },
        sourceOfferJson: { id: offerId },
        linkedShipmentsJson: [],
        timelineJson: [],
        sourceOfferId: offerId,
        currencyCode: 'USD',
        sourceDemandGroupId: demandGroupId,
        supplierConfirmedAt: new Date(),
      },
    });
    await prisma.procPurchaseOrderLine.create({
      data: {
        id: purchaseOrderLineId,
        tenantId,
        purchaseOrderId,
        demandAwardId,
        demandItemId,
        sourceOfferLineId: offerLineId,
        sourceSalesOrderLineId: salesOrderLineId,
        productId,
        description: 'Disposable U17 Product',
        quantity: 10,
        confirmedQty: 10,
        uom: 'pcs',
        unitCost: 50,
        currencyCode: 'USD',
        lineTotal: 500,
        sourceEvidenceJson: { demandAwardId },
      },
    });
  });

  it('serializes a real PostgreSQL race between direct receipt and inbound shipment', async () => {
    const importId = randomUUID();
    const attachmentId = randomUUID();
    const directKey = `pg-direct-race-${randomUUID()}`;
    const shipmentKey = `pg-shipment-race-${randomUUID()}`;
    await prisma.attachment.create({
      data: {
        id: attachmentId,
        tenantId,
        entityType: 'purchase_order',
        entityId: purchaseOrderId,
        entityLabel: `PO-U17-${purchaseOrderId}`,
        fileName: 'receipt-race.xlsx',
        fileSize: 100,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        category: 'purchase_order_receipt_source',
        uploadedBy: actor.displayName,
        uploadedByUserId: actor.id,
        operationKeyHash: `pg-attachment-${randomUUID()}`,
        operationRequestHash: `pg-attachment-request-${randomUUID()}`,
        contentHash: `pg-content-${randomUUID()}`,
      },
    });
    await prisma.procPurchaseOrderReceiptImport.create({
      data: {
        id: importId,
        tenantId,
        purchaseOrderId,
        actorUserId: actor.id,
        status: 'previewed',
        fileName: 'receipt-race.xlsx',
        fileSize: 100,
        mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        contentHash: `pg-workbook-${randomUUID()}`,
        attachmentId,
        fingerprint: `pg-fingerprint-${randomUUID()}`,
        previewOperationKeyHash: `pg-preview-key-${randomUUID()}`,
        previewRequestHash: `pg-preview-request-${randomUUID()}`,
        mappingJson: { supplierCode: 'A', quantity: 'B', headerRow: 1, dataStartRow: 2 },
        rowsJson: [{
          rowNumber: 2,
          supplierCode: 'SUP-1',
          internalSku: '',
          quantity: '1',
          status: 'matched',
          purchaseOrderLineId,
          productId,
          productName: 'Disposable U17 Product',
          uom: 'pcs',
          messages: [],
          deferredFields: [],
        }],
        columnsJson: [{ column: 'A', heading: 'Supplier code' }],
        countsJson: { total: 1, matched: 1, unmatched: 0, duplicate: 0, invalid: 0, excluded: 0 },
        previewHash: 'pg-race-preview-hash',
      },
    });

    let releaseBlocker!: () => void;
    const blockerRelease = new Promise<void>((resolve) => {
      releaseBlocker = resolve;
    });
    let announceBlocker!: () => void;
    const blockerReady = new Promise<void>((resolve) => {
      announceBlocker = resolve;
    });
    const blocker = prisma.$transaction(async (tx) => {
      await tx.$executeRaw(
        Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${purchaseOrderInboundLockKey(tenantId, purchaseOrderId)}))`,
      );
      announceBlocker();
      await blockerRelease;
    });
    await blockerReady;

    const direct = receiptService.confirm(
      purchaseOrderId,
      importId,
      {
        previewHash: 'pg-race-preview-hash',
        acknowledgeExcludedRows: false,
        location: 'PG race warehouse',
      },
      actor,
      directKey,
    );
    const shipment = service.createInboundShipment(
      purchaseOrderId,
      { lines: [{ sourceLineId: purchaseOrderLineId, quantity: 1 }] },
      actor,
      shipmentKey,
    );
    await new Promise<void>((resolve) => setTimeout(resolve, 100));
    releaseBlocker();
    const outcomes = await Promise.allSettled([direct, shipment]);
    await blocker;

    expect(outcomes.filter((outcome) => outcome.status === 'fulfilled')).toHaveLength(1);
    expect(outcomes.filter((outcome) => outcome.status === 'rejected')).toHaveLength(1);
    const [appliedImports, inboundShipments] = await Promise.all([
      prisma.procPurchaseOrderReceiptImport.count({
        where: { id: importId, tenantId, status: 'applied' },
      }),
      prisma.logShipment.count({
        where: { tenantId, sourcePurchaseOrderId: purchaseOrderId },
      }),
    ]);
    expect(appliedImports + inboundShipments).toBe(1);

    // Restore the fixture for the remaining logistics contract cases.
    await prisma.logInventoryMovement.deleteMany({
      where: { tenantId, purchaseOrderId },
    });
    await prisma.logShipmentDiscrepancy.deleteMany({
      where: { tenantId, shipment: { sourcePurchaseOrderId: purchaseOrderId } },
    });
    await prisma.logShipmentEvent.deleteMany({
      where: { tenantId, shipment: { sourcePurchaseOrderId: purchaseOrderId } },
    });
    await prisma.logShipmentLine.deleteMany({
      where: { tenantId, shipment: { sourcePurchaseOrderId: purchaseOrderId } },
    });
    await prisma.logShipmentOperation.deleteMany({ where: { tenantId } });
    await prisma.logShipment.deleteMany({
      where: { tenantId, sourcePurchaseOrderId: purchaseOrderId },
    });
    await prisma.procPurchaseOrderReceiptImport.delete({ where: { id: importId } });
    await prisma.attachment.delete({ where: { id: attachmentId } });
    await prisma.procPurchaseOrderLine.update({
      where: { id: purchaseOrderLineId },
      data: { receivedQty: 0 },
    });
    await prisma.procPurchaseOrder.update({
      where: { id: purchaseOrderId },
      data: { status: 'confirmed_by_supplier', linkedShipmentsJson: [], timelineJson: [] },
    });
  });

  afterAll(async () => {
    if (connected) {
      await prisma.shipmentDeliveryProof.deleteMany({ where: { tenantId } });
      await prisma.shipmentQualityRelease.deleteMany({ where: { tenantId } });
      await prisma.salesDeliveryCommitment.deleteMany({ where: { tenantId } });
      await prisma.logInventoryMovement.deleteMany({ where: { tenantId } });
      await prisma.logShipmentDiscrepancy.deleteMany({ where: { tenantId } });
      await prisma.logShipmentEvent.deleteMany({ where: { tenantId } });
      await prisma.logShipmentLine.deleteMany({ where: { tenantId } });
      await prisma.logInventoryAllocation.deleteMany({ where: { tenantId } });
      await prisma.logShipmentOperation.deleteMany({ where: { tenantId } });
      await prisma.logShipment.deleteMany({ where: { tenantId } });
      await prisma.taskEvent.deleteMany({ where: { tenantId } });
      await prisma.task.deleteMany({ where: { tenantId } });
      await prisma.authAuditEvent.deleteMany({ where: { tenantId } });
      await prisma.procPurchaseOrderReceiptImport.deleteMany({ where: { tenantId } });
      await prisma.attachment.deleteMany({ where: { tenantId } });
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
      await prisma.catalogProduct.deleteMany({ where: { tenantId } });
      await prisma.crmCompany.deleteMany({ where: { tenantId } });
      await prisma.authUser.deleteMany({ where: { tenantId } });
      await prisma.$disconnect();
      connected = false;
    }
    if (originalDatabaseUrl === undefined) delete process.env.DATABASE_URL;
    else process.env.DATABASE_URL = originalDatabaseUrl;
    if (originalDatabaseAutoConnect === undefined) {
      delete process.env.DATABASE_AUTO_CONNECT;
    } else {
      process.env.DATABASE_AUTO_CONNECT = originalDatabaseAutoConnect;
    }
  });

  it('shows the current tenant catalog name in persisted bulk and detail balances while retaining SO descriptions', async () => {
    const labelProductId = `a${randomUUID().slice(1)}`;
    const ledgerProductId = labelProductId.toUpperCase();
    const legacyProductId = `legacy-SKU-${randomUUID()}`;
    const firstId = randomUUID();
    const secondId = randomUUID();
    const legacyMovementId = randomUUID();
    const originalName = 'U17 catalog identity';
    const currentName = 'U17 renamed catalog identity';
    const firstDescription = 'SO private description one';
    const secondDescription = 'SO private description two';
    await prisma.catalogProduct.create({ data: {
      id: labelProductId, tenantId, internalCode: `U17-LABEL-${labelProductId}`,
      defaultName: originalName, baseUomCode: 'pcs', lifecycleStatus: 'active',
    } });
    try {
      for (const [index, row] of [
        { id: firstId, movementType: 'opening_balance', name: firstDescription, quantity: 10 },
        { id: secondId, movementType: 'stock_allocation', name: secondDescription, quantity: 3 },
      ].entries()) {
        await prisma.logInventoryMovement.create({ data: {
          id: row.id, tenantId, movementNo: `IMV-U17-LABEL-${index}-${labelProductId}`,
          movementType: row.movementType, productId: ledgerProductId, productName: row.name,
          quantity: new Prisma.Decimal(row.quantity), uom: 'pcs',
          fromBucket: index === 0 ? null : 'main_warehouse_on_hand',
          toBucket: index === 0 ? 'main_warehouse_on_hand' : 'allocated',
          effectiveAt: new Date(), referenceLabel: `U17 SO ${index + 1}`,
          note: '', actor: actor.displayName, inventoryEffect: '',
          productBalanceJson: { productId: ledgerProductId, productName: row.name,
            onHandQty: 10, reservedQty: index === 0 ? 0 : 3, availableQty: index === 0 ? 10 : 7,
            inboundQty: 0, outboundQty: 0, quarantineQty: 0, identities: [], lastMovementAt: new Date().toISOString() },
          timelineJson: [],
        } });
      }
      await prisma.logInventoryMovement.create({ data: {
        id: legacyMovementId, tenantId, movementNo: `IMV-U17-LEGACY-${legacyMovementId}`,
        movementType: 'opening_balance', productId: legacyProductId,
        productName: 'Legacy customer-specific SO description', quantity: new Prisma.Decimal(2),
        uom: 'pcs', fromBucket: null, toBucket: 'main_warehouse_on_hand', effectiveAt: new Date(),
        referenceLabel: 'U17 legacy SO', note: '', actor: actor.displayName, inventoryEffect: '',
        productBalanceJson: { productId: legacyProductId, productName: 'Legacy customer-specific SO description',
          onHandQty: 2, reservedQty: 0, availableQty: 2, inboundQty: 0, outboundQty: 0,
          quarantineQty: 0, identities: [], lastMovementAt: new Date().toISOString() },
        timelineJson: [],
      } });

      const inventory = () => new InventoryService(
        {} as never, {} as never, {} as never, prisma,
        {} as never, tenantContext as never,
      );
      const firstReader = inventory();
      await firstReader.onModuleInit();
      const before = (await firstReader.getInventoryWorkspace()).balances.find((row) => row.productId === ledgerProductId);
      expect(before).toMatchObject({ productId: ledgerProductId, productName: originalName, onHandQty: 10, reservedQty: 3, availableQty: 7 });
      expect((await firstReader.getInventoryWorkspace()).balances.find((row) => row.productId === legacyProductId))
        .toMatchObject({ productName: legacyProductId, onHandQty: 2, availableQty: 2 });
      expect((await firstReader.getMovementWorkspace(firstId)).movement.productName).toBe(firstDescription);
      expect((await firstReader.getMovementWorkspace(legacyMovementId)).productBalance.productName).toBe(legacyProductId);

      await prisma.catalogProduct.update({ where: { id: labelProductId }, data: { defaultName: currentName } });
      const renamed = (await firstReader.getInventoryWorkspace()).balances.find((row) => row.productId === ledgerProductId);
      expect(renamed).toMatchObject({ productName: currentName, onHandQty: 10, reservedQty: 3, availableQty: 7 });
      expect((await firstReader.getMovementWorkspace(secondId)).productBalance.productName).toBe(currentName);
      expect((await firstReader.getMovementWorkspace(secondId)).movement.productName).toBe(secondDescription);

      const reloaded = inventory();
      await reloaded.onModuleInit();
      expect((await reloaded.getInventoryWorkspace()).balances.find((row) => row.productId === ledgerProductId))
        .toMatchObject({ productName: currentName, onHandQty: 10, reservedQty: 3, availableQty: 7 });
      expect((await reloaded.getMovementWorkspace(firstId)).productBalance.productName).toBe(currentName);
      expect((await reloaded.getInventoryWorkspace()).balances.find((row) => row.productId === legacyProductId)?.productName).toBe(legacyProductId);
      expect((await reloaded.getMovementWorkspace(legacyMovementId)).productBalance.productName).toBe(legacyProductId);
      const stored = await prisma.logInventoryMovement.findMany({ where: { tenantId, productId: ledgerProductId }, orderBy: { movementNo: 'asc' } });
      expect(stored.map((row) => row.productName)).toEqual([firstDescription, secondDescription]);
      expect((stored[0]?.productBalanceJson as { productName: string }).productName).toBe(firstDescription);

      await prisma.catalogProduct.delete({ where: { id: labelProductId } });
      expect((await reloaded.getInventoryWorkspace()).balances.find((row) => row.productId === ledgerProductId)?.productName).toBe(ledgerProductId);
      expect((await reloaded.getMovementWorkspace(firstId)).productBalance.productName).toBe(ledgerProductId);
    } finally {
      await prisma.logInventoryMovement.deleteMany({ where: { tenantId, id: { in: [firstId, secondId, legacyMovementId] } } });
      await prisma.catalogProduct.deleteMany({ where: { id: labelProductId, tenantId } });
    }
  });

  it('reconciles partial inbound, shortage replacement, allocation, and partial customer delivery', async () => {
    const createKey = `u17-inbound-${randomUUID()}`;
    const inboundBody = {
      lines: [{ sourceLineId: purchaseOrderLineId, quantity: 10 }],
    };
    const [first, replay] = await Promise.all([
      service.createInboundShipment(purchaseOrderId, inboundBody, actor, createKey),
      service.createInboundShipment(purchaseOrderId, inboundBody, actor, createKey),
    ]);
    expect(replay.shipment.id).toBe(first.shipment.id);
    expect(await prisma.logShipment.count({ where: { tenantId, direction: 'incoming' } })).toBe(1);

    const inboundLineId = first.loads[0]!.id;
    const dispatchBody = {
      loadId: inboundLineId,
      quantity: 6,
      location: 'Supplier dock',
      expectedRevision: first.shipment.revision,
    };
    const dispatchKey = `u17-dispatch-${randomUUID()}`;
    const dispatched = await service.registerDispatch(
      first.shipment.id,
      dispatchBody,
      actor,
      dispatchKey,
    );
    await service.registerDispatch(first.shipment.id, dispatchBody, actor, dispatchKey);
    expect(await prisma.logShipmentEvent.count({ where: { tenantId, eventType: 'supplier_dispatch' } })).toBe(1);
    expect(await prisma.logInventoryMovement.count({ where: { tenantId, movementType: 'inbound_in_transit' } })).toBe(1);
    await expect(
      service.registerDispatch(
        first.shipment.id,
        { ...dispatchBody, quantity: 5 },
        actor,
        dispatchKey,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    const received = await service.registerReceipt(
      first.shipment.id,
      {
        loadId: inboundLineId,
        quantity: 4,
        location: 'Main warehouse',
        expectedRevision: dispatched.shipment.revision,
      },
      actor,
      `u17-receipt-${randomUUID()}`,
    );
    expect(received.loads[0]).toMatchObject({ receivedQty: 4, remainingQty: 6 });

    const shortage = await service.reportDiscrepancy(
      first.shipment.id,
      {
        lineId: inboundLineId,
        kind: 'shortage',
        quantity: 2,
        note: 'Supplier confirmed two pieces missing from this dispatch.',
        expectedRevision: received.shipment.revision,
      },
      actor,
      `u17-shortage-${randomUUID()}`,
    );
    expect(shortage.discrepancies).toEqual(
      expect.arrayContaining([expect.objectContaining({ kind: 'shortage', status: 'open', quantity: 2 })]),
    );

    const replacement = await service.createInboundShipment(
      purchaseOrderId,
      { lines: [{ sourceLineId: purchaseOrderLineId, quantity: 2 }] },
      actor,
      `u17-replacement-${randomUUID()}`,
    );
    const replacementLineId = replacement.loads[0]!.id;
    const replacementDispatch = await service.registerDispatch(
      replacement.shipment.id,
      {
        loadId: replacementLineId,
        quantity: 2,
        location: 'Supplier dock',
        expectedRevision: replacement.shipment.revision,
      },
      actor,
      `u17-replacement-dispatch-${randomUUID()}`,
    );
    await service.registerReceipt(
      replacement.shipment.id,
      {
        loadId: replacementLineId,
        quantity: 2,
        location: 'Main warehouse',
        expectedRevision: replacementDispatch.shipment.revision,
      },
      actor,
      `u17-replacement-receipt-${randomUUID()}`,
    );

    const remainingDispatch = await service.registerDispatch(
      first.shipment.id,
      {
        loadId: inboundLineId,
        quantity: 4,
        location: 'Supplier dock',
        expectedRevision: shortage.shipment.revision,
      },
      actor,
      `u17-dispatch-remaining-${randomUUID()}`,
    );
    await service.registerReceipt(
      first.shipment.id,
      {
        loadId: inboundLineId,
        quantity: 4,
        location: 'Main warehouse',
        expectedRevision: remainingDispatch.shipment.revision,
      },
      actor,
      `u17-receipt-remaining-${randomUUID()}`,
    );

    const allocation = await service.allocateInventory(
      {
        salesOrderId,
        salesOrderLineId,
        productId,
        quantity: 7,
        uom: 'pcs',
      },
      actor,
      `u17-allocation-${randomUUID()}`,
    );
    expect(allocation).toMatchObject({ quantity: 7, status: 'allocated' });
    const outbound = await service.createOutboundShipment(
      salesOrderId,
      { lines: [{ sourceLineId: allocation.id, quantity: 7 }] },
      actor,
      `u17-outbound-${randomUUID()}`,
    );
    const outboundLineId = outbound.loads[0]!.id;
    const quality = new DeliveryQualityService(prisma, tenantContext as never);
    const { factsHash } = await quality.order(salesOrderId, actor);
    await quality.commit(salesOrderId, {
      operationId: randomUUID(), expectedRevision: 0, expectedFactsHash: factsHash,
      agreedOn: '2025-01-01', source: 'Customer PO line 1',
      criteria: [{ lineId: salesOrderLineId, criteria: 'Confirm engraving' }],
    }, actor);
    const inspection = {
      loadId: outboundLineId, expectedRevision: 1, quantity: 7, finding: 'Mark verified', evidence: 'Inspection card 17',
      expectedLoadHash: (await quality.shipment(outbound.shipment.id, actor)).loads[0]!.loadFactsHash,
    };
    const oldPermit = await quality.release(outbound.shipment.id, { ...inspection, operationId: randomUUID() }, actor);

    const held = await service.holdLine(
      outbound.shipment.id,
      {
        loadId: outboundLineId,
        reason: 'Await customer release.',
        expectedRevision: outbound.shipment.revision,
      },
      actor,
      `u17-hold-${randomUUID()}`,
    );
    await expect(
      service.registerDispatch(
        outbound.shipment.id,
        { loadId: outboundLineId, quantity: 7, location: 'Warehouse', expectedRevision: held.shipment.revision },
        actor,
        `u17-held-dispatch-${randomUUID()}`,
      ),
    ).rejects.toBeInstanceOf(ConflictException);
    const released = await service.releaseLine(
      outbound.shipment.id,
      {
        loadId: outboundLineId,
        reason: 'Customer released the shipment.',
        expectedRevision: held.shipment.revision,
      },
      actor,
      `u17-release-${randomUUID()}`,
    );
    await expect(quality.release(outbound.shipment.id, { ...inspection, operationId: randomUUID() }, actor))
      .rejects.toThrow('Reinspect');
    await expect(service.registerDispatch(outbound.shipment.id, {
      loadId: outboundLineId, quantity: 7, location: 'Warehouse', expectedRevision: released.shipment.revision,
    }, actor, randomUUID())).rejects.toBeInstanceOf(ConflictException);
    expect((await prisma.shipmentQualityRelease.findUniqueOrThrow({ where: { id: oldPermit.id } })).consumed.toFixed()).toBe('0');
    await quality.release(outbound.shipment.id, {
      ...inspection, operationId: randomUUID(),
      expectedLoadHash: (await quality.shipment(outbound.shipment.id, actor)).loads[0]!.loadFactsHash,
    }, actor);
    const customerDispatch = await service.registerDispatch(
      outbound.shipment.id,
      {
        loadId: outboundLineId,
        quantity: 7,
        location: 'Warehouse gate',
        expectedRevision: released.shipment.revision,
      },
      actor,
      `u17-customer-dispatch-${randomUUID()}`,
    );
    const partialDelivery = await service.registerDelivery(
      outbound.shipment.id,
      {
        loadId: outboundLineId,
        quantity: 3,
        location: 'Customer receiving',
        expectedRevision: customerDispatch.shipment.revision,
      },
      actor,
      `u17-customer-delivery-${randomUUID()}`,
    );
    expect(partialDelivery.shipment.status).toBe('partially_delivered_to_customer');
    expect(partialDelivery.loads[0]).toMatchObject({ deliveredQty: 3, remainingQty: 4 });
    const pod = {
      operationId: randomUUID(), eventId: (await quality.shipment(outbound.shipment.id, actor)).events[0]!.id,
      quantity: 2, receivedOn: '2025-01-02', receiver: 'Dock clerk', source: 'Signed POD 31 line 1',
    };
    const proof = await quality.prove(outbound.shipment.id, pod, actor);
    await expect(quality.prove(outbound.shipment.id, pod, actor)).resolves.toEqual(proof);
    await expect(quality.prove(outbound.shipment.id, {...pod, operationId:randomUUID()}, actor)).rejects.toThrow('already recorded');
    await expect(quality.prove(outbound.shipment.id, {...pod, operationId:randomUUID(),source:'Signed POD 32 line 1'}, actor))
      .rejects.toThrow('exceeds');

    const [purchaseOrder, salesOrder, allocationRow, movements] = await Promise.all([
      prisma.procPurchaseOrder.findUniqueOrThrow({ where: { id: purchaseOrderId }, include: { lines: true } }),
      prisma.salesOrder.findUniqueOrThrow({ where: { id: salesOrderId } }),
      prisma.logInventoryAllocation.findUniqueOrThrow({ where: { id: allocation.id } }),
      prisma.logInventoryMovement.findMany({ where: { tenantId, productId } }),
    ]);
    expect(purchaseOrder.lines[0]!.receivedQty.toString()).toBe('10');
    expect(purchaseOrder.status).toBe('received');
    expect(allocationRow).toMatchObject({ status: 'partially_delivered' });
    expect(allocationRow.deliveredQty.toString()).toBe('3');
    expect((salesOrder.linesJson as Array<Record<string, unknown>>)[0]).toMatchObject({ deliveredQty: 3, openQty: 7 });
    expect(salesOrder.fulfillmentJson).toMatchObject({ deliveredQty: 3, openQty: 7, remainingQty: 7 });
    expect(
      movements
        .filter((item) => item.movementType === 'warehouse_receipt')
        .reduce((sum, item) => sum.plus(item.quantity), new Prisma.Decimal(0))
        .toString(),
    ).toBe('10');
    expect(
      movements
        .filter((item) => item.movementType === 'customer_dispatch')
        .reduce((sum, item) => sum.plus(item.quantity), new Prisma.Decimal(0))
        .toString(),
    ).toBe('7');
    expect(
      movements
        .filter((item) => item.movementType === 'customer_delivery')
        .reduce((sum, item) => sum.plus(item.quantity), new Prisma.Decimal(0))
        .toString(),
    ).toBe('3');

    const delivered = await service.registerDelivery(
      outbound.shipment.id,
      {
        loadId: outboundLineId,
        quantity: 4,
        location: 'Customer receiving',
        expectedRevision: partialDelivery.shipment.revision,
      },
      actor,
      `u17-customer-delivery-final-${randomUUID()}`,
    );
    expect(delivered.capabilities?.canClose).toBe(true);
    const closed = await service.closeShipment(
      outbound.shipment.id,
      delivered.shipment.revision,
      actor,
      `u17-close-${randomUUID()}`,
    );
    expect(closed.shipment.status).toBe('closed');
    await prisma.shipmentDeliveryProof.deleteMany({ where: { tenantId } });
    await prisma.shipmentQualityRelease.deleteMany({ where: { tenantId } });
    await prisma.salesDeliveryCommitment.deleteMany({ where: { tenantId } });
  });

  it('rolls back an invalid movement without changing ledger or shipment state', async () => {
    const shipment = await prisma.logShipment.findFirstOrThrow({
      where: { tenantId, direction: 'outgoing' },
      include: { lines: true },
    });
    const before = {
      revision: shipment.revision,
      events: await prisma.logShipmentEvent.count({ where: { tenantId, shipmentId: shipment.id } }),
      movements: await prisma.logInventoryMovement.count({ where: { tenantId, shipmentId: shipment.id } }),
      operations: await prisma.logShipmentOperation.count({ where: { tenantId, shipmentId: shipment.id } }),
    };
    await expect(
      service.registerDelivery(
        shipment.id,
        {
          loadId: shipment.lines[0]!.id,
          quantity: 99,
          location: 'Customer receiving',
          expectedRevision: shipment.revision,
        },
        actor,
        `u17-invalid-delivery-${randomUUID()}`,
      ),
    ).rejects.toThrow('Shipment is closed');
    const after = {
      revision: (await prisma.logShipment.findUniqueOrThrow({ where: { id: shipment.id } })).revision,
      events: await prisma.logShipmentEvent.count({ where: { tenantId, shipmentId: shipment.id } }),
      movements: await prisma.logInventoryMovement.count({ where: { tenantId, shipmentId: shipment.id } }),
      operations: await prisma.logShipmentOperation.count({ where: { tenantId, shipmentId: shipment.id } }),
    };
    expect(after).toEqual(before);
  });

  it('quarantines one batch without freeing it or blocking the other', async () => {
    // The reviewer's second blocking finding, against a real database: damaged
    // tracked stock stayed shippable. It stayed shippable because nothing could
    // tell one batch from another - quarantining "six of this product" is not
    // the same statement as "batch A is damaged", and reading it as the former
    // gets both halves wrong: the damaged batch still ships, and the good one
    // looks six short of what it actually has.
    const trackedProductId = randomUUID();
    const trackedOrderId = randomUUID();
    const trackedLineId = randomUUID();
    await prisma.catalogProduct.create({
      data: {
        id: trackedProductId,
        tenantId,
        internalCode: `U17-BATCH-${trackedProductId}`,
        defaultName: 'Batch-tracked U17 Product',
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
        tracksBatch: true,
      },
    });
    await prisma.salesOrder.create({
      data: {
        id: trackedOrderId,
        tenantId,
        orderNo: `SO-U17-BATCH-${trackedOrderId}`,
        status: 'confirmed',
        companyId: customerCompanyId,
        customerCompanyName: 'Disposable U17 Customer',
        responsibleUserId: actor.id,
        responsibleUserName: actor.displayName,
        currencyCode: 'USD',
        totalAmount: 'USD 100.00',
        promisedDate: '2099-12-31',
        linkedQuotationNo: '',
        linkedQuotationId: null,
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'DAP',
        balanceSummary: '',
        nextAction: '',
        origin: 'direct',
        sourceType: 'customer_purchase_order',
        sourceReference: `U17-BATCH-${trackedOrderId}`,
        approvalContextJson: { decision: 'approved' },
        commitmentSnapshotJson: { quantity: 10 },
        linesJson: [
          {
            id: trackedLineId,
            productId: trackedProductId,
            requestedText: 'Batch-tracked U17 Product',
            productName: 'Batch-tracked U17 Product',
            quantity: 10,
            uom: 'pcs',
            unitPrice: 'USD 10.00',
            lineTotal: 'USD 100.00',
            reservedQty: 0,
            procuredQty: 10,
            shippedQty: 0,
            deliveredQty: 0,
            openQty: 10,
            backOrderQty: 10,
          },
        ],
        fulfillmentJson: { deliveredQty: 0, openQty: 10 },
        linkedQuotationJson: {},
        linkedShipmentsJson: [],
        timelineJson: [],
        confirmedAt: new Date(),
        confirmedByUserId: actor.id,
        pricesLockedAt: new Date(),
      },
    });

    // Six units of LOT-A arrived and were then damaged; four of LOT-B are sound.
    const ledger = [
      { movementType: 'purchase_order_receipt_import', quantity: 6, batchNumber: 'LOT-A' },
      { movementType: 'purchase_order_receipt_import', quantity: 4, batchNumber: 'LOT-B' },
      { movementType: 'damage_quarantine', quantity: 6, batchNumber: 'LOT-A' },
    ];
    for (const [index, row] of ledger.entries()) {
      const quarantined = row.movementType === 'damage_quarantine';
      await prisma.logInventoryMovement.create({
        data: {
          id: randomUUID(),
          tenantId,
          movementNo: `INV-U17-BATCH-${index}-${randomUUID()}`,
          movementType: row.movementType,
          productId: trackedProductId,
          productName: 'Batch-tracked U17 Product',
          quantity: new Prisma.Decimal(row.quantity),
          uom: 'pcs',
          batchNumber: row.batchNumber,
          fromBucket: quarantined ? 'main_warehouse_on_hand' : 'supplier',
          toBucket: quarantined ? 'quarantine' : 'main_warehouse_on_hand',
          effectiveAt: new Date(),
          referenceLabel: 'U17 batch fixture',
          note: '',
          actor: actor.displayName,
          inventoryEffect: '',
          productBalanceJson: {},
          timelineJson: [],
        },
      });
    }

    // The damaged batch is not available, though the product as a whole holds four.
    await expect(
      service.allocateInventory(
        {
          salesOrderId: trackedOrderId,
          salesOrderLineId: trackedLineId,
          productId: trackedProductId,
          quantity: 1,
          uom: 'pcs',
          batchNumber: 'LOT-A',
        },
        actor,
        `u17-alloc-lot-a-${randomUUID()}`,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    // The sound batch is untouched by the other one's quarantine.
    const allocated = await service.allocateInventory(
      {
        salesOrderId: trackedOrderId,
        salesOrderLineId: trackedLineId,
        productId: trackedProductId,
        quantity: 3,
        uom: 'pcs',
        batchNumber: 'LOT-B',
      },
      actor,
      `u17-alloc-lot-b-${randomUUID()}`,
    );
    expect(allocated).toMatchObject({ quantity: 3, status: 'allocated' });

    // The reservation records which units it holds, or the guarantee is lost
    // again between allocating and shipping.
    const stored = await prisma.logInventoryAllocation.findFirstOrThrow({
      where: { tenantId, productId: trackedProductId },
    });
    expect(stored.batchNumber).toBe('LOT-B');

    // And a tracked product cannot be allocated without naming the batch at all.
    await expect(
      service.allocateInventory(
        {
          salesOrderId: trackedOrderId,
          salesOrderLineId: trackedLineId,
          productId: trackedProductId,
          quantity: 1,
          uom: 'pcs',
        },
        actor,
        `u17-alloc-unnamed-${randomUUID()}`,
      ),
    ).rejects.toThrow(/tracked/i);
  });

  it('carries the reserved batch all the way onto the dispatch', async () => {
    // This is the question the whole feature exists to answer: a customer says
    // one insert failed, and somebody has to find out which batch it came from
    // and whether the rest of that batch went to other customers. The answer
    // only exists if the batch survives the last step - the reservation knew
    // LOT-B, and the dispatch has to write it down too.
    const allocation = await prisma.logInventoryAllocation.findFirstOrThrow({
      where: { tenantId, batchNumber: 'LOT-B' },
    });
    const outbound = await service.createOutboundShipment(
      allocation.salesOrderId,
      { lines: [{ sourceLineId: allocation.id, quantity: 3 }] },
      actor,
      `u17-outbound-batch-${randomUUID()}`,
    );

    await service.registerDispatch(
      outbound.shipment.id,
      {
        loadId: outbound.loads[0]!.id,
        quantity: 3,
        location: 'Warehouse',
        expectedRevision: outbound.shipment.revision,
      },
      actor,
      `u17-dispatch-batch-${randomUUID()}`,
    );

    const dispatch = await prisma.logInventoryMovement.findFirstOrThrow({
      where: {
        tenantId,
        movementType: 'customer_dispatch',
        productId: allocation.productId,
      },
    });
    expect(dispatch.batchNumber).toBe('LOT-B');
  });

  it('lets a serial number arrive once, even when two receipts race', async () => {
    // A serial names one physical unit. Two units on the shelf under one number
    // is not a duplicate row but an unanswerable question: nobody can say
    // afterwards which of them a customer was sent. Raced against a real
    // database, because a check without a lock is a race that passes in tests.
    const serialProductId = randomUUID();
    await prisma.catalogProduct.create({
      data: {
        id: serialProductId,
        tenantId,
        internalCode: `U17-SER-${serialProductId}`,
        defaultName: 'Serialized U17 Product',
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
        tracksSerial: true,
      },
    });

    // Reuse the inbound shipment the earlier test built: a receipt is only
    // valid on a shipment that came from a purchase order, and rebuilding that
    // chain by hand would be fixture, not evidence.
    const inbound = await prisma.logShipment.findFirstOrThrow({
      where: { tenantId, direction: 'incoming' },
    });
    // Two lines, not two receipts of one line: a line's own quantity accounting
    // already stops it being received twice, so only separate lines can put the
    // same serial on the shelf twice — which is exactly how it would happen,
    // one unit arriving on each of two deliveries.
    const lines = await Promise.all(
      [0, 1].map(() =>
        prisma.logShipmentLine.create({
          data: {
            id: randomUUID(),
            tenantId,
            shipmentId: inbound.id,
            productId: serialProductId,
            purchaseOrderLineId,
            description: 'Serialized U17 Product',
            quantity: new Prisma.Decimal(1),
            supplierDispatchedQty: new Prisma.Decimal(1),
            uom: 'pcs',
            status: 'in_transit',
            sourceEvidenceJson: {},
          },
        }),
      ),
    );

    const receipts = await Promise.allSettled(
      lines.map((line) =>
        service.registerReceipt(
          inbound.id,
          {
            loadId: line.id,
            quantity: 1,
            location: 'Main warehouse',
            serialNumber: 'SER-ONCE',
          },
          actor,
          `u17-serial-${line.id}`,
        ),
      ),
    );

    const reasons = receipts
      .filter((r): r is PromiseRejectedResult => r.status === 'rejected')
      .map((r) => String((r.reason as Error)?.message ?? r.reason));

    expect(reasons.join(' | ')).toMatch(/already on hand/i);
    expect(receipts.filter((r) => r.status === 'fulfilled')).toHaveLength(1);

    const held = await prisma.logInventoryMovement.count({
      where: { tenantId, serialNumber: 'SER-ONCE' },
    });
    expect(held).toBe(1);
  });

  it('damages one identity on a line without touching the other, and refuses one never received there', async () => {
    // BUG-228/D1/D2: a damage report on a tracked product now names what
    // arrived on that specific line, and the workspace has to say what that
    // was so there is something to pick from. A minimal shipment + line is
    // built directly (rather than through the full PO/dispatch/receipt
    // chain the earlier tests use) because what is under test here is the
    // damage path itself, not how a line comes to be received.
    const batchProductId = randomUUID();
    const batchShipmentId = randomUUID();
    const batchLineId = randomUUID();
    await prisma.catalogProduct.create({
      data: {
        id: batchProductId,
        tenantId,
        internalCode: `U17-DAMAGE-${batchProductId}`,
        defaultName: 'Damage-line U17 Product',
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
        tracksBatch: true,
      },
    });
    await prisma.logShipment.create({
      data: {
        id: batchShipmentId,
        tenantId,
        shipmentNo: `SHP-U17-DAMAGE-${batchShipmentId}`,
        direction: 'incoming',
        revision: 1,
        status: 'delivered_to_warehouse',
        routeLabel: 'Disposable U17 Supplier → Tenant warehouse',
        logisticsOwner: actor.displayName,
        trackingRef: '',
        mode: 'road',
        carrierName: '',
        fromLocation: 'Disposable U17 Supplier',
        toLocation: 'Tenant warehouse',
        customsState: '',
        completionSummary: '',
        nextAction: '',
        milestonesJson: [],
        loadsJson: [],
        receiptsJson: [],
        packagingJson: [],
        summaryJson: {},
        timelineJson: [],
      },
    });
    const line = await prisma.logShipmentLine.create({
      data: {
        id: batchLineId,
        tenantId,
        shipmentId: batchShipmentId,
        productId: batchProductId,
        description: 'Damage-line U17 Product',
        quantity: new Prisma.Decimal(8),
        receivedQty: new Prisma.Decimal(8),
        uom: 'pcs',
        status: 'received',
        sourceEvidenceJson: {},
      },
    });
    // LOT-A x5 and LOT-B x3, both received on this one line.
    for (const [batchNumber, qty] of [
      ['LOT-A', 5],
      ['LOT-B', 3],
    ] as const) {
      await prisma.logInventoryMovement.create({
        data: {
          id: randomUUID(),
          tenantId,
          movementNo: `INV-U17-DAMAGE-${batchNumber}-${randomUUID()}`,
          movementType: 'warehouse_receipt',
          productId: batchProductId,
          productName: 'Damage-line U17 Product',
          quantity: new Prisma.Decimal(qty),
          uom: 'pcs',
          batchNumber,
          fromBucket: 'inbound_transit',
          toBucket: 'main_warehouse_on_hand',
          effectiveAt: new Date(),
          referenceLabel: 'U17 damage-line fixture',
          note: '',
          actor: actor.displayName,
          inventoryEffect: '',
          shipmentId: batchShipmentId,
          shipmentLineId: line.id,
          productBalanceJson: {},
          timelineJson: [],
        },
      });
    }

    const beforeDamage = await service.getWorkspaceOrNull(batchShipmentId, actor);
    const lineBeforeDamage = beforeDamage?.loads.find((load) => load.id === line.id);
    expect(lineBeforeDamage?.tracksBatch).toBe(true);
    expect(lineBeforeDamage?.tracksSerial).toBe(false);
    expect(lineBeforeDamage?.receivedIdentities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ batchNumber: 'LOT-A', receivedQty: 5, damagedQty: 0 }),
        expect.objectContaining({ batchNumber: 'LOT-B', receivedQty: 3, damagedQty: 0 }),
      ]),
    );

    const damaged = await service.reportDiscrepancy(
      batchShipmentId,
      {
        lineId: line.id,
        kind: 'damage',
        quantity: 2,
        batchNumber: 'LOT-B',
        note: 'Two units of LOT-B arrived crushed.',
      },
      actor,
      `u17-damage-lot-b-${randomUUID()}`,
    );

    // The workspace line now shows both identities, and only LOT-B carries
    // the damage.
    const damagedLine = damaged.loads.find((load) => load.id === line.id);
    expect(damagedLine?.receivedIdentities).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ batchNumber: 'LOT-A', receivedQty: 5, damagedQty: 0 }),
        expect.objectContaining({ batchNumber: 'LOT-B', receivedQty: 3, damagedQty: 2 }),
      ]),
    );

    // LOT-B's own free stock dropped by exactly the damaged quantity; LOT-A
    // is untouched.
    const lotBMovements = await prisma.logInventoryMovement.findMany({
      where: { tenantId, productId: batchProductId, batchNumber: 'LOT-B' },
    });
    const lotBOnHand = lotBMovements.reduce((sum, movement) => {
      const sign =
        movement.movementType === 'warehouse_receipt'
          ? 1
          : movement.movementType === 'damage_quarantine'
            ? -1
            : 0;
      return sum + movement.quantity.toNumber() * sign;
    }, 0);
    expect(lotBOnHand).toBe(1);
    const lotACount = await prisma.logInventoryMovement.count({
      where: { tenantId, productId: batchProductId, batchNumber: 'LOT-A', movementType: 'damage_quarantine' },
    });
    expect(lotACount).toBe(0);

    // A batch never received on this line is refused, however much of it
    // might exist elsewhere — the line, not the product, is what a damage
    // report is about.
    await expect(
      service.reportDiscrepancy(
        batchShipmentId,
        {
          lineId: line.id,
          kind: 'damage',
          quantity: 1,
          batchNumber: 'LOT-C',
          note: 'Wrong batch entirely.',
        },
        actor,
        `u17-damage-lot-c-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({
      response: { code: 'INVENTORY_IDENTITY_NOT_ON_LINE', available: 0 },
    });
  });

  it('refuses a damage report of more than one unit against a single serial', async () => {
    const serialProductId = randomUUID();
    const serialShipmentId = randomUUID();
    const serialLineId = randomUUID();
    await prisma.catalogProduct.create({
      data: {
        id: serialProductId,
        tenantId,
        internalCode: `U17-DAMAGE-SER-${serialProductId}`,
        defaultName: 'Damage-line serial U17 Product',
        baseUomCode: 'pcs',
        lifecycleStatus: 'active',
        tracksSerial: true,
      },
    });
    await prisma.logShipment.create({
      data: {
        id: serialShipmentId,
        tenantId,
        shipmentNo: `SHP-U17-DAMAGE-SER-${serialShipmentId}`,
        direction: 'incoming',
        revision: 1,
        status: 'delivered_to_warehouse',
        routeLabel: 'Disposable U17 Supplier → Tenant warehouse',
        logisticsOwner: actor.displayName,
        trackingRef: '',
        mode: 'road',
        carrierName: '',
        fromLocation: 'Disposable U17 Supplier',
        toLocation: 'Tenant warehouse',
        customsState: '',
        completionSummary: '',
        nextAction: '',
        milestonesJson: [],
        loadsJson: [],
        receiptsJson: [],
        packagingJson: [],
        summaryJson: {},
        timelineJson: [],
      },
    });
    const line = await prisma.logShipmentLine.create({
      data: {
        id: serialLineId,
        tenantId,
        shipmentId: serialShipmentId,
        productId: serialProductId,
        description: 'Damage-line serial U17 Product',
        // Two serial units received on the line, so this is a genuine test
        // of "one serial, one unit" and not a restatement of the line-total
        // check above it.
        quantity: new Prisma.Decimal(2),
        receivedQty: new Prisma.Decimal(2),
        uom: 'pcs',
        status: 'received',
        sourceEvidenceJson: {},
      },
    });
    for (const serialNumber of ['SER-DAMAGE-1', 'SER-DAMAGE-2']) {
      await prisma.logInventoryMovement.create({
        data: {
          id: randomUUID(),
          tenantId,
          movementNo: `INV-U17-DAMAGE-${serialNumber}-${randomUUID()}`,
          movementType: 'warehouse_receipt',
          productId: serialProductId,
          productName: 'Damage-line serial U17 Product',
          quantity: new Prisma.Decimal(1),
          uom: 'pcs',
          serialNumber,
          fromBucket: 'inbound_transit',
          toBucket: 'main_warehouse_on_hand',
          effectiveAt: new Date(),
          referenceLabel: 'U17 damage-line serial fixture',
          note: '',
          actor: actor.displayName,
          inventoryEffect: '',
          shipmentId: serialShipmentId,
          shipmentLineId: line.id,
          productBalanceJson: {},
          timelineJson: [],
        },
      });
    }

    await expect(
      service.reportDiscrepancy(
        serialShipmentId,
        {
          lineId: line.id,
          kind: 'damage',
          quantity: 2,
          serialNumber: 'SER-DAMAGE-1',
          note: 'Two units reported against a single serial.',
        },
        actor,
        `u17-damage-serial-${randomUUID()}`,
      ),
    ).rejects.toMatchObject({ response: { code: 'INVENTORY_SERIAL_SINGLE_UNIT' } });
  });

  it.each(['dispatch', 'receipt', 'legacy receipt'] as const)(
    'rejects %s on an existing inbound shipment after its purchase order is cancelled',
    async (mode) => {
      const poId = randomUUID();
      const lineId = randomUUID();
      let legacyAwardId: string | undefined;
      if (mode === 'legacy receipt') {
        const operation = await prisma.procDemandAwardOperation.create({
          data: {
            tenantId,
            demandGroupId,
            actorUserId: actor.id,
            operationKeyHash: randomUUID(),
            requestHash: randomUUID(),
            responseJson: { demandGroupId },
          },
        });
        const award = await prisma.procDemandAward.create({
          data: {
            tenantId,
            operationId: operation.id,
            demandGroupId,
            demandItemId,
            offerId,
            offerLineId,
            quantity: 1,
            unitPrice: 50,
            currency: 'USD',
            baseCurrency: 'USD',
            supplierName: 'Disposable U17 Supplier',
            createdByUserId: actor.id,
          },
        });
        legacyAwardId = award.id;
      }
      await prisma.procPurchaseOrder.create({
        data: {
          id: poId,
          tenantId,
          poNo: `PO-CANCEL-${poId}`,
          origin: mode === 'legacy receipt' ? 'sourced' : 'external_document',
          status: 'confirmed_by_supplier',
          supplierCompanyId,
          supplierCompanyName: 'Disposable U17 Supplier',
          supplierConfirmedAt: new Date(),
          responsibleUser: actor.displayName,
          linkedOrderNo: '',
          totalAmount: 'USD 50.00',
          etaDate: '2099-12-01',
          paymentTerms: 'Net 30',
          incoterm: 'FCA',
          nextAction: 'Create inbound shipment.',
          currencyCode: 'USD',
          linesJson: [],
          linkedSalesOrderJson: Prisma.JsonNull,
          sourceOfferId: mode === 'legacy receipt' ? offerId : null,
          sourceOfferJson: mode === 'legacy receipt' ? { id: offerId } : Prisma.JsonNull,
          linkedShipmentsJson: [],
          timelineJson: [],
          lines: {
            create: {
              id: lineId,
              tenantId,
              productId,
              description: 'Disposable U17 Product',
              quantity: 1,
              confirmedQty: 1,
              uom: 'pcs',
              unitCost: 50,
              currencyCode: 'USD',
              lineTotal: 50,
              ...(legacyAwardId ? { demandAwardId: legacyAwardId, demandItemId, sourceOfferLineId: offerLineId } : {}),
              sourceEvidenceJson: {},
            },
          },
        },
      });
      const planned = await service.createInboundShipment(poId, {}, actor, randomUUID());
      const shipmentId = planned.shipment.id;
      const loadId = planned.loads[0]!.id;
      const body = { loadId, quantity: 1, location: 'Test warehouse' };
      // Supply a receivable quantity so the receipt regression cannot pass on
      // the existing quantity guard alone.
      const before = mode !== 'dispatch'
        ? await service.registerDispatch(shipmentId, {
            ...body, expectedRevision: planned.shipment.revision,
          }, actor, randomUUID())
        : planned;

      // Persist the state that a stock writer must observe under the PO lock.
      await prisma.procPurchaseOrder.update({
        where: { id: poId },
        data: { status: 'cancelled', canceledAt: new Date(), cancelReason: 'Supplier order cancelled' },
      });
      const movementCount = await prisma.logInventoryMovement.count({ where: { tenantId, shipmentId } });
      const eventCount = await prisma.logShipmentEvent.count({ where: { tenantId, shipmentId } });
      const operationCount = await prisma.logShipmentOperation.count({ where: { tenantId, shipmentId } });
      const request = { ...body, expectedRevision: before.shipment.revision };
      const audit = new AuditService(prisma, tenantContext as never, { get: () => undefined } as never);
      const inventory = new InventoryService(
        {} as never, {} as never, {} as never, prisma, audit, tenantContext as never,
      );
      const attempt = mode === 'legacy receipt'
        ? inventory.createShipmentMovement({
            shipment: { id: shipmentId, shipmentNo: before.shipment.shipmentNo, status: before.shipment.status },
            // A cold-loaded legacy movement can have only a shipment link.
            linkedPurchaseOrder: null,
            linkedSalesOrder: null,
            product: { id: productId, name: 'Disposable U17 Product' },
            eventType: 'receipt',
            quantity: 1,
            uom: 'pcs',
            location: body.location,
            note: 'Cancelled source must block the legacy inventory writer.',
            actorName: actor.displayName,
          }, actor)
        : mode === 'dispatch'
          ? service.registerDispatch(shipmentId, request, actor, randomUUID())
          : service.registerReceipt(shipmentId, request, actor, randomUUID());

      await expect(attempt).rejects.toThrow('Source purchase order is cancelled');
      expect(await prisma.procPurchaseOrder.findUniqueOrThrow({ where: { id: poId } }))
        .toMatchObject({ status: 'cancelled' });
      expect(await prisma.procPurchaseOrderLine.findUniqueOrThrow({ where: { id: lineId } }))
        .toMatchObject({ receivedQty: new Prisma.Decimal(0), supplierDispatchedQty: new Prisma.Decimal(mode === 'dispatch' ? 0 : 1) });
      expect(await prisma.logInventoryMovement.count({ where: {
        tenantId,
        OR: [{ shipmentId }, { linkedShipmentJson: { path: ['id'], equals: shipmentId } }],
      } })).toBe(movementCount);
      expect(await prisma.logShipmentEvent.count({ where: { tenantId, shipmentId } })).toBe(eventCount);
      expect(await prisma.logShipmentOperation.count({ where: { tenantId, shipmentId } })).toBe(operationCount);
      expect((await service.getWorkspaceOrNull(shipmentId, actor))?.shipment)
        .toMatchObject({ status: before.shipment.status, revision: before.shipment.revision });
    },
  );

  // U6 predecessor controls: intake will add strict selection, while ordinary
  // native callers must retain their default-all contract. These are real DB
  // source rows and the real movement/task/audit services from this suite.
  it.each(['omitted', 'empty', 'partial'] as const)(
    'U6 control: ordinary inbound %s selection keeps default-all quantities',
    async (selection) => {
      const poId = randomUUID();
      const lineIds = [randomUUID(), randomUUID(), randomUUID()];
      await prisma.procPurchaseOrder.create({
        data: {
          id: poId,
          tenantId,
          poNo: `PO-U6-CONTROL-${poId}`,
          origin: 'external_document',
          status: 'confirmed_by_supplier',
          supplierCompanyId,
          supplierCompanyName: 'Disposable U17 Supplier',
          supplierConfirmedAt: new Date(),
          responsibleUser: actor.displayName,
          linkedOrderNo: '',
          totalAmount: 'USD 300.00',
          etaDate: '2099-12-01',
          paymentTerms: 'Net 30',
          incoterm: 'FCA',
          nextAction: 'Create inbound shipment.',
          currencyCode: 'USD',
          linesJson: [],
          linkedSalesOrderJson: Prisma.JsonNull,
          sourceOfferJson: Prisma.JsonNull,
          linkedShipmentsJson: [],
          timelineJson: [],
          lines: {
            create: lineIds.map((id) => ({
              id,
              tenantId,
              productId,
              description: 'Synthetic ordinary inbound control',
              quantity: 10,
              confirmedQty: 10,
              uom: 'pcs',
              unitCost: 10,
              currencyCode: 'USD',
              lineTotal: 100,
              sourceEvidenceJson: { fixture: 'U6 default-all control' },
            })),
          },
        },
      });
      const body = selection === 'omitted'
        ? {}
        : { lines: selection === 'empty'
          ? []
          : [{ sourceLineId: lineIds[0], quantity: 2 }] };
      const first = await service.createInboundShipment(
        poId, body, actor, `u6-default-all-${randomUUID()}`,
      );
      const stored = await prisma.logShipmentLine.findMany({
        where: { tenantId, shipmentId: first.shipment.id },
      });
      expect(stored).toHaveLength(3);
      expect(Object.fromEntries(stored.map((line) => [
        line.purchaseOrderLineId, line.quantity.toString(),
      ]))).toEqual({
        [lineIds[0]]: selection === 'partial' ? '2' : '10',
        [lineIds[1]]: '10',
        [lineIds[2]]: '10',
      });
      if (selection === 'partial') {
        const remainder = await service.createInboundShipment(
          poId, {}, actor, `u6-default-remainder-${randomUUID()}`,
        );
        const remainderLines = await prisma.logShipmentLine.findMany({
          where: { tenantId, shipmentId: remainder.shipment.id },
        });
        expect(remainderLines).toHaveLength(1);
        expect(remainderLines[0].purchaseOrderLineId).toBe(lineIds[0]);
        expect(remainderLines[0].quantity.toString()).toBe('8');
      }
      const shipments = await prisma.logShipment.findMany({
        where: { tenantId, sourcePurchaseOrderId: poId },
      });
      expect(shipments.every((shipment) => shipment.status === 'planned')).toBe(true);
      expect(await prisma.logInventoryMovement.count({
        where: { tenantId, shipmentId: { in: shipments.map((shipment) => shipment.id) } },
      })).toBe(0);
      expect(await prisma.finBalanceEntry.count({
        where: { tenantId, sourcePurchaseOrderId: poId },
      })).toBe(0);
    },
  );

  it('refuses to allocate stock to a sales order of another organization', async () => {
    const foreignTenantId = `u17-foreign-${randomUUID()}`;
    const foreignOrderId = randomUUID();
    const foreignLineId = randomUUID();
    await prisma.salesOrder.create({
      data: {
        id: foreignOrderId,
        tenantId: foreignTenantId,
        orderNo: `SO-U17-FOREIGN-${foreignOrderId}`,
        status: 'confirmed',
        customerCompanyName: 'Foreign customer',
        responsibleUserName: 'Foreign owner',
        currencyCode: 'USD',
        totalAmount: 'USD 10.00',
        promisedDate: '2099-12-31',
        linkedQuotationNo: '',
        linkedRfqNo: '',
        paymentTerms: 'Net 30',
        incoterm: 'DAP',
        balanceSummary: '',
        nextAction: '',
        linesJson: [{ id: foreignLineId, productId, requestedText: 'Foreign line', productName: 'Foreign line', quantity: 1, uom: 'pcs' }],
        fulfillmentJson: {},
        linkedQuotationJson: {},
        linkedShipmentsJson: [],
        timelineJson: [],
      },
    });
    const before = await prisma.logInventoryAllocation.count({ where: { tenantId } });
    try {
      await expect(
        service.allocateInventory(
          { salesOrderId: foreignOrderId, salesOrderLineId: foreignLineId, productId, quantity: 1, uom: 'pcs' },
          actor,
          `u17-foreign-allocation-${randomUUID()}`,
        ),
      ).rejects.toBeInstanceOf(NotFoundException);
      expect(await prisma.logInventoryAllocation.count({ where: { tenantId } })).toBe(before);
    } finally {
      await prisma.salesOrder.delete({ where: { id: foreignOrderId } });
    }
  });

  it('rejects a cross-tenant actor before reading shipment state', async () => {
    const shipment = await prisma.logShipment.findFirstOrThrow({ where: { tenantId } });
    await expect(
      service.getWorkspaceOrNull(shipment.id, {
        ...actor,
        tenantId: 'foreign-tenant',
      }),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
