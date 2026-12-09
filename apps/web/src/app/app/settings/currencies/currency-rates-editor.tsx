'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { CurrencyRatesWorkspace } from '@/lib/domain';

const SOURCE_LABELS: Record<string, string> = {
  manual: 'Manual',
  bank_of_israel: 'Bank of Israel (stored date)',
  bank_of_israel_published: 'Bank of Israel (publication date)',
  bank_of_israel_observed: 'Bank of Israel (observation date)',
  open_exchange_rates_published: 'open.er-api (publication date)',
  ecb: 'ECB',
};

export function CurrencyRatesEditor({ workspace }: { workspace: CurrencyRatesWorkspace }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const today = new Date().toISOString().slice(0, 10);
  const [manualForm, setManualForm] = useState({
    fromCurrency: 'USD',
    toCurrency: 'ILS',
    rate: '',
    rateDate: today,
  });

  async function handleFetch() {
    setIsPending(true);
    setError(null);
    setSuccess(null);

    try {
      const res = await fetch('/api/currencies/rates/fetch', { method: 'POST' });
      const payload = (await res.json().catch(() => null)) as {
        ok?: boolean;
        message?: string;
        persisted?: number;
      } | null;

      if (!res.ok) {
        setError(payload?.message ?? 'Failed to fetch from Bank of Israel');
        return;
      }
      if (!payload?.ok) {
        setError(payload?.message ?? 'Bank of Israel returned no rates');
        return;
      }

      const n = payload.persisted ?? 0;
      setSuccess(`Updated ${n} rate${n === 1 ? '' : 's'} from Bank of Israel`);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Network error');
    } finally {
      setIsPending(false);
    }
  }

  async function handleManualSubmit(e: React.FormEvent) {
    e.preventDefault();
    setIsPending(true);
    setError(null);

    const res = await fetch('/api/currencies/rates/manual', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(manualForm),
    });
    const payload = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;

    setIsPending(false);

    if (!res.ok || !payload?.ok) {
      setError(payload?.message ?? 'Failed to save rate');
      return;
    }

    setManualForm((prev) => ({ ...prev, rate: '' }));
    router.refresh();
  }

  return (
    <div className="grid gap-6">
      {error && (
        <div className="rounded-lg border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700">{error}</div>
      )}
      {success && (
        <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700">{success}</div>
      )}

      <article className="rounded-lg border border-cyan-200 bg-cyan-50 p-6 dark:border-cyan-900/40 dark:bg-cyan-950/30">
        <div className="flex items-center justify-between gap-4">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-cyan-900 dark:text-cyan-300">Automatic update</p>
            <h2 className="mt-2 text-lg font-semibold text-text-1">Bank of Israel</h2>
            <p className="mt-1 text-sm text-text-2">Fetches the latest Bank of Israel rates and shows their publication or observation date.</p>
          </div>
          <button
            onClick={handleFetch}
            disabled={isPending}
            className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            {isPending ? 'Fetching...' : 'Fetch rates'}
          </button>
        </div>
      </article>

      <article className="card-surface rounded-lg border p-6">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Manual entry</p>
        <form onSubmit={handleManualSubmit} className="mt-4 grid gap-4 sm:grid-cols-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-text-2">From currency</label>
            <select
              value={manualForm.fromCurrency}
              onChange={(e) => setManualForm((prev) => ({ ...prev, fromCurrency: e.target.value }))}
              className="w-full rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm"
            >
              {workspace.availableCurrencies.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-text-2">To currency</label>
            <input
              type="text"
              value={manualForm.toCurrency}
              readOnly
              className="w-full rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm text-text-3"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-text-2">Rate</label>
            <input
              type="number"
              step="0.000001"
              min="0"
              required
              value={manualForm.rate}
              onChange={(e) => setManualForm((prev) => ({ ...prev, rate: e.target.value }))}
              placeholder="e.g. 3.68"
              className="w-full rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm"
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-text-2">Date</label>
            <input
              type="date"
              required
              value={manualForm.rateDate}
              onChange={(e) => setManualForm((prev) => ({ ...prev, rateDate: e.target.value }))}
              className="w-full rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm"
            />
          </div>
          <div className="sm:col-span-4 flex justify-end">
            <button
              type="submit"
              disabled={isPending}
              className="rounded-full bg-slate-950 px-6 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              {isPending ? 'Saving...' : 'Save rate'}
            </button>
          </div>
        </form>
      </article>

      <article className="card-surface rounded-lg border p-6">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Current rates (latest per pair)</p>
        <div className="mt-4 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border-1 text-start text-xs font-medium uppercase tracking-wider text-text-3">
                <th className="pb-3 pe-6">Pair</th>
                <th className="pb-3 pe-6">Rate</th>
                <th className="pb-3 pe-6">Date</th>
                <th className="pb-3 pe-6">Source</th>
                <th className="pb-3">Updated</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-1">
              {workspace.latestRates.length === 0 && (
                <tr><td colSpan={5} className="py-4 text-text-3">No rates recorded yet</td></tr>
              )}
              {workspace.latestRates.map((r) => (
                <tr key={r.id}>
                  <td className="py-3 pe-6 font-medium text-text-1">{r.fromCurrency}/{r.toCurrency}</td>
                  <td className="py-3 pe-6 tabular-nums">{r.rate}</td>
                  <td className="py-3 pe-6 tabular-nums">{r.rateDate}</td>
                  <td className="py-3 pe-6">
                    <span className="rounded-full border border-border-1 bg-surface-2 px-2 py-0.5 text-xs text-text-2">
                      {SOURCE_LABELS[r.source] ?? r.source}
                    </span>
                  </td>
                  <td className="py-3 tabular-nums text-xs text-text-3">
                    {r.createdAt
                      ? new Date(r.createdAt).toLocaleString('en-GB', {
                          day: '2-digit',
                          month: '2-digit',
                          year: 'numeric',
                          hour: '2-digit',
                          minute: '2-digit',
                        })
                      : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>
    </div>
  );
}
