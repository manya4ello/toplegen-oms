/** @jest-environment jsdom */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { SalesOrderNotes } from './sales-order-notes';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

const previous = '2026-12-08T09:00:00.000Z';
const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; });

it('lets a read-only user read the notes without showing an editor', () => {
  render(<SalesOrderNotes orderId="order-id" notes="Synthetic read-only note" updatedAt={previous} editable={false} />);
  expect(screen.getByText('Synthetic read-only note')).toBeTruthy();
  expect(screen.queryByRole('textbox', { name: 'Notes' })).toBeNull();
});

it('uses the newer revision supplied to a pristine editor for the same order', async () => {
  const current = '2026-12-08T10:00:00.000Z';
  const saved = '2026-12-08T11:00:00.000Z';
  const fetch = jest.fn(async () => ({ ok: true, json: async () => ({ notes: 'Saved note', updatedAt: saved }) }));
  global.fetch = fetch as unknown as typeof global.fetch;
  const { rerender } = render(<SalesOrderNotes orderId="order-id" notes="Original note" updatedAt={previous} editable />);
  rerender(<SalesOrderNotes orderId="order-id" notes="Original note" updatedAt={current} editable />);
  const editor = screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: 'Saved note' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Notes saved'));
  expect(fetch).toHaveBeenCalledWith('/api/proxy/sales-orders/order-id/notes', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ notes: 'Saved note', expectedUpdatedAt: current }),
  }));
  expect(editor.value).toBe('Saved note');
});

it('retains the dirty draft and original revision through a concurrent update until explicit recovery', async () => {
  const current = '2026-12-08T10:00:00.000Z';
  const saved = '2026-12-08T11:00:00.000Z';
  const fetch = jest.fn()
    .mockResolvedValueOnce({ ok: false, status: 409 })
    .mockResolvedValueOnce({ ok: true, json: async () => ({ notes: 'Reviewed replacement', updatedAt: saved }) });
  global.fetch = fetch as unknown as typeof global.fetch;
  const { rerender } = render(<SalesOrderNotes orderId="order-id" notes="Original note" updatedAt={previous} editable />);
  const editor = screen.getByRole('textbox', { name: 'Notes' }) as HTMLTextAreaElement;
  fireEvent.change(editor, { target: { value: 'Draft note' } });
  rerender(<SalesOrderNotes orderId="order-id" notes="Concurrent note" updatedAt={current} editable />);
  expect(editor.value).toBe('Draft note');
  fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
  await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('This order changed'));
  expect(editor.value).toBe('Draft note');
  expect(fetch).toHaveBeenNthCalledWith(1, '/api/proxy/sales-orders/order-id/notes', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ notes: 'Draft note', expectedUpdatedAt: previous }),
  }));

  fireEvent.click(screen.getByRole('button', { name: 'Discard draft and reload' }));
  expect(editor.value).toBe('Concurrent note');
  expect(screen.queryByRole('alert')).toBeNull();
  fireEvent.change(editor, { target: { value: 'Reviewed replacement' } });
  fireEvent.click(screen.getByRole('button', { name: 'Save notes' }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toBe('Notes saved'));
  expect(fetch).toHaveBeenNthCalledWith(2, '/api/proxy/sales-orders/order-id/notes', expect.objectContaining({
    method: 'PATCH', body: JSON.stringify({ notes: 'Reviewed replacement', expectedUpdatedAt: current }),
  }));
});
