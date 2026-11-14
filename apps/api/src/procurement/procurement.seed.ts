import type {
  PurchaseOrderWorkspace,
  SupplierInquiryListItem,
  SupplierOfferComparisonItem,
} from './procurement.types';

export type PurchaseOrderRecord = PurchaseOrderWorkspace;

export const DEFAULT_SUPPLIER_INQUIRIES: SupplierInquiryListItem[] = [
  {
    id: 'ff900001-0000-0000-0000-000000000001',
    inquiryNo: 'INQ-2026-0001',
    status: 'sent',
    supplierCompanyName: 'Rhine Tools',
    linkedOrderNo: 'SO-2026-0001',
    responsibleUser: 'Purchaser',
    requestedAt: '2026-04-01T12:00:00Z',
    linesCount: 1,
  },
  {
    id: 'ff900002-0000-0000-0000-000000000001',
    inquiryNo: 'INQ-2026-0002',
    status: 'answered',
    supplierCompanyName: 'Harbor Contracting',
    linkedOrderNo: 'SO-2026-0001',
    responsibleUser: 'Purchaser',
    requestedAt: '2026-04-01T12:20:00Z',
    linesCount: 1,
  },
];

export const DEFAULT_OFFERS: SupplierOfferComparisonItem[] = [
  {
    id: 'ff800001-0000-0000-0000-000000000001',
    offerNo: 'OFF-2026-0001',
    inquiryId: 'ff900001-0000-0000-0000-000000000001',
    supplierCompanyName: 'Rhine Tools',
    status: 'under_review',
    totalAmount: 'EUR 340.00',
    currencyCode: 'EUR',
    leadTimeDays: 18,
    validUntil: '2026-05-15',
    linkedOrderNo: 'SO-2026-0001',
  },
  {
    id: 'ff800002-0000-0000-0000-000000000001',
    offerNo: 'OFF-2026-0002',
    inquiryId: 'ff900002-0000-0000-0000-000000000001',
    supplierCompanyName: 'Harbor Contracting',
    status: 'selected',
    totalAmount: 'USD 365.00',
    currencyCode: 'USD',
    leadTimeDays: 9,
    validUntil: null,
    linkedOrderNo: 'SO-2026-0001',
  },
];

export const DEFAULT_PURCHASE_ORDERS: PurchaseOrderRecord[] = [
  {
    purchaseOrder: {
      id: 'ffd00001-0000-0000-0000-000000000001',
      poNo: 'PO-2026-0001',
      status: 'sent',
      supplierCompanyName: 'Harbor Contracting',
      responsibleUser: 'Purchaser',
      linkedOrderNo: 'SO-2026-0001',
      totalAmount: 'USD 365.00',
      etaDate: '2026-04-10',
      supplierConfirmedAt: null,
      expectedShipDate: null,
      paymentTerms: '50% advance / 50% before dispatch',
      incoterm: 'FCA Istanbul',
      nextAction: 'Follow supplier confirmation and production readiness.',
    },
    lines: [
      {
        id: 'ffd00001-0001-0000-0000-000000000001',
        requestedText: 'Northstar Cut Disc 125mm private label pack',
        productName: 'Northstar Cut Disc 125mm',
        quantity: 500,
        receivedQty: 0,
        uom: 'pcs',
        unitCost: 'USD 0.73',
        lineTotal: 'USD 365.00',
        freightCost: null,
        customsCost: null,
        brokerFee: null,
        otherCost: null,
        landedCostPerUnit: null,
        moq: null,
        moqWarning: null,
        alternativeProductName: null,
        isSubstitution: false,
      },
    ],
    linkedSalesOrder: {
      id: 'ffe00001-0000-0000-0000-000000000001',
      orderNo: 'SO-2026-0001',
      status: 'confirmed',
    },
    sourceOffer: {
      id: 'ff800002-0000-0000-0000-000000000001',
      offerNo: 'OFF-2026-0002',
      supplierCompanyName: 'Harbor Contracting',
    },
    linkedShipments: [
      {
        id: 'ffc00001-0000-0000-0000-000000000001',
        shipmentNo: 'SHP-2026-0001',
        status: 'in_transit',
        etaDate: '2026-04-10',
        trackingRef: 'TRK-NORTH-88421',
      },
    ],
    timeline: [
      {
        at: '2026-04-01T13:10:00Z',
        label: 'Purchase order created from selected offer',
        actor: 'Purchaser',
      },
      {
        at: '2026-04-01T13:25:00Z',
        label: 'Purchase order sent to supplier',
        actor: 'Purchaser',
      },
    ],
  },
];

export function cloneDefaultSupplierInquiries(): SupplierInquiryListItem[] {
  return structuredClone(DEFAULT_SUPPLIER_INQUIRIES);
}

export function cloneDefaultOffers(): SupplierOfferComparisonItem[] {
  return structuredClone(DEFAULT_OFFERS);
}

export function cloneDefaultPurchaseOrders(): PurchaseOrderRecord[] {
  return structuredClone(DEFAULT_PURCHASE_ORDERS);
}
