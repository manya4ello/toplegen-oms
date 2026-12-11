'use client';

import { SupplierTierSummary } from "@/components/supplier-price-schedule";
import { DeliveryTermsField } from '@/components/directory-field';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import type { Locale } from '@/lib/i18n';
import type { PurchaseOrderWorkspace } from '@/lib/domain';

type ActionKind = 'send' | 'amend' | 'confirm' | 'exception' | 'cancel';

interface Props {
  purchaseOrder: PurchaseOrderWorkspace['purchaseOrder'];
  lines: PurchaseOrderWorkspace['lines'];
  actions: NonNullable<PurchaseOrderWorkspace['actions']>;
  communications: NonNullable<PurchaseOrderWorkspace['communications']>;
  payableIntent: PurchaseOrderWorkspace['payableIntent'];
  controlledWork: PurchaseOrderWorkspace['controlledWork'];
  sourceCoverage?: NonNullable<PurchaseOrderWorkspace['sourceCoverage']>;
  locale: Locale;
  canAct: boolean;
}

export const PURCHASE_ORDER_COMMITMENT_COPY = {
  ru: {
    heading: 'Обязательство поставщика',
    readOnly: 'У вас есть доступ только для просмотра этих действий.',
    send: 'Зафиксировать отправку',
    amend: 'Изменить ПЗ',
    confirm: 'Подтвердить ответ',
    exception: 'Нет ответа',
    cancel: 'Отменить ПЗ',
    confirmCancellation: 'Подтвердить отмену',
    confirmedCancellationHelp: 'Отмена снимет открытое обязательство перед поставщиком. Исходная сумма и причина отмены останутся в истории.',
    close: 'Закрыть форму',
    save: 'Сохранить доказательство',
    saving: 'Сохраняем…',
    channel: 'Канал',
    counterparty: 'Контакт поставщика',
    occurredAt: 'Когда произошло',
    externalRef: 'Внешняя ссылка / ID сообщения',
    note: 'Примечание',
    paymentTerms: 'Условия оплаты',
    incoterm: 'Инкотерм',
    expectedShipDate: 'Ожидаемая дата отгрузки',
    reason: 'Причина изменения',
    cancelReason: 'Причина отмены',
    exceptionDetail: 'Что проверили и когда ожидали ответ',
    confirmedQty: 'Подтверждено поставщиком',
    orderedQty: 'Заказано',
    acceptChangedTerms: 'Явно принять изменённые условия поставщика',
    evidence: 'Доказательства коммуникации',
    noEvidence: 'Коммуникации ещё не зафиксированы.',
    payable: 'Намерение оплаты',
    cancelledPayable: 'Обязательство аннулировано',
    noPayable: 'Payable появится только после полного подтверждения поставщика.',
    controlledWork: 'Контрольная задача',
    coverage: 'Покрытие строк заказа клиента',
    coverageHelp: 'Для каждой строки видно, что ещё не закуплено, уже заказано, подтверждено поставщиком, изменено и осталось получить.',
    required: 'Требуется',
    received: 'Получено',
    unsourced: 'Не закуплено',
    changed: 'Изменено',
    outstanding: 'Осталось получить',
    relatedOrders: 'Связанные ПЗ',
    supplierException: 'Исключение поставщика',
    operationFailed: 'Операцию не удалось сохранить.',
    invalidDate: 'Укажите корректные дату и время.',
    channels: {
      email: 'Email',
      phone: 'Телефон',
      whatsapp: 'WhatsApp',
      portal: 'Портал',
      other: 'Другое',
    },
  },
  en: {
    heading: 'Supplier commitment',
    readOnly: 'You have read-only access to these actions.',
    send: 'Record sending',
    amend: 'Amend PO',
    confirm: 'Record confirmation',
    exception: 'No response',
    cancel: 'Cancel PO',
    confirmCancellation: 'Confirm cancellation',
    confirmedCancellationHelp: 'Cancelling releases the outstanding supplier obligation. The original amount and cancellation reason stay in the history.',
    close: 'Close form',
    save: 'Save evidence',
    saving: 'Saving…',
    channel: 'Channel',
    counterparty: 'Supplier contact',
    occurredAt: 'Occurred at',
    externalRef: 'External reference / message ID',
    note: 'Note',
    paymentTerms: 'Payment terms',
    incoterm: 'Incoterm',
    expectedShipDate: 'Expected ship date',
    reason: 'Amendment reason',
    cancelReason: 'Cancellation reason',
    exceptionDetail: 'What was checked and when a response was due',
    confirmedQty: 'Supplier confirmed',
    orderedQty: 'Ordered',
    acceptChangedTerms: 'Explicitly accept the supplier’s changed terms',
    evidence: 'Communication evidence',
    noEvidence: 'No communication evidence recorded yet.',
    payable: 'Payable intent',
    cancelledPayable: 'Obligation cancelled',
    noPayable: 'A payable appears only after full supplier confirmation.',
    controlledWork: 'Controlled task',
    coverage: 'Sales-order line coverage',
    coverageHelp: 'Each line explains what is still unsourced, ordered, supplier-confirmed, changed, and still to receive.',
    required: 'Required',
    received: 'Received',
    unsourced: 'Unsourced',
    changed: 'Changed',
    outstanding: 'Still to receive',
    relatedOrders: 'Related POs',
    supplierException: 'Supplier exception',
    operationFailed: 'The operation could not be saved.',
    invalidDate: 'Enter a valid date and time.',
    channels: {
      email: 'Email',
      phone: 'Phone',
      whatsapp: 'WhatsApp',
      portal: 'Portal',
      other: 'Other',
    },
  },
  he: {
    heading: 'התחייבות ספק',
    readOnly: 'יש לך גישת צפייה בלבד לפעולות אלה.',
    send: 'תיעוד שליחה',
    amend: 'עדכון הזמנת רכש',
    confirm: 'תיעוד אישור',
    exception: 'אין מענה',
    cancel: 'ביטול הזמנת רכש',
    confirmCancellation: 'אישור ביטול ההזמנה',
    confirmedCancellationHelp: 'עם ביטול ההזמנה תיסגר ההתחייבות הפתוחה לספק. הסכום המקורי וסיבת הביטול יישמרו בהיסטוריה.',
    close: 'סגירת הטופס',
    save: 'שמירת ראיה',
    saving: 'שומר…',
    channel: 'ערוץ',
    counterparty: 'איש קשר אצל הספק',
    occurredAt: 'מועד האירוע',
    externalRef: 'אסמכתה חיצונית / מזהה הודעה',
    note: 'הערה',
    paymentTerms: 'תנאי תשלום',
    incoterm: 'Incoterm',
    expectedShipDate: 'תאריך משלוח צפוי',
    reason: 'סיבת העדכון',
    cancelReason: 'סיבת הביטול',
    exceptionDetail: 'מה נבדק ומתי היה צפוי מענה',
    confirmedQty: 'אושר על ידי הספק',
    orderedQty: 'הוזמן',
    acceptChangedTerms: 'אישור מפורש של התנאים ששינה הספק',
    evidence: 'ראיות תקשורת',
    noEvidence: 'טרם נשמרו ראיות תקשורת.',
    payable: 'כוונת תשלום',
    cancelledPayable: 'ההתחייבות בוטלה',
    noPayable: 'חיוב לתשלום ייווצר רק לאחר אישור מלא של הספק.',
    controlledWork: 'משימת בקרה',
    coverage: 'כיסוי שורות הזמנת הלקוח',
    coverageHelp: 'לכל שורה מוצגים הכמות שטרם נרכשה, הכמות שהוזמנה, אושרה, שונתה וטרם התקבלה.',
    required: 'נדרש',
    received: 'התקבל',
    unsourced: 'טרם נרכש',
    changed: 'שונה',
    outstanding: 'טרם התקבל',
    relatedOrders: 'הזמנות רכש קשורות',
    supplierException: 'חריגת ספק',
    operationFailed: 'לא ניתן היה לשמור את הפעולה.',
    invalidDate: 'יש להזין תאריך ושעה תקינים.',
    channels: {
      email: 'דוא״ל',
      phone: 'טלפון',
      whatsapp: 'WhatsApp',
      portal: 'פורטל',
      other: 'אחר',
    },
  },
} as const;

export function PoStatusActions({
  purchaseOrder,
  lines,
  actions,
  communications,
  payableIntent,
  controlledWork,
  sourceCoverage = [],
  locale,
  canAct,
}: Props) {
  const router = useRouter();
  const copy = PURCHASE_ORDER_COMMITMENT_COPY[locale];
  const [activeAction, setActiveAction] = useState<ActionKind | null>(null);
  const cancellationHelpId = useId();
  const isConfirmedCancellation =
    activeAction === 'cancel' && purchaseOrder.status === 'confirmed_by_supplier';
  const submitLabel = activeAction === 'cancel' ? copy.confirmCancellation : copy.save;
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [channel, setChannel] = useState<keyof typeof copy.channels>('email');
  const [counterparty, setCounterparty] = useState('');
  const [occurredAt, setOccurredAt] = useState(localDateTimeValue());
  const [externalRef, setExternalRef] = useState('');
  const [note, setNote] = useState('');
  const [paymentTerms, setPaymentTerms] = useState(purchaseOrder.paymentTerms);
  const [incoterm, setIncoterm] = useState(purchaseOrder.incoterm);
  const [expectedShipDate, setExpectedShipDate] = useState(
    purchaseOrder.expectedShipDate ?? '',
  );
  const [reason, setReason] = useState('');
  const [acceptChangedTerms, setAcceptChangedTerms] = useState(false);
  const [confirmedQuantities, setConfirmedQuantities] = useState<
    Record<string, string>
  >(() => Object.fromEntries(lines.map((line) => [line.id, String(line.quantity)])));
  const [amendQuantities, setAmendQuantities] = useState<Record<string, string>>({});
  const operation = useRef<{
    action: ActionKind;
    fingerprint: string;
    key: string;
  } | null>(null);

  const availableActions: Array<{ kind: ActionKind; label: string }> = [
    ...(actions.canSend ? [{ kind: 'send' as const, label: copy.send }] : []),
    ...(actions.canConfirm
      ? [{ kind: 'confirm' as const, label: copy.confirm }]
      : []),
    ...(actions.canRecordNonResponse
      ? [{ kind: 'exception' as const, label: copy.exception }]
      : []),
    ...(actions.canAmend ? [{ kind: 'amend' as const, label: copy.amend }] : []),
    ...(actions.canCancel ? [{ kind: 'cancel' as const, label: copy.cancel }] : []),
  ];

  function communicationEvidence() {
    const parsed = new Date(occurredAt);
    if (Number.isNaN(parsed.getTime())) throw new Error(copy.invalidDate);
    return {
      channel,
      counterparty: counterparty.trim(),
      occurredAt: parsed.toISOString(),
      externalRef: externalRef.trim(),
      note: note.trim() || undefined,
    };
  }

  async function submit(action: ActionKind) {
    const expectedRevision = purchaseOrder.revision ?? 1;
    let method = 'POST';
    let endpoint: string = action;
    let body: Record<string, unknown>;

    try {
      if (action === 'send') {
        body = { expectedRevision, ...communicationEvidence() };
      } else if (action === 'amend') {
        method = 'PATCH';
        endpoint = 'amend';
        const repriceLines = lines.filter(line => line.tierPricingBasis && amendQuantities[line.id] !== undefined &&
          amendQuantities[line.id] !== String(line.quantity)).map(line => ({ lineId: line.id, quantity: amendQuantities[line.id] }));
        body = {
          ...(repriceLines.length ? { repriceLines } : {}),
          expectedRevision,
          paymentTerms,
          incoterm,
          expectedShipDate: expectedShipDate || null,
          reason,
        };
      } else if (action === 'confirm') {
        method = 'PATCH';
        endpoint = 'confirm';
        body = {
          expectedRevision,
          ...communicationEvidence(),
          paymentTerms,
          incoterm,
          expectedShipDate: expectedShipDate || null,
          acceptChangedTerms,
          lines: lines.map((line) => ({
            lineId: line.id,
            confirmedQty: Number(confirmedQuantities[line.id] ?? line.quantity),
          })),
        };
      } else if (action === 'exception') {
        endpoint = 'exceptions';
        body = {
          expectedRevision,
          ...communicationEvidence(),
          kind: 'non_response',
          detail: reason,
        };
      } else {
        endpoint = 'cancel';
        body = { expectedRevision, reason };
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.operationFailed);
      return;
    }

    const fingerprint = JSON.stringify(body);
    if (
      operation.current?.action !== action ||
      operation.current.fingerprint !== fingerprint
    ) {
      operation.current = {
        action,
        fingerprint,
        key: `purchase-order-${action}:${crypto.randomUUID()}`,
      };
    }

    setSaving(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/proxy/purchase-orders/${purchaseOrder.id}/${endpoint}`,
        {
          method,
          credentials: 'include',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': operation.current.key,
          },
          body: JSON.stringify(body),
        },
      );
      if (!response.ok) {
        const responseBody = (await response.json().catch(() => null)) as
          | { message?: string | string[] }
          | null;
        const message = Array.isArray(responseBody?.message)
          ? responseBody.message.join(' ')
          : responseBody?.message;
        throw new Error(message || copy.operationFailed);
      }
      operation.current = null;
      setActiveAction(null);
      setReason('');
      if (action === 'cancel' && purchaseOrder.status === 'confirmed_by_supplier') {
        // Reload the order and payable together after the committed cancellation.
        window.location.reload();
      } else {
        router.refresh();
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : copy.operationFailed);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="grid gap-4" aria-labelledby="purchase-order-commitment-heading">
      <div>
        <h2
          id="purchase-order-commitment-heading"
          className="text-sm font-semibold text-slate-950"
        >
          {copy.heading}
        </h2>
        {!canAct && <p className="mt-1 text-xs text-slate-600">{copy.readOnly}</p>}
      </div>

      {purchaseOrder.supplierException && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-3 text-amber-950">
          <p className="text-xs font-semibold uppercase tracking-wide">
            {copy.supplierException}
          </p>
          <p className="mt-1 text-sm">{purchaseOrder.supplierException.detail}</p>
        </div>
      )}

      {canAct && availableActions.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {availableActions.map((action) => (
            <button
              key={action.kind}
              type="button"
              onClick={() => {
                setActiveAction(action.kind);
                setError(null);
              }}
              aria-pressed={activeAction === action.kind}
              className="min-h-9 rounded-md border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-800 transition hover:border-blue-500 hover:text-blue-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-300"
            >
              {action.label}
            </button>
          ))}
        </div>
      )}

      {canAct && activeAction && (activeAction !== 'cancel' || actions.canCancel) && (
        <form
          className="grid gap-4 rounded-lg border border-slate-200 bg-slate-50 p-4"
          onSubmit={(event) => {
            event.preventDefault();
            void submit(activeAction);
          }}
        >
          <fieldset disabled={saving} className="grid gap-4">
            {isConfirmedCancellation && (
              <p id={cancellationHelpId} className="text-sm text-text-2">
                {copy.confirmedCancellationHelp}
              </p>
            )}
            {(activeAction === 'send' ||
              activeAction === 'confirm' ||
              activeAction === 'exception') && (
              <EvidenceFields
                copy={copy}
                channel={channel}
                setChannel={setChannel}
                counterparty={counterparty}
                setCounterparty={setCounterparty}
                occurredAt={occurredAt}
                setOccurredAt={setOccurredAt}
                externalRef={externalRef}
                setExternalRef={setExternalRef}
                note={note}
                setNote={setNote}
              />
            )}

            {(activeAction === 'amend' || activeAction === 'confirm') && (
              <div className="grid gap-3 md:grid-cols-2">
                <Field label={copy.paymentTerms}>
                  <input
                    required
                    value={paymentTerms}
                    onChange={(event) => setPaymentTerms(event.target.value)}
                    className={inputClass}
                  />
                </Field>
                <Field label={copy.incoterm}>
                  <DeliveryTermsField value={incoterm} onChange={next => setIncoterm(next)} required />
                </Field>
                <Field label={copy.expectedShipDate}>
                  <input
                    type="date"
                    value={expectedShipDate}
                    onChange={(event) => setExpectedShipDate(event.target.value)}
                    className={inputClass}
                  />
                </Field>
              </div>
            )}

            {activeAction === 'amend' && lines.filter(line => line.tierPricingBasis).map(line => (
              <div key={line.id} className="grid gap-2 rounded-md border border-slate-200 p-3">
                <Field label={`${line.requestedText} · ${copy.orderedQty} (${line.uom})`}>
                  <input type="number" required min="0.000001" step="any" className={inputClass}
                    value={amendQuantities[line.id] ?? String(line.quantity)}
                    onChange={event => setAmendQuantities(current => ({ ...current, [line.id]: event.target.value }))} />
                </Field>
                <SupplierTierSummary basis={line.tierPricingBasis!} currency={line.tierPricingBasis!.currency} proposedQuantity={amendQuantities[line.id]} />
              </div>
            ))}
            {activeAction === 'confirm' && (
              <div className="grid gap-2">
                {lines.map((line) => (
                  <div
                    key={line.id}
                    className="grid gap-2 rounded-md border border-slate-200 bg-white p-3 md:grid-cols-[1fr_160px] md:items-end"
                  >
                    <div>
                      <p className="text-sm font-medium text-slate-950">
                        {line.requestedText}
                      </p>
                      <p className="mt-1 text-xs text-slate-500">
                        {copy.orderedQty}: {line.quantity} {line.uom}
                      </p>
                      {line.tierPricingBasis && <SupplierTierSummary basis={line.tierPricingBasis} currency={line.tierPricingBasis.currency} proposedQuantity={confirmedQuantities[line.id]} />}
                    </div>
                    <Field label={copy.confirmedQty}>
                      <input
                        required
                        type="number"
                        min="0"
                        max={line.quantity}
                        step="any"
                        value={confirmedQuantities[line.id] ?? ''}
                        onChange={(event) =>
                          setConfirmedQuantities((current) => ({
                            ...current,
                            [line.id]: event.target.value,
                          }))
                        }
                        className={inputClass}
                      />
                    </Field>
                  </div>
                ))}
                <label className="flex items-start gap-2 text-sm text-slate-700">
                  <input
                    type="checkbox"
                    checked={acceptChangedTerms}
                    onChange={(event) => setAcceptChangedTerms(event.target.checked)}
                    className="mt-0.5 size-4 rounded border-slate-300"
                  />
                  <span>{copy.acceptChangedTerms}</span>
                </label>
              </div>
            )}

            {(activeAction === 'amend' ||
              activeAction === 'exception' ||
              activeAction === 'cancel') && (
              <Field
                label={
                  activeAction === 'amend'
                    ? copy.reason
                    : activeAction === 'exception'
                      ? copy.exceptionDetail
                      : copy.cancelReason
                }
              >
                <textarea
                  required
                  rows={3}
                  aria-describedby={isConfirmedCancellation ? cancellationHelpId : undefined}
                  value={reason}
                  onChange={(event) => setReason(event.target.value)}
                  className={`${inputClass} min-h-20 py-2`}
                />
              </Field>
            )}
          </fieldset>

          {error && (
            <p role="alert" className="text-sm text-red-700">
              {error}
            </p>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveAction(null)}
              disabled={saving}
              className="min-h-9 rounded-md border border-slate-300 bg-white px-3 text-xs font-semibold text-slate-700"
            >
              {copy.close}
            </button>
            <button
              type="submit"
              disabled={saving || (activeAction === 'cancel' && !reason.trim())}
              className="min-h-9 rounded-md bg-blue-600 px-4 text-xs font-semibold text-white transition hover:bg-blue-700 disabled:cursor-wait disabled:opacity-60"
            >
              {saving ? copy.saving : submitLabel}
            </button>
          </div>
        </form>
      )}

      <div className="grid gap-3 md:grid-cols-2">
        <EvidenceSummary
          title={copy.payable}
          empty={copy.noPayable}
          value={
            payableIntent
              ? `${payableIntent.currencyCode} ${payableIntent.amount} · ${
                  payableIntent.status === 'cancelled' ? copy.cancelledPayable : payableIntent.status
                }`
              : null
          }
        />
        <EvidenceSummary
          title={copy.controlledWork}
          empty="—"
          value={
            controlledWork
              ? `${controlledWork.taskNo} · ${controlledWork.status}${controlledWork.nextAction ? ` · ${controlledWork.nextAction}` : ''}`
              : null
          }
        />
      </div>

      {sourceCoverage.length > 0 && (
        <SourceCoveragePanel coverage={sourceCoverage} copy={copy} />
      )}

      <div>
        <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
          {copy.evidence}
        </p>
        {communications.length === 0 ? (
          <p className="mt-2 text-sm text-slate-600">{copy.noEvidence}</p>
        ) : (
          <div className="mt-2 grid gap-2">
            {communications.map((communication) => (
              <div
                key={communication.id}
                className="rounded-md border border-slate-200 bg-white px-3 py-3 text-sm text-slate-700"
              >
                <p className="font-medium text-slate-950">
                  {communication.kind} · {copy.channels[communication.channel]}
                </p>
                <p className="mt-1 text-xs text-slate-500">
                  {communication.counterparty} · {communication.externalRef} ·{' '}
                  {new Date(communication.occurredAt).toLocaleString(locale)}
                </p>
                {communication.note && <p className="mt-1">{communication.note}</p>}
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

function SourceCoveragePanel({
  coverage,
  copy,
}: {
  coverage: NonNullable<PurchaseOrderWorkspace['sourceCoverage']>;
  copy: (typeof PURCHASE_ORDER_COMMITMENT_COPY)[Locale];
}) {
  return (
    <div className="overflow-hidden rounded-lg border border-slate-200 bg-white">
      <div className="border-b border-slate-200 px-4 py-3">
        <h3 className="text-sm font-semibold text-slate-950">{copy.coverage}</h3>
        <p className="mt-1 max-w-3xl text-xs leading-5 text-slate-600">
          {copy.coverageHelp}
        </p>
      </div>
      <div className="overflow-x-auto">
        <table className="min-w-[980px] w-full border-collapse text-left text-xs">
          <thead className="bg-slate-50 text-slate-600">
            <tr>
              <th scope="col" className="px-4 py-3 font-semibold">{copy.required}</th>
              <th scope="col" className="px-3 py-3 font-semibold">{copy.unsourced}</th>
              <th scope="col" className="px-3 py-3 font-semibold">{copy.orderedQty}</th>
              <th scope="col" className="px-3 py-3 font-semibold">{copy.confirmedQty}</th>
              <th scope="col" className="px-3 py-3 font-semibold">{copy.changed}</th>
              <th scope="col" className="px-3 py-3 font-semibold">{copy.received}</th>
              <th scope="col" className="px-3 py-3 font-semibold">{copy.outstanding}</th>
              <th scope="col" className="px-4 py-3 font-semibold">{copy.relatedOrders}</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-200">
            {coverage.map((line) => (
              <tr key={line.demandItemId} className="align-top text-slate-700">
                <th scope="row" className="px-4 py-3 font-medium text-slate-950">
                  <span className="block max-w-64">{line.description}</span>
                  <span className="mt-1 block font-normal text-slate-500">
                    {line.requiredQty} {line.uom}
                  </span>
                </th>
                <CoverageQuantity value={line.unsourcedQty} uom={line.uom} alert={line.unsourcedQty > 0} />
                <CoverageQuantity value={line.orderedQty} uom={line.uom} />
                <CoverageQuantity value={line.confirmedQty} uom={line.uom} />
                <CoverageQuantity value={line.changedQty} uom={line.uom} alert={line.changedQty > 0} />
                <CoverageQuantity value={line.receivedQty} uom={line.uom} />
                <CoverageQuantity value={line.supplierOutstandingQty} uom={line.uom} alert={line.supplierOutstandingQty > 0} />
                <td className="px-4 py-3">
                  <div className="grid gap-1.5">
                    {line.purchaseOrders.map((purchaseOrder) => (
                      <Link
                        key={purchaseOrder.id}
                        href={`/app/purchase-orders/${purchaseOrder.id}`}
                        className="font-medium text-blue-700 underline decoration-blue-300 underline-offset-2 hover:text-blue-900"
                      >
                        {purchaseOrder.poNo} · r{purchaseOrder.revision} · {purchaseOrder.status}
                      </Link>
                    ))}
                  </div>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function CoverageQuantity({
  value,
  uom,
  alert = false,
}: {
  value: number;
  uom: string;
  alert?: boolean;
}) {
  return (
    <td className={`px-3 py-3 tabular-nums ${alert ? 'font-semibold text-amber-800' : ''}`}>
      {value} {uom}
    </td>
  );
}

const inputClass =
  'min-h-9 w-full rounded-md border border-slate-300 bg-white px-3 text-sm text-slate-950 outline-none transition focus:border-blue-500 focus:ring-2 focus:ring-blue-200 disabled:bg-slate-100';

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <label className="grid gap-1 text-xs font-medium text-slate-600">
      <span>{label}</span>
      {children}
    </label>
  );
}

function EvidenceFields({
  copy,
  channel,
  setChannel,
  counterparty,
  setCounterparty,
  occurredAt,
  setOccurredAt,
  externalRef,
  setExternalRef,
  note,
  setNote,
}: {
  copy: (typeof PURCHASE_ORDER_COMMITMENT_COPY)[Locale];
  channel: keyof (typeof PURCHASE_ORDER_COMMITMENT_COPY)[Locale]['channels'];
  setChannel: (
    value: keyof (typeof PURCHASE_ORDER_COMMITMENT_COPY)[Locale]['channels'],
  ) => void;
  counterparty: string;
  setCounterparty: (value: string) => void;
  occurredAt: string;
  setOccurredAt: (value: string) => void;
  externalRef: string;
  setExternalRef: (value: string) => void;
  note: string;
  setNote: (value: string) => void;
}) {
  return (
    <div className="grid gap-3 md:grid-cols-2">
      <Field label={copy.channel}>
        <select
          value={channel}
          onChange={(event) =>
            setChannel(event.target.value as keyof typeof copy.channels)
          }
          className={inputClass}
        >
          {Object.entries(copy.channels).map(([value, label]) => (
            <option key={value} value={value}>
              {label}
            </option>
          ))}
        </select>
      </Field>
      <Field label={copy.counterparty}>
        <input
          required
          value={counterparty}
          onChange={(event) => setCounterparty(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field label={copy.occurredAt}>
        <input
          required
          type="datetime-local"
          value={occurredAt}
          onChange={(event) => setOccurredAt(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field label={copy.externalRef}>
        <input
          required
          value={externalRef}
          onChange={(event) => setExternalRef(event.target.value)}
          className={inputClass}
        />
      </Field>
      <Field label={copy.note}>
        <textarea
          rows={2}
          value={note}
          onChange={(event) => setNote(event.target.value)}
          className={`${inputClass} min-h-16 py-2`}
        />
      </Field>
    </div>
  );
}

function EvidenceSummary({
  title,
  value,
  empty,
}: {
  title: string;
  value: string | null;
  empty: string;
}) {
  return (
    <div className="rounded-md border border-slate-200 bg-white px-3 py-3">
      <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
        {title}
      </p>
      <p className="mt-1 text-sm text-slate-700">{value ?? empty}</p>
    </div>
  );
}

function localDateTimeValue(): string {
  const now = new Date();
  const offset = now.getTimezoneOffset() * 60_000;
  return new Date(now.getTime() - offset).toISOString().slice(0, 16);
}
