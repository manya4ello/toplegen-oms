'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ReferenceWorkspace } from '@/lib/domain';

export function ReferenceEditor({ workspace }: { workspace: ReferenceWorkspace }) {
  const router = useRouter();
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const [currency, setCurrency] = useState({ code: '', name: '', symbol: '' });
  const [unitValue, setUnitValue] = useState('');
  const [brandValue, setBrandValue] = useState('');
  const [manufacturerValue, setManufacturerValue] = useState('');
  const [unitPreviousValue, setUnitPreviousValue] = useState('');
  const [brandPreviousValue, setBrandPreviousValue] = useState('');
  const [manufacturerPreviousValue, setManufacturerPreviousValue] = useState('');
  const [category, setCategory] = useState({
    id: '',
    code: '',
    name: '',
    parentId: '',
  });

  async function submit(resource: string, body: Record<string, unknown>, reset: () => void) {
    setIsPending(true);
    setError(null);

    const response = await fetch(`/api/reference-data/${resource}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const payload = (await response.json().catch(() => null)) as { ok?: boolean; message?: string } | null;

    if (!response.ok || !payload?.ok) {
      setError(payload?.message ?? 'Unable to update reference data');
      setIsPending(false);
      return;
    }

    reset();
    router.refresh();
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
    setIsPending(false);
  }

  return (
    <section className="grid gap-6">
      <div className="grid gap-6 xl:grid-cols-2">
        <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Currency</p>
          <div className="mt-4 grid gap-3 md:grid-cols-3">
            <input value={currency.code} onChange={(event) => setCurrency((current) => ({ ...current, code: event.target.value }))} placeholder="Code" className="rounded-lg border border-slate-300 px-4 py-3 text-sm" />
            <input value={currency.name} onChange={(event) => setCurrency((current) => ({ ...current, name: event.target.value }))} placeholder="Name" className="rounded-lg border border-slate-300 px-4 py-3 text-sm" />
            <input value={currency.symbol} onChange={(event) => setCurrency((current) => ({ ...current, symbol: event.target.value }))} placeholder="Symbol" className="rounded-lg border border-slate-300 px-4 py-3 text-sm" />
          </div>
          <button type="button" disabled={isPending} onClick={() => submit('currencies', currency, () => setCurrency({ code: '', name: '', symbol: '' }))} className="mt-4 rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">Save currency</button>
          <div className="mt-4 flex flex-wrap gap-2">
            {workspace.bootstrap.currencies.map((item) => <button key={item.code} type="button" onClick={() => setCurrency(item)} className="rounded-full border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-950 hover:bg-white">{item.code}</button>)}
          </div>
        </article>
        <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Units and brands</p>
          <div className="mt-4 grid gap-4">
            <div className="grid gap-2"><div className="flex gap-3"><input value={unitValue} onChange={(event) => setUnitValue(event.target.value)} placeholder="Unit of measure" className="flex-1 rounded-lg border border-slate-300 px-4 py-3 text-sm" /><button type="button" disabled={isPending} onClick={() => submit('units-of-measure', { value: unitValue, previousValue: unitPreviousValue || undefined }, () => { setUnitValue(''); setUnitPreviousValue(''); })} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">{unitPreviousValue ? 'Update unit' : 'Add unit'}</button></div><div className="flex flex-wrap gap-2">{workspace.bootstrap.unitsOfMeasure.map((item) => <button key={item} type="button" onClick={() => { setUnitValue(item); setUnitPreviousValue(item); }} className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${unitPreviousValue === item ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-950 hover:bg-white'}`}>{item}</button>)}</div></div>
            <div className="grid gap-2"><div className="flex gap-3"><input value={brandValue} onChange={(event) => setBrandValue(event.target.value)} placeholder="Brand" className="flex-1 rounded-lg border border-slate-300 px-4 py-3 text-sm" /><button type="button" disabled={isPending} onClick={() => submit('brands', { value: brandValue, previousValue: brandPreviousValue || undefined }, () => { setBrandValue(''); setBrandPreviousValue(''); })} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">{brandPreviousValue ? 'Update brand' : 'Add brand'}</button></div><div className="flex flex-wrap gap-2">{workspace.bootstrap.brands.map((item) => <button key={item} type="button" onClick={() => { setBrandValue(item); setBrandPreviousValue(item); }} className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${brandPreviousValue === item ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-950 hover:bg-white'}`}>{item}</button>)}</div></div>
            <div className="grid gap-2"><div className="flex gap-3"><input value={manufacturerValue} onChange={(event) => setManufacturerValue(event.target.value)} placeholder="Manufacturer" className="flex-1 rounded-lg border border-slate-300 px-4 py-3 text-sm" /><button type="button" disabled={isPending} onClick={() => submit('manufacturers', { value: manufacturerValue, previousValue: manufacturerPreviousValue || undefined }, () => { setManufacturerValue(''); setManufacturerPreviousValue(''); })} className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">{manufacturerPreviousValue ? 'Update manufacturer' : 'Add manufacturer'}</button></div><div className="flex flex-wrap gap-2">{workspace.bootstrap.manufacturers.map((item) => <button key={item} type="button" onClick={() => { setManufacturerValue(item); setManufacturerPreviousValue(item); }} className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${manufacturerPreviousValue === item ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-950 hover:bg-white'}`}>{item}</button>)}</div></div>
          </div>
        </article>
      </div>
      <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Category</p>
        <div className="mt-4 grid gap-3 md:grid-cols-3">
          <input value={category.code} onChange={(event) => setCategory((current) => ({ ...current, code: event.target.value }))} placeholder="Code" className="rounded-lg border border-slate-300 px-4 py-3 text-sm" />
          <input value={category.name} onChange={(event) => setCategory((current) => ({ ...current, name: event.target.value }))} placeholder="Name" className="rounded-lg border border-slate-300 px-4 py-3 text-sm" />
          <select value={category.parentId} onChange={(event) => setCategory((current) => ({ ...current, parentId: event.target.value }))} className="rounded-lg border border-slate-300 px-4 py-3 text-sm">
            <option value="">No parent</option>
            {workspace.bootstrap.categories.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </div>
        <button type="button" disabled={isPending} onClick={() => submit('categories', { id: category.id || undefined, code: category.code, name: category.name, parentId: category.parentId || null }, () => setCategory({ id: '', code: '', name: '', parentId: '' }))} className="mt-4 rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">Save category</button>
        <div className="mt-4 flex flex-wrap gap-2">
          {workspace.bootstrap.categories.map((item) => <button key={item.id} type="button" onClick={() => setCategory({ id: item.id, code: item.code, name: item.name, parentId: item.parentId ?? '' })} className="rounded-full border border-slate-300 bg-slate-50 px-3 py-1.5 text-xs font-medium text-slate-700 transition hover:border-slate-950 hover:bg-white">{item.code}</button>)}
        </div>
      </article>
      {saved ? <p className="text-sm text-emerald-600">Saved successfully.</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </section>
  );
}
