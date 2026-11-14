'use client';

import { useRouter } from 'next/navigation';
import { useCallback, useRef, useState } from 'react';

interface CompanyOption {
  id: string;
  displayName: string;
}

interface Props {
  threadId: string;
  linkedCompanyName: string | null;
  suggestedCompanyName: string | null;
}

export function CompanyLinkSearch({ threadId, linkedCompanyName, suggestedCompanyName }: Props) {
  const router = useRouter();
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<CompanyOption[]>([]);
  const [linking, setLinking] = useState<string | null>(null);
  const [linked, setLinked] = useState(linkedCompanyName);
  const debounceRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const search = useCallback((q: string) => {
    setQuery(q);
    if (debounceRef.current) clearTimeout(debounceRef.current);
    if (!q.trim()) {
      setResults([]);
      return;
    }
    debounceRef.current = setTimeout(async () => {
      const res = await fetch(
        `/api/proxy/inbox/threads/${threadId}/company-search?q=${encodeURIComponent(q)}`,
        { credentials: 'include' },
      );
      if (res.ok) {
        const data = (await res.json()) as { items: CompanyOption[] };
        setResults(data.items);
      }
    }, 250);
  }, [threadId]);

  async function handleLink(company: CompanyOption) {
    setLinking(company.id);
    const res = await fetch(`/api/proxy/inbox/threads/${threadId}/link-company`, {
      method: 'POST',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ companyId: company.id }),
    });
    if (res.ok) {
      setLinked(company.displayName);
      setQuery('');
      setResults([]);
      router.refresh();
    }
    setLinking(null);
  }

  if (linked) {
    return (
      <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-3">
        <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-emerald-700">Company linked</p>
        <p className="mt-1 text-sm font-medium text-emerald-950">{linked}</p>
        <button
          type="button"
          onClick={() => setLinked(null)}
          className="mt-2 text-xs text-emerald-700 underline underline-offset-2 hover:text-emerald-900"
        >
          Change
        </button>
      </div>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-4">
      <p className="font-mono text-[10px] uppercase tracking-[0.2em] text-slate-500">Link company</p>
      {suggestedCompanyName && (
        <p className="mt-1 text-xs text-slate-400">Suggested: {suggestedCompanyName}</p>
      )}
      <div className="relative mt-3">
        <input
          type="text"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder="Type to search companies…"
          className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none transition focus:border-slate-950"
        />
        {results.length > 0 && (
          <ul className="absolute left-0 right-0 top-full z-20 mt-1 max-h-60 overflow-y-auto rounded-lg border border-slate-200 bg-white shadow-lg">
            {results.map((c) => (
              <li key={c.id}>
                <button
                  type="button"
                  disabled={linking === c.id}
                  onClick={() => handleLink(c)}
                  className="w-full px-4 py-2.5 text-start text-sm text-slate-800 transition hover:bg-slate-50 disabled:opacity-50"
                >
                  {linking === c.id ? 'Linking…' : c.displayName}
                </button>
              </li>
            ))}
          </ul>
        )}
        {query.trim() && results.length === 0 && (
          <p className="mt-2 text-xs text-slate-400">No companies found</p>
        )}
      </div>
    </div>
  );
}
