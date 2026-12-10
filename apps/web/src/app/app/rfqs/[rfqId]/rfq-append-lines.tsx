'use client';

import { requestQuantityCopy } from '@/lib/request-quantity';

import { useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';
import { parseAppendLines, type AppendLine } from './rfq-append-parser';

const COPY = {
  ru: { open: 'Добавить позиции', table: 'Позиции из Excel или вручную', hint: 'Одна позиция на строку: описание, количество, единица — через Tab. Вставьте три столбца из Excel без заголовка. Пустое количество останется неизвестным. Единица по умолчанию — pcs. Максимум 500 позиций в запросе.', warning: 'Добавятся только новые строки. Уже созданные КП и запросы поставщикам не изменятся.', preview: 'Проверить строки', save: 'Добавить в RFQ', cancel: 'Отмена', invalid: 'Проверьте таблицу: нужны описание, положительное количество, если указано (до 4 знаков после запятой) и не более 500 позиций.', retry: 'Ответ не получен. Повторите ту же отправку; позиции не продублируются.', failed: 'Не удалось добавить позиции.', stale: 'Позиции изменились другим оператором. Обновите список и проверьте добавление ещё раз.', reload: 'Обновить список', closed: 'Запрос закрыт для добавления позиций.', saved: 'Позиции добавлены.', description: 'Описание', quantity: 'Количество', unit: 'Единица', edit: 'Исправить таблицу', saving: 'Сохранение…' },
  en: { open: 'Add lines', table: 'Lines from Excel or typed manually', hint: 'One line per row: description, quantity, unit, separated by tabs. Paste three Excel columns without a header. Leave the quantity blank if unknown. The default unit is pcs. Maximum 500 lines per request.', warning: 'Only new lines will be added. Existing quotations and supplier inquiries will remain unchanged.', preview: 'Check lines', save: 'Add to RFQ', cancel: 'Cancel', invalid: 'Check the table: description, positive quantity if supplied (up to 4 decimal places), at most 500 lines.', retry: 'No response received. Retry the same submission; lines will not be duplicated.', failed: 'Could not add lines.', stale: 'Another operator changed the lines. Refresh the list and review your additions.', reload: 'Refresh list', closed: 'This request is closed to new lines.', saved: 'Lines added.', description: 'Description', quantity: 'Quantity', unit: 'Unit', edit: 'Edit table', saving: 'Saving…' },
  he: { open: 'הוספת שורות', table: 'שורות מ-Excel או בהקלדה', hint: 'שורה לכל פריט: תיאור, כמות ויחידה, מופרדים בטאב. הדביקו שלוש עמודות ללא כותרת. אפשר להשאיר כמות לא ידועה ריקה. ברירת המחדל ליחידה היא pcs. עד 500 שורות בבקשה.', warning: 'יתווספו שורות חדשות בלבד. הצעות מחיר ופניות קיימות לספקים לא ישתנו.', preview: 'בדיקת שורות', save: 'הוספה לבקשה', cancel: 'ביטול', invalid: 'בדקו את הטבלה: תיאור, כמות חיובית אם ידועה, עם עד 4 ספרות עשרוניות ועד 500 שורות.', retry: 'לא התקבלה תשובה. נסו שוב את אותה שליחה; השורות לא יוכפלו.', failed: 'הוספת השורות נכשלה.', stale: 'משתמש אחר שינה את השורות. רעננו ובדקו שוב את התוספות.', reload: 'רענון הרשימה', closed: 'הבקשה סגורה להוספת שורות.', saved: 'השורות נוספו.', description: 'תיאור', quantity: 'כמות', unit: 'יחידה', edit: 'עריכת הטבלה', saving: 'שומר…' },
} as const;

export function RfqAppendLines({ rfqId, lineCount }: { rfqId: string; lineCount: number }) {
  const { locale } = useLocale();
  const c = COPY[locale];
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<AppendLine[] | null>(null);
  const [message, setMessage] = useState('');
  const [busy, setBusy] = useState(false);
  const [stale, setStale] = useState(false);
  const [pending, setPending] = useState<{ key: string; body: { expectedLineCount: number; lines: AppendLine[] } } | null>(null);
  const inFlight = useRef(false);
  async function save() {
    if (inFlight.current || !preview) return;
    inFlight.current = true; setBusy(true); setMessage('');
    const command = pending ?? { key: crypto.randomUUID(), body: { expectedLineCount: lineCount, lines: preview } };
    setPending(command);
    try {
      const response = await fetch(`/api/proxy/rfqs/${rfqId}/lines`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': command.key }, body: JSON.stringify(command.body),
      });
      if (!response.ok) {
        const error = await response.json().catch(() => ({}));
        const code = error.code ?? error.error?.code;
        if (code === 'RFQ_CLOSED') { setMessage(c.closed); setPending(null); setPreview(null); router.refresh(); }
        else if (code === 'RFQ_LINES_CHANGED' || code === 'RFQ_APPEND_CONFLICT') { setStale(true); setMessage(c.stale); setPending(null); }
        else if (response.status >= 500 || response.status === 409) setMessage(c.retry);
        else { setMessage(code === 'RFQ_CLOSED' ? c.closed : c.failed); setPending(null); }
        return;
      }
      setPending(null); setPreview(null); setText(''); setOpen(false); setMessage(c.saved); router.refresh();
    } catch { setMessage(c.retry); }
    finally { inFlight.current = false; setBusy(false); }
  }

  return <div className="border-b px-4 py-3" style={{ borderColor: 'var(--border-1)' }}>
    {!open && <Button type="button" variant="secondary" onClick={() => { setOpen(true); setMessage(''); }}>{c.open}</Button>}
    {open && <div className="space-y-3">
      <p className="text-sm" style={{ color: 'var(--text-2)' }}>{c.warning}</p>
      <label className="block text-sm font-medium" htmlFor={`append-${rfqId}`}>{c.table}</label>
      <p id={`append-hint-${rfqId}`} className="text-xs" style={{ color: 'var(--text-3)' }}>{c.hint}</p>
      <textarea id={`append-${rfqId}`} aria-describedby={`append-hint-${rfqId}`} rows={6} maxLength={1100000}
        className="w-full rounded-input border px-3 py-2 font-mono text-sm disabled:opacity-60" style={{ borderColor: 'var(--border-2)', background: 'var(--bg-surface)', color: 'var(--text-1)' }} value={text} disabled={busy || !!pending || !!preview}
        onChange={event => setText(event.target.value)} />
      {preview && <div className="max-h-80 overflow-auto"><table className="w-full text-sm">
        <caption className="text-start">{preview.length} / {500 - lineCount}</caption>
        <thead><tr><th scope="col">{c.description}</th><th scope="col">{c.quantity}</th><th scope="col">{c.unit}</th></tr></thead>
        <tbody>{preview.map((line, index) => <tr key={index}><td className="max-w-md whitespace-pre-wrap break-words py-1">{line.requestedText}</td><td>{line.quantity ?? requestQuantityCopy[locale].unknown}</td><td>{line.uom}</td></tr>)}</tbody>
      </table></div>}
      <div className="flex flex-wrap gap-2">
        {!preview && <Button type="button" variant="secondary" onClick={() => {
          try { const lines = parseAppendLines(text); if (lineCount + lines.length > 500) throw new Error(); setPreview(lines); setMessage(''); }
          catch { setMessage(c.invalid); }
        }}>{c.preview}</Button>}
        {preview && !stale && <Button type="button" variant="primary" disabled={busy} onClick={() => void save()}>{busy ? c.saving : c.save}</Button>}
        {preview && !pending && !stale && <Button type="button" variant="secondary" onClick={() => setPreview(null)}>{c.edit}</Button>}
        {stale && <Button type="button" variant="secondary" onClick={() => { router.refresh(); setPreview(null); setStale(false); setMessage(''); }}>{c.reload}</Button>}
        {!pending && <Button type="button" variant="secondary" disabled={busy} onClick={() => { setOpen(false); setPreview(null); setStale(false); setMessage(''); }}>{c.cancel}</Button>}
      </div>
    </div>}
    {message && <p role="status" className="mt-2 text-sm">{message}</p>}
  </div>;
}
