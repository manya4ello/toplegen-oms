/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import { Providers } from '@/components/providers';
import { BalanceView, type PortalBalanceData } from './balance/balance-view';
import { OrderDetail, type PortalOrderDetailData } from './orders/[id]/order-detail';
import { QuotationDetail, type PortalQuotationDetailData } from './quotations/[id]/quotation-detail';

jest.mock('next/navigation', () => ({
  usePathname: () => '/portal',
  useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }),
  useSearchParams: () => new URLSearchParams(),
}));
jest.mock('./orders/[id]/order-detail.module.css', () => ({}));
jest.mock('./quotations/[id]/quotation-detail.module.css', () => ({}));

const show = (screenUnderTest: React.ReactElement) => render(<Providers initialLocale="en">{screenUnderTest}</Providers>);
const ancestor = (element: HTMLElement, levels: number) => {
  let current = element;
  for (let level = 0; level < levels; level += 1) current = current.parentElement!;
  return current;
};

// Each amount below also appears, with another value, somewhere else on the same screen. A search
// of the whole page would find the wrong one, so every lookup stays inside the row or card it names.
describe('portal money is shown exactly where it belongs', () => {
  it('shows the ledger total and balance inside the payment card, whatever the order header says', () => {
    const order = {
      id: 'order', orderNo: 'SO-1', status: 'confirmed', totalAmount: '999.00', currencyCode: 'USD', promisedDate: '',
      balanceSummary: '', nextAction: '', paymentTerms: '', incoterm: '', linkedQuotationNo: '', lines: [],
      pipeline: [{ key: 'paid', label: 'Paid', state: 'pending', hint: null }], shipments: [], documents: [],
      accountManager: { name: null, email: null, phone: null },
      paymentSummary: { state: 'available', source: 'finance_ledger', total: '100.00', paid: '25.00', outstanding: '75.00', overdueDays: 0, dueDate: null, currencyCode: 'USD', sourceUpdatedAt: null },
    } as PortalOrderDetailData;
    show(<OrderDetail order={order} />);
    const card = within(ancestor(screen.getByText('Payment', { exact: true }), 2));
    expect(card.getByText('USD 100.00')).toBeTruthy();
    expect(card.getByText('USD 75.00')).toBeTruthy();
    expect(card.queryByText('USD 999.00')).toBeNull();
    expect(screen.getByText('USD 999.00')).toBeTruthy();
  });

  it('shows the amount of a recorded payment on its own row', () => {
    const data: PortalBalanceData = {
      state: 'available', reason: null, source: 'finance_ledger', generatedAt: '2026-10-15T00:00:00Z', creditLimit: null,
      summary: { aggregateState: 'unavailable', totalDebt: null, overdueDebt: null, entryCount: 1, currencyCode: null, sourceUpdatedAt: null, currencyGroups: [{ currencyCode: 'USD', totalDebt: '75.00', overdueDebt: '0.00', entryCount: 1, agingBuckets: [] }] },
      entries: [{ id: 'entry', referenceType: 'sales_order', referenceNo: 'SO-1', orderId: 'order', dueAt: '2026-10-01', ageDays: 0, originalAmount: '100.00', settledAmount: '40.00', openAmount: '60.00', currencyCode: 'USD', status: 'open', sourceUpdatedAt: '2026-10-15T00:00:00Z' }],
      payments: [{ id: 'pay', at: '2026-10-15T00:00:00Z', method: 'bank_reconciliation', reference: 'PAY-1', amount: '25.00', appliedTo: 'SO-1', currencyCode: 'USD', evidenceDocumentNo: null }],
    };
    show(<BalanceView data={data} />);
    const row = within(ancestor(screen.getByText(/bank_reconciliation/), 2));
    // This screen formats amounts for the machine's language, so the decimal mark may be either.
    expect(row.getByText(/^USD 25[.,]00$/)).toBeTruthy();
  });

  it('shows quantity with its unit, unit price and line total on the quotation row of that item', () => {
    const quotation = {
      id: 'q', quotationNo: 'QT-1', status: 'sent', currencyCode: 'USD', totalAmount: 'USD 62.50', validUntil: '', responsibleUser: '', customerMessage: null, createdAt: '2026-10-15T00:00:00Z', incoterm: '', paymentTerms: '', canAct: false, notOfferedLines: [],
      lines: [
        { requestedText: 'Synthetic cutter', quantity: 2, uom: 'pcs', unitPrice: '12.50', lineTotal: '25.00' },
        { requestedText: 'Synthetic insert', quantity: 3, uom: 'box', unitPrice: '12.50', lineTotal: '37.50' },
      ],
    } as PortalQuotationDetailData;
    show(<QuotationDetail quotation={quotation} />);
    const region = within(screen.getByRole('region', { name: 'Priced items' }));
    const row = within(region.getByText('Synthetic cutter').parentElement!);
    expect(row.getByText('2 pcs')).toBeTruthy();
    expect(row.getByText('12.50')).toBeTruthy();
    expect(row.getByText('25.00')).toBeTruthy();
    expect(within(region.getByText('Synthetic insert').parentElement!).getByText('3 box')).toBeTruthy();
  });
});
