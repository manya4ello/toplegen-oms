import type { RfqWorkspace } from './rfqs.types';

export type RfqRecord = RfqWorkspace & { piiRevision?: number };

export const DEFAULT_RFQS: RfqRecord[] = [
  {
    rfq: {
      id: 'ff100001-0000-0000-0000-000000000001',
      rfqNo: 'RFQ-2026-0001',
      status: 'under_review',
      requesterCompanyId: 'aa000001-0000-0000-0000-000000000001',
      requesterContactId: null,
      requesterCompanyName: 'Atlas Industrial',
      requesterContactName: 'Irina Volkova',
      responsibleUser: 'Sales Manager',
      assignedPurchaser: null,
      receivedAt: '2026-03-31T08:20:00Z',
      targetResponseAt: '2026-04-01T16:00:00Z',
      incotermCode: null,
      incotermPlace: null,
      linesCount: 2,
      dealerCompanyName: 'Atlas Industrial',
      endCustomerCompanyName: 'Municipal Infrastructure North',
      sourceThreadId: 'dd000001-0000-0000-0000-000000000001',
      notes: 'Battery bundle should be quoted as optional line.',
      nextAction:
        'Map final product options and decide whether external sourcing is needed.',
    },
    lines: [
      {
        id: 'ff100001-0001-0000-0000-000000000001',
        requestedText: 'Brushless hammer driver drill DHP486 or equivalent',
        productId: 'ff700001-0000-0000-0000-000000000001',
        productName: 'Brushless Hammer Driver Drill DHP486',
        quantity: 12,
        uom: 'pcs',
        targetPrice: null,
        requestedDueDate: '2026-04-07',
      },
      {
        id: 'ff100001-0002-0000-0000-000000000001',
        requestedText: '18V spare battery pack',
        productId: null,
        productName: null,
        quantity: 24,
        uom: 'pcs',
        targetPrice: null,
        requestedDueDate: '2026-04-07',
      },
    ],
    sourceThread: {
      id: 'dd000001-0000-0000-0000-000000000001',
      subject: 'Need cordless drill offer for Haifa site',
      sourceType: 'email',
    },
    sourceCapture: null,
    linkedQuotations: [],
    timeline: [
      {
        at: '2026-03-31T08:15:00Z',
        label: 'Incoming request captured',
        actor: 'system',
      },
      {
        at: '2026-03-31T08:20:00Z',
        label: 'RFQ created',
        actor: 'Sales Manager',
      },
    ],
  },
  {
    rfq: {
      id: 'ff100002-0000-0000-0000-000000000001',
      rfqNo: 'RFQ-2026-0002',
      status: 'quoted',
      requesterCompanyId: 'aa000003-0000-0000-0000-000000000001',
      requesterContactId: null,
      requesterCompanyName: 'Harbor Contracting',
      requesterContactName: 'Nina Azarov',
      responsibleUser: 'Purchaser',
      assignedPurchaser: 'Purchaser',
      receivedAt: '2026-03-31T10:10:00Z',
      targetResponseAt: '2026-04-02T12:00:00Z',
      incotermCode: null,
      incotermPlace: null,
      linesCount: 1,
      dealerCompanyName: null,
      endCustomerCompanyName: null,
      sourceThreadId: 'dd000002-0000-0000-0000-000000000001',
      notes:
        'Compare Rhine and Harbor Contracting sourcing options before pricing.',
      nextAction: 'Follow customer response on the already issued quotation.',
    },
    lines: [
      {
        id: 'ff100002-0001-0000-0000-000000000001',
        requestedText: 'Northstar Cut Disc 125mm private label pack',
        productId: 'ff700003-0000-0000-0000-000000000001',
        productName: 'Northstar Cut Disc 125mm',
        quantity: 800,
        uom: 'pcs',
        targetPrice: 'USD 0.80',
        requestedDueDate: '2026-04-04',
      },
    ],
    sourceThread: {
      id: 'dd000002-0000-0000-0000-000000000001',
      subject: 'Request for consumable discs',
      sourceType: 'whatsapp',
    },
    sourceCapture: null,
    linkedQuotations: [
      {
        id: 'ff600002-0000-0000-0000-000000000001',
        quotationNo: 'QT-2026-0002',
        status: 'sent',
        currentRevisionNo: 2,
      },
    ],
    timeline: [
      {
        at: '2026-03-31T10:05:00Z',
        label: 'Incoming request captured',
        actor: 'system',
      },
      {
        at: '2026-03-31T10:12:00Z',
        label: 'RFQ created',
        actor: 'Sales Manager',
      },
      {
        at: '2026-03-31T10:30:00Z',
        label: 'Moved to sourcing',
        actor: 'Purchaser',
      },
      {
        at: '2026-04-01T08:40:00Z',
        label: 'Quotation QT-2026-0002 linked',
        actor: 'Sales Manager',
      },
    ],
  },
];

export function cloneDefaultRfqs(): RfqRecord[] {
  return structuredClone(DEFAULT_RFQS);
}
