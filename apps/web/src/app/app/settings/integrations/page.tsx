'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import type { MessengerConnectionRecord } from '@/lib/domain';
import { useLocale } from '@/components/providers';

interface EmailStatus {
  connected: boolean;
  fromEmail: string | null;
  lifecycle: string | null;
  readHealth: string | null;
  sendHealth: string | null;
}
interface TelegramStatus { connected: boolean; webhookUrl: string | null; }
interface QbMappingStatus { configured: 'full' | 'partial' | 'none'; filledCount: number; }
interface ICountStatus { configured: boolean; }
interface QuickBooksAccountMapping {
  salesRevenue: string; accountsReceivable: string; costOfGoods: string;
  freightLandedCost: string; accountsPayable: string; customerDeposits: string;
}

const TOTAL_QB_FIELDS = 6;

const EMAIL_COPY = {
  ru: {
    title: 'Почта организации', blocked: 'Почтовый ящик заблокирован — требуется повторная авторизация.',
    degraded: 'Одна из почтовых функций требует внимания', unknown: 'Подключено, ожидается первая проверка состояния',
    recovery: 'Почтовое подключение требует завершения восстановления.',
    hint: 'Сначала Google или Microsoft OAuth; защищённый SMTP/IMAP — запасной вариант.', loadError: 'Не удалось проверить почтовые подключения.',
  },
  en: {
    title: 'Organization email', blocked: 'A mailbox is blocked — reauthorization is required.',
    degraded: 'One email capability needs attention', unknown: 'Connected, awaiting the first health check',
    recovery: 'The email connection needs recovery to be completed.',
    hint: 'Google or Microsoft OAuth first; protected SMTP/IMAP only as a fallback.', loadError: 'Email connections could not be checked.',
  },
  he: {
    title: 'אימייל ארגוני', blocked: 'תיבת דואר חסומה — נדרש אישור מחדש.',
    degraded: 'אחת מיכולות האימייל דורשת טיפול', unknown: 'מחובר, ממתין לבדיקת התקינות הראשונה',
    recovery: 'יש להשלים את שחזור חיבור האימייל.',
    hint: 'תחילה Google או Microsoft OAuth; ‏SMTP/IMAP מוגן משמש רק כחלופה.', loadError: 'לא ניתן לבדוק את חיבורי האימייל.',
  },
} as const;

async function responseJson<T>(response: Response): Promise<T> {
  if (!response.ok) throw new Error(`HTTP ${response.status}`);
  return response.json() as Promise<T>;
}

function aggregateHealth(values: string[]): string | null {
  if (values.includes('BLOCKED')) return 'BLOCKED';
  if (values.includes('DEGRADED')) return 'DEGRADED';
  if (values.includes('UNKNOWN')) return 'UNKNOWN';
  if (values.length > 0 && values.every((value) => value === 'HEALTHY')) return 'HEALTHY';
  return values[0] ?? null;
}

function StatusDot({ status }: { status: 'green' | 'amber' | 'red' | 'grey' }) {
  const color =
    status === 'green' ? 'bg-emerald-400'
    : status === 'amber' ? 'bg-amber-400'
    : status === 'red' ? 'bg-red-500'
    : 'bg-slate-300';
  return <span className={`inline-block h-2 w-2 rounded-full ${color}`} />;
}

function emailDotStatus(s: EmailStatus): 'green' | 'amber' | 'red' | 'grey' {
  if (!s.connected) return 'grey';
  if (s.readHealth === 'BLOCKED' || s.sendHealth === 'BLOCKED') return 'red';
  if (s.readHealth === 'DEGRADED' || s.sendHealth === 'DEGRADED') return 'amber';
  if (s.readHealth === 'HEALTHY' && s.sendHealth === 'HEALTHY') return 'green';
  return 'grey';
}

export default function IntegrationsPage() {
  const { t, locale } = useLocale();
  const i = t.integrations;
  const emailCopy = EMAIL_COPY[locale];
  const [emailStatus, setEmailStatus] = useState<EmailStatus | null>(null);
  const [telegramStatus, setTelegramStatus] = useState<TelegramStatus | null>(null);
  const [qbStatus, setQbStatus] = useState<QbMappingStatus | null>(null);
  const [icountStatus, setIcountStatus] = useState<ICountStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);

  useEffect(() => {
    async function loadStatuses() {
      const results = await Promise.allSettled([
        fetch('/api/proxy/messenger/connections', { credentials: 'include' }).then(
          (r) => responseJson<{ connections: MessengerConnectionRecord[] }>(r)
        ),
        fetch('/api/proxy/integrations/config/quickbooks/account-mapping', { credentials: 'include' }).then(
          (r) => responseJson<{ mapping: QuickBooksAccountMapping | null }>(r)
        ),
        fetch('/api/proxy/email/connectors', { credentials: 'include' }).then(
          (r) => responseJson<Array<{
            ownership: string;
            lifecycle: string;
            canonicalEmail: string;
            readHealth: string;
            sendHealth: string;
          }>>(r)
        ),
        fetch('/api/proxy/integrations/config', { credentials: 'include' }).then(
          (r) => responseJson<{ items: Array<{ provider: string; isActive: boolean }> }>(r)
        ),
      ]);

      const [telegramResult, qbResult, emailResult, configsResult] = results;

      if (telegramResult.status === 'fulfilled') {
        const tgConn = telegramResult.value.connections.find((c) => c.platform === 'telegram');
        setTelegramStatus({ connected: tgConn?.isActive ?? false, webhookUrl: tgConn?.webhookUrl ?? null });
      } else {
        setTelegramStatus({ connected: false, webhookUrl: null });
      }

      if (qbResult.status === 'fulfilled') {
        const mapping = qbResult.value.mapping;
        if (!mapping) {
          setQbStatus({ configured: 'none', filledCount: 0 });
        } else {
          const filled = Object.values(mapping).filter((v) => v.trim() !== '').length;
          setQbStatus({ configured: filled === TOTAL_QB_FIELDS ? 'full' : filled > 0 ? 'partial' : 'none', filledCount: filled });
        }
      } else {
        setQbStatus({ configured: 'none', filledCount: 0 });
      }

      if (emailResult.status === 'fulfilled') {
        const connections = emailResult.value.filter(
          (item) => item.ownership === 'ORGANIZATION' && item.lifecycle !== 'DISCONNECTED',
        );
        const recoveryLifecycle = [
          'MANUAL_ACTION_REQUIRED',
          'REVOCATION_PENDING',
          'LOCALLY_DISABLED',
          'REAUTH_REQUIRED',
        ].find((lifecycle) => connections.some((item) => item.lifecycle === lifecycle));
        setEmailStatus({
          connected: connections.length > 0,
          fromEmail: connections.map((item) => item.canonicalEmail).join(', ') || null,
          lifecycle: recoveryLifecycle ?? (connections.some((item) => item.lifecycle === 'DEGRADED') ? 'DEGRADED' : connections[0]?.lifecycle ?? null),
          readHealth: aggregateHealth(connections.map((item) => item.readHealth)),
          sendHealth: aggregateHealth(connections.map((item) => item.sendHealth)),
        });
      } else {
        setEmailStatus({ connected: false, fromEmail: null, lifecycle: null, readHealth: null, sendHealth: null });
      }

      if (configsResult.status === 'fulfilled') {
        const ic = configsResult.value.items?.find((c) => c.provider === 'icount');
        setIcountStatus({ configured: ic?.isActive ?? false });
      } else {
        setIcountStatus({ configured: false });
      }

      if (results.some((r) => r.status === 'rejected')) {
        setLoadError(emailResult.status === 'rejected' ? emailCopy.loadError : i.loadError);
      }
    }

    void loadStatuses();
  }, [emailCopy.loadError, i.loadError]);

  const loading = emailStatus === null || telegramStatus === null || qbStatus === null || icountStatus === null;

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-3xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 md:flex-row md:items-center md:justify-between dark:bg-slate-900/85 dark:border-slate-700/70">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{i.eyebrow}</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{i.heading}</h1>
            <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{i.description}</p>
          </div>
          <Link href="/app/settings/company" className="onboarding-task-hide w-fit rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-400 dark:hover:text-slate-100">
            {i.back}
          </Link>
        </header>

        {loadError && (
          <div className="rounded-lg border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-800 dark:bg-amber-950/30 dark:border-amber-800 dark:text-amber-300">
            {loadError}
          </div>
        )}

        {/* Organization email — OAuth-first, with SMTP/IMAP as a protected fallback. */}
        <article className="rounded-lg card-surface border p-6 dark:bg-slate-900/85 dark:border-slate-700/70">
          <div className="flex items-start justify-between gap-4">
            <div className="grid gap-1.5">
              <div className="flex items-center gap-2">
                {loading ? (
                  <span className="inline-block h-2 w-2 rounded-full bg-slate-200 dark:bg-slate-700" />
                ) : (
                  <StatusDot status={emailDotStatus(emailStatus!)} />
                )}
                <h2 className="text-base font-semibold">{emailCopy.title}</h2>
              </div>
              {loading ? (
                <p className="text-sm text-text-3">{i.checking}</p>
              ) : !emailStatus!.connected ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">{i.notConfigured}</p>
              ) : ['REAUTH_REQUIRED', 'LOCALLY_DISABLED', 'REVOCATION_PENDING', 'MANUAL_ACTION_REQUIRED'].includes(emailStatus!.lifecycle ?? '') ? (
                <p className="text-sm text-red-700 dark:text-red-400">
                  {emailCopy.recovery}{emailStatus!.fromEmail ? ` — ${emailStatus!.fromEmail}` : ''}
                </p>
              ) : emailStatus!.readHealth === 'BLOCKED' || emailStatus!.sendHealth === 'BLOCKED' ? (
                <p className="text-sm text-red-700 dark:text-red-400">
                  {emailCopy.blocked}
                </p>
              ) : emailStatus!.readHealth === 'DEGRADED' || emailStatus!.sendHealth === 'DEGRADED' ? (
                <p className="text-sm text-amber-700 dark:text-amber-400">
                  {emailCopy.degraded}{emailStatus!.fromEmail ? ` — ${emailStatus!.fromEmail}` : ''}
                </p>
              ) : emailStatus!.readHealth === 'UNKNOWN' || emailStatus!.sendHealth === 'UNKNOWN' ? (
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  {emailCopy.unknown}{emailStatus!.fromEmail ? ` — ${emailStatus!.fromEmail}` : ''}
                </p>
              ) : (
                <p className="text-sm text-emerald-700 dark:text-emerald-400">
                  {i.connected}{emailStatus!.fromEmail ? ` — ${emailStatus!.fromEmail}` : ''}
                </p>
              )}
              <p className="text-xs text-slate-400 dark:text-slate-500">{emailCopy.hint}</p>
            </div>
            <Link href="/app/settings/email?scope=organization" className="shrink-0 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-400 dark:hover:text-slate-100">
              {i.configure}
            </Link>
          </div>
        </article>

        {/* Telegram */}
        <article className="rounded-lg card-surface border p-6 dark:bg-slate-900/85 dark:border-slate-700/70">
          <div className="flex items-start justify-between gap-4">
            <div className="grid gap-1.5">
              <div className="flex items-center gap-2">
                {loading ? <span className="inline-block h-2 w-2 rounded-full bg-slate-200 dark:bg-slate-700" /> : <StatusDot status={telegramStatus!.connected ? 'green' : 'grey'} />}
                <h2 className="text-base font-semibold">Telegram</h2>
              </div>
              {loading ? (
                <p className="text-sm text-text-3">{i.checking}</p>
              ) : telegramStatus!.connected ? (
                <p className="text-sm text-emerald-700 dark:text-emerald-400">{i.connected}{telegramStatus!.webhookUrl ? ` ${i.webhookActive}` : ''}</p>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400">{i.notConfigured}</p>
              )}
              <p className="text-xs text-slate-400 dark:text-slate-500">{i.telegramDesc}</p>
            </div>
            <Link href="/app/settings/messenger" className="shrink-0 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-400 dark:hover:text-slate-100">
              {i.configure}
            </Link>
          </div>
        </article>

        {/* QuickBooks */}
        <article className="rounded-lg card-surface border p-6 dark:bg-slate-900/85 dark:border-slate-700/70">
          <div className="flex items-start justify-between gap-4">
            <div className="grid gap-1.5">
              <div className="flex items-center gap-2">
                {loading ? <span className="inline-block h-2 w-2 rounded-full bg-slate-200 dark:bg-slate-700" /> : <StatusDot status={qbStatus!.configured === 'full' ? 'green' : qbStatus!.configured === 'partial' ? 'amber' : 'grey'} />}
                <h2 className="text-base font-semibold">QuickBooks</h2>
              </div>
              {loading ? (
                <p className="text-sm text-text-3">{i.checking}</p>
              ) : qbStatus!.configured === 'full' ? (
                <p className="text-sm text-emerald-700 dark:text-emerald-400">{i.qbAllMapped.replace('{n}', String(TOTAL_QB_FIELDS))}</p>
              ) : qbStatus!.configured === 'partial' ? (
                <p className="text-sm text-amber-700 dark:text-amber-400">{i.qbPartial.replace('{filled}', String(qbStatus!.filledCount)).replace('{total}', String(TOTAL_QB_FIELDS))}</p>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400">{i.qbNone}</p>
              )}
              <p className="text-xs text-slate-400 dark:text-slate-500">{i.qbDesc}</p>
            </div>
            <Link href="/app/settings/qb-export" className="shrink-0 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-400 dark:hover:text-slate-100">
              {i.configureMapping}
            </Link>
          </div>
        </article>

        {/* iCount */}
        <article className="rounded-lg card-surface border p-6 dark:bg-slate-900/85 dark:border-slate-700/70">
          <div className="flex items-start justify-between gap-4">
            <div className="grid gap-1.5">
              <div className="flex items-center gap-2">
                {loading ? <span className="inline-block h-2 w-2 rounded-full bg-slate-200 dark:bg-slate-700" /> : <StatusDot status={icountStatus!.configured ? 'green' : 'grey'} />}
                <h2 className="text-base font-semibold">iCount</h2>
              </div>
              {loading ? (
                <p className="text-sm text-text-3">{i.checking}</p>
              ) : icountStatus!.configured ? (
                <p className="text-sm text-emerald-700 dark:text-emerald-400">{i.connected}</p>
              ) : (
                <p className="text-sm text-slate-500 dark:text-slate-400">{i.notConfigured}</p>
              )}
              <p className="text-xs text-slate-400 dark:text-slate-500">Israeli accounting integration — invoices and document sync</p>
            </div>
            <Link href="/app/settings/icount" className="shrink-0 rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-slate-400 dark:hover:text-slate-100">
              {i.configure}
            </Link>
          </div>
        </article>
      </section>
    </main>
  );
}
