/** @jest-environment jsdom */
import { act, renderHook } from '@testing-library/react';
import { legacyRecoveryKey, saveLegacyAttempt, clearLegacyAttempt, useLegacyMutationRecovery, type LegacyMutationIdentity } from './legacy-mutation-recovery';
import { installBrowserShims, jsonResponse, lostReply } from '@/test-support/dom-shims.test';

const identity: LegacyMutationIdentity = { tenantId: 't1', actorId: 'u1', resource: 'offer', id: 'o1' };
const markerKey = legacyRecoveryKey(identity);
const url = '/api/supplier-offers/o1/status';
const originalFetch = global.fetch;
const marker = { attemptId: 'a', source: 'received', target: 'under_review' };
type Call = { url: string; method: string; markerAtSend: string | null };
let calls: Call[];
let replies: Array<() => Response>;

const valid = (data: unknown) => (data as { ok?: unknown } | null)?.ok === true;
const readStatus = (data: unknown) => (data as { status?: string }).status ?? null;
const open = (who: LegacyMutationIdentity = identity) => renderHook(props => useLegacyMutationRecovery(props), { initialProps: who });
const refuse = (method: 'getItem' | 'setItem') => jest.spyOn(Storage.prototype, method).mockImplementation(() => { throw new Error('storage unavailable'); });

beforeAll(installBrowserShims);
beforeEach(() => {
  calls = [];
  localStorage.clear();
  replies = [() => jsonResponse({ ok: true })];
  global.fetch = jest.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), method: init?.method ?? 'GET', markerAtSend: localStorage.getItem(markerKey) });
    return (replies.length > 1 ? replies.shift()! : replies[0]!)();
  }) as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
  jest.restoreAllMocks();
});

describe('legacy mutation recovery', () => {
  it('scopes unresolved attempts by actor, tenant and entity without storing personal text', () => {
    const key = legacyRecoveryKey(identity);
    expect(legacyRecoveryKey({ ...identity, actorId: 'u2' })).not.toBe(key);
    expect(legacyRecoveryKey({ ...identity, tenantId: 't2' })).not.toBe(key);
    saveLegacyAttempt(localStorage, key, { attemptId: 'attempt1', source: 'received', target: 'under_review' });
    expect(() => saveLegacyAttempt(localStorage, key, { attemptId: 'attempt2', source: 'received', target: 'under_review' })).toThrow();
    expect(() => clearLegacyAttempt(localStorage, key, 'another-attempt')).toThrow();
    expect(localStorage.getItem(key)).toContain('attempt1');
    clearLegacyAttempt(localStorage, key, 'attempt1');
    expect(localStorage.getItem(key)).toBeNull();
  });

  it('records the attempt before the request is sent and clears it only after a valid success', async () => {
    const { result } = open();
    expect(result.current.blocked).toBe(false);
    let succeeded = false;
    await act(async () => { succeeded = await result.current.run(url, { status: 'under_review' }, 'received', 'under_review', valid); });
    expect(succeeded).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ method: 'POST' });
    expect(JSON.parse(calls[0]!.markerAtSend!)).toMatchObject({ source: 'received', target: 'under_review' });
    expect(Object.keys(JSON.parse(calls[0]!.markerAtSend!)).sort()).toEqual(['attemptId', 'source', 'target']);
    expect(localStorage.getItem(markerKey)).toBeNull();
    expect(result.current).toMatchObject({ blocked: false, unknown: false });
  });

  it.each([
    ['a lost reply', lostReply, 'unknown'],
    ['a server error', () => jsonResponse({}, 500), 'unknown'],
    ['a refusal', () => jsonResponse({}, 403), 'denied'],
    ['a success reply that is not the expected shape', () => jsonResponse({ ok: 'maybe' }), 'unknown'],
  ])('keeps the attempt and blocks any repeat after %s', async (_name, reply, issue) => {
    replies = [reply];
    const { result } = open();
    await act(async () => { await result.current.run(url, {}, 'received', 'under_review', valid); });
    expect(result.current).toMatchObject({ blocked: true, unknown: true, issue });
    expect(localStorage.getItem(markerKey)).not.toBeNull();
    let again = true;
    await act(async () => { again = await result.current.run(url, {}, 'received', 'under_review', valid); });
    expect(again).toBe(false);
    expect(calls).toHaveLength(1);
  });

  it('stays blocked after a reload while the earlier attempt is unresolved', async () => {
    replies = [lostReply];
    const first = open();
    await act(async () => { await first.result.current.run(url, {}, 'received', 'under_review', valid); });
    first.unmount();

    const reloaded = open();
    expect(reloaded.result.current).toMatchObject({ blocked: true, unknown: true });
    await act(async () => { await reloaded.result.current.run(url, {}, 'received', 'under_review', valid); });
    expect(calls).toHaveLength(1);
  });

  it('does not block another actor, tenant or record', () => {
    localStorage.setItem(markerKey, JSON.stringify(marker));
    for (const other of [{ ...identity, actorId: 'u2' }, { ...identity, tenantId: 't2' }, { ...identity, id: 'o2' }]) {
      expect(open(other).result.current).toMatchObject({ blocked: false, unknown: false });
    }
    expect(open().result.current.blocked).toBe(true);
  });

  it('checking the current status is a read that reports the status but never unlocks the attempt', async () => {
    replies = [() => jsonResponse({ id: 'o1', status: 'under_review' })];
    localStorage.setItem(markerKey, JSON.stringify(marker));
    const { result } = open();
    await act(async () => { await result.current.check(url, readStatus); });
    expect(calls.map(call => call.method)).toEqual(['GET']);
    expect(result.current).toMatchObject({ currentStatus: 'under_review', blocked: true, unknown: true });
    expect(localStorage.getItem(markerKey)).not.toBeNull();
  });

  it.each([
    ['a denied read', () => jsonResponse({}, 403), 'denied'],
    ['a failed read', () => jsonResponse({}, 500), 'unavailable'],
    ['a lost read', lostReply, 'unavailable'],
    ['a read with no usable status', () => jsonResponse({}), 'unavailable'],
  ])('reports %s without clearing the attempt', async (_name, reply, issue) => {
    replies = [reply];
    localStorage.setItem(markerKey, JSON.stringify(marker));
    const { result } = open();
    await act(async () => { await result.current.check(url, readStatus); });
    expect(result.current).toMatchObject({ issue, currentStatus: null, blocked: true });
    expect(localStorage.getItem(markerKey)).not.toBeNull();
  });

  it('sends nothing when the browser will not store the recovery marker', async () => {
    const { result } = open();
    refuse('setItem');
    let succeeded = true;
    await act(async () => { succeeded = await result.current.run(url, {}, 'received', 'under_review', valid); });
    expect(succeeded).toBe(false);
    expect(calls).toHaveLength(0);
    expect(result.current).toMatchObject({ issue: 'storage', blocked: true });
  });

  it('is blocked, with a storage notice, when stored attempts cannot be read at all', () => {
    refuse('getItem');
    expect(open().result.current).toMatchObject({ blocked: true, issue: 'storage' });
  });

  it('refuses to act without a complete actor, tenant and record identity', async () => {
    const { result } = open({ ...identity, actorId: '' });
    expect(result.current.blocked).toBe(true);
    await act(async () => { await result.current.run(url, {}, 'received', 'under_review', valid); });
    expect(calls).toHaveLength(0);
  });
});
