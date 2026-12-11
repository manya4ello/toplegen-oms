/** @jest-environment jsdom */
import { useState } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { DeliveryTermsField, DirectoryField } from './directory-field';
jest.mock('./providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

const user = userEvent.setup({ delay: null });
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

it('queries all matching company pages, distinguishes namesakes and commits the keyboard-selected ID', async () => {
  const fetcher = jest.fn(async (path: string) => {
    const url = new URL(path, 'http://localhost');
    expect(url.pathname).toBe('/api/proxy/companies');
    expect(url.searchParams.get('roles')).toBe('customer');
    if (url.searchParams.get('q') !== 'fixture') return jsonResponse({ items: [], total: 0 });
    const first = url.searchParams.get('offset') === '0';
    return jsonResponse({
      items: [
        {
          id: first ? 'company-a' : 'company-b',
          displayName: 'Fixture Machining',
          taxId: first ? 'TAX-A' : 'TAX-B',
        },
      ],
      total: 2,
    });
  });
  global.fetch = fetcher as never;
  function Form() {
    const [id, setId] = useState('');
    return (
      <>
        <label htmlFor="buyer">Buyer</label>
        <DirectoryField kind="company" companyRole="customer" value={id} inputId="buyer" onChange={setId} />
        <output>{id}</output>
      </>
    );
  }
  render(<Form />);
  const input = screen.getByRole('combobox', { name: 'Buyer' });
  await user.type(input, 'fixture');
  await screen.findByRole('option', { name: /TAX-B/ });
  await user.keyboard('{ArrowDown}{ArrowDown}{Enter}');
  expect(screen.getByRole('status').textContent).toBe('company-b');
  expect((input as HTMLInputElement).value).toBe('Fixture Machining');
});

it('skips ineligible order pages before offering a shipment source', async () => {
  global.fetch = jest.fn(async (path: string) => {
    const first = new URL(path, 'http://localhost').searchParams.get('offset') === '0';
    return jsonResponse({
      items: [
        {
          id: first ? 'cancelled' : 'wanted',
          poNo: first ? 'PO-1' : 'PO-2',
          supplierCompanyName: 'Fixture',
          status: first ? 'cancelled' : 'partially_received',
        },
      ],
      total: 2,
    });
  }) as never;
  const chosen = jest.fn();
  render(<DirectoryField kind="incomingOrder" value="" label="Purchase order" onChange={chosen} />);
  await user.click(screen.getByRole('combobox', { name: 'Purchase order' }));
  await user.click(await screen.findByRole('option', { name: /PO-2/ }));
  expect(chosen).toHaveBeenCalledWith('wanted', 'PO-2', 'wanted');
  expect(screen.queryByText('PO-1')).toBeNull();
});

it('keeps historical values visible through a denied directory and distinguishes a successful empty retry', async () => {
  global.fetch = jest
    .fn()
    .mockResolvedValueOnce(jsonResponse({}, 403))
    .mockResolvedValueOnce(jsonResponse({ unitsOfMeasure: [] }));
  render(
    <>
      <DirectoryField kind="unit" value="legacy carton" label="Unit" onChange={jest.fn()} />
    </>,
  );
  const input = screen.getByRole('combobox', { name: 'Unit' });
  expect((input as HTMLInputElement).value).toBe('legacy carton');
  await user.click(input);
  await screen.findByText('Directory unavailable');
  await user.keyboard('{Tab}');
  expect((input as HTMLInputElement).value).toBe('legacy carton');
  await user.click(input);
  await screen.findByText('No matches');
  expect(screen.queryByText('Directory unavailable')).toBeNull();
});

it('joins a chosen Incoterms code and named place while retaining historical unstructured terms', async () => {
  function Form() {
    const [terms, setTerms] = useState('Historic terms');
    return (
      <>
        <DeliveryTermsField value={terms} onChange={setTerms} />
        <output>{terms}</output>
      </>
    );
  }
  render(
    <>
      <Form />
    </>,
  );
  const place = screen.getByRole('textbox', { name: 'Named place of delivery' });
  expect((place as HTMLInputElement).value).toBe('Historic terms');
  await user.selectOptions(screen.getByRole('combobox'), 'FCA');
  await user.clear(place);
  await user.type(place, 'North Yard');
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('FCA North Yard'));
});
