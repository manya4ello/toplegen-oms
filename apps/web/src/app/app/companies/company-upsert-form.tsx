'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import type { CompanyWorkspace } from '@/lib/domain';
import { CompanyFieldChoices } from './company-field-choices';
import { useLocale } from '@/components/providers';
import { useUnsavedChangesGuard } from '@/hooks/use-unsaved-changes-guard';

const ROLE_OPTIONS = ['customer', 'supplier'];

export function CompanyUpsertForm({
  company,
}: {
  company?: CompanyWorkspace['company'];
}) {
  const router = useRouter();
  const { t, locale } = useLocale();
  const s = t.pages.companyDetail;
  const fields = t.pages.newCompany;
  const [cityPending, setCityPending] = useState(false);
  const [form, setForm] = useState({
    legalName: company?.legalName ?? '',
    displayName: company?.displayName ?? '',
    countryCode: company?.countryCode ?? '',
    taxId: company?.taxId ?? '',
    manager: company?.manager ?? '',
    managerUserId: company?.managerUserId ?? null,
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

    const { manager, managerUserId, countryCode, city, ...rest } = form;
    const initial = initialForm.current;
    // Imported text is retained verbatim until this field is explicitly changed.
    const payload = {
      ...rest,
      ...(!company || countryCode !== initial.countryCode ? { countryCode } : {}),
      ...(!company || city !== initial.city ? { city } : {}),
      ...(!company || managerUserId !== initial.managerUserId || manager !== initial.manager ? { managerUserId } : {}),
    };
    try {
      const response = await fetch(company ? `/api/companies/${company.id}` : '/api/companies', {
        method: company ? 'PATCH' : 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload), credentials: 'include',
      });
      const result = await response.json().catch(() => null) as {ok?: boolean; companyId?: string; message?: string} | null;
      if (!response.ok || (company ? !result?.ok : !result?.companyId)) {
        setError(result?.message ?? fields.errGeneral);
        return;
      }
      if (!company && result?.companyId) router.push(`/app/companies/${result.companyId}`);
      initialForm.current = form;
      setSaved(true);
      router.refresh();
      setTimeout(() => setSaved(false), 3000);
    } catch {
      setError(fields.errNetwork);
    } finally {
      setIsPending(false);
    }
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
        {fields.step1Title}
      </p>
      <div className="grid gap-3 md:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label className="px-1 text-xs text-slate-500">{fields.fieldDisplayName}</label>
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
          <label className="px-1 text-xs text-slate-500">{fields.fieldLegalName}</label>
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
        <input value={form.taxId} onChange={(event) => setForm((current) => ({ ...current, taxId: event.target.value }))} aria-label={fields.fieldTaxId} placeholder={fields.fieldTaxId} className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
        <CompanyFieldChoices creating={!company} value={form} disabled={isPending} cityPending={cityPending}
          onCityPending={setCityPending} onChange={patch => setForm(current => ({ ...current, ...patch }))} />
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
      <textarea value={form.notes} onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))} rows={3}
        aria-label={{ en: 'Notes', ru: 'Примечания', he: 'הערות' }[locale]} placeholder={{ en: 'Notes', ru: 'Примечания', he: 'הערות' }[locale]}
        className="rounded-lg border border-slate-300 px-4 py-3 text-base" />
      <div className="flex flex-wrap gap-2">
        {ROLE_OPTIONS.map((role) => (
          <button
            key={role}
            type="button"
            onClick={() => toggleRole(role)}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium uppercase tracking-[0.18em] ${form.roles.includes(role) ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-300 bg-slate-50 text-slate-700'}`}
          >
            {role === 'customer' ? fields.roleCustomer : fields.roleSupplier}
          </button>
        ))}
      </div>
      <label className="flex items-center gap-2 text-sm text-slate-700">
        <input type="checkbox" checked={form.isActive} onChange={(event) => setForm((current) => ({ ...current, isActive: event.target.checked }))} />
        {s.headerActive}
      </label>
      <button type="button" disabled={isPending || cityPending} onClick={handleSubmit} className="w-fit rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white disabled:opacity-60">
        {isPending ? t.common.saving : t.common.save}
      </button>
      {saved ? <p className="text-sm text-emerald-600">{t.common.saved}</p> : null}
      {error ? <p className="text-sm text-red-600" role="alert">{error}</p> : null}
    </div>
  );
}
