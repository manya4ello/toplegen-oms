'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { CompanyWorkspace } from '@/lib/domain';
import { useLocale } from '@/components/providers';
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard';

const ROLE_OPTIONS = ['customer', 'supplier'];

export function CompanyUpsertForm({
  company,
}: {
  company?: CompanyWorkspace['company'];
}) {
  const router = useRouter();
  const { t } = useLocale();
  const s = t.pages.companyDetail;
  const [form, setForm] = useState({
    legalName: company?.legalName ?? '',
    displayName: company?.displayName ?? '',
    countryCode: company?.countryCode ?? '',
    taxId: company?.taxId ?? '',
    manager: company?.manager ?? '',
    city: company?.city ?? '',
    notes: company?.notes ?? '',
    roles: company?.roles ?? ['customer'],
    isActive: company?.isActive ?? true,
    communicationLanguage: company?.communicationLanguage ?? '',
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [saved, setSaved] = useState(false);
  const initialForm = useRef(form);
  const isDirty = JSON.stringify(form) !== JSON.stringify(initialForm.current);
  useUnsavedChangesGuard(isDirty && !saved);

  async function handleSubmit() {
    setIsPending(true);
    setError(null);

    const response = await fetch(
      company ? `/api/companies/${company.id}` : '/api/companies',
      {
        method: company ? 'PATCH' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
        credentials: 'include',
      },
    );

    const payload = (await response.json().catch(() => null)) as
      | { ok?: boolean; companyId?: string; message?: string }
      | null;

    if (!response.ok || (!company && !payload?.companyId) || (company && !payload?.ok)) {
      setError(payload?.message ?? 'Unable to save company');
      setIsPending(false);
      return;
    }

    if (!company && payload?.companyId) {
      router.push(`/app/companies/${payload.companyId}`);
    }

    router.refresh();
    setSaved(true);
    setTimeout(() => setSaved(false), 3000);
    setIsPending(false);
  }

  function toggleRole(role: string) {
    setForm((current) => ({
      ...current,
      roles: current.roles.includes(role)
        ? current.roles.filter((item) => item !== role)
        : [...current.roles, role],
    }));
  }

  return (
    <div className="grid gap-3 rounded-lg border border-slate-200 bg-white p-5">
      <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
        {company ? 'Update company' : 'Create company'}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label className="px-1 text-xs text-slate-500">Название (рабочее)</label>
          <input
            value={form.displayName}
            onChange={(event) => setForm((current) => ({ ...current, displayName: event.target.value }))}
            onBlur={(event) => {
              const v = event.target.value.trim();
              if (v && !form.legalName.trim()) setForm((c) => ({ ...c, legalName: v }));
            }}
            placeholder=""
            className="rounded-lg border border-slate-300 px-4 py-3 text-base"
          />
        </div>
        <div className="flex flex-col gap-1">
          <label className="px-1 text-xs text-slate-500">Официальное название (для документов)</label>
          <input
            value={form.legalName}
            onChange={(event) => setForm((current) => ({ ...current, legalName: event.target.value }))}
            onBlur={(event) => {
              const v = event.target.value.trim();
              if (v && !form.displayName.trim()) setForm((c) => ({ ...c, displayName: v }));
            }}
            placeholder=""
            className="rounded-lg border border-slate-300 px-4 py-3 text-base"
          />
        </div>
        <input value={form.countryCode} onChange={(event) => setForm((current) => ({ ...current, countryCode: event.target.value }))} placeholder="Country code" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        <input value={form.taxId} onChange={(event) => setForm((current) => ({ ...current, taxId: event.target.value }))} placeholder="Tax ID" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        <input value={form.manager} onChange={(event) => setForm((current) => ({ ...current, manager: event.target.value }))} placeholder="Manager" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        <input value={form.city} onChange={(event) => setForm((current) => ({ ...current, city: event.target.value }))} placeholder="City" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        <div className="flex flex-col gap-1">
          <label className="px-1 text-xs text-slate-500">{s.communicationLanguage}</label>
          <select value={form.communicationLanguage} onChange={(event) => setForm((current) => ({ ...current, communicationLanguage: event.target.value }))} className="rounded-lg border border-slate-300 px-4 py-3 text-base bg-white">
            <option value="">{s.communicationLanguageNotSet}</option>
            <option value="ru">Русский</option>
            <option value="en">English</option>
            <option value="he">עברית</option>
          </select>
        </div>
      </div>
      <textarea value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} rows={3} placeholder="Notes" className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      <div className="flex flex-wrap gap-2">
        {ROLE_OPTIONS.map((role) => (
          <button
            key={role}
            type="button"
            onClick={() => toggleRole(role)}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium uppercase tracking-[0.18em] ${form.roles.includes(role) ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-300 bg-slate-50 text-slate-700'}`}
          >
            {role}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.isActive} onChange={(event) => setForm((current) => ({ ...current, isActive: event.target.checked }))} />
        Active
      </label>
      <button type="button" disabled={isPending} onClick={handleSubmit} className="w-fit rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
        {isPending ? 'Saving...' : company ? 'Update company' : 'Create company'}
      </button>
      {saved ? <p className="text-sm text-emerald-600">Saved successfully.</p> : null}
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
