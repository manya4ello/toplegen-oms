'use client';

import Link from 'next/link';
import { useRouter, usePathname, useSearchParams } from 'next/navigation';
import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type CSSProperties,
  type ReactNode,
} from 'react';
import {
  flexRender,
  getCoreRowModel,
  useReactTable,
  type ColumnDef,
  type ColumnOrderState,
  type ColumnPinningState,
  type ColumnSizingState,
  type Header,
  type VisibilityState,
} from '@tanstack/react-table';
import { getDir, type Locale } from '@/lib/i18n';
import { useLocale } from './providers';
import { NoMatchesState } from './empty-state';

/**
 * DataTable primitive — design brief §3.1 LIST_VIEW.
 *
 * v1 (FEAT-079): generic <T> column schema, density toggle, URL-driven sort,
 *   search, filter chips, row selection + bulk-action bar, pagination,
 *   empty/loading/error states.
 *
 * v2 (FEAT-083 / FEAT-085): column visibility menu, range select via
 *   Shift+click, "Select all N across pages" banner, peek drawer (Space).
 *
 * v3 (FEAT-086): switched rendering to <table> + adopted @tanstack/react-table
 *   for column state. Adds:
 *   - column resize via drag handle on the right edge of each header
 *   - column reorder via HTML5 drag-and-drop on header label
 *   - column pinning (left / right) via Columns menu
 *   - virtualization-ready (TanStack table instance is exposed if needed
 *     downstream)
 *   All persisted in localStorage; backwards-compatible with the v1/v2
 *   column-visibility key.
 *
 * Out of scope (still pending FEATs):
 *   - Saved views as tabs (FEAT-082, needs API)
 *   - Inline edit (FEAT-084)
 *   - CSV export, group-by
 */

// ─────────────────────────────────────────────────────────────────────────────
//                                Types
// ─────────────────────────────────────────────────────────────────────────────

export type SortDirection = 'asc' | 'desc';
export type Density = 'compact' | 'default' | 'comfortable';

type DataTableCopy = {
  searchLabel: string;
  searchPlaceholder: string;
  selectAllRowsOnPage: string;
  selectRow: (rowNumber: string) => string;
  rowDensity: string;
  density: Record<Density, string>;
  columns: string;
  columnsTitle: string;
  pinLeft: string;
  pinRight: string;
  unpinLeft: string;
  unpinRight: string;
  resetLayout: string;
  reorderAndResize: string;
  noItems: string;
  noMatchesTitle: string;
  noMatchesHint: string;
  clearAllFilters: string;
  rowsOnThisPageSelected: (count: string) => string;
  selectAllAcrossPages: (count: string) => string;
  allAcrossPagesSelected: (count: string) => string;
  rowsSelected: (count: string) => string;
  clearSelection: string;
  paginationOf: string;
  pagePosition: (current: string, total: string) => string;
  previousPage: string;
  nextPage: string;
  preview: string;
  open: string;
  closePeek: string;
  pressEscPrefix: string;
  pressEscSuffix: string;
};

export const DATA_TABLE_COPY: Record<Locale, DataTableCopy> = {
  en: {
    searchLabel: 'Search table',
    searchPlaceholder: 'Search…',
    selectAllRowsOnPage: 'Select all rows on this page',
    selectRow: (rowNumber) => `Select row ${rowNumber}`,
    rowDensity: 'Row density',
    density: { compact: 'Compact', default: 'Default', comfortable: 'Comfortable' },
    columns: 'Columns',
    columnsTitle: 'Columns · resize · reorder · pin',
    pinLeft: 'Pin left',
    pinRight: 'Pin right',
    unpinLeft: 'Unpin from left',
    unpinRight: 'Unpin from right',
    resetLayout: 'Reset visibility · order · sizing · pinning',
    reorderAndResize: 'Drag a header to reorder · drag its edge to resize',
    noItems: 'No items yet',
    noMatchesTitle: 'No matches for current filters',
    noMatchesHint: 'Try removing filters or changing the date range.',
    clearAllFilters: 'Clear all filters',
    rowsOnThisPageSelected: (count) => `${count} rows on this page selected.`,
    selectAllAcrossPages: (count) => `Select all ${count} records across pages`,
    allAcrossPagesSelected: (count) => `All ${count} records across pages are selected.`,
    rowsSelected: (count) => `${count} rows selected`,
    clearSelection: 'Clear selection',
    paginationOf: 'of',
    pagePosition: (current, total) => `Page ${current} of ${total}`,
    previousPage: 'Previous',
    nextPage: 'Next',
    preview: 'Preview',
    open: 'Open',
    closePeek: 'Close preview',
    pressEscPrefix: 'Press',
    pressEscSuffix: 'to close',
  },
  ru: {
    searchLabel: 'Поиск по таблице',
    searchPlaceholder: 'Поиск…',
    selectAllRowsOnPage: 'Выбрать все строки на этой странице',
    selectRow: (rowNumber) => `Выбрать строку ${rowNumber}`,
    rowDensity: 'Плотность строк',
    density: { compact: 'Компактно', default: 'Стандартно', comfortable: 'Комфортно' },
    columns: 'Столбцы',
    columnsTitle: 'Столбцы · ширина · порядок · закрепление',
    pinLeft: 'Закрепить слева',
    pinRight: 'Закрепить справа',
    unpinLeft: 'Открепить слева',
    unpinRight: 'Открепить справа',
    resetLayout: 'Сбросить видимость · порядок · ширину · закрепление',
    reorderAndResize: 'Перетащите заголовок, чтобы изменить порядок · край — чтобы изменить ширину',
    noItems: 'Пока нет элементов',
    noMatchesTitle: 'По текущим фильтрам ничего не найдено',
    noMatchesHint: 'Попробуйте убрать фильтры или изменить диапазон дат.',
    clearAllFilters: 'Сбросить все фильтры',
    rowsOnThisPageSelected: (count) => `На этой странице выбрано строк: ${count}.`,
    selectAllAcrossPages: (count) => `Выбрать все записи на всех страницах (${count})`,
    allAcrossPagesSelected: (count) => `Выбраны все записи на всех страницах: ${count}.`,
    rowsSelected: (count) => `Выбрано строк: ${count}`,
    clearSelection: 'Снять выделение',
    paginationOf: 'из',
    pagePosition: (current, total) => `Страница ${current} из ${total}`,
    previousPage: 'Назад',
    nextPage: 'Далее',
    preview: 'Предпросмотр',
    open: 'Открыть',
    closePeek: 'Закрыть предпросмотр',
    pressEscPrefix: 'Нажмите',
    pressEscSuffix: 'чтобы закрыть',
  },
  he: {
    searchLabel: 'חיפוש בטבלה',
    searchPlaceholder: 'חיפוש…',
    selectAllRowsOnPage: 'בחירת כל השורות בעמוד זה',
    selectRow: (rowNumber) => `בחירת שורה ${rowNumber}`,
    rowDensity: 'צפיפות השורות',
    density: { compact: 'צפוף', default: 'רגיל', comfortable: 'מרווח' },
    columns: 'עמודות',
    columnsTitle: 'עמודות · שינוי רוחב · שינוי סדר · הצמדה',
    pinLeft: 'הצמדה משמאל',
    pinRight: 'הצמדה מימין',
    unpinLeft: 'ביטול הצמדה משמאל',
    unpinRight: 'ביטול הצמדה מימין',
    resetLayout: 'איפוס תצוגה · סדר · רוחב · הצמדה',
    reorderAndResize: 'גרירת כותרת לשינוי הסדר · גרירת הקצה לשינוי הרוחב',
    noItems: 'עדיין אין פריטים',
    noMatchesTitle: 'לא נמצאו תוצאות למסננים הנוכחיים',
    noMatchesHint: 'אפשר להסיר מסננים או לשנות את טווח התאריכים.',
    clearAllFilters: 'ניקוי כל המסננים',
    rowsOnThisPageSelected: (count) => `נבחרו ${count} שורות בעמוד זה.`,
    selectAllAcrossPages: (count) => `בחירת כל ${count} הרשומות בכל העמודים`,
    allAcrossPagesSelected: (count) => `כל ${count} הרשומות בכל העמודים נבחרו.`,
    rowsSelected: (count) => `שורות שנבחרו: ${count}`,
    clearSelection: 'ביטול הבחירה',
    paginationOf: 'מתוך',
    pagePosition: (current, total) => `עמוד ${current} מתוך ${total}`,
    previousPage: 'הקודם',
    nextPage: 'הבא',
    preview: 'תצוגה מקדימה',
    open: 'פתיחה',
    closePeek: 'סגירת התצוגה המקדימה',
    pressEscPrefix: 'לחצו על',
    pressEscSuffix: 'לסגירה',
  },
};

const NUMBER_FORMATTERS: Record<Locale, Intl.NumberFormat> = {
  en: new Intl.NumberFormat('en-US'),
  ru: new Intl.NumberFormat('ru-RU'),
  he: new Intl.NumberFormat('he-IL'),
};

function formatCount(locale: Locale, value: number): string {
  return NUMBER_FORMATTERS[locale].format(value);
}

export interface DataTableColumn<T> {
  id: string;
  header: ReactNode;
  cell: (row: T, rowIndex: number) => ReactNode;
  sortable?: boolean;
  align?: 'start' | 'end' | 'center';
  width?: string;
  minWidth?: string;
  /** Hide by default; user can toggle via Columns menu */
  hiddenByDefault?: boolean;
  /** Cannot be hidden via the Columns menu (e.g. primary identifier) */
  alwaysVisible?: boolean;
  /** Disable resize for this column (e.g. fixed status pill / amount) */
  resizable?: boolean;
  className?: string;
  mono?: boolean;
  menuLabel?: string;
}

export interface FilterChipDef {
  id: string;
  label: string;
  removeKeys: string[];
}

export interface BulkActionContext {
  selectedIds: string[];
  allAcrossPages: boolean;
  clearSelection: () => void;
}

export interface DataTableProps<T> {
  id: string;
  rows: T[];
  total: number;
  limit: number;
  offset: number;
  columns: DataTableColumn<T>[];
  rowKey: (row: T) => string;
  empty?: ReactNode;
  emptyFiltered?: ReactNode;
  loading?: boolean;
  error?: ReactNode;
  rowHref?: (row: T) => string;
  onRowClick?: (row: T) => void;
  searchPlaceholder?: string;
  searchValue?: string;
  filterChips?: FilterChipDef[];
  renderBulkActions?: (ctx: BulkActionContext) => ReactNode;
  primaryAction?: ReactNode;
  totalLabel?: string;
  renderPeek?: (row: T) => ReactNode;
  peekTitle?: (row: T) => string;
}

// ─────────────────────────────────────────────────────────────────────────────
//                       Generic localStorage hook factory
// ─────────────────────────────────────────────────────────────────────────────

function makeStorageHook<T>(
  storageKey: (id: string) => string,
  evtName: string,
  parse: (raw: string | null) => T,
  fallback: T,
) {
  function subscribe(cb: () => void) {
    window.addEventListener('storage', cb);
    window.addEventListener(evtName, cb);
    return () => {
      window.removeEventListener('storage', cb);
      window.removeEventListener(evtName, cb);
    };
  }
  return function useStored(id: string): [T, (next: T) => void] {
    // BUG-106 follow-up — useSyncExternalStore calls getSnapshot on every
    // render and compares results via Object.is. Naive `parse()` returns a
    // fresh `{}`/`[]` literal per call → React always sees "store changed" →
    // re-render → fresh literal → React error #185 (Maximum update depth).
    // Cache the parsed value keyed by the raw localStorage string so getSnapshot
    // returns a stable reference until the underlying string actually changes.
    const cacheRef = useRef<{ raw: string | null; parsed: T } | null>(null);
    const value = useSyncExternalStore(
      subscribe,
      () => {
        let raw: string | null;
        try { raw = localStorage.getItem(storageKey(id)); } catch { return fallback; }
        const cached = cacheRef.current;
        if (cached && cached.raw === raw) return cached.parsed;
        let parsed: T;
        try { parsed = parse(raw); } catch { parsed = fallback; }
        cacheRef.current = { raw, parsed };
        return parsed;
      },
      () => fallback,
    );
    const setValue = useCallback((next: T) => {
      try {
        localStorage.setItem(storageKey(id), JSON.stringify(next));
        window.dispatchEvent(new Event(evtName));
      } catch { /* ignore */ }
    }, [id]);
    return [value, setValue];
  };
}

const useDensity = makeStorageHook<Density>(
  (id) => `dt.${id}.density`,
  'dt-density-change',
  (raw) => {
    if (!raw) return 'compact';
    try {
      const parsed = JSON.parse(raw);
      if (parsed === 'compact' || parsed === 'default' || parsed === 'comfortable') return parsed;
    } catch { /* fallthrough */ }
    if (raw === 'compact' || raw === 'default' || raw === 'comfortable') return raw;
    return 'compact';
  },
  'compact',
);

const useColVisibility = makeStorageHook<Record<string, boolean>>(
  (id) => `dt.${id}.cols`,
  'dt-cols-change',
  (raw) => {
    if (!raw) return {};
    try { return JSON.parse(raw) as Record<string, boolean>; } catch { return {}; }
  },
  {},
);

const useColOrder = makeStorageHook<string[]>(
  (id) => `dt.${id}.order`,
  'dt-order-change',
  (raw) => {
    if (!raw) return [];
    try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; }
  },
  [],
);

const useColSizing = makeStorageHook<Record<string, number>>(
  (id) => `dt.${id}.sizing`,
  'dt-sizing-change',
  (raw) => {
    if (!raw) return {};
    try { return JSON.parse(raw) as Record<string, number>; } catch { return {}; }
  },
  {},
);

const useColPinning = makeStorageHook<ColumnPinningState>(
  (id) => `dt.${id}.pinning`,
  'dt-pinning-change',
  (raw) => {
    if (!raw) return { left: [], right: [] };
    try {
      const v = JSON.parse(raw) as Partial<ColumnPinningState>;
      return { left: Array.isArray(v.left) ? v.left : [], right: Array.isArray(v.right) ? v.right : [] };
    } catch { return { left: [], right: [] }; }
  },
  { left: [], right: [] },
);

const ROW_HEIGHT: Record<Density, number> = {
  compact: 32,
  default: 40,
  comfortable: 52,
};

// ─────────────────────────────────────────────────────────────────────────────
//                         URL-driven sort helpers
// ─────────────────────────────────────────────────────────────────────────────

function parseSortParam(s: string | null): { id: string; dir: SortDirection } | null {
  if (!s) return null;
  const [id, dir] = s.split(':');
  if (!id) return null;
  return { id, dir: dir === 'desc' ? 'desc' : 'asc' };
}

function sortHref(
  pathname: string,
  currentParams: URLSearchParams,
  columnId: string,
  current: { id: string; dir: SortDirection } | null,
): string {
  const next = new URLSearchParams(currentParams);
  let nextSort: string;
  if (current?.id === columnId) {
    nextSort = current.dir === 'asc' ? `${columnId}:desc` : '';
  } else {
    nextSort = `${columnId}:asc`;
  }
  if (nextSort) next.set('sort', nextSort); else next.delete('sort');
  next.delete('page');
  const qs = next.toString();
  return qs ? `${pathname}?${qs}` : pathname;
}

// Width string ("140px", "1fr", "minmax(...)") → px number for TanStack sizing
function parseWidthToPx(w: string | undefined): number | null {
  if (!w) return null;
  const m = w.match(/^(\d+)px$/);
  if (m) return parseInt(m[1]!, 10);
  return null;
}

export function getPinnedColumnPositionStyle(
  pinned: 'left' | 'right' | false,
  leftOffset: number,
  rightOffset: number,
): Pick<CSSProperties, 'position' | 'left' | 'right'> {
  // TanStack pin sides are physical edges; inline-start/end would reverse them in RTL.
  if (pinned === 'left') return { position: 'sticky', left: leftOffset };
  if (pinned === 'right') return { position: 'sticky', right: rightOffset };
  return {};
}

// ─────────────────────────────────────────────────────────────────────────────
//                                Component
// ─────────────────────────────────────────────────────────────────────────────

export function DataTable<T>({
  id,
  rows,
  total,
  limit,
  offset,
  columns,
  rowKey,
  empty,
  emptyFiltered,
  loading,
  error,
  rowHref,
  onRowClick,
  searchPlaceholder,
  searchValue,
  filterChips,
  renderBulkActions,
  primaryAction,
  totalLabel,
  renderPeek,
  peekTitle,
}: DataTableProps<T>) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { locale } = useLocale();
  const copy = DATA_TABLE_COPY[locale];
  const rtl = getDir(locale) === 'rtl';

  // ── Persisted layout state ───────────────────────────────────────────
  const [density, setDensity] = useDensity(id);
  const [storedVisibility, setStoredVisibility] = useColVisibility(id);
  const [storedOrder, setStoredOrder] = useColOrder(id);
  const [storedSizing, setStoredSizing] = useColSizing(id);
  const [storedPinning, setStoredPinning] = useColPinning(id);

  // Derive TanStack VisibilityState from our { [id]: bool|undefined } + column flags
  const visibilityState: VisibilityState = useMemo(() => {
    const out: VisibilityState = {};
    for (const c of columns) {
      if (c.alwaysVisible) { out[c.id] = true; continue; }
      const stored = storedVisibility[c.id];
      if (stored === true) { out[c.id] = true; continue; }
      if (stored === false) { out[c.id] = false; continue; }
      out[c.id] = !c.hiddenByDefault;
    }
    return out;
  }, [columns, storedVisibility]);

  // Order: stored or natural order
  const orderState: ColumnOrderState = useMemo(() => {
    if (storedOrder.length === 0) return columns.map((c) => c.id);
    // Filter stored order to existing column ids + append any new columns at the end
    const known = new Set(columns.map((c) => c.id));
    const filtered = storedOrder.filter((cid) => known.has(cid));
    const missing = columns.filter((c) => !filtered.includes(c.id)).map((c) => c.id);
    return [...filtered, ...missing];
  }, [columns, storedOrder]);

  // Sizing: stored, fallback to width prop parsed to px
  const sizingState: ColumnSizingState = useMemo(() => {
    const out: ColumnSizingState = {};
    for (const c of columns) {
      const stored = storedSizing[c.id];
      if (typeof stored === 'number' && stored > 0) { out[c.id] = stored; continue; }
      const fromWidth = parseWidthToPx(c.width);
      if (fromWidth) out[c.id] = fromWidth;
    }
    return out;
  }, [columns, storedSizing]);

  // ── TanStack columns ─────────────────────────────────────────────────
  const tsColumns: ColumnDef<T>[] = useMemo(
    () => columns.map((c) => ({
      id: c.id,
      header: () => c.header,
      cell: ({ row }) => c.cell(row.original, row.index),
      enableResizing: c.resizable !== false && !c.alwaysVisible ? true : c.resizable === true,
      enableHiding: !c.alwaysVisible,
      size: parseWidthToPx(c.width) ?? 160,
      minSize: parseWidthToPx(c.minWidth) ?? 80,
    })),
    [columns],
  );

  const table = useReactTable<T>({
    data: rows,
    columns: tsColumns,
    state: {
      columnVisibility: visibilityState,
      columnOrder: orderState,
      columnSizing: sizingState,
      columnPinning: storedPinning,
    },
    onColumnVisibilityChange: (updater) => {
      const next = typeof updater === 'function' ? updater(visibilityState) : updater;
      const merged: Record<string, boolean> = { ...storedVisibility };
      for (const c of columns) {
        if (c.alwaysVisible) continue;
        const v = next[c.id];
        if (v === undefined) {
          delete merged[c.id];
        } else if (v === !c.hiddenByDefault) {
          // Match default → drop the override
          delete merged[c.id];
        } else {
          merged[c.id] = v;
        }
      }
      setStoredVisibility(merged);
    },
    onColumnOrderChange: (updater) => {
      const next = typeof updater === 'function' ? updater(orderState) : updater;
      setStoredOrder(next);
    },
    onColumnSizingChange: (updater) => {
      const next = typeof updater === 'function' ? updater(sizingState) : updater;
      setStoredSizing(next);
    },
    onColumnPinningChange: (updater) => {
      const next = typeof updater === 'function' ? updater(storedPinning) : updater;
      setStoredPinning({ left: next.left ?? [], right: next.right ?? [] });
    },
    columnResizeMode: 'onChange',
    enableColumnResizing: true,
    enableColumnPinning: true,
    getCoreRowModel: getCoreRowModel(),
    getRowId: (row) => rowKey(row),
  });

  // ── Selection / range / peek state ───────────────────────────────────
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [allAcrossPages, setAllAcrossPages] = useState(false);
  const [peekRow, setPeekRow] = useState<T | null>(null);
  const [focusedRowKey, setFocusedRowKey] = useState<string | null>(null);
  const lastClickedKeyRef = useRef<string | null>(null);

  function clearSelection() {
    setSelected(new Set());
    setAllAcrossPages(false);
  }

  function toggleRow(key: string) {
    setAllAcrossPages(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }

  function rangeSelect(toKey: string) {
    const fromKey = lastClickedKeyRef.current;
    if (!fromKey) { toggleRow(toKey); return; }
    const fromIdx = rows.findIndex((r) => rowKey(r) === fromKey);
    const toIdx = rows.findIndex((r) => rowKey(r) === toKey);
    if (fromIdx < 0 || toIdx < 0) { toggleRow(toKey); return; }
    const [lo, hi] = fromIdx < toIdx ? [fromIdx, toIdx] : [toIdx, fromIdx];
    setAllAcrossPages(false);
    setSelected((prev) => {
      const next = new Set(prev);
      for (let i = lo; i <= hi; i++) next.add(rowKey(rows[i]!));
      return next;
    });
  }

  function onCheckboxClick(e: React.MouseEvent, key: string) {
    if (e.shiftKey && lastClickedKeyRef.current && lastClickedKeyRef.current !== key) {
      e.preventDefault();
      rangeSelect(key);
    } else {
      toggleRow(key);
    }
    lastClickedKeyRef.current = key;
  }

  function toggleAll() {
    setAllAcrossPages(false);
    setSelected((prev) => {
      if (prev.size === rows.length) return new Set();
      return new Set(rows.map(rowKey));
    });
  }

  function onSearchSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const fd = new FormData(e.currentTarget);
    const q = String(fd.get('q') ?? '').trim();
    const next = new URLSearchParams(searchParams);
    if (q) next.set('q', q); else next.delete('q');
    next.delete('page');
    const qs = next.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  function dismissChip(chip: FilterChipDef) {
    const next = new URLSearchParams(searchParams);
    chip.removeKeys.forEach((k) => next.delete(k));
    next.delete('page');
    const qs = next.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  function onRowKeyDown(e: React.KeyboardEvent, row: T) {
    if (renderPeek && e.key === ' ') {
      const target = e.target as HTMLElement;
      if (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT') return;
      e.preventDefault();
      setPeekRow(row);
    }
  }

  useEffect(() => {
    if (!peekRow) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setPeekRow(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [peekRow]);

  const currentSort = parseSortParam(searchParams.get('sort'));
  const hasFilters = (filterChips && filterChips.length > 0) || !!searchParams.get('q');
  // Row selection exists only to feed a bulk action. With no caller supplying
  // one, the checkboxes promised a multi-select the product cannot perform,
  // and clicking them did nothing visible (BUG-196).
  const selectionEnabled = Boolean(renderBulkActions);
  const selectionColumnWidth = 40;
  const selectionOffset = selectionEnabled ? selectionColumnWidth : 0;
  const leftPinnedSelectionOffset = rtl ? 0 : selectionOffset;
  const rightPinnedSelectionOffset = rtl ? selectionOffset : 0;
  const allSelected = rows.length > 0 && selected.size === rows.length;
  const someSelected = selected.size > 0 && selected.size < rows.length;
  const hasSelection = selected.size > 0 || allAcrossPages;
  const showFilteredEmpty = !loading && rows.length === 0 && hasFilters;
  const showEmpty = !loading && rows.length === 0 && !hasFilters;
  const moreAcrossPages = total > rows.length;

  const headerGroups = table.getHeaderGroups();
  const visibleLeafColumns = table.getVisibleLeafColumns();

  // Map column id → DataTableColumn for quick lookup at render time
  const colById = useMemo(() => {
    const m = new Map<string, DataTableColumn<T>>();
    for (const c of columns) m.set(c.id, c);
    return m;
  }, [columns]);

  return (
    <div dir={getDir(locale)} className="flex w-full flex-col gap-3">
      {/* ── Toolbar ── */}
      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={onSearchSubmit} className="relative w-full sm:w-auto">
          <svg className="pointer-events-none absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2"
            style={{ color: 'var(--text-3)' }}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth="1.8" aria-hidden>
            <circle cx="11" cy="11" r="6" />
            <path d="M20 20l-4-4" />
          </svg>
          <input
            type="search"
            name="q"
            defaultValue={searchValue ?? ''}
            aria-label={copy.searchLabel}
            placeholder={searchPlaceholder ?? copy.searchPlaceholder}
            className="h-8 w-full rounded-md border ps-8 pe-3 text-[13px] outline-none transition focus:ring-2 focus:ring-[var(--accent-border)] sm:w-64 [@media(pointer:coarse)]:h-11"
            style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)', color: 'var(--text-1)' }}
          />
        </form>

        {filterChips && filterChips.map((chip) => (
          <button
            key={chip.id}
            type="button"
            onClick={() => dismissChip(chip)}
            className="inline-flex h-7 items-center justify-center gap-1.5 rounded-full border px-2.5 text-[12px] font-medium transition hover:opacity-80 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:px-3"
            style={{ background: 'var(--accent-tint)', borderColor: 'var(--accent-border)', color: 'var(--accent)' }}
          >
            <span>{chip.label}</span>
            <svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden>
              <path d="M6 6l12 12M18 6L6 18" />
            </svg>
          </button>
        ))}

        <span className="flex-1" />

        <ColumnsMenu
          colById={colById}
          table={table}
          copy={copy}
          locale={locale}
          resetLayout={() => {
            setStoredVisibility({});
            setStoredOrder([]);
            setStoredSizing({});
            setStoredPinning({ left: [], right: [] });
          }}
        />

        <DensityToggle density={density} onChange={setDensity} copy={copy} />

        {primaryAction}
      </div>

      {/* ── Error banner ── */}
      {error && (
        <div
          role="alert"
          className="rounded-md border px-3 py-2 text-[12.5px]"
          style={{ background: 'var(--tone-critical-bg)', borderColor: 'var(--tone-critical-bd)', color: 'var(--tone-critical-fg)' }}
        >
          {error}
        </div>
      )}

      {/* ── Select-all-across-pages banner ── */}
      {allSelected && moreAcrossPages && !allAcrossPages && (
        <div
          className="flex items-center justify-between rounded-md border px-3 py-2 text-[12.5px]"
          style={{ background: 'var(--accent-tint)', borderColor: 'var(--accent-border)', color: 'var(--text-2)' }}
        >
          <span role="status">{copy.rowsOnThisPageSelected(formatCount(locale, rows.length))}</span>
          <button
            type="button"
            onClick={() => setAllAcrossPages(true)}
            className="font-semibold hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            {copy.selectAllAcrossPages(formatCount(locale, total))}
          </button>
        </div>
      )}
      {allAcrossPages && (
        <div
          className="flex items-center justify-between rounded-md border px-3 py-2 text-[12.5px]"
          style={{ background: 'var(--accent-tint)', borderColor: 'var(--accent-border)', color: 'var(--text-1)' }}
        >
          <span role="status">{copy.allAcrossPagesSelected(formatCount(locale, total))}</span>
          <button
            type="button"
            onClick={clearSelection}
            className="hover:underline"
            style={{ color: 'var(--accent)' }}
          >
            {copy.clearSelection}
          </button>
        </div>
      )}

      {/* ── Table ── */}
      <div
        className="overflow-x-auto overflow-y-hidden rounded-lg"
        style={{ background: 'var(--bg-surface)', border: '1px solid var(--border-1)' }}
      >
        <table
          className="w-full border-collapse"
          style={{ tableLayout: 'fixed', width: table.getCenterTotalSize() + table.getLeftTotalSize() + table.getRightTotalSize() + selectionOffset }}
        >
          <thead
            className="sticky top-0 z-20"
            style={{ background: 'var(--bg-surface-2)' }}
          >
            {headerGroups.map((hg) => (
              <tr key={hg.id} style={{ height: 36, borderBottom: '1px solid var(--border-1)' }}>
                {selectionEnabled && (
                  <th
                    className="sticky start-0 z-30"
                    style={{
                      width: 40,
                      background: 'var(--bg-surface-2)',
                      borderInlineEnd: '1px solid var(--border-1)',
                    }}
                  >
                    <div className="flex items-center justify-center">
                      <input
                        type="checkbox"
                        checked={allSelected || allAcrossPages}
                        ref={(el) => { if (el) el.indeterminate = someSelected; }}
                        onChange={toggleAll}
                        aria-label={copy.selectAllRowsOnPage}
                      />
                    </div>
                  </th>
                )}
                {hg.headers.map((header) => {
                  const c = colById.get(header.column.id);
                  if (!c) return null;
                  return (
                    <ResizableHeaderCell
                      key={header.id}
                      header={header}
                      column={c}
                      currentSort={currentSort}
                      sortHref={(colId) => sortHref(pathname, searchParams, colId, currentSort)}
                      onReorder={(fromId, toId) => reorderColumns(orderState, fromId, toId, setStoredOrder)}
                      leftSelectionOffset={leftPinnedSelectionOffset}
                      rightSelectionOffset={rightPinnedSelectionOffset}
                    />
                  );
                })}
              </tr>
            ))}
          </thead>
          <tbody>
            {loading && <SkeletonRows count={8} columnCount={visibleLeafColumns.length + 1} rowHeight={ROW_HEIGHT[density]} />}

            {!loading && table.getRowModel().rows.map((tsRow, rowIndex) => {
              const row = tsRow.original;
              const key = rowKey(row);
              const isSelected = allAcrossPages || selected.has(key);
              const isFocused = focusedRowKey === key;

              const trStyle: CSSProperties = {
                height: ROW_HEIGHT[density],
                background: isSelected ? 'var(--accent-tint)' : undefined,
                outline: isFocused ? '2px solid var(--accent)' : undefined,
                outlineOffset: '-2px',
                cursor: rowHref || onRowClick ? 'pointer' : undefined,
              };

              function onRowClickHandler(e: React.MouseEvent) {
                if ((e.target as HTMLElement).closest('input,button,a')) return;
                if (rowHref) router.push(rowHref(row));
                else if (onRowClick) onRowClick(row);
              }

              return (
                <tr
                  key={key}
                  tabIndex={onRowClick || renderPeek || rowHref ? 0 : -1}
                  onClick={(rowHref || onRowClick) ? onRowClickHandler : undefined}
                  onFocus={() => setFocusedRowKey(key)}
                  onBlur={() => setFocusedRowKey(null)}
                  onKeyDown={(e) => {
                    onRowKeyDown(e, row);
                    if (e.key === 'Enter' && rowHref) {
                      const target = e.target as HTMLElement;
                      if (target.tagName !== 'INPUT' && target.tagName !== 'BUTTON' && target.tagName !== 'A') {
                        e.preventDefault();
                        router.push(rowHref(row));
                      }
                    }
                  }}
                  className="hover:bg-[var(--bg-hover)]"
                  style={{ ...trStyle, borderBottom: '1px solid var(--border-1)' }}
                >
                  {selectionEnabled && (
                    <td
                      className="sticky start-0 z-10"
                      style={{
                        width: 40,
                        background: isSelected ? 'var(--accent-tint)' : 'var(--bg-surface)',
                        borderInlineEnd: '1px solid var(--border-1)',
                      }}
                      onClick={(e) => e.stopPropagation()}
                    >
                      <div className="flex items-center justify-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => { /* handled by onClick */ }}
                          onClick={(e) => onCheckboxClick(e, key)}
                          aria-label={copy.selectRow(formatCount(locale, rowIndex + 1))}
                        />
                      </div>
                    </td>
                  )}
                  {tsRow.getVisibleCells().map((cell) => {
                    const c = colById.get(cell.column.id);
                    if (!c) return null;
                    return (
                      <DataCell
                        key={cell.id}
                        column={c}
                        cellContent={flexRender(cell.column.columnDef.cell, cell.getContext())}
                        size={cell.column.getSize()}
                        pinned={cell.column.getIsPinned()}
                        leftOffset={cell.column.getStart('left') + leftPinnedSelectionOffset}
                        rightOffset={cell.column.getAfter('right') + rightPinnedSelectionOffset}
                        rowSelectedBg={isSelected}
                      />
                    );
                  })}
                </tr>
              );
            })}
          </tbody>
        </table>

        {/* Empty states (Brief 5) — use RouteEmptyState / NoMatchesState
            from `@/components/empty-state` for the new visual; fall back to
            this minimal text for pages that haven't been migrated. */}
        {showEmpty && (
          empty
            ? <div className="px-4 py-4">{empty}</div>
            : <div className="flex flex-col items-center justify-center gap-2 px-6 py-16 text-center" style={{ color: 'var(--text-3)' }}>
                <span role="status" className="text-sm">{copy.noItems}</span>
              </div>
        )}
        {showFilteredEmpty && (
          emptyFiltered
            ? <div className="px-4 py-4">{emptyFiltered}</div>
            : <div className="px-4 py-4">
                <NoMatchesState
                  onClearFilters={() => router.push(pathname)}
                  message={copy.noMatchesTitle}
                  hint={copy.noMatchesHint}
                  clearLabel={copy.clearAllFilters}
                />
              </div>
        )}
      </div>

      {/* ── Pagination footer ── */}
      {total > limit && !loading && (
        <DataTablePagination total={total} limit={limit} offset={offset} totalLabel={totalLabel} locale={locale} copy={copy} rtl={rtl} />
      )}

      {/* ── Bulk action bar ── */}
      {hasSelection && renderBulkActions && (
        <div
          role="toolbar"
          aria-label={copy.rowsSelected(formatCount(locale, allAcrossPages ? total : selected.size))}
          className="fixed bottom-6 start-1/2 z-40 flex items-center gap-3 rounded-full px-4 py-2 shadow-xl"
          style={{
            background: 'var(--bg-surface)',
            border: '1px solid var(--border-1)',
            transform: rtl ? 'translateX(50%)' : 'translateX(-50%)',
          }}
        >
          <span role="status" className="text-[12.5px] font-semibold tabular-nums" style={{ color: 'var(--text-1)' }}>
            {copy.rowsSelected(formatCount(locale, allAcrossPages ? total : selected.size))}
          </span>
          <span style={{ color: 'var(--border-2)' }}>·</span>
          {renderBulkActions({
            selectedIds: Array.from(selected),
            allAcrossPages,
            clearSelection,
          })}
          <button
            type="button"
            onClick={clearSelection}
            className="text-[11.5px]"
            style={{ color: 'var(--text-3)' }}
          >
            {copy.clearSelection}
          </button>
        </div>
      )}

      {/* ── Peek drawer ── */}
      {peekRow !== null && renderPeek && (
        <PeekDrawer
          title={peekTitle?.(peekRow) ?? copy.preview}
          onClose={() => setPeekRow(null)}
          openHref={rowHref?.(peekRow)}
          copy={copy}
        >
          {renderPeek(peekRow)}
        </PeekDrawer>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
//                              Sub-components
// ─────────────────────────────────────────────────────────────────────────────

function reorderColumns(
  order: string[],
  fromId: string,
  toId: string,
  setOrder: (next: string[]) => void,
) {
  if (fromId === toId) return;
  const fromIdx = order.indexOf(fromId);
  const toIdx = order.indexOf(toId);
  if (fromIdx < 0 || toIdx < 0) return;
  const next = [...order];
  next.splice(fromIdx, 1);
  next.splice(toIdx, 0, fromId);
  setOrder(next);
}

export function handleColumnsPopoverKeyDown(
  event: Pick<KeyboardEvent, 'key' | 'preventDefault'>,
  close: () => void,
  restoreTriggerFocus: () => void,
) {
  if (event.key !== 'Escape') return;
  event.preventDefault();
  close();
  restoreTriggerFocus();
}

function ResizableHeaderCell<T>({
  header,
  column,
  currentSort,
  sortHref,
  onReorder,
  leftSelectionOffset,
  rightSelectionOffset,
}: {
  header: Header<T, unknown>;
  column: DataTableColumn<T>;
  currentSort: { id: string; dir: SortDirection } | null;
  sortHref: (colId: string) => string;
  onReorder: (fromId: string, toId: string) => void;
  leftSelectionOffset: number;
  rightSelectionOffset: number;
}) {
  const [dragOver, setDragOver] = useState(false);
  const align = column.align ?? 'start';
  const isSorted = currentSort?.id === column.id;
  const pinned = header.column.getIsPinned();
  const size = header.getSize();

  const stickyStyle: CSSProperties = pinned === 'left'
    ? { ...getPinnedColumnPositionStyle(pinned, header.column.getStart('left') + leftSelectionOffset, header.column.getAfter('right') + rightSelectionOffset), zIndex: 21, background: 'var(--bg-surface-2)', borderRight: '1px solid var(--border-1)' }
    : pinned === 'right'
      ? { ...getPinnedColumnPositionStyle(pinned, header.column.getStart('left') + leftSelectionOffset, header.column.getAfter('right') + rightSelectionOffset), zIndex: 21, background: 'var(--bg-surface-2)', borderLeft: '1px solid var(--border-1)' }
      : {};

  const cellCls = `relative px-3 ${align === 'end' ? 'text-end' : align === 'center' ? 'text-center' : 'text-start'}`;

  return (
    <th
      style={{ width: size, ...stickyStyle, outline: dragOver ? '2px solid var(--accent)' : undefined, outlineOffset: '-2px' }}
      className={cellCls + ' text-[11px] font-semibold uppercase tracking-wide'}
      draggable
      onDragStart={(e) => {
        e.dataTransfer.setData('text/plain', column.id);
        e.dataTransfer.effectAllowed = 'move';
      }}
      onDragOver={(e) => { e.preventDefault(); e.dataTransfer.dropEffect = 'move'; setDragOver(true); }}
      onDragLeave={() => setDragOver(false)}
      onDrop={(e) => {
        e.preventDefault();
        const fromId = e.dataTransfer.getData('text/plain');
        if (fromId && fromId !== column.id) onReorder(fromId, column.id);
        setDragOver(false);
      }}
    >
      <div
        className="flex items-center"
        style={{ color: 'var(--text-3)', justifyContent: align === 'end' ? 'flex-end' : align === 'center' ? 'center' : 'flex-start' }}
      >
        {column.sortable ? (
          <Link
            href={sortHref(column.id)}
            scroll={false}
            className="inline-flex items-center hover:opacity-80"
            style={{ color: isSorted ? 'var(--text-1)' : undefined }}
            onClick={(e) => e.stopPropagation()}
            draggable={false}
            onDragStart={(e) => e.stopPropagation()}
          >
            <span>{column.header}</span>
            <span className="ms-1 inline-flex items-center" aria-hidden>
              {isSorted ? (
                currentSort!.dir === 'asc' ? (
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M6 15l6-6 6 6" /></svg>
                ) : (
                  <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round"><path d="M6 9l6 6 6-6" /></svg>
                )
              ) : (
                <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" style={{ opacity: 0.4 }}><path d="M8 9l4-4 4 4M8 15l4 4 4-4" /></svg>
              )}
            </span>
          </Link>
        ) : (
          <span>{column.header}</span>
        )}
      </div>

      {/* Resize handle */}
      {header.column.getCanResize() && (
        <div
          onMouseDown={header.getResizeHandler()}
          onTouchStart={header.getResizeHandler()}
          onClick={(e) => e.stopPropagation()}
          onDragStart={(e) => e.preventDefault()}
          draggable={false}
          className="absolute top-0 end-0 h-full w-1 cursor-col-resize select-none touch-none hover:bg-[var(--accent)]"
          style={{
            background: header.column.getIsResizing() ? 'var(--accent)' : 'transparent',
          }}
          aria-hidden
        />
      )}
    </th>
  );
}

function DataCell<T>({
  column,
  cellContent,
  size,
  pinned,
  leftOffset,
  rightOffset,
  rowSelectedBg,
}: {
  column: DataTableColumn<T>;
  cellContent: ReactNode;
  size: number;
  pinned: 'left' | 'right' | false;
  leftOffset: number;
  rightOffset: number;
  rowSelectedBg: boolean;
}) {
  const align = column.align ?? 'start';
  const cls = [
    'truncate px-3',
    align === 'end' ? 'text-end' : align === 'center' ? 'text-center' : 'text-start',
    column.mono ? 'mono' : '',
    column.className ?? '',
  ].filter(Boolean).join(' ');

  const stickyStyle: CSSProperties = pinned === 'left'
    ? {
        ...getPinnedColumnPositionStyle(pinned, leftOffset, rightOffset),
        zIndex: 1,
        background: rowSelectedBg ? 'var(--accent-tint)' : 'var(--bg-surface)',
        borderRight: '1px solid var(--border-1)',
      }
      : pinned === 'right'
        ? {
          ...getPinnedColumnPositionStyle(pinned, leftOffset, rightOffset),
          zIndex: 1,
          background: rowSelectedBg ? 'var(--accent-tint)' : 'var(--bg-surface)',
          borderLeft: '1px solid var(--border-1)',
        }
      : {};

  return <td className={cls} style={{ width: size, ...stickyStyle }}>{cellContent}</td>;
}

function DensityToggle({ density, onChange, copy }: { density: Density; onChange: (d: Density) => void; copy: DataTableCopy }) {
  const options: Array<{ id: Density; label: string }> = [
    { id: 'compact', label: copy.density.compact },
    { id: 'default', label: copy.density.default },
    { id: 'comfortable', label: copy.density.comfortable },
  ];
  return (
    <div
      className="inline-flex items-center rounded-md p-0.5"
      style={{ background: 'var(--bg-surface-2)', border: '1px solid var(--border-1)' }}
      role="radiogroup"
      aria-label={copy.rowDensity}
    >
      {options.map((o) => {
        const active = density === o.id;
        return (
          <button
            key={o.id}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onChange(o.id)}
            className="h-6 px-2 text-[11px] font-medium rounded [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:px-3"
            style={{
              background: active ? 'var(--bg-surface)' : 'transparent',
              color: active ? 'var(--text-1)' : 'var(--text-3)',
              boxShadow: active ? 'var(--shadow-1)' : undefined,
            }}
          >
            {o.label}
          </button>
        );
      })}
    </div>
  );
}

function ColumnsMenu<T>({
  colById,
  table,
  resetLayout,
  copy,
  locale,
}: {
  colById: Map<string, DataTableColumn<T>>;
  table: ReturnType<typeof useReactTable<T>>;
  resetLayout: () => void;
  copy: DataTableCopy;
  locale: Locale;
}) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  const headingId = useId();

  const closePopover = useCallback(() => {
    setOpen(false);
    triggerRef.current?.focus();
  }, []);

  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => {
      handleColumnsPopoverKeyDown(e, () => setOpen(false), () => triggerRef.current?.focus());
    };
    document.addEventListener('mousedown', onClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onClick);
      document.removeEventListener('keydown', onKey);
    };
  }, [open]);

  const allLeaf = table.getAllLeafColumns();
  const orderedLeaf = useMemo(() => {
    const orderState = table.getState().columnOrder;
    if (orderState.length === 0) return allLeaf;
    const byId = new Map(allLeaf.map((c) => [c.id, c] as const));
    const result = orderState.map((id) => byId.get(id)).filter((x): x is NonNullable<typeof x> => !!x);
    // Append any not in order
    for (const c of allLeaf) if (!orderState.includes(c.id)) result.push(c);
    return result;
    // Re-derive when state changes — `table` itself is stable but its state is not
  }, [table, allLeaf]);

  const hiddenCount = allLeaf.filter((c) => !c.getIsVisible()).length;
  const pinned = table.getState().columnPinning;
  const pinnedCount = (pinned.left?.length ?? 0) + (pinned.right?.length ?? 0);

  return (
    <div ref={ref} className="relative">
      <button
        ref={triggerRef}
        type="button"
        onClick={() => setOpen((v) => !v)}
        aria-expanded={open}
        aria-controls={popoverId}
        aria-label={copy.columns}
        title={copy.columnsTitle}
        className="inline-flex h-7 items-center gap-1 rounded-md border px-2 text-[11.5px] font-medium hover:opacity-80 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:px-3"
        style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-1)', color: 'var(--text-2)' }}
      >
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
          <rect x="3" y="4" width="18" height="16" rx="1" />
          <path d="M9 4v16M15 4v16" />
        </svg>
        <span>{copy.columns}</span>
        {(hiddenCount > 0 || pinnedCount > 0) && (
          <span className="tabular-nums" style={{ color: 'var(--text-3)' }}>
            <bdi dir="ltr">({hiddenCount > 0 ? `−${formatCount(locale, hiddenCount)}` : ''}{hiddenCount > 0 && pinnedCount > 0 ? ' · ' : ''}{pinnedCount > 0 ? `📌${formatCount(locale, pinnedCount)}` : ''})</bdi>
          </span>
        )}
      </button>

      <div
        id={popoverId}
        role="group"
        aria-labelledby={headingId}
        hidden={!open}
        className="absolute end-0 top-9 z-30 w-72 max-w-[calc(100vw-2rem)] overflow-hidden rounded-lg border py-1 shadow-lg [@media(pointer:coarse)]:top-12"
        style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
      >
        <div id={headingId} className="px-3 py-1.5 text-[10.5px] uppercase tracking-wide font-semibold" style={{ color: 'var(--text-3)' }}>
          {copy.columns}
        </div>
        <div className="max-h-72 overflow-y-auto">
          {orderedLeaf.map((tsCol) => {
            const c = colById.get(tsCol.id);
            if (!c) return null;
            const checked = tsCol.getIsVisible();
            const label = c.menuLabel ?? (typeof c.header === 'string' ? c.header : c.id);
            const pin = tsCol.getIsPinned();
            const pinLeftLabel = pin === 'left' ? copy.unpinLeft : copy.pinLeft;
            const pinRightLabel = pin === 'right' ? copy.unpinRight : copy.pinRight;
            return (
              <div
                key={tsCol.id}
                className="flex h-7 items-center gap-1.5 px-2 text-[12.5px] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:px-3"
              >
                <label className="flex h-7 min-w-0 flex-1 cursor-pointer items-center gap-2 [@media(pointer:coarse)]:h-11">
                  <input
                    type="checkbox"
                    checked={checked}
                    disabled={!tsCol.getCanHide()}
                    onChange={() => tsCol.toggleVisibility()}
                    className="shrink-0"
                  />
                  <span
                    className="flex-1 truncate"
                    style={{ color: tsCol.getCanHide() ? 'var(--text-1)' : 'var(--text-3)' }}
                  >
                    {label}
                  </span>
                </label>
                <button
                  type="button"
                  title={`${pinLeftLabel}: ${label}`}
                  aria-label={`${pinLeftLabel}: ${label}`}
                  onClick={() => tsCol.pin(pin === 'left' ? false : 'left')}
                  className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
                  style={{ color: pin === 'left' ? 'var(--accent)' : 'var(--text-3)' }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" aria-hidden>
                    <path d="M9 4h6M12 4v6l-4 4h8l-4-4M12 14v6" />
                  </svg>
                </button>
                <button
                  type="button"
                  title={`${pinRightLabel}: ${label}`}
                  aria-label={`${pinRightLabel}: ${label}`}
                  onClick={() => tsCol.pin(pin === 'right' ? false : 'right')}
                  className="inline-flex h-7 w-7 items-center justify-center rounded hover:bg-[var(--bg-hover)] [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:w-11"
                  style={{ color: pin === 'right' ? 'var(--accent)' : 'var(--text-3)' }}
                >
                  <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" style={{ transform: 'scaleX(-1)' }} aria-hidden>
                    <path d="M9 4h6M12 4v6l-4 4h8l-4-4M12 14v6" />
                  </svg>
                </button>
              </div>
            );
          })}
        </div>
        <div className="border-t" style={{ borderColor: 'var(--border-1)' }}>
          <button
            type="button"
            onClick={() => { resetLayout(); closePopover(); }}
            className="h-7 w-full px-3 text-[11.5px] text-start hover:opacity-80 [@media(pointer:coarse)]:h-11"
            style={{ color: 'var(--text-3)' }}
          >
            {copy.resetLayout}
          </button>
        </div>
        <div className="border-t px-3 py-1.5 text-[10.5px]" style={{ borderColor: 'var(--border-1)', color: 'var(--text-3)' }}>
          {copy.reorderAndResize}
        </div>
      </div>
    </div>
  );
}

function SkeletonRows({ count, columnCount, rowHeight }: { count: number; columnCount: number; rowHeight: number }) {
  return (
    <>
      {Array.from({ length: count }, (_, i) => (
        <tr key={i} style={{ height: rowHeight, borderBottom: '1px solid var(--border-1)' }}>
          {Array.from({ length: columnCount }, (__, j) => (
            <td key={j} className="px-3">
              <div className="h-3 animate-pulse rounded" style={{ background: 'var(--bg-active)', width: j === 0 ? 16 : (j % 2 === 0 ? 80 : 120) }} />
            </td>
          ))}
        </tr>
      ))}
    </>
  );
}

function DataTablePagination({
  total,
  limit,
  offset,
  totalLabel,
  locale,
  copy,
  rtl,
}: {
  total: number;
  limit: number;
  offset: number;
  totalLabel?: string;
  locale: Locale;
  copy: DataTableCopy;
  rtl: boolean;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const currentPage = Math.floor(offset / limit) + 1;
  const totalPages = Math.ceil(total / limit);
  const from = offset + 1;
  const to = Math.min(offset + limit, total);

  function go(page: number) {
    const next = new URLSearchParams(searchParams);
    if (page > 1) next.set('page', String(page)); else next.delete('page');
    const qs = next.toString();
    router.push(qs ? `${pathname}?${qs}` : pathname);
  }

  const formattedFrom = formatCount(locale, from);
  const formattedTo = formatCount(locale, to);
  const formattedTotal = formatCount(locale, total);
  const formattedCurrentPage = formatCount(locale, currentPage);
  const formattedTotalPages = formatCount(locale, totalPages);

  return (
    <div className="flex flex-wrap items-center justify-between gap-2 text-[12px]" style={{ color: 'var(--text-3)' }}>
      <span className="tabular-nums">
        <bdi dir="ltr">{formattedFrom}–{formattedTo}</bdi> {totalLabel ?? copy.paginationOf} <bdi dir="ltr">{formattedTotal}</bdi>
      </span>
      <div className="inline-flex items-center gap-1">
        <button
          type="button"
          aria-label={copy.previousPage}
          disabled={currentPage <= 1}
          onClick={() => go(currentPage - 1)}
          className="inline-flex h-7 items-center gap-1 rounded-md border px-2 disabled:opacity-40 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:px-3"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)', color: 'var(--text-2)' }}
        >
          <PageArrow direction="previous" rtl={rtl} />
          {copy.previousPage}
        </button>
        <span
          role="status"
          aria-label={copy.pagePosition(formattedCurrentPage, formattedTotalPages)}
          className="flex h-7 items-center px-2 tabular-nums [@media(pointer:coarse)]:h-11"
        >
          <bdi dir="ltr">{formattedCurrentPage} / {formattedTotalPages}</bdi>
        </span>
        <button
          type="button"
          aria-label={copy.nextPage}
          disabled={currentPage >= totalPages}
          onClick={() => go(currentPage + 1)}
          className="inline-flex h-7 items-center gap-1 rounded-md border px-2 disabled:opacity-40 [@media(pointer:coarse)]:h-11 [@media(pointer:coarse)]:min-w-11 [@media(pointer:coarse)]:px-3"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)', color: 'var(--text-2)' }}
        >
          <PageArrow direction="next" rtl={rtl} />
          {copy.nextPage}
        </button>
      </div>
    </div>
  );
}

function PageArrow({ direction, rtl }: { direction: 'previous' | 'next'; rtl: boolean }) {
  const flipped = rtl === (direction === 'previous');
  return (
    <svg
      width="12"
      height="12"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      style={{ transform: flipped ? 'scaleX(-1)' : undefined }}
      aria-hidden
    >
      <path d="M15 18l-6-6 6-6" />
    </svg>
  );
}

function PeekDrawer({
  title,
  onClose,
  openHref,
  children,
  copy,
}: {
  title: string;
  onClose: () => void;
  openHref?: string;
  children: ReactNode;
  copy: DataTableCopy;
}) {
  return (
    <div
      role="dialog"
      aria-label={title}
      className="fixed inset-0 z-50"
      onClick={(e) => { if (e.target === e.currentTarget) onClose(); }}
    >
      <div className="absolute inset-0 bg-[rgba(10,14,24,0.35)]" />
      <aside
        className="absolute end-0 top-0 flex h-full w-[420px] flex-col shadow-2xl"
        style={{ background: 'var(--bg-surface)', borderInlineStart: '1px solid var(--border-1)' }}
      >
        <header
          className="flex h-12 shrink-0 items-center justify-between px-4"
          style={{ borderBottom: '1px solid var(--border-1)' }}
        >
          <h2 className="text-[14px] font-semibold tracking-tight truncate" style={{ color: 'var(--text-1)' }}>{title}</h2>
          <div className="flex items-center gap-1">
            {openHref && (
              <Link
                href={openHref}
                className="inline-flex h-7 items-center rounded-md px-2 text-[11.5px] font-medium hover:opacity-80"
                style={{ background: 'var(--accent)', color: 'white' }}
              >
                {copy.open}
              </Link>
            )}
            <button
              type="button"
              aria-label={copy.closePeek}
              onClick={onClose}
              className="rounded-md p-1 hover:bg-[var(--bg-hover)]"
              style={{ color: 'var(--text-3)' }}
            >
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                <path d="M6 6l12 12M18 6L6 18" />
              </svg>
            </button>
          </div>
        </header>
        <div className="flex-1 overflow-y-auto p-4">{children}</div>
        <footer
          className="px-4 py-2 text-[11px]"
          style={{ borderTop: '1px solid var(--border-1)', color: 'var(--text-3)' }}
        >
          {copy.pressEscPrefix} <kbd className="mono mx-0.5 rounded border px-1 py-0.5 text-[10px]" style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-1)' }}>Esc</kbd> {copy.pressEscSuffix}
        </footer>
      </aside>
    </div>
  );
}
