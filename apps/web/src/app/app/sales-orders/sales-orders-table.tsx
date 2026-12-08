'use client';

// BUG-106 — column defs / rowKey / rowHref are functions; Next.js 16 + React 19
// forbid passing them across the server→client boundary. This client wrapper
// owns those bits while page.tsx stays a server component for auth + fetch.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { useLocale } from '@/components/providers';
import { intakeCopy } from '@/lib/external-intake-copy';
import { StatusBadge } from '@/components/status-badge';
import { SALES_ORDER_STATUS_LABEL } from '@/lib/labels';
import type { SalesOrderListItem } from '@/lib/domain';
import { salesOrderNotesCopy } from './sales-order-notes-copy';

interface Labels {
  statusHeader: string;
  totalLabel: string;
  promisedDateHeader: string;
  quotePrefix: string;
  searchPlaceholder: string;
}

interface Props {
  rows: SalesOrderListItem[];
  total: number;
  limit: number;
  offset: number;
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function SalesOrdersTable({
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
  const { locale } = useLocale();
  const columns: DataTableColumn<SalesOrderListItem>[] = useMemo(
    () => [
      {
        id: 'orderNo',
        header: 'Order',
        cell: (o) => (
          <span className="font-semibold" style={{ color: 'var(--text-1)' }}>{o.orderNo}</span>
        ),
        mono: true,
        sortable: true,
        width: '140px',
      },
      {
        id: 'status',
        header: labels.statusHeader,
        cell: (o) => <StatusBadge value={o.status} labelMap={{ ...SALES_ORDER_STATUS_LABEL, historical_executed: intakeCopy(locale)('archive') }} />,
        sortable: true,
        width: '170px',
      },
      {
        id: 'customer',
        header: 'Customer',
        cell: (o) => (
          <div className="min-w-0 truncate">
            <span style={{ color: 'var(--text-1)' }}>{o.customerCompanyName}</span>
            {o.poBuyer && !o.companyId && <span className="block whitespace-normal text-xs font-medium text-amber-700 dark:text-amber-300">{intakeCopy(locale)('unboundBuyer')}</span>}
            {o.linkedQuotationNo && (
              <span style={{ color: 'var(--text-3)' }}> · {labels.quotePrefix} {o.linkedQuotationNo}</span>
            )}
          </div>
        ),
        sortable: true,
        minWidth: '220px',
      },
      {
        id: 'amount',
        header: labels.totalLabel,
        cell: (o) => (
          <span className="tabular-nums font-medium" style={{ color: 'var(--text-1)' }}>
            {o.totalAmount}
          </span>
        ),
        align: 'end',
        mono: true,
        sortable: true,
        width: '160px',
      },
      {
        id: 'promisedDate',
        header: labels.promisedDateHeader,
        cell: (o) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {o.promisedDate ? new Date(o.promisedDate).toLocaleDateString('en-GB', { timeZone: 'UTC' })
              : o.sourceType === 'customer_purchase_order' && o.origin !== 'external_history' ? salesOrderNotesCopy[locale].unconfirmed : '—'}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '130px',
      },
      {
        id: 'owner',
        header: 'Owner',
        cell: (o) => <span style={{ color: 'var(--text-2)' }}>{o.responsibleUser}</span>,
        sortable: true,
        width: '160px',
      },
    ],
    [locale, labels.statusHeader, labels.totalLabel, labels.promisedDateHeader, labels.quotePrefix],
  );

  return (
    <DataTable<SalesOrderListItem>
      id="sales-orders"
      rows={rows}
      total={total}
      limit={limit}
      offset={offset}
      columns={columns}
      rowKey={(o) => o.id}
      rowHref={(o) => `/app/sales-orders/${o.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
