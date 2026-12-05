'use client';

import { useState, useCallback, useRef } from 'react';
import { ConfirmDialog } from '@/components/confirm-dialog';
import type {
  LandedCostSummary,
  LandedCostLinkedEntityType,
  LandedCostType,
  LandedCostDistributionMethod,
} from '@/lib/domain';

const COST_TYPE_LABELS: Record<LandedCostType, string> = {
  freight: 'Freight',
  customs: 'Customs',
  insurance: 'Insurance',
  handling: 'Handling',
  other: 'Other',
};

const DISTRIBUTION_LABELS: Record<LandedCostDistributionMethod, string> = {
  by_value: 'By value',
  by_weight: 'By weight',
  equal: 'Equal',
};

interface Props {
  entityType: LandedCostLinkedEntityType;
  entityId: string;
  entityNo: string;
  token: string;
  canManage: boolean;
}

export function LandedCostSection({ entityType, entityId, entityNo, token, canManage }: Props) {
  const [summary, setSummary] = useState<LandedCostSummary | null>(null);
  const [loading, setLoading] = useState(false);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [showForm, setShowForm] = useState(false);
  const pendingKeys = useRef(new Map<string, string>());
  const [submitting, setSubmitting] = useState(false);
  const [form, setForm] = useState({
    costType: 'freight' as LandedCostType,
    description: '',
    amount: '',
    currencyCode: 'ILS',
    distributionMethod: 'by_value' as LandedCostDistributionMethod,
    notes: '',
  });

  const fetchSummary = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/proxy/landed-cost/${entityType}/${entityId}`, {
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data: LandedCostSummary = await res.json();
      setSummary(data);
      setLoaded(true);
    } catch (e) {
      setError(String(e));
    } finally {
      setLoading(false);
    }
  }, [entityType, entityId, token]);

  const handleLoad = () => {
    void fetchSummary();
  };

  const handleDelete = async (entryId: string) => {
    try {
      const res = await fetch(`/api/proxy/landed-cost/${entryId}`, {
        method: 'DELETE',
        headers: { Authorization: `Bearer ${token}` },
        credentials: 'include',
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      void fetchSummary();
    } catch (e) {
      setError(`Delete failed: ${String(e)}`);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSubmitting(true);
    try {
      const body = JSON.stringify({
        linkedEntityType: entityType,
        linkedEntityId: entityId,
        linkedEntityNo: entityNo,
        ...form,
        notes: form.notes || undefined,
      });
      const key = pendingKeys.current.get(body) ?? crypto.randomUUID();
      pendingKeys.current.set(body, key);
      const res = await fetch('/api/proxy/landed-cost', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
          'Idempotency-Key': key,
        },
        credentials: 'include',
        body,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      pendingKeys.current.delete(body);
      setShowForm(false);
      setForm({
        costType: 'freight',
        description: '',
        amount: '',
        currencyCode: 'ILS',
        distributionMethod: 'by_value',
        notes: '',
      });
      void fetchSummary();
    } catch (e) {
      setError(`Failed to add entry: ${String(e)}`);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <ConfirmDialog
        open={confirmDeleteId !== null}
        variant="danger"
        title="Delete landed cost entry?"
        body="This will remove the entry and redistribute costs. This action cannot be undone."
        confirmLabel="Delete"
        cancelLabel="Cancel"
        onConfirm={() => { void handleDelete(confirmDeleteId!); setConfirmDeleteId(null); }}
        onCancel={() => setConfirmDeleteId(null)}
      />
      <div className="flex items-center justify-between">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Landed Cost</p>
        <div className="flex gap-2">
          {canManage && loaded && (
            <button
              onClick={() => setShowForm((v) => !v)}
              className="rounded-full bg-slate-950 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-slate-800"
            >
              + Add entry
            </button>
          )}
          {!loaded && (
            <button
              onClick={handleLoad}
              disabled={loading}
              className="rounded-full border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-950 disabled:opacity-50"
            >
              {loading ? 'Loading…' : 'Load'}
            </button>
          )}
          {loaded && (
            <button
              onClick={handleLoad}
              disabled={loading}
              className="rounded-full border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-950 disabled:opacity-50"
            >
              {loading ? '…' : 'Refresh'}
            </button>
          )}
        </div>
      </div>

      {error && (
        <p className="mt-3 rounded-lg bg-red-50 px-4 py-2 text-sm text-red-700">{error}</p>
      )}

      {!loaded && !loading && !error && (
        <p className="mt-4 text-sm text-slate-500">Click Load to view landed cost entries.</p>
      )}

      {loaded && summary && (
        <div className="mt-4 grid gap-4">
          {/* Warnings */}
          {summary.distributionWarnings.length > 0 && (
            <div className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800">
              {summary.distributionWarnings.map((w, i) => <p key={i}>{w}</p>)}
            </div>
          )}

          {/* Total */}
          <div className="rounded-lg bg-slate-50 px-4 py-3 text-sm">
            <span className="text-slate-500">Total landed cost: </span>
            <span className="font-semibold text-slate-950">{summary.totalLandedCost}</span>
          </div>

          {/* Entries */}
          {summary.entries.length === 0 ? (
            <p className="text-sm text-slate-500">No entries yet.</p>
          ) : (
            <div className="grid gap-2">
              {summary.entries.map((entry) => (
                <div key={entry.id} className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-medium text-slate-950">{entry.description}</span>
                      <span className="ms-2 rounded-full bg-slate-200 px-2 py-0.5 text-xs text-slate-600">
                        {COST_TYPE_LABELS[entry.costType]}
                      </span>
                      <span className="ms-1 rounded-full bg-slate-100 px-2 py-0.5 text-xs text-slate-500">
                        {DISTRIBUTION_LABELS[entry.distributionMethod]}
                      </span>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <span className="font-semibold text-slate-950">{entry.amount} {entry.currencyCode}</span>
                      {canManage && (
                        <button
                          onClick={() => setConfirmDeleteId(entry.id)}
                          className="text-xs text-red-500 hover:text-red-700"
                        >
                          Delete
                        </button>
                      )}
                    </div>
                  </div>
                  {entry.notes && <p className="mt-1 text-slate-500">{entry.notes}</p>}
                  {entry.distributedJson && entry.distributedJson.length > 0 && (
                    <div className="mt-2 grid gap-1 border-t border-slate-200 pt-2">
                      <p className="text-xs font-medium text-slate-500">Distribution per line:</p>
                      {entry.distributedJson.map((d) => (
                        <div key={d.lineNo} className="flex justify-between text-xs text-slate-600">
                          <span>#{d.lineNo} {d.productName} ×{d.quantity}</span>
                          <span>{d.costShare} ({d.costPerUnit}/unit)</span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* Per-line summary */}
          {summary.perLineSummary.length > 0 && (
            <div>
              <p className="mb-2 font-mono text-xs uppercase tracking-[0.18em] text-slate-500">Cost per unit summary</p>
              <div className="overflow-x-auto rounded-lg border border-slate-200">
                <table className="w-full text-sm">
                  <thead>
                    <tr className="border-b border-slate-200 bg-slate-50 text-start text-xs text-slate-500">
                      <th className="px-4 py-2">#</th>
                      <th className="px-4 py-2">Product</th>
                      <th className="px-4 py-2 text-end">PO price/unit</th>
                      <th className="px-4 py-2 text-end">Added/unit</th>
                      <th className="px-4 py-2 text-end">Landed/unit</th>
                    </tr>
                  </thead>
                  <tbody>
                    {summary.perLineSummary.map((line) => (
                      <tr key={line.lineNo} className="border-b border-slate-100 last:border-0">
                        <td className="px-4 py-2 text-slate-500">{line.lineNo}</td>
                        <td className="px-4 py-2">{line.productName}</td>
                        <td className="px-4 py-2 text-end">{line.poUnitPrice}</td>
                        <td className="px-4 py-2 text-end text-amber-700">+{line.landedCostAdded}</td>
                        <td className="px-4 py-2 text-end font-semibold">{line.totalLandedCostPerUnit}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Add entry form */}
      {showForm && canManage && (
        <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 grid gap-3 rounded-lg border border-slate-200 bg-slate-50 p-4">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">New landed cost entry</p>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Cost type</label>
              <select
                value={form.costType}
                onChange={(e) => setForm((f) => ({ ...f, costType: e.target.value as LandedCostType }))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
                required
              >
                {(Object.entries(COST_TYPE_LABELS) as [LandedCostType, string][]).map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Distribution method</label>
              <select
                value={form.distributionMethod}
                onChange={(e) => setForm((f) => ({ ...f, distributionMethod: e.target.value as LandedCostDistributionMethod }))}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
                required
              >
                {(Object.entries(DISTRIBUTION_LABELS) as [LandedCostDistributionMethod, string][]).map(([v, l]) => (
                  <option key={v} value={v}>{l}</option>
                ))}
              </select>
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Description</label>
            <input
              type="text"
              value={form.description}
              onChange={(e) => setForm((f) => ({ ...f, description: e.target.value }))}
              placeholder="e.g. Sea freight Israel–Ashdod"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
              required
            />
          </div>

          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Amount</label>
              <input
                type="text"
                inputMode="decimal"
                value={form.amount}
                onChange={(e) => setForm((f) => ({ ...f, amount: e.target.value }))}
                placeholder="0.00"
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
                required
              />
            </div>
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-600">Currency</label>
              <input
                type="text"
                value={form.currencyCode}
                onChange={(e) => setForm((f) => ({ ...f, currencyCode: e.target.value.toUpperCase() }))}
                placeholder="ILS"
                maxLength={3}
                className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
                required
              />
            </div>
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-600">Notes (optional)</label>
            <textarea
              value={form.notes}
              onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
              rows={2}
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-base text-sm focus:outline-none focus:ring-2 focus:ring-slate-950"
            />
          </div>

          <div className="flex gap-2">
            <button
              type="submit"
              disabled={submitting}
              className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              {submitting ? 'Saving…' : 'Add entry'}
            </button>
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="rounded-full border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950"
            >
              Cancel
            </button>
          </div>
        </form>
      )}
    </article>
  );
}
