'use client';
import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from '@/components/providers';
import { CompanyAutocomplete } from '@/components/company-autocomplete';
import type { DirectTradeRecordItem } from '@/lib/domain';
const fields = ['purchaseGoodsAmount','purchaseAdditionalCost','purchaseTotalAmount','purchaseCurrencyCode','saleTotalAmount','saleCurrencyCode'] as const;
const copy = {
  ru: { title: 'Исправить финансовые факты', help: 'Только исторические сведения. Остатки, взаиморасчёты и связанные документы не изменятся. Их сверка выполняется отдельно. Валюта меняет обозначение, без конвертации сумм; итог не рассчитывается из строк.', labels: ['Товары: закупка','Дополнительные расходы','Итого закупка','Валюта закупки','Итого продажа','Валюта продажи'], supplier: 'Поставщик', customer: 'Клиент', name: 'Название без связи с CRM', company: 'Компания CRM', lines: 'Позиции', description: 'Описание', quantity: 'Количество', uom: 'Единица', purchase: 'Цена закупки', sale: 'Цена продажи', supplierSku: 'Артикул поставщика', customerSku: 'Артикул клиента', add: 'Добавить позицию', remove: 'Убрать позицию', reason: 'Причина исправления', review: 'Проверить изменения', confirm: 'Подтвердить исправление', cancel: 'Отмена', ack: 'Подтверждаю: исправляю только исторические факты, связанные документы и балансы сверю отдельно.', before: 'Было', after: 'Станет', unknown: 'Результат неизвестен. Сначала проверьте квитанцию операции.', recover: 'Проверить квитанцию', retry: 'Повторить тот же запрос', absent: 'Квитанция пока не найдена. Это не доказывает откат; можно явно повторить только тот же запрос.', saved: 'Исторические факты исправлены.', failed: 'Не удалось выполнить действие. Проверьте поля, права и актуальность записи.', loading: 'Загрузка…', clear: 'Очистить', empty: 'Компании не найдены', refine: 'Уточните поиск…' },
  en: { title: 'Correct financial facts', help: 'Historical evidence only. Stock, balances and linked documents will not change; reconcile them separately. Currency changes the label without conversion; totals are not calculated from lines.', labels: ['Purchase goods','Additional costs','Purchase total','Purchase currency','Sale total','Sale currency'], supplier: 'Supplier', customer: 'Customer', name: 'Unlinked evidence name', company: 'CRM company', lines: 'Lines', description: 'Description', quantity: 'Quantity', uom: 'Unit', purchase: 'Purchase price', sale: 'Sale price', supplierSku: 'Supplier SKU', customerSku: 'Customer SKU', add: 'Add line', remove: 'Remove line', reason: 'Correction reason', review: 'Review changes', confirm: 'Confirm correction', cancel: 'Cancel', ack: 'I confirm this changes historical evidence only; I will reconcile linked documents and balances separately.', before: 'Before', after: 'After', unknown: 'Outcome unknown. Read the operation receipt first.', recover: 'Read receipt', retry: 'Repeat the same request', absent: 'Receipt not observed yet. This does not prove rollback; only the same request may be explicitly repeated.', saved: 'Historical facts corrected.', failed: 'Action unavailable. Check fields, permissions and the current record.', loading: 'Loading…', clear: 'Clear', empty: 'No companies found', refine: 'Refine the search…' },
  he: { title: 'תיקון נתונים כספיים', help: 'מידע היסטורי בלבד. מלאי, יתרות ומסמכים מקושרים לא ישתנו; יש להתאים אותם בנפרד. שינוי מטבע אינו ממיר סכומים; הסכום אינו מחושב מהשורות.', labels: ['עלות סחורה','עלויות נוספות','סך רכישה','מטבע רכישה','סך מכירה','מטבע מכירה'], supplier: 'ספק', customer: 'לקוח', name: 'שם ללא קישור ל-CRM', company: 'חברת CRM', lines: 'שורות', description: 'תיאור', quantity: 'כמות', uom: 'יחידה', purchase: 'מחיר רכישה', sale: 'מחיר מכירה', supplierSku: 'מק״ט ספק', customerSku: 'מק״ט לקוח', add: 'הוספת שורה', remove: 'הסרת שורה', reason: 'סיבת התיקון', review: 'בדיקת השינויים', confirm: 'אישור התיקון', cancel: 'ביטול', ack: 'אני מאשר שינוי מידע היסטורי בלבד; אתאים מסמכים ויתרות בנפרד.', before: 'לפני', after: 'אחרי', unknown: 'התוצאה לא ידועה. יש לקרוא תחילה את אישור הפעולה.', recover: 'קריאת אישור', retry: 'שליחת אותה בקשה שוב', absent: 'האישור טרם נמצא. זו אינה הוכחה לביטול; ניתן לשלוח שוב רק אותה בקשה.', saved: 'הנתונים ההיסטוריים תוקנו.', failed: 'הפעולה לא זמינה. בדקו שדות, הרשאות ועדכניות הרשומה.', loading: 'טוען…', clear: 'ניקוי', empty: 'לא נמצאו חברות', refine: 'צמצמו את החיפוש…' },
};
type Line = DirectTradeRecordItem['lines'][number];
type Attempt = { key: string; body: { expectedUpdatedAt: string; reason: string; evidenceOnly: true; facts: Record<string, unknown> } };
export function DirectTradeFinancialForm({ record }: { record: DirectTradeRecordItem }) {
  const { locale } = useLocale(), c = copy[locale], router = useRouter(), lock = useRef(false);
  const [open, setOpen] = useState(false), [busy, setBusy] = useState(false), [review, setReview] = useState(false), [ack, setAck] = useState(false), [message, setMessage] = useState('');
  const [reason, setReason] = useState(''), [storage, setStorage] = useState(''), [attempt, setAttempt] = useState<Attempt | null>(null), [read, setRead] = useState(false);
  const [values, setValues] = useState(() => Object.fromEntries(fields.map(f => [f, record[f] ?? ''])) as Record<typeof fields[number], string>);
  const [lines, setLines] = useState<Line[]>(record.lines);
  const [parties, setParties] = useState({ supplier: { id: record.supplierCompanyId ?? '', name: record.supplierCompanyName }, customer: { id: record.customerCompanyId ?? '', name: record.customerCompanyName ?? '' } });
  const [companies, setCompanies] = useState<Array<{ id: string; displayName: string }>>(() => [{ id: record.supplierCompanyId, displayName: record.supplierCompanyName }, { id: record.customerCompanyId, displayName: record.customerCompanyName }].flatMap(party => party.id && party.displayName ? [{ id: party.id, displayName: party.displayName }] : []));
  useEffect(() => { let active = true; (async () => { try {
    const response = await fetch('/api/proxy/auth/me', { cache: 'no-store', signal: AbortSignal.timeout(20_000) });
    const data = await response.json(); if (!response.ok || typeof data.user?.id !== 'string') throw new Error();
    const key = `trade-financial:${data.user.id}:${record.id}`; const saved = sessionStorage.getItem(key);
    if (active) { setStorage(key); if (saved) { setAttempt(JSON.parse(saved)); setOpen(true); } }
  } catch { if (active) setMessage(c.failed); } })(); return () => { active = false; }; }, [record.id, c.failed]);
  async function edit() { setOpen(true); setBusy(true); try {
    const all: typeof companies = []; const signal = AbortSignal.timeout(20_000);
    for (;;) { const response = await fetch(`/api/proxy/companies?limit=200&offset=${all.length}`, { signal, cache: 'no-store' }); if (!response.ok) throw new Error(); const data = await response.json(); all.push(...data.items); if (!data.items.length || all.length >= data.total) break; }
    setCompanies(all);
  } catch { setMessage(c.failed); } finally { setBusy(false); } }
  const facts: Record<string, unknown> = {};
  for (const field of fields) if (values[field] !== (record[field] ?? '')) facts[field] = values[field];
  for (const role of ['supplier','customer'] as const) {
    const oldId = role === 'supplier' ? record.supplierCompanyId : record.customerCompanyId;
    const oldName = role === 'supplier' ? record.supplierCompanyName : record.customerCompanyName;
    if (parties[role].id !== (oldId ?? '')) facts[`${role}CompanyId`] = parties[role].id;
    else if (parties[role].name !== (oldName ?? '')) facts[`${role}CompanyName`] = parties[role].name;
  }
  if (JSON.stringify(lines) !== JSON.stringify(record.lines)) facts.lines = lines;
  const changed = Object.keys(facts).length > 0;
  async function recover() {
    if (!attempt || lock.current) return; lock.current = true; setBusy(true); setAck(false);
    try { const response = await fetch(`/api/trade-records/${record.id}/financial-correction`, { headers: { 'Idempotency-Key': attempt.key }, cache: 'no-store', signal: AbortSignal.timeout(40_000) }); const result = await response.json(); if (!response.ok) throw new Error();
      if (result.status === 'committed') { sessionStorage.removeItem(storage); setAttempt(null); setOpen(false); setMessage(c.saved); router.refresh(); }
      else if (result.status === 'not_observed') { setRead(true); setMessage(c.absent); } else throw new Error();
    } catch { setMessage(c.failed); } finally { lock.current = false; setBusy(false); }
  }
  async function save() {
    if (lock.current || !storage || !ack || (attempt ? !read : !review || !changed || reason.trim().length < 5)) return;
    const pending = attempt ?? { key: crypto.randomUUID(), body: { expectedUpdatedAt: record.updatedAt, reason: reason.trim(), evidenceOnly: true as const, facts } };
    lock.current = true; setBusy(true); setAck(false); setRead(false);
    try { const raw = JSON.stringify(pending); sessionStorage.setItem(storage, raw); if (sessionStorage.getItem(storage) !== raw) throw new Error(); setAttempt(pending);
      const response = await fetch(`/api/trade-records/${record.id}/financial-correction`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': pending.key }, body: JSON.stringify(pending.body), signal: AbortSignal.timeout(40_000) });
      const result = await response.json();
      if (!response.ok) { if ((response.status < 500 && ![408,409,429].includes(response.status)) || ['DIRECT_TRADE_CHANGED','DIRECT_TRADE_FINANCIAL_READ_ONLY'].includes(result.code)) { sessionStorage.removeItem(storage); setAttempt(null); setReview(false); } setMessage(c.failed); return; }
      if (!result.after || result.sideEffects !== 'none') throw new Error();
      sessionStorage.removeItem(storage); setAttempt(null); setOpen(false); setMessage(c.saved); router.refresh();
    } catch { setMessage(c.unknown); } finally { lock.current = false; setBusy(false); }
  }
  const control = 'min-h-11 w-full min-w-0 rounded-input border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-accent';
  const button = 'min-h-11 rounded-input border border-border-2 px-4 py-2 text-sm disabled:opacity-60 focus-visible:outline-2 focus-visible:outline-accent';
  const lineFields = ['description','quantity','uom','purchaseUnitPrice','saleUnitPrice','supplierSku','customerSku'] as const;
  const lineLabels = [c.description,c.quantity,c.uom,c.purchase,c.sale,c.supplierSku,c.customerSku];
  const lineSummary = (items: Line[]) => items.map(l => `${l.description} · ${l.quantity} ${l.uom} · ${l.purchaseUnitPrice ?? '—'} / ${l.saleUnitPrice ?? '—'} · ${l.supplierSku ?? '—'} / ${l.customerSku ?? '—'}`).join('\n');
  const display = (key: string, value: unknown) => {
    if (key === 'lines') return lineSummary(value as Line[]);
    if (key.endsWith('CompanyId')) {
      const found = companies.find(company => company.id === value);
      if (found) return found.displayName;
      if (value === record.supplierCompanyId && key.startsWith('supplier')) return record.supplierCompanyName;
      if (value === record.customerCompanyId && key.startsWith('customer')) return record.customerCompanyName ?? '—';
    }
    return String(value ?? '—');
  };
  const label = (key: string) => fields.includes(key as typeof fields[number]) ? c.labels[fields.indexOf(key as typeof fields[number])] : key === 'lines' ? c.lines : key.startsWith('supplier') ? c.supplier : c.customer;
  if (record.mode !== 'historical_completed' || record.status !== 'recorded') return null;
  return <section className="min-w-0 space-y-3 rounded-card border border-border-1 bg-surface p-4" dir={locale === 'he' ? 'rtl' : 'ltr'} aria-busy={busy}>
    <h2 className="font-semibold">{c.title}</h2><p className="text-sm text-text-2">{c.help}</p>
    {message && <p role="status" className="text-sm">{message} <button type="button" className="underline" onClick={() => window.location.reload()}>{ { ru: 'Обновить запись', en: 'Refresh record', he: 'רענון הרשומה' }[locale] }</button></p>}
    {!open && <button type="button" className={button} disabled={!storage || busy} onClick={edit}>{c.title}</button>}
    {open && attempt ? <div className="space-y-3"><p>{c.unknown}</p><button type="button" className={button} disabled={busy} onClick={recover}>{c.recover}</button>{read && <><label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={ack} disabled={busy} onChange={e => setAck(e.target.checked)} />{c.ack}</label><button type="button" className={button} disabled={busy || !ack} onClick={save}>{c.retry}</button></>}</div> : open && <>
      {!review ? <><div className="grid min-w-0 gap-3 sm:grid-cols-2">{fields.map((field,i) => <label key={field} className="grid min-w-0 gap-1 text-sm">{c.labels[i]}<input className={control} value={values[field]} disabled={busy} inputMode={field.endsWith('Code') ? 'text' : 'decimal'} onChange={e => setValues(v => ({ ...v, [field]: e.target.value }))} /></label>)}</div>
      {(['supplier','customer'] as const).map(role => <div key={role} className="space-y-2"><h3 className="text-sm font-medium">{c[role]}</h3><CompanyAutocomplete ariaLabel={`${c[role]}: ${c.company}`} labels={{ loading: c.loading, clear: c.clear, empty: c.empty, refine: c.refine }} options={companies} value={parties[role].id} placeholder={c.company} disabled={busy} onChange={(id,name) => { if (!id && (role === 'supplier' ? record.supplierCompanyId : record.customerCompanyId)) return; setParties(p => ({ ...p, [role]: { id, name: id ? name : p[role].name } })); }} />{!parties[role].id && <label className="grid gap-1 text-sm">{c.name}<input className={control} value={parties[role].name} disabled={busy} onChange={e => setParties(p => ({ ...p, [role]: { ...p[role], name: e.target.value } }))} /></label>}</div>)}
      <h3 className="text-sm font-medium">{c.lines}</h3>{lines.map((line,index) => <div key={index} className="space-y-2 border-t border-border-1 pt-3"><div className="grid min-w-0 gap-2 sm:grid-cols-2">{lineFields.map((field,i) => <label key={field} className="grid min-w-0 gap-1 text-xs">{lineLabels[i]}<input className={control} value={line[field] ?? ''} disabled={busy} onChange={e => setLines(previous => previous.map((l,n) => n !== index ? l : { ...l, [field]: field === 'quantity' ? Number(e.target.value) : field.endsWith('Price') ? (e.target.value === '' ? undefined : Number(e.target.value)) : e.target.value }))} /></label>)}</div><button type="button" className={button} disabled={busy || lines.length === 1} onClick={() => setLines(l => l.filter((_,n) => n !== index))}>{c.remove}</button></div>)}<button type="button" className={button} disabled={busy || lines.length >= 200} onClick={() => setLines(l => [...l, { description: '', quantity: 1, uom: 'pcs' }])}>{c.add}</button>
      <label className="grid gap-1 text-sm">{c.reason}<textarea className={control} maxLength={1000} value={reason} disabled={busy} onChange={e => setReason(e.target.value)} /></label><button type="button" className={button} disabled={busy || !changed || reason.trim().length < 5} onClick={() => setReview(true)}>{c.review}</button></> : <>
        <dl className="space-y-3">{Object.entries(facts).map(([key,value]) => <div key={key} className="min-w-0"><dt className="text-sm font-medium">{label(key)}</dt><dd className="whitespace-pre-wrap break-words text-sm">{c.before}: <bdi>{display(key, record[key as keyof DirectTradeRecordItem])}</bdi><br />{c.after}: <bdi>{display(key,value)}</bdi></dd></div>)}</dl><p className="break-words text-sm">{c.reason}: {reason}</p><label className="flex items-start gap-2 text-sm"><input type="checkbox" checked={ack} disabled={busy} onChange={e => setAck(e.target.checked)} />{c.ack}</label><button type="button" className={button} disabled={busy || !ack} onClick={save}>{c.confirm}</button>
      </>}<button type="button" className={button} disabled={busy} onClick={() => { setOpen(false); setReview(false); setAck(false); }}>{c.cancel}</button>
    </>}
  </section>;
}
