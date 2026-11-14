import type { ClaimDetail, ClaimItemRecord } from './claims.types';

export interface ClaimRecord {
  claim: ClaimDetail;
  items: ClaimItemRecord[];
  timeline: Array<{ at: string; label: string; actor: string }>;
}

// Note: clientCompanyId and productId use placeholder UUIDs.
// In fallback (in-memory) mode these IDs are never validated against a DB.
export const DEFAULT_CLAIMS: ClaimRecord[] = [
  {
    claim: {
      id: 'c1a00001-0001-0001-0001-000000000001',
      claimNo: 'CLM-2026-0001',
      status: 'open',
      claimType: 'from_customer',
      causeType: 'defect',
      clientCompanyId: 'a1b2c3d4-0001-0001-0001-000000000010',
      clientCompanyName: 'Haifa Metalworks Ltd',
      responsibleUser: 'Anna K.',
      linkedOrderNo: 'SO-2026-0001',
      linkedOrderId: null,
      linkedShipmentNo: null,
      linkedShipmentId: null,
      claimAmount: '1200.00',
      currencyCode: 'USD',
      dueAt: null,
      compensationNote: null,
      replacementShipmentId: null,
      replacementShipmentNo: null,
      resolutionType: null,
      resolutionNote: null,
      resolvedAt: null,
      notes: 'Customer reports two carbide inserts arrived with visible cracks.',
      createdAt: '2026-03-25T10:00:00.000Z',
      updatedAt: '2026-03-25T10:00:00.000Z',
      isOverdue: false,
      nextAction: 'Review claim and contact customer to confirm defect scope.',
    },
    items: [
      {
        id: 'c1a00001-0001-0002-0001-000000000001',
        lineNo: 1,
        productId: 'a1b2c3d4-0001-0001-0003-000000000001',
        productName: 'Carbide Turning Insert CNMG 120408',
        quantity: 2,
        uomCode: 'pcs',
        unitPrice: '600.00',
        currencyCode: 'USD',
        notes: 'Arrived with visible cracks',
      },
    ],
    timeline: [
      {
        at: '2026-03-25T10:00:00.000Z',
        label: 'Claim CLM-2026-0001 opened. 1 item(s) from Haifa Metalworks Ltd.',
        actor: 'Anna K.',
      },
    ],
  },
  {
    claim: {
      id: 'c1a00002-0002-0002-0002-000000000002',
      claimNo: 'CLM-2026-0002',
      status: 'under_review',
      claimType: 'to_supplier',
      causeType: 'short_delivery',
      clientCompanyId: 'a1b2c3d4-0001-0001-0001-000000000020',
      clientCompanyName: 'Tel Aviv Precision Engineering',
      responsibleUser: 'Mikhail S.',
      linkedOrderNo: 'PO-2026-0001',
      linkedOrderId: null,
      linkedShipmentNo: 'SHP-2026-0001',
      linkedShipmentId: null,
      claimAmount: '840.00',
      currencyCode: 'EUR',
      dueAt: null,
      compensationNote: null,
      replacementShipmentId: null,
      replacementShipmentNo: null,
      resolutionType: null,
      resolutionNote: null,
      resolvedAt: null,
      notes: 'Received 8 units instead of 10 per PO.',
      createdAt: '2026-03-18T09:00:00.000Z',
      updatedAt: '2026-03-18T09:00:00.000Z',
      isOverdue: false,
      nextAction: 'Awaiting supplier acknowledgement of shortage.',
    },
    items: [
      {
        id: 'c1a00002-0002-0003-0001-000000000001',
        lineNo: 1,
        productId: 'a1b2c3d4-0001-0001-0003-000000000003',
        productName: 'Solid Carbide Drill 8.0mm AlTiN Coated',
        quantity: 2,
        uomCode: 'pcs',
        unitPrice: '420.00',
        currencyCode: 'EUR',
        notes: '2 units missing from shipment',
      },
    ],
    timeline: [
      {
        at: '2026-03-19T11:00:00.000Z',
        label: 'Claim moved to under_review. Shortage confirmed by warehouse count.',
        actor: 'Mikhail S.',
      },
      {
        at: '2026-03-18T09:00:00.000Z',
        label: 'Claim CLM-2026-0002 opened. 1 item(s) against Tel Aviv Precision Engineering.',
        actor: 'Mikhail S.',
      },
    ],
  },
];

export function cloneDefaultClaims(): ClaimRecord[] {
  return DEFAULT_CLAIMS.map((entry) => ({
    claim: { ...entry.claim },
    items: entry.items.map((item) => ({ ...item })),
    timeline: [...entry.timeline],
  }));
}
