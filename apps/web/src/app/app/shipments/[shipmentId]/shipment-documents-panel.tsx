'use client';

import { useState } from 'react';
import type { DocumentLanguage, DocumentType, GeneratedDocumentSummary } from '@/lib/domain';

interface Props {
  shipmentId: string;
  initialDocuments: GeneratedDocumentSummary[];
}

const DOCUMENT_OPTIONS: Array<{ type: DocumentType; lang: DocumentLanguage; label: string }> = [
  { type: 'cmr',              lang: 'en', label: 'CMR (EN)' },
  { type: 'cmr',              lang: 'ru', label: 'CMR (RU)' },
  { type: 'cmr',              lang: 'he', label: 'CMR (HE)' },
  { type: 'packing_list',     lang: 'en', label: 'Packing List (EN)' },
  { type: 'packing_list',     lang: 'ru', label: 'Уп. лист (RU)' },
  { type: 'packing_list',     lang: 'he', label: 'רשימת אריזה (HE)' },
  { type: 'consignment_note', lang: 'ru', label: 'Накладная ТОРГ-12 (RU)' },
  { type: 'consignment_note', lang: 'en', label: 'Consignment Note (EN)' },
  { type: 'consignment_note', lang: 'he', label: 'שטר מטען (HE)' },
  { type: 'shipment',         lang: 'ru', label: 'Уведомление об отгрузке (RU)' },
  { type: 'shipment',         lang: 'en', label: 'Shipment Notice (EN)' },
  { type: 'shipment',         lang: 'he', label: 'הודעת משלוח (HE)' },
];

const SEND_STATUS_LABELS: Record<string, string> = {
  created: 'Created',
  sent: 'Sent',
};

export function ShipmentDocumentsPanel({ shipmentId, initialDocuments }: Props) {
  const [docs, setDocs] = useState<GeneratedDocumentSummary[]>(initialDocuments);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loading, setLoading] = useState<string | null>(null);
  const [marking, setMarking] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function generate(type: DocumentType, lang: DocumentLanguage) {
    const key = `${type}-${lang}`;
    setLoading(key);
    setError(null);
    try {
      const res = await fetch(
        `/api/document-generation/entity/shipment/${shipmentId}/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ documentType: type, language: lang }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError((body as { message?: string }).message ?? 'Generation failed');
        return;
      }
      const { document } = await res.json() as { document: GeneratedDocumentSummary };
      setDocs((prev) => [document, ...prev]);
      setPickerOpen(false);
    } catch {
      setError('Network error during generation');
    } finally {
      setLoading(null);
    }
  }

  async function markSent(docId: string) {
    setMarking(docId);
    try {
      const res = await fetch(`/api/document-generation/${docId}/mark-sent`, {
        method: 'POST',
      });
      if (!res.ok) return;
      const { document } = await res.json() as { document: GeneratedDocumentSummary };
      setDocs((prev) => prev.map((d) => (d.id === docId ? document : d)));
    } finally {
      setMarking(null);
    }
  }

  return (
    <article className="rounded-lg border border-indigo-200 bg-indigo-50/60 p-6">
      <div className="flex items-center justify-between">
        <p className="font-mono text-xs uppercase tracking-[0.22em] text-indigo-700">
          Transport documents
        </p>
        <div className="relative">
          <button
            type="button"
            onClick={() => setPickerOpen((v) => !v)}
            className="rounded-full bg-indigo-600 px-3 py-1.5 text-xs font-medium text-white transition hover:bg-indigo-700"
          >
            + Generate
          </button>
          {pickerOpen && (
            <div className="absolute right-0 z-20 mt-2 w-60 rounded-lg border border-slate-200 bg-white shadow-xl">
              <p className="border-b border-slate-100 px-3 py-2 text-[10px] font-semibold uppercase tracking-widest text-slate-500">
                Type &amp; language
              </p>
              {DOCUMENT_OPTIONS.map((opt) => {
                const key = `${opt.type}-${opt.lang}`;
                const isLoading = loading === key;
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={!!loading}
                    onClick={() => generate(opt.type, opt.lang)}
                    className="flex w-full items-center justify-between px-3 py-2 text-start text-xs text-slate-700 transition hover:bg-slate-50 disabled:opacity-50"
                  >
                    {opt.label}
                    {isLoading && (
                      <span className="ms-2 h-3 w-3 animate-spin rounded-full border-2 border-indigo-500 border-t-transparent" />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>
      </div>

      {error && (
        <p className="mt-2 rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</p>
      )}

      <div className="mt-4 grid gap-3">
        {docs.length === 0 ? (
          <p className="text-sm text-indigo-700/60">No documents generated yet.</p>
        ) : (
          docs.map((doc) => (
            <div
              key={doc.id}
              className="rounded-lg border border-indigo-100 bg-white px-4 py-3"
            >
              <p className="text-sm font-medium text-slate-950">{doc.title}</p>
              <p className="mt-0.5 text-xs text-slate-500">
                v{doc.version} · {doc.language.toUpperCase()} ·{' '}
                {new Date(doc.createdAt).toLocaleString('en-GB')} · {doc.createdByLogin}
              </p>
              <div className="mt-2 flex items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest ${
                    doc.sendStatus === 'sent'
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-slate-100 text-slate-600'
                  }`}
                >
                  {SEND_STATUS_LABELS[doc.sendStatus] ?? doc.sendStatus}
                </span>
                <a
                  href={`/api/document-generation/${doc.id}/download`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-full border border-indigo-300 px-3 py-0.5 text-[10px] font-medium text-indigo-700 transition hover:bg-indigo-50"
                >
                  Open / Print
                </a>
                {doc.sendStatus === 'created' && (
                  <button
                    type="button"
                    disabled={marking === doc.id}
                    onClick={() => markSent(doc.id)}
                    className="rounded-full border border-emerald-300 px-3 py-0.5 text-[10px] font-medium text-emerald-700 transition hover:bg-emerald-50 disabled:opacity-50"
                  >
                    {marking === doc.id ? 'Marking…' : 'Mark as sent'}
                  </button>
                )}
                {doc.sentAt && (
                  <span className="text-[10px] text-slate-400">
                    Sent: {new Date(doc.sentAt).toLocaleString('en-GB')}
                  </span>
                )}
              </div>
            </div>
          ))
        )}
      </div>
    </article>
  );
}
