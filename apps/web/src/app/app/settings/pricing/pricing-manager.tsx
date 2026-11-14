'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { PricingCalculation, PricingRuleRecord, PricingRulesWorkspace } from '@/lib/domain';

const SCOPE_LABELS: Record<string, string> = {
  global: 'Global',
  manufacturer: 'Manufacturer',
  category: 'Category',
  client: 'Client',
};

const RULE_TYPE_LABELS: Record<string, string> = {
  markup_pct: 'Markup %',
  margin_pct: 'Margin %',
};

interface CreateFormState {
  name: string;
  scopeType: string;
  scopeValue: string;
  ruleType: string;
  ruleValue: string;
  priority: string;
  validFrom: string;
  validUntil: string;
  notes: string;
}

const EMPTY_FORM: CreateFormState = {
  name: '',
  scopeType: 'global',
  scopeValue: '',
  ruleType: 'markup_pct',
  ruleValue: '',
  priority: '0',
  validFrom: '',
  validUntil: '',
  notes: '',
};

export function PricingManager({ workspace }: { workspace: PricingRulesWorkspace }) {
  const router = useRouter();
  const [showForm, setShowForm] = useState(false);
  const [form, setForm] = useState<CreateFormState>(EMPTY_FORM);
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Calculator state
  const [calcForm, setCalcForm] = useState({
    costPrice: '',
    manufacturerName: '',
    categoryName: '',
    clientCompanyId: '',
  });
  const [calcResult, setCalcResult] = useState<PricingCalculation | null>(null);
  const [calcError, setCalcError] = useState<string | null>(null);
  const [calcPending, setCalcPending] = useState(false);

  function updateForm(field: keyof CreateFormState, value: string) {
    setForm((prev) => ({ ...prev, [field]: value }));
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setIsPending(true);
    setError(null);

    const body: Record<string, unknown> = {
      name: form.name,
      scopeType: form.scopeType,
      ruleType: form.ruleType,
      ruleValue: form.ruleValue,
      priority: Number(form.priority),
    };

    if (form.scopeType !== 'global' && form.scopeValue) {
      body.scopeValue = form.scopeValue;
    }
    if (form.validFrom) body.validFrom = form.validFrom;
    if (form.validUntil) body.validUntil = form.validUntil;
    if (form.notes) body.notes = form.notes;

    const res = await fetch('/api/pricing/rules', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const payload = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
    setIsPending(false);

    if (!res.ok || !payload?.ok) {
      setError(payload?.message ?? 'Failed to create rule');
      return;
    }

    setShowForm(false);
    setForm(EMPTY_FORM);
    router.refresh();
  }

  async function handleDeactivate(rule: PricingRuleRecord) {
    if (!confirm(`Deactivate rule "${rule.name}"?`)) return;

    const res = await fetch(`/api/pricing/rules/${rule.id}`, { method: 'DELETE' });
    const payload = (await res.json().catch(() => null)) as { ok?: boolean; message?: string } | null;

    if (!res.ok || !payload?.ok) {
      alert(payload?.message ?? 'Failed to deactivate rule');
      return;
    }

    router.refresh();
  }

  async function handleCalculate(e: React.FormEvent) {
    e.preventDefault();
    setCalcPending(true);
    setCalcError(null);
    setCalcResult(null);

    const body: Record<string, unknown> = { costPrice: Number(calcForm.costPrice) };
    if (calcForm.manufacturerName) body.manufacturerName = calcForm.manufacturerName;
    if (calcForm.categoryName) body.categoryName = calcForm.categoryName;
    if (calcForm.clientCompanyId) body.clientCompanyId = calcForm.clientCompanyId;

    const res = await fetch('/api/pricing/calculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });

    const payload = (await res.json().catch(() => null)) as { ok?: boolean; data?: PricingCalculation; message?: string } | null;
    setCalcPending(false);

    if (!res.ok || !payload?.ok || !payload.data) {
      setCalcError(payload?.message ?? 'Calculation failed');
      return;
    }

    setCalcResult(payload.data);
  }

  return (
    <div className="grid gap-6">
      {/* Rules table */}
      <section className="rounded-lg card-surface border">
        <div className="flex items-center justify-between p-6 pb-4">
          <h2 className="text-lg font-semibold tracking-tight text-text-1">Pricing rules</h2>
          <button
            onClick={() => setShowForm((v) => !v)}
            className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800"
          >
            {showForm ? 'Cancel' : 'Add rule'}
          </button>
        </div>

        {showForm && (
          <form onSubmit={handleCreate} className="border-t border-border-1 p-6">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">Name *</span>
                <input
                  required
                  value={form.name}
                  onChange={(e) => updateForm('name', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                  placeholder="e.g. Default markup"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">Scope type *</span>
                <select
                  value={form.scopeType}
                  onChange={(e) => updateForm('scopeType', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                >
                  <option value="global">Global</option>
                  <option value="manufacturer">Manufacturer</option>
                  <option value="category">Category</option>
                  <option value="client">Client</option>
                </select>
              </label>

              {form.scopeType !== 'global' && (
                <label className="flex flex-col gap-1">
                  <span className="text-xs font-medium text-text-3">Scope value *</span>
                  <input
                    required
                    value={form.scopeValue}
                    onChange={(e) => updateForm('scopeValue', e.target.value)}
                    className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                    placeholder={
                      form.scopeType === 'manufacturer'
                        ? 'e.g. Bosch'
                        : form.scopeType === 'category'
                          ? 'e.g. Power Tools'
                          : 'Client company ID'
                    }
                  />
                </label>
              )}

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">Rule type *</span>
                <select
                  value={form.ruleType}
                  onChange={(e) => updateForm('ruleType', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                >
                  <option value="markup_pct">Markup %</option>
                  <option value="margin_pct">Margin %</option>
                </select>
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">Value (%) *</span>
                <input
                  required
                  type="number"
                  step="0.01"
                  min="0"
                  value={form.ruleValue}
                  onChange={(e) => updateForm('ruleValue', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                  placeholder="e.g. 25"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">Priority</span>
                <input
                  type="number"
                  value={form.priority}
                  onChange={(e) => updateForm('priority', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                  placeholder="0"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">Valid from</span>
                <input
                  type="date"
                  value={form.validFrom}
                  onChange={(e) => updateForm('validFrom', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                />
              </label>

              <label className="flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">Valid until</span>
                <input
                  type="date"
                  value={form.validUntil}
                  onChange={(e) => updateForm('validUntil', e.target.value)}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                />
              </label>

              <label className="col-span-full flex flex-col gap-1">
                <span className="text-xs font-medium text-text-3">Notes</span>
                <textarea
                  value={form.notes}
                  onChange={(e) => updateForm('notes', e.target.value)}
                  rows={2}
                  className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                  placeholder="Optional note"
                />
              </label>
            </div>

            {error && <p className="mt-3 text-sm text-red-600">{error}</p>}

            <div className="mt-4 flex justify-end">
              <button
                type="submit"
                disabled={isPending}
                className="rounded-full bg-slate-950 px-6 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
              >
                {isPending ? 'Saving…' : 'Create rule'}
              </button>
            </div>
          </form>
        )}

        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-t border-border-1 bg-surface-2 text-start text-xs font-medium uppercase tracking-wide text-text-3">
                <th className="px-6 py-3">Name</th>
                <th className="px-4 py-3">Scope</th>
                <th className="px-4 py-3">Value</th>
                <th className="px-4 py-3">Priority</th>
                <th className="px-4 py-3">Valid until</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3"></th>
              </tr>
            </thead>
            <tbody className="divide-y divide-border-1">
              {workspace.rules.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-6 py-8 text-center text-text-3">
                    No active pricing rules. Add one to get started.
                  </td>
                </tr>
              )}
              {workspace.rules.map((rule) => (
                <tr key={rule.id} className="hover:bg-surface-2">
                  <td className="px-6 py-3 font-medium">{rule.name}</td>
                  <td className="px-4 py-3 text-text-2">
                    <span>{SCOPE_LABELS[rule.scopeType] ?? rule.scopeType}</span>
                    {rule.scopeValue && (
                      <span className="ms-1 text-xs text-text-3">({rule.scopeValue})</span>
                    )}
                  </td>
                  <td className="px-4 py-3">
                    <span className="font-mono">
                      {rule.ruleValue}% {RULE_TYPE_LABELS[rule.ruleType] ?? rule.ruleType}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-text-2">{rule.priority}</td>
                  <td className="px-4 py-3 text-text-2">
                    {rule.validUntil ? rule.validUntil.slice(0, 10) : '—'}
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex items-center rounded-full px-2 py-0.5 text-xs font-medium ${
                        rule.isActive
                          ? 'bg-emerald-50 text-emerald-700'
                          : 'bg-slate-100 text-slate-500'
                      }`}
                    >
                      {rule.isActive ? 'Active' : 'Inactive'}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    {rule.isActive && (
                      <button
                        onClick={() => handleDeactivate(rule)}
                        className="text-xs text-red-500 hover:text-red-700"
                      >
                        Deactivate
                      </button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {/* Price calculator */}
      <section className="rounded-lg card-surface border p-6">
        <h2 className="mb-4 text-lg font-semibold tracking-tight text-text-1">Price calculator</h2>
        <form onSubmit={handleCalculate} className="grid gap-4 sm:grid-cols-2">
          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-3">Cost price *</span>
            <input
              required
              type="number"
              step="0.0001"
              min="0"
              value={calcForm.costPrice}
              onChange={(e) => setCalcForm((p) => ({ ...p, costPrice: e.target.value }))}
              className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
              placeholder="e.g. 100"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-3">Manufacturer</span>
            <input
              value={calcForm.manufacturerName}
              onChange={(e) => setCalcForm((p) => ({ ...p, manufacturerName: e.target.value }))}
              className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
              placeholder="Optional"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-3">Category</span>
            <input
              value={calcForm.categoryName}
              onChange={(e) => setCalcForm((p) => ({ ...p, categoryName: e.target.value }))}
              className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
              placeholder="Optional"
            />
          </label>

          <label className="flex flex-col gap-1">
            <span className="text-xs font-medium text-text-3">Client company ID</span>
            <input
              value={calcForm.clientCompanyId}
              onChange={(e) => setCalcForm((p) => ({ ...p, clientCompanyId: e.target.value }))}
              className="rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
              placeholder="Optional"
            />
          </label>

          <div className="col-span-full flex justify-end">
            <button
              type="submit"
              disabled={calcPending}
              className="rounded-full bg-slate-950 px-6 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              {calcPending ? 'Calculating…' : 'Calculate'}
            </button>
          </div>
        </form>

        {calcError && <p className="mt-3 text-sm text-red-600">{calcError}</p>}

        {calcResult && (
          <div className="mt-4 rounded-lg border border-border-1 bg-surface-2 p-4">
            <div className="grid gap-2 sm:grid-cols-3 text-sm">
              <div>
                <p className="text-xs text-text-3">Selling price</p>
                <p className="font-semibold text-lg">{calcResult.sellingPrice.toFixed(4)}</p>
              </div>
              <div>
                <p className="text-xs text-text-3">Markup</p>
                <p className="font-medium">{calcResult.markupPct.toFixed(2)}%</p>
              </div>
              <div>
                <p className="text-xs text-text-3">Margin</p>
                <p className={`font-medium ${calcResult.belowMinMargin ? 'text-red-600' : 'text-emerald-700'}`}>
                  {calcResult.marginPct.toFixed(2)}%
                </p>
              </div>
            </div>
            {calcResult.appliedRule && (
              <p className="mt-3 text-xs text-text-3">
                Rule applied:{' '}
                <span className="font-medium text-text-2">{calcResult.appliedRule.ruleName}</span>
                {' '}({SCOPE_LABELS[calcResult.appliedRule.scopeType]} · {RULE_TYPE_LABELS[calcResult.appliedRule.ruleType]})
              </p>
            )}
            {!calcResult.appliedRule && (
              <p className="mt-3 text-xs text-text-3">No pricing rule matched — selling price equals cost price.</p>
            )}
            {calcResult.belowMinMargin && (
              <p className="mt-2 rounded-lg bg-red-50 border border-red-200 px-3 py-2 text-sm font-medium text-red-700">
                Warning: margin is below minimum threshold (10%).
              </p>
            )}
          </div>
        )}
      </section>
    </div>
  );
}
