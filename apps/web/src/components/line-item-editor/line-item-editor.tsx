'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ROW_HEIGHT_PX,
  type LineItemColumn,
  type LineItemDensity,
  type LineItemEditorProps,
  type LineItemEditorLabels,
  type LineItemRow,
  type LineItemRowType,
  type PasteMatchHit,
} from './types';
import { PastePreview } from './paste-preview';
import {
  applyRedo,
  applyUndo,
  canRedo,
  canUndo,
  createUndoState,
  pushUndo,
  type UndoState,
} from './undo';
import { decideKeyAction, type Cursor } from './keyboard';
import { evalFormula } from './formula';
import { rowsToTsv, tsvToRows } from './tsv';
import { readClipboardPasteText } from './paste-clipboard';

const DENSITY_OPTIONS: LineItemDensity[] = ['compact', 'standard', 'comfortable'];
const DEFAULT_LABELS: LineItemEditorLabels = {
  add: 'Add:',
  addRow: { product: 'Line', section: 'Section', note: 'Note' },
  undo: 'Undo',
  redo: 'Redo',
  undoTitle: 'Undo (Ctrl/⌘ Z)',
  redoTitle: 'Redo (Ctrl/⌘ Shift Z)',
  density: { compact: 'Compact', standard: 'Standard', comfortable: 'Comfortable' },
  selectAllRows: 'Select all rows',
  selectRow: 'Select row {number}',
  empty: 'No lines yet. Press Alt+Enter to add the first one.',
  selected: '{count} selected',
  setValue: 'Set value…',
  value: 'value',
  applyTo: 'Apply to {column}',
  clear: 'Clear',
  delete: 'Delete',
  dragToReorder: 'Drag to reorder',
  readOnly: 'Read-only.',
  editingHints: ['Enter — commit + ↓', 'Tab — commit + →', 'Esc — cancel'],
  navigationHints: [
    '↑↓←→ — move',
    'Enter / F2 — edit',
    'Alt+Enter — add row',
    'Alt+↑↓ — reorder',
    'Ctrl/⌘+D — fill down',
    'Ctrl/⌘+C/V — copy/paste',
    'Ctrl/⌘+− — delete',
    'Ctrl/⌘+Z — undo',
  ],
  paste: {
    heading: 'Paste from Excel',
    matching: 'Matching {count} row(s)…',
    summary: 'Pasting {total} line(s). {matched} matched, {unresolved} unresolved.',
    validationSummary: '{valid} valid, {invalid} invalid, {warnings} warning(s).',
    query: 'Query',
    match: 'Match',
    score: 'Score',
    noMatch: 'No match',
    unmatched: 'Unmatched',
    matchFailed: 'Match failed',
    cancel: 'Cancel',
    apply: 'Apply paste',
  },
};

function label(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{${key}}`, String(value)),
    template,
  );
}

function isModifier(event: KeyboardEvent | React.KeyboardEvent): boolean {
  return event.metaKey || event.ctrlKey;
}

function defaultBlankRow(type: LineItemRowType): LineItemRow {
  return {
    id: typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID()
      : `tmp-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
    type,
    data: {},
  };
}

/**
 * Excel-like grid for document line items (FEAT-080).
 *
 * Iteration 1: keyboard-driven core. Subsequent passes will add SKU
 * typeahead, paste-from-Excel, mouse drag-reorder, multi-select bulk
 * actions, and PriceCell waterfall in the totals slot.
 */
export function LineItemEditor<R extends LineItemRow = LineItemRow>(
  props: LineItemEditorProps<R>,
): React.ReactElement {
  const {
    rows,
    columns,
    onChange,
    readOnly = false,
    density: initialDensity = 'standard',
    renderTotals,
    makeBlankRow = defaultBlankRow as (type: LineItemRowType) => R,
    undoLimit = 20,
    paste: pasteConfig,
    labels = DEFAULT_LABELS,
  } = props;

  const [density, setDensity] = useState<LineItemDensity>(initialDensity);
  const [cursor, setCursor] = useState<Cursor>({ row: 0, col: 0 });
  const [editing, setEditing] = useState<boolean>(false);
  const [draftValue, setDraftValue] = useState<string>('');
  const [undo, setUndo] = useState<UndoState<R>>(() => createUndoState<R>());
  /** Set of selected row ids — the bulk-actions toolbar lights up at size ≥ 2. */
  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());

  const gridRef = useRef<HTMLDivElement>(null);
  const editorInputRef = useRef<HTMLInputElement>(null);
  const dragRowIdRef = useRef<string | null>(null);
  const [dragOverRowId, setDragOverRowId] = useState<string | null>(null);
  /**
   * When the paste-preview pipeline is active and the user pastes a
   * multi-row payload, we stash the raw TSV here and render <PastePreview>.
   * Cleared on apply / cancel.
   */
  const [pendingPasteTsv, setPendingPasteTsv] = useState<string | null>(null);
  const [pendingPasteSource, setPendingPasteSource] = useState<'clipboard' | 'external'>('clipboard');
  const pasteCursorRef = useRef<Cursor>({ row: 0, col: 0 });

  useEffect(() => {
    if (readOnly || !pasteConfig?.externalTsv || pendingPasteTsv !== null) return;
    pasteCursorRef.current = {
      row: pasteConfig.externalAppend ? rows.length : cursor.row,
      col: 0,
    };
    setPendingPasteSource('external');
    setPendingPasteTsv(pasteConfig.externalTsv);
  }, [cursor.row, pasteConfig, pendingPasteTsv, readOnly, rows.length]);

  const rowHeight = ROW_HEIGHT_PX[density];
  const rowCount = rows.length;
  const colCount = columns.length;

  /**
   * Offsets (in px) for the frozen column group — select cell, # cell, then
   * any schema column with `frozen: true` in declared order. Anything after
   * the first non-frozen schema column scrolls normally.
   *
   * We compute via cumulative width; columns without an explicit numeric
   * width fall back to 120px which keeps the offset usable even if the
   * caller forgot to set widths on the frozen subset.
   */
  const frozenOffsets = useMemo(() => {
    const offsets: { selectLeft: number; numLeft: number; columnLefts: Map<string, number>; numRight: number } = {
      selectLeft: 0,
      numLeft: readOnly ? 0 : 32,
      columnLefts: new Map(),
      numRight: (readOnly ? 0 : 32) + 36,
    };
    let cursor = offsets.numRight;
    for (const col of columns) {
      if (!col.frozen) break; // only consecutive leading frozen cols stay sticky
      offsets.columnLefts.set(col.id, cursor);
      const w = typeof col.width === 'number' ? col.width : 120;
      cursor += w;
    }
    return offsets;
  }, [columns, readOnly]);

  /* ── Derived: cursor cell + editability ─────────────────────────────── */

  const cursorRow = rows[cursor.row];
  const cursorCol = columns[cursor.col];
  const cursorCellEditable = useMemo(() => {
    if (readOnly) return false;
    if (!cursorRow || !cursorCol) return false;
    if (cursorRow.readOnly) return false;
    if (cursorCol.kind === 'computed') return false;
    if (cursorCol.editable === false) return false;
    // Section/Note rows: only the first column is editable (the body text).
    if ((cursorRow.type === 'section' || cursorRow.type === 'note') && cursor.col !== 0) {
      return false;
    }
    return true;
  }, [readOnly, cursorRow, cursorCol, cursor.col]);

  /* ── Mutators (always go through pushUndo + onChange) ───────────────── */

  const commitRows = useCallback(
    (next: R[], label: string) => {
      setUndo((prev) => pushUndo(prev, rows, label, undoLimit));
      onChange(next);
    },
    [rows, undoLimit, onChange],
  );

  const setCellValue = useCallback(
    (rowIdx: number, columnId: string, value: unknown) => {
      const next = rows.map((row, idx) =>
        idx === rowIdx ? ({ ...row, data: { ...row.data, [columnId]: value } } as R) : row,
      );
      commitRows(next, `Edit ${columnId}`);
    },
    [rows, commitRows],
  );

  const reorderRow = useCallback(
    (from: number, to: number) => {
      if (from === to) return;
      const next = [...rows];
      const [moved] = next.splice(from, 1);
      if (!moved) return;
      next.splice(to, 0, moved);
      commitRows(next, 'Reorder');
      setCursor((c) => ({ ...c, row: to }));
    },
    [rows, commitRows],
  );

  const insertRow = useCallback(
    (afterIndex: number, type: LineItemRowType = 'product') => {
      const blank = makeBlankRow(type);
      const next = [...rows];
      next.splice(afterIndex + 1, 0, blank);
      commitRows(next, 'Insert row');
      setCursor({ row: afterIndex + 1, col: 0 });
    },
    [rows, commitRows, makeBlankRow],
  );

  const deleteRow = useCallback(
    (index: number) => {
      if (index < 0 || index >= rows.length) return;
      const next = rows.filter((_, idx) => idx !== index);
      commitRows(next, 'Delete row');
      setCursor((c) => ({ row: Math.min(c.row, Math.max(0, next.length - 1)), col: c.col }));
    },
    [rows, commitRows],
  );

  const performUndo = useCallback(() => {
    const result = applyUndo(undo, rows);
    if (!result) return;
    setUndo(result.state);
    onChange(result.rows);
  }, [undo, rows, onChange]);

  /**
   * Mod+D fill-down: copy the cursor cell's value into the same column on
   * every following row, skipping non-product rows (Section / Note don't
   * share column accessors). Single undo entry covers the whole sweep.
   */
  const fillDown = useCallback(
    (col: number, fromRow: number) => {
      const colDef = columns[col];
      if (!colDef || colDef.kind === 'computed' || colDef.editable === false) return;
      if (readOnly) return;
      const sourceRow = rows[fromRow];
      if (!sourceRow || sourceRow.type !== 'product') return;
      const sourceValue = colDef.accessor(sourceRow);
      const next = rows.map((row, idx) => {
        if (idx <= fromRow) return row;
        if (row.type !== 'product' || row.readOnly) return row;
        return { ...row, data: { ...row.data, [colDef.id]: sourceValue } } as R;
      });
      commitRows(next, `Fill down ${colDef.header}`);
    },
    [columns, rows, readOnly, commitRows],
  );

  /* ── Clipboard TSV copy/paste ───────────────────────────────────────── */

  /**
   * Mod+C — serialise the cursor row (or all selected rows) to TSV and
   * write to the OS clipboard. Section/Note rows export as the first cell
   * only since they don't share the product column shape; pasting those
   * back into Excel yields a single-cell row, which is the right behaviour.
   */
  const handleCopy = useCallback(async () => {
    const targetRows: R[] =
      selectedIds.size > 0
        ? rows.filter((r) => selectedIds.has(r.id))
        : cursorRow
        ? [cursorRow]
        : [];
    if (targetRows.length === 0) return;
    const matrix = targetRows.map((row) => {
      if (row.type !== 'product') {
        const headerCol = columns[0];
        return [String(headerCol ? headerCol.accessor(row) ?? '' : '')];
      }
      return columns.map((col) => {
        const v = col.accessor(row);
        return v == null ? '' : String(v);
      });
    });
    const tsv = rowsToTsv(matrix);
    try {
      await navigator.clipboard.writeText(tsv);
    } catch {
      // Clipboard write can fail under hardened iframes — fall back to the
      // dataTransfer-style copy via a temp textarea.
      const ta = document.createElement('textarea');
      ta.value = tsv;
      ta.style.position = 'fixed';
      ta.style.opacity = '0';
      document.body.appendChild(ta);
      ta.select();
      try { document.execCommand('copy'); } finally { document.body.removeChild(ta); }
    }
  }, [columns, rows, cursorRow, selectedIds]);

  /**
   * Mod+V — read TSV from the clipboard and apply it starting at the
   * cursor cell. Each clipboard row maps to one editor row, top-to-bottom;
   * each clipboard column maps to schema columns starting at the cursor's
   * column. Out-of-range cells (more clipboard cols than schema cols) are
   * silently dropped to avoid creating phantom data.
   *
   * If the cursor is at the last row and the clipboard has more rows than
   * remain, new product rows are appended.
   *
   * One commit / one undo entry for the whole paste.
   */
  const handlePaste = useCallback(async (
    eventText: string,
    fallback: () => Promise<string> = async () => '',
  ) => {
    if (readOnly) return;
    const tsv = await readClipboardPasteText(eventText, fallback);
    if (!tsv) return;
    const matrix = tsvToRows(tsv);
    if (matrix.length === 0) return;

    // Multi-row paste with the preview pipeline opted in → defer to the
    // <PastePreview> modal. The current cursor is captured so the modal's
    // apply lands at the right row even if the user clicks elsewhere first.
    if (pasteConfig?.preview && matrix.length >= 1) {
      pasteCursorRef.current = cursor;
      setPendingPasteSource('clipboard');
      setPendingPasteTsv(tsv);
      return;
    }

    const next: R[] = rows.slice();
    const startRow = cursor.row;
    const startCol = cursor.col;

    for (let r = 0; r < matrix.length; r++) {
      const targetIdx = startRow + r;
      const cells = matrix[r] ?? [];

      let targetRow: R | undefined = next[targetIdx];
      if (!targetRow) {
        targetRow = makeBlankRow('product');
        next[targetIdx] = targetRow;
      }
      if (targetRow.type !== 'product' || targetRow.readOnly) continue;

      const patched: Record<string, unknown> = { ...targetRow.data };
      for (let c = 0; c < cells.length; c++) {
        const colIdx = startCol + c;
        const colDef = columns[colIdx];
        if (!colDef) break;
        if (colDef.kind === 'computed' || colDef.editable === false) continue;
        const raw = cells[c]!;
        if (colDef.kind === 'number') {
          const trimmed = raw.trim();
          if (trimmed === '') {
            patched[colDef.id] = null;
          } else if (trimmed.startsWith('=')) {
            patched[colDef.id] = evalFormula(trimmed) ?? raw;
          } else {
            const parsed = Number(trimmed);
            patched[colDef.id] = Number.isNaN(parsed) ? raw : parsed;
          }
        } else {
          patched[colDef.id] = raw;
        }
      }
      next[targetIdx] = { ...targetRow, data: patched } as R;
    }

    commitRows(next, `Paste ${matrix.length} row${matrix.length === 1 ? '' : 's'}`);
  }, [readOnly, rows, cursor, columns, makeBlankRow, commitRows, pasteConfig]);

  /**
   * Apply the user-confirmed result from <PastePreview>. Each row is decoded
   * via column accessors (same TSV→cell logic as inline paste), then the
   * matched product's fields are merged on top via paste.applyMatch.
   */
  const handlePastePreviewApply = useCallback(
    (result: { rows: Array<{ cells: string[]; chosen: PasteMatchHit | null }> }) => {
      if (readOnly) {
        setPendingPasteTsv(null);
        if (pendingPasteSource === 'external') pasteConfig?.onExternalClose?.();
        return;
      }
      const next: R[] = rows.slice();
      const startRow = pasteCursorRef.current.row;
      const startCol = pasteCursorRef.current.col;

      for (let r = 0; r < result.rows.length; r++) {
        const targetIdx = startRow + r;
        const { cells, chosen } = result.rows[r]!;

        let targetRow: R | undefined = next[targetIdx];
        if (!targetRow) {
          targetRow = makeBlankRow('product');
          next[targetIdx] = targetRow;
        }
        if (targetRow.type !== 'product' || targetRow.readOnly) continue;

        const patched: Record<string, unknown> = { ...targetRow.data };
        for (let c = 0; c < cells.length; c++) {
          const colIdx = startCol + c;
          const colDef = columns[colIdx];
          if (!colDef) break;
          if (colDef.kind === 'computed' || colDef.editable === false) continue;
          const raw = cells[c]!;
          if (colDef.kind === 'number') {
            const trimmed = raw.trim();
            if (trimmed === '') patched[colDef.id] = null;
            else if (trimmed.startsWith('=')) patched[colDef.id] = evalFormula(trimmed) ?? raw;
            else {
              const parsed = Number(trimmed);
              patched[colDef.id] = Number.isNaN(parsed) ? raw : parsed;
            }
          } else {
            patched[colDef.id] = raw;
          }
        }

        // Overlay the match-derived fields. Host decides what they mean.
        if (chosen && pasteConfig?.applyMatch) {
          Object.assign(patched, pasteConfig.applyMatch(chosen));
        }

        next[targetIdx] = { ...targetRow, data: patched } as R;
      }

      commitRows(next, `Paste ${result.rows.length} row(s)`);
      setPendingPasteTsv(null);
      if (pendingPasteSource === 'external') pasteConfig?.onExternalClose?.();
    },
    [readOnly, rows, columns, makeBlankRow, commitRows, pasteConfig, pendingPasteSource],
  );

  const performRedo = useCallback(() => {
    const result = applyRedo(undo, rows);
    if (!result) return;
    setUndo(result.state);
    onChange(result.rows);
  }, [undo, rows, onChange]);

  /* ── Bulk selection ────────────────────────────────────────────────── */

  const toggleSelected = useCallback((id: string) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  const setAllSelected = useCallback(
    (checked: boolean) => {
      if (checked) {
        setSelectedIds(new Set(rows.filter((r) => r.type === 'product').map((r) => r.id)));
      } else {
        setSelectedIds(new Set());
      }
    },
    [rows],
  );

  const clearSelection = useCallback(() => setSelectedIds(new Set()), []);

  const bulkDelete = useCallback(() => {
    if (selectedIds.size === 0) return;
    const next = rows.filter((row) => !selectedIds.has(row.id));
    commitRows(next, `Delete ${selectedIds.size} rows`);
    setSelectedIds(new Set());
    setCursor((c) => ({ row: Math.min(c.row, Math.max(0, next.length - 1)), col: c.col }));
  }, [rows, selectedIds, commitRows]);

  /**
   * Apply a numeric mutation to a column on every selected product row.
   * Skips Section/Note rows since their data shape is different.
   */
  const bulkPatchColumn = useCallback(
    (columnId: string, value: unknown, label: string) => {
      if (selectedIds.size === 0) return;
      const next = rows.map((row) => {
        if (!selectedIds.has(row.id) || row.type !== 'product') return row;
        return { ...row, data: { ...row.data, [columnId]: value } } as R;
      });
      commitRows(next, `${label} (${selectedIds.size} rows)`);
    },
    [rows, selectedIds, commitRows],
  );

  /* ── HTML5 drag-and-drop reorder ────────────────────────────────────── */

  const handleDragStart = useCallback((rowId: string, e: React.DragEvent) => {
    dragRowIdRef.current = rowId;
    e.dataTransfer.effectAllowed = 'move';
    // Setting any data is required by Firefox to actually start the drag.
    e.dataTransfer.setData('text/plain', rowId);
  }, []);

  const handleDragOver = useCallback((rowId: string, e: React.DragEvent) => {
    if (!dragRowIdRef.current || dragRowIdRef.current === rowId) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = 'move';
    setDragOverRowId(rowId);
  }, []);

  const handleDrop = useCallback(
    (targetRowId: string, e: React.DragEvent) => {
      e.preventDefault();
      const sourceId = dragRowIdRef.current;
      dragRowIdRef.current = null;
      setDragOverRowId(null);
      if (!sourceId || sourceId === targetRowId) return;
      const fromIdx = rows.findIndex((r) => r.id === sourceId);
      const toIdx = rows.findIndex((r) => r.id === targetRowId);
      if (fromIdx < 0 || toIdx < 0) return;
      reorderRow(fromIdx, toIdx);
    },
    [rows, reorderRow],
  );

  const handleDragEnd = useCallback(() => {
    dragRowIdRef.current = null;
    setDragOverRowId(null);
  }, []);

  /* ── Edit lifecycle ─────────────────────────────────────────────────── */

  const beginEdit = useCallback(() => {
    if (!cursorCellEditable || !cursorRow || !cursorCol) return;
    const current = cursorCol.accessor(cursorRow);
    setDraftValue(current == null ? '' : String(current));
    setEditing(true);
  }, [cursorCellEditable, cursorRow, cursorCol]);

  const commitEdit = useCallback(
    (moveTo?: Cursor) => {
      if (!editing || !cursorRow || !cursorCol) {
        if (moveTo) setCursor(moveTo);
        setEditing(false);
        return;
      }
      let value: unknown = draftValue;
      if (cursorCol.kind === 'number') {
        const trimmed = draftValue.trim();
        if (trimmed === '') {
          value = null;
        } else if (trimmed.startsWith('=')) {
          // Spreadsheet-style formula: =10*1.18, =12+6 etc. Falls back to
          // the original (rejected) draft when the parser can't evaluate
          // so the user can fix typos without losing their input.
          const formulaResult = evalFormula(trimmed);
          value = formulaResult ?? draftValue;
        } else {
          const parsed = Number(trimmed);
          value = Number.isNaN(parsed) ? null : parsed;
        }
      }
      setCellValue(cursor.row, cursorCol.id, value);
      setEditing(false);
      if (moveTo) setCursor(moveTo);
    },
    [editing, cursorRow, cursorCol, draftValue, cursor.row, setCellValue],
  );

  const cancelEdit = useCallback(() => {
    setEditing(false);
    setDraftValue('');
  }, []);

  /* ── Keyboard handling ──────────────────────────────────────────────── */

  const handleKeyDown = useCallback(
    (event: React.KeyboardEvent<HTMLDivElement>) => {
      const action = decideKeyAction(
        {
          key: event.key,
          altKey: event.altKey,
          shiftKey: event.shiftKey,
          ctrlKey: event.ctrlKey,
          metaKey: event.metaKey,
        },
        {
          cursor,
          rowCount,
          colCount,
          editing,
          isMod: isModifier(event),
          cursorCellEditable,
        },
      );
      if (!action) return;
      event.preventDefault();
      switch (action.type) {
        case 'move':
          setCursor(action.cursor);
          break;
        case 'edit':
          beginEdit();
          break;
        case 'commit-and-move':
          commitEdit(action.cursor);
          break;
        case 'cancel-edit':
          cancelEdit();
          break;
        case 'reorder':
          reorderRow(action.from, action.to);
          break;
        case 'insert-row':
          insertRow(action.afterIndex);
          break;
        case 'delete-row':
          deleteRow(action.index);
          break;
        case 'undo':
          performUndo();
          break;
        case 'redo':
          performRedo();
          break;
        case 'fill-down':
          fillDown(action.col, action.fromRow);
          break;
      }
    },
    [
      cursor, rowCount, colCount, editing, cursorCellEditable,
      beginEdit, commitEdit, cancelEdit, reorderRow, insertRow, deleteRow,
      performUndo, performRedo, fillDown,
    ],
  );

  /* ── Focus management ───────────────────────────────────────────────── */

  useEffect(() => {
    if (editing) {
      editorInputRef.current?.focus();
      editorInputRef.current?.select();
    }
  }, [editing]);

  /* ── Render ─────────────────────────────────────────────────────────── */

  const totalsRow = renderTotals?.(rows);

  // Capture-phase clipboard handlers so we intercept ⌘C/⌘V before the
  // textbox sees them — but only when not actively editing a cell.
  const handleCopyEvent = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (editing) return;
      e.preventDefault();
      void handleCopy();
    },
    [editing, handleCopy],
  );

  const handlePasteEvent = useCallback(
    (e: React.ClipboardEvent<HTMLDivElement>) => {
      if (editing) return;
      e.preventDefault();
      void handlePaste(e.clipboardData.getData('text/plain'));
    },
    [editing, handlePaste],
  );

  return (
    <div
      ref={gridRef}
      tabIndex={0}
      onKeyDown={handleKeyDown}
      onCopy={handleCopyEvent}
      onPaste={handlePasteEvent}
      style={{
        outline: 'none',
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        borderRadius: 8,
        overflow: 'hidden',
      }}
    >
      <Toolbar
        density={density}
        setDensity={setDensity}
        canUndo={canUndo(undo)}
        canRedo={canRedo(undo)}
        onUndo={performUndo}
        onRedo={performRedo}
        onAddRow={(type) => insertRow(rows.length - 1, type)}
        readOnly={readOnly}
        labels={labels}
      />

      {selectedIds.size >= 2 && (
        <BulkToolbar
          count={selectedIds.size}
          columns={columns}
          onDelete={bulkDelete}
          onPatch={bulkPatchColumn}
          onClear={clearSelection}
          readOnly={readOnly}
          labels={labels}
        />
      )}

      <div style={{ overflowX: 'auto' }}>
        <table style={{ borderCollapse: 'collapse', width: '100%', fontSize: 13, tableLayout: 'fixed' }}>
          <colgroup>
            {!readOnly && <col style={{ width: 32 }} />}
            <col style={{ width: 36 }} />
            {columns.map((col) => (
              <col key={col.id} style={{ width: col.width, minWidth: col.minWidth }} />
            ))}
          </colgroup>

          <thead>
            <tr style={{
              position: 'sticky',
              top: 0,
              background: 'var(--bg-surface-2)',
              borderBottom: '1px solid var(--border-1)',
              fontSize: 11,
              textTransform: 'uppercase',
              letterSpacing: 0.5,
              color: 'var(--text-3)',
            }}>
              {!readOnly && (
                <th
                  style={{
                    padding: '6px 4px',
                    textAlign: 'center',
                    position: 'sticky',
                    insetInlineStart: frozenOffsets.selectLeft,
                    background: 'var(--bg-surface-2)',
                    zIndex: 3,
                  }}
                >
                  <input
                    type="checkbox"
                    aria-label={labels.selectAllRows}
                    checked={
                      rows.length > 0 &&
                      rows.filter((r) => r.type === 'product').every((r) => selectedIds.has(r.id))
                    }
                    onChange={(e) => setAllSelected(e.target.checked)}
                  />
                </th>
              )}
              <th
                style={{
                  padding: '6px 8px',
                  textAlign: 'center',
                  position: 'sticky',
                  insetInlineStart: frozenOffsets.numLeft,
                  background: 'var(--bg-surface-2)',
                  zIndex: 3,
                }}
              >
                #
              </th>
              {columns.map((col) => {
                const stickyLeft = frozenOffsets.columnLefts.get(col.id);
                return (
                  <th
                    key={col.id}
                    style={{
                      padding: '6px 10px',
                      textAlign: col.align ?? (col.kind === 'number' ? 'end' : 'start'),
                      fontWeight: 600,
                      ...(stickyLeft !== undefined && {
                        position: 'sticky' as const,
                        insetInlineStart: stickyLeft,
                        background: 'var(--bg-surface-2)',
                        zIndex: 2,
                      }),
                    }}
                  >
                    {col.header}
                  </th>
                );
              })}
            </tr>
          </thead>

          <tbody>
            {rows.length === 0 && (
              <tr>
                <td
                  colSpan={columns.length + 1 + (readOnly ? 0 : 1)}
                  style={{ padding: 24, textAlign: 'center', color: 'var(--text-3)' }}
                >
                  {labels.empty}
                </td>
              </tr>
            )}

            {rows.map((row, rowIdx) => (
              <Row
                key={row.id}
                row={row}
                rowIdx={rowIdx}
                columns={columns}
                rowHeight={rowHeight}
                cursor={cursor}
                editing={editing}
                draftValue={draftValue}
                editorInputRef={editorInputRef}
                onCellClick={(rIdx, cIdx) => setCursor({ row: rIdx, col: cIdx })}
                onCellDoubleClick={() => beginEdit()}
                onDraftChange={setDraftValue}
                onPick={(columnId, value) => { setCellValue(rowIdx, columnId, value); setEditing(false); gridRef.current?.focus(); }}
                readOnly={readOnly || row.readOnly === true}
                showSelectColumn={!readOnly}
                isSelected={selectedIds.has(row.id)}
                onToggleSelected={() => toggleSelected(row.id)}
                isDragOver={dragOverRowId === row.id}
                onDragStart={(e) => handleDragStart(row.id, e)}
                onDragOver={(e) => handleDragOver(row.id, e)}
                onDrop={(e) => handleDrop(row.id, e)}
                onDragEnd={handleDragEnd}
                draggable={!readOnly}
                frozenOffsets={frozenOffsets}
                labels={labels}
              />
            ))}
          </tbody>

          {totalsRow && (
            <tfoot>
              <tr style={{
                borderTop: '2px solid var(--border-1)',
                background: 'var(--bg-surface-2)',
              }}>
                <td
                  colSpan={columns.length + 1 + (readOnly ? 0 : 1)}
                  style={{ padding: '8px 12px' }}
                >
                  {totalsRow}
                </td>
              </tr>
            </tfoot>
          )}
        </table>
      </div>

      <KeyboardHintsRow editing={editing} readOnly={readOnly} labels={labels} />

      {pendingPasteTsv !== null && (
        <PastePreview
          tsv={pendingPasteTsv}
          onApply={handlePastePreviewApply}
          onCancel={() => {
            setPendingPasteTsv(null);
            if (pendingPasteSource === 'external') pasteConfig?.onExternalClose?.();
          }}
          labels={pasteConfig?.labels ?? labels.paste}
          columns={pasteConfig?.columns}
          validation={pasteConfig?.validation}
        />
      )}
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*                              Subcomponents                              */
/* ─────────────────────────────────────────────────────────────────────── */

interface ToolbarProps {
  density: LineItemDensity;
  setDensity: (d: LineItemDensity) => void;
  canUndo: boolean;
  canRedo: boolean;
  onUndo: () => void;
  onRedo: () => void;
  onAddRow: (type: LineItemRowType) => void;
  readOnly: boolean;
  labels: LineItemEditorLabels;
}

function Toolbar({
  density, setDensity, canUndo, canRedo, onUndo, onRedo, onAddRow, readOnly, labels,
}: ToolbarProps) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 8,
        padding: '6px 10px',
        borderBottom: '1px solid var(--border-1)',
        background: 'var(--bg-surface)',
      }}
    >
      <span style={{ fontSize: 11, color: 'var(--text-3)' }}>{labels.add}</span>
      {(['product', 'section', 'note'] as LineItemRowType[]).map((type) => (
        <button
          key={type}
          type="button"
          onClick={() => onAddRow(type)}
          disabled={readOnly}
          style={{
            fontSize: 11.5,
            padding: '3px 8px',
            border: '1px solid var(--border-1)',
            borderRadius: 6,
            background: 'transparent',
            color: 'var(--text-2)',
            cursor: readOnly ? 'not-allowed' : 'pointer',
            opacity: readOnly ? 0.5 : 1,
          }}
        >
          + {labels.addRow[type]}
        </button>
      ))}

      <span style={{ flex: 1 }} />

      <button
        type="button"
        onClick={onUndo}
        disabled={!canUndo}
        title={labels.undoTitle}
        style={toolbarBtn(canUndo)}
      >
        {labels.undo}
      </button>
      <button
        type="button"
        onClick={onRedo}
        disabled={!canRedo}
        title={labels.redoTitle}
        style={toolbarBtn(canRedo)}
      >
        {labels.redo}
      </button>

      <select
        value={density}
        onChange={(e) => setDensity(e.target.value as LineItemDensity)}
        style={{
          fontSize: 11.5,
          padding: '3px 6px',
          border: '1px solid var(--border-1)',
          borderRadius: 6,
          background: 'var(--bg-surface)',
          color: 'var(--text-1)',
        }}
      >
        {DENSITY_OPTIONS.map((d) => (
          <option key={d} value={d}>{labels.density[d]}</option>
        ))}
      </select>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────── */
/*  BulkToolbar — appears when ≥2 rows are selected                        */
/* ─────────────────────────────────────────────────────────────────────── */

interface BulkToolbarProps<R extends LineItemRow> {
  count: number;
  columns: LineItemColumn<R>[];
  onDelete: () => void;
  onPatch: (columnId: string, value: unknown, label: string) => void;
  onClear: () => void;
  readOnly: boolean;
  labels: LineItemEditorLabels;
}

function BulkToolbar<R extends LineItemRow>({
  count, columns, onDelete, onPatch, onClear, readOnly, labels,
}: BulkToolbarProps<R>) {
  const [open, setOpen] = useState<'price' | 'discount' | null>(null);
  const [draft, setDraft] = useState('');

  // Editable numeric columns make sense as bulk-edit targets. We surface a
  // generic "Set value" affordance for each — the schema decides which exist.
  const numericColumns = columns.filter(
    (c) => c.kind === 'number' && c.editable !== false,
  );

  const handleApplyValue = (columnId: string, columnHeader: string) => {
    const trimmed = draft.trim();
    const parsed = trimmed === '' ? null : Number(trimmed);
    if (parsed === null || Number.isNaN(parsed)) return;
    onPatch(columnId, parsed, `Set ${columnHeader}`);
    setDraft('');
    setOpen(null);
  };

  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 10,
        padding: '6px 12px',
        borderBottom: '1px solid var(--border-1)',
        background: 'var(--accent-tint)',
        fontSize: 12,
      }}
    >
      <span style={{ fontWeight: 600, color: 'var(--accent)' }}>
        {label(labels.selected, { count })}
      </span>

      {!readOnly && numericColumns.length > 0 && (
        <details
          open={open === 'price'}
          onToggle={(e) => setOpen((e.target as HTMLDetailsElement).open ? 'price' : null)}
          style={{ position: 'relative' }}
        >
          <summary style={summaryStyle}>{labels.setValue}</summary>
          <div style={popoverStyle}>
            <input
              type="number"
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              placeholder={labels.value}
              style={popoverInputStyle}
              autoFocus
            />
            <div style={{ display: 'grid', gap: 4, marginTop: 6 }}>
              {numericColumns.map((col) => (
                <button
                  key={col.id}
                  type="button"
                  onClick={() => handleApplyValue(col.id, col.header)}
                  style={popoverBtnStyle}
                >
                  {label(labels.applyTo, { column: col.header })}
                </button>
              ))}
            </div>
          </div>
        </details>
      )}

      <span style={{ flex: 1 }} />

      <button
        type="button"
        onClick={onClear}
        style={toolbarBtn(true)}
      >
        {labels.clear}
      </button>
      {!readOnly && (
        <button
          type="button"
          onClick={onDelete}
          style={{
            ...toolbarBtn(true),
            color: 'var(--tone-critical-fg)',
            borderColor: 'var(--tone-critical-bd)',
          }}
        >
          {labels.delete}
        </button>
      )}
    </div>
  );
}

const summaryStyle: React.CSSProperties = {
  cursor: 'pointer',
  fontSize: 11.5,
  padding: '3px 8px',
  border: '1px solid var(--border-1)',
  borderRadius: 6,
  background: 'var(--bg-surface)',
  color: 'var(--text-2)',
  listStyle: 'none',
};

const popoverStyle: React.CSSProperties = {
  position: 'absolute',
  top: 'calc(100% + 4px)',
  insetInlineStart: 0,
  zIndex: 10,
  padding: 8,
  background: 'var(--bg-surface)',
  border: '1px solid var(--border-1)',
  borderRadius: 8,
  boxShadow: 'var(--shadow-1)',
  minWidth: 200,
};

const popoverInputStyle: React.CSSProperties = {
  width: '100%',
  padding: '4px 6px',
  fontSize: 12,
  border: '1px solid var(--border-1)',
  borderRadius: 4,
  background: 'var(--bg-surface)',
  color: 'var(--text-1)',
};

const popoverBtnStyle: React.CSSProperties = {
  textAlign: 'start',
  fontSize: 11.5,
  padding: '4px 8px',
  border: '1px solid var(--border-1)',
  borderRadius: 4,
  background: 'transparent',
  color: 'var(--text-2)',
  cursor: 'pointer',
};

function toolbarBtn(enabled: boolean): React.CSSProperties {
  return {
    fontSize: 11.5,
    padding: '3px 8px',
    border: '1px solid var(--border-1)',
    borderRadius: 6,
    background: 'transparent',
    color: enabled ? 'var(--text-2)' : 'var(--text-4)',
    cursor: enabled ? 'pointer' : 'not-allowed',
    opacity: enabled ? 1 : 0.5,
  };
}

interface RowProps<R extends LineItemRow> {
  row: R;
  rowIdx: number;
  columns: LineItemColumn<R>[];
  rowHeight: number;
  cursor: Cursor;
  editing: boolean;
  draftValue: string;
  editorInputRef: React.RefObject<HTMLInputElement | null>;
  onCellClick: (row: number, col: number) => void;
  onCellDoubleClick: () => void;
  onDraftChange: (next: string) => void;
  onPick: (columnId: string, value: string) => void;
  readOnly: boolean;
  /** Render an extra leading checkbox column for bulk selection. */
  showSelectColumn: boolean;
  isSelected: boolean;
  onToggleSelected: () => void;
  /** Drag-reorder hooks (handlers are wired from the parent so reorderRow is called). */
  draggable: boolean;
  isDragOver: boolean;
  onDragStart: (e: React.DragEvent<HTMLTableRowElement>) => void;
  onDragOver: (e: React.DragEvent<HTMLTableRowElement>) => void;
  onDrop: (e: React.DragEvent<HTMLTableRowElement>) => void;
  onDragEnd: () => void;
  /** Sticky-left offsets for the frozen column group. */
  frozenOffsets: {
    selectLeft: number;
    numLeft: number;
    columnLefts: Map<string, number>;
    numRight: number;
  };
  labels: LineItemEditorLabels;
}

function Row<R extends LineItemRow>({
  row, rowIdx, columns, rowHeight, cursor, editing, draftValue,
  editorInputRef, onCellClick, onCellDoubleClick, onDraftChange, onPick, readOnly,
  showSelectColumn, isSelected, onToggleSelected,
  draggable, isDragOver, onDragStart, onDragOver, onDrop, onDragEnd,
  frozenOffsets, labels,
}: RowProps<R>) {
  const isCursorRow = rowIdx === cursor.row;
  const isSpan = row.type === 'section' || row.type === 'note';
  const tone = row.validation?.tier;

  const rowBg =
    tone === 'error' ? 'var(--tone-critical-bg)' :
    tone === 'warning' ? 'var(--tone-warning-bg)' :
    tone === 'approval' ? 'var(--tone-attention-bg)' :
    isCursorRow ? 'var(--bg-active)' :
    'transparent';

  if (isSpan) {
    const firstCol = columns[0];
    const value = firstCol ? firstCol.accessor(row) : '';
    const isCursorCell = isCursorRow && cursor.col === 0;
    const stickyBg = isSelected ? 'var(--accent-tint)' : rowBg === 'transparent' ? 'var(--bg-surface)' : rowBg;
    return (
      <tr
        draggable={draggable}
        onDragStart={onDragStart}
        onDragOver={onDragOver}
        onDrop={onDrop}
        onDragEnd={onDragEnd}
        style={{
          background: isSelected ? 'var(--accent-tint)' : rowBg,
          borderTop: isDragOver ? '2px solid var(--accent)' : 'none',
          borderBottom: '1px solid var(--border-1)',
          height: rowHeight,
        }}
      >
        {showSelectColumn && (
          <td
            style={{
              padding: '0 4px',
              position: 'sticky',
              insetInlineStart: frozenOffsets.selectLeft,
              background: stickyBg,
              zIndex: 1,
            }}
          />
        )}
        <td
          style={{
            padding: '0 8px',
            color: 'var(--text-3)',
            fontFamily: 'var(--font-plex-mono)',
            fontSize: 11,
            textAlign: 'center',
            cursor: draggable ? 'grab' : 'default',
            userSelect: 'none',
            position: 'sticky',
            insetInlineStart: frozenOffsets.numLeft,
            background: stickyBg,
            zIndex: 1,
          }}
          title={draggable ? labels.dragToReorder : undefined}
        >
          {row.type === 'section' ? '§' : 'i'}
        </td>
        <td
          colSpan={columns.length}
          onClick={() => onCellClick(rowIdx, 0)}
          onDoubleClick={onCellDoubleClick}
          style={{
            padding: '0 12px',
            fontWeight: row.type === 'section' ? 600 : 400,
            fontStyle: row.type === 'note' ? 'italic' : 'normal',
            color: row.type === 'section' ? 'var(--text-1)' : 'var(--text-2)',
            outline: isCursorCell ? '2px solid var(--accent)' : 'none',
            outlineOffset: -2,
            cursor: readOnly ? 'default' : 'text',
          }}
        >
          {editing && isCursorCell ? (
            <input
              ref={editorInputRef}
              value={draftValue}
              onChange={(e) => onDraftChange(e.target.value)}
              style={inlineEditorStyle}
            />
          ) : (
            String(value ?? '')
          )}
        </td>
      </tr>
    );
  }

  const stickyBg = isSelected ? 'var(--accent-tint)' : rowBg === 'transparent' ? 'var(--bg-surface)' : rowBg;

  return (
    <tr
      draggable={draggable}
      onDragStart={onDragStart}
      onDragOver={onDragOver}
      onDrop={onDrop}
      onDragEnd={onDragEnd}
      style={{
        background: isSelected ? 'var(--accent-tint)' : rowBg,
        borderTop: isDragOver ? '2px solid var(--accent)' : 'none',
        borderBottom: '1px solid var(--border-1)',
        height: rowHeight,
      }}
    >
      {showSelectColumn && (
        <td
          style={{
            padding: '0 4px',
            textAlign: 'center',
            position: 'sticky',
            insetInlineStart: frozenOffsets.selectLeft,
            background: stickyBg,
            zIndex: 1,
          }}
        >
          <input
            type="checkbox"
            aria-label={label(labels.selectRow, { number: rowIdx + 1 })}
            checked={isSelected}
            onChange={onToggleSelected}
          />
        </td>
      )}
      <td
        style={{
          padding: '0 8px',
          color: 'var(--text-3)',
          fontFamily: 'var(--font-plex-mono)',
          fontSize: 11,
          textAlign: 'center',
          fontVariantNumeric: 'tabular-nums',
          cursor: draggable ? 'grab' : 'default',
          userSelect: 'none',
          position: 'sticky',
          insetInlineStart: frozenOffsets.numLeft,
          background: stickyBg,
          zIndex: 1,
        }}
        title={draggable ? labels.dragToReorder : undefined}
      >
        {rowIdx + 1}
      </td>
      {columns.map((col, colIdx) => {
        const isCursorCell = isCursorRow && colIdx === cursor.col;
        const value = col.accessor(row);
        const validation = col.validate ? col.validate(value, row) : null;
        const isEditing = editing && isCursorCell;
        const cellEditable =
          !readOnly &&
          !row.readOnly &&
          col.kind !== 'computed' &&
          col.editable !== false;
        const stickyLeft = frozenOffsets.columnLefts.get(col.id);
        return (
          <td
            key={col.id}
            onClick={() => onCellClick(rowIdx, colIdx)}
            onDoubleClick={onCellDoubleClick}
            style={{
              padding: '0 10px',
              textAlign: col.align ?? (col.kind === 'number' ? 'end' : 'start'),
              fontVariantNumeric: col.kind === 'number' ? 'tabular-nums' : 'normal',
              outline: isCursorCell ? '2px solid var(--accent)' : 'none',
              outlineOffset: -2,
              cursor: cellEditable ? 'text' : 'default',
              color: validation?.tier === 'error' ? 'var(--tone-critical-fg)' :
                     validation?.tier === 'warning' ? 'var(--tone-warning-fg)' :
                     'var(--text-1)',
              position: stickyLeft !== undefined ? 'sticky' : 'relative',
              ...(stickyLeft !== undefined && {
                insetInlineStart: stickyLeft,
                background: stickyBg,
                zIndex: 1,
              }),
            }}
            title={validation?.message}
          >
            {isEditing && col.editor ? (
              <div onKeyDown={event => { if (event.key !== 'Tab' && event.key !== 'Escape') event.stopPropagation(); }}>
                {col.editor(draftValue, next => onPick(col.id, next))}
              </div>
            ) : isEditing ? (
              <input
                ref={editorInputRef}
                aria-label={col.header}
                value={draftValue}
                onChange={(e) => onDraftChange(e.target.value)}
                style={{
                  ...inlineEditorStyle,
                  textAlign: col.align ?? (col.kind === 'number' ? 'end' : 'start'),
                }}
              />
            ) : col.cell ? (
              col.cell(row)
            ) : (
              formatCellValue(value, col.kind)
            )}
          </td>
        );
      })}
    </tr>
  );
}

function formatCellValue(value: unknown, kind: string): React.ReactNode {
  if (value == null || value === '') return <span style={{ color: 'var(--text-4)' }}>—</span>;
  if (kind === 'number' && typeof value === 'number') {
    return value.toLocaleString('en-US', {
      minimumFractionDigits: Number.isInteger(value) ? 0 : 2,
      maximumFractionDigits: 2,
    });
  }
  return String(value);
}

const inlineEditorStyle: React.CSSProperties = {
  width: '100%',
  height: '100%',
  border: 'none',
  outline: 'none',
  background: 'transparent',
  fontSize: 13,
  padding: 0,
  color: 'inherit',
  fontFamily: 'inherit',
};

function KeyboardHintsRow({
  editing,
  readOnly,
  labels,
}: {
  editing: boolean;
  readOnly: boolean;
  labels: LineItemEditorLabels;
}) {
  if (readOnly) {
    return (
      <div
        style={{
          padding: '4px 12px',
          borderTop: '1px solid var(--border-1)',
          fontSize: 10.5,
          color: 'var(--text-4)',
          background: 'var(--bg-surface-2)',
        }}
      >
        {labels.readOnly}
      </div>
    );
  }
  const hints = editing ? labels.editingHints : labels.navigationHints;
  return (
    <div
      style={{
        padding: '4px 12px',
        borderTop: '1px solid var(--border-1)',
        fontSize: 10.5,
        color: 'var(--text-4)',
        background: 'var(--bg-surface-2)',
        display: 'flex',
        gap: 14,
        flexWrap: 'wrap',
      }}
    >
      {hints.map((h) => <span key={h}>{h}</span>)}
    </div>
  );
}
