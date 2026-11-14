'use client';

import Link from 'next/link';
import type { PortalShipment } from '@/lib/domain';
import { Icon } from '@/components/icon';
import { useLocale } from '@/components/providers';

const STATUS_TONES: Record<string, 'neutral' | 'info' | 'success' | 'attention' | 'critical'> = {
  packed: 'attention',
  dispatched: 'info',
  in_transit: 'info',
  in_customs: 'attention',
  delivered_to_customer: 'success',
  cancelled: 'critical',
};

export function ShipmentsList({ items }: { items: PortalShipment[] }) {
  const { locale } = useLocale();

  const labels = {
    breadcrumb: { en: 'Shipments', ru: 'Отгрузки', he: 'משלוחים' }[locale],
    title: { en: 'Shipments', ru: 'Отгрузки', he: 'משלוחים' }[locale],
    subtitle: {
      en: 'In-flight and completed deliveries from your supplier.',
      ru: 'Активные и завершённые поставки от поставщика.',
      he: 'משלוחים פעילים והושלמו.',
    }[locale],
    empty: {
      en: 'No shipments yet.',
      ru: 'Отгрузок пока нет.',
      he: 'אין משלוחים עדיין.',
    }[locale],
    eta: { en: 'ETA', ru: 'Прибытие', he: 'הגעה' }[locale],
  };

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
        {items.length === 0 ? (
          <div
            style={{
              padding: '40px 24px',
              textAlign: 'center',
              border: '1px dashed var(--border-2)',
              borderRadius: 12,
              background: 'var(--bg-surface)',
            }}
          >
            <p style={{ fontSize: 13, color: 'var(--text-3)', margin: 0 }}>{labels.empty}</p>
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {items.map((s) => {
              const tone = STATUS_TONES[s.status] ?? 'neutral';
              return (
                <Link
                  key={s.id}
                  href={`/portal/shipments/${s.id}`}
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
                    {s.shipmentNo}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 13,
                        color: 'var(--text-1)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {s.fromLocation ?? '—'} → {s.toLocation ?? '—'}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
                      {s.carrier ?? '—'}
                      {s.trackingRef ? ` · ${s.trackingRef}` : ''}
                    </div>
                  </div>
                  {s.etaDate && (
                    <span style={{ fontSize: 11.5, color: 'var(--text-3)', whiteSpace: 'nowrap' }}>
                      {labels.eta} {s.etaDate}
                    </span>
                  )}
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
                    {s.status.replace(/_/g, ' ')}
                  </span>
                  <Icon name="chevronRight" size={14} style={{ color: 'var(--text-4)' }} />
                </Link>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}
