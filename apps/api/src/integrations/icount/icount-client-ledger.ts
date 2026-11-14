import { createHash } from 'node:crypto';
import { Prisma } from '@prisma/client';

// Local precision only: other financial services retain their Decimal settings.
const Decimal = Prisma.Decimal.clone({ precision: 50 });
export const ICOUNT_LEDGER_LIMITS = Object.freeze({ clients: 200, entriesPerClient: 2000, entries: 10000,
  requests: 210, durationMs: 120_000, responseBytes: 2 * 1024 * 1024, reportBytes: 256 * 1024 });
export type LedgerOutcome = 'matched' | 'mismatch' | 'incomplete';
export type ClientMapping = 'mapped' | 'unmapped' | 'not_customer' | 'ambiguous';
export interface LedgerBudget { deadline: number; requests: number }
export class LedgerClientLimitError extends Error {
  constructor(readonly sourceClientCount: number) { super('ICOUNT_LEDGER_CLIENT_LIMIT'); }
}
export interface LedgerDifference { ordinal: number | null; field: string; expected: string; reported: string }
export interface LedgerSummary {
  sourceClientId: string; companyId: string | null; mapping: ClientMapping;
  outcome: LedgerOutcome; reasons: string[];
  retrievedFrom: string; retrievedThrough: string;
  opening: { amount: string; date: string } | null;
  source: { debit: string; credit: string; closing: string; closingDate: string } | null;
  computed: { debit: string; credit: string; closing: string } | null;
  entryCount: number | null; kindCounts: { doc: number; open_credit: number; movement: number };
  documentReferences: { count: number; uniqueCount: number; missing: number; ambiguous: number };
  polarityEvidence: 'nonzero_rows_validated' | 'none';
  entryHash: string | null; summaryHash: string;
  differenceCount: number; detailsOmitted: number; differences: LedgerDifference[];
}
export interface ClientLedgerReport {
  version: 1; scope: 'icount_client_ledger_mirror'; nativeLedgerCompared: false;
  currencyBasis: 'provider_base'; currencyCode: null; currencyVerification: 'not_documented';
  evidenceLevel: 'returned_statement_validated_at_fetch'; crossCallSnapshot: false;
  requestedPeriod: { startDate: string; endDate: string };
  retrievedFrom: string; retrievedThrough: string | null;
  phase: 'collecting' | 'summary_persisted' | 'verified' | 'interrupted'; outcome: LedgerOutcome;
  sourceClientCount: number | null; attemptedCount: number; notAttemptedCount: number | null;
  clientSetStable: boolean | null; requestsUsed: number; entriesValidated: number;
  reasons: string[]; clients: LedgerSummary[];
}
export interface LedgerDocumentReference { docType: string; docNo: string }
export interface LedgerValidation { summary: LedgerSummary; documents: LedgerDocumentReference[] }
const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('ICOUNT_LEDGER_SCHEMA');
  return value as Record<string, unknown>;
};
export function ledgerClientId(value: unknown): string {
  if (typeof value === 'number' && (!Number.isSafeInteger(value) || value < 1)) throw new Error('ICOUNT_LEDGER_CLIENT_ID');
  if (!/^[1-9]\d{0,18}$/.test(String(value))) throw new Error('ICOUNT_LEDGER_CLIENT_ID');
  return String(value);
}
export function ledgerDate(value: unknown): string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) ||
      new Date(value).toISOString().slice(0, 10) !== value) throw new Error('ICOUNT_LEDGER_DATE');
  return value;
}
export function ledgerAmount(value: unknown): string {
  if ((typeof value !== 'string' && typeof value !== 'number') || (typeof value === 'number' && !Number.isFinite(value))) {
    throw new Error('ICOUNT_LEDGER_AMOUNT');
  }
  if (typeof value === 'string' && !/^[+-]?\d{1,24}(?:\.\d{1,12})?$/.test(value)) throw new Error('ICOUNT_LEDGER_PRECISION');
  const amount = new Decimal(value);
  if (!amount.isFinite() || amount.decimalPlaces() > 12 || amount.abs().gte('1e24') || amount.precision() > 36 ||
      (typeof value === 'number' && (amount.precision() > 15 || amount.abs().gt(Number.MAX_SAFE_INTEGER)))) {
    throw new Error('ICOUNT_LEDGER_PRECISION');
  }
  return amount.toFixed();
}
// JSONB reorders object keys; hashes must be structural rather than JS insertion-order hashes.
export const ledgerHash = (value: unknown) => createHash('sha256').update(JSON.stringify(value, (_key, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) : item)).digest('hex');
export function sealLedgerSummary(summary: LedgerSummary): LedgerSummary {
  const { summaryHash: _ignored, ...sealed } = summary;
  return { ...sealed, summaryHash: ledgerHash(sealed) };
}
export function incompleteLedgerSummary(sourceClientId: string, from: string, reason: string): LedgerSummary {
  return sealLedgerSummary({ sourceClientId, companyId: null, mapping: 'unmapped', outcome: 'incomplete', reasons: [reason],
    retrievedFrom: from, retrievedThrough: new Date().toISOString(), opening: null, source: null, computed: null,
    entryCount: null, kindCounts: { doc: 0, open_credit: 0, movement: 0 },
    documentReferences: { count: 0, uniqueCount: 0, missing: 0, ambiguous: 0 }, polarityEvidence: 'none',
    entryHash: null, summaryHash: '', differenceCount: 0, detailsOmitted: 0, differences: [] });
}

/** Checks every transient entry. Only the structural hash and compact summary leave this function. */
export function validateClientLedger(raw: unknown, clientId: string, startDate: string, endDate: string,
  retrievedFrom: string): LedgerValidation {
  const report = object(raw), opening = ledgerAmount(report.opening_balance), openingDate = ledgerDate(report.opening_balance_date);
  const source = { debit: ledgerAmount(report.total_debit), credit: ledgerAmount(report.total_credit),
    closing: ledgerAmount(report.closing_balance), closingDate: ledgerDate(report.closing_balance_date) };
  if (!Array.isArray(report.ledger_entries)) throw new Error('ICOUNT_LEDGER_SCHEMA');
  if (report.ledger_entries.length > ICOUNT_LEDGER_LIMITS.entriesPerClient) throw new Error('ICOUNT_LEDGER_ENTRY_LIMIT');
  const summary = incompleteLedgerSummary(clientId, retrievedFrom, '');
  summary.reasons = []; summary.opening = { amount: opening, date: openingDate }; summary.source = source;
  let debit = new Decimal(0), credit = new Decimal(0), balance = new Decimal(opening), previousDate = startDate;
  let nonzero = false;
  const hash = createHash('sha256');
  const documents: LedgerDocumentReference[] = [];
  const difference = (ordinal: number | null, field: string, expected: string, reported: string) => {
    summary.differenceCount++;
    if (summary.differences.length < 5) summary.differences.push({ ordinal, field, expected, reported });
  };
  for (const [ordinal, value] of report.ledger_entries.entries()) {
    const row = object(value), kind = row.entry_type;
    if (kind !== 'doc' && kind !== 'open_credit' && kind !== 'movement') throw new Error('ICOUNT_LEDGER_ENTRY_KIND');
    const date = ledgerDate(row.entry_date), d = ledgerAmount(row.debit_sum), c = ledgerAmount(row.credit_sum), reported = ledgerAmount(row.balance);
    if (date < startDate || date > endDate || date < previousDate || date < openingDate) throw new Error('ICOUNT_LEDGER_ENTRY_DATE_ORDER');
    previousDate = date;
    let document: LedgerDocumentReference | null = null;
    if (kind === 'doc') {
      if (typeof row.doctype !== 'string' || !/^[a-z_]{1,32}$/.test(row.doctype) ||
          !/^[1-9]\d{0,18}$/.test(String(row.docnum))) throw new Error('ICOUNT_LEDGER_DOCUMENT_ID');
      document = { docType: row.doctype, docNo: String(row.docnum) }; documents.push(document);
    }
    // Original-currency extras and free text are deliberately neither stored nor used.
    hash.update(JSON.stringify([ordinal, kind, date, d, c, reported, document])); hash.update('\n');
    summary.kindCounts[kind]++;
    debit = debit.plus(d); credit = credit.plus(c); balance = balance.minus(d).plus(c);
    nonzero ||= !new Decimal(d).isZero() || !new Decimal(c).isZero();
    if (!balance.eq(reported)) difference(ordinal, 'balance', balance.toFixed(), reported);
  }
  summary.entryCount = report.ledger_entries.length;
  if (!debit.eq(source.debit)) difference(null, 'total_debit', debit.toFixed(), source.debit);
  if (!credit.eq(source.credit)) difference(null, 'total_credit', credit.toFixed(), source.credit);
  if (!balance.eq(source.closing)) difference(null, 'closing_balance', balance.toFixed(), source.closing);
  const fromSourceTotals = new Decimal(opening).minus(source.debit).plus(source.credit);
  if (!fromSourceTotals.eq(source.closing)) difference(null, 'totals_closing', fromSourceTotals.toFixed(), source.closing);
  const closingDate = summary.entryCount ? previousDate : openingDate;
  if (source.closingDate !== closingDate) difference(null, 'closing_balance_date', closingDate, source.closingDate);
  if (openingDate > endDate || source.closingDate > endDate) throw new Error('ICOUNT_LEDGER_PERIOD');
  summary.computed = { debit: ledgerAmount(debit.toFixed()), credit: ledgerAmount(credit.toFixed()), closing: ledgerAmount(balance.toFixed()) };
  summary.entryHash = hash.digest('hex'); summary.detailsOmitted = summary.differenceCount - summary.differences.length;
  summary.outcome = summary.differenceCount ? 'mismatch' : 'matched';
  summary.polarityEvidence = nonzero && !summary.differenceCount ? 'nonzero_rows_validated' : 'none';
  summary.documentReferences = { count: documents.length, uniqueCount: new Set(documents.map((doc) => `${doc.docType}:${doc.docNo}`)).size, missing: 0, ambiguous: 0 };
  return { summary: sealLedgerSummary(summary), documents };
}

export function newClientLedgerReport(startDate: string, endDate: string): ClientLedgerReport {
  return { version: 1, scope: 'icount_client_ledger_mirror', nativeLedgerCompared: false,
    currencyBasis: 'provider_base', currencyCode: null, currencyVerification: 'not_documented',
    evidenceLevel: 'returned_statement_validated_at_fetch', crossCallSnapshot: false,
    requestedPeriod: { startDate, endDate }, retrievedFrom: new Date().toISOString(), retrievedThrough: null,
    phase: 'collecting', outcome: 'incomplete', sourceClientCount: null, attemptedCount: 0, notAttemptedCount: null,
    clientSetStable: null, requestsUsed: 0, entriesValidated: 0, reasons: [], clients: [] };
}

/** A versioned allowlist parser: raw arrays/provider payload cannot escape through this projection. */
export function parseClientLedgerReport(raw: unknown): ClientLedgerReport | null {
  try {
    const r = object(raw);
    if (r.version !== 1 || r.scope !== 'icount_client_ledger_mirror' || r.nativeLedgerCompared !== false ||
        r.currencyBasis !== 'provider_base' || r.currencyCode !== null || r.currencyVerification !== 'not_documented' ||
        r.evidenceLevel !== 'returned_statement_validated_at_fetch' || r.crossCallSnapshot !== false ||
        !Array.isArray(r.clients) || r.clients.length > ICOUNT_LEDGER_LIMITS.clients) return null;
    const text = (v: unknown) => { if (typeof v !== 'string' || v.length > 100) throw new Error(); return v; };
    const count = (v: unknown) => { if (!Number.isSafeInteger(v) || Number(v) < 0) throw new Error(); return v as number; };
    const instant = (v: unknown) => { const s = text(v); if (!Number.isFinite(Date.parse(s))) throw new Error(); return s; };
    const outcome = (v: unknown): LedgerOutcome => { if (!['matched', 'mismatch', 'incomplete'].includes(String(v))) throw new Error(); return v as LedgerOutcome; };
    const reasons = (v: unknown) => { if (!Array.isArray(v) || v.length > 10 || v.some((x) => typeof x !== 'string' || !/^[A-Z_]{1,80}$/.test(x))) throw new Error(); return v as string[]; };
    const period = object(r.requestedPeriod), startDate = ledgerDate(period.startDate), endDate = ledgerDate(period.endDate);
    if (startDate > endDate) return null;
    const parsed = newClientLedgerReport(startDate, endDate);
    parsed.retrievedFrom = instant(r.retrievedFrom); parsed.retrievedThrough = r.retrievedThrough === null ? null : instant(r.retrievedThrough);
    if (!['collecting', 'summary_persisted', 'verified', 'interrupted'].includes(String(r.phase))) return null;
    parsed.phase = r.phase as ClientLedgerReport['phase']; parsed.outcome = outcome(r.outcome);
    parsed.sourceClientCount = r.sourceClientCount === null ? null : count(r.sourceClientCount);
    parsed.attemptedCount = count(r.attemptedCount); parsed.notAttemptedCount = r.notAttemptedCount === null ? null : count(r.notAttemptedCount);
    if (r.clientSetStable !== null && typeof r.clientSetStable !== 'boolean') return null;
    parsed.clientSetStable = r.clientSetStable as boolean | null;
    parsed.requestsUsed = count(r.requestsUsed); parsed.entriesValidated = count(r.entriesValidated); parsed.reasons = reasons(r.reasons);
    parsed.clients = r.clients.map((value) => {
      const s = object(value), kinds = object(s.kindCounts), refs = object(s.documentReferences);
      if (!['mapped', 'unmapped', 'not_customer', 'ambiguous'].includes(String(s.mapping))) throw new Error();
      const summary: LedgerSummary = { sourceClientId: ledgerClientId(s.sourceClientId), companyId: s.companyId === null ? null : text(s.companyId),
        mapping: s.mapping as ClientMapping, outcome: outcome(s.outcome), reasons: reasons(s.reasons),
        retrievedFrom: instant(s.retrievedFrom), retrievedThrough: instant(s.retrievedThrough), opening: null, source: null, computed: null,
        entryCount: s.entryCount === null ? null : count(s.entryCount), kindCounts: { doc: count(kinds.doc), open_credit: count(kinds.open_credit), movement: count(kinds.movement) },
        documentReferences: { count: count(refs.count), uniqueCount: count(refs.uniqueCount), missing: count(refs.missing), ambiguous: count(refs.ambiguous) },
        polarityEvidence: s.polarityEvidence as LedgerSummary['polarityEvidence'], entryHash: s.entryHash === null ? null : text(s.entryHash),
        summaryHash: text(s.summaryHash), differenceCount: count(s.differenceCount), detailsOmitted: count(s.detailsOmitted), differences: [] };
      if (!['nonzero_rows_validated', 'none'].includes(summary.polarityEvidence) || !Array.isArray(s.differences) || s.differences.length > 5) throw new Error();
      summary.differences = s.differences.map((v) => { const d = object(v); return { ordinal: d.ordinal === null ? null : count(d.ordinal), field: text(d.field), expected: text(d.expected), reported: text(d.reported) }; });
      if (s.opening !== null) { const v = object(s.opening); summary.opening = { amount: ledgerAmount(v.amount), date: ledgerDate(v.date) }; }
      if (s.source !== null) { const v = object(s.source); summary.source = { debit: ledgerAmount(v.debit), credit: ledgerAmount(v.credit), closing: ledgerAmount(v.closing), closingDate: ledgerDate(v.closingDate) }; }
      if (s.computed !== null) { const v = object(s.computed); summary.computed = { debit: ledgerAmount(v.debit), credit: ledgerAmount(v.credit), closing: ledgerAmount(v.closing) }; }
      if (sealLedgerSummary(summary).summaryHash !== summary.summaryHash || summary.differenceCount !== summary.differences.length + summary.detailsOmitted ||
          (summary.entryCount !== null && (summary.entryCount > ICOUNT_LEDGER_LIMITS.entriesPerClient || summary.entryCount !== summary.kindCounts.doc + summary.kindCounts.open_credit + summary.kindCounts.movement)) ||
          summary.documentReferences.count !== summary.kindCounts.doc || summary.documentReferences.uniqueCount > summary.documentReferences.count ||
          summary.documentReferences.missing + summary.documentReferences.ambiguous > summary.documentReferences.count) throw new Error();
      if (summary.computed && (!summary.opening || !summary.source ||
          !new Decimal(summary.opening.amount).minus(summary.computed.debit).plus(summary.computed.credit).eq(summary.computed.closing))) throw new Error();
      if (summary.outcome === 'matched' && (summary.entryCount === null || !summary.opening || !summary.source || !summary.computed || summary.mapping !== 'mapped' || !summary.companyId ||
          !summary.entryHash?.match(/^[a-f0-9]{64}$/) || summary.differenceCount || summary.reasons.length || summary.documentReferences.missing || summary.documentReferences.ambiguous ||
          summary.source.debit !== summary.computed.debit || summary.source.credit !== summary.computed.credit || summary.source.closing !== summary.computed.closing ||
          !new Decimal(summary.opening.amount).minus(summary.computed.debit).plus(summary.computed.credit).eq(summary.computed.closing))) throw new Error();
      return summary;
    });
    if (new Set(parsed.clients.map((s) => s.sourceClientId)).size !== parsed.clients.length ||
        parsed.requestsUsed > ICOUNT_LEDGER_LIMITS.requests || parsed.entriesValidated > ICOUNT_LEDGER_LIMITS.entries ||
        (parsed.outcome === 'matched' && (parsed.phase !== 'verified' && parsed.phase !== 'summary_persisted' || !parsed.clientSetStable || parsed.reasons.length ||
          parsed.notAttemptedCount !== 0 || parsed.sourceClientCount !== parsed.clients.length || parsed.clients.some((s) => s.outcome !== 'matched')))) return null;
    if (Buffer.byteLength(JSON.stringify(parsed)) > ICOUNT_LEDGER_LIMITS.reportBytes) return null;
    return parsed;
  } catch { return null; }
}

export interface ICountStatementReceipt { status: string; startedAt: Date | string; finishedAt: Date | string | null }
export function projectICountClientStatement(reportJson: unknown, companyId: string, sourceClientId: string, receipt: ICountStatementReceipt) {
  const block = reportJson && typeof reportJson === 'object' ? (reportJson as Record<string, unknown>).clientLedger : undefined;
  const report = parseClientLedgerReport(block);
  const summary = report?.clients.find((s) => s.companyId === companyId && s.sourceClientId === sourceClientId && s.mapping === 'mapped');
  const confirmed = receipt.status === 'done' && report?.phase === 'verified';
  return { version: 1 as const, provider: 'icount' as const, scope: 'icount_client_ledger_mirror' as const, nativeLedgerCompared: false as const,
    currencyBasis: 'provider_base' as const, currencyCode: null, currencyVerification: 'not_documented' as const,
    available: !!summary, outcome: confirmed && summary && report?.clientSetStable === true ? summary.outcome : 'incomplete' as LedgerOutcome,
    sourceClientId, requestedPeriod: report?.requestedPeriod ?? null,
    retrievedFrom: summary?.retrievedFrom ?? null, retrievedThrough: summary?.retrievedThrough ?? null,
    opening: summary?.opening ?? null, source: summary?.source ?? null, computed: summary?.computed ?? null,
    entryCount: summary?.entryCount ?? null, entryHash: summary?.entryHash ?? null,
    differenceCount: summary?.differenceCount ?? null, reasons: summary?.reasons ?? ['ICOUNT_LEDGER_UNAVAILABLE'],
    receiptConfirmed: !!confirmed, lastAttempt: { status: receipt.status, startedAt: receipt.startedAt, finishedAt: receipt.finishedAt } };
}
export type ICountExternalStatementProjection = ReturnType<typeof projectICountClientStatement>;
