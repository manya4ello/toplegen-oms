'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '@/components/providers';
import type { ExternalDocument } from '@/lib/domain';

const COPY = {
  ru: { title: 'Последний запуск синхронизации iCount', scope: 'Для всей интеграции. Не подтверждает полноту данных этой компании.', empty: 'Ещё не запускалась', failed: 'Ошибка', running: 'Выполняется', done: 'Завершена', error: 'Состояние синхронизации недоступно', cancelled: 'Отменён', active: 'Действует', unknown: 'Неизвестно', paid: 'Оплачен', partial: 'Частично оплачен', unpaid: 'Не оплачен', remaining: 'Остаток', cancellation: 'Документ отмены' },
  en: { title: 'Latest iCount synchronization run', scope: 'For the whole integration. This does not confirm complete coverage of this company.', empty: 'Not run yet', failed: 'Failed', running: 'Running', done: 'Completed', error: 'Synchronization status is unavailable', cancelled: 'Cancelled', active: 'Active', unknown: 'Unknown', paid: 'Paid', partial: 'Partially paid', unpaid: 'Unpaid', remaining: 'Remaining', cancellation: 'Cancellation document' },
  he: { title: 'הפעלת סנכרון iCount האחרונה', scope: 'לכל האינטגרציה. אין בכך אישור שכל נתוני החברה נבדקו.', empty: 'טרם הופעל', failed: 'נכשל', running: 'מתבצע', done: 'הושלם', error: 'מצב הסנכרון אינו זמין', cancelled: 'בוטל', active: 'פעיל', unknown: 'לא ידוע', paid: 'שולם', partial: 'שולם חלקית', unpaid: 'לא שולם', remaining: 'יתרה', cancellation: 'מסמך ביטול' },
};

export function ICountDocumentSourceStatus({ document }: { document: ExternalDocument }) {
  const { locale } = useLocale();
  const t = COPY[locale], state = document.financialState;
  const cancellation = state?.cancellation === 'cancelled' || document.status === 'cancelled' ? t.cancelled
    : state?.cancellation === 'active' ? t.active : t.unknown;
  const payment = state?.payment && state.payment !== 'unknown' ? t[state.payment] : t.unknown;
  return <div className="space-y-1 text-xs text-[var(--text-1)]" dir={locale === 'he' ? 'rtl' : 'ltr'}>
    <p>{cancellation} · {payment}</p>
    {state?.cancellation !== 'cancelled' && state?.remainingAmount !== null && state?.remainingAmount !== undefined && <p className="tabular-nums">{t.remaining}: {state.remainingAmount} {document.currencyCode}</p>}
    {state?.cancellationDocument && <p>{t.cancellation}: {state.cancellationDocument.docNo}</p>}
  </div>;
}

export function CompanyICountSyncStatus({ companyId }: { companyId: string }) {
  const { locale } = useLocale(), t = COPY[locale];
  const [value, setValue] = useState<null | { lastRun: null | { status: string; startedAt: string } }>(null);
  const [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setValue(null); setError(false);
    void (async () => {
      try {
        const result = await fetch(`/api/proxy/integrations/billing/documents/company/${companyId}/sync-status`, { credentials: 'include', signal: controller.signal });
        if (!result.ok) throw new Error('UNAVAILABLE');
        const data = await result.json();
        if (!data || !('lastRun' in data)) throw new Error('INVALID_STATUS');
        if (!controller.signal.aborted) setValue(data);
      } catch { if (!controller.signal.aborted) setError(true); }
    })();
    return () => controller.abort();
  }, [companyId]);
  return <div className="border-b border-[var(--border-1)] px-4 py-3 text-xs text-[var(--text-2)]" dir={locale === 'he' ? 'rtl' : 'ltr'}>
    <p className="font-medium">{t.title}</p>
    {error ? <p role="alert">{t.error}</p> : value ? <p>{value.lastRun ? `${new Date(value.lastRun.startedAt).toLocaleString(locale)} · ${value.lastRun.status === 'failed' ? t.failed : value.lastRun.status === 'running' ? t.running : t.done}` : t.empty}</p> : <p aria-busy="true">…</p>}
    <p>{t.scope}</p>
  </div>;
}
