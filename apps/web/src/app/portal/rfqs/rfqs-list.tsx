'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import type { PortalRfq } from '@/lib/domain';
import { Icon } from '@/components/icon';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';

interface RfqsListProps {
  items: PortalRfq[];
  activeFilter: string;
  canPlaceOrders: boolean;
}

type FilterKey = 'all' | 'open' | 'sourcing' | 'quoted' | 'closed';

const FILTERS: FilterKey[] = ['all', 'open', 'sourcing', 'quoted', 'closed'];

export function RfqsList({ items, activeFilter, canPlaceOrders }: RfqsListProps) {
  const { locale } = useLocale();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [search, setSearch] = useState('');

  const labels = {
    title: { en: 'My RFQs', ru: 'Мои запросы', he: 'הבקשות שלי' }[locale],
    subtitle: {
      en: 'Outgoing requests for quote you sent to your supplier.',
      ru: 'Запросы котировок, отправленные вашему поставщику.',
      he: 'בקשות הצעת מחיר שנשלחו לספק.',
    }[locale],
    newRfq: { en: 'New RFQ', ru: 'Новый запрос', he: 'בקשה חדשה' }[locale],
    searchPlaceholder: {
      en: 'Search by RFQ number…',
      ru: 'Поиск по номеру запроса…',
      he: 'חיפוש לפי מספר…',
    }[locale],
    empty: { en: 'No RFQs yet.', ru: 'Запросов пока нет.', he: 'אין בקשות עדיין.' }[locale],
    emptyAction: {
      en: 'Send your first request →',
      ru: 'Отправить первый запрос →',
      he: 'שלח את הבקשה הראשונה →',
    }[locale],
    noMatches: {
      en: 'Nothing matches the current filter.',
      ru: 'Ничего не найдено по текущим фильтрам.',
      he: 'לא נמצאו תוצאות תואמות.',
    }[locale],
    clearFilter: { en: 'Clear filter', ru: 'Сбросить фильтр', he: 'נקה מסנן' }[locale],
    lines: (n: number) => ({
      en: `${n} line${n === 1 ? '' : 's'}`,
      ru: `${n} ${declRu(n, 'позиция', 'позиции', 'позиций')}`,
      he: `${n} שורות`,
    }[locale]),
    quotationReady: {
      en: 'Quotation ready',
      ru: 'Котировка готова',
      he: 'הצעה מוכנה',
    }[locale],
    counts: {
      all: { en: 'All', ru: 'Все', he: 'הכל' }[locale],
      open: { en: 'Open', ru: 'Открытые', he: 'פתוחות' }[locale],
      sourcing: { en: 'Sourcing', ru: 'В работе', he: 'בעיבוד' }[locale],
      quoted: { en: 'Quoted', ru: 'С котировкой', he: 'עם הצעה' }[locale],
      closed: { en: 'Closed', ru: 'Закрытые', he: 'סגורות' }[locale],
    },
  };

  const filtered = useMemo(() => {
    let list = [...items];

    if (activeFilter !== 'all') {
      list = list.filter((rfq) => mapStatusToFilter(rfq) === activeFilter);
    }

    if (search.trim()) {
      const q = search.toLowerCase();
      list = list.filter((rfq) => rfq.rfqNo.toLowerCase().includes(q));
    }

    return list;
  }, [items, activeFilter, search]);

  const counts = useMemo(() => {
    const c: Record<FilterKey, number> = { all: items.length, open: 0, sourcing: 0, quoted: 0, closed: 0 };
    for (const rfq of items) {
      const k = mapStatusToFilter(rfq);
      c[k] = (c[k] ?? 0) + 1;
    }
    return c;
  }, [items]);

  function setFilter(f: FilterKey) {
    const params = new URLSearchParams(searchParams.toString());
    if (f === 'all') params.delete('status');
    else params.set('status', f);
    router.push(`/portal/rfqs${params.toString() ? '?' + params.toString() : ''}`);
  }

  return (
    <div style={{ flex: 1, overflowY: 'auto', background: 'var(--bg-canvas)' }}>
      {/* Page header */}
      <div style={{ padding: '20px 28px 12px' }}>
        <div style={{ fontSize: 11.5, color: 'var(--text-3)', marginBottom: 6 }}>
          {{ en: 'Requests', ru: 'Запросы', he: 'בקשות' }[locale]}
        </div>
        <div style={{ display: 'flex', alignItems: 'flex-end', gap: 16 }}>
          <div style={{ flex: 1, minWidth: 0 }}>
            <h1 style={{ fontSize: 22, fontWeight: 600, margin: 0, color: 'var(--text-1)' }}>{labels.title}</h1>
            <div style={{ fontSize: 13, color: 'var(--text-3)', marginTop: 4 }}>{labels.subtitle}</div>
          </div>
          {canPlaceOrders && (
            <Link href="/portal/rfqs/new" style={{ textDecoration: 'none' }}>
              <Button variant="primary" leftIcon={<Icon name="plus" size={13} />}>
                {labels.newRfq}
              </Button>
            </Link>
          )}
        </div>
      </div>

      {/* Tabs */}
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
                    background: isActive ? 'var(--accent-tint)' : 'var(--bg-active)',
                    color: isActive ? 'var(--accent)' : 'var(--text-3)',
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

      {/* Toolbar */}
      <div style={{ padding: '14px 28px 0', display: 'flex', gap: 8 }}>
        <div
          style={{
            flex: 1,
            maxWidth: 360,
            height: 32,
            border: '1px solid var(--border-1)',
            borderRadius: 6,
            background: 'var(--bg-surface-2)',
            display: 'flex',
            alignItems: 'center',
            padding: '0 10px',
            gap: 8,
          }}
        >
          <Icon name="search" size={14} style={{ color: 'var(--text-3)' }} />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={labels.searchPlaceholder}
            style={{
              flex: 1,
              border: 0,
              outline: 'none',
              background: 'transparent',
              fontSize: 12.5,
              color: 'var(--text-1)',
            }}
          />
        </div>
      </div>

      {/* Card list */}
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
            {items.length === 0 && canPlaceOrders ? (
              <Link
                href="/portal/rfqs/new"
                style={{
                  marginTop: 12,
                  display: 'inline-block',
                  fontSize: 13,
                  color: 'var(--accent)',
                  textDecoration: 'none',
                }}
              >
                {labels.emptyAction}
              </Link>
            ) : (
              activeFilter !== 'all' && (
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
              )
            )}
          </div>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {filtered.map((rfq) => (
              <RfqRow
                key={rfq.id}
                rfq={rfq}
                linesLabel={labels.lines(rfq.linesCount)}
                quotationReadyLabel={labels.quotationReady}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function RfqRow({
  rfq,
  linesLabel,
  quotationReadyLabel,
}: {
  rfq: PortalRfq;
  linesLabel: string;
  quotationReadyLabel: string;
}) {
  const { locale } = useLocale();
  const unknown = { en: 'Not specified', ru: 'Не указано', he: 'לא צוין' }[locale];
  const channels: Record<string, string> = {
    email: { en: 'Email', ru: 'Эл. почта', he: 'דוא״ל' }[locale],
    telegram: 'Telegram', whatsapp: 'WhatsApp',
    manual: { en: 'Manual entry', ru: 'Вручную', he: 'הזנה ידנית' }[locale],
    portal: { en: 'Portal', ru: 'Портал', he: 'פורטל' }[locale],
  };
  const statusTone = STATUS_TONES[rfq.status] ?? 'neutral';
  return (
    <div
      style={{
        display: 'flex',
        flexWrap: 'wrap',
        alignItems: 'center',
        gap: 12,
        padding: '12px 16px',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 8,
      }}
    >
      <Link href={`/portal/rfqs/${rfq.id}`} className="mono" style={{ fontSize: 12, fontWeight: 600, color: 'var(--accent)', minWidth: 90, overflowWrap: 'anywhere' }}>
        {rfq.rfqNo}
      </Link>
      <div style={{ flex: '1 1 150px', minWidth: 0 }}>
        <div
          style={{
            fontSize: 13,
            fontWeight: 500,
            color: 'var(--text-1)',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
            whiteSpace: 'nowrap',
          }}
        >
          {linesLabel}
        </div>
        <div style={{ fontSize: 11, color: 'var(--text-3)', marginTop: 2 }}>
          {new Date(rfq.receivedAt).toLocaleDateString()}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 4, overflowWrap: 'anywhere' }}>
          {{ en: 'Subject', ru: 'Тема', he: 'נושא' }[locale]}: {rfq.subject?.trim() || unknown}
        </div>
        <div style={{ fontSize: 12, color: 'var(--text-2)', marginTop: 2, overflowWrap: 'anywhere' }}>
          {{ en: 'Channel', ru: 'Канал', he: 'ערוץ' }[locale]}: {(rfq.channel && channels[rfq.channel]) || unknown}
        </div>
      </div>
      {rfq.hasQuotation && (
        <span
          style={{
            padding: '2px 8px',
            borderRadius: 99,
            background: 'var(--tone-success-bg)',
            color: 'var(--tone-success-fg)',
            border: '1px solid var(--tone-success-bd)',
            fontSize: 11,
            fontWeight: 500,
            whiteSpace: 'nowrap',
          }}
        >
          {quotationReadyLabel}
        </span>
      )}
      <span
        style={{
          padding: '2px 8px',
          borderRadius: 99,
          background: `var(--tone-${statusTone}-bg)`,
          color: `var(--tone-${statusTone}-fg)`,
          border: `1px solid var(--tone-${statusTone}-bd)`,
          fontSize: 11,
          fontWeight: 500,
          textTransform: 'capitalize',
          whiteSpace: 'nowrap',
        }}
      >
        {rfq.status.replace(/_/g, ' ')}
      </span>
      <Icon name="chevronRight" size={14} style={{ color: 'var(--text-4)' }} />
    </div>
  );
}

function mapStatusToFilter(rfq: PortalRfq): FilterKey {
  if (rfq.status === 'closed' || rfq.status === 'lost') return 'closed';
  if (rfq.hasQuotation || rfq.status === 'quoted') return 'quoted';
  if (rfq.status === 'in_progress' || rfq.status === 'sourcing') return 'sourcing';
  return 'open';
}

const STATUS_TONES: Record<string, 'neutral' | 'info' | 'success' | 'attention' | 'critical'> = {
  new: 'info',
  in_progress: 'attention',
  sourcing: 'attention',
  quoted: 'success',
  closed: 'neutral',
  lost: 'critical',
};

function declRu(n: number, one: string, few: string, many: string): string {
  const rem10 = n % 10;
  const rem100 = n % 100;
  if (rem10 === 1 && rem100 !== 11) return one;
  if (rem10 >= 2 && rem10 <= 4 && (rem100 < 12 || rem100 > 14)) return few;
  return many;
}
