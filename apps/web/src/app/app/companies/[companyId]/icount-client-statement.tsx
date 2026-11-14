'use client';

import { useEffect, useState } from 'react';
import { useLocale } from '@/components/providers';

interface ExternalStatement {
  available: boolean; outcome: string; receiptConfirmed: boolean;
  requestedPeriod: { startDate: string; endDate: string } | null;
  retrievedFrom: string | null; retrievedThrough: string | null;
  opening: { amount: string; date: string } | null;
  source: { debit: string; credit: string; closing: string; closingDate: string } | null;
  computed: { debit: string; credit: string; closing: string } | null;
}
const COPY = {
  en: { title: 'Customer statement from iCount', empty: 'No verified statement is available for this customer.', error: 'The customer statement is unavailable.', loading: 'Loading customer statement…',
    unit: 'iCount base unit; ISO currency is unverified. This is separate from native receivables.', period: 'Requested period', observed: 'Observed', opening: 'Opening', closing: 'iCount closing', computed: 'Recomputed closing', matched: 'Statement summary matches', mismatch: 'Statement differences found', incomplete: 'Statement reconciliation is incomplete', sign: 'Negative closing: debt. Positive closing: customer credit.' },
  ru: { title: 'Выписка клиента из iCount', empty: 'Подтверждённой выписки для этого клиента пока нет.', error: 'Выписка клиента недоступна.', loading: 'Загрузка выписки клиента…',
    unit: 'Базовая единица iCount; ISO-валюта не подтверждена. Отдельно от задолженности в Toplegen.', period: 'Запрошенный период', observed: 'Получено', opening: 'Начальный остаток', closing: 'Конечный: iCount', computed: 'Конечный: расчёт', matched: 'Итоги выписки совпадают', mismatch: 'Найдены расхождения в выписке', incomplete: 'Сверка выписки неполная', sign: 'Отрицательный остаток — долг, положительный — кредит клиента.' },
  he: { title: 'כרטסת לקוח מ־iCount', empty: 'אין עדיין כרטסת מאומתת ללקוח זה.', error: 'כרטסת הלקוח אינה זמינה.', loading: 'טוען כרטסת לקוח…',
    unit: 'יחידת הבסיס של iCount; מטבע ISO לא אומת. בנפרד מהיתרות ב־Toplegen.', period: 'תקופה מבוקשת', observed: 'נצפה', opening: 'יתרת פתיחה', closing: 'סגירה ב־iCount', computed: 'סגירה מחושבת', matched: 'סיכום הכרטסת תואם', mismatch: 'נמצאו הבדלים בכרטסת', incomplete: 'התאמת הכרטסת אינה מלאה', sign: 'יתרה שלילית: חוב. יתרה חיובית: זכות הלקוח.' },
};
export function CompanyICountStatement({ companyId }: { companyId: string }) {
  const { locale } = useLocale(), t = COPY[locale];
  const [value, setValue] = useState<ExternalStatement | null>(null), [loading, setLoading] = useState(true), [error, setError] = useState(false);
  useEffect(() => {
    const controller = new AbortController(); setLoading(true); setError(false); setValue(null);
    void (async () => {
      try {
        const response = await fetch(`/api/proxy/api/v1/companies/${companyId}/customer-balances?limit=1`, { credentials: 'include', signal: controller.signal });
        if (!response.ok) throw new Error('UNAVAILABLE');
        const data = await response.json() as { externalStatement?: ExternalStatement | null };
        if (!controller.signal.aborted) setValue(data.externalStatement ?? null);
      } catch { if (!controller.signal.aborted) setError(true); }
      finally { if (!controller.signal.aborted) setLoading(false); }
    })();
    return () => controller.abort();
  }, [companyId]);
  return <section className="space-y-2 border-b border-[var(--border-1)] px-4 py-3 text-xs text-[var(--text-1)]" dir={locale === 'he' ? 'rtl' : 'ltr'} aria-busy={loading}>
    <h3 className="font-medium">{t.title}</h3>
    {loading ? <p role="status">{t.loading}</p> : error ? <p role="alert">{t.error}</p> : !value?.available ? <p>{t.empty}</p> : <>
      <p>{!value.receiptConfirmed || value.outcome === 'incomplete' ? t.incomplete : value.outcome === 'matched' ? t.matched : t.mismatch}</p>
      {value.requestedPeriod && <p>{t.period}: {value.requestedPeriod.startDate} – {value.requestedPeriod.endDate}</p>}
      <p>{t.observed}: {value.retrievedFrom ?? '—'} – {value.retrievedThrough ?? '—'}</p>
      <dl className="flex flex-wrap gap-x-6 gap-y-2">
        <div><dt>{t.opening}</dt><dd className="tabular-nums">{value.opening?.amount ?? '—'}</dd></div>
        <div><dt>{t.closing}</dt><dd className="tabular-nums">{value.source?.closing ?? '—'} {value.source?.closingDate}</dd></div>
        <div><dt>{t.computed}</dt><dd className="tabular-nums">{value.computed?.closing ?? '—'}</dd></div>
      </dl><p>{t.sign}</p>
    </>}
    <p className="max-w-prose text-[var(--text-2)]">{t.unit}</p>
  </section>;
}
