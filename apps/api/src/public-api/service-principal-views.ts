import type {
  PurchaseOrderListItem,
  PurchaseOrderWorkspace,
} from '../procurement/procurement.types';
import type {
  QuotationListItem,
  QuotationWorkspace,
} from '../quotations/quotations.types';
import type { DirectTradeRecordItem } from '../procurement/direct-trade-record.types';

/** A direct trade also contains a full buying ledger: expose only customer facts. */
export function serviceDirectTradeView(item: DirectTradeRecordItem) {
  return {
    id: item.id, recordNo: item.recordNo, mode: item.mode, status: item.status,
    customerCompanyId: item.customerCompanyId, customerCompanyName: item.customerCompanyName,
    saleReference: item.saleReference, saleDate: item.saleDate,
    saleCurrencyCode: item.saleCurrencyCode, saleTotalAmount: item.saleTotalAmount,
    customerPayment: { status: 'unknown' as const, reason: 'direct_trade_payment_not_disclosed' as const },
    carrierName: item.carrierName, trackingRef: item.trackingRef,
    expectedArrivalDate: item.expectedArrivalDate, trackingStage: item.trackingStage,
    createdAt: item.createdAt, updatedAt: item.updatedAt,
    // New workflow fields require an explicit review here when their contract lands.
  };
}

export function serviceDirectTradeMatches(item: ReturnType<typeof serviceDirectTradeView>, query?: string) {
  const wanted = query?.trim().toLocaleLowerCase();
  return !wanted || [item.recordNo, item.customerCompanyName, item.saleReference, item.trackingRef]
    .some((value) => value?.toLocaleLowerCase().includes(wanted));
}

/**
 * What a service account sees of a purchase order: an explicit list, not a scrub.
 * A purchase order is buying data by nature, so a new field stays hidden until
 * someone decides it is safe. Quantities and dates answer "what are we waiting
 * for"; supplier, prices, terms, history and free text do not leave.
 */
export function servicePurchaseOrderItemView(item: PurchaseOrderListItem) {
  return {
    id: item.id,
    poNo: item.poNo,
    status: item.status,
    linkedOrderNo: item.linkedOrderNo,
    etaDate: item.etaDate,
    expectedShipDate: item.expectedShipDate,
    // State, not identity: confirmed or not, and which kind of exception.
    supplierConfirmedAt: item.supplierConfirmedAt,
    supplierException: item.supplierException
      ? { kind: item.supplierException.kind, recordedAt: item.supplierException.recordedAt }
      : null,
    sentAt: item.sentAt ?? null,
    revision: item.revision ?? null,
  };
}

export function servicePurchaseOrderWorkspaceView(
  workspace: PurchaseOrderWorkspace,
) {
  return {
    purchaseOrder: servicePurchaseOrderItemView(workspace.purchaseOrder),
    lines: workspace.lines.map((line) => ({
      id: line.id,
      productId: line.productId ?? null,
      requestedText: line.requestedText,
      productName: line.productName,
      quantity: line.quantity,
      confirmedQty: line.confirmedQty ?? null,
      receivedQty: line.receivedQty,
      uom: line.uom,
    })),
    linkedSalesOrder: workspace.linkedSalesOrder,
    linkedShipments: workspace.linkedShipments,
  };
}

/**
 * The list search also looks at the supplier, so a query could reveal who supplies
 * what. For a service account only its own number and the order number count.
 */
export function servicePurchaseOrderMatches(
  item: PurchaseOrderListItem,
  query?: string,
): boolean {
  const wanted = query?.trim().toLowerCase();
  if (!wanted) return true;
  return [item.poNo, item.linkedOrderNo].some((value) =>
    value?.toLowerCase().includes(wanted),
  );
}

const MONEY_FIELD = /price|amount|total|vat|tax/i;

function withoutMoney<T>(value: T): T {
  if (Array.isArray(value)) return value.map(withoutMoney) as T;
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => [
      key,
      MONEY_FIELD.test(key) ? null : withoutMoney(child),
    ]),
  ) as T;
}

/** An unsent draft nobody here priced may carry the purchase price as its sale price. */
export function serviceQuotationListItemView<T extends QuotationListItem>(
  item: T,
  visiblePriceIds: ReadonlySet<string>,
) {
  return visiblePriceIds.has(item.id) ? item : { ...item, totalAmount: null };
}

export function serviceQuotationWorkspaceView(
  workspace: QuotationWorkspace,
  visiblePriceIds: ReadonlySet<string>,
) {
  if (visiblePriceIds.has(workspace.quotation.id)) return workspace;
  return {
    ...workspace,
    quotation: withoutMoney(workspace.quotation),
    currentRevision: withoutMoney(workspace.currentRevision),
    pricingPreview: null,
  };
}

/** As with purchase orders: no answer may depend on who the supplier is. */
export function serviceShipmentMatches(
  shipment: {
    shipmentNo: string;
    trackingRef?: string | null;
    linkedSalesOrderNo?: string | null;
    linkedPurchaseOrderNo?: string | null;
  },
  query?: string,
  companyOrderNos?: string[] | null,
): boolean {
  if (
    companyOrderNos &&
    !(shipment.linkedSalesOrderNo && companyOrderNos.includes(shipment.linkedSalesOrderNo))
  ) {
    return false;
  }
  const wanted = query?.trim().toLowerCase();
  if (!wanted) return true;
  return [
    shipment.shipmentNo,
    shipment.trackingRef,
    shipment.linkedSalesOrderNo,
    shipment.linkedPurchaseOrderNo,
  ].some((value) => value?.toLowerCase().includes(wanted));
}

/** A pure supplier's terms and notes are buying data; a customer's are not. */
export function serviceCompanyView<
  T extends {
    roles?: unknown;
    defaultPaymentTerms?: unknown;
    defaultIncoterm?: unknown;
    notes?: unknown;
  },
>(company: T): T {
  const roles = Array.isArray(company.roles) ? (company.roles as unknown[]) : [];
  if (!roles.includes('supplier') || roles.includes('customer')) return company;
  return { ...company, defaultPaymentTerms: null, defaultIncoterm: null, notes: null };
}

/** An inbound shipment's origin, route and departure point name the supplier's location. */
export function serviceShipmentView<
  T extends {
    direction?: string;
    routeLabel?: string;
    fromLocation?: string;
    portOfLoading?: string | null;
    departureAirport?: string | null;
  },
>(shipment: T): T {
  if (shipment.direction === 'outgoing') return shipment;
  return {
    ...shipment,
    routeLabel: null,
    ...('fromLocation' in shipment ? { fromLocation: null } : {}),
    ...('portOfLoading' in shipment ? { portOfLoading: null } : {}),
    ...('departureAirport' in shipment ? { departureAirport: null } : {}),
  } as T;
}
