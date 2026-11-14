'use client';

// BUG-106 — see quotations-table.tsx for the pattern. Columns + rowKey/rowHref
// owned by this client wrapper; columns memoized so DataTable's TanStack
// instance doesn't loop on hydration (React error #185).

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import { Pill } from '@/components/pill';
import type { ClaimsWorkspace } from '@/lib/domain';
import type { Dict, Locale } from '@/lib/i18n';

type ClaimItem = ClaimsWorkspace['items'][number];
type ClaimsCopy = Dict['pages']['claims'];
const DATE_LOCALE: Record<Locale, string> = { ru: 'ru-RU', en: 'en-GB', he: 'he-IL' };

export function claimStatusLabel(status: string, copy: ClaimsCopy): string {
  return copy.statuses[status as keyof ClaimsCopy['statuses']] ?? copy.unknownValue;
}

interface Labels {
  statusHeader: string;
  totalLabel: string;
  due: string;
  owner: string;
  overdueTag: string;
  searchPlaceholder: string;
  /** Maps API enum → display string */
  typeLabels: Record<string, string>;
  causeLabels: Record<string, string>;
  copy: ClaimsCopy;
  locale: Locale;
}

interface Props {
  rows: ClaimItem[];
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function ClaimsTable({
  rows,
  searchValue,
  primaryAction,
  empty,
  emptyFiltered,
  labels,
}: Props) {
  const columns: DataTableColumn<ClaimItem>[] = useMemo(
    () => [
      {
        id: 'claimNo',
        header: labels.copy.tableClaim,
        cell: (c) => (
          <span className="inline-flex items-center gap-2">
            <span className="font-semibold" style={{ color: 'var(--text-1)' }}>{c.claimNo}</span>
            {c.isOverdue && <Pill tone="critical" size="sm">{labels.overdueTag}</Pill>}
          </span>
        ),
        mono: true,
        sortable: true,
        width: '160px',
      },
      {
        id: 'status',
        header: labels.statusHeader,
        cell: (c) => <StatusBadge value={c.status} labelMap={{ ...labels.copy.statuses, [c.status]: claimStatusLabel(c.status, labels.copy) }} />,
        sortable: true,
        width: '160px',
      },
      {
        id: 'type',
        header: labels.copy.tableType,
        cell: (c) => (
          <span className="text-[12px]" style={{ color: 'var(--text-2)' }}>
            {labels.typeLabels[c.claimType] ?? labels.copy.unknownValue}
          </span>
        ),
        sortable: true,
        width: '140px',
      },
      {
        id: 'company',
        header: labels.copy.tableCounterparty,
        cell: (c) => (
          <div className="min-w-0 truncate">
            <span style={{ color: 'var(--text-1)' }}>{c.clientCompanyName}</span>
            {c.linkedOrderNo && <span style={{ color: 'var(--text-3)' }}> · {c.linkedOrderNo}</span>}
          </div>
        ),
        sortable: true,
        minWidth: '220px',
      },
      {
        id: 'cause',
        header: labels.copy.tableCause,
        cell: (c) => (
          <span style={{ color: 'var(--text-3)' }}>
            {labels.causeLabels[c.causeType] ?? labels.copy.unknownValue}
          </span>
        ),
        sortable: true,
        width: '140px',
      },
      {
        id: 'amount',
        header: labels.totalLabel,
        cell: (c) => (
          <span className="tabular-nums" style={{ color: 'var(--text-2)' }}>
            {c.claimAmount ? `${c.claimAmount} ${c.currencyCode ?? ''}` : '—'}
          </span>
        ),
        align: 'end',
        mono: true,
        sortable: true,
        width: '140px',
      },
      {
        id: 'due',
        header: labels.due,
        cell: (c) => (
          <span
            className="tabular-nums"
            style={{ color: c.isOverdue ? 'var(--tone-critical-fg)' : 'var(--text-3)' }}
          >
            {c.dueAt ? new Date(c.dueAt).toLocaleDateString(DATE_LOCALE[labels.locale]) : '—'}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '120px',
      },
      {
        id: 'owner',
        header: labels.owner,
        cell: (c) => <span style={{ color: 'var(--text-2)' }}>{c.responsibleUser}</span>,
        sortable: true,
        width: '160px',
      },
    ],
    [
      labels.statusHeader,
      labels.totalLabel,
      labels.due,
      labels.owner,
      labels.overdueTag,
      labels.typeLabels,
      labels.causeLabels,
      labels.copy,
      labels.locale,
    ],
  );

  return (
    <DataTable<ClaimItem>
      id="claims"
      rows={rows}
      total={rows.length}
      limit={rows.length || 1}
      offset={0}
      columns={columns}
      rowKey={(c) => c.id}
      rowHref={(c) => `/app/claims/${c.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
