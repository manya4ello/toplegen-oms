'use client';

import Link from 'next/link';
import { useState, useEffect, useRef, useSyncExternalStore } from 'react';
import { LANDING_LANGS, type LandingLang } from './landing-i18n';
import { ChatWidget } from './chat-widget';

const LANG_OPTIONS: { code: LandingLang; flag: string; name: string }[] = [
  { code: 'en', flag: '🇬🇧', name: 'English' },
  { code: 'ru', flag: '🇷🇺', name: 'Русский' },
  { code: 'he', flag: '🇮🇱', name: 'עברית' },
];

type LandingTheme = 'dark' | 'light';

interface Props {
  /** Initial language picked server-side from cookie + Accept-Language (BUG-103). */
  initialLang: LandingLang;
}

function subscribePreferences(update: () => void) {
  window.addEventListener('storage', update);
  window.addEventListener('landing-preferences', update);
  return () => {
    window.removeEventListener('storage', update);
    window.removeEventListener('landing-preferences', update);
  };
}

export default function LandingPageClient({ initialLang }: Props) {
  const lang = useSyncExternalStore(subscribePreferences, () => {
    const stored = localStorage.getItem('tlg-lang');
    return LANG_OPTIONS.find((option) => option.code === stored)?.code ?? initialLang;
  }, () => initialLang);
  const [langOpen, setLangOpen] = useState(false);
  // Self-contained landing theme — defaults to dark (signature look, no flash),
  // toggled via the nav button and persisted locally. Does NOT touch the global
  // app theme (login/app keep their own). The `dark` class on the root <main>
  // drives every `ldark:` utility below via the `.dark *` variant.
  const theme = useSyncExternalStore<LandingTheme>(subscribePreferences,
    () => localStorage.getItem('tlg-landing-theme') === 'light' ? 'light' : 'dark',
    () => 'dark');
  const langRef = useRef<HTMLDivElement>(null);
  const t = LANDING_LANGS[lang];

  // Persist & update dir
  useEffect(() => {
    document.documentElement.lang = lang;
    document.documentElement.dir = t.dir;
    // Set locale cookie so login/register pages match language
    document.cookie = `locale=${lang};path=/;max-age=31536000;SameSite=Lax`;
  }, [lang, t.dir]);

  // Close lang menu on outside click
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (langRef.current && !langRef.current.contains(e.target as Node)) setLangOpen(false);
    };
    document.addEventListener('click', handler);
    return () => document.removeEventListener('click', handler);
  }, []);

  const switchLang = (code: LandingLang) => {
    localStorage.setItem('tlg-lang', code);
    window.dispatchEvent(new Event('landing-preferences'));
    setLangOpen(false);
  };

  const toggleTheme = () => {
    localStorage.setItem('tlg-landing-theme', theme === 'dark' ? 'light' : 'dark');
    window.dispatchEvent(new Event('landing-preferences'));
  };

  const logoSrc =
    theme === 'light' ? '/brand/logo-horizontal.svg' : '/brand/logo-horizontal-white.svg';

  return (
    <main
      className={`min-h-screen bg-white text-slate-900 ldark:bg-slate-950 ldark:text-slate-50 ${
        theme === 'dark' ? 'ldark' : ''
      }`}
    >
      {/* ─── Nav ─── */}
      <nav className="sticky top-0 z-50 border-b border-slate-200 bg-white/85 backdrop-blur-md ldark:border-slate-800 ldark:bg-slate-950/[0.92]">
        <div className="mx-auto flex max-w-[1100px] items-center justify-between px-6 py-5">
          <Link href="/" className="flex items-center no-underline">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logoSrc} alt="Toplegen" className="h-7 w-auto" />
          </Link>
          <div className="flex items-center gap-3">
            {/* Theme toggle */}
            <button
              onClick={toggleTheme}
              aria-label="Toggle theme"
              className="flex h-8 w-8 items-center justify-center rounded-full border border-slate-300 text-slate-600 transition hover:border-slate-400 hover:text-slate-900 ldark:border-slate-700 ldark:text-slate-400 ldark:hover:border-slate-500 ldark:hover:text-white"
            >
              {theme === 'dark' ? (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-4 w-4">
                  <path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" strokeLinecap="round" strokeLinejoin="round" />
                </svg>
              ) : (
                <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-4 w-4">
                  <circle cx="12" cy="12" r="4.2" />
                  <path d="M12 2v2.5M12 19.5V22M4.22 4.22l1.77 1.77M18.01 18.01l1.77 1.77M2 12h2.5M19.5 12H22M4.22 19.78l1.77-1.77M18.01 5.99l1.77-1.77" strokeLinecap="round" />
                </svg>
              )}
            </button>

            {/* Language switcher */}
            <div className="relative" ref={langRef}>
              <button
                onClick={() => setLangOpen(!langOpen)}
                className="flex items-center gap-1.5 rounded-full border border-slate-300 px-3 py-1.5 text-[0.78rem] font-semibold tracking-wide text-slate-600 transition hover:border-slate-400 hover:text-slate-900 ldark:border-slate-700 ldark:text-slate-400 ldark:hover:border-slate-500 ldark:hover:text-white"
              >
                {t.label}
                <svg
                  viewBox="0 0 10 10"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.5"
                  className={`h-2.5 w-2.5 transition ${langOpen ? 'rotate-180' : ''}`}
                >
                  <path d="M2 3.5l3 3 3-3" />
                </svg>
              </button>
              {langOpen && (
                <div className="absolute right-0 top-[calc(100%+0.4rem)] z-[200] min-w-[140px] rounded-lg border border-slate-200 bg-white p-1 shadow-[0_8px_32px_rgba(15,23,42,0.12)] ldark:border-slate-700 ldark:bg-slate-800 ldark:shadow-[0_8px_32px_rgba(0,0,0,0.4)]">
                  {LANG_OPTIONS.map((opt) => (
                    <button
                      key={opt.code}
                      onClick={() => switchLang(opt.code)}
                      className={`flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-left text-[0.82rem] transition hover:bg-slate-100 hover:text-slate-900 ldark:hover:bg-slate-700 ldark:hover:text-white ${
                        lang === opt.code ? 'font-semibold text-[#2f6bff]' : 'text-slate-600 ldark:text-slate-400'
                      }`}
                    >
                      {opt.flag} {opt.name}
                    </button>
                  ))}
                </div>
              )}
            </div>

            <Link href="/portal/login" className="text-[0.85rem] font-semibold text-slate-600 no-underline transition hover:text-slate-900 hover:border-slate-400 border border-slate-300 rounded-full px-4 py-1.5 ldark:text-slate-400 ldark:hover:text-white ldark:hover:border-slate-500 ldark:border-slate-700">
              {t.navPortal}
            </Link>
            <Link href="/login" className="text-[0.85rem] font-semibold text-slate-600 no-underline transition hover:text-slate-900 ldark:text-slate-400 ldark:hover:text-white">
              {t.navSignin}
            </Link>
            <Link href="/register" className="rounded-full bg-[#2f6bff] px-4 py-1.5 text-[0.85rem] font-semibold text-white no-underline transition hover:bg-[#5c8aff]">
              {t.navCta}
            </Link>
          </div>
        </div>
      </nav>

      {/* ─── Hero ─── */}
      <section className="px-6 py-28 text-center">
        <div className="mx-auto max-w-[1100px]">
          <div className="mb-10 inline-flex items-center gap-2 rounded-full border border-[#2f6bff]/25 bg-[#2f6bff]/10 px-4 py-1.5 text-[0.72rem] uppercase tracking-[0.12em] text-[#2f6bff] ldark:text-[#5c8aff]">
            <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[#2f6bff] animate-pulse" />
            {t.heroTag}
          </div>
          <h1
            className="mx-auto mb-7 max-w-[860px] text-[clamp(2.6rem,6vw,4.2rem)] font-extrabold leading-[1.07] tracking-[-0.05em] [&>span]:text-[#2f6bff]"
            dangerouslySetInnerHTML={{ __html: t.heroH1 }}
          />
          <p className="mx-auto mb-11 max-w-[600px] text-[clamp(1rem,2.5vw,1.15rem)] leading-7 text-slate-600 ldark:text-slate-400">
            {t.heroSub}
          </p>
          <div className="flex flex-wrap items-center justify-center gap-4">
            <Link
              href="/register"
              className="inline-flex items-center gap-1.5 rounded-full bg-[#2f6bff] px-9 py-3.5 text-base font-bold text-white shadow-[0_4px_20px_rgba(47,107,255,0.3)] transition no-underline hover:bg-[#5c8aff] hover:-translate-y-px hover:shadow-[0_6px_24px_rgba(47,107,255,0.4)]"
            >
              {t.btnPrimary}
            </Link>
            <a
              href="#features"
              className="rounded-full border border-slate-300 px-7 py-3.5 text-[0.9rem] font-medium text-slate-600 no-underline transition hover:border-slate-400 hover:text-slate-900 ldark:border-slate-700 ldark:text-slate-400 ldark:hover:border-slate-500 ldark:hover:text-white"
            >
              {t.btnGhost}
            </a>
          </div>
          <div className="mt-6 flex flex-wrap items-center justify-center gap-6 text-[0.8rem] text-slate-500">
            {[t.heroNote1, t.heroNote2, t.heroNote3].map((note) => (
              <span key={note} className="flex items-center gap-1.5">
                <span className="text-[0.75rem] font-bold text-green-500">✓</span>
                {note}
              </span>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Trust badges ─── */}
      <div className="border-y border-slate-200 bg-slate-50 py-5 ldark:border-slate-800 ldark:bg-slate-900">
        <div className="mx-auto flex max-w-[1100px] flex-wrap items-center justify-center px-6 max-[600px]:flex-col">
          {[
            { icon: '🤖', label: 'AI Assistant', sub: t.trust1 },
            { icon: '💬', label: 'Messenger', sub: t.trust2 },
            { icon: '🔗', label: 'Accounting', sub: t.trust3 },
          ].map((b, i) => (
            <div key={i} className="flex items-center gap-2 px-6 py-2 text-[0.82rem] font-medium text-slate-600 whitespace-nowrap ldark:text-slate-400 [&+&]:border-l [&+&]:border-slate-300 ldark:[&+&]:border-slate-700 max-[600px]:[&+&]:border-l-0 max-[600px]:[&+&]:border-t">
              <span className="text-base">{b.icon}</span>
              <span><strong className="text-slate-900 ldark:text-white">{b.label}</strong> {b.sub}</span>
            </div>
          ))}
          {[
            { icon: '💱', html: t.trust4 },
            { icon: '🆓', html: t.trust5 },
          ].map((b, i) => (
            <div key={`h${i}`} className="flex items-center gap-2 px-6 py-2 text-[0.82rem] font-medium text-slate-600 whitespace-nowrap ldark:text-slate-400 [&]:border-l [&]:border-slate-300 ldark:[&]:border-slate-700 max-[600px]:[&]:border-l-0 max-[600px]:[&]:border-t [&_strong]:text-slate-900 ldark:[&_strong]:text-white">
              <span className="text-base">{b.icon}</span>
              <span dangerouslySetInnerHTML={{ __html: b.html }} />
            </div>
          ))}
        </div>
      </div>

      {/* ─── Pain points ─── */}
      <section className="px-6 py-16">
        <div className="mx-auto max-w-[1100px]">
          <p className="mb-7 text-center text-[0.7rem] uppercase tracking-[0.18em] text-slate-500">{t.painLabel}</p>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(240px,1fr))] gap-4">
            {[t.pain1, t.pain2, t.pain3, t.pain4].map((text, i) => (
              <div key={i} className="flex items-start gap-3 rounded-lg border border-red-500/15 bg-red-500/[0.04] px-5 py-4">
                <span className="mt-0.5 shrink-0 font-bold text-red-500">✕</span>
                <span className="text-[0.9rem] leading-relaxed text-slate-600 ldark:text-slate-400">{text}</span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <hr className="mx-auto max-w-[1100px] border-t border-slate-200 ldark:border-slate-800" />

      {/* ─── Unique features ─── */}
      <section id="features" className="bg-slate-50 px-6 py-24 ldark:bg-slate-900">
        <div className="mx-auto max-w-[1100px]">
          <p className="mb-4 text-[0.7rem] uppercase tracking-[0.18em] text-[#2f6bff]">{t.uniqueLabel}</p>
          <h2 className="mb-14 max-w-[640px] text-[clamp(1.8rem,4vw,2.6rem)] font-bold leading-[1.12] tracking-tight">{t.uniqueTitle}</h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-6">
            {[
              { icon: '🤖', title: t.unique1Title, desc: t.unique1Desc, hl: t.unique1Hl },
              { icon: '🔗', title: t.unique2Title, desc: t.unique2Desc, hl: t.unique2Hl },
              { icon: '💬', title: t.unique3Title, desc: t.unique3Desc, hl: t.unique3Hl },
            ].map((card, i) => (
              <div
                key={i}
                className="group relative overflow-hidden rounded-lg border border-slate-200 bg-white p-9 shadow-sm transition hover:border-[#2f6bff]/50 hover:-translate-y-0.5 ldark:border-slate-700 ldark:bg-slate-950 ldark:shadow-none"
              >
                <div className="absolute inset-x-0 top-0 h-[3px] bg-gradient-to-r from-[#2f6bff] to-[#5c8aff] opacity-0 transition group-hover:opacity-100" />
                <div className="mb-6 flex h-12 w-12 items-center justify-center rounded-lg border border-[#2f6bff]/20 bg-[#2f6bff]/10 text-[1.4rem]">
                  {card.icon}
                </div>
                <div className="mb-3 text-[1.15rem] font-bold tracking-tight">{card.title}</div>
                <p className="text-[0.9rem] leading-[1.7] text-slate-600 ldark:text-slate-400">{card.desc}</p>
                <div className="mt-5 rounded-[10px] border border-[#2f6bff]/20 bg-[#2f6bff]/[0.07] px-4 py-3 text-[0.82rem] font-medium text-[#2f6bff] ldark:text-[#5c8aff]">
                  {card.hl}
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Only banner ─── */}
      <div className="border-y border-[#2f6bff]/20 bg-gradient-to-br from-[#2f6bff]/[0.08] to-[#2f6bff]/[0.04] px-6 py-10 text-center">
        <div className="mx-auto flex max-w-[1100px] flex-col items-center gap-3">
          <span className="text-[0.68rem] uppercase tracking-[0.18em] text-[#2f6bff]">{t.onlyLabel}</span>
          <p
            className="max-w-[680px] text-[clamp(1.1rem,2.5vw,1.45rem)] font-bold leading-[1.4] tracking-tight [&>em]:text-[#2f6bff] [&>em]:not-italic"
            dangerouslySetInnerHTML={{ __html: t.onlyText }}
          />
          <p className="max-w-[520px] text-[0.88rem] leading-relaxed text-slate-600 ldark:text-slate-400">{t.onlySub}</p>
        </div>
      </div>

      {/* ─── Features grid ─── */}
      <section className="px-6 py-24">
        <div className="mx-auto max-w-[1100px]">
          <p className="mb-4 text-[0.7rem] uppercase tracking-[0.18em] text-[#2f6bff]">{t.featuresLabel}</p>
          <h2 className="mb-14 max-w-[640px] text-[clamp(1.8rem,4vw,2.6rem)] font-bold leading-[1.12] tracking-tight">{t.featuresTitle}</h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(300px,1fr))] gap-6">
            {[
              { icon: '📥', title: t.feat1Title, desc: t.feat1Desc },
              { icon: '📦', title: t.feat2Title, desc: t.feat2Desc },
              { icon: '🚚', title: t.feat3Title, desc: t.feat3Desc },
              { icon: '📄', title: t.feat4Title, desc: t.feat4Desc },
              { icon: '💰', title: t.feat5Title, desc: t.feat5Desc },
              { icon: '🤖', title: t.feat6Title, desc: t.feat6Desc },
            ].map((card, i) => (
              <div key={i} className="rounded-lg border border-slate-200 bg-white p-8 shadow-sm transition hover:border-[#2f6bff]/40 ldark:border-slate-700 ldark:bg-slate-900 ldark:shadow-none">
                <div className="mb-5 flex h-11 w-11 items-center justify-center rounded-lg bg-[#2f6bff]/10 text-[1.2rem]">
                  {card.icon}
                </div>
                <div className="mb-2.5 text-[1.05rem] font-semibold tracking-tight">{card.title}</div>
                <p className="text-[0.88rem] leading-relaxed text-slate-600 ldark:text-slate-400">{card.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Integrations ─── */}
      <section className="bg-slate-50 px-6 py-20 ldark:bg-slate-900">
        <div className="mx-auto max-w-[1100px]">
          <div className="mb-12 text-center">
            <p className="mb-4 text-[0.7rem] uppercase tracking-[0.18em] text-[#2f6bff]">{t.intLabel}</p>
            <h2 className="mb-3 text-[clamp(1.8rem,4vw,2.6rem)] font-bold leading-[1.12] tracking-tight">{t.intTitle}</h2>
            <p className="text-[0.95rem] text-slate-600 ldark:text-slate-400">{t.intSub}</p>
          </div>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(155px,1fr))] gap-4">
            {[
              { icon: '📑', name: 'iCount', sub: t.int1Sub },
              { icon: '📧', name: 'Gmail', sub: t.int2Sub },
              { icon: '✈️', name: 'Telegram', sub: t.int3Sub },
              { icon: '📊', name: 'QuickBooks', sub: t.int4Sub },
              { icon: '📮', name: 'SMTP / IMAP', sub: t.int5Sub },
            ].map((c, i) => (
              <div key={i} className="flex flex-col items-center gap-2.5 rounded-lg border border-slate-200 bg-white p-6 text-center shadow-sm transition hover:border-[#2f6bff]/40 ldark:border-slate-700 ldark:bg-slate-950 ldark:shadow-none">
                <span className="text-[1.75rem]">{c.icon}</span>
                <span className="text-[0.9rem] font-bold">{c.name}</span>
                <span className="text-[0.75rem] leading-snug text-slate-500">{c.sub}</span>
              </div>
            ))}
            <div className="flex flex-col items-center gap-2.5 rounded-lg border border-slate-200 bg-white p-6 text-center opacity-60 ldark:border-slate-700 ldark:bg-slate-950">
              <span className="text-[1.75rem]">💬</span>
              <span className="text-[0.9rem] font-bold">WhatsApp</span>
              <span className="rounded-full border border-[#2f6bff]/20 bg-[#2f6bff]/10 px-2 py-0.5 text-[0.65rem] font-semibold uppercase tracking-wider text-[#2f6bff]">
                {t.intSoon}
              </span>
            </div>
          </div>
        </div>
      </section>

      {/* ─── How it works ─── */}
      <section className="px-6 py-24">
        <div className="mx-auto max-w-[1100px]">
          <p className="mb-4 text-[0.7rem] uppercase tracking-[0.18em] text-[#2f6bff]">{t.howLabel}</p>
          <h2 className="mb-14 max-w-[640px] text-[clamp(1.8rem,4vw,2.6rem)] font-bold leading-[1.12] tracking-tight">{t.howTitle}</h2>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(260px,1fr))] gap-10">
            {[
              { num: '1', title: t.step1Title, desc: t.step1Desc },
              { num: '2', title: t.step2Title, desc: t.step2Desc },
              { num: '3', title: t.step3Title, desc: t.step3Desc },
            ].map((step, i) => (
              <div key={i} className="flex flex-col gap-4">
                <div className="flex h-[38px] w-[38px] items-center justify-center rounded-full border border-[#2f6bff]/35 bg-[#2f6bff]/[0.12] text-[0.9rem] font-bold text-[#2f6bff]">
                  {step.num}
                </div>
                <div className="text-[1.05rem] font-semibold tracking-tight">{step.title}</div>
                <p className="text-[0.9rem] leading-relaxed text-slate-600 ldark:text-slate-400">{step.desc}</p>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Who it's for ─── */}
      <section className="bg-slate-50 px-6 py-24 ldark:bg-slate-900">
        <div className="mx-auto max-w-[1100px]">
          <div className="grid grid-cols-2 items-center gap-20 max-[720px]:grid-cols-1 max-[720px]:gap-10">
            <div>
              <p className="mb-4 text-[0.7rem] uppercase tracking-[0.18em] text-[#2f6bff]">{t.forwhoLabel}</p>
              <h2 className="mb-14 max-w-[640px] text-[clamp(1.8rem,4vw,2.6rem)] font-bold leading-[1.12] tracking-tight">{t.forwhoTitle}</h2>
              <ul className="flex list-none flex-col gap-5">
                {[t.forwho1, t.forwho2, t.forwho3, t.forwho4].map((html, i) => (
                  <li key={i} className="flex items-start gap-3 text-[0.95rem] leading-relaxed text-slate-600 ldark:text-slate-400 [&_strong]:text-slate-900 ldark:[&_strong]:text-white">
                    <span className="mt-2.5 h-1.5 w-1.5 shrink-0 rounded-full bg-[#2f6bff]" />
                    <span dangerouslySetInnerHTML={{ __html: html }} />
                  </li>
                ))}
              </ul>
            </div>
            <div>
              <p className="mb-6 text-[0.72rem] uppercase tracking-[0.15em] text-slate-500">{t.forwhoSideLabel}</p>
              <div className="flex flex-col gap-7">
                {[
                  { num: '15m', label: t.fws1 },
                  { num: '6+', label: t.fws2 },
                  { num: '0', label: t.fws3 },
                  { num: '1', label: t.fws4 },
                ].map((stat, i) => (
                  <div key={i} className="flex flex-col gap-1">
                    <div className="text-[2.5rem] font-extrabold leading-none tracking-tight text-[#2f6bff]">{stat.num}</div>
                    <div className="text-[0.85rem] leading-snug text-slate-600 ldark:text-slate-400">{stat.label}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* ─── Bottom CTA ─── */}
      <section className="relative overflow-hidden bg-gradient-to-b from-white to-slate-100 px-6 py-28 text-center ldark:from-slate-950 ldark:to-[#0c1524]">
        <div className="pointer-events-none absolute -top-[200px] left-1/2 h-[600px] w-[600px] -translate-x-1/2 rounded-full bg-[radial-gradient(circle,rgba(47,107,255,0.06)_0%,transparent_70%)]" />
        <div className="mx-auto max-w-[1100px]">
          <h2
            className="mx-auto mb-5 max-w-[560px] text-[clamp(2rem,4.5vw,3.2rem)] font-extrabold leading-[1.1] tracking-[-0.05em] [&>span]:text-[#2f6bff]"
            dangerouslySetInnerHTML={{ __html: t.ctaH2 }}
          />
          <p className="mx-auto mb-11 max-w-[480px] leading-[1.7] text-slate-600 ldark:text-slate-400">{t.ctaP}</p>
          <Link
            href="/register"
            className="inline-flex items-center gap-1.5 rounded-full bg-[#2f6bff] px-9 py-3.5 text-base font-bold text-white shadow-[0_4px_20px_rgba(47,107,255,0.3)] transition no-underline hover:bg-[#5c8aff] hover:-translate-y-px hover:shadow-[0_6px_24px_rgba(47,107,255,0.4)]"
          >
            {t.ctaBtn}
          </Link>
          <div className="mt-8 flex flex-wrap items-center justify-center gap-8">
            {[t.ctaCheck1, t.ctaCheck2, t.ctaCheck3].map((check) => (
              <div key={check} className="flex items-center gap-2 text-[0.85rem] text-slate-600 ldark:text-slate-400">
                <span className="text-[0.9rem] text-green-500">✓</span>
                {check}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* ─── Footer ─── */}
      <footer className="border-t border-slate-200 px-6 py-8 ldark:border-slate-800">
        <div className="mx-auto flex max-w-[1100px] flex-wrap items-center justify-between gap-4">
          <Link href="/" className="flex items-center no-underline">
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={logoSrc} alt="Toplegen" className="h-7 w-auto" />
          </Link>
          <p className="text-[0.8rem] text-slate-500">
            © 2026 Toplegen · {t.footerTagline}
          </p>
          <div className="flex items-center gap-5">
            <a href="mailto:site@toplegen.com" className="text-slate-600 no-underline transition hover:text-slate-900 ldark:text-slate-400 ldark:hover:text-white">
              site@toplegen.com
            </a>
            <p className="text-[0.75rem] text-slate-500">{t.footerRights}</p>
          </div>
        </div>
      </footer>

      {/* ─── Chat widget ─── */}
      <ChatWidget t={t} />
    </main>
  );
}
