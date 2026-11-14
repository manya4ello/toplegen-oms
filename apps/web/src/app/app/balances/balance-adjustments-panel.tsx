'use client';

import { useCallback, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from '@/components/providers';
import type {
  BalanceAdjustmentItem,
  BalanceAdjustmentTotal,
  CompanyListItem,
} from '@/lib/domain';

const COPY = {
  ru: {
    heading: 'Корректировки по актам сверки',
    help: 'Списания и корректировки, согласованные актом сверки. Показываются рядом с сальдо и не входят в него: AR/AP остаётся снимком выставленных документов и открытых заказов.',
    add: 'Записать корректировку',
    cancel: 'Отмена',
    save: 'Записать',
    saving: 'Записываю…',
    company: 'Контрагент',
    selectCompany: 'Выберите контрагента',
    direction: 'Что уменьшает',
    reducesReceivable: 'Дебиторскую задолженность (нам должны меньше)',
    reducesPayable: 'Кредиторскую задолженность (мы должны меньше)',
    amount: 'Сумма',
    currency: 'Валюта',
    documentDate: 'Дата акта',
    documentRef: 'Номер акта',
    documentRefHint: 'Необязательно',
    reason: 'Основание',
    reasonPlaceholder: 'Например: списание по акту сверки KESTREL–NBX за Q1',
    totals: 'Итого по корректировкам',
    reducesArShort: 'уменьшает AR',
    reducesApShort: 'уменьшает AP',
    empty: 'Корректировок пока нет.',
    voided: 'Аннулирована',
    void: 'Аннулировать',
    voidReason: 'Причина аннулирования',
    voidConfirm: 'Аннулировать',
    voiding: 'Аннулирую…',
    recordedBy: 'Записал',
    failed: 'Не удалось сохранить корректировку.',
    voidFailed: 'Не удалось аннулировать корректировку.',
    required: 'Заполните контрагента, сумму, дату и основание (не менее 5 символов).',
    voidRequired: 'Укажите причину — не менее 5 символов.',
  },
  en: {
    heading: 'Reconciliation-act corrections',
    help: 'Write-offs and corrections agreed in a reconciliation act. Reported beside the balance and never folded into it: AR/AP stays a snapshot of issued documents and open orders.',
    add: 'Record a correction',
    cancel: 'Cancel',
    save: 'Record',
    saving: 'Recording…',
    company: 'Counterparty',
    selectCompany: 'Select a counterparty',
    direction: 'What it reduces',
    reducesReceivable: 'Receivables (we are owed less)',
    reducesPayable: 'Payables (we owe less)',
    amount: 'Amount',
    currency: 'Currency',
    documentDate: 'Act date',
    documentRef: 'Act number',
    documentRefHint: 'Optional',
    reason: 'Grounds',
    reasonPlaceholder: 'For example: write-off agreed in the Q1 KESTREL-NBX reconciliation act',
    totals: 'Correction totals',
    reducesArShort: 'reduces AR',
    reducesApShort: 'reduces AP',
    empty: 'No corrections recorded yet.',
    voided: 'Voided',
    void: 'Void',
    voidReason: 'Void reason',
    voidConfirm: 'Void',
    voiding: 'Voiding…',
    recordedBy: 'Recorded by',
    failed: 'Could not record the correction.',
    voidFailed: 'Could not void the correction.',
    required: 'Fill in the counterparty, amount, date and grounds (at least 5 characters).',
    voidRequired: 'Enter a reason of at least 5 characters.',
  },
  he: {
    heading: 'תיקונים לפי דוח התאמה',
    help: 'מחיקות ותיקונים שסוכמו בדוח התאמה. מוצגים לצד היתרה ואינם נכללים בה: AR/AP נשאר תמונת מצב של מסמכים שהופקו והזמנות פתוחות.',
    add: 'רישום תיקון',
    cancel: 'ביטול',
    save: 'רישום',
    saving: 'רושם…',
    company: 'צד נגדי',
    selectCompany: 'בחרו צד נגדי',
    direction: 'מה מקטין',
    reducesReceivable: 'חייבים (חייבים לנו פחות)',
    reducesPayable: 'זכאים (אנחנו חייבים פחות)',
    amount: 'סכום',
    currency: 'מטבע',
    documentDate: 'תאריך הדוח',
    documentRef: 'מספר הדוח',
    documentRefHint: 'לא חובה',
    reason: 'נימוק',
    reasonPlaceholder: 'לדוגמה: מחיקה שסוכמה בדוח ההתאמה לרבעון הראשון',
    totals: 'סך התיקונים',
    reducesArShort: 'מקטין AR',
    reducesApShort: 'מקטין AP',
    empty: 'טרם נרשמו תיקונים.',
    voided: 'בוטל',
    void: 'ביטול',
    voidReason: 'סיבת הביטול',
    voidConfirm: 'ביטול',
    voiding: 'מבטל…',
    recordedBy: 'נרשם על ידי',
    failed: 'לא ניתן לרשום את התיקון.',
    voidFailed: 'לא ניתן לבטל את התיקון.',
    required: 'מלאו צד נגדי, סכום, תאריך ונימוק (5 תווים לפחות).',
    voidRequired: 'יש להזין סיבה באורך 5 תווים לפחות.',
  },
} as const;

const CURRENCIES = ['USD', 'EUR', 'ILS', 'CNY', 'GBP'] as const;

export async function postBalanceAdjustment(
  fetcher: typeof fetch,
  payload: string,
  idempotencyKey: string,
): Promise<Response> {
  return fetcher('/api/proxy/balances/adjustments', {
    method: 'POST',
    credentials: 'include',
    headers: {
      'Content-Type': 'application/json',
      'Idempotency-Key': idempotencyKey,
    },
    body: payload,
  });
}

export async function voidBalanceAdjustment(
  fetcher: typeof fetch,
  adjustmentId: string,
  reason: string,
  idempotencyKey: string,
): Promise<Response> {
  return fetcher(
    `/api/proxy/balances/adjustments/${adjustmentId}/void`,
    {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({ reason }),
    },
  );
}

/**
 * Formats a per-currency correction total. Only non-zero sides are shown so a
 * currency that only ever reduced AR does not display a meaningless "0.00" for
 * AP beside it.
 */
export function formatAdjustmentTotal(
  total: BalanceAdjustmentTotal,
  labels: { reducesAr: string; reducesAp: string },
): string {
  const parts: string[] = [];
  if (Number(total.reducesReceivable) > 0) {
    parts.push(`${total.reducesReceivable} ${labels.reducesAr}`);
  }
  if (Number(total.reducesPayable) > 0) {
    parts.push(`${total.reducesPayable} ${labels.reducesAp}`);
  }
  return parts.length ? `${total.currencyCode}: ${parts.join(' · ')}` : '';
}

export function BalanceAdjustmentsPanel({
  items,
  totals,
  companies,
  canWrite,
}: {
  items: BalanceAdjustmentItem[];
  totals: BalanceAdjustmentTotal[];
  companies: CompanyListItem[];
  canWrite: boolean;
}) {
  const router = useRouter();
  const { locale } = useLocale();
  const c = COPY[locale];

  const [open, setOpen] = useState(false);
  const [companyId, setCompanyId] = useState('');
  const [direction, setDirection] =
    useState<BalanceAdjustmentItem['direction']>('reduces_receivable');
  const [amount, setAmount] = useState('');
  const [currencyCode, setCurrencyCode] = useState('USD');
  const [documentDate, setDocumentDate] = useState('');
  const [documentRef, setDocumentRef] = useState('');
  const [reason, setReason] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const savingRef = useRef(false);
  const operationRef = useRef<{ identity: string; key: string } | null>(null);

  const [voidingId, setVoidingId] = useState<string | null>(null);
  const [voidReason, setVoidReason] = useState('');
  const [voidBusy, setVoidBusy] = useState(false);
  const [voidError, setVoidError] = useState<string | null>(null);
  const voidBusyRef = useRef(false);

  const submit = useCallback(async () => {
    const cleanReason = reason.trim();
    const parsedAmount = Number(amount);
    if (
      !companyId ||
      !documentDate ||
      cleanReason.length < 5 ||
      !Number.isFinite(parsedAmount) ||
      parsedAmount <= 0
    ) {
      setError(c.required);
      return;
    }
    if (savingRef.current) return;
    savingRef.current = true;
    setSaving(true);
    setError(null);
    const payload = JSON.stringify({
      companyId,
      direction,
      currencyCode,
      amount: parsedAmount,
      documentDate,
      ...(documentRef.trim() ? { documentRef: documentRef.trim() } : {}),
      reason: cleanReason,
    });
    // A retry of the same correction must not create a second one.
    if (operationRef.current?.identity !== payload) {
      operationRef.current = { identity: payload, key: crypto.randomUUID() };
    }
    try {
      const response = await postBalanceAdjustment(
        fetch,
        payload,
        operationRef.current.key,
      );
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as {
          message?: string;
        } | null;
        throw new Error(body?.message ?? c.failed);
      }
      setOpen(false);
      setAmount('');
      setDocumentRef('');
      setReason('');
      operationRef.current = null;
      router.refresh();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : c.failed);
    } finally {
      savingRef.current = false;
      setSaving(false);
    }
  }, [
    amount,
    c.failed,
    c.required,
    companyId,
    currencyCode,
    direction,
    documentDate,
    documentRef,
    reason,
    router,
  ]);

  const submitVoid = useCallback(
    async (adjustmentId: string) => {
      const cleanReason = voidReason.trim();
      if (cleanReason.length < 5) {
        setVoidError(c.voidRequired);
        return;
      }
      if (voidBusyRef.current) return;
      voidBusyRef.current = true;
      setVoidBusy(true);
      setVoidError(null);
      try {
        const response = await voidBalanceAdjustment(
          fetch,
          adjustmentId,
          cleanReason,
          crypto.randomUUID(),
        );
        if (!response.ok) {
          const body = (await response.json().catch(() => null)) as {
            message?: string;
          } | null;
          throw new Error(body?.message ?? c.voidFailed);
        }
        setVoidingId(null);
        setVoidReason('');
        router.refresh();
      } catch (caught) {
        setVoidError(caught instanceof Error ? caught.message : c.voidFailed);
      } finally {
        // Released on every path so a later confirm is never a silent no-op.
        voidBusyRef.current = false;
        setVoidBusy(false);
      }
    },
    [c.voidFailed, c.voidRequired, router, voidReason],
  );

  const totalLines = totals
    .map((total) =>
      formatAdjustmentTotal(total, {
        reducesAr: c.reducesArShort,
        reducesAp: c.reducesApShort,
      }),
    )
    .filter(Boolean);

  return (
    <section className="rounded-card border border-border-1 bg-surface p-6 text-text-1 shadow-flat">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="max-w-3xl">
          <h2 className="text-2xl font-semibold">{c.heading}</h2>
          <p className="mt-2 text-sm leading-6 text-text-2">{c.help}</p>
        </div>
        {canWrite && !open && (
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="h-9 shrink-0 rounded-input bg-accent px-4 text-sm font-medium text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
          >
            {c.add}
          </button>
        )}
      </div>

      {totalLines.length > 0 && (
        <div className="mt-4 rounded-input border border-border-1 bg-surface-2 px-3 py-2 text-xs text-text-2">
          <span className="font-medium text-text-1">{c.totals}:</span>{' '}
          {totalLines.join(' · ')}
        </div>
      )}

      {open && (
        <div className="mt-5 grid gap-3 border-t border-border-1 pt-5 sm:grid-cols-2">
          <label className="text-xs font-medium text-text-2">
            {c.company}
            <select
              value={companyId}
              onChange={(event) => setCompanyId(event.target.value)}
              disabled={saving}
              className="mt-1 h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1"
            >
              <option value="">{c.selectCompany}</option>
              {companies.map((company) => (
                <option key={company.id} value={company.id}>
                  {company.displayName}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium text-text-2">
            {c.direction}
            <select
              value={direction}
              onChange={(event) =>
                setDirection(
                  event.target.value as BalanceAdjustmentItem['direction'],
                )
              }
              disabled={saving}
              className="mt-1 h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1"
            >
              <option value="reduces_receivable">{c.reducesReceivable}</option>
              <option value="reduces_payable">{c.reducesPayable}</option>
            </select>
          </label>
          <label className="text-xs font-medium text-text-2">
            {c.amount}
            <input
              type="number"
              min="0"
              step="0.01"
              inputMode="decimal"
              value={amount}
              onChange={(event) => setAmount(event.target.value)}
              disabled={saving}
              className="mt-1 h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm tabular-nums text-text-1"
            />
          </label>
          <label className="text-xs font-medium text-text-2">
            {c.currency}
            <select
              value={currencyCode}
              onChange={(event) => setCurrencyCode(event.target.value)}
              disabled={saving}
              className="mt-1 h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1"
            >
              {CURRENCIES.map((code) => (
                <option key={code} value={code}>
                  {code}
                </option>
              ))}
            </select>
          </label>
          <label className="text-xs font-medium text-text-2">
            {c.documentDate}
            <input
              type="date"
              value={documentDate}
              onChange={(event) => setDocumentDate(event.target.value)}
              disabled={saving}
              className="mt-1 h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1"
            />
          </label>
          <label className="text-xs font-medium text-text-2">
            {c.documentRef}
            <input
              value={documentRef}
              onChange={(event) => setDocumentRef(event.target.value)}
              placeholder={c.documentRefHint}
              disabled={saving}
              className="mt-1 h-9 w-full rounded-input border border-border-2 bg-surface px-2 text-sm text-text-1 placeholder:text-text-3"
            />
          </label>
          <label className="text-xs font-medium text-text-2 sm:col-span-2">
            {c.reason}
            <textarea
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              placeholder={c.reasonPlaceholder}
              disabled={saving}
              className="mt-1 min-h-20 w-full rounded-input border border-border-2 bg-surface p-2 text-sm text-text-1 placeholder:text-text-3"
            />
          </label>
          {error && (
            <p role="alert" className="sm:col-span-2 text-sm text-tone-critical-fg">
              {error}
            </p>
          )}
          <div className="flex justify-end gap-2 sm:col-span-2">
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setError(null);
              }}
              disabled={saving}
              className="h-9 rounded-input border border-border-2 bg-surface px-3 text-sm font-medium text-text-1 disabled:opacity-50"
            >
              {c.cancel}
            </button>
            <button
              type="button"
              onClick={() => void submit()}
              disabled={saving}
              className="h-9 rounded-input bg-accent px-4 text-sm font-medium text-white disabled:opacity-50"
            >
              {saving ? c.saving : c.save}
            </button>
          </div>
        </div>
      )}

      <div className="mt-5 border-t border-border-1 pt-4">
        {items.length === 0 ? (
          <p className="text-sm text-text-3">{c.empty}</p>
        ) : (
          <ul className="grid gap-3">
            {items.map((item) => (
              <li
                key={item.id}
                className={`rounded-input border border-border-1 p-3 ${item.status === 'voided' ? 'opacity-60' : ''}`}
              >
                <div className="flex flex-wrap items-baseline justify-between gap-2">
                  <span className="font-medium">{item.companyName}</span>
                  <span className="font-mono text-sm tabular-nums">
                    {item.amount} {item.currencyCode} ·{' '}
                    {item.direction === 'reduces_receivable'
                      ? c.reducesArShort
                      : c.reducesApShort}
                  </span>
                </div>
                <p className="mt-1 text-xs text-text-3">
                  {item.documentDate}
                  {item.documentRef ? ` · ${item.documentRef}` : ''} ·{' '}
                  {c.recordedBy}: {item.createdByName}
                </p>
                <p className="mt-2 whitespace-pre-wrap text-sm text-text-2">
                  {item.reason}
                </p>
                {item.status === 'voided' ? (
                  <p className="mt-2 text-xs text-tone-critical-fg">
                    {c.voided}
                    {item.voidReason ? `: ${item.voidReason}` : ''}
                    {item.voidedByName ? ` · ${item.voidedByName}` : ''}
                  </p>
                ) : canWrite ? (
                  voidingId === item.id ? (
                    <div className="mt-3 border-t border-border-1 pt-3">
                      <label className="block text-xs font-medium text-text-2">
                        {c.voidReason}
                        <textarea
                          value={voidReason}
                          onChange={(event) => setVoidReason(event.target.value)}
                          disabled={voidBusy}
                          className="mt-1 min-h-16 w-full rounded-input border border-border-2 bg-surface p-2 text-sm text-text-1"
                        />
                      </label>
                      {voidError && (
                        <p role="alert" className="mt-2 text-sm text-tone-critical-fg">
                          {voidError}
                        </p>
                      )}
                      <div className="mt-2 flex justify-end gap-2">
                        <button
                          type="button"
                          onClick={() => {
                            setVoidingId(null);
                            setVoidError(null);
                          }}
                          disabled={voidBusy}
                          className="h-8 rounded-input border border-border-2 bg-surface px-3 text-xs font-medium text-text-1 disabled:opacity-50"
                        >
                          {c.cancel}
                        </button>
                        <button
                          type="button"
                          onClick={() => void submitVoid(item.id)}
                          disabled={voidBusy}
                          className="h-8 rounded-input bg-tone-critical-fg px-3 text-xs font-medium text-white disabled:opacity-50"
                        >
                          {voidBusy ? c.voiding : c.voidConfirm}
                        </button>
                      </div>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => {
                        setVoidingId(item.id);
                        setVoidReason('');
                        setVoidError(null);
                      }}
                      className="mt-2 text-xs font-medium text-accent hover:underline"
                    >
                      {c.void}
                    </button>
                  )
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}
