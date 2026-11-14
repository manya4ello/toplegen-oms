'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo } from 'react';
import { Icon } from '@/components/icon';
import { useLocale } from '@/components/providers';
import { formatPortalAmount as formatThousands } from '../portal-money';

export interface PortalQuotationListItem {
  id: string;
  quotationNo: string;
  status: string;
  currencyCode: string;
  totalAmount: string;
  validUntil: string;
  responsibleUser: string;
  createdAt: string;
}

type FilterKey = 'all' | 'pending' | 'accepted' | 'declined' | 'expired';
const FILTERS: FilterKey[] = ['all', 'pending', 'accepted', 'declined', 'expired'];

export function QuotationsList({
  items,
  activeFilter,
}: {
  items: PortalQuotationListItem[];
  activeFilter: string;
}) {
  const { locale } = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();

  const labels = {
    breadcrumb: { en: 'Quotations', ru: 'Котировки', he: 'הצעות' }[locale],
    title: { en: 'Quotations', ru: 'Котировки', he: 'הצעות מחיר' }[locale],
    subtitle: {
      en: 'Pending and historical quotations from your supplier.',
      ru: 'Активные и исторические предложения от поставщика.',
      he: 'הצעות פעילות והיסטוריה מהספק.',
    }[locale],
    empty: { en: 'No quotations yet.', ru: 'Котировок пока нет.', he: 'אין הצעות עדיין.' }[locale],
    noMatches: {
      en: 'Nothing matches the current filter.',
      ru: 'Ничего не найдено по фильтрам.',
      he: 'לא נמצאו תוצאות.',
    }[locale],
    clearFilter: { en: 'Clear filter', ru: 'Сбросить фильтр', he: 'נקה מסנן' }[locale],
    validUntil: { en: 'Valid until', ru: 'Действует до', he: 'בתוקף עד' }[locale],
    expiringIn: (d: number) => ({
      en: `Expires in ${d} day${d === 1 ? '' : 's'}`,
      ru: `Истекает через ${d} ${declRu(d, 'день', 'дня', 'дней')}`,
      he: `פג ${d} ימים`,
    }[locale]),
    expired: { en: 'Expired', ru: 'Истекло', he: 'פג' }[locale],
    counts: {
      all: { en: 'All', ru: 'Все', he: 'הכל' }[locale],
      pending: { en: 'Pending action', ru: 'Ждут решения', he: 'ממתין' }[locale],
      accepted: { en: 'Accepted', ru: 'Приняты', he: 'התקבלו' }[locale],
      declined: { en: 'Declined', ru: 'Отклонены', he: 'נדחו' }[locale],
      expired: { en: 'Expired', ru: 'Истекли', he: 'פגי תוקף' }[locale],
    },
  };

  const filtered = useMemo(() => {
    if (activeFilter === 'all') return items;
    return items.filter((q) => mapStatusToFilter(q.status) === activeFilter);
  }, [items, activeFilter]);

  const counts = useMemo(() => {
    const c: Record<FilterKey, number> = { all: items.length, pending: 0, accepted: 0, declined: 0, expired: 0 };
    for (const q of items) {
      c[mapStatusToFilter(q.status)] += 1;
    }
    return c;
  }, [items]);

  function setFilter(f: FilterKey) {
    const params = new URLSearchParams(searchParams.toString());
    if (f === 'all') params.delete('status');
    else params.set('status', f);
    router.push(`/portal/quotations${params.toString() ? '?' + params.toString() : ''}`);
  }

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

      <div
        style={{
          padding: '0 28px',
          borderBottom: '1px solid var(--border-1)',
          display: 'flex',
          gap: 4,
          overflowX: 'auto',
        }}
      >
        {FILTERS.map((f) => {
          const isActive = activeFilter === f;
          const isCriticalCount = f === 'pending' && counts[f] > 0;
          return (
            <button
              key={f}
              type="button"
              onClick={() => setFilter(f)}
              style={{
                padding: '10px 12px',
                background: 'transparent',
                border: 0,
                borderBottom: `2px solid ${isActive ? 'var(--accent)' : 'transparent'}`,
                color: isActive ? 'var(--accent)' : 'var(--text-2)',
                fontSize: 13,
                fontWeight: isActive ? 600 : 500,
                cursor: 'pointer',
                whiteSpace: 'nowrap',
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
              }}
            >
              {labels.counts[f]}
              {counts[f] > 0 && (
                <span
                  style={{
                    minWidth: 18,
                    height: 16,
                    padding: '0 5px',
                    borderRadius: 99,
                    background: isCriticalCount
                      ? 'var(--tone-critical-bg)'
                      : isActive
                        ? 'var(--accent-tint)'
                        : 'var(--bg-active)',
                    color: isCriticalCount
                      ? 'var(--tone-critical-fg)'
                      : isActive
                        ? 'var(--accent)'
                        : 'var(--text-3)',
                    fontSize: 10,
                    fontWeight: 600,
                    display: 'inline-flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  {counts[f]}
                </span>
              )}
            </button>
          );
        })}
      </div>

      <div style={{ padding: '14px 28px 28px' }}>
        {filtered.length === 0 ? (
          <div
            style={{
              padding: '40px 24px',
              textAlign: 'center',
              border: '1px dashed var(--border-2)',
              borderRadius: 12,
              background: 'var(--bg-surface)',
            }}
          >
            <p style={{ fontSize: 13, color: 'var(--text-3)', margin: 0 }}>
              {items.length === 0 ? labels.empty : labels.noMatches}
            </p>
            {items.length > 0 && activeFilter !== 'all' && (
              <button
                type="button"
                onClick={() => setFilter('all')}
                style={{
                  marginTop: 12,
                  fontSize: 13,
                  color: 'var(--accent)',
                  background: 'transparent',
                  border: 0,
                  cursor: 'pointer',
                }}
              >
                {labels.clearFilter}
              </button>
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filtered.map((q) => (
              <QuotationRow
                key={q.id}
                q={q}
                expiringInLabel={labels.expiringIn}
                validUntilLabel={labels.validUntil}
                expiredLabel={labels.expired}
                statusCopy={labels.counts}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function QuotationRow({
  q,
  expiringInLabel,
  validUntilLabel,
  expiredLabel,
  statusCopy,
}: {
  q: PortalQuotationListItem;
  expiringInLabel: (d: number) => string;
  validUntilLabel: string;
  expiredLabel: string;
  statusCopy: Record<FilterKey, string>;
}) {
  const tone = statusToTone(q.status);
  const filterKey = mapStatusToFilter(q.status);
  let validHint: string | null = null;
  let validTone: 'attention' | 'critical' | 'neutral' = 'neutral';
  if (q.status === 'sent' && q.validUntil) {
    const validDate = new Date(q.validUntil);
    if (!isNaN(validDate.getTime())) {
      const days = Math.ceil((validDate.getTime() - Date.now()) / (24 * 60 * 60 * 1000));
      if (days < 0) {
        validHint = expiredLabel;
        validTone = 'critical';
      } else if (days <= 3) {
        validHint = expiringInLabel(days);
        validTone = 'critical';
      } else if (days <= 7) {
        validHint = expiringInLabel(days);
        validTone = 'attention';
      }
    }
  }

  return (
    <Link
      href={`/portal/quotations/${q.id}`}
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
      <span className="mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--text-1)', minWidth: 110 }}>
        {q.quotationNo}
      </span>
      <div style={{ flex: 1, minWidth: 0 }}>
        <div className="mono tnum" style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>
          {q.currencyCode} {formatThousands(q.totalAmount)}
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
          {validUntilLabel} {q.validUntil || '—'}
          {q.responsibleUser ? ` · ${q.responsibleUser}` : ''}
        </div>
      </div>
      {validHint && (
        <span
          style={{
            padding: '2px 8px',
            borderRadius: 99,
            background: `var(--tone-${validTone}-bg)`,
            color: `var(--tone-${validTone}-fg)`,
            border: `1px solid var(--tone-${validTone}-bd)`,
            fontSize: 11,
            fontWeight: 500,
          }}
        >
          {validHint}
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
          whiteSpace: 'nowrap',
        }}
      >
        {statusCopy[filterKey]}
      </span>
      <Icon name="chevronRight" size={14} style={{ color: 'var(--text-4)' }} />
    </Link>
  );
}

function mapStatusToFilter(status: string): FilterKey {
  if (status === 'accepted') return 'accepted';
  if (status === 'rejected') return 'declined';
  if (status === 'expired') return 'expired';
  return 'pending';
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
