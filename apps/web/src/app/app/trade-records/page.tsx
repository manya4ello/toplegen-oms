import { redirect } from "next/navigation";
import { getSessionToken } from "@/lib/session";
import { DirectTradeRecordsClient } from "./direct-trade-records-client";
import {
  DIRECT_TRADE_SORTS,
  type DirectTradeSort,
} from "./direct-trade-query";
import { TRACKING_STAGES } from "./direct-trade-tracking";

export const metadata = { title: "Direct Trades | Toplegen" };

type CreateMode = "historical_completed" | "direct_active";

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function requestedCreateMode(value: string | string[] | undefined): CreateMode | undefined {
  const candidate = first(value);
  return candidate === "historical_completed" || candidate === "direct_active"
    ? candidate
    : undefined;
}

function requestedVoidedFilter(value: string | string[] | undefined): boolean {
  const candidate = first(value);
  return candidate === "1" || candidate === "true";
}

function requestedListMode(
  value: string | string[] | undefined,
): "" | CreateMode {
  const candidate = first(value);
  return candidate === "historical_completed" || candidate === "direct_active"
    ? candidate
    : "";
}

function requestedSort(value: string | string[] | undefined): DirectTradeSort {
  const candidate = first(value);
  return DIRECT_TRADE_SORTS.includes(candidate as DirectTradeSort)
    ? (candidate as DirectTradeSort)
    : "created_desc";
}

function requestedPage(value: string | string[] | undefined): number {
  const parsed = Number.parseInt(first(value) ?? "1", 10);
  return Number.isFinite(parsed) && parsed > 1 ? parsed : 1;
}

export default async function DirectTradeRecordsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!(await getSessionToken())) redirect("/login");
  const params = await searchParams;
  const mode = requestedCreateMode(params.create);
  return (
    <DirectTradeRecordsClient
      initialMode={mode}
      initialOpen={Boolean(mode)}
      // The register query lives in the URL so a skip-if-exists check can be
      // linked, shared and restored (FEAT-134, BUG-188).
      initialQuery={{
        q: first(params.q) ?? "",
        mode: requestedListMode(params.mode),
        sort: requestedSort(params.sort),
        voided: requestedVoidedFilter(params.voided),
        page: requestedPage(params.page),
        ...(/^(incoming|outgoing)_(unknown|partial|paid|recorded|excess)$/.test(first(params.paymentStatus) ?? "") ? { paymentStatus: first(params.paymentStatus) } : {}),
        ...(TRACKING_STAGES.includes(first(params.trackingStage) as typeof TRACKING_STAGES[number]) ? { trackingStage: first(params.trackingStage) } : {}),
        ...(['overdue', 'due_week'].includes(first(params.arrival) ?? '') ? { arrival: first(params.arrival) } : {}),
      }}
    />
  );
}
