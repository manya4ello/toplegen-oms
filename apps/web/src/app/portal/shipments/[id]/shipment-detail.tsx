'use client';

import Link from 'next/link';
import type { CSSProperties } from 'react';
import { Button } from '@/components/button';
import { Icon } from '@/components/icon';
import { useLocale } from '@/components/providers';
import styles from './shipment-detail.module.css';

export interface PortalShipmentDetailData {
  id: string;
  shipmentNo: string;
  status: string;
  etaDate: string | null;
  trackingRef: string | null;
  carrier: string | null;
  mode: string | null;
  fromLocation: string | null;
  toLocation: string | null;
  linkedOrderNo: string | null;
  linkedOrderId: string | null;
  receiverName?: string | null;
  canConfirmDelivery: boolean;
  dataState: 'available' | 'partial' | 'unavailable';
  source: 'shipment_ledger';
  sourceUpdatedAt: string;
  contents: Array<{
    productName: string;
    sku: string;
    quantity: number;
    uom: string;
  }>;
  events: Array<{
    label: string;
    hint: string | null;
    state: 'done' | 'active' | 'pending';
    tone: 'neutral' | 'info' | 'success' | 'attention';
  }>;
}

export function ShipmentDetail({ shipment }: { shipment: PortalShipmentDetailData }) {
  const { locale } = useLocale();

  const labels = {
    receiver: { en: 'Recipient', ru: 'Получатель', he: 'מקבל' }[locale],
    receiverUnknown: { en: 'Not specified', ru: 'Не указан', he: 'לא צוין' }[locale],
    backToShipments: { en: 'Shipments', ru: 'Отгрузки', he: 'משלוחים' }[locale],
    title: { en: 'Shipment', ru: 'Отгрузка', he: 'משלוח' }[locale],
    forOrder: { en: 'for Order', ru: 'к заказу', he: 'להזמנה' }[locale],
    statusLabel: { en: 'Status', ru: 'Статус', he: 'סטטוס' }[locale],
    carrierLabel: { en: 'Carrier', ru: 'Перевозчик', he: 'מוביל' }[locale],
    trackingLabel: { en: 'Tracking #', ru: 'Номер', he: 'מספר מעקב' }[locale],
    modeLabel: { en: 'Mode', ru: 'Транспорт', he: 'אופן' }[locale],
    trackingEvents: { en: 'Tracking events', ru: 'События отслеживания', he: 'אירועי מעקב' }[locale],
    contents: (n: number) => ({
      en: `Contents · ${n} line${n === 1 ? '' : 's'}`,
      ru: `Содержимое · ${n} ${declRu(n, 'позиция', 'позиции', 'позиций')}`,
      he: `תוכן · ${n} שורות`,
    }[locale]),
    deliveryDetails: { en: 'Delivery details', ru: 'Детали доставки', he: 'פרטי משלוח' }[locale],
    address: { en: 'Address', ru: 'Адрес', he: 'כתובת' }[locale],
    confirmDelivery: { en: 'Confirm delivery', ru: 'Подтвердить получение', he: 'אשר משלוח' }[locale],
    noEvents: { en: 'No events yet', ru: 'Событий пока нет', he: 'אין אירועים' }[locale],
    noContents: { en: 'No contents listed', ru: 'Содержимое не указано', he: 'אין תוכן' }[locale],
    live: { en: 'Live', ru: 'Сейчас', he: 'עכשיו' }[locale],
    fromAt: { en: 'From', ru: 'Откуда', he: 'מ' }[locale],
    toAt: { en: 'To', ru: 'Куда', he: 'אל' }[locale],
    eta: { en: 'ETA', ru: 'Прибытие', he: 'הגעה' }[locale],
    readOnly: {
      en: 'Shipment status is read-only here. Report delivery or discrepancies through the configured email or messenger channel.',
      ru: 'Статус отгрузки здесь доступен только для чтения. Сообщайте о получении или расхождениях через настроенную почту или мессенджер.',
      he: 'סטטוס המשלוח כאן הוא לקריאה בלבד. דווחו על קבלה או פערים דרך הדוא״ל או המסנג׳ר שהוגדרו.',
    }[locale],
    unavailable: {
      en: 'No ledger events have been recorded yet.',
      ru: 'События в журнале пока не зафиксированы.',
      he: 'עדיין לא נרשמו אירועים ביומן.',
    }[locale],
  };

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: 'var(--bg-canvas)' }}>
      {/* Page header */}
      <div style={{ padding: '20px 28px 12px' }}>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6, overflowWrap: 'anywhere' }}>
          <Link href="/portal/shipments" style={{ color: 'var(--accent)', textDecoration: 'none' }}>
            {labels.backToShipments}
          </Link>{' '}
          <span style={{ color: 'var(--text-4)' }}>/</span> {shipment.shipmentNo}
        </div>
        <div className={styles.header}>
          <div className={styles.heading}>
            <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, color: 'var(--text-1)' }}>
              {labels.title} {shipment.shipmentNo}
            </h1>
            <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 4 }}>
              {shipment.fromLocation ?? '—'} → {shipment.toLocation ?? '—'}
              {shipment.linkedOrderNo && (
                <>
                  {' · '}
                  {labels.forOrder}{' '}
                  <Link
                    href={shipment.linkedOrderId ? `/portal/orders/${shipment.linkedOrderId}` : '/portal/orders'}
                    style={{ color: 'var(--accent)', textDecoration: 'none' }}
                  >
                    {shipment.linkedOrderNo}
                  </Link>
                </>
              )}
            </div>
          </div>
          <div className={styles.readOnlyHint}>
            {labels.readOnly}
          </div>
        </div>
      </div>

      <div
        style={{
          padding: '4px 28px 28px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Map placeholder */}
          <Card padding={0} style={{ overflow: 'hidden' }}>
            <ShipmentMapPlaceholder
              from={shipment.fromLocation ?? '—'}
              to={shipment.toLocation ?? '—'}
              status={shipment.status}
              eta={shipment.etaDate}
            />
            <div
              style={{
                display: 'grid',
                gridTemplateColumns: 'repeat(4, 1fr)',
                padding: '14px 16px',
                gap: 12,
                borderTop: '1px solid var(--border-1)',
              }}
            >
              <KvCell label={labels.statusLabel} value={shipment.status.replace(/_/g, ' ')} mono={false} />
              <KvCell label={labels.carrierLabel} value={shipment.carrier ?? '—'} mono />
              <KvCell label={labels.trackingLabel} value={shipment.trackingRef ?? '—'} mono />
              <KvCell label={labels.modeLabel} value={shipment.mode ?? '—'} mono={false} />
            </div>
          </Card>

          {/* Timeline */}
          <Card>
            <CardHeader title={labels.trackingEvents} />
            {shipment.events.length === 0 ? (
              <div style={{ padding: '20px 0', textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
                {labels.noEvents}
              </div>
            ) : (
              <div style={{ position: 'relative', paddingInlineStart: 28 }}>
                <span
                  style={{
                    position: 'absolute',
                    insetInlineStart: 9,
                    top: 8,
                    bottom: 8,
                    width: 2,
                    background: 'var(--border-1)',
                  }}
                />
                {shipment.events.map((e, i) => (
                  <div
                    key={i}
                    style={{
                      display: 'flex',
                      gap: 14,
                      paddingBottom: i < shipment.events.length - 1 ? 14 : 0,
                      position: 'relative',
                    }}
                  >
                    <span
                      style={{
                        position: 'absolute',
                        insetInlineStart: -23,
                        top: 4,
                        width: 14,
                        height: 14,
                        borderRadius: 99,
                        background: e.state === 'active' ? 'var(--bg-surface)' : `var(--tone-${e.tone}-fg)`,
                        border: `2px solid var(--tone-${e.tone}-fg)`,
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                      }}
                    >
                      {e.state === 'active' && (
                        <span
                          style={{
                            width: 6,
                            height: 6,
                            borderRadius: 99,
                            background: `var(--tone-${e.tone}-fg)`,
                            animation: 'tlg-pulse 2s infinite',
                          }}
                        />
                      )}
                    </span>
                    <div style={{ flex: 1 }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 2 }}>
                        <span style={{ fontSize: 13, fontWeight: e.state === 'active' ? 600 : 500 }}>
                          {e.label}
                        </span>
                        {e.state === 'active' && (
                          <span
                            style={{
                              padding: '2px 6px',
                              borderRadius: 99,
                              background: `var(--tone-${e.tone}-bg)`,
                              color: `var(--tone-${e.tone}-fg)`,
                              border: `1px solid var(--tone-${e.tone}-bd)`,
                              fontSize: 10,
                              fontWeight: 500,
                            }}
                          >
                            {labels.live}
                          </span>
                        )}
                      </div>
                      {e.hint && (
                        <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{e.hint}</div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </Card>
        </div>

        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Contents */}
          <Card>
            <CardHeader title={labels.contents(shipment.contents.length)} />
            {shipment.contents.length === 0 ? (
              <div style={{ padding: '8px 0', color: 'var(--text-3)', fontSize: 12.5 }}>
                {labels.noContents}
              </div>
            ) : (
              shipment.contents.slice(0, 6).map((p, i, arr) => (
                <div
                  key={i}
                  style={{
                    display: 'flex',
                    gap: 10,
                    padding: '10px 0',
                    borderBottom: i < arr.length - 1 ? '1px solid var(--border-1)' : 'none',
                  }}
                >
                  <span
                    style={{
                      width: 36,
                      height: 36,
                      background: 'var(--bg-surface-2)',
                      borderRadius: 4,
                      border: '1px solid var(--border-1)',
                      flexShrink: 0,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      color: 'var(--text-4)',
                    }}
                  >
                    <Icon name="cube" size={14} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 500,
                        color: 'var(--text-1)',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {p.productName || '—'}
                    </div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                      {p.sku || '—'}
                    </div>
                  </div>
                  <span className="mono tnum" style={{ fontSize: 13, fontWeight: 600 }}>
                    {p.quantity} {p.uom}
                  </span>
                </div>
              ))
            )}
          </Card>

          {/* Delivery details — placeholder card; address fields not in DB yet */}
          <Card>
            <CardHeader title={labels.deliveryDetails} />
            <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 12.5 }}>
              <div>
                <KvLabel>{labels.fromAt}</KvLabel>
                <div style={{ color: 'var(--text-1)', marginTop: 2 }}>{shipment.fromLocation ?? '—'}</div>
              </div>
              <div style={{ height: 1, background: 'var(--border-1)' }} />
              <div>
                <KvLabel>{labels.toAt}</KvLabel>
                <div style={{ color: 'var(--text-1)', marginTop: 2 }}>{shipment.toLocation ?? '—'}</div>
              </div>
              <div data-testid="shipment-recipient">
                <KvLabel>{labels.receiver}</KvLabel>
                <div style={{ color: 'var(--text-1)', marginTop: 2, overflowWrap: 'anywhere' }}>{shipment.receiverName ?? labels.receiverUnknown}</div>
              </div>
              {shipment.etaDate && (
                <>
                  <div style={{ height: 1, background: 'var(--border-1)' }} />
                  <div>
                    <KvLabel>{labels.eta}</KvLabel>
                    <div style={{ color: 'var(--text-1)', marginTop: 2 }}>{shipment.etaDate}</div>
                  </div>
                </>
              )}
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function ShipmentMapPlaceholder({
  from,
  to,
  status,
  eta,
}: {
  from: string;
  to: string;
  status: string;
  eta: string | null;
}) {
  const inMotion = ['dispatched', 'in_transit', 'in_customs'].includes(status);
  const cursorPct = status === 'dispatched' ? 25 : status === 'in_transit' ? 60 : status === 'in_customs' ? 80 : 100;

  return (
    <div
      style={{
        height: 200,
        background:
          'repeating-linear-gradient(45deg, var(--bg-surface-2) 0 12px, var(--bg-surface) 12px 24px)',
        position: 'relative',
        display: 'flex',
        alignItems: 'center',
        padding: '0 60px',
      }}
    >
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
        <span
          style={{
            width: 12,
            height: 12,
            borderRadius: 99,
            background: 'var(--tone-success-fg)',
          }}
        />
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-1)' }}>{from}</span>
      </div>
      <div
        style={{
          flex: 1,
          height: 2,
          borderTop: '2px dashed var(--text-4)',
          position: 'relative',
          margin: '0 12px',
          marginBottom: 14,
        }}
      >
        {inMotion && (
          <div
            style={{
              position: 'absolute',
              insetInlineStart: `${cursorPct}%`,
              top: -16,
              transform: 'translateX(-50%)',
              display: 'flex',
              flexDirection: 'column',
              alignItems: 'center',
            }}
          >
            <span
              style={{
                background: 'var(--bg-surface)',
                border: '2px solid var(--tone-info-fg)',
                color: 'var(--tone-info-fg)',
                borderRadius: 99,
                width: 30,
                height: 30,
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'center',
                boxShadow: 'var(--shadow-2)',
              }}
            >
              <Icon name="cube" size={14} />
            </span>
          </div>
        )}
      </div>
      <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', gap: 4 }}>
        <span
          style={{
            width: 12,
            height: 12,
            borderRadius: 99,
            border: '2px solid var(--text-3)',
            background: 'var(--bg-surface)',
          }}
        />
        <span style={{ fontSize: 11, fontWeight: 600, color: 'var(--text-1)' }}>{to}</span>
        {eta && <span style={{ fontSize: 10, color: 'var(--text-3)' }}>ETA {eta}</span>}
      </div>
    </div>
  );
}

function Card({ children, padding = 16, style }: { children: React.ReactNode; padding?: number; style?: CSSProperties }) {
  return (
    <div
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 8,
        padding,
        ...style,
      }}
    >
      {children}
    </div>
  );
}

function CardHeader({ title }: { title: string }) {
  return (
    <div style={{ marginBottom: 12 }}>
      <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>{title}</div>
    </div>
  );
}

function KvCell({ label, value, mono }: { label: string; value: string; mono: boolean }) {
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
      <KvLabel>{label}</KvLabel>
      <span className={mono ? 'mono' : undefined} style={{ fontSize: 12.5, fontWeight: 500, color: 'var(--text-1)', textTransform: mono ? 'none' : 'capitalize' }}>
        {value}
      </span>
    </div>
  );
}

function KvLabel({ children }: { children: React.ReactNode }) {
  return (
    <span
      style={{
        fontSize: 10.5,
        color: 'var(--text-3)',
        textTransform: 'uppercase',
        letterSpacing: 0.5,
        fontWeight: 600,
      }}
    >
      {children}
    </span>
  );
}

function declRu(n: number, one: string, few: string, many: string): string {
  const rem10 = n % 10;
  const rem100 = n % 100;
  if (rem10 === 1 && rem100 !== 11) return one;
  if (rem10 >= 2 && rem10 <= 4 && (rem100 < 12 || rem100 > 14)) return few;
  return many;
}
