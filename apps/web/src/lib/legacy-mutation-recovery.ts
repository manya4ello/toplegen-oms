'use client';

import { useEffect, useRef, useState } from 'react';

export type LegacyMutationIdentity = { tenantId: string; actorId: string; resource: 'erasure' | 'offer'; id: string };
export function legacyRecoveryKey(identity: LegacyMutationIdentity): string {
  return `bug161:legacy:${JSON.stringify([identity.tenantId, identity.actorId, identity.resource, identity.id])}`;
}
export type LegacyAttempt = { attemptId: string; source: string; target: string };
export function saveLegacyAttempt(storage: Storage, key: string, attempt: LegacyAttempt): void {
  if (storage.getItem(key) !== null) throw new Error('Unresolved attempt exists');
  const value = JSON.stringify(attempt);
  storage.setItem(key, value);
  if (storage.getItem(key) !== value) throw new Error('Recovery marker unavailable');
}
export function clearLegacyAttempt(storage: Storage, key: string, attemptId: string): void {
  const value = storage.getItem(key);
  if (value === null) return;
  const stored = JSON.parse(value) as Partial<LegacyAttempt>;
  if (stored.attemptId !== attemptId) throw new Error('Recovery marker changed');
  storage.removeItem(key);
  if (storage.getItem(key) !== null) throw new Error('Recovery marker retained');
}
export async function legacyBrowserRequest(url: string, init?: RequestInit): Promise<{ ok: boolean; status: number; data: unknown }> {
  const response = await fetch(url, { ...init, credentials: 'include', cache: 'no-store', signal: AbortSignal.timeout(20_000) });
  const data: unknown = await response.json();
  return { ok: response.ok, status: response.status, data };
}

type Issue = 'storage' | 'unknown' | 'denied' | 'unavailable' | null;
export function useLegacyMutationRecovery(identity: LegacyMutationIdentity) {
  const key = legacyRecoveryKey(identity);
  const activeKey = useRef(key);
  activeKey.current = key;
  const inFlight = useRef(false);
  const [state, setState] = useState<{ key: string; ready: boolean; unknown: boolean; busy: boolean; issue: Issue; currentStatus: string | null }>({ key, ready: false, unknown: false, busy: false, issue: null, currentStatus: null });
  const validIdentity = Boolean(identity.tenantId && identity.actorId && identity.id);
  useEffect(() => {
    const restore = () => {
      try {
        const unknown = localStorage.getItem(key) !== null;
        setState(previous => ({ key, ready: true, unknown, busy: previous.key === key && previous.busy, issue: unknown ? 'unknown' : null, currentStatus: previous.key === key ? previous.currentStatus : null }));
      } catch {
        setState({ key, ready: false, unknown: true, busy: false, issue: 'storage', currentStatus: null });
      }
    };
    restore();
    const onStorage = (event: StorageEvent) => { if (event.key === key || event.key === null) restore(); };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [key]);
  const publish = () => window.dispatchEvent(new StorageEvent('storage', { key }));
  const blocked = !validIdentity || state.key !== key || !state.ready || state.unknown || state.busy;

  async function run(url: string, body: unknown, source: string, target: string, validate: (data: unknown) => boolean): Promise<boolean> {
    if (blocked || inFlight.current) return false;
    const attempt = { attemptId: crypto.randomUUID(), source, target };
    try { saveLegacyAttempt(localStorage, key, attempt); }
    catch { setState(previous => ({ ...previous, unknown: true, issue: 'storage' })); return false; }
    inFlight.current = true;
    setState(previous => ({ ...previous, unknown: true, busy: true, issue: null }));
    publish();
    try {
      const result = await legacyBrowserRequest(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      if (!result.ok || !validate(result.data)) {
        if (activeKey.current === key) setState(previous => ({ ...previous, issue: result.status === 401 || result.status === 403 ? 'denied' : 'unknown' }));
        return false;
      }
      clearLegacyAttempt(localStorage, key, attempt.attemptId);
      publish();
      if (activeKey.current === key) setState(previous => ({ ...previous, unknown: false, issue: null }));
      return activeKey.current === key;
    } catch {
      if (activeKey.current === key) setState(previous => ({ ...previous, unknown: true, issue: 'unknown' }));
      return false;
    } finally {
      inFlight.current = false;
      if (activeKey.current === key) setState(previous => ({ ...previous, busy: false }));
    }
  }

  async function check(url: string, readStatus: (data: unknown) => string | null): Promise<void> {
    if (!validIdentity || state.key !== key || inFlight.current) return;
    inFlight.current = true;
    setState(previous => ({ ...previous, busy: true }));
    try {
      const result = await legacyBrowserRequest(url);
      const status = result.ok ? readStatus(result.data) : null;
      if (activeKey.current === key) setState(previous => ({ ...previous, currentStatus: status, issue: status ? 'unknown' : result.status === 401 || result.status === 403 ? 'denied' : 'unavailable' }));
      // An observation, including a matching target, never clears a lost-attempt marker.
    } catch {
      if (activeKey.current === key) setState(previous => ({ ...previous, currentStatus: null, issue: 'unavailable' }));
    } finally {
      inFlight.current = false;
      if (activeKey.current === key) setState(previous => ({ ...previous, busy: false }));
    }
  }
  return { blocked, busy: state.key === key && state.busy, unknown: state.key === key && state.unknown, issue: state.key === key ? state.issue : null, currentStatus: state.key === key ? state.currentStatus : null, run, check };
}
