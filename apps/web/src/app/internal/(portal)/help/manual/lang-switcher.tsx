'use client';

import { useRouter, useSearchParams } from 'next/navigation';

const LANGS = [
  { code: 'en', label: 'EN' },
  { code: 'ru', label: 'RU' },
  { code: 'he', label: 'HE' },
] as const;

interface LangSwitcherProps {
  currentLang: string;
}

export function LangSwitcher({ currentLang }: LangSwitcherProps) {
  const router = useRouter();
  const searchParams = useSearchParams();

  function switchLang(lang: string) {
    const params = new URLSearchParams(searchParams.toString());
    params.set('lang', lang);
    router.push(`?${params.toString()}`);
  }

  return (
    <div className="no-print flex items-center gap-0.5 rounded-lg border border-slate-200 bg-slate-50 p-0.5 dark:border-slate-700 dark:bg-slate-900">
      {LANGS.map(({ code, label }) => (
        <button
          key={code}
          onClick={() => switchLang(code)}
          className={[
            'rounded-[9px] px-2.5 py-1 text-xs font-medium transition',
            currentLang === code
              ? 'bg-white text-slate-900 shadow-sm dark:bg-slate-800 dark:text-slate-100'
              : 'text-slate-500 hover:text-slate-700 dark:text-slate-400 dark:hover:text-slate-300',
          ].join(' ')}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
