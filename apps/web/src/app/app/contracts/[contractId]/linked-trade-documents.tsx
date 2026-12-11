'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import type { Locale } from '@/lib/i18n';
import { contractCopy } from '../../trade-records/direct-trade-contract';

type Entry = { id: string; recordNo?: string; shipmentNo?: string; carrierName?: string | null; trackingRef?: string | null };
export function LinkedTradeDocuments({ contractId, section, locale }: { contractId: string; section: 'trades' | 'shipments'; locale: Locale }) {
  const c = contractCopy[locale];
  const [rows, setRows] = useState<Entry[]>([]);
  const [offset, setOffset] = useState(0);
  const [next, setNext] = useState<number | null>(null);
  const [attempt, retry] = useState(0);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    const abort = new AbortController();
    setStatus('loading');
    void fetch('/api/proxy/trade-contracts/' + contractId + '/' + section + '?limit=50&offset=' + offset, { signal: abort.signal })
      .then(async response => {
        if (!response.ok) throw new Error();
        const page: { items: Entry[]; nextOffset: number | null } = await response.json();
        if (abort.signal.aborted) return;
        setRows(previous => offset === 0 ? page.items : [...new Map([...previous, ...page.items].map(item => [item.id, item])).values()]);
        setNext(page.nextOffset);
        setStatus('ready');
      }).catch(() => { if (!abort.signal.aborted) setStatus('error'); });
    return () => abort.abort();
  }, [contractId, section, offset, attempt]);
  return <section className="space-y-2 rounded-card border border-[var(--border-1)] bg-[var(--bg-surface)] p-5">
    <h2 className="text-sm font-semibold">{c[section]}</h2>
    <ul className="divide-y divide-[var(--border-1)] text-sm">{rows.map(row => <li key={row.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
      <Link className="underline" href={'/app/' + (section === 'trades' ? 'trade-records' : 'shipments') + '/' + row.id}>
        <bdi>{row.recordNo ?? row.shipmentNo}</bdi></Link>
      {row.trackingRef && <bdi>{[row.carrierName, row.trackingRef].filter(Boolean).join(' · ')}</bdi>}
    </li>)}</ul>
    {status === 'ready' && !rows.length && <p className="text-sm">{c.empty}</p>}
    {status === 'loading' && <p role="status">{c.loading}</p>}
    {status === 'error' && <p role="alert">{c.error} <button type="button" className="underline" onClick={() => retry(x => x + 1)}>{c.retry}</button></p>}
    {status === 'ready' && next !== null && <button type="button" className="min-h-10 underline" onClick={() => setOffset(next)}>{c.more}</button>}
  </section>;
}
