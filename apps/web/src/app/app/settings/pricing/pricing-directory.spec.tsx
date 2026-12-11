/** @jest-environment jsdom */
import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { jsonResponse as json } from '@/test-support/dom-shims.test';
import { PricingManager } from './pricing-manager';
import { PricingTiersPanel } from './pricing-tiers-panel';

jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

it('uses canonical calculator selections and saves the chosen brand on the requested tier', async () => {
  const original = global.fetch;
  const fetcher = jest.fn(async (path: string, init?: RequestInit) => {
    if (path.includes('/reference-data/bootstrap')) return json({
      manufacturers: ['Fixture Maker'], categories: [{ id: 'category-1', code: 'QA', name: 'Fixture Category' }], brands: ['Fixture Brand'],
    });
    if (path.includes('/companies?')) return json({ items: [{ id: 'company-1', displayName: 'Fixture Buyer' }] });
    if (path.endsWith('/contours')) return json({ contours: [{ code: 'client', name: 'Client', tiers: [{ id: 'tier-1', name: 'Wholesale' }] }] });
    if (path.endsWith('/margin-floors')) return json({ global: null, suppliers: [] });
    if (path.endsWith('/brand-discounts')) return json({ items: [] });
    if (path.endsWith('/pricing/calculate') && init?.method === 'POST') return json({ ok: false, message: 'Fixture calculation received' });
    throw new Error('Unexpected request ' + path);
  });
  global.fetch = fetcher as never;
  const user = userEvent.setup({ delay: null });
  async function pick(field: string, expected: string) {
    await user.type(screen.getByRole('combobox', { name: field }), 'Fixture');
    await screen.findByRole('option', { name: new RegExp(expected) });
    await user.keyboard('{ArrowDown}{Enter}');
  }
  try {
    render(<><PricingManager workspace={{ rules: [], globalRule: null }} /><PricingTiersPanel /></>);
    await user.type(screen.getByLabelText('Cost price *'), '20');
    await pick('Manufacturer', 'Fixture Maker');
    await pick('Category', 'Fixture Category');
    await pick('Client company', 'Fixture Buyer');
    await user.click(screen.getByRole('button', { name: 'Calculate' }));
    await screen.findByText('Fixture calculation received');
    const calculated = fetcher.mock.calls.find(([path]) => path.endsWith('/pricing/calculate'));
    expect(JSON.parse(String(calculated?.[1]?.body))).toEqual({
      costPrice: 20, manufacturerName: 'Fixture Maker', categoryName: 'Fixture Category', clientCompanyId: 'company-1',
    });
    const brand = screen.getByRole('combobox', { name: 'Brand (empty=all)' });
    const section = within(brand.closest('article')!);
    await user.selectOptions(section.getByRole('option', { name: /Wholesale/ }).parentElement!, 'tier-1');
    await pick('Brand (empty=all)', 'Fixture Brand');
    await user.type(section.getByPlaceholderText('%'), '13');
    await user.click(section.getByRole('button', { name: 'Save' }));
    await screen.findByText('Discount saved');
    const discount = fetcher.mock.calls.find(([path, init]) => path.endsWith('/brand-discounts') && init?.method === 'PUT');
    expect(JSON.parse(String(discount?.[1]?.body))).toEqual({ tierId: 'tier-1', brandName: 'Fixture Brand', discountPct: 13 });
  } finally {
    global.fetch = original;
  }
});
