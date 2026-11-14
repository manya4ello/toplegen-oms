import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { WikiDocumentList } from './wiki-document-list';
import { RouteEmptyState } from '@/components/empty-state';

export const metadata = { title: 'Wiki | Toplegen' };

interface WikiLocale {
  locale: string;
  documentCount: number;
  lastUpdated: string | null;
}

interface WikiDocument {
  id: string;
  locale: string;
  fileName: string;
  relativePath?: string | null;
  fileSize: number;
  mimeType: string;
  uploadedBy: string;
  uploadedAt: string;
}

export default async function WikiPage({
  searchParams,
}: {
  searchParams: Promise<{ locale?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const params = await searchParams;
  const selectedLocale = params.locale ?? '';

  const endpoint = `/wiki/documents${selectedLocale ? `?locale=${selectedLocale}` : ''}`;
  const [locales, documents] = await Promise.all([
    apiFetch<WikiLocale[]>('/wiki/locales', {
      headers: { Authorization: `Bearer ${token}` },
    }),
    apiFetch<WikiDocument[]>(endpoint, {
      headers: { Authorization: `Bearer ${token}` },
    }),
  ]);

  const totalDocs = locales.reduce((sum, l) => sum + l.documentCount, 0);

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-6xl gap-6">
        <header className="rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)]">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Knowledge Base</p>
          <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Wiki</h1>
          <p className="mt-1 text-sm text-slate-500">
            {totalDocs} document{totalDocs !== 1 ? 's' : ''} in {locales.length} language{locales.length !== 1 ? 's' : ''}
          </p>
        </header>

        {/* Language tabs */}
        {locales.length > 1 && (
          <div className="flex flex-wrap gap-2">
            <a href="/app/wiki"
              className={`rounded-full border px-4 py-1.5 text-xs font-medium transition ${
                !selectedLocale ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-200 text-slate-600 hover:border-slate-400'
              }`}>
              All
            </a>
            {locales.map((l) => (
              <a key={l.locale} href={`/app/wiki?locale=${l.locale}`}
                className={`rounded-full border px-4 py-1.5 text-xs font-medium transition ${
                  selectedLocale === l.locale ? 'border-slate-950 bg-slate-950 text-white' : 'border-slate-200 text-slate-600 hover:border-slate-400'
                }`}>
                {l.locale.toUpperCase()} ({l.documentCount})
              </a>
            ))}
          </div>
        )}

        <WikiDocumentList documents={documents} locale={selectedLocale} />

        {documents.length === 0 && <RouteEmptyState route="wiki" />}
      </section>
    </main>
  );
}
