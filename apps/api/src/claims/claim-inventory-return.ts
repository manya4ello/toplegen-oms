import { BadRequestException, ConflictException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { inventoryQuantity } from '../inventory/inventory-quantity';
import { lockInventoryStock } from '../inventory/inventory-stock-lock';
import type { InventoryService } from '../inventory/inventory.service';
import type { ClaimRecord } from './claims.seed';
import type { ClaimInventoryReturn, ClaimInventoryReturnLine, ClaimItemRecord, ClaimReturnReceiptLine } from './claims.types';

export type ClaimReturnCommand = { requested: boolean; eligible: boolean; lines?: ClaimReturnReceiptLine[] };

const zero = new Prisma.Decimal(0);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function optionalIdentity(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !value.trim() || value.length > 200) {
    throw new BadRequestException('Return identity must be a nonempty string of at most 200 characters');
  }
  return value.trim();
}

export function validateReceiptLines(value: unknown): ClaimReturnReceiptLine[] {
  if (!Array.isArray(value) || !value.length || value.length > 200) {
    throw new BadRequestException('Select between 1 and 200 physical return lines');
  }
  return value.map((line: ClaimReturnReceiptLine) => {
    if (!line || typeof line.claimItemId !== 'string' || !uuid.test(line.claimItemId)
      || typeof line.quantity !== 'number') {
      throw new BadRequestException('Physical return requires a claim item ID and a quantity');
    }
    const quantity = inventoryQuantity(line.quantity).toNumber();
    const serialNumber = optionalIdentity(line.serialNumber);
    if (serialNumber && quantity !== 1) throw new BadRequestException('A serial receipt must contain one unit');
    if (line.sourceShipmentLineId !== undefined && !uuid.test(String(line.sourceShipmentLineId))) {
      throw new BadRequestException('Invalid source shipment line ID');
    }
    return { claimItemId: line.claimItemId.toLowerCase(), quantity,
      serialNumber: serialNumber ?? undefined, batchNumber: optionalIdentity(line.batchNumber) ?? undefined,
      sourceShipmentLineId: line.sourceShipmentLineId?.toLowerCase() };
  });
}

function reconcileHistory(): never {
  throw new ConflictException({ code: 'CLAIM_RETURN_HISTORY_UNVERIFIED',
    message: 'A previous stock movement cannot be attributed to a claim line. Reconcile it before receiving more.' });
}

/** The claim row is locked before reading its timeline. Historical stock without a line binding stays ambiguous. */
async function previouslyPosted(record: ClaimRecord, tenantId: string, tx?: Prisma.TransactionClient) {
  const evidence = record.timeline.flatMap((event) =>
    event.inventoryReturn?.lines.filter((line) => line.outcome === 'posted') ?? []);
  if (tx) {
    const fromCustomer = record.claim.claimType === 'from_customer';
    const rows = await tx.logInventoryMovement.findMany({ where: {
      tenantId, movementType: fromCustomer ? 'return_from_customer' : 'return_to_supplier',
      referenceLabel: record.claim.claimNo + (fromCustomer ? ' return from customer' : ' return to supplier'),
    }, select: { id: true, productId: true, quantity: true, movementNo: true } });
    const verified = new Map(evidence.map((line) => [line.movementId, line]));
    if (rows.length !== verified.size || evidence.length !== verified.size) reconcileHistory();
    for (const row of rows) {
      const line = verified.get(row.id);
      if (!line || row.movementNo !== line.movementNo || !row.quantity.equals(line.quantity) ||
        !record.items.some((item) => item.id === line.claimItemId && item.productId === row.productId)) reconcileHistory();
    }
  }
  const totals = new Map<string, Prisma.Decimal>();
  for (const line of evidence) {
    totals.set(line.claimItemId, (totals.get(line.claimItemId) ?? zero).plus(line.quantity));
  }
  return totals;
}

async function resolveSource(tx: Prisma.TransactionClient, tenantId: string, record: ClaimRecord,
  productId: string, uom: string, line: ClaimReturnReceiptLine) {
  const { linkedShipmentId, linkedOrderId, clientCompanyId } = record.claim;
  if (!line.sourceShipmentLineId) {
    if (linkedShipmentId || linkedOrderId) {
      throw new BadRequestException('Select the dispatched shipment line for this linked customer return');
    }
    return null;
  }
  const source = await tx.logShipmentLine.findFirst({ where: {
    id: line.sourceShipmentLineId, tenantId, productId, uom,
    shipment: { tenantId, direction: 'outgoing', ...(linkedShipmentId ? { id: linkedShipmentId } : {}),
      ...(linkedOrderId ? { sourceSalesOrderId: linkedOrderId } : {}),
      sourceSalesOrder: { tenantId, companyId: clientCompanyId } },
  }, select: { shipmentId: true } });
  if (!clientCompanyId || !source) throw new BadRequestException('Source shipment line does not match this claim');
  return source.shipmentId;
}

/** The shipment and stock fences cover other claims referring to the same dispatched units. */
async function assertDispatchedQuantity(tx: Prisma.TransactionClient, tenantId: string,
  productId: string, shipmentId: string, line: ClaimReturnReceiptLine) {
  const movements = await tx.logInventoryMovement.groupBy({
    by: ['movementType'], where: { tenantId, productId, shipmentId, shipmentLineId: line.sourceShipmentLineId,
      serialNumber: line.serialNumber ?? null, batchNumber: line.batchNumber ?? null,
      movementType: { in: ['customer_dispatch', 'return_from_customer'] } }, _sum: { quantity: true },
  });
  const total = (kind: string) => movements.find((entry) => entry.movementType === kind)?._sum.quantity ?? zero;
  if (total('customer_dispatch').minus(total('return_from_customer')).lt(line.quantity)) {
    throw new ConflictException('Physical return exceeds dispatched quantity remaining for this identity');
  }
}

export async function claimReceiptOptions(record: ClaimRecord, tenantId: string, tx: Prisma.TransactionClient) {
  const ids = record.items.flatMap((item) => item.productId ? [item.productId] : []);
  const products = await tx.catalogProduct.findMany({ where: { tenantId, id: { in: ids } },
    select: { id: true, tracksBatch: true, tracksSerial: true, baseUomCode: true } });
  const catalogue = new Map(products.map((product) => [product.id, product]));
  const totals = await previouslyPosted(record, tenantId, tx);
  const items = record.items.flatMap((item) => {
    const product = item.productId && catalogue.get(item.productId);
    return product ? [{ claimItemId: item.id, tracksBatch: product.tracksBatch, tracksSerial: product.tracksSerial,
      baseUomCode: product.baseUomCode, unitMatches: item.uomCode === product.baseUomCode,
      remainingQuantity: Prisma.Decimal.max(0, new Prisma.Decimal(item.quantity).minus(totals.get(item.id) ?? zero)).toNumber() }] : [];
  });
  const { linkedShipmentId, linkedOrderId, clientCompanyId } = record.claim;
  const sourceRequired = Boolean(linkedShipmentId || linkedOrderId);
  const sources: Array<{ claimItemId: string; sourceShipmentLineId: string; shipmentNo: string; loadRef: string;
    serialNumber: string | null; batchNumber: string | null; remainingQuantity: number }> = [];
  if (!sourceRequired || !clientCompanyId) return { items, sources, sourceRequired };
  const moves = await tx.logInventoryMovement.findMany({ where: { tenantId, productId: { in: ids },
    movementType: { in: ['customer_dispatch', 'return_from_customer'] }, shipmentLineId: { not: null },
    shipment: { tenantId, direction: 'outgoing', ...(linkedShipmentId ? { id: linkedShipmentId } : {}),
      ...(linkedOrderId ? { sourceSalesOrderId: linkedOrderId } : {}),
      sourceSalesOrder: { tenantId, companyId: clientCompanyId } } },
    select: { shipmentId: true, shipmentLineId: true, productId: true,
      quantity: true, movementType: true, serialNumber: true, batchNumber: true, uom: true } });
  const shipmentIds = [...new Set(moves.flatMap((move) => move.shipmentId ? [move.shipmentId] : []))];
  const shipments = await tx.logShipment.findMany({ where: { tenantId, id: { in: shipmentIds } },
    select: { shipmentNo: true, lines: { where: { tenantId }, orderBy: { createdAt: 'asc' }, select: { id: true } } } });
  const refs = new Map(shipments.flatMap((shipment) => shipment.lines.map((line, index) => [line.id, {
    shipmentNo: shipment.shipmentNo, loadRef: shipment.shipmentNo + '-' + String(index + 1).padStart(2, '0'),
  }] as const)));
  const positions = new Map<string, { move: (typeof moves)[number]; quantity: Prisma.Decimal }>();
  for (const move of moves) {
    const key = JSON.stringify([move.shipmentLineId, move.serialNumber, move.batchNumber]);
    const current = positions.get(key)?.quantity ?? zero;
    positions.set(key, { move, quantity: move.movementType === 'customer_dispatch'
      ? current.plus(move.quantity) : current.minus(move.quantity) });
  }
  for (const { move, quantity } of positions.values()) {
    if (quantity.lte(0) || !move.shipmentLineId) continue;
    const ref = refs.get(move.shipmentLineId);
    if (!ref) continue;
    for (const item of record.items) {
      if (item.productId === move.productId && item.uomCode === move.uom) {
        sources.push({ claimItemId: item.id, sourceShipmentLineId: move.shipmentLineId,
          ...ref, serialNumber: move.serialNumber,
          batchNumber: move.batchNumber, remainingQuantity: quantity.toNumber() });
      }
    }
  }
  return { items, sources, sourceRequired };
}

export async function postClaimInventoryReturn(
  record: ClaimRecord, command: ClaimReturnCommand, inventory: InventoryService, tenantId: string,
  actorName: string, tx?: Prisma.TransactionClient,
): Promise<ClaimInventoryReturn> {
  const result: ClaimInventoryReturn = { requested: command.requested, posted: false, lines: [] };
  if (!command.requested) return result;
  const selected: ClaimReturnReceiptLine[] = command.lines ?? record.items.map((item) => ({
    claimItemId: item.id, quantity: item.quantity,
  }));
  const totals = command.eligible ? await previouslyPosted(record, tenantId, tx) : new Map<string, Prisma.Decimal>();
  if (!command.lines && totals.size) throw new ConflictException('Use a line receipt to record a further partial return');
  const pending: Array<{ line: ClaimReturnReceiptLine; detail: ClaimInventoryReturnLine; item: ClaimItemRecord;
    productId: string; shipmentId: string | null }> = [];
  for (const line of selected) {
    const item = record.items.find((candidate) => candidate.id === line.claimItemId);
    if (!item) throw new BadRequestException('Return references a line outside this claim');
    const detail: ClaimInventoryReturnLine = { claimItemId: item.id, quantity: line.quantity,
      serialNumber: line.serialNumber ?? null, batchNumber: line.batchNumber ?? null,
      sourceShipmentLineId: line.sourceShipmentLineId ?? null, movementId: null, movementNo: null,
      outcome: 'not_posted' };
    result.lines.push(detail);
    if (!command.eligible || !item.productId) {
      detail.reason = !command.eligible ? 'not_accepted' : 'no_product';
      continue;
    }
    const total = (totals.get(item.id) ?? zero).plus(inventoryQuantity(line.quantity));
    if (total.gt(item.quantity)) throw new ConflictException('Physical return exceeds the claimed line quantity');
    totals.set(item.id, total);
    const productId = item.productId;
    let shipmentId: string | null = null;
    if (tx && record.claim.claimType === 'from_customer') {
      shipmentId = await resolveSource(tx, tenantId, record, productId, item.uomCode, line);
    }
    pending.push({ line, detail, item, productId, shipmentId });
  }
  if (tx) {
    const shipments = new Set(pending.flatMap(({ shipmentId }) => shipmentId ? [shipmentId] : []));
    for (const id of [...shipments].sort()) {
      await tx.$executeRaw(Prisma.sql`SELECT pg_advisory_xact_lock(hashtext(${'shipment:' + tenantId + ':' + id}))`);
    }
    await lockInventoryStock(tx, tenantId, pending.map(({ productId, line }) => ({
      productId, serialNumber: line.serialNumber, batchNumber: line.batchNumber,
    })));
    const catalogue = await tx.catalogProduct.findMany({ where: { tenantId, id: { in: pending.map((row) => row.productId) } },
      select: { id: true, baseUomCode: true, tracksSerial: true, tracksBatch: true } });
    const byId = new Map(catalogue.map((product) => [product.id, product]));
    for (const { productId, line, item } of pending) {
      const product = byId.get(productId);
      if (!product || (line.serialNumber && !product.tracksSerial) || (line.batchNumber && !product.tracksBatch)) {
        throw new BadRequestException('Return product or tracking type does not match the current catalogue');
      }
      if (item.uomCode !== product.baseUomCode) {
        throw new BadRequestException({ code: 'CLAIM_RETURN_UNIT_MISMATCH',
          message: 'The claim unit does not match the warehouse base unit',
          claimItemId: item.id, claimUomCode: item.uomCode, baseUomCode: product.baseUomCode });
      }
    }
  }
  for (const { line, detail, item, productId, shipmentId } of pending) {
    if (tx && shipmentId) await assertDispatchedQuantity(tx, tenantId, productId, shipmentId, line);
    const movement = { claimId: record.claim.id, claimNo: record.claim.claimNo, claimItemId: item.id,
      productId, productName: item.productName, quantity: line.quantity, uomCode: item.uomCode,
      serialNumber: line.serialNumber, batchNumber: line.batchNumber, sourceShipmentId: shipmentId ?? undefined,
      sourceShipmentLineId: line.sourceShipmentLineId, actorName,
      eventType: record.claim.claimType === 'from_customer' ? 'return_from_customer' as const : 'return_to_supplier' as const };
    const posted = tx ? await inventory.createClaimMovement(movement, tx) : await inventory.createClaimMovement(movement);
    detail.movementId = posted.id;
    detail.movementNo = posted.movementNo;
    detail.outcome = 'posted';
    result.posted = true;
  }
  return result;
}
