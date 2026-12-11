/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ComponentProps } from 'react';
import { SideNav } from './side-nav';

let mockUrl = new URL('http://localhost/app/inbox');
jest.mock('next/navigation', () => ({
  usePathname: () => mockUrl.pathname,
  useSearchParams: () => mockUrl.searchParams,
}));
jest.mock('next/link', () => ({
  __esModule: true,
  default: (props: ComponentProps<'a'>) => <a {...props} />,
}));
jest.mock('@/components/providers', () => ({
  useLocale: () => ({ locale: 'en', t: jest.requireActual('@/lib/i18n').dict.en }),
}));
jest.mock('./nav-badges', () => ({
  useNavBadges: () => ({ getBadge: () => 0 }),
}));

const section = (key: string) => document.querySelector<HTMLButtonElement>(
  'button[aria-controls="sidenav-items-' + key + '"]',
)!;
const active = () => [...document.querySelectorAll('nav a[aria-current="page"]')].map(
  link => link.getAttribute('href'),
);

beforeEach(() => {
  localStorage.clear();
  mockUrl = new URL('http://localhost/app/inbox');
});

it('opens the directly visited group only and restores other disclosures and rail width on remount', async () => {
  localStorage.setItem('sidenav.closedGroups', 'sales,catalog,settings');
  localStorage.setItem('sidenav.collapsed', '1');
  const user = userEvent.setup();
  const view = render(<SideNav />);
  expect(screen.getByRole('navigation').dataset.collapsed).toBe('true');
  expect(section('sales').getAttribute('aria-expanded')).toBe('true');
  expect(section('settings').getAttribute('aria-expanded')).toBe('false');
  expect(active()).toEqual(['/app/inbox']);

  section('catalog').focus();
  await user.keyboard('{Enter}');
  expect(section('catalog').getAttribute('aria-expanded')).toBe('true');
  await user.keyboard(' ');
  expect(section('catalog').getAttribute('aria-expanded')).toBe('false');
  await user.tab();
  expect(document.activeElement).toBe(section('finance'));
  expect(screen.queryByRole('link', { name: 'Companies' })).toBeNull();
  view.unmount();
  render(<SideNav />);
  expect(section('catalog').getAttribute('aria-expanded')).toBe('false');
  expect(section('settings').getAttribute('aria-expanded')).toBe('false');
});

it('allows manually closing the active section, and reveals it on the next nested or back navigation', async () => {
  const user = userEvent.setup();
  const view = render(<SideNav />);
  const go = (path: string) => {
    mockUrl = new URL(path, 'http://localhost');
    view.rerender(<SideNav />);
  };
  await user.click(section('sales'));
  await user.click(section('procurement'));
  view.rerender(<SideNav />);
  expect(section('sales').getAttribute('aria-expanded')).toBe('false');
  go('/app/inbox/manual');
  expect(section('sales').getAttribute('aria-expanded')).toBe('true');
  expect(active()).toEqual(['/app/inbox/manual']);
  await user.click(section('sales'));
  go('/app/companies/sample-id');
  expect(active()).toEqual(['/app/companies']);
  go('/app/inbox/manual');
  expect(section('sales').getAttribute('aria-expanded')).toBe('true');
  await user.click(section('sales'));
  go('/app/inbox/manual?filter=open');
  expect(section('sales').getAttribute('aria-expanded')).toBe('false');
  expect(section('procurement').getAttribute('aria-expanded')).toBe('false');
});

it('highlights the visible parent for related detail screens and preserves permission filtering', () => {
  mockUrl = new URL('http://localhost/app/settings/email?scope=personal');
  const view = render(<SideNav />);
  expect(active()).toEqual(['/app/settings/profile']);
  mockUrl.search = '?scope=organization';
  view.rerender(<SideNav />);
  expect(active()).toEqual([]);
  expect(screen.queryByRole('button', { name: 'Compliance' })).toBeNull();
  view.rerender(<SideNav userPermissions={['settings.manage']} />);
  expect(active()).toEqual(['/app/settings/integrations']);
  mockUrl.pathname = '/app/contracts/sample-id';
  view.rerender(<SideNav />);
  expect(active()).toEqual(['/app/companies']);
});
