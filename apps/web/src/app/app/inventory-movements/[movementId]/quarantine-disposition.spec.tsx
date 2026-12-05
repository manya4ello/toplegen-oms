/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims } from '@/test-support/dom-shims.test';
import { apiFetch } from '@/lib/api';
import type { InventoryMovementWorkspace } from '@/lib/domain';
import { QuarantineDisposition } from './quarantine-disposition';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: jest.fn() }));
installBrowserShims();
const request = jest.mocked(apiFetch);
const user = userEvent.setup({ delay: null });
const movement = { id: 'source-A', uom: 'pcs', batchNumber: 'Q-1', serialNumber: null } as InventoryMovementWorkspace['movement'];
const disposition = { remainingQuantity: 2, history: [{ id: 'decision-A', movementNo: 'INV-01', movementType: 'quarantine_release',
  quantity: 1, at: '2026-12-01T10:00:00Z', actor: 'Inspector', reason: 'Diameter within tolerance' }] };

beforeEach(() => { sessionStorage.clear(); request.mockReset(); });

it('lets a reader trace the inspection without presenting a write action', () => {
  render(<QuarantineDisposition movement={movement} disposition={disposition} actorScope={null} locale="en" />);
  expect(screen.getByText('Diameter within tolerance')).toBeTruthy();
  expect(screen.getByRole('link', { name: 'INV-01' }).getAttribute('href')).toBe('/app/inventory-movements/decision-A');
  expect(screen.queryByRole('button', { name: 'Record decision' })).toBeNull();
});

it('records a partial write-off only after an explicit decision and reason', async () => {
  render(<QuarantineDisposition movement={movement} disposition={disposition} actorScope="org:inspector" locale="en" />);
  const submit = screen.getByRole('button', { name: 'Record decision' }) as HTMLButtonElement;
  expect(submit.disabled).toBe(true);
  await user.selectOptions(screen.getByLabelText('Decision'), 'write_off');
  await user.type(screen.getByLabelText('Reason'), 'Fractured');
  const quantity = screen.getByLabelText(/^Quantity/);
  await user.type(quantity, '3');
  expect(submit.disabled).toBe(true);
  await user.clear(quantity);
  await user.type(quantity, '1');
  request.mockResolvedValueOnce({ id: 'new-id', movementNo: 'INV-02' });
  await user.click(submit);
  const [path, init] = request.mock.calls[0]!;
  expect(path).toBe('/inventory-movements/source-A/dispositions');
  const headers = init?.headers as Record<string, string>;
  expect(JSON.parse(String(init?.body))).toEqual({ operationId: headers['Idempotency-Key'], decision: 'write_off', quantity: 1, reason: 'Fractured' });
  expect(screen.getByRole('link', { name: 'INV-02' }).getAttribute('href')).toBe('/app/inventory-movements/new-id');
});
