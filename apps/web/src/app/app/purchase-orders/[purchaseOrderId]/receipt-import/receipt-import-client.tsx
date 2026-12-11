'use client';

import { useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import { AutocompleteSelect } from '@/components/autocomplete-select';
import type { SalesOrderListItem } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { documentFields, receiptDocumentCopy, ReceiptDocumentDetails, type ReceiptDocument } from '../receipt-document';

type Mapping = {
  quantityPart?: { reference: string; quantity: string };
  sourceRows?: number[];
  inspectionRequired?: true;
  supplierCode: string | null;
  internalSku: string | null;
  quantity: string;
  serialNumber: string | null;
  batchNumber: string | null;
  condition?: string | null;
  headerRow: number;
  dataStartRow: number;
};

type PreviewRow = {
  sourceQuantity?: string;
  rowNumber: number;
  supplierCode: string;
  internalSku: string;
  quantity: string | null;
  serialNumber: string | null;
  batchNumber: string | null;
  condition?: 'OK' | 'Damaged' | 'PendingInspection' | null;
  status: 'matched' | 'unmatched' | 'duplicate' | 'invalid';
  productName: string | null;
  uom: string | null;
  messages: string[];
};

type Preview = {
  importId: string;
  previewHash: string;
  fileName: string;
  mapping: Mapping;
  columns: Array<{ column: string; heading: string }>;
  rows: PreviewRow[];
  counts: {
    total: number;
    matched: number;
    unmatched: number;
    duplicate: number;
    invalid: number;
    excluded: number;
  };
  alreadyApplied: boolean;
  appliedResult: Result | null;
};

type Result = {
  quantityPart?: { reference: string; quantity: string; sourceQuantity: string };
  sourceRows?: number[];
  document?: ReceiptDocument;
  appliedRows: number;
  appliedQuantity: string;
  replayed: boolean;
  reversal?: {
    id: string;
    reversedAt: string;
    reason: string;
    actorUserId: string;
    compensationMovementIds: string[];
  } | null;
};

const COPY = {
  ru: {
    pendingCondition: 'Состояние не указано · карантин до осмотра',
    declaredOk: 'Указано годным · карантин до осмотра',
    eyebrow: 'ЗАКУПКИ · ПРИЁМКА', title: 'Импорт приёмки из Excel',
    intro: 'Сначала проверьте сопоставление строк. Склад изменится только после отдельного подтверждения.',
    source: '1. Файл и колонки', file: 'Файл Excel (.xlsx, до 5 МБ)', supplier: 'Код поставщика', sku: 'Внутренний SKU',
    qty: 'Количество', serial: 'Серийный номер', batch: 'Партия', condition: 'Состояние (OK / Damaged)', damaged: 'Повреждено · карантин', header: 'Строка заголовка', start: 'Первая строка данных',
    optional: 'авто', preview: 'Проверить файл', previewing: 'Проверяем…', mapped: 'Распознанные колонки',
    review: '2. Результат проверки', matched: 'Готово', unmatched: 'Не найдено', duplicate: 'Дубликаты', invalid: 'Ошибки', excluded: 'Исключено',
    row: 'Строка', code: 'Код / SKU', product: 'Товар', status: 'Статус', reason: 'Причина',
    confirm: '3. Подтвердить приёмку', location: 'Место хранения', note: 'Комментарий',
    acknowledge: 'Я проверил исключённые строки и подтверждаю применение только строк со статусом «Готово».',
    apply: 'Принять на склад', applying: 'Применяем…', done: 'Приёмка применена',
    reversed: 'Эта приёмка отменена', reversedInfo: 'Показана исходная приёмка, которую затем отменили. Этот файл не добавляет товар на склад повторно.',
    originalResult: 'Исходная приёмка: строк — {rows}; количество — {qty}.', reversedAt: 'Дата отмены', history: 'Открыть историю приёмки',
    result: 'Строк: {rows}; количество: {qty}.', retry: 'Выбрать другой файл', error: 'Не удалось выполнить операцию.',
  },
  en: {
    pendingCondition: 'Condition unspecified · quarantine until inspection',
    declaredOk: 'Declared OK · quarantine until inspection',
    eyebrow: 'PROCUREMENT · RECEIPT', title: 'Import receipt from Excel',
    intro: 'Review every mapping first. Inventory changes only after a separate confirmation.',
    source: '1. File and columns', file: 'Excel file (.xlsx, up to 5 MB)', supplier: 'Supplier code', sku: 'Internal SKU',
    qty: 'Quantity', serial: 'Serial number', batch: 'Batch', condition: 'Condition (OK / Damaged)', damaged: 'Damaged · quarantine', header: 'Header row', start: 'First data row',
    optional: 'auto', preview: 'Check file', previewing: 'Checking…', mapped: 'Detected columns',
    review: '2. Validation result', matched: 'Ready', unmatched: 'Unmatched', duplicate: 'Duplicates', invalid: 'Invalid', excluded: 'Excluded',
    row: 'Row', code: 'Code / SKU', product: 'Product', status: 'Status', reason: 'Reason',
    confirm: '3. Confirm receipt', location: 'Storage location', note: 'Note',
    acknowledge: 'I reviewed the excluded rows and confirm applying only rows marked Ready.',
    apply: 'Receive into inventory', applying: 'Applying…', done: 'Receipt applied',
    reversed: 'This receipt was reversed', reversedInfo: 'This is the original receipt, which was later reversed. This workbook does not receive stock again.',
    originalResult: 'Original receipt: rows — {rows}; quantity — {qty}.', reversedAt: 'Reversed at', history: 'View receipt history',
    result: 'Rows: {rows}; quantity: {qty}.', retry: 'Choose another file', error: 'The operation could not be completed.',
  },
  he: {
    pendingCondition: 'המצב לא צוין · בהסגר עד לבדיקה',
    declaredOk: 'דווח כתקין · בהסגר עד לבדיקה',
    eyebrow: 'רכש · קליטה', title: 'ייבוא קליטה מ-Excel',
    intro: 'תחילה יש לבדוק את התאמת כל השורות. המלאי משתנה רק לאחר אישור נפרד.',
    source: '1. קובץ ועמודות', file: 'קובץ Excel (.xlsx, עד 5MB)', supplier: 'קוד ספק', sku: 'SKU פנימי',
    qty: 'כמות', serial: 'מספר סידורי', batch: 'אצווה', condition: 'מצב (OK / Damaged)', damaged: 'פגום · הסגר', header: 'שורת כותרת', start: 'שורת נתונים ראשונה',
    optional: 'אוטומטי', preview: 'בדיקת קובץ', previewing: 'בודק…', mapped: 'עמודות שזוהו',
    review: '2. תוצאת הבדיקה', matched: 'מוכן', unmatched: 'לא נמצא', duplicate: 'כפילויות', invalid: 'שגיאות', excluded: 'לא ייכלל',
    row: 'שורה', code: 'קוד / SKU', product: 'מוצר', status: 'סטטוס', reason: 'סיבה',
    confirm: '3. אישור קליטה', location: 'מיקום אחסון', note: 'הערה',
    acknowledge: 'בדקתי את השורות שלא ייכללו ואני מאשר להחיל רק שורות במצב מוכן.',
    apply: 'קליטה למלאי', applying: 'מחיל…', done: 'הקליטה הוחלה',
    reversed: 'קליטה זו בוטלה', reversedInfo: 'זוהי הקליטה המקורית, שבוטלה לאחר מכן. קובץ זה אינו מוסיף שוב מלאי.',
    originalResult: 'קליטה מקורית: שורות — {rows}; כמות — {qty}.', reversedAt: 'מועד הביטול', history: 'הצגת היסטוריית הקליטה',
    result: 'שורות: {rows}; כמות: {qty}.', retry: 'בחירת קובץ אחר', error: 'לא ניתן להשלים את הפעולה.',
  },
} as const;

function conditionLabel(row: PreviewRow, mapping: Mapping, locale: Locale) {
  const copy = COPY[locale];
  if (row.condition === 'Damaged') return copy.damaged;
  if (row.condition === 'PendingInspection') return copy.pendingCondition;
  if (row.condition === 'OK' && mapping.inspectionRequired) return copy.declaredOk;
  return row.condition ?? (mapping.condition || mapping.inspectionRequired ? '—' : 'OK');
}

const ROW_MESSAGE_TRANSLATIONS: Record<'ru' | 'he', Record<string, string>> = {
  ru: {
    'Condition must be OK or Damaged': 'Укажите OK или Damaged в столбце состояния.',
    'Provide a supplier code or internal SKU': 'Укажите код поставщика или внутренний SKU.',
    'Quantity must be positive, at most 12 integer digits and 6 decimal places': 'Количество должно быть положительным: не более 12 цифр до и 6 цифр после запятой.',
    'Supplier code resolves to more than one product': 'Код поставщика соответствует нескольким товарам.',
    'Internal SKU resolves to more than one product': 'Внутренний SKU соответствует нескольким товарам.',
    'Supplier code and internal SKU resolve to different products': 'Код поставщика и внутренний SKU указывают на разные товары.',
    'No product on this purchase order matches the supplied codes': 'В этом PO нет товара с указанными кодами.',
    'Product appears on multiple purchase-order lines': 'Товар встречается в нескольких строках PO.',
    'Resolved product is not present on this purchase order': 'Найденного товара нет в этом PO.',
    'More than one spreadsheet row maps to this purchase-order line': 'Несколько строк Excel соответствуют одной строке PO.',
    'This product is tracked by serial number and the row carries none': 'Товар учитывается по серийным номерам, а в строке серийника нет.',
    'A serial number identifies one unit, so the row must receive exactly one': 'Серийный номер обозначает одну единицу — в строке должно быть ровно одно количество.',
    'This product is tracked by batch and the row carries none': 'Товар учитывается по партиям, а в строке партии нет.',
  },
  he: {
    'Condition must be OK or Damaged': 'יש להזין OK או Damaged בעמודת המצב.',
    'Provide a supplier code or internal SKU': 'יש להזין קוד ספק או SKU פנימי.',
    'Quantity must be positive, at most 12 integer digits and 6 decimal places': 'הכמות חייבת להיות חיובית, עם עד 12 ספרות שלמות ו-6 ספרות אחרי הנקודה.',
    'Supplier code resolves to more than one product': 'קוד הספק מתאים ליותר ממוצר אחד.',
    'Internal SKU resolves to more than one product': 'ה-SKU הפנימי מתאים ליותר ממוצר אחד.',
    'Supplier code and internal SKU resolve to different products': 'קוד הספק וה-SKU הפנימי מתאימים למוצרים שונים.',
    'No product on this purchase order matches the supplied codes': 'אין ב-PO מוצר שמתאים לקודים שהוזנו.',
    'Product appears on multiple purchase-order lines': 'המוצר מופיע במספר שורות PO.',
    'Resolved product is not present on this purchase order': 'המוצר שנמצא אינו קיים ב-PO זה.',
    'More than one spreadsheet row maps to this purchase-order line': 'מספר שורות Excel מתאימות לאותה שורת PO.',
    'This product is tracked by serial number and the row carries none': 'המוצר מנוהל לפי מספר סידורי, ובשורה אין מספר סידורי.',
    'A serial number identifies one unit, so the row must receive exactly one': 'מספר סידורי מזהה יחידה אחת, ולכן בשורה חייבת להיות כמות אחת בדיוק.',
    'This product is tracked by batch and the row carries none': 'המוצר מנוהל לפי אצווה, ובשורה אין אצווה.',
  },
};

function rowMessage(message: string, locale: Locale): string {
  if (locale === 'en') return message;
  return ROW_MESSAGE_TRANSLATIONS[locale][message] ?? message;
}

function salesOrderOptions(data: unknown) {
  return (data as { items: SalesOrderListItem[] }).items.map((order) => ({
    value: order.id, label: [order.orderNo, order.customerCompanyName].join(' · '),
  }));
}

function nullableColumn(value: string): string | null {
  const normalized = value.trim().toUpperCase();
  return normalized || null;
}

const ERROR_COPY: Record<Locale, Record<string, string>> = {
  en: { PO_RECEIPT_INSPECTION_CHANGED: 'Inspection policy changed. Check the file again.' },
  ru: {
    PO_RECEIPT_INSPECTION_CHANGED: 'Изменился порядок осмотра. Проверьте файл заново.',
    PO_RECEIPT_SHIPMENT_CONFLICT: 'Для этого PO уже создана входящая отгрузка. Примите товар из отгрузки, чтобы не задвоить склад.',
    PO_RECEIPT_QUANTITY_COLUMN_REQUIRED: 'Не найдена колонка количества. Укажите её букву вручную.',
    PO_RECEIPT_PRODUCT_COLUMN_REQUIRED: 'Не найдена колонка кода поставщика или внутреннего SKU. Укажите её вручную.',
    PO_RECEIPT_QUANTITY_NOT_EXACT: 'Количество нельзя безопасно записать в складской реестр.',
    UNSAFE_XLSX_ARCHIVE: 'Файл Excel отклонён проверкой безопасности.',
    IDEMPOTENCY_KEY_REUSED: 'Ключ операции уже использован для другого файла. Выберите файл заново.',
  },
  he: {
    PO_RECEIPT_INSPECTION_CHANGED: 'מדיניות הבדיקה השתנתה. יש לבדוק שוב את הקובץ.',
    PO_RECEIPT_SHIPMENT_CONFLICT: 'ל-PO זה כבר קיים משלוח נכנס. יש לקלוט דרך המשלוח כדי למנוע קליטה כפולה.',
    PO_RECEIPT_QUANTITY_COLUMN_REQUIRED: 'עמודת הכמות לא זוהתה. יש להזין את אות העמודה ידנית.',
    PO_RECEIPT_PRODUCT_COLUMN_REQUIRED: 'עמודת קוד הספק או ה-SKU הפנימי לא זוהתה. יש להזין אותה ידנית.',
    PO_RECEIPT_QUANTITY_NOT_EXACT: 'לא ניתן לרשום את הכמות בבטחה ביומן המלאי.',
    UNSAFE_XLSX_ARCHIVE: 'קובץ ה-Excel נדחה בבדיקת האבטחה.',
    IDEMPOTENCY_KEY_REUSED: 'מפתח הפעולה כבר שימש לקובץ אחר. יש לבחור את הקובץ מחדש.',
  },
};

async function readError(response: Response, fallback: string, locale: Locale, onCode?: (code: string) => void): Promise<string> {
  try {
    const payload = await response.json() as { code?: string; message?: string | string[] };
    if (payload.code) onCode?.(payload.code);
    if (payload.code === 'PO_RECEIPT_ROWS_OVERLAP') return receiptDocumentCopy[locale].overlap;
    if (payload.code === 'PO_RECEIPT_PART_INVALID') return receiptDocumentCopy[locale].invalidPart;
    if (payload.code === 'PO_RECEIPT_PART_EXCEEDED') return receiptDocumentCopy[locale].exceeded;
    if (payload.code === 'PO_RECEIPT_PART_CHANGED') return receiptDocumentCopy[locale].changed;
    if (payload.code === 'PO_RECEIPT_ROWS_INVALID') return receiptDocumentCopy[locale].invalidRows;
    if (payload.code && ERROR_COPY[locale][payload.code]) return ERROR_COPY[locale][payload.code]!;
    return Array.isArray(payload.message) ? payload.message.join(' ') : payload.message || fallback;
  } catch {
    return fallback;
  }
}

export function PurchaseOrderReceiptImportClient({
  purchaseOrderId,
  purchaseOrderNo,
  supplierName,
  canLinkSalesOrder = false,
  locale,
}: {
  purchaseOrderId: string;
  purchaseOrderNo: string;
  supplierName: string;
  canLinkSalesOrder?: boolean;
  locale: Locale;
}) {
  const c = COPY[locale];
  const [file, setFile] = useState<File | null>(null);
  const [split, setSplit] = useState(false);
  const [partRef, setPartRef] = useState('');
  const [partQty, setPartQty] = useState('');
  const [rowSelection, setRowSelection] = useState('');
  const [mapping, setMapping] = useState({ supplierCode: '', internalSku: '', quantity: '', serialNumber: '', batchNumber: '', condition: '', headerRow: 1, dataStartRow: 2 });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [location, setLocation] = useState('Main');
  const [document, setDocument] = useState<ReceiptDocument>({});
  const dc = receiptDocumentCopy[locale];
  const [note, setNote] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [busy, setBusy] = useState<'preview' | 'confirm' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const previewKey = useRef<string | null>(null);
  const confirmKey = useRef<string | null>(null);
  const statusText = useMemo(() => ({ matched: c.matched, unmatched: c.unmatched, duplicate: c.duplicate, invalid: c.invalid }), [c]);

  async function runPreview() {
    if (!file || busy) return;
    setBusy('preview'); setError(null); setResult(null); setPreview(null); setAcknowledged(false);
    const form = new FormData();
    form.set('file', file);
    const mapped: Mapping = {
      supplierCode: nullableColumn(mapping.supplierCode), internalSku: nullableColumn(mapping.internalSku),
      quantity: mapping.quantity.trim().toUpperCase(), serialNumber: nullableColumn(mapping.serialNumber), batchNumber: nullableColumn(mapping.batchNumber), condition: nullableColumn(mapping.condition),
      headerRow: mapping.headerRow, dataStartRow: mapping.dataStartRow,
    };
    if (rowSelection.trim()) {
      const rows = rowSelection.split(',').map((part) => /^\d+$/.test(part.trim()) ? Number(part.trim()) : NaN);
      if (rows.length > 2000 || rows.some((n) => !Number.isSafeInteger(n) || n < mapped.dataStartRow) || new Set(rows).size !== rows.length) {
        setError(dc.invalidRows);
        setBusy(null);
        return;
      }
      mapped.sourceRows = rows;
    }
    if (split) {
      if (mapped.sourceRows?.length !== 1 || !partQty.trim() || !partRef.trim()) {
        setError(dc.invalidPart);
        setBusy(null);
        return;
      }
      mapped.quantityPart = { reference: partRef.trim(), quantity: partQty.trim() };
    }
    form.set('mappingJson', JSON.stringify(mapped));
    try {
      previewKey.current ??= crypto.randomUUID();
      const response = await fetch(`/api/proxy/purchase-orders/${purchaseOrderId}/receipt-imports/preview`, { method: 'POST', headers: { 'Idempotency-Key': previewKey.current }, body: form });
      if (!response.ok) throw new Error(await readError(response, c.error, locale));
      const nextPreview = await response.json() as Preview;
      setPreview(nextPreview);
      confirmKey.current ??= crypto.randomUUID();
      if (nextPreview.alreadyApplied && nextPreview.appliedResult) setResult(nextPreview.appliedResult);
    } catch (cause) { setError(cause instanceof Error ? cause.message : c.error); }
    finally { setBusy(null); }
  }

  async function confirm() {
    if (!preview || !location.trim() || (preview.counts.excluded > 0 && !acknowledged) || busy) return;
    setBusy('confirm'); setError(null);
    try {
      const response = await fetch(`/api/proxy/purchase-orders/${purchaseOrderId}/receipt-imports/${preview.importId}/confirm`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'Idempotency-Key': (confirmKey.current ??= crypto.randomUUID()) },
        body: JSON.stringify({ previewHash: preview.previewHash, acknowledgeExcludedRows: acknowledged, location: location.trim(), note: note.trim() || undefined, document: Object.keys(document).length ? document : undefined }),
      });
      if (!response.ok) {
        const message = await readError(response, c.error, locale, (code) => {
          if (response.status !== 409 || code !== 'PO_RECEIPT_INSPECTION_CHANGED') return;
          previewKey.current = null;
          confirmKey.current = null;
          setPreview(null);
          setAcknowledged(false);
        });
        throw new Error(message);
      }
      setResult(await response.json() as Result);
    } catch (cause) { setError(cause instanceof Error ? cause.message : c.error); }
    finally { setBusy(null); }
  }

  const fieldClass = 'mt-1 w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-950 outline-none transition focus:border-blue-600 focus:ring-2 focus:ring-blue-100';
  return (
    <div dir={locale === 'he' ? 'rtl' : 'ltr'} className="grid gap-5">
      <header className="rounded-lg border border-slate-200 bg-white p-5 shadow-sm md:p-6">
        <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">{c.eyebrow}</p>
        <div className="mt-2 flex flex-col gap-2 md:flex-row md:items-end md:justify-between">
          <div><h1 className="text-3xl font-semibold tracking-tight">{c.title}</h1><p className="mt-2 max-w-3xl text-sm leading-6 text-slate-600">{c.intro}</p></div>
          <div className="text-sm text-slate-600"><strong className="text-slate-950">{purchaseOrderNo}</strong><br />{supplierName}</div>
        </div>
      </header>

      <section className="rounded-lg border border-slate-200 bg-white p-5 md:p-6">
        <h2 className="text-lg font-semibold">{c.source}</h2>
        <fieldset disabled={busy !== null} onChange={() => {
          setPreview(null); setResult(null); setAcknowledged(false); setDocument({});
          previewKey.current = null; confirmKey.current = null;
        }} className="mt-4 grid gap-4 lg:grid-cols-[minmax(16rem,1.4fr)_repeat(5,minmax(6rem,0.55fr))]">
          <label className="text-sm font-medium text-slate-700 lg:row-span-2">{c.file}<input aria-label={c.file} disabled={busy !== null} type="file" accept=".xlsx,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" className={`${fieldClass} file:mr-3 file:border-0 file:bg-transparent file:font-medium`} onChange={(event) => { setFile(event.target.files?.[0] ?? null); setRowSelection(''); setPartRef(''); setPartQty(''); setSplit(false); setDocument({}); setNote(''); setPreview(null); setResult(null); previewKey.current = null; confirmKey.current = null; }} /></label>
          {([
            ['supplierCode', c.supplier],
            ['internalSku', c.sku],
            ['quantity', c.qty],
            ['serialNumber', c.serial],
            ['batchNumber', c.batch],
            ['condition', c.condition],
          ] as const).map(([key, label]) => (
            <label key={key} className="text-sm font-medium text-slate-700">{label}<span className="ml-1 text-xs font-normal text-slate-400">({c.optional})</span><input aria-label={label} value={mapping[key]} placeholder={c.optional} maxLength={3} className={fieldClass} onChange={(event) => { previewKey.current = null; confirmKey.current = null; setMapping((old) => ({ ...old, [key]: event.target.value })); }} /></label>
          ))}
          <label className="text-sm font-medium text-slate-700">{c.header}<input aria-label={c.header} type="number" min={1} value={mapping.headerRow} className={fieldClass} onChange={(event) => { previewKey.current = null; confirmKey.current = null; setMapping((old) => ({ ...old, headerRow: Number(event.target.value) })); }} /></label>
          <label className="text-sm font-medium text-slate-700">{c.start}<input aria-label={c.start} type="number" min={2} value={mapping.dataStartRow} className={fieldClass} onChange={(event) => { previewKey.current = null; confirmKey.current = null; setMapping((old) => ({ ...old, dataStartRow: Number(event.target.value) })); }} /></label>
          <label className="grid gap-1 text-sm font-medium lg:col-span-full">{dc.sourceRows}
            <input value={rowSelection} maxLength={12000} aria-describedby="receipt-source-rows-hint" className={fieldClass}
              onChange={(event) => setRowSelection(event.target.value)} />
          </label>
          <p id="receipt-source-rows-hint" className="text-sm text-[var(--text-2)] lg:col-span-full">{dc.rowsHint}</p>
          <label className="flex items-center gap-2 text-sm lg:col-span-full">
            <input type="checkbox" checked={split} onChange={event => setSplit(event.target.checked)} />{dc.split}
          </label>
          {split && <div className="grid gap-2 sm:grid-cols-2 lg:col-span-full">
            <p className="text-sm text-[var(--text-2)] sm:col-span-2">{dc.partHint}</p>
            <label className="grid gap-1 text-sm">{dc.partRef}<input className={fieldClass} value={partRef} maxLength={100} onChange={event => setPartRef(event.target.value)} /></label>
            <label className="grid gap-1 text-sm">{dc.partQty}<input inputMode="decimal" className={fieldClass} value={partQty} maxLength={32} onChange={event => setPartQty(event.target.value)} /></label>
          </div>}
        </fieldset>
        <button type="button" disabled={!file || busy !== null} onClick={runPreview} className="mt-5 rounded-md bg-blue-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:bg-slate-300">{busy === 'preview' ? c.previewing : c.preview}</button>
      </section>

      {error && <div role="alert" className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-800">{error}</div>}

      {preview && !result && (() => { const identityMapped = Boolean(preview.mapping.serialNumber || preview.mapping.batchNumber); return <>
        <section className="rounded-lg border border-slate-200 bg-white p-5 md:p-6">
          <h2 className="text-lg font-semibold">{c.review}</h2>
          <p className="mt-2 text-sm text-slate-600">{c.mapped}: {[
            preview.mapping.supplierCode && `${c.supplier} ${preview.mapping.supplierCode}`,
            preview.mapping.internalSku && `${c.sku} ${preview.mapping.internalSku}`,
            `${c.qty} ${preview.mapping.quantity}`,
            preview.mapping.serialNumber && `${c.serial} ${preview.mapping.serialNumber}`,
            preview.mapping.batchNumber && `${c.batch} ${preview.mapping.batchNumber}`,
            preview.mapping.condition && `${c.condition} ${preview.mapping.condition}`,
          ].filter(Boolean).join(' · ')}</p>
          {preview.mapping.quantityPart && <p className="mt-2 text-sm">{dc.partRef} · <bdi>{preview.mapping.quantityPart.reference}</bdi> · {dc.partQty} · <bdi>{preview.mapping.quantityPart.quantity} {dc.of} {preview.rows[0]?.sourceQuantity}</bdi></p>}
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-5">
            {([['matched', c.matched], ['unmatched', c.unmatched], ['duplicate', c.duplicate], ['invalid', c.invalid], ['excluded', c.excluded]] as const).map(([key, label]) => <div key={key} className="rounded-md border border-slate-200 bg-slate-50 px-3 py-2"><p className="text-xs text-slate-500">{label}</p><p className="text-xl font-semibold">{preview.counts[key]}</p></div>)}
          </div>
          {/* Shown only when the operator mapped these columns, so an
              ordinary quantity import is not widened for nothing. */}
          <div className="mt-4 overflow-x-auto rounded-md border border-slate-200">
            <table className="min-w-full text-left text-sm rtl:text-right"><thead className="bg-slate-50 text-xs uppercase tracking-wide text-slate-500"><tr><th className="px-3 py-2">{c.row}</th><th className="px-3 py-2">{c.code}</th><th className="px-3 py-2">{c.product}</th><th className="px-3 py-2">{c.qty}</th><th className="px-3 py-2">{c.condition}</th>{identityMapped && <th className="px-3 py-2">{`${c.serial} / ${c.batch}`}</th>}<th className="px-3 py-2">{c.status}</th><th className="px-3 py-2">{c.reason}</th></tr></thead>
              <tbody className="divide-y divide-slate-200">{preview.rows.map((row) => <tr key={row.rowNumber} className={row.status === 'matched' ? 'bg-emerald-50/40 text-emerald-950' : 'bg-amber-50/40 text-amber-950'}><td className="px-3 py-2 font-mono">{row.rowNumber}</td><td className="px-3 py-2"><span className="break-all">{row.supplierCode || row.internalSku || '—'}</span></td><td className="px-3 py-2">{row.productName || '—'}</td><td className="px-3 py-2">{row.quantity ?? '—'} {row.uom ?? ''}</td><td className="px-3 py-2">{conditionLabel(row, preview.mapping, locale)}</td>{identityMapped && <td className="px-3 py-2">{[row.serialNumber, row.batchNumber].filter(Boolean).join(' / ') || '—'}</td>}<td className="px-3 py-2 font-medium">{statusText[row.status]}</td><td className="max-w-md px-3 py-2 opacity-80">{row.messages.map((message) => rowMessage(message, locale)).join(' ') || '—'}</td></tr>)}</tbody>
            </table>
          </div>
        </section>
        <section className="rounded-lg border border-slate-200 bg-white p-5 md:p-6">
          <h2 className="text-lg font-semibold">{c.confirm}</h2>
          <div className="mt-4 grid gap-4 md:grid-cols-2"><label className="text-sm font-medium text-slate-700">{c.location}<input aria-label={c.location} value={location} className={fieldClass} onChange={(event) => setLocation(event.target.value)} /></label><label className="text-sm font-medium text-slate-700">{c.note}<input aria-label={c.note} value={note} className={fieldClass} onChange={(event) => setNote(event.target.value)} /></label></div>
          <fieldset disabled={busy !== null} className="mt-5">
            <legend className="text-base font-semibold">{dc.heading}</legend>
            <p className="text-sm text-[var(--text-2)]">{dc.scope}</p>
            <div className="mt-3 grid gap-3 md:grid-cols-2">
              {documentFields.map((key) => <label key={key} className="grid gap-1 text-sm font-medium">
                {dc[key]}<input type={key === 'receivedOn' ? 'date' : 'text'} maxLength={250} value={document[key] ?? ''}
                  className="min-w-0 rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] px-3 py-2 text-[var(--text-1)] focus-visible:outline-[var(--accent-border)]"
                  onChange={(event) => setDocument({ ...document, [key]: event.target.value })} />
              </label>)}
              {canLinkSalesOrder && <div className="grid gap-1 text-sm font-medium">
                <label htmlFor="receipt-sales-order">{dc.link}</label>
                <AutocompleteSelect inputId="receipt-sales-order" endpoint="/api/proxy/sales-orders?limit=50" mapResponse={salesOrderOptions}
                  value={document.linkedSalesOrderId ?? ''} onChange={(id) => setDocument({ ...document, linkedSalesOrderId: id || undefined })}
                  placeholder={dc.search} clearLabel={dc.clear} loadingLabel={dc.loading} noResultsLabel={dc.empty}
                  typeToSearchLabel={dc.search} errorLabel={dc.unavailable} />
              </div>}
            </div>
          </fieldset>
          {preview.counts.excluded > 0 && <label className="mt-4 flex items-start gap-3 rounded-md border border-amber-200 bg-amber-50 px-4 py-3 text-sm leading-6 text-amber-950"><input aria-label={c.acknowledge} type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)} className="mt-1 h-4 w-4" /><span>{c.acknowledge}</span></label>}
          <button type="button" disabled={preview.counts.matched === 0 || !location.trim() || (preview.counts.excluded > 0 && !acknowledged) || busy !== null} onClick={confirm} className="mt-5 rounded-md bg-slate-950 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-not-allowed disabled:bg-slate-300">{busy === 'confirm' ? c.applying : c.apply}</button>
        </section>
      </>; })()}

      {result && <section role="status" className={result.reversal ? 'rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface-2)] p-6 text-[var(--text-1)]' : 'rounded-lg border border-emerald-200 bg-emerald-50 p-6'}>
        <h2 className={`text-xl font-semibold ${result.reversal ? '' : 'text-emerald-950'}`}>{result.reversal ? c.reversed : c.done}</h2>
        {result.reversal && <p className="mt-2 text-sm leading-6">{c.reversedInfo}</p>}
        <p className={`mt-2 text-sm ${result.reversal ? 'text-[var(--text-2)]' : 'text-emerald-900'}`}>{(result.reversal ? c.originalResult : c.result).replace('{rows}', String(result.appliedRows)).replace('{qty}', String(result.appliedQuantity))}</p>
        {result.sourceRows && <p className="mt-2 break-words text-sm">{dc.sourceRows} · <bdi>{result.sourceRows.join(', ')}</bdi></p>}
        {result.quantityPart && <p className="mt-2 text-sm">{dc.partRef} · <bdi>{result.quantityPart.reference}</bdi> · <bdi>{result.quantityPart.quantity} {dc.of} {result.quantityPart.sourceQuantity}</bdi></p>}
        <ReceiptDocumentDetails document={result.document} locale={locale} />
        {result.reversal && <dl className="mt-3 grid gap-2 text-sm">
          <div><dt className="font-medium">{c.reason}</dt><dd className="break-words">{result.reversal.reason}</dd></div>
          <div><dt className="font-medium">{c.reversedAt}</dt><dd><time dateTime={result.reversal.reversedAt}>{new Date(result.reversal.reversedAt).toLocaleString(locale)}</time></dd></div>
        </dl>}
        <div className="mt-4 flex flex-wrap gap-3">
          <Link href={`/app/purchase-orders/${purchaseOrderId}${result.reversal ? '#receipt-import-history-heading' : ''}`} className={`rounded-md px-4 py-2 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-border)] ${result.reversal ? 'bg-[var(--accent-tint)] text-[var(--accent)]' : 'bg-emerald-800 text-white'}`}>{result.reversal ? c.history : purchaseOrderNo}</Link>
          <button type="button" onClick={() => { setPreview(null); setResult(null); setFile(null); setDocument({}); setNote(''); previewKey.current = null; confirmKey.current = null; }} className={`rounded-md border px-4 py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent-border)] ${result.reversal ? 'border-[var(--border-2)] bg-[var(--bg-surface)] text-[var(--text-1)]' : 'border-emerald-300 bg-white text-emerald-900'}`}>{c.retry}</button>
        </div>
      </section>}
    </div>
  );
}
