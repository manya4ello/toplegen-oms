'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';
import type { MessengerWorkspace, MessengerConnectionRecord, MessengerUserLink } from '@/lib/domain';
import { useLocale } from '@/components/providers';
import { CommunicationPolicyEditor } from './communication-policy-editor';

// ── Step indicator ────────────────────────────────────────────────────────────

function StepDots({ current, total }: { current: number; total: number }) {
  return (
    <div className="flex items-center justify-center gap-2">
      {Array.from({ length: total }, (_, i) => (
        <span
          key={i}
          className={`block h-2 w-2 rounded-full transition-all ${
            i + 1 === current
              ? 'w-6 bg-slate-950 dark:bg-white'
              : i + 1 < current
              ? 'bg-emerald-500'
              : 'bg-slate-200 dark:bg-slate-700'
          }`}
        />
      ))}
    </div>
  );
}

function Card({ children }: { children: React.ReactNode }) {
  return (
    <div
      className="rounded-[var(--r-4)] border p-5"
      style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
    >
      {children}
    </div>
  );
}

// ── Step 1 ────────────────────────────────────────────────────────────────────

function Step1({ onNext }: { onNext: () => void }) {
  const { t } = useLocale();
  const m = t.messenger;
  return (
    <Card>
      <h2 className="text-xl font-semibold tracking-[-0.03em]">{m.step1Heading}</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{m.step1Desc}</p>

      <ol className="mt-6 grid gap-4 text-sm text-slate-700 dark:text-slate-300">
        {[
          <span key="1">{m.step1_1}{' '}<a href="https://t.me/BotFather" target="_blank" rel="noopener noreferrer" className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs text-sky-700 underline-offset-2 hover:underline dark:bg-slate-800 dark:text-sky-400">@BotFather</a></span>,
          <span key="2">{m.step1_2}{' '}<code className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">/newbot</code></span>,
          <span key="3">{m.step1_3}{' '}<span className="font-medium text-slate-900 dark:text-white">Toplegen Alerts</span></span>,
          <span key="4">{m.step1_4}{' '}<code className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">bot</code>{' '}{m.step1_4b}{' '}<code className="rounded-md bg-slate-100 px-1.5 py-0.5 font-mono text-xs dark:bg-slate-800">toplegen_alerts_bot</code></span>,
          <span key="5">{m.step1_5a}{' '}<span className="font-medium text-slate-900 dark:text-white">{m.step1_5b}</span>{' '}{m.step1_5c}</span>,
        ].map((content, i) => (
          <li key={i} className="flex gap-3">
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-full bg-slate-100 text-xs font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-400">
              {i + 1}
            </span>
            {content}
          </li>
        ))}
      </ol>

      <div className="mt-6 flex justify-end">
        <button
          onClick={onNext}
          className="rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100"
        >
          {m.step1Next}
        </button>
      </div>
    </Card>
  );
}

// ── Step 2 ────────────────────────────────────────────────────────────────────

function Step2({ onNext, onBack, onConnected }: {
  onNext: () => void;
  onBack: () => void;
  onConnected: (workspace: MessengerWorkspace) => void;
}) {
  const { t } = useLocale();
  const m = t.messenger;
  const [botToken, setBotToken] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState(false);

  async function handleConnect(e: React.FormEvent) {
    e.preventDefault();
    if (!botToken.trim()) return;
    setSaving(true);
    setError(null);
    try {
      const res = await fetch('/api/proxy/messenger/connections', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ platform: 'telegram', botToken: botToken.trim() }),
      });
      if (res.ok) {
        setSuccess(true);
        const wsRes = await fetch('/api/proxy/messenger/connections', { credentials: 'include' });
        if (wsRes.ok) {
          const data = await wsRes.json() as MessengerWorkspace;
          onConnected(data);
        }
        setTimeout(onNext, 1000);
      } else {
        const body = await res.json().catch(() => ({})) as { message?: string };
        setError(body.message ?? m.step2ErrorFallback);
      }
    } catch {
      setError(m.step2NetworkError);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <h2 className="text-xl font-semibold tracking-[-0.03em]">{m.step2Heading}</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{m.step2Desc}</p>

      <form onSubmit={(e) => void handleConnect(e)} className="mt-6 grid gap-4">
        <div>
          <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">
            {m.step2TokenLabel}
          </label>
          <input
            type="password"
            value={botToken}
            onChange={(e) => setBotToken(e.target.value)}
            placeholder="123456:ABC-DEF1234ghIkl-zyx57W2v1u123ew11"
            disabled={saving || success}
            className="w-full rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100 dark:focus:border-indigo-500"
          />
          <p className="mt-1.5 text-xs text-slate-400 dark:text-slate-500">{m.step2TokenHint}</p>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">{error}</div>
        )}
        {success && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm font-medium text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-400">{m.step2Connected}</div>
        )}

        <div className="flex items-center justify-between">
          <button type="button" onClick={onBack} className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-white dark:hover:text-white">
            ← {m.back}
          </button>
          <button type="submit" disabled={saving || !botToken.trim() || success} className="rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100">
            {saving ? m.step2Connecting : m.step2Connect}
          </button>
        </div>
      </form>
    </Card>
  );
}

// ── Step 3 ────────────────────────────────────────────────────────────────────

interface SystemUser { id: string; login: string; displayName: string | null; }

function Step3({ workspace, onNext, onBack, onWorkspaceUpdate }: {
  workspace: MessengerWorkspace;
  onNext: () => void;
  onBack: () => void;
  onWorkspaceUpdate: (ws: MessengerWorkspace) => void;
}) {
  const { t } = useLocale();
  const m = t.messenger;
  const [platformUserId, setPlatformUserId] = useState('');
  const [systemUserId, setSystemUserId] = useState('');
  const [systemUsers, setSystemUsers] = useState<SystemUser[]>([]);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  useEffect(() => {
    fetch('/api/proxy/users', { credentials: 'include' })
      .then((r) => r.json())
      .then((data: { items: SystemUser[] }) => setSystemUsers(data.items ?? []))
      .catch(() => {});
  }, []);

  const telegramLinks = workspace.userLinks.filter((l) => l.platform === 'telegram');

  async function handleAddLink(e: React.FormEvent) {
    e.preventDefault();
    if (!platformUserId.trim() || !systemUserId.trim()) return;
    setSaving(true);
    setError(null);
    setSuccessMsg(null);
    try {
      const res = await fetch('/api/proxy/messenger/links', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({ platform: 'telegram', platformUserId: platformUserId.trim(), systemUserId: systemUserId.trim() }),
      });
      if (res.ok) {
        setSuccessMsg(m.step3Success);
        setPlatformUserId('');
        setSystemUserId('');
        const wsRes = await fetch('/api/proxy/messenger/connections', { credentials: 'include' });
        if (wsRes.ok) {
          const data = await wsRes.json() as MessengerWorkspace;
          onWorkspaceUpdate(data);
        }
      } else {
        const body = await res.json().catch(() => ({})) as { message?: string };
        setError(body.message ?? m.step3ErrorFallback);
      }
    } catch {
      setError(m.step3NetworkError);
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <h2 className="text-xl font-semibold tracking-[-0.03em]">{m.step3Heading}</h2>
      <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{m.step3Desc}</p>

      <div className="mt-4 rounded-lg border border-slate-200 bg-slate-50 px-4 py-3 text-sm text-slate-600 dark:border-slate-700 dark:bg-slate-800/50 dark:text-slate-400">
        <span className="font-medium text-slate-800 dark:text-slate-200">{m.step3HowToTitle}</span>{' '}
        {m.step3HowTo}
      </div>

      {telegramLinks.length > 0 && (
        <div className="mt-5 overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-100 text-start text-xs font-medium uppercase tracking-wider text-slate-400 dark:border-slate-700 dark:text-slate-500">
                <th className="pb-2 pe-4">{m.step3TelegramId}</th>
                <th className="pb-2 pe-4">{m.step3DisplayName}</th>
                <th className="pb-2">{m.step3SystemLogin}</th>
              </tr>
            </thead>
            <tbody>
              {telegramLinks.map((link: MessengerUserLink) => (
                <tr key={link.id} className="border-b border-slate-50 dark:border-slate-800">
                  <td className="py-2 pe-4 font-mono text-xs">{link.platformUserId}</td>
                  <td className="py-2 pe-4 text-xs text-slate-500 dark:text-slate-400">{link.displayName ?? '—'}</td>
                  <td className="py-2 font-mono text-xs text-slate-500 dark:text-slate-400">{link.systemUserId ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {telegramLinks.length === 0 && (
        <p className="mt-4 text-sm text-slate-400 dark:text-slate-500">{m.step3NoLinks}</p>
      )}

      <form onSubmit={(e) => void handleAddLink(e)} className="mt-5 grid gap-4">
        <div className="grid gap-4 sm:grid-cols-2">
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">
              {m.step3TelegramId}
            </label>
            <input
              type="text"
              inputMode="numeric"
              pattern="[0-9]*"
              value={platformUserId}
              onChange={(e) => setPlatformUserId(e.target.value)}
              placeholder="123456789"
              disabled={saving}
              className="w-full rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>
          <div>
            <label className="mb-1.5 block text-sm font-medium text-slate-700 dark:text-slate-300">
              {m.step3SystemLogin}
            </label>
            {systemUsers.length > 0 ? (
              <select
                value={systemUserId}
                onChange={(e) => setSystemUserId(e.target.value)}
                disabled={saving}
                className="w-full rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              >
                <option value="">—</option>
                {systemUsers.map((u) => (
                  <option key={u.id} value={u.id}>
                    {u.displayName ? `${u.displayName} (${u.login})` : u.login}
                  </option>
                ))}
              </select>
            ) : (
              <input
                type="text"
                value={systemUserId}
                onChange={(e) => setSystemUserId(e.target.value)}
                placeholder="ivan.ivanov"
                disabled={saving}
                className="w-full rounded-lg border border-slate-200 bg-white px-4 py-2.5 text-sm outline-none transition focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
            )}
          </div>
        </div>

        {error && (
          <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-900/50 dark:bg-red-950/30 dark:text-red-400">{error}</div>
        )}
        {successMsg && (
          <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-700 dark:border-emerald-900/50 dark:bg-emerald-950/30 dark:text-emerald-400">{successMsg}</div>
        )}

        <div className="flex flex-wrap items-center justify-between gap-3">
          <button type="button" onClick={onBack} className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-white dark:hover:text-white">
            ← {m.back}
          </button>
          <div className="flex gap-3">
            <button type="submit" disabled={saving || !platformUserId.trim() || !systemUserId.trim()} className="rounded-full border border-slate-950 bg-white px-5 py-2.5 text-sm font-medium text-slate-950 transition hover:bg-slate-950 hover:text-white disabled:opacity-50 dark:border-white dark:bg-transparent dark:text-white dark:hover:bg-white dark:hover:text-slate-950">
              {saving ? m.step3Saving : m.step3LinkUser}
            </button>
            <button type="button" onClick={onNext} className="rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100">
              {m.step3Done}
            </button>
          </div>
        </div>
      </form>
    </Card>
  );
}

// ── Step 4 ────────────────────────────────────────────────────────────────────

function Step4({ workspace, onBack }: { workspace: MessengerWorkspace; onBack: () => void; }) {
  const { t, locale } = useLocale();
  const m = t.messenger;
  const telegramConn: MessengerConnectionRecord | undefined = workspace.connections.find((c) => c.platform === 'telegram');
  const linkedCount = workspace.userLinks.filter((l) => l.platform === 'telegram').length;
  const transportReady = Boolean(
    telegramConn?.isActive && telegramConn.credentialConfigured && telegramConn.webhookUrl,
  );

  return (
    <Card>
      <div className="flex flex-col items-center gap-4 py-4 text-center">
        <div className="flex h-14 w-14 items-center justify-center rounded-full bg-emerald-100 dark:bg-emerald-900/40">
          <svg xmlns="http://www.w3.org/2000/svg" className="h-7 w-7 text-emerald-600 dark:text-emerald-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M5 13l4 4L19 7" />
          </svg>
        </div>
        <div>
          <h2 className="text-xl font-semibold tracking-[-0.03em]">{transportReady ? m.step4Heading : m.step4NeedsAttention}</h2>
          {transportReady && <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">{m.step4Desc}</p>}
        </div>
      </div>

      <div className="mt-4 grid gap-3">
        <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800/50">
          <span className="text-sm text-slate-600 dark:text-slate-400">{m.step4Status}</span>
          <span
            className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-semibold"
            style={{
              background: transportReady ? 'var(--tone-success-bg)' : 'var(--tone-attention-bg)',
              borderColor: transportReady ? 'var(--tone-success-bd)' : 'var(--tone-attention-bd)',
              color: transportReady ? 'var(--tone-success-fg)' : 'var(--tone-attention-fg)',
            }}
          >
            <span className="h-1.5 w-1.5 rounded-full" style={{ background: 'currentColor' }} />
            {transportReady ? m.step4Active : m.step4NeedsAttention}
          </span>
        </div>
        {telegramConn?.webhookUrl && (
          <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800/50">
            <span className="text-sm text-slate-600 dark:text-slate-400">{m.step4Webhook}</span>
            <span className="max-w-xs truncate font-mono text-xs text-slate-500 dark:text-slate-400">{telegramConn.webhookUrl}</span>
          </div>
        )}
        <div className="flex items-center justify-between rounded-lg border border-slate-100 bg-slate-50 px-5 py-3.5 dark:border-slate-700 dark:bg-slate-800/50">
          <span className="text-sm text-slate-600 dark:text-slate-400">{m.step4UsersLinked}</span>
          <span className="text-sm font-semibold text-slate-900 dark:text-white">{linkedCount}</span>
        </div>
      </div>

      <div className="mt-5 rounded-lg border border-blue-100 bg-blue-50 px-4 py-3 text-sm text-blue-700 dark:border-blue-900/40 dark:bg-blue-950/30 dark:text-blue-300">
        {transportReady ? m.step4InfoMsg : m.step4WebhookMissing}
      </div>

      <CommunicationPolicyEditor locale={locale} />

      <div className="mt-6 flex flex-wrap items-center gap-3">
        <button type="button" onClick={onBack} className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-white dark:hover:text-white">
          ← {m.back}
        </button>
        <Link href="/app/settings/integrations" className="rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 dark:bg-white dark:text-slate-950 dark:hover:bg-slate-100">
          {m.backToIntegrations}
        </Link>
      </div>
    </Card>
  );
}

// ── Main ──────────────────────────────────────────────────────────────────────

export default function MessengerSettingsPage() {
  const { t } = useLocale();
  const m = t.messenger;
  const [workspace, setWorkspace] = useState<MessengerWorkspace | null>(null);
  const [loading, setLoading] = useState(true);
  const [step, setStep] = useState(1);

  useEffect(() => {
    void (async () => {
      try {
        const res = await fetch('/api/proxy/messenger/connections', { credentials: 'include' });
        if (res.ok) {
          const data = await res.json() as MessengerWorkspace;
          setWorkspace(data);
          const hasTelegram = data.connections.some((c) => c.platform === 'telegram' && c.isActive);
          if (hasTelegram) setStep(3);
        }
      } catch {
        // ignore
      } finally {
        setLoading(false);
      }
    })();
  }, []);

  const TOTAL_STEPS = 4;

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-4xl gap-5">
        <header
          className="flex flex-col gap-4 rounded-[var(--r-4)] border p-5 md:flex-row md:items-center md:justify-between"
          style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-1)' }}
        >
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{m.eyebrow}</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">{m.heading}</h1>
            <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">{m.description}</p>
          </div>
          <Link href="/app/settings/integrations" className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:border-white dark:hover:text-white">
            {m.back}
          </Link>
        </header>

        <StepDots current={step} total={TOTAL_STEPS} />

        {loading ? (
          <Card><p className="text-sm text-text-3">{m.loading}</p></Card>
        ) : step === 1 ? (
          <Step1 onNext={() => setStep(2)} />
        ) : step === 2 ? (
          <Step2 onNext={() => setStep(3)} onBack={() => setStep(1)} onConnected={(ws) => setWorkspace(ws)} />
        ) : step === 3 ? (
          <Step3 workspace={workspace ?? { connections: [], userLinks: [] }} onNext={() => setStep(4)} onBack={() => setStep(2)} onWorkspaceUpdate={(ws) => setWorkspace(ws)} />
        ) : (
          <Step4 workspace={workspace ?? { connections: [], userLinks: [] }} onBack={() => setStep(3)} />
        )}
      </section>
    </main>
  );
}
