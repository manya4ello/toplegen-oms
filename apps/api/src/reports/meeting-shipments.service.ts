import { Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { AuthUser } from '../auth/auth.types';
import { companyVisibilityWhere } from '../companies/company-visibility';
import { CurrenciesService } from '../currencies/currencies.service';
import { PrismaService } from '../database/prisma.service';
import type { MeetingClassification } from './meeting-classification.service';
import { localMeetingDay } from './meeting-period';
import type { MeetingFact, MeetingWindow } from './meeting-report.types';
import { decimal } from './trade-facts';

const dispatchType = 'customer_dispatch';
const shipmentHistoryStatuses = ['dispatched', 'shipped', 'in_transit', 'partially_delivered', 'delivered', 'completed', 'closed'];
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const currencyCode = /^[A-Z]{3}$/;
const moneySymbols: Record<string, string> = { '₪': 'ILS', '$': 'USD', '€': 'EUR', '£': 'GBP' };
const orderSelect = {
  id: true, tenantId: true, orderNo: true, companyId: true, customerCompanyName: true, endCustomerName: true,
  participantsJson: true, currencyCode: true, lockedPricesJson: true, pricesLockedAt: true,
  priceUnlockApprovedBy: true, responsibleUserId: true, status: true, timelineJson: true, updatedAt: true,
} as const;
const shipmentSelect = { id: true, tenantId: true, shipmentNo: true, sourceSalesOrder: { select: orderSelect } } as const;

const eventSelect = {
  id: true, occurredAt: true, quantity: true,
  shipmentLine: { select: { tenantId: true, shipmentId: true, sourceSalesOrderLineId: true, uom: true } },
} as const;
const legacySelect = (tenantId: string) => ({
  ...shipmentSelect, status: true, linkedSalesOrderNo: true, linkedSalesOrderJson: true,
  linkedPurchaseOrderNo: true, linkedPurchaseOrderJson: true, sourcePurchaseOrderId: true,
  loadsJson: true, receiptsJson: true,
  events: { where: { tenantId, eventType: dispatchType, quantity: { gt: 0 } }, select: eventSelect },
} as const);
type LegacyShipment = Prisma.LogShipmentGetPayload<{ select: ReturnType<typeof legacySelect> }>;
type EventEvidence = Prisma.LogShipmentEventGetPayload<{ select: typeof eventSelect }>;
type OrderEvidence = Prisma.SalesOrderGetPayload<{ select: typeof orderSelect }>;

function object(value: Prisma.JsonValue | undefined) {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}
function endCustomer(order: OrderEvidence | null) {
  const participant = object(object(order?.participantsJson)?.endCustomer);
  const id = typeof participant?.companyId === 'string' ? participant.companyId : null;
  const name = typeof participant?.name === 'string' ? participant.name : order?.endCustomerName;
  return { id, name };
}

function classificationSubjects(shipment: Pick<LegacyShipment, 'id' | 'shipmentNo'>, order: OrderEvidence | null) {
  const customer = endCustomer(order);
  const companyIds = [order?.companyId, customer.id].flatMap(id => id ? [id] : []);
  const subject = { id: shipment.id, number: shipment.shipmentNo, companyIds };
  const orderSubject = { id: order?.id, number: order?.orderNo, labels: [order?.customerCompanyName, customer.name] };
  return { customer, subject, orderSubject };
}

interface DispatchEvidence {
  id: string;
  shipment: Pick<LegacyShipment, 'id' | 'shipmentNo'>;
  order: OrderEvidence | null;
  occurredAt: Date;
  quantity: Prisma.Decimal;
  lineId: string | null;
  uom: string | null;
  dateBasis: 'customer_dispatch_event' | 'legacy_dispatch_receipt';
}
function salesLinks(shipment: LegacyShipment): string[] {
  const ids = [shipment.sourceSalesOrder?.id, object(shipment.linkedSalesOrderJson)?.id];
  return [...new Set(ids.flatMap(id => typeof id === 'string' && uuid.test(id) ? [id.toLowerCase()] : []))];
}
function hasPurchaseLink(shipment: LegacyShipment): boolean {
  return Boolean(shipment.sourcePurchaseOrderId || shipment.linkedPurchaseOrderNo?.trim() || object(shipment.linkedPurchaseOrderJson)?.id);
}
function normalizedDispatch(event: EventEvidence, shipment: DispatchEvidence['shipment'], order: OrderEvidence | null, tenantId: string): DispatchEvidence[] {
  if (!event.quantity) return [];
  const line = event.shipmentLine?.tenantId === tenantId && event.shipmentLine.shipmentId === shipment.id ? event.shipmentLine : null;
  return [{ id: event.id, shipment, order, occurredAt: event.occurredAt, quantity: event.quantity,
    lineId: line?.sourceSalesOrderLineId ?? null, uom: line?.uom ?? null, dateBasis: 'customer_dispatch_event' }];
}

function legacyDispatches(shipment: LegacyShipment, order: OrderEvidence | null) {
  if (!order) return { dispatches: [], issue: 'legacy_outgoing_identity_unverified' };
  const canonical = shipment.events.flatMap(event => normalizedDispatch(event, shipment, order, shipment.tenantId));
  const canonicalIds = new Set(canonical.map(event => event.id.toLowerCase()));
  let unverified = false;
  let ambiguous = false;
  const receipts = new Map<string, DispatchEvidence>();
  const conflicts = new Set<string>();
  const loads = Array.isArray(shipment.loadsJson) ? shipment.loadsJson.map(object) : [];
  for (const raw of Array.isArray(shipment.receiptsJson) ? shipment.receiptsJson : []) {
    const row = object(raw);
    if (row?.eventType !== 'dispatch') continue;
    if (typeof row.id === 'string' && canonicalIds.has(row.id.toLowerCase())) continue;
    if (typeof row.id !== 'string' || !/^dispatch-\d+$/.test(row.id)) {
      unverified = true;
      continue;
    }
    const id = `${shipment.id}:${row.id}`;
    const timestamp = typeof row.recordedAt === 'string' ? row.recordedAt : '';
    const occurredAt = new Date(timestamp);
    const quantity = typeof row.quantity === 'number' ? decimal(row.quantity) : null;
    if (!Number.isFinite(occurredAt.getTime()) || occurredAt.toISOString() !== timestamp ||
        !quantity?.gt(0) || typeof row.loadId !== 'string' || !row.loadId.trim()) {
      conflicts.add(id);
      unverified = true;
      continue;
    }
    const matches = loads.filter(load => load?.id === row.loadId);
    const line = matches.length === 1 ? matches[0]?.linkedSalesOrderLineId : null;
    const evidence: DispatchEvidence = { id, shipment, order, occurredAt, quantity,
      lineId: typeof line === 'string' ? line : null, uom: typeof row.uom === 'string' ? row.uom : null,
      dateBasis: 'legacy_dispatch_receipt' };
    const previous = receipts.get(id);
    if (previous && (previous.occurredAt.getTime() !== occurredAt.getTime() || !previous.quantity.eq(quantity) ||
        previous.lineId !== evidence.lineId || previous.uom !== evidence.uom)) {
      conflicts.add(id);
      unverified = true;
    }
    const possibleMirror = canonical.some(event => event.occurredAt.getTime() === occurredAt.getTime() && event.quantity.eq(quantity) &&
      (!event.lineId || !evidence.lineId || event.lineId === evidence.lineId));
    if (possibleMirror) {
      conflicts.add(id);
      ambiguous = true;
    }
    receipts.set(id, evidence);
  }
  const dispatches = [...canonical, ...[...receipts.values()].filter(row => !conflicts.has(row.id))];
  const issue = ambiguous ? 'legacy_dispatch_receipt_possible_duplicate'
    : unverified || dispatches.length === 0 ? 'legacy_dispatch_receipt_unverified' : null;
  return { dispatches, issue };
}

function approvedPriceUsable(order: OrderEvidence, occurredAt: Date): boolean {
  // The current full row must have existed at dispatch to use a replaced lock.
  // The approval label alone does not identify a historical snapshot.
  if (!order.priceUnlockApprovedBy) return true;
  if (order.updatedAt > occurredAt || ['cancelled', 'canceled', 'voided'].includes(order.status) || !Array.isArray(order.timelineJson)) return false;
  const approvals = order.timelineJson.map(object).filter(entry => entry?.label === 'Price change approved');
  let latest: { at: number; actor: Prisma.JsonValue | undefined } | undefined;
  const seen = new Set<number>();
  for (const entry of approvals) {
    const date = typeof entry?.at === 'string' ? entry.at : '';
    const at = new Date(date);
    const instant = at.valueOf();
    if (!Number.isFinite(instant) || at.toISOString() !== date || seen.has(instant) ||
        at > order.updatedAt || (order.pricesLockedAt && at < order.pricesLockedAt)) return false;
    seen.add(instant);
    if (!latest || instant > latest.at) latest = { at: instant, actor: entry?.actor };
  }
  return latest?.actor === order.priceUnlockApprovedBy;
}

function dispatchAmount(order: OrderEvidence | null, lineId: string | null, quantity: Prisma.Decimal, occurredAt: Date): string | null {
  if (!lineId || !order?.pricesLockedAt || order.pricesLockedAt > occurredAt ||
      !Array.isArray(order.lockedPricesJson) || !approvedPriceUsable(order, occurredAt)) return null;
  const lines = order.lockedPricesJson.map(object).filter(line => line?.id === lineId);
  if (lines.length !== 1) return null;
  const raw = lines[0]?.unitPrice;
  if (typeof raw === 'string') {
    const code = raw.match(/[A-Z]{3}/)?.[0];
    const symbol = raw.match(/[₪$€£]/)?.[0];
    if (currencyCode.test(order.currencyCode) && ((code && code !== order.currencyCode) || (symbol && moneySymbols[symbol] !== order.currencyCode))) return null;
  }
  const price = decimal(raw);
  return price && price.gte(0) ? price.times(quantity).toFixed() : null;
}

@Injectable()
export class MeetingShipmentsService {
  constructor(private readonly db: PrismaService, private readonly fx: CurrenciesService) {}

  async read(actor: AuthUser, window: MeetingWindow, classification: MeetingClassification): Promise<MeetingFact[]> {
    const tenantId = actor.tenantId;
    const own = companyVisibilityWhere(actor).managerUserId !== undefined;
    const from = new Date(`${window.from}T00:00:00.000Z`);
    const through = new Date(`${window.to}T00:00:00.000Z`);
    from.setUTCDate(from.getUTCDate() - 1);
    through.setUTCDate(through.getUTCDate() + 1);
    const [events, legacy] = await Promise.all([this.db.logShipmentEvent.findMany({
      where: {
        tenantId, eventType: dispatchType, quantity: { gt: 0 }, occurredAt: { gte: from, lt: through },
        shipment: { tenantId, direction: 'outgoing', ...(own && { sourceSalesOrder: { tenantId, responsibleUserId: actor.id } }) },
      },
      orderBy: [{ occurredAt: 'asc' }, { id: 'asc' }],
      select: {
        ...eventSelect,
        shipment: { select: shipmentSelect },
      },
    }), this.legacy(actor, own)]);
    const dispatches: DispatchEvidence[] = events.flatMap(event => {
      const shipment = event.shipment;
      const order = shipment.sourceSalesOrder?.tenantId === tenantId ? shipment.sourceSalesOrder : null;
      return normalizedDispatch(event, shipment, order, tenantId);
    });
    for (const candidate of legacy) dispatches.push(...candidate.dispatches);
    const candidates: MeetingFact[] = [];
    for (const event of dispatches) {
      const date = localMeetingDay(event.occurredAt);
      if (date < window.from || date > window.to) continue;
      const { shipment, order } = event;
      const { customer, subject, orderSubject } = classificationSubjects(shipment, order);
      if (classification.excluded(subject) || (order && classification.excluded(orderSubject))) continue;
      const markers = classification.markers(subject);
      const orderMarkers = classification.markers(orderSubject);
      const party = classification.party(order?.companyId, order?.customerCompanyName, customer.id, customer.name);
      const amount = dispatchAmount(order, event.lineId, event.quantity, event.occurredAt);
      const priceReason = order?.priceUnlockApprovedBy ? 'dispatch_price_history_unverified' : 'dispatch_price_unverified';
      const review = party.review || markers.review || orderMarkers.review;
      const uat = party.uat || markers.uat || orderMarkers.uat;
      const currency = order && currencyCode.test(order.currencyCode) ? order.currencyCode : null;
      candidates.push({
        rowId: event.id, documentId: shipment.id, number: shipment.shipmentNo, href: `/app/shipments/${shipment.id}`,
        source: 'shipment', date, dateBasis: event.dateBasis, party,
        quantity: event.quantity.toFixed(), uom: event.uom,
        currency, amount, ilsAmount: null, review, uat,
        issues: [...(amount === null ? ['missing_amount' as const] : !currency ? ['missing_currency' as const] : []), ...(review ? ['review' as const] : [])],
        reasons: [...(amount === null ? [priceReason] : !currency ? ['dispatch_currency_missing'] : []), ...(review ? ['needs_review'] : [])],
      });
    }
    const currencies = [...new Set(candidates.flatMap(row => row.amount !== null && row.currency ? [row.currency] : []))];
    const rateFor = await this.fx.reportRatesToIls(currencies, window.to);
    return candidates.map(row => {
      if (!row.currency || !row.date || row.amount === null) return row;
      const rate = rateFor(row.currency, row.date);
      if (!rate) return { ...row, issues: [...row.issues, 'missing_rate'], reasons: [...row.reasons, 'ils_rate_unavailable'] };
      const basis = rate.source === 'identity' ? 'identity' : rate.rateDate === row.date ? 'same_day' : 'prior_day';
      return { ...row, rate: rate.rate, rateDate: rate.rateDate, rateBasis: basis, rateSource: rate.source,
        ilsAmount: new Prisma.Decimal(row.amount).times(rate.rate).toFixed() };
    });
  }

  async undated(actor: AuthUser, classification: MeetingClassification): Promise<MeetingFact[]> {
    const tenantId = actor.tenantId;
    const own = companyVisibilityWhere(actor).managerUserId !== undefined;
    const [native, legacy, legacyShipment] = await Promise.all([
      this.db.logShipment.findMany({
        where: {
          tenantId, direction: 'outgoing', status: { in: shipmentHistoryStatuses },
          events: { none: { tenantId, eventType: dispatchType, quantity: { gt: 0 } } },
          ...(own && { sourceSalesOrder: { tenantId, responsibleUserId: actor.id } }),
        },
        select: shipmentSelect,
      }),
      actor.permissions.includes('purchase_order.read') ? this.db.procDirectTradeRecord.findMany({
        where: {
          tenantId, status: { in: ['recorded', 'needs_follow_up'] },
          OR: [{ trackingStage: { in: ['shipped', 'delivered'] } }, { mode: 'historical_completed', trackingRef: { not: null } }],
          ...(own && { createdByUserId: actor.id }),
        },
        select: { id: true, recordNo: true, customerCompanyId: true, customerCompanyName: true, supplierCompanyId: true, supplierCompanyName: true, trackingStage: true, trackingRef: true,
          contractShipments: { where: { tenantId }, select: { shipment: { select: { ...shipmentSelect, direction: true,
            events: { where: { tenantId, eventType: dispatchType, quantity: { gt: 0 } }, take: 1, select: { id: true } },
          } } } },
        },
      }) : Promise.resolve([]),
      this.legacy(actor, own),
    ]);
    const rows: MeetingFact[] = [];
    const uncertain = [
      ...native.map(shipment => ({ shipment, order: shipment.sourceSalesOrder?.tenantId === tenantId ? shipment.sourceSalesOrder : null,
        reason: 'native_dispatch_event_missing' })),
      ...legacyShipment.flatMap(({ shipment, order, dispatches, issue }) =>
        issue && (dispatches.length || shipmentHistoryStatuses.includes(shipment.status))
          ? [{ shipment, order, reason: issue }] : []),
    ];
    for (const { shipment, order, reason } of uncertain) {
      const { customer, subject, orderSubject } = classificationSubjects(shipment, order);
      if (classification.excluded(subject) || (order && classification.excluded(orderSubject))) continue;
      const uat = classification.isUat(subject) || classification.isUat(orderSubject);
      rows.push(this.unassigned('shipment', shipment.id, shipment.shipmentNo, classification.party(order?.companyId, order?.customerCompanyName, customer.id, customer.name), reason, uat));
    }
    const datedLegacy = new Set(legacyShipment.flatMap(({ shipment, order, dispatches }) => {
      const { subject, orderSubject } = classificationSubjects(shipment, order);
      return dispatches.length && !classification.excluded(subject) && !classification.excluded(orderSubject) ? [shipment.id] : [];
    }));
    for (const trade of legacy) {
      if (!trade.trackingRef?.trim() && trade.trackingStage !== 'shipped' && trade.trackingStage !== 'delivered') continue;
      // A trade's tracking data supplies no extra dispatch when all its explicitly
      // linked outbound shipments already have dated, visible evidence.
      const outbound = trade.contractShipments.map(link => link.shipment).filter(shipment =>
        shipment.tenantId === tenantId && shipment.direction !== 'incoming');
      if (outbound.length && outbound.every(shipment => {
        if (shipment.direction === 'legacy') return datedLegacy.has(shipment.id);
        const order = shipment.sourceSalesOrder?.tenantId === tenantId ? shipment.sourceSalesOrder : null;
        const { subject, orderSubject } = classificationSubjects(shipment, order);
        return shipment.direction === 'outgoing' && shipment.events.length && (!own || order?.responsibleUserId === actor.id) &&
          !classification.excluded(subject) && !classification.excluded(orderSubject);
      })) continue;
      const companyIds = [trade.customerCompanyId, trade.supplierCompanyId].flatMap(id => id ? [id] : []);
      const subject = { id: trade.id, number: trade.recordNo, companyIds, labels: [trade.customerCompanyName, trade.supplierCompanyName] };
      if (classification.excluded(subject)) continue;
      rows.push(this.unassigned('direct_trade', trade.id, trade.recordNo, classification.party(trade.customerCompanyId, trade.customerCompanyName), 'legacy_dispatch_date_unverified', classification.isUat(subject)));
    }
    return rows;
  }

  private async legacy(actor: AuthUser, own: boolean) {
    const tenantId = actor.tenantId;
    // Canonical IDs identify projected mirrors on this record. Tracking references
    // never establish identity between different records.
    const shipments = (await this.db.logShipment.findMany({
      where: { tenantId, direction: 'legacy', origin: 'sourced',
        OR: [{ sourceSalesOrderId: { not: null } }, { linkedSalesOrderNo: { not: null } },
          { linkedSalesOrderJson: { not: Prisma.AnyNull } }] },
      select: legacySelect(tenantId),
    })).filter(shipment => !hasPurchaseLink(shipment));
    const ids = [...new Set(shipments.flatMap(salesLinks))];
    const orders = ids.length ? await this.db.salesOrder.findMany({ where: { tenantId, id: { in: ids } }, select: orderSelect }) : [];
    const byId = new Map(orders.map(order => [order.id.toLowerCase(), order]));
    return shipments.flatMap(shipment => {
      const links = salesLinks(shipment);
      const order = links.length === 1 && links[0] ? byId.get(links[0]) ?? null : null;
      const matchingOrder = order && (!shipment.linkedSalesOrderNo?.trim() || shipment.linkedSalesOrderNo === order.orderNo) ? order : null;
      if (own && matchingOrder?.responsibleUserId !== actor.id) return [];
      return [{ shipment, order: matchingOrder, ...legacyDispatches(shipment, matchingOrder) }];
    });
  }

  private unassigned(source: 'shipment' | 'direct_trade', id: string, number: string, party: MeetingFact['party'], reason: string, uat: boolean): MeetingFact {
    const href = source === 'shipment' ? `/app/shipments/${id}` : `/app/trade-records/${id}`;
    return { rowId: id, documentId: id, number, href, source, date: null, party, currency: null,
      amount: null, ilsAmount: null, review: true, uat: party.uat || uat, issues: ['missing_date', 'review'], reasons: [reason] };
  }
}
