import type { QuotationWorkspace } from './quotations.types';

export interface QuotationRecord {
  participantsVersion?: number;
  quotation: QuotationWorkspace['quotation'];
  revisions: QuotationWorkspace['currentRevision'][];
  linkedSalesOrder: QuotationWorkspace['linkedSalesOrder'];
  timeline: QuotationWorkspace['timeline'];
}

export const DEFAULT_QUOTATIONS: QuotationRecord[] = [
  {
    quotation: {
      id: 'ff600002-0000-0000-0000-000000000001',
      quotationNo: 'QT-2026-0002',
      status: 'accepted',
      currentRevisionNo: 2,
      requesterCompanyName: 'Harbor Contracting',
      responsibleUser: 'Sales Manager',
      currencyCode: 'USD',
      totalAmount: 'USD 720.00',
      validUntil: '2026-04-08',
      linkedRfqNo: 'RFQ-2026-0002',
      linkedRfqId: 'ff100002-0000-0000-0000-000000000001',
      notes: 'Private label pack artwork confirmed in revision 2.',
      approvalRequired: false,
      approvalState: 'not required',
      customerMessage:
        'Customer accepted revision 2 and asked to proceed to order.',
    },
    revisions: [
      {
        revisionId: 'ff600002-0000-0000-0000-000000000001-r2',
        revisionNo: 2,
        status: 'sent',
        createdAt: '2026-04-01T08:20:00Z',
        sentAt: '2026-04-01T08:40:00Z',
        currencyCode: 'USD',
        exchangeRateAtQuote: null,
        validUntil: '2026-04-08',
        incoterm: 'FCA Haifa',
        paymentTerms: '30% advance / 70% before dispatch',
        subtotal: 'USD 720.00',
        totalAmount: 'USD 720.00',
        lines: [
          {
            id: 'ff600002-0001-0000-0000-000000000001',
            requestedText: 'Northstar Cut Disc 125mm private label pack',
            productName: 'Northstar Cut Disc 125mm',
            quantity: 800,
            uom: 'pcs',
            costPrice: 'USD 0.75',
            unitPrice: 'USD 0.90',
            lineTotal: 'USD 720.00',
            marginBand: 'healthy',
          },
        ],
      },
      {
        revisionId: 'ff600002-0000-0000-0000-000000000001-r1',
        revisionNo: 1,
        status: 'sent',
        createdAt: '2026-03-31T16:10:00Z',
        sentAt: '2026-03-31T16:30:00Z',
        currencyCode: 'USD',
        exchangeRateAtQuote: null,
        validUntil: '2026-04-07',
        incoterm: 'FCA Haifa',
        paymentTerms: '50% advance / 50% before dispatch',
        subtotal: 'USD 736.00',
        totalAmount: 'USD 736.00',
        lines: [
          {
            id: 'ff600002-0001-0001-0000-000000000001',
            requestedText: 'Northstar Cut Disc 125mm private label pack',
            productName: 'Northstar Cut Disc 125mm',
            quantity: 800,
            uom: 'pcs',
            costPrice: 'USD 0.75',
            unitPrice: 'USD 0.92',
            lineTotal: 'USD 736.00',
            marginBand: 'watch',
          },
        ],
      },
    ],
    linkedSalesOrder: {
      id: 'ffe00001-0000-0000-0000-000000000001',
      orderNo: 'SO-2026-0001',
      status: 'confirmed',
    },
    timeline: [
      {
        at: '2026-04-01T11:00:00Z',
        label: 'Converted to sales order SO-2026-0001',
        actor: 'Sales Manager',
      },
      {
        at: '2026-04-01T09:30:00Z',
        label: 'Quotation accepted by customer',
        actor: 'Sales Manager',
      },
      {
        at: '2026-04-01T08:40:00Z',
        label: 'Revision 2 sent to customer',
        actor: 'Sales Manager',
      },
      {
        at: '2026-04-01T08:20:00Z',
        label: 'Revision 2 created',
        actor: 'Sales Manager',
      },
      {
        at: '2026-03-31T16:30:00Z',
        label: 'Revision 1 sent to customer',
        actor: 'Sales Manager',
      },
      {
        at: '2026-03-31T16:10:00Z',
        label: 'Quotation created from RFQ',
        actor: 'Sales Manager',
      },
    ],
  },
];

export function cloneDefaultQuotations(): QuotationRecord[] {
  return structuredClone(DEFAULT_QUOTATIONS);
}
