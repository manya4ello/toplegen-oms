'use client';

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';

// ─── Constants ────────────────────────────────────────────────────────────────

const COLS = ['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z'];

// ─── Types ────────────────────────────────────────────────────────────────────

interface MigrationStatus {
  companies: number;
  products: number;
  balanceEntries: number;
  lastImportAt: string | null;
}

interface ImportResult {
  total: number;
  imported: number;
  skipped: number;
  errors: Array<{ row: number; reason: string }>;
  duration: string;
}

type PhaseState = 'active' | 'done' | 'locked';

interface PhaseStatus {
  companies: PhaseState;
  products: PhaseState;
  balances: PhaseState;
}

type SyncEntityType = 'clients' | 'suppliers' | 'products' | 'documents';

interface SyncResult {
  entityType: SyncEntityType;
  provider: string;
  recordsTotal: number;
  recordsCreated: number;
  recordsUpdated: number;
  recordsSkipped: number;
  recordsFailed?: number;
  errorNote?: string | null;
  durationMs: number;
  receiptPersisted?: boolean;
  report?: SyncReport;
}

interface SyncReport {
  outcome?: 'matched' | 'mismatch' | 'incomplete';
  clientLedger?: { outcome?: string; phase?: string } | null;
  writeProgress?: { committedCreated: number; committedUpdated: number; pending: number | null; countsExact: boolean };
}

interface SyncLogEntry {
  id: string;
  entityType: SyncEntityType;
  provider: string;
  status: string;
  recordsTotal: number;
  recordsCreated: number;
  recordsUpdated: number;
  recordsFailed?: number;
  errorNote?: string | null;
  startedAt: string;
  finishedAt?: string | null;
  reportJson?: SyncReport | null;
}

const syncEntityTypes = ['clients', 'suppliers', 'products', 'documents'];
const syncStatuses = ['running', 'done', 'partial', 'failed'];
const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isCount = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
function isSyncReport(value: unknown): value is SyncReport {
  if (!isRecord(value)) return false;
  if (value.outcome !== undefined && (typeof value.outcome !== 'string' || !['matched', 'mismatch', 'incomplete'].includes(value.outcome))) return false;
  if (value.clientLedger !== undefined && value.clientLedger !== null && (!isRecord(value.clientLedger)
    || (value.clientLedger.outcome !== undefined && typeof value.clientLedger.outcome !== 'string')
    || (value.clientLedger.phase !== undefined && typeof value.clientLedger.phase !== 'string'))) return false;
  if (value.writeProgress !== undefined) {
    const progress = value.writeProgress;
    if (!isRecord(progress) || !isCount(progress.committedCreated) || !isCount(progress.committedUpdated)
      || !(progress.pending === null || isCount(progress.pending)) || typeof progress.countsExact !== 'boolean') return false;
  }
  return true;
}
function isSyncBase(value: unknown): value is Record<string, unknown> {
  return isRecord(value) && typeof value.entityType === 'string' && syncEntityTypes.includes(value.entityType)
    && typeof value.provider === 'string' && !!value.provider
    && ['recordsTotal', 'recordsCreated', 'recordsUpdated'].every(key => isCount(value[key]))
    && (value.recordsFailed === undefined || isCount(value.recordsFailed))
    && (value.errorNote === undefined || value.errorNote === null || typeof value.errorNote === 'string');
}
function isSyncResult(value: unknown): value is SyncResult {
  return isSyncBase(value) && isCount(value.recordsSkipped)
    && typeof value.durationMs === 'number' && Number.isFinite(value.durationMs) && value.durationMs >= 0
    && (value.receiptPersisted === undefined || typeof value.receiptPersisted === 'boolean')
    && (value.report === undefined || isSyncReport(value.report));
}
function isSyncLog(value: unknown): value is SyncLogEntry {
  return isSyncBase(value) && typeof value.id === 'string' && !!value.id
    && typeof value.status === 'string' && syncStatuses.includes(value.status)
    && typeof value.startedAt === 'string' && Number.isFinite(Date.parse(value.startedAt))
    && (value.finishedAt === undefined || value.finishedAt === null || (typeof value.finishedAt === 'string' && Number.isFinite(Date.parse(value.finishedAt))))
    && (value.reportJson === undefined || value.reportJson === null || isSyncReport(value.reportJson));
}
function documentsVerified(report: SyncReport | undefined | null) {
  return report?.outcome === 'matched' && report.clientLedger?.outcome === 'matched' && report.clientLedger.phase === 'verified';
}

// ─── Fetch helper ─────────────────────────────────────────────────────────────

async function uploadImport(
  endpoint: string,
  file: File,
  mapping: Record<string, string | null>,
): Promise<ImportResult> {
  const formData = new FormData();
  formData.append('file', file);
  formData.append('mappingJson', JSON.stringify(mapping));

  const res = await fetch(`/api/proxy/migration/${endpoint}`, {
    method: 'POST',
    credentials: 'include',
    body: formData,
  });

  if (!res.ok) {
    const body = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(body?.message ?? 'Import failed');
  }

  return (await res.json()) as ImportResult;
}

// ─── Shared sub-components ────────────────────────────────────────────────────

function ColSelect({
  label,
  value,
  onChange,
  required,
}: {
  label: string;
  value: string | null;
  onChange: (v: string | null) => void;
  required?: boolean;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label className="font-mono text-xs uppercase tracking-[0.18em] text-text-3">
        {label}
        {required && <span className="ms-1 text-red-500">*</span>}
      </label>
      <select
        className="rounded-lg border border-border-1 bg-surface-2 px-3 py-2 text-sm outline-none focus:border-text-1"
        value={value ?? ''}
        onChange={(e) => onChange(e.target.value || null)}
      >
        {!required && <option value="">— not mapped —</option>}
        {COLS.map((l) => (
          <option key={l} value={l}>
            {l}
          </option>
        ))}
      </select>
    </div>
  );
}

function ResultPanel({ result }: { result: ImportResult }) {
  const shownErrors = result.errors.slice(0, 5);
  return (
    <div className="mt-4 rounded-lg border border-border-1 bg-surface-2 p-4 text-sm">
      <div className="flex flex-wrap gap-6 text-text-2">
        <span>Total rows: <strong>{result.total}</strong></span>
        <span className="text-green-700">Imported: <strong>{result.imported}</strong></span>
        <span className="text-amber-700">Skipped: <strong>{result.skipped}</strong></span>
        <span className="text-red-700">Errors: <strong>{result.errors.length}</strong></span>
        <span className="text-text-3">{result.duration}</span>
      </div>
      {result.errors.length > 0 && (
        <div className="mt-3 rounded-lg border border-red-200 bg-red-50 p-3">
          <p className="mb-2 font-mono text-xs uppercase tracking-[0.16em] text-red-700">
            Row errors{result.errors.length > 5 ? ` (showing first 5 of ${result.errors.length})` : ''}
          </p>
          {shownErrors.map((e, i) => (
            <p key={i} className="text-xs text-red-800">
              Row {e.row}: {e.reason}
            </p>
          ))}
        </div>
      )}
    </div>
  );
}

function DoneSummary({ result, count }: { result: ImportResult; count: number }) {
  return (
    <div className="mt-3 flex flex-wrap items-center gap-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm dark:border-emerald-900/40 dark:bg-emerald-950/30">
      <span className="text-emerald-800 dark:text-emerald-300">
        Imported <strong>{result.imported}</strong> records
        {result.skipped > 0 && <span className="ms-2 text-amber-700">({result.skipped} skipped)</span>}
        {result.errors.length > 0 && <span className="ms-2 text-red-700">({result.errors.length} errors)</span>}
      </span>
      {count > 0 && (
        <span className="text-text-3 text-xs">Now in system: <strong>{count}</strong></span>
      )}
    </div>
  );
}

// ─── Phase indicator ──────────────────────────────────────────────────────────

function PhaseIndicator({ phases }: { phases: PhaseStatus }) {
  const steps: { key: keyof PhaseStatus; label: string; num: string }[] = [
    { key: 'companies', label: 'Companies', num: '①' },
    { key: 'products',  label: 'Products',  num: '②' },
    { key: 'balances',  label: 'Balances',  num: '③' },
  ];

  return (
    <div className="flex flex-wrap items-center justify-center gap-2 rounded-lg border border-white/70 bg-white/85 px-6 py-4 shadow-[0_18px_60px_rgba(15,23,42,0.08)] dark:border-white/10 dark:bg-slate-900/80">
      {steps.map((step, i) => {
        const state = phases[step.key];
        return (
          <div key={step.key} className="flex items-center gap-2">
            {i > 0 && (
              <span className="text-text-3 text-lg">→</span>
            )}
            <div className={[
              'flex flex-col items-center gap-0.5 px-4 py-1 rounded-lg transition-all',
              state === 'done'   ? 'bg-emerald-50 text-emerald-700 dark:bg-emerald-950/30 dark:text-emerald-300' :
              state === 'active' ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950' :
                                   'bg-surface-2 text-text-3',
            ].join(' ')}>
              <span className="text-base font-semibold leading-none">{step.num}</span>
              <span className="text-xs font-medium tracking-wide">{step.label}</span>
              <span className="text-[10px] font-mono tracking-widest mt-0.5">
                {state === 'done'   ? '✓ Done'   :
                 state === 'active' ? 'Active'   :
                                     '🔒 Locked'}
              </span>
            </div>
          </div>
        );
      })}
    </div>
  );
}

// ─── Phase 1 — Companies ──────────────────────────────────────────────────────

function CompaniesPhase({
  state,
  count,
  onDone,
}: {
  state: PhaseState;
  count: number;
  onDone: (result: ImportResult) => void;
}) {
  const [mapping, setMapping] = useState<Record<string, string | null>>({
    legalName:    'A',
    role:         'B',
    taxId:        'C',
    displayName:  null,
    countryCode:  null,
    city:         null,
    managerName:  null,
    notes:        null,
  });
  const [file, setFile]     = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError]   = useState<string | null>(null);

  const col = (key: string) => (v: string | null) => setMapping((m) => ({ ...m, [key]: v }));

  const handleImport = async () => {
    if (!file) { setError('Select a file'); return; }
    setLoading(true); setError(null);
    try {
      const r = await uploadImport('companies', file, mapping);
      setResult(r);
      onDone(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed');
    } finally {
      setLoading(false);
    }
  };

  const isLocked = state === 'locked';
  const isDone   = state === 'done';

  return (
    <article className={[
      'card-surface rounded-lg border p-6 transition-all',
      isDone   ? 'border-emerald-200 bg-emerald-50/30 dark:border-emerald-900/40 dark:bg-emerald-950/20' :
      isLocked ? 'opacity-50' :
                 '',
    ].join(' ')}>

      {/* Phase header — always visible */}
      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className={[
            'flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold',
            isDone   ? 'bg-emerald-500 text-white' :
            isLocked ? 'bg-surface-2 text-text-3' :
                       'bg-slate-950 text-white dark:bg-white dark:text-slate-950',
          ].join(' ')}>
            {isDone ? '✓' : '1'}
          </div>
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Phase 1</p>
            <h2 className="mt-0.5 text-xl font-semibold tracking-[-0.03em]">Companies</h2>
          </div>
        </div>
        {count > 0 && (
          <span className="rounded-full bg-surface-2 px-3 py-1 text-sm text-text-2">
            In system: {count}
          </span>
        )}
      </div>

      <p className="mt-3 text-sm text-text-2">
        Start here — import your client and supplier companies. Products and balances reference companies,
        so this must come first.
      </p>

      {/* Done state: show summary only */}
      {isDone && result && (
        <DoneSummary result={result} count={count} />
      )}

      {/* Active state: full form */}
      {!isDone && !isLocked && (
        <div>
          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            <ColSelect label="legalName"   value={mapping['legalName']   ?? null} onChange={col('legalName')}   required />
            <ColSelect label="role"        value={mapping['role']        ?? null} onChange={col('role')}        required />
            <ColSelect label="taxId"       value={mapping['taxId']       ?? null} onChange={col('taxId')} />
            <ColSelect label="displayName" value={mapping['displayName'] ?? null} onChange={col('displayName')} />
            <ColSelect label="countryCode" value={mapping['countryCode'] ?? null} onChange={col('countryCode')} />
            <ColSelect label="city"        value={mapping['city']        ?? null} onChange={col('city')} />
            <ColSelect label="managerName" value={mapping['managerName'] ?? null} onChange={col('managerName')} />
            <ColSelect label="notes"       value={mapping['notes']       ?? null} onChange={col('notes')} />
          </div>

          <p className="mt-3 text-xs text-text-3">
            role — one of: <code>customer</code> | <code>supplier</code> | <code>dealer</code>
          </p>
          <p className="mt-1 text-xs text-text-3">
            Template columns: legalName, role, taxId, displayName, countryCode, city, managerName, notes
          </p>

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex flex-col gap-1">
              <label className="font-mono text-xs uppercase tracking-[0.18em] text-text-3">Excel file (.xlsx)</label>
              <input
                type="file"
                accept=".xlsx"
                className="text-sm text-text-2"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <button
              onClick={() => void handleImport()}
              disabled={loading || !file}
              className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? 'Importing...' : 'Import companies'}
            </button>
          </div>

          {error  && <p className="mt-3 text-sm text-red-600">{error}</p>}
          {result && <ResultPanel result={result} />}
        </div>
      )}
    </article>
  );
}

// ─── Phase 2 — Products ───────────────────────────────────────────────────────

function ProductsPhase({
  state,
  count,
  onDone,
}: {
  state: PhaseState;
  count: number;
  onDone: (result: ImportResult) => void;
}) {
  const [mapping, setMapping] = useState<Record<string, string | null>>({
    defaultName:      'A',
    baseUomCode:      'B',
    internalCode:     null,
    brandName:        null,
    manufacturerName: null,
    categoryName:     null,
    description:      null,
  });
  const [file, setFile]     = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError]   = useState<string | null>(null);

  const col = (key: string) => (v: string | null) => setMapping((m) => ({ ...m, [key]: v }));

  const handleImport = async () => {
    if (!file) { setError('Select a file'); return; }
    setLoading(true); setError(null);
    try {
      const r = await uploadImport('products', file, mapping);
      setResult(r);
      onDone(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed');
    } finally {
      setLoading(false);
    }
  };

  const isLocked = state === 'locked';
  const isDone   = state === 'done';

  return (
    <article className={[
      'card-surface rounded-lg border p-6 transition-all',
      isDone   ? 'border-emerald-200 bg-emerald-50/30 dark:border-emerald-900/40 dark:bg-emerald-950/20' :
      isLocked ? 'opacity-50 pointer-events-none' :
                 '',
    ].join(' ')}>

      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className={[
            'flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold',
            isDone   ? 'bg-emerald-500 text-white' :
            isLocked ? 'bg-surface-2 text-text-3' :
                       'bg-slate-950 text-white dark:bg-white dark:text-slate-950',
          ].join(' ')}>
            {isDone ? '✓' : isLocked ? '🔒' : '2'}
          </div>
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Phase 2</p>
            <h2 className="mt-0.5 text-xl font-semibold tracking-[-0.03em]">Product catalogue</h2>
          </div>
        </div>
        {count > 0 && (
          <span className="rounded-full bg-surface-2 px-3 py-1 text-sm text-text-2">
            In system: {count}
          </span>
        )}
      </div>

      <p className="mt-3 text-sm text-text-2">
        Import your product catalog. Products can be linked to supplier companies imported in Phase 1.
      </p>

      {isLocked && (
        <p className="mt-2 text-xs text-text-3">Complete Phase 1 to unlock.</p>
      )}

      {isDone && result && (
        <DoneSummary result={result} count={count} />
      )}

      {!isDone && !isLocked && (
        <div>
          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            <ColSelect label="defaultName"      value={mapping['defaultName']      ?? null} onChange={col('defaultName')}      required />
            <ColSelect label="baseUomCode"      value={mapping['baseUomCode']      ?? null} onChange={col('baseUomCode')}      required />
            <ColSelect label="internalCode"     value={mapping['internalCode']     ?? null} onChange={col('internalCode')} />
            <ColSelect label="brandName"        value={mapping['brandName']        ?? null} onChange={col('brandName')} />
            <ColSelect label="manufacturerName" value={mapping['manufacturerName'] ?? null} onChange={col('manufacturerName')} />
            <ColSelect label="categoryName"     value={mapping['categoryName']     ?? null} onChange={col('categoryName')} />
            <ColSelect label="description"      value={mapping['description']      ?? null} onChange={col('description')} />
          </div>

          <p className="mt-2 text-xs text-text-3">
            Template columns: defaultName, baseUomCode, internalCode, brandName, manufacturerName, categoryName, description
          </p>

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex flex-col gap-1">
              <label className="font-mono text-xs uppercase tracking-[0.18em] text-text-3">Excel file (.xlsx)</label>
              <input
                type="file"
                accept=".xlsx"
                className="text-sm text-text-2"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <button
              onClick={() => void handleImport()}
              disabled={loading || !file}
              className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? 'Importing...' : 'Import products'}
            </button>
          </div>

          {error  && <p className="mt-3 text-sm text-red-600">{error}</p>}
          {result && <ResultPanel result={result} />}
        </div>
      )}
    </article>
  );
}

// ─── Phase 3 — Balances ───────────────────────────────────────────────────────

function BalancesPhase({
  state,
  count,
  onDone,
}: {
  state: PhaseState;
  count: number;
  onDone: (result: ImportResult) => void;
}) {
  const [mapping, setMapping] = useState<Record<string, string | null>>({
    companyName:  'A',
    kind:         'B',
    referenceNo:  'C',
    currencyCode: 'D',
    amount:       'E',
    dueDate:      'F',
    notes:        null,
  });
  const [file, setFile]     = useState<File | null>(null);
  const [result, setResult] = useState<ImportResult | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError]   = useState<string | null>(null);

  const col = (key: string) => (v: string | null) => setMapping((m) => ({ ...m, [key]: v }));

  const handleImport = async () => {
    if (!file) { setError('Select a file'); return; }
    setLoading(true); setError(null);
    try {
      const r = await uploadImport('balances', file, mapping);
      setResult(r);
      onDone(r);
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Import failed');
    } finally {
      setLoading(false);
    }
  };

  const isLocked = state === 'locked';
  const isDone   = state === 'done';

  return (
    <article className={[
      'card-surface rounded-lg border p-6 transition-all',
      isDone   ? 'border-emerald-200 bg-emerald-50/30 dark:border-emerald-900/40 dark:bg-emerald-950/20' :
      isLocked ? 'opacity-50 pointer-events-none' :
                 '',
    ].join(' ')}>

      <div className="flex items-center justify-between gap-4">
        <div className="flex items-center gap-3">
          <div className={[
            'flex h-9 w-9 items-center justify-center rounded-full text-sm font-bold',
            isDone   ? 'bg-emerald-500 text-white' :
            isLocked ? 'bg-surface-2 text-text-3' :
                       'bg-slate-950 text-white dark:bg-white dark:text-slate-950',
          ].join(' ')}>
            {isDone ? '✓' : isLocked ? '🔒' : '3'}
          </div>
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Phase 3</p>
            <h2 className="mt-0.5 text-xl font-semibold tracking-[-0.03em]">Opening balances</h2>
          </div>
        </div>
        {count > 0 && (
          <span className="rounded-full bg-surface-2 px-3 py-1 text-sm text-text-2">
            In system: {count}
          </span>
        )}
      </div>

      <p className="mt-3 text-sm text-text-2">
        Import AR/AP opening balances. Each balance entry references a company from Phase 1.
      </p>

      {isLocked && (
        <p className="mt-2 text-xs text-text-3">Complete Phase 2 to unlock.</p>
      )}

      {isDone && result && (
        <DoneSummary result={result} count={count} />
      )}

      {!isDone && !isLocked && (
        <div>
          <div className="mt-4 grid grid-cols-2 gap-3 md:grid-cols-4">
            <ColSelect label="companyName"       value={mapping['companyName']  ?? null} onChange={col('companyName')}  required />
            <ColSelect label="kind"              value={mapping['kind']         ?? null} onChange={col('kind')}         required />
            <ColSelect label="referenceNo"       value={mapping['referenceNo']  ?? null} onChange={col('referenceNo')}  required />
            <ColSelect label="currencyCode"      value={mapping['currencyCode'] ?? null} onChange={col('currencyCode')} required />
            <ColSelect label="amount"            value={mapping['amount']       ?? null} onChange={col('amount')}       required />
            <ColSelect label="dueDate (YYYY-MM-DD)" value={mapping['dueDate']  ?? null} onChange={col('dueDate')}      required />
            <ColSelect label="notes"             value={mapping['notes']        ?? null} onChange={col('notes')} />
          </div>

          <p className="mt-3 text-xs text-text-3">
            kind — <code>receivable</code> (accounts receivable) or <code>payable</code> (accounts payable). Companies must be imported first.
          </p>
          <p className="mt-1 text-xs text-text-3">
            Template columns: companyName, kind, referenceNo, currencyCode, amount, dueDate, notes
          </p>

          <div className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end">
            <div className="flex flex-col gap-1">
              <label className="font-mono text-xs uppercase tracking-[0.18em] text-text-3">Excel file (.xlsx)</label>
              <input
                type="file"
                accept=".xlsx"
                className="text-sm text-text-2"
                onChange={(e) => setFile(e.target.files?.[0] ?? null)}
              />
            </div>
            <button
              onClick={() => void handleImport()}
              disabled={loading || !file}
              className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
            >
              {loading ? 'Importing...' : 'Import balances'}
            </button>
          </div>

          {error  && <p className="mt-3 text-sm text-red-600">{error}</p>}
          {result && <ResultPanel result={result} />}
        </div>
      )}
    </article>
  );
}

// ─── iCount Sync ─────────────────────────────────────────────────────────────

const SYNC_COPY = {
  en: { title: 'Sync with iCount', intro: 'Pull current data from iCount. Review partial or failed results before running again.', clients: 'Clients', suppliers: 'Suppliers', products: 'Products', documents: 'Documents', fromDate: 'From date (for documents)', run: 'Run sync', syncing: 'Syncing…', results: 'Synchronization results', history: 'Recent syncs', loading: 'Loading recent syncs…', empty: 'No sync runs yet.', done: 'Done', partial: 'Partial', failed: 'Failed', running: 'Running', unconfirmed: 'Unconfirmed', created: 'Created', updated: 'Updated', skipped: 'Skipped', notRead: 'Not read', invalid: 'Invalid synchronization response. Refresh the page and check the latest run before trying again.', logsError: 'Could not load recent syncs. Refresh the page to try again.', runError: 'Synchronization failed.', provisional: 'Counts are not fully confirmed.', committed: 'Saved before interruption', lowerBound: 'At least saved', remaining: 'Remaining', unknown: 'unknown', receipt: 'The final result was not confirmed. Check the latest run before trying again.', documentsPending: 'Document and customer statement checks are not both complete.' },
  ru: { title: 'Синхронизация с iCount', intro: 'Загрузите актуальные данные из iCount. Перед повторным запуском проверьте частичный результат или ошибку.', clients: 'Клиенты', suppliers: 'Поставщики', products: 'Товары', documents: 'Документы', fromDate: 'С даты (для документов)', run: 'Запустить синхронизацию', syncing: 'Синхронизация…', results: 'Результаты синхронизации', history: 'Последние синхронизации', loading: 'Загрузка истории…', empty: 'Синхронизаций пока нет.', done: 'Готово', partial: 'Частично', failed: 'Ошибка', running: 'Выполняется', unconfirmed: 'Не подтверждено', created: 'Создано', updated: 'Обновлено', skipped: 'Пропущено', notRead: 'Не прочитано', invalid: 'Некорректный ответ синхронизации. Обновите страницу и проверьте последний запуск перед повтором.', logsError: 'Не удалось загрузить историю синхронизаций. Обновите страницу для повтора.', runError: 'Не удалось выполнить синхронизацию.', provisional: 'Количество изменений подтверждено не полностью.', committed: 'Сохранено до прерывания', lowerBound: 'Сохранено как минимум', remaining: 'Осталось', unknown: 'неизвестно', receipt: 'Итоговый результат не подтверждён. Проверьте последний запуск перед повтором.', documentsPending: 'Проверки документов и выписок клиентов ещё не завершены вместе.' },
  he: { title: 'סנכרון עם iCount', intro: 'טעינת הנתונים העדכניים מ-iCount. בדקו תוצאה חלקית או שגיאה לפני הפעלה נוספת.', clients: 'לקוחות', suppliers: 'ספקים', products: 'מוצרים', documents: 'מסמכים', fromDate: 'מתאריך (למסמכים)', run: 'הפעלת סנכרון', syncing: 'מסנכרן…', results: 'תוצאות הסנכרון', history: 'סנכרונים אחרונים', loading: 'טוען היסטוריה…', empty: 'עדיין אין סנכרונים.', done: 'הושלם', partial: 'חלקי', failed: 'נכשל', running: 'בתהליך', unconfirmed: 'לא אושר', created: 'נוצרו', updated: 'עודכנו', skipped: 'דולגו', notRead: 'לא נקראו', invalid: 'תשובת הסנכרון אינה תקינה. רעננו את הדף ובדקו את ההפעלה האחרונה לפני ניסיון נוסף.', logsError: 'לא ניתן לטעון סנכרונים אחרונים. רעננו את הדף כדי לנסות שוב.', runError: 'הסנכרון נכשל.', provisional: 'מספר השינויים לא אושר במלואו.', committed: 'נשמרו לפני העצירה', lowerBound: 'נשמרו לפחות', remaining: 'נותרו', unknown: 'לא ידוע', receipt: 'התוצאה הסופית לא אושרה. בדקו את ההפעלה האחרונה לפני ניסיון נוסף.', documentsPending: 'בדיקות המסמכים וכרטסות הלקוחות טרם הושלמו יחד.' },
};

const SYNC_STATUS_TONE: Record<string, string> = {
  done: 'text-tone-success-fg', partial: 'text-tone-warning-fg', unconfirmed: 'text-tone-warning-fg', failed: 'text-tone-critical-fg',
};

function ICountSyncSection() {
  const { locale } = useLocale();
  const c = SYNC_COPY[locale];
  const [selected, setSelected] = useState<SyncEntityType[]>(['clients', 'suppliers', 'products']);
  const [fromDate, setFromDate] = useState('');
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState<SyncResult[] | null>(null);
  const [logs, setLogs] = useState<SyncLogEntry[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [logsError, setLogsError] = useState<string | null>(null);
  const logsRequest = useRef(0);

  function toggleEntity(entity: SyncEntityType) {
    setSelected(previous => previous.includes(entity) ? previous.filter(value => value !== entity) : [...previous, entity]);
  }

  const fetchLogs = useCallback(async () => {
    const request = ++logsRequest.current;
    setLogs(null); setLogsError(null);
    try {
      const response = await fetch('/api/proxy/integrations/sync/logs?limit=10', { credentials: 'include' });
      if (!response.ok) throw new Error(c.logsError);
      const data: unknown = await response.json();
      if (!Array.isArray(data) || !data.every(isSyncLog)) throw new Error(c.logsError);
      if (request === logsRequest.current) setLogs(data);
    } catch {
      if (request === logsRequest.current) setLogsError(c.logsError);
    }
  }, [c]);

  async function handleRun() {
    if (!selected.length) return;
    setRunning(true); setError(null); setResults(null);
    try {
      const response = await fetch('/api/proxy/integrations/sync/run', {
        method: 'POST', credentials: 'include', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ entities: selected, ...(fromDate ? { fromDate } : {}) }),
      });
      if (!response.ok) {
        const failure = await response.json().catch(() => null) as { message?: string } | null;
        throw new Error(failure?.message ?? c.runError);
      }
      const data: unknown = await response.json();
      if (!Array.isArray(data) || !data.length || !data.every(isSyncResult)) throw new Error(c.invalid);
      setResults(data);
      void fetchLogs();
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : c.runError);
    } finally { setRunning(false); }
  }

  useEffect(() => { void fetchLogs(); return () => { logsRequest.current += 1; }; }, [fetchLogs]);

  function resultStatus(result: SyncResult) {
    if (result.recordsFailed) return 'partial';
    if (result.errorNote) return 'failed';
    if (result.receiptPersisted !== true || (result.entityType === 'documents' && !documentsVerified(result.report))) return 'unconfirmed';
    return 'done';
  }
  function historyStatus(log: SyncLogEntry) {
    if (log.status === 'done' && log.entityType === 'documents'
      && (!log.finishedAt || log.errorNote || !documentsVerified(log.reportJson))) return 'unconfirmed';
    return log.status;
  }
  const formatDate = (value: string) => new Date(value).toLocaleString(locale === 'ru' ? 'ru-RU' : locale === 'he' ? 'he-IL' : 'en-GB');

  return (
    <article dir={locale === 'he' ? 'rtl' : 'ltr'} aria-labelledby="icount-sync-title" className="min-w-0 rounded-lg border border-border-1 bg-surface p-5 text-text-1 sm:p-6">
      <h2 id="icount-sync-title" className="text-xl font-semibold tracking-[-0.02em]">{c.title}</h2>
      <p className="mt-1 max-w-prose text-sm text-text-2">{c.intro}</p>
      <div className="mt-4 flex flex-wrap gap-3">
        {syncEntityTypes.map(entity => (
          <label key={entity} className="flex cursor-pointer items-center gap-2 rounded-md border border-border-1 px-3 py-2 text-sm">
            <input type="checkbox" checked={selected.includes(entity as SyncEntityType)} onChange={() => toggleEntity(entity as SyncEntityType)} className="accent-accent focus-visible:outline-2 focus-visible:outline-accent" />
            {c[entity as SyncEntityType]}
          </label>
        ))}
      </div>
      <div className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end">
        <div className="flex min-w-0 flex-col gap-1">
          <label htmlFor="icount-sync-from" className="text-sm text-text-2">{c.fromDate}</label>
          <input id="icount-sync-from" type="date" value={fromDate} onChange={event => setFromDate(event.target.value)} className="max-w-full rounded-md border border-border-1 bg-surface px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-accent-border" />
        </div>
        <button type="button" onClick={() => void handleRun()} disabled={running || !selected.length} className="min-h-11 rounded-md bg-accent px-4 py-2 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-50">
          {running ? c.syncing : c.run}
        </button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-tone-critical-fg">{error}</p>}
      {results && (
        <section aria-label={c.results} className="mt-4 divide-y divide-border-1 border-y border-border-1" aria-live="polite">
          {results.map(result => {
            const status = resultStatus(result), progress = result.report?.writeProgress;
            return (
              <div key={result.entityType} className="min-w-0 py-3 text-sm [overflow-wrap:anywhere]">
                <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                  <span className="font-semibold">{c[result.entityType]}</span>
                  <span className={SYNC_STATUS_TONE[status]}>{c[status]}</span>
                  <span className="text-text-2">{Math.round(result.durationMs / 1000)}s</span>
                </div>
                <p className="mt-1 text-text-2">{c.created}: <strong>{result.recordsCreated}</strong> · {c.updated}: <strong>{result.recordsUpdated}</strong> · {c.skipped}: <strong>{result.recordsSkipped}</strong>{result.recordsFailed ? <> · {c.notRead}: <strong>{result.recordsFailed}</strong></> : null}</p>
                {result.errorNote && <p className="mt-1 text-tone-warning-fg">{result.errorNote}</p>}
                {progress && <p className="mt-1 text-text-2">{progress.countsExact ? c.committed : c.lowerBound}: +{progress.committedCreated} / ~{progress.committedUpdated}. {c.remaining}: {progress.pending === null ? c.unknown : progress.pending}. {!progress.countsExact && c.provisional}</p>}
                {result.receiptPersisted === false && <p className="mt-1 text-tone-warning-fg">{c.receipt}</p>}
                {result.entityType === 'documents' && !documentsVerified(result.report) && <p className="mt-1 text-text-2">{c.documentsPending}</p>}
              </div>
            );
          })}
        </section>
      )}
      <section aria-label={c.history} className="mt-4">
        <h3 className="text-sm font-semibold">{c.history}</h3>
        {logsError && <p role="alert" className="mt-2 text-sm text-tone-critical-fg">{logsError}</p>}
        {!logs && !logsError && <p role="status" className="mt-2 text-sm text-text-2">{c.loading}</p>}
        {logs?.length === 0 && <p className="mt-2 text-sm text-text-2">{c.empty}</p>}
        {logs && logs.length > 0 && <ul className="mt-2 divide-y divide-border-1 text-sm">
          {logs.map(log => {
            const status = historyStatus(log) as 'running' | 'done' | 'partial' | 'failed' | 'unconfirmed';
            return <li key={log.id} className="min-w-0 py-2 [overflow-wrap:anywhere]">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span className="font-medium">{c[log.entityType]}</span>
                <span className={SYNC_STATUS_TONE[status] ?? 'text-text-2'}>{c[status]}</span>
                <span className="text-text-2">+{log.recordsCreated} / ~{log.recordsUpdated}{log.recordsFailed !== undefined ? ` · ${c.notRead}: ${log.recordsFailed}` : ''}</span>
                <time dateTime={log.startedAt} className="ms-auto text-text-2">{formatDate(log.startedAt)}</time>
              </div>
              {log.errorNote && <p className="mt-1 text-xs text-text-2">{log.errorNote}</p>}
            </li>;
          })}
        </ul>}
      </section>
    </article>
  );
}


// ─── All-done banner ──────────────────────────────────────────────────────────

function AllDoneBanner() {
  return (
    <div className="rounded-lg border border-emerald-300 bg-emerald-50 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-emerald-900/40 dark:bg-emerald-950/30">
      <div className="flex items-start gap-3">
        <span className="mt-0.5 text-2xl">✅</span>
        <div>
          <h2 className="text-lg font-semibold tracking-[-0.03em] text-emerald-900 dark:text-emerald-300">
            Initial data import complete!
          </h2>
          <p className="mt-1 text-sm text-emerald-800 dark:text-emerald-300">
            Companies, products, and opening balances have been imported. Your system is ready to use.
          </p>
          <div className="mt-4 flex flex-wrap gap-3">
            <Link
              href="/app/companies"
              className="rounded-full bg-emerald-700 px-4 py-2 text-sm font-medium text-white transition hover:bg-emerald-800"
            >
              View Companies
            </Link>
            <Link
              href="/app/price-lists/upload"
              className="rounded-full border border-emerald-300 bg-white px-4 py-2 text-sm font-medium text-emerald-800 transition hover:border-emerald-700 dark:bg-white/5 dark:text-emerald-300 dark:hover:bg-white/10"
            >
              Upload Price Lists
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
}

// ─── Page ─────────────────────────────────────────────────────────────────────

export default function MigrationPage() {
  const [migrationStatus, setMigrationStatus] = useState<MigrationStatus | null>(null);
  const [statusError, setStatusError]         = useState<string | null>(null);

  // Phase progression — tracked in component state (one-time import wizard)
  const [companiesDone, setCompaniesDone] = useState(false);
  const [productsDone,  setProductsDone]  = useState(false);
  const [balancesDone,  setBalancesDone]  = useState(false);

useEffect(() => {
    fetch('/api/proxy/migration/status', { credentials: 'include' })
      .then((r) => r.json())
      .then((d) => setMigrationStatus(d as MigrationStatus))
      .catch(() => setStatusError('Could not load migration status'));
  }, []);

  const companiesCount    = migrationStatus?.companies     ?? 0;
  const productsCount     = migrationStatus?.products      ?? 0;
  const balancesCount     = migrationStatus?.balanceEntries ?? 0;

  const phases: PhaseStatus = {
    companies: companiesDone ? 'done' : 'active',
    products:  companiesDone ? (productsDone  ? 'done' : 'active') : 'locked',
    balances:  productsDone  ? (balancesDone  ? 'done' : 'active') : 'locked',
  };

  const allDone = companiesDone && productsDone && balancesDone;

  function handleCompaniesDone(_result: ImportResult) {
    setCompaniesDone(true);
  }
  function handleProductsDone(_result: ImportResult) {
    setProductsDone(true);
  }
  function handleBalancesDone(_result: ImportResult) {
    setBalancesDone(true);
  }

  return (
    <main className="page-bg min-w-0 min-h-screen px-4 py-8 text-slate-950 dark:text-slate-100 sm:px-6">
      <section className="mx-auto grid min-w-0 w-full max-w-4xl grid-cols-1 gap-6">

        {/* Page header */}
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 dark:border-white/10 dark:bg-slate-900/80 md:flex-row md:items-center md:justify-between">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Settings → Data Import</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.03em]">Initial data migration</h1>
            <p className="mt-2 text-sm text-text-2">
              Follow the phases in order — each phase unlocks after the previous one completes.
            </p>
          </div>
          <Link
            href="/app"
            className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
          >
            Back
          </Link>
        </header>

        {/* Status fetch error */}
        {statusError && (
          <p className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950/30 dark:text-amber-300">{statusError}</p>
        )}

        {/* System counts (when API returns data) */}
        {migrationStatus && (
          <div className="card-surface flex flex-wrap gap-6 rounded-lg border px-6 py-4 text-sm text-text-2">
            <span>Companies: <strong className="text-text-1">{migrationStatus.companies}</strong></span>
            <span>Products: <strong className="text-text-1">{migrationStatus.products}</strong></span>
            <span>Balances: <strong className="text-text-1">{migrationStatus.balanceEntries}</strong></span>
            {migrationStatus.lastImportAt && (
              <span className="text-text-3">
                Last import: {new Date(migrationStatus.lastImportAt).toLocaleString('en-GB')}
              </span>
            )}
          </div>
        )}

        {/* Phase indicator */}
        <PhaseIndicator phases={phases} />

        {/* All-done banner */}
        {allDone && <AllDoneBanner />}

        {/* Phase cards */}
        <CompaniesPhase
          state={phases.companies}
          count={companiesCount}
          onDone={handleCompaniesDone}
        />

        <ProductsPhase
          state={phases.products}
          count={productsCount}
          onDone={handleProductsDone}
        />

        <BalancesPhase
          state={phases.balances}
          count={balancesCount}
          onDone={handleBalancesDone}
        />

        {/* iCount sync (always available, independent of phases) */}
        <ICountSyncSection />

      </section>
    </main>
  );
}
