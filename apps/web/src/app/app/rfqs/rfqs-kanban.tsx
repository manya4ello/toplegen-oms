'use client';

import {
  KanbanBoard,
  KanbanBadge,
  type KanbanCard,
  type KanbanColumn,
} from '@/components/kanban-board';
import type { RfqListItem } from '@/lib/domain';

/**
 * RFQ Kanban view — design brief §3.4 PIPELINE_KANBAN.
 *
 * RFQ has 13 fine-grained statuses; we collapse them to 6 visible
 * columns. Drag-drop sets the column's `transitionStatus` via the
 * existing PATCH /rfqs/:id/status endpoint.
 *
 * RFQ_COLUMNS terminal statuses (converted/lost) get separate columns
 * since they're meaningfully different to the user; closed/cancelled/
 * unresolved bucket into "Lost" since UI users rarely distinguish them
 * at the macro view.
 */

const RFQ_COLUMNS: KanbanColumn[] = [
  { id: 'new',           label: 'New',            tone: 'info',      matchStatuses: ['new'],                                  transitionStatus: 'new' },
  { id: 'under_review',  label: 'Under review',   tone: 'attention', matchStatuses: ['under_review'],                         transitionStatus: 'under_review' },
  { id: 'sourcing',      label: 'Sourcing',       tone: 'info',      matchStatuses: ['sourcing', 'in_progress', 'response_received', 'response_sent'], transitionStatus: 'sourcing' },
  { id: 'quoted',        label: 'Quoted',         tone: 'info',      matchStatuses: ['quoted'],                               transitionStatus: 'quoted' },
  { id: 'waiting',       label: 'Waiting',        tone: 'attention', matchStatuses: ['waiting_customer'],                     transitionStatus: 'waiting_customer' },
  { id: 'won',           label: 'Won',            tone: 'success',   matchStatuses: ['converted'],                            transitionStatus: 'converted' },
  { id: 'lost',          label: 'Lost',           tone: 'critical',  matchStatuses: ['lost', 'closed', 'cancelled', 'unresolved'], transitionStatus: 'lost' },
];

function initialsFromName(name: string | null | undefined): string {
  if (!name) return '';
  const parts = name.trim().split(/\s+/);
  if (parts.length >= 2) return ((parts[0]?.[0] ?? '') + (parts[parts.length - 1]?.[0] ?? '')).toUpperCase();
  return name.slice(0, 2).toUpperCase();
}

interface RfqsKanbanProps {
  rfqs: RfqListItem[];
  statusLabels: Record<string, string>;
}

export function RfqsKanban({ rfqs, statusLabels }: RfqsKanbanProps) {
  const cards: KanbanCard[] = rfqs.map((r) => ({
    id: r.id,
    status: r.status,
    title: r.requesterCompanyName + (r.requesterContactName ? ` · ${r.requesterContactName}` : ''),
    meta: `${r.rfqNo} · ${r.linesCount} lines`,
    badges: (
      <>
        {/* Show the raw status label so users see fine-grained status when collapsed */}
        <KanbanBadge tone={toneForRfqStatus(r.status)}>
          {statusLabels[r.status] ?? r.status}
        </KanbanBadge>
      </>
    ),
    ownerInitials: initialsFromName(r.responsibleUser),
    href: `/app/rfqs/${r.id}`,
  }));

  return (
    <KanbanBoard
      columns={RFQ_COLUMNS}
      cards={cards}
      canDrop={(card, col) => {
        // Don't allow dropping back into the same fine-grained status
        return col.transitionStatus !== card.status;
      }}
      onMove={async (cardId, _from, to) => {
        const res = await fetch(`/api/proxy/rfqs/${cardId}/status`, {
          method: 'PATCH',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ status: to }),
        });
        if (!res.ok) {
          const text = await res.text().catch(() => '');
          throw new Error(text || `HTTP ${res.status}`);
        }
      }}
    />
  );
}

function toneForRfqStatus(status: string): 'info' | 'attention' | 'success' | 'critical' | 'neutral' {
  switch (status) {
    case 'new':
    case 'sourcing':
    case 'in_progress':
    case 'response_received':
    case 'response_sent':
    case 'quoted':
      return 'info';
    case 'under_review':
    case 'waiting_customer':
      return 'attention';
    case 'converted':
      return 'success';
    case 'lost':
    case 'cancelled':
      return 'critical';
    default:
      return 'neutral';
  }
}
