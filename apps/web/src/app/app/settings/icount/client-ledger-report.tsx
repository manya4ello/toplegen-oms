'use client';

import Link from 'next/link';
import { useLocale } from '@/components/providers';

export interface ClientStatementReport {
  phase: string; outcome: string; requestedPeriod: { startDate: string; endDate: string };
  retrievedFrom: string; retrievedThrough: string | null;
  sourceClientCount: number | null; attemptedCount: number; notAttemptedCount: number | null;
  clientSetStable: boolean | null; reasons: string[];
  clients: Array<{ sourceClientId: string; companyId: string | null; mapping: string; outcome: string;
    presentation?: { binding: 'confirmed' | 'unmapped' | 'ambiguous' | 'changed' | 'not_checked'; companyDisplayName: string | null; companyId: string | null };
    entryCount: number | null; differenceCount: number; detailsOmitted: number;
    opening: { amount: string; date: string } | null;
    source: { debit: string; credit: string; closing: string; closingDate: string } | null;
    computed: { debit: string; credit: string; closing: string } | null }>;
}
const COPY = {
  en: { title: 'iCount customer statements', matched: 'Statement summaries agree with iCount', mismatch: 'Statement differences found', incomplete: 'Statement reconciliation is incomplete', missing: 'Customer statement reconciliation has not run.',
    unit: 'iCount base unit; ISO currency is unverified.', scope: 'External statement summaries, separate from native receivables. Negative closing amounts mean debt; positive amounts mean credit.',
    period: 'Requested period', observed: 'Observed', coverage: 'Customers attempted / in source', client: 'Source customer', opening: 'Opening', source: 'iCount closing', computed: 'Recomputed closing', result: 'Result', notAttempted: 'Not checked', unmapped: 'No unique customer binding',
    unfenced: 'Statements were retrieved separately; one common as-of instant is not verified.', pending: 'The final receipt is unconfirmed.', table: 'Customer statement amounts',
    sourceCustomer: 'iCount customer #', unbound: 'not linked', ambiguous: 'multiple CRM links', changed: 'CRM link changed', unchecked: 'current CRM link not checked',
    importClients: 'Import iCount customers', checkCustomers: 'Check CRM customers',
    importHelp: 'In Data Import, find iCount Sync, select Clients and choose Run sync. Then run document reconciliation again.',
    bindingHelp: 'For changed or duplicate links, check the customer records in CRM before repeating document reconciliation.' },
  ru: { title: 'Выписки клиентов iCount', matched: 'Итоги выписок совпадают с iCount', mismatch: 'Найдены расхождения в выписках', incomplete: 'Сверка выписок неполная', missing: 'Сверка выписок клиентов ещё не выполнялась.',
    unit: 'Базовая единица iCount; ISO-валюта не подтверждена.', scope: 'Итоги внешних выписок, отдельно от задолженности в Toplegen. Отрицательный остаток — долг, положительный — кредит клиента.',
    period: 'Запрошенный период', observed: 'Получено', coverage: 'Запрошено клиентов / в источнике', client: 'Клиент в источнике', opening: 'Начальный остаток', source: 'Конечный: iCount', computed: 'Конечный: расчёт', result: 'Результат', notAttempted: 'Не проверено', unmapped: 'Нет однозначной привязки клиента',
    unfenced: 'Выписки получены отдельными запросами; единый момент состояния всех клиентов не подтверждён.', pending: 'Итоговый отчёт о сохранении не подтверждён.', table: 'Суммы выписок клиентов',
    sourceCustomer: 'Клиент iCount №', unbound: 'не связан', ambiguous: 'несколько CRM-привязок', changed: 'CRM-привязка изменилась', unchecked: 'текущая CRM-привязка не проверена',
    importClients: 'Импортировать клиентов iCount', checkCustomers: 'Проверить клиентов в CRM',
    importHelp: 'В разделе импорта найдите iCount Sync, выберите Clients и нажмите Run sync. Затем повторите сверку документов.',
    bindingHelp: 'Если привязка изменилась или найдены дубли, проверьте карточки клиентов в CRM перед повторной сверкой документов.' },
  he: { title: 'כרטסות לקוחות iCount', matched: 'סיכומי הכרטסות תואמים ל־iCount', mismatch: 'נמצאו הבדלים בכרטסות', incomplete: 'התאמת הכרטסות אינה מלאה', missing: 'טרם בוצעה התאמת כרטסות לקוחות.',
    unit: 'יחידת הבסיס של iCount; מטבע ISO לא אומת.', scope: 'סיכומי כרטסות חיצוניות, בנפרד מהיתרות ב־Toplegen. יתרה שלילית היא חוב; יתרה חיובית היא זכות.',
    period: 'תקופה מבוקשת', observed: 'נצפה', coverage: 'לקוחות שנבדקו / במקור', client: 'לקוח במקור', opening: 'יתרת פתיחה', source: 'סגירה ב־iCount', computed: 'סגירה מחושבת', result: 'תוצאה', notAttempted: 'לא נבדקו', unmapped: 'אין שיוך לקוח חד־משמעי',
    unfenced: 'הכרטסות התקבלו בבקשות נפרדות; לא אומתה נקודת זמן משותפת לכל הלקוחות.', pending: 'אישור השמירה הסופי לא אומת.', table: 'סכומי כרטסות לקוחות',
    sourceCustomer: 'לקוח iCount מס׳ ', unbound: 'לא מקושר', ambiguous: 'מספר קישורים ב־CRM', changed: 'הקישור ב־CRM השתנה', unchecked: 'הקישור הנוכחי ב־CRM לא נבדק',
    importClients: 'ייבוא לקוחות iCount', checkCustomers: 'בדיקת לקוחות ב־CRM',
    importHelp: 'במסך ייבוא הנתונים, מצאו iCount Sync, בחרו Clients ולחצו Run sync. לאחר מכן הפעילו שוב התאמת מסמכים.',
    bindingHelp: 'בקישורים שהשתנו או בכפילויות, בדקו את רשומות הלקוחות ב־CRM לפני התאמת מסמכים חוזרת.' },
};

export function ICountClientLedgerReport({ report, receiptConfirmed }: { report?: ClientStatementReport | null; receiptConfirmed: boolean }) {
  const { locale } = useLocale(), t = COPY[locale];
  const outcome = (value: string) => value === 'matched' ? t.matched : value === 'mismatch' ? t.mismatch : t.incomplete;
  const hasUnbound = report?.clients.some((client) => client.presentation?.binding === 'unmapped');
  const hasUnchecked = report?.clients.some((client) => client.presentation?.binding !== 'confirmed' && client.presentation?.binding !== 'unmapped');
  return <section className="min-w-0 max-w-full space-y-2 border-t border-[var(--border-1)] pt-3" dir={locale === 'he' ? 'rtl' : 'ltr'}>
    <h3 className="font-semibold">{t.title}</h3>
    {!report ? <p>{t.missing}</p> : <>
      <p className="font-medium">{outcome(receiptConfirmed && report.phase === 'verified' ? report.outcome : 'incomplete')}</p>
      {!receiptConfirmed && <p>{t.pending}</p>}
      <p>{t.period}: {report.requestedPeriod.startDate} – {report.requestedPeriod.endDate}</p>
      <p>{t.observed}: {report.retrievedFrom} – {report.retrievedThrough ?? '—'}</p>
      <p>{t.coverage}: {report.attemptedCount} / {report.sourceClientCount ?? '—'} · {t.notAttempted}: {report.notAttemptedCount ?? '—'}</p>
      {!!report.clients.length && <div className="min-w-0 max-w-full overflow-x-auto focus-visible:outline-2 focus-visible:outline-[var(--accent)]" role="region" aria-label={t.table} tabIndex={0}
        onFocusCapture={(event) => {
          if (event.target !== event.currentTarget && event.target instanceof HTMLElement) {
            event.target.scrollIntoView({ block: 'nearest', inline: 'nearest' });
          }
        }}><table className="w-full min-w-[36rem] text-start text-xs"><thead><tr>
        {[t.client, t.opening, t.source, t.computed, t.result].map((label) => <th key={label} className="p-2 text-start">{label}</th>)}
      </tr></thead><tbody>{report.clients.map((client) => {
        const view = client.presentation, linked = view?.binding === 'confirmed' && view.companyId;
        const bindingLabel = view?.binding === 'unmapped' ? t.unbound : view?.binding === 'ambiguous' ? t.ambiguous : view?.binding === 'changed' ? t.changed : t.unchecked;
        return <tr key={client.sourceClientId}>
          <td className="p-2">{linked ? <>
            <Link className="block max-w-40 scroll-mx-2 break-words underline" href={`/app/companies/${view.companyId}`}>{view.companyDisplayName || `${t.sourceCustomer}${client.sourceClientId}`}</Link>
            <span className="block text-[var(--text-2)]">{t.sourceCustomer}{client.sourceClientId}</span>
          </> : <>
            <span className="block max-w-40">{t.sourceCustomer}{client.sourceClientId} — {bindingLabel}</span>
            <Link className="mt-1 inline-block max-w-40 scroll-mx-2 break-words underline" href={view?.binding === 'unmapped' ? '/app/settings/migration' : '/app/companies'}>{view?.binding === 'unmapped' ? t.importClients : t.checkCustomers}</Link>
          </>}</td>
          <td className="whitespace-nowrap p-2 tabular-nums">{client.opening?.amount ?? '—'}</td><td className="whitespace-nowrap p-2 tabular-nums">{client.source?.closing ?? '—'}{client.source && <small className="block">{client.source.closingDate}</small>}</td>
          <td className="whitespace-nowrap p-2 tabular-nums">{client.computed?.closing ?? '—'}</td><td className="p-2">{outcome(receiptConfirmed && report.phase === 'verified' ? client.outcome : 'incomplete')}{client.differenceCount > 0 && <span> ({client.differenceCount})</span>}</td>
        </tr>;
      })}</tbody></table></div>}
      {hasUnbound && <p className="max-w-prose">{t.importHelp}</p>}
      {hasUnchecked && <p className="max-w-prose">{t.bindingHelp}</p>}
      <p>{t.unfenced}</p>
    </>}
    <p className="max-w-prose text-[var(--text-2)]">{t.unit} {t.scope}</p>
  </section>;
}
