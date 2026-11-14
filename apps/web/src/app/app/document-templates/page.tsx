import Link from 'next/link';
import { redirect } from 'next/navigation';
import { apiFetch } from '@/lib/api';
import type { DocumentLanguage, DocumentTemplateSummary, DocumentTemplateDetail, DocumentType } from '@/lib/domain';
import { getSessionToken } from '@/lib/session';
import { TemplateEditor } from './template-editor';

interface TemplatesResponse { items: DocumentTemplateSummary[] }
interface TemplateResponse { template: DocumentTemplateDetail }

const TYPE_LABELS: Record<DocumentType, string> = {
  quotation: 'Quotation / КП',
  specification: 'Specification / Спецификация',
  invoice: 'Invoice / Счёт',
  sales_order: 'Sales Order / Подтв. заказа',
  shipment: 'Shipment Notice / Уведомление об отгрузке',
  cmr: 'CMR',
  packing_list: 'Packing List / Уп. лист',
  consignment_note: 'Consignment Note / Накладная',
};

const LANG_LABELS: Record<DocumentLanguage, string> = {
  ru: 'RU — Русский',
  en: 'EN — English',
  he: 'HE — עברית',
};

export default async function DocumentTemplatesPage({
  searchParams,
}: {
  searchParams: Promise<{ type?: string; lang?: string }>;
}) {
  const token = await getSessionToken();
  if (!token) redirect('/login');

  const { type: selectedType = 'quotation', lang: selectedLang = 'ru' } = await searchParams;

  let templatesRes: TemplatesResponse;
  let templateRes: TemplateResponse;

  try {
    [templatesRes, templateRes] = await Promise.all([
      apiFetch<TemplatesResponse>('/document-generation/templates', {
        headers: { Authorization: `Bearer ${token}` },
      }),
      apiFetch<TemplateResponse>(
        `/document-generation/templates/${selectedType}/${selectedLang}`,
        { headers: { Authorization: `Bearer ${token}` } },
      ),
    ]);
  } catch {
    redirect('/app');
  }

  const grouped = (
    ['quotation', 'specification', 'invoice', 'sales_order', 'shipment', 'cmr', 'packing_list', 'consignment_note'] as DocumentType[]
  ).map((type) => ({
    type,
    templates: templatesRes.items.filter((t) => t.documentType === type),
  }));

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-7xl gap-6">
        <header className="flex flex-col gap-4 rounded-lg border border-white/70 bg-white/85 p-6 shadow-[0_18px_60px_rgba(15,23,42,0.08)] md:flex-row md:items-end md:justify-between">
          <div className="space-y-3">
            <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">Admin · Document generation</p>
            <h1 className="text-4xl font-semibold tracking-[-0.04em]">Document templates</h1>
            <p className="text-sm text-slate-600">Edit HTML templates used for generating КП, specifications and invoices. Supports Handlebars syntax.</p>
          </div>
        </header>

        <section className="grid gap-6 lg:grid-cols-[260px_1fr]">
          <nav className="grid gap-4">
            {grouped.map(({ type, templates }) => (
              <div key={type} className="overflow-hidden rounded-lg border border-slate-200 bg-white p-4">
                <p className="mb-3 font-mono text-xs uppercase tracking-[0.18em] text-slate-500">
                  {TYPE_LABELS[type]}
                </p>
                <div className="grid gap-1.5">
                  {templates.map((t) => {
                    const isActive = t.documentType === selectedType && t.language === selectedLang;
                    return (
                      <Link
                        key={`${t.documentType}-${t.language}`}
                        href={`/app/document-templates?type=${t.documentType}&lang=${t.language}`}
                        className={`flex items-center justify-between rounded-lg px-3 py-2 text-sm transition ${
                          isActive
                            ? 'bg-indigo-600 text-white'
                            : 'text-slate-700 hover:bg-slate-50'
                        }`}
                      >
                        <span>{LANG_LABELS[t.language as DocumentLanguage]}</span>
                        {!t.isDefault && (
                          <span className={`rounded-full px-1.5 py-0.5 text-[9px] font-semibold uppercase ${isActive ? 'bg-white/20 text-white' : 'bg-indigo-100 text-indigo-700'}`}>
                            custom
                          </span>
                        )}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>

          <article className="rounded-lg border border-slate-200 bg-white p-6 shadow-[0_18px_60px_rgba(15,23,42,0.06)]">
            <div className="mb-6">
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-slate-500">
                Editing template
              </p>
              <h2 className="mt-2 text-xl font-semibold">
                {TYPE_LABELS[selectedType as DocumentType]} — {LANG_LABELS[selectedLang as DocumentLanguage]}
              </h2>
              {templateRes.template.isDefault && (
                <p className="mt-1 text-xs text-slate-400">Using built-in default template. Save to create a custom override.</p>
              )}
            </div>
            <TemplateEditor template={templateRes.template} />
          </article>
        </section>
      </section>
    </main>
  );
}
