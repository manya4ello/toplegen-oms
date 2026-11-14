"use client";

import { useRouter } from "next/navigation";
import { useState, useCallback } from "react";
import type {
  InboxLinkedEntityType,
  InboxEntitySearchResult,
} from "@/lib/domain";
import { RfqIntakeLauncher } from "../../rfqs/rfq-intake-form";

const ENTITY_LABELS: Record<InboxLinkedEntityType, string> = {
  rfq: "RFQ",
  sales_order: "Sales Order",
  purchase_order: "Purchase Order",
  shipment: "Shipment",
  claim: "Claim",
};

const ENTITY_PREFIXES: Record<InboxLinkedEntityType, string> = {
  rfq: "RFQ",
  sales_order: "SO",
  purchase_order: "PO",
  shipment: "SH",
  claim: "CL",
};

interface Props {
  threadId: string;
  linkedEntityType: string | null;
  linkedEntityId: string | null;
  linkedEntityRef: string | null;
  /** Legacy RFQ id — kept for backwards compat */
  linkedRfqId: string | null;
}

export function EntityLinkPanel({
  threadId,
  linkedEntityType,
  linkedEntityId,
  linkedEntityRef,
  linkedRfqId,
}: Props) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [entityType, setEntityType] = useState<InboxLinkedEntityType>("rfq");
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<InboxEntitySearchResult[]>([]);
  const [searching, setSearching] = useState(false);
  const [linking, setLinking] = useState(false);
  const [error, setError] = useState("");

  // A controlled source may be linked to its Task before it is linked to a
  // business entity. Keep that control link, but do not let it hide the RFQ
  // review action in this business-entity panel.
  const businessLinkedType =
    linkedEntityType && Object.hasOwn(ENTITY_LABELS, linkedEntityType)
      ? (linkedEntityType as InboxLinkedEntityType)
      : null;
  const currentType = businessLinkedType ?? (linkedRfqId ? "rfq" : null);
  const currentId = businessLinkedType ? linkedEntityId : (linkedRfqId ?? null);
  const currentRef = businessLinkedType
    ? linkedEntityRef
    : linkedRfqId
      ? "RFQ"
      : null;

  const openUrl =
    currentType && currentId
      ? `${entityTypeUrl(currentType)}/${currentId}`
      : null;

  const search = useCallback(
    async (type: InboxLinkedEntityType, q: string) => {
      if (!q.trim()) {
        setResults([]);
        return;
      }
      setSearching(true);
      try {
        const res = await fetch(
          `/api/proxy/inbox/threads/${threadId}/entity-search?type=${type}&q=${encodeURIComponent(q)}`,
          { credentials: "include" },
        );
        const data = (await res.json()) as { items: InboxEntitySearchResult[] };
        setResults(data.items ?? []);
      } catch {
        setResults([]);
      } finally {
        setSearching(false);
      }
    },
    [threadId],
  );

  async function handleLink(result: InboxEntitySearchResult) {
    setLinking(true);
    setError("");
    try {
      const res = await fetch(
        `/api/proxy/inbox/threads/${threadId}/link-entity`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          credentials: "include",
          body: JSON.stringify({
            entityType: result.entityType,
            entityId: result.id,
            entityRef: result.entityRef,
          }),
        },
      );
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      setOpen(false);
      router.refresh();
    } catch {
      setError("Failed to link. Try again.");
    } finally {
      setLinking(false);
    }
  }

  async function handleUnlink() {
    setLinking(true);
    try {
      await fetch(`/api/proxy/inbox/threads/${threadId}/link-entity`, {
        method: "DELETE",
        credentials: "include",
      });
      router.refresh();
    } finally {
      setLinking(false);
    }
  }

  // If already linked — show badge + Open + Unlink
  if (currentType && currentId) {
    return (
      <div className="flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-800 dark:bg-emerald-900/30 dark:text-emerald-300">
          {ENTITY_LABELS[currentType]}
          {currentRef ? `: ${currentRef}` : ""}
        </span>
        {openUrl && (
          <a
            href={openUrl}
            className="rounded-full bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-600"
          >
            Open {ENTITY_LABELS[currentType]}
          </a>
        )}
        <button
          type="button"
          onClick={handleUnlink}
          disabled={linking}
          className="rounded-full border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-500 transition hover:border-red-400 hover:text-red-600 disabled:opacity-50"
        >
          Unlink
        </button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {/* Trigger buttons */}
      {!open && (
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => setOpen(true)}
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950"
          >
            Link to existing…
          </button>
          <RfqIntakeLauncher
            mode="email"
            threadId={threadId}
            buttonClassName="rounded-button bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
          />
        </div>
      )}

      {/* Search panel */}
      {open && (
        <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 dark:border-slate-700 dark:bg-slate-900">
          <div className="mb-3 flex items-center justify-between">
            <p className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Link to existing entity
            </p>
            <button
              type="button"
              onClick={() => {
                setOpen(false);
                setQuery("");
                setResults([]);
                setError("");
              }}
              className="text-xs text-slate-400 hover:text-slate-700"
            >
              ✕ cancel
            </button>
          </div>

          {/* Entity type selector */}
          <div className="mb-3 flex flex-wrap gap-1.5">
            {(Object.keys(ENTITY_LABELS) as InboxLinkedEntityType[]).map(
              (t) => (
                <button
                  key={t}
                  type="button"
                  onClick={() => {
                    setEntityType(t);
                    setQuery("");
                    setResults([]);
                  }}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    entityType === t
                      ? "bg-slate-950 text-white dark:bg-slate-100 dark:text-slate-950"
                      : "border border-slate-300 text-slate-600 hover:border-slate-600"
                  }`}
                >
                  {ENTITY_LABELS[t]}
                </button>
              ),
            )}
          </div>

          {/* Search input */}
          <input
            type="text"
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
              void search(entityType, e.target.value);
            }}
            placeholder={`Search by ${ENTITY_PREFIXES[entityType]} number…`}
            autoFocus
            className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />

          {/* Results */}
          {searching && (
            <p className="mt-2 text-xs text-slate-400">Searching…</p>
          )}
          {!searching && results.length > 0 && (
            <ul className="mt-2 divide-y divide-slate-100 rounded-lg border border-slate-200 bg-white dark:divide-slate-700 dark:border-slate-700 dark:bg-slate-800">
              {results.map((r) => (
                <li key={r.id}>
                  <button
                    type="button"
                    onClick={() => void handleLink(r)}
                    disabled={linking}
                    className="w-full px-4 py-2.5 text-start text-sm transition hover:bg-slate-50 disabled:opacity-50 dark:hover:bg-slate-700"
                  >
                    <span className="font-medium text-slate-900 dark:text-slate-100">
                      {r.entityRef}
                    </span>
                    <span className="ms-2 text-slate-500">
                      {r.label.split("—")[1]?.trim()}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          {!searching && query.trim() && results.length === 0 && (
            <p className="mt-2 text-xs text-slate-400">
              No {ENTITY_LABELS[entityType]} found matching &ldquo;{query}
              &rdquo;.
            </p>
          )}

          {error && <p className="mt-2 text-xs text-red-600">{error}</p>}
        </div>
      )}

      {error && !open && <p className="text-sm text-red-600">{error}</p>}
    </div>
  );
}

function entityTypeUrl(type: InboxLinkedEntityType): string {
  const map: Record<InboxLinkedEntityType, string> = {
    rfq: "/app/rfqs",
    sales_order: "/app/sales-orders",
    purchase_order: "/app/procurement",
    shipment: "/app/logistics",
    claim: "/app/claims",
  };
  return map[type];
}
