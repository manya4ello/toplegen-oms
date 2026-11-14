"use client";

import { useEffect, useId, useRef, useState } from "react";
import Link from "next/link";
import type { Dict } from "@/lib/i18n";
import { EmailExtractionReview } from "./email-extraction-review";

type Copy = Dict["pages"]["inbox"]["extraction"];

type SourceOutcome = keyof Copy["sourceOutcomes"];
interface SourceSegment {
  start: number;
  end: number;
  kind: "literal" | "formula" | "scaffold";
  page?: number;
  sheet?: string;
  row?: number;
  cell?: string;
}
interface SourceEntry {
  sourceId: string;
  kind: "body" | "attachment";
  fileName?: string;
  outcome: SourceOutcome;
  reason?: string;
  method: string | null;
  version: string | null;
  byteHash: string | null;
  textHash: string | null;
  nativeCharCount: number;
  includedCharCount: number;
  truncatedCharCount: number;
  basis?: "ocr_transcription";
  visualCoverage?: "unknown";
  ocr?: {
    provider: string | null;
    model: string | null;
    responseId: string | null;
    usage: {
      status: "known" | "unknown";
      inputTokens: number | null;
      outputTokens: number | null;
    };
    status: "succeeded" | "needs_manual" | "failed";
    failureCode?: string;
    transcriptHash: string | null;
  };
  windows: {
    windowId: string;
    start: number;
    end: number;
    segments: SourceSegment[];
  }[];
}
interface SourceCoverage {
  status: "complete" | "partial" | "unknown";
  declaredAttachmentCount: number | null;
  representedAttachmentCount: number;
  unrepresentedAttachmentCount: number | null;
  sources: SourceEntry[];
}

interface ProductCandidate {
  id: string;
  internalCode: string | null;
  defaultName: string;
  manufacturerPartNumber: string | null;
  brandName: string | null;
  manufacturerName: string | null;
  score: number;
  matchedBy: string[];
  matchKind?: "exact" | "fuzzy";
  matchConfidence?: number;
  description?: string | null;
  retrievalSimilarity?: number;
  brandSimilarity?: number | null;
}

interface ProductMatching {
  schemaVersion: 1;
  outcome: "evaluated" | "unknown" | "suppressed";
  method?: "exact" | "fuzzy" | null;
  coverage?: "complete_exact" | "bounded_token_search" | "incomplete" | "none";
  reason?: string | null;
  matchConfidence?: number | null;
  truncated?: boolean;
  retrievedRows?: number;
  policyRevision?: number;
  policyHash?: string;
  confidenceThreshold?: number;
  patternsHash?: string;
}

interface RerankGroup {
  status: "ranked" | "unranked";
  reason: string | null;
  candidateIds: string[];
}

interface MatchingMetadata {
  schemaVersion: 1;
  matcherVersion: string | null;
  policy: {
    revision: number;
    policyHash: string;
    patternsHash: string;
    confidenceThreshold: number;
  } | null;
  policyStatus: "applied" | "unavailable";
  staleness: { status: "current" | "stale"; reasons: string[] };
  sender: {
    status:
      | "not_evaluated"
      | "unavailable"
      | "matched"
      | "ambiguous"
      | "not_found"
      | "unknown";
    reason: string | null;
    method?: "exact" | "domain" | null;
    candidates?: {
      companyId: string;
      companyDisplayName: string;
      contactId: string | null;
      contactName: string | null;
      email: string | null;
      matchedBy: (
        | "contact_email"
        | "company_email"
        | "contact_domain"
        | "company_domain"
      )[];
    }[];
  };
  rerank: {
    status: "succeeded" | "skipped" | "failed" | "not_requested";
    reason?: string | null;
    usage?: {
      status: "known" | "partial" | "unknown";
      inputTokens: number | null;
      outputTokens: number | null;
    };
    estimatedCostUsd?: number | null;
  } | null;
}

interface ExtractedItem {
  id: string;
  ordinal: number;
  rawText: string;
  sku: string | null;
  mpn: string | null;
  brand: string | null;
  description: string | null;
  quantity: number | null;
  unit: string | null;
  unitPrice: number | null;
  currencyCode: string | null;
  confidence: number;
  matchStatus: "matched" | "ambiguous" | "not_found";
  matchedProductId: string | null;
  matchCandidates: ProductCandidate[];
  matchCandidatesTruncated: boolean;
  matching?: ProductMatching | null;
  rerank?: RerankGroup | null;
  sourceEvidence?: {
    sourceId: string;
    windowId: string;
    quote: string;
    start: number;
    end: number;
    segments: SourceSegment[];
  } | null;
}

export interface EmailExtractionResult {
  status:
    | "not_started"
    | "processing"
    | "completed"
    | "failed"
    | "source_changed"
    | "no_text"
    | "disabled";
  reason?: string;
  inputTruncated?: boolean;
  generation: number;
  currentSourceHash: string;
  sourceSchemaVersion: number | null;
  sourceCoverage: SourceCoverage;
  canRefreshSources: boolean;
  canRefreshMatching?: boolean;
  matching?: MatchingMetadata | null;
  items: ExtractedItem[];
}

function matchLabel(item: ExtractedItem, copy: Copy): string {
  const matching = item.matching;
  if (matching?.outcome === "unknown") return copy.matchingUnknown;
  if (matching?.outcome === "suppressed") return copy.matchingSuppressed;
  if (matching?.outcome === "evaluated") {
    if (matching.method === "exact")
      return item.matchStatus === "ambiguous"
        ? copy.duplicateExact
        : copy.exactMatch;
    if (item.matchStatus === "not_found") return copy.boundedNotFound;
    if (item.matchStatus === "matched") return copy.fuzzyMatch;
  }
  if (item.matchStatus === "matched" && item.matchedProductId)
    return copy.matched;
  if (item.matchStatus === "ambiguous") return copy.ambiguous;
  return copy.notFound;
}

function MatchingView({
  matching,
  copy,
}: {
  matching: MatchingMetadata;
  copy: Copy;
}) {
  const sender = matching.sender;
  const senderLabel =
    sender.reason === "sender_changed"
      ? copy.senderChanged
      : sender.status === "not_evaluated"
        ? copy.senderNotEvaluated
        : sender.status === "unavailable"
          ? copy.senderUnavailable
          : sender.status === "unknown"
            ? copy.senderUnknown
            : sender.status === "not_found"
              ? copy.senderNotFound
              : sender.method === "domain"
                ? copy.senderDomain
                : sender.status === "ambiguous"
                  ? copy.senderDuplicate
                  : copy.senderExact;
  const staleReasons: Record<string, string> = {
    policy_changed: copy.policyChanged,
    matcher_version_changed: copy.matcherChanged,
    matching_metadata_missing: copy.matchingMetadataMissing,
    applied_policy_unavailable: copy.matchingPolicyUnavailable,
    current_policy_unavailable: copy.matchingPolicyUnavailable,
  };
  const rerank = matching.rerank;
  return (
    <div className="space-y-2 text-[12px] text-text-2">
      {matching.staleness.status === "stale" ? (
        <div role="status" className="space-y-1">
          <p className="font-medium text-text-1">{copy.matchingStale}</p>
          <ul className="flex flex-wrap gap-x-3 gap-y-1">
            {[
              ...new Set(
                matching.staleness.reasons.map(
                  (reason) =>
                    staleReasons[reason] ?? copy.matchingMetadataMissing,
                ),
              ),
            ].map((label) => (
              <li key={label}>{label}</li>
            ))}
          </ul>
        </div>
      ) : null}
      <section
        aria-label={copy.senderHeading}
        className="space-y-1 border-t border-border-1 pt-2"
      >
        <h4 className="font-medium text-text-1">{copy.senderHeading}</h4>
        <p>{senderLabel}</p>
        {sender.status !== "not_evaluated" &&
        sender.status !== "unavailable" &&
        sender.candidates?.length ? (
          <ul className="space-y-1">
            {sender.candidates.map((candidate) => (
              <li
                key={`${candidate.companyId}:${candidate.contactId ?? "company"}`}
                className="min-w-0 break-words [overflow-wrap:anywhere]"
              >
                <Link
                  href={`/app/companies/${encodeURIComponent(candidate.companyId)}`}
                  className="text-accent-hover underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                >
                  <bdi>{candidate.companyDisplayName}</bdi>
                </Link>
                {sender.method === "exact" &&
                candidate.contactId &&
                candidate.contactName ? (
                  <>
                    {" "}
                    · <bdi>{candidate.contactName}</bdi>
                  </>
                ) : null}
                {sender.method === "exact" &&
                candidate.contactId &&
                candidate.email ? (
                  <>
                    {" "}
                    · <bdi>{candidate.email}</bdi>
                  </>
                ) : null}
                <span>
                  {" "}
                  ·{" "}
                  {candidate.matchedBy
                    .map((basis) => copy.senderBasis[basis])
                    .join(" · ")}
                </span>
              </li>
            ))}
          </ul>
        ) : null}
        <p>{copy.advisoryOnly}</p>
      </section>
      {rerank && rerank.status !== "not_requested" ? (
        <div role="status" className="space-y-1">
          <p>
            {rerank.status === "succeeded"
              ? copy.rerankSucceeded
              : rerank.status === "failed"
                ? copy.rerankFailed
                : copy.rerankSkipped}
          </p>
          {rerank.usage &&
          (rerank.usage.status !== "known" ||
            rerank.estimatedCostUsd == null) ? (
            <p>{copy.rerankUsageUnknown}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

function sourceLabel(source: SourceEntry | undefined, copy: Copy): string {
  return source?.kind === "body"
    ? copy.bodySource
    : source?.fileName || copy.source;
}

function CoverageView({
  coverage,
  copy,
}: {
  coverage: SourceCoverage;
  copy: Copy;
}) {
  const title = {
    complete: copy.coverageComplete,
    partial: copy.coveragePartial,
    unknown: copy.coverageUnknown,
  }[coverage.status];
  return (
    <div className="space-y-1.5 text-[12px] text-text-2">
      <p className="font-medium text-text-1">{title}</p>
      <p>
        {copy.attachmentCounts
          .replace("{represented}", String(coverage.representedAttachmentCount))
          .replace(
            "{declared}",
            coverage.declaredAttachmentCount === null
              ? copy.unknownCount
              : String(coverage.declaredAttachmentCount),
          )}
      </p>
      {coverage.status === "unknown" ? <p>{copy.unknownCoverage}</p> : null}
      {coverage.unrepresentedAttachmentCount ? (
        <p>
          {copy.unrepresentedAttachments.replace(
            "{count}",
            String(coverage.unrepresentedAttachmentCount),
          )}
        </p>
      ) : null}
      {coverage.sources.length > 0 ? (
        <ul className="space-y-1">
          {coverage.sources.map((source) => (
            <li
              key={source.sourceId}
              className="min-w-0 break-words [overflow-wrap:anywhere]"
            >
              <bdi>{sourceLabel(source, copy)}</bdi>
              {" · "}
              {copy.sourceOutcomes[source.outcome]}
              {source.basis === "ocr_transcription" ? (
                <>
                  {" · "}
                  <span>{copy.ocrTranscription}</span>
                </>
              ) : null}
              {source.outcome === "included" ? (
                <span>
                  {" · "}
                  {copy.includedCharacters.replace(
                    "{count}",
                    String(source.includedCharCount),
                  )}
                </span>
              ) : null}
              {source.truncatedCharCount > 0 ? (
                <span>
                  {" · "}
                  {copy.truncatedCharacters.replace(
                    "{count}",
                    String(source.truncatedCharCount),
                  )}
                </span>
              ) : null}
              {source.basis === "ocr_transcription" ? (
                <p className="max-w-prose">{copy.ocrUncertainty}</p>
              ) : null}
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  );
}

function EvidenceView({
  item,
  coverage,
  copy,
}: {
  item: ExtractedItem;
  coverage: SourceCoverage;
  copy: Copy;
}) {
  const evidence = item.sourceEvidence;
  if (!evidence) return null;
  const source = coverage.sources.find(
    (entry) => entry.sourceId === evidence.sourceId,
  );
  const locations = [
    ...new Set(
      evidence.segments
        .filter((segment) => segment.kind === "literal")
        .map((segment) =>
          [
            segment.page === undefined ? null : `${copy.page}: ${segment.page}`,
            segment.sheet === undefined
              ? null
              : `${copy.sheet}: ${segment.sheet}`,
            segment.row === undefined ? null : `${copy.row}: ${segment.row}`,
            segment.cell === undefined ? null : `${copy.cell}: ${segment.cell}`,
          ]
            .filter(Boolean)
            .join(" · "),
        )
        .filter(Boolean),
    ),
  ];
  return (
    <div className="space-y-1 text-text-2">
      <p>
        {copy.evidence}
        {": "}
        <bdi>{sourceLabel(source, copy)}</bdi>
        {source?.basis === "ocr_transcription" ? (
          <>
            {" · "}
            <span>{copy.ocrTranscription}</span>
          </>
        ) : null}
      </p>
      {source?.basis === "ocr_transcription" ? (
        <p className="max-w-prose">{copy.ocrUncertainty}</p>
      ) : null}
      {locations.length > 0 ? (
        <ul>
          {locations.map((location) => (
            <li key={location} className="break-words [overflow-wrap:anywhere]">
              <bdi>{location}</bdi>
            </li>
          ))}
        </ul>
      ) : null}
      <blockquote
        dir="auto"
        className="max-w-prose whitespace-pre-wrap break-words text-text-1 [overflow-wrap:anywhere]"
      >
        {evidence.quote}
      </blockquote>
    </div>
  );
}

export function EmailExtractionView({
  result,
  copy,
}: {
  result: EmailExtractionResult;
  copy: Copy;
}) {
  const messages: Record<EmailExtractionResult["status"], string> = {
    not_started: copy.notStarted,
    processing: copy.processing,
    completed: copy.empty,
    failed: copy.failed,
    source_changed: copy.sourceChanged,
    no_text: copy.noText,
    disabled: copy.disabled,
  };

  return (
    <div className="space-y-2.5">
      <CoverageView coverage={result.sourceCoverage} copy={copy} />
      {result.status === "completed" && result.matching ? (
        <MatchingView matching={result.matching} copy={copy} />
      ) : null}
      {result.status !== "completed" ? (
        <p
          className="text-[12px] text-text-2"
          role={result.status === "failed" ? "alert" : "status"}
        >
          {messages[result.status]}
        </p>
      ) : (
        <>
          {result.sourceSchemaVersion === null && result.items.length > 0 ? (
            <p className="text-[12px] text-text-2">{copy.legacyEvidence}</p>
          ) : null}
          {result.inputTruncated ? (
            <p className="text-[12px] text-text-1" role="status">
              {copy.truncated}
            </p>
          ) : null}
          {result.items.length === 0 ? (
            <p className="text-[12px] text-text-2">
              {result.sourceCoverage.status === "complete"
                ? copy.empty
                : copy.incompleteEmpty}
            </p>
          ) : (
            <ul className="divide-y divide-border-1 border-t border-border-1">
              {result.items.map((item) => (
                <li
                  key={item.id}
                  className="min-w-0 space-y-1 py-2.5 text-[12px] text-text-1"
                >
                  <p className="break-words font-medium [overflow-wrap:anywhere]">
                    {item.rawText}
                  </p>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 break-words text-text-2 [overflow-wrap:anywhere]">
                    {item.sku ? <span dir="auto">SKU: {item.sku}</span> : null}
                    {item.mpn ? <span dir="auto">MPN: {item.mpn}</span> : null}
                    {item.quantity !== null ? (
                      <span>
                        {copy.quantity}: {item.quantity} {item.unit ?? ""}
                      </span>
                    ) : null}
                    {item.unitPrice !== null ? (
                      <span>
                        {copy.price}: {item.unitPrice} {item.currencyCode ?? ""}
                      </span>
                    ) : null}
                  </div>
                  <EvidenceView
                    item={item}
                    coverage={result.sourceCoverage}
                    copy={copy}
                  />
                  <p className="text-text-2">{matchLabel(item, copy)}</p>
                  {item.matching ? (
                    <p className="text-text-2">
                      {copy.extractionConfidence}:{" "}
                      {Math.round(item.confidence * 100)}%
                      {item.matching.outcome === "evaluated" &&
                      item.matching.matchConfidence != null ? (
                        <>
                          {" "}
                          · {copy.matchConfidence}:{" "}
                          {Math.round(item.matching.matchConfidence * 100)}%
                        </>
                      ) : null}
                    </p>
                  ) : null}
                  {item.matching?.coverage === "bounded_token_search" ||
                  item.matching?.coverage === "incomplete" ? (
                    <p className="text-text-2">{copy.boundedSearch}</p>
                  ) : null}
                  {item.matching?.outcome === "unknown" ? (
                    <p className="text-text-2">
                      {item.matching.reason === "policy_unavailable"
                        ? copy.matchingPolicyUnavailable
                        : copy.matchingUnknownDetail}
                    </p>
                  ) : null}
                  {item.rerank ? (
                    <p className="text-text-2">
                      {item.rerank.status === "ranked"
                        ? copy.itemReranked
                        : copy.itemNotReranked}
                    </p>
                  ) : null}
                  {item.matchCandidates.length > 0 ? (
                    <ul className="flex flex-wrap gap-x-3 gap-y-1">
                      {item.matchCandidates.map((candidate) => (
                        <li
                          key={candidate.id}
                          className="min-w-0 break-words [overflow-wrap:anywhere]"
                        >
                          <span className="text-text-2">
                            {copy.candidate}:{" "}
                          </span>
                          <Link
                            href={`/app/products/${encodeURIComponent(candidate.id)}`}
                            className="text-accent-hover underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          >
                            <bdi>
                              {candidate.defaultName}
                              {candidate.internalCode
                                ? ` · ${candidate.internalCode}`
                                : ""}
                            </bdi>
                          </Link>
                          {candidate.matchKind ? (
                            <span className="text-text-2">
                              {" "}
                              ·{" "}
                              {candidate.matchKind === "exact"
                                ? copy.exactBasis
                                : copy.fuzzyBasis}
                              {candidate.matchConfidence == null
                                ? ""
                                : ` · ${Math.round(candidate.matchConfidence * 100)}%`}
                            </span>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                  {item.matchCandidatesTruncated || item.matching?.truncated ? (
                    <p className="text-text-2">{copy.moreCandidates}</p>
                  ) : null}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </div>
  );
}

export function EmailExtractionPanel({
  threadId,
  messageId,
  copy,
  canRun,
  canReview = false,
  canReadCompanies = false,
  senderText,
}: {
  threadId: string;
  messageId: string;
  copy: Copy;
  canRun: boolean;
  canReview?: boolean;
  canReadCompanies?: boolean;
  senderText?: string | null;
}) {
  const endpoint = `/api/proxy/inbox/threads/${encodeURIComponent(threadId)}/messages/${encodeURIComponent(messageId)}/extraction`;
  // Each message owns its state and request sequence, including client navigation.
  return (
    <EmailExtractionSession
      key={endpoint}
      endpoint={endpoint}
      copy={copy}
      canRun={canRun}
      canReview={canReview}
      canReadCompanies={canReadCompanies}
      senderText={senderText}
    />
  );
}

function EmailExtractionSession({
  endpoint,
  copy,
  canRun,
  canReview,
  canReadCompanies,
  senderText,
}: {
  endpoint: string;
  copy: Copy;
  canRun: boolean;
  canReview: boolean;
  canReadCompanies: boolean;
  senderText?: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<"load" | "run" | null>(null);
  const [result, setResult] = useState<EmailExtractionResult | null>(null);
  const [error, setError] = useState<"load" | "run" | null>(null);
  const [notice, setNotice] = useState<"conflict" | "recovered" | null>(null);
  const [rerank, setRerank] = useState(false);
  const requestSequence = useRef(0);
  const busyRef = useRef(false);
  const contentId = useId();
  useEffect(
    () => () => {
      requestSequence.current += 1;
    },
    [],
  );

  async function request(method: "GET" | "POST", refreshSources = false) {
    if (busyRef.current || (method === "POST" && !canRun)) return;
    busyRef.current = true;
    const sequence = ++requestSequence.current;
    const current = () => sequence === requestSequence.current;
    setBusy(method === "GET" ? "load" : "run");
    setError(null);
    setNotice(null);
    const requestedRerank = method === "POST" && rerank;
    if (method === "POST") setRerank(false);
    let recoveryAttempted = false;
    async function loadCanonical() {
      const response = await fetch(endpoint, {
        method: "GET",
        credentials: "include",
        cache: "no-store",
      });
      if (!response.ok) throw new Error(String(response.status));
      return (await response.json()) as EmailExtractionResult;
    }
    try {
      const response = await fetch(endpoint, {
        method,
        credentials: "include",
        cache: "no-store",
        ...(method === "POST" && ((refreshSources && result) || requestedRerank)
          ? {
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...(refreshSources && result
                  ? {
                      mode: "refresh_sources",
                      expectedGeneration: result.generation,
                      expectedSourceHash: result.currentSourceHash,
                    }
                  : {}),
                ...(requestedRerank ? { rerank: true } : {}),
              }),
            }
          : {}),
      });
      if (!current()) return;
      if (method === "POST" && response.status === 409) {
        recoveryAttempted = true;
        const canonical = await loadCanonical();
        if (current()) {
          setResult(canonical);
          setNotice("conflict");
        }
        return;
      }
      if (!response.ok) throw new Error(String(response.status));
      const nextResult = (await response.json()) as EmailExtractionResult;
      if (current()) setResult(nextResult);
    } catch {
      if (!current()) return;
      // A missing POST acknowledgement may already have committed. Recover once;
      // another paid attempt always requires a later human action.
      if (method === "POST" && !recoveryAttempted) {
        try {
          const canonical = await loadCanonical();
          if (current()) {
            setResult(canonical);
            setNotice("recovered");
          }
        } catch {
          if (current()) setError("run");
        }
      } else setError(method === "GET" ? "load" : "run");
    } finally {
      if (current()) {
        busyRef.current = false;
        setBusy(null);
      }
    }
  }

  function toggle() {
    if (open) {
      requestSequence.current += 1;
      busyRef.current = false;
      setBusy(null);
      setResult(null);
      setError(null);
      setNotice(null);
      setRerank(false);
      setOpen(false);
    } else {
      setOpen(true);
      void request("GET");
    }
  }

  const refreshSources = Boolean(
    (result?.canRefreshSources || result?.canRefreshMatching) &&
    ["completed", "source_changed", "no_text"].includes(result.status),
  );
  const showAnalyze =
    canRun &&
    !error &&
    result &&
    (refreshSources || ["not_started", "failed"].includes(result.status));

  return (
    <section className="mt-2 min-w-0 rounded-input border border-border-1 bg-surface px-3 py-2.5">
      <button
        type="button"
        onClick={toggle}
        aria-expanded={open}
        aria-controls={contentId}
        className="text-[12px] font-medium text-accent-hover underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
      >
        {copy.open}
      </button>
      {open ? (
        <div
          id={contentId}
          className="mt-2.5 space-y-2.5"
          aria-live="polite"
          aria-busy={busy !== null}
        >
          <h3 className="text-[13px] font-semibold text-text-1">
            {copy.heading}
          </h3>
          {busy === "load" ? (
            <p className="text-[12px] text-text-2" role="status">
              {copy.loading}
            </p>
          ) : null}
          {busy === "run" ? (
            <p className="text-[12px] text-text-2" role="status">
              {copy.analyzing}
            </p>
          ) : null}
          {error ? (
            <p className="text-[12px] text-text-1" role="alert">
              {error === "load" ? copy.loadFailed : copy.runFailed}
            </p>
          ) : null}
          {!busy && notice ? (
            <p className="text-[12px] text-text-2" role="status">
              {notice === "conflict"
                ? copy.conflictRecovered
                : copy.requestRecovered}
            </p>
          ) : null}
          {!busy && !error && result ? (
            <EmailExtractionView result={result} copy={copy} />
          ) : null}
          {showAnalyze ? (
            <>
              <p className="max-w-prose text-[11px] text-text-2">
                {copy.costNote}
              </p>
              {refreshSources ? (
                <p className="max-w-prose text-[12px] text-text-2">
                  {copy.refreshCostNote}
                </p>
              ) : null}
              <label className="flex items-start gap-2 text-[12px] text-text-1">
                <input
                  type="checkbox"
                  checked={rerank}
                  disabled={busy !== null}
                  onChange={(event) => setRerank(event.target.checked)}
                  className="mt-0.5 shrink-0 accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                />
                <span>{copy.rerankOption}</span>
              </label>
              <button
                type="button"
                disabled={busy !== null}
                onClick={() => void request("POST", refreshSources)}
                className="rounded-input border border-transparent bg-accent-hover px-3 py-1.5 text-[12px] font-medium text-text-inverse hover:brightness-95 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60"
              >
                {refreshSources ? copy.analyzeCurrentSources : copy.analyze}
              </button>
            </>
          ) : null}
          {!canRun && !busy && result?.status === "not_started" ? (
            <p className="text-[12px] text-text-2">{copy.noPermission}</p>
          ) : null}
          {!busy && (result?.status === "processing" || error) ? (
            <button
              type="button"
              onClick={() => void request("GET")}
              className="rounded-input border border-border-2 px-3 py-1.5 text-[12px] text-text-1 hover:bg-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            >
              {copy.refresh}
            </button>
          ) : null}
        </div>
      ) : null}
      <EmailExtractionReview
        endpoint={endpoint}
        active={open}
        generation={result?.generation}
        copy={copy.review}
        canReview={canReview}
        canReadCompanies={canReadCompanies}
        senderText={senderText}
      />
    </section>
  );
}
