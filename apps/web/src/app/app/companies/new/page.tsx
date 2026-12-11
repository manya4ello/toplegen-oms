'use client';

import Link from 'next/link';
import { useState } from 'react';
import { useLocale } from '@/components/providers';
import { CompanyFieldChoices, type CompanyChoices } from '../company-field-choices';

// ─── Constants ────────────────────────────────────────────────────────────────

const ROLE_OPTIONS = [
  { value: 'customer', label: 'Customer' },
  { value: 'supplier', label: 'Supplier' },
];

const CHANNEL_PLATFORMS = [
  { value: 'telegram', label: 'Telegram' },
  { value: 'whatsapp', label: 'WhatsApp' },
  { value: 'email', label: 'Email' },
];

const CAPABILITIES = [
  { value: 'order_status', label: 'Order status updates' },
  { value: 'rfq_reply', label: 'RFQ replies' },
  { value: 'payment_due', label: 'Payment reminders' },
  { value: 'general', label: 'General notifications' },
];

// ─── Types ────────────────────────────────────────────────────────────────────

interface CompanyForm extends CompanyChoices {
  displayName: string;
  legalName: string;
  taxId: string;
  roles: string[];
}

interface ContactForm {
  name: string;
  title: string;
  email: string;
  phone: string;
}

interface ChannelForm {
  platform: string;
  identifier: string;
  label: string;
  capabilities: string[];
}

interface Summary {
  companyId: string;
  companyName: string;
  contactAdded: boolean;
  contactName: string;
  channelAdded: boolean;
  channelPlatform: string;
}

// ─── Step Indicator ───────────────────────────────────────────────────────────

function StepIndicator({ current, total }: { current: number; total: number }) {
  return (
    <div className="flex items-center justify-center gap-2">
      {Array.from({ length: total }, (_, i) => {
        const step = i + 1;
        const isDone = step < current;
        const isActive = step === current;
        return (
          <div key={step} className="flex items-center gap-2">
            <div
              className={`flex h-7 w-7 items-center justify-center rounded-full text-xs font-semibold transition-all ${
                isActive
                  ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950'
                  : isDone
                  ? 'bg-emerald-500 text-white'
                  : 'border border-slate-300 bg-white text-slate-400 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-500'
              }`}
            >
              {isDone ? '✓' : step}
            </div>
            {step < total && (
              <div
                className={`h-px w-8 transition-all ${
                  isDone ? 'bg-emerald-500' : 'bg-slate-200 dark:bg-slate-700'
                }`}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

// ─── Input helpers ────────────────────────────────────────────────────────────

const inputCls =
  'w-full rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm text-slate-950 placeholder:text-slate-400 outline-none transition focus:border-slate-950 focus:ring-2 focus:ring-slate-950/10 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100 dark:focus:border-slate-400';

const labelCls = 'text-xs font-medium text-slate-600 dark:text-slate-400';

const btnPrimary =
  'rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-200';

const btnSkip =
  'rounded-full border border-slate-300 px-6 py-2.5 text-sm text-slate-600 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-600 dark:text-slate-400 dark:hover:border-slate-300 dark:hover:text-slate-100';

// ─── Step 1: Company ──────────────────────────────────────────────────────────

function StepCompany({
  onNext,
}: {
  onNext: (companyId: string, displayName: string) => void;
}) {
  const { t } = useLocale();
  const s = t.pages.newCompany;
  const [form, setForm] = useState<CompanyForm>({
    displayName: '',
    legalName: '',
    countryCode: '',
    taxId: '',
    city: '',
    manager: '',
    managerUserId: null,
    roles: ['customer'],
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  const [cityPending, setCityPending] = useState(false);

  function toggleRole(role: string) {
    setForm((prev) => ({
      ...prev,
      roles: prev.roles.includes(role)
        ? prev.roles.filter((r) => r !== role)
        : [...prev.roles, role],
    }));
  }

  async function handleNext() {
    if (!form.displayName.trim()) {
      setError(s.errDisplayNameRequired);
      return;
    }
    setError(null);
    setIsPending(true);

    try {
      const res = await fetch('/api/proxy/companies', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          displayName: form.displayName.trim(),
          legalName: form.legalName.trim() || undefined,
          countryCode: form.countryCode || undefined,
          taxId: form.taxId.trim() || undefined,
          city: form.city.trim() || undefined,
          managerUserId: form.managerUserId,
          roles: form.roles,
          isActive: true,
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        company?: { id?: string };
        companyId?: string;
        message?: string;
      } | null;

      const companyId = payload?.company?.id ?? payload?.companyId;

      if (!res.ok || !companyId) {
        setError(payload?.message ?? s.errGeneral);
        return;
      }

      onNext(companyId, form.displayName.trim());
    } catch {
      setError(s.errNetwork);
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="grid gap-5">
      <div>
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 dark:text-slate-400">
          Step 1 of 3
        </p>
        <h2 className="mt-1 text-2xl font-semibold tracking-[-0.03em] text-slate-950 dark:text-slate-100">
          {s.step1Title}
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {s.step1Subtitle}
        </p>
      </div>

      <div className="grid gap-4">
        <div className="grid gap-1.5">
          <label className={labelCls}>
            {s.fieldDisplayName} <span className="text-red-500">*</span>
          </label>
          <input
            className={inputCls}
            placeholder="e.g. Acme Corp"
            value={form.displayName}
            onChange={(e) => setForm((prev) => ({ ...prev, displayName: e.target.value }))}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <label className={labelCls}>{s.fieldLegalName}</label>
            <input
              className={inputCls}
              placeholder={s.fieldLegalNamePlaceholder}
              value={form.legalName}
              onChange={(e) => setForm((prev) => ({ ...prev, legalName: e.target.value }))}
            />
          </div>
          <div className="grid gap-1.5">
            <label className={labelCls}>{s.fieldTaxId}</label>
            <input
              className={inputCls}
              placeholder={s.fieldTaxIdPlaceholder}
              value={form.taxId}
              onChange={(e) => setForm((prev) => ({ ...prev, taxId: e.target.value }))}
            />
          </div>

          <CompanyFieldChoices creating value={form} disabled={isPending} cityPending={cityPending}
            onCityPending={setCityPending} onChange={patch => setForm(current => ({ ...current, ...patch }))} />
        </div>

        <div className="grid gap-1.5">
          <label className={labelCls}>{s.fieldRoles}</label>
          <div className="flex flex-wrap gap-2">
            {ROLE_OPTIONS.map((role) => (
              <button
                key={role.value}
                type="button"
                onClick={() => toggleRole(role.value)}
                className={`rounded-full border px-4 py-1.5 text-xs font-medium uppercase tracking-[0.18em] transition ${
                  form.roles.includes(role.value)
                    ? 'border-slate-950 bg-slate-950 text-white dark:border-white dark:bg-white dark:text-slate-950'
                    : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-400'
                }`}
              >
                {role.value === 'customer' ? s.roleCustomer : s.roleSupplier}
              </button>
            ))}
          </div>
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600 dark:border-red-900 dark:bg-red-950/30 dark:text-red-400">
          {error}
        </p>
      )}

      <div className="flex items-center justify-between">
        <Link
          href="/app/companies"
          className={btnSkip}
        >
          {s.btnCancel}
        </Link>
        <button
          type="button"
          onClick={() => void handleNext()}
          disabled={isPending || cityPending}
          className={btnPrimary}
        >
          {isPending ? '…' : s.btnNext}
        </button>
      </div>
    </div>
  );
}

// ─── Step 2: Contact ──────────────────────────────────────────────────────────

function StepContact({
  companyId,
  onNext,
  onSkip,
}: {
  companyId: string;
  onNext: (contactName: string) => void;
  onSkip: () => void;
}) {
  const { t } = useLocale();
  const s = t.pages.newCompany;
  const [form, setForm] = useState<ContactForm>({
    name: '',
    title: '',
    email: '',
    phone: '',
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  async function handleNext() {
    if (!form.name.trim()) {
      setError(s.fieldContactName + ' is required.');
      return;
    }
    setError(null);
    setIsPending(true);

    try {
      const res = await fetch(`/api/proxy/companies/${companyId}/contacts`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fullName: form.name.trim(),
          positionTitle: form.title.trim() || '',
          email: form.email.trim() || '',
          phone: form.phone.trim() || '',
          isPrimary: true,
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        message?: string;
      } | null;

      if (!res.ok) {
        setError(payload?.message ?? s.errGeneral);
        return;
      }

      onNext(form.name.trim());
    } catch {
      setError(s.errNetwork);
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="grid gap-5">
      <div>
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 dark:text-slate-400">
          Step 2 of 3
        </p>
        <h2 className="mt-1 text-2xl font-semibold tracking-[-0.03em] text-slate-950 dark:text-slate-100">
          {s.step2Title}
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {s.step2Subtitle}
        </p>
      </div>

      <div className="grid gap-4">
        <div className="grid gap-1.5">
          <label className={labelCls}>{s.fieldContactName}</label>
          <input
            className={inputCls}
            placeholder="e.g. Jane Smith"
            value={form.name}
            onChange={(e) => setForm((prev) => ({ ...prev, name: e.target.value }))}
          />
        </div>

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="grid gap-1.5">
            <label className={labelCls}>{s.fieldContactTitle}</label>
            <input
              className={inputCls}
              placeholder="e.g. Procurement Manager"
              value={form.title}
              onChange={(e) => setForm((prev) => ({ ...prev, title: e.target.value }))}
            />
          </div>

          <div className="grid gap-1.5">
            <label className={labelCls}>{s.fieldContactEmail}</label>
            <input
              type="email"
              className={inputCls}
              placeholder="jane@example.com"
              value={form.email}
              onChange={(e) => setForm((prev) => ({ ...prev, email: e.target.value }))}
            />
          </div>

          <div className="grid gap-1.5">
            <label className={labelCls}>{s.fieldContactPhone}</label>
            <input
              type="tel"
              className={inputCls}
              placeholder="+1 555 000 0000"
              value={form.phone}
              onChange={(e) => setForm((prev) => ({ ...prev, phone: e.target.value }))}
            />
          </div>
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600 dark:border-red-900 dark:bg-red-950/30 dark:text-red-400">
          {error}
        </p>
      )}

      <div className="flex items-center justify-between">
        <button type="button" onClick={onSkip} className={btnSkip}>
          {s.btnSkip}
        </button>
        <button
          type="button"
          onClick={() => void handleNext()}
          disabled={isPending}
          className={btnPrimary}
        >
          {isPending ? '…' : s.btnNext}
        </button>
      </div>
    </div>
  );
}

// ─── Step 3: Channel ──────────────────────────────────────────────────────────

function StepChannel({
  companyId,
  onNext,
  onSkip,
}: {
  companyId: string;
  onNext: (platform: string) => void;
  onSkip: () => void;
}) {
  const { t } = useLocale();
  const s = t.pages.newCompany;
  const [platform, setPlatform] = useState<string>('telegram');
  const [form, setForm] = useState<ChannelForm>({
    platform: 'telegram',
    identifier: '',
    label: '',
    capabilities: [],
  });
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);

  function handlePlatformChange(value: string) {
    setPlatform(value);
    setForm((prev) => ({ ...prev, platform: value, identifier: '' }));
  }

  function toggleCapability(cap: string) {
    setForm((prev) => ({
      ...prev,
      capabilities: prev.capabilities.includes(cap)
        ? prev.capabilities.filter((c) => c !== cap)
        : [...prev.capabilities, cap],
    }));
  }

  async function handleAdd() {
    if (!form.identifier.trim()) {
      setError(
        platform === 'telegram'
          ? 'Please enter the Telegram chat ID.'
          : platform === 'email'
          ? 'Please enter an email address.'
          : 'Please enter the channel identifier.',
      );
      return;
    }
    setError(null);
    setIsPending(true);

    try {
      const res = await fetch(`/api/proxy/companies/${companyId}/channels`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          platform: form.platform,
          externalId: form.identifier.trim(),
          label: form.label.trim() || undefined,
          capabilities: form.capabilities,
        }),
      });

      const payload = (await res.json().catch(() => null)) as {
        message?: string;
      } | null;

      if (!res.ok) {
        setError(payload?.message ?? s.errGeneral);
        return;
      }

      onNext(platform);
    } catch {
      setError(s.errNetwork);
    } finally {
      setIsPending(false);
    }
  }

  const identifierPlaceholder =
    platform === 'telegram'
      ? 'e.g. 123456789'
      : platform === 'whatsapp'
      ? '+972501234567'
      : 'client@example.com';

  return (
    <div className="grid gap-5">
      <div>
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 dark:text-slate-400">
          Step 3 of 3
        </p>
        <h2 className="mt-1 text-2xl font-semibold tracking-[-0.03em] text-slate-950 dark:text-slate-100">
          {s.step3Title}
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {s.step3Subtitle}
        </p>
      </div>

      <div className="grid gap-4">
        <div className="grid gap-1.5">
          <label className={labelCls}>{s.fieldChannelPlatform}</label>
          <div className="flex flex-wrap gap-2">
            {CHANNEL_PLATFORMS.map((p) => (
              <button
                key={p.value}
                type="button"
                onClick={() => handlePlatformChange(p.value)}
                className={`rounded-full border px-4 py-1.5 text-sm font-medium transition ${
                  platform === p.value
                    ? 'border-slate-950 bg-slate-950 text-white dark:border-white dark:bg-white dark:text-slate-950'
                    : 'border-slate-300 bg-slate-50 text-slate-700 hover:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-400'
                }`}
              >
                {p.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid gap-1.5">
          <label className={labelCls}>{s.fieldChannelIdentifier}</label>
          <input
            className={inputCls}
            placeholder={identifierPlaceholder}
            value={form.identifier}
            onChange={(e) => setForm((prev) => ({ ...prev, identifier: e.target.value }))}
          />
          {platform === 'telegram' && (
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Ask the client to message your Telegram bot with /start — their chat ID will appear in the bot dashboard.
            </p>
          )}
        </div>

        <div className="grid gap-1.5">
          <label className={labelCls}>{s.fieldChannelLabel}</label>
          <input
            className={inputCls}
            placeholder="e.g. Main buyer, Logistics dept."
            value={form.label}
            onChange={(e) => setForm((prev) => ({ ...prev, label: e.target.value }))}
          />
        </div>

        <div className="grid gap-1.5">
          <label className={labelCls}>{s.fieldChannelCapabilities}</label>
          <div className="flex flex-wrap gap-2">
            {CAPABILITIES.map((cap) => (
              <label
                key={cap.value}
                className="flex cursor-pointer items-center gap-1.5 rounded-full border border-slate-200 bg-white px-3 py-1.5 text-xs text-slate-700 transition hover:border-slate-400 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-500"
              >
                <input
                  type="checkbox"
                  className="h-3 w-3 accent-slate-950"
                  checked={form.capabilities.includes(cap.value)}
                  onChange={() => toggleCapability(cap.value)}
                />
                {cap.label}
              </label>
            ))}
          </div>
        </div>
      </div>

      {error && (
        <p className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-600 dark:border-red-900 dark:bg-red-950/30 dark:text-red-400">
          {error}
        </p>
      )}

      <div className="flex items-center justify-between">
        <button type="button" onClick={onSkip} className={btnSkip}>
          {s.btnSkip}
        </button>
        <button
          type="button"
          onClick={() => void handleAdd()}
          disabled={isPending}
          className={btnPrimary}
        >
          {isPending ? '…' : s.btnAddChannel}
        </button>
      </div>
    </div>
  );
}

// ─── Step 4: Done ─────────────────────────────────────────────────────────────

function StepDone({
  summary,
  onReset,
}: {
  summary: Summary;
  onReset: () => void;
}) {
  const { t } = useLocale();
  const s = t.pages.newCompany;
  return (
    <div className="grid gap-6 text-center">
      <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-full bg-emerald-100 text-3xl dark:bg-emerald-900/40">
        ✓
      </div>

      <div>
        <h2 className="text-2xl font-semibold tracking-[-0.03em] text-slate-950 dark:text-slate-100">
          {s.successTitle}
        </h2>
        <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
          {s.successSub}
        </p>
      </div>

      <div className="rounded-lg border border-slate-200 bg-slate-50 p-5 text-start dark:border-slate-700 dark:bg-slate-800/50">
        <div className="grid gap-3 text-sm">
          <div className="flex items-center gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-xs text-white">✓</span>
            <span className="text-slate-700 dark:text-slate-300">
              <span className="font-medium text-slate-950 dark:text-slate-100">{summary.companyName}</span> — company created
            </span>
          </div>

          <div className="flex items-center gap-3">
            {summary.contactAdded ? (
              <>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-xs text-white">✓</span>
                <span className="text-slate-700 dark:text-slate-300">
                  Contact <span className="font-medium text-slate-950 dark:text-slate-100">{summary.contactName}</span> added
                </span>
              </>
            ) : (
              <>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-slate-300 text-xs text-slate-400 dark:border-slate-600">–</span>
                <span className="text-slate-400 dark:text-slate-500">No contact added</span>
              </>
            )}
          </div>

          <div className="flex items-center gap-3">
            {summary.channelAdded ? (
              <>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-emerald-500 text-xs text-white">✓</span>
                <span className="text-slate-700 dark:text-slate-300">
                  <span className="font-medium capitalize text-slate-950 dark:text-slate-100">{summary.channelPlatform}</span> channel configured
                </span>
              </>
            ) : (
              <>
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full border border-slate-300 text-xs text-slate-400 dark:border-slate-600">–</span>
                <span className="text-slate-400 dark:text-slate-500">No channel configured</span>
              </>
            )}
          </div>
        </div>
      </div>

      <div className="flex flex-col gap-3 sm:flex-row sm:justify-center">
        <Link
          href={`/app/companies/${summary.companyId}`}
          className={btnPrimary}
        >
          {s.btnFinish}
        </Link>
        <button type="button" onClick={onReset} className={btnSkip}>
          Add another client
        </button>
      </div>
    </div>
  );
}

// ─── Wizard Root ──────────────────────────────────────────────────────────────

type WizardStep = 1 | 2 | 3 | 4;

export default function NewCompanyWizardPage() {
  const { t } = useLocale();
  const s = t.pages.newCompany;
  const [step, setStep] = useState<WizardStep>(1);
  const [companyId, setCompanyId] = useState('');
  const [summary, setSummary] = useState<Summary>({
    companyId: '',
    companyName: '',
    contactAdded: false,
    contactName: '',
    channelAdded: false,
    channelPlatform: '',
  });

  function handleCompanyCreated(id: string, name: string) {
    setCompanyId(id);
    setSummary((prev) => ({ ...prev, companyId: id, companyName: name }));
    setStep(2);
  }

  function handleContactAdded(name: string) {
    setSummary((prev) => ({ ...prev, contactAdded: true, contactName: name }));
    setStep(3);
  }

  function handleContactSkipped() {
    setStep(3);
  }

  function handleChannelAdded(platform: string) {
    setSummary((prev) => ({ ...prev, channelAdded: true, channelPlatform: platform }));
    setStep(4);
  }

  function handleChannelSkipped() {
    setStep(4);
  }

  function handleReset() {
    setStep(1);
    setCompanyId('');
    setSummary({
      companyId: '',
      companyName: '',
      contactAdded: false,
      contactName: '',
      channelAdded: false,
      channelPlatform: '',
    });
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <div className="mx-auto max-w-2xl">
        <header className="mb-6">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500 dark:text-slate-400">
            Companies
          </p>
          <h1 className="mt-1 text-4xl font-semibold tracking-[-0.04em]">{s.pageTitle}</h1>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            {s.pageSubtitle}
          </p>
        </header>

        {step < 4 && (
          <div className="mb-6">
            <StepIndicator current={step} total={3} />
          </div>
        )}

        <div className="rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] dark:border-white/10 dark:bg-slate-900/85">
          {step === 1 && <StepCompany onNext={handleCompanyCreated} />}
          {step === 2 && (
            <StepContact
              companyId={companyId}
              onNext={handleContactAdded}
              onSkip={handleContactSkipped}
            />
          )}
          {step === 3 && (
            <StepChannel
              companyId={companyId}
              onNext={handleChannelAdded}
              onSkip={handleChannelSkipped}
            />
          )}
          {step === 4 && <StepDone summary={summary} onReset={handleReset} />}
        </div>
      </div>
    </main>
  );
}
