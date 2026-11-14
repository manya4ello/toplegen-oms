import { Children, isValidElement, type ReactNode } from 'react';
import { ApiError, apiFetch } from '@/lib/api';
import { dict } from '@/lib/i18n';
import CompanyDetailPage from './page';
import { CompanyTabs } from './company-tabs';
import { CompanyHeader } from './company-header';
import { ContractsTab } from './contracts-tab';

jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api') as typeof import('@/lib/api');
  return { ...actual, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn(async () => 'test-session') }));
jest.mock('@/lib/server-locale', () => ({
  getServerLocale: jest.fn(async () => ({ locale: 'en', t: dict.en })),
}));

function findProps(node: ReactNode, type: unknown): Record<string, unknown> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode }>(child)) continue;
    if (child.type === type) return child.props;
    const found = findProps(child.props.children, type);
    if (found) return found;
  }
  return undefined;
}

function findPropsByComponentName(node: ReactNode, name: string): Record<string, unknown> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<{ children?: ReactNode }>(child)) continue;
    if (typeof child.type === 'function' && child.type.name === name) return child.props;
    const found = findPropsByComponentName(child.props.children, name);
    if (found) return found;
  }
  return undefined;
}

describe('Company detail contracts API contract', () => {
  let contracts: Array<{ id: string; status: string }>;
  let unavailable: boolean;
  let quotationForbidden: boolean;
  let ordersForbidden: boolean;
  let ordersUnavailable: boolean;
  let documentsUnavailable: boolean;
  let documentsMissing: boolean;
  let positiveWorkspaceCounts: boolean;
  let userPermissions: string[];

  beforeEach(() => {
    jest.mocked(apiFetch).mockClear();
    contracts = [];
    unavailable = false;
    quotationForbidden = false;
    ordersForbidden = false;
    ordersUnavailable = false;
    documentsUnavailable = false;
    documentsMissing = false;
    positiveWorkspaceCounts = false;
    userPermissions = [
      'companies.read',
      'companies.write',
      'quotation.read',
      'rfq.read',
      'sales_order.read',
      'shipment.read',
      'purchase_order.read',
    ];
    jest.mocked(apiFetch).mockImplementation(async (url) => {
      if (url === '/contracts?companyId=company-1') {
        if (unavailable) throw new ApiError('Unavailable', 503);
        return contracts;
      }
      if (url === '/quotations?companyId=company-1' && quotationForbidden) {
        throw new ApiError('Missing permission: quotation.read', 403);
      }
      if (url === '/sales-orders?companyId=company-1') {
        if (ordersForbidden) throw new ApiError('Missing permission: sales_order.read', 403);
        if (ordersUnavailable) throw new ApiError('Sales orders unavailable', 503);
      }
      if (url === '/companies/company-1/documents' && documentsUnavailable) {
        throw new ApiError('Company documents unavailable', 503);
      }
      if (url === '/companies/company-1/documents' && documentsMissing) {
        throw new ApiError('Company documents route missing', 404);
      }
      if (url === '/companies/company-1/workspace') return {
        company: { id: 'company-1', displayName: 'Company', roles: ['customer', 'supplier'] },
        contacts: [],
        salesContext: {
          activeRfqs: positiveWorkspaceCounts ? 7 : 0,
          openQuotations: positiveWorkspaceCounts ? 6 : 0,
          openSalesOrders: positiveWorkspaceCounts ? 5 : 0,
        },
        procurementContext: {
          activePurchaseOrders: positiveWorkspaceCounts ? 4 : 0,
          supplierOffersPending: positiveWorkspaceCounts ? 3 : 0,
        },
        balances: {
          receivables: positiveWorkspaceCounts ? '101.00' : '0',
          payables: positiveWorkspaceCounts ? '202.00' : '0',
        },
      };
      if (url === '/auth/me') return { user: { permissions: userPermissions } };
      return { items: [] };
    });
  });

  async function page(tab = 'contracts') {
    return CompanyDetailPage({
      params: Promise.resolve({ companyId: 'company-1' }),
      searchParams: Promise.resolve({ tab }),
    });
  }

  it('opens the overview when GET /contracts returns an empty array', async () => {
    await expect(page('overview')).resolves.toBeDefined();
  });

  it('passes the array to Contracts and excludes voided records only from its badge', async () => {
    contracts = [{ id: 'active-1', status: 'active' }, { id: 'voided-1', status: 'voided' }];
    const tree = await page();
    expect(findProps(tree, ContractsTab)?.contracts).toEqual(contracts);
    expect(findProps(tree, CompanyTabs)?.tabs).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'contracts', count: 1 }),
    ]));
  });

  it('does not report an empty contracts list when the API is unavailable', async () => {
    unavailable = true;
    await expect(page()).rejects.toMatchObject({ status: 503 });
  });

  it('keeps the company overview available when the user lacks quotation access', async () => {
    quotationForbidden = true;
    userPermissions = userPermissions.filter((permission) => permission !== 'quotation.read');

    const tree = await page('overview');

    expect(findPropsByComponentName(tree, 'OverviewTab')?.canViewQuotations).toBe(false);
  });

  it('shows a restricted quotation state instead of an empty list when its read permission is missing', async () => {
    quotationForbidden = true;
    userPermissions = userPermissions.filter((permission) => permission !== 'quotation.read');

    const tree = await page('quotations');
    const deniedPane = findPropsByComponentName(tree, 'AccessDeniedPane');
    const tabs = findProps(tree, CompanyTabs)?.tabs as Array<{ key: string; count?: number }>;

    expect(deniedPane).toMatchObject({ title: dict.en.pages.companyDetail.tabQuotations, locale: 'en' });
    expect(tabs.find((tab) => tab.key === 'quotations')?.count).toBeUndefined();
  });

  it('shows a restricted orders state instead of an empty list for a company-only reader', async () => {
    ordersForbidden = true;
    userPermissions = userPermissions.filter((permission) => permission !== 'sales_order.read');

    const tree = await page('orders');
    const deniedPane = findPropsByComponentName(tree, 'AccessDeniedPane');
    const tabs = findProps(tree, CompanyTabs)?.tabs as Array<{ key: string; count?: number }>;

    expect(deniedPane).toMatchObject({ title: dict.en.pages.companyDetail.tabOrders, locale: 'en' });
    expect(tabs.find((tab) => tab.key === 'orders')?.count).toBeUndefined();
  });

  it('does not turn an outage in the active orders tab into an empty state', async () => {
    ordersUnavailable = true;

    await expect(page('orders')).rejects.toMatchObject({ status: 503 });
  });

  it('does not hide a company documents outage as an empty history', async () => {
    documentsUnavailable = true;

    await expect(page('overview')).rejects.toMatchObject({ status: 503 });
  });

  it('does not redirect to company-not-found when a company subresource returns 404', async () => {
    documentsMissing = true;

    await expect(page('overview')).rejects.toMatchObject({
      status: 404,
      message: 'Company documents route missing',
    });
  });

  it('does not expose workspace-derived RFQ, order, or procurement counts to a company-only reader', async () => {
    positiveWorkspaceCounts = true;
    userPermissions = ['companies.read'];

    const tree = await page('overview');
    const tabs = findProps(tree, CompanyTabs)?.tabs as Array<{ key: string; count?: number }>;
    const header = findProps(tree, CompanyHeader);

    expect(tabs.find((tab) => tab.key === 'rfqs')?.count).toBeUndefined();
    expect(tabs.find((tab) => tab.key === 'orders')?.count).toBeUndefined();
    expect(tabs.find((tab) => tab.key === 'procurement')?.count).toBeUndefined();
    expect(header).toMatchObject({
      company: expect.objectContaining({ displayName: 'Company' }),
      kpis: {
        activeRfqs: null,
        openQuotations: null,
        openSalesOrders: null,
        activePurchaseOrders: null,
        supplierOffersPending: null,
        receivables: null,
        payables: null,
      },
    });
    expect(header).not.toHaveProperty('workspace');
    expect(jest.mocked(apiFetch).mock.calls.some(([url]) => url === '/rfqs?companyId=company-1')).toBe(false);
    expect(jest.mocked(apiFetch).mock.calls.some(([url]) => url === '/sales-orders?companyId=company-1')).toBe(false);
    expect(jest.mocked(apiFetch).mock.calls.some(([url]) => url === '/procurement/workspace?companyId=company-1')).toBe(false);
  });
});
