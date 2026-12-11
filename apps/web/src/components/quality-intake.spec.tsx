/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import { SourceRecordPicker } from './source-record-picker';
import { QualityIntake, readQualityStart } from './quality-intake';
import type { QualitySourceKind } from '@/lib/quality-action-types';

jest.mock('./providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
installBrowserShims();
const original = global.fetch;
afterEach(() => { global.fetch = original; });

it.each([
  ['claim', 'Claim', 'claims', { claimNo: 'CL-81', clientCompanyName: 'Valley' }],
  ['inventory_movement', 'Inventory movement', 'inventory-movements', { movementNo: 'MOV-81', productName: 'Valley bearing' }],
  ['support_ticket', 'Support ticket', 'support/tickets', { ticketNo: 'TKT-81', subject: 'Valley delivery' }],
] as const)('commits the selected %s identifier and supports keyboard selection', async (kind, label, path, row) => {
  const user = userEvent.setup({ delay: null });
  global.fetch = jest.fn(async () => jsonResponse({ items: [{ ...row, id: 'selected-id' }] })) as never;
  const { container } = render(<form><QualityIntake /></form>);
  fireEvent.change(screen.getByRole('combobox', { name: 'Source', exact: true }), { target: { value: kind } });
  const picker = screen.getByRole('combobox', { name: label, exact: true });
  await user.type(picker, 'Val');
  await screen.findByRole('option', { name: /Valley/ });
  await user.keyboard('{ArrowDown}{Enter}');
  expect(String(jest.mocked(global.fetch).mock.calls.at(-1)?.[0])).toContain(path + '?limit=50&q=Val');
  expect(readQualityStart(new FormData(container.querySelector('form')!))).toMatchObject({ sourceKind: kind as QualitySourceKind, reference: 'selected-id' });
});

it('loads and selects a later page of identically named Inbox messages', async () => {
  const user = userEvent.setup({ delay: null });
  const first = Array.from({ length: 50 }, (_, index) => ({ value: String(index), label: 'Identical subject', secondary: 'Sender · ' + index }));
  global.fetch = jest.fn(async (url: string) => jsonResponse(url.includes('cursor=')
    ? { items: [{ value: '50', label: 'Identical subject', secondary: 'Sender · 50' }], nextCursor: null }
    : { items: first, nextCursor: '49' })) as never;
  const selected = jest.fn();
  render(<SourceRecordPicker locale="en" label="Inbox message" value="" nextPageLabel="Load more matches" endpoint="/api/test" onChange={selected} />);
  const input = screen.getByRole('combobox', { name: 'Inbox message' });
  await user.type(input, 'Identical');
  const previous = await screen.findByRole('button', { name: /20 more/ });
  await user.click(previous);
  await user.click(screen.getByRole('button', { name: 'Load more matches' }));
  const item = await screen.findByRole('option', { name: /Sender · 50$/ });
  await user.click(item);
  expect(selected).toHaveBeenCalledWith('50', 'Identical subject');
  expect(jest.mocked(global.fetch).mock.calls.some(([url]) => String(url).includes('q=Identical&cursor=49'))).toBe(true);
});
