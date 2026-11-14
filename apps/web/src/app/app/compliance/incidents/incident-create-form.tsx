'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { IncidentSeverity } from './types';

const SEVERITIES: { value: IncidentSeverity; label: string }[] = [
  { value: 'low',      label: 'Low' },
  { value: 'medium',   label: 'Medium' },
  { value: 'high',     label: 'High' },
  { value: 'critical', label: 'Critical' },
];

function nowDatetimeLocal() {
  const d = new Date();
  // Format: YYYY-MM-DDTHH:mm  (datetime-local expects this)
  const pad = (n: number) => String(n).padStart(2, '0');
  return (
    `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}` +
    `T${pad(d.getHours())}:${pad(d.getMinutes())}`
  );
}

export function IncidentCreateForm() {
  const router = useRouter();
  const [title, setTitle] = useState('');
  const [severity, setSeverity] = useState<IncidentSeverity>('medium');
  const [detectedAt, setDetectedAt] = useState(nowDatetimeLocal);
  const [isIsraeliSevereIncident, setIsIsraeliSevereIncident] = useState(false);
  const [affectedDataTypes, setAffectedDataTypes] = useState('');
  const [notes, setNotes] = useState('');
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!title.trim()) return;

    setIsPending(true);
    setError(null);

    const dataTypes = affectedDataTypes
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    try {
      const res = await fetch('/api/compliance/incidents', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          title: title.trim(),
          severity,
          detectedAt: new Date(detectedAt).toISOString(),
          isIsraeliSevereIncident,
          affectedDataTypes: dataTypes,
          notesJson: notes.trim() ? { text: notes.trim() } : undefined,
        }),
      });

      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        setError(body?.message ?? 'Failed to create incident');
        return;
      }

      // Reset form
      setTitle('');
      setSeverity('medium');
      setDetectedAt(nowDatetimeLocal());
      setIsIsraeliSevereIncident(false);
      setAffectedDataTypes('');
      setNotes('');
      router.refresh();
    } catch {
      setError('Network error — please try again');
    } finally {
      setIsPending(false);
    }
  }

  return (
    <form onSubmit={handleSubmit} className="grid gap-4">
      {/* Row 1: title + severity */}
      <div className="grid gap-3 md:grid-cols-[1fr_180px]">
        <div className="flex flex-col gap-1">
          <label htmlFor="incident-title" className="text-xs font-medium text-slate-500">
            Title <span className="text-rose-500">*</span>
          </label>
          <input
            id="incident-title"
            type="text"
            required
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            placeholder="e.g. Unauthorised access to customer database"
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="incident-severity" className="text-xs font-medium text-slate-500">
            Severity
          </label>
          <select
            id="incident-severity"
            value={severity}
            onChange={(e) => setSeverity(e.target.value as IncidentSeverity)}
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm"
          >
            {SEVERITIES.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </select>
        </div>
      </div>

      {/* Row 2: detectedAt + affected data types */}
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor="incident-detected-at" className="text-xs font-medium text-slate-500">
            Detected at
          </label>
          <input
            id="incident-detected-at"
            type="datetime-local"
            value={detectedAt}
            onChange={(e) => setDetectedAt(e.target.value)}
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm"
          />
        </div>

        <div className="flex flex-col gap-1">
          <label htmlFor="incident-data-types" className="text-xs font-medium text-slate-500">
            Affected data types (comma-separated)
          </label>
          <input
            id="incident-data-types"
            type="text"
            value={affectedDataTypes}
            onChange={(e) => setAffectedDataTypes(e.target.value)}
            placeholder="email, phone, address"
            className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm"
          />
        </div>
      </div>

      {/* Notes */}
      <div className="flex flex-col gap-1">
        <label htmlFor="incident-notes" className="text-xs font-medium text-slate-500">
          Notes
        </label>
        <textarea
          id="incident-notes"
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Initial description: what happened, how it was discovered, immediate steps taken…"
          className="rounded-lg border border-slate-300 px-4 py-2.5 text-sm resize-none"
        />
      </div>

      {/* Israeli severe flag */}
      <label className="flex cursor-pointer items-center gap-2.5 self-start">
        <input
          type="checkbox"
          checked={isIsraeliSevereIncident}
          onChange={(e) => setIsIsraeliSevereIncident(e.target.checked)}
          className="h-4 w-4 rounded border-slate-300 accent-slate-950"
        />
        <span className="text-sm text-slate-700">
          Israeli severe incident (requires notification to INPA)
        </span>
      </label>

      {/* Submit */}
      <div className="flex items-center gap-3">
        <button
          type="submit"
          disabled={isPending || !title.trim()}
          className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? 'Creating…' : 'New Incident'}
        </button>
        {error && <span className="text-sm text-rose-600">{error}</span>}
      </div>
    </form>
  );
}
