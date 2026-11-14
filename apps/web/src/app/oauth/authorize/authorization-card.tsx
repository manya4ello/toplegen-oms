'use client';

import { useState } from 'react';
import { CompanyLogo } from '@/components/company-logo';
import { LanguageSwitcher } from '@/components/language-switcher';
import { ThemeToggle } from '@/components/theme-toggle';
import { useLocale } from '@/components/providers';
import type { Locale } from '@/lib/i18n';

interface AuthorizationCardProps {
  request: Record<string, string>;
  clientName: string;
  /** Host of the redirect_uri the authorization code will be sent to (#35). */
  redirectHost: string;
  /** The redirect stays on the person's own computer (127.0.0.1 / localhost). */
  redirectLoopback: boolean;
  userName: string;
}

const COPY = {
  ru: { eyebrow: 'Безопасное подключение', title: 'Подключить к Toplegen', asks: 'запрашивает доступ к вашему аккаунту', signed: 'Вы вошли как', access: 'Что получит ИИ', permissions: 'Работа с данными только в рамках ваших текущих ролей и прав', actions: 'Выполнение действий Toplegen от вашего имени с сохранением аудита', revoke: 'Доступ можно в любой момент отключить в Настройки → ИИ и API', approve: 'Разрешить', deny: 'Отказать', working: 'Подключение…', error: 'Не удалось завершить подключение.', unverified: 'Не проверено', destination: 'Доступ получит', loopback: 'программа на этом компьютере', caution: 'Название «{name}» указало само приложение, Toplegen его не проверяет. Разрешайте, только если вы сами только что начали подключение и узнаёте этот адрес.' },
  en: { eyebrow: 'Secure connection', title: 'Connect to Toplegen', asks: 'is requesting access to your account', signed: 'Signed in as', access: 'What the AI will receive', permissions: 'Access to data only within your current roles and permissions', actions: 'Toplegen actions on your behalf with a complete audit trail', revoke: 'You can disconnect access at any time in Settings → AI & API', approve: 'Allow', deny: 'Deny', working: 'Connecting…', error: 'Unable to complete the connection.', unverified: 'Unverified', destination: 'Access will be sent to', loopback: 'an app on this computer', caution: 'The name “{name}” was chosen by the app itself; Toplegen does not verify it. Allow only if you started this connection yourself just now and recognise this address.' },
  he: { eyebrow: 'חיבור מאובטח', title: 'חיבור ל-Toplegen', asks: 'מבקש גישה לחשבון שלך', signed: 'מחובר בתור', access: 'מה יקבל ה-AI', permissions: 'גישה לנתונים רק בהתאם לתפקידים ולהרשאות הנוכחיים שלך', actions: 'ביצוע פעולות Toplegen בשמך עם תיעוד ביקורת מלא', revoke: 'ניתן לנתק את הגישה בכל עת בהגדרות ← AI ו-API', approve: 'אישור', deny: 'דחייה', working: 'מתחבר…', error: 'לא ניתן להשלים את החיבור.', unverified: 'לא מאומת', destination: 'הגישה תישלח אל', loopback: 'אפליקציה במחשב הזה', caution: 'השם „{name}” נבחר על ידי האפליקציה עצמה, ו-Toplegen אינו מאמת אותו. אשרו רק אם התחלתם את החיבור הזה בעצמכם עכשיו ואתם מזהים את הכתובת.' },
} satisfies Record<Locale, Record<string, string>>;

export function AuthorizationCard({ request, clientName, redirectHost, redirectLoopback, userName }: AuthorizationCardProps) {
  const { locale } = useLocale();
  const c = COPY[locale];
  const [busy, setBusy] = useState<'approve' | 'deny' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [cautionBefore, cautionAfter] = c.caution.split('{name}');
  const displayClientName = clientName.replace(/\p{Bidi_Control}/gu, '');

  async function decide(approved: boolean) {
    setBusy(approved ? 'approve' : 'deny');
    setError(null);
    try {
      const response = await fetch('/api/proxy/oauth/authorize/decision', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ ...request, approved }),
      });
      const body = await response.json().catch(() => null) as { redirectUrl?: string; message?: string } | null;
      if (!response.ok || !body?.redirectUrl) throw new Error(body?.message ?? c.error);
      window.location.assign(body.redirectUrl);
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : c.error);
      setBusy(null);
    }
  }

  return (
    <main dir={locale === 'he' ? 'rtl' : 'ltr'} className="page-bg grid min-h-screen place-items-center px-4 py-8 text-text-1">
      <section className="min-w-0 w-full max-w-xl rounded-lg border border-border-1 bg-surface p-5 shadow-sm sm:p-6">
        <div className="flex flex-wrap items-start gap-3">
          <CompanyLogo variant="light" height={28} />
          <div className="ms-auto flex items-center gap-2"><LanguageSwitcher /><ThemeToggle /></div>
        </div>
        <div className="mt-8">
          <p className="font-mono text-xs uppercase tracking-[0.16em] text-text-3">{c.eyebrow}</p>
          <h1 className="mt-1 text-2xl font-semibold tracking-[-0.02em]">{c.title}</h1>
          <p className="mt-3 text-sm leading-6 text-text-2">
            <strong className="font-semibold text-text-1 [overflow-wrap:anywhere]"><bdi>{displayClientName}</bdi></strong>{' '}
            <span className="inline-block rounded-[4px] border border-tone-warning-bd bg-tone-warning-bg px-1.5 align-[1px] text-xs font-medium leading-5 text-tone-warning-fg">{c.unverified}</span>{' '}
            {c.asks}.
          </p>
        </div>
        <dl className="mt-5 divide-y divide-border-1 rounded-md border border-border-1 bg-surface-2 text-sm">
          <div className="flex flex-wrap gap-x-2 gap-y-1 px-4 py-3">
            <dt className="text-text-3">{c.destination}:</dt>
            <dd id="oauth-receiver" className="min-w-0 max-w-full">
              <bdi dir="ltr" className="break-all font-mono font-medium text-text-1">{redirectHost}</bdi>
              {redirectLoopback && <span className="text-text-2"> ({c.loopback})</span>}
            </dd>
          </div>
          <div className="flex flex-wrap gap-x-2 gap-y-1 px-4 py-3">
            <dt className="text-text-3">{c.signed}:</dt>
            <dd className="min-w-0 font-medium [overflow-wrap:anywhere]"><bdi>{userName}</bdi></dd>
          </div>
        </dl>
        <p id="oauth-consent-warning" role="note" tabIndex={0} className="mt-3 rounded-md border border-tone-warning-bd bg-tone-warning-bg px-4 py-3 text-sm leading-6 text-tone-warning-fg [overflow-wrap:anywhere] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">
          {cautionBefore}<bdi>{displayClientName}</bdi>{cautionAfter}
        </p>
        <div className="mt-5">
          <h2 className="text-sm font-semibold">{c.access}</h2>
          <ul className="mt-3 grid gap-2 text-sm text-text-2">
            <li className="flex gap-3"><span aria-hidden className="mt-0.5 text-accent">✓</span><span>{c.permissions}</span></li>
            <li className="flex gap-3"><span aria-hidden className="mt-0.5 text-accent">✓</span><span>{c.actions}</span></li>
            <li className="flex gap-3"><span aria-hidden className="mt-0.5 text-accent">✓</span><span>{c.revoke}</span></li>
          </ul>
        </div>
        {error && <p role="alert" className="mt-5 rounded-md border border-tone-critical-bd bg-tone-critical-bg px-4 py-3 text-sm text-tone-critical-fg">{error}</p>}
        <div className="mt-6 flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
          <button type="button" onClick={() => void decide(false)} disabled={busy !== null} className="min-h-11 rounded-md border border-border-2 px-4 text-sm font-medium transition hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-50">{c.deny}</button>
          <button type="button" aria-describedby="oauth-receiver oauth-consent-warning" onClick={() => void decide(true)} disabled={busy !== null} className="min-h-11 rounded-md bg-accent px-4 text-sm font-medium text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border disabled:opacity-50">{busy === 'approve' ? c.working : c.approve}</button>
        </div>
      </section>
    </main>
  );
}
