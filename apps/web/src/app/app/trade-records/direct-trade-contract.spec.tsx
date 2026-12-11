/** @jest-environment jsdom */
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import { useState } from 'react';
import { TradeContractFields, TradeContractPanel, emptyContractChoice } from './direct-trade-contract';
import { LinkedTradeDocuments } from '../contracts/[contractId]/linked-trade-documents';
import type { DirectTradeRecordItem } from '@/lib/domain';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
const ctr = { id: 'contract', kind: 'sales', status: 'active', number: 'FRAME-40', contractNo: 'CTR-40', companyId: 'buyer' };
const shipment = { id: 's1', shipmentNo: 'SH-01', status: 'closed' };
const page = (items: unknown[], nextOffset: number | null = null) => ({ ok: true, json: async () => ({ items, nextOffset }) } as Response);
const original = global.fetch;
afterEach(() => { global.fetch = original; });

it('finds a contract beyond the first options page and adds the chosen physical shipment', async () => {
  global.fetch = jest.fn(async (url: string) => {
    if (url.includes('eligible-shipments')) return page([shipment]);
    return url.endsWith('offset=0') ? page([{ ...ctr, id: 'older', number: 'FRAME-30' }], 1) : page([ctr]);
  }) as never;
  function Form() {
    const [value, set] = useState(emptyContractChoice);
    return <><TradeContractFields locale="en" customerId="buyer" value={value} onChange={set} canReadShipments />
      <output>{JSON.stringify(value)}</output></>;
  }
  render(<Form />);
  await screen.findByRole('option', { name: /FRAME-40/ });
  fireEvent.change(screen.getByRole('combobox'), { target: { value: ctr.id } });
  fireEvent.click(await screen.findByRole('checkbox', { name: 'SH-01' }));
  expect(screen.getByRole('status').textContent).toContain('"shipmentIds":["s1"]');
});

it('appends a shipment from the saved trade using its current revision', async () => {
  const fetcher = jest.fn(async (_url: string, init?: RequestInit) => init?.method === 'PATCH' ? page([]) : page([shipment]));
  global.fetch = fetcher as never;
  const row = { id: 'trade', contract: ctr, contractShipments: [], status: 'recorded', updatedAt: '2026-12-11T00:00:00.000Z' } as unknown as DirectTradeRecordItem;
  render(<TradeContractPanel record={row} locale="en" canWrite canReadShipments />);
  expect(screen.getByRole('link', { name: /FRAME-40/ }).getAttribute('href')).toBe('/app/contracts/contract');
  fireEvent.click(await screen.findByRole('checkbox', { name: 'SH-01' }));
  fireEvent.click(screen.getByRole('button', { name: 'Link to trade' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledWith('/api/proxy/trade-contracts/trades/trade/link', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ contractId: 'contract', shipmentIds: ['s1'], expectedUpdatedAt: row.updatedAt }),
  })));
});

it('keeps earlier results when reading the next page on the contract', async () => {
  global.fetch = jest.fn(async (url: string) => url.endsWith('offset=0') ? page([shipment], 1) :
    page([{ id: 's2', shipmentNo: 'SH-02' }])) as never;
  render(<LinkedTradeDocuments contractId="contract" section="shipments" locale="en" />);
  await screen.findByRole('link', { name: 'SH-01' });
  fireEvent.click(screen.getByRole('button', { name: 'Load more' }));
  expect((await screen.findByRole('link', { name: 'SH-02' })).getAttribute('href')).toBe('/app/shipments/s2');
  expect(screen.getAllByRole('link')).toHaveLength(2);
});
