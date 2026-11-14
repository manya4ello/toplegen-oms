import { renderToStaticMarkup } from 'react-dom/server';
import { dict } from '@/lib/i18n';
import { SalesOrderActions } from './sales-order-actions';

// Risk: a finished order is offered for cancellation; the server refuses it,
// so the button would only lead to an error.

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

jest.mock('@/components/providers', () => ({
  useLocale: () => ({ locale: 'en', t: dict.en }),
}));

const cancelLabel = dict.en.pages.salesOrderDetail.actions.cancelOrder;
const render = (status: string) =>
  renderToStaticMarkup(<SalesOrderActions orderId="so-1" status={status} promisedDate="" />);

describe('sales order cancel button', () => {
  it.each(['fulfilled', 'completed', 'closed', 'cancelled'])('is not offered on a %s order', (status) => {
    expect(render(status)).not.toContain(cancelLabel);
  });

  it('is offered on an open order', () => {
    expect(render('confirmed')).toContain(cancelLabel);
  });
});

// Only a fully delivered order can be completed (owner decision 2026-11-06).
const completeLabel = dict.en.pages.salesOrderDetail.actions.markCompleted;

describe('sales order complete button', () => {
  it.each(['confirmed', 'in_progress', 'partially_fulfilled'])('is not offered on a %s order', (status) => {
    expect(render(status)).not.toContain(completeLabel);
  });

  it('is offered on a fully delivered order', () => {
    expect(render('fulfilled')).toContain(completeLabel);
  });
});
