import { ApiError, apiFetch } from "@/lib/api";
import type { DirectTradeRecordItem } from "@/lib/domain";

export type DirectTradeRecordPageFetcher = typeof apiFetch;
export type PermissionLoadState = 'loaded' | 'denied' | 'unavailable' | 'unauthenticated';

export async function loadDirectTradeRecordPageData(
  recordId: string,
  token: string,
  fetcher: DirectTradeRecordPageFetcher = apiFetch,
): Promise<{ record: DirectTradeRecordItem; permissions: string[]; permissionState: PermissionLoadState }> {
  const headers = { Authorization: `Bearer ${token}` };
  const [record, me] = await Promise.all([
    fetcher<DirectTradeRecordItem>(`/direct-trade-records/${recordId}`, {
      headers,
    }),
    fetcher<{ user: { permissions: string[] } }>("/auth/me", { headers })
      .then((value): { permissions: string[]; permissionState: PermissionLoadState } => {
        if (!Array.isArray(value?.user?.permissions) || !value.user.permissions.every((permission) => typeof permission === 'string')) {
          return { permissions: [], permissionState: 'unavailable' };
        }
        return { permissions: value.user.permissions, permissionState: 'loaded' };
      })
      .catch((error: unknown): { permissions: string[]; permissionState: PermissionLoadState } => ({
        permissions: [],
        permissionState: error instanceof ApiError && error.status === 401 ? 'unauthenticated'
          : error instanceof ApiError && error.status === 403 ? 'denied' : 'unavailable',
      })),
  ]);
  return { record, ...me };
}
