import { notFound, redirect } from "next/navigation";
import { ApiError, apiFetch } from "@/lib/api";
import type { ReferenceBootstrap } from "@/lib/domain";
import { getSessionToken } from "@/lib/session";
import type { DirectTradeDraft } from "../../direct-trade-draft";
import { DirectTradeDraftEditor } from "./draft-editor";

export default async function DraftPage({ params }: { params: Promise<{ draftId: string }> }) {
  const token = await getSessionToken();
  if (!token) redirect("/login");
  const { draftId } = await params;
  const headers = { Authorization: `Bearer ${token}` };
  const [draft, permissions, currencies] = await Promise.all([
    apiFetch<DirectTradeDraft | { status: "confirmed"; id: string }>(`/direct-trade-drafts/${encodeURIComponent(draftId)}`, { headers })
      .catch((error: unknown) => {
        if (error instanceof ApiError && error.status === 401) redirect("/login");
        if (error instanceof ApiError && (error.status === 404 || error.status === 403)) notFound();
        throw error;
      }),
    apiFetch<{ user: { permissions: string[] } }>("/auth/me", { headers })
      .then(me => me.user.permissions).catch(() => [] as string[]),
    apiFetch<ReferenceBootstrap>("/reference-data/bootstrap", { headers })
      .then(data => data.currencies).catch(() => []),
  ]);
  if (draft.status === "confirmed") redirect(`/app/trade-records/${draft.id}`);
  return <DirectTradeDraftEditor key={draft.id + draft.updatedAt} initial={draft}
    canManageContract={permissions.includes("companies.read") && permissions.includes("shipment.read")}
    currencies={currencies} canWrite={permissions.includes("purchase_order.write")} canReadCost={permissions.includes("pricing.cost.read")} />;
}
