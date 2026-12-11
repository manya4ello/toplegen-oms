import * as ExcelJS from 'exceljs';
import { BadRequestException, ConflictException, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PurchaseOrderReceiptImportService } from './purchase-order-receipt-import.service';
import type { PurchaseOrderReceiptImportPreview } from './purchase-order-receipt-import.types';
import { purchaseOrderInboundLockKey } from './purchase-order-inbound-lock';

const tenantId = 'tenant-receipt-import';
const purchaseOrderId = '11111111-1111-4111-8111-111111111111';
const importId = '22222222-2222-4222-8222-222222222222';
const actor: AuthUser = {
  id: '33333333-3333-4333-8333-333333333333',
  tenantId,
  login: 'purchaser',
  displayName: 'Purchaser',
  roles: ['purchaser'],
  permissions: ['purchase_order.read', 'purchase_order.write', 'inventory.read'],
};

const product = {
  id: '44444444-4444-4444-8444-444444444444',
  internalCode: 'SKU-1',
  defaultName: 'Matched product',
  identifiers: [],
};

const poLine = {
  id: '55555555-5555-4555-8555-555555555555',
  productId: product.id,
  description: 'Matched product',
  quantity: new Prisma.Decimal(10),
  confirmedQty: new Prisma.Decimal(10),
  receivedQty: new Prisma.Decimal(2),
  supplierDispatchedQty: new Prisma.Decimal(0),
  uom: 'pcs',
  product,
};

function harness() {
  const tx = {
    procPurchaseOrderReceiptImport: {
      findMany: jest.fn().mockResolvedValue([]),
      findFirstOrThrow: jest.fn(),
      create: jest.fn(),
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    procPurchaseOrder: {
      findFirst: jest.fn(),
      update: jest.fn(),
    },
    procPurchaseOrderLine: {
      update: jest.fn(),
      findMany: jest.fn(),
    },
    logInventoryMovement: {
      findMany: jest.fn().mockResolvedValue([]),
      create: jest.fn(),
    },
    authAuditEvent: { upsert: jest.fn() },
    $executeRaw: jest.fn(),
  };
  const prisma = {
    connectionEnabled: true,
    procPurchaseOrder: { findFirst: jest.fn() },
    procPurchaseOrderReceiptImport: { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), findFirstOrThrow: jest.fn() },
    catalogSupplierProductLink: { findMany: jest.fn() },
    $transaction: jest.fn(async (callback: (client: typeof tx) => unknown) =>
      callback(tx),
    ),
  };
  const attachments = {
    uploadBinary: jest.fn().mockResolvedValue({ id: 'attachment-1' }),
    deleteAttachment: jest.fn().mockResolvedValue({ ok: true }),
  };
  const audit = {
    recordEventDurably: jest.fn().mockResolvedValue({ id: 'audit-1' }),
    rememberEvent: jest.fn(),
  };
  const inventory = { invalidateCache: jest.fn() };
  const service = new PurchaseOrderReceiptImportService(
    prisma as never,
    { getTenantId: () => tenantId } as never,
    attachments as never,
    audit as never,
    inventory as never,
  );
  return { service, prisma, tx, attachments, audit, inventory };
}

async function workbookBuffer(rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Receipt');
  rows.forEach((row) => sheet.addRow(row));
  return Buffer.from(await workbook.xlsx.writeBuffer());
}

function upload(buffer: Buffer): Express.Multer.File {
  return {
    fieldname: 'file',
    originalname: 'receipt.xlsx',
    encoding: '7bit',
    mimetype:
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    size: buffer.length,
    buffer,
    destination: '',
    filename: '',
    path: '',
    stream: null as never,
  };
}

const mapping = {
  supplierCode: 'A',
  internalSku: 'B',
  quantity: 'C',
  serialNumber: 'D',
  batchNumber: null,
  headerRow: 1,
  dataStartRow: 2,
};

describe('PurchaseOrderReceiptImportService', () => {
  it('previews mappings without changing PO or inventory and flags duplicates and invalid rows', async () => {
    const h = harness();
    h.prisma.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'in_transit',
      supplierCompanyId: '66666666-6666-4666-8666-666666666666',
      lines: [poLine],
      shipments: [],
    });
    h.prisma.catalogSupplierProductLink.findMany.mockResolvedValue([
      { supplierProductCode: 'SUP-1', productId: product.id },
    ]);
    const buffer = await workbookBuffer([
      ['Supplier code', 'SKU', 'Quantity', 'Serial'],
      ['SUP-1', '', 2, 'SER-1'],
      ['', 'SKU-1', 1, 'SER-2'],
      ['UNKNOWN', '', 'bad', ''],
    ]);

    const preview = await h.service.preview(
      purchaseOrderId,
      upload(buffer),
      mapping,
      actor,
      'preview-operation-1',
    );

    expect(preview.counts).toMatchObject({
      total: 3,
      matched: 0,
      duplicate: 2,
      invalid: 1,
      excluded: 3,
    });
    expect(preview.rows[0]).toMatchObject({
      status: 'duplicate',
      serialNumber: 'SER-1',
      purchaseOrderLineId: poLine.id,
    });
    expect(h.tx.procPurchaseOrderLine.update).not.toHaveBeenCalled();
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
    expect(h.attachments.uploadBinary).toHaveBeenCalledWith(
      expect.objectContaining({ entityType: 'purchase_order' }),
      expect.anything(),
      actor,
      expect.objectContaining({ keyHash: expect.any(String), contentHash: expect.any(String) }),
    );
  });

  it('applies all matched quantities atomically and stores an idempotent result', async () => {
    const h = harness();
    const rows = [
      {
        rowNumber: 2,
        supplierCode: 'SUP-1',
        internalSku: '',
        quantity: 3,
        serialNumber: null,
        batchNumber: null,
        status: 'matched',
        purchaseOrderLineId: poLine.id,
        productId: product.id,
        productName: product.defaultName,
        uom: 'pcs',
        messages: [],
      },
    ];
    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue({
      id: importId,
      status: 'previewed',
      previewHash: 'preview-hash',
      rowsJson: rows,
      fileName: 'receipt.xlsx',
      attachmentId: 'attachment-1',
    });
    h.tx.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'in_transit',
      timelineJson: [],
      lines: [poLine],
      shipments: [],
    });
    h.tx.procPurchaseOrderLine.findMany.mockResolvedValue([
      {
        quantity: new Prisma.Decimal(10),
        confirmedQty: new Prisma.Decimal(10),
        receivedQty: new Prisma.Decimal(5),
      },
    ]);

    const result = await h.service.confirm(
      purchaseOrderId,
      importId,
      {
        previewHash: 'preview-hash',
        acknowledgeExcludedRows: false,
        location: 'Main warehouse',
      },
      actor,
      'receipt-operation-1',
    );

    expect(result).toMatchObject({
      appliedRows: 1,
      appliedQuantity: '3',
      status: 'applied',
      replayed: false,
    });
    expect(h.tx.procPurchaseOrderLine.update).toHaveBeenCalledWith({
      where: { id: poLine.id },
      data: { receivedQty: { increment: new Prisma.Decimal(3) } },
    });
    expect(h.tx.logInventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        movementType: 'purchase_order_receipt_import',
        purchaseOrderId,
        purchaseOrderLineId: poLine.id,
      }),
    });
    expect(h.tx.procPurchaseOrderReceiptImport.update).toHaveBeenCalledWith({
      where: { id: importId },
      data: expect.objectContaining({
        status: 'applied',
        applyOperationKeyHash: expect.any(String),
        applyRequestHash: expect.any(String),
        responseJson: expect.objectContaining({ appliedRows: 1 }),
      }),
    });
    expect(h.inventory.invalidateCache).toHaveBeenCalled();
  });

  it('rejects the whole confirmation when any matched row exceeds the current outstanding quantity', async () => {
    const h = harness();
    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue({
      id: importId,
      status: 'previewed',
      previewHash: 'preview-hash',
      rowsJson: [
        {
          rowNumber: 2,
          supplierCode: 'SUP-1',
          internalSku: '',
          quantity: 9,
          status: 'matched',
          purchaseOrderLineId: poLine.id,
          productId: product.id,
          productName: product.defaultName,
          uom: 'pcs',
          messages: [],
          },
      ],
      fileName: 'receipt.xlsx',
      attachmentId: 'attachment-1',
    });
    h.tx.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'in_transit',
      timelineJson: [],
      lines: [poLine],
      shipments: [],
    });

    await expect(
      h.service.confirm(
        purchaseOrderId,
        importId,
        {
          previewHash: 'preview-hash',
          acknowledgeExcludedRows: false,
          location: 'Main warehouse',
        },
        actor,
        'receipt-operation-2',
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(h.tx.procPurchaseOrderLine.update).not.toHaveBeenCalled();
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.procPurchaseOrderReceiptImport.update).not.toHaveBeenCalled();
  });

  it('does not expose purchase orders when the authenticated tenant differs from the request context', async () => {
    const h = harness();
    const buffer = await workbookBuffer([
      ['Supplier code', 'SKU', 'Quantity'],
      ['SUP-1', '', 1],
    ]);

    await expect(
      h.service.preview(
        purchaseOrderId,
        upload(buffer),
        mapping,
        { ...actor, tenantId: 'another-tenant' },
        'preview-other-tenant',
      ),
    ).rejects.toBeInstanceOf(NotFoundException);

    expect(h.prisma.procPurchaseOrder.findFirst).not.toHaveBeenCalled();
    expect(h.attachments.uploadBinary).not.toHaveBeenCalled();
  });

  it('replays only the same confirmed request and creates no second movement', async () => {
    const h = harness();
    h.tx.procPurchaseOrder.findFirst.mockImplementation(async ({ where }) =>
      where.id === purchaseOrderId && where.tenantId === tenantId
        ? { id: purchaseOrderId, tenantId, origin: 'sourced', status: 'confirmed_by_supplier', revision: 1 }
        : null,
    );
    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue({
      id: importId,
      status: 'applied',
      previewHash: 'preview-hash',
      applyOperationKeyHash: 'b69a763b1990b9c0fc703343d51a7331f58420fa36df5bd24cb4b2e17987a6dd',
      applyRequestHash: '3852bc7af61c3ae626e642c8cdbee3737e3118455b6b5bbc4865ebaee22a2fe8',
      responseJson: {
        importId,
        purchaseOrderId,
        purchaseOrderNo: 'PO-2026-0001',
        appliedRows: 1,
        appliedQuantity: 3,
        movementIds: ['movement-1'],
        status: 'applied',
        replayed: false,
      },
    });

    // Stable hashes correspond to the key and normalized request below.
    const result = await h.service.confirm(
      purchaseOrderId,
      importId,
      {
        previewHash: 'preview-hash',
        acknowledgeExcludedRows: false,
        location: 'Main warehouse',
      },
      actor,
      'receipt-operation-1',
    );

    expect(result).toMatchObject({ replayed: true, movementIds: ['movement-1'] });
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.procPurchaseOrderLine.update).not.toHaveBeenCalled();
  });

  it('replays preview after a lost response and replays an applied workbook across a new key and different mapping', async () => {
    const h = harness();
    const purchaseOrder = {
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'confirmed_by_supplier',
      supplierCompanyId: '66666666-6666-4666-8666-666666666666',
      timelineJson: [],
      lines: [poLine],
      shipments: [],
    };
    h.prisma.procPurchaseOrder.findFirst.mockResolvedValue(purchaseOrder);
    h.prisma.catalogSupplierProductLink.findMany.mockResolvedValue([
      { supplierProductCode: 'SUP-1', productId: product.id },
    ]);
    const buffer = await workbookBuffer([
      ['Supplier code', 'Quantity'],
      ['SUP-1', '3'],
    ]);
    const firstMapping = { ...mapping, internalSku: null, quantity: 'B', serialNumber: null };

    const firstPreview = await h.service.preview(
      purchaseOrderId,
      upload(buffer),
      firstMapping,
      actor,
      'stable-preview-key',
    );
    const created = h.tx.procPurchaseOrderReceiptImport.create.mock.calls[0]![0].data;
    const storedPreview = {
      ...created,
      id: firstPreview.importId,
      status: 'previewed',
      responseJson: null,
      purchaseOrder: { poNo: purchaseOrder.poNo },
    };

    h.prisma.procPurchaseOrderReceiptImport.findFirst.mockResolvedValueOnce(storedPreview);
    const lostResponseReplay = await h.service.preview(
      purchaseOrderId,
      upload(buffer),
      firstMapping,
      actor,
      'stable-preview-key',
    );
    expect(lostResponseReplay.importId).toBe(firstPreview.importId);
    expect(h.attachments.uploadBinary).toHaveBeenCalledTimes(1);

    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue(storedPreview);
    h.tx.procPurchaseOrder.findFirst.mockResolvedValue(purchaseOrder);
    h.tx.procPurchaseOrderLine.findMany.mockResolvedValue([
      {
        quantity: new Prisma.Decimal(10),
        confirmedQty: new Prisma.Decimal(10),
        receivedQty: new Prisma.Decimal(5),
      },
    ]);
    const applied = await h.service.confirm(
      purchaseOrderId,
      firstPreview.importId,
      {
        previewHash: firstPreview.previewHash,
        acknowledgeExcludedRows: false,
        location: 'Main warehouse',
      },
      actor,
      'first-confirm-key',
    );
    const appliedData = h.tx.procPurchaseOrderReceiptImport.update.mock.calls[0]![0].data;
    const appliedStored = {
      ...storedPreview,
      status: 'applied',
      applyRequestHash: appliedData.applyRequestHash,
      applyOperationKeyHash: appliedData.applyOperationKeyHash,
      responseJson: applied,
      appliedAt: new Date(),
    };

    h.prisma.procPurchaseOrderReceiptImport.findFirst.mockReset();
    h.prisma.procPurchaseOrderReceiptImport.findMany.mockResolvedValue([appliedStored]);
    h.prisma.procPurchaseOrderReceiptImport.findFirstOrThrow.mockResolvedValue(appliedStored);
    const appliedWorkbookReplay = await h.service.preview(
      purchaseOrderId,
      upload(buffer),
      { ...firstMapping, supplierCode: null, internalSku: 'A' },
      actor,
      'different-preview-key',
    );
    expect(appliedWorkbookReplay).toMatchObject({
      importId: firstPreview.importId,
      alreadyApplied: true,
      appliedResult: expect.objectContaining({ replayed: true }),
    });
    expect(h.attachments.uploadBinary).toHaveBeenCalledTimes(1);

    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue(appliedStored);
    const confirmReplay = await h.service.confirm(
      purchaseOrderId,
      firstPreview.importId,
      {
        previewHash: firstPreview.previewHash,
        acknowledgeExcludedRows: false,
        location: 'Main warehouse',
      },
      actor,
      'different-confirm-key',
    );
    expect(confirmReplay).toMatchObject({ replayed: true });
    expect(h.tx.logInventoryMovement.create).toHaveBeenCalledTimes(1);
  });

  it('cannot apply a second staged import after the same workbook was applied through another import id', async () => {
    const h = harness();
    h.tx.procPurchaseOrder.findFirst.mockImplementation(async ({ where }) =>
      where.id === purchaseOrderId && where.tenantId === tenantId
        ? { id: purchaseOrderId, tenantId, origin: 'sourced', status: 'confirmed_by_supplier', revision: 1 }
        : null,
    );
    const staged = {
      id: importId,
      status: 'previewed',
      previewHash: 'second-preview-hash',
      contentHash: 'same-workbook-hash',
      rowsJson: [{ rowNumber: 2, supplierCode: '', internalSku: 'SKU-1', quantity: '2', status: 'matched', purchaseOrderLineId: poLine.id, productId: product.id, productName: product.defaultName, uom: 'pcs', messages: [] }],
      fileName: 'receipt.xlsx',
      attachmentId: 'attachment-2',
    };
    const winner = {
      id: '77777777-7777-4777-8777-777777777777',
      status: 'applied',
      contentHash: staged.contentHash,
      responseJson: {
        importId: '77777777-7777-4777-8777-777777777777',
        purchaseOrderId,
        purchaseOrderNo: 'PO-2026-0001',
        appliedRows: 1,
        appliedQuantity: '2',
        movementIds: ['movement-winner'],
        status: 'applied',
        replayed: false,
      },
    };
    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue(staged);
    h.tx.procPurchaseOrderReceiptImport.findMany.mockResolvedValue([winner]);
    h.tx.procPurchaseOrderReceiptImport.findFirstOrThrow.mockResolvedValue(winner);

    const replay = await h.service.confirm(
      purchaseOrderId,
      importId,
      { previewHash: staged.previewHash, acknowledgeExcludedRows: false, location: 'Main' },
      actor,
      'second-import-confirm-key',
    );

    expect(replay).toMatchObject({ replayed: true, movementIds: ['movement-winner'] });
    expect(h.tx.procPurchaseOrderLine.update).not.toHaveBeenCalled();
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
  });

  it('detects recognized workbook headers when column overrides are blank', async () => {
    const h = harness();
    h.prisma.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'sent',
      supplierCompanyId: '66666666-6666-4666-8666-666666666666',
      lines: [poLine],
      shipments: [],
    });
    h.prisma.catalogSupplierProductLink.findMany.mockResolvedValue([
      { supplierProductCode: 'SUP-1', productId: product.id },
    ]);
    const buffer = await workbookBuffer([
      ['Supplier code', 'Quantity'],
      ['SUP-1', '1.25'],
    ]);

    const preview = await h.service.preview(
      purchaseOrderId,
      upload(buffer),
      { supplierCode: null, internalSku: null, quantity: '', serialNumber: null, batchNumber: null, headerRow: 1, dataStartRow: 2 },
      actor,
      'header-preview-key',
    );

    expect(preview.mapping).toMatchObject({ supplierCode: 'A', quantity: 'B' });
    expect(preview.rows[0]).toMatchObject({ status: 'matched', quantity: '1.25' });
  });

  it('rejects direct receipt when the PO already has an inbound shipment', async () => {
    const h = harness();
    h.prisma.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'in_transit',
      supplierCompanyId: '66666666-6666-4666-8666-666666666666',
      lines: [poLine],
      shipments: [{ id: 'shipment-1', shipmentNo: 'SHP-1', status: 'in_transit' }],
    });
    const buffer = await workbookBuffer([
      ['Supplier code', 'Quantity'],
      ['SUP-1', '1'],
    ]);

    await expect(
      h.service.preview(
        purchaseOrderId,
        upload(buffer),
        { ...mapping, internalSku: null, quantity: 'B', serialNumber: null },
        actor,
        'shipment-conflict-key',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PO_RECEIPT_SHIPMENT_CONFLICT' }),
    });
    expect(h.attachments.uploadBinary).not.toHaveBeenCalled();
  });

  it('rechecks shipment linkage at confirm and applies no PO or inventory writes', async () => {
    const h = harness();
    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue({
      id: importId,
      status: 'previewed',
      previewHash: 'preview-hash',
      rowsJson: [{ rowNumber: 2, supplierCode: 'SUP-1', internalSku: '', quantity: '1', status: 'matched', purchaseOrderLineId: poLine.id, productId: product.id, productName: product.defaultName, uom: 'pcs', messages: [] }],
      fileName: 'receipt.xlsx',
      attachmentId: 'attachment-1',
    });
    h.tx.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'in_transit',
      timelineJson: [],
      lines: [poLine],
      shipments: [{ id: 'shipment-1', shipmentNo: 'SHP-1', status: 'in_transit' }],
    });

    await expect(
      h.service.confirm(purchaseOrderId, importId, { previewHash: 'preview-hash', acknowledgeExcludedRows: false, location: 'Main' }, actor, 'shipment-confirm-key'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'PO_RECEIPT_SHIPMENT_CONFLICT' }),
    });
    expect(h.tx.procPurchaseOrderLine.update).not.toHaveBeenCalled();
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
    const lockKeys = h.tx.$executeRaw.mock.calls.flatMap(
      ([query]) => (query as { values?: unknown[] }).values ?? [],
    );
    expect(lockKeys).toContain(
      purchaseOrderInboundLockKey(tenantId, purchaseOrderId),
    );
  });

  it('rejects unsafe decimal precision and values outside Decimal(18,6)', async () => {
    const h = harness();
    h.prisma.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'sent',
      supplierCompanyId: '66666666-6666-4666-8666-666666666666',
      lines: [poLine],
      shipments: [],
    });
    h.prisma.catalogSupplierProductLink.findMany.mockResolvedValue([
      { supplierProductCode: 'SUP-1', productId: product.id },
    ]);
    const buffer = await workbookBuffer([
      ['Supplier code', 'Quantity'],
      ['SUP-1', '1.1234567'],
      ['SUP-1', '1000000000000'],
    ]);

    const preview = await h.service.preview(
      purchaseOrderId,
      upload(buffer),
      { ...mapping, internalSku: null, quantity: 'B', serialNumber: null },
      actor,
      'precision-preview-key',
    );
    expect(preview.rows).toEqual([
      expect.objectContaining({ status: 'invalid', quantity: null }),
      expect.objectContaining({ status: 'invalid', quantity: null }),
    ]);
  });

  it('persists fractional receipt quantity as Decimal without a Float round-trip', async () => {
    const h = harness();
    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue({
      id: importId,
      status: 'previewed',
      previewHash: 'preview-hash',
      rowsJson: [{ rowNumber: 2, supplierCode: 'SUP-1', internalSku: '', quantity: '0.1', status: 'matched', purchaseOrderLineId: poLine.id, productId: product.id, productName: product.defaultName, uom: 'pcs', messages: [] }],
      fileName: 'receipt.xlsx',
      attachmentId: 'attachment-1',
    });
    h.tx.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'sent',
      timelineJson: [],
      lines: [{ ...poLine, quantity: new Prisma.Decimal(1), confirmedQty: new Prisma.Decimal(1), receivedQty: new Prisma.Decimal(0) }],
      shipments: [],
    });
    h.tx.procPurchaseOrderLine.findMany.mockResolvedValue([
      {
        quantity: new Prisma.Decimal(1),
        confirmedQty: new Prisma.Decimal(1),
        receivedQty: new Prisma.Decimal('0.1'),
      },
    ]);

    await expect(
      h.service.confirm(purchaseOrderId, importId, { previewHash: 'preview-hash', acknowledgeExcludedRows: false, location: 'Main' }, actor, 'precision-confirm-key'),
    ).resolves.toMatchObject({ appliedQuantity: '0.1' });
    expect(h.tx.logInventoryMovement.create).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ quantity: new Prisma.Decimal('0.1') }),
      }),
    );
  });

  it('rejects a malicious XLSX central directory before ExcelJS expansion', async () => {
    const h = harness();
    const safe = await workbookBuffer([
      ['Supplier code', 'Quantity'],
      ['SUP-1', '1'],
    ]);
    const malicious = Buffer.from(safe);
    for (let offset = 0; offset <= malicious.length - 46; offset += 1) {
      if (malicious.readUInt32LE(offset) === 0x02014b50) {
        malicious.writeUInt32LE(100 * 1024 * 1024, offset + 24);
        break;
      }
    }

    await expect(
      h.service.preview(purchaseOrderId, upload(malicious), mapping, actor, 'zip-bomb-key'),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'UNSAFE_XLSX_ARCHIVE' }),
    });
    expect(h.prisma.procPurchaseOrder.findFirst).not.toHaveBeenCalled();
  });

  it('rejects forged low ZIP sizes after bounded actual decompression and before ExcelJS', async () => {
    const h = harness();
    const safe = await workbookBuffer([
      ['Supplier code', 'Quantity'],
      ['SUP-1', '1'],
    ]);
    const malicious = Buffer.from(safe);
    let patched = false;
    for (let offset = 0; offset <= malicious.length - 46; offset += 1) {
      if (malicious.readUInt32LE(offset) !== 0x02014b50) continue;
      const nameLength = malicious.readUInt16LE(offset + 28);
      const name = malicious
        .subarray(offset + 46, offset + 46 + nameLength)
        .toString('utf8');
      if (name !== 'xl/worksheets/sheet1.xml') continue;
      // The declared value is small enough to pass all metadata-only limits,
      // while the actual deflate stream still expands to the worksheet XML.
      malicious.writeUInt32LE(1, offset + 24);
      patched = true;
      break;
    }
    expect(patched).toBe(true);

    await expect(
      h.service.preview(
        purchaseOrderId,
        upload(malicious),
        mapping,
        actor,
        'forged-low-zip-size-key',
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'UNSAFE_XLSX_ARCHIVE' }),
    });
    expect(h.prisma.procPurchaseOrder.findFirst).not.toHaveBeenCalled();
  });

  it('removes the keyed source attachment when staging or audit fails', async () => {
    const h = harness();
    h.prisma.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'sent',
      supplierCompanyId: '66666666-6666-4666-8666-666666666666',
      lines: [poLine],
      shipments: [],
    });
    h.prisma.catalogSupplierProductLink.findMany.mockResolvedValue([
      { supplierProductCode: 'SUP-1', productId: product.id },
    ]);
    h.prisma.$transaction.mockRejectedValueOnce(new Error('audit unavailable'));
    const buffer = await workbookBuffer([
      ['Supplier code', 'Quantity'],
      ['SUP-1', '1'],
    ]);

    await expect(
      h.service.preview(
        purchaseOrderId,
        upload(buffer),
        { ...mapping, internalSku: null, quantity: 'B', serialNumber: null },
        actor,
        'failed-staging-key',
      ),
    ).rejects.toThrow('audit unavailable');
    expect(h.attachments.deleteAttachment).toHaveBeenCalledWith('attachment-1', actor);
  });
});

describe('FEAT-041 U3 the identity reaches the ledger', () => {
  it('writes the serial and the batch onto the inventory movement', async () => {
    // Until now these values were parked inside the import blob and the
    // movement knew nothing about them, which is what "not applied yet" meant.
    const h = harness();
    h.tx.procPurchaseOrderReceiptImport.findFirst.mockResolvedValue({
      id: importId,
      status: 'previewed',
      previewHash: 'preview-hash',
      rowsJson: [
        {
          rowNumber: 2,
          supplierCode: 'SUP-1',
          internalSku: '',
          quantity: 1,
          serialNumber: 'SER-1',
          batchNumber: 'LOT-7',
          status: 'matched',
          purchaseOrderLineId: poLine.id,
          productId: product.id,
          productName: product.defaultName,
          uom: 'pcs',
          messages: [],
        },
      ],
      fileName: 'receipt.xlsx',
      attachmentId: 'attachment-1',
    });
    h.tx.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'in_transit',
      timelineJson: [],
      lines: [poLine],
      shipments: [],
    });
    h.tx.procPurchaseOrderLine.findMany.mockResolvedValue([
      {
        quantity: new Prisma.Decimal(10),
        confirmedQty: new Prisma.Decimal(10),
        receivedQty: new Prisma.Decimal(3),
      },
    ]);

    await h.service.confirm(
      purchaseOrderId,
      importId,
      {
        previewHash: 'preview-hash',
        acknowledgeExcludedRows: false,
        location: 'Main warehouse',
      },
      actor,
      'receipt-operation-identity',
    );

    expect(h.tx.logInventoryMovement.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        serialNumber: 'SER-1',
        batchNumber: 'LOT-7',
      }),
    });
  });
});

describe('FEAT-041 U3 a tracked product is received with its identity', () => {
  function trackedHarness(flags: { tracksSerial?: boolean; tracksBatch?: boolean }) {
    const h = harness();
    const trackedProduct = { ...product, ...flags };
    h.prisma.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'in_transit',
      supplierCompanyId: '66666666-6666-4666-8666-666666666666',
      lines: [{ ...poLine, product: trackedProduct }],
      shipments: [],
    });
    h.prisma.catalogSupplierProductLink.findMany.mockResolvedValue([
      { supplierProductCode: 'SUP-1', productId: product.id },
    ]);
    return h;
  }

  async function previewSheet(
    h: ReturnType<typeof harness>,
    rows: unknown[][],
    columns = mapping,
  ) {
    const buffer = await workbookBuffer([
      ['Supplier code', 'SKU', 'Quantity', 'Serial', 'Batch'],
      ...(rows as (string | number)[][]),
    ]);
    return h.service.preview(
      purchaseOrderId,
      upload(buffer),
      columns,
      actor,
      `preview-${Math.random()}`,
    );
  }

  it('refuses a serial-tracked row that carries no serial', async () => {
    // Receiving it would put a unit on the shelf that nothing can ever name.
    const h = trackedHarness({ tracksSerial: true });

    const preview = await previewSheet(h, [['SUP-1', '', 1, '']]);

    expect(preview.rows[0]).toMatchObject({
      status: 'invalid',
      messages: expect.arrayContaining([
        'This product is tracked by serial number and the row carries none',
      ]),
    });
    expect(preview.counts.matched).toBe(0);
  });

  it('refuses a serial that claims more than one unit', async () => {
    // Splitting the row into five would mean inventing four serial numbers
    // nobody typed.
    const h = trackedHarness({ tracksSerial: true });

    const preview = await previewSheet(h, [['SUP-1', '', 5, 'SER-1']]);

    expect(preview.rows[0]).toMatchObject({
      status: 'invalid',
      messages: expect.arrayContaining([
        'A serial number identifies one unit, so the row must receive exactly one',
      ]),
    });
  });

  it('accepts a serial-tracked row that names one unit', async () => {
    const h = trackedHarness({ tracksSerial: true });

    const preview = await previewSheet(h, [['SUP-1', '', 1, 'SER-1']]);

    expect(preview.rows[0]).toMatchObject({
      status: 'matched',
      serialNumber: 'SER-1',
    });
    expect(preview.counts.matched).toBe(1);
  });

  function prepareConfirmation(
    h: ReturnType<typeof harness>,
    preview: PurchaseOrderReceiptImportPreview,
    outstanding = 3,
  ) {
    const staged = h.tx.procPurchaseOrderReceiptImport.create.mock.calls[0]![0].data;
    h.tx.procPurchaseOrderReceiptImport.findFirst.mockImplementation(
      async ({ where }: { where: { id?: string } }) =>
        where.id === preview.importId ? staged : null,
    );
    const line = {
      ...poLine,
      quantity: new Prisma.Decimal(3),
      confirmedQty: new Prisma.Decimal(3),
      receivedQty: new Prisma.Decimal(3 - outstanding),
    };
    h.tx.procPurchaseOrder.findFirst.mockResolvedValue({
      id: purchaseOrderId,
      poNo: 'PO-2026-0001',
      status: 'in_transit',
      timelineJson: [],
      lines: [line],
      shipments: [],
    });
    h.tx.procPurchaseOrderLine.findMany.mockResolvedValue([
      { ...line, receivedQty: new Prisma.Decimal(3) },
    ]);
    return () => h.service.confirm(
      purchaseOrderId,
      preview.importId,
      {
        previewHash: preview.previewHash,
        acknowledgeExcludedRows: false,
        location: 'Main warehouse',
      },
      actor,
      'serial-receipt-operation',
    );
  }

  const threeSerialRows = [
    ['SUP-1', '', 1, 'SER-1'],
    ['', 'SKU-1', 1, 'SER-2'],
    ['SUP-1', 'SKU-1', 1, 'SER-3'],
  ];

  it('imports three distinct one-unit serial rows for the same purchase-order line', async () => {
    const h = trackedHarness({ tracksSerial: true });
    const preview = await previewSheet(h, threeSerialRows);

    expect(preview.counts).toMatchObject({ matched: 3, duplicate: 0, excluded: 0 });
    expect(preview.rows.map((row) => row.purchaseOrderLineId)).toEqual([
      poLine.id, poLine.id, poLine.id,
    ]);
    const confirm = prepareConfirmation(h, preview);
    const result = await confirm();

    expect(result).toMatchObject({ appliedRows: 3, appliedQuantity: '3', replayed: false });
    expect(h.tx.procPurchaseOrderLine.update).toHaveBeenCalledTimes(3);
    for (const call of h.tx.procPurchaseOrderLine.update.mock.calls) {
      expect(call[0]).toEqual({
        where: { id: poLine.id },
        data: { receivedQty: { increment: new Prisma.Decimal(1) } },
      });
    }
    expect(h.tx.logInventoryMovement.create.mock.calls.map(([input]) => ({
      serialNumber: input.data.serialNumber,
      quantity: input.data.quantity.toString(),
      purchaseOrderLineId: input.data.purchaseOrderLineId,
    }))).toEqual(['SER-1', 'SER-2', 'SER-3'].map((serialNumber) => ({
      serialNumber, quantity: '1', purchaseOrderLineId: poLine.id,
    })));
    expect(h.tx.procPurchaseOrder.update).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ status: 'received' }),
    }));
  });

  it('excludes repeated serials even when their batch values differ', async () => {
    const h = trackedHarness({ tracksSerial: true, tracksBatch: true });
    const preview = await previewSheet(h, [
      ['SUP-1', '', 1, 'SER-1', 'LOT-1'],
      ['', 'SKU-1', 1, 'SER-1', 'LOT-2'],
    ], { ...mapping, batchNumber: 'E' });

    expect(preview.counts).toMatchObject({ matched: 0, duplicate: 2, excluded: 2 });
    await expect(prepareConfirmation(h, preview)()).rejects.toThrow('No matched receipt rows');
    expect(h.tx.procPurchaseOrderLine.update).not.toHaveBeenCalled();
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
  });

  it('still excludes repeated untracked lines carrying distinct serial values', async () => {
    const h = trackedHarness({});
    const preview = await previewSheet(h, threeSerialRows);

    expect(preview.counts).toMatchObject({ matched: 0, duplicate: 3, excluded: 3 });
    await expect(prepareConfirmation(h, preview)()).rejects.toThrow('No matched receipt rows');
    expect(h.tx.procPurchaseOrderLine.update).not.toHaveBeenCalled();
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
  });

  it('rejects cumulative serial overreceipt before making any receipt writes', async () => {
    const h = trackedHarness({ tracksSerial: true });
    const preview = await previewSheet(h, threeSerialRows);
    expect(preview.counts.matched).toBe(3);

    await expect(prepareConfirmation(h, preview, 2)()).rejects.toThrow(
      'exceeds the current outstanding quantity 2',
    );
    expect(h.tx.procPurchaseOrderLine.update).not.toHaveBeenCalled();
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.procPurchaseOrder.update).not.toHaveBeenCalled();
    expect(h.tx.procPurchaseOrderReceiptImport.update).not.toHaveBeenCalled();
    expect(h.inventory.invalidateCache).not.toHaveBeenCalled();
  });

  it('still refuses a serial already on hand when receiving multiple serial rows', async () => {
    const h = trackedHarness({ tracksSerial: true });
    const preview = await previewSheet(h, threeSerialRows);
    expect(preview.counts.matched).toBe(3);
    const confirm = prepareConfirmation(h, preview);
    h.tx.logInventoryMovement.findMany.mockResolvedValue([{
      movementType: 'purchase_order_receipt_import',
      quantity: new Prisma.Decimal(1),
      fromBucket: 'supplier',
      toBucket: 'main_warehouse_on_hand',
    }]);

    await expect(confirm()).rejects.toThrow('Serial SER-1 is already on hand');
    expect(h.tx.logInventoryMovement.findMany).toHaveBeenCalledWith({
      where: { tenantId, productId: product.id, serialNumber: 'SER-1' },
      select: expect.any(Object),
    });
    expect(h.tx.logInventoryMovement.create).not.toHaveBeenCalled();
    expect(h.tx.procPurchaseOrderReceiptImport.update).not.toHaveBeenCalled();
    expect(h.inventory.invalidateCache).not.toHaveBeenCalled();
  });

  it('refuses a batch-tracked row that carries no batch', async () => {
    const h = trackedHarness({ tracksBatch: true });

    const preview = await previewSheet(
      h,
      [['SUP-1', '', 4, '', '']],
      { ...mapping, batchNumber: 'E' },
    );

    expect(preview.rows[0]).toMatchObject({
      status: 'invalid',
      messages: expect.arrayContaining([
        'This product is tracked by batch and the row carries none',
      ]),
    });
  });

  it('accepts a batch of many units, because a batch is not a unit', async () => {
    const h = trackedHarness({ tracksBatch: true });

    const preview = await previewSheet(
      h,
      [['SUP-1', '', 4, '', 'LOT-7']],
      { ...mapping, batchNumber: 'E' },
    );

    expect(preview.rows[0]).toMatchObject({
      status: 'matched',
      batchNumber: 'LOT-7',
    });
  });

  it('leaves an untracked product alone and still records what was in the sheet', async () => {
    // Tracking is a property of the product, not of the spreadsheet: an
    // untracked product must not start refusing rows.
    const h = trackedHarness({});

    const preview = await previewSheet(h, [['SUP-1', '', 3, 'SER-9']]);

    expect(preview.rows[0]).toMatchObject({
      status: 'matched',
      serialNumber: 'SER-9',
    });
  });
});
