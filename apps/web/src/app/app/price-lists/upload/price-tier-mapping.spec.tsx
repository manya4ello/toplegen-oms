/** @jest-environment jsdom */
import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import type { ColumnMapping } from '@/lib/domain';
import { PriceTierMapping, PriceTierMappingSummary, validTierMapping } from './price-tier-mapping';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));

it('requires an explicit application method and distinct columns, and shows the chosen mappings for confirmation', () => {
  function Form() {
    const [value, setValue] = useState<ColumnMapping['priceTiers']>();
    return <><PriceTierMapping value={value} onChange={setValue} />
      <button disabled={!validTierMapping(value)}>Next</button>
      {value?.mode && validTierMapping(value) && <PriceTierMappingSummary value={value} />}
    </>;
  }
  render(<Form />);
  fireEvent.change(screen.getByLabelText('Supplier price format'), { target: { value: 'rows' } });
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Pricing method'), { target: { value: 'graduated' } });
  fireEvent.change(screen.getByLabelText('Quantity column'), { target: { value: 'AA' } });
  fireEvent.change(screen.getByLabelText('Price column'), { target: { value: 'AA' } });
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(screen.getByLabelText('Price column'), { target: { value: 'AB' } });
  expect((screen.getByRole('button', { name: 'Next' }) as HTMLButtonElement).disabled).toBe(false);
  expect(screen.getByText('One row per tier and SKU · Price per band of units')).toBeTruthy();
  expect(screen.getByText('AB')).toBeTruthy();
});
