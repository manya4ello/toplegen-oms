'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { Dict } from '@/lib/i18n';

const CATEGORIES = ['onboarding', 'technical', 'billing', 'order', 'product', 'other'] as const;
const PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;

export function CreateTicketButton({ labels }: { labels: Dict['pages']['support'] }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({ subject: '', description: '', category: 'other', priority: 'normal' });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.subject.trim()) { setError(labels.subjectRequired); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/proxy/support/tickets', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(form),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { message?: string };
        throw new Error(data.message ?? labels.submitFailed);
      }
      const data = await res.json() as { id: string };
      setOpen(false);
      router.push(`/app/support/${data.id}`);
    } catch (err) {
      setError(err instanceof Error ? err.message : labels.submitFailed);
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)}
        className="rounded-full bg-slate-950 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800">
        + {labels.newTicket}
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <div className="mb-4 flex items-center justify-between">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">{labels.contactSupport}</p>
        <button onClick={() => { setOpen(false); setError(null); }} className="text-xs text-slate-400 hover:text-slate-700">{labels.cancel}</button>
      </div>
      <form onSubmit={handleSubmit} className="grid gap-4">
        <label className="grid gap-1 text-sm text-text-2">
          {labels.subject}
          <input value={form.subject} onChange={(e) => setForm((c) => ({ ...c, subject: e.target.value }))}
            required className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-text-1" />
        </label>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="grid gap-1 text-sm text-text-2">
            {labels.category}
            <select value={form.category} onChange={(e) => setForm((c) => ({ ...c, category: e.target.value }))}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-text-1">
              {CATEGORIES.map((category) => <option key={category} value={category}>{labels.categories[category]}</option>)}
            </select>
          </label>
          <label className="grid gap-1 text-sm text-text-2">
            {labels.priority}
            <select value={form.priority} onChange={(e) => setForm((c) => ({ ...c, priority: e.target.value }))}
              className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2.5 text-sm text-text-1">
              {PRIORITIES.map((priority) => <option key={priority} value={priority}>{labels.priorities[priority]}</option>)}
            </select>
          </label>
        </div>
        <label className="grid gap-1 text-sm text-text-2">
          {labels.descriptionLabel}
          <textarea value={form.description} onChange={(e) => setForm((c) => ({ ...c, description: e.target.value }))}
            rows={4} placeholder={labels.description} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 text-sm text-text-1 resize-none" />
        </label>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button type="submit" disabled={saving}
          className="w-fit rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white disabled:opacity-50 hover:bg-slate-800">
          {saving ? labels.submitting : labels.submit}
        </button>
      </form>
    </div>
  );
}
