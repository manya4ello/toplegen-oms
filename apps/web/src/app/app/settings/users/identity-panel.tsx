'use client';

import { useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';
import { identityCopy } from './identity-copy';

type Kind = 'login_change' | 'email_request' | 'email_cancel';
type Marker = { key: string; kind: Kind };
type State = { userId: string; login: string; email: string | null; identityVersion: number; isActive: boolean; pending: { email: string; expiresAt: string; expired: boolean } | null; operation: { operationId: string; kind: Kind; deliveryStatus: string; status: string } | null; outcome?: string; requestState?: string };
const field = 'min-h-11 min-w-0 w-full rounded-md border border-border-1 bg-surface px-3 text-sm text-text-1 focus-visible:outline focus-visible:outline-2';
const button = 'min-h-11 rounded-md border border-border-1 px-3 text-sm text-text-1 hover:bg-surface-2 focus-visible:outline focus-visible:outline-2 disabled:opacity-50';
async function readJson(response: Response) { const body = await response.json(); if (!response.ok) throw new Error('identity request failed'); return body; }

export function IdentityPanel({ userId }: { userId: string }) {
  const { locale } = useLocale(); const copy = identityCopy[locale];
  const [state, setState] = useState<State | null>(null);
  const [storageKey, setStorageKey] = useState(''); const [marker, setMarker] = useState<Marker | null>(null);
  const [kind, setKind] = useState<Kind>('login_change'); const [value, setValue] = useState('');
  const [reason, setReason] = useState('correction'); const [ack, setAck] = useState(false);
  const [busy, setBusy] = useState(false); const [error, setError] = useState(false); const [storageError, setStorageError] = useState(false);
  const lock = useRef(false); const generation = useRef(0);
  const base = `/api/users/${encodeURIComponent(userId)}/identity`;

  async function refresh(key: string, pending: Marker | null, currentGeneration: number) {
    const result: State = await readJson(await fetch(`${base}${pending ? `?kind=${pending.kind}` : ''}`, { cache: 'no-store', headers: pending ? { 'Idempotency-Key': pending.key } : {}, signal: AbortSignal.timeout(35000) }));
    if (generation.current !== currentGeneration) return;
    if (result.userId !== userId || !Number.isSafeInteger(result.identityVersion) ||
      (pending && result.outcome === 'observed' && (!result.operation || result.operation.kind !== pending.kind || !/^[a-f0-9-]{36}$/i.test(result.operation.operationId)))) throw new Error('Invalid identity receipt');
    setState(result); setAck(false);
    if (pending && result.outcome === 'observed' && result.operation) {
      sessionStorage.removeItem(key); setMarker(null);
    }
  }
  useEffect(() => {
    const current = ++generation.current; setState(null); setMarker(null); setStorageKey(''); setError(false);
    void (async () => {
      try {
        const { user } = await readJson(await fetch('/api/proxy/auth/me', { cache: 'no-store', signal: AbortSignal.timeout(15000) }));
        if (!user?.id || !user?.tenantId || !user.permissions?.includes('users.manage')) throw new Error('denied');
        if (generation.current !== current) return;
        const key = `identity-change:${user.tenantId}:${user.id}:${userId}`;
        let pending: Marker | null = null;
        try {
          const raw = sessionStorage.getItem(key);
          if (raw) { const parsed = JSON.parse(raw); if (!parsed.key || !['login_change', 'email_request', 'email_cancel'].includes(parsed.kind)) throw new Error('invalid marker'); pending = parsed; }
          sessionStorage.setItem(`${key}:probe`, '1'); sessionStorage.removeItem(`${key}:probe`);
        } catch { setStorageError(true); return; }
        setStorageKey(key); setMarker(pending); await refresh(key, pending, current);
      } catch { if (generation.current === current) setError(true); }
    })();
    return () => { generation.current++; };
  }, [userId]); // Scope changes discard late responses and sensitive form state via keyed mount.

  async function lookup() {
    if (lock.current || !storageKey) return; lock.current = true; setBusy(true); setError(false);
    try { await refresh(storageKey, marker, generation.current); } catch { setError(true); } finally { lock.current = false; setBusy(false); }
  }
  async function submit() {
    if (lock.current || marker || !ack || !state?.isActive || !storageKey || storageError) return;
    const operation: Marker = { key: crypto.randomUUID(), kind };
    try { sessionStorage.setItem(storageKey, JSON.stringify(operation)); } catch { setStorageError(true); return; }
    setMarker(operation); setAck(false); setBusy(true); setError(false); lock.current = true;
    const current = generation.current;
    try {
      const response = await fetch(`${base}/${kind === 'login_change' ? 'login' : kind === 'email_request' ? 'email' : 'email/cancel'}`, {
        method: kind === 'login_change' ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.key },
        body: JSON.stringify({ expectedVersion: state.identityVersion, reason, confirmed: true, ...(kind === 'email_cancel' ? {} : { value }) }), signal: AbortSignal.timeout(35000),
      });
      await response.json();
      if (generation.current !== current) return;
      if (response.ok) {
        // POST body alone is not a scoped receipt. Retain the marker until the
        // exact actor/target/kind/key GET confirms the durable operation.
        await refresh(storageKey, operation, current);
        setValue('');
      } else if (response.status >= 400 && response.status < 500 && response.status !== 408 && response.status !== 429) {
        sessionStorage.removeItem(storageKey); setMarker(null); setValue('');
        await refresh(storageKey, null, current);
      }
      if (!response.ok) setError(true);
    } catch { if (generation.current === current) setError(true); }
    finally { lock.current = false; setBusy(false); }
  }
  const delivery = state?.operation?.deliveryStatus;
  const deliveryText = delivery && delivery in copy ? copy[delivery as keyof typeof copy] : copy.unknown;
  return <section className="grid min-w-0 w-full max-w-xl gap-3 border-t border-border-1 py-4 [overflow-wrap:anywhere]" dir={locale === 'he' ? 'rtl' : 'ltr'} aria-label={copy.title}>
    <h3 className="font-semibold text-text-1">{copy.title}</h3>
    <p className="text-sm text-text-2">{copy.effect}</p>
    {state ? <div className="text-sm text-text-1 break-words"><p>{copy.current}: <bdi>{state.login}</bdi> · <bdi>{state.email ?? '—'}</bdi></p>{state.pending && <p>{state.pending.expired ? copy.expired : copy.pending}: <bdi>{state.pending.email}</bdi> · {new Date(state.pending.expiresAt).toLocaleString(locale)}</p>}{state.requestState === 'confirmed' && <p>{copy.confirmed}</p>}{state.requestState === 'superseded' && <p>{copy.superseded}</p>}{delivery && <p role="status">{copy.delivery}: {deliveryText}</p>}</div> : !error && !storageError ? <p role="status">{copy.loading}</p> : null}
    {marker && <p role="status" className="text-sm text-text-1">{copy.unknown}</p>}
    {error && <p role="alert" className="text-sm text-text-1">{copy.error}</p>}{storageError && <p role="alert">{copy.storage}</p>}
    <button type="button" className={button} disabled={busy || !storageKey} onClick={lookup}>{busy ? copy.loading : copy.refresh}</button>
    {state && <fieldset disabled={busy || !!marker || !state.isActive || !storageKey || storageError} className="grid min-w-0 gap-3">
      <legend className="sr-only">{copy.title}</legend>
      <label className="grid gap-1 text-sm">{copy.title}<select className={field} value={kind} onChange={e => { setKind(e.target.value as Kind); setValue(''); setAck(false); }}><option value="login_change">{copy.login_change}</option><option value="email_request">{copy.email_request}</option>{state?.pending && <option value="email_cancel">{copy.email_cancel}</option>}</select></label>
      {kind !== 'email_cancel' && <label className="grid gap-1 text-sm">{kind === 'login_change' ? copy.login : copy.email}<input className={field} type={kind === 'email_request' ? 'email' : 'text'} autoComplete="off" maxLength={254} dir="auto" value={value} onChange={e => { setValue(e.target.value); setAck(false); }} /></label>}
      <label className="grid gap-1 text-sm">{copy.reason}<select className={field} value={reason} onChange={e => { setReason(e.target.value); setAck(false); }}><option value="correction">{copy.correction}</option><option value="employee_request">{copy.employee_request}</option><option value="security">{copy.security}</option></select></label>
      <label className="flex min-h-11 items-center gap-2 text-sm"><input type="checkbox" checked={ack} onChange={e => setAck(e.target.checked)} />{copy.ack}</label>
      <button type="button" className={button} disabled={!ack || (kind !== 'email_cancel' && !value.trim())} onClick={submit}>{copy.submit}</button>
    </fieldset>}
  </section>;
}
