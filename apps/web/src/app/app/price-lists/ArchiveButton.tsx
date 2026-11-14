'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

export function ArchiveButton({ importId }: { importId: string }) {
  const router = useRouter();
  const [loading, setLoading] = useState(false);

  const handleArchive = async () => {
    setLoading(true);
    try {
      await fetch(`/api/proxy/price-lists/${importId}/status`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ status: 'archived' }),
      });
      router.refresh();
    } finally {
      setLoading(false);
    }
  };

  return (
    <button
      onClick={() => void handleArchive()}
      disabled={loading}
      className="text-xs font-medium text-slate-500 hover:text-slate-800 disabled:opacity-50 whitespace-nowrap"
    >
      {loading ? 'Archiving...' : 'Archive'}
    </button>
  );
}
