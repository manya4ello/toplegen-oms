'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { DsarRequestType } from '@/lib/domain';

const REQUEST_TYPES: { value: DsarRequestType; label: string }[] = [
  { value: 'access', label: 'Access — Right to access data' },
  { value: 'rectification', label: 'Rectification — Correct inaccurate data' },
  { value: 'erasure', label: 'Erasure — Right to be forgotten' },
  { value: 'export', label: 'Export — Portability of data' },
  { value: 'objection', label: 'Objection — Right to object to processing' },
];

interface DsarCreateFormProps {
  onClose: () => void;
}

export function DsarCreateForm({ onClose }: DsarCreateFormProps) {
  const router = useRouter();
  const [form, setForm] = useState({
    subjectEmail: '',
    subjectName: '',
    requestType: 'access' as DsarRequestType,
    notes: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  async function handleSubmit() {
    if (!form.subjectEmail.trim()) {
      setError('Subject email is required');
      return;
    }

    setIsPending(true);
    setError(null);

    const response = await fetch('/api/compliance/dsar', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        subjectEmail: form.subjectEmail.trim(),
        subjectName: form.subjectName.trim() || undefined,
        requestType: form.requestType,
        notes: form.notes.trim() || undefined,
      }),
    });

    const payload = (await response.json().catch(() => null)) as
      | { message?: string }
      | null;

    if (!response.ok) {
      setError(payload?.message ?? 'Unable to create request');
      setIsPending(false);
      return;
    }

    router.refresh();
    onClose();
  }

  return (
    <div className="grid gap-4 rounded-lg border border-blue-100 bg-blue-50 p-5">
      <p className="font-mono text-xs uppercase tracking-[0.22em] text-blue-700">
        New data subject request
      </p>

      <div className="grid gap-3 md:grid-cols-2">
        <div className="grid gap-1.5">
          <label className="text-xs font-medium text-slate-600">
            Subject email <span className="text-red-500">*</span>
          </label>
          <input
            type="email"
            value={form.subjectEmail}
            onChange={(e) => setForm((c) => ({ ...c, subjectEmail: e.target.value }))}
            placeholder="person@example.com"
            className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-slate-950"
          />
        </div>

        <div className="grid gap-1.5">
          <label className="text-xs font-medium text-slate-600">Subject name (optional)</label>
          <input
            type="text"
            value={form.subjectName}
            onChange={(e) => setForm((c) => ({ ...c, subjectName: e.target.value }))}
            placeholder="Full name"
            className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-slate-950"
          />
        </div>
      </div>

      <div className="grid gap-1.5">
        <label className="text-xs font-medium text-slate-600">Request type</label>
        <select
          value={form.requestType}
          onChange={(e) => setForm((c) => ({ ...c, requestType: e.target.value as DsarRequestType }))}
          className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-slate-950"
        >
          {REQUEST_TYPES.map((t) => (
            <option key={t.value} value={t.value}>
              {t.label}
            </option>
          ))}
        </select>
      </div>

      <div className="grid gap-1.5">
        <label className="text-xs font-medium text-slate-600">Internal notes (optional)</label>
        <textarea
          value={form.notes}
          onChange={(e) => setForm((c) => ({ ...c, notes: e.target.value }))}
          placeholder="Context, source of request, or handling instructions"
          rows={3}
          className="resize-none rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none focus:border-slate-950"
        />
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={isPending}
          onClick={handleSubmit}
          className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? 'Creating...' : 'Create request'}
        </button>
        <button
          type="button"
          disabled={isPending}
          onClick={onClose}
          className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 disabled:opacity-60"
        >
          Cancel
        </button>
        {error ? <p className="text-sm text-red-600">{error}</p> : null}
      </div>
    </div>
  );
}
