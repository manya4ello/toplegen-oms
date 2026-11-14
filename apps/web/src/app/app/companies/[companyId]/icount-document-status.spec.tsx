/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import type { ExternalDocument } from '@/lib/domain';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { CompanyICountSyncStatus, ICountDocumentSourceStatus } from './icount-document-status';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
const document: ExternalDocument = { id: 'd1', docType: 'tax_invoice', docNo: '1', issuedAt: '2025-01-01', totalAmount: '100', currencyCode: 'ILS', pdfUrl: null, provider: 'icount' };

describe('company imported-document facts', () => {
  const oldFetch = global.fetch;
  afterEach(() => { global.fetch = oldFetch; });
  it('keeps a legacy document unknown and displays a confirmed cancellation with its credit document', () => {
    const { unmount } = render(<ICountDocumentSourceStatus document={document} />);
    expect(screen.getByText('Unknown · Unknown')).toBeTruthy();
    expect(screen.queryByText(/Remaining:/)).toBeNull();
    unmount();
    render(<ICountDocumentSourceStatus document={{ ...document, status: 'cancelled', financialState: {
      cancellation: 'cancelled', payment: 'partial', remainingAmount: '60.00', paidAmount: '40.00',
      cancellationDocument: { docType: 'refund', docNo: '9' }, cancelledDocument: null,
    } }} />);
    expect(screen.getByText('Cancelled · Partially paid')).toBeTruthy();
    expect(screen.getByText('Cancellation document: 9')).toBeTruthy();
  });
  it('shows a failed integration run without claiming company completeness', async () => {
    global.fetch = jest.fn().mockResolvedValue(jsonResponse({ scope: 'integration', lastRun: { status: 'failed', startedAt: '2026-11-04T10:00:00Z' } }));
    render(<CompanyICountSyncStatus companyId="c1" />);
    expect(await screen.findByText(/Failed/)).toBeTruthy();
    expect(screen.getByText(/does not confirm complete coverage of this company/)).toBeTruthy();
  });
});
