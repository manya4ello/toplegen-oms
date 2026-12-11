'use client';

import { DirectoryField, DeliveryTermsField } from '@/components/directory-field';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';
import type { DirectTradeRecordItem } from '@/lib/domain';
import { TRACKING_COPY, TRACKING_STAGES } from '../direct-trade-tracking';

const FIELDS = ['purchaseReference', 'purchaseDate', 'saleReference', 'saleDate', 'incoterm', 'carrierName', 'trackingRef', 'notes', 'expectedArrivalDate', 'trackingStage', 'customerCompanyName'] as const;
type Fields = Record<typeof FIELDS[number], string>;
type CorrectionDetails = Partial<Fields> & { saleTotalAmount?: string; saleCurrencyCode?: string };
const LIMITS = [200, 10, 200, 10, 100, 150, 200, 30000, 10, 40, 300];
const COPY = {
  ru: { buyer: 'Имя покупателя', buyerRequired: 'Укажите имя покупателя.', open: 'Исправить реквизиты', help: 'Исправление сохранится в этой записи с причиной и автором. Номер сделки не меняется.', completion: 'Пустую сумму исторической продажи можно заполнить один раз. Укажите сумму и валюту. Если в документе нет даты продажи, оставьте поле пустым. Существующая валюта сохраняется.', amount: 'Сумма продажи', currency: 'Валюта продажи', amountRequired: 'Для заполнения валюты укажите сумму продажи.', amountInvalid: 'Укажите неотрицательную сумму с точностью до двух знаков.', factsRequired: 'Для заполнения суммы нужна валюта продажи.', unavailable: 'Сумма уже заполнена или запись больше не подходит. Обновите страницу.', currencyLocked: 'Существующую валюту продажи менять нельзя.', fields: ['Документ покупки', 'Дата покупки', 'Документ продажи', 'Дата продажи', 'Условия поставки', 'Перевозчик', 'Трекинг-номер', 'Примечание'], reason: 'Причина исправления', save: 'Сохранить исправление', cancel: 'Отмена', saving: 'Сохранение…', saved: 'Реквизиты исправлены.', completed: 'Сумма продажи заполнена. Обновляю запись…', retry: 'Ответ не получен. Повторите ту же отправку.', stale: 'Запись изменилась. Закройте форму и откройте её снова, чтобы проверить актуальные данные перед исправлением.', failed: 'Не удалось сохранить исправление.', invalid: 'Укажите причину от 5 до 1000 символов.', duplicate: 'Этот инвойс уже записан. Откройте существующую сделку.', readOnly: 'Запись аннулирована или закрыта для исправлений.' },
  en: { buyer: 'Buyer name', buyerRequired: 'Enter a buyer name.', open: 'Correct details', help: 'The correction, reason and author stay with this record. Its number does not change.', completion: 'An empty historical sale amount can be filled once. Enter the amount and currency. Leave the sale date blank if the document has no date. An existing currency stays fixed.', amount: 'Sale amount', currency: 'Sale currency', amountRequired: 'Enter the sale amount to complete the currency.', amountInvalid: 'Enter a nonnegative amount with at most two decimal places.', factsRequired: 'Enter a sale currency to complete the amount.', unavailable: 'The amount is already filled or this record is no longer eligible. Reload the page.', currencyLocked: 'The existing sale currency cannot be changed.', fields: ['Purchase document', 'Purchase date', 'Sale document', 'Sale date', 'Delivery terms', 'Carrier', 'Tracking number', 'Notes'], reason: 'Correction reason', save: 'Save correction', cancel: 'Cancel', saving: 'Saving…', saved: 'Details corrected.', completed: 'Sale amount completed. Refreshing the record…', retry: 'No response received. Retry the same submission.', stale: 'The record changed. Close and reopen the form to review current details before correcting it.', failed: 'Could not save the correction.', invalid: 'Enter a reason of 5 to 1000 characters.', duplicate: 'This invoice is already recorded. Open the existing trade.', readOnly: 'This record is voided or closed to corrections.' },
  he: { buyer: 'שם הקונה', buyerRequired: 'יש להזין שם קונה.', open: 'תיקון פרטים', help: 'התיקון, הסיבה והמחבר יישמרו ברשומה זו. מספר העסקה לא משתנה.', completion: 'ניתן להשלים סכום מכירה ריק בעסקה היסטורית פעם אחת. יש להזין סכום ומטבע. אם אין תאריך מכירה במסמך, השאירו את השדה ריק. מטבע קיים נשאר קבוע.', amount: 'סכום מכירה', currency: 'מטבע מכירה', amountRequired: 'יש להזין סכום מכירה כדי להשלים את המטבע.', amountInvalid: 'יש להזין סכום לא שלילי עם עד שתי ספרות אחרי הנקודה.', factsRequired: 'להשלמת הסכום יש להזין מטבע מכירה.', unavailable: 'הסכום כבר מולא או שהרשומה אינה מתאימה עוד. יש לרענן את הדף.', currencyLocked: 'לא ניתן לשנות מטבע מכירה קיים.', fields: ['מסמך רכישה', 'תאריך רכישה', 'מסמך מכירה', 'תאריך מכירה', 'תנאי מסירה', 'מוביל', 'מספר מעקב', 'הערות'], reason: 'סיבת התיקון', save: 'שמירת התיקון', cancel: 'ביטול', saving: 'שומר…', saved: 'הפרטים תוקנו.', completed: 'סכום המכירה הושלם. הרשומה מתרעננת…', retry: 'לא התקבלה תשובה. נסו שוב את אותה שליחה.', stale: 'הרשומה השתנתה. סגרו ופתחו את הטופס כדי לבדוק את הנתונים העדכניים לפני התיקון.', failed: 'שמירת התיקון נכשלה.', invalid: 'הזינו סיבה באורך 5 עד 1000 תווים.', duplicate: 'חשבונית זו כבר רשומה. פתחו את העסקה הקיימת.', readOnly: 'הרשומה בוטלה או סגורה לתיקונים.' },
} as const;

function fieldsOf(record: DirectTradeRecordItem): Fields {
  return Object.fromEntries(FIELDS.map(field => [field, field.endsWith('Date') ? record[field]?.slice(0, 10) ?? '' : record[field] ?? ''])) as Fields;
}

export function sendDirectTradeDetailsCorrection(fetcher: typeof fetch, id: string, key: string,
  body: { expectedUpdatedAt: string; reason: string; details: CorrectionDetails }): Promise<Response> {
  return fetcher(`/api/proxy/direct-trade-records/${id}/details`, {
    method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': key }, body: JSON.stringify(body),
  });
}

export function DirectTradeDetailsForm({ record }: { record: DirectTradeRecordItem }) {
  const { locale } = useLocale(), router = useRouter(), c = COPY[locale];
  const tracking = TRACKING_COPY[locale];
  const [open, setOpen] = useState(false);
  const [fields, setFields] = useState(() => fieldsOf(record));
  const [saleAmount, setSaleAmount] = useState('');
  const [saleCurrency, setSaleCurrency] = useState(record.saleCurrencyCode ?? '');
  const [base, setBase] = useState(() => ({ fields: fieldsOf(record), updatedAt: record.updatedAt }));
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [message, setMessage] = useState('');
  const [duplicateId, setDuplicateId] = useState<string | null>(null);
  const [pending, setPending] = useState<{ key: string; body: { expectedUpdatedAt: string; reason: string; details: CorrectionDetails } } | null>(null);
  const inFlight = useRef(false);
  const canCompleteSale = record.mode === 'historical_completed' && record.status === 'recorded' && record.saleTotalAmount === null;
  const canEditBuyer = record.mode === 'direct_active' && record.status === 'needs_follow_up' && record.customerCompanyId === null;
  const editableFields = FIELDS.filter(field => field !== 'customerCompanyName' || canEditBuyer);
  const changedFields = editableFields.filter(field => field === 'customerCompanyName'
    ? fields[field].trim() !== base.fields[field].trim()
    : fields[field] !== base.fields[field]);
  const changed = changedFields.length > 0 || (canCompleteSale && (saleAmount.trim() !== '' || saleCurrency !== (record.saleCurrencyCode ?? '')));
  async function save() {
    if (inFlight.current || stale || !changed) return;
    if (reason.trim().length < 5 || reason.length > 1000) { setMessage(c.invalid); return; }
    if (changedFields.includes('customerCompanyName') && !fields.customerCompanyName.trim()) {
      setMessage(c.buyerRequired); return;
    }
    const completingSale = canCompleteSale && saleAmount.trim() !== '';
    if (canCompleteSale && !completingSale && saleCurrency !== (record.saleCurrencyCode ?? '')) { setMessage(c.amountRequired); return; }
    if (completingSale && !/^(?:0|[1-9]\d{0,15})(?:\.\d{1,2})?$/.test(saleAmount.trim())) { setMessage(c.amountInvalid); return; }
    if (completingSale && !/^[A-Z]{3}$/.test(saleCurrency.trim().toUpperCase())) { setMessage(c.factsRequired); return; }
    const command = pending ?? { key: crypto.randomUUID(), body: { expectedUpdatedAt: base.updatedAt, reason: reason.trim(),
      details: { ...Object.fromEntries(changedFields.map(field => [field, fields[field]])),
        ...(completingSale ? { saleTotalAmount: saleAmount.trim(), ...(!record.saleCurrencyCode ? { saleCurrencyCode: saleCurrency.trim().toUpperCase() } : {}) } : {}) } } };
    setPending(command); setBusy(true); inFlight.current = true; setMessage(''); setDuplicateId(null);
    try {
      const response = await sendDirectTradeDetailsCorrection(fetch, record.id, command.key, command.body);
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        if (error.code === 'DIRECT_TRADE_CHANGED' || error.code === 'DIRECT_TRADE_OPERATION_CONFLICT') {
          setStale(true); setPending(null); setMessage(c.stale); router.refresh();
        } else if (error.code === 'DIRECT_TRADE_READ_ONLY' || error.code === 'DIRECT_TRADE_BUYER_NAME_LOCKED') {
          setStale(true); setPending(null); setMessage(c.readOnly); router.refresh();
        } else if (error.code === 'DIRECT_TRADE_SALE_COMPLETION_UNAVAILABLE') {
          setStale(true); setPending(null); setMessage(c.unavailable); router.refresh();
        } else if (error.code === 'DIRECT_TRADE_SALE_CURRENCY_LOCKED') {
          setPending(null); setMessage(c.currencyLocked);
        } else if (error.code === 'DIRECT_TRADE_SALE_FACTS_REQUIRED' || error.code === 'INVALID_DIRECT_TRADE_DETAILS') {
          setPending(null); setMessage(c.factsRequired);
        } else if (error.code === 'DIRECT_TRADE_INVOICE_DUPLICATE') {
          setPending(null); setMessage(c.duplicate);
          if (/^[a-f0-9-]{36}$/i.test(error.existingRecordId ?? '')) setDuplicateId(error.existingRecordId);
        } else if (response.status >= 500 || response.status === 409) setMessage(c.retry);
        else { setPending(null); setMessage(c.failed); }
        return;
      }
      setPending(null); setOpen(false); setReason(''); setMessage(completingSale ? c.completed : c.saved); router.refresh();
    } catch { setMessage(c.retry); }
    finally { inFlight.current = false; setBusy(false); }
  }
  const inputClass = 'w-full rounded-input border px-3 py-2 text-sm disabled:opacity-60';
  const inputStyle = { borderColor: 'var(--border-2)', background: 'var(--bg-surface)', color: 'var(--text-1)' };
  return <section className="rounded-card border p-4" style={{ borderColor: 'var(--border-1)', background: 'var(--bg-surface)' }}>
    {!open && <><Button onClick={() => { const current = fieldsOf(record); setFields(current); setBase({ fields: current, updatedAt: record.updatedAt }); setSaleAmount(''); setSaleCurrency(record.saleCurrencyCode ?? ''); setReason(''); setMessage(''); setStale(false); setDuplicateId(null); setOpen(true); }}>{c.open}</Button>
      {canCompleteSale && <p className="mt-2 text-sm" style={{ color: 'var(--text-2)' }}>{c.completion}</p>}</>}
    {open && <form className="space-y-3" onSubmit={event => { event.preventDefault(); void save(); }}>
      <h2 className="text-sm font-semibold">{c.open} · {record.recordNo}</h2>
      <p className="text-sm" style={{ color: 'var(--text-2)' }}>{c.help}</p>
      <p className="text-sm" style={{ color: 'var(--text-2)' }}>{tracking.help}</p>
      {canCompleteSale && <p className="text-sm" style={{ color: 'var(--text-2)' }}>{c.completion}</p>}
      <div className="grid gap-3 sm:grid-cols-2">{editableFields.map((field, index) => <label key={field} className={`block text-xs ${field === 'notes' ? 'sm:col-span-2' : ''}`}>
        <span className="mb-1 block">{field === 'customerCompanyName' ? c.buyer : field === 'expectedArrivalDate' ? tracking.arrival : field === 'trackingStage' ? tracking.stage : c.fields[index]}</span>
        {field === 'trackingStage' ? <select className={inputClass} style={inputStyle} value={fields[field]}
          disabled={busy || !!pending || stale} onChange={event => setFields(value => ({ ...value, [field]: event.target.value }))}>
          <option value="">{tracking.unknown}</option>{TRACKING_STAGES.map((stage, stageIndex) => <option key={stage} value={stage}>{tracking.stages[stageIndex]}</option>)}
        </select> : field === 'notes' ? <textarea rows={3} className={inputClass} style={inputStyle} value={fields[field]} maxLength={LIMITS[index]}
          disabled={busy || !!pending || stale} onChange={event => setFields(value => ({ ...value, [field]: event.target.value }))} />
          : field === 'incoterm' ? <DeliveryTermsField value={fields.incoterm} disabled={busy || !!pending || stale} onChange={incoterm => setFields(value => ({ ...value, incoterm }))} />
          : <input className={inputClass} style={inputStyle} type={field.endsWith('Date') ? 'date' : 'text'} value={fields[field]} maxLength={LIMITS[index]}
            disabled={busy || !!pending || stale} onChange={event => setFields(value => ({ ...value, [field]: event.target.value }))} />}
      </label>)}</div>
      {canCompleteSale && <div className="grid gap-3 sm:grid-cols-2">
        <label className="block text-xs"><span className="mb-1 block">{c.amount}</span><input className={inputClass} style={inputStyle} type="text" inputMode="decimal" value={saleAmount} maxLength={19}
          disabled={busy || !!pending || stale} onChange={event => setSaleAmount(event.target.value)} /></label>
        <label className="block text-xs"><span className="mb-1 block">{c.currency}</span><DirectoryField kind="currency" value={saleCurrency} onChange={next => setSaleCurrency(next)} label={c.currency} disabled={busy || !!pending || stale || !!record.saleCurrencyCode} /></label>
      </div>}
      <label className="block text-xs"><span className="mb-1 block">{c.reason}</span><textarea className={inputClass} style={inputStyle} rows={2} value={reason} required minLength={5} maxLength={1000}
        disabled={busy || !!pending || stale} onChange={event => setReason(event.target.value)} /></label>
      <div className="flex flex-wrap gap-2"><Button type="submit" variant="primary" disabled={busy || stale || !changed}>{busy ? c.saving : c.save}</Button>
        {!pending && <Button disabled={busy} onClick={() => { setOpen(false); setMessage(''); setDuplicateId(null); }}>{c.cancel}</Button>}</div>
    </form>}
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
    {duplicateId && <a className="text-sm underline" href={`/app/trade-records/${duplicateId}`}>{c.duplicate}</a>}
  </section>;
}
