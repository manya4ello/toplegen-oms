import { redirect } from 'next/navigation';
import { DocumentArtifactManager } from './document-artifact-manager';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';
import { getServerLocale } from '@/lib/server-locale';
import { documentTypeLabel, documentTableCopy } from './document-table-copy';

export async function generateMetadata() {
  const { locale } = await getServerLocale();
  return { title: documentTableCopy[locale].title + ' | Toplegen' };
}

interface DocumentSummary {
  id: string;
  entityType: string;
  entityId: string;
  documentType: string;
  documentNo: string;
  title: string;
  status: 'draft' | 'issued' | 'received';
  fileCount: number;
  updatedAt: string;
}

const STATUS_COLORS: Record<string, string> = {
  draft: 'bg-slate-100 text-slate-600',
  issued: 'bg-green-100 text-green-800',
  received: 'bg-blue-100 text-blue-800',
};

const isTechnicalId = (value: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value);

export default async function DocumentsPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { locale } = await getServerLocale();
  const copy = documentTableCopy[locale];
  const dates = new Intl.DateTimeFormat(locale);
  let documents: DocumentSummary[] = [];
  let error = false;
  try {
    const data = await apiFetch<{ items: DocumentSummary[] }>('/documents', {
      headers: { Authorization: `Bearer ${token}` },
    });
    documents = data.items ?? [];
  } catch {
    error = true;
  }

  return (
    <main className="page-bg min-h-screen min-w-0 w-full px-4 py-8 sm:px-6 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid min-w-0 w-full max-w-5xl gap-6">
        <header>
          <h1 className="text-2xl font-semibold text-text-1">{copy.title}</h1>
          {!error && <p className="mt-1 text-sm text-text-2">{copy.count} · {documents.length}</p>}
        </header>

        <DocumentArtifactManager />

        {error ? (
          <div className="rounded-lg border border-red-100 bg-red-50 p-6 text-sm text-red-700">
            {copy.error}
          </div>
        ) : documents.length === 0 ? (
          <div className="rounded-md border border-border-1 bg-surface p-10 text-center shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="text-sm text-text-2">{copy.empty}</p>
          </div>
        ) : (
          <div className="min-w-0 max-w-full rounded-md border border-border-1 bg-surface shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <div className="min-w-0 max-w-full overflow-x-auto focus-visible:outline-accent" role="region" aria-label={copy.title} tabIndex={0}>
              <table aria-label={copy.title} className="w-full text-sm text-slate-700 dark:text-slate-300">
                <thead>
                  <tr className="border-b border-slate-100 text-start text-xs font-semibold uppercase tracking-wide text-text-2">
                    <th className="px-6 pb-3 pt-5">{copy.document}</th>
                    <th className="px-4 pb-3 pt-5">{copy.type}</th>
                    <th className="px-4 pb-3 pt-5">{copy.status}</th>
                    <th className="px-4 pb-3 pt-5">{copy.files}</th>
                    <th className="px-6 pb-3 pt-5 text-end">{copy.updated}</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((doc, idx) => (
                    <tr
                      key={doc.id}
                      className={`border-b border-slate-50 align-middle last:border-0 ${
                        idx % 2 === 0 ? '' : 'bg-surface-2'
                      }`}
                    >
                      <td className="px-6 py-4">
                        <p className="font-semibold text-text-1">{[doc.title, doc.documentNo].find(value => value && !isTechnicalId(value)) ?? documentTypeLabel(doc.documentType, locale)}</p>
                        {isTechnicalId(doc.documentNo)
                          ? <details className="text-xs text-text-2"><summary>{copy.technical}</summary><bdi>{doc.documentNo}</bdi></details>
                          : doc.title && !isTechnicalId(doc.title) && doc.title !== doc.documentNo && <bdi className="mono text-xs text-text-2">{doc.documentNo}</bdi>}
                      </td>
                      <td className="px-4 py-4 text-xs text-text-2">
                        {documentTypeLabel(doc.documentType, locale)}
                      </td>
                      <td className="px-4 py-4">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_COLORS[doc.status] ?? 'bg-slate-100 text-slate-600'}`}>
                          {copy.statuses[doc.status] ?? copy.other}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-xs text-text-2 tabular-nums">
                        {doc.fileCount}
                      </td>
                      <td className="px-6 py-4 text-end text-xs text-text-2">
                        {dates.format(new Date(doc.updatedAt))}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </section>
    </main>
  );
}


