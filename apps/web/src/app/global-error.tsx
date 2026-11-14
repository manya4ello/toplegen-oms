'use client';

import { useEffect, useState } from 'react';
import {
  DEFAULT_LOCALE,
  DEFAULT_THEME,
  dict,
  getDir,
  isLocale,
  isTheme,
  type Locale,
  type Theme,
} from '@/lib/i18n';

/**
 * Root-layout error boundary. The normal app stylesheet and providers are not
 * available here, so keep this page self-contained and recover the user's
 * saved theme/locale directly from the same cookies used by the app shell.
 */
export const GLOBAL_ERROR_THEME_TOKENS = {
  light: {
    background: '#f4f5f7', surface: '#ffffff', border: '#d0d5dd', ink: '#0b1220',
    body: '#374151', muted: '#626b78', action: '#1f56e6', actionInk: '#ffffff',
  },
  dark: {
    background: '#0a0c10', surface: '#11141a', border: '#333a48', ink: '#e6e9ef',
    body: '#b7bdc9', muted: '#848c9b', action: '#6e9bff', actionInk: '#0a0c10',
  },
  dusk: {
    background: '#0f0d17', surface: '#181521', border: '#3a3350', ink: '#ece7f5',
    body: '#b7b0c9', muted: '#877e9b', action: '#b59cf5', actionInk: '#0f0d17',
  },
} as const;

const STANDALONE_STYLES = `
  :root {
    color-scheme: light;
    --error-bg: ${GLOBAL_ERROR_THEME_TOKENS.light.background};
    --error-surface: ${GLOBAL_ERROR_THEME_TOKENS.light.surface};
    --error-border: ${GLOBAL_ERROR_THEME_TOKENS.light.border};
    --error-ink: ${GLOBAL_ERROR_THEME_TOKENS.light.ink};
    --error-body: ${GLOBAL_ERROR_THEME_TOKENS.light.body};
    --error-muted: ${GLOBAL_ERROR_THEME_TOKENS.light.muted};
    --error-action: ${GLOBAL_ERROR_THEME_TOKENS.light.action};
    --error-action-ink: ${GLOBAL_ERROR_THEME_TOKENS.light.actionInk};
  }
  :root[data-theme="dark"] {
    color-scheme: dark;
    --error-bg: ${GLOBAL_ERROR_THEME_TOKENS.dark.background};
    --error-surface: ${GLOBAL_ERROR_THEME_TOKENS.dark.surface};
    --error-border: ${GLOBAL_ERROR_THEME_TOKENS.dark.border};
    --error-ink: ${GLOBAL_ERROR_THEME_TOKENS.dark.ink};
    --error-body: ${GLOBAL_ERROR_THEME_TOKENS.dark.body};
    --error-muted: ${GLOBAL_ERROR_THEME_TOKENS.dark.muted};
    --error-action: ${GLOBAL_ERROR_THEME_TOKENS.dark.action};
    --error-action-ink: ${GLOBAL_ERROR_THEME_TOKENS.dark.actionInk};
  }
  :root[data-theme="dusk"] {
    color-scheme: dark;
    --error-bg: ${GLOBAL_ERROR_THEME_TOKENS.dusk.background};
    --error-surface: ${GLOBAL_ERROR_THEME_TOKENS.dusk.surface};
    --error-border: ${GLOBAL_ERROR_THEME_TOKENS.dusk.border};
    --error-ink: ${GLOBAL_ERROR_THEME_TOKENS.dusk.ink};
    --error-body: ${GLOBAL_ERROR_THEME_TOKENS.dusk.body};
    --error-muted: ${GLOBAL_ERROR_THEME_TOKENS.dusk.muted};
    --error-action: ${GLOBAL_ERROR_THEME_TOKENS.dusk.action};
    --error-action-ink: ${GLOBAL_ERROR_THEME_TOKENS.dusk.actionInk};
  }
  * { box-sizing: border-box; }
  html, body { min-height: 100%; }
  body {
    margin: 0;
    background: var(--error-bg);
    color: var(--error-ink);
    font-family: system-ui, -apple-system, "Segoe UI", sans-serif;
  }
  .global-error-page {
    display: flex;
    min-height: 100dvh;
    align-items: center;
    justify-content: center;
    padding: 24px 16px;
  }
  .global-error-content {
    width: min(100%, 480px);
    text-align: center;
  }
  .global-error-brand {
    display: inline-flex;
    min-height: 40px;
    align-items: center;
    justify-content: center;
    margin-bottom: 20px;
    padding: 0 12px;
    border-radius: 6px;
    background: #1f56e6;
  }
  .global-error-brand img { display: block; width: auto; height: 22px; }
  .global-error-art {
    display: block;
    width: min(160px, 48vw);
    height: auto;
    margin: 0 auto 14px;
    color: var(--error-muted);
  }
  .global-error-code {
    margin-bottom: 6px;
    color: var(--error-muted);
    font: 600 11px/1.5 ui-monospace, Menlo, monospace;
    letter-spacing: 1px;
  }
  .global-error-title {
    margin: 0;
    color: var(--error-ink);
    font-size: 28px;
    font-weight: 600;
    line-height: 1.2;
    text-wrap: balance;
  }
  .global-error-body {
    max-width: 65ch;
    margin: 10px auto 0;
    color: var(--error-body);
    font-size: 14px;
    line-height: 1.55;
    text-wrap: pretty;
  }
  .global-error-actions {
    display: flex;
    flex-wrap: wrap;
    justify-content: center;
    gap: 8px;
    margin-top: 24px;
  }
  .global-error-button {
    display: inline-flex;
    min-height: 44px;
    align-items: center;
    justify-content: center;
    border: 1px solid transparent;
    border-radius: 6px;
    padding: 0 14px;
    font: 500 13px/1 system-ui, -apple-system, "Segoe UI", sans-serif;
    text-decoration: none;
    cursor: pointer;
  }
  .global-error-button:focus-visible {
    outline: 2px solid var(--error-action);
    outline-offset: 2px;
  }
  .global-error-button-primary {
    background: var(--error-action);
    color: var(--error-action-ink);
  }
  .global-error-button-secondary {
    border-color: var(--error-border);
    background: var(--error-surface);
    color: var(--error-ink);
  }
  .global-error-request {
    display: inline-flex;
    max-width: 100%;
    align-items: center;
    gap: 8px;
    margin-top: 24px;
    border: 1px solid var(--error-border);
    border-radius: 6px;
    background: var(--error-surface);
    padding: 7px 10px;
    color: var(--error-muted);
    font-size: 12px;
    line-height: 1.4;
  }
  .global-error-request-id {
    color: var(--error-body);
    font-family: ui-monospace, Menlo, monospace;
    font-weight: 500;
    overflow-wrap: anywhere;
  }
  @media (max-width: 360px) {
    .global-error-title { font-size: 24px; }
    .global-error-actions { flex-direction: column; }
    .global-error-button { width: 100%; }
  }
`;

export function GlobalErrorPage({
  error,
  reset,
  locale,
  theme,
}: {
  error: Error & { digest?: string };
  reset: () => void;
  locale: Locale;
  theme: Theme;
}) {
  const copy = dict[locale].errorPages;
  const dir = getDir(locale);

  return (
    <html lang={locale} dir={dir} data-theme={theme}>
      <body>
        <style>{STANDALONE_STYLES}</style>
        <main lang={locale} dir={dir} className="global-error-page">
          <div className="global-error-content">
            <div className="global-error-brand" dir="ltr">
              {/* eslint-disable-next-line @next/next/no-img-element -- standalone root error cannot rely on the normal app tree */}
              <img src="/brand/logo-horizontal-white.svg" alt="Toplegen" />
            </div>
            <svg
              className="global-error-art"
              viewBox="0 0 160 160"
              width="160"
              height="160"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.25"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <path d="M104 38a22 22 0 00-26 28L36 108a8 8 0 0011 11l42-42a22 22 0 0026-26l-12 12-10-2-2-10z" />
              <path d="M44 116l8 8" stroke="var(--error-action)" strokeWidth="1.5" />
            </svg>
            <div className="global-error-code">{copy.unexpectedCode}</div>
            <h1 className="global-error-title">{copy.unexpectedTitle}</h1>
            <p className="global-error-body">{copy.unexpectedBody}</p>
            <div className="global-error-actions">
              <button
                type="button"
                onClick={() => reset()}
                className="global-error-button global-error-button-primary"
              >
                {copy.tryAgain}
              </button>
              {/* eslint-disable-next-line @next/next/no-html-link-for-pages -- global-error renders without the Next app tree */}
              <a href="/app/support" className="global-error-button global-error-button-secondary">
                {copy.contactSupport}
              </a>
            </div>
            {error.digest ? (
              <div className="global-error-request">
                <span>{copy.requestId}</span>
                <bdi dir="ltr" className="global-error-request-id">{error.digest}</bdi>
              </div>
            ) : null}
          </div>
        </main>
      </body>
    </html>
  );
}

function readCookieValue(name: string): string | undefined {
  const prefix = `${name}=`;
  const cookie = document.cookie.split(';').map((part) => part.trim()).find((part) => part.startsWith(prefix));
  return cookie?.slice(prefix.length);
}

export default function GlobalError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const [locale, setLocale] = useState<Locale>(DEFAULT_LOCALE);
  const [theme, setTheme] = useState<Theme>(DEFAULT_THEME);

  useEffect(() => {
    const timeout = window.setTimeout(() => {
      const storedTheme = readCookieValue('theme');
      const storedLocale = readCookieValue('locale');
      setTheme(isTheme(storedTheme) ? storedTheme : DEFAULT_THEME);
      setLocale(isLocale(storedLocale) ? storedLocale : DEFAULT_LOCALE);
    }, 0);
    return () => window.clearTimeout(timeout);
  }, []);

  return <GlobalErrorPage error={error} reset={reset} locale={locale} theme={theme} />;
}
