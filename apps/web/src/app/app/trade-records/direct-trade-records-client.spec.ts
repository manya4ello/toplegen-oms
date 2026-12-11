/** @jest-environment jsdom */
import { createElement } from 'react';
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { installBrowserShims, jsonResponse } from '@/test-support/dom-shims.test';
import {
  DEFAULT_DIRECT_TRADE_QUERY,
  DirectTradeRecordsClient,
  acquireSubmissionLock,
  applyDirectTradeRecordsUnlessAborted,
  buildDirectTradeRequest,
  buildDirectTradeSearch,
  clearPendingDirectTrade,
  createOutcomeStillUnknown,
  fetchDirectTradeOwner,
  fetchDirectTradeRecordPage,
  getDirectTradeCreateError,
  getOrCreateDirectTradeSubmission,
  lookupDirectTradeCreateOutcome,
  partitionDirectTradeRecords,
  postDirectTradeRecord,
  readPendingDirectTrade,
  sameDirectTradeOwner,
  storePendingDirectTrade,
} from './direct-trade-records-client';

jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: 'en' }) }));
const mockRouter = { push: jest.fn(), refresh: jest.fn(), replace: jest.fn() };
jest.mock('next/navigation', () => ({ useRouter: () => mockRouter }));

beforeAll(installBrowserShims);

const owner = { tenantId: 'tenant-a', userId: 'operator-a' };
const submission = { key: 'original-key', draftIdentity: '{"draft":1}', payload: '{"mode":"direct_active","purchaseReference":"PO-1"}' };
const asFetch = (reply: jest.Mock) => reply as unknown as typeof fetch;

/** An in-memory stand-in for the tab's sessionStorage. */
function tabStorage() {
  const entries = new Map<string, string>();
  return {
    storage: {
      getItem: (key: string) => entries.get(key) ?? null,
      setItem: (key: string, value: string) => { entries.set(key, value); },
      removeItem: (key: string) => { entries.delete(key); },
    } as Storage,
    entries,
  };
}

describe('the operation of an uncertain create belongs to the login that started it', () => {
  it('survives a reload for the same login and can be cleared', () => {
    const { storage } = tabStorage();
    storePendingDirectTrade(storage, owner, submission);

    expect(readPendingDirectTrade(storage, owner)).toEqual({ ...submission, owner });
    clearPendingDirectTrade(storage);
    expect(readPendingDirectTrade(storage, owner)).toBeNull();
  });

  it.each([
    ['another user', { ...owner, userId: 'operator-b' }],
    ['another tenant', { ...owner, tenantId: 'tenant-b' }],
  ])('is not handed to %s and is dropped from the tab', (_who, other) => {
    const { storage, entries } = tabStorage();
    storePendingDirectTrade(storage, owner, submission);

    expect(readPendingDirectTrade(storage, other)).toBeNull();
    expect(entries.size).toBe(0);
    expect(readPendingDirectTrade(storage, owner)).toBeNull();
  });

  it.each([
    ['not JSON', 'not json'],
    ['without an idempotency key', JSON.stringify({ ...submission, key: '', owner })],
    ['with an over-long idempotency key', JSON.stringify({ ...submission, key: 'k'.repeat(161), owner })],
    ['without a payload', JSON.stringify({ ...submission, payload: '', owner })],
  ])('treats stored state that is %s as no operation and drops it', (_case, raw) => {
    const { storage, entries } = tabStorage();
    storage.setItem('direct-trade-create-pending-v1', raw);

    expect(readPendingDirectTrade(storage, owner)).toBeNull();
    expect(entries.size).toBe(0);
  });

  it('keeps the original operation after a later authentication, permission or server rejection', () => {
    expect([401, 403, 500, 502, 503].map(createOutcomeStillUnknown)).toEqual([true, true, true, true, true]);
    expect([400, 404, 409, 422, 499].map(createOutcomeStillUnknown)).toEqual([false, false, false, false, false]);
  });

  it('is replayed under the original owner, so a session that changed meanwhile cannot create under another actor', async () => {
    const fetcher = jest.fn().mockResolvedValue(jsonResponse({}, 403));
    await postDirectTradeRecord(asFetch(fetcher), submission.payload, submission.key, owner);

    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('/api/proxy/direct-trade-records');
    expect(init.method).toBe('POST');
    expect(init.body).toBe(submission.payload);
    expect(init.headers).toEqual({
      'Content-Type': 'application/json',
      'Idempotency-Key': submission.key,
      'X-Direct-Trade-Expected-Tenant-Id': owner.tenantId,
      'X-Direct-Trade-Expected-User-Id': owner.userId,
    });
  });

  it('is sent with the idempotency key alone when no owner is bound', async () => {
    const fetcher = jest.fn().mockResolvedValue(jsonResponse({}, 201));
    await postDirectTradeRecord(asFetch(fetcher), '{"amount":10}', 'stable-key');

    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][1].headers).toEqual({ 'Content-Type': 'application/json', 'Idempotency-Key': 'stable-key' });
    expect(fetcher.mock.calls[0][1].body).toBe('{"amount":10}');
  });
});

describe('identity of the current login', () => {
  const me = (user: unknown, status = 200) => jest.fn().mockResolvedValue(jsonResponse({ user }, status));

  it('is read from the session endpoint', async () => {
    const fetcher = me({ id: 'operator-a', tenantId: 'tenant-a' });

    await expect(fetchDirectTradeOwner(asFetch(fetcher))).resolves.toEqual(owner);
    expect(fetcher.mock.calls[0][0]).toBe('/api/proxy/auth/me');
  });

  it.each([
    ['the session endpoint refuses', () => me({ id: 'operator-a', tenantId: 'tenant-a' }, 401)],
    ['the user is missing', () => me(undefined)],
    ['the user id is missing', () => me({ tenantId: 'tenant-a' })],
    ['the tenant is missing', () => me({ id: 'operator-a' })],
  ])('is unavailable when %s', async (_case, makeFetcher) => {
    await expect(fetchDirectTradeOwner(asFetch(makeFetcher()))).rejects.toThrow('identity_unavailable');
  });

  it('is the same owner only when both the user and the tenant match', () => {
    expect(sameDirectTradeOwner(owner, { ...owner })).toBe(true);
    expect(sameDirectTradeOwner(owner, { ...owner, userId: 'operator-b' })).toBe(false);
    expect(sameDirectTradeOwner(owner, { ...owner, tenantId: 'tenant-b' })).toBe(false);
  });
});

describe('looking up an uncertain create', () => {
  const lookup = (status: number, body: unknown = {}) => jest.fn().mockResolvedValue(jsonResponse(body, status));

  it('asks with the original key and payload and returns the record when the create did commit', async () => {
    const fetcher = lookup(200, { id: 'canonical-record' });

    await expect(lookupDirectTradeCreateOutcome(asFetch(fetcher), submission)).resolves.toEqual({ id: 'canonical-record' });
    const [url, init] = fetcher.mock.calls[0];
    expect(url).toBe('/api/proxy/direct-trade-records/operation-lookup');
    expect(init.body).toBe(submission.payload);
    expect(init.headers['Idempotency-Key']).toBe(submission.key);
  });

  it.each([404, 503])('leaves the outcome open (no record, no error) when the server answers %i', async (status) => {
    await expect(lookupDirectTradeCreateOutcome(asFetch(lookup(status)), submission)).resolves.toBeNull();
  });

  it.each([400, 500])('fails, rather than guessing, when the lookup itself is refused with %i', async (status) => {
    await expect(lookupDirectTradeCreateOutcome(asFetch(lookup(status)), submission)).rejects.toThrow('direct_trade_lookup_failed');
  });
});

describe('one idempotency key per unchanged draft', () => {
  it('reuses the operation for an unchanged retry and mints a new key for changed data', () => {
    const createKey = jest.fn().mockReturnValueOnce('stable-key').mockReturnValueOnce('changed-key');

    const first = getOrCreateDirectTradeSubmission(null, '{"amount":"10"}', '{"amount":10}', createKey);
    const retry = getOrCreateDirectTradeSubmission(first, '{"amount":"10"}', '{"amount":10}', createKey);
    const changed = getOrCreateDirectTradeSubmission(first, '{"amount":"11"}', '{"amount":11}', createKey);

    expect(retry).toBe(first);
    expect(changed).toEqual({ draftIdentity: '{"amount":"11"}', payload: '{"amount":11}', key: 'changed-key' });
  });

  it('replays the original payload and key when company resolution changes behind an unchanged draft', () => {
    const createKey = jest.fn().mockReturnValue('stable-key');
    const draftIdentity = JSON.stringify({ supplierName: 'KOVA' });
    const unresolved = JSON.stringify({ supplierCompanyName: 'KOVA' });
    const resolved = JSON.stringify({ supplierCompanyId: 'supplier-uuid' });

    const first = getOrCreateDirectTradeSubmission(null, draftIdentity, unresolved, createKey);
    const retry = getOrCreateDirectTradeSubmission(first, draftIdentity, resolved, createKey);

    expect(retry).toEqual({ draftIdentity, payload: unresolved, key: 'stable-key' });
  });

  it('blocks a second submit synchronously, before React can rerender', () => {
    const lock = { current: false };

    expect(acquireSubmissionLock(lock)).toBe(true);
    expect(acquireSubmissionLock(lock)).toBe(false);
  });
});

describe('create refusals shown to the user', () => {
  const recordId = 'f9b4aa2d-5cd6-4d6f-a14d-1a3ad400ef68';
  const duplicate = { code: 'DIRECT_TRADE_INVOICE_DUPLICATE', existingRecordId: recordId, existingRecordNo: 'TRD-2026-0041', message: 'Invoice already exists' };
  const ambiguous = ['DIRECT_TRADE_SUPPLIER_AMBIGUOUS', 'DIRECT_TRADE_SUPPLIER_IDENTITY_AMBIGUOUS'];
  const script = { ru: /\p{Script=Cyrillic}/u, he: /\p{Script=Hebrew}/u, en: /^[\x00-\x7f’']+$/ } as const;
  const english = getDirectTradeCreateError(duplicate, 'en', 'fallback', 409);

  it.each(['ru', 'en', 'he'] as const)('says in %s that the invoice is registered and links to the existing record', (locale) => {
    const error = getDirectTradeCreateError(duplicate, locale, 'fallback', 409);

    expect(error.message).toMatch(script[locale]);
    expect(error.existingRecordLink).toEqual({ href: `/app/trade-records/${recordId}`, label: expect.stringContaining('TRD-2026-0041') });
    expect(error.existingRecordLink?.label).toMatch(script[locale]);
    if (locale !== 'en') expect(error.message).not.toBe(english.message);
  });

  it('still links to the existing record when it has no readable number, with a label that has no placeholder left', () => {
    const { existingRecordLink } = getDirectTradeCreateError({ ...duplicate, existingRecordNo: '  ' }, 'en', 'fallback', 409);

    expect(existingRecordLink?.href).toBe(`/app/trade-records/${recordId}`);
    expect(existingRecordLink?.label).toBeTruthy();
    expect(existingRecordLink?.label).not.toContain('{recordNo}');
  });

  it.each(['../../settings', 'not-a-uuid', 42])('does not link to an existing-record id that is not a UUID (%p)', (existingRecordId) => {
    const error = getDirectTradeCreateError({ ...duplicate, existingRecordId }, 'en', 'fallback', 409);

    expect(error.message).toBe(english.message);
    expect(error.existingRecordLink).toBeUndefined();
  });

  it.each(ambiguous)('explains an ambiguous supplier (%s) in every language and never links to another company record', (code) => {
    const messages = (['ru', 'en', 'he'] as const).map((locale) => {
      const error = getDirectTradeCreateError({ code, existingRecordId: recordId, existingRecordNo: 'TRD-2026-0041', message: 'Ambiguous supplier' }, locale, 'fallback', 409);
      expect(error.existingRecordLink).toBeUndefined();
      expect(error.message).toMatch(script[locale]);
      expect(error.message).not.toBe('Ambiguous supplier');
      return error.message;
    });
    expect(new Set(messages).size).toBe(3);
  });

  const keepsApiMessage: Array<[string, unknown, number, string]> = [
    ['a duplicate on HTTP 400', duplicate, 400, 'Invoice already exists'],
    ...ambiguous.map((code): [string, unknown, number, string] => [`${code} on HTTP 400`, { code, message: 'Ambiguous supplier' }, 400, 'Ambiguous supplier']),
    ['another code on 409', { ...duplicate, code: 'DIRECT_TRADE_VALIDATION_FAILED', message: 'Supplier is unavailable' }, 409, 'Supplier is unavailable'],
  ];
  it.each(keepsApiMessage)('keeps the API message for %s and creates no link', (_case, body, status, message) => {
    expect(getDirectTradeCreateError(body, 'ru', 'fallback', status)).toEqual({ message });
  });

  it('uses the fallback text when the API error carries no message', () => {
    expect(getDirectTradeCreateError({ code: 'INTERNAL_ERROR' }, 'en', 'fallback', 500)).toEqual({ message: 'fallback' });
    expect(getDirectTradeCreateError(null, 'en', 'fallback', 500)).toEqual({ message: 'fallback' });
  });
});

describe('the register list', () => {
  const row = (id: string, status: string) => ({ id, status }) as never;
  const page = (body: unknown) => jest.fn().mockResolvedValue(jsonResponse(body));
  const signal = new AbortController().signal;
  const params = (search: string) => new URLSearchParams(search);

  it('hides voided rows but reports how many the filter removed', () => {
    const result = partitionDirectTradeRecords([row('live-1', 'recorded'), row('twin', 'voided'), row('live-2', 'needs_follow_up')], false);

    expect(result.visible.map((item) => item.id)).toEqual(['live-1', 'live-2']);
    expect(result.hiddenVoidedCount).toBe(1);
  });

  it('never lets a voided row outrank live records when they are shown', () => {
    const result = partitionDirectTradeRecords([row('voided-older', 'voided'), row('live', 'recorded')], true);

    expect(result.visible.map((item) => item.id)).toEqual(['live', 'voided-older']);
    expect(result.hiddenVoidedCount).toBe(0);
  });

  it('refuses to apply a superseded list response and applies the current one', () => {
    const stale = new AbortController();
    const apply = jest.fn();
    stale.abort();

    expect(applyDirectTradeRecordsUnlessAborted(stale.signal, [{ id: 'old' }] as never, apply)).toBe(false);
    expect(applyDirectTradeRecordsUnlessAborted(signal, [{ id: 'current' }] as never, apply)).toBe(true);
    expect(apply.mock.calls).toEqual([[[{ id: 'current' }]]]);
  });

  it('keeps the default query out of the URL and puts every other choice into it', () => {
    expect(buildDirectTradeSearch(DEFAULT_DIRECT_TRADE_QUERY)).toBe('');

    const search = params(buildDirectTradeSearch({ q: '  БИ-00004242  ', mode: 'historical_completed', sort: 'record_asc', voided: true, page: 3 }));
    expect(Object.fromEntries(search)).toEqual({ q: 'БИ-00004242', mode: 'historical_completed', sort: 'record_asc', voided: '1', page: '3' });
  });

  it('keeps page 1 out of the URL', () => {
    expect(buildDirectTradeSearch({ ...DEFAULT_DIRECT_TRADE_QUERY, page: 1 })).toBe('');
    expect(params(buildDirectTradeSearch({ ...DEFAULT_DIRECT_TRADE_QUERY, page: 2 })).get('page')).toBe('2');
  });

  it('asks the server for the first 25 live rows by default and turns a page number into an offset', () => {
    expect(Object.fromEntries(params(buildDirectTradeRequest(DEFAULT_DIRECT_TRADE_QUERY)))).toEqual({ includeVoided: 'false', limit: '25', offset: '0' });
    expect(params(buildDirectTradeRequest({ ...DEFAULT_DIRECT_TRADE_QUERY, page: 4 })).get('offset')).toBe('75');
  });

  it('reads items, total and hidden voided count from one response and forwards the search and abort signal', async () => {
    const fetcher = page({ items: [{ id: 'live-1' }], total: 49, limit: 25, offset: 25, voidedTotal: 4 });

    await expect(fetchDirectTradeRecordPage(asFetch(fetcher), { ...DEFAULT_DIRECT_TRADE_QUERY, q: 'TRD-2026', page: 2 }, signal))
      .resolves.toEqual({ items: [{ id: 'live-1' }], totalCount: 49, voidedTotal: 4 });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher.mock.calls[0][0]).toBe('/api/proxy/direct-trade-records?q=TRD-2026&includeVoided=false&limit=25&offset=25');
    expect(fetcher.mock.calls[0][1].signal).toBe(signal);
  });

  it('accepts the older totalCount spelling and falls back to the row count when no total is sent', async () => {
    const legacy = await fetchDirectTradeRecordPage(asFetch(page({ items: [{ id: 'a' }], totalCount: 120 })), DEFAULT_DIRECT_TRADE_QUERY, signal);
    const none = await fetchDirectTradeRecordPage(asFetch(page({ items: [{ id: 'a' }, { id: 'b' }] })), DEFAULT_DIRECT_TRADE_QUERY, signal);

    expect(legacy.totalCount).toBe(120);
    expect(none.totalCount).toBe(2);
  });

  it('does not guess a hidden count when the response omits voidedTotal', async () => {
    const result = await fetchDirectTradeRecordPage(asFetch(page({ items: [{ id: 'live-1' }], total: 1 })), DEFAULT_DIRECT_TRADE_QUERY, signal);

    expect(result.voidedTotal).toBeNull();
  });

  it('never reports a negative or fractional total', async () => {
    const negative = await fetchDirectTradeRecordPage(asFetch(page({ items: [], total: -5, voidedTotal: -1 })), DEFAULT_DIRECT_TRADE_QUERY, signal);
    const fractional = await fetchDirectTradeRecordPage(asFetch(page({ items: [], total: 7.9 })), DEFAULT_DIRECT_TRADE_QUERY, signal);

    expect(negative).toMatchObject({ totalCount: 0, voidedTotal: 0 });
    expect(fractional.totalCount).toBe(7);
  });

  it('fails when the server refuses the list request', async () => {
    await expect(fetchDirectTradeRecordPage(asFetch(jest.fn().mockResolvedValue(jsonResponse({}, 500))), DEFAULT_DIRECT_TRADE_QUERY, signal))
      .rejects.toThrow('direct_trade_records_load_failed');
  });
});

describe('changing the operational register filters', () => {
  const originalFetch = global.fetch;
  const user = userEvent.setup({ delay: null });
  afterEach(() => { cleanup(); global.fetch = originalFetch; mockRouter.replace.mockReset(); window.sessionStorage.clear(); });

  it.each([
    ['Deal stage', 'trackingStage', 'client_confirmed'],
    ['Arrival into company', 'arrival', 'due_week'],
  ])('returns from page 2 to matching first-page rows when %s changes', async (label, key, value) => {
    const requests: URLSearchParams[] = [];
    const row = (recordNo: string) => ({ id: recordNo, recordNo, mode: 'historical_completed',
      status: 'recorded', supplierCompanyName: 'Synthetic supplier', customerCompanyName: 'Synthetic customer' });
    global.fetch = jest.fn(async (url: string) => {
      if (url.endsWith('/auth/me')) return jsonResponse({ user: { id: owner.userId, tenantId: owner.tenantId } });
      if (url.startsWith('/api/proxy/companies')) return jsonResponse({ items: [] });
      if (url.endsWith('/reference-data/bootstrap')) return jsonResponse({ currencies: [] });
      const params = new URL(url, 'http://synthetic.test').searchParams;
      requests.push(params);
      const filtered = params.get(key) === value;
      return jsonResponse({ items: filtered ? params.get('offset') === '0' ? [row('TRD-MATCH')] : [] : [row('TRD-PAGE2')],
        total: filtered ? 1 : 50, voidedTotal: 0 });
    }) as never;
    const initialQuery = { ...DEFAULT_DIRECT_TRADE_QUERY, q: 'keep-query', mode: 'historical_completed' as const, sort: 'record_asc' as const, voided: true, page: 2 };
    render(createElement(DirectTradeRecordsClient, { initialQuery }));
    await screen.findByRole('link', { name: 'TRD-PAGE2' });
    expect(requests[0]!.get('offset')).toBe('25');

    await user.selectOptions(screen.getByRole('combobox', { name: label }), value);

    await screen.findByRole('link', { name: 'TRD-MATCH' });
    const filteredRequest = requests.find(params => params.get(key) === value);
    expect(filteredRequest?.get('offset')).toBe('0');
    const replacedUrl = String(mockRouter.replace.mock.calls.at(-1)![0]);
    const restored = new URL(replacedUrl, 'http://synthetic.test').searchParams;
    expect(Object.fromEntries(restored)).toEqual({
      q: 'keep-query', mode: 'historical_completed', sort: 'record_asc', voided: '1', [key]: value,
    });
    expect(screen.queryByRole('button', { name: 'Next' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'Previous' })).toBeNull();
  });
});

describe('saving a trade in the form', () => {
  const user = userEvent.setup({ delay: null });
  const originalFetch = global.fetch;
  type Post = { key: string | undefined; body: Record<string, unknown> };

  afterEach(() => {
    global.fetch = originalFetch;
    window.sessionStorage.clear();
    mockRouter.push.mockReset();
  });

  /** Opens the form on a server whose create endpoint answers with `create`. */
  async function open(create: (attempt: number) => Response) {
    const posts: Post[] = [];
    global.fetch = jest.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.endsWith('/auth/me')) return jsonResponse({ user: { id: owner.userId, tenantId: owner.tenantId } });
      if (url.endsWith('/reference-data/bootstrap')) return jsonResponse({ currencies: [{ code: 'EUR' }] });
      if (url.startsWith('/api/proxy/companies')) return jsonResponse({ items: [] });
      if (url.endsWith('/operation-lookup')) return jsonResponse({}, 404);
      if (init?.method === 'POST') {
        posts.push({ key: (init.headers as Record<string, string>)['Idempotency-Key'], body: JSON.parse(String(init.body)) });
        return create(posts.length);
      }
      return jsonResponse({ items: [], total: 0, voidedTotal: 0 });
    }) as never;
    render(createElement(DirectTradeRecordsClient, { initialMode: 'historical_completed', initialOpen: true }));
    await screen.findByRole('button', { name: 'Save trade' });
    await user.type(screen.getByLabelText(/^Supplier( \*)?$/), 'Acme');
    await user.click(screen.getAllByLabelText('Currency')[0]!);
    await user.click(await screen.findByRole('option', { name: /^EUR/ }));
    await user.type(screen.getByLabelText('Item / description'), 'Bolts');
    return posts;
  }
  const save = () => user.click(screen.getByRole('button', { name: 'Save trade' }));
  const goods = () => screen.getByLabelText('Goods') as HTMLInputElement;

  async function priceLines() {
    await user.click(screen.getByRole('button', { name: '+ Add line' }));
    await user.type(screen.getAllByLabelText('Item / description')[1]!, 'Nuts');
    const [firstQty, secondQty] = screen.getAllByLabelText('Quantity') as HTMLInputElement[];
    const [firstPrice, secondPrice] = screen.getAllByLabelText('Unit price') as HTMLInputElement[];
    await user.clear(firstQty!); await user.type(firstQty!, '2');
    await user.type(firstPrice!, '10.5');
    await user.clear(secondQty!); await user.type(secondQty!, '3');
    await user.type(secondPrice!, '4');
  }

  it('takes the goods amount from quantity times unit price over all lines when none is typed', async () => {
    const posts = await open(() => jsonResponse({ code: 'DIRECT_TRADE_VALIDATION_FAILED', message: 'refused' }, 400));
    await priceLines();

    expect(goods().placeholder).toBe('33.00');
    await save();
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body.purchaseGoodsAmount).toBe(33);
  });

  it('leaves the automatic goods amount unknown if one item has no price', async () => {
    const posts = await open(() => jsonResponse({ message: 'refused' }, 400));
    await priceLines();
    await user.clear(screen.getAllByLabelText('Unit price')[1]!);
    expect(goods().placeholder).toBe('');
    await save();
    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body).not.toHaveProperty('purchaseGoodsAmount');
  });

  it('prefers a goods amount typed by the user over the computed one', async () => {
    const posts = await open(() => jsonResponse({ code: 'DIRECT_TRADE_VALIDATION_FAILED', message: 'refused' }, 400));
    await priceLines();
    await user.type(goods(), '100');
    await save();

    await waitFor(() => expect(posts).toHaveLength(1));
    expect(posts[0]!.body.purchaseGoodsAmount).toBe(100);
  });

  it('after a lost answer keeps the operation, blocks a new save, and an explicit retry repeats the same key and body', async () => {
    const posts = await open((attempt) => (attempt === 1 ? jsonResponse({}, 503) : jsonResponse({ id: 'record-1' }, 201)));
    await save();

    await screen.findByRole('button', { name: 'Retry this same operation' });
    expect(window.sessionStorage.length).toBe(1);
    expect((screen.getByRole('button', { name: 'Save trade' }) as HTMLButtonElement).disabled).toBe(true);

    await user.click(screen.getByRole('button', { name: 'Retry this same operation' }));

    await waitFor(() => expect(mockRouter.push).toHaveBeenCalledWith('/app/trade-records/record-1'));
    expect(posts).toHaveLength(2);
    expect(posts[1]).toEqual(posts[0]);
    expect(posts[0]!.key).toBeTruthy();
    expect(window.sessionStorage.length).toBe(0);
  });
});
