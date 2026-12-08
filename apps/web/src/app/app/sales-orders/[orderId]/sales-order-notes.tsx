'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';
import { salesOrderNotesCopy } from '../sales-order-notes-copy';

export function SalesOrderNotes({ orderId, notes, updatedAt, editable }: {
  orderId: string;
  notes: string;
  updatedAt?: string;
  editable: boolean;
}) {
  const { locale } = useLocale();
  const copy = salesOrderNotesCopy[locale];
  const router = useRouter();
  const [draft, setDraft] = useState<{ notes: string; expectedUpdatedAt: string }>();
  const [lastSaved, setLastSaved] = useState<{ notes: string; updatedAt: string }>();
  const [saving, setSaving] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<'stale' | 'failed'>();
  const current = lastSaved && (!updatedAt || lastSaved.updatedAt > updatedAt) ? lastSaved : { notes, updatedAt };
  const currentVersion = current.updatedAt;
  const changed = draft !== undefined && draft.notes.trim() !== current.notes;

  return <section className="grid gap-3 rounded-card border border-border-1 bg-surface p-4" aria-labelledby="sales-order-notes-heading">
    <h2 id="sales-order-notes-heading" className="text-sm font-semibold text-text-1">{copy.notes}</h2>
    {editable && currentVersion ? <form className="grid gap-2" onSubmit={async event => {
      event.preventDefault();
      if (saving || error === 'stale' || !changed) return;
      setSaving(true);
      setError(undefined);
      setSaved(false);
      try {
        const result = await fetch(`/api/proxy/sales-orders/${encodeURIComponent(orderId)}/notes`, {
          method: 'PATCH', headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(draft),
        });
        if (!result.ok) {
          setError(result.status === 409 ? 'stale' : 'failed');
          return;
        }
        setLastSaved(await result.json() as { notes: string; updatedAt: string });
        setDraft(undefined);
        setSaved(true);
        router.refresh();
      } catch {
        setError('failed');
      } finally {
        setSaving(false);
      }
    }}>
      <textarea aria-labelledby="sales-order-notes-heading" className="rounded-input border border-border-1 bg-surface px-3 py-2 text-sm text-text-1"
        rows={3} maxLength={30_000} value={draft?.notes ?? current.notes} disabled={saving} onChange={event => {
          setDraft(event.target.value === current.notes ? undefined : {
            notes: event.target.value,
            expectedUpdatedAt: draft?.expectedUpdatedAt ?? currentVersion,
          });
          setSaved(false);
        }} />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" disabled={saving || error === 'stale' || !changed}>{saving ? copy.saving : copy.save}</Button>
        {saved && <span role="status" className="text-sm text-text-2">{copy.saved}</span>}
        {error && <span role="alert" className="text-sm text-tone-critical-fg">{copy[error]}</span>}
        {error === 'stale' && <Button type="button" variant="secondary" onClick={() => {
          setDraft(undefined);
          setError(undefined);
          router.refresh();
        }}>{copy.discard}</Button>}
      </div>
    </form> : <p className="whitespace-pre-wrap break-words text-sm text-text-2">{current.notes || copy.empty}</p>}
  </section>;
}
