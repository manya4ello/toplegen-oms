'use client';

import { SupplierTierSummary } from "@/components/supplier-price-schedule";
import { useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import Link from 'next/link';
import type {
  ComparisonCell,
  ComparisonItem,
  ComparisonMatrix,
  ComparisonSupplier,
  PurchaseOrderConversionResult,
} from '@/lib/domain';
import { Pill } from '@/components/pill';
import { useLocale } from '@/components/providers';
import { rowsToTsv } from '@/components/line-item-editor';
import {
  awardQuantityIssue,
  getAwardQuantityRule,
  visibleAwardQuantityIssue,
} from './comparison-award-quantity';

/**
 * Comparison matrix grid (FEAT-088 / Brief 2 §3.x DECISION_MATRIX).
 *
 * Two award modes:
 *   - single: one supplier per row, click selects (deselects when clicked
 *     again). Fastest path — defaults qty to the full remaining demand.
 *   - split: each cell has an editable qty input; sum across a row may not
 *     exceed `needQty - awardedQty`. Awards multiple suppliers per row.
 *
 * Selection model is a single `Map<itemId, Map<offerId, qty>>` for both
 * modes, so the SelectionSummary and the award POST can stay mode-agnostic.
 *
 * Layout: CSS grid with the first column fixed to 320px (item label) and
 * each supplier as a 220px column. The whole grid scrolls horizontally
 * inside its parent — header and item-label column stay sticky.
 */

const ITEM_COL_WIDTH = 320;
const SUPPLIER_COL_WIDTH = 220;
const ROW_HEIGHT = 116;
const EPSILON = 1e-6;

type SelectionMap = Map<string, Map<string, number>>;
type AwardMode = 'single' | 'split';

interface Props {
  matrix: ComparisonMatrix;
}

const qualificationReasons: Record<string, [string, string, string]> = {
  approved: ['Supplier approved','Поставщик допущен','הספק מאושר'],
  exception: ['Temporary supplier exception','Временное исключение','חריג ספק זמני'],
  blocked: ['Supplier blocked','Поставщик заблокирован','הספק חסום'],
  expired: ['Supplier approval expired','Срок допуска истёк','אישור הספק פג'],
  not_evaluated: ['Supplier evaluation required','Требуется оценка поставщика','נדרשת הערכת ספק'],
  product_unverified: ['Catalog product required','Укажите товар каталога','נדרש מוצר קטלוגי'],
  supplier_unverified: ['Verified supplier required','Укажите поставщика из CRM','יש לזהות את הספק'],
};

function QualificationStatus({cell}: {cell: ComparisonCell}) {
  const { locale } = useLocale();
  if (!cell.qualification) return null;
  return <span style={{ color: cell.qualification.allowed ? 'var(--text-2)' : 'var(--tone-critical-fg)' }}>
    {qualificationReasons[cell.qualification.reason]?.[locale === 'ru' ? 1 : locale === 'he' ? 2 : 0] ?? cell.qualification.reason}
  </span>;
}

function QualificationLink({companyId, children}: {companyId: string; children?: string}) {
  const { locale } = useLocale();
  return <Link className="underline underline-offset-2" href={`/app/companies/${companyId}?tab=procurement#supplier-qualification`}>
    {children ?? (locale === 'ru' ? 'Открыть допуск поставщика' : locale === 'he' ? 'פתיחת אישור ספק' : 'View supplier qualification')}
  </Link>;
}

function hasCurrentPrice(cell: ComparisonCell) {
  return cell.unitPriceBase !== null && (!cell.validUntil || Date.parse(cell.validUntil) > Date.now());
}

export function ComparisonMatrix({ matrix }: Props) {
  const router = useRouter();
  const { items, suppliers, cells, demandGroup } = matrix;
  const [mode, setMode] = useState<AwardMode>('single');
  const [selection, setSelection] = useState<SelectionMap>(() => new Map());
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [converting, setConverting] = useState(false);
  const [conversionError, setConversionError] = useState<string | null>(null);
  const [createdPurchaseOrders, setCreatedPurchaseOrders] = useState<
    PurchaseOrderConversionResult['purchaseOrders']
  >([]);
  const awardOperation = useRef<{ fingerprint: string; key: string } | null>(null);
  const conversionOperation = useRef<string | null>(null);
  const awardableOfferIds = useMemo(
    () => new Set(suppliers.filter((supplier) => supplier.status === 'reviewed').map((supplier) => supplier.offerId)),
    [suppliers],
  );
  const itemIndex = useMemo(
    () => new Map(items.map((item) => [item.id, item])),
    [items],
  );

  // Index cells by (item, supplier) for O(1) lookup at render.
  const cellIndex = useMemo(() => {
    const map = new Map<string, ComparisonCell>();
    for (const cell of cells) {
      map.set(`${cell.demandItemId}|${cell.offerId}`, cell);
    }
    return map;
  }, [cells]);
  const cellsByItem = useMemo(() => {
    const map = new Map<string, ComparisonCell[]>();
    for (const cell of cells) {
      const existing = map.get(cell.demandItemId);
      if (existing) existing.push(cell);
      else map.set(cell.demandItemId, [cell]);
    }
    return map;
  }, [cells]);

  // Per-row analysis: cheapest + fastest offer for each demand item.
  const rowAnalysis = useMemo(() => {
    const map = new Map<string, { cheapest: string | null; fastest: string | null }>();
    for (const item of items) {
      const remaining = Math.max(0, item.needQty - item.awardedQty);
      const itemCells = (cellsByItem.get(item.id) ?? []).filter(
        (cell) =>
          cell.demandItemId === item.id &&
          awardableOfferIds.has(cell.offerId) &&
          hasCurrentPrice(cell) &&
          cell.qualification?.allowed !== false &&
          getAwardQuantityRule(cell, remaining).hasValidQuantity,
      );
      if (itemCells.length === 0) {
        map.set(item.id, { cheapest: null, fastest: null });
        continue;
      }
      const cheapest = itemCells.reduce((min, c) =>
        c.unitPriceBase! < min.unitPriceBase! ? c : min,
      );
      const fastestCells = itemCells.filter((c) => c.leadDays !== null);
      const fastest = fastestCells.length
        ? fastestCells.reduce((min, c) =>
            (c.leadDays ?? Infinity) < (min.leadDays ?? Infinity) ? c : min,
          )
        : null;
      map.set(item.id, {
        cheapest: cheapest.offerId,
        fastest: fastest?.offerId ?? null,
      });
    }
    return map;
  }, [items, cellsByItem, awardableOfferIds]);

  /* ── Mutators ─────────────────────────────────────────────────────── */

  function pickSingle(item: ComparisonItem, offerId: string) {
    if (!awardableOfferIds.has(offerId)) return;
    const cell = cellIndex.get(`${item.id}|${offerId}`);
    if (!cell || !hasCurrentPrice(cell) || cell.qualification?.allowed === false) return;
    const remaining = Math.max(0, item.needQty - item.awardedQty);
    const issue = cell ? awardQuantityIssue(cell, remaining, remaining) : 'Offer line is unavailable.';
    if (issue) {
      setError(issue);
      return;
    }
    setError(null);
    setSelection((prev) => {
      const next = new Map(prev);
      const existing = next.get(item.id);
      if (existing && existing.has(offerId) && existing.size === 1) {
        next.delete(item.id); // toggle off
      } else {
        next.set(item.id, new Map([[offerId, Math.max(0, item.needQty - item.awardedQty)]]));
      }
      return next;
    });
  }

  function setSplit(item: ComparisonItem, offerId: string, qty: number) {
    if (!awardableOfferIds.has(offerId)) return;
    const cell = cellIndex.get(`${item.id}|${offerId}`);
    if (qty > 0 && (!cell || !hasCurrentPrice(cell) || cell.qualification?.allowed === false)) return;
    setSelection((prev) => {
      const next = new Map(prev);
      const innerOriginal = next.get(item.id) ?? new Map<string, number>();
      const inner = new Map(innerOriginal);
      if (qty <= 0 || Number.isNaN(qty)) {
        inner.delete(offerId);
      } else {
        inner.set(offerId, qty);
      }
      // Enforce sum ≤ remaining; clamp the just-edited cell down if needed.
      const remaining = Math.max(0, item.needQty - item.awardedQty);
      const otherSum = Array.from(inner.entries())
        .filter(([id]) => id !== offerId)
        .reduce((sum, [, q]) => sum + q, 0);
      const headroom = remaining - otherSum;
      if (qty > headroom) {
        inner.set(offerId, Math.max(0, headroom));
      }
      if (inner.size === 0) next.delete(item.id);
      else next.set(item.id, inner);
      return next;
    });
  }

  function clearSelection() {
    setSelection(new Map());
    setError(null);
  }

  /* ── Award action ─────────────────────────────────────────────────── */

  // The backend supports partial awards safely. This screen deliberately
  // requires every open row to be allocated before one atomic save so the
  // operator cannot accidentally leave hidden unsourced demand behind.
  const decisions = useMemo(() => {
    const out: Array<{
      demandItemId: string;
      splits: Array<{ offerLineId: string; qty: number }>;
    }> = [];
    for (const [itemId, inner] of selection.entries()) {
      const splits: Array<{ offerLineId: string; qty: number }> = [];
      for (const [offerId, qty] of inner.entries()) {
        if (qty <= 0) continue;
        const cell = cellIndex.get(`${itemId}|${offerId}`);
        if (!cell || !hasCurrentPrice(cell) || !awardableOfferIds.has(offerId) || cell.qualification?.allowed === false) continue;
        const item = itemIndex.get(itemId);
        if (!item) continue;
        const remaining = Math.max(0, item.needQty - item.awardedQty);
        if (awardQuantityIssue(cell, qty, remaining)) continue;
        splits.push({ offerLineId: cell.offerLineId, qty });
      }
      if (splits.length > 0) out.push({ demandItemId: itemId, splits });
    }
    return out;
  }, [selection, cellIndex, itemIndex, awardableOfferIds]);

  const allRowsAwarded = useMemo(() => {
    if (decisions.length !== items.filter((i) => i.awardedQty < i.needQty - EPSILON).length) return false;
    for (const decision of decisions) {
      const item = itemIndex.get(decision.demandItemId);
      if (!item) return false;
      const totalSplit = decision.splits.reduce((sum, s) => sum + s.qty, 0);
      const remaining = Math.max(0, item.needQty - item.awardedQty);
      if (Math.abs(totalSplit - remaining) > EPSILON) return false;
    }
    return true;
  }, [decisions, items, itemIndex]);

  /**
   * Export the matrix to a TSV blob and trigger a browser download. Excel
   * and Google Sheets both accept TSV via clipboard or as a .tsv file
   * import. Each cell carries the unit price + currency + lead-time + MOQ
   * so the export is self-contained outside the app.
   */
  function handleExport() {
    const header = ['Item', 'SKU', 'Need', 'UoM', ...suppliers.map((s) => `${s.name} (${s.currency})`)];
    const rows: string[][] = [header];
    for (const item of items) {
      const row: string[] = [
        item.description,
        item.sku ?? '',
        String(item.needQty),
        item.uom,
      ];
      for (const supplier of suppliers) {
        const cell = cellIndex.get(`${item.id}|${supplier.offerId}`);
        if (!cell) {
          row.push('— no offer —');
        } else {
          const parts: string[] = [
            `${cell.unitPrice.toFixed(2)} ${cell.currency}`,
          ];
          if (cell.leadDays !== null) parts.push(`LT ${cell.leadDays}d`);
          if (cell.moq !== null) parts.push(`MOQ ${cell.moq}`);
          if (cell.validUntil) {
            const expired = new Date(cell.validUntil) < new Date();
            parts.push(expired ? 'EXPIRED' : `Valid ${new Date(cell.validUntil).toLocaleDateString('en-GB')}`);
          }
          row.push(parts.join(' · '));
        }
      }
      rows.push(row);
    }
    const tsv = rowsToTsv(rows);
    const blob = new Blob([tsv], { type: 'text/tab-separated-values;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    const slug = demandGroup.label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
    const stamp = new Date().toISOString().slice(0, 10);
    link.download = `comparison-${slug || demandGroup.id.slice(0, 8)}-${stamp}.tsv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  }

  /**
   * Forward a question about this matrix to the AgentWidget. Same channel
   * as the command palette `?` prefix (FEAT-075) — the agent host listens
   * to `toplegen:ask-ai` and pops itself open with the question prefilled.
   */
  function handleAskAi() {
    if (typeof window === 'undefined') return;
    const cheapestSupplier = items
      .map((item) => {
        const cheapest = rowAnalysis.get(item.id)?.cheapest;
        const cell = cheapest ? cellIndex.get(`${item.id}|${cheapest}`) : null;
        const supplier = cheapest ? suppliers.find((s) => s.offerId === cheapest) : null;
        return supplier ? `${item.description} → ${supplier.name} @ ${cell?.unitPrice ?? '?'} ${cell?.currency ?? ''}` : null;
      })
      .filter((line): line is string => line !== null)
      .join('\n');
    const question = `For comparison group "${demandGroup.label}" with ${items.length} items × ${suppliers.length} suppliers, the cheapest by-row picks are:\n${cheapestSupplier}\n\nWhich award strategy minimises total cost given lead times and MOQs?`;
    window.dispatchEvent(new CustomEvent('toplegen:ask-ai', { detail: { question } }));
  }

  async function handleAward() {
    if (decisions.length === 0 || submitting) return;
    const awards = decisions.flatMap((decision) => decision.splits);
    const fingerprint = JSON.stringify(awards);
    if (awardOperation.current?.fingerprint !== fingerprint) {
      awardOperation.current = {
        fingerprint,
        key: `comparison-award:${crypto.randomUUID()}`,
      };
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/proxy/procurement/comparison/${demandGroup.id}/award`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': awardOperation.current.key,
          },
          body: JSON.stringify({ awards }),
        },
      );
      if (!res.ok) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? `Award failed (${res.status})`);
      }
      router.refresh();
      setSelection(new Map());
      awardOperation.current = null;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Award failed');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreatePurchaseOrders() {
    if (converting || demandGroup.status !== 'awarded') return;
    conversionOperation.current ??=
      `purchase-order-conversion:${crypto.randomUUID()}`;
    setConverting(true);
    setConversionError(null);
    try {
      const response = await fetch(
        `/api/proxy/procurement/demand-groups/${demandGroup.id}/purchase-orders`,
        {
          method: 'POST',
          credentials: 'include',
          headers: { 'Idempotency-Key': conversionOperation.current },
        },
      );
      const body = (await response.json().catch(() => null)) as
        | PurchaseOrderConversionResult
        | { message?: string }
        | null;
      if (!response.ok || !body || !('purchaseOrders' in body)) {
        throw new Error(
          body && 'message' in body && body.message
            ? body.message
            : `Purchase-order conversion failed (${response.status})`,
        );
      }
      setCreatedPurchaseOrders(body.purchaseOrders);
      conversionOperation.current = null;
      router.refresh();
    } catch (err) {
      setConversionError(
        err instanceof Error ? err.message : 'Purchase-order conversion failed',
      );
    } finally {
      setConverting(false);
    }
  }

  /* ── Empty states ─────────────────────────────────────────────────── */

  if (items.length === 0) {
    return (
      <EmptyShell text="Demand group is empty — add lines to start comparing." />
    );
  }
  if (suppliers.length === 0) {
    return (
      <EmptyShell text="No supplier offers received yet. Send inquiries from the Procurement workspace to populate this matrix." />
    );
  }

  // Cheapest-row total used as the "vs cheapest" baseline in the summary.
  const totalDemandValue = items.reduce((sum, item) => {
    const cheapest = rowAnalysis.get(item.id)?.cheapest;
    if (!cheapest) return sum;
    const cell = cellIndex.get(`${item.id}|${cheapest}`);
    if (!cell) return sum;
    return sum + (cell.unitPriceBase ?? 0) * item.needQty;
  }, 0);

  /* ── Render ───────────────────────────────────────────────────────── */

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <ToolbarRow
        mode={mode}
        setMode={(next) => {
          setMode(next);
          // Switching to single mode collapses any per-row split with >1
          // entries — keep the highest-qty supplier so the user doesn't
          // lose their decision wholesale.
          if (next === 'single') {
            setSelection((prev) => {
              const result: SelectionMap = new Map();
              for (const [itemId, inner] of prev.entries()) {
                if (inner.size === 0) continue;
                const top = Array.from(inner.entries()).reduce((best, cur) =>
                  cur[1] > best[1] ? cur : best,
                );
                const item = items.find((i) => i.id === itemId);
                if (!item) continue;
                result.set(itemId, new Map([[top[0], item.needQty - item.awardedQty]]));
              }
              return result;
            });
          }
        }}
        clearable={selection.size > 0}
        onClear={clearSelection}
        canAward={allRowsAwarded && decisions.length > 0 && !submitting}
        submitting={submitting}
        error={error}
        onAward={handleAward}
        onExport={handleExport}
        onAskAi={handleAskAi}
        groupStatus={demandGroup.status}
      />

      {demandGroup.status === 'awarded' && (
        <AwardConversionPanel
          converting={converting}
          error={conversionError}
          purchaseOrders={createdPurchaseOrders}
          onConvert={handleCreatePurchaseOrders}
        />
      )}

      <SelectionSummary
        items={items}
        suppliers={suppliers}
        cellIndex={cellIndex}
        selection={selection}
        baseCurrency={demandGroup.baseCurrency}
        cheapestTotal={totalDemandValue}
      />

      {/* Desktop / wide viewport — full matrix grid */}
      <div
        className="hidden lg:block"
        style={{
          background: 'var(--bg-surface)',
          border: '1px solid var(--border-1)',
          borderRadius: 12,
          overflow: 'auto',
          maxHeight: '70vh',
        }}
      >
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: `${ITEM_COL_WIDTH}px repeat(${suppliers.length}, ${SUPPLIER_COL_WIDTH}px)`,
            minWidth: ITEM_COL_WIDTH + suppliers.length * SUPPLIER_COL_WIDTH,
          }}
        >
          <div style={headerCellStyle({ sticky: 'topleft' })}>
            <div style={{ fontSize: 11, color: 'var(--text-3)', textTransform: 'uppercase', letterSpacing: 0.5 }}>
              Items
            </div>
          </div>
          {suppliers.map((supplier) => (
            <SupplierHead key={supplier.offerId} supplier={supplier} />
          ))}

          {items.map((item) => {
            const analysis = rowAnalysis.get(item.id) ?? { cheapest: null, fastest: null };
            const innerSelection = selection.get(item.id) ?? new Map<string, number>();
            return (
              <RowGroup
                key={item.id}
                item={item}
                suppliers={suppliers}
                cellIndex={cellIndex}
                analysis={analysis}
                innerSelection={innerSelection}
                mode={mode}
                onPickSingle={(offerId) => pickSingle(item, offerId)}
                onSetSplit={(offerId, qty) => setSplit(item, offerId, qty)}
              />
            );
          })}
        </div>
      </div>

      {/* Narrow viewport — vertical card list per Brief 2 ("matrix doesn't
          work on narrow screens"). Same selection model + actions; only
          the layout differs. */}
      <div className="lg:hidden" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {items.map((item) => {
          const analysis = rowAnalysis.get(item.id) ?? { cheapest: null, fastest: null };
          const innerSelection = selection.get(item.id) ?? new Map<string, number>();
          return (
            <MobileItemCard
              key={item.id}
              item={item}
              suppliers={suppliers}
              cellIndex={cellIndex}
              analysis={analysis}
              innerSelection={innerSelection}
              mode={mode}
              onPickSingle={(offerId) => pickSingle(item, offerId)}
              onSetSplit={(offerId, qty) => setSplit(item, offerId, qty)}
            />
          );
        })}
      </div>
    </div>
  );
}

export function AwardConversionPanel({
  converting,
  error,
  purchaseOrders,
  onConvert,
}: {
  converting: boolean;
  error: string | null;
  purchaseOrders: PurchaseOrderConversionResult['purchaseOrders'];
  onConvert: () => void;
}) {
  return (
    <section className="rounded-lg border border-emerald-200 bg-emerald-50 p-4 text-emerald-950">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="text-sm font-semibold">Supplier awards are approved</p>
          <p className="mt-1 text-xs leading-5 text-emerald-950/80">
            Create traceable purchase orders. Separate suppliers, currencies, and
            commercial terms become separate POs automatically.
          </p>
        </div>
        <button
          type="button"
          onClick={onConvert}
          disabled={converting}
          className="min-h-11 shrink-0 rounded-lg bg-slate-950 px-4 py-2 text-sm font-semibold text-white transition hover:bg-slate-800 disabled:cursor-wait disabled:opacity-60"
        >
          {converting ? 'Creating purchase orders…' : 'Create purchase orders'}
        </button>
      </div>
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-700">
          {error}
        </p>
      )}
      {purchaseOrders.length > 0 && (
        <div className="mt-4 grid gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {purchaseOrders.map((purchaseOrder) => (
            <Link
              key={purchaseOrder.id}
              href={`/app/purchase-orders/${purchaseOrder.id}`}
              className="rounded-lg border border-emerald-200 bg-white px-3 py-3 transition hover:border-emerald-400"
            >
              <span className="block text-sm font-semibold">{purchaseOrder.poNo}</span>
              <span className="mt-1 block text-xs text-slate-600">
                {purchaseOrder.supplierCompanyName} · {purchaseOrder.currencyCode} ·{' '}
                {purchaseOrder.lineCount} line{purchaseOrder.lineCount === 1 ? '' : 's'}
              </span>
            </Link>
          ))}
        </div>
      )}
    </section>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*  Mobile card view — one card per demand item, supplier offers inside    */
/* ─────────────────────────────────────────────────────────────────────── */

function MobileItemCard({
  item, suppliers, cellIndex, analysis, innerSelection, mode, onPickSingle, onSetSplit,
}: {
  item: ComparisonItem;
  suppliers: ComparisonSupplier[];
  cellIndex: Map<string, ComparisonCell>;
  analysis: { cheapest: string | null; fastest: string | null };
  innerSelection: Map<string, number>;
  mode: AwardMode;
  onPickSingle: (offerId: string) => void;
  onSetSplit: (offerId: string, qty: number) => void;
}) {
  const totalAllocated = Array.from(innerSelection.values()).reduce((s, q) => s + q, 0);
  const remaining = Math.max(0, item.needQty - item.awardedQty);
  const fullyAllocated = Math.abs(totalAllocated - remaining) < EPSILON && totalAllocated > 0;
  const partiallyAllocated = totalAllocated > 0 && totalAllocated < remaining - EPSILON;
  const railColor =
    fullyAllocated ? 'var(--tone-success-fg)' :
    partiallyAllocated ? 'var(--tone-attention-fg)' :
    item.awardedQty > 0
      ? (item.awardedQty < item.needQty - EPSILON ? 'var(--tone-attention-fg)' : 'var(--tone-success-fg)')
      : null;

  // Sort offers so the cheapest sits at the top — most useful on narrow
  // screens where you want the answer without scrolling.
  const orderedSuppliers = [...suppliers].sort((a, b) => {
    const reviewedDelta = Number(b.status === 'reviewed') - Number(a.status === 'reviewed');
    if (reviewedDelta !== 0) return reviewedDelta;
    const aCell = cellIndex.get(`${item.id}|${a.offerId}`);
    const bCell = cellIndex.get(`${item.id}|${b.offerId}`);
    if (!aCell && !bCell) return 0;
    if (!aCell) return 1;
    if (!bCell) return -1;
    return (aCell.unitPriceBase ?? Infinity) - (bCell.unitPriceBase ?? Infinity);
  });

  return (
    <div
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 12,
        overflow: 'hidden',
        boxShadow: railColor ? `inset 3px 0 0 ${railColor}` : undefined,
      }}
    >
      {/* Header: item identity + need/awarded/allocating tally */}
      <div
        style={{
          padding: '12px 14px',
          borderBottom: '1px solid var(--border-1)',
          background: 'var(--bg-surface-2)',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
          {item.sku && (
            <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
              {item.sku}
            </span>
          )}
          <span style={{ fontSize: 14, fontWeight: 600, color: 'var(--text-1)' }}>
            {item.description}
          </span>
        </div>
        <div
          style={{
            display: 'flex', gap: 10, flexWrap: 'wrap',
            fontSize: 11, color: 'var(--text-3)', marginTop: 4,
          }}
        >
          <span className="tnum">
            Need: <strong style={{ color: 'var(--text-2)' }}>{item.needQty} {item.uom}</strong>
          </span>
          {item.awardedQty > 0 && (
            <span className="tnum" style={{ color: 'var(--tone-success-fg)' }}>
              Awarded: {item.awardedQty} {item.uom}
            </span>
          )}
          {totalAllocated > 0 && (
            <span
              className="tnum"
              style={{ color: fullyAllocated ? 'var(--tone-success-fg)' : 'var(--accent)' }}
            >
              Allocating: {totalAllocated} {item.uom}
            </span>
          )}
          {item.dueDate && (
            <span>Due {new Date(item.dueDate).toLocaleDateString('en-GB')}</span>
          )}
        </div>
      </div>

      {/* Offer list — one row per supplier (cheapest first). */}
      <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
        {orderedSuppliers.map((supplier, idx) => {
          const cell = cellIndex.get(`${item.id}|${supplier.offerId}`);
          const allocatedQty = innerSelection.get(supplier.offerId) ?? 0;
          return (
            <li
              key={supplier.offerId}
              style={{
                borderTop: idx === 0 ? 'none' : '1px solid var(--border-1)',
              }}
            >
              <MobileOfferRow
                supplier={supplier}
                cell={cell}
                isReviewed={supplier.status === 'reviewed'}
                isCheapest={analysis.cheapest === supplier.offerId}
                isFastest={analysis.fastest === supplier.offerId}
                allocatedQty={allocatedQty}
                mode={mode}
                uom={item.uom}
                remaining={remaining}
                isSingleSelected={mode === 'single' && allocatedQty > 0}
                onPickSingle={() => onPickSingle(supplier.offerId)}
                onSetSplit={(qty) => onSetSplit(supplier.offerId, qty)}
              />
              {cell?.qualification && supplier.supplierCompanyId && <div className="px-3 pb-2 text-sm">
                <QualificationLink companyId={supplier.supplierCompanyId}/>
              </div>}
            </li>
          );
        })}
      </ul>
    </div>
  );
}

function MobileOfferRow({
  supplier, cell, isReviewed, isCheapest, isFastest, allocatedQty, mode, uom, remaining,
  isSingleSelected, onPickSingle, onSetSplit,
}: {
  supplier: ComparisonSupplier;
  cell: ComparisonCell | undefined;
  isReviewed: boolean;
  isCheapest: boolean;
  isFastest: boolean;
  allocatedQty: number;
  mode: AwardMode;
  uom: string;
  remaining: number;
  isSingleSelected: boolean;
  onPickSingle: () => void;
  onSetSplit: (qty: number) => void;
}) {
  if (!cell) {
    return (
      <div
        style={{
          padding: '10px 14px',
          color: 'var(--text-4)',
          fontStyle: 'italic',
          fontSize: 12,
          background: 'var(--bg-surface-2)',
        }}
      >
        {supplier.name} — no offer
      </div>
    );
  }

  const expired = cell.validUntil ? new Date(cell.validUntil) <= new Date() : false;
  const demandSatisfied = remaining <= EPSILON;
  const quantityRule = getAwardQuantityRule(cell, remaining);
  const singleModeIssue = visibleAwardQuantityIssue(cell, remaining, remaining);
  const selectedQuantityIssue =
    allocatedQty > 0
      ? visibleAwardQuantityIssue(cell, allocatedQty, remaining)
      : null;
  const blockedByQuantity =
    demandSatisfied ||
    (mode === 'single' ? singleModeIssue !== null : !quantityRule.hasValidQuantity);
  const blocked = cell.unitPriceBase === null || expired || !isReviewed || blockedByQuantity || cell.qualification?.allowed === false;
  const isAllocated = allocatedQty > 0;
  const rowBg = isSingleSelected || isAllocated
    ? 'var(--accent-tint)'
    : blocked
    ? 'var(--bg-surface-2)'
    : 'transparent';

  const innerInfo = (
    <>
      <QualificationStatus cell={cell}/>
      {cell.tierPricingBasis && <SupplierTierSummary basis={cell.tierPricingBasis} currency={cell.currency} proposedQuantity={mode === "split" && allocatedQty > 0 ? String(allocatedQty) : undefined} expiresAt={cell.validUntil} />}
      {cell.tierPricingIssue && <span>{cell.tierPricingIssue}</span>}
      <div style={{ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 8 }}>
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>
          {supplier.name}
        </span>
        <span
          className="tnum"
          style={{
            fontSize: 14, fontWeight: 600,
            color: isCheapest ? 'var(--tone-success-fg)' : 'var(--text-1)',
          }}
        >
          {!cell.tierPricingIssue && <>{cell.unitPrice.toLocaleString('en-US', { minimumFractionDigits: 2 })} {cell.currency}</>}
        </span>
      </div>
      {cell.unitPriceBase !== null && cell.unitPriceBase !== cell.unitPrice && (
        <div
          className="tnum"
          style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'end', marginTop: 2 }}
        >
          ≈ {cell.unitPriceBase.toLocaleString('en-US', { minimumFractionDigits: 2 })} (base)
        </div>
      )}
      <div
        style={{
          display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap',
          fontSize: 11, color: 'var(--text-3)', marginTop: 4,
        }}
      >
        {cell.leadDays !== null && (
          <span style={isFastest ? { color: 'var(--tone-info-fg)' } : undefined}>
            {isFastest && '⚡ '}LT {cell.leadDays}d
          </span>
        )}
        {cell.moq !== null && <span>MOQ {cell.moq}</span>}
        {cell.multiples !== null && <span>Multiple {cell.multiples}</span>}
        {cell.validUntil && !expired && (
          <span>Valid {new Date(cell.validUntil).toLocaleDateString('en-GB')}</span>
        )}
        {expired && <span style={{ color: 'var(--tone-critical-fg)' }}>EXPIRED</span>}
        {cell.unitPriceBase === null && <span>Base price unavailable</span>}
        {!isReviewed && (
          <span style={{ color: 'var(--tone-attention-fg)' }}>REVIEW REQUIRED</span>
        )}
        {isReviewed && !expired && !demandSatisfied && blockedByQuantity && (
          <span style={{ color: 'var(--tone-attention-fg)' }}>
            {mode === 'single'
              ? singleModeIssue
              : `No valid quantity fits the remaining ${remaining} ${uom}`}
          </span>
        )}
        {isCheapest && <Pill tone="success" size="sm" dot={false}>cheapest</Pill>}
        {isFastest && !isCheapest && <Pill tone="info" size="sm" dot={false}>fastest</Pill>}
      </div>
    </>
  );

  if (mode === 'split') {
    return (
      <div
        style={{
          padding: '12px 14px',
          background: rowBg,
          opacity: blocked ? 0.55 : 1,
          boxShadow: isAllocated ? 'inset 0 0 0 2px var(--accent)' : undefined,
        }}
      >
        {innerInfo}
        <div style={{ display: 'flex', alignItems: 'center', gap: 8, marginTop: 10 }}>
          <input
            type="number"
            min={quantityRule.min}
            max={remaining}
            step={quantityRule.step}
            value={allocatedQty || ''}
            placeholder="qty"
            disabled={demandSatisfied || cell.unitPriceBase === null || expired || !isReviewed || !quantityRule.hasValidQuantity}
            aria-invalid={selectedQuantityIssue !== null}
            title={selectedQuantityIssue ?? undefined}
            onChange={(e) => {
              const v = Number.parseFloat(e.target.value);
              onSetSplit(Number.isFinite(v) ? v : 0);
            }}
            style={{
              flex: 1,
              padding: '6px 10px',
              fontSize: 14,
              border: `1px solid ${selectedQuantityIssue ? 'var(--tone-critical-fg)' : 'var(--border-1)'}`,
              borderRadius: 6,
              background: 'var(--bg-surface)',
              color: 'var(--text-1)',
              fontFamily: 'inherit',
            }}
          />
          <span style={{ fontSize: 12, color: 'var(--text-3)' }}>{uom}</span>
        </div>
        {selectedQuantityIssue && (
          <div style={{ marginTop: 4, fontSize: 11, color: 'var(--tone-critical-fg)' }}>
            {selectedQuantityIssue}
          </div>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onPickSingle}
      disabled={blocked}
      title={
        demandSatisfied
          ? 'Demand already fully awarded'
          : expired
          ? `Offer expired ${new Date(cell.validUntil!).toLocaleDateString('en-GB')}`
          : !isReviewed
            ? 'Review and approve this supplier offer before awarding it'
            : singleModeIssue ?? undefined
      }
      style={{
        display: 'block',
        width: '100%',
        padding: '12px 14px',
        background: rowBg,
        border: 'none',
        opacity: blocked ? 0.55 : 1,
        boxShadow: isSingleSelected ? 'inset 0 0 0 2px var(--accent)' : undefined,
        cursor: blocked ? 'not-allowed' : 'pointer',
        textAlign: 'start',
        fontFamily: 'inherit',
        color: 'var(--text-1)',
      }}
    >
      {innerInfo}
    </button>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */

function EmptyShell({ text }: { text: string }) {
  return (
    <div
      style={{
        padding: 40,
        textAlign: 'center',
        color: 'var(--text-3)',
        background: 'var(--bg-surface)',
        border: '1px dashed var(--border-2)',
        borderRadius: 12,
      }}
    >
      {text}
    </div>
  );
}

function ToolbarRow({
  mode, setMode, clearable, onClear, canAward, submitting, error, onAward,
  onExport, onAskAi, groupStatus,
}: {
  mode: AwardMode;
  setMode: (next: AwardMode) => void;
  clearable: boolean;
  onClear: () => void;
  canAward: boolean;
  submitting: boolean;
  error: string | null;
  onAward: () => void;
  onExport: () => void;
  onAskAi: () => void;
  groupStatus: string;
}) {
  const awarded = groupStatus !== 'open';
  return (
    <div
      style={{
        display: 'flex',
        gap: 12,
        alignItems: 'center',
        flexWrap: 'wrap',
        padding: '10px 14px',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 12,
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 12 }}>
        <span style={{ color: 'var(--text-3)' }}>Award strategy:</span>
        <ModeToggle current={mode} onChange={setMode} disabled={awarded} />
      </div>

      {error && (
        <span style={{ flex: 1, fontSize: 12, color: 'var(--tone-critical-fg)' }}>
          {error}
        </span>
      )}
      <span style={{ flex: error ? 0 : 1 }} />

      <button
        type="button"
        onClick={onAskAi}
        title="Ask AI about this comparison"
        style={btnStyle('ghost')}
      >
        ✨ Ask AI
      </button>
      <button
        type="button"
        onClick={onExport}
        title="Download matrix as TSV (open in Excel / Google Sheets)"
        style={btnStyle('ghost')}
      >
        Export
      </button>
      {clearable && (
        <button
          type="button"
          onClick={onClear}
          disabled={submitting}
          style={btnStyle('ghost')}
        >
          Clear selection
        </button>
      )}
      <button
        type="button"
        onClick={onAward}
        disabled={!canAward || awarded}
        title={
          awarded
            ? 'Demand group already awarded'
            : !canAward
            ? 'Allocate the full quantity for every row to enable award'
            : undefined
        }
        style={btnStyle('primary', canAward && !awarded)}
      >
        {submitting ? 'Saving award…' : 'Save supplier award'}
      </button>
    </div>
  );
}

function ModeToggle({
  current, onChange, disabled,
}: {
  current: AwardMode;
  onChange: (next: AwardMode) => void;
  disabled: boolean;
}) {
  return (
    <div
      style={{
        display: 'inline-flex',
        border: '1px solid var(--border-1)',
        borderRadius: 6,
        overflow: 'hidden',
      }}
    >
      {(['single', 'split'] as AwardMode[]).map((m) => (
        <button
          key={m}
          type="button"
          onClick={() => onChange(m)}
          disabled={disabled}
          style={{
            fontSize: 11.5,
            padding: '4px 10px',
            background: current === m ? 'var(--bg-active)' : 'transparent',
            color: current === m ? 'var(--text-1)' : 'var(--text-3)',
            border: 'none',
            cursor: disabled ? 'not-allowed' : 'pointer',
            opacity: disabled ? 0.5 : 1,
            textTransform: 'capitalize',
          }}
        >
          {m === 'single' ? 'Single supplier' : 'Split allowed'}
        </button>
      ))}
    </div>
  );
}

function btnStyle(variant: 'primary' | 'ghost', enabled = true): React.CSSProperties {
  if (variant === 'primary') {
    return {
      fontSize: 12,
      padding: '6px 14px',
      border: '1px solid var(--accent)',
      borderRadius: 6,
      background: 'var(--accent)',
      color: 'var(--bg-canvas)',
      cursor: enabled ? 'pointer' : 'not-allowed',
      opacity: enabled ? 1 : 0.45,
      fontWeight: 600,
    };
  }
  return {
    fontSize: 12,
    padding: '6px 14px',
    border: '1px solid var(--border-1)',
    borderRadius: 6,
    background: 'transparent',
    color: 'var(--text-2)',
    cursor: 'pointer',
  };
}

/* ─────────────────────────────────────────────────────────────────────── */

function RowGroup({
  item, suppliers, cellIndex, analysis, innerSelection, mode, onPickSingle, onSetSplit,
}: {
  item: ComparisonItem;
  suppliers: ComparisonSupplier[];
  cellIndex: Map<string, ComparisonCell>;
  analysis: { cheapest: string | null; fastest: string | null };
  innerSelection: Map<string, number>;
  mode: AwardMode;
  onPickSingle: (offerId: string) => void;
  onSetSplit: (offerId: string, qty: number) => void;
}) {
  const totalAllocated = Array.from(innerSelection.values()).reduce((s, q) => s + q, 0);
  const remaining = Math.max(0, item.needQty - item.awardedQty);
  const fullyAllocated = Math.abs(totalAllocated - remaining) < EPSILON && totalAllocated > 0;
  const partiallyAllocated = totalAllocated > 0 && totalAllocated < remaining - EPSILON;
  const decided = item.awardedQty > 0;

  return (
    <>
      <ItemLabel
        item={item}
        decided={decided}
        partial={item.awardedQty > 0 && item.awardedQty < item.needQty - EPSILON}
        allocatedNow={totalAllocated}
        fullyAllocated={fullyAllocated}
        partiallyAllocated={partiallyAllocated}
      />
      {suppliers.map((supplier) => {
        const cell = cellIndex.get(`${item.id}|${supplier.offerId}`);
        const allocatedQty = innerSelection.get(supplier.offerId) ?? 0;
        return (
          <OfferCell
            key={`${item.id}-${supplier.offerId}`}
            cell={cell}
            isReviewed={supplier.status === 'reviewed'}
            isCheapest={analysis.cheapest === supplier.offerId}
            isFastest={analysis.fastest === supplier.offerId}
            allocatedQty={allocatedQty}
            mode={mode}
            uom={item.uom}
            remaining={remaining}
            isSingleSelected={mode === 'single' && allocatedQty > 0}
            onPickSingle={() => onPickSingle(supplier.offerId)}
            onSetSplit={(qty) => onSetSplit(supplier.offerId, qty)}
          />
        );
      })}
    </>
  );
}

function ItemLabel({
  item, decided, partial, allocatedNow, fullyAllocated, partiallyAllocated,
}: {
  item: ComparisonItem;
  decided: boolean;
  partial: boolean;
  allocatedNow: number;
  fullyAllocated: boolean;
  partiallyAllocated: boolean;
}) {
  const railColor =
    fullyAllocated ? 'var(--tone-success-fg)' :
    partiallyAllocated ? 'var(--tone-attention-fg)' :
    decided ? (partial ? 'var(--tone-attention-fg)' : 'var(--tone-success-fg)') :
    null;
  return (
    <div
      style={{
        position: 'sticky',
        insetInlineStart: 0,
        background: 'var(--bg-surface)',
        borderBottom: '1px solid var(--border-1)',
        borderInlineEnd: '1px solid var(--border-1)',
        padding: '12px 14px',
        boxShadow: railColor ? `inset 3px 0 0 ${railColor}` : undefined,
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        zIndex: 1,
      }}
    >
      <div style={{ display: 'flex', gap: 8, alignItems: 'baseline' }}>
        {item.sku && (
          <span className="mono" style={{ fontSize: 11, color: 'var(--text-3)' }}>
            {item.sku}
          </span>
        )}
        <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--text-1)' }}>
          {item.description}
        </span>
      </div>
      <div style={{ display: 'flex', gap: 10, fontSize: 11, color: 'var(--text-3)', flexWrap: 'wrap' }}>
        <span className="tnum">
          Need: <strong style={{ color: 'var(--text-2)' }}>{item.needQty} {item.uom}</strong>
        </span>
        {item.awardedQty > 0 && (
          <span className="tnum" style={{ color: 'var(--tone-success-fg)' }}>
            Awarded: {item.awardedQty} {item.uom}
          </span>
        )}
        {allocatedNow > 0 && (
          <span
            className="tnum"
            style={{ color: fullyAllocated ? 'var(--tone-success-fg)' : 'var(--accent)' }}
          >
            Allocating: {allocatedNow} {item.uom}
          </span>
        )}
        {item.dueDate && (
          <span>Due {new Date(item.dueDate).toLocaleDateString('en-GB')}</span>
        )}
      </div>
    </div>
  );
}

function SupplierHead({ supplier }: { supplier: ComparisonSupplier }) {
  const respondedAt = new Date(supplier.respondedAt);
  return (
    <div
      style={{
        ...headerCellStyle({ sticky: 'top' }),
        padding: '10px 12px',
        borderInlineEnd: '1px solid var(--border-1)',
      }}
    >
      <div style={{ fontSize: 12.5, fontWeight: 600, color: 'var(--text-1)' }}>
        {supplier.supplierCompanyId ? <QualificationLink companyId={supplier.supplierCompanyId}>{supplier.name}</QualificationLink> : supplier.name}
      </div>
      <div
        style={{
          display: 'flex', gap: 6, alignItems: 'center', marginTop: 4,
          fontSize: 11, color: 'var(--text-3)',
        }}
      >
        <span>{supplier.currency}</span>
        <span>·</span>
        <span>
          {supplier.leadTimeAggregate !== null ? `LT ${supplier.leadTimeAggregate}d` : '—'}
        </span>
      </div>
      <div className="mono" style={{ fontSize: 10, color: 'var(--text-4)', marginTop: 2 }}>
        {supplier.inquiryId.slice(0, 8)} · {respondedAt.toLocaleDateString('en-GB')}
      </div>
      <div className="tnum" style={{ fontSize: 12, fontWeight: 600, marginTop: 4, color: 'var(--text-1)' }}>
        Total {supplier.totalOffer === null ? '—' : `${supplier.totalOffer} ${supplier.currency}`}
      </div>
    </div>
  );
}

function OfferCell({
  cell, isReviewed, isCheapest, isFastest, allocatedQty, mode, uom, remaining,
  isSingleSelected, onPickSingle, onSetSplit,
}: {
  cell: ComparisonCell | undefined;
  isReviewed: boolean;
  isCheapest: boolean;
  isFastest: boolean;
  allocatedQty: number;
  mode: AwardMode;
  uom: string;
  remaining: number;
  isSingleSelected: boolean;
  onPickSingle: () => void;
  onSetSplit: (qty: number) => void;
}) {
  if (!cell) {
    return (
      <div
        style={{
          minHeight: ROW_HEIGHT,
          padding: '12px 14px',
          background: 'var(--bg-surface-2)',
          color: 'var(--text-4)',
          fontStyle: 'italic',
          fontSize: 12,
          display: 'flex',
          alignItems: 'center',
          borderBottom: '1px solid var(--border-1)',
          borderInlineEnd: '1px solid var(--border-1)',
        }}
      >
        — no offer —
      </div>
    );
  }

  const expired = cell.validUntil ? new Date(cell.validUntil) <= new Date() : false;
  const demandSatisfied = remaining <= EPSILON;
  const quantityRule = getAwardQuantityRule(cell, remaining);
  const singleModeIssue = visibleAwardQuantityIssue(cell, remaining, remaining);
  const selectedQuantityIssue =
    allocatedQty > 0
      ? visibleAwardQuantityIssue(cell, allocatedQty, remaining)
      : null;
  const blockedByQuantity =
    demandSatisfied ||
    (mode === 'single' ? singleModeIssue !== null : !quantityRule.hasValidQuantity);
  const blocked = cell.unitPriceBase === null || expired || !isReviewed || blockedByQuantity || cell.qualification?.allowed === false;
  const isAllocated = allocatedQty > 0;
  const cellBg = isSingleSelected || isAllocated
    ? 'var(--accent-tint)'
    : blocked
    ? 'var(--bg-surface-2)'
    : 'var(--bg-surface)';

  const innerContent = (
    <>
      <QualificationStatus cell={cell}/>
      {cell.tierPricingBasis && <SupplierTierSummary basis={cell.tierPricingBasis} currency={cell.currency} proposedQuantity={mode === "split" && allocatedQty > 0 ? String(allocatedQty) : undefined} expiresAt={cell.validUntil} />}
      {cell.tierPricingIssue && <span>{cell.tierPricingIssue}</span>}
      <div
        className="tnum"
        style={{
          fontSize: 14,
          fontWeight: 600,
          textAlign: 'end',
          color: isCheapest ? 'var(--tone-success-fg)' : 'var(--text-1)',
        }}
      >
        {!cell.tierPricingIssue && <>{cell.unitPrice.toLocaleString('en-US', { minimumFractionDigits: 2 })} {cell.currency}</>}
      </div>
      {cell.unitPriceBase !== null && cell.unitPriceBase !== cell.unitPrice && (
        <div className="tnum" style={{ fontSize: 11, color: 'var(--text-3)', textAlign: 'end' }}>
          ≈ {cell.unitPriceBase.toLocaleString('en-US', { minimumFractionDigits: 2 })} (base)
        </div>
      )}
      <div
        style={{
          display: 'flex', gap: 6, alignItems: 'center',
          fontSize: 10.5, color: 'var(--text-3)', flexWrap: 'wrap',
        }}
      >
        {cell.leadDays !== null && (
          <span style={isFastest ? { color: 'var(--tone-info-fg)' } : undefined}>
            {isFastest && '⚡ '}LT {cell.leadDays}d
          </span>
        )}
        {cell.moq !== null && <span>MOQ {cell.moq}</span>}
        {cell.multiples !== null && <span>Multiple {cell.multiples}</span>}
        {cell.validUntil && !expired && (
          <span>Valid {new Date(cell.validUntil).toLocaleDateString('en-GB')}</span>
        )}
        {expired && (
          <span style={{ color: 'var(--tone-critical-fg)' }}>EXPIRED</span>
        )}
        {cell.unitPriceBase === null && <span>Base price unavailable</span>}
        {!isReviewed && (
          <span style={{ color: 'var(--tone-attention-fg)' }}>REVIEW REQUIRED</span>
        )}
        {isReviewed && !expired && !demandSatisfied && blockedByQuantity && (
          <span style={{ color: 'var(--tone-attention-fg)' }}>
            {mode === 'single'
              ? singleModeIssue
              : `No valid quantity fits remaining ${remaining} ${uom}`}
          </span>
        )}
      </div>
      <div style={{ display: 'flex', gap: 4, marginTop: 'auto' }}>
        {isCheapest && <Pill tone="success" size="sm" dot={false}>cheapest</Pill>}
        {isFastest && !isCheapest && <Pill tone="info" size="sm" dot={false}>fastest</Pill>}
      </div>
    </>
  );

  if (mode === 'split') {
    return (
      <div
        style={{
          minHeight: ROW_HEIGHT,
          padding: '8px 12px',
          background: cellBg,
          boxShadow: isAllocated ? 'inset 0 0 0 2px var(--accent)' : undefined,
          borderBottom: '1px solid var(--border-1)',
          borderInlineEnd: '1px solid var(--border-1)',
          display: 'flex',
          flexDirection: 'column',
          gap: 4,
          opacity: blocked ? 0.55 : 1,
        }}
      >
        {innerContent}
        <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 4 }}>
          <input
            type="number"
            min={quantityRule.min}
            max={remaining}
            step={quantityRule.step}
            value={allocatedQty || ''}
            placeholder="qty"
            disabled={demandSatisfied || cell.unitPriceBase === null || expired || !isReviewed || !quantityRule.hasValidQuantity}
            aria-invalid={selectedQuantityIssue !== null}
            title={selectedQuantityIssue ?? undefined}
            onChange={(e) => {
              const v = Number.parseFloat(e.target.value);
              onSetSplit(Number.isFinite(v) ? v : 0);
            }}
            style={{
              width: '100%',
              padding: '3px 6px',
              fontSize: 12,
              border: `1px solid ${selectedQuantityIssue ? 'var(--tone-critical-fg)' : 'var(--border-1)'}`,
              borderRadius: 4,
              background: 'var(--bg-surface)',
              color: 'var(--text-1)',
              fontFamily: 'inherit',
            }}
          />
          <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{uom}</span>
        </div>
        {selectedQuantityIssue && (
          <div style={{ fontSize: 10.5, color: 'var(--tone-critical-fg)' }}>
            {selectedQuantityIssue}
          </div>
        )}
      </div>
    );
  }

  return (
    <button
      type="button"
      onClick={onPickSingle}
      disabled={blocked}
      title={
        demandSatisfied
          ? 'Demand already fully awarded'
          : expired
          ? `Offer expired ${new Date(cell.validUntil!).toLocaleDateString('en-GB')}, re-inquire to update`
          : !isReviewed
            ? 'Review and approve this supplier offer before awarding it'
            : singleModeIssue ?? undefined
      }
      style={{
        minHeight: ROW_HEIGHT,
        padding: '8px 12px',
        background: cellBg,
        border: 'none',
        borderBottom: '1px solid var(--border-1)',
        borderInlineEnd: '1px solid var(--border-1)',
        boxShadow: isSingleSelected ? 'inset 0 0 0 2px var(--accent)' : undefined,
        cursor: blocked ? 'not-allowed' : 'pointer',
        opacity: blocked ? 0.55 : 1,
        textAlign: 'start',
        display: 'flex',
        flexDirection: 'column',
        gap: 4,
        fontFamily: 'inherit',
        color: 'var(--text-1)',
      }}
    >
      {innerContent}
    </button>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */

function SelectionSummary({
  items, suppliers, cellIndex, selection, baseCurrency, cheapestTotal,
}: {
  items: ComparisonItem[];
  suppliers: ComparisonSupplier[];
  cellIndex: Map<string, ComparisonCell>;
  selection: SelectionMap;
  baseCurrency: string;
  cheapestTotal: number;
}) {
  const decisionsCount = selection.size;
  let totalSelected = 0;
  const perSupplier = new Map<string, { lines: number; total: number }>();
  for (const [itemId, inner] of selection.entries()) {
    void itemId;
    for (const [offerId, qty] of inner.entries()) {
      const cell = cellIndex.get(`${itemId}|${offerId}`);
      if (!cell || cell.unitPriceBase === null) continue;
      const unit = cell.unitPriceBase;
      const subtotal = unit * qty;
      totalSelected += subtotal;
      const entry = perSupplier.get(offerId) ?? { lines: 0, total: 0 };
      entry.lines += 1;
      entry.total += subtotal;
      perSupplier.set(offerId, entry);
    }
  }
  const savingPct = cheapestTotal > 0 ? ((cheapestTotal - totalSelected) / cheapestTotal) * 100 : 0;

  if (decisionsCount === 0) return null;

  return (
    <div
      style={{
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 12,
        padding: 14,
        display: 'flex',
        flexDirection: 'column',
        gap: 10,
      }}
    >
      <div style={{ display: 'flex', gap: 16, alignItems: 'baseline', flexWrap: 'wrap' }}>
        <span style={{ fontSize: 13, fontWeight: 600 }}>
          Selected: <strong>{decisionsCount}</strong> of {items.length} items
        </span>
        <span className="tnum" style={{ fontSize: 13 }}>
          Total: {totalSelected.toLocaleString('en-US', { minimumFractionDigits: 2 })} {baseCurrency}
        </span>
        {Math.abs(savingPct) > 0.01 && (
          <span
            className="tnum"
            style={{
              fontSize: 12,
              color: savingPct >= 0 ? 'var(--tone-success-fg)' : 'var(--tone-warning-fg)',
            }}
          >
            {savingPct >= 0 ? '−' : '+'}{Math.abs(savingPct).toFixed(1)}% vs cheapest
          </span>
        )}
      </div>
      {perSupplier.size > 0 && (
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {Array.from(perSupplier.entries()).map(([offerId, agg]) => {
            const supplier = suppliers.find((s) => s.offerId === offerId);
            if (!supplier) return null;
            return (
              <Pill key={offerId} tone="info" size="sm" dot={false}>
                {supplier.name}: {agg.lines} line{agg.lines === 1 ? '' : 's'} ·{' '}
                {agg.total.toLocaleString('en-US', { minimumFractionDigits: 2 })} {baseCurrency}
              </Pill>
            );
          })}
        </div>
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */

function headerCellStyle(opts: { sticky: 'top' | 'topleft' }): React.CSSProperties {
  return {
    position: 'sticky',
    top: 0,
    insetInlineStart: opts.sticky === 'topleft' ? 0 : undefined,
    background: 'var(--bg-surface-2)',
    borderBottom: '2px solid var(--border-1)',
    padding: '10px 14px',
    zIndex: opts.sticky === 'topleft' ? 3 : 2,
    minHeight: 64,
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'flex-end',
  };
}
