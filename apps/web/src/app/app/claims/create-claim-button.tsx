'use client';

import { useState, useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { CompanyAutocomplete } from '@/components/company-autocomplete';
import { UserAutocomplete } from '@/components/user-autocomplete';

interface CompanyOption { id: string; displayName: string; }
interface UserOption { id: string; displayName: string; login: string; }
interface OrderOption { id: string; orderNo: string; customerCompanyName: string; }

const CLAIM_TYPES = [
  { value: 'from_customer', label: 'От клиента' },
  { value: 'to_supplier', label: 'К поставщику' },
];

const CAUSE_TYPES = [
  { value: 'defect', label: 'Брак' },
  { value: 'short_delivery', label: 'Недопоставка' },
  { value: 'wrong_item', label: 'Не тот товар' },
  { value: 'quality', label: 'Качество' },
  { value: 'delay', label: 'Просрочка доставки' },
  { value: 'other', label: 'Другое' },
];

export function CreateClaimButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [orders, setOrders] = useState<OrderOption[]>([]);
  const [loadingData, setLoadingData] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [form, setForm] = useState({
    claimType: 'from_customer',
    causeType: 'defect',
    companyId: '',
    clientCompanyName: '',
    responsibleUser: '',
    linkedOrderNo: '',
    claimAmount: '',
    currencyCode: '',
    notes: '',
    dueAt: '',
  });

  useEffect(() => {
    if (!open) return;
    setLoadingData(true);
    setLoadError(null);
    const load = async (url: string) => {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) throw new Error(`${url} → ${res.status}`);
      return res.json() as Promise<{ items: unknown[] }>;
    };
    Promise.all([
      load('/api/proxy/companies'),
      load('/api/proxy/users'),
      load('/api/proxy/sales-orders?limit=200'),
      fetch('/api/proxy/auth/me', { credentials: 'include' })
        .then((r) => (r.ok ? (r.json() as Promise<{ user?: { displayName?: string } }>) : Promise.resolve({ user: undefined })))
        .catch(() => ({ user: undefined })),
    ])
      .then(([c, u, o, me]) => {
        setCompanies((c.items as CompanyOption[]) ?? []);
        setUsers((u.items as UserOption[]) ?? []);
        setOrders((o.items as OrderOption[]) ?? []);
        const meName = (me as { user?: { displayName?: string } }).user?.displayName;
        if (meName) setForm((f) => ({ ...f, responsibleUser: meName }));
      })
      .catch((err: unknown) => {
        const msg = err instanceof Error ? err.message : String(err);
        setLoadError(`Не удалось загрузить справочники (${msg}). Проверьте права доступа.`);
      })
      .finally(() => setLoadingData(false));
  }, [open]);

  function handleCompanyChange(companyId: string) {
    const company = companies.find((c) => c.id === companyId);
    setForm((f) => ({ ...f, companyId, clientCompanyName: company?.displayName ?? '' }));
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!form.companyId || !form.clientCompanyName.trim()) { setError('Выберите компанию'); return; }
    if (form.claimAmount.trim() && !form.currencyCode) { setError('Выберите валюту суммы'); return; }
    if (!form.responsibleUser.trim()) { setError('Укажите ответственного'); return; }
    setSaving(true);
    setError(null);

    const body = {
      claimType: form.claimType,
      causeType: form.causeType,
      clientCompanyId: form.companyId,
      clientCompanyName: form.clientCompanyName.trim(),
      responsibleUser: form.responsibleUser.trim(),
      linkedOrderNo: form.linkedOrderNo.trim() || undefined,
      claimAmount: form.claimAmount.trim() || undefined,
      currencyCode: form.claimAmount.trim() ? form.currencyCode : undefined,
      notes: form.notes.trim() || undefined,
      dueAt: form.dueAt || undefined,
      items: [],
    };

    try {
      const res = await fetch('/api/proxy/claims', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { message?: string };
        throw new Error(data.message ?? 'Не удалось создать претензию');
      }
      const data = await res.json() as { claim?: { id: string } };
      setOpen(false);
      if (data.claim?.id) {
        router.push(`/app/claims/${data.claim.id}`);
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
        + Новая претензия
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <div className="mb-4 flex items-center justify-between">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Новая претензия</p>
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
            <label className="mb-1 block text-xs font-medium text-slate-500">Тип</label>
            <select value={form.claimType} onChange={(e) => setForm((c) => ({ ...c, claimType: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              {CLAIM_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Причина</label>
            <select value={form.causeType} onChange={(e) => setForm((c) => ({ ...c, causeType: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              {CAUSE_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
            </select>
          </div>
        </div>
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
            <label className="mb-1 block text-xs font-medium text-slate-500">Ответственный *</label>
            <UserAutocomplete
              value={form.responsibleUser}
              options={users}
              disabled={loadingData}
              placeholder="Начните вводить имя…"
              onChange={(name) => setForm((f) => ({ ...f, responsibleUser: name }))}
            />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Связанный заказ</label>
            <select
              value={form.linkedOrderNo}
              onChange={(e) => setForm((c) => ({ ...c, linkedOrderNo: e.target.value }))}
              disabled={loadingData}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="">Нет</option>
              {orders.map((o) => <option key={o.id} value={o.orderNo}>{o.orderNo} · {o.customerCompanyName}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Сумма</label>
            <input type="number" step="0.01" value={form.claimAmount} onChange={(e) => setForm((c) => ({ ...c, claimAmount: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" placeholder="0.00" />
          </div>
          <div>
            <label htmlFor="claim-currency" className="mb-1 block text-xs font-medium text-slate-500">Валюта</label>
            <select id="claim-currency" value={form.currencyCode}
              required={Boolean(form.claimAmount.trim())}
              onChange={(e) => setForm((c) => ({ ...c, currencyCode: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm">
              <option value="">Выберите валюту</option>
              {['USD', 'EUR', 'ILS', 'RUB', 'GBP', 'CNY', 'CHF', 'JPY'].map(code => <option key={code} value={code}>{code}</option>)}
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Срок</label>
            <input type="date" value={form.dueAt} onChange={(e) => setForm((c) => ({ ...c, dueAt: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" />
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">Примечания</label>
          <textarea value={form.notes} onChange={(e) => setForm((c) => ({ ...c, notes: e.target.value }))}
            rows={2} className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm resize-none" />
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button type="submit" disabled={saving}
          className="w-fit rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white disabled:opacity-50 hover:bg-slate-800">
          {saving ? 'Создание…' : 'Создать претензию'}
        </button>
      </form>
    </div>
  );
}
