import { readableReceiptDocument } from './receipt-document-projection';
import { assertOperationalPurchaseOrder } from './purchase-order-origin';
import { createHash, randomUUID } from 'node:crypto';
import { BadRequestException, ConflictException, forwardRef, Inject, Injectable, NotFoundException, ServiceUnavailableException } from '@nestjs/common';
import { Prisma, type ProcPurchaseOrder, type ProcPurchaseOrderLine, type ProcPurchaseOrderReceiptReversal } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { stableStringify } from '../common/idempotency.service';
import { TenantContextService } from '../common/tenant-context.service';
import { PrismaService } from '../database/prisma.service';
import { InventoryService } from '../inventory/inventory.service';
import { inventoryBalanceEffect } from '../inventory/inventory-balance-rule';
import type { InventoryMovementType } from '../inventory/inventory.types';
import { assertFreeInventory, lockInventoryStock } from '../inventory/inventory-stock-lock';
import { positionFromMovements } from '../inventory/product-position';
import { receiptStockBucket, stagedReceiptInspection } from './purchase-order-receipt-inspection';
import { AuditService } from '../users/audit.service';
import { purchaseOrderInboundLockKey } from './purchase-order-inbound-lock';
import type { PurchaseOrderReceiptImportHistory, PurchaseOrderReceiptImportResult, PurchaseOrderReceiptPreviewRow, PurchaseOrderReceiptReversalResult, PurchaseOrderReceiptReversalSummary, ReversePurchaseOrderReceiptImportRequest } from './purchase-order-receipt-import.types';

type Tx = Prisma.TransactionClient;
type OrderWithLines = ProcPurchaseOrder & { lines: ProcPurchaseOrderLine[] };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const hash = (value: unknown) => createHash('sha256').update(stableStringify(value)).digest('hex');
const validQuantity = (value: unknown, positive = false): value is string => {
  if (typeof value !== 'string' || !value.trim()) return false;
  try { const quantity = new Prisma.Decimal(value); return quantity.isFinite() && (positive ? quantity.gt(0) : quantity.gte(0)); } catch { return false; }
};

export function receiptStateToken(po: OrderWithLines): string {
  return hash({ id: po.id, revision: po.revision, status: po.status, updatedAt: po.updatedAt.toISOString(), lines: [...po.lines].sort((a, b) => a.id.localeCompare(b.id)).map((line) => ({ id: line.id, receivedQty: line.receivedQty.toString(), updatedAt: line.updatedAt.toISOString() })) });
}

/** Receipt quantities/status are projections; every other workflow change is incompatible. */
export function receiptWorkflowHash(po: OrderWithLines): string {
  return hash({ revision: po.revision, supplierCompanyId: po.supplierCompanyId, paymentTerms: po.paymentTerms, incoterm: po.incoterm, sentAt: po.sentAt?.toISOString() ?? null, sentByUserId: po.sentByUserId, sentCommunicationJson: po.sentCommunicationJson, supplierConfirmedAt: po.supplierConfirmedAt?.toISOString() ?? null, supplierConfirmationJson: po.supplierConfirmationJson, supplierExceptionJson: po.supplierExceptionJson, canceledAt: po.canceledAt?.toISOString() ?? null, lines: [...po.lines].sort((a, b) => a.id.localeCompare(b.id)).map((line) => ({ id: line.id, productId: line.productId, quantity: line.quantity.toString(), confirmedQty: line.confirmedQty.toString(), supplierDispatchedQty: line.supplierDispatchedQty.toString(), uom: line.uom })) });
}

export function receiptReversalSummary(row: ProcPurchaseOrderReceiptReversal | null | undefined): PurchaseOrderReceiptReversalSummary | null {
  if (!row) return null;
  const result = row.responseJson as unknown as PurchaseOrderReceiptReversalResult;
  return { id: row.id, reversedAt: row.reversedAt.toISOString(), reason: row.reason, actorUserId: row.actorUserId, compensationMovementIds: result.compensationMovementIds };
}

@Injectable()
export class PurchaseOrderReceiptReversalService {
  constructor(private readonly prisma: PrismaService, private readonly tenantContext: TenantContextService, private readonly audit: AuditService, @Inject(forwardRef(() => InventoryService)) private readonly inventory: InventoryService) {}

  async history(purchaseOrderId: string, actor: AuthUser): Promise<PurchaseOrderReceiptImportHistory> {
    this.assertInput(purchaseOrderId, actor);
    const tenantId = this.tenantContext.getTenantId();
    // A transaction gives history one coherent snapshot without acquiring write locks.
    return this.prisma.$transaction(async (tx) => {
      const po = await tx.procPurchaseOrder.findFirst({ where: { id: purchaseOrderId, tenantId }, include: { lines: true } });
      if (!po) throw new NotFoundException('Purchase order not found');
      const imports = await tx.procPurchaseOrderReceiptImport.findMany({ where: { purchaseOrderId, tenantId, status: 'applied' }, include: { reversal: true }, orderBy: [{ applicationOrder: { sort: 'desc', nulls: 'last' } }, { appliedAt: 'desc' }, { id: 'desc' }] });
      const newest = imports.find((row) => !row.reversal);
      const ambiguous = newest?.applicationOrder == null && imports.filter((row) => !row.reversal && row.applicationOrder == null && row.appliedAt?.getTime() === newest?.appliedAt?.getTime()).length > 1;
      const latest = ambiguous ? undefined : newest?.id;
      const movements = await tx.logInventoryMovement.findMany({ where: { tenantId, purchaseOrderId, movementType: 'purchase_order_receipt_import' } });
      return { purchaseOrderId, purchaseOrderNo: po.poNo, revision: po.revision, stateToken: receiptStateToken(po), imports: imports.map((row) => {
        const response = row.responseJson as unknown as PurchaseOrderReceiptImportResult;
        const sourceIds = new Set(response?.movementIds ?? []);
        return { importId: row.id, fileName: row.fileName, attachmentId: row.attachmentId, appliedAt: row.appliedAt!.toISOString(), appliedByUserId: row.appliedByUserId, recordedByName: response?.recordedByName, document: readableReceiptDocument(response?.document, actor), quantityPart: response?.quantityPart, sourceRows: response?.sourceRows, appliedRows: response?.appliedRows ?? 0, appliedQuantity: response?.appliedQuantity ?? '0', movements: movements.filter((movement) => sourceIds.has(movement.id)).map((movement) => ({ id: movement.id, movementNo: movement.movementNo, purchaseOrderLineId: movement.purchaseOrderLineId, productId: movement.productId, productName: movement.productName, quantity: movement.quantity.toString(), uom: movement.uom, serialNumber: movement.serialNumber, batchNumber: movement.batchNumber })), reversal: receiptReversalSummary(row.reversal), isLatestUnreversed: row.id === latest, ...(ambiguous && !row.reversal ? { blocker: { code: 'PO_RECEIPT_SOURCE_INVALID', message: 'Legacy receipt order is ambiguous. Reconcile the immutable receipt chronology before reversal.' } } : {}) };
      }) };
    }, { isolationLevel: Prisma.TransactionIsolationLevel.RepeatableRead });
  }

  async reverse(purchaseOrderId: string, importId: string, body: ReversePurchaseOrderReceiptImportRequest, actor: AuthUser, idempotencyKey?: string): Promise<PurchaseOrderReceiptReversalResult> {
    this.assertInput(purchaseOrderId, actor);
    if (!UUID.test(importId) || !body || Object.keys(body).some((key) => !['reason', 'expectedRevision', 'expectedStateToken'].includes(key)) || typeof body.reason !== 'string' || !body.reason.trim() || body.reason.trim().length > 2000 || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 1 || typeof body.expectedStateToken !== 'string' || !/^[a-f0-9]{64}$/.test(body.expectedStateToken) || typeof idempotencyKey !== 'string' || !idempotencyKey.trim() || idempotencyKey.trim().length > 200) {
      throw new BadRequestException({ code: 'PO_RECEIPT_REVERSAL_INVALID_REQUEST', message: 'A reason, positive integer expectedRevision, current expectedStateToken and Idempotency-Key are required.' });
    }
    const tenantId = this.tenantContext.getTenantId();
    const reason = body.reason.trim();
    const operationKeyHash = hash(idempotencyKey.trim());
    const requestHash = hash({ purchaseOrderId, importId, reason, expectedRevision: body.expectedRevision, expectedStateToken: body.expectedStateToken });
    const outcome = await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `po-receipt-reversal-operation:${tenantId}:${actor.id}:${operationKeyHash}`);
      await this.lock(tx, purchaseOrderInboundLockKey(tenantId, purchaseOrderId));
      const po = await tx.procPurchaseOrder.findFirst({ where: { id: purchaseOrderId, tenantId }, include: { lines: true, shipments: true } });
      const source = await tx.procPurchaseOrderReceiptImport.findFirst({ where: { id: importId, tenantId, purchaseOrderId }, include: { reversal: true } });
      if (!po || !source) throw new NotFoundException('Purchase order receipt import not found');
      assertOperationalPurchaseOrder(po);
      const operation = await tx.procPurchaseOrderOperation.findFirst({ where: { tenantId, actorUserId: actor.id, kind: 'receipt_import_reverse', operationKeyHash } });
      if (operation && (operation.requestHash !== requestHash || operation.purchaseOrderId !== purchaseOrderId)) this.conflict('IDEMPOTENCY_KEY_REUSED', 'This operation key was already used for another receipt reversal request.');
      const keyed = await tx.procPurchaseOrderReceiptReversal.findFirst({ where: { tenantId, actorUserId: actor.id, operationKeyHash } });
      const existing = keyed ?? source.reversal;
      if (existing) {
        if (existing.importId !== importId || existing.actorUserId !== actor.id || existing.requestHash !== requestHash) this.conflict('IDEMPOTENCY_KEY_REUSED', 'This receipt or operation key was already reversed with another subject or request. Reload receipt history.');
        if (!operation) await tx.procPurchaseOrderOperation.create({ data: { id: randomUUID(), tenantId, kind: 'receipt_import_reverse', purchaseOrderId, actorUserId: actor.id, operationKeyHash, requestHash, responseJson: existing.responseJson as Prisma.InputJsonValue } });
        return { result: { ...(existing.responseJson as unknown as PurchaseOrderReceiptReversalResult), replayed: true }, audit: null };
      }
      if (po.revision !== body.expectedRevision || receiptStateToken(po) !== body.expectedStateToken) this.conflict('PO_RECEIPT_STATE_CHANGED', 'Purchase order changed. Reload its receipt history and review the current quantities.');
      if (source.status !== 'applied' || !source.appliedAt || !source.responseJson) this.conflict('PO_RECEIPT_SOURCE_INVALID', 'Only a complete applied Excel receipt can be reversed. Reconcile this receipt source.');
      if (!['partially_received', 'received'].includes(po.status) || po.shipments.length > 0 || po.canceledAt) this.conflict('PO_RECEIPT_WORKFLOW_CONFLICT', 'The purchase order has an incompatible workflow or shipment. Reconcile its inbound workflow.');
      const activeImports = await tx.procPurchaseOrderReceiptImport.findMany({ where: { tenantId, purchaseOrderId, status: 'applied', reversal: { is: null } }, orderBy: [{ applicationOrder: { sort: 'desc', nulls: 'last' } }, { appliedAt: 'desc' }, { id: 'desc' }] });
      if (source.applicationOrder == null && activeImports.filter((row) => row.applicationOrder == null && row.appliedAt?.getTime() === source.appliedAt?.getTime()).length > 1) this.conflict('PO_RECEIPT_SOURCE_INVALID', 'Legacy receipt order is ambiguous. Reconcile the immutable receipt chronology before reversal.');
      if (activeImports[0]?.id !== importId) this.conflict('PO_RECEIPT_REVERSAL_LIFO_REQUIRED', 'Reverse the latest unreversed receipt first.');
      if (source.workflowStateHash && source.workflowStateHash !== receiptWorkflowHash(po)) this.conflict('PO_RECEIPT_WORKFLOW_CONFLICT', 'Supplier confirmation, order revision or another non-receipt commitment changed. Reconcile the purchase order.');
      const applied = source.responseJson as unknown as PurchaseOrderReceiptImportResult;
      if (!applied || !Array.isArray(applied.movementIds) || applied.movementIds.some((id) => typeof id !== 'string' || !UUID.test(id)) || !validQuantity(applied.appliedQuantity, true) || !Number.isInteger(applied.appliedRows)) this.conflict('PO_RECEIPT_SOURCE_INVALID', 'Stored receipt application evidence is invalid. Reconcile this receipt.');
      const rows = (Array.isArray(source.rowsJson) ? source.rowsJson : []) as unknown as PurchaseOrderReceiptPreviewRow[];
      const matched = rows.filter((row) => row?.status === 'matched');
      if (matched.some((row) => !validQuantity(row.quantity, true))) this.conflict('PO_RECEIPT_SOURCE_INVALID', 'Stored receipt row quantity is invalid. Reconcile this receipt.');
      const movements = await tx.logInventoryMovement.findMany({ where: { tenantId, purchaseOrderId, id: { in: applied.movementIds ?? [] } }, orderBy: { createdAt: 'asc' } });
      const allSource = await tx.logInventoryMovement.findMany({ where: { tenantId, purchaseOrderId, movementType: 'purchase_order_receipt_import' } });
      const linkedSource = allSource.filter((row) => (row.linkedPurchaseOrderJson as Record<string, unknown> | null)?.importId === importId);
      const invalid = () => this.conflict('PO_RECEIPT_SOURCE_INVALID', 'Receipt movements do not match immutable application evidence. Reconcile the receipt source.');
      if (applied.importId !== importId || applied.purchaseOrderId !== purchaseOrderId || new Set(applied.movementIds).size !== applied.movementIds.length || movements.length !== matched.length || movements.length !== applied.appliedRows || linkedSource.length !== movements.length || movements.length === 0) invalid();
      const remainingRows = [...matched];
      const linesById = new Map(po.lines.map((line) => [line.id, line]));
      const lineTotals = new Map<string, Prisma.Decimal>();
      const identities = new Map<string, { productId: string; serialNumber: string | null; batchNumber: string | null; quantity: Prisma.Decimal; damaged: Prisma.Decimal }>();
      const productTotals = new Map<string, Prisma.Decimal>();
      const freeTotals = new Map<string, Prisma.Decimal>();
      for (const movement of movements) {
        const link = movement.linkedPurchaseOrderJson as Record<string, unknown> | null;
        const line = movement.purchaseOrderLineId ? linesById.get(movement.purchaseOrderLineId) : undefined;
        const index = remainingRows.findIndex((row) => row.purchaseOrderLineId === movement.purchaseOrderLineId && row.productId === movement.productId && row.quantity && new Prisma.Decimal(row.quantity).equals(movement.quantity) && row.serialNumber === movement.serialNumber && row.batchNumber === movement.batchNumber && row.rowNumber === link?.sourceRowNumber && movement.toBucket === receiptStockBucket(row.condition, stagedReceiptInspection(source.mappingJson)));
        if (!line || movement.movementType !== 'purchase_order_receipt_import' || movement.shipmentId || movement.fromBucket !== 'supplier' || movement.quantity.lte(0) || movement.uom !== line.uom || (line.productId ?? line.id) !== movement.productId || link?.importId !== importId || link?.id !== po.id || link?.attachmentId !== source.attachmentId || index < 0) invalid();
        remainingRows.splice(index, 1);
        lineTotals.set(line!.id, (lineTotals.get(line!.id) ?? new Prisma.Decimal(0)).add(movement.quantity));
        productTotals.set(movement.productId, (productTotals.get(movement.productId) ?? new Prisma.Decimal(0)).add(movement.quantity));
        const key = stableStringify([movement.productId, movement.serialNumber, movement.batchNumber]);
        const existingIdentity = identities.get(key);
        const damaged = movement.toBucket === 'quarantine';
        if (!damaged) freeTotals.set(movement.productId, (freeTotals.get(movement.productId) ?? new Prisma.Decimal(0)).add(movement.quantity));
        identities.set(key, { productId: movement.productId, serialNumber: movement.serialNumber, batchNumber: movement.batchNumber, quantity: (existingIdentity?.quantity ?? new Prisma.Decimal(0)).add(damaged ? 0 : movement.quantity), damaged: (existingIdentity?.damaged ?? new Prisma.Decimal(0)).add(damaged ? movement.quantity : 0) });
      }
      const total = [...productTotals.values()].reduce((sum, quantity) => sum.add(quantity), new Prisma.Decimal(0));
      if (!total.equals(applied.appliedQuantity)) invalid();
      for (const [id, quantity] of lineTotals) if (linesById.get(id)!.receivedQty.lt(quantity)) this.conflict('PO_RECEIPT_SOURCE_INVALID', 'Receipt exceeds the order received quantity. Reconcile the purchase order lines.');
      const baseline = await this.baseline(tx, po, source, activeImports);
      await lockInventoryStock(tx, tenantId, [...identities.values()]);
      if (await tx.logInventoryMovement.count({ where: { tenantId, sourceMovementId: { in: applied.movementIds } } })) {
        this.conflict('PO_RECEIPT_STOCK_UNAVAILABLE', 'An inspection decision already used stock from this receipt.');
      }
      for (const productId of productTotals.keys()) {
        const product = await tx.catalogProduct.findFirst({ where: { id: productId, tenantId } });
        if (!product) invalid();
        const free = freeTotals.get(productId);
        if (free) await assertFreeInventory(tx, tenantId, productId, free);
      }
      for (const identity of identities.values()) {
        if (identity.quantity.gt(0)) await assertFreeInventory(tx, tenantId, identity.productId, identity.quantity, identity);
        if (identity.damaged.gt(0)) {
          const held = await tx.logInventoryMovement.findMany({ where: { tenantId, productId: identity.productId, serialNumber: identity.serialNumber, batchNumber: identity.batchNumber } });
          if (positionFromMovements(held).quarantine.lt(identity.damaged)) this.conflict('PO_RECEIPT_STOCK_UNAVAILABLE', 'Quarantined receipt stock is unavailable for this identity.');
        }
        const trustedChronology = !!source.baselineJson && source.applicationOrder != null;
        const history = await tx.logInventoryMovement.findMany({ where: { tenantId, productId: identity.productId, AND: [
          ...(identity.serialNumber ? [{ OR: [{ serialNumber: null }, { serialNumber: identity.serialNumber }] }] : []),
          ...(identity.batchNumber ? [{ OR: [{ batchNumber: null }, { batchNumber: identity.batchNumber }] }] : []),
        ], ...(trustedChronology ? { createdAt: { gte: source.appliedAt! } } : {}), id: { notIn: applied.movementIds } } });
        const debits = history.filter((row) => {
          const effect = inventoryBalanceEffect(row.movementType as InventoryMovementType, row);
          return (identity.quantity.gt(0) && effect.onHand < 0) || (identity.damaged.gt(0) && effect.quarantine < 0);
        });
        const reversalIds = debits.filter((row) => row.movementType === 'purchase_order_receipt_import_reversal').flatMap((row) => {
          const id = (row.linkedPurchaseOrderJson as Record<string, unknown> | null)?.reversalId;
          return typeof id === 'string' && UUID.test(id) ? [id] : [];
        });
        const proofs = reversalIds.length ? await tx.procPurchaseOrderReceiptReversal.findMany({ where: { tenantId, id: { in: reversalIds } } }) : [];
        const unprovenDebit = debits.some((row) => {
          // A disposition of a different identified receipt cannot consume this one.
          if (row.sourceMovementId && row.fromBucket === 'quarantine' &&
            ['quarantine_release', 'quarantine_write_off', 'quarantine_return_to_supplier'].includes(row.movementType)) {
            return applied.movementIds.includes(row.sourceMovementId);
          }
          if (row.movementType !== 'purchase_order_receipt_import_reversal') return true;
          const link = row.linkedPurchaseOrderJson as Record<string, unknown> | null;
          const proof = proofs.find((entry) => entry.id === link?.reversalId && entry.importId === link?.importId);
          const result = proof?.responseJson as unknown as PurchaseOrderReceiptReversalResult | undefined;
          return !Array.isArray(result?.compensationMovementIds) || !result.compensationMovementIds.includes(row.id);
        });
        if (unprovenDebit) this.conflict('PO_RECEIPT_STOCK_UNAVAILABLE', 'This receipt identity has downstream consumption, correction, dispatch or quarantine. Reconcile its provenance before reversal.');
      }
      const now = new Date();
      const reversalId = randomUUID();
      const compensationMovementIds: string[] = [];
      for (const original of movements) {
        const id = randomUUID();
        compensationMovementIds.push(id);
        await tx.logInventoryMovement.create({ data: { id, tenantId, movementNo: await this.nextMovementNo(tx, tenantId), movementType: 'purchase_order_receipt_import_reversal', productId: original.productId, productName: original.productName, quantity: original.quantity, uom: original.uom, serialNumber: original.serialNumber, batchNumber: original.batchNumber, fromBucket: original.toBucket, toBucket: 'receipt_reversed', effectiveAt: now, createdAt: now, referenceLabel: `${po.poNo} Excel receipt reversal`, note: reason, actor: actor.displayName || actor.login, inventoryEffect: `${original.toBucket === 'quarantine' ? 'Quarantine' : 'On-hand'} decreased by ${original.quantity.toString()} ${original.uom}.`, purchaseOrderId, purchaseOrderLineId: original.purchaseOrderLineId, linkedPurchaseOrderJson: { id: po.id, poNo: po.poNo, importId, reversalId, originalMovementId: original.id, attachmentId: source.attachmentId }, linkedShipmentJson: Prisma.JsonNull, linkedSalesOrderJson: Prisma.JsonNull, productBalanceJson: {}, timelineJson: [{ at: now.toISOString(), label: 'Excel receipt reversed', actor: actor.displayName || actor.login }] } });
      }
      for (const [id, quantity] of lineTotals) await tx.procPurchaseOrderLine.update({ where: { id, tenantId }, data: { receivedQty: { decrement: quantity } } });
      const lines = await tx.procPurchaseOrderLine.findMany({ where: { tenantId, purchaseOrderId } });
      const received = lines.reduce((sum, line) => sum.add(line.receivedQty), new Prisma.Decimal(0));
      const expected = lines.reduce((sum, line) => sum.add(line.confirmedQty.gt(0) ? line.confirmedQty : line.quantity), new Prisma.Decimal(0));
      const last = activeImports.length === 1;
      if (last && !received.equals(baseline.receivedQuantity)) invalid();
      const status = last ? baseline.status : received.gte(expected) ? 'received' : 'partially_received';
      const nextAction = last ? baseline.nextAction : received.gte(expected) ? 'Complete inbound reconciliation and close supplier follow-up.' : 'Receive remaining supplier quantity or resolve the open exception.';
      const updated = await tx.procPurchaseOrder.update({ where: { id: po.id, tenantId }, data: { status, nextAction, timelineJson: [{ at: now.toISOString(), label: `Excel receipt ${source.fileName} reversed: ${reason}`, actor: actor.displayName || actor.login }, ...(Array.isArray(po.timelineJson) ? po.timelineJson : [])] as Prisma.InputJsonValue }, include: { lines: true } });
      const stock: PurchaseOrderReceiptReversalResult['stock'] = [];
      for (const identity of identities.values()) {
        const held = await tx.logInventoryMovement.findMany({ where: { tenantId, productId: identity.productId, serialNumber: identity.serialNumber, batchNumber: identity.batchNumber } });
        const position = positionFromMovements(held);
        stock.push({ productId: identity.productId, serialNumber: identity.serialNumber, batchNumber: identity.batchNumber, quarantineQuantity: position.quarantine.toString(), onHandQuantity: position.onHand.toString(), reservedQuantity: position.reserved.toString(), availableQuantity: position.onHand.sub(position.reserved).toString() });
      }
      const result: PurchaseOrderReceiptReversalResult = { reversalId, importId, purchaseOrderId, purchaseOrderNo: po.poNo, status: 'reversed', replayed: false, reason, reversedAt: now.toISOString(), compensationMovementIds, purchaseOrder: { status, nextAction, revision: updated.revision, stateToken: receiptStateToken(updated), lines: lines.map((line) => ({ id: line.id, receivedQuantity: line.receivedQty.toString() })) }, stock };
      await tx.procPurchaseOrderReceiptReversal.create({ data: { id: reversalId, tenantId, importId, actorUserId: actor.id, operationKeyHash, requestHash, reason, responseJson: result as unknown as Prisma.InputJsonValue, reversedAt: now } });
      await tx.procPurchaseOrderOperation.create({ data: { id: randomUUID(), tenantId, kind: 'receipt_import_reverse', purchaseOrderId, actorUserId: actor.id, operationKeyHash, requestHash, responseJson: result as unknown as Prisma.InputJsonValue } });
      const audit = await this.audit.recordEventDurably({ actorUserId: actor.id, actorLogin: actor.login, action: 'purchase_order.receipt_import_reversed', entityType: 'purchase_order', entityId: po.id, entityLabel: po.poNo, detail: { reversalId, importId, reason, sourceMovementIds: applied.movementIds, compensationMovementIds, restoredStatus: status } }, randomUUID(), tx);
      return { result, audit };
    }, { timeout: 30_000 });
    if (outcome.audit) { this.audit.rememberEvent(outcome.audit); this.inventory.invalidateCache(); }
    return outcome.result;
  }

  private async baseline(tx: Tx, po: OrderWithLines, source: { baselineJson: Prisma.JsonValue | null; appliedAt: Date | null }, activeImports: Array<{ appliedAt: Date | null; baselineJson: Prisma.JsonValue | null }>): Promise<{ status: string; nextAction: string; receivedQuantity: string }> {
    const stored = source.baselineJson as { status?: unknown; nextAction?: unknown; receivedQuantity?: unknown } | null;
    if (stored) {
      if (typeof stored.status !== 'string' || !['sent', 'confirmed', 'confirmed_by_supplier', 'partial_ready', 'in_transit'].includes(stored.status) || typeof stored.nextAction !== 'string' || !validQuantity(stored.receivedQuantity)) this.conflict('PO_RECEIPT_BASELINE_UNKNOWN', 'Stored non-receipt order state is invalid. Reconcile the purchase order history before reversal.');
      return stored as { status: string; nextAction: string; receivedQuantity: string };
    }
    const firstApplied = activeImports[activeImports.length - 1]?.appliedAt;
    const events = await tx.authAuditEvent.findMany({ where: { tenantId: this.tenantContext.getTenantId(), entityType: 'purchase_order', entityId: po.id }, orderBy: { createdAt: 'asc' } });
    const sent = events.filter((event) => event.action === 'purchase_order.sent' && firstApplied && event.createdAt <= firstApplied).at(-1);
    const communicationId = (sent?.detailJson as Record<string, unknown> | null)?.communicationId;
    const communication = typeof communicationId === 'string' ? await tx.procPurchaseOrderCommunication.findFirst({ where: { id: communicationId, tenantId: this.tenantContext.getTenantId(), purchaseOrderId: po.id, kind: 'sent' } }) : null;
    const incompatible = sent && events.some((event) => event.createdAt > sent.createdAt && !['purchase_order.receipt_import_previewed', 'purchase_order.receipt_import_applied', 'purchase_order.receipt_import_reversed', 'attachment.uploaded'].includes(event.action));
    const timelineSent = Array.isArray(po.timelineJson) && po.timelineJson.some((entry) => entry && typeof entry === 'object' && !Array.isArray(entry) && typeof entry.label === 'string' && entry.label.startsWith('Purchase order sent via '));
    const currentSentEvidence = po.sentCommunicationJson as Record<string, unknown> | null;
    if (!sent || !communication || communication.direction !== 'outbound' || !timelineSent || incompatible || !po.sentAt || communication.occurredAt.getTime() !== po.sentAt.getTime() || currentSentEvidence?.communicationId !== communication.id || po.supplierConfirmedAt || po.supplierConfirmationJson || po.supplierExceptionJson || po.revision !== 1 || po.lines.some((line) => line.confirmedQty.gt(0) || line.supplierDispatchedQty.gt(0))) this.conflict('PO_RECEIPT_BASELINE_UNKNOWN', 'The non-receipt order state cannot be proven from immutable history. Reconcile supplier confirmation and order history before reversal.');
    return { status: 'sent', nextAction: 'Await supplier confirmation and record any exception.', receivedQuantity: '0' };
  }

  private assertInput(id: string, actor: AuthUser): void {
    if (!this.prisma.connectionEnabled) throw new ServiceUnavailableException('Database connection required for receipt reversal');
    if (!UUID.test(id) || !actor.id || !UUID.test(actor.id)) throw new BadRequestException({ code: 'PO_RECEIPT_REVERSAL_INVALID_REQUEST', message: 'Valid purchase order and actor IDs are required.' });
    if (actor.tenantId !== this.tenantContext.getTenantId()) throw new NotFoundException('Purchase order not found');
  }
  private conflict(code: string, message: string): never { throw new ConflictException({ code, message }); }
  private async lock(tx: Tx, key: string): Promise<void> { await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${key}))`); }
  private async nextMovementNo(tx: Tx, tenantId: string): Promise<string> {
    const year = new Date().getUTCFullYear();
    await this.lock(tx, `inventory-number:${tenantId}:${year}`);
    const prefix = `IMV-${year}-`;
    const rows = await tx.logInventoryMovement.findMany({ where: { tenantId, movementNo: { startsWith: prefix } }, select: { movementNo: true } });
    const next = rows.reduce((max, row) => Math.max(max, Number.parseInt(row.movementNo.slice(prefix.length), 10) || 0), 0) + 1;
    return `${prefix}${String(next).padStart(5, '0')}`;
  }
}
