import Link from 'next/link';
import { ReportChart } from './report-chart';
export type PurchaseDetailData = {
  prices?: { month: string; uom: string; unitPrice: string | null }[];
  outstanding?: {
    number: string;
    href: string;
    company: string;
    product: string;
    eta: string | null;
    quantity: string | null;
    uom: string;
    amount: string | null;
    currency: string;
  }[];
};
export function PurchaseDetail({
  data,
  locale,
}: {
  data: PurchaseDetailData;
  locale: string;
}) {
  const t = (ru: string, en: string, he: string) =>
    locale === 'ru' ? ru : locale === 'he' ? he : en;
  const format = (n: string | null) =>
    n === null
      ? '—'
      : Number(n).toLocaleString(locale, { maximumFractionDigits: 4 });
  const prices = data.prices ?? [],
    months = [...new Set(prices.map((p) => p.month))],
    units = [...new Set(prices.map((p) => p.uom))];
  return (
    <section className="space-y-4">
      {prices.length > 0 && (
        <ReportChart
          title={t(
            'Средняя закупочная цена, ₪ за единицу',
            'Weighted unit cost, ₪',
            'מחיר רכש ממוצע ליחידה, ₪',
          )}
          locale={locale}
          labels={months}
          series={units.map((u) => ({
            label: u,
            values: months.map((m) => {
              const amount = prices.find(
                (p) => p.uom === u && p.month === m,
              )?.unitPrice;
              return amount == null ? null : Number(amount);
            }),
          }))}
        />
      )}
      <h2 className="text-xl font-semibold">
        {t(
          'Заказано и ещё не получено на сегодня',
          'Ordered and awaiting receipt today',
          'הזמנות שטרם התקבלו נכון להיום',
        )}
      </h2>
      {data.outstanding?.length ? (
        <div className="overflow-x-auto">
          <table className="w-full text-start text-sm tabular-nums">
            <thead>
              <tr>
                {[
                  'PO',
                  t('Поставщик', 'Supplier', 'ספק'),
                  t('Товар', 'Item', 'מוצר'),
                  'ETA',
                  t('Осталось', 'Remaining', 'יתרה'),
                  t('Сумма', 'Amount', 'סכום'),
                ].map((c) => (
                  <th key={c} className="p-2 text-start">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.outstanding.map((l, i) => (
                <tr key={l.href + i} className="border-t border-border-1">
                  <td className="p-2">
                    <Link href={l.href}>{l.number}</Link>
                  </td>
                  <td>{l.company}</td>
                  <td>{l.product}</td>
                  <td>{l.eta ?? '—'}</td>
                  <td>
                    {format(l.quantity)} {l.uom}
                  </td>
                  <td>
                    {format(l.amount)} {l.currency}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>
          {t(
            'Открытых закупок нет',
            'No outstanding purchases',
            'אין הזמנות רכש פתוחות',
          )}
        </p>
      )}
      <Link href="/app/reports/ap" className="text-accent">
        {t('Долги поставщикам', 'Accounts payable', 'חובות לספקים')}
      </Link>
    </section>
  );
}
