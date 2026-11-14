'use client';

import { useTheme } from '@/components/providers';

/**
 * Compact light/dark theme toggle for the public auth surfaces (login,
 * register). Mirrors the landing's sun/moon toggle. Switches the GLOBAL app
 * theme between light and dark; a `dusk` current theme is treated as dark and
 * flips to light. The full 3-theme picker (incl. dusk) lives in the in-app
 * user menu via <ThemeSwitcher>.
 */
export function ThemeToggle() {
  const { theme, setTheme } = useTheme();
  const isDark = theme === 'dark' || theme === 'dusk';

  return (
    <button
      type="button"
      aria-label="Toggle theme"
      onClick={() => setTheme(isDark ? 'light' : 'dark')}
      className="flex h-7 w-7 items-center justify-center rounded-full border transition"
      style={{
        borderColor: 'var(--login-switcher-border)',
        color: 'var(--login-switcher-text)',
      }}
    >
      {isDark ? (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-3.5 w-3.5">
          <path d="M21 12.79A9 9 0 1111.21 3 7 7 0 0021 12.79z" strokeLinecap="round" strokeLinejoin="round" />
        </svg>
      ) : (
        <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" className="h-3.5 w-3.5">
          <circle cx="12" cy="12" r="4.2" />
          <path
            d="M12 2v2.5M12 19.5V22M4.22 4.22l1.77 1.77M18.01 18.01l1.77 1.77M2 12h2.5M19.5 12H22M4.22 19.78l1.77-1.77M18.01 5.99l1.77-1.77"
            strokeLinecap="round"
          />
        </svg>
      )}
    </button>
  );
}
