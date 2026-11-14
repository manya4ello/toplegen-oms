const setCookie = jest.fn();
jest.mock('server-only', () => ({}), { virtual: true });
const apiFetchMock = jest.fn();

jest.mock('next/headers', () => ({
  cookies: jest.fn().mockResolvedValue({
    set: setCookie,
    delete: jest.fn(),
  }),
}));

jest.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    constructor(
      message: string,
      public readonly status: number,
    ) {
      super(message);
    }
  },
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import { POST } from './route';

describe('single-company session route', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.clearAllMocks();
    process.env = {
      ...originalEnv,
      NODE_ENV: 'production',
      AUTH_CLIENT_IP_SECRET: 'a'.repeat(64),
      DEPLOYMENT_PROFILE: 'single_company',
      SINGLE_COMPANY_TENANT_NAME: 'Acme',
      SINGLE_COMPANY_TENANT_SLUG: 'acme-company',
    };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  it('sets the local cookie instead of constructing a tenant-subdomain redirect', async () => {
    apiFetchMock.mockResolvedValue({
      token: 'session-token',
      user: { displayName: 'Owner' },
      tenantSlug: 'acme-company',
      claimCode: 'claim-code',
    });
    const request = new Request('http://127.0.0.1:3102/api/session', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-auth-client-ip': '203.0.113.7',
        'x-auth-client-proof': 'a'.repeat(64),
        host: '127.0.0.1:3102',
        origin: 'http://127.0.0.1:3102',
        'x-forwarded-host': '127.0.0.1:3102',
        'x-forwarded-proto': 'http',
      },
      body: JSON.stringify({ login: 'owner', password: 'secret' }),
    });

    const response = await POST(request);

    expect(response.status).toBe(200);
    expect(apiFetchMock).toHaveBeenCalledWith('/auth/login', expect.objectContaining({
      headers: expect.objectContaining({
        'X-Auth-Client-IP': '203.0.113.7',
        'X-Auth-Client-Proof': 'a'.repeat(64),
      }),
    }));
    await expect(response.json()).resolves.toEqual({
      user: { displayName: 'Owner' },
    });
    expect(setCookie).toHaveBeenCalledWith(
      expect.any(String),
      'session-token',
      expect.objectContaining({ httpOnly: true, sameSite: 'lax' }),
    );
  });
});
