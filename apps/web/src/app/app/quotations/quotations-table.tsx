'use client';

// BUG-106 — column definitions, rowKey, rowHref are functions and cannot be
// passed across the server→client boundary in Next.js 16 / React 19. The list
// page.tsx stays a server component (it needs cookies + apiFetch), and this
// thin client wrapper owns all the non-serializable bits — columns, row keys,
// row hrefs, and renderPeek if/when added.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import { QUOTATION_STATUS_LABEL } from '@/lib/labels';
import type { QuotationListItem } from '@/lib/domain';

interface QuotationsTableLabels {
  /** From t.common.status */
  statusHeader: string;
  /** From t.common.total — used both as column header and pagination "of N" label */
  totalLabel: string;
  /** From t.pages.quotations.validUntil */
  validUntilHeader: string;
  /** From t.pages.quotations.rfq — short prefix used inline in the customer cell */
  rfqPrefix: string;
  /** From t.pages.quotations.searchPlaceholder */
  searchPlaceholder: string;
}

interface Props {
  rows: QuotationListItem[];
  total: number;
  limit: number;
  offset: number;
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: QuotationsTableLabels;
}

export function QuotationsTable({
  rows,
  total,
  limit,
  offset,
  searchValue,
  primaryAction,
  empty,
  emptyFiltered,
  labels,
}: Props) {
  // BUG-106 — memoize columns. `useReactTable` inside DataTable triggers an
  // internal state update whenever `columns` reference changes; without memo
  // the inline array is rebuilt every render → state update → re-render → loop
  // → React error #185 "Maximum update depth exceeded" on hydration.
  const columns: DataTableColumn<QuotationListItem>[] = useMemo(
    () => [
      {
        id: 'quotationNo',
        header: 'Quotation',
        cell: (qt) => (
          <span
            className="font-semibold inline-flex items-baseline gap-1.5"
            style={{ color: 'var(--text-1)' }}
          >
            {qt.quotationNo}
            <span
              className="font-mono text-[11px] font-normal"
              style={{ color: 'var(--text-3)' }}
            >
              R{qt.currentRevisionNo}
            </span>
          </span>
        ),
        mono: true,
        sortable: true,
        width: '180px',
      },
      {
        id: 'status',
        header: labels.statusHeader,
        cell: (qt) => <StatusBadge value={qt.status} labelMap={QUOTATION_STATUS_LABEL} />,
        sortable: true,
        width: '170px',
      },
      {
        id: 'customer',
        header: 'Customer',
        cell: (qt) => (
          <div className="min-w-0 truncate">
            <span style={{ color: 'var(--text-1)' }}>{qt.requesterCompanyName}</span>
            {qt.linkedRfqNo && (
              <span style={{ color: 'var(--text-3)' }}>
                {' '}· {labels.rfqPrefix} {qt.linkedRfqNo}
              </span>
            )}
          </div>
        ),
        sortable: true,
        minWidth: '220px',
      },
      {
        id: 'amount',
        header: labels.totalLabel,
        cell: (qt) => (
          <span className="tabular-nums font-medium" style={{ color: 'var(--text-1)' }}>
            {qt.totalAmount}
          </span>
        ),
        align: 'end',
        mono: true,
        sortable: true,
        width: '160px',
      },
      {
        id: 'validUntil',
        header: labels.validUntilHeader,
        cell: (qt) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {qt.validUntil ? new Date(qt.validUntil).toLocaleDateString('en-GB') : '—'}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '130px',
      },
      {
        id: 'owner',
        header: 'Owner',
        cell: (qt) => <span style={{ color: 'var(--text-2)' }}>{qt.responsibleUser}</span>,
        sortable: true,
        width: '160px',
      },
    ],
    [labels.statusHeader, labels.totalLabel, labels.validUntilHeader, labels.rfqPrefix],
  );

  return (
    <DataTable<QuotationListItem>
      id="quotations"
      rows={rows}
      total={total}
      limit={limit}
      offset={offset}
      columns={columns}
      rowKey={(qt) => qt.id}
      rowHref={(qt) => `/app/quotations/${qt.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
