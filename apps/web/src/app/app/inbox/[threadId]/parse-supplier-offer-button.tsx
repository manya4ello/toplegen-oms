"use client";

import { SupplierPriceScheduleEditor } from "@/components/supplier-price-schedule";
import { DirectoryField, DeliveryTermsField } from '@/components/directory-field';

import Link from "next/link";
import { createPortal } from "react-dom";
import { useEffect, useMemo, useRef, useState } from "react";
import { Button } from "@/components/button";
import { AutocompleteSelect } from "@/components/autocomplete-select";
import type {
  CorrectSupplierOfferRevisionRequest,
  ReviewSupplierOfferRevisionResult,
  SupplierOfferContextResult,
  SupplierOfferInquiryCandidate,
  SupplierOfferParse,
  SupplierOfferRevision,
} from "@/lib/domain";
import type { Dict, Locale } from "@/lib/i18n";
import {
  operationIdentity,
  parseHistoryResponse,
  prepareCorrectionForSubmission,
  revisionToCorrection,
  dateInputValue,
  isStaleRevisionConflict,
  structuredErrorCode,
  productOptionsResponse,
  productOptionFromWorkspace,
  validateCorrection,
  type ReviewIssue,
} from "./supplier-offer-review-model";

type Copy = Dict["pages"]["inbox"]["supplierOfferReview"];
export type SupplierOfferReviewCopy = Copy;
export const ALTERNATIVE_PRODUCT_SEARCH_ENDPOINT =
  "/api/proxy/products?limit=50&offset=0";

function createKey() {
  return typeof crypto !== "undefined" && "randomUUID" in crypto
    ? crypto.randomUUID()
    : `offer-review-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

class HttpError extends Error {
  constructor(
    public readonly status: number,
    public readonly payload: unknown,
  ) {
    super(String(status));
  }
}

async function jsonRequest<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, { credentials: "include", ...init });
  if (!response.ok) {
    const payload = (await response.json().catch(() => null)) as unknown;
    throw new HttpError(response.status, payload);
  }
  return (await response.json()) as T;
}

function issueLabel(issue: ReviewIssue, copy: Copy) {
  const labels: Record<ReviewIssue["code"], string> = {
    UNRESOLVED: copy.issueUnresolved,
    MAPPING_REQUIRED: copy.issueMapping,
    DUPLICATE_MAPPING: copy.issueDuplicate,
    INVALID_PRICE: copy.issuePrice,
    INVALID_QUANTITY: copy.issueQuantity,
    INVALID_DATE: copy.issueDate,
    INVALID_ALTERNATIVE_PRODUCT: copy.issueAlternativeProduct,
    MISSING_RESPONSE: copy.issueMissing,
  };
  return labels[issue.code];
}

function domainConflictLabel(code: string | null, copy: Copy) {
  if (code === "SUPPLIER_OFFER_FX_UNAVAILABLE") return copy.fxUnavailable;
  if (code === "SUPPLIER_RESPONSE_OPERATION_IN_PROGRESS")
    return copy.operationInProgress;
  if (code === "SUPPLIER_OFFER_LEAD_TIME_REQUIRED")
    return copy.leadTimeRequired;
  return copy.conflictError;
}

const inputClass =
  "h-8 w-full rounded-md border border-border-1 bg-surface px-2.5 text-xs text-text-1 outline-none focus:ring-2 focus:ring-[var(--accent-border)] disabled:opacity-60";

export function ParseSupplierOfferButton({
  threadId,
  copy,
  locale,
  compact = false,
}: {
  threadId: string;
  copy: Copy;
  locale: Locale;
  compact?: boolean;
}) {
  const [mounted, setMounted] = useState(false);
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [context, setContext] = useState<SupplierOfferContextResult | null>(null);
  const [inquiryId, setInquiryId] = useState("");
  const [revision, setRevision] = useState<SupplierOfferRevision | null>(null);
  const [form, setForm] = useState<CorrectSupplierOfferRevisionRequest | null>(null);
  const [issues, setIssues] = useState<ReviewIssue[]>([]);
  const [busy, setBusy] = useState<"parse" | "save" | "review" | null>(null);
  const [error, setError] = useState<"load" | "parse" | "save" | "review" | "stale" | "domain" | null>(null);
  const [domainErrorCode, setDomainErrorCode] = useState<string | null>(null);
  const [parseRetryNonce, setParseRetryNonce] = useState(0);
  const [persistedParseFailure, setPersistedParseFailure] = useState(false);
  const [reviewed, setReviewed] = useState<ReviewSupplierOfferRevisionResult | null>(null);
  const operationRef = useRef<{ fingerprint: string; key: string } | null>(null);
  const openerRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDivElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const successRef = useRef<HTMLDivElement>(null);

  useEffect(() => setMounted(true), []);
  useEffect(() => {
    if (error || issues.length) errorRef.current?.focus();
  }, [error, issues]);
  useEffect(() => {
    if (reviewed) successRef.current?.focus();
  }, [reviewed]);
  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape" && !busy) close();
      if (event.key !== "Tab") return;
      const nodes = dialogRef.current?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex="0"]',
      );
      if (!nodes?.length) return;
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault(); last?.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault(); first?.focus();
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [open, busy]);

  async function loadContext() {
    setLoading(true); setError(null); setDomainErrorCode(null);
    try {
      const [nextContext, historyPayload] = await Promise.all([
        jsonRequest<SupplierOfferContextResult>(`/api/proxy/inbox/threads/${encodeURIComponent(threadId)}/supplier-offer-context`),
        jsonRequest<unknown>(`/api/proxy/inbox/threads/${encodeURIComponent(threadId)}/supplier-offer-parses`),
      ]);
      nextContext.parseHistory = parseHistoryResponse(historyPayload);
      setContext(nextContext);
      if (nextContext.inquiryCandidates.length === 1) setInquiryId(nextContext.inquiryCandidates[0]!.id);
    } catch { setError("load"); }
    finally { setLoading(false); }
  }

  function launch() { setOpen(true); void loadContext(); }
  function close() { setOpen(false); openerRef.current?.focus(); }

  function activateParse(parse: SupplierOfferParse) {
    if (parse.latestRevision) {
      setRevision(parse.latestRevision);
      setForm(revisionToCorrection(parse.latestRevision));
      setInquiryId(parse.inquiryId);
      setIssues([]); setError(null); setReviewed(null);
      setPersistedParseFailure(false);
    }
  }

  function operation(action: string, payload: unknown) {
    operationRef.current = operationIdentity(operationRef.current, action, payload, createKey);
    return operationRef.current.key;
  }

  async function parseEmail(retryNonce = parseRetryNonce) {
    if (!inquiryId) return;
    const payload = { inquiryId };
    setBusy("parse"); setError(null); setDomainErrorCode(null);
    try {
      const parsed = await jsonRequest<SupplierOfferParse>(
        `/api/proxy/inbox/threads/${encodeURIComponent(threadId)}/supplier-offer-parses`,
        { method: "POST", headers: { "Content-Type": "application/json", "Idempotency-Key": operation("parse", { ...payload, retryNonce }) }, body: JSON.stringify(payload) },
      );
      activateParse(parsed);
      setContext((current) => current ? { ...current, parseHistory: [parsed, ...current.parseHistory.filter((item) => item.id !== parsed.id)] } : current);
      if (parsed.parseStatus === "failed" || !parsed.latestRevision) {
        setPersistedParseFailure(true);
        setError("parse");
      } else {
        setPersistedParseFailure(false);
      }
    } catch { setPersistedParseFailure(false); setError("parse"); }
    finally { setBusy(null); }
  }

  function retryParse() {
    const nextNonce = persistedParseFailure ? parseRetryNonce + 1 : parseRetryNonce;
    if (persistedParseFailure) setParseRetryNonce(nextNonce);
    void parseEmail(nextNonce);
  }

  const inquiry = context?.inquiryCandidates.find((item) => item.id === inquiryId) ?? null;

  async function reloadLatestRevision() {
    try {
      const payload = await jsonRequest<unknown>(`/api/proxy/inbox/threads/${encodeURIComponent(threadId)}/supplier-offer-parses`);
      const history = parseHistoryResponse(payload);
      setContext((current) => current ? { ...current, parseHistory: history } : current);
      const latest = history
        .filter((item) => item.inquiryId === inquiryId && item.latestRevision)
        .sort((left, right) => (right.latestRevision?.version ?? 0) - (left.latestRevision?.version ?? 0))[0];
      if (!latest) return false;
      activateParse(latest);
      return true;
    } catch {
      return false;
    }
  }

  async function saveCorrection() {
    if (!form || !revision || !inquiry) return;
    const prepared = prepareCorrectionForSubmission(form);
    const nextIssues = validateCorrection(prepared, inquiry);
    setIssues(nextIssues);
    if (nextIssues.length) return;
    setBusy("save"); setError(null); setDomainErrorCode(null);
    try {
      const saved = await jsonRequest<SupplierOfferRevision>(
        `/api/proxy/supplier-offer-revisions/${encodeURIComponent(revision.id)}`,
        { method: "PATCH", headers: { "Content-Type": "application/json", "Idempotency-Key": operation("save", prepared) }, body: JSON.stringify(prepared) },
      );
      setRevision(saved); setForm(revisionToCorrection(saved)); setIssues([]);
    } catch (caught) {
      if (caught instanceof HttpError && isStaleRevisionConflict(caught.status, caught.payload) && await reloadLatestRevision()) setError("stale");
      else if (caught instanceof HttpError && caught.status === 409) {
        setDomainErrorCode(structuredErrorCode(caught.payload)); setError("domain");
      } else setError("save");
    }
    finally { setBusy(null); }
  }

  async function approve() {
    if (!revision || revision.kind !== "manual_correction") return;
    setBusy("review"); setError(null); setDomainErrorCode(null);
    try {
      const result = await jsonRequest<ReviewSupplierOfferRevisionResult>(
        `/api/proxy/supplier-offer-revisions/${encodeURIComponent(revision.id)}/review`,
        { method: "POST", headers: { "Idempotency-Key": operation("review", { revisionId: revision.id, version: revision.version }) } },
      );
      setReviewed(result);
    } catch (caught) {
      if (caught instanceof HttpError && isStaleRevisionConflict(caught.status, caught.payload) && await reloadLatestRevision()) setError("stale");
      else if (caught instanceof HttpError && caught.status === 409) {
        setDomainErrorCode(structuredErrorCode(caught.payload)); setError("domain");
      } else setError("review");
    }
    finally { setBusy(null); }
  }

  function updateHeader<K extends keyof CorrectSupplierOfferRevisionRequest>(key: K, value: CorrectSupplierOfferRevisionRequest[K]) {
    setForm((current) => current ? { ...current, [key]: value } : current);
    setIssues([]);
  }
  function updateLine(index: number, key: string, value: unknown) {
    setForm((current) => current ? { ...current, lines: current.lines.map((line, lineIndex) => lineIndex === index ? { ...line, [key]: value } : line) } : current);
    setIssues([]);
  }

  const currentHistory = useMemo(
    () => context?.parseHistory.filter((item) => !inquiryId || item.inquiryId === inquiryId) ?? [],
    [context, inquiryId],
  );
  const formatDate = (value: string) => new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(value));

  return (
    <>
      <button ref={openerRef} type="button" onClick={launch} className={compact ? "rounded-md border border-border-1 bg-surface px-2.5 py-1.5 text-xs font-medium text-text-1" : "w-full rounded-md border border-violet-300 bg-surface px-3 py-2 text-xs font-medium text-violet-700"}>
        {copy.launcher}
      </button>
      {mounted && open ? createPortal(
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/50 p-2 sm:p-4" role="dialog" aria-modal="true" aria-labelledby="supplier-offer-review-title">
          <div ref={dialogRef} className="card-surface flex max-h-[96vh] w-full max-w-[1480px] flex-col overflow-hidden rounded-lg border border-border-1 shadow-2xl">
            <header className="flex items-start justify-between gap-4 border-b border-border-1 px-4 py-3 sm:px-5">
              <div><p className="text-xs text-text-3">{context?.thread.companyName}</p><h2 id="supplier-offer-review-title" className="text-lg font-semibold text-text-1">{copy.dialogTitle}</h2></div>
              <button ref={closeRef} type="button" onClick={close} disabled={busy !== null} className="h-8 rounded-md border border-border-1 bg-surface px-3 text-xs font-medium text-text-1 disabled:opacity-50">{copy.close}</button>
            </header>
            <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-5">
              {loading ? <p aria-live="polite" className="text-sm text-text-2">{copy.loading}</p> : null}
              {(error || issues.length > 0) ? (
                <div ref={errorRef} role="alert" tabIndex={-1} className="mb-4 rounded-md border border-red-300 bg-red-50 p-3 text-sm text-red-900 outline-none focus:ring-2 focus:ring-red-500 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">
                  <p className="font-medium">{issues.length ? copy.validationTitle : error === "load" ? copy.loadError : error === "parse" ? copy.parseError : error === "save" ? copy.saveError : error === "stale" ? copy.staleReloaded : error === "domain" ? domainConflictLabel(domainErrorCode, copy) : copy.reviewError}</p>
                  {issues.length ? <ul className="mt-2 list-disc ps-5">{issues.map((issue, index) => <li key={`${issue.path}-${index}`}>{issueLabel(issue, copy)}</li>)}</ul> : null}
                  {error === "load" ? <Button size="sm" className="mt-3" onClick={() => void loadContext()}>{copy.retry}</Button> : error === "parse" ? <Button size="sm" className="mt-3" onClick={retryParse} disabled={busy !== null}>{copy.retry}</Button> : null}
                </div>
              ) : null}
              {reviewed ? <Success result={reviewed} copy={copy} focusRef={successRef} /> : context ? (
                <div className="grid gap-5">
                  <section className="rounded-md border border-border-1 bg-surface-2 p-3">
                    <label className="text-xs font-medium text-text-2">{copy.inquiry}<select className={`${inputClass} mt-1`} value={inquiryId} onChange={(event) => { setInquiryId(event.target.value); setRevision(null); setForm(null); setError(null); setPersistedParseFailure(false); setParseRetryNonce(0); }}><option value="">{copy.selectInquiry}</option>{context.inquiryCandidates.map((item) => <option key={item.id} value={item.id}>{item.inquiryNo} · {item.lines.length}</option>)}</select></label>
                    <p className="mt-1 text-xs text-text-3">{context.inquiryCandidates.length ? copy.chooseInquiry : copy.noInquiries}</p>
                    <Button className="mt-3" variant="primary" onClick={error === "parse" ? retryParse : () => void parseEmail()} disabled={!inquiryId || busy !== null}>{busy === "parse" ? copy.parsing : error === "parse" ? copy.retry : copy.parse}</Button>
                    <div className="mt-3"><p className="text-xs font-semibold text-text-2">{copy.history}</p>{currentHistory.length ? <div className="mt-1 flex flex-wrap gap-2">{currentHistory.map((item) => <button key={item.id} type="button" onClick={() => activateParse(item)} disabled={!item.latestRevision} className="rounded-md border border-border-1 bg-surface px-2 py-1 text-start text-xs text-text-2 disabled:opacity-50"><span className="font-medium">{item.latestRevision ? `${copy.version} ${item.latestRevision.version}` : copy.failed}</span><span className="ms-2 text-text-3">{formatDate(item.createdAt)}</span></button>)}</div> : <p className="mt-1 text-xs text-text-3">{copy.noHistory}</p>}</div>
                  </section>
                  {form && revision && inquiry ? <ReviewWorkspace context={context} inquiry={inquiry} revision={revision} form={form} copy={copy} locale={locale} busy={busy} updateHeader={updateHeader} updateLine={updateLine} save={() => void saveCorrection()} approve={() => void approve()} /> : null}
                </div>
              ) : null}
            </div>
          </div>
        </div>, document.body) : null}
    </>
  );
}

export function ReviewWorkspace({ context, inquiry, revision, form, copy, locale, busy, updateHeader, updateLine, save, approve }: {
  context: SupplierOfferContextResult; inquiry: SupplierOfferInquiryCandidate; revision: SupplierOfferRevision; form: CorrectSupplierOfferRevisionRequest; copy: Copy; locale: Locale; busy: "parse" | "save" | "review" | null;
  updateHeader: <K extends keyof CorrectSupplierOfferRevisionRequest>(key: K, value: CorrectSupplierOfferRevisionRequest[K]) => void; updateLine: (index: number, key: string, value: unknown) => void; save: () => void; approve: () => void;
}) {
  const hasUnsavedChanges = JSON.stringify(form) !== JSON.stringify(revisionToCorrection(revision));
  return <div className="grid gap-4 xl:grid-cols-[minmax(280px,0.72fr)_minmax(0,1.28fr)]">
    <aside className="min-w-0 rounded-md border border-border-1 bg-surface-2 p-3 xl:sticky xl:top-0 xl:max-h-[70vh] xl:overflow-y-auto"><h3 className="text-sm font-semibold text-text-1">{copy.sourceEvidence}</h3><p className="mt-1 text-xs text-text-3">{copy.evidenceHint}</p><div className="mt-3 grid gap-3">{context.sourcePreview.length ? context.sourcePreview.map((source) => <article key={source.messageId} className="rounded-md border border-border-1 bg-surface p-3"><div className="flex flex-wrap justify-between gap-2 text-xs text-text-3"><span>{source.senderText}</span><time>{new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short" }).format(new Date(source.receivedAt))}</time></div><pre className="mt-2 whitespace-pre-wrap font-sans text-xs leading-5 text-text-1">{source.bodyText}</pre></article>) : <p className="text-xs text-text-3">{copy.evidenceEmpty}</p>}</div></aside>
    <section className="min-w-0"><div className="flex flex-wrap items-baseline justify-between gap-2"><h3 className="text-sm font-semibold text-text-1">{copy.extractedData}</h3><span className="text-xs text-text-3">{copy.version} {revision.version}</span></div>
      <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">{([ ["supplierReference", copy.supplierReference], ["currencyCode", copy.currency], ["validUntil", copy.validUntil], ["leadTimeDays", copy.leadTime], ["paymentTerms", copy.paymentTerms], ["incoterm", copy.incoterm] ] as const).map(([key,label]) => <label key={key} className="text-xs font-medium text-text-2">{label}{key === 'currencyCode' ? <DirectoryField kind="currency" documentary label={label} value={form.currencyCode ?? ''} onChange={value => updateHeader(key, value || null)} /> : key === 'incoterm' ? <DeliveryTermsField documentary label={label} value={form.incoterm ?? ''} onChange={value => updateHeader(key, value || null)} /> : <input type={key === "validUntil" ? "date" : key === "leadTimeDays" ? "number" : "text"} className={`${inputClass} mt-1`} value={key === "validUntil" ? dateInputValue(form.validUntil) : form[key] ?? ""} onChange={(e) => updateHeader(key, key === "leadTimeDays" ? (e.target.value ? Number(e.target.value) : null) : e.target.value || null)} />}</label>)}</div>
      <label className="mt-3 block text-xs font-medium text-text-2">{copy.notes}<textarea className="mt-1 min-h-16 w-full rounded-md border border-border-1 bg-surface p-2 text-xs text-text-1" value={form.notes ?? ""} onChange={(e) => updateHeader("notes", e.target.value || null)} /></label>
      <div className="mt-4 grid gap-3">{form.lines.map((line,index) => <fieldset key={`${revision.id}-${index}`} className="rounded-md border border-border-1 p-3"><legend className="px-1 text-xs font-semibold text-text-1">{copy.line} {index + 1}</legend><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4"><Field label={copy.mapping}><select className={inputClass} value={line.inquiryLineId ?? ""} onChange={(e) => updateLine(index,"inquiryLineId",e.target.value || null)}><option value="">—</option>{inquiry.lines.map((item) => <option key={item.id} value={item.id}>#{item.lineNo} {item.requestedText} · {item.quantity} {item.uom}</option>)}</select></Field><Field label={copy.disposition}><select className={inputClass} value={line.disposition} onChange={(e) => updateLine(index,"disposition",e.target.value)}><option value="unresolved">{copy.unresolved}</option><option value="quoted">{copy.quoted}</option><option value="no_bid">{copy.noBid}</option></select></Field><Field label={copy.description}><input className={inputClass} value={line.description ?? ""} onChange={(e) => updateLine(index,"description",e.target.value)} /></Field><Field label={copy.supplierCode}><input className={inputClass} value={line.supplierProductCode ?? ""} onChange={(e) => updateLine(index,"supplierProductCode",e.target.value || null)} /></Field>{line.disposition === "quoted" ? <><Field label={copy.quantity}><input className={inputClass} inputMode="decimal" value={line.quotedQty ?? ""} onChange={(e) => updateLine(index,"quotedQty",e.target.value)} /></Field><Field label={copy.uom}><DirectoryField kind="unit" value={line.uom ?? ""} onChange={next => updateLine(index,"uom",next)} documentary /></Field>{!line.priceSchedule && <Field label={copy.unitPrice}><input className={inputClass} inputMode="decimal" value={line.unitPrice ?? ""} onChange={(e) => updateLine(index,"unitPrice",e.target.value)} /></Field>}<SupplierPriceScheduleEditor unconfirmedTiers={revision.lines[index]?.unconfirmedTiers} value={line.priceSchedule} firstPrice={String(line.unitPrice ?? "")} onChange={next => updateLine(index,"priceSchedule",next)} /><Field label={copy.currency}><DirectoryField kind="currency" value={line.currencyCode ?? form.currencyCode ?? ""} onChange={next => updateLine(index,"currencyCode",next.toUpperCase())} documentary /></Field><Field label={copy.leadTime}><input className={inputClass} type="number" value={line.leadTimeDays ?? ""} onChange={(e) => updateLine(index,"leadTimeDays",e.target.value ? Number(e.target.value) : null)} /></Field><Field label={copy.moq}><input className={inputClass} inputMode="decimal" value={line.moq ?? ""} onChange={(e) => updateLine(index,"moq",e.target.value)} /></Field><Field label={copy.multiple}><input className={inputClass} inputMode="decimal" value={line.qtyMultiple ?? ""} onChange={(e) => updateLine(index,"qtyMultiple",e.target.value)} /></Field><Field label={copy.validUntil}><input className={inputClass} type="date" value={dateInputValue(line.validUntil)} onChange={(e) => updateLine(index,"validUntil",e.target.value || null)} /></Field><Field label={copy.alternativeProduct}><AlternativeProductSelect value={line.alternativeProductId ?? ""} onChange={(value) => updateLine(index,"alternativeProductId",value || null)} copy={copy} /></Field><Field label={copy.supplierNote}><input className={inputClass} value={line.supplierNote ?? ""} onChange={(e) => updateLine(index,"supplierNote",e.target.value || null)} /></Field></> : null}</div></fieldset>)}</div>
      <div className="sticky bottom-0 mt-4 flex flex-col gap-2 border-t border-border-1 bg-surface/95 py-3 backdrop-blur sm:flex-row sm:justify-end"><Button onClick={save} disabled={busy !== null}>{busy === "save" ? copy.saving : copy.saveRevision}</Button><Button variant="primary" onClick={approve} disabled={busy !== null || hasUnsavedChanges || revision.kind !== "manual_correction" || revision.status === "reviewed"}>{busy === "review" ? copy.approving : copy.approve}</Button></div>
    </section>
  </div>;
}

function Field({ label, children }: { label: string; children: React.ReactNode }) { return <label className="text-xs font-medium text-text-2">{label}<span className="mt-1 block">{children}</span></label>; }

function AlternativeProductSelect({ value, onChange, copy }: { value: string; onChange: (value: string) => void; copy: Copy }) {
  const [selectedOption, setSelectedOption] = useState<{ value: string; label: string; secondary?: string } | null>(null);
  useEffect(() => {
    if (!value) return;
    const controller = new AbortController();
    void jsonRequest<unknown>(`/api/proxy/products/${encodeURIComponent(value)}/workspace`, { signal: controller.signal })
      .then((payload) => { if (!controller.signal.aborted) setSelectedOption(productOptionFromWorkspace(payload)); })
      .catch(() => { if (!controller.signal.aborted) setSelectedOption({ value, label: value }); });
    return () => controller.abort();
  }, [value]);
  return <AutocompleteSelect endpoint={ALTERNATIVE_PRODUCT_SEARCH_ENDPOINT} mapResponse={productOptionsResponse} selectedOption={selectedOption} value={value} onChange={(next) => onChange(next)} placeholder={copy.alternativeProductHint} clearLabel={copy.clearProduct} loadingLabel={copy.loadingProducts} noResultsLabel={copy.noProducts} typeToSearchLabel={copy.searchProducts} />;
}

function Success({ result, copy, focusRef }: { result: ReviewSupplierOfferRevisionResult; copy: Copy; focusRef?: React.RefObject<HTMLDivElement | null> }) {
  const href = result.offer.demandGroupId ? `/app/procurement/comparison/${encodeURIComponent(result.offer.demandGroupId)}` : "/app/procurement";
  return <div ref={focusRef} tabIndex={-1} className="rounded-md border border-emerald-300 bg-emerald-50 p-5 text-emerald-950 outline-none focus:ring-2 focus:ring-emerald-500 dark:border-emerald-900 dark:bg-emerald-950/30 dark:text-emerald-200"><h3 className="font-semibold">{copy.reviewed}</h3><p className="mt-1 text-sm">{copy.success}</p><Link href={href} className="mt-4 inline-flex h-8 items-center rounded-md bg-[var(--accent)] px-3 text-xs font-medium text-white">{result.offer.demandGroupId ? copy.openComparison : copy.openProcurement}</Link></div>;
}
