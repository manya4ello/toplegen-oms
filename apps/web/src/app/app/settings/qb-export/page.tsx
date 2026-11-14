'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';

interface QuickBooksAccountMapping {
  salesRevenue: string;
  accountsReceivable: string;
  costOfGoods: string;
  freightLandedCost: string;
  accountsPayable: string;
  customerDeposits: string;
}

type MappingKey = keyof QuickBooksAccountMapping;

interface FieldMeta {
  key: MappingKey;
  label: string;
  helper: string;
  placeholder: string;
}

const FIELDS: FieldMeta[] = [
  {
    key: 'salesRevenue',
    label: 'Sales Revenue',
    helper: 'Income from sales to clients',
    placeholder: 'e.g. 4000',
  },
  {
    key: 'accountsReceivable',
    label: 'Accounts Receivable',
    helper: 'Money owed to you by clients',
    placeholder: 'e.g. 1200',
  },
  {
    key: 'costOfGoods',
    label: 'Cost of Goods Sold',
    helper: 'Purchase cost of products sold',
    placeholder: 'e.g. 5000',
  },
  {
    key: 'freightLandedCost',
    label: 'Freight & Landed Costs',
    helper: 'Shipping, customs, and import costs',
    placeholder: 'e.g. 5010',
  },
  {
    key: 'accountsPayable',
    label: 'Accounts Payable',
    helper: 'Money you owe to suppliers',
    placeholder: 'e.g. 2000',
  },
  {
    key: 'customerDeposits',
    label: 'Customer Deposits / Advances',
    helper: 'Prepayments received from clients',
    placeholder: 'e.g. 2100',
  },
];

const EMPTY_MAPPING: QuickBooksAccountMapping = {
  salesRevenue: '',
  accountsReceivable: '',
  costOfGoods: '',
  freightLandedCost: '',
  accountsPayable: '',
  customerDeposits: '',
};

/** 1–6 digits only */
function isValidCode(value: string): boolean {
  return /^\d{1,6}$/.test(value.trim());
}

function allFilled(mapping: QuickBooksAccountMapping): boolean {
  return Object.values(mapping).every((v) => v.trim() !== '');
}

function allValid(mapping: QuickBooksAccountMapping): boolean {
  return Object.values(mapping).every((v) => v.trim() === '' || isValidCode(v));
}

export default function QbExportPage() {
  // ── Download section state ──────────────────────────────────────────────
  const [type, setType] = useState('invoice');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');

  // ── Mapping section state ───────────────────────────────────────────────
  const [mapping, setMapping] = useState<QuickBooksAccountMapping>(EMPTY_MAPPING);
  const [touched, setTouched] = useState<Partial<Record<MappingKey, boolean>>>({});
  const [mappingLoading, setMappingLoading] = useState(true);
  const [mappingExists, setMappingExists] = useState(false);
  const [saving, setSaving] = useState(false);
  const [saveMessage, setSaveMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(
    null,
  );

  useEffect(() => {
    fetch('/api/proxy/integrations/config/quickbooks/account-mapping', {
      credentials: 'include',
    })
      .then((r) => {
        if (!r.ok) throw new Error(`HTTP ${r.status}`);
        return r.json() as Promise<{ mapping: QuickBooksAccountMapping | null }>;
      })
      .then(({ mapping: loaded }) => {
        if (loaded) {
          setMapping(loaded);
          setMappingExists(true);
        }
      })
      .catch(() => {
        // non-fatal — leave empty
      })
      .finally(() => setMappingLoading(false));
  }, []);

  function handleFieldChange(key: MappingKey, value: string) {
    // Allow only digits, max 6
    const cleaned = value.replace(/\D/g, '').slice(0, 6);
    setMapping((prev) => ({ ...prev, [key]: cleaned }));
    setSaveMessage(null);
  }

  function handleFieldBlur(key: MappingKey) {
    setTouched((prev) => ({ ...prev, [key]: true }));
  }

  async function handleSaveMapping(e: React.FormEvent) {
    e.preventDefault();
    // Touch all fields to show errors
    const allTouched: Partial<Record<MappingKey, boolean>> = {};
    FIELDS.forEach((f) => {
      allTouched[f.key] = true;
    });
    setTouched(allTouched);

    if (!allFilled(mapping) || !allValid(mapping)) return;

    setSaving(true);
    setSaveMessage(null);
    try {
      const res = await fetch('/api/proxy/integrations/config/quickbooks/account-mapping', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(mapping),
      });
      if (!res.ok) {
        const err = (await res.json().catch(() => null)) as { message?: string } | null;
        throw new Error(err?.message ?? `HTTP ${res.status}`);
      }
      const { mapping: saved } = (await res.json()) as { mapping: QuickBooksAccountMapping };
      setMapping(saved);
      setMappingExists(true);
      setSaveMessage({
        type: 'ok',
        text: 'Mapping saved. Your next CSV export will use these codes.',
      });
    } catch (err) {
      setSaveMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save mapping.',
      });
    } finally {
      setSaving(false);
    }
  }

  const canSave = allFilled(mapping) && allValid(mapping);

  const params = new URLSearchParams({ type });
  if (dateFrom) params.set('dateFrom', dateFrom);
  if (dateTo) params.set('dateTo', dateTo);
  const downloadHref = `/api/reports/qb-export?${params.toString()}`;

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-3xl gap-6">
        {/* Header */}
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 dark:bg-slate-900/85 dark:border-slate-700/70">
          <div className="flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
            <div>
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
                Settings → QuickBooks
              </p>
              <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em] text-balance">
                QuickBooks Export
              </h1>
              <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600 dark:text-slate-400">
                Download a CSV file for import into QuickBooks. Configure account codes below so
                the export maps directly to your chart of accounts.
              </p>
            </div>
            <Link
              href="/app/settings/integrations"
              className="w-fit rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-400 dark:hover:text-slate-100"
            >
              Back
            </Link>
          </div>
        </header>

        {/* ── OMS / QB Boundary ───────────────────────────────────────────── */}
        <div className="rounded-lg card-surface border p-6 dark:bg-slate-900/85 dark:border-slate-700/70">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
            How it works
          </p>
          <h2 className="mt-1 text-lg font-semibold">OMS ↔ QuickBooks boundary</h2>
          <p className="mt-2 text-sm text-slate-500 dark:text-slate-400">
            Toplegen is your operational system of record. QuickBooks is your accounting system. They serve different purposes.
          </p>
          <div className="mt-5 grid gap-4 sm:grid-cols-3">
            {[
              {
                title: 'Lives in Toplegen',
                color: 'border-slate-200 bg-slate-50 dark:border-slate-700 dark:bg-slate-800/50',
                labelColor: 'text-slate-600 dark:text-slate-400',
                items: ['RFQs and quotations', 'Sales orders and fulfillment', 'Purchase orders', 'Shipments and logistics', 'Inventory movements', 'CRM (companies, contacts)', 'Price lists and landed cost'],
              },
              {
                title: 'Exported to QuickBooks',
                color: 'border-blue-100 bg-blue-50 dark:border-blue-900/50 dark:bg-blue-950/30',
                labelColor: 'text-blue-600 dark:text-blue-400',
                items: ['Sales invoices (from confirmed orders)', 'Bills (from purchase orders)', 'Payments (from settled balances)', 'Landed cost allocations'],
              },
              {
                title: 'Lives in QuickBooks only',
                color: 'border-amber-100 bg-amber-50 dark:border-amber-900/50 dark:bg-amber-950/30',
                labelColor: 'text-amber-600 dark:text-amber-400',
                items: ['Chart of accounts', 'Tax filings and VAT', 'Bank reconciliation', 'Payroll', 'Financial statements (P&L, balance sheet)'],
              },
            ].map((col) => (
              <div key={col.title} className={`rounded-lg border p-4 ${col.color}`}>
                <p className={`font-mono text-[10px] uppercase tracking-[0.2em] font-medium ${col.labelColor}`}>
                  {col.title}
                </p>
                <ul className="mt-3 grid gap-1.5">
                  {col.items.map((item) => (
                    <li key={item} className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
                      <span className="mt-0.5 shrink-0 text-text-3">·</span>
                      {item}
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <div className="mt-5 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 dark:border-slate-700 dark:bg-slate-800/50">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300">One-time QuickBooks setup</p>
            <p className="mt-1 text-xs text-slate-500 dark:text-slate-400">
              Before your first export, open QuickBooks → Chart of Accounts and note the account codes for the 6 categories below.
              Enter them in the Account Mapping section. This only needs to be done once.
            </p>
          </div>
        </div>

        {/* ── Account Mapping ──────────────────────────────────────────────── */}
        <div className="rounded-lg card-surface border p-6 dark:bg-slate-900/85 dark:border-slate-700/70">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
            Chart of Accounts
          </p>
          <h2 className="mt-1 text-lg font-semibold">Account Mapping</h2>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Enter your QuickBooks account codes. Each is a number from your chart of accounts.
          </p>

          {/* Fault-isolation notice */}
          <p className="mt-3 text-xs text-slate-400 dark:text-slate-500">
            If these codes are wrong, only the CSV export is affected — the rest of the system
            continues to work normally.
          </p>

          {/* Optional info banner — shown when not yet configured */}
          {!mappingLoading && !mappingExists && (
            <div className="mt-4 rounded-lg border border-blue-200 bg-blue-50 px-4 py-3 text-sm text-blue-700 dark:bg-blue-950/30 dark:border-blue-800 dark:text-blue-300">
              Account mapping is optional. Without it, the CSV export will use generic labels
              that you&apos;ll need to map manually in QuickBooks.
            </div>
          )}

          {mappingLoading ? (
            <p className="mt-6 text-sm text-text-3">Loading…</p>
          ) : (
            <form onSubmit={(e) => void handleSaveMapping(e)} noValidate>
              <div className="mt-6 grid gap-5 sm:grid-cols-2">
                {FIELDS.map((field) => {
                  const value = mapping[field.key];
                  const isTouched = touched[field.key] ?? false;
                  const hasError = isTouched && value.trim() !== '' && !isValidCode(value);
                  const isMissing = isTouched && value.trim() === '';

                  return (
                    <div key={field.key} className="grid gap-1">
                      <label
                        htmlFor={field.key}
                        className="text-sm font-medium text-slate-700 dark:text-slate-300"
                      >
                        {field.label}
                      </label>
                      <input
                        id={field.key}
                        type="text"
                        inputMode="numeric"
                        value={value}
                        onChange={(e) => handleFieldChange(field.key, e.target.value)}
                        onBlur={() => handleFieldBlur(field.key)}
                        placeholder={field.placeholder}
                        className={`rounded-lg border px-3 py-2.5 text-sm bg-white text-slate-950 outline-none transition focus:ring-2 dark:bg-slate-800 dark:text-slate-100 ${
                          hasError || isMissing
                            ? 'border-red-400 focus:border-red-400 focus:ring-red-100 dark:border-red-500 dark:focus:ring-red-900/40'
                            : 'border-slate-200 focus:border-slate-400 focus:ring-slate-100 dark:border-slate-700 dark:focus:border-slate-500 dark:focus:ring-slate-700/40'
                        }`}
                      />
                      {hasError && (
                        <p className="text-xs text-red-500">Enter 1–6 digits only</p>
                      )}
                      {isMissing && (
                        <p className="text-xs text-red-500">This field is required</p>
                      )}
                      {!hasError && !isMissing && (
                        <p className="text-xs text-slate-400 dark:text-slate-500">{field.helper}</p>
                      )}
                    </div>
                  );
                })}
              </div>

              <div className="mt-6 flex flex-wrap items-center gap-4">
                <button
                  type="submit"
                  disabled={saving || !canSave}
                  className="rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
                >
                  {saving ? 'Saving…' : 'Save mapping'}
                </button>

                {saveMessage && (
                  <p
                    className={`text-sm font-medium ${
                      saveMessage.type === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                    }`}
                  >
                    {saveMessage.text}
                  </p>
                )}
              </div>
            </form>
          )}
        </div>

        {/* ── CSV Download ─────────────────────────────────────────────────── */}
        <div className="rounded-lg card-surface border p-6 dark:bg-slate-900/85 dark:border-slate-700/70">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
            Export
          </p>
          <h2 className="mt-1 text-lg font-semibold">Download CSV</h2>

          <div className="mt-5 grid gap-5">
            <div className="grid gap-2">
              <label className="text-sm font-medium text-slate-700 dark:text-slate-300" htmlFor="qb-type">
                Document type
              </label>
              <select
                id="qb-type"
                value={type}
                onChange={(e) => setType(e.target.value)}
                className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-950 shadow-sm focus:outline-none focus:ring-2 focus:ring-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <option value="invoice">Sales Invoices (Orders)</option>
                <option value="bill">Bills (Purchase Orders)</option>
                <option value="payment">Payments (Settled balances)</option>
              </select>
            </div>

            <div className="grid gap-4 sm:grid-cols-2">
              <div className="grid gap-2">
                <label
                  className="text-sm font-medium text-slate-700 dark:text-slate-300"
                  htmlFor="qb-date-from"
                >
                  Date from
                </label>
                <input
                  id="qb-date-from"
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-950 shadow-sm focus:outline-none focus:ring-2 focus:ring-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
              <div className="grid gap-2">
                <label
                  className="text-sm font-medium text-slate-700 dark:text-slate-300"
                  htmlFor="qb-date-to"
                >
                  Date to
                </label>
                <input
                  id="qb-date-to"
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm text-slate-950 shadow-sm focus:outline-none focus:ring-2 focus:ring-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
            </div>

            <div className="pt-2">
              <a
                href={downloadHref}
                className="inline-flex items-center gap-2 rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
              >
                Download CSV
              </a>
              <p className="mt-3 text-xs text-slate-500 dark:text-slate-400">
                Leave dates blank to export all records. The file can be imported into QuickBooks
                Online or Desktop.
              </p>
            </div>
          </div>
        </div>
      </section>
    </main>
  );
}
