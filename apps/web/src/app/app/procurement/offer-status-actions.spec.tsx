/** @jest-environment jsdom */
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Providers } from '@/components/providers';
import { installBrowserShims, jsonResponse, lostReply } from '@/test-support/dom-shims.test';
import { OfferStatusActions } from './offer-status-actions';
import { PROCUREMENT_COPY } from './procurement-copy';

const mockRefresh = jest.fn();
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => mockRefresh() }) }));

const copy = PROCUREMENT_COPY.en;
const originalFetch = global.fetch;
type Call = { url: string; method: string; body: unknown };
let calls: Call[];

function open(status: string, reply: () => Response = () => jsonResponse({ ok: true })) {
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : null });
    return reply();
  }) as typeof fetch;
  return render(<Providers initialLocale="en"><OfferStatusActions offerId="offer 1" status={status as 'received'} actorId="actor-1" tenantId="tenant-1" /></Providers>);
}
const markers = () => Object.keys(localStorage).filter(key => key.startsWith('bug161:legacy:'));
const isDisabled = (name: string) => (screen.getByRole('button', { name }) as HTMLButtonElement).disabled;
const notice = () => screen.getByRole('status').textContent;
const press = (name: string) => userEvent.click(screen.getByRole('button', { name }));

beforeAll(installBrowserShims);
beforeEach(() => { calls = []; localStorage.clear(); });
afterEach(() => {
  global.fetch = originalFetch;
  mockRefresh.mockReset();
});

describe('supplier offer status actions', () => {
  it.each([
    ['received', 'start', 'under_review'],
    ['under_review', 'approve', 'reviewed'],
    ['received', 'reject', 'rejected'],
    ['reviewed', 'reject', 'rejected'],
  ] as const)('from %s, "%s" posts exactly the status %s and refreshes the page', async (status, action, target) => {
    open(status);
    await press(copy[action]);
    expect(calls).toEqual([{ url: '/api/supplier-offers/offer%201/status', method: 'POST', body: { status: target } }]);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it('offers no action for a final or unknown state', () => {
    for (const status of ['rejected', 'selected', 'closed', 'expired']) {
      const { unmount } = open(status);
      expect(screen.queryAllByRole('button')).toHaveLength(0);
      unmount();
    }
  });

  it('after a lost reply locks every action and does not refresh', async () => {
    open('received', lostReply);
    await press(copy.start);
    expect(mockRefresh).not.toHaveBeenCalled();
    expect(markers()).toHaveLength(1);
    for (const name of [copy.reject, copy.start]) {
      expect(isDisabled(name)).toBe(true);
      await press(name);
    }
    expect(calls).toHaveLength(1);
  });

  it('after an unknown result the check button reads the status, shows it and does not repeat the change', async () => {
    open('received', lostReply);
    await press(copy.start);
    expect(notice()).toContain('not confirmed');

    global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), method: init?.method ?? 'GET', body: null });
      return jsonResponse({ id: 'offer 1', status: 'under_review' });
    }) as typeof fetch;
    await press('Check current status');
    expect(calls.map(call => `${call.method} ${call.url}`)).toEqual(['POST /api/supplier-offers/offer%201/status', 'GET /api/supplier-offers/offer%201/status']);
    expect(notice()).toContain(`Current status: ${copy.offer.under_review}`);
    expect(isDisabled(copy.start)).toBe(true);
    expect(markers()).toHaveLength(1);
  });
});
