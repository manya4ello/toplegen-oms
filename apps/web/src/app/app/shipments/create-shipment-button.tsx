'use client';

import { useState, useEffect, useRef } from 'react';
import { useRouter } from 'next/navigation';

interface PoOption { id: string; poNo: string; supplierCompanyName: string; status: string; }
interface SoOption { id: string; orderNo: string; customerCompanyName: string; status: string; }

export function CreateShipmentButton() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [outcomeUnknown, setOutcomeUnknown] = useState(false);
  const operationKey = useRef<string | null>(null);

  const [pos, setPos] = useState<PoOption[]>([]);
  const [sos, setSos] = useState<SoOption[]>([]);
  const [loadingData, setLoadingData] = useState(false);

  const [form, setForm] = useState({
    direction: 'outgoing' as 'incoming' | 'outgoing',
    linkedPurchaseOrderId: '',
    linkedSalesOrderId: '',
    routeLabel: '',
    carrierName: '',
    trackingRef: '',
    etaDate: '',
    fromLocation: '',
    toLocation: '',
    mode: 'road',
  });

  useEffect(() => {
    if (!open) return;
    setLoadingData(true);
    Promise.all([
      fetch('/api/proxy/purchase-orders?limit=200', { credentials: 'include' })
        .then((r) => r.json() as Promise<{ items: PoOption[] }>)
        .catch(() => ({ items: [] })),
      fetch('/api/proxy/sales-orders?limit=200', { credentials: 'include' })
        .then((r) => r.json() as Promise<{ items: SoOption[] }>)
        .catch(() => ({ items: [] })),
    ]).then(([p, s]) => {
      setPos(p.items ?? []);
      setSos(s.items ?? []);
    }).finally(() => setLoadingData(false));
  }, [open]);

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (saving || outcomeUnknown) return;
    if (form.direction === 'incoming' && !form.linkedPurchaseOrderId) {
      setError('Выберите заказ поставщику');
      return;
    }
    if (form.direction === 'outgoing' && !form.linkedSalesOrderId) {
      setError('Выберите заказ клиента');
      return;
    }
    setSaving(true);
    setError(null);

    const body = {
      routeLabel: form.routeLabel.trim() || undefined,
      carrierName: form.carrierName.trim() || undefined,
      trackingRef: form.trackingRef.trim() || undefined,
      etaDate: form.etaDate || undefined,
      fromLocation: form.fromLocation.trim() || undefined,
      toLocation: form.toLocation.trim() || undefined,
      mode: form.mode.trim() || undefined,
    };
    const sourceId = form.direction === 'incoming'
      ? form.linkedPurchaseOrderId
      : form.linkedSalesOrderId;
    const sourcePath = form.direction === 'incoming'
      ? `from-purchase-order/${sourceId}`
      : `from-sales-order/${sourceId}`;
    operationKey.current ??= `shipment-create-${crypto.randomUUID()}`;

    try {
      const res = await fetch(`/api/proxy/shipments/${sourcePath}`, {
        method: 'POST',
        signal: AbortSignal.timeout(30_000),
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': operationKey.current,
        },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        if (res.status === 408 || res.status >= 500) {
          setOutcomeUnknown(true);
          setError('Не удалось подтвердить результат создания. Проверьте список отгрузок перед повторной попыткой.');
          return;
        }
        const data = await res.json().catch(() => ({})) as { message?: string };
        setError(data.message ?? 'Не удалось создать отгрузку');
        return;
      }
      const data = await res.json().catch(() => null) as { shipment?: { id?: unknown } } | null;
      if (typeof data?.shipment?.id !== 'string' || !data.shipment.id) {
        setOutcomeUnknown(true);
        setError('Сервер не подтвердил номер созданной отгрузки. Проверьте список отгрузок перед повторной попыткой.');
        return;
      }
      setOpen(false);
      router.push(`/app/shipments/${data.shipment.id}`);
    } catch {
      setOutcomeUnknown(true);
      setError('Связь прервалась, результат создания неизвестен. Проверьте список отгрузок перед повторной попыткой.');
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => {
          operationKey.current = `shipment-create-${crypto.randomUUID()}`;
          setOpen(true);
        }}
        className="rounded-full bg-slate-950 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800"
      >
        + Новая отгрузка
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
      <div className="mb-4 flex items-center justify-between">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Новая отгрузка</p>
        <button onClick={() => { if (!saving && !outcomeUnknown) { setOpen(false); setError(null); } }} disabled={saving || outcomeUnknown} className="text-xs text-slate-400 hover:text-slate-700 disabled:opacity-50">Отмена</button>
      </div>
      <form onSubmit={handleSubmit} className="grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Направление *</label>
            <select
              value={form.direction}
              onChange={(e) => setForm((c) => ({ ...c, direction: e.target.value as 'incoming' | 'outgoing' }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="outgoing">Исходящая (клиенту)</option>
              <option value="incoming">Входящая (от поставщика)</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Транспорт</label>
            <select
              value={form.mode}
              onChange={(e) => setForm((c) => ({ ...c, mode: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="road">Авто</option>
              <option value="sea">Морем</option>
              <option value="air">Авиа</option>
              <option value="rail">Ж/д</option>
            </select>
          </div>
        </div>
        {form.direction === 'incoming' ? (
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Заказ поставщику (PO) *</label>
            <select
              value={form.linkedPurchaseOrderId}
              onChange={(e) => setForm((c) => ({ ...c, linkedPurchaseOrderId: e.target.value }))}
              disabled={loadingData}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="">{loadingData ? 'Загрузка…' : pos.length === 0 ? 'Нет PO' : 'Выберите PO'}</option>
              {pos
                .filter((p) => ['confirmed_by_supplier', 'in_transit', 'partially_received'].includes(p.status))
                .map((p) => <option key={p.id} value={p.id}>{p.poNo} · {p.supplierCompanyName}</option>)}
            </select>
          </div>
        ) : (
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Заказ клиента (SO) *</label>
            <select
              value={form.linkedSalesOrderId}
              onChange={(e) => setForm((c) => ({ ...c, linkedSalesOrderId: e.target.value }))}
              disabled={loadingData}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm"
            >
              <option value="">{loadingData ? 'Загрузка…' : sos.length === 0 ? 'Нет SO' : 'Выберите SO'}</option>
              {sos
                .filter((s) => ['confirmed', 'in_progress', 'partially_fulfilled'].includes(s.status))
                .map((s) => <option key={s.id} value={s.id}>{s.orderNo} · {s.customerCompanyName}</option>)}
            </select>
            <p className="mt-1 text-xs text-slate-500">
              Исходящая отгрузка создаётся только из заранее распределённого складского остатка.
            </p>
          </div>
        )}
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Откуда</label>
            <input value={form.fromLocation} onChange={(e) => setForm((c) => ({ ...c, fromLocation: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" placeholder="Авто-заполнение из заказа" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Куда</label>
            <input value={form.toLocation} onChange={(e) => setForm((c) => ({ ...c, toLocation: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" placeholder="Авто-заполнение из заказа" />
          </div>
        </div>
        <div className="grid gap-4 sm:grid-cols-3">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Перевозчик</label>
            <input value={form.carrierName} onChange={(e) => setForm((c) => ({ ...c, carrierName: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" placeholder="DHL, FedEx…" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">Трекинг-номер</label>
            <input value={form.trackingRef} onChange={(e) => setForm((c) => ({ ...c, trackingRef: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" placeholder="TRK-…" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">ETA</label>
            <input type="date" value={form.etaDate} onChange={(e) => setForm((c) => ({ ...c, etaDate: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-sm" />
          </div>
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        {outcomeUnknown && (
          <button type="button" onClick={() => window.location.reload()} className="w-fit rounded-full border border-slate-300 px-5 py-2 text-sm font-medium text-slate-700 hover:border-slate-950">
            Обновить список отгрузок
          </button>
        )}
        <button type="submit" disabled={saving || outcomeUnknown}
          className="w-fit rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white disabled:opacity-50 hover:bg-slate-800">
          {saving ? 'Создание…' : 'Создать отгрузку'}
        </button>
      </form>
    </div>
  );
}
