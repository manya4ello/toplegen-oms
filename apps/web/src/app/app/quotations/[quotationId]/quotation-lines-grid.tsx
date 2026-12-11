'use client';

import { requestQuantityCopy } from '@/lib/request-quantity';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { DirectoryField } from '@/components/directory-field';
import { Button } from '@/components/button';
import {
  LineItemEditor,
  TotalsWaterfall,
  rowsToTsv,
  type LineItemColumn,
  type LineItemEditorLabels,
} from '@/components/line-item-editor';
import type { QuotationLayoutRow, QuotationLine } from '@/lib/domain';
import type { Dict, Locale } from '@/lib/i18n';
import {
  buildQuotationEditorRows,
  createBlankQuotationRow,
  hasQuotationLayoutInvariantFailure,
  serializeQuotationRows,
  summarizeQuotationProductRows,
  validateQuotationEditorRows,
  type QuotationEditorRow,
} from './quotation-line-layout';
import {
  parseQuotationWorkbook,
  type QuotationImportResult,
} from './quotation-line-import';

type Copy = Dict['pages']['quotationDetail']['lineEditor'];

interface Props {
  quotationId: string;
  revisionId: string;
  revisionNo: number;
  baseSnapshotHash: string;
  lines: QuotationLine[];
  layoutRows: QuotationLayoutRow[] | null | undefined;
  isDraft: boolean;
  canEdit?: boolean;
  locale: Locale;
  copy: Copy;
}

interface ServerErrorPayload {
  code?: string;
  message?: string | string[];
  currentRevisionSnapshotHash?: string;
}

function formatCopy(template: string, values: Record<string, string | number>): string {
  return Object.entries(values).reduce(
    (result, [key, value]) => result.replaceAll(`{${key}}`, String(value)),
    template,
  );
}

function operationStorageKey(
  quotationId: string,
  revisionId: string,
  baseSnapshotHash: string,
): string {
  return `toplegen:quotation-rows:v1:${encodeURIComponent(quotationId)}:${encodeURIComponent(revisionId)}:${baseSnapshotHash}`;
}

function newOperationKey(): string {
  return typeof globalThis.crypto !== 'undefined' && 'randomUUID' in globalThis.crypto
    ? globalThis.crypto.randomUUID()
    : `quotation-rows-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

interface OperationStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function safeOperationStorage(
  read: () => OperationStorage | null = () => globalThis.localStorage,
): OperationStorage | null {
  try {
    return read();
  } catch {
    return null;
  }
}

export async function withSavingState<T>(
  setSaving: (saving: boolean) => void,
  task: () => Promise<T>,
): Promise<T> {
  setSaving(true);
  try {
    return await task();
  } finally {
    setSaving(false);
  }
}

export function getOrCreateStableOperationKey(
  storage: OperationStorage | null,
  storageKey: string,
  ref: { current: string | null },
  create: () => string = newOperationKey,
): string {
  if (ref.current) return ref.current;
  try {
    const stored = storage?.getItem(storageKey);
    if (stored) {
      ref.current = stored;
      return stored;
    }
  } catch {
    // Use the in-memory key below.
  }
  const created = create();
  ref.current = created;
  try {
    storage?.setItem(storageKey, created);
  } catch {
    // The ref still keeps this page session stable.
  }
  return created;
}

export async function submitQuotationRows(
  fetcher: typeof fetch,
  quotationId: string,
  operationKey: string,
  command: {
    revisionId: string;
    revisionNo: number;
    baseSnapshotHash: string;
    rows: ReturnType<typeof serializeQuotationRows>;
  },
): Promise<
  | { kind: 'response'; status: number; ok: boolean; payload: ServerErrorPayload | null }
  | { kind: 'network' }
> {
  try {
    const response = await fetcher(`/api/quotations/${encodeURIComponent(quotationId)}/lines`, {
      method: 'PATCH',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': operationKey,
      },
      body: JSON.stringify(command),
    });
    const payload = (await response.json().catch(() => null)) as ServerErrorPayload | null;
    return { kind: 'response', status: response.status, ok: response.ok, payload };
  } catch {
    return { kind: 'network' };
  }
}

export function readSavedQuotation(
  router: Pick<ReturnType<typeof useRouter>, 'refresh' | 'replace'>,
  quotationId: string,
  savedRevision: string | undefined,
) {
  const { pathname, search, hash } = window.location;
  if (pathname !== `/app/quotations/${encodeURIComponent(quotationId)}`) return;
  if (!savedRevision || !/^[a-f0-9]{64}$/i.test(savedRevision)) {
    router.refresh();
    return;
  }
  const params = new URLSearchParams(search);
  if (params.get('revision') === savedRevision) {
    router.refresh();
    return;
  }
  // An in-place navigation reads the committed revision instead of the
  // previous RSC response. Keep the current tab and its open editors.
  params.set('revision', savedRevision);
  router.replace(`${pathname}?${params}${hash}`, { scroll: false });
}

export function recoveryControls(ambiguous: boolean, staleConflict: boolean) {
  return {
    canCancel: !ambiguous,
    showExportAndReload: ambiguous || staleConflict,
    canSave: !staleConflict,
  } as const;
}

export function QuotationRecoveryActions({
  copy,
  saving,
  ambiguous,
  staleConflict,
  validationMessage,
  onExport,
  onReload,
  onCancel,
  onSave,
}: {
  copy: Copy;
  saving: boolean;
  ambiguous: boolean;
  staleConflict: boolean;
  validationMessage: string | null;
  onExport: () => void;
  onReload: () => void;
  onCancel: () => void;
  onSave: () => void;
}) {
  const controls = recoveryControls(ambiguous, staleConflict);
  return (
    <>
      {controls.showExportAndReload && (
        <>
          <Button onClick={onExport}>{copy.exportUnsaved}</Button>
          <Button onClick={onReload}>{copy.reload}</Button>
        </>
      )}
      {controls.canCancel && (
        <Button variant="ghost" onClick={onCancel} disabled={saving}>
          {copy.cancel}
        </Button>
      )}
      {controls.canSave && (
        <Button
          variant="primary"
          onClick={onSave}
          disabled={saving || validationMessage !== null}
        >
          {saving ? copy.saving : ambiguous ? copy.retrySave : copy.save}
        </Button>
      )}
    </>
  );
}

export function localizedServerMessage(
  payload: ServerErrorPayload | null,
  status: number,
  locale: Locale,
  copy: Copy,
): string {
  const code = payload?.code ?? '';
  if (code === 'STALE_QUOTATION_REVISION') return copy.staleConflict;
  if (code === 'QUOTATION_AWARDED_LINES_LOCKED') return copy.awardedLocked;
  if (code === 'QUOTATION_REVISION_NOT_EDITABLE') return copy.revisionNotEditable;
  if (code === 'QUOTATION_PRODUCT_NOT_AVAILABLE') return copy.productUnavailable;
  if (
    code === 'QUOTATION_PRODUCT_COST_REQUIRED' ||
    code === 'QUOTATION_PRODUCT_FX_REQUIRED' ||
    code === 'QUOTATION_PRODUCT_PRICING_UNAVAILABLE' ||
    code === 'QUOTATION_MANUAL_PRICING_UNAVAILABLE'
  ) {
    return copy.pricingUnavailable;
  }
  if (code.startsWith('IDEMPOTENCY_')) return copy.operationConflict;
  if (code.startsWith('QUOTATION_LAYOUT_')) return copy.layoutInvariant;
  if (code.startsWith('QUOTATION_ROW') || code.startsWith('QUOTATION_LINE_') ||
      code === 'QUOTATION_ROWS_INVALID' || code === 'QUOTATION_QUANTITY_INVALID' ||
      code === 'QUOTATION_PRODUCT_ROW_REQUIRED') {
    return copy.invalidRows;
  }
  if (status === 401) return copy.sessionExpired;
  if (status === 403) return copy.forbidden;

  const raw = typeof payload?.message === 'string'
    ? payload.message
    : Array.isArray(payload?.message)
      ? payload.message.join(' ')
      : '';
  return locale === 'en' && raw.length > 0 && raw.length <= 500 && !/[<>\u0000-\u001f\u007f]/.test(raw)
    ? raw
    : copy.saveFailed;
}

export function neutralizeSpreadsheetFormula(value: string): string {
  if (/^-\d+(?:[.,]\d+)?$/.test(value)) return value;
  return /^\s*[=+\-@]/.test(value) ? `'${value}` : value;
}

function localizedImportError(error: unknown, copy: Copy): string {
  const message = error instanceof Error ? error.message : '';
  if (/formula/i.test(message)) return copy.importFormulaError;
  if (/file size|size must|size exceeds/i.test(message)) return copy.importSizeError;
  if (/row limit/i.test(message)) return copy.importRowsError;
  if (/column limit/i.test(message)) return copy.importColumnsError;
  if (/cell limit/i.test(message)) return copy.importCellError;
  if (/no valid|no worksheets|unavailable/i.test(message)) return copy.importEmptyError;
  if (/only xls/i.test(message)) return copy.importTypeError;
  return copy.importFailed;
}

function editorLabels(copy: Copy): LineItemEditorLabels {
  return {
    add: copy.add,
    addRow: {
      product: copy.addLine,
      section: copy.addSection,
      note: copy.addNote,
    },
    undo: copy.undo,
    redo: copy.redo,
    undoTitle: copy.undoTitle,
    redoTitle: copy.redoTitle,
    density: {
      compact: copy.compact,
      standard: copy.standard,
      comfortable: copy.comfortable,
    },
    selectAllRows: copy.selectAll,
    selectRow: copy.selectRow,
    empty: copy.empty,
    selected: copy.selected,
    setValue: copy.setValue,
    value: copy.value,
    applyTo: copy.applyTo,
    clear: copy.clear,
    delete: copy.delete,
    dragToReorder: copy.dragToReorder,
    readOnly: copy.readOnlyShort,
    editingHints: [copy.hintCommit, copy.hintTab, copy.hintCancel],
    navigationHints: [
      copy.hintMove,
      copy.hintEdit,
      copy.hintAdd,
      copy.hintReorder,
      copy.hintFill,
      copy.hintCopyPaste,
      copy.hintDelete,
      copy.hintUndo,
    ],
    paste: {
      heading: copy.pasteHeading,
      matching: copy.pasteMatching,
      summary: copy.pasteSummary,
      validationSummary: copy.validationSummary,
      query: copy.item,
      match: copy.match,
      score: copy.score,
      noMatch: copy.noMatch,
      unmatched: copy.unmatched,
      matchFailed: copy.matchFailed,
      cancel: copy.cancel,
      apply: copy.confirmImport,
    },
  };
}

function columns(copy: Copy, locale: Locale): LineItemColumn<QuotationEditorRow>[] {
  return [
    {
      id: 'requestedText',
      header: copy.item,
      kind: 'text',
      minWidth: 240,
      frozen: true,
      accessor: (row) => row.data.requestedText,
      validate: (value) => String(value ?? '').trim()
        ? null
        : { tier: 'error', message: copy.itemRequired },
    },
    {
      id: 'productName',
      header: copy.product,
      kind: 'text',
      minWidth: 180,
      editable: false,
      accessor: (row) => row.data.productName,
    },
    {
      id: 'quantity',
      header: copy.quantity,
      kind: 'number',
      width: 112,
      accessor: (row) => row.data.quantity,
      cell: row => row.data.quantity === null ? requestQuantityCopy[locale].unknown
        : row.data.quantity.toLocaleString(locale, { maximumFractionDigits: 6 }),
      validate: (value, row) => row.type !== 'product' || value === null ||
        (typeof value === 'number' && Number.isFinite(value) && value > 0)
        ? null
        : { tier: 'error', message: copy.quantityRequired },
    },
    {
      id: 'uom',
      editor: (value, commit) => <DirectoryField kind="unit" label={copy.uom} value={value} autoFocus retainSelectionWhileSearching onChange={commit} />,
      header: copy.uom,
      kind: 'text',
      width: 80,
      accessor: (row) => row.data.uom,
      validate: (value, row) => row.type !== 'product' || String(value ?? '').trim()
        ? null
        : { tier: 'error', message: copy.uomRequired },
    },
    {
      id: 'unitPrice',
      header: copy.unitPrice,
      kind: 'text',
      width: 130,
      align: 'end',
      editable: false,
      accessor: (row) => row.data.unitPrice,
    },
    {
      id: 'lineTotal',
      header: copy.lineTotal,
      kind: 'computed',
      width: 130,
      align: 'end',
      accessor: (row) => row.data.lineTotal,
    },
    // No margin column (FEAT-138): this grid is the document the customer
    // receives, and our own margin has no business in it. Margin per line now
    // lives in the quotation's internal tab, beside the cost baseline.
  ];
}

function importTsv(result: QuotationImportResult): string {
  return rowsToTsv(
    result.rows.map((row) => [
      row.requestedText,
      row.productName ?? '',
      String(row.quantity || ''),
      row.uom,
    ]),
  );
}

export function QuotationLinesGrid({
  quotationId,
  revisionId,
  revisionNo,
  baseSnapshotHash,
  lines,
  layoutRows,
  isDraft,
  canEdit = true,
  locale,
  copy,
}: Props) {
  const router = useRouter();
  const storageKey = useMemo(
    () => operationStorageKey(quotationId, revisionId, baseSnapshotHash),
    [baseSnapshotHash, quotationId, revisionId],
  );
  const schema = useMemo(() => columns(copy, locale), [copy, locale]);
  const labels = useMemo(() => editorLabels(copy), [copy]);
  const initialRows = useMemo(
    () => buildQuotationEditorRows(lines, layoutRows, false),
    [layoutRows, lines],
  );
  const [rows, setRows] = useState<QuotationEditorRow[]>(initialRows);
  const [editing, setEditing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [ambiguous, setAmbiguous] = useState(false);
  const [staleConflict, setStaleConflict] = useState(false);
  const [pendingImport, setPendingImport] = useState<QuotationImportResult | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const operationKeyRef = useRef<string | null>(null);

  const invariantFailure = hasQuotationLayoutInvariantFailure(lines, layoutRows);

  useEffect(() => {
    if (!editing) setRows(initialRows);
  }, [editing, initialRows]);

  function obtainOperationKey(): string {
    return getOrCreateStableOperationKey(
      safeOperationStorage(),
      storageKey,
      operationKeyRef,
    );
  }

  function clearOperationKey() {
    operationKeyRef.current = null;
    try {
      safeOperationStorage()?.removeItem(storageKey);
    } catch {
      // Nothing else to clear.
    }
  }

  function startEditing() {
    setRows(buildQuotationEditorRows(lines, layoutRows, true));
    setEditing(true);
    setError(null);
    setAmbiguous(false);
    setStaleConflict(false);
  }

  function cancelEditing() {
    clearOperationKey();
    setRows(initialRows);
    setEditing(false);
    setPendingImport(null);
    setError(null);
    setAmbiguous(false);
    setStaleConflict(false);
  }

  async function saveRows() {
    if (validationMessage || invariantFailure) {
      setError(validationMessage ?? copy.layoutInvariant);
      return;
    }
    await withSavingState(setSaving, async () => {
      setError(null);
      const operationKey = obtainOperationKey();
      const result = await submitQuotationRows(fetch, quotationId, operationKey, {
        revisionId,
        revisionNo,
        baseSnapshotHash,
        rows: serializeQuotationRows(rows),
      });
      if (result.kind === 'network') {
        setAmbiguous(true);
        setError(copy.ambiguousSave);
        return;
      }
      if (!result.ok) {
        if (result.status === 409 && result.payload?.code === 'STALE_QUOTATION_REVISION') {
          clearOperationKey();
          setStaleConflict(true);
          setAmbiguous(false);
          setError(copy.staleConflict);
          return;
        }
        if (result.status >= 500) {
          setAmbiguous(true);
          setError(copy.ambiguousSave);
          return;
        }
        clearOperationKey();
        setAmbiguous(false);
        setError(localizedServerMessage(result.payload, result.status, locale, copy));
        return;
      }
      clearOperationKey();
      setEditing(false);
      setAmbiguous(false);
      setStaleConflict(false);
      const needsFreshReadiness = lines.some(line => line.quantity === null || line.requiresExplicitPrice)
        || rows.some(row => row.type === 'product' && row.data.quantity === null);
      if (needsFreshReadiness) readSavedQuotation(router, quotationId, result.payload?.currentRevisionSnapshotHash);
      else router.refresh();
    });
  }

  async function chooseImport(file: File | undefined) {
    if (!file) return;
    setError(null);
    try {
      setPendingImport(await parseQuotationWorkbook(file));
    } catch (importError) {
      setPendingImport(null);
      setError(localizedImportError(importError, copy));
    } finally {
      if (fileInputRef.current) fileInputRef.current.value = '';
    }
  }

  function exportUnsavedRows() {
    const matrix = [
      [copy.type, copy.item, copy.product, copy.quantity, copy.uom],
      ...rows.map((row) => row.type === 'product'
        ? [row.type, row.data.requestedText, row.data.productName ?? '', String(row.data.quantity ?? ''), row.data.uom]
        : [row.type, row.data.requestedText, '', '', '']),
    ];
    const safeMatrix = matrix.map((row) => row.map((cell) => neutralizeSpreadsheetFormula(cell)));
    const blob = new Blob([rowsToTsv(safeMatrix)], { type: 'text/tab-separated-values;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `quotation-${quotationId}-revision-${revisionNo}-unsaved.tsv`;
    anchor.click();
    URL.revokeObjectURL(url);
  }

  function discardAndReload() {
    clearOperationKey();
    window.location.reload();
  }

  const summary = summarizeQuotationProductRows(rows);
  const hasUnknownQuantity = rows.some(row => row.type === 'product' && row.data.quantity === null);
  const hasUnpricedItems = rows.some(row => row.type === 'product' && row.data.requiresExplicitPrice);
  const issueMessage = hasUnknownQuantity ? requestQuantityCopy[locale].requiredBeforeIssue
    : hasUnpricedItems ? requestQuantityCopy[locale].priceRequired : null;
  const validationCode = validateQuotationEditorRows(rows);
  const validationMessage = validationCode === 'product_required'
    ? copy.productRequired
    : validationCode === 'item_required'
      ? copy.itemRequired
      : validationCode === 'quantity_invalid'
        ? copy.quantityRequired
        : validationCode === 'uom_required'
          ? copy.uomRequired
          : validationCode === 'missing_reference'
            ? copy.layoutInvariant
            : null;
  const editorReadOnly = !editing || saving || ambiguous || staleConflict;

  return (
    <div dir={locale === 'he' ? 'rtl' : 'ltr'}>
      {(!isDraft || !canEdit) && (
        <div className="mb-2 rounded-input bg-tone-info-bg px-3 py-2 text-xs leading-5 text-tone-info-fg">
          {canEdit ? copy.readOnly : copy.forbidden}
        </div>
      )}
      {invariantFailure && (
        <div role="alert" className="mb-2 rounded-input bg-tone-critical-bg px-3 py-2 text-xs leading-5 text-tone-critical-fg">
          {copy.layoutInvariant}
        </div>
      )}

      {isDraft && canEdit && (
        <div className="mb-2 flex flex-wrap items-center justify-end gap-2">
          <div className="me-auto min-w-0 text-xs" aria-live="polite">
            {error && <span role="alert" className="text-tone-critical-fg">{error}</span>}
            {!error && editing && validationMessage && (
              <span role="status" className="text-tone-warning-fg">{validationMessage}</span>
            )}
            {ambiguous && <span className="ms-2 text-text-3">{copy.retrySameKey}</span>}
            {staleConflict && <span className="ms-2 text-text-3">{copy.unsavedPreserved}</span>}
          </div>
          {editing ? (
            <>
              <input
                ref={fileInputRef}
                type="file"
                accept=".xlsx,.xls"
                className="sr-only"
                aria-label={copy.importXlsx}
                onChange={(event) => void chooseImport(event.target.files?.[0])}
              />
              {!ambiguous && !staleConflict && (
                <Button onClick={() => fileInputRef.current?.click()} disabled={saving}>
                  {copy.importXlsx}
                </Button>
              )}
              <QuotationRecoveryActions
                copy={copy}
                saving={saving}
                ambiguous={ambiguous}
                staleConflict={staleConflict}
                validationMessage={validationMessage}
                onExport={exportUnsavedRows}
                onReload={discardAndReload}
                onCancel={cancelEditing}
                onSave={() => void saveRows()}
              />
            </>
          ) : (
            <Button onClick={startEditing} disabled={invariantFailure}>
              {copy.edit}
            </Button>
          )}
        </div>
      )}

      <LineItemEditor<QuotationEditorRow>
        rows={rows}
        columns={schema}
        onChange={setRows}
        readOnly={editorReadOnly}
        labels={labels}
        makeBlankRow={createBlankQuotationRow}
        paste={{
          preview: true,
          labels: labels.paste,
          columns: [
            { index: 0, label: copy.item },
            { index: 1, label: copy.product },
            { index: 2, label: copy.quantity, align: 'end' },
            { index: 3, label: copy.uom },
          ],
          validation: pendingImport?.summary,
          externalTsv: pendingImport ? importTsv(pendingImport) : null,
          externalAppend: true,
          onExternalClose: () => setPendingImport(null),
          applyMatch: (chosen) => ({
            productId: chosen.id,
            productName: chosen.defaultName,
          }),
        }}
        renderTotals={() => issueMessage ? (
          <p className="px-3 py-2 text-sm text-text-2">{issueMessage}</p>
        ) : (
          <TotalsWaterfall
            currency={summary.currency || 'USD'}
            subtotal={summary.amount}
            total={summary.amount}
            leadingNote={formatCopy(copy.lineCount, { count: summary.count })}
          />
        )}
      />
    </div>
  );
}
