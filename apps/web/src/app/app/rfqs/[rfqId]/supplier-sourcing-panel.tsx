"use client";

import { SupplierTierSummary } from "@/components/supplier-price-schedule";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/button";
import {
  AutocompleteSelect,
  type AutocompleteOption,
} from "@/components/autocomplete-select";
import type {
  CreateSourcingInquiriesRequest,
  CreateRfqSourcingInquiriesResult,
  EligibleSupplierCandidate,
  EligibleSupplierLine,
  EligibleSuppliersResult,
  SourcingBlocker,
  SupplierEligibilityCriterion,
  SupplierSuggestion,
} from "@/lib/domain";
import type { Dict, Locale } from "@/lib/i18n";

type SourcingCopy = Dict["pages"]["rfqDetail"]["sourcing"];
export type SupplierSelection = Record<string, string[]>;
export type ExcludedLineReasons = Record<string, string>;

export interface SupplierCandidateGroup {
  supplierCompanyId: string;
  supplierCompanyName: string;
  links: Array<{
    line: EligibleSupplierLine;
    candidate: EligibleSupplierCandidate;
  }>;
}

type CycleInquiry = {
  inquiryId: string;
  inquiryNo: string;
  supplierCompanyId: string;
  supplierCompanyName?: string;
  linesCount: number;
  status: string;
};

export interface CycleSummary {
  demandGroupId: string;
  excludedLines: Array<{
    rfqLineId: string;
    requestedText: string;
    reason: string;
  }>;
  inquiries: CycleInquiry[];
  kind: "active" | "created";
}

export function createdCycleSummary(
  result: CreateRfqSourcingInquiriesResult,
): CycleSummary {
  return {
    demandGroupId: result.demandGroupId,
    excludedLines: result.excludedLines,
    inquiries: result.inquiries,
    kind: "created",
  };
}

export function sourcingCycleLinks(demandGroupId: string) {
  return {
    procurement: "/app/procurement",
    comparison: `/app/procurement/comparison/${encodeURIComponent(demandGroupId)}`,
  };
}

export function sourcingInquiryDeliveryLink(inquiryId: string) {
  return `/app/procurement/inquiries/${encodeURIComponent(inquiryId)}`;
}

export function groupSupplierCandidates(
  lines: EligibleSupplierLine[],
): SupplierCandidateGroup[] {
  const groups = new Map<string, SupplierCandidateGroup>();

  for (const line of lines) {
    for (const candidate of line.candidates) {
      const group = groups.get(candidate.supplierCompanyId) ?? {
        supplierCompanyId: candidate.supplierCompanyId,
        supplierCompanyName: candidate.supplierCompanyName,
        links: [],
      };
      group.links.push({ line, candidate });
      groups.set(candidate.supplierCompanyId, group);
    }
  }

  return [...groups.values()];
}

/**
 * Assignment is line-first (FEAT-139): a buyer names a supplier and applies it
 * to the whole list, then corrects individual lines. A line may still go to
 * several suppliers — that is the point of asking around — so the value is a
 * set of suppliers per line, expressed in the API's supplier-keyed shape.
 */
export function assignSupplierToLines(
  selection: SupplierSelection,
  supplierCompanyId: string,
  rfqLineIds: string[],
): SupplierSelection {
  const current = selection[supplierCompanyId] ?? [];
  return {
    ...selection,
    [supplierCompanyId]: [...new Set([...current, ...rfqLineIds])].sort(),
  };
}

export function unassignSupplierFromLine(
  selection: SupplierSelection,
  supplierCompanyId: string,
  rfqLineId: string,
): SupplierSelection {
  const remaining = (selection[supplierCompanyId] ?? []).filter(
    (lineId) => lineId !== rfqLineId,
  );
  const next = { ...selection };
  // Drop the supplier entirely rather than leaving an empty list behind: the
  // API rejects a selection with no lines, and an empty entry is not a state
  // the buyer asked for.
  if (remaining.length === 0) delete next[supplierCompanyId];
  else next[supplierCompanyId] = remaining;
  return next;
}

export function unassignAllSuppliersFromLine(
  selection: SupplierSelection,
  rfqLineId: string,
): SupplierSelection {
  return Object.fromEntries(
    Object.entries(selection)
      .map(([supplierId, lineIds]) => [
        supplierId,
        lineIds.filter((lineId) => lineId !== rfqLineId),
      ] as const)
      .filter(([, lineIds]) => lineIds.length > 0),
  );
}

export function buildExcludedLines(
  reasons: ExcludedLineReasons,
): NonNullable<CreateSourcingInquiriesRequest["excludedLines"]> {
  return Object.entries(reasons)
    .map(([rfqLineId, reason]) => ({ rfqLineId, reason: reason.trim() }))
    .sort((left, right) => left.rfqLineId.localeCompare(right.rfqLineId));
}

export function suppliersForLine(
  selection: SupplierSelection,
  rfqLineId: string,
): string[] {
  return Object.entries(selection)
    .filter(([, rfqLineIds]) => rfqLineIds.includes(rfqLineId))
    .map(([supplierCompanyId]) => supplierCompanyId);
}

/**
 * Options for the supplier picker, from `GET /companies?roles=supplier`.
 *
 * Defensive about the envelope on purpose: this runs against a response the
 * component did not type-check, and a picker that throws is worse than one that
 * comes up empty.
 */
export function supplierOptionsResponse(data: unknown): AutocompleteOption[] {
  const items =
    data && typeof data === "object" && Array.isArray((data as { items?: unknown }).items)
      ? ((data as { items: unknown[] }).items)
      : [];
  return items.flatMap((item) => {
    if (!item || typeof item !== "object") return [];
    const company = item as { id?: unknown; displayName?: unknown; city?: unknown };
    if (typeof company.id !== "string" || typeof company.displayName !== "string") {
      return [];
    }
    return [
      {
        value: company.id,
        label: company.displayName,
        secondary: typeof company.city === "string" ? company.city : undefined,
      },
    ];
  });
}

export function coverageForSelection(
  eligibility: EligibleSuppliersResult,
  selection: SupplierSelection,
  excludedReasons: ExcludedLineReasons = {},
) {
  const excludedIds = new Set(Object.keys(excludedReasons));
  const coveredLineIds = new Set<string>();

  for (const line of eligibility.lines) {
    if (excludedIds.has(line.rfqLineId)) continue;
    // Covered by whoever the buyer assigned — not only by suppliers the
    // catalog happened to propose (FEAT-139).
    if (suppliersForLine(selection, line.rfqLineId).length > 0) {
      coveredLineIds.add(line.rfqLineId);
    }
  }

  const includedLines = eligibility.lines.filter(
    (line) => !excludedIds.has(line.rfqLineId),
  );
  const total = includedLines.length;
  const covered = coveredLineIds.size;
  return {
    covered,
    total,
    complete:
      total > 0 &&
      covered === total &&
      (excludedIds.size > 0 || eligibility.readiness === "ready") &&
      includedLines.every((line) => !line.blockers.includes("INVALID_DEMAND")) &&
      Object.values(excludedReasons).every((reason) => reason.trim().length > 0) &&
      !Object.values(selection).some((lineIds) =>
        lineIds.some((lineId) => excludedIds.has(lineId)),
      ),
  };
}

export function buildInquirySelections(
  selection: SupplierSelection,
): CreateSourcingInquiriesRequest["selections"] {
  return Object.entries(selection)
    .filter(([, rfqLineIds]) => rfqLineIds.length > 0)
    .sort(([supplierA], [supplierB]) => supplierA.localeCompare(supplierB))
    .map(([supplierCompanyId, rfqLineIds]) => ({
      supplierCompanyId,
      rfqLineIds: [...new Set(rfqLineIds)].sort(),
    }));
}

function operationKey() {
  if (typeof crypto !== "undefined" && "randomUUID" in crypto) {
    return crypto.randomUUID();
  }
  return `sourcing-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

export function keepRetryOperationKey(
  current: string | null,
  create: () => string,
) {
  return current ?? create();
}

export function sourcingErrorCode(payload: unknown): string | null {
  if (!payload || typeof payload !== "object") return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.code === "string") return record.code;
  if (record.message && typeof record.message === "object") {
    const message = record.message as Record<string, unknown>;
    if (typeof message.code === "string") return message.code;
  }
  return null;
}

export function formatSourcingNumber(locale: Locale, value: number) {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(
    value,
  );
}

export function formatSourcingPrice(
  locale: Locale,
  value: number,
  currency: string | null,
) {
  if (!currency) return formatSourcingNumber(locale, value);
  try {
    return new Intl.NumberFormat(locale, {
      style: "currency",
      currency,
      maximumFractionDigits: 4,
    }).format(value);
  } catch {
    return `${formatSourcingNumber(locale, value)} ${currency}`;
  }
}

function criterionLabel(
  criterion: SupplierEligibilityCriterion,
  copy: SourcingCopy,
) {
  const labels: Record<SupplierEligibilityCriterion, string> = {
    SUPPLIER_PRODUCT_LINK: copy.criterionSupplierProductLink,
    PREFERRED_LINK: copy.criterionPreferredLink,
    CURRENT_PRICE: copy.criterionCurrentPrice,
    OPERATOR_ASSIGNED: copy.criterionOperatorAssigned,
  };
  return labels[criterion];
}

function blockerLabel(blocker: SourcingBlocker, copy: SourcingCopy) {
  const labels: Record<SourcingBlocker, string> = {
    PRODUCT_UNRESOLVED: copy.blockerProductUnresolved,
    INVALID_DEMAND: copy.blockerInvalidDemand,
    NO_ELIGIBLE_SUPPLIER: copy.blockerNoEligibleSupplier,
  };
  return labels[blocker];
}

function coverageLabel(copy: SourcingCopy, covered: number, total: number) {
  return copy.coverage
    .replace("{covered}", String(covered))
    .replace("{total}", String(total));
}

export function inquiryStatusLabel(status: string, copy: SourcingCopy) {
  return status === "draft"
    ? copy.inquiryDraftStatus
    : copy.inquiryStatusFallback;
}

export function SupplierSourcingPanel({
  rfqId,
  copy,
  locale,
  canCreateDrafts,
}: {
  rfqId: string;
  copy: SourcingCopy;
  locale: Locale;
  canCreateDrafts: boolean;
}) {
  const [eligibility, setEligibility] =
    useState<EligibleSuppliersResult | null>(null);
  const [cycle, setCycle] = useState<CycleSummary | null>(null);
  const [selection, setSelection] = useState<SupplierSelection>({});
  const [excludedReasons, setExcludedReasons] = useState<ExcludedLineReasons>({});
  // Names for suppliers the buyer picked from the directory; the eligibility
  // payload only names the ones it proposed itself.
  const [pickedNames, setPickedNames] = useState<Record<string, string>>({});
  const [picked, setPicked] = useState<{ id: string; label: string } | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [recovering, setRecovering] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<"load" | "submit" | null>(null);
  const idempotencyKeyRef = useRef<string | null>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const cycleRef = useRef<HTMLDivElement>(null);

  const loadEligibility = useCallback(async () => {
    setLoading(true);
    setError(null);
    setEligibility(null);
    setCycle(null);
    setSelection({});
    setExcludedReasons({});
    setPickedNames({});
    setPicked(null);
    idempotencyKeyRef.current = null;
    try {
      const response = await fetch(
        `/api/proxy/procurement/rfqs/${encodeURIComponent(rfqId)}/eligible-suppliers`,
        { credentials: "include" },
      );
      if (!response.ok) throw new Error("eligible suppliers request failed");
      const result = (await response.json()) as EligibleSuppliersResult;
      setEligibility(result);
      if (result.activeCycle) {
        setCycle({ ...result.activeCycle, kind: "active" });
      }
    } catch {
      setError("load");
    } finally {
      setLoading(false);
    }
  }, [rfqId]);

  useEffect(() => {
    void loadEligibility();
  }, [loadEligibility]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  useEffect(() => {
    if (cycle) cycleRef.current?.focus();
  }, [cycle]);

  const suppliers = useMemo(
    () => groupSupplierCandidates(eligibility?.lines ?? []),
    [eligibility],
  );
  const coverage = useMemo(
    () =>
      eligibility
        ? coverageForSelection(eligibility, selection, excludedReasons)
        : { covered: 0, total: 0, complete: false },
    [eligibility, selection, excludedReasons],
  );
  const cycleLinks = cycle ? sourcingCycleLinks(cycle.demandGroupId) : null;

  /** Every supplier we can put a name to, from any source. */
  const supplierNameById = useMemo(() => {
    const names = new Map<string, string>();
    for (const line of eligibility?.lines ?? []) {
      for (const candidate of line.candidates) {
        names.set(candidate.supplierCompanyId, candidate.supplierCompanyName);
      }
    }
    for (const suggestion of eligibility?.suggestions ?? []) {
      names.set(suggestion.supplierCompanyId, suggestion.supplierCompanyName);
    }
    for (const [id, name] of Object.entries(pickedNames)) names.set(id, name);
    return names;
  }, [eligibility, pickedNames]);

  /** Lines a bulk assignment applies to — everything that can be asked for. */
  const routableLineIds = useMemo(
    () =>
      (eligibility?.lines ?? [])
        .filter(
          (line) =>
            !line.blockers.includes("INVALID_DEMAND") &&
            !Object.hasOwn(excludedReasons, line.rfqLineId),
        )
        .map((line) => line.rfqLineId),
    [eligibility, excludedReasons],
  );

  function afterEdit() {
    setError(null);
    idempotencyKeyRef.current = null;
  }

  function assignToLines(
    supplierCompanyId: string,
    supplierCompanyName: string,
    rfqLineIds: string[],
  ) {
    const includedLineIds = rfqLineIds.filter(
      (lineId) => !Object.hasOwn(excludedReasons, lineId),
    );
    if (includedLineIds.length === 0) return;
    setPickedNames((current) => ({
      ...current,
      [supplierCompanyId]: supplierCompanyName,
    }));
    setSelection((current) =>
      assignSupplierToLines(current, supplierCompanyId, includedLineIds),
    );
    afterEdit();
  }

  function removeFromLine(supplierCompanyId: string, rfqLineId: string) {
    setSelection((current) =>
      unassignSupplierFromLine(current, supplierCompanyId, rfqLineId),
    );
    afterEdit();
  }

  function excludeLine(rfqLineId: string) {
    setSelection((current) => unassignAllSuppliersFromLine(current, rfqLineId));
    setExcludedReasons((current) => ({ ...current, [rfqLineId]: "" }));
    afterEdit();
  }

  function restoreLine(rfqLineId: string) {
    setExcludedReasons((current) => {
      const next = { ...current };
      delete next[rfqLineId];
      return next;
    });
    afterEdit();
  }

  function suggestionReason(suggestion: SupplierSuggestion) {
    return suggestion.reason === "NAMED_IN_REQUEST"
      ? copy.reasonNamedInRequest.replace("{term}", suggestion.matchedTerm ?? "")
      : copy.reasonCatalogLink;
  }

  async function createDrafts() {
    if (
      !eligibility ||
      !canCreateDrafts ||
      !coverage.complete ||
      submitting
    )
      return;
    setSubmitting(true);
    setError(null);
    idempotencyKeyRef.current = keepRetryOperationKey(
      idempotencyKeyRef.current,
      operationKey,
    );

    const payload: CreateSourcingInquiriesRequest = {
      selections: buildInquirySelections(selection),
      excludedLines: buildExcludedLines(excludedReasons),
    };

    try {
      const response = await fetch(
        `/api/proxy/procurement/rfqs/${encodeURIComponent(rfqId)}/inquiries`,
        {
          method: "POST",
          credentials: "include",
          headers: {
            "Content-Type": "application/json",
            "Idempotency-Key": idempotencyKeyRef.current,
          },
          body: JSON.stringify(payload),
        },
      );
      if (!response.ok) {
        const errorBody = (await response.json().catch(() => null)) as unknown;
        if (
          response.status === 409 &&
          sourcingErrorCode(errorBody) === "RFQ_ALREADY_ROUTED"
        ) {
          setRecovering(true);
          setSubmitting(false);
          await loadEligibility();
          setRecovering(false);
          return;
        }
        throw new Error("inquiry draft request failed");
      }
      const result = (await response.json()) as CreateRfqSourcingInquiriesResult;
      if (!result.demandGroupId) throw new Error("missing demand group");
      setCycle(createdCycleSummary(result));
      setSubmitting(false);
    } catch {
      setError("submit");
      setSubmitting(false);
    }
  }

  return (
    <section
      className="card-surface rounded-lg border border-border-1 p-4 sm:p-5"
      aria-labelledby="supplier-sourcing-heading"
      aria-busy={loading || submitting}
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0">
          <p className="font-mono text-xs uppercase tracking-[0.18em] text-text-3">
            {copy.eyebrow}
          </p>
          <h2
            id="supplier-sourcing-heading"
            className="mt-1 text-xl font-semibold text-text-1"
          >
            {copy.heading}
          </h2>
          <p className="mt-1 max-w-3xl text-sm leading-5 text-text-2">
            {copy.description}
          </p>
        </div>
        <Button
          size="sm"
          onClick={() => void loadEligibility()}
          disabled={loading || submitting}
        >
          {copy.refresh}
        </Button>
      </div>

      <div className="mt-4" aria-live="polite">
        {loading ? (
          <p className="text-sm text-text-2">
            {recovering ? copy.recoveringCycle : copy.loading}
          </p>
        ) : null}
        {error ? (
          <div
            ref={errorRef}
            role="alert"
            tabIndex={-1}
            className="flex flex-col gap-3 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 outline-none focus-visible:ring-2 focus-visible:ring-red-500 dark:border-red-900/60 dark:bg-red-950/30 dark:text-red-200 sm:flex-row sm:items-center sm:justify-between"
          >
            <span>{error === "load" ? copy.loadError : copy.submitError}</span>
            {error === "load" ? (
              <Button size="sm" onClick={() => void loadEligibility()}>
                {copy.retry}
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {!loading && cycle && cycleLinks ? (
        <div
          ref={cycleRef}
          tabIndex={-1}
          className="mt-5 rounded-md border border-emerald-300 bg-emerald-50 p-4 outline-none focus-visible:ring-2 focus-visible:ring-emerald-500 dark:border-emerald-900/60 dark:bg-emerald-950/30"
          aria-live="polite"
        >
          <h3 className="text-base font-semibold text-emerald-950 dark:text-emerald-200">
            {cycle.kind === "created"
              ? copy.createdHeading
              : copy.activeCycleHeading}
          </h3>
          <p className="mt-1 text-sm leading-5 text-emerald-900 dark:text-emerald-300">
            {cycle.kind === "created"
              ? copy.createdDescription
              : copy.activeCycleDescription}
          </p>
          <ul className="mt-3 divide-y divide-emerald-200 rounded-md border border-emerald-200 bg-white/70 dark:divide-emerald-900/60 dark:border-emerald-900/60 dark:bg-black/10">
            {cycle.inquiries.map((inquiry) => (
              <li
                key={inquiry.inquiryId}
                className="grid gap-2 px-3 py-2 text-sm sm:grid-cols-[minmax(0,1fr)_auto_auto] sm:items-center"
              >
                <span className="font-medium text-text-1">
                  {inquiry.inquiryNo}
                  {inquiry.supplierCompanyName
                    ? ` · ${inquiry.supplierCompanyName}`
                    : ""}
                </span>
                <span className="text-xs text-text-2">
                  {formatSourcingNumber(locale, inquiry.linesCount)}{" "}
                  {copy.linesCount} · {inquiryStatusLabel(inquiry.status, copy)}
                </span>
                <Link
                  href={sourcingInquiryDeliveryLink(inquiry.inquiryId)}
                  className="inline-flex min-h-8 items-center justify-center rounded-md border border-border-2 bg-surface px-2.5 text-xs font-medium text-text-1 outline-none transition hover:border-border-strong focus-visible:ring-2 focus-visible:ring-accent-border"
                >
                  {copy.reviewSend}
                </Link>
              </li>
            ))}
          </ul>
          {cycle.excludedLines.length > 0 ? (
            <div className="mt-3 rounded-md border border-amber-200 bg-white/70 p-3 text-sm dark:border-amber-900/60 dark:bg-black/10">
              <h4 className="font-semibold text-text-1">{copy.excludedCycleHeading}</h4>
              <ul className="mt-2 space-y-2">
                {cycle.excludedLines.map((line) => (
                  <li key={line.rfqLineId} className="text-text-2">
                    <span className="font-medium text-text-1">{line.requestedText}</span>
                    <span className="ms-2">— {line.reason}</span>
                  </li>
                ))}
              </ul>
            </div>
          ) : null}
          <div className="mt-4 flex flex-col gap-2 sm:flex-row">
            <Link
              href={cycleLinks.procurement}
              className="inline-flex h-[34px] items-center justify-center rounded-md border border-[var(--accent)] bg-[var(--accent)] px-3.5 text-[13px] font-medium text-white"
            >
              {copy.openProcurement}
            </Link>
            <Link
              href={cycleLinks.comparison}
              className="inline-flex h-[34px] items-center justify-center rounded-md border border-border-2 bg-surface px-3.5 text-[13px] font-medium text-text-1"
            >
              {copy.openComparison}
            </Link>
          </div>
        </div>
      ) : null}

      {!loading && eligibility && !cycle ? (
        <div className="mt-5 grid gap-5">
          {/* -- Assign a supplier to the whole list -------------------- */}
          <section aria-labelledby="sourcing-assign-heading">
            <h3
              id="sourcing-assign-heading"
              className="text-sm font-semibold text-text-1"
            >
              {copy.assignHeading}
            </h3>
            <p className="mt-0.5 text-xs text-text-3">
              {copy.assignDescription}
            </p>

            {eligibility.suggestions.length > 0 ? (
              <div className="mt-3">
                <p className="text-xs font-medium text-text-2">
                  {copy.suggestionsHeading}
                </p>
                <ul className="mt-1.5 grid gap-2">
                  {eligibility.suggestions.map((suggestion) => (
                    <li
                      key={`${suggestion.reason}-${suggestion.supplierCompanyId}`}
                      className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-border-1 bg-surface-2 px-3 py-2"
                    >
                      <span className="min-w-0">
                        <span className="text-[13px] font-medium text-text-1">
                          {suggestion.supplierCompanyName}
                        </span>
                        {/* The reason is shown, not implied: a proposal a buyer
                            cannot check is one they cannot refuse well. */}
                        <span className="ms-2 text-xs text-text-3">
                          {suggestionReason(suggestion)} ·{" "}
                          {copy.suggestionLines.replace(
                            "{count}",
                            formatSourcingNumber(
                              locale,
                              suggestion.rfqLineIds.length,
                            ),
                          )}
                        </span>
                      </span>
                      <Button
                        variant="secondary"
                        size="sm"
                        disabled={!canCreateDrafts || submitting}
                        onClick={() =>
                          assignToLines(
                            suggestion.supplierCompanyId,
                            suggestion.supplierCompanyName,
                            suggestion.rfqLineIds,
                          )
                        }
                      >
                        {copy.assignAll}
                      </Button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null}

            <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="min-w-0 flex-1">
                <label
                  htmlFor="sourcing-supplier-picker"
                  className="text-xs font-medium text-text-2"
                >
                  {copy.assignPickerLabel}
                </label>
                <AutocompleteSelect
                  inputId="sourcing-supplier-picker"
                  endpoint="/api/proxy/companies?roles=supplier&limit=20"
                  mapResponse={supplierOptionsResponse}
                  value={picked?.id ?? ""}
                  selectedOption={
                    picked ? { value: picked.id, label: picked.label } : null
                  }
                  onChange={(value, label) =>
                    setPicked(value ? { id: value, label } : null)
                  }
                  disabled={!canCreateDrafts || submitting}
                  placeholder={copy.searchSuppliers}
                  clearLabel={copy.clearSupplier}
                  loadingLabel={copy.loadingSuppliers}
                  noResultsLabel={copy.noSuppliersFound}
                  typeToSearchLabel={copy.searchSuppliers}
                />
              </div>
              <Button
                variant="primary"
                size="md"
                disabled={!canCreateDrafts || submitting || !picked}
                onClick={() =>
                  picked &&
                  assignToLines(picked.id, picked.label, routableLineIds)
                }
              >
                {copy.assignAll}
              </Button>
            </div>

            <p className="mt-2 text-xs text-text-3">
              {copy.catalogCoverage
                .replace(
                  "{covered}",
                  formatSourcingNumber(
                    locale,
                    eligibility.catalogCoverage.linesWithCandidates,
                  ),
                )
                .replace(
                  "{total}",
                  formatSourcingNumber(
                    locale,
                    eligibility.catalogCoverage.totalLines,
                  ),
                )}
            </p>
          </section>

          {/* -- The lines, each with who it is going to ----------------- */}
          <section aria-labelledby="sourcing-lines-heading">
            <h3
              id="sourcing-lines-heading"
              className="text-sm font-semibold text-text-1"
            >
              {copy.linesHeading}
            </h3>
            <ul className="mt-2 divide-y divide-border-1 rounded-md border border-border-1 bg-surface-2">
              {eligibility.lines.map((line) => {
                const assigned = suppliersForLine(selection, line.rfqLineId);
                const fatal = line.blockers.includes("INVALID_DEMAND");
                const excluded = Object.hasOwn(excludedReasons, line.rfqLineId);
                const candidateById = new Map(
                  line.candidates.map((candidate) => [
                    candidate.supplierCompanyId,
                    candidate,
                  ]),
                );
                const addable = [...supplierNameById.entries()].filter(
                  ([id]) => !assigned.includes(id),
                );
                return (
                  <li key={line.rfqLineId} className="grid gap-2 p-3">
                    <div className="flex flex-wrap items-baseline justify-between gap-2">
                      <p className="min-w-0 font-medium text-text-1">
                        {line.requestedText}
                      </p>
                      <p className="text-xs text-text-3">
                        {formatSourcingNumber(locale, line.quantity)} {line.uom}
                      </p>
                    </div>

                    {excluded ? (
                      <div className="rounded-md border border-amber-200 bg-amber-50 p-3 dark:border-amber-900/60 dark:bg-amber-950/20">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <span className="text-xs font-semibold text-amber-900 dark:text-amber-200">
                            {copy.excludedLineStatus}
                          </span>
                          <button
                            type="button"
                            className="text-xs font-medium text-[var(--accent)] underline-offset-2 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                            disabled={!canCreateDrafts || submitting}
                            onClick={() => restoreLine(line.rfqLineId)}
                          >
                            {copy.restoreLine}
                          </button>
                        </div>
                        <label className="mt-2 block text-xs font-medium text-text-2" htmlFor={`exclude-reason-${line.rfqLineId}`}>
                          {copy.exclusionReason}
                        </label>
                        <input
                          id={`exclude-reason-${line.rfqLineId}`}
                          value={excludedReasons[line.rfqLineId]}
                          onChange={(event) => {
                            setExcludedReasons((current) => ({
                              ...current,
                              [line.rfqLineId]: event.target.value,
                            }));
                            afterEdit();
                          }}
                          disabled={!canCreateDrafts || submitting}
                          maxLength={500}
                          required
                          placeholder={copy.exclusionReasonPlaceholder}
                          className="mt-1 w-full rounded-md border border-border-2 bg-surface px-3 py-2 text-sm text-text-1 outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                        />
                        <p className="mt-1 text-xs text-text-3">{copy.excludedLineHint}</p>
                      </div>
                    ) : (
                      <button
                        type="button"
                        className="w-fit text-xs font-medium text-text-2 underline-offset-2 hover:text-text-1 hover:underline focus-visible:rounded-sm focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--accent)]"
                        disabled={!canCreateDrafts || submitting}
                        onClick={() => excludeLine(line.rfqLineId)}
                      >
                        {copy.excludeLine}
                      </button>
                    )}

                    {excluded ? null : fatal ? (
                      <p className="text-xs text-red-700 dark:text-red-300">
                        {blockerLabel("INVALID_DEMAND", copy)}
                      </p>
                    ) : (
                      <>
                        {assigned.length === 0 ? (
                          <p className="text-xs text-text-3">
                            {copy.noSupplierAssigned}
                          </p>
                        ) : (
                          <ul className="flex flex-wrap gap-1.5">
                            {assigned.map((supplierCompanyId) => {
                              const candidate =
                                candidateById.get(supplierCompanyId);
                              const name =
                                supplierNameById.get(supplierCompanyId) ??
                                supplierCompanyId;
                              return (
                                <li key={supplierCompanyId}>
                                  <span className="inline-flex items-center gap-1.5 rounded-md border border-border-1 bg-surface px-2 py-1 text-xs text-text-1">
                                    {name}
                                    {candidate?.preferred ? (
                                      <span className="text-[11px] text-emerald-700 dark:text-emerald-300">
                                        {copy.preferred}
                                      </span>
                                    ) : null}
                                    {candidate?.supplierProductCode ? (
                                      <span className="text-[11px] text-text-3">
                                        {candidate.supplierProductCode}
                                      </span>
                                    ) : null}
                                    {candidate?.tierPricingBasis && <SupplierTierSummary basis={candidate.tierPricingBasis} currency={candidate.currency ?? ""} />}
                                    {candidate && !candidate.tierPricingBasis &&
                                    candidate.lastKnownPrice !== null ? (
                                      <span className="text-[11px] text-text-3">
                                        {formatSourcingPrice(
                                          locale,
                                          candidate.lastKnownPrice,
                                          candidate.currency,
                                        )}
                                      </span>
                                    ) : null}
                                    <button
                                      type="button"
                                      className="text-text-3 outline-none transition hover:text-text-1 focus-visible:ring-2 focus-visible:ring-accent-border"
                                      aria-label={copy.removeSupplier.replace(
                                        "{supplier}",
                                        name,
                                      )}
                                      disabled={!canCreateDrafts || submitting}
                                      onClick={() =>
                                        removeFromLine(
                                          supplierCompanyId,
                                          line.rfqLineId,
                                        )
                                      }
                                    >
                                      &times;
                                    </button>
                                  </span>
                                </li>
                              );
                            })}
                          </ul>
                        )}

                        {addable.length > 0 ? (
                          <label className="flex flex-wrap items-center gap-2 text-xs text-text-3">
                            {copy.addSupplierToLine}
                            <select
                              className="h-7 rounded-md border border-border-2 bg-surface px-2 text-xs text-text-1"
                              value=""
                              disabled={!canCreateDrafts || submitting}
                              onChange={(event) => {
                                const id = event.target.value;
                                if (!id) return;
                                assignToLines(
                                  id,
                                  supplierNameById.get(id) ?? id,
                                  [line.rfqLineId],
                                );
                              }}
                            >
                              <option value="">-</option>
                              {addable.map(([id, name]) => (
                                <option key={id} value={id}>
                                  {name}
                                </option>
                              ))}
                            </select>
                          </label>
                        ) : null}

                        {line.blockers.includes("PRODUCT_UNRESOLVED") ? (
                          <p className="text-xs text-text-3">
                            {copy.notInCatalogHint}
                          </p>
                        ) : null}
                      </>
                    )}
                  </li>
                );
              })}
            </ul>
          </section>

          <div className="flex flex-col gap-3 border-t border-border-1 pt-4 sm:flex-row sm:items-center sm:justify-between">
            <div id="sourcing-coverage" aria-live="polite">
              <p className="text-sm font-medium text-text-1">
                {coverageLabel(copy, coverage.covered, coverage.total)}
              </p>
              {!coverage.complete || !canCreateDrafts ? (
                <p className="mt-0.5 text-xs text-text-3">
                  {!canCreateDrafts
                    ? copy.readOnlyHint
                    : Object.values(excludedReasons).some((reason) => !reason.trim())
                      ? copy.exclusionReasonRequired
                      : copy.submitHint}
                </p>
              ) : null}
            </div>
            <Button
              variant="primary"
              size="lg"
              className="w-full sm:w-auto"
              disabled={!canCreateDrafts || !coverage.complete || submitting}
              aria-describedby="sourcing-coverage"
              onClick={() => void createDrafts()}
            >
              {submitting ? copy.creatingDrafts : copy.reviewCreateDrafts}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
