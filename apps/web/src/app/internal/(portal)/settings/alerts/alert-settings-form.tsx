'use client';

import { useState } from 'react';

interface AlertSettings {
  botTokenConfigured: boolean;
  chatId: string | null;
}

interface Props {
  initialSettings: AlertSettings;
}

export function AlertSettingsForm({ initialSettings }: Props) {
  const [botToken, setBotToken] = useState('');
  const [chatId, setChatId] = useState(initialSettings.chatId ?? '');
  const [tokenConfigured, setTokenConfigured] = useState(initialSettings.botTokenConfigured);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [detecting, setDetecting] = useState(false);
  const [saveMsg, setSaveMsg] = useState('');
  const [testMsg, setTestMsg] = useState('');
  const [testOk, setTestOk] = useState<boolean | null>(null);
  const [detectMsg, setDetectMsg] = useState('');

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setSaving(true);
    setSaveMsg('');
    try {
      const body: Record<string, string> = {};
      if (botToken.trim()) body.botToken = botToken.trim();
      body.chatId = chatId.trim();

      const res = await fetch('/api/internal-proxy/admin/platform-settings/alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify(body),
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const data = await res.json() as AlertSettings;
      setTokenConfigured(data.botTokenConfigured);
      setBotToken('');
      setSaveMsg('Settings saved.');
    } catch (err) {
      setSaveMsg(`Error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSaving(false);
    }
  }

  async function handleDetectChat() {
    setDetecting(true);
    setDetectMsg('');
    try {
      const res = await fetch('/api/internal-proxy/admin/platform-settings/alerts/detect-chat', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json() as { ok: boolean; chatId?: string; message: string };
      setDetectMsg(data.message);
      if (data.ok && data.chatId) {
        setChatId(data.chatId);
      }
    } catch (err) {
      setDetectMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setDetecting(false);
    }
  }

  async function handleTest() {
    setTesting(true);
    setTestMsg('');
    setTestOk(null);
    try {
      const res = await fetch('/api/internal-proxy/admin/platform-settings/alerts/test', {
        method: 'POST',
        credentials: 'include',
      });
      const data = await res.json() as { ok: boolean; message: string };
      setTestOk(data.ok);
      setTestMsg(data.message);
    } catch (err) {
      setTestOk(false);
      setTestMsg(err instanceof Error ? err.message : String(err));
    } finally {
      setTesting(false);
    }
  }

  return (
    <div className="max-w-lg space-y-8">
      {/* Current status */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">Current Status</h2>
        <dl className="space-y-3 text-sm">
          <div className="flex justify-between">
            <dt className="text-slate-600 dark:text-slate-400">Alert Bot Token</dt>
            <dd>
              {tokenConfigured
                ? <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-medium text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300">Configured</span>
                : <span className="rounded-full bg-amber-100 px-2 py-0.5 text-xs font-medium text-amber-700 dark:bg-amber-900/30 dark:text-amber-300">Not set</span>
              }
            </dd>
          </div>
          <div className="flex justify-between">
            <dt className="text-slate-600 dark:text-slate-400">Alert Chat ID</dt>
            <dd className="font-mono text-slate-900 dark:text-slate-100">
              {chatId || <span className="text-slate-400">—</span>}
            </dd>
          </div>
        </dl>
      </div>

      {/* Configuration form */}
      <form onSubmit={handleSave} className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-4 text-sm font-semibold uppercase tracking-wide text-slate-500">Configure Alert Bot</h2>
        <p className="mb-5 text-xs text-slate-500">
          Create a dedicated bot via <span className="font-mono">@BotFather</span> → copy the token below.
          Do <strong>not</strong> use the business Telegram bot.
        </p>

        <div className="space-y-4">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Bot Token {tokenConfigured && <span className="text-slate-400">(leave blank to keep existing)</span>}
            </label>
            <input
              type="password"
              value={botToken}
              onChange={(e) => setBotToken(e.target.value)}
              placeholder={tokenConfigured ? '••••••••••••••••••••' : '1234567890:ABCdef...'}
              autoComplete="off"
              className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            />
          </div>

          <div>
            <label className="mb-1 block text-xs font-medium text-slate-700 dark:text-slate-300">
              Chat ID <span className="text-slate-400">(personal or group chat)</span>
            </label>
            <div className="flex gap-2">
              <input
                type="text"
                value={chatId}
                onChange={(e) => setChatId(e.target.value)}
                placeholder="-1001234567890"
                autoComplete="off"
                className="flex-1 rounded-lg border border-slate-300 bg-white px-3 py-2 font-mono text-sm focus:outline-none focus:ring-2 focus:ring-slate-500 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
              />
              <button
                type="button"
                onClick={handleDetectChat}
                disabled={detecting || !tokenConfigured}
                title="Auto-detect chat ID from bot's recent messages"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-medium text-slate-600 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                {detecting ? 'Detecting…' : 'Detect'}
              </button>
            </div>
            {detectMsg && (
              <p className={`mt-1 text-xs ${detectMsg.startsWith('Found') ? 'text-emerald-600' : 'text-amber-600'}`}>
                {detectMsg}
              </p>
            )}
            {!tokenConfigured && (
              <p className="mt-1 text-xs text-slate-400">Save the bot token first to enable auto-detect.</p>
            )}
          </div>
        </div>

        <div className="mt-6 flex items-center gap-3">
          <button
            type="submit"
            disabled={saving}
            className="rounded-lg bg-slate-900 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-900 dark:hover:bg-slate-300"
          >
            {saving ? 'Saving…' : 'Save Settings'}
          </button>
          {saveMsg && (
            <p className={`text-sm ${saveMsg.startsWith('Error') ? 'text-red-600' : 'text-emerald-600'}`}>
              {saveMsg}
            </p>
          )}
        </div>
      </form>

      {/* Test */}
      <div className="rounded-lg border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
        <h2 className="mb-2 text-sm font-semibold uppercase tracking-wide text-slate-500">Test Alert</h2>
        <p className="mb-4 text-xs text-slate-500">
          Sends a test message to the configured chat. Use this to verify the bot is working.
        </p>
        <div className="flex items-center gap-3">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || !tokenConfigured}
            className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
          >
            {testing ? 'Sending…' : 'Send Test Message'}
          </button>
          {testMsg && (
            <p className={`text-sm ${testOk ? 'text-emerald-600' : 'text-red-600'}`}>
              {testOk ? '✓ ' : '✗ '}{testMsg}
            </p>
          )}
        </div>
        {!tokenConfigured && (
          <p className="mt-2 text-xs text-amber-600">Configure the bot token first.</p>
        )}
      </div>

      {/* Security note */}
      <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800 dark:border-amber-800 dark:bg-amber-900/20 dark:text-amber-300">
        <strong>Security:</strong> The bot token is stored securely and never returned via API.
        Alert messages contain only: service name, public endpoint URL, HTTP status code, and timestamp.
        No tenant data, business information, or credentials are included.
      </div>
    </div>
  );
}
