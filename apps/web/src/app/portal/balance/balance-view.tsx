'use client';

import Link from 'next/link';
import type { CSSProperties } from 'react';
import { AgingBar, type AgingTone } from '@/components/aging-bar';
import { useLocale } from '@/components/providers';

type AgingBucket = { label: string; amount: number; tone: string };

export interface PortalBalanceData {
  state: 'available' | 'unavailable';
  reason: string | null;
  source: 'finance_ledger';
  generatedAt: string;
  creditLimit?: { amount: string; currencyCode: string } | null;
  summary: {
    aggregateState: 'available' | 'unavailable';
    totalDebt: string | null;
    overdueDebt: string | null;
    entryCount: number;
    currencyCode: string | null;
    currencyGroups: Array<{
      currencyCode: string;
      totalDebt: string;
      overdueDebt: string;
      entryCount: number;
      agingBuckets: AgingBucket[];
    }>;
    sourceUpdatedAt: string | null;
  };
  entries: Array<{
    id: string;
    referenceType: string;
    referenceNo: string;
    orderId: string | null;
    dueAt: string;
    ageDays: number;
    originalAmount: string;
    settledAmount: string;
    openAmount: string;
    currencyCode: string;
    status: string;
    sourceUpdatedAt: string;
  }>;
  payments: Array<{
    id: string;
    at: string;
    method: string;
    reference: string;
    amount: string;
    appliedTo: string;
    currencyCode: string;
    evidenceDocumentNo: string | null;
  }>;
}

export function BalanceView({ data }: { data: PortalBalanceData }) {
  const { locale } = useLocale();
  const labels = {
    creditLimit: { en: 'Configured credit limit', ru: 'Установленный кредитный лимит', he: 'מסגרת אשראי מוגדרת' }[locale],
    creditUnknown: { en: 'Not available', ru: 'Нет данных', he: 'לא זמין' }[locale],
    creditHint: { en: 'This limit is not the available credit balance.', ru: 'Этот лимит не является доступным остатком кредита.', he: 'מסגרת זו אינה יתרת האשראי הזמינה.' }[locale],
    breadcrumb: { en: 'Finance', ru: 'Финансы', he: 'כספים' }[locale],
    title: { en: 'Balance', ru: 'Баланс', he: 'יתרה' }[locale],
    subtitle: {
      en: 'Customer receivables from the finance ledger. Currencies are never combined without an exchange-rate source.',
      ru: 'Дебиторская задолженность из финансового журнала. Валюты не складываются без подтверждённого курса.',
      he: 'יתרות לקוח מיומן הכספים. מטבעות אינם מחוברים ללא מקור שער חליפין.',
    }[locale],
    unavailable: {
      en: 'No authoritative receivable balance is available yet.',
      ru: 'Подтверждённый баланс дебиторской задолженности пока недоступен.',
      he: 'עדיין אין יתרת לקוח מאומתת.',
    }[locale],
    unavailableHint: {
      en: 'This is shown as unavailable, not as zero. Email remains a valid channel for a current statement.',
      ru: 'Это состояние «недоступно», а не нулевой баланс. Актуальную выписку можно запросить по почте.',
      he: 'המצב אינו זמין, ולא יתרה אפס. אפשר לבקש דוח עדכני בדוא״ל.',
    }[locale],
    outstanding: { en: 'Outstanding', ru: 'К оплате', he: 'יתרה לתשלום' }[locale],
    overdue: { en: 'Overdue', ru: 'Просрочено', he: 'באיחור' }[locale],
    entries: { en: 'Balance entries', ru: 'Позиции баланса', he: 'רשומות יתרה' }[locale],
    entriesEmpty: { en: 'No balance entries.', ru: 'Позиций баланса нет.', he: 'אין רשומות יתרה.' }[locale],
    reference: { en: 'Reference', ru: 'Основание', he: 'אסמכתה' }[locale],
    due: { en: 'Due', ru: 'Срок', he: 'לתשלום עד' }[locale],
    original: { en: 'Original', ru: 'Начислено', he: 'מקורי' }[locale],
    settled: { en: 'Settled', ru: 'Погашено', he: 'שולם' }[locale],
    open: { en: 'Open', ru: 'Остаток', he: 'פתוח' }[locale],
    status: { en: 'Status', ru: 'Статус', he: 'סטטוס' }[locale],
    payments: { en: 'Recorded settlements', ru: 'Зафиксированные погашения', he: 'תשלומים שנרשמו' }[locale],
    paymentsEmpty: {
      en: 'No settlement events have been recorded.',
      ru: 'События погашения пока не зафиксированы.',
      he: 'עדיין לא נרשמו אירועי תשלום.',
    }[locale],
    updated: { en: 'Ledger updated', ru: 'Журнал обновлён', he: 'היומן עודכן' }[locale],
    days: { en: 'days', ru: 'дн.', he: 'ימים' }[locale],
  };

  return (
    <main style={{ flex: 1, overflowY: 'auto', background: 'var(--bg-canvas)' }}>
      <header style={{ padding: '20px clamp(16px, 4vw, 28px) 12px' }}>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6 }}>{labels.breadcrumb}</div>
        <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, color: 'var(--text-1)' }}>{labels.title}</h1>
        <p style={{ fontSize: 13, color: 'var(--text-3)', margin: '4px 0 0', maxWidth: 760 }}>{labels.subtitle}</p>
      </header>

      <div style={{ padding: '4px clamp(16px, 4vw, 28px) 28px', display: 'grid', gap: 16 }}>
        <section aria-label={labels.creditLimit} data-testid="configured-credit-limit" style={{ color: 'var(--text-1)', overflowWrap: 'anywhere' }}>
          <div style={{ fontSize: 13 }}>{labels.creditLimit}: <strong className="mono tnum">{data.creditLimit ? `${data.creditLimit.currencyCode} ${data.creditLimit.amount}` : labels.creditUnknown}</strong></div>
          <p style={{ margin: '4px 0 0', fontSize: 12, color: 'var(--text-2)' }}>{labels.creditHint}</p>
        </section>
        {data.state === 'unavailable' ? (
          <Card tone="attention">
            <h2 style={{ margin: 0, fontSize: 15 }}>{labels.unavailable}</h2>
            <p style={{ margin: '6px 0 0', fontSize: 13, color: 'var(--text-2)' }}>{labels.unavailableHint}</p>
          </Card>
        ) : (
          <>
            <section
              aria-label={labels.outstanding}
              style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(min(100%, 260px), 1fr))', gap: 12 }}
            >
              {data.summary.currencyGroups.map((group) => (
                <Card key={group.currencyCode}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'baseline' }}>
                    <div>
                      <div style={eyebrow}>{labels.outstanding}</div>
                      <div className="mono tnum" style={{ fontSize: 28, fontWeight: 700, marginTop: 4 }}>
                        {group.currencyCode} {formatAmount(group.totalDebt)}
                      </div>
                    </div>
                    <div style={{ textAlign: 'end' }}>
                      <div style={eyebrow}>{labels.overdue}</div>
                      <div className="mono tnum" style={{ color: Number(group.overdueDebt) > 0 ? 'var(--tone-critical-fg)' : 'var(--text-2)', marginTop: 4 }}>
                        {group.currencyCode} {formatAmount(group.overdueDebt)}
                      </div>
                    </div>
                  </div>
                  <div style={{ marginTop: 16 }}>
                    <AgingBar buckets={group.agingBuckets.map((bucket) => ({ ...bucket, tone: bucket.tone as AgingTone }))} />
                  </div>
                </Card>
              ))}
            </section>

            <Card padding={0}>
              <SectionHeader title={labels.entries} meta={String(data.summary.entryCount)} />
              {data.entries.length === 0 ? (
                <EmptyState>{labels.entriesEmpty}</EmptyState>
              ) : (
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 760, borderCollapse: 'collapse', fontSize: 12.5 }}>
                    <thead>
                      <tr>
                        {[labels.reference, labels.due, labels.original, labels.settled, labels.open, labels.status].map((label) => (
                          <th key={label} scope="col" style={tableHead}>{label}</th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {data.entries.map((entry) => (
                        <tr key={entry.id}>
                          <td style={cell}>
                            {entry.orderId ? (
                              <Link href={`/portal/orders/${entry.orderId}`} style={{ color: 'var(--accent)', textDecoration: 'none', fontWeight: 600 }}>{entry.referenceNo}</Link>
                            ) : entry.referenceNo}
                          </td>
                          <td style={cell}>{entry.dueAt || '—'}{entry.ageDays > 0 ? ` · ${entry.ageDays} ${labels.days}` : ''}</td>
                          <MoneyCell value={entry.originalAmount} currency={entry.currencyCode} />
                          <MoneyCell value={entry.settledAmount} currency={entry.currencyCode} />
                          <MoneyCell value={entry.openAmount} currency={entry.currencyCode} strong />
                          <td style={cell}><StatusPill>{entry.status}</StatusPill></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            <Card padding={0}>
              <SectionHeader title={labels.payments} meta={String(data.payments.length)} />
              {data.payments.length === 0 ? (
                <EmptyState>{labels.paymentsEmpty}</EmptyState>
              ) : (
                data.payments.map((payment, index) => (
                  <div key={payment.id} style={{ display: 'flex', flexWrap: 'wrap', gap: 12, alignItems: 'center', padding: '12px 16px', borderBottom: index < data.payments.length - 1 ? '1px solid var(--border-1)' : 'none' }}>
                    <div style={{ flex: '1 1 220px', minWidth: 0 }}>
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{payment.appliedTo}</div>
                      <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginTop: 2 }}>{formatDateTime(payment.at)} · {payment.method}</div>
                    </div>
                    <div className="mono tnum" style={{ fontWeight: 700 }}>{payment.currencyCode} {formatAmount(payment.amount)}</div>
                  </div>
                ))
              )}
            </Card>
          </>
        )}

        <div style={{ fontSize: 11.5, color: 'var(--text-3)' }}>
          {labels.updated}: {formatDateTime(data.summary.sourceUpdatedAt ?? data.generatedAt)}
        </div>
      </div>
    </main>
  );
}

const eyebrow: CSSProperties = { fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.5, fontWeight: 600 };
const tableHead: CSSProperties = { ...eyebrow, textAlign: 'start', padding: '10px 16px', background: 'var(--bg-surface-2)', borderBottom: '1px solid var(--border-1)' };
const cell: CSSProperties = { padding: '12px 16px', borderBottom: '1px solid var(--border-1)', color: 'var(--text-2)' };

function Card({ children, padding = 16, tone }: { children: React.ReactNode; padding?: number; tone?: 'attention' }) {
  return <section style={{ minWidth: 0, padding, background: tone ? 'var(--tone-attention-bg)' : 'var(--bg-surface)', border: `1px solid ${tone ? 'var(--tone-attention-bd)' : 'var(--border-1)'}`, borderRadius: 10, overflow: 'hidden' }}>{children}</section>;
}

function SectionHeader({ title, meta }: { title: string; meta: string }) {
  return <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border-1)', display: 'flex', justifyContent: 'space-between', gap: 12 }}><h2 style={{ fontSize: 13, fontWeight: 600, margin: 0 }}>{title}</h2><span style={{ fontSize: 11.5, color: 'var(--text-3)' }}>{meta}</span></div>;
}

function EmptyState({ children }: { children: React.ReactNode }) {
  return <div style={{ padding: 24, textAlign: 'center', color: 'var(--text-3)', fontSize: 13 }}>{children}</div>;
}

function MoneyCell({ value, currency, strong = false }: { value: string; currency: string; strong?: boolean }) {
  return <td className="mono tnum" style={{ ...cell, fontWeight: strong ? 700 : 500 }}>{currency} {formatAmount(value)}</td>;
}

function StatusPill({ children }: { children: React.ReactNode }) {
  return <span style={{ display: 'inline-flex', padding: '2px 8px', borderRadius: 99, background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)', color: 'var(--text-2)', fontSize: 11 }}>{children}</span>;
}

function formatAmount(value: string): string {
  const number = Number(value);
  return Number.isFinite(number) ? number.toLocaleString(undefined, { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : value;
}

function formatDateTime(value: string): string {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
