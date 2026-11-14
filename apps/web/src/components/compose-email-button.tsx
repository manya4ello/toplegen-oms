'use client';

import { useCallback, useEffect, useId, useRef, useState, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { decideDialogFocusAction } from './compose-email-focus';
import { buildComposeEmailPayload } from './compose-email-model';
import { useLocale } from './providers';
import { getDir } from '@/lib/i18n';
import { AiEmailDraftControls } from './ai-email-draft-controls';

interface CommonProps {
  /** Pre-fill subject, e.g. "Re: RFQ-ABC123" */
  defaultSubject?: string;
  /** Pre-fill To field */
  defaultTo?: string;
}

type Props = CommonProps & (
  | {
    entityType: string;
    entityId: string;
    /** Entity reference, e.g. "RFQ-ABC123" or "SO-001" — appended as [ref:...] to subject */
    entityRef: string;
  }
  | {
    entityType?: undefined;
    entityId?: undefined;
    entityRef?: undefined;
  }
);

interface EmailIdentity {
  id: string;
  fromEmail: string;
  displayName: string | null;
  ready: boolean;
  reason: string | null;
}

const COPY = {
  ru: {
    button: 'Email', title: 'Операционное письмо', newButton: 'Новое письмо', newTitle: 'Новое письмо',
    close: 'Закрыть письмо', to: 'Кому',
    identity: 'Отправитель', noIdentity: 'Нет готовой почтовой учётной записи',
    subject: 'Тема', refHint: 'ссылка на объект добавится автоматически', message: 'Сообщение',
    placeholder: 'Напишите сообщение…', cancel: 'Отмена', action: 'Подготовить / отправить',
    sending: 'Обрабатываем…', sent: 'Письмо отправлено.', pending: 'Черновик сохранён и ожидает согласования.',
    draft: 'Черновик сохранён во Входящих.', openInbox: 'Открыть разговор', failed: 'Не удалось обработать письмо', identityLoadError: 'Не удалось загрузить доступные почтовые ящики.',
  },
  en: {
    button: 'Email', title: 'Operational email', newButton: 'New email', newTitle: 'New email',
    close: 'Close email composer', to: 'To',
    identity: 'Sender', noIdentity: 'No ready email identity',
    subject: 'Subject', refHint: 'the operational reference is added automatically', message: 'Message',
    placeholder: 'Write your message…', cancel: 'Cancel', action: 'Prepare / send',
    sending: 'Processing…', sent: 'Email sent.', pending: 'Draft saved and awaiting approval.',
    draft: 'Draft saved in Inbox.', openInbox: 'Open conversation', failed: 'Email could not be processed', identityLoadError: 'Available email identities could not be loaded.',
  },
  he: {
    button: 'אימייל', title: 'אימייל תפעולי', newButton: 'אימייל חדש', newTitle: 'אימייל חדש',
    close: 'סגירת עורך האימייל', to: 'אל',
    identity: 'שולח', noIdentity: 'אין זהות אימייל מוכנה',
    subject: 'נושא', refHint: 'הקישור התפעולי יתווסף אוטומטית', message: 'הודעה',
    placeholder: 'כתוב הודעה…', cancel: 'ביטול', action: 'הכנה / שליחה',
    sending: 'מעבד…', sent: 'האימייל נשלח.', pending: 'הטיוטה נשמרה וממתינה לאישור.',
    draft: 'הטיוטה נשמרה בדואר הנכנס.', openInbox: 'פתיחת השיחה', failed: 'לא ניתן לעבד את האימייל', identityLoadError: 'לא ניתן לטעון את זהויות האימייל הזמינות.',
  },
} as const;

const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]:not([tabindex="-1"])',
].join(',');

function getFocusableElements(container: HTMLElement): HTMLElement[] {
  return Array.from(container.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR))
    .filter((element) => !element.hidden && !element.closest('[hidden]'));
}

export function ComposeEmailButton({ entityType, entityId, entityRef, defaultSubject, defaultTo }: Props) {
  const { locale } = useLocale();
  const copy = COPY[locale];
  const isStandalone = !entityType;
  const initialSubject = defaultSubject ?? (entityRef ? `Re: ${entityRef}` : '');
  const idPrefix = useId();
  const [open, setOpen] = useState(false);
  const [to, setTo] = useState(defaultTo ?? '');
  const [subject, setSubject] = useState(initialSubject);
  const [text, setText] = useState('');
  const [status, setStatus] = useState<'idle' | 'sending' | 'ok' | 'pending' | 'draft' | 'error'>('idle');
  const [errorMsg, setErrorMsg] = useState('');
  const [identities, setIdentities] = useState<EmailIdentity[]>([]);
  const [senderIdentityId, setSenderIdentityId] = useState('');
  const [identityLoadFailed, setIdentityLoadFailed] = useState(false);
  const [threadId, setThreadId] = useState<string | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const toInputRef = useRef<HTMLInputElement>(null);
  const cancelButtonRef = useRef<HTMLButtonElement>(null);
  const sendButtonRef = useRef<HTMLButtonElement>(null);
  const restoreFocusRef = useRef(false);
  const sendRunRef = useRef(0);
  const successTimerRef = useRef<number | null>(null);
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(null);

  const titleId = `${idPrefix}-compose-email-title`;
  const toInputId = `${idPrefix}-compose-email-to`;
  const subjectInputId = `${idPrefix}-compose-email-subject`;
  const textInputId = `${idPrefix}-compose-email-message`;
  const statusRegionId = `${idPrefix}-compose-email-status`;

  const clearSuccessTimer = useCallback(() => {
    if (successTimerRef.current === null) return;
    window.clearTimeout(successTimerRef.current);
    successTimerRef.current = null;
  }, []);

  const closeDialog = useCallback(() => {
    sendRunRef.current += 1;
    clearSuccessTimer();
    setOpen(false);
    setStatus('idle');
    setErrorMsg('');
    setThreadId(null);
  }, [clearSuccessTimer]);

  const openDialog = useCallback(() => {
    restoreFocusRef.current = true;
    clearSuccessTimer();
    setStatus('idle');
    setErrorMsg('');
    setThreadId(null);
    setOpen(true);
  }, [clearSuccessTimer]);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void fetch('/api/proxy/communication/email-identities', { credentials: 'include' })
      .then(async (response) => {
        if (!response.ok) throw new Error('identity load failed');
        return response.json() as Promise<{ items: EmailIdentity[] }>;
      })
      .then(({ items }) => {
        if (cancelled) return;
        setIdentityLoadFailed(false);
        const ready = items.filter((identity) => identity.ready);
        setIdentities(ready);
        setSenderIdentityId((current) =>
          ready.some((identity) => identity.id === current) ? current : '',
        );
      })
      .catch(() => {
        if (cancelled) return;
        setIdentityLoadFailed(true);
        setIdentities([]);
        setSenderIdentityId('');
      });
    return () => {
      cancelled = true;
    };
  }, [open]);

  useEffect(() => {
    if (open) {
      const frame = window.requestAnimationFrame(() => {
        (toInputRef.current ?? titleRef.current ?? dialogRef.current)?.focus();
      });
      return () => window.cancelAnimationFrame(frame);
    }

    if (!restoreFocusRef.current) return undefined;
    const frame = window.requestAnimationFrame(() => {
      triggerRef.current?.focus();
      restoreFocusRef.current = false;
    });
    return () => window.cancelAnimationFrame(frame);
  }, [open]);

  useEffect(() => {
    return () => {
      sendRunRef.current += 1;
      clearSuccessTimer();
    };
  }, [clearSuccessTimer]);

  useEffect(() => {
    if (!open || !['sending', 'ok', 'pending', 'draft'].includes(status)) return;
    const activeElement = document.activeElement;
    if (
      activeElement === sendButtonRef.current ||
      !(activeElement instanceof HTMLElement) ||
      !dialogRef.current?.contains(activeElement)
    ) {
      cancelButtonRef.current?.focus();
    }
  }, [open, status]);

  async function handleSend() {
    if (!to.trim() || !subject.trim() || !text.trim() || !senderIdentityId) return;
    const sendRun = sendRunRef.current + 1;
    sendRunRef.current = sendRun;
    clearSuccessTimer();
    setStatus('sending');
    setErrorMsg('');
    const fingerprint = JSON.stringify({
      entityType,
      entityId,
      entityRef,
      to: to.trim(),
      subject: subject.trim(),
      text: text.trim(),
      senderIdentityId,
    });
    if (operationRef.current?.fingerprint !== fingerprint) {
      operationRef.current = {
        fingerprint,
        key: `compose-email-${crypto.randomUUID()}`,
      };
    }

    try {
      const payload = buildComposeEmailPayload({
        recipient: to,
        subject,
        text,
        senderIdentityId,
        entityType,
        entityId,
        entityRef,
      });
      const res = await fetch('/api/compose-email', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': operationRef.current.key,
        },
        body: JSON.stringify(payload),
      });
      const data = (await res.json().catch(() => ({}))) as {
        ok?: boolean;
        message?: string;
        state?: string;
        threadId?: string;
      };

      if (sendRunRef.current !== sendRun) return;

      if (data.ok && data.state === 'sent') {
        setStatus('ok');
        setThreadId(data.threadId ?? null);
        successTimerRef.current = window.setTimeout(() => {
          if (sendRunRef.current !== sendRun) return;
          successTimerRef.current = null;
          setOpen(false);
          setStatus('idle');
          setTo(defaultTo ?? '');
          setSubject(initialSubject);
          setText('');
          setThreadId(null);
          operationRef.current = null;
        }, 1800);
      } else if (data.ok && data.threadId) {
        setThreadId(data.threadId);
        setStatus(data.state === 'approval_required' ? 'pending' : 'draft');
      } else {
        setStatus('error');
        setErrorMsg(data.message ?? copy.failed);
      }
    } catch {
      if (sendRunRef.current !== sendRun) return;
      setStatus('error');
      setErrorMsg(copy.failed);
    }
  }

  function handleDialogKeyDown(event: ReactKeyboardEvent<HTMLDivElement>) {
    const focusable = getFocusableElements(event.currentTarget);
    const activeElement = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const activeIndex = activeElement ? focusable.indexOf(activeElement) : -1;
    const action = decideDialogFocusAction(
      {
        key: event.key,
        shiftKey: event.shiftKey,
        altKey: event.altKey,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      },
      {
        activeIndex,
        focusableCount: focusable.length,
      },
    );

    if (!action) return;

    event.preventDefault();

    if (action.type === 'close') {
      closeDialog();
      return;
    }

    const target = action.nextIndex >= 0
      ? focusable[action.nextIndex]
      : titleRef.current ?? dialogRef.current;
    target?.focus();
  }

  if (!open) {
    return (
      <button
        ref={triggerRef}
        type="button"
        onClick={openDialog}
        aria-haspopup="dialog"
        aria-expanded="false"
        className={isStandalone
          ? 'inline-flex h-8 items-center gap-1.5 rounded-md bg-accent px-3 text-xs font-semibold text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border'
          : 'rounded-md border border-border-2 bg-surface px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border'}
      >
        <span aria-hidden="true">{isStandalone ? '+' : '✉'}</span>
        {isStandalone ? copy.newButton : copy.button}
      </button>
    );
  }

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 p-3 sm:items-center sm:p-4">
      <div
        dir={getDir(locale)}
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={status === 'idle' || status === 'sending' ? undefined : statusRegionId}
        tabIndex={-1}
        onKeyDown={handleDialogKeyDown}
        className="max-h-[calc(100dvh-2rem)] w-full min-w-0 max-w-lg overflow-y-auto rounded-modal border border-border-1 bg-surface p-4 text-text-1 shadow-pop sm:p-6"
      >
        <div className="mb-4 flex items-center justify-between">
          <h2
            id={titleId}
            ref={titleRef}
            tabIndex={-1}
            className="text-base font-semibold text-text-1 focus:outline-none"
          >
            {isStandalone ? copy.newTitle : copy.title}
          </h2>
          <button
            type="button"
            onClick={closeDialog}
            aria-label={copy.close}
            className="text-lg leading-none text-text-4 transition hover:text-text-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
          >
            <span aria-hidden="true">✕</span>
          </button>
        </div>

        <div className="grid gap-3">
          <div>
            <label htmlFor={toInputId} className="mb-1 block text-xs font-medium text-text-3">{copy.to}</label>
            <input
              id={toInputId}
              ref={toInputRef}
              type="email"
              value={to}
              onChange={(e) => setTo(e.target.value)}
              placeholder="client@example.com"
              className="w-full rounded-md border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none transition placeholder:text-text-3 focus:ring-2 focus:ring-accent-border"
            />
          </div>

          <div>
            <label htmlFor={`${idPrefix}-compose-email-identity`} className="mb-1 block text-xs font-medium text-text-3">
              {copy.identity}
            </label>
            <select
              id={`${idPrefix}-compose-email-identity`}
              value={senderIdentityId}
              onChange={(event) => setSenderIdentityId(event.target.value)}
              className="w-full rounded-md border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none transition focus:ring-2 focus:ring-accent-border"
            >
              <option value="">{copy.noIdentity}</option>
              {identities.map((identity) => (
                <option key={identity.id} value={identity.id}>
                  {identity.displayName ? `${identity.displayName} · ` : ''}{identity.fromEmail}
                </option>
              ))}
            </select>
            {identityLoadFailed ? (
              <p role="alert" className="mt-1 text-xs text-tone-critical-fg">{copy.identityLoadError}</p>
            ) : null}
          </div>

          <div>
            <label htmlFor={subjectInputId} className="mb-1 block text-xs font-medium text-text-3">
              {copy.subject}
              {entityRef ? <span className="font-normal text-text-4"> ({copy.refHint})</span> : null}
            </label>
            <input
              id={subjectInputId}
              type="text"
              value={subject}
              onChange={(e) => setSubject(e.target.value)}
              className="w-full rounded-md border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none transition focus:ring-2 focus:ring-accent-border"
            />
          </div>

          <div>
            <label htmlFor={textInputId} className="mb-1 block text-xs font-medium text-text-3">{copy.message}</label>
            <textarea
              id={textInputId}
              value={text}
              onChange={(e) => setText(e.target.value)}
              rows={5}
              className="w-full rounded-md border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none transition placeholder:text-text-3 focus:ring-2 focus:ring-accent-border"
              placeholder={copy.placeholder}
            />
          </div>

          {entityId && (entityType === 'rfq' || entityType === 'sales_order' || entityType === 'supplier_inquiry' || entityType === 'claim') ? <AiEmailDraftControls
            source={{ entityType, entityId }} recipient={to} senderIdentityId={senderIdentityId} subject={subject} body={text}
            disabled={status === 'sending' || status === 'ok' || status === 'pending' || status === 'draft'}
            onApply={(nextSubject, nextBody) => { setSubject(nextSubject); setText(nextBody); }}
          /> : null}
          <div
            id={statusRegionId}
            aria-live={status === 'error' ? 'assertive' : 'polite'}
            aria-atomic="true"
            className="min-h-5"
          >
            {status === 'error' && (
              <p role="alert" className="text-sm text-tone-critical-fg">{errorMsg}</p>
            )}
            {status === 'ok' && (
              <p role="status" className="text-sm font-medium text-tone-success-fg">{copy.sent}</p>
            )}
            {(status === 'pending' || status === 'draft') && (
              <p role="status" className="text-sm text-tone-attention-fg">
                {status === 'pending' ? copy.pending : copy.draft}{' '}
                {threadId && (
                  <a
                    href={`/app/inbox?thread=${encodeURIComponent(threadId)}`}
                    className="font-medium underline underline-offset-2"
                  >
                    {copy.openInbox}
                  </a>
                )}
              </p>
            )}
          </div>

          <div className="flex justify-end gap-2">
            <button
              ref={cancelButtonRef}
              type="button"
              onClick={closeDialog}
              className="rounded-md border border-border-2 bg-surface px-4 py-2 text-sm text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
            >
              {copy.cancel}
            </button>
            <button
              ref={sendButtonRef}
              type="button"
              onClick={handleSend}
              disabled={
                (status !== 'idle' && status !== 'error') ||
                !senderIdentityId ||
                !to.trim() ||
                !subject.trim() ||
                !text.trim()
              }
              className="rounded-md bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-60"
            >
              {status === 'sending' ? copy.sending : copy.action}
            </button>
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
