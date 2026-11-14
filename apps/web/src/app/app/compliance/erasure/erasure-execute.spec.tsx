/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from '@/components/providers';
import { installBrowserShims, jsonResponse, lostReply } from '@/test-support/dom-shims.test';
import { ERASURE_JOBS_COPY } from './erasure-jobs-copy';
import { ErasureJobsList } from './erasure-jobs-list';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => mockRefresh() }) }));

const copy = ERASURE_JOBS_COPY.en;
const SUBJECT = 'Mixed.Case+subject@example.invalid';
const originalFetch = global.fetch;
type Call = { url: string; method: string; body: unknown };
let calls: Call[];

const job = { id: 'job-1', tenantId: 'tenant-1', targetEmail: SUBJECT, status: 'pending' as const, erasureScope: ['auth_user' as const], requestedBy: 'actor-1', createdAt: '2026-01-20T12:00:00Z', updatedAt: '2026-01-20T12:00:00Z' };

function open(options: { confirms: boolean; reply?: () => Response }) {
  const confirm = jest.spyOn(window, 'confirm').mockReturnValue(options.confirms);
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    return (options.reply ?? (() => jsonResponse({ id: 'job-1', tenantId: 'tenant-1', status: 'completed' })))();
  }) as typeof fetch;
  render(<Providers initialLocale="en"><ErasureJobsList items={[job]} actorId="actor-1" /></Providers>);
  return confirm;
}
const markers = () => Object.keys(localStorage).filter(key => key.startsWith('bug161:legacy:'));
const execute = () => screen.getByRole('button', { name: copy.execute }) as HTMLButtonElement;
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));

beforeAll(installBrowserShims);
beforeEach(() => { calls = []; localStorage.clear(); });
afterEach(() => {
  global.fetch = originalFetch;
  mockRefresh.mockReset();
  jest.restoreAllMocks();
});

describe('erasure job execution', () => {
  it('asks for confirmation naming the person, and sends nothing when the administrator declines', async () => {
    const confirm = open({ confirms: false });
    await press(copy.execute);
    expect(confirm).toHaveBeenCalledWith(copy.confirm(SUBJECT));
    expect(calls).toHaveLength(0);
    expect(markers()).toHaveLength(0);
  });

  it('executes once with an empty body after confirmation and refreshes the page', async () => {
    open({ confirms: true });
    await press(copy.execute);
    expect(calls).toEqual([{ url: '/api/compliance/erasure/job-1/execute', method: 'POST', body: {} }]);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['another job', { id: 'job-2', tenantId: 'tenant-1', status: 'completed' }],
    ['another tenant', { id: 'job-1', tenantId: 'tenant-2', status: 'completed' }],
    ['a job that is not completed', { id: 'job-1', tenantId: 'tenant-1', status: 'failed' }],
  ])('does not treat a reply for %s as success', async (_name, reply) => {
    open({ confirms: true, reply: () => jsonResponse(reply) });
    await press(copy.execute);
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(markers()).toHaveLength(1);
    expect(execute().disabled).toBe(true);
  });

  it('after a lost reply locks the action and never repeats the irreversible request', async () => {
    open({ confirms: true, reply: lostReply });
    await press(copy.execute);
    expect(execute().disabled).toBe(true);
    await press(copy.execute);
    expect(calls).toHaveLength(1);
    expect(mockRefresh).not.toHaveBeenCalled();
  });

  it('after an unknown result the check button reads the status, shows it and does not repeat the change', async () => {
    open({ confirms: true, reply: lostReply });
    await press(copy.execute);
    expect(screen.getByRole('status').textContent).toContain('not confirmed');

    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? 'GET', body: null });
      return jsonResponse({ id: 'job-1', tenantId: 'tenant-1', status: 'in_progress' });
    }) as typeof fetch;
    await press('Check current status');
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual(['POST /api/compliance/erasure/job-1/execute', 'GET /api/compliance/erasure/job-1']);
    expect(screen.getByRole('status').textContent).toContain(`Current status: ${copy.status.in_progress}`);
    expect(execute().disabled).toBe(true);
    expect(markers()).toHaveLength(1);
  });
});
