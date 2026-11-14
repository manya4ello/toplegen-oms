'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { CompanyContact } from '@/lib/domain';
import { useLocale } from '@/components/providers';

export function ContactUpsertForm({
  companyId,
  contact,
}: {
  companyId: string;
  contact?: CompanyContact;
}) {
  const router = useRouter();
  const { t } = useLocale();
  const s = t.pages.companyDetail;
  const [form, setForm] = useState({
    fullName: contact?.fullName ?? '',
    email: contact?.email ?? '',
    phone: contact?.phone ?? '',
    positionTitle: contact?.positionTitle ?? '',
    isPrimary: contact?.isPrimary ?? false,
    communicationLanguage: contact?.communicationLanguage ?? '',
    fullNameLatin: contact?.fullNameLatin ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [saved, setSaved] = useState(false);

  async function handleSubmit() {
    setIsPending(true);
    setError(null);

    const response = await fetch(
      contact
        ? `/api/companies/${companyId}/contacts/${contact.id}`
        : `/api/companies/${companyId}/contacts`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      },
    );

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; message?: string }
      | null;

    if (!response.ok || !payload?.ok) {
      setError(payload?.message ?? 'Unable to save contact');
      setIsPending(false);
      return;
    }

    router.refresh();
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
    setIsPending(false);
  }

  return (
    <div className="mt-3 grid gap-2 rounded-lg border border-slate-200 bg-white px-4 py-4">
      <input value={form.fullName} onChange={(event) => setForm((current) => ({ ...current, fullName: event.target.value }))} placeholder="Full name" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      <input value={form.email} onChange={(event) => setForm((current) => ({ ...current, email: event.target.value }))} placeholder="Email" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      <input value={form.phone} onChange={(event) => setForm((current) => ({ ...current, phone: event.target.value }))} placeholder="Phone" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      <input value={form.positionTitle} onChange={(event) => setForm((current) => ({ ...current, positionTitle: event.target.value }))} placeholder="Position" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      <div className="flex flex-col gap-1">
        <label className="px-1 text-xs text-slate-500">{s.communicationLanguage}</label>
        <select value={form.communicationLanguage} onChange={(event) => setForm((current) => ({ ...current, communicationLanguage: event.target.value }))} className="rounded-lg border border-slate-300 px-4 py-3 text-base bg-white">
          <option value="">{s.communicationLanguageNotSet}</option>
          <option value="ru">Русский</option>
          <option value="en">English</option>
          <option value="he">עברית</option>
        </select>
      </div>
      <div className="flex flex-col gap-1">
        <label className="px-1 text-xs text-slate-500">{s.fullNameLatin}</label>
        <input value={form.fullNameLatin} onChange={(event) => setForm((current) => ({ ...current, fullNameLatin: event.target.value }))} placeholder="John Smith" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.isPrimary} onChange={(event) => setForm((current) => ({ ...current, isPrimary: event.target.checked }))} />
        Primary contact
      </label>
      <button type="button" disabled={isPending} onClick={handleSubmit} className="w-fit rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
        {isPending ? 'Saving...' : contact ? 'Update contact' : 'Add contact'}
      </button>
      {saved ? <p className="text-sm text-emerald-600">Saved successfully.</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
