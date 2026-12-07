import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma, type LogInventoryMovement } from '@prisma/client';
import { createHash } from 'node:crypto';
import { inventoryBalanceEffect, ON_HAND_BUCKET } from './inventory-balance-rule';
import { inventoryQuantity } from './inventory-quantity';
import type { InventoryMovementType } from './inventory.types';

const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const decisions = {
  release: { type: 'quarantine_release', destination: ON_HAND_BUCKET },
  write_off: { type: 'quarantine_write_off', destination: 'written_off' },
  return_to_supplier: { type: 'quarantine_return_to_supplier', destination: 'supplier_site' },
} as const;

export interface DispositionRequest {
  operationId: string;
  decision: keyof typeof decisions;
  quantity: number;
  reason: string;
}

export function dispositionInput(sourceId: string, body: DispositionRequest) {
  if (typeof sourceId !== 'string' || !uuid.test(sourceId) || !body ||
    typeof body.operationId !== 'string' || !uuid.test(body.operationId) ||
    typeof body.decision !== 'string' || !Object.hasOwn(decisions, body.decision) ||
    typeof body.reason !== 'string' || !body.reason.trim() || body.reason.length > 1000) {
    throw new BadRequestException('A source movement, operation ID, inspection decision and reason are required');
  }
  return { ...decisions[body.decision], reason: body.reason.trim(), quantity: inventoryQuantity(body.quantity) };
}

// The same retry after a restart resolves to the same ledger row. Namespace by
// tenant so an independently chosen operation UUID cannot collide across companies.
export function dispositionMovementId(tenantId: string, operationId: string): string {
  const bytes = createHash('sha256').update(JSON.stringify(['quarantine-disposition', tenantId, operationId.toLowerCase()])).digest();
  bytes.writeUInt8((bytes.readUInt8(6) & 0x0f) | 0x80, 6);
  bytes.writeUInt8((bytes.readUInt8(8) & 0x3f) | 0x80, 8);
  const hex = bytes.subarray(0, 16).toString('hex');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}

export function isQuarantineReceipt(row: {movementType: string; toBucket: string | null}): boolean {
  return row.toBucket === 'quarantine' &&
    inventoryBalanceEffect(row.movementType as InventoryMovementType, row).quarantine === 1;
}

type Source = Pick<LogInventoryMovement, 'id' | 'productId' | 'quantity' | 'serialNumber' | 'batchNumber'>;

type PurchaseOrderEvidence = Pick<LogInventoryMovement, 'linkedPurchaseOrderJson' | 'purchaseOrderId' | 'purchaseOrderLineId'>;

function purchaseOrderLink(row: PurchaseOrderEvidence): Prisma.JsonObject | null {
  const link = row.linkedPurchaseOrderJson;
  return link && typeof link === 'object' && !Array.isArray(link) ? link : null;
}

function matchesRecordedReference(debit: Prisma.JsonValue | undefined, receipt: Prisma.JsonValue | undefined) {
  return debit == null || (typeof debit === 'string' && typeof receipt === 'string' && debit.toLowerCase() === receipt.toLowerCase());
}

function matchesReceiptEvidence(debit: PurchaseOrderEvidence, receipt: PurchaseOrderEvidence) {
  const debitLink = purchaseOrderLink(debit);
  const receiptLink = purchaseOrderLink(receipt);
  const receiptOrderId = receipt.purchaseOrderId ?? receiptLink?.id;
  return matchesRecordedReference(receiptLink?.id, receiptOrderId) &&
    matchesRecordedReference(debit.purchaseOrderId, receiptOrderId) &&
    matchesRecordedReference(debitLink?.id, receiptOrderId) &&
    matchesRecordedReference(debit.purchaseOrderLineId, receipt.purchaseOrderLineId) &&
    matchesRecordedReference(debitLink?.importId, receiptLink?.importId) &&
    matchesRecordedReference(debitLink?.attachmentId, receiptLink?.attachmentId);
}

const quarantineMovementFields = {
  movementType: true, quantity: true, fromBucket: true, toBucket: true,
  serialNumber: true, batchNumber: true, sourceMovementId: true,
  linkedPurchaseOrderJson: true, purchaseOrderId: true, purchaseOrderLineId: true,
} satisfies Prisma.LogInventoryMovementSelect;

const excelReversal = 'purchase_order_receipt_import_reversal';

/** The physically held identity and the originating document both bound release. */
export async function remainingQuarantine(tx: Prisma.TransactionClient, tenantId: string, source: Source) {
  const rows = await tx.logInventoryMovement.findMany({
    where: { tenantId, productId: source.productId, AND: [
      { OR: [{ serialNumber: source.serialNumber }, { serialNumber: null }] },
      { OR: [{ batchNumber: source.batchNumber }, { batchNumber: null }] },
    ] },
    select: quarantineMovementFields,
  });
  let held = new Prisma.Decimal(0);
  let remaining = source.quantity;
  const excelReceiptIds = new Set<string>();
  for (const row of rows) {
    const delta = inventoryBalanceEffect(row.movementType as InventoryMovementType, row).quarantine;
    const sameIdentity = row.serialNumber === source.serialNumber && row.batchNumber === source.batchNumber;
    // Only exactly identified stock can contribute to this lot's physical balance.
    if (sameIdentity) held = held.add(row.quantity.mul(delta));
    if (delta !== -1) continue;
    if (row.movementType === excelReversal) {
      const originalId = purchaseOrderLink(row)?.originalMovementId;
      const sourceId = row.sourceMovementId ?? originalId;
      if (typeof sourceId !== 'string' || !uuid.test(sourceId) || !matchesRecordedReference(originalId, sourceId)) {
        return new Prisma.Decimal(0);
      }
      excelReceiptIds.add(sourceId.toLowerCase());
      continue;
    }
    // An unbound debit with a missing batch or serial could have consumed this receipt.
    if (!row.sourceMovementId) return new Prisma.Decimal(0);
    if (row.sourceMovementId === source.id) remaining = remaining.sub(row.quantity);
  }
  if (excelReceiptIds.size) {
    // Excel reversals can only debit a matching Excel receipt. An invalid or
    // dangling pointer leaves the stock provenance unresolved for this lot.
    const ids = [...excelReceiptIds];
    const [receipts, linkedDebits] = await Promise.all([
      tx.logInventoryMovement.findMany({
        where: { tenantId, productId: source.productId, movementType: 'purchase_order_receipt_import',
          toBucket: 'quarantine', id: { in: ids } },
        select: { id: true, quantity: true, serialNumber: true, batchNumber: true,
          linkedPurchaseOrderJson: true, purchaseOrderId: true, purchaseOrderLineId: true },
      }),
      // The other lot may also have debits carrying its own batch or serial.
      tx.logInventoryMovement.findMany({ where: { tenantId, productId: source.productId, OR: [
        { sourceMovementId: { in: ids } }, { movementType: excelReversal, fromBucket: 'quarantine' },
      ] }, select: quarantineMovementFields }),
    ]);
    if (receipts.length !== ids.length) return new Prisma.Decimal(0);
    const byId = new Map(receipts.map(row => [row.id, row]));
    const debited = new Map<string, Prisma.Decimal>();
    for (const debit of linkedDebits) {
      if (inventoryBalanceEffect(debit.movementType as InventoryMovementType, debit).quarantine !== -1) continue;
      const isExcel = debit.movementType === excelReversal;
      const originalId = isExcel ? purchaseOrderLink(debit)?.originalMovementId : null;
      const legacyId = typeof originalId === 'string' ? originalId.toLowerCase() : '';
      const sourceId = debit.sourceMovementId ?? legacyId;
      if (!excelReceiptIds.has(sourceId) && !excelReceiptIds.has(legacyId)) continue;
      const receipt = byId.get(sourceId);
      if (!receipt ||
        (isExcel && (!matchesRecordedReference(originalId, sourceId) || !matchesReceiptEvidence(debit, receipt))) ||
        (debit.serialNumber !== null && debit.serialNumber !== receipt.serialNumber) ||
        (debit.batchNumber !== null && debit.batchNumber !== receipt.batchNumber)) return new Prisma.Decimal(0);
      const total = (debited.get(sourceId) ?? new Prisma.Decimal(0)).add(debit.quantity);
      if (!debit.quantity.gt(0) || total.gt(receipt.quantity)) return new Prisma.Decimal(0);
      debited.set(sourceId, total);
      if (isExcel && sourceId === source.id) remaining = remaining.sub(debit.quantity);
    }
  }
  return Prisma.Decimal.max(0, Prisma.Decimal.min(held, remaining));
}

export function assertDispositionReplay(
  row: LogInventoryMovement,
  sourceMovementId: string,
  input: ReturnType<typeof dispositionInput>,
) {
  if (row.sourceMovementId !== sourceMovementId.toLowerCase() || row.movementType !== input.type ||
    !row.quantity.equals(input.quantity) || row.note !== input.reason) {
    throw new ConflictException({ code: 'QUARANTINE_OPERATION_CONFLICT', message: 'This operation ID already records another decision' });
  }
}
