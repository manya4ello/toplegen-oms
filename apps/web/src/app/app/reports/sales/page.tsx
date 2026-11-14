import Link from 'next/link';
import { redirect } from 'next/navigation';
import { ApiError, apiFetch } from '@/lib/api';
import type { SalesReport } from '@/lib/domain';
import { getServerLocale } from '@/lib/server-locale';
import { getSessionToken } from '@/lib/session';
import { Error403 } from '@/components/error-page';
import { PrintButton } from '@/components/print-button';
import {
  formatReportDateOnly,
  reportChromeCopy,
  reportDataState,
  reportHrefWithQuery,
  ReportErrorState,
  ReportKpi,
  ReportMetadata,
} from '../management-readiness';

interface Props {
  searchParams: Promise<Record<string, string>>;
}

const SALES_REPORT_COPY = {
  ru: {
    eyebrow: 'Отчёты', heading: 'Продажи', subtitle: 'Подтверждённые заказы клиентов за выбранный период с ответственными, суммами и статусами.',
    generated: 'Сформировано', sourceFreshness: 'Свежесть среза', fresh: 'актуально', stale: 'устарело', unavailable: 'недоступно', period: 'Период', allPeriod: 'Все даты', metadata: 'Метаданные отчёта', back: 'Отчёты', from: 'С', to: 'По', manager: 'Менеджер', managerPlaceholder: 'Имя', apply: 'Применить', export: 'Экспорт Excel', summary: 'Итог', orders: 'Заказы', totalSales: 'Всего продаж', customers: 'Клиенты', rows: 'Заказы', orderColumn: 'Заказ', customerColumn: 'Клиент', managerColumn: 'Менеджер', dateColumn: 'Дата', amountColumn: 'Сумма', currencyColumn: 'Валюта', statusColumn: 'Статус', empty: 'Нет заказов по выбранным фильтрам.', unavailableRows: 'Отчёт недоступен: сервер вернул ошибку. Это не пустой период.', loadErrorTitle: 'Не удалось загрузить отчёт', loadErrorDetail: 'Сервер вернул ошибку. Повторите попытку; исходные данные не подменены пустым результатом.', retry: 'Повторить', zero: '0', statusAvailable: 'Данные доступны', statusEmpty: 'Нет строк', statusUnavailable: 'Данные недоступны', statuses: { draft: 'Черновик', confirmed: 'Подтверждён', partially_sourced: 'Частично обеспечен', fully_sourced: 'Полностью обеспечен', in_fulfillment: 'В исполнении', partially_fulfilled: 'Частично выполнен', fulfilled: 'Выполнен', in_progress: 'В работе', completed: 'Завершён', partially_shipped: 'Частично отгружен', shipped: 'Отгружен', delivered: 'Доставлен', closed: 'Закрыт', cancelled: 'Отменён', on_hold: 'Приостановлен' },
  },
  en: {
    eyebrow: 'Reports', heading: 'Sales report', subtitle: 'Confirmed customer orders for the selected period with owners, amounts and status.',
    generated: 'Generated', sourceFreshness: 'Snapshot freshness', fresh: 'fresh', stale: 'stale', unavailable: 'unavailable', period: 'Period', allPeriod: 'All dates', metadata: 'Report metadata', back: 'Reports', from: 'From', to: 'To', manager: 'Manager', managerPlaceholder: 'Name', apply: 'Apply', export: 'Export Excel', summary: 'Summary', orders: 'Orders', totalSales: 'Total sales', customers: 'Customers', rows: 'Orders', orderColumn: 'Order', customerColumn: 'Customer', managerColumn: 'Manager', dateColumn: 'Date', amountColumn: 'Amount', currencyColumn: 'CCY', statusColumn: 'Status', empty: 'No orders match the selected filters.', unavailableRows: 'Report unavailable: the server returned an error. This is not an empty period.', loadErrorTitle: 'Couldn’t load the report', loadErrorDetail: 'The server returned an error. Retry the request; the source was not replaced with an empty result.', retry: 'Retry', zero: '0', statusAvailable: 'Data available', statusEmpty: 'No rows', statusUnavailable: 'Data unavailable', statuses: { draft: 'Draft', confirmed: 'Confirmed', partially_sourced: 'Partially sourced', fully_sourced: 'Fully sourced', in_fulfillment: 'In fulfillment', partially_fulfilled: 'Partially fulfilled', fulfilled: 'Fulfilled', in_progress: 'In progress', completed: 'Completed', partially_shipped: 'Partially shipped', shipped: 'Shipped', delivered: 'Delivered', closed: 'Closed', cancelled: 'Cancelled', on_hold: 'On hold' },
  },
  he: {
    eyebrow: 'דוחות', heading: 'דוח מכירות', subtitle: 'הזמנות לקוח שאושרו בתקופה שנבחרה, עם אחראים, סכומים ומצבים.',
    generated: 'נוצר', sourceFreshness: 'עדכניות תמונת המצב', fresh: 'עדכני', stale: 'מיושן', unavailable: 'לא זמין', period: 'תקופה', allPeriod: 'כל התאריכים', metadata: 'מטא־נתונים של הדוח', back: 'דוחות', from: 'מתאריך', to: 'עד תאריך', manager: 'מנהל', managerPlaceholder: 'שם', apply: 'החלה', export: 'ייצוא Excel', summary: 'סיכום', orders: 'הזמנות', totalSales: 'סה״כ מכירות', customers: 'לקוחות', rows: 'הזמנות', orderColumn: 'הזמנה', customerColumn: 'לקוח', managerColumn: 'מנהל', dateColumn: 'תאריך', amountColumn: 'סכום', currencyColumn: 'מטבע', statusColumn: 'מצב', empty: 'אין הזמנות התואמות למסננים.', unavailableRows: 'הדוח אינו זמין: השרת החזיר שגיאה. אין מדובר בתקופה ריקה.', loadErrorTitle: 'טעינת הדוח נכשלה', loadErrorDetail: 'השרת החזיר שגיאה. נסו שוב; נתוני המקור לא הוחלפו בתוצאה ריקה.', retry: 'ניסיון חוזר', zero: '0', statusAvailable: 'הנתונים זמינים', statusEmpty: 'אין שורות', statusUnavailable: 'הנתונים אינם זמינים', statuses: { draft: 'טיוטה', confirmed: 'אושרה', partially_sourced: 'סופקה חלקית', fully_sourced: 'סופקה במלואה', in_fulfillment: 'בביצוע', partially_fulfilled: 'בוצעה חלקית', fulfilled: 'בוצעה', in_progress: 'בתהליך', completed: 'הושלמה', partially_shipped: 'נשלחה חלקית', shipped: 'נשלחה', delivered: 'נמסרה', closed: 'נסגרה', cancelled: 'בוטלה', on_hold: 'מושהית' },
  },
} as const;

type SalesCopy = (typeof SALES_REPORT_COPY)[keyof typeof SALES_REPORT_COPY];

function formatPeriod(dateFrom: string, dateTo: string, copy: SalesCopy, locale: string): string {
  if (!dateFrom && !dateTo) return copy.allPeriod;
  const from = formatReportDateOnly(dateFrom, locale, dateFrom);
  const to = formatReportDateOnly(dateTo, locale, dateTo);
  if (dateFrom && dateTo) return `${from} · ${to}`;
  return dateFrom ? `${from} → ${copy.allPeriod}` : `${copy.allPeriod} → ${to}`;
}

function formatTotals(totals: SalesReport['totals'], locale: string, zero: string): string {
  const entries = Object.entries(totals).sort(([left], [right]) => left.localeCompare(right));
  if (entries.length === 0) return zero;
  return entries.map(([currency, amount]) => {
    const numeric = Number.parseFloat(amount);
    const value = Number.isFinite(numeric) ? numeric.toLocaleString(locale, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : amount;
    return `${value} ${currency}`;
  }).join(' · ');
}

export default async function SalesReportPage({ searchParams }: Props) {
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale();
  const copy = SALES_REPORT_COPY[locale];

  const params = await searchParams;
  const { dateFrom = '', dateTo = '', managerName = '' } = params;
  const qs = new URLSearchParams();
  if (dateFrom) qs.set('dateFrom', dateFrom);
  if (dateTo) qs.set('dateTo', dateTo);
  if (managerName) qs.set('managerName', managerName);

  let report: SalesReport = { filter: {}, lines: [], totals: {}, generatedAt: '' };
  let loadError = false;
  try {
    report = await apiFetch<SalesReport>(`/reports/sales?${qs.toString()}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
  } catch (error) {
    if (error instanceof ApiError && error.status === 403) {
      return <Error403 permission="dashboard.read" />;
    }
    loadError = true;
  }

  const exportHref = reportHrefWithQuery('/api/reports/sales/export', qs);
  const retryHref = reportHrefWithQuery('/app/reports/sales', qs);
  const { state: dataState, label: stateLabel } = reportDataState(
    loadError,
    report.lines.length,
    copy,
  );

  return (
    <>
      <style>{`
        @media print {
          nav, header > div:last-child { display: none !important; }
          .page-bg { background: white !important; }
          main { padding: 0 !important; }
          section { max-width: 100% !important; }
          a { color: inherit !important; text-decoration: none !important; }
        }
      `}</style>
      <main className="page-bg min-h-screen bg-canvas px-4 py-6 text-text-1 sm:px-6 lg:px-8">
        <section className="mx-auto max-w-7xl space-y-5">
          <header className="rounded-card border border-border-1 bg-surface p-5 shadow-flat sm:p-6">
            <div className="flex flex-col gap-4 md:flex-row md:items-start md:justify-between">
              <div className="min-w-0">
                <p className="text-sm font-medium text-accent">{copy.eyebrow}</p>
                <h1 className="mt-1 break-words text-2xl font-semibold tracking-tight sm:text-3xl">{copy.heading}</h1>
                <p className="mt-2 max-w-3xl break-words text-sm leading-6 text-text-2">{copy.subtitle}</p>
                {!loadError ? (
                  <ReportMetadata
                    generatedAt={report.generatedAt}
                    period={formatPeriod(dateFrom, dateTo, copy, locale)}
                    locale={locale}
                    copy={reportChromeCopy(copy)}
                  />
                ) : null}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <PrintButton />
                <Link href="/app/reports" className="inline-flex min-h-9 items-center rounded-input border border-border-2 bg-surface px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copy.back}</Link>
              </div>
            </div>
          </header>

          {loadError ? <ReportErrorState title={copy.loadErrorTitle} detail={copy.loadErrorDetail} retryHref={retryHref} retryLabel={copy.retry} /> : null}

          <form method="get" className="rounded-card border border-border-1 bg-surface p-4 shadow-flat">
            <div className="flex flex-wrap items-end gap-3">
              <label htmlFor="dateFrom" className="grid gap-1 text-xs font-medium text-text-2">
                {copy.from}
                <input id="dateFrom" type="date" name="dateFrom" defaultValue={dateFrom} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1 focus:outline-none focus:ring-2 focus:ring-accent-border" />
              </label>
              <label htmlFor="dateTo" className="grid gap-1 text-xs font-medium text-text-2">
                {copy.to}
                <input id="dateTo" type="date" name="dateTo" defaultValue={dateTo} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1 focus:outline-none focus:ring-2 focus:ring-accent-border" />
              </label>
              <label htmlFor="managerName" className="grid min-w-48 flex-1 gap-1 text-xs font-medium text-text-2">
                {copy.manager}
                <input id="managerName" type="text" name="managerName" defaultValue={managerName} placeholder={copy.managerPlaceholder} className="min-h-9 rounded-input border border-border-2 bg-surface px-3 text-sm text-text-1 placeholder:text-text-3 focus:outline-none focus:ring-2 focus:ring-accent-border" />
              </label>
              <button type="submit" className="min-h-9 rounded-input border border-accent bg-accent px-4 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copy.apply}</button>
              <a href={exportHref} className="inline-flex min-h-9 items-center rounded-input border border-border-2 bg-surface px-4 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">{copy.export}</a>
            </div>
          </form>

          {!loadError ? (
            <section className="grid gap-3 sm:grid-cols-3" aria-label={copy.summary}>
              <ReportKpi label={copy.orders} value={report.lines.length} />
              <ReportKpi label={copy.totalSales} value={formatTotals(report.totals, locale, copy.zero)} />
              <ReportKpi label={copy.customers} value={new Set(report.lines.map((line) => line.customerName)).size} />
            </section>
          ) : null}

          {!loadError ? <section data-state={dataState} className="overflow-x-auto rounded-card border border-border-1 bg-surface shadow-flat" aria-label={`${copy.rows}: ${stateLabel}`}>
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border-1 px-5 py-4">
              <h2 className="text-sm font-semibold text-text-1">{copy.rows}</h2>
              {!loadError ? <span className="text-xs text-text-3">{stateLabel}</span> : null}
            </div>
            {report.lines.length === 0 ? (
              <p role="status" className="px-5 py-8 text-sm text-text-2">
                {copy.empty}
              </p>
            ) : (
              <table className="w-full min-w-[900px] text-sm">
                <caption className="sr-only">{copy.rows}</caption>
                <thead className="bg-surface-2">
                  <tr className="border-b border-border-1">
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.orderColumn}</th>
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.customerColumn}</th>
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.managerColumn}</th>
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.dateColumn}</th>
                    <th scope="col" className="px-4 py-3 text-end text-xs font-medium text-text-2">{copy.amountColumn}</th>
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.currencyColumn}</th>
                    <th scope="col" className="px-4 py-3 text-start text-xs font-medium text-text-2">{copy.statusColumn}</th>
                  </tr>
                </thead>
                <tbody>
                  {report.lines.map((line) => (
                    <tr key={line.orderNo} className="border-b border-border-1 last:border-0 hover:bg-surface-2">
                      <td className="px-4 py-3 font-mono text-xs text-text-1">{line.orderNo}</td>
                      <td className="px-4 py-3 text-text-2">{line.customerName}</td>
                      <td className="px-4 py-3 text-text-2">{line.managerName}</td>
                      <td className="px-4 py-3 text-text-3">{formatReportDateOnly(line.confirmedAt, locale, '—')}</td>
                      <td className="px-4 py-3 text-end tnum">{line.totalAmount}</td>
                      <td className="px-4 py-3 font-mono text-xs text-text-2">{line.currencyCode}</td>
                      <td className="px-4 py-3 text-text-2">{copy.statuses[line.status as keyof typeof copy.statuses] ?? line.status}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </section> : null}
        </section>
      </main>
    </>
  );
}
