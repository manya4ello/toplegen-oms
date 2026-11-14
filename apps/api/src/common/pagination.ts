export interface PagedResponse<T> {
  items: T[];
  total: number;
  limit: number;
  offset: number;
}

export function parsePaginationParams(
  limitRaw: string | undefined,
  offsetRaw: string | undefined,
): { limit: number; offset: number } {
  const limit = Math.min(Math.max(parseInt(limitRaw ?? '50', 10) || 50, 1), 200);
  const offset = Math.max(parseInt(offsetRaw ?? '0', 10) || 0, 0);
  return { limit, offset };
}

export function paginateArray<T>(
  items: T[],
  offset: number,
  limit: number,
): PagedResponse<T> {
  return {
    items: items.slice(offset, offset + limit),
    total: items.length,
    limit,
    offset,
  };
}
