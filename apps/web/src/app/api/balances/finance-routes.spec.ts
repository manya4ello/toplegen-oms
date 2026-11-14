const apiFetchMock = jest.fn();
const cookieGetMock = jest.fn();

jest.mock('next/headers', () => ({
  cookies: jest.fn().mockResolvedValue({ get: cookieGetMock }),
}));

jest.mock('@/lib/api', () => ({
  ApiError: class ApiError extends Error {
    constructor(message: string, public readonly status: number) {
      super(message);
    }
  },
  apiFetch: (...args: unknown[]) => apiFetchMock(...args),
}));

import { ApiError } from '@/lib/api';
import { POST as confirmMatch } from './[balanceId]/confirm-match/route';
import { POST as openDiscrepancy } from './[balanceId]/discrepancies/route';
import { POST as resolveDiscrepancy } from './[balanceId]/discrepancies/[discrepancyId]/resolve/route';
import { POST as followUp } from './[balanceId]/follow-up/route';
import { POST as reschedule } from './[balanceId]/reschedule/route';
import { POST as settle } from './[balanceId]/settle/route';
import { POST as setStatus } from './[balanceId]/status/route';
import { POST as postLiquidity } from './liquidity/snapshots/route';

type Handler = (request: Request, context: never) => Promise<Response>;
// Every finance write is a thin proxy to the API: same path, same body, the
// caller's session and the caller's idempotency key, nothing added or dropped.
const routes: Array<{ name: string; handler: Handler; path: string; params: Record<string, string>; api: string }> = [
  { name: 'settle', handler: settle as Handler, path: 'balance-1/settle', params: { balanceId: 'balance-1' }, api: '/balances/balance-1/settle' },
  { name: 'status', handler: setStatus as Handler, path: 'balance-1/status', params: { balanceId: 'balance-1' }, api: '/balances/balance-1/status' },
  { name: 'reschedule', handler: reschedule as Handler, path: 'balance-1/reschedule', params: { balanceId: 'balance-1' }, api: '/balances/balance-1/reschedule' },
  { name: 'follow-up', handler: followUp as Handler, path: 'balance-1/follow-up', params: { balanceId: 'balance-1' }, api: '/balances/balance-1/follow-up' },
  { name: 'confirm-match', handler: confirmMatch as Handler, path: 'balance-1/confirm-match', params: { balanceId: 'balance-1' }, api: '/balances/balance-1/confirm-match' },
  { name: 'open discrepancy', handler: openDiscrepancy as Handler, path: 'balance-1/discrepancies', params: { balanceId: 'balance-1' }, api: '/balances/balance-1/discrepancies' },
  {
    name: 'resolve discrepancy', handler: resolveDiscrepancy as Handler, path: 'balance-1/discrepancies/discrepancy-1/resolve',
    params: { balanceId: 'balance-1', discrepancyId: 'discrepancy-1' }, api: '/balances/balance-1/discrepancies/discrepancy-1/resolve',
  },
  { name: 'liquidity snapshot', handler: postLiquidity as Handler, path: 'liquidity/snapshots', params: {}, api: '/balances/liquidity/snapshots' },
];

const body = { amount: '1000.00', reason: 'Bank evidence', expectedRevision: 3 };
const call = (route: (typeof routes)[number], headers: Record<string, string> = {}, payload: string = JSON.stringify(body)) =>
  route.handler(
    new Request(`http://localhost/api/balances/${route.path}`, { method: 'POST', headers, body: payload }),
    { params: Promise.resolve(route.params) } as never,
  );

describe.each(routes)('finance route: $name', (route) => {
  beforeEach(() => {
    jest.clearAllMocks();
    cookieGetMock.mockReturnValue({ value: 'session-token' });
    apiFetchMock.mockResolvedValue({ entry: { id: 'balance-1' } });
  });

  it('forwards the body, the session and the idempotency key unchanged to its own API path', async () => {
    const response = await call(route, { 'Idempotency-Key': 'operation-key-1' });

    expect(response.status).toBe(200);
    expect((await response.json()).ok).toBe(true);
    expect(apiFetchMock).toHaveBeenCalledTimes(1);
    expect(apiFetchMock).toHaveBeenCalledWith(route.api, {
      method: 'POST',
      headers: { Authorization: 'Bearer session-token', 'Idempotency-Key': 'operation-key-1' },
      body: JSON.stringify(body),
    });
  });

  it('sends no idempotency header when the caller sent none, rather than inventing one', async () => {
    await call(route);

    expect(apiFetchMock.mock.calls[0]![1].headers).toEqual({ Authorization: 'Bearer session-token' });
  });

  it('forwards an empty object when the request body is not JSON', async () => {
    await call(route, {}, 'not json');

    expect(apiFetchMock.mock.calls[0]![1].body).toBe('{}');
  });

  it('refuses a request without a session and never reaches the API', async () => {
    cookieGetMock.mockReturnValue(undefined);

    const response = await call(route, { 'Idempotency-Key': 'operation-key-1' });

    expect(response.status).toBe(401);
    expect(apiFetchMock).not.toHaveBeenCalled();
  });

  it('passes an API refusal through with its status and message', async () => {
    apiFetchMock.mockRejectedValue(new ApiError('Revision is stale', 409));

    const response = await call(route);

    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ message: 'Revision is stale' });
  });

  it('turns an unexpected failure into a plain 500 without leaking the cause', async () => {
    apiFetchMock.mockRejectedValue(new Error('connect ECONNREFUSED 10.0.0.5:3001'));

    const response = await call(route);

    expect(response.status).toBe(500);
    expect(JSON.stringify(await response.json())).not.toContain('ECONNREFUSED');
  });
});
