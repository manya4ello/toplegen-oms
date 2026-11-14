import { renderToStaticMarkup } from 'react-dom/server';
import type { BalanceEntryListItem } from '@/lib/domain';
import { BalanceEntryStatusForm } from './balance-entry-status-form';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

it('shows the cancelled obligation without balance mutation controls', () => {
  const entry: BalanceEntryListItem = {
    id: 'balance-1',
    companyId: 'company-1',
    companyName: 'Supplier',
    kind: 'payable',
    referenceType: 'purchase_order',
    referenceNo: 'PO-1',
    currencyCode: 'USD',
    amount: '0.00',
    originalAmount: '100.00',
    openAmount: '0.00',
    settledAmount: '0.00',
    dueDate: '2026-11-07',
    status: 'cancelled',
    note: '',
    followUpOwner: null,
    followUpPriority: null,
    nextFollowUpAt: null,
    reconciliationState: 'resolved',
    resolutionOutcome: null,
    resolutionReason: null,
    resolutionDocumentId: null,
    resolutionDocumentNo: null,
    resolutionDocuments: [],
    matchingCandidates: [],
    reconciliationFlags: [],
    recommendedNextAction: '',
    decisionSummary: '',
    lastActionAt: null,
    lastActionBy: null,
    reconciliationHistory: [],
  };

  const html = renderToStaticMarkup(<BalanceEntryStatusForm entry={entry} />);

  expect(html).toContain('Obligation cancelled');
  expect(html).not.toContain('<button');
  expect(html).not.toContain('<select');
});
