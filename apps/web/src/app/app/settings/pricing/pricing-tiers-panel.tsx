'use client';

import { useState, useEffect } from 'react';

interface Tier { id: string; name: string; sortOrder: number; }
interface Contour { id: string; code: string; name: string; tiers: Tier[]; }
interface BrandDiscount { id: string; tierId: string; brandName: string | null; discountPct: number; tier: { name: string; contour: { code: string } }; }
interface MarginFloors { global: number | null; suppliers: Array<{ supplierCompanyId: string; minMarginPct: number }>; }

async function api<T>(path: string, opts?: RequestInit): Promise<T> {
  const res = await fetch(`/api/proxy/pricing-engine${path}`, { credentials: 'include', ...opts });
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).message ?? `Error ${res.status}`);
  return res.json() as Promise<T>;
}

export function PricingTiersPanel() {
  const [contours, setContours] = useState<Contour[]>([]);
  const [discounts, setDiscounts] = useState<BrandDiscount[]>([]);
  const [floors, setFloors] = useState<MarginFloors>({ global: null, suppliers: [] });
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [newTierContour, setNewTierContour] = useState('client');
  const [newTierName, setNewTierName] = useState('');
  const [newDiscTierId, setNewDiscTierId] = useState('');
  const [newDiscBrand, setNewDiscBrand] = useState('');
  const [newDiscPct, setNewDiscPct] = useState('');
  const [globalFloor, setGlobalFloor] = useState('');

  useEffect(() => {
    Promise.all([
      api<{ contours: Contour[] }>('/contours'),
      api<{ items: BrandDiscount[] }>('/brand-discounts'),
      api<MarginFloors>('/margin-floors'),
    ]).then(([c, d, f]) => {
      setContours(c.contours);
      setDiscounts(d.items);
      setFloors(f);
      setGlobalFloor(f.global?.toString() ?? '');
    }).catch(() => {})
      .finally(() => setLoading(false));
  }, []);

  const allTiers = contours.flatMap((c) => c.tiers.map((t) => ({ ...t, contourCode: c.code })));

  async function handleAddTier() {
    if (!newTierName.trim()) return;
    try {
      await api(`/contours/${newTierContour}/tiers`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: newTierName.trim() }),
      });
      setNewTierName('');
      const c = await api<{ contours: Contour[] }>('/contours');
      setContours(c.contours);
      setMsg({ type: 'ok', text: 'Tier added' });
    } catch (err) { setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Error' }); }
  }

  async function handleSaveDiscount() {
    if (!newDiscTierId || !newDiscPct) return;
    try {
      await api('/brand-discounts', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tierId: newDiscTierId, brandName: newDiscBrand.trim() || null, discountPct: parseFloat(newDiscPct) }),
      });
      const d = await api<{ items: BrandDiscount[] }>('/brand-discounts');
      setDiscounts(d.items);
      setNewDiscPct(''); setNewDiscBrand('');
      setMsg({ type: 'ok', text: 'Discount saved' });
    } catch (err) { setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Error' }); }
  }

  async function handleSaveFloor() {
    try {
      await api('/margin-floors/global', {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ minMarginPct: parseFloat(globalFloor) || 0 }),
      });
      setMsg({ type: 'ok', text: 'Floor saved' });
    } catch (err) { setMsg({ type: 'err', text: err instanceof Error ? err.message : 'Error' }); }
  }

  if (loading) return <p className="text-sm text-text-3">Loading pricing tiers...</p>;

  return (
    <div className="grid gap-6">
      {msg && (
        <div className={`rounded-lg px-4 py-2 text-sm ${msg.type === 'ok' ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300' : 'bg-red-50 text-red-700 dark:bg-red-950/30 dark:text-red-300'}`}>
          {msg.text}
        </div>
      )}

      {/* Tiers */}
      <article className="card-surface rounded-lg border p-6">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Client & Dealer tiers</p>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {['client', 'dealer'].map((code) => {
            const c = contours.find((x) => x.code === code);
            return (
              <div key={code} className="rounded-lg border border-border-1 bg-surface-2 p-4">
                <p className="text-sm font-semibold capitalize text-text-2">{code}s</p>
                <div className="mt-2 space-y-1">
                  {c?.tiers.length ? c.tiers.map((t) => (
                    <div key={t.id} className="rounded-lg bg-surface px-3 py-1.5 text-sm text-text-2">{t.name}</div>
                  )) : <p className="text-xs text-text-3">No tiers</p>}
                </div>
              </div>
            );
          })}
        </div>
        <div className="mt-4 flex gap-2">
          <select value={newTierContour} onChange={(e) => setNewTierContour(e.target.value)} className="rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm">
            <option value="client">Client</option><option value="dealer">Dealer</option>
          </select>
          <input value={newTierName} onChange={(e) => setNewTierName(e.target.value)} placeholder="Tier name"
            className="flex-1 rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm" />
          <button onClick={handleAddTier} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">Add</button>
        </div>
      </article>

      {/* Brand × Tier */}
      <article className="card-surface rounded-lg border p-6">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Brand × Tier discounts (from MSRP)</p>
        {discounts.length > 0 && (
          <div className="mt-4 overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border-1 text-start text-xs font-medium uppercase tracking-wide text-text-3">
                  <th className="pb-2 pe-4">Tier</th><th className="pb-2 pe-4">Contour</th><th className="pb-2 pe-4">Brand</th><th className="pb-2">Discount</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border-1">
                {discounts.map((d) => (
                  <tr key={d.id}>
                    <td className="py-2 pe-4 font-medium">{d.tier.name}</td>
                    <td className="py-2 pe-4 text-xs text-text-3">{d.tier.contour.code}</td>
                    <td className="py-2 pe-4">{d.brandName ?? <span className="italic text-text-3">all</span>}</td>
                    <td className="py-2 font-mono tabular-nums">{Number(d.discountPct).toFixed(1)}%</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        <div className="mt-4 flex flex-wrap gap-2">
          <select value={newDiscTierId} onChange={(e) => setNewDiscTierId(e.target.value)} className="rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm">
            <option value="">Tier...</option>
            {allTiers.map((t) => <option key={t.id} value={t.id}>{t.contourCode}: {t.name}</option>)}
          </select>
          <input value={newDiscBrand} onChange={(e) => setNewDiscBrand(e.target.value)} placeholder="Brand (empty=all)" className="w-36 rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm" />
          <input type="number" step="0.1" value={newDiscPct} onChange={(e) => setNewDiscPct(e.target.value)} placeholder="%" className="w-20 rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm" />
          <button onClick={handleSaveDiscount} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">Save</button>
        </div>
      </article>

      {/* Margin floors */}
      <article className="card-surface rounded-lg border p-6">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Margin floors</p>
        <p className="mt-1 text-xs text-text-3">Sales managers see a warning when below floor — without knowing the threshold value.</p>
        <div className="mt-4 flex items-end gap-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-text-3">Global min margin %</label>
            <input type="number" step="0.1" value={globalFloor} onChange={(e) => setGlobalFloor(e.target.value)}
              className="w-28 rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm" />
          </div>
          <button onClick={handleSaveFloor} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white hover:bg-slate-800">Save</button>
        </div>
        {floors.suppliers.length > 0 && (
          <div className="mt-3 space-y-1">
            {floors.suppliers.map((s) => (
              <div key={s.supplierCompanyId} className="flex justify-between rounded-lg bg-surface-2 px-3 py-2 text-sm">
                <span className="font-mono text-xs text-text-3">{s.supplierCompanyId.slice(0, 8)}</span>
                <span className="font-mono tabular-nums">{s.minMarginPct}%</span>
              </div>
            ))}
          </div>
        )}
      </article>
    </div>
  );
}
