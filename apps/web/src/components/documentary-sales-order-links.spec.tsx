/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DocumentaryOrderLink, DocumentaryRelatedOrders } from './documentary-sales-order-links';
import { requestIntake } from '@/lib/external-intake-request';
import { randomUUID } from 'node:crypto';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
jest.mock('@/lib/external-intake-request', () => ({ requestIntake: jest.fn(), RequestError: class extends Error {} }));

const request = jest.mocked(requestIntake);
const first = { revision: 0, rfq: null, quotation: null, canEdit: true, customerBound: true, history: [] };

beforeEach(() => {
  request.mockReset();
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: randomUUID });
});

it('requires selecting a candidate and recording a reason before saving', async () => {
  request.mockResolvedValueOnce(first)
    .mockResolvedValueOnce([{ rfqId: 'rfq-1', rfqNo: 'RFQ-1', quotationId: 'quote-1', quotationNo: 'QT-1', eligible: true }])
    .mockResolvedValueOnce({ ...first, revision: 1, rfq: { id: 'rfq-1', rfqNo: 'RFQ-1' }, quotation: { id: 'quote-1', quotationNo: 'QT-1' } });
  render(<DocumentaryOrderLink id="order-1" />);
  fireEvent.change(await screen.findByLabelText('RFQ or quotation number'), { target: { value: 'QT-1' } });
  fireEvent.click(screen.getByRole('button', { name: 'Find document' }));
  fireEvent.click(await screen.findByRole('radio', { name: 'RFQ-1 · QT-1' }));
  expect((screen.getByRole('button', { name: 'Attach' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Reason'), { target: { value: 'Matched the source PO' } });
  fireEvent.click(screen.getByRole('button', { name: 'Attach' }));
  expect((await screen.findByRole('link', { name: 'QT-1' })).getAttribute('href')).toBe('/app/quotations/quote-1');
  expect(request).toHaveBeenLastCalledWith('sales-orders/order-1/documentary-link', expect.objectContaining({
    method: 'PATCH',
    headers: expect.objectContaining({ 'Idempotency-Key': expect.any(String) }),
    body: JSON.stringify({ expectedRevision: 0, reason: 'Matched the source PO', rfqId: 'rfq-1', quotationId: 'quote-1' }),
  }));
});

it('shows the reverse order link and preserves the pending-buyer boundary', async () => {
  request.mockResolvedValueOnce({ ...first, customerBound: false })
    .mockResolvedValueOnce({ items: [{ id: 'order-1', orderNo: 'SO-1' }] });
  render(<><DocumentaryOrderLink id="order-1" /><DocumentaryRelatedOrders kind="rfqs" id="rfq-1" /></>);
  expect((await screen.findByRole('link', { name: 'SO-1' })).getAttribute('href')).toBe('/app/sales-orders/order-1');
  await waitFor(() => expect(screen.getByText('Verify the customer before attaching a document.')).toBeTruthy());
  expect(screen.queryByRole('button', { name: 'Attach' })).toBeNull();
});
