import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { inventoryQuantity } from '../inventory/inventory-quantity';
import { assertOperationalSalesOrder, isHistoricalSalesOrder } from '../sales-orders/sales-order-history';
import type { SalesOrderLine } from '../sales-orders/sales-orders.types';
import {
  calendarDay,
  deliveryIndicators,
  deliveryOutcome,
  governingPromise,
  type CommitmentLine,
  type PerformanceOutcome,
} from '../sales-orders/delivery-performance';
import {
  agreedOrderFacts,
  byRevision,
  dateValue,
  fingerprint,
  identity,
  lockQualityOrder,
  lockQualityShipment,
  qualityLine,
  qualityOrderFields,
  readPhysicalSource,
  replay,
  requireLegacyIssueIdentity,
  textValue,
  type Tx,
} from './delivery-quality-controls';

type Input = Record<string, unknown>;
const decimalZero = new Prisma.Decimal(0);
const displayCommitment = {
  id: true,
  revision: true,
  dueDate: true,
  agreedOn: true,
  timeZone: true,
  source: true,
  reason: true,
  linesJson: true,
  actorName: true,
  recordedAt: true,
};
const displayRelease = {
  id: true,
  loadId: true,
  orderLineId: true,
  quantity: true,
  consumed: true,
  finding: true,
  evidence: true,
  actorName: true,
  recordedAt: true,
  commitmentId: true,
};
const displayProof = {
  id: true,
  eventId: true,
  orderLineId: true,
  quantity: true,
  receivedOn: true,
  uom: true,
  source: true,
  receiver: true,
  actorName: true,
  recordedAt: true,
};

@Injectable()
export class DeliveryQualityService {
  constructor(
    private readonly db: PrismaService,
    private readonly tenants: TenantContextService,
  ) {}

  private tenant(actor: AuthUser) {
    if (!this.db.connectionEnabled)
      throw new ServiceUnavailableException('Delivery evidence requires a connected database');
    const tenantId = this.tenants.getTenantId();
    if (actor.tenantId !== tenantId) throw new ForbiddenException('Tenant scope changed');
    return tenantId;
  }

  private async requireOrder(tx: Tx, tenantId: string, id: string) {
    const order = await tx.salesOrder.findFirst({
      where: { id: identity(id, 'orderId'), tenantId },
      select: qualityOrderFields,
    });
    if (!order) throw new NotFoundException('Sales order not found');
    return order;
  }

  async order(id: string, actor: AuthUser) {
    const tenantId = this.tenant(actor);
    return this.db.$transaction(async (tx) => {
      await lockQualityOrder(tx, tenantId, id);
      const order = await this.requireOrder(tx, tenantId, id),
        facts = agreedOrderFacts(order);
      const versions = await tx.salesDeliveryCommitment.findMany({
        where: { tenantId, orderId: id },
        orderBy: byRevision,
        select: displayCommitment,
      });
      const { sourceDocumentHash: _internalHash, ...displayFacts } = facts;
      return { facts: displayFacts, factsHash: fingerprint(facts), versions };
    });
  }

  async commit(id: string, input: Input, actor: AuthUser) {
    const tenantId = this.tenant(actor);
    const operationId = identity(input?.operationId, 'operationId');
    const dueDate = input.dueDate == null || input.dueDate === '' ? null : dateValue(input.dueDate);
    const timeZone = dueDate ? textValue(input.timeZone, 'timeZone', 80) : null;
    if (timeZone)
      try {
        calendarDay(new Date(), timeZone);
      } catch {
        throw new BadRequestException('Invalid time zone');
      }
    const source = textValue(input.source, 'customer agreement source');
    const agreedOn = dateValue(input.agreedOn);
    if (agreedOn > calendarDay(new Date(), timeZone ?? 'Pacific/Kiritimati'))
      throw new BadRequestException('Agreement date is in the future');
    const revision = input.expectedRevision;
    if (typeof revision !== 'number' || !Number.isSafeInteger(revision) || revision < 0)
      throw new BadRequestException('Expected agreement revision is required');
    const reason = revision ? textValue(input.reason, 'revision reason') : '';
    const criteria = new Map<string, string>();
    if (!Array.isArray(input.criteria)) throw new BadRequestException('Expected line criteria');
    for (const item of input.criteria) {
      const lineId = textValue(item?.lineId, 'lineId', 120);
      if (criteria.has(lineId)) throw new BadRequestException('Duplicate line criteria');
      criteria.set(lineId, textValue(item?.criteria, 'release criteria'));
    }
    if (!dueDate && !criteria.size && !revision)
      throw new BadRequestException('An agreed date or release requirement is required');
    const expectedFactsHash = textValue(input.expectedFactsHash, 'order facts hash', 64);
    const hash = fingerprint([
      id,
      revision,
      expectedFactsHash,
      agreedOn,
      dueDate,
      timeZone,
      source,
      reason,
      [...criteria.entries()].sort(),
      actor.id,
    ]);
    return this.db.$transaction(async (tx) => {
      await lockQualityOrder(tx, tenantId, id);
      const existing = await tx.salesDeliveryCommitment.findFirst({
        where: { tenantId, operationId },
        select: { ...displayCommitment, requestHash: true },
      });
      if (existing) {
        const { requestHash: _internalHash, ...version } = replay(existing, hash);
        return version;
      }
      const order = await this.requireOrder(tx, tenantId, id);
      assertOperationalSalesOrder(order);
      const facts = agreedOrderFacts(order),
        factsHash = fingerprint(facts);
      if (factsHash !== expectedFactsHash)
        throw new ConflictException({
          code: 'DELIVERY_AGREEMENT_STALE',
          message: 'Review the changed order requirements before confirming the customer agreement',
        });
      if (['draft', 'cancelled', 'closed'].includes(order.status))
        throw new ConflictException('Agreement requires an operational confirmed order');
      const last = await tx.salesDeliveryCommitment.findFirst({
        where: { tenantId, orderId: id },
        orderBy: byRevision,
      });
      if ((last?.revision ?? 0) !== revision) throw new ConflictException('Order agreement changed');
      const lines: CommitmentLine[] = (order.linesJson as unknown as SalesOrderLine[]).map((line) => ({
        id: line.id,
        productId: line.productId ?? null,
        description: line.productName || line.requestedText,
        uom: line.uom,
        quantity: inventoryQuantity(line.quantity).toFixed(),
        releaseCriteria: criteria.get(line.id) ?? null,
      }));
      if (!lines.length || [...criteria.keys()].some((lineId) => !lines.some((line) => line.id === lineId)))
        throw new BadRequestException('Unknown order line');
      return tx.salesDeliveryCommitment.create({
        data: {
          tenantId,
          orderId: id,
          revision: revision + 1,
          operationId,
          requestHash: hash,
          dueDate,
          agreedOn,
          timeZone,
          source,
          reason,
          linesJson: lines,
          factsHash,
          agreedFacts: facts,
          actorId: actor.id,
          actorName: actor.displayName,
        },
        select: displayCommitment,
      });
    });
  }

  async shipment(id: string, actor: AuthUser) {
    const tenantId = this.tenant(actor);
    const shipmentId = identity(id, 'shipmentId');
    return this.db.$transaction(async (tx) => {
      const source = await readPhysicalSource(tx, tenantId, shipmentId);
      const version = await tx.salesDeliveryCommitment.findFirst({
        where: { tenantId, orderId: source.orderId },
        orderBy: byRevision,
        select: displayCommitment,
      });
      const releases = await tx.shipmentQualityRelease.findMany({
        where: { tenantId, shipmentId },
        orderBy: { recordedAt: 'desc' },
        select: displayRelease,
      });
      const proofs = await tx.shipmentDeliveryProof.findMany({
        where: { tenantId, shipmentId },
        orderBy: { recordedAt: 'desc' },
        select: displayProof,
      });
      const lines = (version?.linesJson ?? []) as unknown as CommitmentLine[];
      // Staff working on a shipment see the criteria for their own loads, not the commercial order or its other lines.
      return {
        revision: version?.revision ?? 0,
        loads: source.loads.map((load) => ({
          ...load,
          criteria: lines.find((l) => l.id === load.orderLineId)?.releaseCriteria ?? null,
        })),
        events: source.events.map((event) => ({
          ...event,
          remaining: event.quantity.sub(
            proofs.filter((p) => p.eventId === event.id).reduce((sum, p) => sum.add(p.quantity), decimalZero),
          ),
        })),
        releases,
        proofs,
      };
    });
  }

  async release(id: string, input: Input, actor: AuthUser) {
    const tenantId = this.tenant(actor);
    const shipmentId = identity(id, 'shipmentId'),
      operationId = identity(input?.operationId, 'operationId');
    const loadId = textValue(input.loadId, 'loadId', 120),
      quantity = inventoryQuantity(input.quantity);
    const finding = textValue(input.finding, 'inspection finding'),
      evidence = textValue(input.evidence, 'inspection evidence');
    const expected = input.expectedRevision;
    const expectedLoadHash = textValue(input.expectedLoadHash, 'shipment facts hash', 64);
    const hash = fingerprint([
      shipmentId,
      loadId,
      expectedLoadHash,
      quantity.toFixed(),
      finding,
      evidence,
      expected,
      actor.id,
    ]);
    return this.db.$transaction(async (tx) => {
      await lockQualityShipment(tx, tenantId, shipmentId);
      const already = await tx.shipmentQualityRelease.findFirst({ where: { tenantId, operationId } });
      if (already) return { id: replay(already, hash).id };
      const source = await readPhysicalSource(tx, tenantId, shipmentId);
      const load = source.loads.find((l) => l.id === loadId);
      if (!load?.orderLineId) throw new BadRequestException('Unknown load or order line');
      if (load.onHold || load.loadFactsHash !== expectedLoadHash)
        throw new ConflictException('Reinspect the current shipment line before release');
      const agreement = await qualityLine(
        tx,
        tenantId,
        source.orderId,
        load.orderLineId,
        load.productId,
        load.uom,
      );
      if (!agreement || agreement.current.revision !== expected)
        throw new ConflictException('No current inspection requirement for this order revision');
      if (source.legacy) await requireLegacyIssueIdentity(tx, tenantId, load.productId);
      const previous = await tx.shipmentQualityRelease.findMany({
        where: {
          tenantId,
          shipmentId,
          loadId,
          commitmentId: agreement.current.id,
          loadFactsHash: load.loadFactsHash,
        },
        select: { quantity: true, consumed: true },
      });
      const outstanding = previous.reduce((sum, row) => sum.add(row.quantity).sub(row.consumed), decimalZero);
      if (quantity.gt(load.quantity.sub(load.moved).sub(outstanding)))
        throw new ConflictException('Release exceeds unchecked load quantity');
      return tx.shipmentQualityRelease.create({
        data: {
          tenantId,
          shipmentId,
          loadId,
          orderLineId: load.orderLineId,
          commitmentId: agreement.current.id,
          quantity,
          finding,
          evidence,
          operationId,
          requestHash: hash,
          loadFactsHash: load.loadFactsHash,
          actorId: actor.id,
          actorName: actor.displayName,
        },
        select: { id: true },
      });
    });
  }

  async prove(id: string, input: Input, actor: AuthUser) {
    const tenantId = this.tenant(actor);
    const shipmentId = identity(id, 'shipmentId'),
      operationId = identity(input?.operationId, 'operationId');
    const eventId = textValue(input.eventId, 'delivery event', 150),
      receivedOn = dateValue(input.receivedOn);
    const receiver = textValue(input.receiver, 'recipient', 160),
      source = textValue(input.source, 'proof document and line reference');
    const quantity = inventoryQuantity(input.quantity),
      sourceKey = fingerprint(source.normalize('NFKC').trim().toLowerCase().replace(/\s+/g, ' '));
    const hash = fingerprint([
      shipmentId,
      eventId,
      receivedOn,
      receiver,
      source,
      quantity.toFixed(),
      actor.id,
    ]);
    return this.db.$transaction(async (tx) => {
      await lockQualityShipment(tx, tenantId, shipmentId);
      const already = await tx.shipmentDeliveryProof.findFirst({ where: { tenantId, operationId } });
      if (already) return { id: replay(already, hash).id };
      const physical = await readPhysicalSource(tx, tenantId, shipmentId);
      await lockQualityOrder(tx, tenantId, physical.orderId);
      const current = await tx.salesDeliveryCommitment.findFirst({
        where: { tenantId, orderId: physical.orderId },
        orderBy: byRevision,
      });
      if (receivedOn > calendarDay(new Date(), current?.timeZone ?? 'Pacific/Kiritimati'))
        throw new BadRequestException('Receipt date is in the future');
      const matches = physical.events.filter((e) => e.id === eventId);
      const event = matches.length === 1 ? matches[0] : null;
      const load = event && physical.loads.find((l) => l.id === event.loadId);
      if (!event || !load?.orderLineId)
        throw new ConflictException('Delivery cannot be attributed to one order line');
      const order = await this.requireOrder(tx, tenantId, physical.orderId);
      assertOperationalSalesOrder(order);
      const line = (order.linesJson as unknown as SalesOrderLine[]).find(
        (row) => row.id === load.orderLineId,
      );
      if (!line || !load.productId || line.uom !== load.uom || line.productId !== load.productId)
        throw new ConflictException('Delivery and order line identity differ');
      const prior = await tx.shipmentDeliveryProof.findMany({
        where: { tenantId, orderId: physical.orderId, orderLineId: load.orderLineId },
        select: {
          shipmentId: true,
          eventId: true,
          sourceKey: true,
          productId: true,
          uom: true,
          quantity: true,
        },
      });
      if (prior.some((p) => p.sourceKey === sourceKey))
        throw new ConflictException('This proof document line is already recorded');
      const eventQty = prior
        .filter((p) => p.shipmentId === shipmentId && p.eventId === eventId)
        .reduce((s, p) => s.add(p.quantity), decimalZero);
      const lineQty = prior
        .filter((p) => p.productId === load.productId && p.uom === load.uom)
        .reduce((s, p) => s.add(p.quantity), decimalZero);
      if (quantity.add(eventQty).gt(event.quantity) || quantity.add(lineQty).gt(line.quantity))
        throw new ConflictException('Proof exceeds delivery or order line quantity');
      return tx.shipmentDeliveryProof.create({
        data: {
          tenantId,
          shipmentId,
          eventId,
          orderId: physical.orderId,
          orderLineId: load.orderLineId,
          productId: load.productId,
          uom: load.uom,
          quantity,
          receivedOn,
          receiver,
          source,
          sourceKey,
          operationId,
          requestHash: hash,
          actorId: actor.id,
          actorName: actor.displayName,
        },
        select: { id: true },
      });
    });
  }

  async performance(from: string, to: string, actor: AuthUser) {
    const tenantId = this.tenant(actor),
      start = dateValue(from),
      end = dateValue(to);
    if (start > end) throw new BadRequestException('Invalid report period');
    const now = new Date();
    const [orders, fallbackLinks] = await this.db.$transaction(
      [
        this.db.salesOrder.findMany({
          where: { tenantId, status: { not: 'draft' } },
          select: {
            id: true,
            orderNo: true,
            status: true,
            origin: true,
            linesJson: true,
            linkedShipmentsJson: true,
            shipments: { select: { id: true, direction: true } },
            deliveryCommitments: {
              where: { tenantId },
              orderBy: { revision: 'asc' },
              select: displayCommitment,
            },
            deliveryProofs: {
              where: { tenantId },
              select: {
                shipmentId: true,
                source: true,
                orderLineId: true,
                productId: true,
                uom: true,
                receivedOn: true,
                quantity: true,
              },
            },
          },
          orderBy: { orderNo: 'asc' },
        }),
        this.db.logShipment.findMany({
          where: { tenantId, direction: { not: 'incoming' }, sourceSalesOrderId: null },
          select: {
            linkedSalesOrderNo: true, linkedSalesOrderJson: true,
            lines: {
              where: { tenantId, inventoryAllocation: { tenantId } },
              select: { inventoryAllocation: { select: { salesOrderId: true } } },
            },
          },
        }),
      ],
      { isolationLevel: 'RepeatableRead' },
    );
    const fallbackOrderIds = new Set<string>();
    const fallbackOrderNumbers = new Set<string>();
    for (const link of fallbackLinks) {
      for (const line of link.lines) {
        if (line.inventoryAllocation) fallbackOrderIds.add(line.inventoryAllocation.salesOrderId);
      }
      if (link.linkedSalesOrderNo) fallbackOrderNumbers.add(link.linkedSalesOrderNo);
      const snapshot = link.linkedSalesOrderJson;
      if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) continue;
      if (typeof snapshot.id === 'string') fallbackOrderIds.add(snapshot.id.toLowerCase());
      if (typeof snapshot.orderNo === 'string') fallbackOrderNumbers.add(snapshot.orderNo);
    }
    const unclassified: Array<{ id: string; orderNo: string }> = [];
    const rows: Array<{
      id: string;
      orderNo: string;
      dueDate: string;
      revision: number;
      outcome: PerformanceOutcome;
      obligations: CommitmentLine[];
      proofs: {
        shipmentId: string;
        source: string;
        orderLineId: string;
        productId: string;
        uom: string;
        quantity: Prisma.Decimal;
        receivedOn: string;
      }[];
    }> = [];
    for (const order of orders) {
      const versions = order.deliveryCommitments.map((v) => ({
        ...v,
        lines: v.linesJson as unknown as CommitmentLine[],
      }));
      const due = governingPromise(versions, now);
      if (!due) {
        if (order.status !== 'cancelled') unclassified.push({ id: order.id, orderNo: order.orderNo });
        continue;
      }
      if (due.dueDate < start || due.dueDate > end || due.dueDate >= calendarDay(now, due.timeZone)) continue;
      const lines = order.linesJson as unknown as SalesOrderLine[];
      const inboundIds = new Set(order.shipments.filter(s => s.direction === 'incoming').map(s => s.id));
      const noDispatch =
        !isHistoricalSalesOrder(order) &&
        ['confirmed', 'in_progress', 'partially_sourced', 'fully_sourced'].includes(order.status) &&
        inboundIds.size === order.shipments.length &&
        !fallbackOrderIds.has(order.id) &&
        !fallbackOrderNumbers.has(order.orderNo) &&
        Array.isArray(order.linkedShipmentsJson) &&
        order.linkedShipmentsJson.every(link => link && typeof link === 'object' && !Array.isArray(link) &&
          typeof link.id === 'string' && inboundIds.has(link.id.toLowerCase())) &&
        Array.isArray(lines) && lines.length > 0 &&
        lines.every((line) => line?.shippedQty === 0 && line.deliveredQty === 0);
      rows.push({
        id: order.id,
        orderNo: order.orderNo,
        dueDate: due.dueDate,
        revision: due.revision,
        outcome: deliveryOutcome(due, order.deliveryProofs, noDispatch),
        obligations: due.lines,
        proofs: order.deliveryProofs,
      });
    }
    return {
      from: start,
      to: end,
      asOf: now.toISOString(),
      ...deliveryIndicators(rows.map((r) => r.outcome)),
      rows,
      unclassified,
    };
  }
}
