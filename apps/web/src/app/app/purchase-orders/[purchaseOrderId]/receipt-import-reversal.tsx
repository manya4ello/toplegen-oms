'use client';

import { useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import type { InventoryBalanceItem, InventoryMovementsWorkspace, PurchaseOrderWorkspace } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { ReceiptDocumentDetails, receiptDocumentCopy, type ReceiptDocument } from './receipt-document';
import { PURCHASE_ORDER_STATUS_LABEL } from '@/lib/labels';

export type ReceiptImportHistory = {
  purchaseOrderId: string; purchaseOrderNo: string; revision: number; stateToken: string;
  imports: Array<{
    importId: string; fileName: string; attachmentId: string; appliedAt: string;
    recordedByName?: string;
    quantityPart?: { reference: string; quantity: string; sourceQuantity: string };
    document?: ReceiptDocument;
    sourceRows?: number[];
    appliedByUserId: string | null; appliedQuantity: string; appliedRows: number;
    movements: Array<{ id: string; movementNo: string; purchaseOrderLineId: string | null;
      productId: string; productName: string; quantity: string; uom: string;
      serialNumber: string | null; batchNumber: string | null }>;
    reversal: null | { id: string; reversedAt: string; reason: string; actorUserId: string;
      compensationMovementIds: string[] };
    isLatestUnreversed: boolean;
    blocker?: { code: string; message: string };
  }>;
};

export type ReceiptHistoryError = { status?: number; code?: string };

export const RECEIPT_REVERSAL_COPY = {
  en: {
    heading: 'Receipt imports', empty: 'No Excel receipt has been applied to this order.',
    denied: 'You do not have permission to view receipt imports.', readOnly: 'You can view receipt evidence. Reversing it requires purchase-order and inventory write access.',
    refresh: 'Refresh history', loading: 'Refreshing…', loadFailed: 'Current receipt and stock data could not be refreshed. Refresh before continuing.',
    source: 'Source workbook', applied: 'Applied', rows: 'Rows', quantity: 'Quantity', movement: 'Movement', product: 'Product', serial: 'Serial number', batch: 'Batch',
    reverse: 'Reverse receipt', reversed: 'Receipt reversed', latest: 'Stock availability is checked when you confirm reversal.', older: 'Reverse the more recent receipt first.',
    reason: 'Reason for reversing this receipt', acknowledge: 'I confirm reversing the entire receipt from this workbook.',
    confirm: 'Confirm reversal', pending: 'Reversing…', retry: 'Retry reversal', close: 'Close form', reasonRequired: 'Enter a reason and confirm the entire receipt.',
    failed: 'Reversal could not be completed. Retry the same submission if the response was lost.',
    missing: 'The order or receipt source is unavailable. Refresh the history.', invalid: 'Check the reason and confirmation, then open the reversal form again.',
    state: 'The order changed. Refresh the history and review the receipt again.',
    stock: 'The stock cannot be withdrawn safely. Reconcile available stock, reservations and serial/batch movements before retrying.',
    sourceInvalid: 'The original receipt evidence is inconsistent. Ask the responsible operator to reconcile the receipt.',
    baseline: 'The order state before this receipt cannot be verified. Reconcile the original order history before reversal.',
    workflow: 'Later order work prevents reversal. Review supplier confirmation, payments and subsequent order changes.',
    key: 'This submission conflicts with a previous operation. Refresh and review the receipt before starting again.',
    success: 'Receipt reversed. Current order and stock data were refreshed.', recorded: 'Receipt reversal was recorded.',
    cancelHint: 'Review the updated order, then use Cancel PO separately if it is available in the order actions.',
    current: 'Current order and stock', status: 'Order status', received: 'Received quantity', onHand: 'On hand', reserved: 'Reserved', available: 'Available',
    noData: 'Unavailable', historyReason: 'Reversal reason', compensations: 'Compensating movements',
  },
  ru: {
    heading: 'Импорты приёмки', empty: 'Для этого заказа ещё не применяли приёмку из Excel.',
    denied: 'У вас нет прав на просмотр импортов приёмки.', readOnly: 'Доказательства приёмки доступны для просмотра. Для отмены нужны права изменения заказа и склада.',
    refresh: 'Обновить историю', loading: 'Обновляем…', loadFailed: 'Не удалось обновить текущую приёмку и остатки. Обновите данные перед продолжением.',
    source: 'Исходный файл', applied: 'Применено', rows: 'Строк', quantity: 'Количество', movement: 'Движение', product: 'Товар', serial: 'Серийный номер', batch: 'Партия',
    reverse: 'Отменить приёмку', reversed: 'Приёмка отменена', latest: 'Доступность товара проверяется при подтверждении отмены.', older: 'Сначала отмените более позднюю приёмку.',
    reason: 'Причина отмены приёмки', acknowledge: 'Подтверждаю отмену всей приёмки из этого файла.',
    confirm: 'Подтвердить отмену', pending: 'Отменяем…', retry: 'Повторить отмену', close: 'Закрыть форму', reasonRequired: 'Укажите причину и подтвердите отмену всей приёмки.',
    failed: 'Не удалось завершить отмену. Если ответ потерян, повторите эту же операцию.',
    missing: 'Заказ или исходная приёмка недоступны. Обновите историю.', invalid: 'Проверьте причину и подтверждение, затем откройте форму отмены заново.',
    state: 'Заказ изменился. Обновите историю и заново проверьте приёмку.',
    stock: 'Товар нельзя безопасно списать. Перед повтором сверьте доступные остатки, резервы и движения по партии или серийному номеру.',
    sourceInvalid: 'Исходные доказательства приёмки противоречат друг другу. Попросите ответственного сверить приёмку.',
    baseline: 'Не удалось подтвердить состояние заказа до приёмки. Перед отменой сверьте исходную историю заказа.',
    workflow: 'Более поздние действия с заказом препятствуют отмене. Проверьте ответ поставщика, оплаты и последующие изменения заказа.',
    key: 'Эта операция конфликтует с предыдущей. Обновите данные и проверьте приёмку перед новой отменой.',
    success: 'Приёмка отменена. Текущие данные заказа и склада обновлены.', recorded: 'Отмена приёмки сохранена.',
    cancelHint: 'Проверьте обновлённый заказ, затем отдельно нажмите «Отменить ПЗ», если действие доступно.',
    current: 'Текущий заказ и остатки', status: 'Статус заказа', received: 'Принято', onHand: 'На складе', reserved: 'В резерве', available: 'Доступно',
    noData: 'Нет данных', historyReason: 'Причина отмены', compensations: 'Компенсирующие движения',
  },
  he: {
    heading: 'ייבואי קליטה', empty: 'עדיין לא הוחלה קליטה מ-Excel להזמנה זו.',
    denied: 'אין לך הרשאה לצפות בייבואי קליטה.', readOnly: 'ניתן לצפות בתיעוד הקליטה. לביטול נדרשות הרשאות כתיבה להזמנת הרכש ולמלאי.',
    refresh: 'רענון היסטוריה', loading: 'מרענן…', loadFailed: 'לא ניתן לרענן את נתוני הקליטה והמלאי הנוכחיים. יש לרענן לפני המשך הפעולה.',
    source: 'קובץ מקור', applied: 'הוחל', rows: 'שורות', quantity: 'כמות', movement: 'תנועה', product: 'מוצר', serial: 'מספר סידורי', batch: 'אצווה',
    reverse: 'ביטול קליטה', reversed: 'הקליטה בוטלה', latest: 'זמינות המלאי נבדקת בעת אישור הביטול.', older: 'יש לבטל תחילה את הקליטה המאוחרת יותר.',
    reason: 'סיבת ביטול הקליטה', acknowledge: 'אני מאשר ביטול של כל הקליטה מקובץ זה.',
    confirm: 'אישור ביטול', pending: 'מבטל…', retry: 'ניסיון ביטול נוסף', close: 'סגירת הטופס', reasonRequired: 'יש להזין סיבה ולאשר ביטול של כל הקליטה.',
    failed: 'לא ניתן להשלים את הביטול. אם התשובה אבדה, יש לנסות שוב את אותה פעולה.',
    missing: 'ההזמנה או מקור הקליטה אינם זמינים. יש לרענן את ההיסטוריה.', invalid: 'יש לבדוק את הסיבה והאישור ולפתוח מחדש את טופס הביטול.',
    state: 'ההזמנה השתנתה. יש לרענן את ההיסטוריה ולבדוק שוב את הקליטה.',
    stock: 'לא ניתן להפחית את המלאי בבטחה. יש לבדוק את המלאי הזמין, ההקצאות ותנועות המספר הסידורי או האצווה לפני ניסיון נוסף.',
    sourceInvalid: 'תיעוד הקליטה המקורי אינו עקבי. יש לבקש מהאחראי לבדוק את הקליטה.',
    baseline: 'לא ניתן לאמת את מצב ההזמנה לפני הקליטה. יש לבדוק את היסטוריית ההזמנה המקורית לפני הביטול.',
    workflow: 'פעולות מאוחרות בהזמנה מונעות ביטול. יש לבדוק את אישור הספק, התשלומים והשינויים בהזמנה.',
    key: 'הפעולה מתנגשת עם פעולה קודמת. יש לרענן ולבדוק את הקליטה לפני ביטול חדש.',
    success: 'הקליטה בוטלה. נתוני ההזמנה והמלאי הנוכחיים רועננו.', recorded: 'ביטול הקליטה נשמר.',
    cancelHint: 'יש לבדוק את ההזמנה המעודכנת ואז לבטל את הזמנת הרכש בנפרד, אם הפעולה זמינה.',
    current: 'הזמנה ומלאי נוכחיים', status: 'מצב ההזמנה', received: 'כמות שנקלטה', onHand: 'במלאי', reserved: 'מוקצה', available: 'זמין',
    noData: 'לא זמין', historyReason: 'סיבת הביטול', compensations: 'תנועות מפצות',
  },
} as const;

function errorMessage(error: ReceiptHistoryError, locale: Locale): string {
  const c = RECEIPT_REVERSAL_COPY[locale];
  if (error.status === 401 || error.status === 403) return c.denied;
  if (error.status === 404) return c.missing;
  const codes: Record<string, string> = {
    PO_RECEIPT_REVERSAL_INVALID_REQUEST: c.invalid, PO_RECEIPT_STATE_CHANGED: c.state,
    PO_RECEIPT_REVERSAL_LIFO_REQUIRED: c.older, PO_RECEIPT_SOURCE_INVALID: c.sourceInvalid,
    PO_RECEIPT_BASELINE_UNKNOWN: c.baseline, PO_RECEIPT_STOCK_UNAVAILABLE: c.stock,
    PO_RECEIPT_WORKFLOW_CONFLICT: c.workflow, IDEMPOTENCY_KEY_REUSED: c.key,
  };
  return codes[error.code ?? ''] ?? c.failed;
}

const LOCAL_STATUS: Record<Locale, Record<string, string>> = {
  en: PURCHASE_ORDER_STATUS_LABEL,
  ru: { draft: 'Черновик', sent: 'Отправлен', confirmed_by_supplier: 'Подтверждён поставщиком',
    supplier_exception: 'Требует решения по поставщику', partially_received: 'Частично принят', received: 'Принят',
    cancelled: 'Отменён', in_progress: 'В работе', closed: 'Закрыт' },
  he: { draft: 'טיוטה', sent: 'נשלח', confirmed_by_supplier: 'אושר על ידי הספק',
    supplier_exception: 'נדרש טיפול מול הספק', partially_received: 'נקלט חלקית', received: 'נקלט',
    cancelled: 'בוטל', in_progress: 'בטיפול', closed: 'נסגר' },
};

async function read<T>(path: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`/api/proxy${path}`, { credentials: 'include', cache: 'no-store', ...init });
  if (!response.ok) {
    const payload = await response.json().catch(() => null) as { code?: string } | null;
    throw { status: response.status, code: payload?.code } satisfies ReceiptHistoryError;
  }
  return response.json() as Promise<T>;
}

export function ReceiptImportReversal({ purchaseOrderId, initialHistory, initialError, canRead, canReverse, locale }: {
  purchaseOrderId: string; initialHistory: ReceiptImportHistory | null;
  initialError: ReceiptHistoryError | null; canRead: boolean; canReverse: boolean; locale: Locale;
}) {
  const c = RECEIPT_REVERSAL_COPY[locale];
  const router = useRouter();
  const [history, setHistory] = useState(initialHistory);
  const [loadError, setLoadError] = useState(initialError);
  const [actionError, setActionError] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [saving, setSaving] = useState(false);
  const [loading, setLoading] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [current, setCurrent] = useState<{ stateToken: string; workspace: PurchaseOrderWorkspace; balances: InventoryBalanceItem[] } | null>(null);
  const [permissions, setPermissions] = useState({ canRead, canReverse });
  const busy = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const operation = useRef<{ importId: string; key: string; body: string } | null>(null);

  useEffect(() => {
    setHistory(initialHistory);
    if (initialError) setLoadError(initialError);
    setCurrent((value) => value && value.stateToken !== initialHistory?.stateToken ? null : value);
  }, [initialHistory, initialError]);
  useEffect(() => { setPermissions({ canRead, canReverse }); }, [canRead, canReverse]);

  function closeForm() {
    setSelected(null); setReason(''); setAcknowledged(false); setAttempted(false);
    setActionError(null); operation.current = null; heading.current?.focus();
  }

  async function refreshCurrent() {
    setLoading(true); setCurrent(null);
    try {
      const me = await read<{ user: { permissions: string[] } }>('/auth/me');
      const next = {
        canRead: me.user.permissions.includes('purchase_order.read') && me.user.permissions.includes('inventory.read'),
        canReverse: me.user.permissions.includes('purchase_order.write') && me.user.permissions.includes('inventory.write'),
      };
      setPermissions(next);
      if (!next.canRead) { setHistory(null); throw { status: 403 }; }
      const [updatedHistory, workspace, inventory] = await Promise.all([
        read<ReceiptImportHistory>(`/purchase-orders/${purchaseOrderId}/receipt-imports`),
        read<PurchaseOrderWorkspace>(`/purchase-orders/${purchaseOrderId}/workspace`),
        read<InventoryMovementsWorkspace>('/inventory-movements/workspace'),
      ]);
      setHistory(updatedHistory); setCurrent({ stateToken: updatedHistory.stateToken, workspace, balances: inventory.balances }); setLoadError(null);
      return true;
    } catch (error) {
      const detail = error as ReceiptHistoryError;
      if (detail.status === 401 || detail.status === 403) { setHistory(null); setPermissions({ canRead: false, canReverse: false }); }
      setLoadError(detail); return false;
    } finally { setLoading(false); }
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy.current || !selected || !history || !permissions.canReverse || loadError) return;
    if (!reason.trim() || !acknowledged) { setActionError(c.reasonRequired); return; }
    if (!operation.current) operation.current = {
      importId: selected, key: crypto.randomUUID(),
      body: JSON.stringify({ reason: reason.trim(), expectedRevision: history.revision, expectedStateToken: history.stateToken }),
    };
    busy.current = true; setSaving(true); setAttempted(true); setActionError(null); setRecorded(false); setCurrent(null);
    try {
      // The result can be a historical replay. Current stock comes only from fresh reads below.
      await read(`/purchase-orders/${purchaseOrderId}/receipt-imports/${operation.current.importId}/reverse`, {
        method: 'POST', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': operation.current.key }, body: operation.current.body,
      });
      setRecorded(true); closeForm();
      await refreshCurrent();
      router.refresh();
    } catch (error) {
      const detail = error as ReceiptHistoryError;
      setActionError(errorMessage(detail, locale));
      if (detail.status === 401 || detail.status === 403) setPermissions({ canRead: permissions.canRead, canReverse: false });
      if (detail.code === 'PO_RECEIPT_STATE_CHANGED' || detail.code === 'PO_RECEIPT_REVERSAL_LIFO_REQUIRED' || detail.code === 'IDEMPOTENCY_KEY_REUSED') {
        setSelected(null); operation.current = null; setAttempted(false);
        await refreshCurrent(); router.refresh(); heading.current?.focus();
      }
    } finally { busy.current = false; setSaving(false); }
  }

  const products = new Set(history?.imports.flatMap((item) => item.movements.map((movement) => movement.productId)));
  return (
    <section dir={locale === 'he' ? 'rtl' : 'ltr'} aria-labelledby="receipt-import-history-heading" aria-busy={saving || loading}
      className="grid min-w-0 grid-cols-1 gap-4 rounded-lg border p-4 text-sm" style={{ borderColor: 'var(--border-1)', background: 'var(--bg-surface)', color: 'var(--text-1)' }}>
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 ref={heading} tabIndex={-1} id="receipt-import-history-heading" className="text-base font-semibold outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]">{c.heading}</h2>
        <Button disabled={saving || loading} onClick={async () => { if (busy.current) return; busy.current = true; closeForm(); await refreshCurrent(); router.refresh(); busy.current = false; }}>{loading ? c.loading : c.refresh}</Button>
      </div>
      {!permissions.canRead && <p>{c.denied}</p>}
      {permissions.canRead && !permissions.canReverse && <p style={{ color: 'var(--text-2)' }}>{c.readOnly}</p>}
      {loadError && <p role="alert">{errorMessage(loadError, locale)} {c.loadFailed}</p>}
      {actionError && <p role="alert" className="rounded-md border p-3" style={{ color: 'var(--tone-critical-fg)', borderColor: 'var(--tone-critical-bd)', background: 'var(--tone-critical-bg)' }}>{actionError}</p>}
      {recorded && <div role="status" className="grid gap-1 rounded-md border p-3" style={{ color: 'var(--tone-success-fg)', borderColor: 'var(--tone-success-bd)', background: 'var(--tone-success-bg)' }}><p>{current && !loadError ? c.success : c.recorded}</p><p>{c.cancelHint}</p></div>}
      {permissions.canRead && history?.imports.length === 0 && <p>{c.empty}</p>}
      {permissions.canRead && history?.imports.map((item) => (
        <div key={item.importId} className="grid min-w-0 grid-cols-1 gap-3 border-t pt-4" style={{ borderColor: 'var(--border-1)' }}>
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="min-w-0 space-y-1">
              <p>{c.source}: <a className="break-all underline underline-offset-2 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]" href={`/api/proxy/attachments/${encodeURIComponent(item.attachmentId)}/download`}><bdi>{item.fileName}</bdi></a></p>
              <p style={{ color: 'var(--text-2)' }}>{c.applied}: {new Date(item.appliedAt).toLocaleString(locale)} · {c.rows}: {item.appliedRows} · {c.quantity}: <bdi>{item.appliedQuantity}</bdi></p>
              {item.appliedByUserId && <p className="break-words text-[var(--text-2)]">{receiptDocumentCopy[locale].recordedBy} · <bdi>{item.recordedByName || item.appliedByUserId}</bdi></p>}
              {item.sourceRows && <p className="break-words">{receiptDocumentCopy[locale].sourceRows} · <bdi>{item.sourceRows.join(', ')}</bdi></p>}
              {item.quantityPart && <p className="break-words">{receiptDocumentCopy[locale].partRef} · <bdi>{item.quantityPart.reference}</bdi> · <bdi>{item.quantityPart.quantity} {receiptDocumentCopy[locale].of} {item.quantityPart.sourceQuantity}</bdi></p>}
              <ReceiptDocumentDetails document={item.document} locale={locale} />
            </div>
            {!item.reversal && permissions.canReverse && item.isLatestUnreversed && !item.blocker && <Button destructive disabled={saving || loading || !!loadError || selected !== null} onClick={() => { setSelected(item.importId); setReason(''); setAcknowledged(false); setAttempted(false); setActionError(null); operation.current = null; }}>{c.reverse}</Button>}
          </div>
          {!item.reversal && <p style={{ color: 'var(--text-2)' }}>{item.blocker ? errorMessage(item.blocker, locale) : item.isLatestUnreversed ? c.latest : c.older}</p>}
          <div className="min-w-0 overflow-x-auto">
            <table className="w-full text-start text-xs"><caption className="sr-only">{c.movement} · {item.fileName}</caption><thead style={{ background: 'var(--bg-surface-2)', color: 'var(--text-2)' }}><tr>{[c.movement, c.product, c.quantity, c.serial, c.batch].map((label) => <th key={label} className="px-2 py-2 text-start font-medium">{label}</th>)}</tr></thead><tbody>
              {item.movements.map((m) => <tr key={m.id} className="border-t" style={{ borderColor: 'var(--border-1)' }}><td className="px-2 py-2"><a className="underline underline-offset-2" href={`/app/inventory-movements/${encodeURIComponent(m.id)}`}><bdi>{m.movementNo}</bdi></a></td><td className="px-2 py-2">{m.productName}</td><td className="whitespace-nowrap px-2 py-2 tabular-nums"><bdi>{m.quantity} {m.uom}</bdi></td><td className="px-2 py-2"><bdi>{m.serialNumber ?? '—'}</bdi></td><td className="px-2 py-2"><bdi>{m.batchNumber ?? '—'}</bdi></td></tr>)}
            </tbody></table>
          </div>
          {item.reversal && <div className="min-w-0 space-y-1 break-words"><p className="font-medium">{c.reversed} · {new Date(item.reversal.reversedAt).toLocaleString(locale)}</p><p>{c.historyReason}: {item.reversal.reason}</p><p>{c.compensations}: {item.reversal.compensationMovementIds.map((id, index) => <span key={id}>{index > 0 ? ' · ' : ''}<a className="underline underline-offset-2" href={`/app/inventory-movements/${encodeURIComponent(id)}`}><bdi>{id}</bdi></a></span>)}</p></div>}
          {selected === item.importId && <form onSubmit={submit} className="grid min-w-0 max-w-2xl grid-cols-1 gap-3" aria-label={`${c.reverse}: ${item.fileName}`}>
            <p className="break-words font-medium"><bdi>{item.fileName}</bdi> · {c.quantity}: <bdi>{item.appliedQuantity}</bdi> · {c.rows}: {item.appliedRows}</p>
            <label className="grid gap-1">{c.reason}<textarea autoFocus required rows={3} value={reason} disabled={saving || attempted} onChange={(e) => setReason(e.target.value)} className="rounded-md border px-3 py-2 outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]" style={{ borderColor: 'var(--border-2)', background: 'var(--bg-surface)', color: 'var(--text-1)' }} /></label>
            <label className="flex items-start gap-2"><input required type="checkbox" checked={acknowledged} disabled={saving || attempted} onChange={(e) => setAcknowledged(e.target.checked)} className="mt-1 focus-visible:ring-2 focus-visible:ring-[var(--accent-border)]" /><span>{c.acknowledge}</span></label>
            <div className="flex flex-wrap gap-2"><Button destructive variant="primary-contrast" type="submit" disabled={saving || loading || !!loadError || !permissions.canReverse || !reason.trim() || !acknowledged}>{saving ? c.pending : attempted ? c.retry : c.confirm}</Button><Button disabled={saving} onClick={closeForm}>{c.close}</Button></div>
          </form>}
        </div>
      ))}
      {current && !loadError && permissions.canRead && <div className="grid min-w-0 grid-cols-1 gap-3 border-t pt-4" style={{ borderColor: 'var(--border-1)' }}>
        <h3 className="font-semibold">{c.current}</h3><p>{c.status}: {LOCAL_STATUS[locale][current.workspace.purchaseOrder.status] ?? c.noData} · {current.workspace.purchaseOrder.nextAction}</p>
        <ul className="grid gap-1">{current.workspace.lines.filter((line) => line.productId && products.has(line.productId)).map((line) => <li key={line.id}>{line.productName ?? line.requestedText} · {c.received}: <bdi>{line.receivedQty ?? c.noData} {line.uom}</bdi></li>)}</ul>
        <div className="min-w-0 overflow-x-auto"><table className="w-full text-start text-xs"><caption className="sr-only">{c.current}</caption><thead><tr>{[c.product, c.serial, c.batch, c.onHand, c.reserved, c.available].map((label) => <th key={label} className="px-2 py-2 text-start font-medium">{label}</th>)}</tr></thead><tbody>{current.balances.filter((balance) => products.has(balance.productId)).flatMap((balance) => [
          <tr key={balance.productId}><td className="px-2 py-2">{balance.productName}</td><td className="px-2 py-2">—</td><td className="px-2 py-2">—</td><td className="px-2 py-2 tabular-nums">{balance.onHandQty}</td><td className="px-2 py-2 tabular-nums">{balance.reservedQty}</td><td className="px-2 py-2 tabular-nums">{balance.availableQty}</td></tr>,
          ...balance.identities.map((identity) => <tr key={`${balance.productId}:${identity.serialNumber}:${identity.batchNumber}`}><td className="px-2 py-2">{balance.productName}</td><td className="px-2 py-2"><bdi>{identity.serialNumber ?? '—'}</bdi></td><td className="px-2 py-2"><bdi>{identity.batchNumber ?? '—'}</bdi></td><td className="px-2 py-2 tabular-nums">{identity.onHandQty}</td><td className="px-2 py-2 tabular-nums">{identity.reservedQty}</td><td className="px-2 py-2 tabular-nums">{identity.availableQty}</td></tr>),
        ])}</tbody></table></div>
      </div>}
    </section>
  );
}
