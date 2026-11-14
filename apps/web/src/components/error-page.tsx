'use client';

/**
 * ErrorPage + 5 variants — design handoff Brief 5 Part B.
 *
 * Routes:
 *   404 — apps/web/src/app/{,app/}not-found.tsx                  → <Error404 />
 *   403 — apps/web/src/app/forbidden.tsx                          → <Error403 />
 *   500 — apps/web/src/app/{,app/}error.tsx                       → <Error500 />
 *   offline — invoked from offline detection (service-worker / hook)
 *   sub-expired — apps/web/src/app/subscription-expired/page.tsx → <ErrorSubExpired />
 *
 * Anatomy: vertical-rhythm, illustration 200×200 (handoff scales 1.25×),
 * uppercase mono error code above title, optional Request ID pill below
 * buttons. Calm, professional tone. Production must show Request ID but
 * never a stack trace.
 */

import Link from 'next/link';
import type { ReactNode } from 'react';
import { Button } from './button';
import { EmptyArt, type ArtKey } from './empty-state';
import { CompanyLogo } from './company-logo';
import { useLocale } from './providers';
import { getDir } from '@/lib/i18n';

interface ErrorAction {
  label: string;
  href?: string;
  onClick?: () => void;
}

interface ErrorPageProps {
  art: ArtKey;
  code?: string;
  title: string;
  body?: ReactNode;
  primary?: ErrorAction;
  secondary?: ErrorAction;
  requestId?: string;
  footnote?: ReactNode;
}

export function ErrorPage({
  art,
  code,
  title,
  body,
  primary,
  secondary,
  requestId,
  footnote,
}: ErrorPageProps) {
  const { locale, t } = useLocale();
  return (
    <div
      lang={locale}
      dir={getDir(locale)}
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        alignItems: 'center',
        justifyContent: 'center',
        background: 'var(--bg-canvas)',
        padding: 32,
        textAlign: 'center',
        minHeight: '100vh',
        position: 'relative',
      }}
    >
      <div
        dir="ltr"
        style={{
          position: 'absolute',
          top: 16,
          insetInlineStart: 16,
          display: 'inline-flex',
          alignItems: 'center',
          minHeight: 40,
          padding: '0 12px',
          borderRadius: 6,
          background: 'var(--login-brand-panel)',
        }}
      >
        <CompanyLogo variant="dark" height={22} />
      </div>

      <div
        style={{
          color: 'var(--text-2)',
          width: 200,
          height: 200,
          marginBottom: 14,
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          transform: 'scale(1.25)',
        }}
      >
        {EmptyArt[art]}
      </div>

      {code && (
        <div
          className="mono"
          style={{
            fontSize: 11,
            color: 'var(--text-2)',
            textTransform: 'uppercase',
            letterSpacing: 1,
            fontWeight: 600,
            marginBottom: 6,
          }}
        >
          {code}
        </div>
      )}

      <h1
        style={{
          fontSize: 28,
          fontWeight: 600,
          color: 'var(--text-1)',
          margin: 0,
          letterSpacing: -0.4,
        }}
      >
        {title}
      </h1>

      {body && (
        <p
          style={{
            fontSize: 14,
            color: 'var(--text-2)',
            lineHeight: 1.55,
            maxWidth: 480,
            margin: '10px 0 0',
          }}
        >
          {body}
        </p>
      )}

      {(primary || secondary) && (
        <div style={{ display: 'flex', gap: 8, marginTop: 24 }}>
          {primary && <ErrorButton action={primary} variant="primary-contrast" />}
          {secondary && <ErrorButton action={secondary} variant="secondary" />}
        </div>
      )}

      {requestId && <RequestIdPill id={requestId} labels={t.errorPages} />}

      {footnote && (
        <div style={{ marginTop: 12, fontSize: 12, lineHeight: 1.5, color: 'var(--text-2)', maxWidth: 480 }}>
          {footnote}
        </div>
      )}
    </div>
  );
}

function ErrorButton({ action, variant }: { action: ErrorAction; variant: 'primary-contrast' | 'secondary' }) {
  const btn = (
    <Button variant={variant} size="lg" onClick={action.onClick}>
      {action.label}
    </Button>
  );
  if (action.href) {
    return (
      <Link href={action.href} style={{ textDecoration: 'none' }}>
        {btn}
      </Link>
    );
  }
  return btn;
}

function RequestIdPill({ id, labels }: { id: string; labels: ReturnType<typeof useLocale>['t']['errorPages'] }) {
  return (
    <div
      style={{
        marginTop: 28,
        padding: '6px 12px',
        borderRadius: 99,
        background: 'var(--bg-surface)',
        border: '1px solid var(--border-1)',
        fontSize: 11,
        color: 'var(--text-2)',
        display: 'inline-flex',
        alignItems: 'center',
        gap: 8,
      }}
    >
      <span>{labels.requestId}</span>
      <span className="mono" style={{ color: 'var(--text-2)', fontWeight: 500 }}>
        {id}
      </span>
      <button
        type="button"
        onClick={() => {
          if (typeof navigator !== 'undefined' && navigator.clipboard) {
            void navigator.clipboard.writeText(id);
          }
        }}
        title={labels.copyRequestId}
        aria-label={labels.copyRequestId}
        style={{
          width: 18,
          height: 18,
          borderRadius: 3,
          border: 'none',
          background: 'transparent',
          cursor: 'pointer',
          color: 'var(--text-2)',
          display: 'inline-flex',
          alignItems: 'center',
          justifyContent: 'center',
          padding: 0,
        }}
      >
        <svg width={11} height={11} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
          <rect x="9" y="9" width="13" height="13" rx="2" />
          <path d="M5 15V5a2 2 0 012-2h10" />
        </svg>
      </button>
    </div>
  );
}

/* ─────────────────────────────────────────────────────────────────────────
   Variants
   ───────────────────────────────────────────────────────────────────── */

export function Error404({ homeHref = '/app' }: { homeHref?: string }) {
  const { t } = useLocale();
  const copy = t.errorPages;
  return (
    <ErrorPage
      art="compass"
      code={copy.notFoundCode}
      title={copy.notFoundTitle}
      body={copy.notFoundBody}
      primary={{ label: copy.backToDashboard, href: homeHref }}
      secondary={{ label: copy.contactSupport, href: '/app/support' }}
    />
  );
}

export function Error403({
  permission,
  admins,
  homeHref = '/app',
}: {
  permission?: string;
  admins?: string[];
  homeHref?: string;
}) {
  const { t } = useLocale();
  const copy = t.errorPages;
  return (
    <ErrorPage
      art="lock"
      code={copy.forbiddenCode}
      title={copy.forbiddenTitle}
      body={
        permission ? (
          <>
            {copy.forbiddenPermissionPrefix}
            <span
              className="mono"
              dir="ltr"
              style={{
                background: 'var(--bg-surface)',
                padding: '1px 6px',
                borderRadius: 3,
                border: '1px solid var(--border-1)',
              }}
            >
              {permission}
            </span>
            {copy.forbiddenPermissionSuffix}
          </>
        ) : (
          copy.forbiddenMissingPermission
        )
      }
      primary={{ label: copy.backToDashboard, href: homeHref }}
      secondary={{ label: copy.requestAccess, href: '/app/support' }}
      footnote={admins && admins.length > 0 ? `${copy.yourAdmins} ${admins.join(', ')}` : undefined}
    />
  );
}

export function Error500({
  onRetry,
  requestId,
}: {
  onRetry?: () => void;
  requestId?: string;
}) {
  const { t } = useLocale();
  const copy = t.errorPages;
  return (
    <ErrorPage
      art="wrench"
      code={copy.unexpectedCode}
      title={copy.unexpectedTitle}
      body={copy.unexpectedBody}
      primary={{ label: copy.tryAgain, onClick: onRetry }}
      secondary={{ label: copy.contactSupport, href: '/app/support' }}
      requestId={requestId}
    />
  );
}

export function ErrorOffline({
  onRetry,
  lastConnected,
}: {
  onRetry?: () => void;
  lastConnected?: string;
}) {
  const { t } = useLocale();
  const copy = t.errorPages;
  return (
    <ErrorPage
      art="cloud"
      code={copy.offlineCode}
      title={copy.offlineTitle}
      body={copy.offlineBody}
      primary={{ label: copy.retryNow, onClick: onRetry }}
      footnote={
        lastConnected ? copy.lastConnected.replace('{date}', lastConnected) : copy.changesSync
      }
    />
  );
}

export function ErrorSubExpired({
  renewHref = '/app/settings/subscription',
  contactHref = '/app/support',
  retentionEndDate,
}: {
  renewHref?: string;
  contactHref?: string;
  /** ISO date string when retention expires; renders to footnote. */
  retentionEndDate?: string;
}) {
  const { locale, t } = useLocale();
  const copy = t.errorPages;
  const formatted = retentionEndDate
    ? new Date(retentionEndDate).toLocaleDateString(
        locale === 'ru' ? 'ru-RU' : locale === 'he' ? 'he-IL-u-ca-gregory' : 'en-GB',
        { day: '2-digit', month: 'short', year: 'numeric' },
      )
    : null;
  return (
    <ErrorPage
      art="hourglass"
      code={copy.subscriptionCode}
      title={copy.subscriptionTitle}
      body={copy.subscriptionBody}
      primary={{ label: copy.renewSubscription, href: renewHref }}
      secondary={{ label: copy.contactUs, href: contactHref }}
      footnote={
        formatted ? copy.dataPreservedUntil.replace('{date}', formatted) : copy.dataPreserved60Days
      }
    />
  );
}
