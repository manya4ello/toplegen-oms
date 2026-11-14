import type { Dict } from '@/lib/i18n';

export type NavGroupKey = keyof Dict['nav']['groups'];
export type NavLabelKey = keyof Dict['nav']['items'];
export type NavRouteLabelKey =
  | NavLabelKey
  | 'pages.dashboard.eyebrow'
  | 'pages.contracts.detailsTitle';

export type NavIconName =
  | 'work'
  | 'alerts'
  | 'tasks'
  | 'inbox'
  | 'doc'
  | 'docs'
  | 'invoice'
  | 'cube'
  | 'alert'
  | 'trial'
  | 'building'
  | 'catalog'
  | 'tag'
  | 'money'
  | 'move'
  | 'chart'
  | 'shield'
  | 'user'
  | 'key'
  | 'bell'
  | 'ticket'
  | 'wiki'
  | 'settings'
  | 'fx'
  | 'vat'
  | 'storage'
  | 'ai'
  | 'brush'
  | 'users'
  | 'plug'
  | 'panel'
  | 'collapse'
  | 'expand';

export interface NavRoute {
  href: string;
  labelKey: NavRouteLabelKey;
  icon: NavIconName;
  requiredPermission?: string;
  hiddenFromNav?: boolean;
  exactMatchOnly?: boolean;
}

export interface NavRouteGroup {
  key: NavGroupKey;
  items: readonly NavRoute[];
}

/**
 * Single source for both the sidebar links and the persistent screen name.
 * Hidden routes are title-only paths that intentionally have no sidebar link.
 */
export const NAV_ROUTE_GROUPS: readonly NavRouteGroup[] = [
  {
    key: 'workspace',
    items: [
      { href: '/app', labelKey: 'pages.dashboard.eyebrow', icon: 'tasks', hiddenFromNav: true, exactMatchOnly: true },
      { href: '/app/setup', labelKey: 'setup', icon: 'settings', hiddenFromNav: true },
      { href: '/app/my-clients', labelKey: 'myClients', icon: 'users', hiddenFromNav: true },
      { href: '/app/my-tasks', labelKey: 'myTasks', icon: 'tasks', hiddenFromNav: true },
      { href: '/app/alerts', labelKey: 'alerts', icon: 'alerts' },
      { href: '/app/my-work', labelKey: 'myTasks', icon: 'tasks' },
    ],
  },
  {
    key: 'sales',
    items: [
      { href: '/app/inbox', labelKey: 'inbox', icon: 'inbox' },
      { href: '/app/inbox/manual', labelKey: 'manualIntake', icon: 'doc' },
      { href: '/app/rfqs', labelKey: 'rfqs', icon: 'doc' },
      { href: '/app/quotations', labelKey: 'quotations', icon: 'docs' },
      { href: '/app/sales-orders', labelKey: 'salesOrders', icon: 'invoice' },
      { href: '/app/returns', labelKey: 'returns', icon: 'move' },
      { href: '/app/claims', labelKey: 'claims', icon: 'alert' },
      { href: '/app/trials', labelKey: 'trials', icon: 'trial' },
    ],
  },
  {
    key: 'procurement',
    items: [
      { href: '/app/procurement', labelKey: 'procurement', icon: 'chart' },
      { href: '/app/supplier-rfqs', labelKey: 'supplierRfqs', icon: 'doc' },
      { href: '/app/purchase-orders', labelKey: 'purchaseOrders', icon: 'invoice' },
      { href: '/app/trade-records', labelKey: 'directTrades', icon: 'docs' },
      { href: '/app/shipments', labelKey: 'shipments', icon: 'cube' },
    ],
  },
  {
    key: 'catalog',
    items: [
      { href: '/app/companies', labelKey: 'companies', icon: 'building' },
      { href: '/app/contracts', labelKey: 'pages.contracts.detailsTitle', icon: 'doc', hiddenFromNav: true },
      { href: '/app/products', labelKey: 'products', icon: 'catalog' },
      { href: '/app/price-lists', labelKey: 'priceLists', icon: 'tag' },
    ],
  },
  {
    key: 'finance',
    items: [
      { href: '/app/balances', labelKey: 'balances', icon: 'money' },
      { href: '/app/inventory-movements', labelKey: 'inventory', icon: 'move' },
      { href: '/app/documents', labelKey: 'documents', icon: 'doc' },
      { href: '/app/reports', labelKey: 'reports', icon: 'chart' },
      { href: '/app/reports/intake-control', labelKey: 'intakeControl', icon: 'panel', requiredPermission: 'tasks.oversee' },
    ],
  },
  {
    key: 'compliance',
    items: [
      { href: '/app/compliance/dsar', labelKey: 'dsar', icon: 'shield', requiredPermission: 'compliance.manage' },
      { href: '/app/compliance/erasure', labelKey: 'erasure', icon: 'shield', requiredPermission: 'compliance.manage' },
      { href: '/app/compliance/incidents', labelKey: 'incidents', icon: 'alert', requiredPermission: 'compliance.manage' },
      { href: '/app/compliance/retention', labelKey: 'retention', icon: 'shield', requiredPermission: 'compliance.manage' },
    ],
  },
  {
    key: 'settings',
    items: [
      { href: '/app/settings/profile', labelKey: 'myProfile', icon: 'user' },
      { href: '/app/settings/api-tokens', labelKey: 'apiTokens', icon: 'key' },
      { href: '/app/settings/notifications', labelKey: 'myNotifications', icon: 'bell' },
      { href: '/app/support', labelKey: 'support', icon: 'ticket' },
      { href: '/app/wiki', labelKey: 'wiki', icon: 'wiki' },
      { href: '/app/help/manual', labelKey: 'helpManual', icon: 'doc', hiddenFromNav: true },
      { href: '/app/roles', labelKey: 'rolesAdmin', icon: 'users', hiddenFromNav: true },
      { href: '/app/users', labelKey: 'users', icon: 'users', hiddenFromNav: true },
      { href: '/app/settings/email', labelKey: 'emailSettings', icon: 'inbox', hiddenFromNav: true },
      { href: '/app/settings/icount', labelKey: 'integrations', icon: 'plug', hiddenFromNav: true },
      { href: '/app/settings/qb-export', labelKey: 'integrations', icon: 'docs', hiddenFromNav: true },
      { href: '/app/settings/messenger', labelKey: 'integrations', icon: 'plug', hiddenFromNav: true },
      { href: '/app/settings/company', labelKey: 'company', icon: 'settings', requiredPermission: 'settings.manage' },
      { href: '/app/settings/users', labelKey: 'users', icon: 'users', requiredPermission: 'settings.manage' },
      { href: '/app/settings/service-accounts', labelKey: 'serviceAccounts', icon: 'key', requiredPermission: 'users.manage' },
      { href: '/app/settings/integrations', labelKey: 'integrations', icon: 'plug', requiredPermission: 'settings.manage' },
      { href: '/app/settings/ai', labelKey: 'ai', icon: 'ai', requiredPermission: 'settings.manage' },
      { href: '/app/settings/document-branding', labelKey: 'documentBranding', icon: 'brush', requiredPermission: 'settings.manage' },
      { href: '/app/settings/pricing', labelKey: 'pricing', icon: 'money', requiredPermission: 'settings.manage' },
      { href: '/app/settings/vat', labelKey: 'vat', icon: 'vat', requiredPermission: 'settings.manage' },
      { href: '/app/settings/currencies', labelKey: 'currencyRates', icon: 'fx', requiredPermission: 'settings.manage' },
      { href: '/app/settings/approval-rules', labelKey: 'approvalRules', icon: 'shield', requiredPermission: 'settings.manage' },
      { href: '/app/settings/roles', labelKey: 'rolesAdmin', icon: 'users', requiredPermission: 'settings.manage' },
      { href: '/app/reference-data', labelKey: 'referenceData', icon: 'catalog', requiredPermission: 'settings.manage' },
      { href: '/app/document-templates', labelKey: 'documentTemplates', icon: 'docs', requiredPermission: 'settings.manage' },
      { href: '/app/settings/migration', labelKey: 'migrationTool', icon: 'move', requiredPermission: 'settings.manage' },
      { href: '/app/audit', labelKey: 'auditLog', icon: 'shield', requiredPermission: 'settings.manage' },
      { href: '/app/settings/wiki', labelKey: 'wikiSettings', icon: 'wiki', requiredPermission: 'settings.manage' },
      { href: '/app/settings/storage', labelKey: 'storage', icon: 'storage', requiredPermission: 'settings.manage' },
    ],
  },
] as const satisfies readonly NavRouteGroup[];

export function navGroupsForPermissions(
  userPermissions: readonly string[] = [],
): { key: NavGroupKey; items: NavRoute[] }[] {
  const permissions = new Set(userPermissions);

  return NAV_ROUTE_GROUPS.map((group) => ({
    key: group.key,
    items: group.items.filter(
      (item) =>
        !item.hiddenFromNav &&
        (!item.requiredPermission || permissions.has(item.requiredPermission)),
    ),
  })).filter((group) => group.items.length > 0);
}

export function screenTitleKeyFor(pathname: string): NavRouteLabelKey | null {
  const path = pathname.split(/[?#]/, 1)[0]?.replace(/\/+$/, '') || '/';
  const matches = NAV_ROUTE_GROUPS.flatMap((group) => group.items)
    .filter(
      (item) =>
        path === item.href ||
        (!item.exactMatchOnly && path.startsWith(`${item.href}/`)),
    )
    .sort((left, right) => right.href.length - left.href.length);

  return matches[0]?.labelKey ?? null;
}

export function navRouteLabel(t: Dict, labelKey: NavRouteLabelKey): string {
  if (labelKey === 'pages.dashboard.eyebrow') return t.pages.dashboard.eyebrow;
  if (labelKey === 'pages.contracts.detailsTitle') return t.pages.contracts.detailsTitle;
  return t.nav.items[labelKey];
}
