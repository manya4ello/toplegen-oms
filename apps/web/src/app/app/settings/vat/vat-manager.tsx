'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { VatRuleDto, VatRulesWorkspace } from '@/lib/domain';

interface FormState {
  countryCode: string;
  ruleType: string;
  ratePercent: string;
  label: string;
  isDefault: boolean;
}

const EMPTY_FORM: FormState = {
  countryCode: '',
  ruleType: 'standard',
  ratePercent: '',
  label: '',
  isDefault: false,
};

export interface VatLabels {
  tableTitle: string;
  addRule: string;
  colCountry: string;
  colType: string;
  colRate: string;
  colLabel: string;
  colDefault: string;
  colActive: string;
  typeStandard: string;
  typeReduced: string;
  typeZero: string;
  defaultYes: string;
  activeYes: string;
  activeNo: string;
  editBtn: string;
  deleteBtn: string;
  noRules: string;
  formAdd: string;
  formEdit: string;
  fieldCountry: string;
  countryPlaceholder: string;
  fieldType: string;
  fieldRate: string;
  ratePlaceholder: string;
  fieldLabel: string;
  labelPlaceholder: string;
  fieldDefault: string;
  btnCreate: string;
  btnUpdate: string;
  btnSaving: string;
  btnCancel: string;
  deleteBuiltinAlert: string;
  deleteConfirm: string;
  deleteError: string;
  infoTitle: string;
  infoLine1: string;
  infoLine2: string;
  infoLine3: string;
  infoLine4: string;
}

export function VatManager({ workspace, labels: l }: { workspace: VatRulesWorkspace; labels: VatLabels }) {
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<FormState>(EMPTY_FORM);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const RULE_TYPE_LABELS: Record<string, string> = {
    standard: l.typeStandard,
    reduced: l.typeReduced,
    zero: l.typeZero,
  };

  function updateForm(field: keyof FormState, value: string | boolean) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  function startEdit(rule: VatRuleDto) {
    setEditingId(rule.id);
    setForm({
      countryCode: rule.countryCode,
      ruleType: rule.ruleType,
      ratePercent: (rule.rate * 100).toFixed(2).replace(/\.?0+$/, ''),
      label: rule.label,
      isDefault: rule.isDefault,
    });
    setShowForm(true);
    setError(null);
  }

  function cancelForm() {
    setShowForm(false);
    setEditingId(null);
    setForm(EMPTY_FORM);
    setError(null);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setIsPending(true);
    setError(null);

    const rateDecimal = Number(form.ratePercent) / 100;

    const body: Record<string, unknown> = {
      countryCode: form.countryCode.toUpperCase().trim() || '*',
      ruleType: form.ruleType,
      rate: rateDecimal,
      label: form.label.trim(),
      isDefault: form.isDefault,
    };

    if (editingId && !editingId.startsWith('default-')) {
      body.id = editingId;
    }

    const res = await fetch('/api/vat-rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const payload = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
    setIsPending(false);

    if (!res.ok || !payload?.ok) {
      setError(payload?.message ?? 'Failed to save VAT rule');
      return;
    }

    cancelForm();
    router.refresh();
  }

  async function handleDelete(rule: VatRuleDto) {
    if (rule.id.startsWith('default-')) {
      alert(l.deleteBuiltinAlert);
      return;
    }
    const msg = l.deleteConfirm.replace('{label}', rule.label).replace('{country}', rule.countryCode);
    if (!confirm(msg)) return;

    const res = await fetch(`/api/vat-rules/${rule.id}`, { method: 'DELETE' });
    const payload = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;

    if (!res.ok || !payload?.ok) {
      alert(payload?.message ?? l.deleteError);
      return;
    }

    router.refresh();
  }

  return (
    <div className="grid gap-6">
      {/* Rules table */}
      <section className="card-surface rounded-lg border">
        <div className="flex items-center justify-between p-6 pb-4">
          <h2 className="text-lg font-semibold tracking-tight">{l.tableTitle}</h2>
          <button
            onClick={() => { if (showForm && !editingId) { cancelForm(); } else { cancelForm(); setShowForm(true); } }}
            className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
          >
            {showForm ? l.btnCancel : l.addRule}
          </button>
        </div>

        {showForm && (
          <form onSubmit={handleSubmit} className="border-t border-border-1 p-6">
            <p className="mb-4 text-sm font-medium text-text-2">
              {editingId ? l.formEdit : l.formAdd}
            </p>
            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">{l.fieldCountry}</span>
                <input
                  required
                  value={form.countryCode}
                  onChange={(e) => updateForm('countryCode', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm uppercase focus:outline-none focus:ring-2 focus:ring-text-1"
                  placeholder={l.countryPlaceholder}
                  maxLength={3}
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">{l.fieldType}</span>
                <select
                  value={form.ruleType}
                  onChange={(e) => updateForm('ruleType', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                >
                  <option value="standard">{l.typeStandard}</option>
                  <option value="reduced">{l.typeReduced}</option>
                  <option value="zero">{l.typeZero}</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">{l.fieldRate}</span>
                <input
                  required
                  type="number"
                  min="0"
                  max="100"
                  step="0.01"
                  value={form.ratePercent}
                  onChange={(e) => updateForm('ratePercent', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                  placeholder={l.ratePlaceholder}
                />
              </label>

              <label className="col-span-full flex flex-col gap-1 sm:col-span-2">
                <span className="text-xs font-medium text-text-3">{l.fieldLabel}</span>
                <input
                  required
                  value={form.label}
                  onChange={(e) => updateForm('label', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                  placeholder={l.labelPlaceholder}
                />
              </label>

              <label className="flex items-center gap-2 pt-5">
                <input
                  type="checkbox"
                  checked={form.isDefault}
                  onChange={(e) => updateForm('isDefault', e.target.checked)}
                  className="h-4 w-4 rounded border-border-1"
                />
                <span className="text-sm text-text-2">{l.fieldDefault}</span>
              </label>
            </div>

            {error && (
              <p className="mt-3 text-sm text-red-600">{error}</p>
            )}

            <div className="mt-4 flex gap-3">
              <button
                type="submit"
                disabled={isPending}
                className="rounded-lg bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
              >
                {isPending ? l.btnSaving : editingId ? l.btnUpdate : l.btnCreate}
              </button>
              <button
                type="button"
                onClick={cancelForm}
                className="rounded-lg border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:bg-surface-2"
              >
                {l.btnCancel}
              </button>
            </div>
          </form>
        )}

        {workspace.rules.length === 0 ? (
          <div className="px-6 pb-6 text-sm text-text-3">
            {l.noRules}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-t border-border-1 text-start text-xs font-medium uppercase tracking-wide text-text-3">
                  <th className="px-6 py-3">{l.colCountry}</th>
                  <th className="px-6 py-3">{l.colType}</th>
                  <th className="px-6 py-3">{l.colRate}</th>
                  <th className="px-6 py-3">{l.colLabel}</th>
                  <th className="px-6 py-3">{l.colDefault}</th>
                  <th className="px-6 py-3">{l.colActive}</th>
                  <th className="px-6 py-3"></th>
                </tr>
              </thead>
              <tbody>
                {workspace.rules.map((rule) => (
                  <tr key={rule.id} className="border-t border-border-1 hover:bg-surface-2">
                    <td className="px-6 py-3 font-mono font-medium">{rule.countryCode}</td>
                    <td className="px-6 py-3 text-text-2">{RULE_TYPE_LABELS[rule.ruleType] ?? rule.ruleType}</td>
                    <td className="px-6 py-3 font-medium">{(rule.rate * 100).toFixed(2).replace(/\.?0+$/, '')}%</td>
                    <td className="px-6 py-3 text-text-2">{rule.label}</td>
                    <td className="px-6 py-3">
                      {rule.isDefault ? (
                        <span className="inline-flex rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700">{l.defaultYes}</span>
                      ) : (
                        <span className="text-text-3">—</span>
                      )}
                    </td>
                    <td className="px-6 py-3">
                      {rule.isActive ? (
                        <span className="inline-flex rounded-full bg-slate-100 px-2 py-0.5 text-xs font-medium text-slate-600">{l.activeYes}</span>
                      ) : (
                        <span className="inline-flex rounded-full bg-red-100 px-2 py-0.5 text-xs font-medium text-red-600">{l.activeNo}</span>
                      )}
                    </td>
                    <td className="px-6 py-3">
                      <div className="flex gap-2">
                        <button
                          onClick={() => startEdit(rule)}
                          className="text-xs text-text-3 underline hover:text-text-1"
                        >
                          {l.editBtn}
                        </button>
                        {!rule.id.startsWith('default-') && (
                          <button
                            onClick={() => handleDelete(rule)}
                            className="text-xs text-red-500 underline hover:text-red-700"
                          >
                            {l.deleteBtn}
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* Info card */}
      <section className="card-surface rounded-lg border p-6">
        <h3 className="mb-2 text-sm font-semibold text-text-2">{l.infoTitle}</h3>
        <ul className="space-y-1 text-sm text-text-2">
          <li>{l.infoLine1}</li>
          <li>{l.infoLine2}</li>
          <li>{l.infoLine3}</li>
          <li>{l.infoLine4}</li>
        </ul>
      </section>
    </div>
  );
}
