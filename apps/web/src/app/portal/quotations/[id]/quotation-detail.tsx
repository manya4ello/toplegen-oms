'use client';

import Link from 'next/link';
import { ParticipantsSummary } from '@/components/transaction-participants';
import type { TransactionParticipants } from '@/lib/transaction-participants';
import type { CSSProperties } from 'react';
import { Icon } from '@/components/icon';
import { useLocale } from '@/components/providers';
import { formatPortalAmount as formatThousands } from '../../portal-money';
import { QuotationActions } from './quotation-actions';
import { portalQuotationHeadline } from './quotation-totals';
import styles from './quotation-detail.module.css';

export interface PortalQuotationDetailData {
  id: string;
  revisionId?: string;
  revisionNo?: number;
  revisionSnapshotHash?: string;
  participants?: TransactionParticipants | null;
  quotationNo: string;
  status: string;
  currencyCode: string;
  totalAmount: string;
  /** FEAT-141: the sum of the lines, before tax. Same value as totalAmount. */
  subtotal?: string;
  /**
   * The tax position, or null when none was established for this revision.
   * Null is not "no tax": it means we cannot say, so no payable total is shown.
   */
  vat?: { basis: string; label: string; ratePct: number } | null;
  vatAmount?: string | null;
  grandTotal?: string | null;
  validUntil: string;
  responsibleUser: string;
  customerMessage: string | null;
  createdAt: string;
  incoterm: string;
  paymentTerms: string;
  lines: Array<{
    requestedText: string;
    quantity: number;
    uom: string;
    unitPrice: string;
    lineTotal: string;
  }>;
  notOfferedLines?: Array<{ requestedText: string; reason: string }>;
  canAct: boolean;
}

export function QuotationDetail({ quotation }: { quotation: PortalQuotationDetailData }) {
  const { locale } = useLocale();

  // FEAT-141: only state a payable total when the tax position is known. With
  // no position, the number is the subtotal and is labelled as one — calling a
  // pre-tax amount "Total" understates what the customer is accepting.
  const headline = portalQuotationHeadline(quotation);

  const labels = {
    backToQuotations: { en: 'Quotations', ru: 'Котировки', he: 'הצעות' }[locale],
    title: { en: 'Quotation', ru: 'Котировка', he: 'הצעה' }[locale],
    total: { en: 'Total', ru: 'Итого', he: 'סה״כ' }[locale],
    subtotal: { en: 'Subtotal, excl. VAT', ru: 'Сумма без НДС', he: 'סכום ללא מע״מ' }[locale],
    vat: (ratePct: number) => ({
      en: `VAT ${ratePct}%`,
      ru: `НДС ${ratePct}%`,
      he: `מע״מ ${ratePct}%`,
    }[locale]),
    payable: { en: 'Total due', ru: 'Итого к оплате', he: 'סה״כ לתשלום' }[locale],
    validUntil: { en: 'Valid until', ru: 'Действует до', he: 'בתוקף עד' }[locale],
    nLines: (n: number) => ({
      en: `${n} line${n === 1 ? '' : 's'}`,
      ru: `${n} ${declRu(n, 'позиция', 'позиции', 'позиций')}`,
      he: `${n} שורות`,
    }[locale]),
    manager: { en: 'Manager', ru: 'Менеджер', he: 'מנהל' }[locale],
    incoterm: { en: 'Incoterms', ru: 'Условия поставки', he: 'תנאי הספקה' }[locale],
    paymentTerms: { en: 'Payment terms', ru: 'Условия оплаты', he: 'תנאי תשלום' }[locale],
    items: { en: 'Items', ru: 'Позиции', he: 'פריטים' }[locale],
    notOffered: { en: 'Items not offered', ru: 'Позиции, которые не предлагаем', he: 'פריטים שאינם מוצעים' }[locale],
    reason: { en: 'Reason', ru: 'Причина', he: 'סיבה' }[locale],
    pricedLines: { en: 'Priced items', ru: 'Позиции с ценами', he: 'פריטים מתומחרים' }[locale],
    description: { en: 'Description', ru: 'Описание', he: 'תיאור' }[locale],
    quantity: { en: 'Qty', ru: 'Кол-во', he: 'כמות' }[locale],
    unitPrice: { en: 'Unit', ru: 'Цена', he: 'מחיר יחידה' }[locale],
    yourMessage: { en: 'Your message', ru: 'Ваше сообщение', he: 'הודעתך' }[locale],
    statusAccepted: {
      en: 'You accepted this quotation. A sales order has been created.',
      ru: 'Вы приняли эту котировку. Создан заказ.',
      he: 'אישרת את ההצעה. נוצרה הזמנה.',
    }[locale],
    statusDeclined: {
      en: 'You declined this quotation.',
      ru: 'Вы отклонили эту котировку.',
      he: 'דחית את ההצעה.',
    }[locale],
    statusExpired: {
      en: 'This quotation has expired.',
      ru: 'Срок действия истёк.',
      he: 'תוקף ההצעה פג.',
    }[locale],
    expiringIn: (d: number) => ({
      en: `Expires in ${d} day${d === 1 ? '' : 's'}`,
      ru: `Истекает через ${d} ${declRu(d, 'день', 'дня', 'дней')}`,
      he: `פג בעוד ${d} ימים`,
    }[locale]),
  };

  let validHint: { tone: 'critical' | 'attention'; text: string } | null = null;
  if (quotation.canAct && quotation.validUntil) {
    const validDate = new Date(quotation.validUntil);
    if (!isNaN(validDate.getTime())) {
      const days = Math.ceil((validDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
      if (days <= 1) validHint = { tone: 'critical', text: labels.expiringIn(Math.max(0, days)) };
      else if (days <= 7) validHint = { tone: 'attention', text: labels.expiringIn(days) };
    }
  }

  const tone = statusToTone(quotation.status);
  const totalLines = quotation.lines.length;

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: 'var(--bg-canvas)' }}>
      {/* Header */}
      <div style={{ padding: '20px 28px 12px' }}>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6 }}>
          <Link
            href="/portal/quotations"
            style={{ color: 'var(--accent)', textDecoration: 'none' }}
          >
            {labels.backToQuotations}
          </Link>{' '}
          <span style={{ color: 'var(--text-4)' }}>/</span> {quotation.quotationNo}
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16, flexWrap: 'wrap' }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 12, marginBottom: 4, flexWrap: 'wrap' }}>
              <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, color: 'var(--text-1)' }}>
                {labels.title} {quotation.quotationNo}
              </h1>
              <Pill tone={tone}>{quotation.status.replace(/_/g, ' ')}</Pill>
              {validHint && <Pill tone={validHint.tone}>{validHint.text}</Pill>}
            </div>
            <div style={{ fontSize: 13, color: 'var(--text-3)' }}>
              {labels.nLines(totalLines)}
              {quotation.responsibleUser && ` · ${labels.manager}: ${quotation.responsibleUser}`}
            </div>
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
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
          {/* Hero summary */}
          <Card>
            <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12 }}>
              <div>
                <div style={{ fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600 }}>
                  {headline.kind === 'payable' ? labels.payable : labels.subtotal}
                </div>
                <div className="mono tnum" style={{ fontSize: 32, fontWeight: 700, color: 'var(--text-1)', marginTop: 4 }}>
                  {quotation.currencyCode} {formatThousands(headline.amount)}
                </div>
                {headline.kind === 'payable' && (
                  <div style={{ fontSize: 12.5, color: 'var(--text-3)', marginTop: 4 }}>
                    {labels.subtotal} {quotation.currencyCode}{' '}
                    {formatThousands(headline.subtotal)}
                    {' · '}
                    {labels.vat(headline.vatRatePct)} {quotation.currencyCode}{' '}
                    {formatThousands(headline.vatAmount)}
                  </div>
                )}
              </div>
              <div style={{ textAlign: 'end', minWidth: 160 }}>
                <div style={{ fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600 }}>
                  {labels.validUntil}
                </div>
                <div style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)', marginTop: 4 }}>
                  {quotation.validUntil || '—'}
                </div>
              </div>
            </div>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 12, marginTop: 18 }}>
              {quotation.incoterm && (
                <KvCell label={labels.incoterm} value={quotation.incoterm} />
              )}
              {quotation.paymentTerms && (
                <KvCell label={labels.paymentTerms} value={quotation.paymentTerms} />
              )}
            </div>
          </Card>

          {/* Lines */}
          {totalLines > 0 && (
            <Card padding={0}>
              <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-1)' }}>
                <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>
                  {labels.items} · {totalLines}
                </div>
              </div>
              <div className={styles.linesScroller} role="region" aria-label={labels.pricedLines} tabIndex={0}>
              <div className={styles.linesContent}>
              <div
                style={{
                  display: 'grid',
                  gridTemplateColumns: 'minmax(220px, 2fr) 80px 100px 110px',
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
                <span>{labels.description}</span>
                <span style={{ textAlign: 'end' }}>{labels.quantity}</span>
                <span style={{ textAlign: 'end' }}>{labels.unitPrice}</span>
                <span style={{ textAlign: 'end' }}>{labels.total}</span>
              </div>
              {quotation.lines.map((l, i) => (
                <div
                  key={i}
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'minmax(220px, 2fr) 80px 100px 110px',
                    alignItems: 'center',
                    padding: '10px 16px',
                    borderBottom: i < quotation.lines.length - 1 ? '1px solid var(--border-1)' : 'none',
                    fontSize: 12.5,
                  }}
                >
                  <span style={{ color: 'var(--text-1)', overflowWrap: 'anywhere', paddingInlineEnd: 12 }}>
                    {l.requestedText}
                  </span>
                  <span className="mono tnum" style={{ textAlign: 'right' }}>
                    {l.quantity} {l.uom}
                  </span>
                  <span className="mono tnum" style={{ textAlign: 'right', color: 'var(--text-2)' }}>
                    {l.unitPrice}
                  </span>
                  <span className="mono tnum" style={{ textAlign: 'right', fontWeight: 600 }}>
                    {l.lineTotal}
                  </span>
                </div>
              ))}
              </div>
              </div>
              {(quotation.notOfferedLines?.length ?? 0) > 0 && (
                <div style={{ borderTop: '1px solid var(--border-1)', padding: '14px 16px' }}>
                  <p style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text-1)', marginBottom: 8 }}>
                    {labels.notOffered}
                  </p>
                  <ul style={{ display: 'grid', gap: 8, minWidth: 0 }}>
                    {quotation.notOfferedLines!.map((line, index) => (
                      <li key={`${line.requestedText}-${index}`} style={{ overflowWrap: 'anywhere', fontSize: 12.5 }}>
                        <span style={{ color: 'var(--text-1)', fontWeight: 600 }}>{line.requestedText}</span>
                        <span style={{ color: 'var(--text-2)' }}> · {labels.reason}: {line.reason}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
              <div
                style={{
                  padding: '12px 16px',
                  display: 'flex',
                  justifyContent: 'flex-end',
                  alignItems: 'baseline',
                  gap: 16,
                  borderTop: '1px solid var(--border-1)',
                  background: 'var(--bg-surface-2)',
                }}
              >
                <span style={{ fontSize: 12.5, color: 'var(--text-3)' }}>
                  {headline.kind === 'payable' ? labels.payable : labels.subtotal}
                </span>
                <span className="mono tnum" style={{ fontSize: 14, fontWeight: 700, color: 'var(--text-1)' }}>
                  {quotation.currencyCode} {formatThousands(headline.amount)}
                </span>
              </div>
            </Card>
          )}

          {/* Customer message */}
          {quotation.customerMessage && (
            <Card style={{ background: 'var(--tone-attention-bg)', border: '1px solid var(--tone-attention-bd)' }}>
              <div style={{ fontSize: 11, color: 'var(--tone-attention-fg)', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600, marginBottom: 6 }}>
                {labels.yourMessage}
              </div>
              <div style={{ fontSize: 13, color: 'var(--tone-attention-fg)' }}>
                {quotation.customerMessage}
              </div>
            </Card>
          )}
        </div>

        {/* Sticky action panel */}
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <Card>
            {quotation.canAct ? (
              <>
                <ParticipantsSummary value={quotation.participants} />
                <QuotationActions quotationId={quotation.id} canAct={quotation.canAct} revision={quotation.revisionId && quotation.revisionNo && quotation.revisionSnapshotHash ? { revisionId: quotation.revisionId, revisionNo: quotation.revisionNo, revisionSnapshotHash: quotation.revisionSnapshotHash } : undefined} />
              </>
            ) : (
              <div
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 8,
                  padding: '8px 10px',
                  background: 'var(--bg-surface-2)',
                  border: '1px solid var(--border-1)',
                  borderRadius: 6,
                  fontSize: 12.5,
                  color: 'var(--text-2)',
                }}
              >
                <Icon
                  name={quotation.status === 'accepted' ? 'check' : 'info'}
                  size={14}
                  style={{
                    color:
                      quotation.status === 'accepted'
                        ? 'var(--tone-success-fg)'
                        : 'var(--text-3)',
                  }}
                />
                <span>
                  {quotation.status === 'accepted'
                    ? labels.statusAccepted
                    : quotation.status === 'rejected'
                      ? labels.statusDeclined
                      : quotation.status === 'expired'
                        ? labels.statusExpired
                        : ''}
                </span>
              </div>
            )}
          </Card>
        </div>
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

function KvCell({ label, value }: { label: string; value: string }) {
  return (
    <div>
      <div style={{ fontSize: 10.5, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600, marginBottom: 2 }}>
        {label}
      </div>
      <div style={{ fontSize: 13, fontWeight: 500, color: 'var(--text-1)' }}>{value}</div>
    </div>
  );
}

function Pill({ tone, children }: { tone: 'info' | 'success' | 'critical' | 'attention' | 'neutral'; children: React.ReactNode }) {
  return (
    <span
      style={{
        padding: '4px 10px',
        borderRadius: 999,
        background: `var(--tone-${tone}-bg)`,
        color: `var(--tone-${tone}-fg)`,
        border: `1px solid var(--tone-${tone}-bd)`,
        fontSize: 12,
        fontWeight: 500,
        textTransform: 'capitalize',
        whiteSpace: 'nowrap',
      }}
    >
      {children}
    </span>
  );
}

function statusToTone(status: string): 'info' | 'success' | 'critical' | 'neutral' {
  if (status === 'accepted') return 'success';
  if (status === 'rejected') return 'critical';
  if (status === 'expired') return 'neutral';
  return 'info';
}

function declRu(n: number, one: string, few: string, many: string): string {
  const rem10 = n % 10;
  const rem100 = n % 100;
  if (rem10 === 1 && rem100 !== 11) return one;
  if (rem10 >= 2 && rem10 <= 4 && (rem100 < 12 || rem100 > 14)) return few;
  return many;
}
