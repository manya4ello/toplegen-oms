'use client';

import Link from 'next/link';
import { useState, useEffect, useCallback } from 'react';
import { ICountSyncStatus } from './sync-status';

interface ConfigDto {
  id: string;
  provider: string;
  isActive: boolean;
  lastSyncAt: string | null;
  lastTestedAt: string | null;
  lastTestOk: boolean | null;
}

interface TestResponse {
  ok: boolean;
  message: string;
  testedAt: string;
}

const MIN_TESTING_MS = 350; // ensures the spinner is visible even on a sub-100ms response

function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  });
}

function Spinner() {
  return (
    <svg
      width="14"
      height="14"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2.5"
      strokeLinecap="round"
      aria-hidden
      style={{ animation: 'tlg-spin 0.8s linear infinite' }}
    >
      <path d="M21 12a9 9 0 11-6.219-8.56" />
      <style>{`@keyframes tlg-spin { to { transform: rotate(360deg); } }`}</style>
    </svg>
  );
}

export default function ICountSettingsPage() {
  const [loading, setLoading] = useState(true);
  const [existing, setExisting] = useState<ConfigDto | null>(null);
  const [authMode, setAuthMode] = useState<'token' | 'login'>('token');
  const [form, setForm] = useState({ cid: '', apiToken: '', user: '', pass: '' });
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  // Bumped on every test result so the banner re-mounts (key={banner.nonce}) and
  // animates in — this is what tells the user "your click was just answered"
  // even when the message text happens to repeat ("Connection successful").
  const [banner, setBanner] = useState<{ type: 'ok' | 'err'; text: string; testedAt?: string; nonce: number } | null>(null);

  const refetchConfig = useCallback(async () => {
    try {
      const res = await fetch('/api/proxy/integrations/config', { credentials: 'include' });
      const data = (await res.json()) as { items: ConfigDto[] };
      const ic = data.items?.find((c) => c.provider === 'icount') ?? null;
      setExisting(ic);
    } catch {
      // leave previous state — refetch errors are not fatal here
    }
  }, []);

  useEffect(() => {
    void refetchConfig().finally(() => setLoading(false));
  }, [refetchConfig]);

  async function handleSave() {
    const cid = form.cid.trim();
    if (authMode === 'login' && !cid) {
      setBanner({ type: 'err', text: 'Account name (CID) is required.', nonce: Date.now() });
      return;
    }
    if (authMode === 'login' && cid.includes('@')) {
      setBanner({
        type: 'err',
        text: 'Account name (CID) looks like an email. iCount’s CID is the short organization identifier you see at iCount login as "Account name" (e.g. "acme-industrial"), not your email.',
        nonce: Date.now(),
      });
      return;
    }
    if (authMode === 'token') {
      if (!form.apiToken.trim()) {
        setBanner({ type: 'err', text: 'API token is required for this method.', nonce: Date.now() });
        return;
      }
    } else {
      if (!form.user.trim() || !form.pass.trim()) {
        setBanner({
          type: 'err',
          text: 'Both Email/username and Password are required for the login method.',
          nonce: Date.now(),
        });
        return;
      }
    }
    setSaving(true);
    setBanner(null);
    const startedAt = Date.now();
    try {
      // Backend now validates against iCount BEFORE persisting. A 400 here
      // means creds were rejected — and nothing was written to the DB.
      // Only send creds for the chosen mode so the backend sees an unambiguous
      // request (no stale fields from the other mode).
      const credentials =
        authMode === 'token'
          ? { ...(cid ? { cid } : {}), apiToken: form.apiToken.trim() }
          : { cid, user: form.user.trim(), pass: form.pass };
      const res = await fetch('/api/proxy/integrations/config', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          provider: 'icount',
          credentials,
          isActive: true,
        }),
      });

      // Hold the spinner visible long enough for the user to see the round-trip.
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_TESTING_MS) {
        await new Promise((r) => setTimeout(r, MIN_TESTING_MS - elapsed));
      }

      const data = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        // iCount's reason flows through the BadRequestException message verbatim.
        setBanner({
          type: 'err',
          text: data.message ?? 'Save rejected. Configuration was NOT saved.',
          nonce: Date.now(),
        });
        return;
      }
      setBanner({
        type: 'ok',
        text: 'Connection verified — iCount configuration saved.',
        testedAt: new Date().toISOString(),
        nonce: Date.now(),
      });
      // Clear secret inputs so a follow-up edit starts clean.
      setForm((c) => ({ ...c, apiToken: '', pass: '' }));
      await refetchConfig();
    } catch {
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_TESTING_MS) {
        await new Promise((r) => setTimeout(r, MIN_TESTING_MS - elapsed));
      }
      setBanner({
        type: 'err',
        text: 'Network error reaching the API — nothing was saved. Check connection and try again.',
        nonce: Date.now(),
      });
    } finally {
      setSaving(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    setBanner(null);
    const startedAt = Date.now();
    try {
      const res = await fetch('/api/proxy/integrations/config/icount/test', {
        method: 'POST',
        credentials: 'include',
      });
      const data = (await res.json().catch(() => ({}))) as Partial<TestResponse>;
      const ok = !!data.ok;
      const message = data.message ?? (ok ? 'Connection successful' : 'Test failed');
      const testedAt = data.testedAt ?? new Date().toISOString();

      // Hold the spinner visible for at least MIN_TESTING_MS so the user can
      // perceive the click → response transition even on a fast network.
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_TESTING_MS) {
        await new Promise((r) => setTimeout(r, MIN_TESTING_MS - elapsed));
      }

      setBanner({ type: ok ? 'ok' : 'err', text: message, testedAt, nonce: Date.now() });
      // Pull fresh config so the status pill picks up server-persisted lastTestOk.
      await refetchConfig();
    } catch {
      const elapsed = Date.now() - startedAt;
      if (elapsed < MIN_TESTING_MS) {
        await new Promise((r) => setTimeout(r, MIN_TESTING_MS - elapsed));
      }
      setBanner({ type: 'err', text: 'Network error — check connection and try again', nonce: Date.now() });
    } finally {
      setTesting(false);
    }
  }

  const statusLabel = (() => {
    if (!existing) return null;
    if (existing.lastTestOk === false) return { tone: 'err' as const, text: 'Connection failed' };
    if (existing.lastTestOk === true) return { tone: 'ok' as const, text: 'Connected' };
    // No test ever run, but config saved
    return { tone: 'neutral' as const, text: 'Connected (untested)' };
  })();

  return (
    <main className="page-bg min-h-screen min-w-0 w-full px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid min-w-0 w-full max-w-2xl grid-cols-1 gap-6">
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 md:flex-row md:items-center md:justify-between dark:border-slate-700/70 dark:bg-slate-900/85">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Settings → Integrations</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">iCount</h1>
            <p className="mt-1 text-sm text-text-3">Israeli accounting — invoice generation and document sync</p>
          </div>
          <Link href="/app/settings/integrations" className="w-fit rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1">
            ← Back
          </Link>
        </header>

        <ICountSyncStatus />

        {banner && (
          <div
            key={banner.nonce}
            role="status"
            aria-live="polite"
            className={`rounded-lg border px-5 py-3 text-sm font-medium ${
              banner.type === 'ok'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-300'
                : 'border-red-200 bg-red-50 text-red-700 dark:border-red-900/40 dark:bg-red-950/30 dark:text-red-300'
            }`}
            style={{ animation: 'tlg-banner-in 240ms ease-out' }}
          >
            <div className="flex flex-wrap items-baseline justify-between gap-3">
              <span>{banner.text}</span>
              {banner.testedAt && (
                <span className="text-xs font-normal opacity-75 tabular-nums">
                  Tested {formatTimestamp(banner.testedAt)}
                </span>
              )}
            </div>
            <style>{`@keyframes tlg-banner-in { from { opacity: 0; transform: translateY(-4px); } to { opacity: 1; transform: none; } }`}</style>
          </div>
        )}

        {loading ? (
          <p className="text-sm text-text-3">Loading...</p>
        ) : (
          <article className="rounded-lg card-surface border p-6 dark:border-slate-700/70 dark:bg-slate-900/85">
            {existing && statusLabel && (
              <div className="mb-5 flex flex-wrap items-center gap-2 text-sm">
                <span
                  className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium ${
                    statusLabel.tone === 'ok'
                      ? 'bg-emerald-100 text-emerald-800'
                      : statusLabel.tone === 'err'
                        ? 'bg-red-100 text-red-700'
                        : 'bg-slate-100 text-slate-700'
                  }`}
                >
                  <span
                    className={`inline-block h-1.5 w-1.5 rounded-full ${
                      statusLabel.tone === 'ok'
                        ? 'bg-emerald-500'
                        : statusLabel.tone === 'err'
                          ? 'bg-red-500'
                          : 'bg-slate-400'
                    }`}
                  />
                  {statusLabel.text}
                </span>
                {existing.lastTestedAt && (
                  <span className="text-xs text-text-3 tabular-nums">
                    Last tested: {formatTimestamp(existing.lastTestedAt)}
                  </span>
                )}
                {existing.lastSyncAt && (
                  <span className="text-xs text-text-3 tabular-nums">
                    · Last sync: {new Date(existing.lastSyncAt).toLocaleDateString('en-GB')}
                  </span>
                )}
              </div>
            )}

            <div className="grid gap-4">
              <div>
                <label htmlFor="icount-cid" className="mb-1 block text-sm font-medium text-text-2">
                  Account name (CID) {authMode === 'login' ? <span className="text-red-500">*</span> : <span className="font-normal">(optional)</span>}
                </label>
                <input
                  id="icount-cid"
                  aria-required={authMode === 'login'}
                  aria-describedby="icount-cid-help"
                  value={form.cid}
                  onChange={(e) => setForm((c) => ({ ...c, cid: e.target.value }))}
                  placeholder="e.g. acme-industrial"
                  autoComplete="off"
                  className="w-full rounded-lg border border-border-1 bg-white px-4 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                />
                <p id="icount-cid-help" className="mt-1 text-xs text-text-3">
                  {authMode === 'token' ? 'Token authentication does not require CID. You may keep an account name for an existing connection.' : <>
                    This is the <b>Account name</b> field on the iCount login page —
                    the short tenant identifier (no <code>@</code>, no domain). It is not your email.
                  </>}
                </p>
              </div>

              <div className="rounded-lg border border-border-1 bg-surface-2 p-4">
                <p className="mb-2 text-xs font-medium uppercase tracking-wide text-text-3">Authentication method</p>
                <div className="mb-3 inline-flex rounded-lg border border-slate-200 bg-white p-0.5 text-xs font-medium dark:border-slate-700 dark:bg-slate-800">
                  <button
                    type="button"
                    onClick={() => setAuthMode('token')}
                    className={`rounded-md px-3 py-1.5 transition ${
                      authMode === 'token' ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    API Token (recommended)
                  </button>
                  <button
                    type="button"
                    onClick={() => setAuthMode('login')}
                    className={`rounded-md px-3 py-1.5 transition ${
                      authMode === 'login' ? 'bg-slate-950 text-white dark:bg-white dark:text-slate-950' : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'
                    }`}
                  >
                    Email + Password
                  </button>
                </div>

                {authMode === 'token' ? (
                  <div>
                    <label htmlFor="icount-api-token" className="mb-1 block text-sm font-medium text-text-2">
                      API Token <span className="text-red-500">*</span>
                    </label>
                    <input
                      id="icount-api-token"
                      type="password"
                      value={form.apiToken}
                      onChange={(e) => setForm((c) => ({ ...c, apiToken: e.target.value }))}
                      placeholder="API access token from iCount"
                      autoComplete="off"
                      className="w-full rounded-lg border border-border-1 bg-white px-4 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                    />
                    <p className="mt-1 text-xs text-text-3">
                      Generate it inside iCount under <i>Settings → API access</i>. With a token you do not need CID, user or password. Token validity depends on how it was issued.
                    </p>
                  </div>
                ) : (
                  <div className="grid gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="icount-user" className="mb-1 block text-sm font-medium text-text-2">
                        Email or username <span className="text-red-500">*</span>
                      </label>
                      <input
                        id="icount-user"
                        value={form.user}
                        onChange={(e) => setForm((c) => ({ ...c, user: e.target.value }))}
                        placeholder="same as iCount login"
                        autoComplete="off"
                        className="w-full rounded-lg border border-border-1 bg-white px-4 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                      />
                      <p className="mt-1 text-xs text-text-3">
                        Exactly what you type into iCount’s <b>Email or username</b> field.
                      </p>
                    </div>
                    <div>
                      <label htmlFor="icount-password" className="mb-1 block text-sm font-medium text-text-2">
                        Password <span className="text-red-500">*</span>
                      </label>
                      <input
                        id="icount-password"
                        type="password"
                        value={form.pass}
                        onChange={(e) => setForm((c) => ({ ...c, pass: e.target.value }))}
                        placeholder="iCount password"
                        autoComplete="off"
                        className="w-full rounded-lg border border-border-1 bg-white px-4 py-2.5 text-sm outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100 dark:border-slate-600 dark:bg-slate-800 dark:text-slate-100"
                      />
                    </div>
                  </div>
                )}
              </div>

              <p className="text-xs text-text-3">
                We verify the credentials against iCount before saving. If the
                check fails, the saved configuration is unchanged and a verification
                error is shown above.
              </p>

              <div className="flex flex-wrap gap-3 pt-1">
                <button onClick={handleSave} disabled={saving || testing}
                  aria-busy={saving}
                  className="inline-flex items-center gap-2 rounded-full bg-slate-950 px-6 py-2.5 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50">
                  {saving && <Spinner />}
                  {saving ? 'Verifying & saving…' : 'Save & verify'}
                </button>
                {existing && (
                  <button onClick={handleTest} disabled={saving || testing}
                    aria-busy={testing}
                    title="Re-check the saved credentials against iCount"
                    className="inline-flex items-center gap-2 rounded-full border border-border-1 px-5 py-2.5 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1 disabled:opacity-60">
                    {testing && <Spinner />}
                    {testing ? 'Testing…' : 'Re-test connection'}
                  </button>
                )}
              </div>
            </div>
          </article>
        )}
      </section>
    </main>
  );
}
