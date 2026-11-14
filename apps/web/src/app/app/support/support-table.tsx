'use client';

// BUG-106 — see quotations-table.tsx for the pattern.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { Pill, type Tone } from '@/components/pill';
import type { Dict, Locale } from '@/lib/i18n';

type SupportLabels = Dict['pages']['support'];
const DATE_LOCALE: Record<Locale, string> = { ru: 'ru-RU', en: 'en-GB', he: 'he-IL' };

export function supportStatusLabel(status: string, labels: SupportLabels): string {
  return labels.statuses[status as keyof SupportLabels['statuses']] ?? labels.statuses.unknown;
}

export function supportPriorityLabel(priority: string, labels: SupportLabels): string {
  return labels.priorities[priority as keyof SupportLabels['priorities']] ?? labels.priorities.unknown;
}

const STATUS_TONE: Record<string, Tone> = {
  new:                  'info',
  in_progress:          'attention',
  waiting_for_customer: 'purple',
  resolved:             'success',
  closed:               'neutral',
  reopened:             'warning',
};

const PRIORITY_TONE: Record<string, Tone> = {
  urgent: 'critical',
  high:   'warning',
  normal: 'neutral',
  low:    'neutral',
};

export interface TicketItem {
  id: string;
  ticketNo: string;
  subject: string;
  priority: string;
  status: string;
  category: string;
  assignedToName: string | null;
  messageCount: number;
  hasUnread: boolean;
  unreadCount: number;
  createdAt: string;
  updatedAt: string;
}

interface Props {
  rows: TicketItem[];
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: SupportLabels;
  locale: Locale;
}

export function SupportTable({ rows, primaryAction, empty, emptyFiltered, labels, locale }: Props) {
  const columns: DataTableColumn<TicketItem>[] = useMemo(
    () => [
      {
        id: 'ticketNo',
        header: labels.table.ticket,
        cell: (tk) => (
          <span className="inline-flex items-center gap-1.5">
            {tk.hasUnread && <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'var(--tone-attention-fg)' }} />}
            <span className="font-semibold" style={{ color: 'var(--text-1)' }}>{tk.ticketNo}</span>
          </span>
        ),
        mono: true,
        sortable: true,
        width: '140px',
      },
      {
        id: 'subject',
        header: labels.table.subject,
        cell: (tk) => (
          <span
            className="truncate"
            style={{ color: 'var(--text-1)', fontWeight: tk.hasUnread ? 600 : 400 }}
          >
            {tk.subject}
          </span>
        ),
        sortable: true,
        minWidth: '280px',
      },
      {
        id: 'status',
        header: labels.table.status,
        cell: (tk) => (
          <Pill tone={STATUS_TONE[tk.status] ?? 'neutral'} size="sm">
            {supportStatusLabel(tk.status, labels)}
          </Pill>
        ),
        sortable: true,
        width: '160px',
      },
      {
        id: 'priority',
        header: labels.table.priority,
        cell: (tk) => (
          <Pill tone={PRIORITY_TONE[tk.priority] ?? 'neutral'} size="sm">
            {supportPriorityLabel(tk.priority, labels)}
          </Pill>
        ),
        sortable: true,
        width: '110px',
      },
      {
        id: 'msgs',
        header: labels.table.messages,
        cell: (tk) => (
          tk.hasUnread ? (
            <span className="tabular-nums font-semibold" style={{ color: 'var(--tone-attention-fg)' }}>
              {labels.table.newMessages.replace('{count}', String(tk.unreadCount))}
            </span>
          ) : (
            <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
              {tk.messageCount}
            </span>
          )
        ),
        align: 'end',
        mono: true,
        sortable: true,
        width: '90px',
      },
      {
        id: 'updated',
        header: labels.table.updated,
        cell: (tk) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {new Date(tk.updatedAt).toLocaleDateString(DATE_LOCALE[locale])}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '110px',
      },
    ],
    [labels, locale],
  );

  return (
    <DataTable<TicketItem>
      id="support"
      rows={rows}
      total={rows.length}
      limit={rows.length || 1}
      offset={0}
      columns={columns}
      rowKey={(tk) => tk.id}
      rowHref={(tk) => `/app/support/${tk.id}`}
      searchPlaceholder={labels.search}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
    />
  );
}
