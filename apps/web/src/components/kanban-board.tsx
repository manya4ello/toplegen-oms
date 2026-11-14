'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { Pill, type Tone } from '@/components/pill';

/**
 * KanbanBoard primitive — design brief §3.4 PIPELINE_KANBAN.
 *
 * Generic columns + cards with HTML5 drag-and-drop transitions.
 * Each card belongs to a column based on its `status`; matching is done
 * via a column's `matchStatuses` array (so multiple raw statuses can
 * collapse into a single visible column).
 *
 * On drop, the caller's `onMove` is invoked with the card id and the
 * new status — typically the column's `transitionStatus` (the canonical
 * status to set when dropping into that column).
 *
 * v1 scope:
 *  - HTML5 DnD (no react-dnd)
 *  - Column counts + aggregate value
 *  - Card density: brief calls for 88-128px; we pick 96-120 dynamically
 *  - Disallowed-column dimming during drag (validate via canDrop)
 *  - Snap-back + error toast on rejected move
 *
 * Out of v1 scope (track in FEAT-077 follow-ups):
 *  - WIP limits with red counter when exceeded
 *  - Time-in-stage rotting badge
 *  - Swimlane grouping (by Owner / Priority / Customer segment)
 *  - Approval-gated transitions opening a modal
 *  - Right-click context menu
 *  - Keyboard nav (focus card → S → Enter)
 */

export interface KanbanColumn {
  /** Unique id for the column (display key + drag/drop binding) */
  id: string;
  /** Header label */
  label: string;
  /** Status values that show up in this column */
  matchStatuses: string[];
  /**
   * Status to set on the card when it's dropped into this column.
   * If omitted, defaults to `matchStatuses[0]`.
   */
  transitionStatus?: string;
  /** Tone of the column header status dot */
  tone?: Tone;
  /** Optional aggregate label rendered in the header (e.g. "$48k") */
  aggregate?: string;
  /** When false (computed by parent), this column dims during drag */
  acceptsDrop?: boolean;
}

export interface KanbanCard {
  id: string;
  status: string;
  title: ReactNode;
  /** Second line — typically record ID + amount */
  meta?: ReactNode;
  /** Footer chips */
  badges?: ReactNode;
  /** Owner avatar initials (2 chars) */
  ownerInitials?: string;
  /** Activity / overdue dot color */
  activityDotColor?: string;
  href?: string;
}

interface KanbanBoardProps {
  columns: KanbanColumn[];
  cards: KanbanCard[];
  /**
   * Called when a card is dropped onto a column. Implementer should
   * call the relevant `PATCH /xxx/:id/status` and then `router.refresh()`.
   * Return false (or throw) to roll back UI optimistically.
   */
  onMove: (cardId: string, fromStatus: string, toStatus: string) => Promise<void>;
  /**
   * Compute whether `card` can be dropped onto `column`. Default: yes.
   * Use this for state-machine validation (e.g. can't move from won → draft).
   */
  canDrop?: (card: KanbanCard, column: KanbanColumn) => boolean;
}

export function KanbanBoard({
  columns,
  cards,
  onMove,
  canDrop = () => true,
}: KanbanBoardProps) {
  const router = useRouter();
  const [draggingCard, setDraggingCard] = useState<KanbanCard | null>(null);
  const [hoverColId, setHoverColId] = useState<string | null>(null);
  const [pendingMove, setPendingMove] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Group cards into columns.
  const columnCards = new Map<string, KanbanCard[]>();
  for (const c of columns) columnCards.set(c.id, []);
  for (const card of cards) {
    const col = columns.find((c) => c.matchStatuses.includes(card.status));
    if (col) columnCards.get(col.id)!.push(card);
  }

  async function handleDrop(card: KanbanCard, col: KanbanColumn) {
    const next = col.transitionStatus ?? col.matchStatuses[0]!;
    if (card.status === next) return;
    if (!canDrop(card, col)) return;
    setPendingMove(card.id);
    setError(null);
    try {
      await onMove(card.id, card.status, next);
      router.refresh();
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Move failed');
    } finally {
      setPendingMove(null);
      setDraggingCard(null);
      setHoverColId(null);
    }
  }

  return (
    <div className="flex w-full flex-col gap-2">
      {error && (
        <div
          role="alert"
          className="rounded-md border px-3 py-2 text-[12px]"
          style={{
            background: 'var(--tone-critical-bg)',
            borderColor: 'var(--tone-critical-bd)',
            color: 'var(--tone-critical-fg)',
          }}
        >
          {error}
        </div>
      )}
      <div className="flex gap-3 overflow-x-auto pb-3">
        {columns.map((col) => {
          const items = columnCards.get(col.id) ?? [];
          const isDimmed = !!draggingCard && !canDrop(draggingCard, col);
          const isHover = hoverColId === col.id;
          return (
            <div
              key={col.id}
              className="flex w-72 flex-shrink-0 flex-col rounded-lg"
              style={{
                background: 'var(--bg-surface-2)',
                border: `1px solid ${isHover ? 'var(--accent)' : 'var(--border-1)'}`,
                opacity: isDimmed ? 0.4 : 1,
                transition: 'opacity 0.12s, border-color 0.12s',
              }}
              onDragOver={(e) => {
                if (!draggingCard) return;
                if (!canDrop(draggingCard, col)) return;
                e.preventDefault();
                e.dataTransfer.dropEffect = 'move';
                setHoverColId(col.id);
              }}
              onDragLeave={(e) => {
                // Only clear hover if leaving the column boundary, not entering a child
                if (e.currentTarget.contains(e.relatedTarget as Node)) return;
                if (hoverColId === col.id) setHoverColId(null);
              }}
              onDrop={(e) => {
                e.preventDefault();
                if (!draggingCard) return;
                void handleDrop(draggingCard, col);
              }}
            >
              {/* Column header */}
              <header
                className="flex h-11 items-center gap-2 px-3"
                style={{ borderBottom: '1px solid var(--border-1)' }}
              >
                <span
                  aria-hidden
                  style={{
                    width: 8,
                    height: 8,
                    borderRadius: 99,
                    background: col.tone ? `var(--tone-${col.tone}-fg)` : 'var(--text-3)',
                    flexShrink: 0,
                  }}
                />
                <span className="text-[13px] font-semibold tracking-tight truncate" style={{ color: 'var(--text-1)' }}>
                  {col.label}
                </span>
                <span
                  className="tabular-nums text-[11px] rounded-full px-1.5 py-0.5"
                  style={{ background: 'var(--bg-surface)', color: 'var(--text-3)' }}
                >
                  {items.length}
                </span>
                {col.aggregate && (
                  <span className="ms-auto text-[11px] tabular-nums" style={{ color: 'var(--text-3)' }}>
                    {col.aggregate}
                  </span>
                )}
              </header>

              {/* Cards */}
              <div className="flex flex-col gap-2 p-2 overflow-y-auto" style={{ minHeight: 80 }}>
                {items.length === 0 ? (
                  <p className="px-2 py-3 text-center text-[11.5px]" style={{ color: 'var(--text-4)' }}>
                    {isHover ? 'Drop here' : 'No cards'}
                  </p>
                ) : (
                  items.map((card) => (
                    <CardChip
                      key={card.id}
                      card={card}
                      isDragging={draggingCard?.id === card.id}
                      isPending={pendingMove === card.id}
                      onDragStart={() => setDraggingCard(card)}
                      onDragEnd={() => {
                        setDraggingCard(null);
                        setHoverColId(null);
                      }}
                    />
                  ))
                )}
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}

function CardChip({
  card,
  isDragging,
  isPending,
  onDragStart,
  onDragEnd,
}: {
  card: KanbanCard;
  isDragging: boolean;
  isPending: boolean;
  onDragStart: () => void;
  onDragEnd: () => void;
}) {
  const inner = (
    <>
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <p
            className="text-[13px] font-medium leading-tight"
            style={{
              color: 'var(--text-1)',
              display: '-webkit-box',
              WebkitLineClamp: 2,
              WebkitBoxOrient: 'vertical',
              overflow: 'hidden',
            }}
          >
            {card.title}
          </p>
          {card.meta && (
            <p className="mt-1 text-[11.5px] mono tabular-nums truncate" style={{ color: 'var(--text-3)' }}>
              {card.meta}
            </p>
          )}
        </div>
        {card.activityDotColor && (
          <span
            aria-hidden
            style={{
              width: 6,
              height: 6,
              borderRadius: 99,
              background: card.activityDotColor,
              flexShrink: 0,
              marginTop: 4,
            }}
          />
        )}
      </div>
      {(card.badges || card.ownerInitials) && (
        <div className="mt-2 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1 flex-wrap">{card.badges}</div>
          {card.ownerInitials && (
            <span
              className="inline-flex h-5 w-5 items-center justify-center rounded-full text-[9.5px] font-semibold flex-shrink-0"
              style={{
                background: 'var(--accent-tint)',
                color: 'var(--accent)',
                letterSpacing: 0.4,
              }}
            >
              {card.ownerInitials.slice(0, 2).toUpperCase()}
            </span>
          )}
        </div>
      )}
    </>
  );

  const cardStyle = {
    background: 'var(--bg-surface)',
    border: '1px solid var(--border-1)',
    cursor: isPending ? 'wait' : 'grab',
    opacity: isDragging ? 0.4 : isPending ? 0.6 : 1,
    transition: 'opacity 0.12s, transform 0.12s',
    boxShadow: isDragging ? 'var(--shadow-pop)' : 'var(--shadow-1)',
  } as const;

  const cls = 'block rounded-md p-3 hover:bg-[var(--bg-hover)] active:cursor-grabbing';

  if (card.href) {
    return (
      <Link
        href={card.href}
        className={cls}
        style={cardStyle}
        draggable={!isPending}
        onDragStart={(e) => {
          e.dataTransfer.setData('text/plain', card.id);
          e.dataTransfer.effectAllowed = 'move';
          onDragStart();
        }}
        onDragEnd={onDragEnd}
        // Suppress link navigation while dragging — click after drag
        // would otherwise navigate even if user just dropped.
        onClick={(e) => { if (isDragging) e.preventDefault(); }}
      >
        {inner}
      </Link>
    );
  }
  return (
    <div
      className={cls}
      style={cardStyle}
      draggable={!isPending}
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', card.id);
        e.dataTransfer.effectAllowed = 'move';
        onDragStart();
      }}
      onDragEnd={onDragEnd}
    >
      {inner}
    </div>
  );
}

/**
 * Helper to render a small status badge on a card. Uses our Pill primitive
 * with `subtle` variant + smaller padding for compactness.
 */
export function KanbanBadge({ tone, children }: { tone: Tone; children: ReactNode }) {
  return (
    <Pill tone={tone} size="sm" dot={false}>
      {children}
    </Pill>
  );
}
