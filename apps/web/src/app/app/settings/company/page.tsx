'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CompanyLogo } from '@/components/company-logo';
import { useLocale } from '@/components/providers';
import { processLogo } from '@/lib/image-utils';

interface CompanySettings {
  name: string;
  logoUrl: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  taxId: string | null;
  bankDetails: string | null;
  defaultDocumentLanguage: string | null;
  // Tenant-level fields (BUG-107). country is read-only — changes affect
  // VAT/legal and need a separate flow.
  country: string;
  defaultLocale: string;
  defaultCurrency: string;
}

const SUPPORTED_LOCALES = [
  { code: 'ru', label: 'Русский (ru)' },
  { code: 'en', label: 'English (en)' },
  { code: 'he', label: 'עברית (he)' },
] as const;

const COMMON_CURRENCIES = ['USD', 'EUR', 'ILS', 'GBP', 'RUB', 'CHF', 'CNY', 'JPY', 'AED', 'TRY'] as const;

async function getSettings(): Promise<CompanySettings> {
  const res = await fetch('/api/settings/company', { credentials: 'include' });
  if (!res.ok) throw new Error('Failed to load company settings');
  return res.json() as Promise<CompanySettings>;
}

async function saveSettings(patch: Partial<CompanySettings>) {
  const res = await fetch('/api/settings/company', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
    credentials: 'include',
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(err?.message ?? 'Failed to save');
  }
  return res.json() as Promise<CompanySettings>;
}

const MAX_LOGO_BYTES = 5 * 1024 * 1024; // 5MB before processing

export default function CompanySettingsPage() {
  const router = useRouter();
  const { t } = useLocale();
  const s = t.settings.company;
  const [settings, setSettings] = useState<CompanySettings | null>(null);
  const [loadFailed, setLoadFailed] = useState(false);
  const [name, setName] = useState('');
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [address, setAddress] = useState('');
  const [phone, setPhone] = useState('');
  const [email, setEmail] = useState('');
  const [taxId, setTaxId] = useState('');
  const [bankDetails, setBankDetails] = useState('');
  const [defaultDocumentLanguage, setDefaultDocumentLanguage] = useState('');
  const [defaultLocale, setDefaultLocale] = useState('en');
  const [defaultCurrency, setDefaultCurrency] = useState('USD');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [freezing, setFreezing] = useState(false);
  const [freezeError, setFreezeError] = useState<string | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getSettings()
      .then((s) => {
        setSettings(s);
        setName(s.name);
        setLogoUrl(s.logoUrl);
        setAddress(s.address ?? '');
        setPhone(s.phone ?? '');
        setEmail(s.email ?? '');
        setTaxId(s.taxId ?? '');
        setBankDetails(s.bankDetails ?? '');
        setDefaultDocumentLanguage(s.defaultDocumentLanguage ?? '');
        setDefaultLocale(s.defaultLocale);
        setDefaultCurrency(s.defaultCurrency);
      })
      .catch(() => { setLoadFailed(true); setMessage({ type: 'err', text: s.loadError }); });
  }, []);

  const handleFileChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_LOGO_BYTES) {
      setMessage({ type: 'err', text: s.logoSizeError });
      e.target.value = '';
      return;
    }

    void processLogo(file)
      .then((dataUrl) => {
        setLogoUrl(dataUrl);
        setMessage(null);
      })
      .catch(() => {
        const reader = new FileReader();
        reader.onload = () => { setLogoUrl(reader.result as string); setMessage(null); };
        reader.readAsDataURL(file);
      });
  }, []);

  async function handleSave() {
    if (!name.trim()) {
      setMessage({ type: 'err', text: s.nameRequired });
      return;
    }

    setSaving(true);
    setMessage(null);

    try {
      const updated = await saveSettings({
        name: name.trim(),
        logoUrl,
        address: address.trim() || null,
        phone: phone.trim() || null,
        email: email.trim() || null,
        taxId: taxId.trim() || null,
        bankDetails: bankDetails.trim() || null,
        defaultDocumentLanguage: defaultDocumentLanguage || null,
        // BUG-107: tenant-level locale/currency are now editable here.
        // Country stays read-only (separate flow needed for VAT/legal).
        defaultLocale,
        defaultCurrency,
      } as Partial<CompanySettings>);
      setSettings(updated);
      setMessage({ type: 'ok', text: s.saved });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : s.saveError });
    } finally {
      setSaving(false);
    }
  }

  function handleRemoveLogo() {
    setLogoUrl(null);
    if (fileInputRef.current) fileInputRef.current.value = '';
  }

  if (!settings) {
    return (
      <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
        <section className="mx-auto grid max-w-xl gap-6">
          <header className="rounded-lg card-surface border p-6">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.eyebrow}</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{s.heading}</h1>
          </header>
          {loadFailed ? (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-8 text-center dark:border-amber-800 dark:bg-amber-950/30">
              <p className="text-sm font-medium text-amber-800 dark:text-amber-300">{s.loadError}</p>
              <button
                type="button"
                onClick={() => window.location.reload()}
                className="mt-4 rounded-full border border-amber-300 bg-white px-5 py-2 text-sm font-medium text-amber-700 transition hover:bg-amber-50 dark:border-amber-800 dark:bg-transparent dark:text-amber-300 dark:hover:bg-amber-950/30"
              >
                Retry
              </button>
            </div>
          ) : (
            <div className="mx-auto pt-10 text-center text-sm text-text-3">Loading…</div>
          )}
        </section>
      </main>
    );
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-xl gap-6">

        {/* Header */}
        <header className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.eyebrow}</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{s.heading}</h1>
          <p className="mt-1 text-sm text-text-3">{s.description}</p>
        </header>

        {/* Logo */}
        <article className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.logo}</p>
          <div className="mt-4 flex items-center gap-5">
            <div className="flex h-16 w-40 items-center justify-start rounded-lg border border-border-1 bg-surface-2 px-4">
              <CompanyLogo variant="light" height={32} name={name || settings.name} logoUrl={logoUrl} />
            </div>
            <div className="grid gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
              >
                {s.uploadLogo}
              </button>
              {logoUrl && (
                <button
                  type="button"
                  onClick={handleRemoveLogo}
                  className="rounded-full border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-600 transition hover:border-red-400 hover:bg-red-50 dark:border-red-800 dark:bg-transparent dark:text-red-400 dark:hover:bg-red-950/30"
                >
                  {s.removeLogo}
                </button>
              )}
              <p className="text-xs text-text-3">{s.logoHint}</p>
            </div>
            <input
              ref={fileInputRef}
              type="file"
              accept="image/png,image/svg+xml,image/webp"
              className="hidden"
              onChange={handleFileChange}
            />
          </div>
        </article>

        {/* Name */}
        <article className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.companyName}</p>
          <div className="mt-4 grid gap-1.5">
            <label className="text-sm font-medium text-text-2" htmlFor="companyName">
              {s.nameLabel}
            </label>
            <input
              id="companyName"
              type="text"
              value={name}
              onChange={(e) => setName(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              placeholder={s.namePlaceholder}
            />
          </div>
        </article>

        {/* Company details */}
        <article className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.details}</p>
          <p className="mt-1 text-xs text-text-3">{s.detailsHint}</p>
          <div className="mt-4 grid gap-4">
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-text-2" htmlFor="address">{s.address}</label>
              <input
                id="address"
                type="text"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
                placeholder={s.addressPlaceholder}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-1.5">
                <label className="text-sm font-medium text-text-2" htmlFor="phone">{s.phone}</label>
                <input
                  id="phone"
                  type="text"
                  value={phone}
                  onChange={(e) => setPhone(e.target.value)}
                  placeholder={s.phonePlaceholder}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
              <div className="grid gap-1.5">
                <label className="text-sm font-medium text-text-2" htmlFor="companyEmail">{s.email}</label>
                <input
                  id="companyEmail"
                  type="email"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder={s.emailPlaceholder}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
            </div>
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-text-2" htmlFor="taxId">{s.taxId}</label>
              <input
                id="taxId"
                type="text"
                value={taxId}
                onChange={(e) => setTaxId(e.target.value)}
                placeholder={s.taxIdPlaceholder}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-text-2" htmlFor="bankDetails">{s.bankDetails}</label>
              <textarea
                id="bankDetails"
                value={bankDetails}
                onChange={(e) => setBankDetails(e.target.value)}
                rows={3}
                placeholder={s.bankDetailsPlaceholder}
                className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>
        </article>

        {/* Locale & region (BUG-107) — country is read-only; locale + currency are editable */}
        <article className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Locale & region</p>
          <p className="mt-1 text-xs text-text-3">
            Set when the workspace was created. Country is locked because VAT rules and legal documents depend on it. Locale and currency can be changed below; they affect new documents and reporting.
          </p>
          <div className="mt-4 grid gap-4">
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-text-2" htmlFor="country">Country</label>
              <input
                id="country"
                type="text"
                value={settings.country}
                disabled
                readOnly
                className="rounded-lg border border-border-1 bg-surface-2 px-4 py-2.5 text-sm text-text-2 cursor-not-allowed"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div className="grid gap-1.5">
                <label className="text-sm font-medium text-text-2" htmlFor="defaultLocale">Default interface language</label>
                <select
                  id="defaultLocale"
                  value={defaultLocale}
                  onChange={(e) => setDefaultLocale(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                >
                  {SUPPORTED_LOCALES.map((l) => (
                    <option key={l.code} value={l.code}>{l.label}</option>
                  ))}
                </select>
              </div>
              <div className="grid gap-1.5">
                <label className="text-sm font-medium text-text-2" htmlFor="defaultCurrency">Default currency</label>
                <select
                  id="defaultCurrency"
                  value={defaultCurrency}
                  onChange={(e) => setDefaultCurrency(e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                >
                  {COMMON_CURRENCIES.map((c) => (
                    <option key={c} value={c}>{c}</option>
                  ))}
                  {!COMMON_CURRENCIES.includes(defaultCurrency as typeof COMMON_CURRENCIES[number]) && (
                    <option value={defaultCurrency}>{defaultCurrency}</option>
                  )}
                </select>
              </div>
            </div>
          </div>
        </article>

        {/* Default document language */}
        <article className="rounded-lg card-surface border p-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.defaultDocumentLanguageLabel}</p>
          <p className="mt-1 text-xs text-text-3">{s.defaultDocumentLanguageHint}</p>
          <div className="mt-4">
            <select
              value={defaultDocumentLanguage}
              onChange={(e) => setDefaultDocumentLanguage(e.target.value)}
              className="w-full rounded-lg border border-slate-300 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="">{s.defaultDocumentLanguageAuto}</option>
              <option value="ru">Русский (ru)</option>
              <option value="en">English (en)</option>
              <option value="he">עברית (he)</option>
            </select>
          </div>
        </article>

        {/* Save */}
        <div className="flex items-center justify-between">
          {message ? (
            <p className={`text-sm font-medium ${message.type === 'ok' ? 'text-emerald-700' : 'text-red-600'}`}>
              {message.text}
            </p>
          ) : (
            <span />
          )}
          <button
            type="button"
            onClick={handleSave}
            disabled={saving}
            className="rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50"
          >
            {saving ? s.saving : s.saveButton}
          </button>
        </div>

        {/* Danger zone — Deactivate portal */}
        <article className="rounded-lg border border-red-200 bg-red-50 p-6 dark:border-red-900/40 dark:bg-red-950/30">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-red-500 dark:text-red-300">Danger zone</p>
          <h2 className="mt-2 text-sm font-semibold text-red-800 dark:text-red-300">Deactivate portal</h2>
          <p className="mt-1 text-xs text-red-600 dark:text-red-300">
            Deactivating the portal will block access for all users. Your data will be preserved
            and you can reactivate at any time. Only an administrator can reactivate.
          </p>
          {freezeError && <p className="mt-2 text-xs text-red-700 dark:text-red-300">{freezeError}</p>}
          <button
            type="button"
            disabled={freezing}
            onClick={async () => {
              if (!confirm('Deactivate the portal?\n\nAll users will lose access immediately. You can reactivate later.')) return;
              setFreezing(true);
              setFreezeError(null);
              try {
                const res = await fetch('/api/proxy/tenants/me/freeze', {
                  method: 'POST',
                  credentials: 'include',
                });
                if (!res.ok) {
                  const data = (await res.json().catch(() => null)) as { message?: string } | null;
                  setFreezeError(data?.message ?? 'Failed to deactivate');
                  setFreezing(false);
                  return;
                }
                router.refresh();
              } catch {
                setFreezeError('Network error');
                setFreezing(false);
              }
            }}
            className="mt-4 rounded-full bg-red-600 px-5 py-2 text-sm font-medium text-white transition hover:bg-red-700 disabled:opacity-50"
          >
            {freezing ? 'Deactivating...' : 'Deactivate portal'}
          </button>
        </article>

      </section>
    </main>
  );
}
