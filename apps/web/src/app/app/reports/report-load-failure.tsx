import { redirect } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';

const COPY = {
  ru: { reports: 'Отчёты', ar: 'Дебиторская задолженность', 'rfq-conversion': 'Конверсия RFQ', 'shipment-delays': 'Просроченные отгрузки', 'open-obligations': 'Открытые обязательства', denied: 'Нет доступа к отчёту', deniedDetail: 'У вашей учётной записи нет права просмотра этого отчёта.', failed: 'Не удалось загрузить отчёт', failedDetail: 'Данные сейчас недоступны. Это не означает, что записей или задолженности нет.', retry: 'Повторить загрузку' },
  en: { reports: 'Reports', ar: 'Receivables', 'rfq-conversion': 'RFQ conversion', 'shipment-delays': 'Shipment delays', 'open-obligations': 'Open obligations', denied: 'Report access restricted', deniedDetail: 'Your account does not have permission to view this report.', failed: 'Could not load the report', failedDetail: 'Data is currently unavailable. This does not mean there are no records or outstanding balances.', retry: 'Retry loading' },
  he: { reports: 'דוחות', ar: 'יתרות לקוחות', 'rfq-conversion': 'המרת בקשות מחיר', 'shipment-delays': 'משלוחים באיחור', 'open-obligations': 'התחייבויות פתוחות', denied: 'הגישה לדוח מוגבלת', deniedDetail: 'לחשבון שלך אין הרשאה לצפות בדוח זה.', failed: 'לא ניתן לטעון את הדוח', failedDetail: 'הנתונים אינם זמינים כרגע. אין פירוש הדבר שאין רשומות או יתרות פתוחות.', retry: 'ניסיון טעינה נוסף' },
} as const;

// Only report read failures reach this function; redirect is never caught here.
export async function reportLoadFailure(error: unknown, report: 'ar' | 'rfq-conversion' | 'shipment-delays' | 'open-obligations', retryHref: string) {
  if (error instanceof ApiError && error.status === 401) redirect('/login');
  const { locale } = await getServerLocale();
  const copy = COPY[locale];
  const denied = error instanceof ApiError && error.status === 403;
  return (
    <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="min-h-screen bg-[var(--bg-canvas)] px-6 py-8 text-[var(--text-1)]">
      <section className="mx-auto max-w-7xl space-y-5">
        <a href="/app/reports" className="text-sm text-[var(--accent)] underline underline-offset-4 focus-visible:outline focus-visible:outline-2">{copy.reports}</a>
        <h1 className="text-2xl font-semibold">{copy[report]}</h1>
        <div role="alert" className="space-y-3 rounded-lg border border-[var(--border-1)] bg-[var(--surface)] p-5">
          <h2 className="font-semibold">{denied ? copy.denied : copy.failed}</h2>
          <p className="max-w-prose text-sm">{denied ? copy.deniedDetail : copy.failedDetail}</p>
          {/* Native navigation avoids retaining a prefetched RSC failure on retry. */}
          <a href={retryHref} className="inline-flex min-h-10 items-center rounded-lg border border-[var(--border-1)] px-4 py-2 text-sm font-medium hover:bg-[var(--surface-2)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[var(--accent)]">{copy.retry}</a>
        </div>
      </section>
    </main>
  );
}
