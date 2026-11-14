import { apiFetch } from "@/lib/api";
import type { ContractItem } from "@/lib/domain";

export type ContractPageFetcher = typeof apiFetch;

/**
 * Mirrors `direct-trade-record-page-loader.ts`: the contract itself plus the
 * actor's permissions from `/auth/me`, fetched in parallel. `GET
 * /contracts/:id` already answers 404 for a contract whose company the actor
 * cannot see (U2 visibility rule), so a missing/invisible contract and a
 * missing permissions probe both surface the same way — the caller decides
 * what to do with either (the page calls `notFound()`).
 */
export async function loadContractPageData(
  contractId: string,
  token: string,
  fetcher: ContractPageFetcher = apiFetch,
): Promise<{ contract: ContractItem; permissions: string[] }> {
  const headers = { Authorization: `Bearer ${token}` };
  const [contract, me] = await Promise.all([
    fetcher<ContractItem>(`/contracts/${contractId}`, { headers }),
    fetcher<{ user: { permissions: string[] } }>("/auth/me", { headers }).catch(
      () => null,
    ),
  ]);
  return { contract, permissions: me?.user.permissions ?? [] };
}
