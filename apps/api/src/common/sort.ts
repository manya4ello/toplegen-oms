/**
 * Generic sort helper for in-memory list endpoints.
 *
 * Pattern (CLAUDE.md / FEAT-081): list services keep entire entity sets in
 * memory and serve list-reads from those caches. Sorting therefore happens
 * as a JS Array.sort, never via SQL ORDER BY.
 *
 * Frontend (DataTable §3.1) pushes ?sort=field:dir. We accept it, validate
 * the field against a per-endpoint whitelist (so the client can't sort by
 * cost / margin without being authorised), and apply a stable sort.
 *
 * Usage:
 *   const items = applySort(filtered, sortParam, {
 *     rfqNo:        (r) => r.rfqNo,
 *     receivedAt:   (r) => r.receivedAt,
 *     status:       (r) => r.status,
 *   });
 *   return paginateArray(items, offset, limit);
 *
 * Unknown fields, missing dir, malformed input — all silently fall back to
 * the existing default order. We never throw on a bad sort param: a stale
 * bookmark from yesterday shouldn't 500 the page.
 */

export type SortDir = 'asc' | 'desc';

export interface ParsedSort {
  field: string;
  dir: SortDir;
}

const SORT_FIELD_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,40}$/;

export function parseSortParam(raw: string | undefined): ParsedSort | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const [field, dirRaw] = trimmed.split(':');
  if (!field || !SORT_FIELD_RE.test(field)) return null;
  const dir: SortDir = dirRaw === 'desc' ? 'desc' : 'asc';
  return { field, dir };
}

type Comparable = string | number | Date | null | undefined;
type FieldExtractor<T> = (item: T) => Comparable;

/**
 * Apply sort to the array in-place safe (returns a new array). Whitelist is
 * the contract: only fields named here are sortable from the wire. Anything
 * else falls through and the input order is preserved.
 */
export function applySort<T>(
  items: T[],
  sortParam: string | undefined,
  whitelist: Record<string, FieldExtractor<T>>,
): T[] {
  const parsed = parseSortParam(sortParam);
  if (!parsed) return items;
  const extractor = whitelist[parsed.field];
  if (!extractor) return items;

  const sign = parsed.dir === 'desc' ? -1 : 1;
  const indexed = items.map((item, idx) => ({
    item,
    idx,
    key: extractor(item),
  }));

  indexed.sort((a, b) => {
    const cmp = compare(a.key, b.key);
    if (cmp !== 0) return cmp * sign;
    return a.idx - b.idx; // stable for equal keys
  });

  return indexed.map((row) => row.item);
}

function compare(a: Comparable, b: Comparable): number {
  // Nulls/undefineds always go to the end regardless of direction
  const aMissing = a === null || a === undefined || a === '';
  const bMissing = b === null || b === undefined || b === '';
  if (aMissing && bMissing) return 0;
  if (aMissing) return 1;
  if (bMissing) return -1;

  if (a instanceof Date && b instanceof Date) {
    return a.getTime() - b.getTime();
  }

  if (typeof a === 'number' && typeof b === 'number') {
    if (Number.isNaN(a) && Number.isNaN(b)) return 0;
    if (Number.isNaN(a)) return 1;
    if (Number.isNaN(b)) return -1;
    return a - b;
  }

  // Fall back to localeCompare for strings (and stringifiable values)
  const sa = String(a);
  const sb = String(b);
  return sa.localeCompare(sb, undefined, {
    numeric: true,
    sensitivity: 'base',
  });
}
