'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { Locale } from '@/lib/i18n';
import { warehouseReturnCopy } from '@/lib/warehouse-return-copy';
import { Button } from './button';

type Attempt = { key: string; body: string };
export type MovementLink = { id: string; movementNo: string };
type Result = { links: MovementLink[]; posted: boolean };

export const stockInputClass = 'min-h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent';
export const stockFieldClass = 'grid min-w-0 gap-1 text-sm text-text-2';

// Keep the original version, amount and identity together across reloads. The
// same command can be replayed even after its own commit changed the balance.
export function useWarehouseCommand<T>(
  actorScope: string, path: string, locale: Locale, readResult: (value: T) => Result,
) {
  const router = useRouter();
  const copy = warehouseReturnCopy[locale];
  const storageKey = 'warehouse-command:' + actorScope + ':' + path;
  const [loadedScope, setLoadedScope] = useState('');
  const [requiresReconciliation, setRequiresReconciliation] = useState(false);
  const [attempt, setAttempt] = useState<Attempt | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [links, setLinks] = useState<MovementLink[]>([]);
  const activeScope = useRef<string | null>(null);
  const submitting = useRef<string | null>(null);
  useEffect(() => {
    activeScope.current = storageKey;
    setAttempt(null);
    setLinks([]);
    setMessage('');
    setBusy(false);
    setRequiresReconciliation(false);
    try {
      const saved = sessionStorage.getItem(storageKey);
      if (saved) {
        const parsed = JSON.parse(saved) as Attempt;
        if (typeof parsed.key !== 'string' || !parsed.key || typeof parsed.body !== 'string'
          || !JSON.parse(parsed.body)) throw Error();
        setAttempt(parsed);
        setMessage(copy.uncertain);
      }
      setLoadedScope(storageKey);
    } catch {
      setMessage(copy.storage);
      setRequiresReconciliation(true);
    }
    return () => { activeScope.current = null; };
  }, [storageKey, copy.storage, copy.uncertain]);
  const ready = loadedScope === storageKey && !requiresReconciliation;

  async function send(command: Attempt) {
    if (!ready || activeScope.current !== storageKey || submitting.current === storageKey) return false;
    submitting.current = storageKey;
    setBusy(true);
    setLinks([]);
    try {
      // Persist before sending. A storage failure must leave stock untouched.
      try { sessionStorage.setItem(storageKey, JSON.stringify(command)); }
      catch { setMessage(copy.storage); return false; }
      setAttempt(command);
      setMessage('');
      const response = await apiFetch<T>(path, { method: 'POST',
        headers: { 'Idempotency-Key': command.key }, body: command.body });
      const result = readResult(response);
      sessionStorage.removeItem(storageKey);
      if (activeScope.current !== storageKey) return false;
      setAttempt(null);
      setLinks(result.links);
      setMessage(result.posted ? copy.saved : copy.notPosted);
      router.refresh();
      return true;
    } catch (error) {
      if (activeScope.current !== storageKey) return false;
      if (error instanceof ApiError && ['IDEMPOTENCY_RESPONSE_REDACTED', 'IDEMPOTENCY_KEY_REUSED'].includes(String(error.payload.code))) {
        setRequiresReconciliation(true);
        setMessage(copy.review);
        return false;
      }
      if (error instanceof ApiError && [400, 403, 404, 409, 422].includes(error.status)
        && !String(error.payload.code ?? '').startsWith('IDEMPOTENCY_')) {
        sessionStorage.removeItem(storageKey);
        setAttempt(null);
        setMessage(copy.failed + ' ' + error.message);
        router.refresh();
      } else {
        setMessage(copy.uncertain);
      }
      return false;
    } finally {
      if (submitting.current === storageKey) submitting.current = null;
      if (activeScope.current === storageKey) setBusy(false);
    }
  }

  async function submit(body: (operationId: string) => object) {
    if (attempt || !ready || submitting.current === storageKey) return false;
    const key = crypto.randomUUID();
    return send({ key, body: JSON.stringify(body(key)) });
  }
  function clearAfterReview() {
    try {
      sessionStorage.removeItem(storageKey);
      setAttempt(null);
      setMessage('');
      setRequiresReconciliation(false);
      setLoadedScope(storageKey);
      router.refresh();
    } catch { setMessage(copy.storage); }
  }
  return { ready, busy, pending: !!attempt, requiresReconciliation, clearAfterReview, message, links, submit,
    retry: () => attempt && void send(attempt), refresh: () => router.refresh() };
}

export function WarehouseCommandStatus({ command, locale, canReadStock }: {
  command: Pick<ReturnType<typeof useWarehouseCommand>, 'message' | 'links' | 'busy' | 'pending' | 'requiresReconciliation' | 'clearAfterReview' | 'retry' | 'refresh'>;
  locale: Locale; canReadStock: boolean;
}) {
  const copy = warehouseReturnCopy[locale];
  return <>
    {command.message && <div role="status" className="flex flex-wrap items-center gap-2 text-sm text-text-2">
      {command.message}
      {command.links.map(link => canReadStock
        ? <Link key={link.id} className="text-accent underline" prefetch={false} href={'/app/inventory-movements/' + encodeURIComponent(link.id)}><bdi>{link.movementNo}</bdi></Link>
        : <bdi key={link.id}>{link.movementNo}</bdi>)}
    </div>}
    {command.requiresReconciliation && <div className="flex flex-wrap items-center gap-2">
      {canReadStock && <Link href="/app/inventory-movements" className="text-accent underline">{copy.ledger}</Link>}
      <Button onClick={command.clearAfterReview}>{copy.reconciled}</Button>
    </div>}
    {command.pending && !command.busy && !command.requiresReconciliation && <div className="flex flex-wrap gap-2">
      <Button onClick={command.retry}>{copy.retry}</Button>
      <Button onClick={command.refresh}>{copy.reload}</Button>
    </div>}
  </>;
}
