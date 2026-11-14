'use client';

import Link from 'next/link';
import type { CSSProperties } from 'react';
import { Icon, type IconName } from '@/components/icon';
import { Button } from '@/components/button';
import { AgingBar, type AgingTone } from '@/components/aging-bar';
import { useLocale } from '@/components/providers';
import { formatPortalAmount as formatThousands } from './portal-money';
import styles from './dashboard-overview.module.css';

export interface DashboardOverviewData {
  summary: {
    openRfqs: number;
    pendingQuotations: number;
    inTransit: number;
    outstandingBalance: string | null;
    currencyCode: string | null;
  };
  actionNeeded: Array<{
    id: string;
    entityType: 'quotation' | 'invoice' | 'rfq' | 'order' | 'trial';
    title: string;
    meta: string;
    tone: 'critical' | 'attention' | 'info';
    amount?: string;
    currencyCode?: string;
    cta: string;
    href: string;
  }>;
  recentActivity: Array<{
    icon: 'cube' | 'docs' | 'invoice' | 'doc' | 'box';
    tone: 'success' | 'info' | 'attention' | 'neutral';
    title: string;
    meta: string;
    at: string;
    messageKey?: 'settlement_recorded' | 'trial_issued';
  }>;
  balance: {
    state: 'available' | 'unavailable';
    totalDebt: string | null;
    overdueDebt: string | null;
    currencyCode: string | null;
    entryCount: number;
    agingBuckets: Array<{ label: string; amount: number; tone: string }>;
    sourceUpdatedAt: string | null;
  };
  inTransitShipments: Array<{
    id: string;
    shipmentNo: string;
    status: string;
    etaDate: string | null;
    toLocation: string | null;
    progressPct: number | null;
    sourceUpdatedAt: string;
  }>;
}
interface DashboardOverviewProps {
  data: DashboardOverviewData;
  userFirstName: string;
  companyName: string;
  canPlaceOrders: boolean;
}

export function DashboardOverview({
  data,
  userFirstName,
  companyName,
  canPlaceOrders,
}: DashboardOverviewProps) {
  const { locale } = useLocale();

  const labels = {
    greeting: {
      en: `Good morning, ${userFirstName}`,
      ru: `Доброе утро, ${userFirstName}`,
      he: `בוקר טוב, ${userFirstName}`,
    }[locale],
    subtitle: {
      en: `Here's where ${companyName} stands today.`,
      ru: `Состояние ${companyName} на сегодня.`,
      he: `מצב ${companyName} להיום.`,
    }[locale],
    newRfq: { en: 'New RFQ', ru: 'Новый запрос', he: 'בקשה חדשה' }[locale],
    exportStatement: { en: 'Export statement', ru: 'Экспорт выписки', he: 'ייצוא דוח' }[locale],
    openRfqs: { en: 'Open RFQs', ru: 'Открытые запросы', he: 'בקשות פתוחות' }[locale],
    pendingQuotations: { en: 'Pending quotations', ru: 'Ожидают решения', he: 'הצעות בהמתנה' }[locale],
    inTransit: { en: 'In transit', ru: 'В пути', he: 'בדרך' }[locale],
    outstandingBalance: { en: 'Outstanding balance', ru: 'Задолженность', he: 'יתרה' }[locale],
    needsAction: { en: 'Needs your action', ru: 'Требует вашего действия', he: 'דורש פעולה' }[locale],
    needsActionMeta: (n: number) => ({
      en: `${n} item${n === 1 ? '' : 's'} · sorted by urgency`,
      ru: `${n} ${n === 1 ? 'пункт' : 'пунктов'} · по срочности`,
      he: `${n} פריטים · לפי דחיפות`,
    }[locale]),
    viewAll: { en: 'View all →', ru: 'Все →', he: 'הכל →' }[locale],
    recentActivity: { en: 'Recent activity', ru: 'Последние события', he: 'פעילות אחרונה' }[locale],
    last7days: { en: 'Last 7 days', ru: 'За 7 дней', he: '7 ימים אחרונים' }[locale],
    balanceTitle: { en: 'Balance', ru: 'Баланс', he: 'יתרה' }[locale],
    entriesNote: (n: number) => ({
      en: `${n} ledger entr${n === 1 ? 'y' : 'ies'}`,
      ru: `${n} ${n === 1 ? 'позиция' : 'позиций'} журнала`,
      he: `${n} רשומות יומן`,
    }[locale]),
    payOverdue: { en: 'Pay overdue', ru: 'Погасить', he: 'תשלום' }[locale],
    downloadStatement: { en: 'Download statement', ru: 'Выписка', he: 'הורד דוח' }[locale],
    statement: { en: 'Statement →', ru: 'Выписка →', he: 'דוח →' }[locale],
    inTransitTitle: { en: 'In transit shipments', ru: 'Отгрузки в пути', he: 'משלוחים בדרך' }[locale],
    noShipments: { en: 'No active shipments', ru: 'Нет активных отгрузок', he: 'אין משלוחים פעילים' }[locale],
    noActions: { en: 'Nothing requires your attention', ru: 'Нет срочных действий', he: 'אין משימות דחופות' }[locale],
    noActivity: { en: 'No recent activity', ru: 'Нет недавних событий', he: 'אין פעילות לאחרונה' }[locale],
    unavailable: { en: 'Unavailable', ru: 'Недоступно', he: 'לא זמין' }[locale],
  };

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: 'var(--bg-canvas)' }}>
      {/* Page header */}
      <div style={{ padding: '20px 28px 12px' }}>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6 }}>
          {{ en: 'Overview', ru: 'Обзор', he: 'סקירה' }[locale]}
        </div>
        <div className={styles.header}>
          <div className={styles.heading}>
            <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, color: 'var(--text-1)' }}>
              {labels.greeting}
            </h1>
            <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 4 }}>
              {labels.subtitle}
            </div>
          </div>
          <div className={styles.actions}>
            {canPlaceOrders && (
              <Link href="/portal/rfqs/new" style={{ textDecoration: 'none' }}>
                <Button variant="primary" leftIcon={<Icon name="plus" size={13} />}>
                  {labels.newRfq}
                </Button>
              </Link>
            )}
            <Button leftIcon={<Icon name="export" size={13} />} disabled>
              {labels.exportStatement}
            </Button>
          </div>
        </div>
      </div>

      <div style={{ padding: '4px 28px 28px', display: 'flex', flexDirection: 'column', gap: 16 }}>
        {/* Summary tiles */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 }}>
          <SummaryTile
            label={labels.openRfqs}
            value={String(data.summary.openRfqs)}
            tone="info"
            icon="doc"
            href="/portal/rfqs"
          />
          <SummaryTile
            label={labels.pendingQuotations}
            value={String(data.summary.pendingQuotations)}
            tone="attention"
            icon="docs"
            href="/portal/quotations"
          />
          <SummaryTile
            label={labels.inTransit}
            value={String(data.summary.inTransit)}
            tone="info"
            icon="cube"
            href="/portal/shipments"
          />
          <SummaryTile
            label={labels.outstandingBalance}
            value={data.summary.currencyCode && data.summary.outstandingBalance !== null
              ? `${data.summary.currencyCode} ${formatThousands(data.summary.outstandingBalance)}`
              : labels.unavailable}
            tone={Number(data.balance.overdueDebt ?? 0) > 0 ? 'critical' : 'neutral'}
            icon="money"
            href="/portal/balance"
          />
        </div>

        {/* Action needed + Recent activity */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 340px), 1fr))', gap: 16 }}>
          <Card padding={0}>
            <div
              style={{
                padding: '14px 16px',
                borderBottom: '1px solid var(--border-1)',
                display: 'flex',
                alignItems: 'center',
                gap: 10,
              }}
            >
              <span
                style={{
                  width: 22,
                  height: 22,
                  borderRadius: 99,
                  background: 'var(--tone-attention-bg)',
                  color: 'var(--tone-attention-fg)',
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                }}
              >
                <Icon name="alert" size={13} />
              </span>
              <div style={{ flex: 1 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>{labels.needsAction}</div>
                <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
                  {labels.needsActionMeta(data.actionNeeded.length)}
                </div>
              </div>
            </div>
            {data.actionNeeded.length === 0 ? (
              <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
                {labels.noActions}
              </div>
            ) : (
              data.actionNeeded.map((it, i) => (
                <Link
                  key={`${it.entityType}-${it.id}-${i}`}
                  href={it.href}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 12,
                    padding: '0 16px',
                    height: 48,
                    borderBottom:
                      i < data.actionNeeded.length - 1 ? '1px solid var(--border-1)' : 'none',
                    textDecoration: 'none',
                    color: 'inherit',
                  }}
                >
                  <span
                    style={{
                      width: 4,
                      height: 28,
                      borderRadius: 2,
                      background: `var(--tone-${it.tone}-fg)`,
                      flexShrink: 0,
                    }}
                  />
                  <span
                    className="mono"
                    style={{ fontSize: 11, color: 'var(--text-3)', minWidth: 70, flexShrink: 0 }}
                  >
                    {it.id}
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div
                      style={{
                        fontSize: 12.5,
                        fontWeight: 500,
                        color: 'var(--text-1)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {it.title}
                    </div>
                    <div
                      style={{
                        fontSize: 11,
                        color: 'var(--text-3)',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        whiteSpace: 'nowrap',
                      }}
                    >
                      {it.meta}
                    </div>
                  </div>
                  {it.amount && (
                    <span className="mono tnum" style={{ fontSize: 12, fontWeight: 600 }}>
                      {it.currencyCode} {formatThousands(it.amount)}
                    </span>
                  )}
                  <Button size="sm" variant={it.tone === 'critical' ? 'primary' : 'secondary'}>
                    {it.cta}
                  </Button>
                </Link>
              ))
            )}
          </Card>

          <Card padding={0}>
            <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border-1)' }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>{labels.recentActivity}</div>
              <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{labels.last7days}</div>
            </div>
            {data.recentActivity.length === 0 ? (
              <div style={{ padding: '24px 16px', textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
                {labels.noActivity}
              </div>
            ) : (
              data.recentActivity.map((a, i) => (
                <div
                  key={i}
                  style={{
                    padding: '12px 16px',
                    display: 'flex',
                    gap: 10,
                    borderBottom:
                      i < data.recentActivity.length - 1 ? '1px solid var(--border-1)' : 'none',
                  }}
                >
                  <span
                    style={{
                      width: 22,
                      height: 22,
                      borderRadius: 4,
                      background: `var(--tone-${a.tone}-bg)`,
                      color: `var(--tone-${a.tone}-fg)`,
                      display: 'flex',
                      alignItems: 'center',
                      justifyContent: 'center',
                      flexShrink: 0,
                    }}
                  >
                    <Icon name={a.icon} size={12} />
                  </span>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 12.5, color: 'var(--text-1)', overflowWrap: 'anywhere' }}>
                      {a.messageKey === 'settlement_recorded'
                        ? { en: 'Settlement recorded', ru: 'Расчёт учтён', he: 'נרשמה הסדרת תשלום' }[locale]
                        : a.messageKey === 'trial_issued'
                          ? { en: 'Trial issued', ru: 'Испытание выдано', he: 'נמסר לניסוי' }[locale]
                          : a.title}
                    </div>
                    <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2, overflowWrap: 'anywhere' }}>
                      {a.meta}{a.messageKey ? ` · ${new Date(a.at).toLocaleDateString(locale)}` : ''}
                    </div>
                  </div>
                </div>
              ))
            )}
          </Card>
        </div>

        {/* Balance + In-transit */}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 320px), 1fr))', gap: 16 }}>
          <Card>
            <CardHeader
              title={labels.balanceTitle}
              action={
                <Link href="/portal/balance" style={{ fontSize: 11.5, color: 'var(--text-3)', textDecoration: 'none' }}>
                  {labels.statement}
                </Link>
              }
            />
            <div style={{ display: 'flex', alignItems: 'baseline', gap: 12, marginBottom: 14, flexWrap: 'wrap' }}>
              <span className="mono tnum" style={{ fontSize: 28, fontWeight: 600, color: 'var(--text-1)' }}>
                {data.balance.currencyCode && data.balance.totalDebt !== null
                  ? `${data.balance.currencyCode} ${formatThousands(data.balance.totalDebt)}`
                  : labels.unavailable}
              </span>
              <span style={{ fontSize: 12, color: 'var(--text-3)' }}>
                {labels.entriesNote(data.balance.entryCount)}
              </span>
            </div>
            {data.balance.entryCount > 0 && data.balance.agingBuckets.length > 0 && (
              <AgingBar
                buckets={data.balance.agingBuckets.map((b) => ({
                  label: b.label,
                  amount: b.amount,
                  tone: b.tone as AgingTone,
                }))}
              />
            )}
          </Card>

          <Card>
            <CardHeader title={labels.inTransitTitle} />
            {data.inTransitShipments.length === 0 ? (
              <div style={{ padding: '24px 0', textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>
                {labels.noShipments}
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
                {data.inTransitShipments.map((s) => (
                  <Link
                    key={s.id}
                    href={`/portal/shipments/${s.id}`}
                    style={{ textDecoration: 'none', color: 'inherit', display: 'block' }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4 }}>
                      <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-1)' }}>
                        {s.shipmentNo}
                      </span>
                      <span style={{ fontSize: 11, color: 'var(--text-3)', flex: 1, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                        → {s.toLocation ?? '—'}
                      </span>
                      {s.etaDate && (
                        <span style={{ fontSize: 11, color: 'var(--text-3)' }}>
                          ETA {new Date(s.etaDate).toISOString().slice(0, 10)}
                        </span>
                      )}
                    </div>
                    {s.progressPct === null ? (
                      <div style={{ fontSize: 11, color: 'var(--text-3)' }}>{labels.unavailable}</div>
                    ) : (
                      <div
                        style={{
                          height: 6,
                          borderRadius: 3,
                          background: 'var(--bg-active)',
                          overflow: 'hidden',
                        }}
                      >
                        <div
                          style={{
                            width: `${s.progressPct}%`,
                            height: '100%',
                            background: 'var(--tone-info-fg)',
                          }}
                        />
                      </div>
                    )}
                  </Link>
                ))}
              </div>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}

function SummaryTile({
  label,
  value,
  tone,
  icon,
  href,
}: {
  label: string;
  value: string;
  tone: 'info' | 'attention' | 'critical' | 'success' | 'neutral';
  icon: IconName;
  href?: string;
}) {
  const inner = (
    <div
      style={{
        flex: 1,
        padding: '14px 16px',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 8,
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        cursor: href ? 'pointer' : 'default',
        height: '100%',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <span
          style={{
            width: 26,
            height: 26,
            borderRadius: 6,
            background: `var(--tone-${tone}-bg)`,
            color: `var(--tone-${tone}-fg)`,
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'center',
          }}
        >
          <Icon name={icon} size={14} />
        </span>
        <div
          style={{
            fontSize: 11,
            color: 'var(--text-3)',
            textTransform: 'uppercase',
            letterSpacing: 0.5,
            fontWeight: 600,
          }}
        >
          {label}
        </div>
      </div>
      <div
        className="tnum"
        style={{
          fontSize: 24,
          fontWeight: 600,
          color: 'var(--text-1)',
          marginTop: 2,
        }}
      >
        {value}
      </div>
    </div>
  );
  if (href) {
    return (
      <Link href={href} style={{ textDecoration: 'none', color: 'inherit', display: 'flex' }}>
        {inner}
      </Link>
    );
  }
  return inner;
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

function CardHeader({
  title,
  subtitle,
  action,
}: {
  title: string;
  subtitle?: string;
  action?: React.ReactNode;
}) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10, marginBottom: 12 }}>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>{title}</div>
        {subtitle && <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 2 }}>{subtitle}</div>}
      </div>
      {action}
    </div>
  );
}
