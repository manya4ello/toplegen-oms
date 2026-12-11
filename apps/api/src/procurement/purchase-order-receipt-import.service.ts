import { readableReceiptDocument } from './receipt-document-projection';
import { assertOperationalPurchaseOrder } from './purchase-order-origin';
import { createHash, randomUUID } from 'node:crypto';
import { createInflateRaw } from 'node:zlib';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  forwardRef,
  Inject,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import * as ExcelJS from 'exceljs';
import type { AuthUser } from '../auth/auth.types';
import { AttachmentsService } from '../attachments/attachments.service';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { AuditService } from '../users/audit.service';
import type {
  ConfirmPurchaseOrderReceiptImportRequest,
  PurchaseOrderReceiptColumnMapping,
  PurchaseOrderReceiptDocument,
  PurchaseOrderReceiptDocumentSnapshot,
  PurchaseOrderReceiptImportPreview,
  PurchaseOrderReceiptImportResult,
  PurchaseOrderReceiptPreviewRow,
  ReceiptQuantityPartSnapshot,
} from './purchase-order-receipt-import.types';
import { purchaseOrderInboundLockKey } from './purchase-order-inbound-lock';
import { lockInventoryStock } from '../inventory/inventory-stock-lock';
import { receiptReversalSummary, receiptWorkflowHash } from './purchase-order-receipt-reversal.service';
import { positionFromMovements } from '../inventory/product-position';
import { receiptInspectionRequired, receiptStockBucket, stagedReceiptInspection } from './purchase-order-receipt-inspection';

const MAX_FILE_BYTES = 5 * 1024 * 1024;
const MAX_ROWS = 2_000;
const MAX_ZIP_ENTRIES = 256;
const MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES = 15 * 1024 * 1024;
const MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 50 * 1024 * 1024;
const MAX_ZIP_COMPRESSION_RATIO = 200;
const XLSX_MIME =
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const RECEIVABLE_STATUSES = new Set([
  'sent',
  'confirmed',
  'confirmed_by_supplier',
  'partial_ready',
  'in_transit',
  'partially_received',
]);

type Tx = Prisma.TransactionClient;

/**
 * Why a row cannot be received as it stands.
 *
 * A product that declares serial or batch tracking is making a promise about
 * every unit of it in the warehouse. Receiving a row that does not carry the
 * identity would break that promise quietly, and the break is unrepairable:
 * the stock is on the shelf, indistinguishable, and there is no honest way to
 * decide afterwards which unit was which.
 *
 * A serial names one unit. A row that claims five of them under one serial is
 * a contradiction in the source data, and splitting it into five would mean
 * inventing four serial numbers nobody typed.
 */
function trackingMessages(
  product: { tracksSerial: boolean; tracksBatch: boolean },
  row: {
    serialNumber: string | null;
    batchNumber: string | null;
    quantity: string | null;
  },
): string[] {
  const messages: string[] = [];
  if (product.tracksSerial) {
    if (!row.serialNumber) {
      messages.push('This product is tracked by serial number and the row carries none');
    } else {
      const quantity = decimalOrNull(row.quantity);
      if (quantity && !quantity.equals(1)) {
        messages.push('A serial number identifies one unit, so the row must receive exactly one');
      }
    }
  }
  if (product.tracksBatch && !row.batchNumber) {
    messages.push('This product is tracked by batch and the row carries none');
  }
  return messages;
}

function decimalOrNull(value: string | null): Prisma.Decimal | null {
  if (!value) return null;
  try {
    return new Prisma.Decimal(value);
  } catch {
    // A quantity this malformed already failed parsing; that error stands.
    return null;
  }
}

function normalizeReceiptDocument(value: unknown): PurchaseOrderReceiptDocument | undefined {
  if (value == null) return undefined;
  const fields = ['receivedBy', 'receivedOn', 'carrier', 'customerName', 'customerOrderReference', 'linkedSalesOrderId'] as const;
  if (typeof value !== 'object' || Array.isArray(value) ||
      Object.keys(value).some((key) => !fields.some((field) => field === key))) {
    throw new BadRequestException('Invalid receipt document fields');
  }
  const document: PurchaseOrderReceiptDocument = {};
  for (const field of fields) {
    const raw = (value as Record<string, unknown>)[field];
    if (raw == null) continue;
    if (typeof raw !== 'string' || raw.trim().length > 250) {
      throw new BadRequestException(`Invalid receipt document field: ${field}`);
    }
    if (raw.trim()) document[field] = raw.trim();
  }
  if (document.receivedOn) {
    const date = new Date(`${document.receivedOn}T00:00:00Z`);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(document.receivedOn) || !Number.isFinite(date.getTime()) ||
        date.toISOString().slice(0, 10) !== document.receivedOn) {
      throw new BadRequestException('Receipt date must be a calendar date in YYYY-MM-DD format');
    }
  }
  if (document.linkedSalesOrderId && !UUID_PATTERN.test(document.linkedSalesOrderId)) {
    throw new BadRequestException('Invalid linked sales order ID');
  }
  return Object.keys(document).length ? document : undefined;
}

function normalizeReceiptDocumentForReplay(snapshot?: PurchaseOrderReceiptDocumentSnapshot) {
  if (!snapshot) return undefined;
  const { linkedSalesOrderNo: _orderNo, linkedCustomerName: _customer, ...input } = snapshot;
  return normalizeReceiptDocument(input);
}

@Injectable()
export class PurchaseOrderReceiptImportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly tenantContext: TenantContextService,
    private readonly attachments: AttachmentsService,
    private readonly audit: AuditService,
    @Inject(forwardRef(() => InventoryService))
    private readonly inventory: InventoryService,
  ) {}

  async preview(
    purchaseOrderId: string,
    file: Express.Multer.File,
    mapping: PurchaseOrderReceiptColumnMapping,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<PurchaseOrderReceiptImportPreview> {
    this.assertDatabase();
    this.assertUuid(purchaseOrderId, 'purchaseOrderId');
    this.assertActor(actor);
    await this.assertFile(file);
    const key = idempotencyKey?.trim();
    if (!key || key.length > 200) {
      throw new BadRequestException({
        code: 'PO_RECEIPT_PREVIEW_KEY_REQUIRED',
        message: 'A valid Idempotency-Key header is required for preview',
      });
    }
    const normalizedMapping = this.normalizeMapping(mapping);
    const tenantId = this.tenantContext.getTenantId();
    const contentHash = this.hash(file.buffer);
    const previewOperationKeyHash = this.hash(key);
    const previewRequestHash = this.hash(
      stableStringify({ purchaseOrderId, contentHash, mapping: normalizedMapping }),
    );
    const purchaseOrder = await this.prisma.procPurchaseOrder.findFirst({
      where: { id: purchaseOrderId, tenantId },
      include: {
        lines: {
          include: {
            product: {
              include: { identifiers: true },
            },
          },
          orderBy: { createdAt: 'asc' },
        },
        shipments: { select: { id: true, shipmentNo: true, status: true } },
      },
    });
    if (!purchaseOrder) throw new NotFoundException('Purchase order not found');
    assertOperationalPurchaseOrder(purchaseOrder);
    const keyedExisting = await this.prisma.procPurchaseOrderReceiptImport.findFirst({
      where: { tenantId, actorUserId: actor.id, previewOperationKeyHash },
      include: { purchaseOrder: { select: { poNo: true } }, reversal: true },
    });
    if (keyedExisting) {
      if (keyedExisting.previewRequestHash !== previewRequestHash) {
        throw new ConflictException({
          code: 'IDEMPOTENCY_KEY_REUSED',
          message: 'Preview key was already used for another workbook or mapping',
        });
      }
      return this.storedPreview(keyedExisting, actor);
    }

    const appliedId = await this.appliedWorkbookPart(this.prisma, tenantId, purchaseOrderId, contentHash, normalizedMapping);
    if (appliedId) {
      const applied = await this.prisma.procPurchaseOrderReceiptImport.findFirstOrThrow({
        where: { id: appliedId, tenantId, purchaseOrderId }, include: { purchaseOrder: { select: { poNo: true } }, reversal: true },
      });
      return this.storedPreview(applied, actor);
    }

    if (!RECEIVABLE_STATUSES.has(purchaseOrder.status)) {
      throw new ConflictException(
        `Purchase order ${purchaseOrder.poNo} cannot receive stock while its status is ${purchaseOrder.status}`,
      );
    }
    if (!purchaseOrder.supplierCompanyId) {
      throw new ConflictException('Purchase order has no supplier company');
    }
    if (purchaseOrder.lines.length === 0) {
      throw new ConflictException('Purchase order has no normalized lines');
    }
    this.assertNoShipmentReceiptPath(purchaseOrder.shipments);
    const parsed = await this.parseWorkbook(file.buffer, normalizedMapping);
    const rows = await this.resolveRows(
      parsed.rows,
      purchaseOrder.lines,
      purchaseOrder.supplierCompanyId,
      tenantId,
    );
    if (parsed.mapping.quantityPart) {
      const row = rows[0];
      if (!row || row.status !== 'matched' || !row.quantity || row.serialNumber ||
          new Prisma.Decimal(parsed.mapping.quantityPart.quantity).gt(row.quantity)) {
        throw new BadRequestException({ code: 'PO_RECEIPT_PART_INVALID', message: 'Split one matched non-serialized row within its original quantity.' });
      }
      row.sourceQuantity = row.quantity;
      row.quantity = parsed.mapping.quantityPart.quantity;
      await this.appliedWorkbookPart(this.prisma, tenantId, purchaseOrderId, contentHash, parsed.mapping, row);
    }
    const counts = this.countRows(rows);
    const previewHash = this.hash(
      stableStringify({
        purchaseOrderId,
        contentHash,
        mapping: parsed.mapping,
        rows,
      }),
    );
    const fingerprint = this.hash(
      stableStringify({ purchaseOrderId, contentHash, mapping: parsed.mapping }),
    );
    const fingerprintExisting = await this.prisma.procPurchaseOrderReceiptImport.findFirst({
      where: { tenantId, purchaseOrderId, fingerprint },
      include: { purchaseOrder: { select: { poNo: true } }, reversal: true },
    });
    if (fingerprintExisting) return this.storedPreview(fingerprintExisting, actor);
    const attachment = await this.attachments.uploadBinary(
      {
        entityType: 'purchase_order',
        entityId: purchaseOrderId,
        entityLabel: purchaseOrder.poNo,
        category: 'other',
        notes: 'Source workbook for purchase-order receipt preview.',
      },
      file,
      actor,
      {
        keyHash: previewOperationKeyHash,
        requestHash: previewRequestHash,
        contentHash,
      },
    );
    const importId = randomUUID();
    const auditId = randomUUID();
    let auditEvent: Awaited<ReturnType<AuditService['recordEventDurably']>>;
    try {
      auditEvent = await this.prisma.$transaction(async (tx) => {
        await tx.procPurchaseOrderReceiptImport.create({
        data: {
          id: importId,
          tenantId,
          purchaseOrderId,
          actorUserId: actor.id,
          status: 'previewed',
          fileName: file.originalname.slice(0, 255),
          fileSize: file.size,
          mimeType: file.mimetype || XLSX_MIME,
          contentHash,
          attachmentId: attachment.id,
          fingerprint,
          previewOperationKeyHash,
          previewRequestHash,
          mappingJson: parsed.mapping as unknown as Prisma.InputJsonValue,
          rowsJson: rows as unknown as Prisma.InputJsonValue,
          columnsJson: parsed.columns as unknown as Prisma.InputJsonValue,
          countsJson: counts as unknown as Prisma.InputJsonValue,
          previewHash,
        },
        });
        return this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'purchase_order.receipt_import_previewed',
          entityType: 'purchase_order',
          entityId: purchaseOrderId,
          entityLabel: purchaseOrder.poNo,
          detail: {
            importId,
            attachmentId: attachment.id,
            fileName: file.originalname,
            contentHash,
            counts,
          },
        },
        auditId,
        tx,
        );
      });
    } catch (error) {
      const winner = this.isUniqueViolation(error)
        ? await this.prisma.procPurchaseOrderReceiptImport.findFirst({
            where: {
              tenantId,
              OR: [
                { purchaseOrderId, fingerprint },
                { actorUserId: actor.id, previewOperationKeyHash },
              ],
            },
            include: { purchaseOrder: { select: { poNo: true } }, reversal: true },
          })
        : null;
      if (!winner || winner.attachmentId !== attachment.id) {
        await this.attachments.deleteAttachment(attachment.id, actor);
      }
      if (winner) {
        if (winner.previewRequestHash !== previewRequestHash && winner.previewOperationKeyHash === previewOperationKeyHash) {
          throw new ConflictException({
            code: 'IDEMPOTENCY_KEY_REUSED',
            message: 'Preview key was already used for another workbook or mapping',
          });
        }
        return this.storedPreview(winner, actor);
      }
      throw error;
    }
    this.audit.rememberEvent(auditEvent);

    return {
      importId,
      purchaseOrderId,
      purchaseOrderNo: purchaseOrder.poNo,
      fileName: file.originalname,
      previewHash,
      mapping: parsed.mapping,
      columns: parsed.columns,
      rows,
      counts,
      attachmentId: attachment.id,
      alreadyApplied: false,
      appliedResult: null,
    };
  }

  async confirm(
    purchaseOrderId: string,
    importId: string,
    body: ConfirmPurchaseOrderReceiptImportRequest,
    actor: AuthUser,
    idempotencyKey?: string,
  ): Promise<PurchaseOrderReceiptImportResult> {
    this.assertDatabase();
    this.assertUuid(purchaseOrderId, 'purchaseOrderId');
    this.assertUuid(importId, 'importId');
    this.assertActor(actor);
    const key = idempotencyKey?.trim();
    if (!key || key.length > 200) {
      throw new BadRequestException('A valid Idempotency-Key header is required');
    }
    const location = body.location?.trim();
    if (!location) throw new BadRequestException('location is required');
    if (!body.previewHash?.trim()) {
      throw new BadRequestException('previewHash is required');
    }
    const document = normalizeReceiptDocument(body.document);
    const request = {
      ...(document ? { document } : {}),
      previewHash: body.previewHash.trim(),
      acknowledgeExcludedRows: body.acknowledgeExcludedRows === true,
      location,
      note: body.note?.trim() || '',
    };
    const operationKeyHash = this.hash(key);
    const requestHash = this.hash(stableStringify(request));
    const tenantId = this.tenantContext.getTenantId();
    const rememberedAudits: Array<Awaited<ReturnType<AuditService['recordEventDurably']>>> = [];

    const result = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `po-receipt-import:${tenantId}:${importId}`);
      await this.lock(
        tx,
        purchaseOrderInboundLockKey(tenantId, purchaseOrderId),
      );
      const purchaseOrder = await tx.procPurchaseOrder.findFirst({
        where: { id: purchaseOrderId, tenantId },
        include: {
          lines: true,
          shipments: { select: { id: true, shipmentNo: true, status: true } },
        },
      });
      if (!purchaseOrder) throw new NotFoundException('Purchase order not found');
      assertOperationalPurchaseOrder(purchaseOrder);
      const staged = await tx.procPurchaseOrderReceiptImport.findFirst({
        where: { id: importId, purchaseOrderId, tenantId },
        include: { reversal: true },
      });
      if (!staged) throw new NotFoundException('Receipt import preview not found');
      if (staged.status === 'applied') {
        if (staged.applyRequestHash !== requestHash) {
          throw new ConflictException(
            'Receipt import was already applied with a different confirmed request',
          );
        }
        return {
          ...(staged.responseJson as unknown as PurchaseOrderReceiptImportResult),
          replayed: true,
          reversal: receiptReversalSummary(staged.reversal),
        };
      }
      const mapping = staged.mappingJson as unknown as PurchaseOrderReceiptColumnMapping;
      const sourceRows = mapping?.sourceRows;
      const rows = this.rowsFromJson(staged.rowsJson);
      const appliedId = await this.appliedWorkbookPart(tx, tenantId, purchaseOrderId, staged.contentHash, mapping, rows[0]);
      if (appliedId) {
        const existing = await tx.procPurchaseOrderReceiptImport.findFirstOrThrow({
          where: { id: appliedId, tenantId, purchaseOrderId }, include: { reversal: true },
        });
        const applied = existing.responseJson as unknown as PurchaseOrderReceiptImportResult;
        if (stableStringify(normalizeReceiptDocumentForReplay(applied.document) ?? null) !== stableStringify(document ?? null)) {
          throw new ConflictException('Receipt rows were already applied with different document details');
        }
        return { ...applied, replayed: true, reversal: receiptReversalSummary(existing.reversal) };
      }
      if (staged.previewHash !== request.previewHash) {
        throw new ConflictException('Preview changed; upload and review the workbook again');
      }
      let documentSnapshot: PurchaseOrderReceiptDocumentSnapshot | undefined = document;
      if (document?.linkedSalesOrderId) {
        if (!actor.permissions.includes('sales_order.read')) {
          throw new ForbiddenException('Reading sales orders is required to link a receipt');
        }
        const order = await tx.salesOrder.findFirst({
          where: { id: document.linkedSalesOrderId, tenantId },
          select: { orderNo: true, customerCompanyName: true },
        });
        if (!order) throw new NotFoundException('Sales order not found');
        documentSnapshot = { ...document, linkedSalesOrderNo: order.orderNo, linkedCustomerName: order.customerCompanyName };
      }
      const inspectionRequired = stagedReceiptInspection(staged.mappingJson);
      if (inspectionRequired !== receiptInspectionRequired()) {
        throw new ConflictException({code: 'PO_RECEIPT_INSPECTION_CHANGED', message: 'Warehouse inspection policy changed. Preview the workbook again.'});
      }
      const matchedRows = rows.filter((row) => row.status === 'matched');
      if (mapping?.quantityPart) {
        const row = matchedRows[0];
        const product = row?.productId && await tx.catalogProduct.findFirst({
          where: { id: row.productId, tenantId }, select: { tracksSerial: true, tracksBatch: true },
        });
        if (!product || product.tracksSerial || (product.tracksBatch && !row?.batchNumber)) {
          throw new ConflictException({ code: 'PO_RECEIPT_PART_INVALID', message: 'The product tracking rules do not allow this quantity part.' });
        }
      }
      const excludedRows = rows.length - matchedRows.length;
      if (matchedRows.length === 0) {
        throw new ConflictException('No matched receipt rows are available to apply');
      }
      if (excludedRows > 0 && !request.acknowledgeExcludedRows) {
        throw new BadRequestException(
          'Explicitly acknowledge unmatched, duplicate, or invalid rows before applying matched rows',
        );
      }

      if (!RECEIVABLE_STATUSES.has(purchaseOrder.status)) {
        throw new ConflictException(
          `Purchase order ${purchaseOrder.poNo} cannot receive stock while its status is ${purchaseOrder.status}`,
        );
      }
      this.assertNoShipmentReceiptPath(purchaseOrder.shipments);
      const linesById = new Map(
        purchaseOrder.lines.map((line) => [line.id, line] as const),
      );
      const receivedByLine = new Map<string, Prisma.Decimal>();
      for (const row of matchedRows) {
        const line = row.purchaseOrderLineId
          ? linesById.get(row.purchaseOrderLineId)
          : undefined;
        if (!line || !row.quantity) {
          throw new ConflictException(
            `Receipt row ${row.rowNumber} no longer resolves to a purchase-order line`,
          );
        }
        if ((purchaseOrder.origin ?? 'sourced') !== 'sourced' && (!line.productId || row.productId !== line.productId || !line.confirmedQty.gt(0))) {
          throw new ConflictException('External receipts require a matched canonical product and authoritative confirmed quantity');
        }
        const ordered = line.confirmedQty.gt(0)
          ? line.confirmedQty
          : line.quantity;
        const outstanding = ordered.sub(line.receivedQty);
        const receiptQuantity = (receivedByLine.get(line.id) ?? new Prisma.Decimal(0)).add(row.quantity);
        receivedByLine.set(line.id, receiptQuantity);
        if (receiptQuantity.gt(outstanding)) {
          throw new ConflictException(
            `Receipt row ${row.rowNumber} exceeds the current outstanding quantity ${outstanding.toString()}`,
          );
        }
      }

      await lockInventoryStock(tx, tenantId, matchedRows.map((row) => ({ productId: row.productId!, serialNumber: row.serialNumber, batchNumber: row.batchNumber })));
      const firstActive = await tx.procPurchaseOrderReceiptImport.findFirst({ where: { tenantId, purchaseOrderId, status: 'applied', reversal: { is: null } }, orderBy: [{ applicationOrder: { sort: 'asc', nulls: 'first' } }, { appliedAt: 'asc' }, { id: 'asc' }] });
      const lastApplied = await tx.procPurchaseOrderReceiptImport.findFirst({ where: { tenantId, purchaseOrderId, status: 'applied', applicationOrder: { not: null } }, orderBy: { applicationOrder: 'desc' } });
      const applicationOrder = (lastApplied?.applicationOrder ?? 0) + 1;
      const baselineJson = firstActive ? firstActive.baselineJson : { status: purchaseOrder.status, nextAction: purchaseOrder.nextAction, receivedQuantity: purchaseOrder.lines.reduce((sum, line) => sum.add(line.receivedQty), new Prisma.Decimal(0)).toString() };
      const workflowStateHash = receiptWorkflowHash(purchaseOrder);
      const movementIds: string[] = [];
      const now = new Date();
      for (const row of matchedRows) {
        const line = linesById.get(row.purchaseOrderLineId!)!;
        const quantity = new Prisma.Decimal(row.quantity!);
        await tx.procPurchaseOrderLine.update({
          where: { id: line.id },
          data: { receivedQty: { increment: quantity } },
        });
        // A serial names one physical unit. Enforced here as well as on the
        // shipment path, or the import would be the way around the rule.
        if (row.serialNumber && line.productId) {
          await this.lock(tx, `inventory-serial:${tenantId}:${row.serialNumber}`);
          const held = await tx.logInventoryMovement.findMany({
            where: {
              tenantId,
              productId: line.productId,
              serialNumber: row.serialNumber,
            },
            select: {
              movementType: true,
              quantity: true,
              fromBucket: true,
              toBucket: true,
            },
          });
          const position = positionFromMovements(held);
          if (position.onHand.gt(0) || position.quarantine.gt(0)) {
            throw new ConflictException(
              `Serial ${row.serialNumber} is already on hand; a serial number identifies one unit and cannot be received twice`,
            );
          }
        }
        const movementId = randomUUID();
        const toBucket = receiptStockBucket(row.condition, inspectionRequired);
        movementIds.push(movementId);
        await tx.logInventoryMovement.create({
          data: {
            id: movementId,
            tenantId,
            movementNo: await this.nextMovementNo(tx, tenantId),
            movementType: 'purchase_order_receipt_import',
            productId: line.productId ?? line.id,
            productName: line.description,
            quantity,
            uom: line.uom,
            // What U1 built the columns for: the identity of what arrived,
            // carried on the movement rather than parked in the import blob.
            serialNumber: row.serialNumber,
            batchNumber: row.batchNumber,
            fromBucket: 'supplier',
            toBucket,
            effectiveAt: now,
            createdAt: now,
            referenceLabel: `${purchaseOrder.poNo} Excel receipt`,
            note:
              request.note ||
              `Imported from ${staged.fileName}, row ${row.rowNumber}, at ${location}.`,
            actor: actor.displayName || actor.login,
            inventoryEffect: `${toBucket === 'quarantine' ? 'Quarantine' : 'On-hand'} increased by ${quantity.toString()} ${line.uom} from purchase-order receipt import.`,
            linkedShipmentJson: Prisma.JsonNull,
            linkedPurchaseOrderJson: {
              id: purchaseOrder.id,
              poNo: purchaseOrder.poNo,
              importId,
              attachmentId: staged.attachmentId,
              sourceRowNumber: row.rowNumber,
              ...(inspectionRequired ? { inspectionRequired, condition: row.condition ?? 'PendingInspection' } : {}),
              location,
            },
            linkedSalesOrderJson: Prisma.JsonNull,
            productBalanceJson: {},
            timelineJson: [
              {
                at: now.toISOString(),
                label: `Excel receipt imported at ${location}`,
                actor: actor.displayName || actor.login,
              },
            ],
            purchaseOrderId,
            purchaseOrderLineId: line.id,
          },
        });
      }
      const refreshed = await tx.procPurchaseOrderLine.findMany({
        where: { tenantId, purchaseOrderId },
        select: { quantity: true, confirmedQty: true, receivedQty: true },
      });
      const expected = refreshed.reduce(
        (sum, line) =>
          sum.add(line.confirmedQty.gt(0) ? line.confirmedQty : line.quantity),
        new Prisma.Decimal(0),
      );
      const received = refreshed.reduce(
        (sum, line) => sum.add(line.receivedQty),
        new Prisma.Decimal(0),
      );
      await tx.procPurchaseOrder.update({
        where: { id: purchaseOrderId },
        data: {
          status: received.gte(expected) ? 'received' : 'partially_received',
          nextAction: received.gte(expected)
            ? 'Complete inbound reconciliation and close supplier follow-up.'
            : 'Receive remaining supplier quantity or resolve the open exception.',
          timelineJson: [
            {
              at: now.toISOString(),
              label: `${matchedRows.length} receipt row(s) imported from ${staged.fileName}`,
              actor: actor.displayName || actor.login,
            },
            ...this.arrayValue(purchaseOrder.timelineJson),
          ] as Prisma.InputJsonValue,
        },
      });
      const response: PurchaseOrderReceiptImportResult = {
        importId,
        purchaseOrderId,
        purchaseOrderNo: purchaseOrder.poNo,
        appliedRows: matchedRows.length,
        appliedQuantity: matchedRows
          .reduce(
            (sum, row) => sum.add(row.quantity ?? 0),
            new Prisma.Decimal(0),
          )
          .toString(),
        movementIds,
        recordedByName: actor.displayName || actor.login,
        ...(mapping?.quantityPart ? { quantityPart: this.partSnapshot(mapping, matchedRows[0]!) } : {}),
        ...(sourceRows ? { sourceRows: matchedRows.map((row) => row.rowNumber) } : {}),
        ...(documentSnapshot ? { document: documentSnapshot } : {}),
        status: 'applied',
        replayed: false,
      };
      await tx.procPurchaseOrderReceiptImport.update({
        where: { id: importId },
        data: {
          status: 'applied',
          appliedByUserId: actor.id,
          appliedAt: now,
          applyOperationKeyHash: operationKeyHash,
          applyRequestHash: requestHash,
          responseJson: response as unknown as Prisma.InputJsonValue,
          baselineJson: baselineJson ? baselineJson as Prisma.InputJsonValue : Prisma.JsonNull,
          workflowStateHash,
          applicationOrder,
        },
      });
      const auditEvent = await this.audit.recordEventDurably(
        {
          actorUserId: actor.id,
          actorLogin: actor.login,
          action: 'purchase_order.receipt_import_applied',
          entityType: 'purchase_order',
          entityId: purchaseOrderId,
          entityLabel: purchaseOrder.poNo,
          detail: {
            importId,
            attachmentId: staged.attachmentId,
            appliedRows: response.appliedRows,
            appliedQuantity: response.appliedQuantity,
            excludedRows,
            location,
            movementIds,
          },
        },
        randomUUID(),
        tx,
      );
      rememberedAudits.push(auditEvent);
      return response;
    });
    rememberedAudits.forEach((event) => this.audit.rememberEvent(event));
    this.inventory.invalidateCache();
    return { ...result, document: readableReceiptDocument(result.document, actor) };
  }

  private partSnapshot(mapping: PurchaseOrderReceiptColumnMapping, row: PurchaseOrderReceiptPreviewRow): ReceiptQuantityPartSnapshot {
    if (!mapping.quantityPart || !row.sourceQuantity || row.serialNumber || row.quantity !== mapping.quantityPart.quantity) {
      throw new ConflictException('Invalid staged quantity part');
    }
    // Compare the documented quantity, unit and physical identity across all parts of this worksheet row.
    const sourceIdentity = this.hash(stableStringify([mapping.quantity, row.sourceQuantity, row.purchaseOrderLineId,
      row.productId, row.batchNumber, row.condition ?? 'OK', row.uom]));
    return { ...mapping.quantityPart, sourceQuantity: row.sourceQuantity, sourceIdentity };
  }

  private async appliedWorkbookPart(tx: Tx, tenantId: string, purchaseOrderId: string, contentHash: string,
    mapping: PurchaseOrderReceiptColumnMapping | null, row?: PurchaseOrderReceiptPreviewRow) {
    const sourceRows = mapping?.sourceRows;
    const part = mapping?.quantityPart;
    const imports = await tx.procPurchaseOrderReceiptImport.findMany({
      where: { tenantId, purchaseOrderId, contentHash, status: 'applied' },
      select: { id: true, mappingJson: true, responseJson: true },
    });
    const selection = new Set(sourceRows);
    // An exact retry still returns its first result after a later import receives previously excluded rows.
    for (const row of imports) {
      const previous = row.mappingJson as unknown as PurchaseOrderReceiptColumnMapping;
      const sameRows = !previous?.sourceRows && !sourceRows || previous?.sourceRows?.length === selection.size &&
        previous.sourceRows.every((n) => selection.has(n));
      if (!previous?.quantityPart && !part && sameRows) return row.id;
      if (part && previous?.quantityPart?.reference === part.reference) {
        if (sameRows && part.quantity === previous.quantityPart.quantity) return row.id;
        throw new ConflictException({ code: 'PO_RECEIPT_PART_CHANGED', message: 'That part reference already identifies a different receipt.' });
      }
    }
    const snapshot = part && row ? this.partSnapshot(mapping!, row) : null;
    let posted = new Prisma.Decimal(0);
    for (const existing of imports) {
      const response = existing.responseJson as unknown as PurchaseOrderReceiptImportResult;
      const received = response?.sourceRows;
      if (sourceRows && received && !received.some((n) => selection.has(n))) continue;
      if (!part || !response?.quantityPart) {
        throw new ConflictException({ code: 'PO_RECEIPT_ROWS_OVERLAP', message: 'This workbook already has a receipt for these rows. Check the receipt history and select unused rows.' });
      }
      if (snapshot && response.quantityPart.sourceIdentity !== snapshot.sourceIdentity) {
        throw new ConflictException({ code: 'PO_RECEIPT_PART_CHANGED', message: 'Source quantity or identity differs from the first partial receipt.' });
      }
      posted = posted.add(response.quantityPart.quantity);
    }
    if (snapshot && posted.add(snapshot.quantity).gt(snapshot.sourceQuantity)) {
      throw new ConflictException({ code: 'PO_RECEIPT_PART_EXCEEDED', message: 'The combined receipts exceed the quantity on this workbook row.' });
    }
    return null;
  }

  private async parseWorkbook(
    buffer: Buffer,
    mapping: PurchaseOrderReceiptColumnMapping,
  ): Promise<{
    mapping: PurchaseOrderReceiptColumnMapping;
    columns: Array<{ column: string; heading: string }>;
    rows: Array<{
      rowNumber: number;
      supplierCode: string;
      internalSku: string;
      quantity: string | null;
      serialNumber: string | null;
      batchNumber: string | null;
      condition: PurchaseOrderReceiptPreviewRow['condition'];
      errors: string[];
    }>;
  }> {
    const workbook = new ExcelJS.Workbook();
    try {
      await workbook.xlsx.load(
        buffer.buffer.slice(
          buffer.byteOffset,
          buffer.byteOffset + buffer.byteLength,
        ) as ArrayBuffer,
      );
    } catch {
      throw new BadRequestException('The file is not a readable XLSX workbook');
    }
    const worksheet = workbook.worksheets[0];
    if (!worksheet) throw new BadRequestException('Workbook has no worksheet');
    if (worksheet.rowCount > MAX_ROWS + mapping.dataStartRow) {
      throw new BadRequestException(`Workbook exceeds the ${MAX_ROWS}-row import limit`);
    }
    const maxColumn = Math.min(Math.max(worksheet.columnCount, 1), 100);
    const columns = Array.from({ length: maxColumn }, (_, index) => {
      const columnNumber = index + 1;
      return {
        column: this.columnLetter(columnNumber),
        heading: this.cellText(
          worksheet.getRow(mapping.headerRow).getCell(columnNumber).value,
        ),
      };
    });
    const selectedRows = mapping.sourceRows && new Set(mapping.sourceRows);
    const resolvedMapping = this.resolveHeaderMapping(mapping, columns);
    const supplierCodeColumn = this.columnNumber(resolvedMapping.supplierCode);
    const internalSkuColumn = this.columnNumber(resolvedMapping.internalSku);
    const quantityColumn = this.columnNumber(resolvedMapping.quantity)!;
    const serialColumn = this.columnNumber(resolvedMapping.serialNumber);
    const batchColumn = this.columnNumber(resolvedMapping.batchNumber);
    const conditionColumn = this.columnNumber(resolvedMapping.condition ?? null);
    const rows: Array<{
      rowNumber: number;
      supplierCode: string;
      internalSku: string;
      quantity: string | null;
      serialNumber: string | null;
      batchNumber: string | null;
      condition: PurchaseOrderReceiptPreviewRow['condition'];
      errors: string[];
    }> = [];
    for (
      let rowNumber = mapping.dataStartRow;
      rowNumber <= worksheet.rowCount;
      rowNumber += 1
    ) {
      if (selectedRows && !selectedRows.has(rowNumber)) continue;
      const row = worksheet.getRow(rowNumber);
      const supplierCode = this.cellText(
        supplierCodeColumn ? row.getCell(supplierCodeColumn).value : null,
      ).trim();
      const internalSku = this.cellText(
        internalSkuColumn ? row.getCell(internalSkuColumn).value : null,
      ).trim();
      const quantityText = this.cellText(row.getCell(quantityColumn).value).trim();
      const serialNumber = this.optionalCell(row, serialColumn);
      const batchNumber = this.optionalCell(row, batchColumn);
      if (
        !supplierCode &&
        !internalSku &&
        !quantityText &&
        !serialNumber &&
        !batchNumber
      ) {
        continue;
      }
      const quantity = this.parseQuantity(quantityText);
      const errors: string[] = [];
      const value = this.optionalCell(row, conditionColumn)?.toLowerCase();
      let condition: PurchaseOrderReceiptPreviewRow['condition'] = null;
      if (!value && resolvedMapping.inspectionRequired) condition = 'PendingInspection';
      else if (!conditionColumn || value === 'ok') condition = 'OK';
      else if (value === 'damaged') condition = 'Damaged';
      if (!condition) errors.push('Condition must be OK or Damaged');
      if (!supplierCode && !internalSku) {
        errors.push('Provide a supplier code or internal SKU');
      }
      if (quantity === null) {
        errors.push('Quantity must be positive, at most 12 integer digits and 6 decimal places');
      }
      rows.push({
        rowNumber,
        supplierCode,
        internalSku,
        quantity,
        serialNumber,
        batchNumber,
        condition,
        errors,
      });
    }
    if (rows.length === 0) {
      throw new BadRequestException('Workbook contains no receipt rows');
    }
    if (selectedRows && rows.length !== selectedRows.size) {
      throw new BadRequestException({ code: 'PO_RECEIPT_ROWS_INVALID', message: 'Every selected row must contain receipt data.' });
    }
    return { mapping: resolvedMapping, columns, rows };
  }

  private async resolveRows(
    parsedRows: Awaited<ReturnType<PurchaseOrderReceiptImportService['parseWorkbook']>>['rows'],
    purchaseOrderLines: Array<{
      id: string;
      productId: string | null;
      description: string;
      uom: string;
      product: {
        id: string;
        internalCode: string | null;
        defaultName: string;
        tracksSerial: boolean;
        tracksBatch: boolean;
        identifiers: Array<{
          identifierType: string;
          identifierValue: string;
        }>;
      } | null;
    }>,
    supplierCompanyId: string,
    tenantId: string,
  ): Promise<PurchaseOrderReceiptPreviewRow[]> {
    const supplierCodes = [
      ...new Set(
        parsedRows
          .map((row) => row.supplierCode.trim().toLocaleUpperCase())
          .filter(Boolean),
      ),
    ];
    const links = supplierCodes.length
      ? await this.prisma.catalogSupplierProductLink.findMany({
          where: {
            supplierCompanyId,
            supplierProductCode: { not: null },
            supplierCompany: { tenantId },
            product: { tenantId },
          },
          select: { supplierProductCode: true, productId: true },
        })
      : [];
    const productBySupplierCode = new Map<string, Set<string>>();
    for (const link of links) {
      const code = link.supplierProductCode?.trim().toLocaleUpperCase();
      if (!code || !supplierCodes.includes(code)) continue;
      const productIds = productBySupplierCode.get(code) ?? new Set<string>();
      productIds.add(link.productId);
      productBySupplierCode.set(code, productIds);
    }
    const productByInternalSku = new Map<string, Set<string>>();
    for (const line of purchaseOrderLines) {
      if (!line.product) continue;
      const values = [
        line.product.internalCode,
        ...line.product.identifiers
          .filter((identifier) => identifier.identifierType === 'internal_sku')
          .map((identifier) => identifier.identifierValue),
      ];
      for (const value of values) {
        const sku = value?.trim().toLocaleUpperCase();
        if (!sku) continue;
        const ids = productByInternalSku.get(sku) ?? new Set<string>();
        ids.add(line.product.id);
        productByInternalSku.set(sku, ids);
      }
    }
    const linesByProduct = new Map<string, typeof purchaseOrderLines>();
    for (const line of purchaseOrderLines) {
      if (!line.productId) continue;
      const lines = linesByProduct.get(line.productId) ?? [];
      lines.push(line);
      linesByProduct.set(line.productId, lines);
    }
    const resolved = parsedRows.map<PurchaseOrderReceiptPreviewRow>((row) => {
      const supplierMatches = row.supplierCode
        ? productBySupplierCode.get(
            row.supplierCode.trim().toLocaleUpperCase(),
          ) ?? new Set<string>()
        : new Set<string>();
      const skuMatches = row.internalSku
        ? productByInternalSku.get(row.internalSku.trim().toLocaleUpperCase()) ??
          new Set<string>()
        : new Set<string>();
      const messages = [...row.errors];
      let productId: string | null = null;
      if (supplierMatches.size > 1) {
        messages.push('Supplier code resolves to more than one product');
      } else if (skuMatches.size > 1) {
        messages.push('Internal SKU resolves to more than one product');
      } else {
        const supplierProductId = [...supplierMatches][0] ?? null;
        const skuProductId = [...skuMatches][0] ?? null;
        if (
          supplierProductId &&
          skuProductId &&
          supplierProductId !== skuProductId
        ) {
          messages.push('Supplier code and internal SKU resolve to different products');
        } else {
          productId = supplierProductId ?? skuProductId;
        }
      }
      const candidateLines = productId ? linesByProduct.get(productId) ?? [] : [];
      if (!productId && messages.length === row.errors.length) {
        messages.push('No product on this purchase order matches the supplied codes');
      } else if (candidateLines.length > 1) {
        messages.push('Product appears on multiple purchase-order lines');
      } else if (productId && candidateLines.length === 0) {
        messages.push('Resolved product is not present on this purchase order');
      }
      const line = candidateLines.length === 1 ? candidateLines[0]! : null;
      // A tracked product may not be received without the identity that makes
      // it tracked. Accepting the row and dropping the value would leave stock
      // on the shelf that no batch or serial can ever account for — which is
      // the state the tracking flags exist to prevent (FEAT-041).
      const tracking = line?.product
        ? trackingMessages(line.product, row)
        : [];
      messages.push(...tracking);
      return {
        rowNumber: row.rowNumber,
        supplierCode: row.supplierCode,
        internalSku: row.internalSku,
        quantity: row.quantity,
        serialNumber: row.serialNumber,
        batchNumber: row.batchNumber,
        condition: row.condition,
        status:
          row.errors.length > 0 || tracking.length > 0
            ? 'invalid'
            : line
              ? 'matched'
              : 'unmatched',
        purchaseOrderLineId: line?.id ?? null,
        productId: line?.productId ?? productId,
        productName: line?.product?.defaultName ?? line?.description ?? null,
        uom: line?.uom ?? null,
        messages,
      };
    });
    const serialTrackedLineIds = new Set(
      purchaseOrderLines.filter((line) => line.product?.tracksSerial).map((line) => line.id),
    );
    const duplicates = new Map<string, PurchaseOrderReceiptPreviewRow[]>();
    for (const row of resolved) {
      if (row.status !== 'matched' || !row.purchaseOrderLineId) continue;
      const key = JSON.stringify([
        row.purchaseOrderLineId,
        serialTrackedLineIds.has(row.purchaseOrderLineId) ? row.serialNumber : [row.batchNumber, row.condition],
      ]);
      const group = duplicates.get(key) ?? [];
      group.push(row);
      duplicates.set(key, group);
    }
    for (const group of duplicates.values()) {
      if (group.length < 2) continue;
      for (const row of group) {
        row.status = 'duplicate';
        row.messages.push(serialTrackedLineIds.has(row.purchaseOrderLineId!)
          ? 'More than one spreadsheet row carries the same serial number for this purchase-order line'
          : 'More than one spreadsheet row maps to this purchase-order line');
      }
    }
    return resolved;
  }

  private normalizeMapping(
    input: PurchaseOrderReceiptColumnMapping,
  ): PurchaseOrderReceiptColumnMapping {
    const mapping: PurchaseOrderReceiptColumnMapping = {
      supplierCode: this.optionalColumn(input?.supplierCode),
      internalSku: this.optionalColumn(input?.internalSku),
      quantity: this.optionalColumn(input?.quantity) ?? '',
      serialNumber: this.optionalColumn(input?.serialNumber),
      batchNumber: this.optionalColumn(input?.batchNumber),
      condition: this.optionalColumn(input?.condition),
      ...(receiptInspectionRequired() ? { inspectionRequired: true as const } : {}),
      headerRow: this.positiveInteger(input?.headerRow, 'headerRow'),
      dataStartRow: this.positiveInteger(input?.dataStartRow, 'dataStartRow'),
    };
    if (mapping.dataStartRow <= mapping.headerRow) {
      throw new BadRequestException('dataStartRow must be after headerRow');
    }
    if (input.sourceRows !== undefined) {
      const rows = input.sourceRows;
      if (!Array.isArray(rows) || !rows.length || rows.length > MAX_ROWS ||
          rows.some((n) => !Number.isInteger(n) || n < mapping.dataStartRow || n >= mapping.dataStartRow + MAX_ROWS) ||
          new Set(rows).size !== rows.length) {
        throw new BadRequestException({ code: 'PO_RECEIPT_ROWS_INVALID', message: 'Select distinct data row numbers from the workbook.' });
      }
      mapping.sourceRows = [...rows].sort((a, b) => a - b);
    }
    if (input.quantityPart !== undefined) {
      const part = input.quantityPart;
      const quantity = typeof part?.quantity === 'string' && part.quantity.length <= 32 && this.parseQuantity(part.quantity);
      if (!quantity || mapping.sourceRows?.length !== 1 || typeof part?.reference !== 'string' ||
          !part.reference.trim() || part.reference.trim().length > 100) {
        throw new BadRequestException({ code: 'PO_RECEIPT_PART_INVALID', message: 'Select one row and enter a positive quantity and unique part reference.' });
      }
      mapping.quantityPart = { reference: part.reference.trim(), quantity };
    }
    return mapping;
  }

  private resolveHeaderMapping(
    mapping: PurchaseOrderReceiptColumnMapping,
    columns: Array<{ column: string; heading: string }>,
  ): PurchaseOrderReceiptColumnMapping {
    const normalized = new Map(
      columns.map((column) => [
        column.heading
          .trim()
          .toLocaleLowerCase()
          .replace(/[\s_\-./()]+/g, ''),
        column.column,
      ]),
    );
    const detect = (aliases: string[]): string | null => {
      for (const alias of aliases) {
        const found = normalized.get(alias.replace(/[\s_\-./()]+/g, ''));
        if (found) return found;
      }
      return null;
    };
    const resolved: PurchaseOrderReceiptColumnMapping = {
      ...mapping,
      supplierCode:
        mapping.supplierCode ??
        detect(['suppliercode', 'supplierproductcode', 'vendorcode', 'кодпоставщика', 'артикулпоставщика', 'מקטספק', 'קודספק']),
      internalSku:
        mapping.internalSku ??
        detect(['internalsku', 'sku', 'internalcode', 'внутреннийsku', 'внутреннийартикул', 'מקטפנימי', 'קודפנימי']),
      quantity:
        mapping.quantity ||
        detect(['quantity', 'qty', 'receivedquantity', 'количество', 'колвo', 'כמות']) ||
        '',
      serialNumber:
        mapping.serialNumber ??
        detect(['serialnumber', 'serial', 'серийныйномер', 'серийный', 'מספרסידורי']),
      condition: mapping.condition ?? detect(['condition','состояние','מצב']),
      batchNumber:
        mapping.batchNumber ??
        detect(['batch', 'batchnumber', 'lot', 'lotnumber', 'партия', 'номерпартии', 'אצווה']),
    };
    if (!resolved.quantity) {
      throw new BadRequestException({
        code: 'PO_RECEIPT_QUANTITY_COLUMN_REQUIRED',
        message: 'Map the quantity column or use a recognized quantity header',
      });
    }
    if (!resolved.supplierCode && !resolved.internalSku) {
      throw new BadRequestException({
        code: 'PO_RECEIPT_PRODUCT_COLUMN_REQUIRED',
        message: 'Map supplier code or internal SKU, or use a recognized header',
      });
    }
    return resolved;
  }

  private async assertFile(file: Express.Multer.File): Promise<void> {
    if (!file) throw new BadRequestException('No file uploaded');
    if (file.size <= 0) throw new BadRequestException('Workbook is empty');
    if (file.size > MAX_FILE_BYTES) {
      throw new BadRequestException('Workbook exceeds the 5 MB limit');
    }
    if (!/\.xlsx$/i.test(file.originalname)) {
      throw new BadRequestException('Only .xlsx workbooks are accepted');
    }
    if (file.mimetype !== XLSX_MIME && file.mimetype !== 'application/octet-stream') {
      throw new BadRequestException('Workbook MIME type does not match .xlsx');
    }
    if (file.buffer[0] !== 0x50 || file.buffer[1] !== 0x4b) {
      throw new BadRequestException('Workbook content is not a valid XLSX container');
    }
    await this.assertSafeXlsxArchive(file.buffer);
  }

  private async assertSafeXlsxArchive(buffer: Buffer): Promise<void> {
    const eocdSignature = 0x06054b50;
    const centralSignature = 0x02014b50;
    const searchStart = Math.max(0, buffer.length - 65_557);
    let eocd = -1;
    for (let offset = buffer.length - 22; offset >= searchStart; offset -= 1) {
      if (buffer.readUInt32LE(offset) === eocdSignature) {
        eocd = offset;
        break;
      }
    }
    const unsafe = (message: string): never => {
      throw new BadRequestException({ code: 'UNSAFE_XLSX_ARCHIVE', message });
    };
    if (eocd < 0 || eocd + 22 > buffer.length) unsafe('XLSX ZIP directory is missing');
    const entryCount = buffer.readUInt16LE(eocd + 10);
    const centralSize = buffer.readUInt32LE(eocd + 12);
    const centralOffset = buffer.readUInt32LE(eocd + 16);
    if (
      entryCount === 0xffff ||
      centralSize === 0xffffffff ||
      centralOffset === 0xffffffff
    ) {
      unsafe('ZIP64 workbooks are not accepted');
    }
    if (entryCount < 1 || entryCount > MAX_ZIP_ENTRIES) {
      unsafe(`XLSX contains too many ZIP entries (max ${MAX_ZIP_ENTRIES})`);
    }
    if (centralOffset + centralSize > eocd || centralOffset < 0) {
      unsafe('XLSX ZIP directory is outside the uploaded file');
    }
    let offset = centralOffset;
    let totalUncompressed = 0;
    let hasWorkbook = false;
    const entries: Array<{
      name: string;
      method: number;
      compressedSize: number;
      declaredUncompressedSize: number;
      localOffset: number;
    }> = [];
    for (let index = 0; index < entryCount; index += 1) {
      if (offset + 46 > eocd || buffer.readUInt32LE(offset) !== centralSignature) {
        unsafe('XLSX ZIP directory is malformed');
      }
      const flags = buffer.readUInt16LE(offset + 8);
      const method = buffer.readUInt16LE(offset + 10);
      const compressed = buffer.readUInt32LE(offset + 20);
      const uncompressed = buffer.readUInt32LE(offset + 24);
      const fileNameLength = buffer.readUInt16LE(offset + 28);
      const extraLength = buffer.readUInt16LE(offset + 30);
      const commentLength = buffer.readUInt16LE(offset + 32);
      const localOffset = buffer.readUInt32LE(offset + 42);
      const next = offset + 46 + fileNameLength + extraLength + commentLength;
      if (next > eocd || compressed === 0xffffffff || uncompressed === 0xffffffff) {
        unsafe('XLSX ZIP entry is malformed or uses ZIP64');
      }
      if ((flags & 0x1) !== 0) unsafe('Encrypted XLSX entries are not accepted');
      if (uncompressed > MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES) {
        unsafe('An XLSX entry exceeds the uncompressed size limit');
      }
      totalUncompressed += uncompressed;
      if (totalUncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES) {
        unsafe('XLSX exceeds the total uncompressed size limit');
      }
      if (uncompressed > 0 && uncompressed / Math.max(compressed, 1) > MAX_ZIP_COMPRESSION_RATIO) {
        unsafe('XLSX compression ratio is unsafe');
      }
      const fileName = buffer
        .subarray(offset + 46, offset + 46 + fileNameLength)
        .toString('utf8')
        .replace(/\\/g, '/');
      if (fileName === 'xl/workbook.xml') hasWorkbook = true;
      entries.push({
        name: fileName,
        method,
        compressedSize: compressed,
        declaredUncompressedSize: uncompressed,
        localOffset,
      });
      offset = next;
    }
    if (!hasWorkbook) unsafe('XLSX workbook entry is missing');

    // Central-directory sizes are attacker-controlled. Count actual inflated
    // bytes with a streaming inflater before ExcelJS/JSZip can materialize an
    // entry in memory. The inflater is destroyed as soon as either the per-entry
    // or total output budget is crossed.
    let actualTotal = 0;
    for (const entry of entries) {
      const remainingTotal = MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES - actualTotal;
      const actualSize = await this.countActualZipEntryBytes(
        buffer,
        entry,
        Math.min(MAX_ZIP_ENTRY_UNCOMPRESSED_BYTES, remainingTotal),
        unsafe,
      );
      actualTotal += actualSize;
      if (
        actualSize !== entry.declaredUncompressedSize ||
        actualTotal > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES ||
        (actualSize > 0 &&
          actualSize / Math.max(entry.compressedSize, 1) >
            MAX_ZIP_COMPRESSION_RATIO)
      ) {
        unsafe('XLSX actual decompression exceeds safe archive limits');
      }
    }
  }

  private async countActualZipEntryBytes(
    buffer: Buffer,
    entry: {
      name: string;
      method: number;
      compressedSize: number;
      localOffset: number;
    },
    maxOutputBytes: number,
    unsafe: (message: string) => never,
  ): Promise<number> {
    const offset = entry.localOffset;
    if (
      offset < 0 ||
      offset + 30 > buffer.length ||
      buffer.readUInt32LE(offset) !== 0x04034b50
    ) {
      unsafe(`XLSX local header is invalid for ${entry.name}`);
    }
    const localFlags = buffer.readUInt16LE(offset + 6);
    const localMethod = buffer.readUInt16LE(offset + 8);
    const localNameLength = buffer.readUInt16LE(offset + 26);
    const localExtraLength = buffer.readUInt16LE(offset + 28);
    if ((localFlags & 0x1) !== 0 || localMethod !== entry.method) {
      unsafe(`XLSX local header does not match ${entry.name}`);
    }
    const dataOffset = offset + 30 + localNameLength + localExtraLength;
    const dataEnd = dataOffset + entry.compressedSize;
    if (dataOffset < 0 || dataEnd > buffer.length) {
      unsafe(`XLSX entry is truncated for ${entry.name}`);
    }
    if (entry.method === 0) {
      if (entry.compressedSize > maxOutputBytes) {
        unsafe('XLSX actual decompression exceeds safe archive limits');
      }
      return entry.compressedSize;
    }
    if (entry.method !== 8) {
      unsafe(`XLSX compression method is unsupported for ${entry.name}`);
    }

    const compressed = buffer.subarray(dataOffset, dataEnd);
    return new Promise<number>((resolve, reject) => {
      const inflater = createInflateRaw();
      let emitted = 0;
      let settled = false;
      const fail = (message: string) => {
        if (settled) return;
        settled = true;
        reject(
          new BadRequestException({
            code: 'UNSAFE_XLSX_ARCHIVE',
            message,
          }),
        );
      };
      inflater.on('data', (chunk: Buffer) => {
        emitted += chunk.length;
        if (emitted > maxOutputBytes) {
          fail('XLSX actual decompression exceeds safe archive limits');
          inflater.destroy();
        }
      });
      inflater.on('error', () => {
        fail(`XLSX entry cannot be safely decompressed: ${entry.name}`);
      });
      inflater.on('end', () => {
        if (settled) return;
        settled = true;
        resolve(emitted);
      });
      inflater.end(compressed);
    });
  }

  private countRows(rows: PurchaseOrderReceiptPreviewRow[]) {
    const counts = {
      total: rows.length,
      matched: 0,
      unmatched: 0,
      duplicate: 0,
      invalid: 0,
      excluded: 0,
    };
    for (const row of rows) counts[row.status] += 1;
    counts.excluded = counts.total - counts.matched;
    return counts;
  }

  private rowsFromJson(value: Prisma.JsonValue): PurchaseOrderReceiptPreviewRow[] {
    if (!Array.isArray(value)) {
      throw new ConflictException('Stored receipt preview is invalid');
    }
    return value as unknown as PurchaseOrderReceiptPreviewRow[];
  }

  private async nextMovementNo(tx: Tx, tenantId: string): Promise<string> {
    const year = new Date().getUTCFullYear();
    await this.lock(tx, `inventory-number:${tenantId}:${year}`);
    const rows = await tx.logInventoryMovement.findMany({
      where: { tenantId, movementNo: { startsWith: `IMV-${year}-` } },
      select: { movementNo: true },
    });
    const next = rows.reduce((max, row) => {
      const parsed = Number.parseInt(row.movementNo.slice(`IMV-${year}-`.length), 10);
      return Number.isFinite(parsed) ? Math.max(max, parsed) : max;
    }, 0) + 1;
    return `IMV-${year}-${String(next).padStart(5, '0')}`;
  }

  private async lock(tx: Tx, key: string): Promise<void> {
    await tx.$executeRaw(
      Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`,
    );
  }

  private requiredColumn(value: unknown, name: string): string {
    const column = this.optionalColumn(value);
    if (!column) throw new BadRequestException(`${name} column is required`);
    return column;
  }

  private optionalColumn(value: unknown): string | null {
    if (typeof value !== 'string' || !value.trim()) return null;
    const column = value.trim().toUpperCase();
    if (!/^[A-Z]{1,2}$/.test(column) || this.columnNumber(column)! > 100) {
      throw new BadRequestException(`Invalid Excel column ${column}`);
    }
    return column;
  }

  private columnNumber(column: string | null): number | null {
    if (!column) return null;
    let value = 0;
    for (const char of column) value = value * 26 + char.charCodeAt(0) - 64;
    return value;
  }

  private columnLetter(column: number): string {
    let value = column;
    let result = '';
    while (value > 0) {
      const remainder = (value - 1) % 26;
      result = String.fromCharCode(65 + remainder) + result;
      value = Math.floor((value - 1) / 26);
    }
    return result;
  }

  private positiveInteger(value: unknown, name: string): number {
    const parsed = typeof value === 'number' ? value : Number(value);
    if (!Number.isInteger(parsed) || parsed < 1 || parsed > MAX_ROWS) {
      throw new BadRequestException(`${name} must be a positive integer`);
    }
    return parsed;
  }

  private cellText(value: ExcelJS.CellValue): string {
    if (value == null) return '';
    if (value instanceof Date) return value.toISOString();
    if (typeof value === 'object') {
      if ('result' in value) return this.cellText(value.result as ExcelJS.CellValue);
      if ('text' in value && typeof value.text === 'string') return value.text;
      if ('richText' in value && Array.isArray(value.richText)) {
        return value.richText.map((item) => item.text).join('');
      }
      return String(value);
    }
    return String(value);
  }

  private optionalCell(row: ExcelJS.Row, column: number | null): string | null {
    if (!column) return null;
    const value = this.cellText(row.getCell(column).value).trim();
    return value || null;
  }

  private parseQuantity(value: string): string | null {
    const compact = value.replace(/\s/g, '').replace(',', '.');
    if (!/^[+]?(?:\d+(?:\.\d+)?|\.\d+)$/.test(compact)) return null;
    try {
      const parsed = new Prisma.Decimal(compact);
      if (parsed.lte(0) || parsed.decimalPlaces() > 6) return null;
      if (parsed.gt('999999999999.999999')) return null;
      return parsed.toString();
    } catch {
      return null;
    }
  }

  private arrayValue(value: Prisma.JsonValue): Prisma.JsonValue[] {
    return Array.isArray(value) ? value : [];
  }

  private assertNoShipmentReceiptPath(
    shipments: Array<{ id: string; shipmentNo: string; status: string }>,
  ): void {
    if (shipments.length === 0) return;
    throw new ConflictException({
      code: 'PO_RECEIPT_SHIPMENT_CONFLICT',
      message:
        'This purchase order already has an inbound shipment. Post the receipt from the shipment so inbound and on-hand quantities stay consistent.',
      detail: {
        shipments: shipments.map((shipment) => ({
          id: shipment.id,
          shipmentNo: shipment.shipmentNo,
          status: shipment.status,
        })),
      },
    });
  }

  private storedPreview(staged: {
    id: string;
    purchaseOrderId: string;
    fileName: string;
    previewHash: string;
    mappingJson: Prisma.JsonValue;
    rowsJson: Prisma.JsonValue;
    columnsJson: Prisma.JsonValue;
    countsJson: Prisma.JsonValue;
    attachmentId: string;
    status: string;
    responseJson: Prisma.JsonValue | null;
    reversal?: Parameters<typeof receiptReversalSummary>[0];
    purchaseOrder: { poNo: string };
  }, actor: AuthUser): PurchaseOrderReceiptImportPreview {
    const rows = this.rowsFromJson(staged.rowsJson);
    const appliedResult = staged.status === 'applied' && staged.responseJson
      ? {
          ...(staged.responseJson as unknown as PurchaseOrderReceiptImportResult),
          replayed: true,
          reversal: receiptReversalSummary(staged.reversal),
        }
      : null;
    return {
      importId: staged.id,
      purchaseOrderId: staged.purchaseOrderId,
      purchaseOrderNo: staged.purchaseOrder.poNo,
      fileName: staged.fileName,
      previewHash: staged.previewHash,
      mapping: staged.mappingJson as unknown as PurchaseOrderReceiptColumnMapping,
      columns: staged.columnsJson as unknown as Array<{ column: string; heading: string }>,
      rows,
      counts: staged.countsJson as unknown as PurchaseOrderReceiptImportPreview['counts'],
      attachmentId: staged.attachmentId,
      alreadyApplied: Boolean(appliedResult),
      appliedResult: appliedResult ? { ...appliedResult, document: readableReceiptDocument(appliedResult.document, actor) } : null,
    };
  }

  private isUniqueViolation(error: unknown): boolean {
    return Boolean(
      error &&
      typeof error === 'object' &&
      'code' in error &&
      (error as { code?: string }).code === 'P2002',
    );
  }

  private assertUuid(value: string, name: string): void {
    if (!UUID_PATTERN.test(value)) throw new BadRequestException(`${name} must be a UUID`);
  }

  private assertActor(actor: AuthUser): void {
    if (!actor.id || !UUID_PATTERN.test(actor.id)) {
      throw new BadRequestException('Authenticated user ID must be a UUID');
    }
    if (actor.tenantId !== this.tenantContext.getTenantId()) {
      throw new NotFoundException('Purchase order not found');
    }
  }

  private assertDatabase(): void {
    if (!this.prisma.connectionEnabled) {
      throw new ServiceUnavailableException(
        'Database connection required for purchase-order receipt imports',
      );
    }
  }

  private hash(value: string | Buffer): string {
    return createHash('sha256').update(value).digest('hex');
  }
}
