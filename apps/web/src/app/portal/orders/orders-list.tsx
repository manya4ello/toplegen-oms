'use client';

import Link from 'next/link';
import type { PortalOrder } from '@/lib/domain';
import { Icon } from '@/components/icon';
import { useLocale } from '@/components/providers';
import { formatPortalAmount as formatThousands } from '../portal-money';

interface OrdersListProps {
  items: PortalOrder[];
  canPlaceOrders: boolean;
}
const STATUS_TONES: Record<string, 'neutral' | 'info' | 'success' | 'attention' | 'critical'> = {
  draft: 'neutral',
  confirmed: 'success',
  in_progress: 'info',
  partially_shipped: 'info',
  shipped: 'info',
  delivered: 'success',
  closed: 'neutral',
  cancelled: 'critical',
};

export function OrdersList({ items, canPlaceOrders }: OrdersListProps) {
  const { locale } = useLocale();

  const labels = {
    title: { en: 'Orders', ru: 'Заказы', he: 'הזמנות' }[locale],
    subtitle: {
      en: 'Confirmed orders. New orders are created automatically when you accept a quotation.',
      ru: 'Подтверждённые заказы. Новые создаются автоматически после принятия котировки.',
      he: 'הזמנות מאושרות. הזמנות חדשות נוצרות אוטומטית עם אישור הצעת מחיר.',
    }[locale],
    breadcrumb: { en: 'Orders', ru: 'Заказы', he: 'הזמנות' }[locale],
    emptyTitle: {
      en: 'No orders yet',
      ru: 'Заказов пока нет',
      he: 'אין הזמנות',
    }[locale],
    emptyHint: {
      en: 'Orders appear here once you accept a quotation. To place a new order — send a request (RFQ).',
      ru: 'Заказы появляются здесь после принятия котировки. Чтобы оформить заказ — отправьте запрос.',
      he: 'הזמנות מופיעות כאן לאחר אישור הצעת מחיר. כדי לבצע הזמנה חדשה — שלח בקשה.',
    }[locale],
    sendRfq: {
      en: 'Send a new RFQ →',
      ru: 'Отправить новый запрос →',
      he: 'שלח בקשה →',
    }[locale],
    contactManager: {
      en: 'Or ask your account manager to create an order on your behalf.',
      ru: 'Или попросите вашего менеджера оформить заказ от вашего имени.',
      he: 'או בקש ממנהל החשבון לבצע עבורך.',
    }[locale],
    due: { en: 'Due', ru: 'Срок', he: 'תאריך' }[locale],
  };

  const isEmpty = items.length === 0;

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: 'var(--bg-canvas)' }}>
      <div style={{ padding: '20px 28px 12px' }}>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6 }}>
          {labels.breadcrumb}
        </div>
        <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, color: 'var(--text-1)' }}>
          {labels.title}
        </h1>
        <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 4 }}>{labels.subtitle}</div>
      </div>

      <div style={{ padding: '14px 28px 28px' }}>
        {isEmpty ? (
          <div
            style={{
              padding: '40px 24px',
              textAlign: 'center',
              border: '1px dashed var(--border-2)',
              borderRadius: 12,
              background: 'var(--bg-surface)',
            }}
          >
            <div style={{ fontSize: 16, fontWeight: 600, color: 'var(--text-1)', marginBottom: 8 }}>
              {labels.emptyTitle}
            </div>
            <p style={{ fontSize: 13, color: 'var(--text-3)', margin: 0, maxWidth: 420, marginInline: 'auto' }}>
              {labels.emptyHint}
            </p>
            {canPlaceOrders && (
              <Link
                href="/portal/rfqs/new"
                style={{
                  marginTop: 14,
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 4,
                  fontSize: 13,
                  color: 'var(--accent)',
                  textDecoration: 'none',
                  fontWeight: 500,
                }}
              >
                {labels.sendRfq}
              </Link>
            )}
            {!canPlaceOrders && (
              <p style={{ marginTop: 14, fontSize: 12, color: 'var(--text-3)' }}>
                {labels.contactManager}
              </p>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {items.map((o) => (
              <Link
                key={o.id}
                href={`/portal/orders/${o.id}`}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 12,
                  padding: '12px 16px',
                  background: 'var(--bg-surface)',
                  border: '1px solid var(--border-1)',
                  borderRadius: 8,
                  textDecoration: 'none',
                  color: 'inherit',
                }}
              >
                <span
                  className="mono"
                  style={{
                    fontSize: 12,
                    fontWeight: 600,
                    color: 'var(--text-1)',
                    minWidth: 110,
                  }}
                >
                  {o.orderNo}
                </span>
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div
                    className="mono tnum"
                    style={{
                      fontSize: 13,
                      fontWeight: 500,
                      color: 'var(--text-1)',
                    }}
                  >
                    {o.currencyCode} {formatThousands(o.totalAmount)}
                  </div>
                  <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                    {labels.due} {o.promisedDate || '—'}
                    {o.nextAction ? ` · ${o.nextAction}` : ''}
                  </div>
                </div>
                <StatusBadge status={o.status} />
                <Icon name="chevronRight" size={14} style={{ color: 'var(--text-4)' }} />
              </Link>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone = STATUS_TONES[status] ?? 'neutral';
  return (
    <span
      style={{
        padding: '2px 8px',
        borderRadius: 99,
        background: `var(--tone-${tone}-bg)`,
        color: `var(--tone-${tone}-fg)`,
        border: `1px solid var(--tone-${tone}-bd)`,
        fontSize: 11,
        fontWeight: 500,
        textTransform: 'capitalize',
        whiteSpace: 'nowrap',
      }}
    >
      {status.replace(/_/g, ' ')}
    </span>
  );
}
