'use client';

import { useEffect, useState } from 'react';
import { useRouter } from 'next/navigation';
import { CompanyAutocomplete } from '@/components/company-autocomplete';

interface CompanyOption { id: string; displayName: string; }

export function SupplierFilter({ currentSupplierId, currentQuery }: { currentSupplierId?: string; currentQuery?: string }) {
  const router = useRouter();
  const [suppliers, setSuppliers] = useState<CompanyOption[]>([]);
  const [supplierId, setSupplierId] = useState(currentSupplierId ?? '');
  const [q, setQ] = useState(currentQuery ?? '');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    setLoading(true);
    fetch('/api/proxy/companies?roles=supplier&limit=500', { credentials: 'include' })
      .then((r) => r.json() as Promise<{ items: CompanyOption[] }>)
      .then((d) => setSuppliers(d.items ?? []))
      .catch(() => setSuppliers([]))
      .finally(() => setLoading(false));
  }, []);

  function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    const params = new URLSearchParams();
    if (supplierId) params.set('supplier', supplierId);
    if (q.trim()) params.set('q', q.trim());
    router.push(`/app/price-lists${params.toString() ? `?${params.toString()}` : ''}`);
  }

  return (
    <form className="flex gap-3 flex-wrap items-end" onSubmit={handleSubmit}>
      <div className="flex flex-col gap-1">
        <label className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">Поставщик</label>
        <CompanyAutocomplete
          value={supplierId}
          options={suppliers}
          disabled={loading}
          placeholder="Начните вводить название поставщика…"
          onChange={(id) => setSupplierId(id)}
        />
      </div>
      <div className="flex flex-col gap-1">
        <label className="font-mono text-xs uppercase tracking-[0.18em] text-slate-500">Поиск по файлу</label>
        <input
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          placeholder="Имя файла…"
          className="min-w-[220px] rounded-full border border-slate-300 bg-slate-50 px-4 py-2 text-sm outline-none transition focus:border-slate-950"
        />
      </div>
      <button type="submit" className="rounded-full bg-slate-950 px-4 py-2 text-sm font-medium text-white transition hover:bg-slate-800">
        Показать
      </button>
    </form>
  );
}
