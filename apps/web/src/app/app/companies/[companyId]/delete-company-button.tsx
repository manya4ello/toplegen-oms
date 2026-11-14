'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { Dict } from '@/lib/i18n';

export function DeleteCompanyButton({
  companyId,
  companyName,
  labels,
}: {
  companyId: string;
  companyName: string;
  labels: Dict['pages']['companyDetail'];
}) {
  const router = useRouter();
  const [confirm, setConfirm] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleDelete() {
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/proxy/companies/${companyId}`, {
        method: 'DELETE',
        credentials: 'include',
      });
      if (!res.ok) {
        const data = (await res.json().catch(() => ({}))) as { message?: string };
        throw new Error(data.message ?? `${labels.headerDeleteError} (${res.status})`);
      }
      router.push('/app/companies');
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : labels.headerDeleteError);
      setDeleting(false);
    }
  }

  if (!confirm) {
    return (
      <button
        onClick={() => setConfirm(true)}
        className="rounded-full border border-red-200 px-4 py-2 text-sm font-medium text-red-600 transition hover:border-red-400 hover:bg-red-50"
      >
        {labels.headerDelete}
      </button>
    );
  }

  return (
    <div className="flex flex-col items-end gap-2">
      <p className="text-xs text-red-600">
        {labels.headerDeleteConfirm.replace('{company}', companyName)}
      </p>
      {error && <p className="text-xs text-red-600">{error}</p>}
      <div className="flex gap-2">
        <button
          onClick={() => { setConfirm(false); setError(null); }}
          className="rounded-full border border-slate-200 px-3 py-1.5 text-xs text-slate-600 hover:bg-slate-50"
        >
          {labels.headerDeleteCancel}
        </button>
        <button
          onClick={handleDelete}
          disabled={deleting}
          className="rounded-full bg-red-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-red-700 disabled:opacity-50"
        >
          {deleting ? labels.headerDeleteProgress : labels.headerDeleteApprove}
        </button>
      </div>
    </div>
  );
}
