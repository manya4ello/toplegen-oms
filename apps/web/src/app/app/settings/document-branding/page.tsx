'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useLocale } from '@/components/providers';
import { processStamp } from '@/lib/image-utils';
import { evaluateAccent } from '@/lib/wcag';

// ── Types ──────────────────────────────────────────────────────────────────────

interface CompanySettings {
  name: string;
  logoUrl: string | null;
  address: string | null;
  phone: string | null;
  email: string | null;
  taxId: string | null;
  bankDetails: string | null;
  accentColor: string | null;
  font: string | null;
  stampUrl: string | null;
  signatoryName: string | null;
  signatoryTitle: string | null;
}

type FontKey = 'inter' | 'roboto' | 'open-sans' | 'rubik';

const FONTS: FontKey[] = ['inter', 'roboto', 'open-sans', 'rubik'];

// Fonts that support non-Latin scripts
const FONT_CYRILLIC_SUPPORT: Record<FontKey, boolean> = {
  inter: true, roboto: true, 'open-sans': true, rubik: true,
};
const FONT_HEBREW_SUPPORT: Record<FontKey, boolean> = {
  inter: false, roboto: false, 'open-sans': true, rubik: true,
};

const DEFAULT_ACCENT = '#0f172a';

// ── Helpers ────────────────────────────────────────────────────────────────────

function fontFamilyForFont(font: FontKey | null): string {
  switch (font) {
    case 'roboto':    return 'var(--font-roboto), Roboto, sans-serif';
    case 'open-sans': return 'var(--font-open-sans), "Open Sans", sans-serif';
    case 'rubik':     return 'var(--font-rubik), Rubik, sans-serif';
    case 'inter':
    default:          return 'var(--font-inter), Inter, sans-serif';
  }
}

async function getSettings(): Promise<CompanySettings> {
  const res = await fetch('/api/settings/company');
  if (!res.ok) throw new Error('Failed to load settings');
  return res.json() as Promise<CompanySettings>;
}

async function saveSettings(patch: Partial<CompanySettings>): Promise<CompanySettings> {
  const res = await fetch('/api/settings/company', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(patch),
  });
  if (!res.ok) {
    const err = (await res.json().catch(() => null)) as { message?: string } | null;
    throw new Error(err?.message ?? 'Failed to save');
  }
  return res.json() as Promise<CompanySettings>;
}

const MAX_STAMP_BYTES = 1024 * 1024; // 1MB

// ── Font card labels ───────────────────────────────────────────────────────────

function fontLabel(font: FontKey, s: { fontInter: string; fontRoboto: string; fontOpenSans: string; fontRubik: string }): string {
  switch (font) {
    case 'roboto':    return s.fontRoboto;
    case 'open-sans': return s.fontOpenSans;
    case 'rubik':     return s.fontRubik;
    case 'inter':
    default:          return s.fontInter;
  }
}

function fontDisplayName(font: FontKey): string {
  switch (font) {
    case 'roboto':    return 'Roboto';
    case 'open-sans': return 'Open Sans';
    case 'rubik':     return 'Rubik';
    case 'inter':
    default:          return 'Inter';
  }
}

// ── Document preview component ─────────────────────────────────────────────────

interface PreviewProps {
  accentColor: string;
  font: FontKey;
  logoUrl: string | null;
  stampUrl: string | null;
  signatoryName: string;
  signatoryTitle: string;
  companyName: string;
}

function DocumentPreview({ accentColor, font, logoUrl, stampUrl, signatoryName, signatoryTitle, companyName }: PreviewProps) {
  const fontFamily = fontFamilyForFont(font);

  return (
    <div
      className="w-full overflow-hidden rounded-lg border border-slate-200 bg-white shadow-sm"
      style={{ fontFamily, maxWidth: 400 }}
    >
      {/* Header bar */}
      <div
        className="flex items-center justify-between px-5 py-3"
        style={{ backgroundColor: accentColor }}
      >
        <div className="flex items-center gap-3">
          {logoUrl ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={logoUrl} alt="logo" className="h-6 object-contain" />
          ) : (
            <span className="font-semibold text-white text-sm">{companyName || 'Your Company'}</span>
          )}
        </div>
        <span className="text-xs text-white/70">QUOTATION #2025-001</span>
      </div>

      {/* Body */}
      <div className="px-5 py-4 text-xs text-slate-700">
        {/* Table mock */}
        <div className="mb-3 overflow-hidden rounded-lg border border-slate-200">
          <div
            className="grid grid-cols-3 px-3 py-1.5 text-[10px] font-semibold text-white"
            style={{ backgroundColor: accentColor }}
          >
            <span>Item</span>
            <span className="text-center">Qty</span>
            <span className="text-end">Price</span>
          </div>
          <div className="grid grid-cols-3 border-t border-slate-100 px-3 py-1.5">
            <span>Product A</span>
            <span className="text-center">10</span>
            <span className="text-end">$250.00</span>
          </div>
          <div className="grid grid-cols-3 border-t border-slate-100 bg-slate-50 px-3 py-1.5">
            <span>Product B</span>
            <span className="text-center">5</span>
            <span className="text-end">$180.00</span>
          </div>
        </div>

        {/* Total */}
        <div className="mb-4 flex justify-end">
          <div
            className="rounded-lg px-3 py-1 text-[10px] font-bold text-white"
            style={{ backgroundColor: accentColor }}
          >
            Total: $430.00
          </div>
        </div>

        {/* Signatory + stamp */}
        <div className="flex items-end justify-between border-t border-slate-100 pt-3">
          <div>
            {(signatoryName || signatoryTitle) ? (
              <>
                <div className="mb-3 h-px w-24 border-t border-slate-300" />
                {signatoryName && <p className="font-medium text-[10px]">{signatoryName}</p>}
                {signatoryTitle && <p className="text-[10px] text-slate-500">{signatoryTitle}</p>}
              </>
            ) : (
              <p className="text-[10px] text-slate-400 italic">Signatory not set</p>
            )}
          </div>
          {stampUrl && (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={stampUrl} alt="stamp" className="object-contain" style={{ maxHeight: 48 }} />
          )}
        </div>
      </div>
    </div>
  );
}

// ── System UI preview ──────────────────────────────────────────────────────────
//
// Shows accent applied to interactive surfaces only (primary button, link,
// active tab indicator) and demonstrates that destructive actions and status
// pills still use semantic colors — never the tenant accent. This is the
// "system UI preview" canvas from FEAT-073 / Brief §4.11.

interface SampleUiPreviewProps {
  accentColor: string;
  font: FontKey;
  labels: {
    title: string;
    description: string;
    primaryAction: string;
    secondaryAction: string;
    destructiveAction: string;
    activeTab: string;
    inactiveTab: string;
    linkText: string;
    statusSuccess: string;
    statusWarning: string;
    statusCritical: string;
  };
}

function SampleUiPreview({ accentColor, font, labels }: SampleUiPreviewProps) {
  const fontFamily = fontFamilyForFont(font);

  return (
    <div
      className="w-full rounded-lg border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-700 dark:bg-slate-900"
      style={{ fontFamily, maxWidth: 400 }}
    >
      <p className="text-xs font-semibold uppercase tracking-wider text-text-3">
        {labels.title}
      </p>
      <p className="mt-0.5 text-[11px] text-text-3">{labels.description}</p>

      {/* Buttons row */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          className="rounded-full px-4 py-1.5 text-xs font-semibold text-white"
          style={{ backgroundColor: accentColor }}
        >
          {labels.primaryAction}
        </button>
        <button
          type="button"
          className="rounded-full border border-slate-300 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-200"
        >
          {labels.secondaryAction}
        </button>
        <button
          type="button"
          className="rounded-full border border-red-300 bg-white px-4 py-1.5 text-xs font-medium text-red-600 dark:border-red-800 dark:bg-transparent dark:text-red-400"
        >
          {labels.destructiveAction}
        </button>
      </div>

      {/* Tabs row — accent is the active-tab underline */}
      <div className="mt-5 flex items-center gap-4 border-b border-slate-200 dark:border-slate-700">
        <div
          className="-mb-px border-b-2 px-1 pb-2 text-xs font-semibold"
          style={{ borderColor: accentColor, color: accentColor }}
        >
          {labels.activeTab}
        </div>
        <div className="px-1 pb-2 text-xs font-medium text-text-3">
          {labels.inactiveTab}
        </div>
        <div className="px-1 pb-2 text-xs font-medium text-text-3">
          {labels.inactiveTab}
        </div>
      </div>

      {/* Link */}
      <p className="mt-4 text-xs text-slate-700 dark:text-slate-300">
        <a href="#" style={{ color: accentColor, textDecoration: 'underline' }}>
          {labels.linkText}
        </a>
      </p>

      {/* Status pills row — semantic colors only, NEVER the accent */}
      <div className="mt-4 flex flex-wrap items-center gap-2">
        <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/40 dark:text-emerald-300">
          {labels.statusSuccess}
        </span>
        <span className="rounded-full bg-amber-100 px-2.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:bg-amber-950/40 dark:text-amber-300">
          {labels.statusWarning}
        </span>
        <span className="rounded-full bg-red-100 px-2.5 py-0.5 text-[10px] font-semibold text-red-700 dark:bg-red-950/40 dark:text-red-300">
          {labels.statusCritical}
        </span>
      </div>
    </div>
  );
}

// ── WCAG contrast banner ───────────────────────────────────────────────────────
//
// Evaluates the chosen accent against both light (#ffffff) and dark
// (#020617 / slate-950) surfaces. Shows pass/fail vs the 4.5:1 (AA text) and
// 3:1 (AA UI / large text) thresholds. Renders an inline warning if either
// surface falls below the UI threshold — that's where accent stops being
// usable.

interface AccentContrastBannerProps {
  accentColor: string;
  labels: {
    headline: string;
    onLight: string;
    onDark: string;
    passText: string;
    passUi: string;
    failBoth: string;
    warningTitle: string;
    warningBody: string;
  };
}

function AccentContrastBanner({ accentColor, labels }: AccentContrastBannerProps) {
  const result = useMemo(() => evaluateAccent(accentColor), [accentColor]);
  const failsAnywhere = !result.onLight.passesUi || !result.onDark.passesUi;

  return (
    <div className="grid gap-3">
      <p className="text-xs font-semibold uppercase tracking-wider text-text-3">
        {labels.headline}
      </p>
      <div className="grid grid-cols-2 gap-2 text-[11px]">
        <ContrastTile surface="light" check={result.onLight} accent={accentColor} label={labels.onLight} passText={labels.passText} passUi={labels.passUi} failBoth={labels.failBoth} />
        <ContrastTile surface="dark" check={result.onDark} accent={accentColor} label={labels.onDark} passText={labels.passText} passUi={labels.passUi} failBoth={labels.failBoth} />
      </div>
      {failsAnywhere && (
        <div
          role="alert"
          className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-[11px] text-amber-800 dark:border-amber-800 dark:bg-amber-950/30 dark:text-amber-300"
        >
          <p className="font-semibold">{labels.warningTitle}</p>
          <p className="mt-0.5">{labels.warningBody}</p>
        </div>
      )}
    </div>
  );
}

interface ContrastTileProps {
  surface: 'light' | 'dark';
  check: { ratio: number | null; passesText: boolean; passesUi: boolean };
  accent: string;
  label: string;
  passText: string;
  passUi: string;
  failBoth: string;
}

function ContrastTile({ surface, check, accent, label, passText, passUi, failBoth }: ContrastTileProps) {
  const bg = surface === 'light' ? '#ffffff' : '#020617';
  const status = check.ratio === null ? failBoth : check.passesText ? passText : check.passesUi ? passUi : failBoth;
  const tone = check.passesText ? 'success' : check.passesUi ? 'warn' : 'fail';

  return (
    <div
      className="rounded-lg border p-2.5"
      style={{
        background: bg,
        color: surface === 'light' ? '#0f172a' : '#f8fafc',
        borderColor: surface === 'light' ? '#e2e8f0' : '#334155',
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-medium opacity-70">{label}</span>
        <span
          className="inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider"
          style={{
            background:
              tone === 'success' ? '#dcfce7' :
              tone === 'warn' ? '#fef3c7' :
              '#fee2e2',
            color:
              tone === 'success' ? '#15803d' :
              tone === 'warn' ? '#a16207' :
              '#b91c1c',
          }}
        >
          {status}
        </span>
      </div>
      <p className="mt-1.5 text-base font-semibold tabular-nums">
        {check.ratio === null ? '—' : `${check.ratio.toFixed(2)} : 1`}
      </p>
      <span
        className="mt-1.5 inline-block rounded px-2 py-0.5 text-[10px] font-bold"
        style={{ background: accent, color: '#fff' }}
      >
        Sample
      </span>
    </div>
  );
}

// ── Main page ──────────────────────────────────────────────────────────────────

export default function DocumentBrandingPage() {
  const { t, locale } = useLocale();
  const s = t.settings.documentBranding;

  const [loaded, setLoaded] = useState(false);
  const [companyName, setCompanyName] = useState('');
  const [logoUrl, setLogoUrl] = useState<string | null>(null);
  const [accentColor, setAccentColor] = useState(DEFAULT_ACCENT);
  const [font, setFont] = useState<FontKey>('inter');
  const [stampUrl, setStampUrl] = useState<string | null>(null);
  const [signatoryName, setSignatoryName] = useState('');
  const [signatoryTitle, setSignatoryTitle] = useState('');
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const stampInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    getSettings()
      .then((data) => {
        setCompanyName(data.name ?? '');
        setLogoUrl(data.logoUrl ?? null);
        setAccentColor(data.accentColor ?? DEFAULT_ACCENT);
        const rawFont = data.font;
        if (rawFont === 'roboto' || rawFont === 'open-sans' || rawFont === 'rubik') {
          setFont(rawFont);
        } else {
          setFont('inter');
        }
        setStampUrl(data.stampUrl ?? null);
        setSignatoryName(data.signatoryName ?? '');
        setSignatoryTitle(data.signatoryTitle ?? '');
        setLoaded(true);
      })
      .catch(() => {
        setMessage({ type: 'err', text: s.loadError });
        setLoaded(true);
      });
  }, [s.loadError]);

  const handleStampChange = useCallback((e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;

    if (file.size > MAX_STAMP_BYTES) {
      setMessage({ type: 'err', text: s.stampSizeError });
      e.target.value = '';
      return;
    }

    void processStamp(file)
      .then((dataUrl) => {
        setStampUrl(dataUrl);
        setMessage(null);
      })
      .catch(() => {
        // Fallback to plain FileReader if canvas fails
        const reader = new FileReader();
        reader.onload = () => { setStampUrl(reader.result as string); setMessage(null); };
        reader.readAsDataURL(file);
      });
  }, [s.stampSizeError]);

  function handleRemoveStamp() {
    setStampUrl(null);
    if (stampInputRef.current) stampInputRef.current.value = '';
  }

  async function handleSave() {
    setSaving(true);
    setMessage(null);

    try {
      await saveSettings({
        accentColor,
        font,
        stampUrl,
        signatoryName: signatoryName.trim() || null,
        signatoryTitle: signatoryTitle.trim() || null,
      });
      setMessage({ type: 'ok', text: s.saved });
    } catch (err) {
      setMessage({ type: 'err', text: err instanceof Error ? err.message : s.saveError });
    } finally {
      setSaving(false);
    }
  }

  if (!loaded) {
    return (
      <main className="page-bg min-h-screen px-6 py-8">
        <div className="mx-auto max-w-xl pt-20 text-center text-sm text-text-3">Loading…</div>
      </main>
    );
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-5xl gap-6">

        {/* Header — full width */}
        <header className="rounded-lg card-surface border p-6 dark:bg-slate-900/80 dark:border-slate-700/60">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.eyebrow}</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{s.heading}</h1>
          <p className="mt-1 text-sm text-text-3">{s.description}</p>
        </header>

        {/* Fault isolation info banner — full width */}
        <div className="rounded-lg bg-blue-50 border border-blue-200 px-4 py-3 text-sm text-blue-700 dark:bg-blue-950/30 dark:border-blue-800 dark:text-blue-300">
          {s.faultNote}
        </div>

        {/* 2-column shell: form left, sticky preview rail right (≥lg) */}
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_440px] lg:gap-8 lg:items-start">

          <div className="grid gap-6">

        {/* Section 1: Accent color */}
        <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.accentColor}</p>
          <p className="mt-1 text-xs text-text-3">{s.accentColorDesc}</p>
          <div className="mt-4 flex items-center gap-4">
            <label
              htmlFor="accentColor"
              className="relative flex h-10 w-10 cursor-pointer items-center justify-center overflow-hidden rounded-lg border border-slate-200 shadow-sm transition hover:border-slate-950 dark:border-slate-600"
              style={{ backgroundColor: accentColor }}
            >
              <input
                id="accentColor"
                type="color"
                value={accentColor}
                onChange={(e) => setAccentColor(e.target.value)}
                className="absolute inset-0 h-full w-full cursor-pointer opacity-0"
              />
            </label>
            <div>
              <code className="rounded bg-slate-100 px-2 py-0.5 text-xs font-mono text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                {accentColor}
              </code>
              <p className="mt-1 text-xs text-text-3">{s.accentColorHint}</p>
            </div>
          </div>
        </article>

        {/* Section 2: Font */}
        <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.font}</p>
          <div className="mt-4 grid grid-cols-2 gap-3">
            {FONTS.map((f) => {
              const selected = font === f;
              const noScript =
                (locale === 'ru' && !FONT_CYRILLIC_SUPPORT[f]) ||
                (locale === 'he' && !FONT_HEBREW_SUPPORT[f]);
              return (
                <button
                  key={f}
                  type="button"
                  onClick={() => setFont(f)}
                  className={`rounded-lg border p-4 cursor-pointer transition text-start ${
                    selected
                      ? 'ring-2 ring-slate-950 border-slate-950 dark:ring-slate-100 dark:border-slate-100'
                      : 'border-slate-200 hover:border-slate-950 dark:border-slate-700 dark:hover:border-slate-400'
                  }`}
                >
                  <p
                    className="text-base font-semibold text-slate-950 dark:text-slate-100"
                    style={{ fontFamily: fontFamilyForFont(f) }}
                  >
                    {fontDisplayName(f)}
                  </p>
                  <p className="mt-0.5 text-xs text-text-3" style={{ fontFamily: fontFamilyForFont(f) }}>
                    {fontLabel(f, s)}
                  </p>
                  {noScript && (
                    <p className="mt-1 text-[10px] text-amber-500">
                      {locale === 'he' ? '⚠ Latin only' : '⚠ Только Latin'}
                    </p>
                  )}
                </button>
              );
            })}
          </div>
        </article>

        {/* Section 3: Stamp */}
        <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.stamp}</p>
          <p className="mt-1 text-xs text-text-3">{s.stampDesc}</p>
          <div className="mt-4 flex items-start gap-5">
            {stampUrl && (
              // eslint-disable-next-line @next/next/no-img-element
              <img
                src={stampUrl}
                alt="stamp preview"
                className="rounded-lg border border-border-1 object-contain"
                style={{ maxHeight: 80 }}
              />
            )}
            <div className="grid gap-2">
              <button
                type="button"
                onClick={() => stampInputRef.current?.click()}
                className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-300"
              >
                {s.uploadStamp}
              </button>
              {stampUrl && (
                <button
                  type="button"
                  onClick={handleRemoveStamp}
                  className="rounded-full border border-red-200 bg-white px-4 py-2 text-sm font-medium text-red-600 transition hover:border-red-400 hover:bg-red-50 dark:border-red-800 dark:bg-transparent dark:hover:bg-red-950/30"
                >
                  {s.removeStamp}
                </button>
              )}
              <p className="text-xs text-text-3">{s.stampHint}</p>
            </div>
          </div>
          <input
            ref={stampInputRef}
            type="file"
            accept="image/png,image/jpeg"
            className="hidden"
            onChange={handleStampChange}
          />
        </article>

        {/* Section 4: Signatory */}
        <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.signatory}</p>
          <p className="mt-1 text-xs text-text-3">{s.signatoryDesc}</p>
          <div className="mt-4 grid grid-cols-2 gap-4">
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-slate-700 dark:text-slate-300" htmlFor="signatoryName">
                {s.signatoryName}
              </label>
              <input
                id="signatoryName"
                type="text"
                value={signatoryName}
                onChange={(e) => setSignatoryName(e.target.value)}
                placeholder={s.signatoryNamePlaceholder}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
            <div className="grid gap-1.5">
              <label className="text-sm font-medium text-slate-700 dark:text-slate-300" htmlFor="signatoryTitle">
                {s.signatoryTitle}
              </label>
              <input
                id="signatoryTitle"
                type="text"
                value={signatoryTitle}
                onChange={(e) => setSignatoryTitle(e.target.value)}
                placeholder={s.signatoryTitlePlaceholder}
                className="rounded-lg border border-slate-200 bg-white px-3 py-2.5 text-sm outline-none transition focus:border-slate-950 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
              />
            </div>
          </div>
        </article>

          </div>
          {/* /left column */}

          {/* Right rail — sticky previews + WCAG validator */}
          <aside className="grid gap-5 lg:sticky lg:top-6 lg:self-start">

            {/* Live invoice preview */}
            <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.preview}</p>
              <p className="mt-1 text-xs text-text-3">{s.previewDesc}</p>
              <div className="mt-5">
                <DocumentPreview
                  accentColor={accentColor}
                  font={font}
                  logoUrl={logoUrl}
                  stampUrl={stampUrl}
                  signatoryName={signatoryName}
                  signatoryTitle={signatoryTitle}
                  companyName={companyName}
                />
              </div>
            </article>

            {/* System UI preview */}
            <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{s.systemUiPreview}</p>
              <p className="mt-1 text-xs text-text-3">{s.systemUiPreviewDesc}</p>
              <div className="mt-5">
                <SampleUiPreview
                  accentColor={accentColor}
                  font={font}
                  labels={{
                    title: s.systemUiPreview,
                    description: s.systemUiPreviewDesc,
                    primaryAction: s.samplePrimary,
                    secondaryAction: s.sampleSecondary,
                    destructiveAction: s.sampleDestructive,
                    activeTab: s.sampleActiveTab,
                    inactiveTab: s.sampleInactiveTab,
                    linkText: s.sampleLink,
                    statusSuccess: s.sampleStatusOk,
                    statusWarning: s.sampleStatusWarn,
                    statusCritical: s.sampleStatusFail,
                  }}
                />
              </div>
            </article>

            {/* WCAG contrast banner */}
            <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-700 dark:bg-slate-900">
              <AccentContrastBanner
                accentColor={accentColor}
                labels={{
                  headline: s.wcagHeadline,
                  onLight: s.wcagOnLight,
                  onDark: s.wcagOnDark,
                  passText: s.wcagPassText,
                  passUi: s.wcagPassUi,
                  failBoth: s.wcagFail,
                  warningTitle: s.wcagWarningTitle,
                  warningBody: s.wcagWarningBody,
                }}
              />
            </article>

          </aside>

        </div>
        {/* /2-col shell */}

        {/* Save row — full width below both columns */}
        <div className="grid gap-3">
          <div className="flex items-center justify-between">
            {message ? (
              <p
                className={`text-sm font-medium ${
                  message.type === 'ok' ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-600 dark:text-red-400'
                }`}
              >
                {message.text}
              </p>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={handleSave}
              disabled={saving}
              className="rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-slate-200"
            >
              {saving ? s.saving : s.saveButton}
            </button>
          </div>
          <p className="text-xs text-text-3">{s.saveNote}</p>
        </div>

      </section>
    </main>
  );
}
