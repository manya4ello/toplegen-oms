'use client';

import { SupplierPriceScheduleEditor } from "@/components/supplier-price-schedule";
import { useLocale } from "@/components/providers";
import { DirectoryField } from "@/components/directory-field";
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { CompanyListItem, SupplierProductLink } from '@/lib/domain';

export function SupplierLinkUpsertForm({
  productId,
  companies,
  link,
}: {
  productId: string;
  companies: CompanyListItem[];
  link?: SupplierProductLink;
}) {
  const { locale } = useLocale();
  const dates = { en: ['Valid from', 'Valid through'], ru: ['Действует с', 'Действует по'], he: ['בתוקף מתאריך', 'בתוקף עד'] }[locale];
  const router = useRouter();
  const [form, setForm] = useState({
    supplierCompanyId: link?.supplierCompanyId ?? companies[0]?.id ?? '',
    supplierProductCode: link?.supplierProductCode ?? '',
    moq: String(link?.moq ?? 1),
    qtyMultiple: String(link?.qtyMultiple ?? 1),
    leadTimeDays: String(link?.leadTimeDays ?? 7),
    preferred: link?.preferred ?? false,
    lastKnownPrice: link?.lastKnownPrice ?? '',
    priceSchedule: link?.priceSchedule,
    effectiveFrom: link?.effectiveFrom?.slice(0, 10) ?? '',
    effectiveUntil: link?.effectiveUntil?.slice(0, 10) ?? '',
    currency: link?.lastKnownPrice?.match(/^([A-Z]{3}) /)?.[1] ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  async function handleSubmit() {
    setIsPending(true);
    setError(null);

    const response = await fetch(
      link
        ? `/api/products/${productId}/supplier-links/${link.supplierCompanyId}`
        : `/api/products/${productId}/supplier-links`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplierCompanyId: form.supplierCompanyId,
          supplierProductCode: form.supplierProductCode,
          moq: Number(form.moq),
          qtyMultiple: Number(form.qtyMultiple),
          leadTimeDays: Number(form.leadTimeDays),
          preferred: form.preferred,
          ...(form.effectiveFrom !== (link?.effectiveFrom?.slice(0, 10) ?? '') && { effectiveFrom: form.effectiveFrom || null }),
          ...(form.effectiveUntil !== (link?.effectiveUntil?.slice(0, 10) ?? '') && { effectiveUntil: form.effectiveUntil || null }),
          ...(form.priceSchedule === undefined ? {} : { priceSchedule: form.priceSchedule }),
          lastKnownPrice: form.priceSchedule ? `${form.currency} ${form.priceSchedule.tiers[0]?.unitPrice ?? ''}` : form.lastKnownPrice,
        }),
      },
    );

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string }
      | null;

    if (!response.ok || !payload?.ok) {
      setError(payload?.message ?? 'Unable to save supplier link');
      setIsPending(false);
      return;
    }

    router.refresh();
    setIsPending(false);
  }

  return (
    <div className="mt-3 grid gap-2 rounded-lg border border-slate-200 bg-white px-4 py-4">
      <select value={form.supplierCompanyId} onChange={(event) => setForm((current) => ({ ...current, supplierCompanyId: event.target.value }))} className="rounded-lg border border-slate-300 px-4 py-3 text-base">
        {companies.map((company) => <option key={company.id} value={company.id}>{company.displayName}</option>)}
      </select>
      <input value={form.supplierProductCode} onChange={(event) => setForm((current) => ({ ...current, supplierProductCode: event.target.value }))} placeholder="Supplier code" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      <div className="grid gap-2 md:grid-cols-3">
        <input value={form.moq} onChange={(event) => setForm((current) => ({ ...current, moq: event.target.value }))} inputMode="numeric" placeholder="MOQ" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        <input value={form.qtyMultiple} onChange={(event) => setForm((current) => ({ ...current, qtyMultiple: event.target.value }))} inputMode="numeric" placeholder="Multiple" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        <input value={form.leadTimeDays} onChange={(event) => setForm((current) => ({ ...current, leadTimeDays: event.target.value }))} inputMode="numeric" placeholder="Lead days" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      </div>
      <SupplierPriceScheduleEditor value={form.priceSchedule} firstPrice={form.lastKnownPrice.replace(/^[A-Z]{3}\s+/, '')} onChange={priceSchedule => setForm(current => ({ ...current, priceSchedule }))} />
      {form.priceSchedule ? <DirectoryField kind="currency" value={form.currency} onChange={currency => setForm(current => ({ ...current, currency }))} /> : <input value={form.lastKnownPrice} onChange={(event) => setForm((current) => ({ ...current, lastKnownPrice: event.target.value }))} placeholder="Last known price, e.g. EUR 128.40" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />}
      {(['effectiveFrom', 'effectiveUntil'] as const).map((name, index) => <label key={name} className="grid gap-1 text-sm">
        {dates[index]}<input type="date" value={form[name]} onChange={event => setForm(current => ({ ...current, [name]: event.target.value }))} />
      </label>)}
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.preferred} onChange={(event) => setForm((current) => ({ ...current, preferred: event.target.checked }))} />
        Preferred supplier
      </label>
      <button type="button" disabled={isPending} onClick={handleSubmit} className="w-fit rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
        {isPending ? 'Saving...' : link ? 'Update supplier link' : 'Add supplier link'}
      </button>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
