'use client';

import { DirectoryField } from '@/components/directory-field';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function CreateTrialButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    clientCompanyId: '',
    clientContactId: '',
    clientCompanyName: '',
    clientContactName: '',
    responsibleUser: '',
    dueAt: '',
    notes: '',
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.clientCompanyName.trim()) { setError('Company name is required'); return; }
    if (!form.responsibleUser.trim()) { setError('Responsible user is required'); return; }
    setSaving(true);
    setError(null);

    const body = {
      clientCompanyId: form.clientCompanyId,
      clientCompanyName: form.clientCompanyName.trim(),
      clientContactName: form.clientContactName.trim() || undefined,
      responsibleUser: form.responsibleUser.trim(),
      dueAt: form.dueAt || undefined,
      notes: form.notes.trim() || undefined,
      items: [],
    };

    try {
      const res = await fetch('/api/proxy/trials', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { message?: string };
        throw new Error(data.message ?? 'Failed to create trial');
      }
      const data = await res.json() as { trialCase?: { id: string } };
      setOpen(false);
      if (data.trialCase?.id) {
        router.push(`/app/trials/${data.trialCase.id}`);
      } else {
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error');
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded-full bg-slate-950 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800"
      >
        + New trial
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <div className="mb-4 flex items-center justify-between">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">New trial / demo</p>
        <button onClick={() => { setOpen(false); setError(null); }} className="text-xs text-slate-400 hover:text-slate-700">Cancel</button>
      </div>
      <form onSubmit={handleSubmit} className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Company *</label>
            <DirectoryField kind="company" companyRole="customer" value={form.clientCompanyId} selectedLabel={form.clientCompanyName} label="Customer company" onChange={(clientCompanyId, clientCompanyName) => setForm(c => ({ ...c, clientCompanyId, clientCompanyName, clientContactId: '', clientContactName: '' }))} required />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Contact name</label>
            <DirectoryField kind="contact" companyId={form.clientCompanyId} value={form.clientContactId} selectedLabel={form.clientContactName} label="Contact person" onChange={(clientContactId, clientContactName) => setForm(c => ({ ...c, clientContactId, clientContactName }))} />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Responsible *</label>
            <DirectoryField kind="employeeName" value={form.responsibleUser} onChange={next => setForm((c) => ({ ...c, responsibleUser: next }))} label="Manager name" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Due date</label>
            <input type="date" value={form.dueAt} onChange={(e) => setForm((c) => ({ ...c, dueAt: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" />
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Notes</label>
          <textarea value={form.notes} onChange={(e) => setForm((c) => ({ ...c, notes: e.target.value }))}
            rows={2} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm resize-none" />
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button type="submit" disabled={saving}
          className="w-fit rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white disabled:opacity-50 hover:bg-slate-800">
          {saving ? 'Creating…' : 'Create trial'}
        </button>
      </form>
    </div>
  );
}
