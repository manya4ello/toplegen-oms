'use client';

import { useLocale } from '@/components/providers';
import { LOCALES, type Locale } from '@/lib/i18n';

const LABELS: Record<Locale, string> = { ru: 'RU', en: 'EN', he: 'עב' };

interface Props {
  /** 'login' uses themed CSS vars; 'workspace' uses standard slate palette */
  variant?: 'login' | 'workspace';
}

export function LanguageSwitcher({ variant = 'login' }: Props) {
  const { locale, setLocale } = useLocale();

  if (variant === 'workspace') {
    return (
      <div
        className="flex items-center gap-0.5 rounded-full border border-slate-200 bg-slate-50 p-0.5"
        role="radiogroup"
        aria-label="Language"
      >
        {LOCALES.map((l) => (
          <button
            key={l}
            type="button"
            role="radio"
            aria-checked={locale === l}
            onClick={() => setLocale(l)}
            className={[
              'rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider transition',
              locale === l
                ? 'bg-white text-slate-950 shadow-sm'
                : 'text-slate-400 hover:text-slate-700',
            ].join(' ')}
            dir="ltr"
          >
            {LABELS[l]}
          </button>
        ))}
      </div>
    );
  }

  return (
    <div
      className="flex items-center gap-0.5 rounded-full border p-0.5 login-switcher"
      role="radiogroup"
      aria-label="Language"
    >
      {LOCALES.map((l) => (
        <button
          key={l}
          type="button"
          role="radio"
          aria-checked={locale === l}
          onClick={() => setLocale(l)}
          data-active={locale === l}
          dir="ltr"
          className="login-switcher-btn rounded-full px-2.5 py-1 text-[11px] font-semibold uppercase tracking-wider"
        >
          {LABELS[l]}
        </button>
      ))}
    </div>
  );
}
