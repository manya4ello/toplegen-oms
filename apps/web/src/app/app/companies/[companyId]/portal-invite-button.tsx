'use client';

import { useState } from 'react';

interface Props {
  companyId: string;
  companyName: string;
}

export function PortalInviteButton({ companyId, companyName }: Props) {
  const [open, setOpen] = useState(false);
  const [sending, setSending] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; message: string } | null>(null);
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [canPlace, setCanPlace] = useState(false);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setSending(true);
    setResult(null);
    try {
      const res = await fetch('/api/proxy/portal/invites', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ companyId, companyName, email, name, canPlaceOrders: canPlace }),
      });
      const body = (await res.json()) as { ok: boolean; message: string };
      setResult(body);
      if (body.ok) { setName(''); setEmail(''); setCanPlace(false); }
    } catch {
      setResult({ ok: false, message: 'Request failed. Try again.' });
    } finally {
      setSending(false);
    }
  }

  if (!open) {
    return (
      <button
        type="button"
        onClick={() => setOpen(true)}
        className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-blue-500 hover:text-blue-600"
      >
        Invite to portal
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">Invite to customer portal</p>
        <button type="button" onClick={() => { setOpen(false); setResult(null); }} className="text-xs text-slate-400 hover:text-slate-700">✕</button>
      </div>

      {result ? (
        <div className={`rounded-lg px-4 py-3 text-sm ${result.ok ? 'bg-emerald-50 text-emerald-700' : 'bg-red-50 text-red-700'}`}>
          {result.message}
        </div>
      ) : (
        <form onSubmit={handleSubmit} className="grid gap-3">
          <input
            required
            type="text"
            placeholder="Contact name"
            value={name}
            onChange={e => setName(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
          <input
            required
            type="email"
            placeholder="Email address"
            value={email}
            onChange={e => setEmail(e.target.value)}
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
          <label className="flex items-center gap-2 text-sm text-slate-600 dark:text-slate-400">
            <input type="checkbox" checked={canPlace} onChange={e => setCanPlace(e.target.checked)} className="rounded" />
            Allow placing orders
          </label>
          <button
            type="submit"
            disabled={sending}
            className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            {sending ? 'Sending…' : 'Send invite'}
          </button>
        </form>
      )}
    </div>
  );
}
