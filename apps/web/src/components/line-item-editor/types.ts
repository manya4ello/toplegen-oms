/**
 * Line-item editor primitive (FEAT-080 / Brief §3.3 / §4.1).
 *
 * Excel-like grid for the line items of a Quotation / Order / PO / Shipment /
 * Invoice / Claim. One component drives all six document types via a
 * column-schema prop.
 *
 * Iteration 1 (this commit) ships the keyboard-driven core: cell navigation,
 * inline edit, add/delete row, undo, density toggle, validation badges,
 * totals footer. Out of scope until follow-ups: SKU typeahead, paste-from-
 * Excel, mouse drag-reorder, bulk-select toolbar, formula support, fill-down,
 * frozen-left columns, multi-cell copy/paste.
 */

import type { ReactNode } from 'react';

/** Three row kinds per brief §3.3. Section/Note span the full row. */
export type LineItemRowType = 'product' | 'section' | 'note';

export interface LineItemRow {
  id: string;
  type: LineItemRowType;
  /**
   * Free-form data bag. Column accessors read from here. Keeping this loose
   * lets the editor work with any document-line shape without per-doc types
   * leaking into the primitive.
   */
  data: Record<string, unknown>;
  /**
   * Optional row-level validation. Cell-level validation lives on the
   * column definition. Tier matches the brief's 3-tier model:
   *   - error: block save
   *   - warning: surface but allow save
   *   - approval: require approver before saving
   */
  validation?: { tier: 'error' | 'warning' | 'approval'; message: string };
  /** When true the row is read-only — useful for already-shipped lines. */
  readOnly?: boolean;
}

export type LineItemCellKind = 'text' | 'number' | 'select' | 'computed' | 'badge';

export interface LineItemColumn<R extends LineItemRow = LineItemRow> {
  id: string;
  header: string;
  /** Kind controls the inline editor + alignment defaults. */
  kind: LineItemCellKind;
  /** Width in px or any CSS dimension. */
  width?: string | number;
  /** Min width for flex columns. */
  minWidth?: string | number;
  align?: 'start' | 'center' | 'end';
  /** Whether this cell is editable. Defaults to true unless kind === 'computed'. */
  editable?: boolean;
  /** Reads the displayed value from a row. */
  accessor: (row: R) => unknown;
  /** Optional custom renderer. Falls back to formatted accessor value. */
  cell?: (row: R) => ReactNode;
  /** Optional picker which commits its selection directly into the editing cell. */
  editor?: (value: string, commit: (value: string) => void) => ReactNode;
  /** For `select` kind. */
  options?: Array<{ value: string; label: string }>;
  /** Validation: returns null when ok, otherwise tier + message. */
  validate?: (
    value: unknown,
    row: R,
  ) => { tier: 'error' | 'warning' | 'approval'; message: string } | null;
  /** Used by Section/Note rows that span the row — only the first column renders. */
  spanRowTypes?: LineItemRowType[];
  /**
   * When true the column is frozen to the inline-start side of the table:
   * stays visible while the rest of the columns scroll horizontally.
   * Brief §3.3 expects the first 4 columns (handle, select, #, SKU) to be
   * frozen — those are mostly handled by the editor itself; this prop lets
   * a caller add e.g. SKU to the frozen group.
   */
  frozen?: boolean;
}

export type LineItemDensity = 'compact' | 'standard' | 'comfortable';

export const ROW_HEIGHT_PX: Record<LineItemDensity, number> = {
  compact: 28,
  standard: 32,
  comfortable: 40,
};

/** Match returned by the paste-preview modal (mirrors PastePreview's MatchHit). */
export interface PasteMatchHit {
  id: string;
  internalCode: string;
  defaultName: string;
  score: number;
}

export interface PastePreviewLabels {
  heading: string;
  matching: string;
  summary: string;
  validationSummary: string;
  query: string;
  match: string;
  score: string;
  noMatch: string;
  unmatched: string;
  matchFailed: string;
  cancel: string;
  apply: string;
}

export interface PastePreviewColumn {
  index: number;
  label: string;
  align?: 'start' | 'end';
}

export interface PastePreviewValidation {
  valid: number;
  invalid: number;
  warnings: number;
  messages?: string[];
}

export interface LineItemEditorLabels {
  add: string;
  addRow: Record<LineItemRowType, string>;
  undo: string;
  redo: string;
  undoTitle: string;
  redoTitle: string;
  density: Record<LineItemDensity, string>;
  selectAllRows: string;
  selectRow: string;
  empty: string;
  selected: string;
  setValue: string;
  value: string;
  applyTo: string;
  clear: string;
  delete: string;
  dragToReorder: string;
  readOnly: string;
  editingHints: string[];
  navigationHints: string[];
  paste: PastePreviewLabels;
}

/**
 * Paste-from-Excel configuration. When `preview` is true AND the clipboard
 * payload has ≥2 rows, the editor's Mod+V opens <PastePreview> instead of
 * applying the TSV inline. After the user confirms, the editor commits
 * once with the matched products mapped onto each row via `applyMatch`.
 */
export interface LineItemPasteConfig<R extends LineItemRow = LineItemRow> {
  /** Open the preview modal on multi-row paste. Default false. */
  preview?: boolean;
  /**
   * Convert a matched product into the row.data fields that should be
   * populated. The editor merges this on top of the column-driven cell
   * decoding so the host controls how product identity flows into rows.
   * Called once per row that has a non-null match.
   */
  applyMatch?: (chosen: PasteMatchHit) => Partial<R['data']>;
  /** Localized preview copy; defaults to English. */
  labels?: PastePreviewLabels;
  /** Optional raw columns shown before the catalog match. */
  columns?: PastePreviewColumn[];
  /** Import-parser validation summary shown in the preview. */
  validation?: PastePreviewValidation;
  /** Host-provided TSV (for file import) opened in the same undoable preview flow. */
  externalTsv?: string | null;
  /** Append external rows instead of replacing from the current cursor. */
  externalAppend?: boolean;
  /** Called after an external preview is applied or cancelled. */
  onExternalClose?: () => void;
}

export interface LineItemEditorProps<R extends LineItemRow = LineItemRow> {
  rows: R[];
  columns: LineItemColumn<R>[];
  /** Called every time the row set changes (after each commit). */
  onChange: (next: R[]) => void;
  /** Optional read-only override — disables all editing across the grid. */
  readOnly?: boolean;
  /** Density preset; defaults to standard. */
  density?: LineItemDensity;
  /** Footer renderer for totals row. Receives the live row set. */
  renderTotals?: (rows: R[]) => ReactNode;
  /** Factory for a fresh blank row when "Add row" is invoked. */
  makeBlankRow?: (type: LineItemRowType) => R;
  /** Maximum undo stack depth — defaults to 20. */
  undoLimit?: number;
  /** Paste-from-Excel pipeline (FEAT-080). */
  paste?: LineItemPasteConfig<R>;
  /** Optional localized copy for every visible editor control. */
  labels?: LineItemEditorLabels;
}
