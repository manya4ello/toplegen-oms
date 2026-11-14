import type { SalesOrderWorkspace } from './sales-orders.types';

export type SalesOrderRecord = SalesOrderWorkspace;

export const DEFAULT_SALES_ORDERS: SalesOrderRecord[] = [
  {
    order: {
      id: 'ffe00001-0000-0000-0000-000000000001',
      orderNo: 'SO-2026-0001',
      status: 'confirmed',
      customerCompanyName: 'Harbor Contracting',
      responsibleUser: 'Sales Manager',
      currencyCode: 'USD',
      totalAmount: 'USD 720.00',
      promisedDate: '2026-04-12',
      linkedQuotationNo: 'QT-2026-0002',
      linkedQuotationId: 'ff600002-0000-0000-0000-000000000001',
      linkedRfqNo: 'RFQ-2026-0002',
      paymentTerms: '30% advance / 70% before dispatch',
      incoterm: 'FCA Haifa',
      balanceSummary: 'Advance not yet booked. Commercial exposure open.',
      nextAction:
        'Launch procurement allocation and confirm packaging schedule.',
      commissionPct: 5,
      commissionAmount: 'USD 36.00',
      commissionSplit: [
        { userId: 'user-sales', userName: 'Sales Manager', role: 'sales_manager', pct: 70 },
        { userId: 'user-comdir', userName: 'Commercial Director', role: 'commercial_director', pct: 30 },
      ],
    },
    lines: [
      {
        id: 'ffe00001-0001-0000-0000-000000000001',
        requestedText: 'Northstar Cut Disc 125mm private label pack',
        productName: 'Northstar Cut Disc 125mm',
        quantity: 800,
        uom: 'pcs',
        unitPrice: 'USD 0.90',
        lineTotal: 'USD 720.00',
        reservedQty: 300,
        procuredQty: 500,
        shippedQty: 0,
        deliveredQty: 0,
        openQty: 800,
        backOrderQty: 0,
      },
    ],
    fulfillment: {
      reservedQty: 300,
      procuredQty: 500,
      deliveredQty: 0,
      openQty: 800,
    },
    linkedQuotation: {
      id: 'ff600002-0000-0000-0000-000000000001',
      quotationNo: 'QT-2026-0002',
      status: 'accepted',
      currentRevisionNo: 2,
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
        at: '2026-04-01T11:00:00Z',
        label: 'Sales order confirmed from quotation',
        actor: 'Sales Manager',
      },
      {
        at: '2026-04-01T11:20:00Z',
        label: 'Initial stock reservation applied',
        actor: 'Logistician',
      },
    ],
  },
];

export function cloneDefaultSalesOrders(): SalesOrderRecord[] {
  return structuredClone(DEFAULT_SALES_ORDERS);
}
