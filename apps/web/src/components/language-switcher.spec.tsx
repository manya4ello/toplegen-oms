/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from './providers';
import { LanguageSwitcher } from './language-switcher';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => mockRefresh() }) }));

beforeEach(() => localStorage.clear());
afterEach(() => mockRefresh.mockReset());

describe.each(['login', 'workspace'] as const)('%s language switcher', variant => {
  const radios = () => screen.getAllByRole('radio');
  const checked = () => radios().map(radio => radio.getAttribute('aria-checked'));
  const open = () => render(<Providers initialLocale="en"><LanguageSwitcher variant={variant} /></Providers>);

  it('offers Russian, English and Hebrew and marks the current one', () => {
    open();
    expect(radios().map(radio => radio.textContent)).toEqual(['RU', 'EN', 'עב']);
    expect(checked()).toEqual(['false', 'true', 'false']);
    expect(screen.getByRole('radiogroup', { name: 'Language' })).toBeTruthy();
  });

  it('switches to the language that was clicked', async () => {
    open();
    await userEvent.click(screen.getByRole('radio', { name: 'עב' }));
    expect(checked()).toEqual(['false', 'false', 'true']);
    expect(document.documentElement.lang).toBe('he');
    await userEvent.click(screen.getByRole('radio', { name: 'RU' }));
    expect(checked()).toEqual(['true', 'false', 'false']);
    expect(document.documentElement.lang).toBe('ru');
    expect(mockRefresh).toHaveBeenCalledTimes(2);
  });
});
