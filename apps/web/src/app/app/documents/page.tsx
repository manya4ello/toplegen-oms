import { redirect } from 'next/navigation';
import { DocumentArtifactManager } from './document-artifact-manager';
import { apiFetch } from '@/lib/api';
import { getSessionToken } from '@/lib/session';

export const metadata = { title: 'Documents | Toplegen' };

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

const DOC_TYPE_LABELS: Record<string, string> = {
  quotation_pdf: 'Quotation',
  invoice: 'Invoice',
  proforma_invoice: 'Proforma Invoice',
  packing_list: 'Packing List',
  cmr: 'CMR',
  bill_of_lading: 'Bill of Lading',
  certificate_of_origin: 'Certificate of Origin',
  purchase_order: 'Purchase Order',
};

export default async function DocumentsPage() {
  const token = await getSessionToken();
  if (!token) redirect('/login');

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
        <header className="rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)]">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Finance</p>
          <h1 className="mt-2 text-4xl font-semibold tracking-[-0.04em]">Documents</h1>
          <p className="mt-3 max-w-2xl text-sm leading-6 text-slate-600">
            {documents.length} document{documents.length !== 1 ? 's' : ''} generated across all transactions.
          </p>
        </header>

        <DocumentArtifactManager />

        {error ? (
          <div className="rounded-lg border border-red-100 bg-red-50 p-6 text-sm text-red-700">
            Could not load documents. Check API connectivity.
          </div>
        ) : documents.length === 0 ? (
          <div className="rounded-lg border border-slate-200 bg-white p-10 text-center shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <p className="text-sm text-slate-500">No documents found. Documents are generated automatically from quotations, invoices, and shipments.</p>
          </div>
        ) : (
          <div className="min-w-0 max-w-full rounded-lg border border-slate-200 bg-white shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <div className="min-w-0 max-w-full overflow-x-auto">
              <table className="w-full text-sm text-slate-700 dark:text-slate-300">
                <thead>
                  <tr className="border-b border-slate-100 text-start text-xs font-semibold uppercase tracking-wide text-slate-400">
                    <th className="px-6 pb-3 pt-5">Document</th>
                    <th className="px-4 pb-3 pt-5">Type</th>
                    <th className="px-4 pb-3 pt-5">Status</th>
                    <th className="px-4 pb-3 pt-5">Files</th>
                    <th className="px-6 pb-3 pt-5 text-end">Updated</th>
                  </tr>
                </thead>
                <tbody>
                  {documents.map((doc, idx) => (
                    <tr
                      key={doc.id}
                      className={`border-b border-slate-50 align-middle last:border-0 ${
                        idx % 2 === 0 ? '' : 'bg-slate-50/50'
                      }`}
                    >
                      <td className="px-6 py-4">
                        <p className="font-semibold text-slate-900">{doc.title || doc.documentNo}</p>
                        <p className="font-mono text-[11px] text-slate-400">{doc.documentNo}</p>
                      </td>
                      <td className="px-4 py-4 text-xs text-slate-500">
                        {DOC_TYPE_LABELS[doc.documentType] ?? doc.documentType}
                      </td>
                      <td className="px-4 py-4">
                        <span className={`rounded-full px-2 py-0.5 text-xs font-medium capitalize ${STATUS_COLORS[doc.status] ?? 'bg-slate-100 text-slate-600'}`}>
                          {doc.status}
                        </span>
                      </td>
                      <td className="px-4 py-4 text-xs text-slate-500 tabular-nums">
                        {doc.fileCount}
                      </td>
                      <td className="px-6 py-4 text-end text-xs text-slate-400">
                        {new Date(doc.updatedAt).toLocaleDateString('en-GB')}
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


