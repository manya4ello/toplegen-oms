'use client';

import { useCallback, useEffect, useId, useRef, useState } from 'react';

/**
 * Cloudflare Turnstile widget (FEAT-089).
 *
 * Loads the public site key from the same-origin runtime-config route, so one
 * canonical web image works for every installation. The widget is a no-op
 * when no key is configured. The host form
 * handles the empty-token case by submitting normally — the backend's
 * CaptchaGuard mirrors the same env-gated behaviour.
 *
 * Usage:
 *   <TurnstileWidget siteKey={siteKey} onVerify={(token) => setCaptchaToken(token)} />
 *
 * Implementation note: the widget is rendered exactly once per mount and
 * cleaned up on unmount. Callbacks are routed through refs so a parent
 * re-render that creates new `onVerify` / `onExpire` references does NOT
 * tear down and re-create the iframe — that race caused the widget to
 * flicker (and the captcha-token state to never settle).
 */

declare global {
  interface Window {
    turnstile?: {
      render: (
        container: string | HTMLElement,
        opts: {
          sitekey: string;
          callback?: (token: string) => void;
          'error-callback'?: (errorCode?: string) => void;
          'expired-callback'?: () => void;
          theme?: 'light' | 'dark' | 'auto';
        },
      ) => string;
      reset: (widgetId?: string) => void;
      remove: (widgetId?: string) => void;
    };
  }
}

interface TurnstileWidgetProps {
  siteKey: string;
  scriptRetryKey?: number;
  onVerify: (token: string) => void;
  onExpire?: () => void;
  onError?: (errorCode?: string) => void;
}

interface TurnstileRuntimeConfig {
  turnstileSiteKey: string | null;
}

let runtimeConfigPromise: Promise<TurnstileRuntimeConfig> | null = null;
const TURNSTILE_SCRIPT_URL =
  'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

function loadRuntimeConfig(): Promise<TurnstileRuntimeConfig> {
  if (runtimeConfigPromise) return runtimeConfigPromise;

  const controller = new AbortController();
  let timeout: ReturnType<typeof setTimeout> | undefined;
  const config = fetch('/api/runtime-config', {
    cache: 'no-store',
    signal: controller.signal,
  })
    .then((response) => {
      if (!response.ok) throw new Error('Runtime configuration is unavailable');
      return response.json() as Promise<TurnstileRuntimeConfig>;
    });
  const deadline = new Promise<never>((_, reject) => {
    timeout = setTimeout(() => {
      controller.abort();
      reject(new Error('Runtime configuration timed out'));
    }, 8_000);
  });
  // The deadline covers response headers and body consumption, even when a
  // stalled fetch/body does not settle in response to the abort signal.
  runtimeConfigPromise = Promise.race([config, deadline])
    .finally(() => clearTimeout(timeout));
  return runtimeConfigPromise;
}

export function useTurnstileConfig() {
  const [siteKey, setSiteKey] = useState<string | null | undefined>(undefined);
  const [error, setError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const configRequestRef = useRef<Promise<TurnstileRuntimeConfig> | null>(null);

  useEffect(() => {
    let active = true;
    setSiteKey(undefined);
    setError(false);
    const configRequest = loadRuntimeConfig();
    configRequestRef.current = configRequest;
    void configRequest.then(
      (config) => {
        if (active && configRequestRef.current === configRequest) {
          setSiteKey(config.turnstileSiteKey);
        }
      },
      () => {
        if (runtimeConfigPromise === configRequest) runtimeConfigPromise = null;
        if (active && configRequestRef.current === configRequest) {
          setSiteKey(null);
          setError(true);
        }
      },
    );
    return () => {
      active = false;
      if (configRequestRef.current === configRequest) configRequestRef.current = null;
    };
  }, [attempt]);

  const retry = useCallback(() => {
    if (runtimeConfigPromise === configRequestRef.current) runtimeConfigPromise = null;
    // Invalidate this attempt before React runs the next effect's cleanup.
    configRequestRef.current = null;
    setAttempt((value) => value + 1);
  }, []);

  return {
    loading: siteKey === undefined,
    enabled: Boolean(siteKey),
    siteKey: siteKey ?? null,
    error,
    retry,
  };
}

export function TurnstileWidget({
  siteKey,
  scriptRetryKey = 0,
  onVerify,
  onExpire,
  onError,
}: TurnstileWidgetProps) {
  const containerId = useId();
  const containerRef = useRef<HTMLDivElement>(null);
  const widgetIdRef = useRef<string | null>(null);

  // Latch callbacks in refs so the render effect can stay deps-stable.
  // Updating the .current on every render is the standard ref-callback
  // pattern — no re-render, no effect re-run.
  const onVerifyRef = useRef(onVerify);
  const onExpireRef = useRef(onExpire);
  const onErrorRef = useRef(onError);
  onVerifyRef.current = onVerify;
  onExpireRef.current = onExpire;
  onErrorRef.current = onError;

  useEffect(() => {
    if (!siteKey || window.turnstile) return;

    let script = document.querySelector<HTMLScriptElement>(
      `script[src="${TURNSTILE_SCRIPT_URL}"]`,
    );
    let ownsScript = false;

    const handleError = () => {
      onExpireRef.current?.();
      onErrorRef.current?.('script-load-failed');
    };

    if (!script) {
      script = document.createElement('script');
      script.src = TURNSTILE_SCRIPT_URL;
      script.async = true;
      script.defer = true;
      script.addEventListener('error', handleError);
      document.head.appendChild(script);
      ownsScript = true;
    } else {
      script.addEventListener('error', handleError);
    }

    return () => {
      script?.removeEventListener('error', handleError);
      // Failed or incomplete loads must not poison a later retry. A successful
      // shared runtime stays available to other Turnstile consumers.
      if (ownsScript && !window.turnstile) script?.remove();
    };
  }, [scriptRetryKey, siteKey]);

  useEffect(() => {
    if (!siteKey) return;

    let cancelled = false;
    let errorReported = false;
    let interval: number | null = null;
    let renderTimeout: number | null = null;

    const stopWaiting = () => {
      if (interval !== null) window.clearInterval(interval);
      if (renderTimeout !== null) window.clearTimeout(renderTimeout);
      interval = null;
      renderTimeout = null;
    };

    const reportError = (errorCode?: string) => {
      if (cancelled || errorReported) return;
      errorReported = true;
      stopWaiting();
      onExpireRef.current?.();
      onErrorRef.current?.(errorCode);
    };

    const tryRender = () => {
      if (cancelled) return;
      if (!window.turnstile || !containerRef.current || widgetIdRef.current) return;
      try {
        widgetIdRef.current = window.turnstile.render(containerRef.current, {
          sitekey: siteKey,
          callback: (token) => onVerifyRef.current(token),
          'expired-callback': () => onExpireRef.current?.(),
          'error-callback': reportError,
        });
        stopWaiting();
      } catch {
        reportError('render-failed');
      }
    };

    // Try once immediately (script may already be cached) and again on a
    // short poll until the script registers `window.turnstile`. The
    // <Script onLoad> isn't reliable when the script is loaded by an
    // earlier mount on the same page.
    tryRender();
    if (!widgetIdRef.current && !errorReported) {
      interval = window.setInterval(tryRender, 150);
      renderTimeout = window.setTimeout(
        () => reportError('render-timeout'),
        8_000,
      );
    }

    return () => {
      cancelled = true;
      stopWaiting();
      if (widgetIdRef.current && window.turnstile) {
        window.turnstile.remove(widgetIdRef.current);
        widgetIdRef.current = null;
      }
    };
  }, [siteKey]);

  return <div ref={containerRef} id={`turnstile-${containerId}`} />;
}
