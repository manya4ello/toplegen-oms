'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { ProductWorkspace, ReferenceBootstrap } from '@/lib/domain';
import { useLocale } from '@/components/providers';
import { describeInventoryRefusal } from '@/lib/inventory-refusal';

export interface ProductFormLabels {
  createTitle: string;
  updateTitle: string;
  internalCode: string;
  productName: string;
  brand: string;
  manufacturer: string;
  category: string;
  uom: string;
  uomHint: string;
  description: string;
  active: string;
  tracksSerial: string;
  tracksBatch: string;
  trackingHint: string;
  saving: string;
  create: string;
  update: string;
  saved: string;
}

const DEFAULT_LABELS: ProductFormLabels = {
  createTitle: 'Create product',
  updateTitle: 'Update product',
  internalCode: 'Internal code (SKU)',
  productName: 'Product name',
  brand: 'Brand',
  manufacturer: 'Manufacturer',
  category: 'Category',
  uom: 'Unit of measure',
  uomHint: 'e.g. pcs, kg',
  description: 'Description',
  active: 'Active',
  tracksSerial: 'Each unit has its own serial number',
  tracksBatch: 'Arrives in identified batches',
  trackingHint:
    'Either can be changed only while the product holds no stock: units already on the shelf have no number, and one cannot be given to them afterwards.',
  saving: 'Saving...',
  create: 'Create product',
  update: 'Update product',
  saved: 'Saved successfully.',
};

export function ProductUpsertForm({
  product,
  references,
  labels,
}: {
  product?: ProductWorkspace['product'];
  references: ReferenceBootstrap;
  labels?: ProductFormLabels;
}) {
  const l = labels ?? DEFAULT_LABELS;
  const router = useRouter();
  const { locale } = useLocale();
  const [form, setForm] = useState({
    internalCode: product?.internalCode ?? '',
    defaultName: product?.defaultName ?? '',
    description: product?.description ?? '',
    brand: product?.brand ?? references.brands[0] ?? '',
    manufacturer: product?.manufacturer ?? references.manufacturers[0] ?? '',
    category: product?.category ?? references.categories[0]?.name ?? '',
    baseUom: product?.baseUom ?? references.unitsOfMeasure[0] ?? '',
    isActive: product?.isActive ?? true,
    tracksSerial: product?.tracksSerial ?? false,
    tracksBatch: product?.tracksBatch ?? false,
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [saved, setSaved] = useState(false);

  async function handleSubmit() {
    setIsPending(true);
    setError(null);

    const response = await fetch(
      product ? `/api/products/${product.id}` : '/api/products',
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
        credentials: 'include',
      },
    );

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; productId?: string; message?: string }
      | null;

    if (!response.ok || (!product && !payload?.productId) || (product && !payload?.ok)) {
      // BUG-228 (D6): PRODUCT_TRACKING_LOCKED_BY_STOCK, and any other coded
      // refusal this route forwards, is shown by code — ru/he get their own
      // text, English keeps the server's message (D5).
      setError(describeInventoryRefusal(payload, locale, 'Unable to save product'));
      setIsPending(false);
      return;
    }

    if (!product && payload?.productId) {
      router.push(`/app/products/${payload.productId}`);
    }

    router.refresh();
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
    setIsPending(false);
  }

  return (
    <div id="add" className="grid gap-3 rounded-lg border border-slate-200 bg-white p-5">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
        {product ? l.updateTitle : l.createTitle}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <input value={form.internalCode} onChange={(event) => setForm((current) => ({ ...current, internalCode: event.target.value }))} placeholder={l.internalCode} className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        <input value={form.defaultName} onChange={(event) => setForm((current) => ({ ...current, defaultName: event.target.value }))} placeholder={l.productName} className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        {references.brands.length > 0 ? (
          <select value={form.brand} onChange={(event) => setForm((current) => ({ ...current, brand: event.target.value }))} className="rounded-lg border border-slate-300 px-4 py-3 text-base">
            <option value="">{l.brand}</option>
            {references.brands.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        ) : (
          <input value={form.brand} onChange={(event) => setForm((current) => ({ ...current, brand: event.target.value }))} placeholder={l.brand} className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        )}
        {references.manufacturers.length > 0 ? (
          <select value={form.manufacturer} onChange={(event) => setForm((current) => ({ ...current, manufacturer: event.target.value }))} className="rounded-lg border border-slate-300 px-4 py-3 text-base">
            <option value="">{l.manufacturer}</option>
            {references.manufacturers.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        ) : (
          <input value={form.manufacturer} onChange={(event) => setForm((current) => ({ ...current, manufacturer: event.target.value }))} placeholder={l.manufacturer} className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        )}
        {references.categories.length > 0 ? (
          <select value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))} className="rounded-lg border border-slate-300 px-4 py-3 text-base">
            <option value="">{l.category}</option>
            {references.categories.map((item) => <option key={item.id} value={item.name}>{item.name}</option>)}
          </select>
        ) : (
          <input value={form.category} onChange={(event) => setForm((current) => ({ ...current, category: event.target.value }))} placeholder={l.category} className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        )}
        {references.unitsOfMeasure.length > 0 ? (
          <select value={form.baseUom} onChange={(event) => setForm((current) => ({ ...current, baseUom: event.target.value }))} className="rounded-lg border border-slate-300 px-4 py-3 text-base">
            <option value="">{l.uom}</option>
            {references.unitsOfMeasure.map((item) => <option key={item} value={item}>{item}</option>)}
          </select>
        ) : (
          <input value={form.baseUom} onChange={(event) => setForm((current) => ({ ...current, baseUom: event.target.value }))} placeholder={`${l.uom} (${l.uomHint})`} className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        )}
      </div>
      <textarea value={form.description} onChange={(event) => setForm((current) => ({ ...current, description: event.target.value }))} rows={3} placeholder={l.description} className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.isActive} onChange={(event) => setForm((current) => ({ ...current, isActive: event.target.checked }))} />
        {l.active}
      </label>
      {/* The rule is stated where the switch is, because the refusal comes from
          the server and arrives only after somebody has already tried. */}
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.tracksSerial} onChange={(event) => setForm((current) => ({ ...current, tracksSerial: event.target.checked }))} />
        {l.tracksSerial}
      </label>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.tracksBatch} onChange={(event) => setForm((current) => ({ ...current, tracksBatch: event.target.checked }))} />
        {l.tracksBatch}
      </label>
      <p className="text-xs text-slate-500">{l.trackingHint}</p>
      <button type="button" disabled={isPending} onClick={handleSubmit} className="w-fit rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
        {isPending ? l.saving : product ? l.update : l.create}
      </button>
      {saved ? <p className="text-sm text-emerald-600">{l.saved}</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
