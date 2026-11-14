import type { TrialCaseDetail, TrialItemRecord } from './trials.types';

export interface TrialCaseRecord {
  trialCase: TrialCaseDetail;
  items: TrialItemRecord[];
  timeline: Array<{ at: string; label: string; actor: string }>;
}

// Note: clientCompanyId and productId use placeholder UUIDs.
// When DATABASE_BASELINE_SEED=true, ensure these match actual seeded company/product IDs,
// or run trials seed only after companies and products are seeded.
// In fallback (in-memory) mode these IDs are never validated against a DB.
export const DEFAULT_TRIAL_CASES: TrialCaseRecord[] = [
  {
    trialCase: {
      id: 'a1b2c3d4-0001-0001-0001-000000000001',
      caseNo: 'TRL-2026-0001',
      status: 'open',
      clientCompanyId: 'a1b2c3d4-0001-0001-0001-000000000010',
      clientCompanyName: 'Haifa Metalworks Ltd',
      clientContactName: 'Yossi Levi',
      responsibleUser: 'Anna K.',
      issuedAt: '2026-03-20T09:00:00.000Z',
      dueAt: '2026-04-15T00:00:00.000Z',
      reportText: null,
      reportSubmittedAt: null,
      outcomeNote: null,
      convertedToOrderId: null,
      convertedToOrderNo: null,
      notes: 'Client requested trial of carbide inserts for CNC turning centre.',
      isOverdue: false,
      nextAction: 'Await customer report by due date. Follow up if no response 3 days before deadline.',
    },
    items: [
      {
        id: 'a1b2c3d4-0001-0001-0002-000000000001',
        lineNo: 1,
        productId: 'a1b2c3d4-0001-0001-0003-000000000001',
        productName: 'Carbide Turning Insert CNMG 120408',
        quantity: 10,
        uomCode: 'pcs',
        unitPrice: '18.50',
        currencyCode: 'USD',
        notes: 'For roughing pass on steel',
      },
      {
        id: 'a1b2c3d4-0001-0001-0002-000000000002',
        lineNo: 2,
        productId: 'a1b2c3d4-0001-0001-0003-000000000002',
        productName: 'Carbide Turning Insert DNMG 150608',
        quantity: 10,
        uomCode: 'pcs',
        unitPrice: '21.00',
        currencyCode: 'USD',
        notes: 'For finishing pass',
      },
    ],
    timeline: [
      {
        at: '2026-03-20T09:00:00.000Z',
        label: 'Trial case opened. Tools issued to client.',
        actor: 'Anna K.',
      },
    ],
  },
  {
    trialCase: {
      id: 'a1b2c3d4-0002-0002-0002-000000000002',
      caseNo: 'TRL-2026-0002',
      status: 'awaiting_report',
      clientCompanyId: 'a1b2c3d4-0001-0001-0001-000000000020',
      clientCompanyName: 'Tel Aviv Precision Engineering',
      clientContactName: 'David Cohen',
      responsibleUser: 'Mikhail S.',
      issuedAt: '2026-03-05T10:00:00.000Z',
      dueAt: '2026-03-28T00:00:00.000Z',
      reportText: null,
      reportSubmittedAt: null,
      outcomeNote: null,
      convertedToOrderId: null,
      convertedToOrderNo: null,
      notes: 'Drill bits for aluminium aerospace parts. Client requested 2 week trial.',
      isOverdue: true,
      nextAction: 'Report overdue. Contact client immediately to collect feedback or arrange tool return.',
    },
    items: [
      {
        id: 'a1b2c3d4-0002-0002-0003-000000000001',
        lineNo: 1,
        productId: 'a1b2c3d4-0001-0001-0003-000000000003',
        productName: 'Solid Carbide Drill 8.0mm AlTiN Coated',
        quantity: 5,
        uomCode: 'pcs',
        unitPrice: '42.00',
        currencyCode: 'USD',
        notes: null,
      },
    ],
    timeline: [
      {
        at: '2026-03-19T14:30:00.000Z',
        label: 'Reminder sent — report due in 9 days.',
        actor: 'System',
      },
      {
        at: '2026-03-05T10:00:00.000Z',
        label: 'Trial case opened. Tools issued to client.',
        actor: 'Mikhail S.',
      },
    ],
  },
];

export function cloneDefaultTrialCases(): TrialCaseRecord[] {
  return DEFAULT_TRIAL_CASES.map((entry) => ({
    trialCase: { ...entry.trialCase },
    items: entry.items.map((item) => ({ ...item })),
    timeline: [...entry.timeline],
  }));
}
