'use client';

import { AutoGrowTextarea } from '@/components/auto-grow-textarea';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { CompanyAutocomplete } from '@/components/company-autocomplete';
import { UserAutocomplete } from '@/components/user-autocomplete';

interface CompanyOption { id: string; displayName: string; }
interface UserOption { id: string; displayName: string; login: string; }
interface LineItem { requestedText: string; quantity: number; uom: string; unitPrice: string; }

function emptyLine(): LineItem {
  return { requestedText: '', quantity: 1, uom: 'pcs', unitPrice: '' };
}

function lineTotal(line: LineItem): number {
  const price = parseFloat(line.unitPrice.replace(',', '.'));
  return isNaN(price) ? 0 : price * line.quantity;
}

function formatAmount(n: number, currency: string): string {
  return `${currency} ${n.toFixed(2)}`;
}

export function CreateQuotationButton({
  prefillCompanyId,
  prefillCompanyName,
  autoOpen,
  buttonLabel,
}: {
  prefillCompanyId?: string;
  prefillCompanyName?: string;
  autoOpen?: boolean;
  buttonLabel?: string;
} = {}) {
  const router = useRouter();
  const [open, setOpen] = useState(autoOpen ?? false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [form, setForm] = useState({
    companyId: prefillCompanyId ?? '',
    companyName: prefillCompanyName ?? '',
    responsibleUser: '',
    currencyCode: 'USD',
    validUntil: '',
    incoterm: 'EXW',
    paymentTerms: '100% before dispatch',
    notes: '',
  });
  const [lines, setLines] = useState<LineItem[]>([emptyLine()]);
  // FEAT-061: 'detailed' = line-by-line, 'document' = single totalAmount + notes
  const [mode, setMode] = useState<'detailed' | 'document'>('detailed');
  const [docTotalAmount, setDocTotalAmount] = useState('');

  useEffect(() => {
    if (!open) return;
    setLoadingData(true);
    setLoadError(null);
    const load = async (url: string) => {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error(`${url} → ${res.status}`);
      return res.json() as Promise<{ items: unknown[] }>;
    };
    Promise.all([load('/api/proxy/companies?roles=customer'), load('/api/proxy/users')])
      .then(([c, u]) => {
        setCompanies((c.items as CompanyOption[]) ?? []);
        setUsers((u.items as UserOption[]) ?? []);
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(`Не удалось загрузить справочники (${msg}). Проверьте права доступа.`);
      })
      .finally(() => setLoadingData(false));
  }, [open]);

  function handleCompanyChange(id: string) {
    const company = companies.find((c) => c.id === id);
    setForm((f) => ({ ...f, companyId: id, companyName: company?.displayName ?? '' }));
  }

  function updateLine(index: number, patch: Partial<LineItem>) {
    setLines((prev) => prev.map((l, i) => (i === index ? { ...l, ...patch } : l)));
  }

  function removeLine(index: number) {
    setLines((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== index)));
  }

  const total = lines.reduce((sum, l) => sum + lineTotal(l), 0);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.companyName.trim()) { setError('Выберите компанию'); return; }

    // Validate per mode
    if (mode === 'detailed') {
      const validLines = lines.filter((l) => l.requestedText.trim());
      if (validLines.length === 0) { setError('Добавьте хотя бы одну позицию'); return; }
    } else {
      const total = parseFloat(docTotalAmount.replace(',', '.'));
      if (!total || total <= 0) { setError('Укажите итоговую сумму'); return; }
      if (!form.notes.trim()) { setError('Добавьте описание КП'); return; }
    }
    setSaving(true);
    setError(null);

    const validLines = lines.filter((l) => l.requestedText.trim());
    const body: Record<string, unknown> = {
      requesterCompanyName: form.companyName.trim(),
      requesterCompanyId: form.companyId || undefined,
      responsibleUser: form.responsibleUser.trim() || undefined,
      currencyCode: form.currencyCode.trim() || 'USD',
      validUntil: form.validUntil || undefined,
      incoterm: form.incoterm.trim() || undefined,
      paymentTerms: form.paymentTerms.trim() || undefined,
      notes: form.notes.trim() || undefined,
    };
    if (mode === 'detailed') {
      body.lines = validLines.map((l) => ({
        requestedText: l.requestedText.trim(),
        quantity: l.quantity,
        uom: l.uom,
        unitPrice: parseFloat(l.unitPrice.replace(',', '.')) || 0,
      }));
    } else {
      body.totalAmount = parseFloat(docTotalAmount.replace(',', '.'));
    }

    try {
      const res = await fetch('/api/proxy/quotations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { message?: string };
        throw new Error(data.message ?? 'Не удалось создать КП');
      }
      const data = await res.json() as { quotation?: { id: string } };
      setOpen(false);
      if (data.quotation?.id) {
        router.push(`/app/quotations/${data.quotation.id}`);
      } else {
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Ошибка');
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded-full bg-slate-950 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800"
      >
        {buttonLabel ?? '+ Новое КП'}
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <div className="mb-4 flex items-center justify-between">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Новое коммерческое предложение</p>
        <button onClick={() => { setOpen(false); setError(null); }} className="text-xs text-slate-400 hover:text-slate-700">Отмена</button>
      </div>
      <form onSubmit={handleSubmit} className="grid gap-4">
        {loadError && (
          <p className="rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-900">
            {loadError}
          </p>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Компания *</label>
            <CompanyAutocomplete
              value={form.companyId}
              options={companies}
              disabled={loadingData}
              placeholder="Начните вводить название компании…"
              onChange={(id) => handleCompanyChange(id)}
            />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Ответственный</label>
            <UserAutocomplete
              value={form.responsibleUser}
              options={users}
              disabled={loadingData}
              placeholder="Начните вводить имя…"
              onChange={(name) => setForm((f) => ({ ...f, responsibleUser: name }))}
            />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Валюта</label>
            <select
              value={form.currencyCode}
              onChange={(e) => setForm((f) => ({ ...f, currencyCode: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="USD">USD</option>
              <option value="EUR">EUR</option>
              <option value="ILS">ILS</option>
              <option value="RUB">RUB</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Срок действия</label>
            <input type="date" value={form.validUntil} onChange={(e) => setForm((c) => ({ ...c, validUntil: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Incoterm</label>
            <input value={form.incoterm} onChange={(e) => setForm((c) => ({ ...c, incoterm: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" placeholder="EXW" />
          </div>
        </div>

        {/* Mode switcher (FEAT-061) */}
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Режим</label>
          <div className="inline-flex rounded-full border border-slate-200 bg-slate-50 p-0.5">
            <button
              type="button"
              onClick={() => setMode('detailed')}
              className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                mode === 'detailed' ? 'bg-slate-950 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Детальный (по позициям)
            </button>
            <button
              type="button"
              onClick={() => setMode('document')}
              className={`rounded-full px-3 py-1.5 text-xs font-medium transition ${
                mode === 'document' ? 'bg-slate-950 text-white' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Документ (сумма + описание)
            </button>
          </div>
        </div>

        {/* Document mode: total amount + description */}
        {mode === 'document' && (
          <div className="grid gap-4 rounded-lg border border-violet-200 bg-violet-50/50 p-4 dark:border-violet-900 dark:bg-violet-950/20">
            <div>
              <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
                Итоговая сумма ({form.currencyCode}) *
              </label>
              <input
                type="text"
                inputMode="decimal"
                value={docTotalAmount}
                onChange={(e) => setDocTotalAmount(e.target.value)}
                placeholder="например 12500.00"
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm dark:border-slate-700 dark:bg-slate-900"
              />
            </div>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Используйте этот режим, когда поставщик прислал КП файлом и не нужен построчный
              перенос. Опишите содержимое в поле «Примечания» ниже. Файл КП можно будет
              прикрепить через активности на карточке после создания.
            </p>
          </div>
        )}

        {/* Lines table — only in detailed mode */}
        {mode === 'detailed' && (
        <div>
          <div className="mb-2 flex items-center justify-between">
            <label className="text-xs font-medium text-slate-500">Позиции *</label>
            <button
              type="button"
              onClick={() => setLines((prev) => [...prev, emptyLine()])}
              className="rounded-full border border-slate-200 px-3 py-1 text-xs font-medium text-slate-600 transition hover:border-slate-400"
            >
              + Добавить строку
            </button>
          </div>
          <div className="overflow-x-auto rounded-lg border border-slate-200">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-100 bg-slate-50 text-start text-[11px] font-medium uppercase tracking-wider text-slate-500">
                  <th className="px-3 py-2">Описание</th>
                  <th className="w-20 px-3 py-2">Кол-во</th>
                  <th className="w-20 px-3 py-2">Ед.</th>
                  <th className="w-28 px-3 py-2">Цена за ед.</th>
                  <th className="w-28 px-3 py-2 text-end">Сумма</th>
                  <th className="w-10 px-2 py-2" />
                </tr>
              </thead>
              <tbody>
                {lines.map((line, i) => {
                  const lt = lineTotal(line);
                  return (
                    <tr key={i} className="border-b border-slate-50">
                      <td className="px-2 py-1.5">
                        <input
                          value={line.requestedText}
                          onChange={(e) => updateLine(i, { requestedText: e.target.value })}
                          placeholder="Товар / услуга"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          type="number"
                          min="1"
                          value={line.quantity}
                          onChange={(e) => updateLine(i, { quantity: parseInt(e.target.value, 10) || 1 })}
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm text-end"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          value={line.uom}
                          onChange={(e) => updateLine(i, { uom: e.target.value })}
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm"
                        />
                      </td>
                      <td className="px-2 py-1.5">
                        <input
                          value={line.unitPrice}
                          onChange={(e) => updateLine(i, { unitPrice: e.target.value })}
                          placeholder="0.00"
                          className="w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-sm text-end"
                        />
                      </td>
                      <td className="px-3 py-1.5 text-end font-medium text-slate-700">
                        {lt > 0 ? formatAmount(lt, form.currencyCode) : '—'}
                      </td>
                      <td className="px-1 py-1.5">
                        {lines.length > 1 && (
                          <button
                            type="button"
                            onClick={() => removeLine(i)}
                            className="text-slate-300 transition hover:text-red-500"
                            aria-label="Удалить строку"
                          >
                            ×
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
              {total > 0 && (
                <tfoot>
                  <tr className="bg-slate-50">
                    <td colSpan={4} className="px-3 py-2 text-end text-xs font-medium uppercase tracking-wider text-slate-500">
                      Итого
                    </td>
                    <td className="px-3 py-2 text-end font-semibold text-slate-900">
                      {formatAmount(total, form.currencyCode)}
                    </td>
                    <td />
                  </tr>
                </tfoot>
              )}
            </table>
          </div>
        </div>
        )}

        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Условия оплаты</label>
          <input value={form.paymentTerms} onChange={(e) => setForm((c) => ({ ...c, paymentTerms: e.target.value }))}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">
            Примечания{mode === 'document' ? ' / Описание КП *' : ''}
          </label>
          <AutoGrowTextarea
            value={form.notes}
            onChange={(e) => setForm((c) => ({ ...c, notes: e.target.value }))}
            minRows={mode === 'document' ? 6 : 3}
            placeholder={mode === 'document'
              ? 'Что за КП, ключевые позиции/условия — для быстрой ориентации'
              : ''}
            className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm resize-none"
          />
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button type="submit" disabled={saving}
          className="w-fit rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white disabled:opacity-50 hover:bg-slate-800">
          {saving ? 'Создание…' : 'Создать КП'}
        </button>
      </form>
    </div>
  );
}
