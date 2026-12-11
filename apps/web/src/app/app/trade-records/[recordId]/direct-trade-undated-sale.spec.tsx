/** @jest-environment jsdom */
import { randomUUID } from 'node:crypto';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { jsonResponse } from '@/test-support/dom-shims.test';
import type { DirectTradeRecordItem } from '@/lib/domain';
import { DirectTradeDetailsForm } from './direct-trade-details-form';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

it('saves a historical sale amount and currency from the details form with the date left empty', async () => {
  const record = {
    id: 'undated-trade',
    recordNo: 'TRD-SYNTHETIC',
    mode: 'historical_completed',
    status: 'recorded',
    saleDate: null,
    saleTotalAmount: null,
    saleCurrencyCode: null,
    updatedAt: '2026-01-02T00:00:00.000Z',
  } as DirectTradeRecordItem;
  Object.defineProperty(crypto, 'randomUUID', { configurable: true, value: randomUUID });
  const oldFetch = globalThis.fetch;
  const save = jest.fn().mockResolvedValue({ ok: true });
  globalThis.fetch = (path, options) => path === '/api/proxy/reference-data/bootstrap'
    ? Promise.resolve(jsonResponse({ currencies: [{ code: 'ILS', name: 'Israeli new shekel' }] }))
    : save(path, options);
  try {
    render(<DirectTradeDetailsForm record={record} />);
    fireEvent.click(screen.getByRole('button', { name: 'Correct details' }));
    expect((screen.getByLabelText('Sale date') as HTMLInputElement).value).toBe('');
    fireEvent.change(screen.getByLabelText('Sale amount'), { target: { value: '0.00' } });
    fireEvent.focus(screen.getByRole('combobox', { name: 'Sale currency' }));
    fireEvent.click(await screen.findByRole('option', { name: /Israeli new shekel/ }));
    fireEvent.change(screen.getByLabelText('Correction reason'), { target: { value: 'Amount on the original' } });
    fireEvent.click(screen.getByRole('button', { name: 'Save correction' }));
    await waitFor(() => expect(save).toHaveBeenCalledTimes(1));
    const [path, options] = save.mock.calls[0]!;
    expect(path).toBe('/api/proxy/direct-trade-records/undated-trade/details');
    expect(JSON.parse(options.body)).toEqual({
      expectedUpdatedAt: record.updatedAt,
      reason: 'Amount on the original',
      details: { saleTotalAmount: '0.00', saleCurrencyCode: 'ILS' },
    });
    expect(await screen.findByText('Sale amount completed. Refreshing the record…')).toBeTruthy();
  } finally {
    globalThis.fetch = oldFetch;
  }
});
