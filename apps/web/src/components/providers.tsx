'use client';

import {
  createContext,
  useContext,
  useEffect,
  useState,
  type ReactNode,
} from 'react';
import { useRouter } from 'next/navigation';
import {
  DEFAULT_LOCALE,
  DEFAULT_THEME,
  dict,
  getDir,
  isLocale,
  isTheme,
  type Dict,
  type Locale,
  type Theme,
} from '@/lib/i18n';

// ── Theme ──────────────────────────────────────────────────────────────────

interface ThemeCtx {
  theme: Theme;
  setTheme: (t: Theme) => void;
}

const ThemeContext = createContext<ThemeCtx>({
  theme: DEFAULT_THEME,
  setTheme: () => {},
});

export function useTheme() {
  return useContext(ThemeContext);
}

// ── Locale ─────────────────────────────────────────────────────────────────

interface LocaleCtx {
  locale: Locale;
  setLocale: (l: Locale) => void;
  t: Dict;
}

const LocaleContext = createContext<LocaleCtx>({
  locale: DEFAULT_LOCALE,
  setLocale: () => {},
  t: dict[DEFAULT_LOCALE],
});

export function useLocale() {
  return useContext(LocaleContext);
}

// ── Providers ──────────────────────────────────────────────────────────────

interface ProvidersProps {
  children: ReactNode;
  initialTheme?: Theme;
  initialLocale?: Locale;
}

export function Providers({
  children,
  initialTheme = DEFAULT_THEME,
  initialLocale = DEFAULT_LOCALE,
}: ProvidersProps) {
  const router = useRouter();
  const [theme, setThemeState] = useState<Theme>(initialTheme);
  const [locale, setLocaleState] = useState<Locale>(initialLocale);

  // Sync from localStorage on client mount (in case cookie and localStorage diverge)
  useEffect(() => {
    try {
      const stored = localStorage.getItem('theme');
      if (isTheme(stored)) setThemeState(stored);
    } catch {}
  }, []);

  useEffect(() => {
    try {
      const stored = localStorage.getItem('locale');
      if (isLocale(stored)) setLocaleState(stored);
    } catch {}
  }, []);

  // Apply theme to <html>
  useEffect(() => {
    const root = document.documentElement;
    root.setAttribute('data-theme', theme);
    root.classList.toggle('dark', theme === 'dark' || theme === 'dusk');
    try {
      localStorage.setItem('theme', theme);
      document.cookie = `theme=${theme};path=/;max-age=31536000;samesite=lax`;
    } catch {}
  }, [theme]);

  // Apply locale: persist + set dir on <html>
  useEffect(() => {
    document.documentElement.setAttribute('dir', getDir(locale));
    document.documentElement.setAttribute('lang', locale);
    try {
      localStorage.setItem('locale', locale);
      document.cookie = `locale=${locale};path=/;max-age=31536000;samesite=lax`;
    } catch {}
  }, [locale]);

  function setTheme(t: Theme) {
    setThemeState(t);
  }

  function setLocale(l: Locale) {
    setLocaleState(l);
    // Write cookie synchronously BEFORE router.refresh() so the server
    // reads the new locale on the very next render (not the old one)
    try {
      document.cookie = `locale=${l};path=/;max-age=31536000;samesite=lax`;
      localStorage.setItem('locale', l);
    } catch {}
    document.documentElement.setAttribute('dir', getDir(l));
    document.documentElement.setAttribute('lang', l);
    router.refresh();
  }

  return (
    <ThemeContext.Provider value={{ theme, setTheme }}>
      <LocaleContext.Provider value={{ locale, setLocale, t: dict[locale] }}>
        {children}
      </LocaleContext.Provider>
    </ThemeContext.Provider>
  );
}
