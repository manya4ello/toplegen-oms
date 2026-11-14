'use client';

// BUG-106 — see quotations-table.tsx for the pattern.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import { Pill } from '@/components/pill';
import type { TrialCaseListItem } from '@/lib/domain';
import type { Dict, Locale } from '@/lib/i18n';

type TrialsCopy = Dict['pages']['trials'];
const DATE_LOCALE: Record<Locale, string> = { ru: 'ru-RU', en: 'en-GB', he: 'he-IL' };

export function trialStatusLabel(status: string, copy: TrialsCopy): string {
  const label = copy.statuses[status as keyof TrialsCopy['statuses']];
  return typeof label === 'string' ? label : copy.unknownValue;
}

interface Labels {
  copy: TrialsCopy;
  locale: Locale;
  statusHeader: string;
  totalLabel: string;
  items: string;
  issued: string;
  due: string;
  owner: string;
  overdueTag: string;
  searchPlaceholder: string;
}

interface Props {
  rows: TrialCaseListItem[];
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function TrialsTable({
  rows,
  searchValue,
  primaryAction,
  empty,
  emptyFiltered,
  labels,
}: Props) {
  const columns: DataTableColumn<TrialCaseListItem>[] = useMemo(
    () => [
      {
        id: 'caseNo',
        header: labels.copy.tableCase,
        cell: (c) => (
          <span className="inline-flex items-center gap-2">
            <span className="font-semibold" style={{ color: 'var(--text-1)' }}>{c.caseNo}</span>
            {c.isOverdue && <Pill tone="critical" size="sm">{labels.overdueTag}</Pill>}
          </span>
        ),
        mono: true,
        sortable: true,
        width: '180px',
      },
      {
        id: 'status',
        header: labels.statusHeader,
        cell: (c) => (
          <StatusBadge
            value={c.status}
            labelMap={{ ...labels.copy.statuses, [c.status]: trialStatusLabel(c.status, labels.copy) }}
          />
        ),
        sortable: true,
        width: '160px',
      },
      {
        id: 'company',
        header: labels.copy.tableCustomer,
        cell: (c) => (
          <div className="min-w-0 truncate">
            <span style={{ color: 'var(--text-1)' }}>{c.clientCompanyName}</span>
            {c.clientContactName && (
              <span style={{ color: 'var(--text-3)' }}> · {c.clientContactName}</span>
            )}
          </div>
        ),
        sortable: true,
        minWidth: '220px',
      },
      {
        id: 'items',
        header: labels.items,
        cell: (c) => <span className="tabular-nums">{c.itemsCount}</span>,
        align: 'end',
        mono: true,
        sortable: true,
        width: '90px',
      },
      {
        id: 'issued',
        header: labels.issued,
        cell: (c) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {new Date(c.issuedAt).toLocaleDateString(DATE_LOCALE[labels.locale])}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '120px',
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
      labels.items,
      labels.issued,
      labels.due,
      labels.owner,
      labels.overdueTag,
      labels.copy,
      labels.locale,
    ],
  );

  return (
    <DataTable<TrialCaseListItem>
      id="trials"
      rows={rows}
      total={rows.length}
      limit={rows.length || 1}
      offset={0}
      columns={columns}
      rowKey={(c) => c.id}
      rowHref={(c) => `/app/trials/${c.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
