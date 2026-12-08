'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState, type FormEvent } from 'react';
import { useLocale } from '@/components/providers';
import type { DirectTradeRecordItem, DirectTradeSourceMail } from '@/lib/domain';
import { DirectTradeSourceMailFields, emptySourceMail, sourceMailCopy, sourceMailError, sourceMailRequest, validSourceMail } from '../direct-trade-source-mail-fields';

export function DirectTradeSourceMailPanel({ record, canEdit }: { record: DirectTradeRecordItem; canEdit: boolean }) {
  const router = useRouter();
  const { locale } = useLocale();
  const c = sourceMailCopy[locale];
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(emptySourceMail);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const pending = useRef<{ key: string; body: { sourceMail: DirectTradeSourceMail; expectedUpdatedAt: string } } | null>(null);
  const inFlight = useRef(false);
  const source = record.sourceMail;

  async function save(event: FormEvent) {
    event.preventDefault();
    if (inFlight.current) return;
    const sourceMail = sourceMailRequest(draft);
    if (!sourceMail || !validSourceMail(sourceMail)) {
      setMessage(c.invalid); return;
    }
    const command = pending.current ?? { key: crypto.randomUUID(), body: { sourceMail, expectedUpdatedAt: record.updatedAt } };
    pending.current = command;
    inFlight.current = true;
    setBusy(true);
    setMessage('');
    try {
      const response = await fetch(`/api/proxy/direct-trade-records/${encodeURIComponent(record.id)}/source-mail`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.key },
        body: JSON.stringify(command.body), signal: AbortSignal.timeout(20_000),
      });
      const result = await response.json();
      if (!response.ok) {
        if (response.status < 500) pending.current = null;
        setMessage(sourceMailError(result.code, locale) ?? c.failed);
        if (result.code === 'DIRECT_TRADE_CHANGED') router.refresh();
        return;
      }
      pending.current = null;
      setOpen(false);
      router.refresh();
    } catch {
      setMessage(c.failed);
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return <section data-testid="direct-trade-source-mail" className="min-w-0 space-y-2 border-t border-[var(--border-1)] pt-3">
    <h2 className="text-sm font-medium">{c.title}</h2>
    {source?.kind === 'provider' && <p className="break-all text-sm"><bdi>{c[source.provider]} · {source.mailbox} · {source.externalId}</bdi></p>}
    {source?.inboxHref && <Link className="inline-block text-sm text-[var(--accent)] underline" data-testid="source-mail-inbox-link" href={source.inboxHref}>{c.open}</Link>}
    {source?.kind === 'provider' && !source.inboxHref && <p className="text-sm text-[var(--text-2)]">{c.pending}</p>}
    {!source && !open && (canEdit ? <button type="button" data-testid="source-mail-add" className="text-sm text-[var(--accent)] underline" onClick={() => setOpen(true)}>{c.add}</button> : <p className="text-sm text-[var(--text-2)]">{c.none}</p>)}
    {canEdit && !source && open && <form onSubmit={save} className="space-y-2">
      <fieldset disabled={busy || Boolean(pending.current)}><DirectTradeSourceMailFields value={draft} onChange={setDraft} /></fieldset>
      {message && <p role="alert" className="text-sm text-[var(--text-2)]">{message}</p>}
      <div className="flex flex-wrap gap-2">
        <button className="min-h-9 rounded-md bg-[var(--accent)] px-3 text-sm text-white" type="submit" disabled={busy || !draft.kind} data-testid="source-mail-save">{c.save}</button>
        <button className="min-h-9 rounded-md border border-[var(--border-2)] px-3 text-sm" type="button" disabled={busy} onClick={() => { setOpen(false); setMessage(''); }}>{c.cancel}</button>
      </div>
    </form>}
  </section>;
}
