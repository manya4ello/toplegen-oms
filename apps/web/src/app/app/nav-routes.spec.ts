import { dict } from '@/lib/i18n';
import { navGroupsForPermissions, navRouteLabel, screenTitleKeyFor } from './nav-routes';

describe('navigation route source', () => {
  it('uses the longest route prefix for detail and nested screens', () => {
    expect(screenTitleKeyFor('/app/rfqs/0d53b0c8-5f7b-4e6f-86a8-0c752d84b7c1')).toBe('rfqs');
    expect(screenTitleKeyFor('/app/inbox/manual')).toBe('manualIntake');
    expect(screenTitleKeyFor('/app/settings/email/gmail')).toBe('emailSettings');
    expect(screenTitleKeyFor('/app/rfqs-extra')).toBeNull();
  });

  it('covers title-only app routes without adding them to the sidebar', () => {
    expect(screenTitleKeyFor('/app/')).toBe('pages.dashboard.eyebrow');
    expect(screenTitleKeyFor('/app/contracts/contract-id')).toBe('pages.contracts.detailsTitle');
    expect(screenTitleKeyFor('/app/help/manual?locale=he')).toBe('helpManual');
    expect(screenTitleKeyFor('/app/my-clients')).toBe('myClients');

    const links = navGroupsForPermissions().flatMap((group) => group.items.map((item) => item.href));
    expect(links).not.toContain('/app/contracts');
    expect(links).not.toContain('/app/help/manual');
    expect(links).not.toContain('/app/my-clients');
  });

  it('keeps sidebar permissions while screen labels remain resolvable', () => {
    const regularLinks = navGroupsForPermissions().flatMap((group) => group.items.map((item) => item.href));
    const elevatedGroups = navGroupsForPermissions([
      'compliance.manage',
      'settings.manage',
      'tasks.oversee',
    ]);
    const elevatedLinks = elevatedGroups.flatMap((group) => group.items.map((item) => item.href));

    expect(regularLinks).not.toContain('/app/compliance/dsar');
    expect(regularLinks).not.toContain('/app/reports/intake-control');
    expect(regularLinks).not.toContain('/app/settings/ai');
    expect(elevatedLinks).toContain('/app/compliance/dsar');
    expect(elevatedLinks).toContain('/app/reports/intake-control');
    expect(elevatedLinks).toContain('/app/settings/ai');
    expect(screenTitleKeyFor('/app/compliance/dsar')).toBe('dsar');
  });

  it('resolves route label keys from all supported locale dictionaries', () => {
    expect(navRouteLabel(dict.ru, 'helpManual')).toBe('Руководство пользователя');
    expect(navRouteLabel(dict.en, 'helpManual')).toBe('User manual');
    expect(navRouteLabel(dict.he, 'myClients')).toBe('הלקוחות שלי');
    expect(navRouteLabel(dict.he, 'pages.contracts.detailsTitle')).toBe('חוזה');
  });
});

it.each([['balances.write', 'companies.read'], ['sales_order.read', 'sales_order.manage']])('keeps native Documents discovery for publication roles without dashboard access: %s', (...permissions) => {
  expect(navGroupsForPermissions(permissions).flatMap(group => group.items.map(item => item.href))).toContain('/app/documents');
});
