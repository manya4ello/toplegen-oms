'use client';

import { useState, useEffect } from 'react';
import Link from 'next/link';

async function apiFetchClient<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`/api/proxy${path}`, options);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

interface SettingField {
  key: string;
  label: string;
  description: string;
}

const FIELDS: SettingField[] = [
  {
    key: 'min_margin_pct',
    label: 'Minimum Margin %',
    description: 'Quotation lines below this margin will be flagged',
  },
  {
    key: 'price_change_approval_threshold_pct',
    label: 'Price Change Approval Threshold %',
    description: 'Price change above this % after order confirmation requires approval',
  },
];

export default function ApprovalRulesPage() {
  const [values, setValues] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState<Record<string, boolean>>({});
  const [feedback, setFeedback] = useState<Record<string, { ok: boolean; msg: string }>>({});

  useEffect(() => {
    apiFetchClient<{ settings: Record<string, string> }>('/settings/system')
      .then((res) => setValues(res.settings))
      .catch(() => setValues({}))
      .finally(() => setLoading(false));
  }, []);

  async function handleSave(key: string) {
    setSaving((prev) => ({ ...prev, [key]: true }));
    setFeedback((prev) => ({ ...prev, [key]: { ok: true, msg: '' } }));
    try {
      await apiFetchClient('/settings/system', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ key, value: values[key] ?? '' }),
      });
      setFeedback((prev) => ({ ...prev, [key]: { ok: true, msg: 'Saved' } }));
    } catch {
      setFeedback((prev) => ({ ...prev, [key]: { ok: false, msg: 'Failed to save' } }));
    } finally {
      setSaving((prev) => ({ ...prev, [key]: false }));
    }
  }

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-3xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg card-surface border p-6 md:flex-row md:items-center md:justify-between dark:border-slate-700/70 dark:bg-slate-900/85">
          <div>
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Settings → Approval Rules</p>
            <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Approval thresholds</h1>
          </div>
          <Link
            href="/app/settings"
            className="rounded-full border border-border-1 px-4 py-2 text-sm font-medium text-text-2 transition hover:border-text-1 hover:text-text-1"
          >
            Back
          </Link>
        </header>

        {loading ? (
          <div className="rounded-lg card-surface border p-6 dark:border-slate-700/70 dark:bg-slate-900/85">
            <p className="text-sm text-text-3">Loading...</p>
          </div>
        ) : (
          FIELDS.map((field) => (
            <article
              key={field.key}
              className="rounded-lg card-surface border p-6 dark:border-slate-700/70 dark:bg-slate-900/85"
            >
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">{field.label}</p>
              <p className="mt-1 text-sm text-text-3">{field.description}</p>
              <div className="mt-4 flex items-center gap-3">
                <input
                  type="number"
                  min="0"
                  max="100"
                  step="0.1"
                  value={values[field.key] ?? ''}
                  onChange={(e) =>
                    setValues((prev) => ({ ...prev, [field.key]: e.target.value }))
                  }
                  className="w-28 rounded-lg border border-border-1 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-text-1"
                />
                <span className="text-sm text-text-3">%</span>
                <button
                  onClick={() => void handleSave(field.key)}
                  disabled={saving[field.key]}
                  className="rounded-full bg-slate-950 px-5 py-2 text-sm font-medium text-white transition hover:bg-slate-700 disabled:opacity-50"
                >
                  {saving[field.key] ? 'Saving...' : 'Save'}
                </button>
                {feedback[field.key]?.msg && (
                  <span
                    className={
                      feedback[field.key]?.ok
                        ? 'text-sm text-emerald-600'
                        : 'text-sm text-red-600'
                    }
                  >
                    {feedback[field.key]?.msg}
                  </span>
                )}
              </div>
            </article>
          ))
        )}
      </section>
    </main>
  );
}
