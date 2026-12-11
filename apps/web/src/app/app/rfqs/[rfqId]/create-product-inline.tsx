'use client';

import { DirectoryField } from '@/components/directory-field';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function CreateProductInline({ onCreated }: { onCreated?: (productId: string, name: string) => void }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    defaultName: '',
    manufacturerPartNumber: '',
    manufacturer: '',
    category: '',
    brand: '',
    internalCode: '',
    baseUom: 'pcs',
  });

  async function handleCreate() {
    if (!form.defaultName.trim()) { setError('Product name is required'); return; }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/proxy/products', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          defaultName: form.defaultName.trim(),
          internalCode: form.internalCode.trim() || form.defaultName.trim().slice(0, 20).toUpperCase().replace(/\s+/g, '-'),
          brand: form.brand,
          manufacturer: form.manufacturer.trim(),
          manufacturerPartNumber: form.manufacturerPartNumber.trim() || undefined,
          category: form.category,
          baseUom: form.baseUom || 'pcs',
          isActive: true,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { message?: string };
        throw new Error(data.message ?? 'Failed');
      }
      const data = await res.json() as { product?: { id: string } };
      setOpen(false);
      setForm({ defaultName: '', manufacturerPartNumber: '', manufacturer: '', category: '', brand: '', internalCode: '', baseUom: 'pcs' });
      if (onCreated && data.product?.id) {
        onCreated(data.product.id, form.defaultName.trim());
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error');
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button onClick={() => setOpen(true)}
        className="rounded-full border border-dashed border-slate-300 px-3 py-1.5 text-xs text-slate-500 hover:border-slate-500 hover:text-slate-700">
        + Add product to catalog
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-amber-200 bg-amber-50 p-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="text-xs font-medium text-amber-800">Quick add product (candidate)</p>
        <button onClick={() => { setOpen(false); setError(null); }} className="text-xs text-slate-400 hover:text-slate-700">Cancel</button>
      </div>
      <div className="grid gap-2 sm:grid-cols-2">
        <input value={form.defaultName} onChange={(e) => setForm((c) => ({ ...c, defaultName: e.target.value }))}
          placeholder="Product name *" className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm" />
        <input value={form.manufacturerPartNumber} onChange={(e) => setForm((c) => ({ ...c, manufacturerPartNumber: e.target.value }))}
          placeholder="MPN (manufacturer part number)" className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm" />
        <DirectoryField kind="manufacturer" value={form.manufacturer} onChange={next => setForm((c) => ({ ...c, manufacturer: next }))} label="Manufacturer" />
        <DirectoryField kind="brand" value={form.brand} onChange={brand => setForm(c => ({ ...c, brand }))} label="Brand" />
        <DirectoryField kind="category" value={form.category} onChange={category => setForm(c => ({ ...c, category }))} label="Category" />
        <DirectoryField kind="unit" value={form.baseUom} onChange={baseUom => setForm(c => ({ ...c, baseUom }))} label="Unit" />
        <input value={form.internalCode} onChange={(e) => setForm((c) => ({ ...c, internalCode: e.target.value }))}
          placeholder="Internal code (auto)" className="rounded-lg border border-amber-200 bg-white px-3 py-2 text-sm" />
      </div>
      {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
      <button onClick={handleCreate} disabled={saving}
        className="mt-2 rounded-full bg-amber-600 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50 hover:bg-amber-700">
        {saving ? 'Creating…' : 'Create candidate'}
      </button>
    </div>
  );
}
