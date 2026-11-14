'use client';

import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';
import type { RevisionProof } from '@/lib/transaction-participants';

interface QuotationActionsProps {
  quotationId: string;
  canAct: boolean;
  revision?: RevisionProof;
}

export function QuotationActions({ quotationId, canAct, revision }: QuotationActionsProps) {
  const router = useRouter();
  const { locale } = useLocale();
  const marker = `portal-quotation-decision:${quotationId}`;
  const lock = useRef(false);
  const [unknown, setUnknown] = useState(true);
  useEffect(() => { try { setUnknown(sessionStorage.getItem(marker) !== null); } catch { setUnknown(true); } }, [marker]);
  const unknownCopy = { en: 'The result is unconfirmed. Refresh to read current state; contact your manager before another action.', ru: 'Результат не подтверждён. Обновите страницу для чтения состояния; перед новым действием обратитесь к менеджеру.', he: 'התוצאה לא אושרה. רעננו לקריאת המצב; פנו למנהל לפני פעולה נוספת.' }[locale];
  const submissionKeys = useRef<Record<string, string>>({});
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showAcceptConfirm, setShowAcceptConfirm] = useState(false);
  const [showDecline, setShowDecline] = useState(false);
  const [showDiscuss, setShowDiscuss] = useState(false);
  const [declineReason, setDeclineReason] = useState('');
  const [discussMessage, setDiscussMessage] = useState('');
  const [success, setSuccess] = useState<string | null>(null);

  const labels = {
    accept: { en: 'Accept', ru: 'Принять', he: 'אישור' }[locale],
    discuss: { en: 'Discuss', ru: 'Обсудить', he: 'דיון' }[locale],
    decline: { en: 'Decline', ru: 'Отклонить', he: 'דחייה' }[locale],
    acceptWarning: {
      en: 'Accepting creates a sales order from this exact quotation revision.',
      ru: 'Принятие создаст заказ из этой точной редакции предложения.',
      he: 'האישור ייצור הזמנה מגרסה מדויקת זו של ההצעה.',
    }[locale],
    processing: { en: 'Processing…', ru: 'Обработка…', he: 'מעבד…' }[locale],
    confirmAccept: {
      en: 'Confirm acceptance',
      ru: 'Подтвердить принятие',
      he: 'אישור סופי',
    }[locale],
    cancel: { en: 'Cancel', ru: 'Отмена', he: 'ביטול' }[locale],
    declineReason: {
      en: 'Reason for declining (optional)',
      ru: 'Причина отклонения (необязательно)',
      he: 'סיבת הדחייה (לא חובה)',
    }[locale],
    declinePlaceholder: {
      en: 'Tell us what should change…',
      ru: 'Укажите, что нужно изменить…',
      he: 'ספרו לנו מה צריך לשנות…',
    }[locale],
    confirmDecline: {
      en: 'Confirm decline',
      ru: 'Подтвердить отклонение',
      he: 'אישור דחייה',
    }[locale],
    message: {
      en: 'Message to the manager',
      ru: 'Сообщение менеджеру',
      he: 'הודעה למנהל',
    }[locale],
    messagePlaceholder: {
      en: 'Question, comment or counter-proposal…',
      ru: 'Вопрос, комментарий или встречное предложение…',
      he: 'שאלה, הערה או הצעה נגדית…',
    }[locale],
    send: { en: 'Send message', ru: 'Отправить', he: 'שליחה' }[locale],
    failed: { en: 'Action failed', ru: 'Действие не выполнено', he: 'הפעולה נכשלה' }[locale],
    done: { en: 'Done', ru: 'Готово', he: 'בוצע' }[locale],
  };

  if (!canAct) return null;

  async function doAction(endpoint: string, body: Record<string, string> = {}) {
    if (lock.current || unknown || !revision) return;
    lock.current = true;
    setIsPending(true);
    setError(null);

    const fingerprint = `${endpoint}:${JSON.stringify(body)}`;
    const idempotencyKey =
      submissionKeys.current[fingerprint] ?? crypto.randomUUID();
    submissionKeys.current[fingerprint] = idempotencyKey;
    try {
      sessionStorage.setItem(marker, idempotencyKey);
      if (sessionStorage.getItem(marker) !== idempotencyKey) throw new Error('Recovery storage unavailable');
      const res = await fetch(`/api/portal/quotations/${quotationId}/${endpoint}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': idempotencyKey,
        },
        body: JSON.stringify({ ...body, revision }),
        signal: AbortSignal.timeout(40_000),
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { message?: string } | null;
        if (res.status >= 500 || res.status === 408 || res.status === 429) {
          setUnknown(true); setError(unknownCopy);
        } else { sessionStorage.removeItem(marker); setError(data?.message ?? labels.failed); }
        return;
      }

      const data = (await res.json()) as { message?: string };
      sessionStorage.removeItem(marker);
      setSuccess(data.message ?? labels.done);
      setShowAcceptConfirm(false);
      setShowDecline(false);
      setShowDiscuss(false);
      router.refresh();
    } catch {
      setUnknown(true);
      setError(unknownCopy);
    } finally {
      lock.current = false;
      setIsPending(false);
    }
  }

  if (success) {
    return (
      <div
        role="status"
        aria-live="polite"
        className="rounded-lg border border-[var(--tone-success-bd)] bg-[var(--tone-success-bg)] p-4 text-sm text-[var(--tone-success-fg)]"
      >
        {success}
      </div>
    );
  }

  return (
    <div className="space-y-3" aria-busy={isPending}>
      {unknown && <p role="status" className="text-sm">{unknownCopy} <button type="button" onClick={() => window.location.reload()} className="underline">{{ en: 'Refresh', ru: 'Обновить', he: 'רענון' }[locale]}</button></p>}
      {error && (
        <div
          role="alert"
          className="rounded-lg border border-[var(--tone-critical-bd)] bg-[var(--tone-critical-bg)] p-3 text-sm text-[var(--tone-critical-fg)]"
        >
          {error}
        </div>
      )}

      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          disabled={isPending || unknown || !revision}
          aria-expanded={showAcceptConfirm}
          aria-controls="portal-accept-confirmation"
          onClick={() => {
            setShowAcceptConfirm(true);
            setShowDiscuss(false);
            setShowDecline(false);
          }}
          className="min-h-11 rounded-md bg-[var(--accent)] px-5 text-sm font-medium text-white transition-colors hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {labels.accept}
        </button>
        <button
          type="button"
          disabled={isPending || unknown || !revision}
          aria-expanded={showDiscuss}
          aria-controls="portal-discussion"
          onClick={() => {
            setShowDiscuss(true);
            setShowAcceptConfirm(false);
            setShowDecline(false);
          }}
          className="min-h-11 rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] px-5 text-sm font-medium text-[var(--text-1)] transition-colors hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {labels.discuss}
        </button>
        <button
          type="button"
          disabled={isPending || unknown || !revision}
          aria-expanded={showDecline}
          aria-controls="portal-decline"
          onClick={() => {
            setShowDecline(true);
            setShowAcceptConfirm(false);
            setShowDiscuss(false);
          }}
          className="min-h-11 rounded-md border border-[var(--tone-critical-bd)] bg-[var(--bg-surface)] px-5 text-sm font-medium text-[var(--tone-critical-fg)] transition-colors hover:bg-[var(--tone-critical-bg)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
        >
          {labels.decline}
        </button>
      </div>

      {showAcceptConfirm && (
        <div id="portal-accept-confirmation" className="space-y-3 rounded-lg border border-[var(--tone-success-bd)] bg-[var(--tone-success-bg)] p-4">
          <p className="text-sm font-medium text-[var(--tone-success-fg)]">
            {labels.acceptWarning}
          </p>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isPending || unknown || !revision}
              onClick={() => doAction('accept')}
              className="min-h-11 rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-white hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {isPending ? labels.processing : labels.confirmAccept}
            </button>
            <button
              type="button"
              disabled={isPending || unknown || !revision}
              onClick={() => setShowAcceptConfirm(false)}
              className="min-h-11 rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] px-4 text-sm text-[var(--text-2)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {labels.cancel}
            </button>
          </div>
        </div>
      )}

      {showDecline && (
        <div id="portal-decline" className="space-y-3 rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface-2)] p-4">
          <label htmlFor="portal-decline-reason" className="text-sm font-medium text-[var(--text-1)]">{labels.declineReason}</label>
          <textarea
            id="portal-decline-reason"
            value={declineReason}
            onChange={(e) => setDeclineReason(e.target.value)}
            rows={3}
            disabled={isPending || unknown || !revision}
            className="w-full rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] p-3 text-sm text-[var(--text-1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            placeholder={labels.declinePlaceholder}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isPending || unknown || !revision}
              onClick={() => doAction('decline', { reason: declineReason })}
              className="min-h-11 rounded-md bg-[var(--tone-critical-fg)] px-4 text-sm font-medium text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {labels.confirmDecline}
            </button>
            <button
              type="button"
              disabled={isPending || unknown || !revision}
              onClick={() => setShowDecline(false)}
              className="min-h-11 rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] px-4 text-sm text-[var(--text-2)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {labels.cancel}
            </button>
          </div>
        </div>
      )}

      {showDiscuss && (
        <div id="portal-discussion" className="space-y-3 rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface-2)] p-4">
          <label htmlFor="portal-discussion-message" className="text-sm font-medium text-[var(--text-1)]">{labels.message}</label>
          <textarea
            id="portal-discussion-message"
            value={discussMessage}
            onChange={(e) => setDiscussMessage(e.target.value)}
            rows={3}
            disabled={isPending || unknown || !revision}
            className="w-full rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] p-3 text-sm text-[var(--text-1)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            placeholder={labels.messagePlaceholder}
          />
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={isPending || unknown || !revision || !discussMessage.trim()}
              onClick={() => doAction('discuss', { message: discussMessage })}
              className="min-h-11 rounded-md bg-[var(--accent)] px-4 text-sm font-medium text-white hover:bg-[var(--accent-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {labels.send}
            </button>
            <button
              type="button"
              disabled={isPending || unknown || !revision}
              onClick={() => setShowDiscuss(false)}
              className="min-h-11 rounded-md border border-[var(--border-2)] bg-[var(--bg-surface)] px-4 text-sm text-[var(--text-2)] hover:bg-[var(--bg-hover)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-50"
            >
              {labels.cancel}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
