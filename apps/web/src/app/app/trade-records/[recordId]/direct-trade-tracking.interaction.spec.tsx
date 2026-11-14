/** @jest-environment jsdom */
import { render, screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import { DirectTradeDetailsForm } from './direct-trade-details-form';
import type { DirectTradeRecordItem } from '@/lib/domain';

let mockLocale: 'en' | 'ru' | 'he' = 'en';
const mockRefresh = jest.fn();
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: mockLocale }) }));
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: mockRefresh }) }));
const record = { id: 'aaaaaaaa-1111-4111-8111-111111111111', recordNo: 'TRD-SYNTHETIC',
  mode: 'direct_active', status: 'needs_follow_up', updatedAt: '2026-11-04T00:00:00.000Z',
  trackingStage: null, expectedArrivalDate: null } as DirectTradeRecordItem;
beforeAll(installBrowserShims);
afterEach(() => { cleanup(); mockLocale = 'en'; jest.restoreAllMocks(); });
it.each([
  ['en', 'Correct details', 'Arrival into company', 'Deal stage', 'Correction reason', 'Save correction'],
  ['ru', 'Исправить реквизиты', 'Прибытие в компанию', 'Стадия сделки', 'Причина исправления', 'Сохранить исправление'],
  ['he', 'תיקון פרטים', 'הגעה לחברה', 'שלב העסקה', 'סיבת התיקון', 'שמירת התיקון'],
] as const)('edits operational tracking with a current-version audited request in %s', async (locale, open, arrival, stage, reason, save) => {
  mockLocale = locale;
  const send = jest.fn().mockResolvedValue(jsonResponse({}));
  global.fetch = send;
  render(<DirectTradeDetailsForm record={record} />);
  fireEvent.click(screen.getByRole('button', { name: open }));
  fireEvent.change(screen.getByLabelText(arrival), { target: { value: '2026-11-30' } });
  fireEvent.change(screen.getByLabelText(stage), { target: { value: 'client_confirmed' } });
  fireEvent.change(screen.getByLabelText(reason), { target: { value: 'Synthetic approved progress' } });
  fireEvent.click(screen.getByRole('button', { name: save }));
  await waitFor(() => expect(send).toHaveBeenCalledTimes(1));
  const sent = JSON.parse(send.mock.calls[0][1].body);
  expect(sent).toEqual({ expectedUpdatedAt: record.updatedAt, reason: 'Synthetic approved progress',
    details: { expectedArrivalDate: '2026-11-30', trackingStage: 'client_confirmed' } });
  expect(screen.queryByRole('option', { name: /^paid$/i })).toBeNull();
  await waitFor(() => expect(mockRefresh).toHaveBeenCalled());
});
