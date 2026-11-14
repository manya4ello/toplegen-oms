const apiFetchMock = jest.fn();
jest.mock('server-only', () => ({}), { virtual: true });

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
import { ApiError } from '@/lib/api';

function request() {
  return new Request('http://127.0.0.1:3002/api/auth/forgot-password', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-auth-client-ip': '203.0.113.7',
      'x-auth-client-proof': 'a'.repeat(64),
    },
    body: JSON.stringify({
      email: 'owner@example.test',
      captchaToken: 'captcha-token',
    }),
  });
}

describe('employee password-reset BFF', () => {
  const originalSecret = process.env.AUTH_CLIENT_IP_SECRET;
  afterAll(() => {
    if (originalSecret === undefined) delete process.env.AUTH_CLIENT_IP_SECRET;
    else process.env.AUTH_CLIENT_IP_SECRET = originalSecret;
  });
  beforeEach(() => {
    process.env.AUTH_CLIENT_IP_SECRET = 'a'.repeat(64);
    jest.clearAllMocks();
  });

  it('returns success only when the API accepts the request', async () => {
    apiFetchMock.mockResolvedValue({ ok: true });

    const response = await POST(request());

    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({ ok: true });
  });

  it('returns a generic service error when the API cannot be reached', async () => {
    apiFetchMock.mockRejectedValue(new Error('connect ECONNREFUSED api:3001'));

    const response = await POST(request());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      message: 'Password recovery is temporarily unavailable',
    });
  });

  it.each([500, 502, 503])('normalizes upstream %s without exposing its error', async (status) => {
    apiFetchMock.mockRejectedValue(new ApiError('private upstream diagnostic', status));

    const response = await POST(request());

    expect(response.status).toBe(503);
    await expect(response.json()).resolves.toEqual({
      message: 'Password recovery is temporarily unavailable',
    });
  });

  it.each([
    [400, 'CAPTCHA token is required'],
    [403, 'CAPTCHA verification failed'],
    [429, 'Too many requests'],
  ])('preserves upstream %s for CAPTCHA or throttling', async (status, message) => {
    apiFetchMock.mockRejectedValue(new ApiError(message, status));

    const response = await POST(request());

    expect(response.status).toBe(status);
    await expect(response.json()).resolves.toEqual({ message });
  });
});
