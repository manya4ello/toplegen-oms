'use client';

import { useId } from 'react';
import { SourceRecordPicker } from '@/components/source-record-picker';
import { useLocale } from '@/components/providers';
import type { DirectTradeSourceMail } from '@/lib/domain';

export const sourceMailCopy = {
  en: { more: 'Load more matches', title: 'Source email', none: 'None', inbox: 'Toplegen Inbox', gmail: 'Gmail', microsoft: 'Microsoft', imap: 'IMAP',
    thread: 'Inbox thread', message: 'Inbox message', mailbox: 'Mailbox email address', external: 'Provider message ID',
    inboxHelp: 'Search by subject or sender. Choose a thread, a message, or both.', gmailHelp: 'Use the 16-character hexadecimal Gmail message ID.',
    microsoftHelp: 'Use the Microsoft Graph message ID, including any trailing =.', imapHelp: 'Use INBOX:UIDVALIDITY:UID, or the full IMAP message ID.',
    open: 'Open in Inbox', pending: 'No accessible Inbox match', add: 'Add source email', save: 'Save source email',
    invalid: 'Check the source email format and required fields.', ambiguous: 'Several Inbox sources match. Use the exact Inbox message.',
    unavailable: 'The Inbox source is unavailable. Check the IDs and your mailbox access.', exists: 'A source email is already attached.',
    stale: 'The record changed. Reload before saving.', failed: 'Could not save the source email. Retry the same request.', cancel: 'Cancel',
  },
  ru: { more: 'Ещё результаты', title: 'Письмо-источник', none: 'Не указано', inbox: 'Входящие Toplegen', gmail: 'Gmail', microsoft: 'Microsoft', imap: 'IMAP',
    thread: 'Переписка во «Входящих»', message: 'Письмо во «Входящих»', mailbox: 'Адрес почтового ящика', external: 'ID письма у провайдера',
    inboxHelp: 'Найдите переписку или письмо по теме или отправителю.', gmailHelp: 'Введите шестнадцатеричный ID письма Gmail из 16 символов.',
    microsoftHelp: 'Введите ID письма Microsoft Graph вместе со знаком = в конце, если он есть.', imapHelp: 'Введите INBOX:UIDVALIDITY:UID или полный ID письма IMAP.',
    open: 'Открыть во «Входящих»', pending: 'Доступное письмо во «Входящих» не найдено', add: 'Добавить письмо-источник', save: 'Сохранить письмо-источник',
    invalid: 'Проверьте формат и заполните обязательные поля.', ambiguous: 'Найдено несколько писем. Укажите точный Письмо во «Входящих».',
    unavailable: 'Письмо недоступно. Проверьте ID и доступ к почтовому ящику.', exists: 'Письмо-источник уже добавлено.',
    stale: 'Запись изменилась. Обновите её перед сохранением.', failed: 'Не удалось сохранить письмо-источник. Повторите тот же запрос.', cancel: 'Отмена',
  },
  he: { more: 'הצגת תוצאות נוספות', title: 'הודעת מקור', none: 'ללא', inbox: 'תיבת Toplegen', gmail: 'Gmail', microsoft: 'Microsoft', imap: 'IMAP',
    thread: 'שיחה בתיבה', message: 'הודעה בתיבה', mailbox: 'כתובת תיבת דואר', external: 'מזהה הודעה אצל הספק',
    inboxHelp: 'אפשר לבחור שיחה או הודעה לפי נושא או שולח.', gmailHelp: 'הזינו מזהה הודעת Gmail בן 16 ספרות הקסדצימליות.',
    microsoftHelp: 'הזינו מזהה הודעת Microsoft Graph כולל הסימן = בסוף, אם קיים.', imapHelp: 'הזינו INBOX:UIDVALIDITY:UID או מזהה הודעת IMAP מלא.',
    open: 'פתיחה בתיבה', pending: 'לא נמצאה הודעה נגישה בתיבה', add: 'הוספת הודעת מקור', save: 'שמירת הודעת מקור',
    invalid: 'בדקו את הפורמט ואת מילוי שדות החובה.', ambiguous: 'נמצאו כמה הודעות. השתמשו במזהה ההודעה המדויק בתיבה.',
    unavailable: 'ההודעה אינה זמינה. בדקו את המזהים ואת הגישה לתיבה.', exists: 'הודעת מקור כבר צורפה.',
    stale: 'הרשומה השתנתה. רעננו אותה לפני השמירה.', failed: 'שמירת הודעת המקור נכשלה. נסו שוב את אותה הבקשה.', cancel: 'ביטול',
  },
} as const;

const UUID = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
const MAILBOX = /^([a-z0-9!#$%&'*+/=?^_`{|}~-]+(?:\.[a-z0-9!#$%&'*+/=?^_`{|}~-]+)*)@[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)+$/i;
const IMAP = /^(?:imap:([a-fA-F0-9-]{36}):)?(INBOX:([1-9]\d{0,9}):([1-9]\d{0,9}))$/;

export function validSourceMail(source: DirectTradeSourceMail): boolean {
  if (source.kind === 'inbox') {
    return Boolean(source.threadId || source.messageId) && (!source.threadId || UUID.test(source.threadId)) && (!source.messageId || UUID.test(source.messageId));
  }
  const address = MAILBOX.exec(source.mailbox);
  if (!address || source.mailbox.length > 254 || address[1]!.length > 64) return false;
  if (source.provider === 'gmail') return /^[a-f0-9]{16}$/i.test(source.externalId);
  if (source.provider === 'microsoft') return /^[A-Za-z0-9+/_-]{16,510}={0,2}$/.test(source.externalId);
  const parts = IMAP.exec(source.externalId);
  return Boolean(parts && (!parts[1] || UUID.test(parts[1])) && Number(parts[3]) <= 4294967295 && Number(parts[4]) <= 4294967295);
}

export type SourceMailDraft = { kind: '' | 'inbox' | 'gmail' | 'microsoft' | 'imap'; threadId: string; messageId: string; mailbox: string; externalId: string };
export const emptySourceMail: SourceMailDraft = { kind: '', threadId: '', messageId: '', mailbox: '', externalId: '' };

export function sourceMailRequest(draft: SourceMailDraft): DirectTradeSourceMail | undefined {
  if (!draft.kind) return undefined;
  if (draft.kind === 'inbox') return { kind: 'inbox', threadId: draft.threadId.trim() || undefined, messageId: draft.messageId.trim() || undefined };
  return { kind: 'provider', provider: draft.kind, mailbox: draft.mailbox.trim().toLowerCase(), externalId: draft.kind === 'gmail' ? draft.externalId.trim().toLowerCase() : draft.externalId.trim() };
}

export function sourceMailError(code: unknown, locale: keyof typeof sourceMailCopy) {
  const c = sourceMailCopy[locale];
  switch (code) {
    case 'INVALID_DIRECT_TRADE_SOURCE_MAIL': return c.invalid;
    case 'DIRECT_TRADE_SOURCE_MAIL_AMBIGUOUS': return c.ambiguous;
    case 'DIRECT_TRADE_SOURCE_MAIL_NOT_FOUND': return c.unavailable;
    case 'DIRECT_TRADE_SOURCE_MAIL_EXISTS': return c.exists;
    case 'DIRECT_TRADE_CHANGED': return c.stale;
    default: return undefined;
  }
}

const control = 'min-h-9 w-full rounded-md border border-[var(--border-2)] bg-[var(--surface)] px-2 text-sm focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]';

export function DirectTradeSourceMailFields({ value, onChange }: { value: SourceMailDraft; onChange: (value: SourceMailDraft) => void }) {
  const { locale } = useLocale();
  const inputId = useId();
  const c = sourceMailCopy[locale];
  return <fieldset className="min-w-0 space-y-2">
    <legend className="mb-1 text-sm font-medium">{c.title}</legend>
    <select aria-label={c.title} data-testid="source-mail-kind" className={control} value={value.kind}
      onChange={event => onChange({ ...emptySourceMail, kind: event.target.value as SourceMailDraft['kind'] })}>
      <option value="">{c.none}</option>
      {(['inbox', 'gmail', 'microsoft', 'imap'] as const).map(option => <option value={option} key={option}>{c[option]}</option>)}
    </select>
    {value.kind && <>
      <div className="grid min-w-0 gap-2 sm:grid-cols-2">
        {value.kind === 'inbox' ? <>
          <SourceRecordPicker locale={locale} inputId={inputId + '-thread'} label={c.thread} nextPageLabel={c.more} testId="source-mail-thread-id"
            endpoint="/api/proxy/direct-trade-source-mail/options?kind=thread" value={value.threadId}
            onChange={threadId => onChange({ ...value, threadId, messageId: '' })} />
          <SourceRecordPicker key={value.threadId} locale={locale} inputId={inputId + '-message'} label={c.message} nextPageLabel={c.more} testId="source-mail-message-id"
            endpoint={`/api/proxy/direct-trade-source-mail/options?kind=message${value.threadId ? '&threadId=' + encodeURIComponent(value.threadId) : ''}`}
            value={value.messageId} onChange={messageId => onChange({ ...value, messageId })} />
        </> : <>
          <label className="text-sm">{c.mailbox}<input dir="ltr" type="text" inputMode="email" autoComplete="off" required maxLength={254} data-testid="source-mail-mailbox" className={control} value={value.mailbox} onChange={e => onChange({ ...value, mailbox: e.target.value })} /></label>
          <label className="text-sm">{c.external}<input dir="ltr" autoComplete="off" required maxLength={512} data-testid="source-mail-external-id" className={control} value={value.externalId} onChange={e => onChange({ ...value, externalId: e.target.value })} /></label>
        </>}
      </div>
      <p className="text-xs text-[var(--text-2)]">{c[`${value.kind}Help`]}</p>
    </>}
  </fieldset>;
}
