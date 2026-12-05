/** @jest-environment jsdom */
import { randomUUID } from 'node:crypto';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LandedCostSection } from './landed-cost-section';

it('retries the same decimal-comma entry with the same operation key after a lost response', async () => {
  const originalFetch = global.fetch;
  const summary = { entries: [], perLineSummary: [], distributionWarnings: [], totalLandedCost: '0.00' };
  const fetchMock = jest.fn()
    .mockResolvedValueOnce({ ok: true, json: async () => summary })
    .mockRejectedValueOnce(new TypeError('Connection lost'))
    .mockResolvedValueOnce({ ok: true })
    .mockResolvedValueOnce({ ok: true, json: async () => summary });
  const originalUuid = Object.getOwnPropertyDescriptor(crypto, 'randomUUID');
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: randomUUID });
  global.fetch = fetchMock;
  try {
    render(<LandedCostSection entityType="shipment" entityId="shipment-1" entityNo="S-1" token="test" canManage />);
    fireEvent.click(screen.getByRole('button', { name: 'Load' }));
    fireEvent.click(await screen.findByRole('button', { name: '+ Add entry' }));
    fireEvent.change(screen.getByPlaceholderText(/Sea freight/), { target: { value: 'Freight' } });
    fireEvent.change(screen.getByPlaceholderText('0.00'), { target: { value: '12,50' } });
    const submit = screen.getByRole('button', { name: 'Add entry' });
    fireEvent.click(submit);
    await screen.findByText(/Connection lost/);
    fireEvent.click(submit);
    await waitFor(() => expect(screen.queryByRole('button', { name: 'Add entry' })).toBeNull());
    const requests = fetchMock.mock.calls.filter(([, options]) => options.method === 'POST');
    expect(requests).toHaveLength(2);
    const first = requests[0][1];
    expect(JSON.parse(first.body).amount).toBe('12,50');
    expect(first.headers['Idempotency-Key']).toEqual(expect.any(String));
    expect(requests[1][1]).toEqual(first);
  } finally {
    global.fetch = originalFetch;
    if (originalUuid) Object.defineProperty(crypto, 'randomUUID', originalUuid);
    else Reflect.deleteProperty(crypto, 'randomUUID');
  }
});
