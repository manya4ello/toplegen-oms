import Link from 'next/link';

export const analyticsLinks = [
  {
    id: 'meeting',
    label: { ru: 'Планёрка', en: 'Meeting report', he: 'דוח לישיבת צוות' },
    permissions: ['dashboard.read'],
  },
  {
    id: 'delivery-performance',
    label: { ru: 'Поставки вовремя и в полном объёме', en: 'On-time and in-full delivery', he: 'אספקה במועד ובמלואה' },
    permissions: ['dashboard.read', 'tasks.oversee', 'sales_order.read', 'shipment.read'],
  },
  {
    id: 'funnel',
    label: { ru: 'Воронка продаж', en: 'Sales funnel', he: 'משפך מכירות' },
    permissions: ['rfq.read', 'quotation.read', 'sales_order.read'],
  },
  {
    id: 'stock',
    label: {
      ru: 'Аналитика склада',
      en: 'Inventory analytics',
      he: 'ניתוח מלאי',
    },
    permissions: ['inventory.read', 'pricing.cost.read'],
  },
  {
    id: 'cash',
    label: { ru: 'Деньги', en: 'Cash flow', he: 'תזרים מזומנים' },
    permissions: ['balances.read'],
  },
  {
    id: 'margin',
    label: {
      ru: 'Аналитика маржи',
      en: 'Margin analytics',
      he: 'ניתוח רווחיות',
    },
    permissions: [
      'sales_order.read',
      'pricing.cost.read',
      'pricing.margin.read',
    ],
  },
  {
    id: 'customers',
    label: { ru: 'Клиенты', en: 'Customers', he: 'לקוחות' },
    permissions: ['sales_order.read'],
  },
  {
    id: 'sales',
    label: {
      ru: 'Аналитика продаж',
      en: 'Sales analytics',
      he: 'ניתוח מכירות',
    },
    permissions: ['sales_order.read'],
  },
  {
    id: 'purchases',
    label: {
      ru: 'Аналитика закупок',
      en: 'Purchasing analytics',
      he: 'ניתוח רכש',
    },
    permissions: ['purchase_order.read', 'pricing.cost.read'],
  },
];
export function AnalyticsLinks({
  locale,
  permissions,
}: {
  locale: 'ru' | 'en' | 'he';
  permissions: string[];
}) {
  return (
    <nav className="flex flex-wrap gap-x-5 gap-y-2 text-sm text-accent">
      {analyticsLinks
        .filter((link) =>
          link.permissions.every((p) => permissions.includes(p)),
        )
        .map((link) => (
          <Link key={link.id} href={'/app/reports/analytics/' + link.id}>
            {link.label[locale]}
          </Link>
        ))}
    </nav>
  );
}
