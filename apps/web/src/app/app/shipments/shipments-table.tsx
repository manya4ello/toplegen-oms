'use client';

// BUG-106 — see quotations-table.tsx for the pattern.

import { useMemo, type ReactNode } from 'react';
import { DataTable, type DataTableColumn } from '@/components/data-table';
import { useLocale } from '@/components/providers';
import { intakeCopy } from '@/lib/external-intake-copy';
import { StatusBadge } from '@/components/status-badge';
import { SHIPMENT_STATUS_LABEL } from '@/lib/labels';
import type { ShipmentListItem } from '@/lib/domain';

interface Labels {
  statusHeader: string;
  totalLabel: string;
  eta: string;
  poPrefix: string;
  soPrefix: string;
  searchPlaceholder: string;
}

interface Props {
  rows: ShipmentListItem[];
  searchValue?: string;
  primaryAction?: ReactNode;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  labels: Labels;
}

export function ShipmentsTable({
  rows,
  searchValue,
  primaryAction,
  empty,
  emptyFiltered,
  labels,
}: Props) {
  const { locale } = useLocale();
  const columns: DataTableColumn<ShipmentListItem>[] = useMemo(
    () => [
      {
        id: 'shipmentNo',
        header: 'Shipment',
        cell: (s) => <span className="font-semibold" style={{ color: 'var(--text-1)' }}>{s.shipmentNo}</span>,
        mono: true,
        sortable: true,
        width: '140px',
      },
      {
        id: 'status',
        header: labels.statusHeader,
        cell: (s) => <StatusBadge value={s.status} labelMap={{ ...SHIPMENT_STATUS_LABEL, historical_executed: intakeCopy(locale)('archive') }} />,
        sortable: true,
        width: '170px',
      },
      {
        id: 'route',
        header: 'Route',
        cell: (s) => (
          <div className="min-w-0 truncate">
            <span style={{ color: 'var(--text-1)' }}>{s.routeLabel}</span>
            {s.trackingRef && <span style={{ color: 'var(--text-3)' }}> · {s.trackingRef}</span>}
          </div>
        ),
        sortable: true,
        minWidth: '240px',
      },
      {
        id: 'linkedDoc',
        header: 'Linked',
        cell: (s) => (
          <span className="truncate" style={{ color: 'var(--text-3)' }}>
            {s.linkedPurchaseOrderNo && `${labels.poPrefix}: ${s.linkedPurchaseOrderNo}`}
            {s.linkedSalesOrderNo && `${labels.soPrefix}: ${s.linkedSalesOrderNo}`}
            {!s.linkedPurchaseOrderNo && !s.linkedSalesOrderNo && '—'}
          </span>
        ),
        mono: true,
        width: '160px',
      },
      {
        id: 'eta',
        header: labels.eta,
        cell: (s) => (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            {s.etaDate ? new Date(s.etaDate).toLocaleDateString('en-GB') : '—'}
          </span>
        ),
        align: 'end',
        sortable: true,
        width: '120px',
      },
      {
        id: 'owner',
        header: 'Owner',
        cell: (s) => <span style={{ color: 'var(--text-2)' }}>{s.logisticsOwner || '—'}</span>,
        sortable: true,
        width: '140px',
      },
    ],
    [locale, labels.statusHeader, labels.eta, labels.poPrefix, labels.soPrefix],
  );

  return (
    <DataTable<ShipmentListItem>
      id="shipments"
      rows={rows}
      total={rows.length}
      limit={rows.length || 1}
      offset={0}
      columns={columns}
      rowKey={(s) => s.id}
      rowHref={(s) => `/app/shipments/${s.id}`}
      searchPlaceholder={labels.searchPlaceholder}
      searchValue={searchValue}
      primaryAction={primaryAction}
      empty={empty}
      emptyFiltered={emptyFiltered}
      totalLabel={labels.totalLabel}
    />
  );
}
