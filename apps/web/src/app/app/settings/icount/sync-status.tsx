'use client';

import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import { useLocale } from '@/components/providers';
import { ICountClientLedgerReport, type ClientStatementReport } from './client-ledger-report';

interface SyncStatus {
  schedule: { enabled: boolean; intervalMinutes: number };
  lastRun: null | {
    status: string; startedAt: string; finishedAt: string | null; errorNote: string | null;
    recordsCreated: number; recordsUpdated: number;
    reportJson: null | { outcome: string; sourceCount: number; localCount: number | null; missingCount: number | null; unexpectedCount: number | null; unknownFinancialCount: number | null; documentMismatchCount?: number | null;
      clientLedger?: ClientStatementReport | null;
      writeProgress?: { phase: string; countsExact: boolean; pending: number | null };
      differences: Array<{ companyId: string | null; companyName?: string | null; currencyCode: string; sourceRemaining: string; localRemaining: string }> };
  };
}

const COPY = {
  ru: { title: 'Синхронизация документов', enabled: 'Автоматически, каждые', minutes: 'мин.', disabled: 'Автоматический запуск выключен', empty: 'Синхронизация документов ещё не запускалась.', refresh: 'Обновить', error: 'Не удалось загрузить состояние синхронизации.', last: 'Последний запуск', created: 'Создано', updated: 'Обновлено', source: 'В iCount', local: 'Загружено', matched: 'Загруженные документы совпадают с iCount', mismatch: 'Найдены расхождения', incomplete: 'Сверка неполная', failed: 'Ошибка синхронизации', running: 'Синхронизация выполняется', missing: 'Не загружено', extra: 'Нет в текущем ответе iCount', unknown: 'Неизвестны финансовые данные', scope: 'Сверка относится к загруженным документам за период. Задолженность в финансовом реестре проверяется отдельно.', run: 'Запустить вручную', company: 'Клиент', remaining: 'Остаток: iCount / загруженные данные', loading: 'Загрузка состояния…' },
  en: { title: 'Document synchronization', enabled: 'Automatically, every', minutes: 'min.', disabled: 'Automatic sync is off', empty: 'Document synchronization has not run yet.', refresh: 'Refresh', error: 'Could not load synchronization status.', last: 'Latest run', created: 'Created', updated: 'Updated', source: 'In iCount', local: 'Imported', matched: 'Imported documents match iCount', mismatch: 'Differences found', incomplete: 'Reconciliation is incomplete', failed: 'Synchronization failed', running: 'Synchronization in progress', missing: 'Missing', extra: 'Absent from the current iCount response', unknown: 'Unknown financial data', scope: 'This checks imported documents for the period. Native ledger receivables require a separate reconciliation.', run: 'Run manually', company: 'Customer', remaining: 'Remaining: iCount / imported', loading: 'Loading status…' },
  he: { title: 'סנכרון מסמכים', enabled: 'סנכרון אוטומטי, כל', minutes: 'דקות', disabled: 'הסנכרון האוטומטי כבוי', empty: 'סנכרון המסמכים טרם הופעל.', refresh: 'רענון', error: 'לא ניתן לטעון את מצב הסנכרון.', last: 'הפעלה אחרונה', created: 'נוצרו', updated: 'עודכנו', source: 'ב־iCount', local: 'יובאו', matched: 'המסמכים שיובאו תואמים ל־iCount', mismatch: 'נמצאו הבדלים', incomplete: 'ההתאמה אינה מלאה', failed: 'הסנכרון נכשל', running: 'הסנכרון מתבצע', missing: 'חסרים', extra: 'לא נמצאו בתשובת iCount הנוכחית', unknown: 'נתונים כספיים לא ידועים', scope: 'בדיקה זו מתייחסת למסמכים שיובאו בתקופה. יתרות בספר החשבונות דורשות התאמה נפרדת.', run: 'הפעלה ידנית', company: 'לקוח', remaining: 'יתרה: iCount / נתונים שיובאו', loading: 'טוען מצב…' },
};

export function ICountSyncStatus() {
  const { locale } = useLocale();
  const t = COPY[locale];
  const [status, setStatus] = useState<SyncStatus | null>(null);
  const [error, setError] = useState(false);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async (signal?: AbortSignal) => {
    setLoading(true); setError(false);
    try {
      const response = await fetch('/api/proxy/integrations/sync/status', { credentials: 'include', signal });
      if (!response.ok) throw new Error('SYNC_STATUS_UNAVAILABLE');
      const data = await response.json() as SyncStatus;
      if (!data.schedule || !('lastRun' in data)) throw new Error('SYNC_STATUS_INVALID');
      if (!signal?.aborted) setStatus(data);
    } catch { if (!signal?.aborted) setError(true); }
    finally { if (!signal?.aborted) setLoading(false); }
  }, []);
  useEffect(() => { const controller = new AbortController(); void load(controller.signal); return () => controller.abort(); }, [load]);
  const last = status?.lastRun, report = last?.reportJson;
  return <section className="min-w-0 max-w-full rounded-lg border border-[var(--border-1)] bg-[var(--bg-surface)] p-5 text-sm text-[var(--text-1)]" dir={locale === 'he' ? 'rtl' : 'ltr'} aria-busy={loading}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="font-semibold">{t.title}</h2>
      <button type="button" onClick={() => void load()} disabled={loading} className="rounded-md border border-[var(--border-2)] px-3 py-1.5 disabled:opacity-50 focus-visible:outline-2 focus-visible:outline-[var(--accent)]">{t.refresh}</button>
    </div>
    {loading && !status && <p className="mt-3" role="status">{t.loading}</p>}
    {error && <p className="mt-3" role="alert">{t.error}</p>}
    {!error && status && <div className="mt-3 min-w-0 space-y-3" aria-live="polite">
      <p>{status.schedule.enabled ? `${t.enabled} ${status.schedule.intervalMinutes} ${t.minutes}` : t.disabled}</p>
      {!last ? <p>{t.empty}</p> : <>
        <p>{t.last}: <time dateTime={last.startedAt}>{new Date(last.startedAt).toLocaleString(locale)}</time></p>
        <p className="font-medium">{last.status === 'failed' ? t.failed : last.status === 'running' ? t.running : report?.outcome === 'matched' ? t.matched : report?.outcome === 'mismatch' ? t.mismatch : t.incomplete}</p>
        <dl className="flex flex-wrap gap-x-6 gap-y-2">
          <div><dt>{t.created}</dt><dd className="tabular-nums">{last.recordsCreated}</dd></div>
          <div><dt>{t.updated}</dt><dd className="tabular-nums">{last.recordsUpdated}</dd></div>
          {report && <><div><dt>{t.source}</dt><dd>{report.sourceCount}</dd></div><div><dt>{t.local}</dt><dd>{report.localCount ?? '—'}</dd></div></>}
        </dl>
        {report && report.outcome !== 'matched' && <p>{t.missing}: {report.missingCount ?? '—'} · {t.extra}: {report.unexpectedCount ?? '—'} · {t.unknown}: {report.unknownFinancialCount ?? '—'}</p>}
        {report?.writeProgress && last.status !== 'running' && <p>{locale === 'ru' ? 'Синхронизация прервана. Повторите запуск: уже загруженные документы обновятся без дублирования.' : locale === 'he' ? 'הסנכרון הופסק. הפעלה חוזרת תעדכן את המסמכים שכבר יובאו ללא כפילויות.' : 'Synchronization was interrupted. Run it again: previously imported documents will be updated without duplicates.'}
          {!report.writeProgress.countsExact && <span> {locale === 'ru' ? 'Часть результатов записи не подтверждена.' : locale === 'he' ? 'חלק מתוצאות השמירה לא אושרו.' : 'Some write outcomes could not be confirmed.'}</span>}
        </p>}
        {!!report?.documentMismatchCount && <p>{locale === 'ru' ? 'Статусы или суммы не совпадают' : locale === 'he' ? 'מצבים או סכומים לא תואמים' : 'Status or amount differences'}: {report.documentMismatchCount}</p>}
        {!!report?.differences.length && <div className="min-w-0 max-w-full overflow-x-auto"><table className="w-full text-start"><thead><tr><th className="p-2 text-start">{t.company}</th><th className="p-2 text-start">{t.remaining}</th></tr></thead><tbody>{report.differences.map((row, i) => <tr key={`${row.companyId}-${row.currencyCode}-${i}`}><td className="p-2">{row.companyId ? <Link className="underline" href={`/app/companies/${row.companyId}`}>{row.companyName ?? t.company}</Link> : '—'}</td><td className="p-2 tabular-nums">{row.currencyCode} {row.sourceRemaining} / {row.localRemaining}</td></tr>)}</tbody></table></div>}
        <ICountClientLedgerReport report={report?.clientLedger} receiptConfirmed={last.status === 'done' && !last.errorNote} />
      </>}
      <p className="max-w-prose text-[var(--text-2)]">{t.scope}</p>
      <Link href="/app/settings/migration" className="inline-block underline">{t.run}</Link>
    </div>}
  </section>;
}
