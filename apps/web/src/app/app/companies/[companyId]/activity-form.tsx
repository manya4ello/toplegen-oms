'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

const ACTIVITY_TYPES = [
  { value: 'call', label: 'Call' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'email', label: 'Email' },
  { value: 'note', label: 'Note' },
  { value: 'agreement', label: 'Agreement' },
  { value: 'follow_up', label: 'Follow-up' },
];

function todayIso() {
  return new Date().toISOString().slice(0, 10);
}

export function ActivityForm({ companyId }: { companyId: string }) {
  const router = useRouter();
  const [form, setForm] = useState({
    date: todayIso(),
    type: 'call',
    title: '',
    body: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [saved, setSaved] = useState(false);

  async function handleSubmit() {
    if (!form.title.trim()) {
      setError('Title is required');
      return;
    }

    setIsPending(true);
    setError(null);

    const response = await fetch(`/api/companies/${companyId}/activities`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        date: form.date,
        type: form.type,
        title: form.title.trim(),
        body: form.body.trim() || undefined,
      }),
    });

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string }
      | null;

    if (!response.ok || !payload?.ok) {
      setError(payload?.message ?? 'Unable to save activity');
      setIsPending(false);
      return;
    }

    setForm({ date: todayIso(), type: 'call', title: '', body: '' });
    router.refresh();
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
    setIsPending(false);
  }

  return (
    <div className="grid gap-3 rounded-lg border border-slate-200 bg-slate-50 px-4 py-4">
      <p className="text-xs font-medium uppercase tracking-[0.18em] text-slate-500">
        Add activity
      </p>
      <div className="grid gap-2 sm:grid-cols-[1fr_auto_2fr]">
        <input
          type="date"
          value={form.date}
          onChange={(e) => setForm((c) => ({ ...c, date: e.target.value }))}
          className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm"
        />
        <select
          value={form.type}
          onChange={(e) => setForm((c) => ({ ...c, type: e.target.value }))}
          className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm"
        >
          {ACTIVITY_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
        <input
          value={form.title}
          onChange={(e) => setForm((c) => ({ ...c, title: e.target.value }))}
          placeholder="Title"
          className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm"
        />
      </div>
      <textarea
        value={form.body}
        onChange={(e) => setForm((c) => ({ ...c, body: e.target.value }))}
        placeholder="Notes (optional)"
        rows={2}
        className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm resize-none"
      />
      <div className="flex items-center gap-3">
        <button
          type="button"
          disabled={isPending}
          onClick={handleSubmit}
          className="w-fit rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60"
        >
          {isPending ? 'Saving...' : 'Add activity'}
        </button>
        {saved ? <p className="text-sm text-emerald-600">Saved.</p> : null}
        {error ? <p className="text-sm text-red-600">{error}</p> : null}
      </div>
    </div>
  );
}
