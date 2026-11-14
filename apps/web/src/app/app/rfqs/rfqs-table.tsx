'use client';

// BUG-106 — see quotations-table.tsx for the pattern. RFQ is the most complex
// list page: in addition to columns/rowKey/rowHref it also passes peekTitle
// and renderPeek functions to <DataTable> for the Space-key drawer preview.
// All of these live here, on the client side.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { StatusBadge } from '@/components/status-badge';
import type { RfqListItem } from '@/lib/domain';

interface Labels {
  statusHeader: string;
  totalLabel: string;
  date: string;
  lines: string;
  owner: string;
  searchPlaceholder: string;
  /** API enum → display string for status badges + peek drawer */
  statusLabels: Record<string, string>;
}

interface Props {
  rows: RfqListItem[];
  total: number;
  limit: number;
  offset: number;
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function RfqsTable({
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
  const columns: DataTableColumn<RfqListItem>[] = useMemo(
    () => [
      {
        id: 'rfqNo',
        header: 'RFQ',
        cell: (rfq) => <span className="font-semibold" style={{ color: 'var(--text-1)' }}>{rfq.rfqNo}</span>,
        mono: true,
        sortable: true,
        width: '140px',
      },
      {
        id: 'status',
        header: labels.statusHeader,
        cell: (rfq) => <StatusBadge value={rfq.status} labelMap={labels.statusLabels} />,
        sortable: true,
        width: '160px',
      },
      {
        id: 'customer',
        header: 'Customer',
        cell: (rfq) => (
          <div className="min-w-0 truncate">
            <span style={{ color: 'var(--text-1)' }}>{rfq.requesterCompanyName}</span>
            {rfq.requesterContactName && (
              <span style={{ color: 'var(--text-3)' }}> · {rfq.requesterContactName}</span>
            )}
          </div>
        ),
        sortable: true,
        minWidth: '200px',
      },
      {
        id: 'lines',
        header: labels.lines,
        cell: (rfq) => <span className="tabular-nums">{rfq.linesCount}</span>,
        align: 'end',
        mono: true,
        sortable: true,
        width: '80px',
      },
      {
        id: 'owner',
        header: labels.owner,
        cell: (rfq) => <span style={{ color: 'var(--text-2)' }}>{rfq.responsibleUser}</span>,
        sortable: true,
        width: '160px',
      },
      {
        id: 'receivedAt',
        header: labels.date,
        cell: (rfq) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {new Date(rfq.receivedAt).toLocaleDateString('en-GB')}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '110px',
      },
    ],
    [labels.statusHeader, labels.statusLabels, labels.lines, labels.owner, labels.date],
  );

  return (
    <DataTable<RfqListItem>
      id="rfqs"
      rows={rows}
      total={total}
      limit={limit}
      offset={offset}
      columns={columns}
      rowKey={(rfq) => rfq.id}
      rowHref={(rfq) => `/app/rfqs/${rfq.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      peekTitle={(rfq) => `RFQ ${rfq.rfqNo}`}
      renderPeek={(rfq) => (
        <dl className="grid grid-cols-[120px_1fr] gap-y-2 text-[13px]" style={{ color: 'var(--text-1)' }}>
          <dt style={{ color: 'var(--text-3)' }}>{labels.statusHeader}</dt>
          <dd><StatusBadge value={rfq.status} labelMap={labels.statusLabels} /></dd>
          <dt style={{ color: 'var(--text-3)' }}>Customer</dt>
          <dd>{rfq.requesterCompanyName}</dd>
          {rfq.requesterContactName && (
            <>
              <dt style={{ color: 'var(--text-3)' }}>Contact</dt>
              <dd>{rfq.requesterContactName}</dd>
            </>
          )}
          <dt style={{ color: 'var(--text-3)' }}>{labels.lines}</dt>
          <dd className="tabular-nums">{rfq.linesCount}</dd>
          <dt style={{ color: 'var(--text-3)' }}>{labels.owner}</dt>
          <dd>{rfq.responsibleUser}</dd>
          <dt style={{ color: 'var(--text-3)' }}>{labels.date}</dt>
          <dd className="tabular-nums">{new Date(rfq.receivedAt).toLocaleDateString('en-GB')}</dd>
        </dl>
      )}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
