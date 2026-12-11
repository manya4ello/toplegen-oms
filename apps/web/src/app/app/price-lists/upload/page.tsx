'use client';

import Link from 'next/link';
import { PriceTierMapping, PriceTierMappingSummary, validTierMapping } from './price-tier-mapping';
import { useCallback, useState, useEffect, useRef } from 'react';
import { useSearchParams } from 'next/navigation';
import * as XLSX from 'xlsx';
import type { ColumnMapping, PriceListImportRecord, CompanyListItem } from '@/lib/domain';
import {
  priceListProgressValue,
  shouldPollPriceListImport,
  shouldPreviewPriceListFile,
  successfulPriceListPoll,
} from './price-list-import-progress';

const COLUMN_LETTERS = ['A','B','C','D','E','F','G','H','I','J','K','L','M','N','O','P','Q','R','S','T','U','V','W','X','Y','Z'];

const DEFAULT_MAPPING: ColumnMapping = {
  supplierCode: 'A',
  productName: 'B',
  unitPrice: 'C',
  currencyCode: null,
  moq: null,
  leadTimeDays: null,
  effectiveFromCol: null,
  effectiveUntilCol: null,
  headerRow: 1,
  dataStartRow: 2,
};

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
    <label className="flex flex-col gap-1">
      <span className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
        {label}{required && <span className="text-red-500 ms-1">*</span>}
      </span>
      <select
        className="rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-slate-950"
        value={value ?? ''}
        required={required}
        onChange={(e) => onChange(e.target.value || null)}
      >
        {!required && <option value="">— not mapped —</option>}
        {COLUMN_LETTERS.map((l) => (
          <option key={l} value={l}>{l}</option>
        ))}
      </select>
    </label>
  );
}

function SupplierPicker({
  suppliers,
  loading,
  onSelect,
}: {
  suppliers: CompanyListItem[];
  loading: boolean;
  onSelect: (supplier: CompanyListItem) => void;
}) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<CompanyListItem | null>(null);
  const containerRef = useRef<HTMLDivElement>(null);

  const filtered = query.trim().length === 0
    ? suppliers
    : suppliers.filter((s) =>
        s.displayName.toLowerCase().includes(query.toLowerCase()) ||
        s.legalName.toLowerCase().includes(query.toLowerCase()) ||
        s.countryCode.toLowerCase().includes(query.toLowerCase())
      );

  useEffect(() => {
    function handleClickOutside(e: MouseEvent) {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    }
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, []);

  function handleSelect(supplier: CompanyListItem) {
    setSelected(supplier);
    setQuery(supplier.displayName);
    setOpen(false);
    onSelect(supplier);
  }

  return (
    <div className="flex flex-col gap-1" ref={containerRef}>
      <label className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
        Supplier <span className="text-red-500">*</span>
      </label>
      <div className="relative">
        <input
          type="text"
          value={query}
          disabled={loading}
          placeholder={loading ? 'Loading suppliers…' : 'Search by name or country…'}
          autoComplete="off"
          className="w-full rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-sm outline-none focus:border-slate-950 disabled:opacity-60"
          onChange={(e) => {
            setQuery(e.target.value);
            setSelected(null);
            setOpen(true);
          }}
          onFocus={() => setOpen(true)}
        />
        {loading && (
          <div className="absolute right-3 top-1/2 -translate-y-1/2 flex gap-1">
            {[0, 1, 2].map((i) => (
              <span
                key={i}
                className="h-1.5 w-1.5 rounded-full bg-slate-400 animate-pulse"
                style={{ animationDelay: `${i * 150}ms` }}
              />
            ))}
          </div>
        )}
        {open && !loading && filtered.length > 0 && (
          <ul className="absolute z-20 mt-1 max-h-56 w-full overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg text-sm">
            {filtered.map((s) => (
              <li
                key={s.id}
                onMouseDown={() => handleSelect(s)}
                className="flex items-center justify-between gap-2 px-4 py-2.5 cursor-pointer hover:bg-slate-50"
              >
                <span className="font-medium text-slate-950 truncate">{s.displayName}</span>
                <span className="shrink-0 rounded-full bg-slate-100 px-2 py-0.5 font-mono text-xs text-slate-500 uppercase">
                  {s.countryCode}
                </span>
              </li>
            ))}
          </ul>
        )}
        {open && !loading && filtered.length === 0 && query.trim().length > 0 && (
          <div className="absolute z-20 mt-1 w-full rounded-lg border border-slate-200 bg-white px-4 py-3 text-sm text-slate-500 shadow-lg">
            No suppliers found for &ldquo;{query}&rdquo;
          </div>
        )}
      </div>
      {selected && (
        <p className="text-xs text-slate-400 mt-0.5">
          {selected.legalName} · {selected.countryCode}
        </p>
      )}
    </div>
  );
}

export default function PriceListUploadPage() {
  const searchParams = useSearchParams();
  const prefillSupplierId = searchParams.get('supplierId') ?? '';
  const prefillSupplierName = searchParams.get('supplierName') ?? '';
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [supplierCompanyId, setSupplierCompanyId] = useState(prefillSupplierId);
  const [supplierName, setSupplierName] = useState(prefillSupplierName);
  const [file, setFile] = useState<File | null>(null);
  const [preview, setPreview] = useState<string[][] | null>(null);
  const [previewSkipped, setPreviewSkipped] = useState(false);
  const [mapping, setMapping] = useState<ColumnMapping>(DEFAULT_MAPPING);
  const [result, setResult] = useState<PriceListImportRecord | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!result || !shouldPollPriceListImport(result)) return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void fetch(
        `/api/proxy/price-lists/imports/${encodeURIComponent(result.id)}`,
        { credentials: 'include' },
      )
        .then(async (response) => {
          if (!response.ok) throw new Error(`Status check failed (${response.status})`);
          return (await response.json()) as PriceListImportRecord;
        })
        .then((next) => {
          if (!cancelled) {
            const successfulPoll = successfulPriceListPoll(next);
            setResult(successfulPoll.result);
            setError(successfulPoll.error);
          }
        })
        .catch((pollError: unknown) => {
          if (!cancelled) {
            setError(
              pollError instanceof Error
                ? pollError.message
                : 'Could not refresh import status',
            );
          }
        });
    }, 1_500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [result]);

  const parsePreview = useCallback(async (f: File) => {
    if (!shouldPreviewPriceListFile(f.size)) {
      setPreview(null);
      setPreviewSkipped(true);
      return;
    }
    setPreviewSkipped(false);
    try {
      const buf = await f.arrayBuffer();
      const wb = XLSX.read(buf, { type: 'array', sheetRows: 15 });
      const ws = wb.Sheets[wb.SheetNames[0] ?? ''];
      if (!ws) { setPreview(null); return; }
      const rows = XLSX.utils.sheet_to_json<string[]>(ws, { header: 1, defval: '' });
      setPreview(rows.slice(0, 15) as string[][]);
    } catch {
      setPreview(null);
    }
  }, []);

  const [suppliers, setSuppliers] = useState<CompanyListItem[]>([]);
  const [suppliersLoading, setSuppliersLoading] = useState(true);
  const [suppliersError, setSuppliersError] = useState<string | null>(null);
  const [savedMapping, setSavedMapping] = useState<ColumnMapping | null>(null);

  useEffect(() => {
    setSuppliersLoading(true);
    setSuppliersError(null);
    fetch('/api/proxy/companies?roles=supplier', { credentials: 'include' })
      .then(async (res) => {
        if (!res.ok) throw new Error(`Failed to load suppliers (${res.status})`);
        const data = (await res.json()) as { items: CompanyListItem[] };
        setSuppliers(data.items ?? []);
      })
      .catch((err: unknown) => {
        setSuppliersError(err instanceof Error ? err.message : 'Could not load suppliers');
      })
      .finally(() => setSuppliersLoading(false));

    // Auto-load saved mapping if supplier is pre-filled from URL
    if (prefillSupplierId) {
      fetch(`/api/proxy/price-lists/profile/${encodeURIComponent(prefillSupplierId)}`, { credentials: 'include' })
        .then(async (res) => {
          if (!res.ok || res.status === 404) return null;
          return (await res.json()) as ColumnMapping | null;
        })
        .then((profile) => {
          if (profile) { setSavedMapping(profile); setMapping(profile); }
        })
        .catch(() => {});
    }
  }, [prefillSupplierId]);

  function handleSupplierSelect(supplier: CompanyListItem) {
    setSupplierCompanyId(supplier.id);
    setSupplierName(supplier.displayName);
    setSavedMapping(null);

    fetch(`/api/proxy/price-lists/profile/${encodeURIComponent(supplier.id)}`, {
      credentials: 'include',
    })
      .then(async (res) => {
        if (res.status === 404) return null;
        if (!res.ok) return null;
        const data = (await res.json()) as ColumnMapping | null;
        return data;
      })
      .then((profile) => {
        if (profile) {
          setSavedMapping(profile);
          setMapping(profile);
        }
      })
      .catch(() => {
        // silently ignore — profile is optional
      });
  }

  const updateMapping = (key: keyof ColumnMapping, value: string | number | null) => {
    setMapping((prev) => ({ ...prev, [key]: value }));
  };

  const handleSubmit = async () => {
    if (!file || !supplierCompanyId || !supplierName) {
      setError('Supplier and file are required.');
      return;
    }

    setLoading(true);
    setError(null);

    try {
      const formData = new FormData();
      formData.append('file', file);
      formData.append('supplierCompanyId', supplierCompanyId);
      formData.append('supplierName', supplierName);
      formData.append('mappingJson', JSON.stringify(mapping));

      const response = await fetch('/api/proxy/price-lists/import', {
        method: 'POST',
        credentials: 'include',
        body: formData,
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        throw new Error(body?.message ?? `Import failed (${response.status})`);
      }

      const data = (await response.json()) as PriceListImportRecord;
      setResult(data);
      setStep(4);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Unknown error';
      setError(
        msg === 'Failed to fetch'
          ? 'Не удалось отправить файл. Пр��верьте подключение и размер файла (до 10 МБ).'
          : msg,
      );
    } finally {
      setLoading(false);
    }
  };

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-3xl gap-6">

        {/* Header */}
        <header className="flex items-center justify-between rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)]">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Price lists / Upload</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.03em]">Upload supplier price list</h1>
          </div>
          <Link
            href="/app/price-lists"
            className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:border-slate-950"
          >
            Cancel
          </Link>
        </header>

        {/* Step indicator */}
        <div className="flex gap-2 px-2">
          {(['1', '2', '3', '4'] as const).map((s, i) => (
            <div key={s} className="flex items-center gap-2">
              <div className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold ${
                step > i + 1
                  ? 'bg-emerald-600 text-white'
                  : step === i + 1
                  ? 'bg-slate-950 text-white'
                  : 'bg-slate-200 text-slate-500'
              }`}>
                {i + 1}
              </div>
              {i < 3 && <div className="h-px w-8 bg-slate-200" />}
            </div>
          ))}
          <div className="ms-3 flex gap-6 text-xs text-slate-500">
            {['Select file', 'Column mapping', 'Preview', 'Done'].map((label, i) => (
              <span key={label} className={step === i + 1 ? 'font-medium text-slate-950' : ''}>{label}</span>
            ))}
          </div>
        </div>

        <div className="rounded-lg border border-slate-200 bg-white p-8 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
          {error && (
            <div className="mb-5 rounded-lg bg-red-50 px-4 py-3 text-sm text-red-700 border border-red-200">
              {error}
            </div>
          )}

          {/* Step 1: Select supplier + file */}
          {step === 1 && (
            <div className="grid gap-5">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 mb-4">Step 1 — Select supplier and file</p>
              </div>

              {suppliersError && (
                <div className="rounded-lg bg-amber-50 px-4 py-3 text-sm text-amber-700 border border-amber-200">
                  {suppliersError} — you can still proceed if you know the supplier.
                </div>
              )}

              <SupplierPicker
                suppliers={suppliers}
                loading={suppliersLoading}
                onSelect={handleSupplierSelect}
              />

              {savedMapping && (
                <div className="flex items-start gap-3 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
                  <span className="mt-0.5 shrink-0 text-emerald-600">✓</span>
                  <span>Saved mapping found — we&rsquo;ll pre-fill column mapping for you.</span>
                </div>
              )}

              <div className="flex flex-col gap-1">
                <label className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
                  Price list file <span className="text-red-500">*</span>
                </label>
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  onChange={(e) => {
                    const f = e.target.files?.[0] ?? null;
                    setFile(f);
                    if (f) void parsePreview(f);
                    else {
                      setPreview(null);
                      setPreviewSkipped(false);
                    }
                  }}
                  className="rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-sm file:me-3 file:rounded-full file:border-0 file:bg-slate-950 file:px-3 file:py-1 file:text-xs file:font-medium file:text-white"
                />
                <p className="text-xs text-slate-400 mt-0.5">Supported formats: .xlsx, .xls, .csv</p>
              </div>

              <div className="flex justify-end pt-2">
                <button
                  onClick={() => {
                    if (!supplierCompanyId || !supplierName) {
                      setError('Please select a supplier.');
                      return;
                    }
                    if (!file) {
                      setError('Please select a file.');
                      return;
                    }
                    setError(null);
                    setStep(2);
                  }}
                  className="rounded-full bg-slate-950 px-6 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  Next →
                </button>
              </div>
            </div>
          )}

          {/* Step 2: Column mapping */}
          {step === 2 && (
            <div className="grid gap-5">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 mb-1">Step 2 — Column mapping</p>
                <p className="text-sm text-slate-600">Select which column in the file corresponds to each field.</p>
              </div>

              <div className="rounded-lg border border-slate-100 bg-slate-50 px-4 py-3 text-sm text-slate-600">
                {savedMapping
                  ? 'Your mapping was pre-filled from a saved profile for this supplier. Adjust if needed.'
                  : 'Open your Excel file to check which column contains each field, then set the letters below.'}
              </div>

              <div className="grid grid-cols-2 gap-4">
                <ColSelect
                  label="Supplier code (article)"
                  value={mapping.supplierCode}
                  onChange={(v) => updateMapping('supplierCode', v)}
                  required
                />
                <ColSelect
                  label="Product name"
                  value={mapping.productName}
                  onChange={(v) => updateMapping('productName', v)}
                  required
                />
                {!mapping.priceTiers && <ColSelect
                  label="Unit price"
                  value={mapping.unitPrice}
                  onChange={(v) => updateMapping('unitPrice', v)}
                  required
                />}
                <fieldset className="flex flex-col gap-1">
                  <legend className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">Currency</legend>
                  <div className="flex gap-1">
                    <select
                      aria-label="Currency source"
                      className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-slate-950"
                      value={mapping.currencyCode && /^[A-Z]{1,2}$/i.test(mapping.currencyCode) ? 'col' : 'fixed'}
                      onChange={(e) => {
                        if (e.target.value === 'col') updateMapping('currencyCode', 'F');
                        else updateMapping('currencyCode', 'USD');
                      }}
                    >
                      <option value="fixed">Fixed</option>
                      <option value="col">Column</option>
                    </select>
                    {mapping.currencyCode && /^[A-Z]{1,2}$/i.test(mapping.currencyCode) ? (
                      <select
                        aria-label="Currency column"
                        className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-slate-950"
                        value={mapping.currencyCode ?? ''}
                        onChange={(e) => updateMapping('currencyCode', e.target.value || null)}
                      >
                        {COLUMN_LETTERS.map((l) => <option key={l} value={l}>{l}</option>)}
                      </select>
                    ) : (
                      <select
                        aria-label="Fixed currency"
                        className="flex-1 rounded-lg border border-slate-300 bg-slate-50 px-3 py-2 text-sm outline-none focus:border-slate-950"
                        value={mapping.currencyCode ?? 'USD'}
                        onChange={(e) => updateMapping('currencyCode', e.target.value)}
                      >
                        {['USD', 'EUR', 'ILS', 'GBP', 'CHF', 'JPY', 'CNY', 'RUB', 'TRY', 'CAD', 'AUD'].map((c) => (
                          <option key={c} value={c}>{c}</option>
                        ))}
                      </select>
                    )}
                  </div>
                </fieldset>
                <ColSelect
                  label="MOQ"
                  value={mapping.moq}
                  onChange={(v) => updateMapping('moq', v)}
                />
                <ColSelect
                  label="Lead time (days)"
                  value={mapping.leadTimeDays}
                  onChange={(v) => updateMapping('leadTimeDays', v)}
                />
                <ColSelect
                  label="Effective from (date)"
                  value={mapping.effectiveFromCol}
                  onChange={(v) => updateMapping('effectiveFromCol', v)}
                />
                <ColSelect
                  label="Effective until (date)"
                  value={mapping.effectiveUntilCol}
                  onChange={(v) => updateMapping('effectiveUntilCol', v)}
                />
              </div>
              <div className="grid grid-cols-2 gap-4">
                <div className="flex flex-col gap-1">
                  <label className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">Header row</label>
                  <input
                    type="number"
                    min={1}
                    value={mapping.headerRow}
                    onChange={(e) => updateMapping('headerRow', parseInt(e.target.value, 10) || 1)}
                    className="rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-sm outline-none focus:border-slate-950"
                  />
                </div>
                <div className="flex flex-col gap-1">
                  <label className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">Data starts at row</label>
                  <input
                    type="number"
                    min={1}
                    value={mapping.dataStartRow}
                    onChange={(e) => updateMapping('dataStartRow', parseInt(e.target.value, 10) || 2)}
                    className="rounded-lg border border-slate-300 bg-slate-50 px-4 py-2 text-sm outline-none focus:border-slate-950"
                  />
                </div>
              </div>
              {/* File preview */}
              {preview && preview.length > 0 && (
                <div>
                  <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500 mb-2">Превью файла (первые {preview.length} строк)</p>
                  <div className="max-h-64 overflow-auto rounded-lg border border-slate-200">
                    <table className="w-full text-xs">
                      <thead>
                        <tr className="sticky top-0 bg-slate-100 text-start">
                          <th className="px-2 py-1 text-[10px] font-medium text-slate-400">#</th>
                          {(preview[0] ?? []).map((_, ci) => {
                            const colLetter = COLUMN_LETTERS[ci] ?? String(ci + 1);
                            const isSelected = [mapping.supplierCode, mapping.productName, mapping.unitPrice, mapping.moq, mapping.leadTimeDays, mapping.effectiveFromCol, mapping.effectiveUntilCol]
                              .filter(Boolean)
                              .includes(colLetter);
                            return (
                              <th key={ci} className={`px-2 py-1 text-[10px] font-bold ${isSelected ? 'bg-indigo-100 text-indigo-700' : 'text-text-2'}`}>
                                {colLetter}
                              </th>
                            );
                          })}
                        </tr>
                      </thead>
                      <tbody>
                        {preview.map((row, ri) => {
                          const isHeader = ri + 1 === mapping.headerRow;
                          const isData = ri + 1 >= mapping.dataStartRow;
                          return (
                            <tr key={ri} className={isHeader ? 'bg-amber-50 font-medium text-amber-950' : isData ? '' : 'text-text-3'}>
                              <td className="px-2 py-1 text-[10px] text-slate-400">{ri + 1}</td>
                              {row.map((cell, ci) => {
                                const colLetter = COLUMN_LETTERS[ci] ?? String(ci + 1);
                                const isSelected = [mapping.supplierCode, mapping.productName, mapping.unitPrice, mapping.moq, mapping.leadTimeDays, mapping.effectiveFromCol, mapping.effectiveUntilCol]
                                  .filter(Boolean)
                                  .includes(colLetter);
                                return (
                                  <td key={ci} className={`max-w-[120px] truncate px-2 py-1 ${isSelected ? 'bg-indigo-50' : ''}`}>
                                    {String(cell ?? '')}
                                  </td>
                                );
                              })}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
              {previewSkipped && (
                <p className="rounded-md border px-3 py-2 text-sm" style={{ background: 'var(--tone-info-bg)', borderColor: 'var(--tone-info-bd)', color: 'var(--tone-info-fg)' }}>
                  Browser preview is skipped for files over 1 MB. The background import still processes the complete file.
                </p>
              )}

              <PriceTierMapping value={mapping.priceTiers} onChange={priceTiers => setMapping(previous => ({ ...previous, priceTiers }))} />
              <div className="flex justify-between pt-2">
                <button
                  onClick={() => setStep(1)}
                  className="rounded-full border border-slate-300 px-6 py-2 text-sm font-medium text-slate-700 hover:border-slate-950"
                >
                  ← Back
                </button>
                <button
                  disabled={!validTierMapping(mapping.priceTiers)}
                  onClick={() => setStep(3)}
                  className="rounded-full bg-slate-950 px-6 py-2 text-sm font-medium text-white hover:bg-slate-800"
                >
                  Next →
                </button>
              </div>
            </div>
          )}

          {/* Step 3: Preview / confirm */}
          {step === 3 && (
            <div className="grid gap-5">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 mb-1">Step 3 — Confirm and import</p>
                <p className="text-sm text-slate-600">Review your settings before uploading.</p>
              </div>
              <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 grid gap-2 text-sm">
                <div className="flex justify-between">
                  <span className="text-slate-500">Supplier</span>
                  <span className="font-medium">{supplierName}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">File</span>
                  <span className="font-medium">{file?.name}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Supplier code col</span>
                  <span className="font-medium">{mapping.supplierCode ?? '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Product name col</span>
                  <span className="font-medium">{mapping.productName ?? '—'}</span>
                </div>
                {mapping.priceTiers ? <PriceTierMappingSummary value={mapping.priceTiers} /> : <div className="flex justify-between">
                  <span className="text-slate-500">Unit price col</span>
                  <span className="font-medium">{mapping.unitPrice ?? '—'}</span>
                </div>}
                <div className="flex justify-between">
                  <span className="text-slate-500">Currency col</span>
                  <span className="font-medium">{mapping.currencyCode ?? '—'}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-500">Data starts row</span>
                  <span className="font-medium">{mapping.dataStartRow}</span>
                </div>
                {mapping.effectiveFromCol && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Effective from col</span>
                    <span className="font-medium">{mapping.effectiveFromCol}</span>
                  </div>
                )}
                {mapping.effectiveUntilCol && (
                  <div className="flex justify-between">
                    <span className="text-slate-500">Effective until col</span>
                    <span className="font-medium">{mapping.effectiveUntilCol}</span>
                  </div>
                )}
              </div>
              <div className="flex justify-between pt-2">
                <button
                  onClick={() => setStep(2)}
                  className="rounded-full border border-slate-300 px-6 py-2 text-sm font-medium text-slate-700 hover:border-slate-950"
                >
                  ← Back
                </button>
                <button
                  onClick={handleSubmit}
                  disabled={loading}
                  className="rounded-full bg-slate-950 px-6 py-2 text-sm font-medium text-white hover:bg-slate-800 disabled:opacity-60"
                >
                  {loading ? 'Uploading…' : 'Confirm and import'}
                </button>
              </div>
            </div>
          )}

          {/* Step 4: Result */}
          {step === 4 && result && (
            <div className="grid gap-5">
              <div>
                <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 mb-1">
                  {shouldPollPriceListImport(result) ? 'Background import' : 'Import result'}
                </p>
                <h2 className="text-2xl font-semibold tracking-[-0.03em]">
                  {result.status === 'queued'
                    ? 'Queued'
                    : result.status === 'processing'
                      ? 'Processing catalog…'
                      : result.status === 'failed'
                        ? 'Import failed'
                        : 'Import complete'}
                </h2>
                <p className="mt-1 text-sm text-slate-500">{result.supplierName}</p>
              </div>
              <div
                className="rounded-lg border p-4"
                style={{ background: 'var(--bg-surface-2)', borderColor: 'var(--border-1)' }}
                aria-live="polite"
              >
                <div className="flex items-center justify-between gap-3 text-sm">
                  <span style={{ color: 'var(--text-2)' }}>
                    {result.status === 'queued'
                      ? 'Waiting for an import worker'
                      : result.status === 'processing'
                        ? `${result.processedRows.toLocaleString()} of ${result.totalRows.toLocaleString()} rows processed`
                        : result.status === 'failed'
                          ? result.failureMessage ?? 'The source file was preserved until retries completed.'
                          : `${result.totalRows.toLocaleString()} rows processed`}
                  </span>
                  <span className="font-mono text-xs tabular-nums" style={{ color: 'var(--text-1)' }}>
                    {priceListProgressValue(result)}%
                  </span>
                </div>
                <div
                  className="mt-3 h-1.5 overflow-hidden rounded-full"
                  style={{ background: 'var(--bg-active)' }}
                  role="progressbar"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={priceListProgressValue(result)}
                  aria-label="Price-list import progress"
                >
                  <div
                    className="h-full bg-[var(--accent)] transition-[width] duration-200 motion-reduce:transition-none"
                    style={{ width: `${priceListProgressValue(result)}%` }}
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <div className="rounded-lg border border-slate-200 bg-slate-50 p-4 text-center">
                  <p className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">Total rows</p>
                  <p className="mt-1 text-2xl font-semibold">{result.totalRows}</p>
                </div>
                <div className="rounded-lg border border-emerald-100 bg-emerald-50 p-4 text-center">
                  <p className="font-mono text-xs uppercase tracking-[0.18em] text-emerald-600">Matched</p>
                  <p className="mt-1 text-2xl font-semibold text-emerald-700">{result.matchedRows}</p>
                </div>
                <div className={`rounded-lg border p-4 text-center ${result.unmatchedRows > 0 ? 'border-amber-100 bg-amber-50' : 'border-slate-200 bg-slate-50'}`}>
                  <p className={`font-mono text-xs uppercase tracking-[0.18em] ${result.unmatchedRows > 0 ? 'text-amber-600' : 'text-slate-500'}`}>Unmatched</p>
                  <p className={`mt-1 text-2xl font-semibold ${result.unmatchedRows > 0 ? 'text-amber-700' : 'text-slate-950'}`}>{result.unmatchedRows}</p>
                </div>
                <div className={`rounded-lg border p-4 text-center ${result.errorRows > 0 ? 'border-red-100 bg-red-50' : 'border-slate-200 bg-slate-50'}`}>
                  <p className={`font-mono text-xs uppercase tracking-[0.18em] ${result.errorRows > 0 ? 'text-red-600' : 'text-slate-500'}`}>Errors</p>
                  <p className={`mt-1 text-2xl font-semibold ${result.errorRows > 0 ? 'text-red-700' : 'text-slate-950'}`}>{result.errorRows}</p>
                </div>
              </div>
              <div className="flex gap-3 pt-2 flex-wrap">
                {!shouldPollPriceListImport(result) && result.status !== 'failed' && result.unmatchedRows > 0 && (
                  <Link
                    href={`/app/price-lists/unmatched/${result.id}`}
                    className="rounded-full bg-amber-600 px-5 py-2 text-sm font-medium text-white hover:bg-amber-700"
                  >
                    Review {result.unmatchedRows} unmatched items →
                  </Link>
                )}
                <Link
                  href="/app/price-lists/upload"
                  className="rounded-full border border-slate-300 px-5 py-2 text-sm font-medium text-slate-700 hover:border-slate-950"
                >
                  Upload another
                </Link>
                <Link
                  href="/app/price-lists"
                  className="rounded-full border border-slate-300 px-5 py-2 text-sm font-medium text-slate-700 hover:border-slate-950"
                >
                  Price lists
                </Link>
              </div>
            </div>
          )}
        </div>
      </section>
    </main>
  );
}
