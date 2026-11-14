'use client';

import { useState } from 'react';
import {
  LineItemEditor,
  type LineItemColumn,
  type LineItemRow,
} from '@/components/line-item-editor';
import type { ShipmentWorkspace } from '@/lib/domain';

/**
 * Read-only LineItemEditor proof-of-concept for Shipment loads (FEAT-080).
 *
 * Loads are not "lines" in the financial sense — they're packed units
 * with execution state (awaiting_dispatch / awaiting_receipt / ...) and
 * operator-assigned buckets. The grid is purely a horizontal alternative
 * to the card list; no totals row since money doesn't sum across loads.
 *
 * Per-row validation tier surfaces critical attention and on-hold loads:
 *   attentionLevel='critical' → tier 'error'
 *   attentionLevel='attention' → tier 'warning'
 *   executionState='on_hold' + operatorHoldReason → tier 'approval'
 */

type Load = ShipmentWorkspace['loads'][number];

type LoadRow = LineItemRow & {
  data: {
    loadRef: string;
    description: string;
    productName: string;
    quantity: number;
    uom: string;
    dispatchedQty: number;
    receivedQty: number;
    deliveredQty: number;
    remainingQty: number;
    executionState: string;
    operatorBucket: string;
    operatorPriority: string;
    recommendedAction: string;
  };
};

function rowFor(load: Load): LoadRow {
  let validation: LoadRow['validation'];
  if (load.attentionLevel === 'critical' || load.blockingReason) {
    validation = {
      tier: 'error',
      message: load.blockingReason ?? load.attentionReason ?? 'Critical attention',
    };
  } else if (load.attentionLevel === 'attention') {
    validation = { tier: 'warning', message: load.attentionReason ?? 'Needs attention' };
  } else if (load.executionState === 'on_hold' && load.operatorHoldReason) {
    validation = { tier: 'approval', message: `On hold: ${load.operatorHoldReason}` };
  }
  return {
    id: load.id,
    type: 'product',
    readOnly: true,
    validation,
    data: {
      loadRef: load.loadRef,
      description: load.description,
      productName: load.productName,
      quantity: load.quantity,
      uom: load.uom,
      dispatchedQty: load.dispatchedQty,
      receivedQty: load.receivedQty,
      deliveredQty: load.deliveredQty,
      remainingQty: load.remainingQty,
      executionState: load.executionState,
      operatorBucket: load.operatorBucket,
      operatorPriority: load.operatorPriority,
      recommendedAction: load.recommendedAction,
    },
  };
}

const COLUMNS: LineItemColumn<LoadRow>[] = [
  {
    id: 'loadRef',
    header: 'Load',
    kind: 'text',
    width: 110,
    accessor: (r) => r.data.loadRef,
  },
  {
    id: 'description',
    header: 'Description',
    kind: 'text',
    minWidth: 220,
    accessor: (r) => r.data.description,
  },
  {
    id: 'productName',
    header: 'Product',
    kind: 'text',
    minWidth: 180,
    accessor: (r) => r.data.productName,
  },
  {
    id: 'quantity',
    header: 'Qty',
    kind: 'number',
    width: 70,
    accessor: (r) => r.data.quantity,
  },
  {
    id: 'uom',
    header: 'UoM',
    kind: 'text',
    width: 60,
    accessor: (r) => r.data.uom,
  },
  {
    id: 'dispatchedQty',
    header: 'Dispatched',
    kind: 'number',
    width: 100,
    accessor: (r) => r.data.dispatchedQty,
  },
  {
    id: 'receivedQty',
    header: 'Received',
    kind: 'number',
    width: 90,
    accessor: (r) => r.data.receivedQty,
  },
  {
    id: 'deliveredQty',
    header: 'Delivered',
    kind: 'number',
    width: 90,
    accessor: (r) => r.data.deliveredQty,
  },
  {
    id: 'remainingQty',
    header: 'Remaining',
    kind: 'number',
    width: 90,
    accessor: (r) => r.data.remainingQty,
  },
  {
    id: 'executionState',
    header: 'State',
    kind: 'text',
    width: 140,
    accessor: (r) => r.data.executionState.replaceAll('_', ' '),
  },
  {
    id: 'operatorBucket',
    header: 'Bucket',
    kind: 'text',
    width: 130,
    accessor: (r) => r.data.operatorBucket.replaceAll('_', ' '),
  },
];

export function ShipmentLoadsGrid({ loads }: { loads: Load[] }) {
  const [rows, setRows] = useState<LoadRow[]>(() => loads.map(rowFor));

  return (
    <LineItemEditor<LoadRow>
      rows={rows}
      columns={COLUMNS}
      onChange={setRows}
      readOnly
      // No totals slot — load quantities don't sum to a meaningful single
      // number. Existing summary chips above the grid already roll up the
      // bucket / state counts.
    />
  );
}
