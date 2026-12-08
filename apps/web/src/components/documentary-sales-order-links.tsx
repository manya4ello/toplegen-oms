'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import Link from 'next/link';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';
import { documentaryLinkCopy } from '@/lib/documentary-link-copy';
import { RequestError, requestIntake } from '@/lib/external-intake-request';

const panel = 'space-y-3 rounded-card border border-border-1 bg-surface p-4 text-sm';
const inputClass = 'min-h-9 w-full rounded-input border border-border-2 bg-surface px-2 focus-visible:outline-2 focus-visible:outline-accent';
const linkClass = 'text-accent underline focus-visible:outline-2 focus-visible:outline-accent';

type LinkCandidate = { rfqId?: string; rfqNo?: string; quotationId?: string; quotationNo?: string; eligible: boolean };
type LinkState = {
  revision: number; rfq: { id: string; rfqNo: string } | null; quotation: { id: string; quotationNo: string } | null;
  canEdit: boolean; customerBound: boolean;
  history: { revision: number; rfqId: string | null; previousRfqId: string | null; reason: string; actorName: string | null; createdAt: string }[];
};
type Decision = { expectedRevision: number; rfqId: string | null; quotationId: string | null; reason: string };

export function DocumentaryOrderLink({ id }: { id: string }) {
  const { locale } = useLocale();
  const copy = documentaryLinkCopy[locale];
  const path = `sales-orders/${encodeURIComponent(id)}/documentary-link`;
  const [state, setState] = useState<LinkState | null>(null);
  const [error, setError] = useState<'error' | 'stale' | 'unchanged' | null>(null);
  const [busy, setBusy] = useState(false);
  const [reference, setReference] = useState('');
  const [options, setOptions] = useState<LinkCandidate[] | null>(null);
  const [selected, setSelected] = useState('');
  const [reason, setReason] = useState('');
  const [pending, setPending] = useState<{ key: string; body: Decision } | null>(null);
  const sequence = useRef(0);
  useEffect(() => {
    const abort = new AbortController();
    void requestIntake(path, { signal: abort.signal }).then(value => {
      if (!abort.signal.aborted) setState(value as LinkState);
    }).catch(error => {
      if (!abort.signal.aborted && !(error instanceof RequestError && [403, 503].includes(error.status))) setError('error');
    });
    return () => { abort.abort(); };
  }, [path]);
  const option = options?.find((_, index) => String(index) === selected);
  const original = Boolean(state?.rfq);

  async function reload() {
    setBusy(true);
    setError(null);
    try {
      setState(await requestIntake(path) as LinkState);
      setOptions(null);
      setSelected('');
      setPending(null);
    } catch { setError('error'); }
    finally { setBusy(false); }
  }

  async function search(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const version = ++sequence.current;
    setBusy(true);
    setError(null);
    setSelected('');
    try {
      const value = await requestIntake(`${path}/candidates?q=${encodeURIComponent(reference.trim())}`);
      if (version === sequence.current) setOptions(value as LinkCandidate[]);
    } catch { setError('error'); }
    finally { setBusy(false); }
  }

  async function save(retry?: { key: string; body: Decision }) {
    if (!state) return;
    const request = retry ?? {
      key: crypto.randomUUID(), body: { expectedRevision: state.revision, reason: reason.trim(),
        rfqId: option?.rfqId ?? null, quotationId: option?.quotationId ?? null },
    };
    if (!request.body.reason) return;
    setPending(request);
    setBusy(true);
    setError(null);
    try {
      const result = await requestIntake(path, { method: 'PATCH', headers: {
        'Content-Type': 'application/json', 'Idempotency-Key': request.key,
      }, body: JSON.stringify(request.body) });
      setState(result as LinkState);
      setPending(null);
      setReference('');
      setOptions(null);
      setSelected('');
      setReason('');
    } catch (failure) {
      const conflict = failure instanceof RequestError && failure.status === 409;
      if (failure instanceof RequestError && failure.status < 500) setPending(null);
      setError(failure instanceof RequestError && failure.code === 'DOCUMENTARY_LINK_UNCHANGED' ? 'unchanged' : conflict ? 'stale' : 'error');
    } finally { setBusy(false); }
  }

  return (state || error) && <section className={panel} data-testid="documentary-order-link">
    <h2 className="font-semibold">{copy.title}</h2>
    {error && <p role="alert">{copy[error]}</p>}
    {error === 'stale' || (!state && error) ? <Button disabled={busy} onClick={() => void reload()}>{copy.reload}</Button> : null}
    {state && <><div className="flex flex-wrap gap-3">
      {state.rfq ? <Link className={linkClass} href={`/app/rfqs/${state.rfq.id}`}>{state.rfq.rfqNo}</Link> : <p>{copy.absent}</p>}
      {state.quotation && <Link className={linkClass} href={`/app/quotations/${state.quotation.id}`}>{state.quotation.quotationNo}</Link>}
    </div>
    {state.canEdit && !state.customerBound && !original && <p className="text-text-2">{copy.pendingBuyer}</p>}
    {state.canEdit && error !== 'stale' && !pending && (state.customerBound || original) && <div className="space-y-3">
      {state.customerBound && <form className="flex items-end gap-2" onSubmit={search}>
        <label className="flex min-w-0 flex-1 flex-col gap-1">{copy.reference}
          <input className={inputClass} type="search" required value={reference} maxLength={100} disabled={busy}
            onChange={event => { setReference(event.target.value); setOptions(null); setSelected(''); }} />
        </label>
        <Button type="submit" disabled={busy}>{copy.find}</Button>
      </form>}
      {options && options.length === 0 && <p role="status">{copy.noMatch}</p>}
      {!!options?.length && <fieldset className="space-y-1">
        <legend className="sr-only">{copy.title}</legend>
        {options.map((candidate, index) => !candidate.rfqId && candidate.quotationNo ? <p key={candidate.quotationId}>
          {candidate.quotationNo} · {copy.quoteWithoutRfq}
        </p> : <label className="flex items-center gap-2" key={`${candidate.rfqId}:${candidate.quotationId ?? ''}`}>
          <input type="radio" name="documentary-choice" value={index} checked={selected === String(index)} disabled={busy || !candidate.eligible} onChange={event => setSelected(event.target.value)} />
          {candidate.rfqNo}{candidate.quotationNo && ` · ${candidate.quotationNo}`}
        </label>)}
      </fieldset>}
      {(original || option) && <>
        <label className="flex flex-col gap-1">{copy.reason}
          <textarea className={inputClass} rows={2} maxLength={500} value={reason} disabled={busy} onChange={event => setReason(event.target.value)} />
        </label>
        <Button disabled={busy || !reason.trim()} onClick={() => void save()}>{option ? copy.attach : copy.detach}</Button>
      </>}
    </div>}
    {pending && error && <Button disabled={busy} onClick={() => void save(pending)}>{copy.retry}</Button>}
    {!!state.history.length && <details><summary>{copy.history}</summary><ul className="mt-2 space-y-2">
      {state.history.map(change => <li key={change.revision}>
        <p className="font-medium">{!change.rfqId ? copy.detached : change.previousRfqId ? copy.replaced : copy.attached}</p>
        <p className="text-text-2">{change.actorName && `${change.actorName} · `}<time dateTime={change.createdAt}>{new Date(change.createdAt).toLocaleString(locale)}</time></p>
        <p className="whitespace-pre-wrap break-words">{change.reason}</p>
      </li>)}
    </ul></details>}
    </>}
  </section>;
}

export function DocumentaryRelatedOrders({ kind, id }: { kind: 'rfqs' | 'quotations'; id: string }) {
  const { locale } = useLocale();
  const copy = documentaryLinkCopy[locale];
  const [orders, setOrders] = useState<{ id: string; orderNo: string }[]>([]);
  const [error, setError] = useState(false);
  useEffect(() => {
    const abort = new AbortController();
    void requestIntake(`${kind}/${encodeURIComponent(id)}/documentary-sales-orders`, { signal: abort.signal })
      .then(value => { if (!abort.signal.aborted) setOrders((value as { items: typeof orders }).items); })
      .catch(error => {
        if (!abort.signal.aborted && !(error instanceof RequestError && [403, 503].includes(error.status))) setError(true);
      });
    return () => abort.abort();
  }, [kind, id]);
  return (error || orders.length > 0) && <section className={panel} data-testid="documentary-related-orders">
    <h2 className="font-semibold">{copy.orders}</h2>
    {error && <p role="alert">{copy.error}</p>}
    <ul className="space-y-1">{orders.map(order => <li key={order.id}>
      <Link className={linkClass} href={`/app/sales-orders/${order.id}`}>{order.orderNo}</Link>
    </li>)}</ul>
  </section>;
}
