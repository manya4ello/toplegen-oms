import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { apiFetch, ApiError } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { PurchaseDetail, type PurchaseDetailData } from '../purchase-detail';
import { TradeTrends, type Trends } from '../trade-trends';
import { reportPeriod } from '../period';

type Query = Record<string, string | undefined>;
type AmountIssue = 'missing_trd_price' | 'missing_quantity' | 'missing_line_amount' | 'missing_document_amount';
type RateBasis = 'identity' | 'same_day' | 'prior_day';
type Group = {
  key: string;
  label: string;
  amount: string | null;
  documents: number;
  undatedSaleDocuments: number;
  average: string | null;
  share: string | null;
  unpriced: number;
  previous: string | null;
  delta: string | null;
  native: Record<string, string>;
  quantities: Record<string, string>;
};
type ScopedCoverage = {
  undatedSaleDocuments: number;
  missingRateLines: number;
  missingCurrencyLines: number;
  unknownAmountLines: number;
  missingAmountReasons: { reason: AmountIssue; lines: number }[];
  possibleDuplicateDocuments: number;
  possibleDuplicateBaseAmount: string | null;
};
type Summary = Trends & PurchaseDetailData & ScopedCoverage & {
  groups: Group[];
  missingDateDocuments: number;
  unassignedSaleCurrencyDocuments: number;
  invoiceEnabled: boolean;
};
type Detail = {
  number: string;
  href: string;
  date: string;
  dateSource?: 'record_created_at';
  company: string;
  product: string | null;
  amount: string | null;
  currency: string;
  baseAmount: string | null;
  rateDate: string | null;
  rate: string | null;
  rateBasis?: RateBasis | null;
  rateSource?: string | null;
  amountIssue?: AmountIssue;
  fxIssue?: 'missing_rate' | 'missing_currency';
  possibleDuplicate: boolean;
};
const field =
  'rounded-input border border-border-2 bg-surface px-2 py-1.5 text-text-1';
const cell = 'border-b border-border-1 px-3 py-2 text-start align-top';
const dims = [
  'company',
  'month',
  'manager',
  'product',
  'brand',
  'category',
  'country',
  'currency',
];
const dimensionNames = {
  ru: [
    'Контрагент',
    'Месяц',
    'Менеджер',
    'Товар',
    'Бренд',
    'Категория',
    'Страна',
    'Валюта',
  ],
  en: [
    'Company',
    'Month',
    'Manager',
    'Product',
    'Brand',
    'Category',
    'Country',
    'Currency',
  ],
  he: ['חברה', 'חודש', 'מנהל', 'מוצר', 'מותג', 'קטגוריה', 'מדינה', 'מטבע'],
};

export default async function TradeReport({
  params,
  searchParams,
}: {
  params: Promise<{ report: string }>;
  searchParams: Promise<Query>;
}) {
  const { report } = await params;
  if (report !== 'sales' && report !== 'purchases') notFound();
  const token = await getSessionToken();
  if (!token) redirect('/login');
  const { locale } = await getServerLocale();
  const tr = (ru: string, en: string, he: string) =>
    locale === 'ru' ? ru : locale === 'he' ? he : en;
  const amountIssueLabel: Record<AmountIssue, string> = {
    missing_trd_price: tr('Нет цены в прямой сделке', 'Direct Trade price missing', 'חסר מחיר בעסקה ישירה'),
    missing_quantity: tr('Нет количества для расчёта', 'Quantity needed for the amount', 'חסרה כמות לחישוב הסכום'),
    missing_line_amount: tr('Нет суммы или цены в строке', 'Line amount or price missing', 'חסר סכום או מחיר בשורה'),
    missing_document_amount: tr('Нет суммы документа', 'Document amount missing', 'חסר סכום המסמך'),
  };
  const rateBasisLabel: Record<RateBasis, string> = {
    identity: tr('Сумма в ILS', 'Already in ILS', 'הסכום בש״ח'),
    same_day: tr('Курс на дату операции', 'Same-day rate', 'שער בתאריך העסקה'),
    prior_day: tr('Последний предыдущий курс', 'Last prior rate', 'השער האחרון לפני התאריך'),
  };
  const rateSourceLabel: Record<string, string> = {
    manual: tr('Ручной курс', 'Manual rate', 'שער ידני'),
    bank_of_israel: tr('Банк Израиля (дата в справочнике)', 'Bank of Israel (stored date)', 'בנק ישראל (תאריך שמור)'),
    bank_of_israel_published: tr('Банк Израиля (публикация)', 'Bank of Israel (publication)', 'בנק ישראל (פרסום)'),
    bank_of_israel_observed: tr('Банк Израиля (дата получения)', 'Bank of Israel (observation)', 'בנק ישראל (תאריך קליטה)'),
    open_exchange_rates_published: 'open.er-api',
  };
  const missingRate = tr('Строк без курса', 'Lines without FX', 'שורות ללא שער');
  const missingCurrency = tr('Строк без валюты', 'Lines without currency', 'שורות ללא מטבע');
  const missingAmount = tr('Без суммы', 'Unknown amount', 'ללא סכום');
  const p = await searchParams,
    { from, to } = reportPeriod(p);
  const by = dims.includes(p.by ?? '') ? p.by! : 'company';
  const qp = (data: Query) =>
    new URLSearchParams(
      Object.entries(data).filter(
        (pair): pair is [string, string] => typeof pair[1] === 'string',
      ),
    ).toString();
  const root = '/app/reports/analytics/' + report;
  const href = (over: Query = {}) => root + '?' + qp({ ...p, ...over });
  const base = '/api/v1/analytics/trade/' + report;
  const get = <T,>(q: Query) =>
    apiFetch<T>(base + '?' + qp(q), {
      headers: { Authorization: 'Bearer ' + token },
      cache: 'no-store',
    });
  const q = {
    from,
    to,
    by,
    basis: p.basis,
    companyId: p.companyId,
    q: p.q,
    searchBy: p.searchBy ?? by,
    compare: p.compare,
    productKey: by === 'product' ? p.group : undefined,
  };
  const title =
    report === 'sales'
      ? tr('Продажи', 'Sales', 'מכירות')
      : tr('Закупки', 'Purchases', 'רכש');
  const fmt = (value: string | null) =>
    value === null
      ? '—'
      : Number(value).toLocaleString(locale, { maximumFractionDigits: 2 });
  let summary: Summary;
  let detail: (ScopedCoverage & { rows: Detail[]; total: number }) | undefined;
  let groupedCoverage: ScopedCoverage | undefined;
  const page = Number(p.offset ?? 0);
  const grouped = p.group !== undefined || p.rank !== undefined;
  const focus = grouped || p.coverage !== undefined;
  const factScope = { ...q, view: 'facts', group: p.group, rank: p.rank };
  try {
    [summary, detail, groupedCoverage] = await Promise.all([
      get<Summary>({ ...q, view: 'dashboard' }),
      focus
        ? get<ScopedCoverage & { rows: Detail[]; total: number }>({
            ...factScope,
            coverage: p.coverage,
            amountIssue: p.amountIssue,
            offset: String(page),
            limit: '100',
          })
        : undefined,
      grouped && p.coverage
        ? get<ScopedCoverage>({ ...factScope, limit: '1' })
        : undefined,
    ]);
  } catch (error) {
    const message =
      error instanceof ApiError && error.status === 403
        ? tr('Нет доступа к этому отчёту', 'Access denied', 'אין הרשאה לדוח')
        : tr(
            'Не удалось получить данные. Проверьте период и повторите запрос.',
            'Could not load data. Check the dates and try again.',
            'טעינת הנתונים נכשלה. בדקו את התאריכים ונסו שוב.',
          );
    return (
      <main className="p-6">
        <h1>{title}</h1>
        <p role="alert">{message}</p>
        <Link href={root}>
          {tr('Сбросить фильтры', 'Reset filters', 'איפוס מסננים')}
        </Link>
      </main>
    );
  }
  const name = (g: Group) =>
    g.label || tr('Не распределено', 'Unassigned', 'ללא שיוך');
  const sorted = [...summary.groups];
  if (p.sort === 'name')
    sorted.sort((a, b) => name(a).localeCompare(name(b), locale));
  if (by === 'month') sorted.sort((a, b) => a.key.localeCompare(b.key));
  const comparison = tr('Предыдущий период', 'Previous period', 'תקופה קודמת');
  const dimLabel = dimensionNames[locale][dims.indexOf(by)];
  const totalTitle = tr('Сумма, ₪', 'Amount, ₪', 'סכום, ₪');
  const coverage = groupedCoverage ?? (grouped && detail ? detail : summary);
  const { undatedSaleDocuments } = coverage;
  return (
    <main
      dir={locale === 'he' ? 'rtl' : undefined}
      className="mx-auto max-w-7xl space-y-5 p-4 text-text-1 sm:p-6"
    >
      <nav className="text-sm">
        <Link href="/app/reports">{tr('Отчёты', 'Reports', 'דוחות')}</Link>
        {report === 'sales' && (
          <Link className="ms-4 text-accent" href="/app/reports/sales">
            {tr('Список заказов', 'Order list', 'רשימת הזמנות')}
          </Link>
        )}
      </nav>
      <h1 className="text-3xl font-semibold">{title}</h1>
      <form className="flex flex-wrap items-end gap-3 rounded-input border border-border-1 bg-surface p-4">
        {p.companyId && (
          <input type="hidden" name="companyId" value={p.companyId} />
        )}
        <label>
          {tr('Период', 'Period', 'תקופה')}
          <select
            className={field}
            name="preset"
            defaultValue={p.preset ?? (p.from ? 'custom' : 'year')}
          >
            {['month', 'quarter', 'year', 'custom'].map((v, i) => (
              <option key={v} value={v}>
                {
                  [
                    tr('Месяц', 'Month', 'חודש'),
                    tr('Квартал', 'Quarter', 'רבעון'),
                    tr('Год', 'Year', 'שנה'),
                    tr('Свой период', 'Custom', 'מותאם'),
                  ][i]
                }
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('С', 'From', 'מתאריך')}{' '}
          <input
            className={field}
            type="date"
            name="from"
            defaultValue={from}
          />
        </label>
        <label>
          {tr('По', 'To', 'עד תאריך')}{' '}
          <input className={field} type="date" name="to" defaultValue={to} />
        </label>
        <label>
          {tr('Разрез', 'Group by', 'קיבוץ')}{' '}
          <select className={field} name="by" defaultValue={by}>
            {dims.map((d, i) => (
              <option key={d} value={d}>
                {dimensionNames[locale][i]}
              </option>
            ))}
          </select>
        </label>
        <label>
          {tr('Сравнение', 'Compare', 'השוואה')}{' '}
          <select
            name="compare"
            defaultValue={p.compare ?? 'period'}
            className={field}
          >
            <option value="period">{comparison}</option>
            <option value="year">
              {tr('Прошлый год', 'Last year', 'שנה קודמת')}
            </option>
          </select>
        </label>
        {summary.invoiceEnabled && (
          <label>
            {tr('Основание', 'Basis', 'בסיס')}{' '}
            <select
              className={field}
              name="basis"
              defaultValue={p.basis ?? 'commitment'}
            >
              <option value="commitment">
                {tr('По заказам', 'Orders', 'הזמנות')}
              </option>
              <option value="invoices">
                {tr('По счетам iCount', 'iCount invoices', 'חשבוניות iCount')}
              </option>
            </select>
          </label>
        )}
        <label>
          {tr('Поиск', 'Search', 'חיפוש')}{' '}
          <input className={field} name="q" defaultValue={p.q} />
        </label>
        <button className="rounded-input bg-accent px-3 py-2 text-text-inverse">
          {tr('Применить', 'Apply', 'החלה')}
        </button>
      </form>
      <div className="flex flex-wrap justify-between gap-3 text-sm">
        <span>
          {from} — {to} · ILS
        </span>
        <a
          className="text-accent"
          href={
            '/api/proxy' +
            base +
            '/excel?' +
            qp({ ...q, group: p.group, rank: p.rank, coverage: p.coverage, amountIssue: p.amountIssue })
          }
        >
          Excel ↓
        </a>
      </div>
      <p className="text-sm text-text-2">
        {tr(
          'Курс на дату операции, иначе последний предыдущий. Суммы в ILS не пересчитываются.',
          'Uses the rate on the reporting date or the latest prior rate. Amounts in ILS stay as recorded.',
          'נעשה שימוש בשער בתאריך הדיווח או בשער האחרון לפניו. סכומים בש״ח מוצגים כפי שנרשמו.',
        )}
      </p>
      {(coverage.missingRateLines > 0 ||
        coverage.missingCurrencyLines > 0 ||
        coverage.unknownAmountLines > 0 ||
        summary.missingDateDocuments > 0 ||
        summary.unassignedSaleCurrencyDocuments > 0 ||
        coverage.possibleDuplicateDocuments > 0) && (
        <div
          role="status"
          className="rounded-input border border-border-2 p-3 text-sm"
        >
          <div className="flex flex-wrap gap-x-4 gap-y-1">
            {([
              ['missing_rate', missingRate, coverage.missingRateLines],
              ['missing_currency', missingCurrency, coverage.missingCurrencyLines],
              ['missing_amount', missingAmount, coverage.unknownAmountLines],
            ] as const).map(([coverage, label, count]) => (
              <span key={coverage}>{count > 0 ? (
                <Link className="text-accent underline" href={href({ coverage, amountIssue: undefined, offset: undefined }) + '#facts'}>
                  {label} · {count}
                </Link>
              ) : <>{label} · 0</>}</span>
            ))}
          </div>
          {!!coverage.missingAmountReasons?.length && (
            <ul className="my-2 flex flex-wrap gap-x-4 gap-y-1">
              {coverage.missingAmountReasons.map(({ reason, lines }) => (
                <li key={reason}><Link className="text-accent underline" href={href({ coverage: 'missing_amount', amountIssue: reason, offset: undefined }) + '#facts'}>
                  {amountIssueLabel[reason]} · {lines}
                </Link></li>
              ))}
            </ul>
          )}
          {tr('Документов без даты', 'Undated documents', 'מסמכים ללא תאריך')}:{' '}
          {summary.missingDateDocuments} ·{' '}
          {tr(
            'Возможные дубли в обороте',
            'Possible duplicates included',
            'כפילויות אפשריות במחזור',
          )}
          : {coverage.possibleDuplicateDocuments} (
          {fmt(coverage.possibleDuplicateBaseAmount)} ₪)
          {summary.unassignedSaleCurrencyDocuments > 0 && (
            <p className="mt-2" data-testid="unassigned-sale-currency-documents">
              {tr(
                'Продажи без даты исключены из периодов из-за отсутствующей или неверной валюты. Количество по всем датам в доступной выборке компаний',
                'Undated sales excluded from reporting periods because of missing or invalid currency. Count across all dates in the visible company scope',
                'מכירות ללא תאריך הוחרגו מתקופות הדיווח בגלל מטבע חסר או לא תקין. הספירה כוללת את כל התאריכים בתחום החברות הזמינות',
              )} · {summary.unassignedSaleCurrencyDocuments}
            </p>
          )}
        </div>
      )}
      {undatedSaleDocuments > 0 && (
        <p role="status" data-testid="undated-sale-documents" className="text-sm text-text-2">
          {tr('Продажи без даты', 'Sales without a sale date', 'מכירות ללא תאריך')} · {undatedSaleDocuments}.{' '}
          {tr('Включены по дате создания сделки (UTC).', 'Included by trade creation date (UTC).', 'נכללו לפי תאריך יצירת העסקה (UTC).')}
        </p>
      )}
      {
        <TradeTrends
          data={summary}
          locale={locale}
          href={href}
          by={q.searchBy}
          side={report}
        />
      }
      <div className="overflow-x-auto">
        <table className="w-full text-sm tabular-nums">
          <thead>
            <tr>
              {[
                dimLabel,
                totalTitle,
                tr('Документы', 'Documents', 'מסמכים'),
                ...(report === 'sales' && summary.undatedSaleDocuments > 0 ? [tr('Без даты продажи', 'No sale date', 'ללא תאריך מכירה')] : []),
                tr('Средний чек, ₪', 'Average, ₪', 'ממוצע, ₪'),
                tr('Доля, %', 'Share, %', 'נתח, %'),
                (p.compare === 'year'
                  ? tr('Годом ранее', 'One year earlier', 'שנה קודם')
                  : comparison) + ' · ₪',
                tr('Изменение, ₪', 'Change, ₪', 'שינוי, ₪'),
                ...(report === 'purchases'
                  ? [
                      tr(
                        'В валюте закупки',
                        'In purchase currency',
                        'במטבע הרכש',
                      ),
                      tr('Количество', 'Quantity', 'כמות'),
                    ]
                  : []),
              ].map((h, i) => (
                <th className={cell} key={h}>
                  {i < 2 ? (
                    <Link href={href({ sort: i === 0 ? 'name' : 'amount' })}>
                      {h} ↕
                    </Link>
                  ) : (
                    h
                  )}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {sorted.map((g) => (
              <tr key={g.key}>
                <td className={cell}>
                  <Link
                    className="text-accent"
                    href={
                      href({
                        group: g.key,
                        rank: undefined,
                        offset: undefined,
                      }) + '#facts'
                    }
                  >
                    {name(g)}
                  </Link>
                </td>
                <td className={cell}>{fmt(g.amount)}</td>
                <td className={cell}>{g.documents}</td>
                {report === 'sales' && summary.undatedSaleDocuments > 0 && <td className={cell}>{g.undatedSaleDocuments}</td>}
                <td className={cell}>{fmt(g.average)}</td>
                <td className={cell}>{fmt(g.share)}</td>
                <td className={cell}>{fmt(g.previous)}</td>
                <td className={cell}>{fmt(g.delta)}</td>
                {report === 'purchases' && (
                  <>
                    <td className={cell}>
                      {Object.entries(g.native)
                        .map(([unit, n]) => fmt(n) + ' ' + unit)
                        .join(' · ') || '—'}
                    </td>
                    <td className={cell}>
                      {Object.entries(g.quantities)
                        .map(([unit, n]) => fmt(n) + ' ' + unit)
                        .join(' · ') || '—'}
                    </td>
                  </>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {!sorted.length && (
        <p>
          {tr(
            'За выбранный период данных нет.',
            'No records for this period.',
            'אין נתונים בתקופה שנבחרה.',
          )}
        </p>
      )}
      {report === 'purchases' && (
        <PurchaseDetail locale={locale} data={summary} />
      )}
      {detail && (
        <section id="facts" className="space-y-2">
          <h2 className="text-xl font-semibold">
            {tr('Исходные документы', 'Source documents', 'מסמכי מקור')} ·{' '}
            {detail.total}
          </h2>
          {p.coverage && <Link className="text-accent underline" href={href({ coverage: undefined, amountIssue: undefined, offset: undefined })}>
            {tr('Сбросить фильтр полноты', 'Clear coverage filter', 'איפוס מסנן הכיסוי')}
          </Link>}
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr>
                {[
                  tr('Дата отчёта', 'Reporting date', 'תאריך דיווח'),
                  tr('Документ', 'Document', 'מסמך'),
                  dimensionNames[locale][0],
                  tr('Товар', 'Item', 'פריט'),
                  tr('Сумма', 'Native amount', 'סכום מקורי'),
                  'ILS',
                  tr('Курс в ILS', 'FX to ILS', 'שער לש״ח'),
                  tr('Примечание', 'Issue', 'הערה'),
                ].map(label => <th key={label} scope="col" className={cell}>{label}</th>)}
              </tr></thead>
              <tbody>
                {detail.rows.map((r, i) => (
                  <tr key={i}>
                    <td className={cell}>
                      {r.date}
                      {r.dateSource === 'record_created_at' && <span className="block text-xs text-text-2">{tr('Создание сделки (UTC)', 'Trade created (UTC)', 'יצירת העסקה (UTC)')}</span>}
                    </td>
                    <td className={cell}><Link className="text-accent" href={r.href}>{r.number}</Link></td>
                    <td className={cell}>{r.company}</td>
                    <td className={cell}>{r.product}</td>
                    <td className={cell}>{fmt(r.amount)} {r.currency}</td>
                    <td className={cell}>{fmt(r.baseAmount)} ₪</td>
                    <td className={cell}>
                      {r.rate && r.rateBasis ? <>
                        <span>{r.rate} · {r.rateDate}</span>
                        <span className="block text-xs text-text-2">
                          {rateBasisLabel[r.rateBasis]}
                          {r.rateSource && r.rateSource !== 'identity' && ' · ' + (rateSourceLabel[r.rateSource] ?? r.rateSource)}
                        </span>
                      </> : r.baseAmount === '0' ? tr('Для нуля курс не нужен', 'Zero needs no FX rate', 'לאפס אין צורך בשער חליפין') : '—'}
                    </td>
                    <td className={cell}>
                      {r.amountIssue && <span className="block">{amountIssueLabel[r.amountIssue]}</span>}
                      {r.fxIssue && <span className="block">{r.fxIssue === 'missing_rate' ? missingRate : missingCurrency}</span>}
                      {r.possibleDuplicate && <span className="block">{tr('Возможный дубль', 'Possible duplicate', 'כפילות אפשרית')}</span>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <nav>
            {page > 0 && (
              <Link
                href={
                  href({ offset: String(Math.max(0, page - 100)) }) + '#facts'
                }
              >
                ← 100{' '}
              </Link>
            )}
            {page + 100 < detail.total && (
              <Link href={href({ offset: String(page + 100) }) + '#facts'}>
                100 →
              </Link>
            )}
          </nav>
        </section>
      )}
    </main>
  );
}
