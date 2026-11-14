'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { proxyPost, ProxyError } from '@/lib/proxy-api';

export function BulkAcknowledgeButton({ alertIds }: { alertIds: string[] }) {
  const router = useRouter();
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (alertIds.length === 0) return null;

  async function handleClick() {
    setIsPending(true);
    setError(null);

    try {
      for (const id of alertIds) {
        await proxyPost(`/api/alerts/${id}/acknowledge`);
      }
      router.refresh();
    } catch (err) {
      setError(err instanceof ProxyError ? err.message : 'Failed to acknowledge all alerts');
    } finally {
      setIsPending(false);
    }
  }

  return (
    <div className="grid gap-2">
      <button
        type="button"
        disabled={isPending}
        onClick={handleClick}
        className="rounded-full border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-slate-950 hover:text-slate-950 disabled:cursor-not-allowed disabled:opacity-60"
      >
        {isPending ? 'Acknowledging...' : `Acknowledge all (${alertIds.length})`}
      </button>
      {error ? <p className="text-sm text-red-600">{error}</p> : null}
    </div>
  );
}
