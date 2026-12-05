/** @jest-environment jsdom */
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims } from '@/test-support/dom-shims.test';
import { apiFetch } from '@/lib/api';
import type { ClaimReceiptOptions, ClaimStockReceipt, ClaimWorkspace } from '@/lib/domain';
import { ClaimReturnEvidence, ClaimReturnReceipt } from './claim-return-receipt';

const refresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: jest.fn() }));
installBrowserShims();
const request = jest.mocked(apiFetch);
const user = userEvent.setup({ delay: null });
const options: ClaimReceiptOptions = {
  sourceRequired: true,
  items: [{ claimItemId: 'line-A', remainingQuantity: 2, tracksBatch: true, tracksSerial: true, unitMatches: true, baseUomCode: 'pcs' }],
  sources: [{ claimItemId: 'line-A', sourceShipmentLineId: 'source-A', shipmentNo: 'S-49', loadRef: 'S-49-01',
    batchNumber: 'B-2', serialNumber: 'N-1', remainingQuantity: 1 }],
};
function form(updatedAt = 'version-one', data = options, id = 'claim-A') {
  const workspace = { claim: { id, updatedAt },
    items: [{ id: 'line-A', lineNo: 1, productId: 'prod-A', productName: 'Bearing', quantity: 2, uomCode: 'pcs' }],
    timeline: [] } as unknown as ClaimWorkspace;
  return <ClaimReturnReceipt workspace={workspace} actorScope="org:worker" options={data} locale="en" canReadStock />;
}
const mount = (version?: string, data?: ClaimReceiptOptions) => render(form(version, data));
const receipt: ClaimStockReceipt = { requested: true, posted: true, lines: [
  { claimItemId: 'line-A', quantity: 1, batchNumber: 'B-2', serialNumber: 'N-1', sourceShipmentLineId: 'source-A',
    movementId: 'receipt-A', movementNo: 'INV-34', outcome: 'posted' },
] };

beforeEach(() => { sessionStorage.clear(); request.mockReset(); refresh.mockClear(); });

it('replays the frozen receipt including original version and identity after losing the response and reloading', async () => {
  const first = mount();
  await user.click(screen.getByRole('button', { name: 'Record a receipt' }));
  await user.selectOptions(screen.getByLabelText('Claim line'), 'line-A');
  const source = screen.getByRole('option', { name: /S-49-01/ });
  await user.selectOptions(screen.getByLabelText('Dispatched item'), source);
  expect((screen.getByLabelText('Serial number') as HTMLInputElement).readOnly).toBe(true);
  await user.type(screen.getByLabelText(/^Quantity/), '1');
  request.mockRejectedValueOnce(new Error('transport'));
  await user.click(screen.getByRole('button', { name: 'Receive into quarantine' }));
  await screen.findByRole('button', { name: 'Retry the same request' });
  expect(request).toHaveBeenCalledTimes(1);
  const [path, init] = request.mock.calls[0]!;
  expect(path).toBe('/claims/claim-A/receipts');
  expect(init?.headers).toEqual({ 'Idempotency-Key': expect.any(String) });
  expect(JSON.parse(String(init?.body))).toEqual({ expectedUpdatedAt: 'version-one',
    lines: [{ claimItemId: 'line-A', sourceShipmentLineId: 'source-A', batchNumber: 'B-2', serialNumber: 'N-1', quantity: 1 }] });
  first.unmount();

  mount('version-two', { sourceRequired: true, items: [], sources: [] });
  request.mockResolvedValueOnce({ timeline: [{ inventoryReturn: receipt }] });
  await user.click(await screen.findByRole('button', { name: 'Retry the same request' }));
  expect(request.mock.calls[1]).toEqual([path, init]);
  expect((await screen.findByRole('link', { name: 'INV-34' })).getAttribute('href')).toBe('/app/inventory-movements/receipt-A');
  expect(sessionStorage.length).toBe(0);
});

it('renders no-product evidence without inferring a stock movement', () => {
  render(<ClaimReturnEvidence items={[]} locale="en" canReadStock receipt={{ requested: true, posted: false,
    lines: [{ ...receipt.lines[0]!, movementId: null, movementNo: null, outcome: 'not_posted', reason: 'no_product' }] }} />);
  expect(screen.getByText('Product not linked')).toBeTruthy();
  expect(screen.queryByRole('link')).toBeNull();
});

it('never carries a pending receipt to a different claim in the same component', async () => {
  const firstKey = 'warehouse-command:org:worker:/claims/claim-A/receipts';
  sessionStorage.setItem(firstKey, JSON.stringify({ key: 'first-key', body: '{"expectedUpdatedAt":"first","lines":[]}' }));
  const view = mount();
  await screen.findByRole('button', { name: 'Retry the same request' });
  view.rerender(form('v2', options, 'claim-B'));
  expect(screen.queryByRole('button', { name: 'Retry the same request' })).toBeNull();
  expect((screen.getByRole('button', { name: 'Record a receipt' }) as HTMLButtonElement).disabled).toBe(false);
  expect(sessionStorage.getItem(firstKey)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
});

it('keeps a late response from a previous claim out of the active claim and its retry marker', async () => {
  const keyA = 'warehouse-command:org:worker:/claims/claim-A/receipts';
  const keyB = 'warehouse-command:org:worker:/claims/claim-B/receipts';
  const frozen = JSON.stringify({ key: 'second-key', body: '{"expectedUpdatedAt":"v2","lines":[]}' });
  sessionStorage.setItem(keyA, JSON.stringify({ key: 'first-key', body: '{"expectedUpdatedAt":"v1","lines":[]}' }));
  sessionStorage.setItem(keyB, frozen);
  let complete!: (value: unknown) => void;
  request.mockImplementationOnce(() => new Promise(resolve => { complete = resolve; }));
  const view = mount();
  await user.click(await screen.findByRole('button', { name: 'Retry the same request' }));
  view.rerender(form('v2', options, 'claim-B'));
  await act(async () => { complete({ timeline: [{ inventoryReturn: receipt }] }); });
  expect(screen.queryByRole('link', { name: 'INV-34' })).toBeNull();
  expect(screen.getByRole('button', { name: 'Retry the same request' })).toBeTruthy();
  expect(sessionStorage.getItem(keyA)).toBeNull();
  expect(sessionStorage.getItem(keyB)).toBe(frozen);
  expect(refresh).not.toHaveBeenCalled();
});

it('allows a corrupt recovery marker to be cleared after checking the ledger without posting stock', async () => {
  sessionStorage.setItem('warehouse-command:org:worker:/claims/claim-A/receipts', 'broken');
  mount();
  expect(await screen.findByRole('link', { name: 'Movement ledger' })).toBeTruthy();
  await user.click(screen.getByRole('button', { name: /I checked the movements/ }));
  expect(sessionStorage.length).toBe(0);
  expect(request).not.toHaveBeenCalled();
  expect((screen.getByRole('button', { name: 'Record a receipt' }) as HTMLButtonElement).disabled).toBe(false);
});

it('names mismatched units and disables that claim line', async () => {
  mount('v', { ...options, items: [{ ...options.items[0]!, unitMatches: false, baseUomCode: 'kg' }] });
  await user.click(screen.getByRole('button', { name: 'Record a receipt' }));
  expect((screen.getByRole('option', { name: /Claim and warehouse units differ/ }) as HTMLOptionElement).disabled).toBe(true);
});
