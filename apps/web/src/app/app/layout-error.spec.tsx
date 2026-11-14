import { Children, isValidElement, type ReactElement, type ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { headers } from 'next/headers';
import { apiFetch, ApiError } from '@/lib/api';
import { getSessionToken, type SessionUser } from '@/lib/session';
import { AppBar } from './app-bar';
import { SideNav } from './side-nav';
import { FrozenTenantScreen } from './frozen-tenant-screen';
import { OnboardingTaskBanner } from './onboarding-task-banner';
import AppLayout from './layout';

jest.mock('next/navigation', () => ({
  redirect: jest.fn(() => { throw new Error('NEXT_REDIRECT'); }),
}));
jest.mock('next/headers', () => ({
  headers: jest.fn(async () => ({ get: () => '/app' })),
  cookies: jest.fn(async () => ({ get: () => undefined })),
}));
jest.mock('@/lib/api', () => {
  const actual = jest.requireActual('@/lib/api');
  return { ...actual, apiFetch: jest.fn() };
});
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn() }));

const fetchMock = jest.mocked(apiFetch);
const redirectMock = jest.mocked(redirect);
const reader: SessionUser = {
  id: 'reader-1',
  login: 'contracts-reader',
  displayName: 'Contract Reader',
  avatarUrl: null,
  roles: ['custom-contract-reader'],
  permissions: ['companies.read'],
};
const activeTenant = { id: 'tenant-1', onboardingCompleted: true, frozenAt: null };

function dashboardRefusal() {
  return new ApiError('Missing dashboard permission', 403, {
    code: 'MISSING_PERMISSION',
    missingPermissions: ['dashboard.read'],
  });
}

function mockResponses(overrides: Record<string, unknown> = {}) {
  const responses: Record<string, unknown> = {
    '/users/me/workspace': { user: reader },
    '/auth/me': new Error('Unexpected identity fallback'),
    '/tenants/me': { tenant: activeTenant },
    '/settings/company': { name: 'Delta', logoUrl: null, accentColor: null },
    '/alerts/count': { count: 2 },
    ...overrides,
  };
  fetchMock.mockImplementation(async (path) => {
    if (!Object.prototype.hasOwnProperty.call(responses, path)) {
      throw new Error(`Unexpected API request: ${path}`);
    }
    const response = responses[path];
    if (response instanceof Error) throw response;
    return response;
  });
}

function mockReaderFallback(overrides: Record<string, unknown> = {}) {
  mockResponses({
    '/users/me/workspace': dashboardRefusal(),
    '/auth/me': { user: reader },
    ...overrides,
  });
}

function findElement(
  node: ReactNode,
  type: ReactElement['type'],
): ReactElement<Record<string, unknown>> | undefined {
  for (const child of Children.toArray(node)) {
    if (!isValidElement<Record<string, unknown>>(child)) continue;
    if (child.type === type) return child;
    const match = findElement(child.props.children as ReactNode, type);
    if (match) return match;
  }
  return undefined;
}

const childPage = <span data-testid="authorized-contract-page" />;

describe('employee layout error boundary handoff', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    fetchMock.mockReset();
    jest.mocked(getSessionToken).mockResolvedValue('token');
    jest.mocked(headers).mockResolvedValue(new Headers({
      'x-invoke-path': '/app/companies/company-1',
    }));
  });

  it('keeps the workspace identity and normal shell without fetching auth/me on success', async () => {
    mockResponses();

    const shell = await AppLayout({ children: childPage });

    expect(findElement(shell, AppBar)?.props.user).toBe(reader);
    expect(findElement(shell, SideNav)?.props.userPermissions).toBe(reader.permissions);
    expect(findElement(shell, 'span')?.props['data-testid']).toBe('authorized-contract-page');
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/users/me/workspace', '/tenants/me', '/settings/company', '/alerts/count',
    ]);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('renders the actual reader identity after an exact missing dashboard permission refusal', async () => {
    mockReaderFallback();

    const shell = await AppLayout({ children: childPage });

    expect(findElement(shell, AppBar)?.props.user).toBe(reader);
    expect(findElement(shell, SideNav)?.props.userPermissions).toBe(reader.permissions);
    expect(reader.permissions).toEqual(['companies.read']);
    expect(findElement(shell, 'span')?.props['data-testid']).toBe('authorized-contract-page');
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual([
      '/users/me/workspace', '/auth/me', '/tenants/me', '/settings/company', '/alerts/count',
    ]);
    for (const [, options] of fetchMock.mock.calls) {
      expect(options?.headers).toEqual({ Authorization: 'Bearer token' });
    }
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it.each([
    ['unrelated refusal', { code: 'TENANT_FORBIDDEN', missingPermissions: ['dashboard.read'] }],
    ['missing code', { missingPermissions: ['dashboard.read'] }],
    ['missing permission list', { code: 'MISSING_PERMISSION' }],
    ['null permission list', { code: 'MISSING_PERMISSION', missingPermissions: null }],
    ['string permission list', { code: 'MISSING_PERMISSION', missingPermissions: 'dashboard.read' }],
    ['object permission list', { code: 'MISSING_PERMISSION', missingPermissions: { 0: 'dashboard.read', length: 1 } }],
    ['empty permission list', { code: 'MISSING_PERMISSION', missingPermissions: [] }],
    ['another permission', { code: 'MISSING_PERMISSION', missingPermissions: ['companies.read'] }],
    ['multiple permissions', { code: 'MISSING_PERMISSION', missingPermissions: ['dashboard.read', 'companies.read'] }],
    ['duplicate dashboard permissions', { code: 'MISSING_PERMISSION', missingPermissions: ['dashboard.read', 'dashboard.read'] }],
    ['non-string permission', { code: 'MISSING_PERMISSION', missingPermissions: [null] }],
  ])('propagates a workspace 403 with %s without identity fallback', async (_label, payload) => {
    const failure = new ApiError('Forbidden', 403, payload);
    mockResponses({ '/users/me/workspace': failure });

    await expect(AppLayout({ children: childPage })).rejects.toBe(failure);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/users/me/workspace']);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('does not treat a non-ApiError with matching fields as a permission refusal', async () => {
    const failure = Object.assign(new Error('Forbidden'), {
      status: 403,
      payload: { code: 'MISSING_PERMISSION', missingPermissions: ['dashboard.read'] },
    });
    mockResponses({ '/users/me/workspace': failure });

    await expect(AppLayout({ children: childPage })).rejects.toBe(failure);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('redirects a missing session before fetching identity', async () => {
    jest.mocked(getSessionToken).mockResolvedValue(undefined);

    await expect(AppLayout({ children: childPage })).rejects.toThrow('NEXT_REDIRECT');
    expect(redirectMock).toHaveBeenCalledWith('/login');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not log out an employee during an identity API outage', async () => {
    const failure = new ApiError('Unavailable', 503);
    fetchMock.mockRejectedValueOnce(failure);

    await expect(AppLayout({ children: null })).rejects.toBe(failure);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it.each([
    [401, '/login?expired=1'],
    [402, '/subscription-expired'],
  ])('preserves the workspace %s redirect without fetching auth/me', async (status, destination) => {
    mockResponses({ '/users/me/workspace': new ApiError('Identity refused', status) });
    jest.mocked(headers).mockResolvedValue(new Headers({ 'x-invoke-path': '/app/setup' }));

    await expect(AppLayout({ children: null })).rejects.toThrow('NEXT_REDIRECT');
    expect(redirectMock).toHaveBeenCalledWith(destination);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/users/me/workspace']);
  });

  it.each([
    [401, '/login?expired=1'],
    [402, '/subscription-expired'],
  ])('applies the same redirect to fallback identity %s', async (status, destination) => {
    mockReaderFallback({ '/auth/me': new ApiError('Identity refused', status) });

    await expect(AppLayout({ children: childPage })).rejects.toThrow('NEXT_REDIRECT');
    expect(redirectMock).toHaveBeenCalledWith(destination);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/users/me/workspace', '/auth/me']);
  });

  it.each([
    ['another 403', new ApiError('Forbidden', 403)],
    ['matching 403', dashboardRefusal()],
    ['server outage', new ApiError('Unavailable', 503)],
    ['network failure', new Error('Connection lost')],
  ])('propagates fallback %s without retrying identity or logging out', async (_label, failure) => {
    mockReaderFallback({ '/auth/me': failure });

    await expect(AppLayout({ children: childPage })).rejects.toBe(failure);
    expect(fetchMock.mock.calls.map(([path]) => path)).toEqual(['/users/me/workspace', '/auth/me']);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('propagates a workspace network failure without fetching fallback identity', async () => {
    const failure = new Error('Connection lost');
    mockResponses({ '/users/me/workspace': failure });

    await expect(AppLayout({ children: childPage })).rejects.toBe(failure);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('does not assume a tenant is active when tenant state is unavailable', async () => {
    const failure = new ApiError('Tenant unavailable', 503);
    mockResponses({ '/tenants/me': failure });

    await expect(AppLayout({ children: null })).rejects.toBe(failure);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('still fails closed when tenant state is unavailable after reader identity fallback', async () => {
    const failure = new ApiError('Tenant unavailable', 503);
    mockReaderFallback({ '/tenants/me': failure });

    await expect(AppLayout({ children: childPage })).rejects.toBe(failure);
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it.each([false, true])('preserves frozen-tenant reactivation permission (%s) after fallback', async (canManage) => {
    const user = { ...reader, permissions: canManage ? ['companies.read', 'settings.manage'] : reader.permissions };
    mockReaderFallback({
      '/auth/me': { user },
      '/tenants/me': { tenant: { ...activeTenant, frozenAt: '2026-10-04T00:00:00Z' } },
    });

    const shell = await AppLayout({ children: childPage });

    expect(findElement(shell, FrozenTenantScreen)?.props).toEqual({
      companyName: 'Delta', canReactivate: canManage,
    });
    expect(findElement(shell, AppBar)).toBeUndefined();
    expect(findElement(shell, 'span')).toBeUndefined();
  });

  it('redirects an incomplete tenant to setup after reader identity fallback', async () => {
    mockReaderFallback({ '/tenants/me': { tenant: { ...activeTenant, onboardingCompleted: false } } });

    await expect(AppLayout({ children: childPage })).rejects.toThrow('NEXT_REDIRECT');
    expect(redirectMock).toHaveBeenCalledWith('/app/setup');
  });

  it('retains the allowed onboarding task banner and child page after fallback', async () => {
    jest.mocked(headers).mockResolvedValue(new Headers({ 'x-invoke-path': '/app/settings/users' }));
    mockReaderFallback({ '/tenants/me': { tenant: { ...activeTenant, onboardingCompleted: false } } });

    const shell = await AppLayout({ children: childPage });

    expect(findElement(shell, OnboardingTaskBanner)?.props.task).toMatchObject({
      id: 'users', step: 2, returnHref: '/app/setup?step=users',
    });
    expect(findElement(shell, SideNav)).toBeUndefined();
    expect(findElement(shell, 'span')?.props['data-testid']).toBe('authorized-contract-page');
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it.each([
    [false, '/app/setup'],
    [true, '/app/setup'],
    [false, '/app/setup/company'],
    [true, '/app/setup/company'],
  ])('preserves setup tenant-fetch exception (fallback=%s, path=%s)', async (fallback, pathname) => {
    jest.mocked(headers).mockResolvedValue(new Headers({ 'x-invoke-path': pathname }));
    const overrides = { '/tenants/me': new Error('Setup must not request tenant state') };
    if (fallback) mockReaderFallback(overrides);
    else mockResponses(overrides);

    const shell = await AppLayout({ children: childPage });

    expect(fetchMock.mock.calls.map(([path]) => path)).not.toContain('/tenants/me');
    expect(findElement(shell, SideNav)).toBeUndefined();
    expect(findElement(shell, OnboardingTaskBanner)).toBeUndefined();
    expect(findElement(shell, 'span')?.props['data-testid']).toBe('authorized-contract-page');
    expect(redirectMock).not.toHaveBeenCalled();
  });

  it('keeps optional branding and alerts degradation after reader identity fallback', async () => {
    mockReaderFallback({
      '/settings/company': new ApiError('Settings unavailable', 503),
      '/alerts/count': new ApiError('Alerts forbidden', 403),
    });

    const shell = await AppLayout({ children: childPage });

    expect(findElement(shell, AppBar)?.props).toMatchObject({
      user: reader, companyName: undefined, companyLogoUrl: undefined, initialAlertsCount: 0,
    });
    expect(findElement(shell, SideNav)?.props.userPermissions).toBe(reader.permissions);
    expect(findElement(shell, 'span')?.props['data-testid']).toBe('authorized-contract-page');
    expect(redirectMock).not.toHaveBeenCalled();
  });
});
