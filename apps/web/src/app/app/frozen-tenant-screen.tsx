'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function FrozenTenantScreen({
  companyName,
  canReactivate,
}: {
  companyName: string;
  canReactivate: boolean;
}) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleReactivate() {
    if (!confirm('Reactivate the portal? All users will regain access.')) return;
    setLoading(true);
    setError(null);

    try {
      const res = await fetch('/api/proxy/tenants/me/reactivate', {
        method: 'POST',
        credentials: 'include',
      });

      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as { message?: string } | null;
        setError(data?.message ?? 'Failed to reactivate');
        setLoading(false);
        return;
      }

      router.refresh();
    } catch {
      setError('Network error');
      setLoading(false);
    }
  }

  async function handleLogout() {
    await fetch('/api/session', { method: 'DELETE', credentials: 'include' });
    router.push('/login');
  }

  return (
    <main className="flex min-h-screen items-center justify-center bg-slate-50 px-6 py-12 dark:bg-slate-950">
      <div className="w-full max-w-md rounded-lg border border-slate-200 bg-white p-10 text-center shadow-lg dark:border-slate-800 dark:bg-slate-900">
        <div className="mx-auto mb-6 flex h-16 w-16 items-center justify-center rounded-full bg-blue-100 dark:bg-blue-900/40">
          <svg className="h-8 w-8 text-blue-600 dark:text-blue-400" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
            <path strokeLinecap="round" strokeLinejoin="round" d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z" />
          </svg>
        </div>

        <h1 className="text-2xl font-semibold text-slate-900 dark:text-slate-50">
          Portal deactivated
        </h1>
        <p className="mt-3 text-sm text-slate-500 dark:text-slate-400">
          <strong>{companyName}</strong> portal has been deactivated by the administrator.
          All data is preserved but currently inaccessible.
        </p>

        {error && (
          <p className="mt-4 text-sm text-red-600 dark:text-red-400">{error}</p>
        )}

        <div className="mt-8 grid gap-3">
          {canReactivate && (
            <button
              onClick={handleReactivate}
              disabled={loading}
              className="rounded-lg bg-slate-950 px-6 py-3 text-sm font-medium text-white transition hover:bg-slate-800 disabled:opacity-50 dark:bg-slate-100 dark:text-slate-950 dark:hover:bg-white"
            >
              {loading ? 'Reactivating...' : 'Reactivate portal'}
            </button>
          )}
          <button
            onClick={handleLogout}
            className="rounded-lg border border-slate-300 bg-white px-6 py-3 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300 dark:hover:border-slate-400"
          >
            Sign out
          </button>
        </div>

        {!canReactivate && (
          <p className="mt-6 text-xs text-slate-400">
            Contact your company administrator to reactivate.
          </p>
        )}
      </div>
    </main>
  );
}
