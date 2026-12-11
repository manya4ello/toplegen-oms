/** @jest-environment jsdom */
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse } from '@/test-support/dom-shims.test';
import { SupplierPriceScheduleEditor, SupplierTierSummary } from './supplier-price-schedule';

jest.mock('./providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
const tiers = [{ fromQuantity: '1', unitPrice: '12.5' }, { fromQuantity: '20', unitPrice: '11' }];
const schedule = { mode: 'all_units' as const, tiers };
const basis = { schedule, appliedTier: tiers[0]!, nextTier: tiers[1]!, quantity: '19', lineTotal: '237.5' };
const original = global.fetch;
afterEach(() => { global.fetch = original; });

it('warns at a changed threshold, fetches the proposed quantity only on click, and keeps the recorded amount visible', async () => {
  const fetcher = jest.fn().mockResolvedValue(jsonResponse({ lineTotal: '220' }));
  global.fetch = fetcher;
  const view = render(<SupplierTierSummary basis={basis} currency="USD" proposedQuantity="20" catalogChanged expiresAt="2000-01-01" />);
  expect(screen.getByText(/different tier applies/i)).toBeTruthy();
  expect(screen.getByText(/current supplier price list differs/i)).toBeTruthy();
  expect(screen.getByText(/terms have expired/i)).toBeTruthy();
  expect(screen.getByText('Total (19) · 237.5 USD')).toBeTruthy();
  expect(fetcher).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole('button', { name: /calculate supplier price/i }));
  await waitFor(() => expect(screen.getByRole('status').textContent).toContain('220 USD'));
  expect(JSON.parse(fetcher.mock.calls[0]![1].body)).toEqual({ schedule, quantity: '20' });
  view.rerender(<SupplierTierSummary basis={basis} currency="USD" proposedQuantity="21" />);
  expect(screen.queryByRole('status')).toBeNull();
  expect(screen.getByText('Total (19) · 237.5 USD')).toBeTruthy();
});

it('requires the operator to select the pricing method and retains entered thresholds when switching methods', async () => {
  const onChange = jest.fn();
  const view = render(<SupplierPriceScheduleEditor value={null} firstPrice="12.5" onChange={onChange} />);
  expect((screen.getByRole('combobox') as HTMLSelectElement).value).toBe('');
  await userEvent.selectOptions(screen.getByRole('combobox'), 'all_units');
  expect(onChange).toHaveBeenLastCalledWith({ mode: 'all_units', tiers: [tiers[0]] });
  view.rerender(<SupplierPriceScheduleEditor value={schedule} firstPrice="12.5" onChange={onChange} />);
  await userEvent.selectOptions(screen.getByRole('combobox'), 'graduated');
  expect(onChange).toHaveBeenLastCalledWith({ mode: 'graduated', tiers });
});
