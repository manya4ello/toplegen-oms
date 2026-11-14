'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { SecurityIncidentDto, IncidentStatus } from './types';

const STATUSES: { value: IncidentStatus; label: string }[] = [
  { value: 'open',      label: 'Open' },
  { value: 'contained', label: 'Contained' },
  { value: 'resolved',  label: 'Resolved' },
  { value: 'closed',    label: 'Closed' },
];

export function IncidentUpdateForm({ incident }: { incident: SecurityIncidentDto }) {
  const router = useRouter();
  const [status, setStatus] = useState<IncidentStatus>(incident.status);
  const [notes, setNotes] = useState(incident.notesJson?.text ?? '');
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setIsPending(true);
    setError(null);
    setSaved(false);

    try {
      const res = await fetch(`/api/compliance/incidents/${incident.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          status,
          notesJson: notes.trim() ? { text: notes.trim() } : undefined,
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        setError(body?.message ?? 'Failed to update incident');
        return;
      }

      setSaved(true);
      router.refresh();
    } catch {
      setError('Network error — please try again');
    } finally {
      setIsPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-3">
      <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-400">
        Update incident
      </p>

      <div className="grid gap-3 md:grid-cols-[200px_1fr]">
        <div className="flex flex-col gap-1">
          <label htmlFor={`status-${incident.id}`} className="text-xs font-medium text-slate-500">
            Status
          </label>
          <select
            id={`status-${incident.id}`}
            value={status}
            onChange={(e) => setStatus(e.target.value as IncidentStatus)}
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm"
          >
            {STATUSES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor={`notes-${incident.id}`} className="text-xs font-medium text-slate-500">
            Notes
          </label>
          <textarea
            id={`notes-${incident.id}`}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            rows={3}
            placeholder="Describe actions taken, timeline, scope…"
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm resize-none"
          />
        </div>
      </div>

      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={isPending}
          className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? 'Saving…' : 'Save update'}
        </button>
        {saved && (
          <span className="text-sm font-medium text-emerald-600">Saved</span>
        )}
        {error && (
          <span className="text-sm text-rose-600">{error}</span>
        )}
      </div>
    </form>
  );
}
