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

/** The physically held identity and the originating document both bound release. */
export async function remainingQuarantine(tx: Prisma.TransactionClient, tenantId: string, source: Source) {
  const rows = await tx.logInventoryMovement.findMany({
    where: { tenantId, productId: source.productId, serialNumber: source.serialNumber, batchNumber: source.batchNumber },
    select: { movementType: true, quantity: true, fromBucket: true, toBucket: true, sourceMovementId: true, linkedPurchaseOrderJson: true },
  });
  let held = new Prisma.Decimal(0);
  let remaining = source.quantity;
  for (const row of rows) {
    const delta = inventoryBalanceEffect(row.movementType as InventoryMovementType, row).quarantine;
    held = held.add(row.quantity.mul(delta));
    if (delta !== -1) continue;
    // Excel reversals written before sourceMovementId existed carry the
    // original immutable receipt ID in the purchase-order evidence.
    const sourceId = row.sourceMovementId ?? (row.linkedPurchaseOrderJson as { originalMovementId?: string } | null)?.originalMovementId;
    if (!sourceId) return new Prisma.Decimal(0);
    if (sourceId === source.id) remaining = remaining.sub(row.quantity);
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
