'use client';

import Link from 'next/link';
import type { CSSProperties } from 'react';
import { Button } from '@/components/button';
import { Avatar } from '@/components/avatar';
import { Icon, type IconName } from '@/components/icon';
import { OrderPipeline, type PipelineStepState } from '@/components/order-pipeline';
import { useLocale } from '@/components/providers';
import { formatPortalAmount as formatThousands } from '../../portal-money';
import styles from './order-detail.module.css';

export interface PortalOrderDetailData {
  id: string;
  orderNo: string;
  status: string;
  totalAmount: string;
  currencyCode: string;
  promisedDate: string;
  balanceSummary: string;
  nextAction: string;
  paymentTerms: string;
  incoterm: string;
  linkedQuotationNo: string;
  lines: Array<{
    lineNo: number;
    productName: string;
    sku: string;
    quantity: number;
    uom: string;
    unitPrice: string;
    lineTotal: string;
    status: string;
  }>;
  pipeline: Array<{
    key: string;
    label: string;
    state: PipelineStepState;
    hint: string | null;
  }>;
  paymentSummary: {
    state: 'available' | 'unavailable';
    source: 'finance_ledger' | null;
    total: string | null;
    paid: string | null;
    outstanding: string | null;
    overdueDays: number;
    dueDate: string | null;
    currencyCode: string;
    sourceUpdatedAt: string | null;
  };
  shipments: Array<{
    id: string;
    shipmentNo: string;
    status: string;
    etaDate: string | null;
    trackingRef: string | null;
    carrier: string | null;
    mode: string | null;
    fromLocation: string | null;
    toLocation: string | null;
  }>;
  documents: Array<{
    id: string;
    documentType: string;
    documentNo: string;
    title: string;
    status: string;
  }>;
  accountManager: {
    name: string | null;
    email: string | null;
    phone: string | null;
  };
}

interface OrderDetailProps {
  order: PortalOrderDetailData;
}

export function OrderDetail({ order }: OrderDetailProps) {
  const { locale } = useLocale();

  const labels = {
    backToOrders: { en: 'Orders', ru: 'Заказы', he: 'הזמנות' }[locale],
    placedOn: { en: 'Placed', ru: 'Создан', he: 'נפתח' }[locale],
    nLines: (n: number) => ({
      en: `${n} line${n === 1 ? '' : 's'}`,
      ru: `${n} ${declRu(n, 'позиция', 'позиции', 'позиций')}`,
      he: `${n} שורות`,
    }[locale]),
    paymentOverdue: { en: 'Payment overdue', ru: 'Платёж просрочен', he: 'תשלום באיחור' }[locale],
    messageManager: { en: 'Message manager', ru: 'Написать менеджеру', he: 'שלח הודעה' }[locale],
    downloadInvoice: { en: 'Download invoice', ru: 'Скачать счёт', he: 'הורד חשבונית' }[locale],
    payOutstanding: { en: 'Pay outstanding', ru: 'Оплатить', he: 'שלם' }[locale],
    orderLines: { en: 'Order lines', ru: 'Позиции', he: 'שורות הזמנה' }[locale],
    paymentTitle: { en: 'Payment', ru: 'Платёж', he: 'תשלום' }[locale],
    orderTotal: { en: 'Order total', ru: 'Итого', he: 'סה״כ' }[locale],
    paid: { en: 'Paid', ru: 'Оплачено', he: 'שולם' }[locale],
    outstanding: { en: 'Outstanding', ru: 'К оплате', he: 'יתרה לתשלום' }[locale],
    overdueDays: (d: number) => ({
      en: `Overdue ${d} day${d === 1 ? '' : 's'}`,
      ru: `Просрочено ${d} ${declRu(d, 'день', 'дня', 'дней')}`,
      he: `באיחור ${d} ימים`,
    }[locale]),
    documents: { en: 'Documents', ru: 'Документы', he: 'מסמכים' }[locale],
    contact: { en: 'Contact', ru: 'Контакт', he: 'איש קשר' }[locale],
    accountManager: { en: 'Account manager', ru: 'Ваш менеджер', he: 'מנהל החשבון' }[locale],
    shipments: { en: 'Shipments', ru: 'Отгрузки', he: 'משלוחים' }[locale],
    noShipments: { en: 'No shipments yet', ru: 'Отгрузок пока нет', he: 'אין משלוחים' }[locale],
    noDocuments: { en: 'No documents', ru: 'Документов нет', he: 'אין מסמכים' }[locale],
    track: { en: 'Track →', ru: 'Отследить →', he: 'מעקב →' }[locale],
    email: { en: 'Email', ru: 'Email', he: 'דוא״ל' }[locale],
    call: { en: 'Call', ru: 'Звонок', he: 'התקשר' }[locale],
    paymentTerms: { en: 'Payment terms', ru: 'Условия оплаты', he: 'תנאי תשלום' }[locale],
    incoterm: { en: 'Incoterms', ru: 'Условия поставки', he: 'תנאי הספקה' }[locale],
    promisedDate: { en: 'Promised', ru: 'Обещано', he: 'תאריך הבטחה' }[locale],
    paymentUnavailable: {
      en: 'Authoritative payment status is not available yet.',
      ru: 'Подтверждённый статус оплаты пока недоступен.',
      he: 'סטטוס תשלום מאומת עדיין אינו זמין.',
    }[locale],
    contactHint: {
      en: 'Use the configured email or messenger channel to contact your manager.',
      ru: 'Свяжитесь с менеджером через настроенную почту или мессенджер.',
      he: 'פנו למנהל דרך הדוא״ל או המסנג׳ר שהוגדרו.',
    }[locale],
  };

  const overdue = order.paymentSummary.overdueDays > 0;
  const totalLines = order.lines.length;
  const visibleLines = order.lines.slice(0, 5);
  const linesHiddenCount = totalLines - visibleLines.length;
  const stageLabels: Record<string, string> = {
    confirmed: { en: 'Confirmed', ru: 'Подтверждён', he: 'אושר' }[locale],
    sourcing: { en: 'Sourcing', ru: 'Закупка', he: 'רכש' }[locale],
    production: { en: 'In production', ru: 'В производстве', he: 'בייצור' }[locale],
    shipped: { en: 'Shipped', ru: 'Отправлен', he: 'נשלח' }[locale],
    delivered: { en: 'Delivered', ru: 'Доставлен', he: 'נמסר' }[locale],
    paid: { en: 'Paid', ru: 'Оплачен', he: 'שולם' }[locale],
  };
  const pipelineLabel = { en: 'Order stages', ru: 'Этапы заказа', he: 'שלבי ההזמנה' }[locale];
  const localizedPipeline = order.pipeline.map(step => ({
    ...step,
    label: stageLabels[step.key] ?? step.label,
    hint: step.hint?.startsWith('ETA ')
      ? `${{ en: 'ETA', ru: 'Ожидается', he: 'מועד משוער' }[locale]} ${step.hint.slice(4)}`
      : step.hint,
  }));

  return (
    <div style={{ flex: 1, minWidth: 0, overflowY: 'auto', background: 'var(--bg-canvas)' }}>
      {/* Header */}
      <div
        style={{
          padding: '20px 28px 16px',
          background: 'var(--bg-surface)',
          borderBottom: '1px solid var(--border-1)',
        }}
      >
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6, overflowWrap: 'anywhere' }}>
          <Link href="/portal/orders" style={{ color: 'var(--accent)', textDecoration: 'none' }}>
            {labels.backToOrders}
          </Link>{' '}
          <span style={{ color: 'var(--text-4)' }}>/</span> {order.orderNo}
        </div>
        <div className={styles.header}>
          <div style={{ flex: 1, minWidth: 0, overflowWrap: 'anywhere' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4, flexWrap: 'wrap' }}>
              <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, color: 'var(--text-1)' }}>
                {order.orderNo}
              </h1>
              <StatusPill tone={ORDER_STATUS_TONES[order.status] ?? 'neutral'}>
                {order.status.replace(/_/g, ' ')}
              </StatusPill>
              {overdue && (
                <StatusPill tone="critical" dot={false}>
                  <Icon name="alert" size={11} />
                  &nbsp;{labels.paymentOverdue}
                </StatusPill>
              )}
            </div>
            <div style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
              {labels.placedOn} {order.promisedDate} · {labels.nLines(totalLines)} ·{' '}
              <span className="mono tnum">
                {order.currencyCode} {formatThousands(order.totalAmount)}
              </span>
            </div>
          </div>
          <div className={styles.contactHint}>
            {labels.contactHint}
          </div>
        </div>

        {localizedPipeline.length > 0 && (
          <div className={styles.pipelineScroll} role="region" aria-label={pipelineLabel} tabIndex={0}>
            <div className={styles.pipelineInner}><OrderPipeline steps={localizedPipeline} /></div>
          </div>
        )}
      </div>

      {/* Body */}
      <div
        style={{
          padding: '20px clamp(16px, 4vw, 28px) 28px',
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))',
          gap: 16,
        }}
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Lines card */}
          <Card padding={0}>
            <div
              style={{
                padding: '14px 16px',
                display: 'flex',
                alignItems: 'center',
                borderBottom: '1px solid var(--border-1)',
              }}
            >
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>
                  {labels.orderLines} · {totalLines}
                </div>
                {order.nextAction && (
                  <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{order.nextAction}</div>
                )}
              </div>
            </div>
            {totalLines === 0 ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
                {labels.noShipments}
              </div>
            ) : (
              <>
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: '40px minmax(0, 1.8fr) 110px 60px 90px 110px',
                    fontSize: 11,
                    color: 'var(--text-3)',
                    textTransform: 'uppercase',
                    letterSpacing: 0.5,
                    fontWeight: 600,
                    padding: '10px 16px',
                    borderBottom: '1px solid var(--border-1)',
                    background: 'var(--bg-surface-2)',
                  }}
                >
                  <span>#</span>
                  <span>Product</span>
                  <span>SKU</span>
                  <span style={{ textAlign: 'right' }}>Qty</span>
                  <span style={{ textAlign: 'right' }}>Unit</span>
                  <span style={{ textAlign: 'right' }}>Net</span>
                </div>
                {visibleLines.map((l, i) => (
                  <div
                    key={l.lineNo}
                    style={{
                      display: 'grid',
                      gridTemplateColumns: '40px minmax(0, 1.8fr) 110px 60px 90px 110px',
                      alignItems: 'center',
                      padding: '10px 16px',
                      borderBottom: i < visibleLines.length - 1 ? '1px solid var(--border-1)' : 'none',
                      fontSize: 12.5,
                    }}
                  >
                    <span className="mono" style={{ color: 'var(--text-3)' }}>
                      {l.lineNo}
                    </span>
                    <span
                      style={{
                        color: 'var(--text-1)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                        paddingInlineEnd: 12,
                      }}
                    >
                      {l.productName}
                    </span>
                    <span className="mono" style={{ fontSize: 11.5, color: 'var(--text-2)' }}>
                      {l.sku || '—'}
                    </span>
                    <span className="mono tnum" style={{ textAlign: 'right' }}>
                      {l.quantity} {l.uom}
                    </span>
                    <span
                      className="mono tnum"
                      style={{ textAlign: 'right', color: 'var(--text-2)' }}
                    >
                      {l.unitPrice}
                    </span>
                    <span className="mono tnum" style={{ textAlign: 'right', fontWeight: 600 }}>
                      {l.lineTotal}
                    </span>
                  </div>
                ))}
                <div
                  style={{
                    padding: '12px 16px',
                    display: 'flex',
                    alignItems: 'center',
                    gap: 18,
                    borderTop: '1px solid var(--border-1)',
                    background: 'var(--bg-surface-2)',
                  }}
                >
                  {linesHiddenCount > 0 && (
                    <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                      Showing {visibleLines.length} of {totalLines}
                    </span>
                  )}
                  <span style={{ flex: 1 }} />
                  <span style={{ fontSize: 12.5, fontWeight: 600 }}>
                    {labels.orderTotal}
                  </span>
                  <span className="mono tnum" style={{ fontSize: 14, fontWeight: 700 }}>
                    {order.currencyCode} {formatThousands(order.totalAmount)}
                  </span>
                </div>
              </>
            )}
          </Card>

          {/* Shipments card */}
          <Card padding={0}>
            <div
              style={{
                padding: '14px 16px',
                borderBottom: '1px solid var(--border-1)',
                display: 'flex',
                alignItems: 'center',
              }}
            >
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>
                  {labels.shipments} · {order.shipments.length}
                </div>
              </div>
            </div>
            {order.shipments.length === 0 ? (
              <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
                {labels.noShipments}
              </div>
            ) : (
              order.shipments.map((s, i) => (
                <div
                  key={s.id}
                  style={{
                    padding: '14px 16px',
                    borderBottom: i < order.shipments.length - 1 ? '1px solid var(--border-1)' : 'none',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 8 }}>
                    <span className="mono" style={{ fontSize: 12, fontWeight: 600 }}>
                      {s.shipmentNo}
                    </span>
                    <span
                      style={{
                        fontSize: 12.5,
                        color: 'var(--text-2)',
                        flex: 1,
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {s.fromLocation ?? '—'} → {s.toLocation ?? '—'}
                    </span>
                    <StatusPill tone={SHIPMENT_STATUS_TONES[s.status] ?? 'neutral'} size="sm">
                      {s.status.replace(/_/g, ' ')}
                    </StatusPill>
                    {s.etaDate && (
                      <span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                        ETA {s.etaDate}
                      </span>
                    )}
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                    {s.carrier && (
                      <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
                        {s.carrier}
                        {s.trackingRef && ` · ${s.trackingRef}`}
                      </span>
                    )}
                    <span style={{ flex: 1 }} />
                    <Link
                      href={`/portal/shipments/${s.id}`}
                      style={{ fontSize: 12, color: 'var(--accent)', textDecoration: 'none' }}
                    >
                      {labels.track}
                    </Link>
                  </div>
                </div>
              ))
            )}
          </Card>
        </div>

        {/* Sidebar */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          {/* Payment */}
          <Card>
            <CardHeader title={labels.paymentTitle} />
            {order.paymentSummary.state === 'unavailable' ? (
              <div style={{ padding: '8px 10px', borderRadius: 6, background: 'var(--tone-attention-bg)', border: '1px solid var(--tone-attention-bd)', color: 'var(--tone-attention-fg)', fontSize: 12.5 }}>
                {labels.paymentUnavailable}
              </div>
            ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12.5 }}>
              <KvRow
                k={labels.orderTotal}
                v={
                  <span className="mono tnum" style={{ color: 'var(--text-1)' }}>
                    {order.paymentSummary.currencyCode} {formatThousands(order.paymentSummary.total ?? '0')}
                  </span>
                }
              />
              {Number(order.paymentSummary.paid ?? 0) > 0 && (
                <KvRow
                  k={labels.paid}
                  v={
                    <span className="mono tnum" style={{ color: 'var(--tone-success-fg)' }}>
                      −{order.paymentSummary.currencyCode} {formatThousands(order.paymentSummary.paid ?? '0')}
                    </span>
                  }
                />
              )}
              <div style={{ height: 1, background: 'var(--border-1)', margin: '4px 0' }} />
              <KvRow
                k={<span style={{ fontWeight: 600 }}>{labels.outstanding}</span>}
                v={
                  <span
                    className="mono tnum"
                    style={{
                      fontWeight: 700,
                      fontSize: 14,
                      color:
                        Number(order.paymentSummary.outstanding ?? 0) > 0
                          ? 'var(--tone-critical-fg)'
                          : 'var(--text-1)',
                    }}
                  >
                    {order.paymentSummary.currencyCode} {formatThousands(order.paymentSummary.outstanding ?? '0')}
                  </span>
                }
              />
              {overdue && (
                <div
                  style={{
                    marginTop: 4,
                    padding: '8px 10px',
                    background: 'var(--tone-critical-bg)',
                    color: 'var(--tone-critical-fg)',
                    borderRadius: 4,
                    fontSize: 11.5,
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                  }}
                >
                  <Icon name="alert" size={12} />
                  {labels.overdueDays(order.paymentSummary.overdueDays)}
                </div>
              )}
              {order.paymentTerms && (
                <KvRow
                  k={<span style={{ color: 'var(--text-3)' }}>{labels.paymentTerms}</span>}
                  v={<span style={{ color: 'var(--text-2)' }}>{order.paymentTerms}</span>}
                />
              )}
              {order.incoterm && (
                <KvRow
                  k={<span style={{ color: 'var(--text-3)' }}>{labels.incoterm}</span>}
                  v={<span style={{ color: 'var(--text-2)' }}>{order.incoterm}</span>}
                />
              )}
            </div>
            )}
          </Card>

          {/* Documents */}
          <Card>
            <CardHeader title={labels.documents} />
            {order.documents.length === 0 ? (
              <div style={{ padding: '8px 0', color: 'var(--text-3)', fontSize: 12.5 }}>
                {labels.noDocuments}
              </div>
            ) : (
              order.documents.map((d, i) => (
                <div
                  key={d.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 0',
                    borderBottom:
                      i < order.documents.length - 1 ? '1px solid var(--border-1)' : 'none',
                    fontSize: 12.5,
                  }}
                >
                  <Icon
                    name={documentIcon(d.documentType)}
                    size={14}
                    style={{ color: 'var(--text-3)' }}
                  />
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        color: 'var(--text-1)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {d.title || d.documentType}
                    </div>
                    <div style={{ fontSize: 10.5, color: 'var(--text-3)' }}>
                      <span className="mono">{d.documentNo}</span>
                    </div>
                  </div>
                  <Icon name="export" size={13} style={{ color: 'var(--text-3)' }} />
                </div>
              ))
            )}
          </Card>

          {/* Contact */}
          <Card>
            <CardHeader title={labels.contact} />
            <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 10 }}>
              <Avatar name={order.accountManager.name ?? '—'} size="md" />
              <div style={{ flex: 1, minWidth: 0 }}>
                <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-1)' }}>
                  {order.accountManager.name ?? { en: 'Not assigned', ru: 'Не назначен', he: 'לא הוקצה' }[locale]}
                </div>
                <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{labels.accountManager}</div>
              </div>
            </div>
            <div style={{ display: 'flex', gap: 6 }}>
              <Button
                size="sm"
                leftIcon={<Icon name="mail" size={13} />}
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={!order.accountManager.email}
                onClick={() => { if (order.accountManager.email) window.location.href = `mailto:${order.accountManager.email}`; }}
              >
                {labels.email}
              </Button>
              <Button
                size="sm"
                leftIcon={<Icon name="phone" size={13} />}
                style={{ flex: 1, justifyContent: 'center' }}
                disabled={!order.accountManager.phone}
              >
                {labels.call}
              </Button>
            </div>
          </Card>
        </div>
      </div>
    </div>
  );
}

function KvRow({ k, v }: { k: React.ReactNode; v: React.ReactNode }) {
  return (
    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
      <span style={{ color: 'var(--text-3)' }}>{k}</span>
      <span>{v}</span>
    </div>
  );
}

function StatusPill({
  tone,
  size = 'md',
  dot = true,
  children,
}: {
  tone: 'neutral' | 'info' | 'success' | 'attention' | 'warning' | 'critical' | 'purple';
  size?: 'sm' | 'md';
  dot?: boolean;
  children: React.ReactNode;
}) {
  const sz = size === 'sm' ? { h: 20, px: 8, f: 11 } : { h: 22, px: 9, f: 12 };
  return (
    <span
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 6,
        height: sz.h,
        padding: `0 ${sz.px}px`,
        borderRadius: 999,
        fontSize: sz.f,
        fontWeight: 500,
        background: `var(--tone-${tone}-bg)`,
        color: `var(--tone-${tone}-fg)`,
        border: `1px solid var(--tone-${tone}-bd)`,
        whiteSpace: 'nowrap',
        textTransform: 'capitalize',
      }}
    >
      {dot && (
        <span
          style={{
            width: 6,
            height: 6,
            borderRadius: 999,
            background: `var(--tone-${tone}-fg)`,
          }}
        />
      )}
      {children}
    </span>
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

function documentIcon(type: string): IconName {
  if (type === 'invoice') return 'invoice';
  if (type === 'packing_list') return 'doc';
  return 'doc';
}

function declRu(n: number, one: string, few: string, many: string): string {
  const rem10 = n % 10;
  const rem100 = n % 100;
  if (rem10 === 1 && rem100 !== 11) return one;
  if (rem10 >= 2 && rem10 <= 4 && (rem100 < 12 || rem100 > 14)) return few;
  return many;
}

const ORDER_STATUS_TONES: Record<string, 'neutral' | 'info' | 'success' | 'attention' | 'critical'> = {
  confirmed: 'success',
  in_progress: 'info',
  partially_shipped: 'info',
  shipped: 'info',
  delivered: 'success',
  closed: 'neutral',
  cancelled: 'critical',
  draft: 'neutral',
};

const SHIPMENT_STATUS_TONES: Record<string, 'neutral' | 'info' | 'success' | 'attention' | 'critical'> = {
  packed: 'attention',
  dispatched: 'info',
  in_transit: 'info',
  in_customs: 'attention',
  delivered_to_customer: 'success',
  cancelled: 'critical',
};
