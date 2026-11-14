'use client';

import { useState } from 'react';
import type {
  DocumentLanguage,
  DocumentType,
  GeneratedDocumentSummary,
} from '@/lib/domain';
import { getDir, type Dict, type Locale } from '@/lib/i18n';

type Copy = Dict['pages']['quotationDetail']['documents'];

interface Props {
  quotationId: string;
  initialDocuments: GeneratedDocumentSummary[];
  locale: Locale;
  copy: Copy;
  canGenerate: boolean;
}

const DATE_LOCALE: Record<Locale, string> = {
  ru: 'ru-RU',
  en: 'en-GB',
  he: 'he-IL',
};

export function formatGeneratedDocumentDate(
  value: string,
  locale: Locale,
): string {
  return new Date(value).toLocaleString(DATE_LOCALE[locale]);
}

const DOCUMENT_OPTIONS: Array<{
  type: Extract<DocumentType, 'quotation' | 'specification' | 'invoice'>;
  lang: DocumentLanguage;
}> = [
  { type: 'quotation', lang: 'ru' },
  { type: 'quotation', lang: 'en' },
  { type: 'quotation', lang: 'he' },
  { type: 'specification', lang: 'ru' },
  { type: 'specification', lang: 'en' },
  { type: 'specification', lang: 'he' },
  { type: 'invoice', lang: 'ru' },
];

function optionLabel(
  option: (typeof DOCUMENT_OPTIONS)[number],
  copy: Copy,
): string {
  const typeLabel = copy[option.type];
  const languageLabel =
    option.lang === 'ru'
      ? copy.languageRu
      : option.lang === 'en'
        ? copy.languageEn
        : copy.languageHe;
  return `${typeLabel} · ${languageLabel}`;
}

export function GeneratedDocumentsPanel({
  quotationId,
  initialDocuments,
  locale,
  copy,
  canGenerate,
}: Props) {
  const [docs, setDocs] = useState<GeneratedDocumentSummary[]>(initialDocuments);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [loading, setLoading] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function generate(type: DocumentType, lang: DocumentLanguage) {
    if (!canGenerate) return;
    const key = `${type}-${lang}`;
    setLoading(key);
    setError(null);
    try {
      const response = await fetch(
        `/api/document-generation/entity/quotation/${quotationId}/generate`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ documentType: type, language: lang }),
        },
      );
      if (!response.ok) {
        setError(copy.generationFailed);
        return;
      }
      const { document } = (await response.json()) as {
        document: GeneratedDocumentSummary;
      };
      setDocs((previous) => [document, ...previous]);
      setPickerOpen(false);
      // The generated artifact also changes delivery readiness in a sibling
      // server-owned panel. Reload the workspace so the user can select and
      // send the new PDF immediately instead of seeing a stale blocker.
      window.location.reload();
    } catch {
      setError(copy.networkError);
    } finally {
      setLoading(null);
    }
  }

  return (
    <article
      dir={getDir(locale)}
      className="card-surface rounded-card border p-6"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">
          {copy.heading}
        </h2>
        {canGenerate && <div className="relative">
          <button
            type="button"
            aria-expanded={pickerOpen}
            aria-controls="generated-document-picker"
            onClick={() => setPickerOpen((value) => !value)}
            className="rounded-full bg-accent px-3 py-1.5 text-xs font-medium text-text-inverse transition hover:bg-accent-hover"
          >
            + {copy.generate}
          </button>
          {pickerOpen && (
            <div
              id="generated-document-picker"
              className="absolute end-0 z-20 mt-2 w-56 rounded-lg border border-border-1 bg-surface shadow-xl"
            >
              <p className="border-b border-border-1 px-3 py-2 text-[10px] font-semibold uppercase tracking-widest text-text-3">
                {copy.pickerHeading}
              </p>
              {DOCUMENT_OPTIONS.map((option) => {
                const key = `${option.type}-${option.lang}`;
                const isLoading = loading === key;
                return (
                  <button
                    key={key}
                    type="button"
                    disabled={Boolean(loading)}
                    onClick={() => void generate(option.type, option.lang)}
                    className="flex w-full items-center justify-between px-3 py-2 text-start text-xs text-text-2 transition hover:bg-surface-2 disabled:opacity-50"
                  >
                    {optionLabel(option, copy)}
                    {isLoading && (
                      <span
                        aria-hidden="true"
                        className="ms-2 h-3 w-3 animate-spin rounded-full border-2 border-accent border-t-transparent"
                      />
                    )}
                  </button>
                );
              })}
            </div>
          )}
        </div>}
      </div>

      {error && (
        <p
          role="alert"
          className="mt-2 rounded-lg border border-tone-critical-bd bg-tone-critical-bg px-3 py-2 text-xs text-tone-critical-fg"
        >
          {error}
        </p>
      )}

      <div className="mt-4 grid gap-3">
        {docs.length === 0 ? (
          <p className="text-sm text-text-3">{copy.empty}</p>
        ) : (
          docs.map((document) => (
            <div
              key={document.id}
              className="rounded-lg border border-border-1 bg-surface px-4 py-3"
            >
              <p className="text-sm font-medium text-text-1">
                {document.title}
              </p>
              <p className="mt-0.5 text-xs text-text-3">
                {copy.version} {document.version} · {document.language.toUpperCase()} ·{' '}
                {document.sourceRevisionNo
                  ? `${copy.revision} ${document.sourceRevisionNo} · `
                  : ''}
                {formatGeneratedDocumentDate(document.createdAt, locale)} ·{' '}
                {document.createdByLogin}
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <span
                  className={`rounded-full px-2 py-0.5 text-[10px] font-semibold uppercase tracking-widest ${
                    document.sendStatus === 'sent'
                      ? 'bg-tone-success-bg text-tone-success-fg'
                      : 'bg-tone-neutral-bg text-tone-neutral-fg'
                  }`}
                >
                  {document.sendStatus === 'sent'
                    ? copy.statusSent
                    : copy.statusCreated}
                </span>
                {document.artifactSha256 && (
                  <a
                    href={`/api/document-generation/${document.id}/pdf`}
                    className="rounded-full bg-accent px-3 py-0.5 text-[10px] font-semibold text-text-inverse transition hover:bg-accent-hover focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent focus-visible:ring-offset-2"
                  >
                    {copy.downloadPdf}
                  </a>
                )}
                <a
                  href={`/api/document-generation/${document.id}/download`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="rounded-full border border-accent-border px-3 py-0.5 text-[10px] font-medium text-accent transition hover:bg-accent-tint"
                >
                  {copy.openPrint}
                </a>
                {document.sentAt && (
                  <span className="text-[10px] text-text-3">
                    {copy.sentAt}:{' '}
                    {formatGeneratedDocumentDate(document.sentAt, locale)}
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
