"use client";

import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Dict } from "@/lib/i18n";
import { EmailExtractionActionsPanel } from "./email-extraction-actions-panel";
import {
  ReviewSession,
  hasReview,
  isCompanyDraft,
  hashSender,
  factLimits,
  type ReviewResponse,
  type ReviewDocument,
  type ReviewFacts,
  type ReviewDraft,
  type ItemState,
  type OriginalItem,
  type ReviewProposal,
  type CounterpartyState,
  type ReviewHistory,
  type ReviewSessionState,
  type ProposalPayload,
} from "./email-extraction-review-model";

type Copy = Dict["pages"]["inbox"]["extraction"]["review"];
const controlBase =
  "min-w-0 max-w-full rounded-input border px-2 py-1.5 text-[12px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60";
const control = `${controlBase} border-border-2 bg-surface text-text-1`;
function Action({
  children,
  onClick,
  disabled = false,
}: {
  children: ReactNode;
  onClick: () => void;
  disabled?: boolean;
}) {
  return (
    <button
      type="button"
      className={`${control} hover:bg-hover`}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </button>
  );
}
function Facts({ facts, copy }: { facts: ReviewFacts; copy: Copy }) {
  return (
    <dl className="grid min-w-0 grid-cols-[minmax(0,1fr)_minmax(0,2fr)] gap-x-2 gap-y-1">
      {(Object.keys(factLimits) as (keyof ReviewFacts)[]).map((key) => (
        <div key={key} className="contents">
          <dt className="text-text-2">{copy[key]}</dt>
          <dd className="min-w-0 break-words [overflow-wrap:anywhere]">
            <bdi>
              {facts[key] === null
                ? copy.unknown
                : facts[key] === ""
                  ? "“”"
                  : facts[key]}
            </bdi>
          </dd>
        </div>
      ))}
    </dl>
  );
}
function Choice({
  value,
  copy,
}: {
  value:
    | ItemState["productChoice"]
    | Exclude<CounterpartyState, { status: "withheld" }>["choice"];
  copy: Copy;
}) {
  return (
    <p className="break-words [overflow-wrap:anywhere]">
      {value.kind === "unresolved" ? (
        copy.unresolved
      ) : value.kind === "unavailable" ? (
        copy.unavailableChoice
      ) : value.kind === "proposal" ? (
        <>
          {copy.proposal}: <bdi>{value.proposalId}</bdi>
        </>
      ) : value.kind === "catalog" ? (
        <>
          {copy.catalog}:{" "}
          <bdi>{value.product?.defaultName ?? value.productId}</bdi> ·{" "}
          {value.selection === "manual" ? copy.manual : copy.catalog}
        </>
      ) : (
        <>
          {copy.company}:{" "}
          <bdi>{value.company?.displayName ?? value.companyId}</bdi>
          {value.contactId ? (
            <>
              {" "}
              · <bdi>{value.contact?.fullName ?? value.contactId}</bdi>
            </>
          ) : null}
        </>
      )}
    </p>
  );
}
function ProposalValue({
  proposal,
  copy,
}: {
  proposal: ReviewProposal;
  copy: Copy;
}) {
  return (
    <div className="space-y-1">
      <p>
        {copy.proposal} · {copy[proposal.status]} · <bdi>{proposal.id}</bdi> ·{" "}
        {copy.revision} {proposal.revision}
      </p>
      <dl>
        {Object.entries(proposal.payload.value).map(([key, value]) => (
          <div key={key} className="flex min-w-0 flex-wrap gap-x-2">
            <dt>{copy[key as keyof Copy]}:</dt>
            <dd className="break-words [overflow-wrap:anywhere]">
              <bdi>{value ?? copy.unknown}</bdi>
            </dd>
          </div>
        ))}
      </dl>
      {proposal.reason ? (
        <p>
          {copy.reason}: <bdi>{proposal.reason}</bdi>
        </p>
      ) : null}
    </div>
  );
}
function HistoryValue({
  value,
  copy,
}: {
  value: ReviewHistory["before"] | ReviewHistory["after"];
  copy: Copy;
}) {
  if ("status" in value && value.status === "withheld")
    return <p>{copy.withheld}</p>;
  if ("status" in value && value.status === "absent")
    return <p>{copy.absent}</p>;
  if ("payload" in value) return <ProposalValue proposal={value} copy={copy} />;
  if ("facts" in value)
    return (
      <div className="space-y-1">
        <p>{copy[value.disposition]}</p>
        <Facts facts={value.facts} copy={copy} />
        <Choice value={value.productChoice} copy={copy} />
        {value.reason ? (
          <p>
            {copy.reason}: <bdi>{value.reason}</bdi>
          </p>
        ) : null}
      </div>
    );
  if ("choice" in value)
    return (
      <div>
        <Choice value={value.choice} copy={copy} />
        {value.reason ? (
          <p>
            {copy.reason}: <bdi>{value.reason}</bdi>
          </p>
        ) : null}
      </div>
    );
  return null;
}
export function ReviewEvidence({
  data,
  copy,
  canReadCompanies,
}: {
  data: ReviewResponse & ReviewDocument;
  copy: Copy;
  canReadCompanies: boolean;
}) {
  const q = data.quality;
  const ratio = (
    value: number | null,
    numerator: number,
    denominator: number,
  ) =>
    `${value === null ? copy.unknown : String(value)} (${numerator}/${denominator})`;
  return (
    <>
      <p>
        {copy.generation} {data.generation} · {copy.revision} {data.revision}
      </p>
      {data.historical ? <p role="status">{copy.historical}</p> : null}
      {data.status === "legacy" ||
      q.evidence === "legacy_unknown" ||
      data.sourceSchemaVersion === null ? (
        <p>{copy.legacy}</p>
      ) : null}
      <p>
        {copy.sourceCoverage}:{" "}
        <bdi>
          {data.original.sourceCoverage.status === "complete"
            ? copy.sourceComplete
            : data.original.sourceCoverage.status === "partial"
              ? copy.sourcePartial
              : copy.unknown}
        </bdi>
      </p>
      <p className="break-words [overflow-wrap:anywhere]">
        {copy.extractor}:{" "}
        <bdi>
          {data.original.promptVersion ?? copy.unknown} ·{" "}
          {data.original.provider?.code ?? copy.unknown} /{" "}
          {data.original.provider?.model ?? copy.unknown}
        </bdi>{" "}
        · {copy.policy}:{" "}
        {data.original.matching.policy?.revision ?? copy.unknown}
      </p>
      <section
        aria-label={copy.quality}
        className="space-y-1 border-y border-border-1 py-2"
      >
        <h4 className="font-medium">{copy.quality}</h4>
        <dl className="flex flex-wrap gap-x-4 gap-y-1">
          {(
            [
              "extracted",
              "unreviewed",
              "confirmed",
              "corrected",
              "rejected",
              "accepted",
              "factFieldCorrections",
              "productOverrides",
              "catalogResolutions",
              "productProposals",
            ] as const
          ).map((key) => (
            <div key={key}>
              <dt className="inline text-text-2">
                {key === "factFieldCorrections"
                  ? copy.factCorrections
                  : copy[key]}
                :{" "}
              </dt>
              <dd className="inline tabular-nums">{q[key]}</dd>
            </div>
          ))}
          <div>
            <dt className="inline text-text-2">{copy.reviewedCount}: </dt>
            <dd className="inline">{q.reviewed}</dd>
          </div>
        </dl>
        <p>
          {copy.coverage}:{" "}
          <bdi>{ratio(q.coverage, q.reviewed, q.extracted)}</bdi>
        </p>
        <p>
          {copy.correctionRate}:{" "}
          <bdi>{ratio(q.correctionRate, q.corrected, q.reviewed)}</bdi>
        </p>
        <p>
          {copy.confirmationRate}:{" "}
          <bdi>
            {ratio(q.unchangedConfirmationRate, q.confirmed, q.reviewed)}
          </bdi>
        </p>
        <p>
          {copy.rejectionRate}:{" "}
          <bdi>{ratio(q.rejectionRate, q.rejected, q.reviewed)}</bdi>
        </p>
        <p>
          {copy.acceptedRate}:{" "}
          <bdi>{ratio(q.acceptedMentionRate, q.accepted, q.reviewed)}</bdi>
        </p>
        <p className="max-w-prose text-text-2">{copy.qualityNote}</p>
      </section>
      <ol className="divide-y divide-border-1">
        {data.original.items.map((original) => {
          const saved = data.state.items.find(
            (item) => item.itemId === original.id,
          );
          return (
            <li key={original.id} className="min-w-0 space-y-2 py-2">
              <p className="break-words font-medium [overflow-wrap:anywhere]">
                <bdi>{original.rawText}</bdi>
                {saved ? <> · {copy[saved.disposition]}</> : null}
              </p>
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                <section
                  aria-label={`${copy.original} ${original.ordinal + 1}`}
                  className="min-w-0"
                >
                  <h5 className="font-medium">{copy.original}</h5>
                  <Facts facts={original} copy={copy} />
                </section>
                {saved ? (
                  <section
                    aria-label={`${copy.reviewed} ${original.ordinal + 1}`}
                    className="min-w-0"
                  >
                    <h5 className="font-medium">{copy.reviewed}</h5>
                    <Facts facts={saved.facts} copy={copy} />
                    <Choice value={saved.productChoice} copy={copy} />
                    {saved.reason ? (
                      <p>
                        {copy.reason}: <bdi>{saved.reason}</bdi>
                      </p>
                    ) : null}
                  </section>
                ) : null}
              </div>
              {original.sourceEvidence ? (
                <div>
                  <p>
                    {copy.source}:{" "}
                    <bdi>
                      {data.original.sourceCoverage.sources.find(
                        (s) => s.sourceId === original.sourceEvidence?.sourceId,
                      )?.fileName ?? original.sourceEvidence.sourceId}
                    </bdi>
                  </p>
                  <blockquote
                    aria-label={copy.evidence}
                    dir="auto"
                    className="max-w-prose whitespace-pre-wrap break-words [overflow-wrap:anywhere]"
                  >
                    {original.sourceEvidence.quote}
                  </blockquote>
                  <ul>
                    {original.sourceEvidence.segments
                      .filter((s) => s.kind === "literal")
                      .map((segment, index) => (
                        <li key={index}>
                          <bdi>
                            {(["page", "sheet", "row", "cell"] as const)
                              .filter((key) => segment[key] !== undefined)
                              .map((key) => `${copy[key]}: ${segment[key]}`)
                              .join(" · ")}
                          </bdi>
                        </li>
                      ))}
                  </ul>
                </div>
              ) : (
                <p>
                  {copy.evidence}: {copy.unknown}
                </p>
              )}
            </li>
          );
        })}
      </ol>
      {canReadCompanies && !("status" in data.state.counterparty) ? (
        <section
          aria-label={copy.counterparty}
          className="space-y-1 border-t border-border-1 pt-2"
        >
          <h4 className="font-medium">{copy.counterparty}</h4>
          <Choice value={data.state.counterparty.choice} copy={copy} />
          {data.state.counterparty.reason ? (
            <p>
              {copy.reason}: <bdi>{data.state.counterparty.reason}</bdi>
            </p>
          ) : null}
        </section>
      ) : (
        <p>{copy.withheld}</p>
      )}
      <section aria-label={copy.proposals} className="space-y-2">
        <h4 className="font-medium">{copy.proposals}</h4>
        {data.proposals
          .filter((p) => p.kind === "product" || canReadCompanies)
          .map((p) => (
            <ProposalValue key={p.id} proposal={p} copy={copy} />
          ))}
      </section>
      <section aria-label={copy.history} className="space-y-1">
        <h4 className="font-medium">{copy.history}</h4>
        {data.history
          .filter(
            (row) =>
              canReadCompanies ||
              (row.target.kind !== "counterparty" &&
                !(
                  "payload" in row.after && row.after.payload.kind === "company"
                )),
          )
          .map((row) => (
            <details
              key={row.revision}
              className="border-t border-border-1 py-1"
            >
              <summary className="cursor-pointer break-words focus-visible:outline-2 focus-visible:outline-accent [overflow-wrap:anywhere]">
                {copy.revision} {row.revision} · {copy.actor}:{" "}
                <bdi>{row.actorId ?? copy.unknown}</bdi> · {copy.time}:{" "}
                <bdi>{row.createdAt}</bdi>
              </summary>
              <div className="grid min-w-0 grid-cols-1 gap-3 py-2 sm:grid-cols-2">
                <section className="min-w-0">
                  <h5 className="font-medium">{copy.before}</h5>
                  <HistoryValue value={row.before} copy={copy} />
                </section>
                <section className="min-w-0">
                  <h5 className="font-medium">{copy.after}</h5>
                  <HistoryValue value={row.after} copy={copy} />
                </section>
              </div>
            </details>
          ))}
      </section>
    </>
  );
}

function RecordPicker({
  kind,
  copy,
  disabled,
  select,
}: {
  kind: "product" | "company";
  copy: Copy;
  disabled: boolean;
  select: (id: string) => void;
}) {
  const [query, setQuery] = useState(""),
    [rows, setRows] = useState<{ id: string; label: string }[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(false);
  const sequence = useRef(0),
    identity = useId();
  useEffect(
    () => () => {
      sequence.current++;
    },
    [],
  );
  async function search() {
    if (busy || disabled) return;
    const seq = ++sequence.current;
    setBusy(true);
    setError(false);
    try {
      const response = await fetch(
        `/api/proxy/${kind === "product" ? "products" : "companies"}?limit=20&offset=0&q=${encodeURIComponent(query)}`,
        { credentials: "include", cache: "no-store" },
      );
      if (!response.ok) throw new Error();
      const body = (await response.json()) as {
        items?: { id: string; defaultName?: string; displayName?: string }[];
      };
      if (seq === sequence.current)
        setRows(
          (body.items ?? []).map((row) => ({
            id: row.id,
            label: row.defaultName ?? row.displayName ?? row.id,
          })),
        );
    } catch {
      if (seq === sequence.current) setError(true);
    } finally {
      if (seq === sequence.current) setBusy(false);
    }
  }
  return (
    <div className="space-y-1">
      <label htmlFor={`${identity}-q`}>
        {kind === "product" ? copy.manual : copy.chooseCompany}
      </label>
      <div className="flex min-w-0 flex-wrap gap-2">
        <input
          id={`${identity}-q`}
          className={`${control} flex-1`}
          value={query}
          maxLength={160}
          disabled={disabled || busy}
          onChange={(event) => setQuery(event.target.value)}
        />
        <Action disabled={disabled || busy} onClick={() => void search()}>
          {copy.search}
        </Action>
      </div>
      {busy ? <p role="status">{copy.loading}</p> : null}
      {error ? <p role="alert">{copy.searchFailed}</p> : null}
      {rows.length ? (
        <select
          aria-label={kind === "product" ? copy.manual : copy.chooseCompany}
          className={`${control} w-full`}
          disabled={disabled}
          value=""
          onChange={(event) => select(event.target.value)}
        >
          <option value="">{copy.choose}</option>
          {rows.map((row) => (
            <option key={row.id} value={row.id}>
              {row.label}
            </option>
          ))}
        </select>
      ) : null}
    </div>
  );
}
function NullableInput({
  name,
  value,
  limit,
  disabled,
  change,
  copy,
  identity,
}: {
  name: keyof Copy;
  value: string | null;
  limit: number;
  disabled: boolean;
  change: (v: string | null) => void;
  copy: Copy;
  identity: string;
}) {
  return (
    <div className="min-w-0 space-y-1">
      <label htmlFor={identity}>{copy[name]}</label>
      <input
        id={identity}
        value={value ?? ""}
        maxLength={limit}
        inputMode={
          name === "quantity" || name === "unitPrice" ? "decimal" : "text"
        }
        className={`${control} w-full`}
        disabled={disabled || value === null}
        onChange={(event) => change(event.target.value)}
      />
      <label className="flex items-center gap-2">
        <input
          type="checkbox"
          aria-label={`${copy.unknown}: ${copy[name]}`}
          checked={value === null}
          disabled={disabled}
          onChange={(event) => change(event.target.checked ? null : "")}
          className="accent-accent focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
        />
        {copy.unknown}
      </label>
    </div>
  );
}
function DraftForm({
  draft,
  data,
  copy,
  disabled,
  update,
  submit,
  discard,
}: {
  draft: ReviewDraft;
  data: ReviewResponse & ReviewDocument;
  copy: Copy;
  disabled: boolean;
  update: (draft: ReviewDraft) => void;
  submit: () => void;
  discard: () => void;
}) {
  const id = useId(),
    heading = useRef<HTMLLegendElement>(null);
  useEffect(() => {
    heading.current?.focus();
  }, [draft.kind]);
  const original =
    draft.kind === "item"
      ? data.original.items.find((i) => i.id === draft.itemId)
      : null;
  const sender = data.original.matching.sender;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        submit();
      }}
      className="space-y-2 border-y border-border-2 py-3"
      aria-label={copy.draft}
    >
      <fieldset disabled={disabled} className="min-w-0 space-y-2">
        <legend
          ref={heading}
          tabIndex={-1}
          className="font-semibold focus-visible:outline-2 focus-visible:outline-accent"
        >
          {copy.draft}
        </legend>
        {draft.kind === "item" ? (
          <>
            <label htmlFor={`${id}-action`}>{copy.edit}</label>
            <select
              id={`${id}-action`}
              value={draft.action}
              className={`${control} w-full`}
              onChange={(e) =>
                update({
                  ...draft,
                  action: e.target.value as "accept" | "reject" | "reopen",
                })
              }
            >
              <option value="accept">{copy.accept}</option>
              <option value="reject">{copy.reject}</option>
              <option value="reopen">{copy.reopen}</option>
            </select>
            {draft.action === "accept" ? (
              <>
                <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                  {(Object.keys(factLimits) as (keyof ReviewFacts)[]).map(
                    (key) => (
                      <NullableInput
                        key={key}
                        name={key}
                        value={draft.facts[key]}
                        limit={factLimits[key]}
                        disabled={disabled}
                        copy={copy}
                        identity={`${id}-${key}`}
                        change={(value) =>
                          update({
                            ...draft,
                            facts: { ...draft.facts, [key]: value },
                          })
                        }
                      />
                    ),
                  )}
                </div>
                <label htmlFor={`${id}-choice`}>{copy.catalog}</label>
                <select
                  id={`${id}-choice`}
                  className={`${control} w-full`}
                  value={
                    draft.productChoice.kind === "catalog"
                      ? draft.productChoice.productId
                      : draft.productChoice.kind === "proposal"
                        ? draft.productChoice.proposalId
                        : ""
                  }
                  onChange={(event) => {
                    const p = data.proposals.find(
                      (p) => p.id === event.target.value,
                    );
                    update({
                      ...draft,
                      productChoice: event.target.value
                        ? p
                          ? { kind: "proposal", proposalId: p.id }
                          : {
                              kind: "catalog",
                              productId: event.target.value,
                              selection: original?.candidates.some(
                                (candidate) =>
                                  candidate.id === event.target.value,
                              )
                                ? "suggestion"
                                : "manual",
                            }
                        : { kind: "unresolved" },
                    });
                  }}
                >
                  <option value="">{copy.unresolved}</option>
                  {draft.productChoice.kind === "catalog" &&
                  !original?.candidates.some(
                    (c) =>
                      c.id ===
                      (draft.productChoice.kind === "catalog"
                        ? draft.productChoice.productId
                        : null),
                  ) ? (
                    <option value={draft.productChoice.productId}>
                      {copy.catalog}: {draft.productChoice.productId}
                    </option>
                  ) : null}
                  {original?.candidates.map((c) => (
                    <option key={c.id} value={c.id}>
                      {c.defaultName} · {c.internalCode ?? c.id}
                    </option>
                  ))}
                  {data.proposals
                    .filter(
                      (p) =>
                        p.itemId === draft.itemId && p.status === "proposed",
                    )
                    .map((p) => (
                      <option key={p.id} value={p.id}>
                        {copy.proposal}:{" "}
                        {"name" in p.payload.value
                          ? p.payload.value.name
                          : p.id}
                      </option>
                    ))}
                </select>
                <RecordPicker
                  key={`${draft.itemId}-product`}
                  kind="product"
                  copy={copy}
                  disabled={disabled}
                  select={(productId) =>
                    update({
                      ...draft,
                      productChoice: {
                        kind: "catalog",
                        productId,
                        selection: "manual",
                      },
                    })
                  }
                />
              </>
            ) : null}
          </>
        ) : draft.kind === "counterparty" ? (
          <>
            <label htmlFor={`${id}-sender`}>{copy.counterparty}</label>
            <select
              id={`${id}-sender`}
              className={`${control} w-full`}
              value={
                draft.choice.kind === "company"
                  ? `${draft.choice.companyId}:${draft.choice.contactId ?? ""}`
                  : draft.choice.kind === "proposal"
                    ? draft.choice.proposalId
                    : ""
              }
              onChange={(e) => {
                const candidate = sender.candidates?.find(
                  (c) =>
                    `${c.companyId}:${c.contactId ?? ""}` === e.target.value,
                );
                update({
                  ...draft,
                  choice: candidate
                    ? {
                        kind: "company",
                        companyId: candidate.companyId,
                        contactId: candidate.contactId,
                        selection: "suggestion",
                      }
                    : e.target.value
                      ? data.proposals.some((p) => p.id === e.target.value)
                        ? { kind: "proposal", proposalId: e.target.value }
                        : {
                            kind: "company",
                            companyId: e.target.value.split(":")[0]!,
                            contactId: e.target.value.split(":")[1] || null,
                            selection: "manual",
                          }
                      : { kind: "unresolved" },
                });
              }}
            >
              <option value="">{copy.unresolved}</option>
              {draft.choice.kind === "company" &&
              !sender.candidates?.some(
                (c) =>
                  draft.choice.kind === "company" &&
                  c.companyId === draft.choice.companyId &&
                  c.contactId === draft.choice.contactId,
              ) ? (
                <option
                  value={`${draft.choice.companyId}:${draft.choice.contactId ?? ""}`}
                >
                  {draft.choice.companyId}
                </option>
              ) : null}
              {sender.candidates?.map((c) => (
                <option
                  key={`${c.companyId}:${c.contactId}`}
                  value={`${c.companyId}:${c.contactId ?? ""}`}
                >
                  {c.companyDisplayName}
                  {c.contactName ? ` · ${c.contactName}` : ""}
                </option>
              ))}
              {data.proposals
                .filter((p) => p.kind === "company")
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {copy.proposal}: {p.id}
                  </option>
                ))}
            </select>
            <RecordPicker
              kind="company"
              copy={copy}
              disabled={disabled}
              select={(companyId) =>
                update({
                  ...draft,
                  choice: {
                    kind: "company",
                    companyId,
                    contactId: null,
                    selection: "manual",
                  },
                })
              }
            />
          </>
        ) : (
          <>
            <p>
              {copy.proposal} ·{" "}
              {draft.payload.kind === "product" ? copy.product : copy.company}
              {draft.proposalId ? (
                <>
                  {" "}
                  · <bdi>{draft.proposalId}</bdi>
                </>
              ) : null}
            </p>
            {draft.action !== "withdraw" ? (
              <div className="grid min-w-0 grid-cols-1 gap-3 sm:grid-cols-2">
                {Object.entries(draft.payload.value).map(([key, value]) =>
                  key === "name" || key === "displayName" ? (
                    <div key={key} className="min-w-0">
                      <label htmlFor={`${id}-${key}`}>{copy[key]}</label>
                      <input
                        id={`${id}-${key}`}
                        required
                        maxLength={500}
                        className={`${control} w-full`}
                        value={value ?? ""}
                        onChange={(event) =>
                          update({
                            ...draft,
                            payload: {
                              ...draft.payload,
                              value: {
                                ...draft.payload.value,
                                [key]: event.target.value,
                              },
                            } as ProposalPayload,
                          })
                        }
                      />
                    </div>
                  ) : (
                    <NullableInput
                      key={key}
                      identity={`${id}-${key}`}
                      name={key as keyof Copy}
                      value={value}
                      limit={
                        key === "senderEmail"
                          ? 254
                          : key === "senderDomain"
                            ? 253
                            : factLimits[key as keyof ReviewFacts]
                      }
                      copy={copy}
                      disabled={disabled}
                      change={(value) =>
                        update({
                          ...draft,
                          payload: {
                            ...draft.payload,
                            value: { ...draft.payload.value, [key]: value },
                          } as ProposalPayload,
                        })
                      }
                    />
                  ),
                )}
              </div>
            ) : (
              <p>{copy.withdraw}</p>
            )}
          </>
        )}
        <label htmlFor={`${id}-reason`}>{copy.reason}</label>
        <textarea
          id={`${id}-reason`}
          rows={2}
          maxLength={1000}
          className={`${control} w-full resize-y`}
          value={draft.reason}
          onChange={(event) => update({ ...draft, reason: event.target.value })}
        />
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <button
          type="submit"
          disabled={disabled}
          className={`${controlBase} border-transparent bg-accent-hover font-medium text-text-inverse hover:brightness-95`}
        >
          {copy.save}
        </button>
        <Action disabled={disabled} onClick={discard}>
          {copy.discard}
        </Action>
      </div>
    </form>
  );
}

export function EmailExtractionReview({
  endpoint,
  active,
  generation,
  copy,
  canReview,
  canReadCompanies,
  senderText,
}: {
  endpoint: string;
  active: boolean;
  generation?: number;
  copy: Copy;
  canReview: boolean;
  canReadCompanies: boolean;
  senderText?: string | null;
}) {
  const [state, setState] = useState<ReviewSessionState>({
    data: null,
    draft: null,
    busy: false,
    error: null,
    conflict: null,
    pending: null,
    recovery: null,
    saved: false,
  });
  const session = useRef<ReviewSession | null>(null),
    [senderHash, setSenderHash] = useState<string>();
  const selectorId = useId();
  if (!session.current)
    session.current = new ReviewSession(`${endpoint}/review`, setState);
  const controller = session.current;
  useEffect(() => {
    controller.setCompanyPermission(canReadCompanies);
  }, [controller, canReadCompanies]);
  useEffect(() => {
    if (active) void controller.activate();
    else controller.suspend();
    return () => controller.suspend();
  }, [controller, active, generation]);
  useEffect(() => {
    let current = true;
    setSenderHash(undefined);
    if (canReadCompanies)
      void hashSender(senderText)
        .then((hash) => {
          if (current) setSenderHash(hash);
        })
        .catch(() => {});
    return () => {
      current = false;
    };
  }, [senderText, canReadCompanies]);
  if (!active) return null;
  const data = state.data,
    document = hasReview(data) ? data : null;
  const writable =
    !!document &&
    canReview &&
    document.eligibility.canReview &&
    !document.historical;
  const blocked = state.busy || !!state.pending || !!state.conflict;
  const companyVisible =
    canReadCompanies &&
    !!document &&
    !("status" in document.state.counterparty);
  const visibleDraft =
    state.draft && (!isCompanyDraft(state.draft) || companyVisible)
      ? state.draft
      : null;
  function itemDraft(item: ItemState): ReviewDraft {
    return {
      kind: "item",
      itemId: item.itemId,
      action: "accept",
      facts: { ...item.facts },
      productChoice:
        item.productChoice.kind === "unavailable"
          ? { kind: "unresolved" }
          : item.productChoice,
      reason: item.reason ?? "",
    };
  }
  function propose(item: OriginalItem | null) {
    controller.edit({
      kind: "proposal",
      action: "create",
      itemId: item?.id ?? null,
      payload: item
        ? {
            kind: "product",
            value: {
              name: item.description || item.rawText,
              sku: item.sku,
              mpn: item.mpn,
              brand: item.brand,
              description: item.description,
              unit: item.unit,
            },
          }
        : {
            kind: "company",
            value: { displayName: "", senderEmail: null, senderDomain: null },
          },
      reason: "",
    });
  }
  function proposalDraft(p: ReviewProposal, action: "edit" | "withdraw") {
    controller.edit({
      kind: "proposal",
      action,
      itemId: p.itemId,
      proposalId: p.id,
      payload: structuredClone(p.payload),
      reason: "",
    });
  }
  return (
    <section
      aria-label={copy.heading}
      className="min-w-0 space-y-2 border-t border-border-2 pt-3 text-[12px] text-text-1 [overflow-wrap:anywhere]"
      aria-busy={state.busy}
    >
      <h3 className="text-[13px] font-semibold">{copy.heading}</h3>
      <p className="max-w-prose text-text-2">{copy.intent}</p>
      {state.busy ? <p role="status">{copy.loading}</p> : null}
      {state.error ? (
        <p role="alert">
          {state.error === "load"
            ? copy.loadFailed
            : state.error === "invalid"
              ? copy.invalid
              : copy.saveFailed}
        </p>
      ) : null}
      {state.saved ? <p role="status">{copy.saved}</p> : null}
      {state.conflict ? (
        <p role="alert">
          {state.conflict === "revision"
            ? copy.revisionChanged
            : copy.sourceChanged}
        </p>
      ) : null}
      {state.pending && !state.busy ? (
        <section aria-label={copy.operation} className="space-y-2">
          <p role="status">{copy.uncertain}</p>
          <p>
            {copy.operation}: <bdi>{state.pending.command.operationId}</bdi>
          </p>
          <p>
            {state.recovery?.status === "not_observed"
              ? copy.notObserved
              : copy.recoveryUnknown}
          </p>
          <div className="flex flex-wrap gap-2">
            <Action
              disabled={state.busy}
              onClick={() => void controller.load()}
            >
              {copy.recover}
            </Action>
            {state.recovery?.status === "not_observed" &&
            (!("expectedSenderHash" in state.pending.command) ||
              companyVisible) ? (
              <Action
                disabled={state.busy || !canReview}
                onClick={() => void controller.retryExact()}
              >
                {copy.retryExact}
              </Action>
            ) : null}
          </div>
        </section>
      ) : null}
      {state.recovery?.status === "committed" ? (
        <p role="status">
          {copy.committed} · {copy.operation}:{" "}
          <bdi>{state.recovery.operationId}</bdi> · {copy.generation}{" "}
          {state.recovery.generation}
          {state.recovery.historical ? ` · ${copy.historical}` : ""}
        </p>
      ) : null}
      {data ? (
        <div className="flex min-w-0 flex-wrap items-end gap-2">
          <label className="min-w-0 space-y-1" htmlFor={selectorId}>
            <span className="block">{copy.generation}</span>
            <select
              id={selectorId}
              aria-label={copy.generation}
              className={`${control} max-w-full`}
              value={document?.generation ?? "current"}
              disabled={state.busy}
              onChange={(event) =>
                void controller.load(
                  event.target.value === "current"
                    ? {}
                    : { generation: Number(event.target.value) },
                )
              }
            >
              <option value="current">
                {copy.current} ({data.currentGeneration})
              </option>
              {data.generations.map((g) => (
                <option key={g.generation} value={g.generation}>
                  {g.generation} ·{" "}
                  {g.historical ? copy.historical : copy.current} ·{" "}
                  {copy.revision} {g.revision}
                </option>
              ))}
            </select>
          </label>
          <Action disabled={state.busy} onClick={() => void controller.load()}>
            {copy.returnCurrent}
          </Action>
          {data.nextGenerationCursor !== null ? (
            <Action
              disabled={state.busy}
              onClick={() =>
                void controller.load({
                  ...(document ? { generation: document.generation } : {}),
                  beforeGeneration: data.nextGenerationCursor!,
                })
              }
            >
              {copy.olderGenerations}
            </Action>
          ) : null}
        </div>
      ) : null}
      {document ? (
        <ReviewEvidence
          data={document}
          copy={copy}
          canReadCompanies={canReadCompanies}
        />
      ) : data ? (
        <>
          <p>{copy.unavailable}</p>
          {data.status === "legacy" ? <p>{copy.legacy}</p> : null}
        </>
      ) : null}
      {document && !writable ? (
        <p>
          {document.historical
            ? copy.historical
            : document.eligibility.sourceFresh === false
              ? copy.sourceChanged
              : copy.readOnly}
        </p>
      ) : null}
      {writable && document ? (
        <div className="space-y-2">
          <ul className="space-y-2">
            {document.state.items.map((item) => (
              <li
                key={item.itemId}
                className="flex min-w-0 flex-wrap items-center gap-2"
              >
                <span className="min-w-0 flex-1 break-words">
                  <bdi>
                    {document.original.items.find((i) => i.id === item.itemId)
                      ?.rawText ?? item.itemId}
                  </bdi>
                </span>
                <Action
                  disabled={blocked}
                  onClick={() => controller.edit(itemDraft(item))}
                >
                  {copy.edit}
                </Action>
                {!document.proposals.some(
                  (p) => p.itemId === item.itemId && p.status === "proposed",
                ) ? (
                  <Action
                    disabled={blocked}
                    onClick={() =>
                      propose(
                        document.original.items.find(
                          (i) => i.id === item.itemId,
                        )!,
                      )
                    }
                  >
                    {copy.createProposal}
                  </Action>
                ) : null}
              </li>
            ))}
          </ul>
          {companyVisible ? (
            <div className="flex flex-wrap gap-2">
              <Action
                disabled={blocked || !senderHash}
                onClick={() => {
                  const c = document.state.counterparty;
                  if (!("status" in c))
                    controller.edit({
                      kind: "counterparty",
                      choice: c.choice,
                      reason: c.reason ?? "",
                    });
                }}
              >
                {copy.counterparty}
              </Action>
              {!document.proposals.some(
                (p) => p.kind === "company" && p.status === "proposed",
              ) ? (
                <Action
                  disabled={blocked || !senderHash}
                  onClick={() => propose(null)}
                >
                  {copy.createProposal} · {copy.company}
                </Action>
              ) : null}
            </div>
          ) : null}
          {document.proposals
            .filter((p) => p.kind === "product" || companyVisible)
            .map((p) => (
              <div key={p.id} className="flex flex-wrap items-center gap-2">
                <bdi className="break-all">{p.id}</bdi>
                <Action
                  disabled={blocked}
                  onClick={() => proposalDraft(p, "edit")}
                >
                  {copy.editProposal}
                </Action>
                <Action
                  disabled={blocked}
                  onClick={() => proposalDraft(p, "withdraw")}
                >
                  {copy.withdraw}
                </Action>
              </div>
            ))}
        </div>
      ) : null}
      {document && visibleDraft ? (
        <DraftForm
          key={
            visibleDraft.kind === "item"
              ? visibleDraft.itemId
              : visibleDraft.kind === "proposal"
                ? (visibleDraft.proposalId ?? visibleDraft.itemId ?? "company")
                : "sender"
          }
          draft={visibleDraft}
          data={document}
          copy={copy}
          disabled={!writable || blocked}
          update={(draft) => controller.edit(draft)}
          submit={() => void controller.save(senderHash)}
          discard={() => controller.edit(null)}
        />
      ) : visibleDraft ? (
        <section aria-label={copy.draft}>
          <h4>{copy.draft}</h4>
          {visibleDraft.kind === "item" ? (
            <Facts facts={visibleDraft.facts} copy={copy} />
          ) : (
            <p>{visibleDraft.reason}</p>
          )}
        </section>
      ) : null}
      {state.conflict && !state.pending && visibleDraft ? (
        <div className="flex flex-wrap gap-2">
          {state.conflict === "revision" ? (
            <Action
              disabled={state.busy || !writable || state.error === "load"}
              onClick={() => void controller.save(senderHash, true)}
            >
              {copy.reapply}
            </Action>
          ) : null}
          <Action disabled={state.busy} onClick={() => controller.edit(null)}>
            {copy.discard}
          </Action>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Action
          disabled={state.busy}
          onClick={() =>
            void controller.load(
              document ? { generation: document.generation } : {},
            )
          }
        >
          {copy.reload}
        </Action>
        {document?.nextHistoryCursor !== null &&
        document?.nextHistoryCursor !== undefined ? (
          <Action
            disabled={state.busy}
            onClick={() =>
              void controller.load({
                generation: document.generation,
                beforeRevision: document.nextHistoryCursor!,
              })
            }
          >
            {copy.olderHistory}
          </Action>
        ) : null}
      </div>
      {document ? <EmailExtractionActionsPanel key={endpoint} endpoint={endpoint} review={document} blocked={!writable || blocked} senderHash={senderHash} /> : null}
    </section>
  );
}
