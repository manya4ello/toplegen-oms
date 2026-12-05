import {
  display,
  loadMetric,
  MetricPage,
  MetricTable,
  type Query,
} from '../metric-view';
type Item = {
  name: string;
  quantity: string;
  value: string | null;
  days: string | null;
  available: string;
  pending: string | null;
  lead: number | null;
  target: string | null;
  uom: string;
  dormant: boolean;
  lastSale: string | null;
};
type Group = {
  label: string;
  uom: string;
  value: string;
  missing: number;
  days: string | null;
};
type Stock = {
  rows: Item[];
  warehouse: Group[];
  brand: Group[];
  category: Group[];
};
export default async function StockPage({
  searchParams,
}: {
  searchParams: Promise<Query>;
}) {
  const p = await searchParams,
    today = new Date().toISOString().slice(0, 10),
    asOf = p.asOf ?? today,
    dormant = p.dormant ?? '180',
    window = p.window ?? '90';
  const { data, error, t, locale } = await loadMetric<Stock>('stock', {
      asOf,
      dormant,
      window,
    }),
    fmt = (v: string | null) => display(locale, v);
  const cost = t('Оценённая стоимость, ₪', 'Known value, ₪', 'שווי ידוע, ₪'),
    days = t('Оборачиваемость, дней', 'Inventory days', 'ימי מלאי'),
    item = t('Товар', 'Item', 'מוצר'),
    qty = t('Остаток', 'On hand', 'מלאי'),
    unknown = t('Позиций без стоимости', 'Unpriced items', 'פריטים ללא עלות');
  const group = p.by === 'brand' || p.by === 'category' ? p.by : 'warehouse';
  const dims = {
    warehouse: t('Склад', 'Warehouse', 'מחסן'),
    brand: t('Бренд', 'Brand', 'מותג'),
    category: t('Категория', 'Category', 'קטגוריה'),
  };
  return (
    <MetricPage
      title={t('Аналитика склада', 'Inventory analytics', 'ניתוח מלאי')}
      locale={locale}
      error={error}
      filters={
        <>
          <label>
            {t('На дату', 'As of', 'לתאריך')}{' '}
            <input type="date" name="asOf" defaultValue={asOf} max={today} />
          </label>
          <label>
            {t('Без продаж, дней', 'Days without sales', 'ימים ללא מכירה')}{' '}
            <input
              type="number"
              name="dormant"
              min="1"
              defaultValue={dormant}
            />
          </label>
          <label>
            {t('Окно продаж, дней', 'Sales window, days', 'חלון מכירות בימים')}{' '}
            <input type="number" name="window" min="1" defaultValue={window} />
          </label>
          <label>
            {t('Разрез', 'Group by', 'קיבוץ')}{' '}
            <select name="by" defaultValue={group}>
              {Object.entries(dims).map(([k, v]) => (
                <option value={k} key={k}>
                  {v}
                </option>
              ))}
            </select>
          </label>
        </>
      }
    >
      {data && (
        <>
          <MetricTable
            locale={locale}
            title={t('Стоимость остатков', 'Inventory value', 'ערך מלאי')}
            headers={[
              dims[group],
              t('Ед.', 'Unit', 'יחידה'),
              cost,
              unknown,
              days,
            ]}
            rows={data[group].map((g) => [
              group === 'warehouse'
                ? t('Основной склад', 'Main warehouse', 'מחסן ראשי')
                : g.label || '—',
              g.uom,
              fmt(g.value),
              g.missing,
              fmt(g.days),
            ])}
          />
          <MetricTable
            locale={locale}
            title={t('По позициям', 'Stock by item', 'מלאי לפי פריט')}
            headers={[item, qty, cost, days]}
            rows={data.rows.map((r) => [
              r.name,
              fmt(r.quantity) + ' ' + r.uom,
              fmt(r.value),
              fmt(r.days),
            ])}
          />
          <MetricTable
            locale={locale}
            title={t('Без продаж', 'Dormant stock', 'מלאי ללא מכירות')}
            headers={[
              item,
              qty,
              t('Последняя продажа', 'Last sale', 'מכירה אחרונה'),
              cost,
            ]}
            rows={data.rows
              .filter((r) => r.dormant)
              .map((r) => [
                r.name,
                fmt(r.quantity) + ' ' + r.uom,
                r.lastSale,
                fmt(r.value),
              ])}
          />
          {asOf === today && (
            <MetricTable
              locale={locale}
              title={t(
                'Дозаказ по сроку поставки',
                'Reorder by lead time',
                'חידוש מלאי לפי זמן אספקה',
              )}
              headers={[
                item,
                t('Доступно', 'Available', 'זמין'),
                t('Уже заказано', 'On order', 'בהזמנה'),
                t('Поставка, дней', 'Lead days', 'ימי אספקה'),
                t('К дозаказу', 'Reorder quantity', 'כמות להזמנה'),
              ]}
              rows={data.rows
                .filter((r) => r.target === null || Number(r.target) > 0)
                .map((r) => [
                  r.name,
                  fmt(r.available) + ' ' + r.uom,
                  fmt(r.pending),
                  r.lead,
                  fmt(r.target),
                ])}
            />
          )}
        </>
      )}
    </MetricPage>
  );
}
