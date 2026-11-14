import { cookies } from 'next/headers';
import fs from 'fs';
import path from 'path';
import Link from 'next/link';
import { type Locale, getDir, LOCALES } from '@/lib/i18n';
import { PrintButton } from './print-button';
import { stripHtmlComments } from './manual-markdown';

// ---------------------------------------------------------------------------
// Markdown → HTML (no external deps)
// ---------------------------------------------------------------------------

function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function inlineMarkdown(line: string): string {
  // **bold**
  line = line.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  // `code`
  line = line.replace(/`([^`]+)`/g, '<code>$1</code>');
  // [text](url)
  line = line.replace(/\[([^\]]+)\]\(([^)]+)\)/g, '<a href="$2" target="_blank" rel="noreferrer">$1</a>');
  return line;
}

function markdownToHtml(md: string): string {
  const rawLines = stripHtmlComments(md).split('\n');
  const out: string[] = [];
  let inUl = false;
  let inBlockquote = false;
  let pendingParagraphLines: string[] = [];
  let h2Counter = 0;
  let h3Counter = 0;

  const flushParagraph = () => {
    if (pendingParagraphLines.length > 0) {
      out.push(`<p>${pendingParagraphLines.map(inlineMarkdown).join('<br/>')}</p>`);
      pendingParagraphLines = [];
    }
  };

  const closeUl = () => {
    if (inUl) { out.push('</ul>'); inUl = false; }
  };

  const closeBlockquote = () => {
    if (inBlockquote) { out.push('</blockquote>'); inBlockquote = false; }
  };

  for (const raw of rawLines) {
    const line = raw;

    // Headings
    const h3 = line.match(/^### (.+)/);
    if (h3) {
      flushParagraph(); closeUl(); closeBlockquote();
      h3Counter++;
      const h3Id = `section-${h2Counter}-${h3Counter}`;
      out.push(`<h3 id="${h3Id}">${inlineMarkdown(escapeHtml(h3[1]!))}</h3>`);
      continue;
    }
    const h2 = line.match(/^## (.+)/);
    if (h2) {
      flushParagraph(); closeUl(); closeBlockquote();
      h2Counter++;
      h3Counter = 0;
      const h2Id = `section-${h2Counter}`;
      out.push(`<h2 id="${h2Id}">${inlineMarkdown(escapeHtml(h2[1]!))}</h2>`);
      continue;
    }
    const h1 = line.match(/^# (.+)/);
    if (h1) {
      flushParagraph(); closeUl(); closeBlockquote();
      out.push(`<h1>${inlineMarkdown(escapeHtml(h1[1]!))}</h1>`);
      continue;
    }

    // HR
    if (/^---+$/.test(line.trim())) {
      flushParagraph(); closeUl(); closeBlockquote();
      out.push('<hr/>');
      continue;
    }

    // Blockquote
    const bq = line.match(/^> (.+)/);
    if (bq) {
      flushParagraph(); closeUl();
      if (!inBlockquote) { out.push('<blockquote>'); inBlockquote = true; }
      out.push(`<p>${inlineMarkdown(escapeHtml(bq[1]!))}</p>`);
      continue;
    }
    if (inBlockquote && !line.startsWith('>')) {
      closeBlockquote();
    }

    // List item
    const li = line.match(/^[-*] (.+)/);
    if (li) {
      flushParagraph(); closeBlockquote();
      if (!inUl) { out.push('<ul>'); inUl = true; }
      out.push(`<li>${inlineMarkdown(escapeHtml(li[1]!))}</li>`);
      continue;
    }

    // Blank line
    if (line.trim() === '') {
      flushParagraph(); closeUl(); closeBlockquote();
      continue;
    }

    // Regular text — accumulate into paragraph
    if (inUl) { closeUl(); }
    pendingParagraphLines.push(escapeHtml(line));
  }

  flushParagraph();
  closeUl();
  closeBlockquote();

  return out.join('\n');
}

// ---------------------------------------------------------------------------
// Locale helpers
// ---------------------------------------------------------------------------

const LOCALE_LABELS: Record<Locale, string> = {
  ru: 'RU',
  en: 'EN',
  he: 'HE',
};

const PAGE_TITLES: Record<Locale, string> = {
  ru: 'Руководство пользователя',
  en: 'User Manual',
  he: 'מדריך למשתמש',
};

const PRINT_LABELS: Record<Locale, string> = {
  ru: 'Печать / Сохранить PDF',
  en: 'Print / Save as PDF',
  he: 'הדפסה / שמור כ-PDF',
};

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

export default async function ManualPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const sp = await searchParams;
  const cookieStore = await cookies();
  const rawLocale =
    (sp['locale'] as string | undefined) ?? cookieStore.get('locale')?.value;
  const locale: Locale = (LOCALES as readonly string[]).includes(rawLocale ?? '')
    ? (rawLocale as Locale)
    : 'ru';

  const dir = getDir(locale);
  const title = PAGE_TITLES[locale];
  const printLabel = PRINT_LABELS[locale];

  // Resolve docs/ — use DOCS_DIR env var when set (Docker), otherwise relative to monorepo root
  const docsDir = process.env.DOCS_DIR ?? path.resolve(process.cwd(), '../../docs');
  const docsFile = path.join(docsDir, `MANUAL.${locale}.md`);
  let html = '';
  try {
    const md = fs.readFileSync(docsFile, 'utf-8');
    html = markdownToHtml(md);
  } catch {
    html = `<p style="color:red">Could not load MANUAL.${locale}.md (looked at ${docsFile})</p>`;
  }

  return (
    <>
      {/* ------------------------------------------------------------------ */}
      {/* Print styles — injected inline so they work without extra CSS files */}
      {/* ------------------------------------------------------------------ */}
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { background: white !important; }
          .manual-content {
            max-width: 100% !important;
            padding: 0 !important;
            margin: 0 !important;
          }
        }
        .manual-content h1 { font-size: 2rem; font-weight: 700; margin: 1.5rem 0 0.75rem; }
        .manual-content h2 { font-size: 1.5rem; font-weight: 600; margin: 1.5rem 0 0.5rem; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.25rem; }
        .manual-content h3 { font-size: 1.125rem; font-weight: 600; margin: 1.25rem 0 0.375rem; }
        .manual-content p  { margin: 0.5rem 0; line-height: 1.7; }
        .manual-content ul { padding-inline-start: 1.5rem; margin: 0.5rem 0; list-style-type: disc; }
        .manual-content li { margin: 0.25rem 0; line-height: 1.6; }
        .manual-content hr { border: none; border-top: 1px solid #e2e8f0; margin: 1.5rem 0; }
        .manual-content blockquote { border: 1px solid #cbd5e1; border-radius: 6px; padding: 0.75rem 1rem; margin-inline-start: 0; color: #64748b; }
        .manual-content code { background: #f1f5f9; padding: 0.1em 0.35em; border-radius: 4px; font-size: 0.875em; font-family: ui-monospace, monospace; }
        .manual-content a { color: #2563eb; text-decoration: underline; }
      `}</style>

      <div dir={dir} className="min-h-screen bg-white dark:bg-slate-950">
        {/* Top bar — hidden when printing */}
        <div className="no-print sticky top-0 z-10 flex items-center gap-3 border-b border-slate-200 bg-white/90 px-6 py-3 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-950/90">
          {/* Back link */}
          <Link
            href="/app"
            className="flex items-center gap-1 rounded-md px-2 py-1 text-sm text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100"
          >
            <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
          </Link>

          <h1 className="flex-1 text-sm font-semibold text-slate-900 dark:text-slate-100">
            {title}
          </h1>

          {/* Locale switcher */}
          <div className="flex items-center gap-1">
            {LOCALES.map((l) => (
              <Link
                key={l}
                href={`/app/help/manual?locale=${l}`}
                className={`rounded px-2 py-1 text-xs font-medium transition ${
                  l === locale
                    ? 'bg-slate-900 text-white dark:bg-slate-100 dark:text-slate-900'
                    : 'text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100'
                }`}
              >
                {LOCALE_LABELS[l]}
              </Link>
            ))}
          </div>

          <PrintButton label={printLabel} />
        </div>

        {/* Manual content */}
        <div className="mx-auto max-w-4xl px-6 py-8">
          <div
            className="manual-content text-slate-800 dark:text-slate-200"
            // eslint-disable-next-line react/no-danger
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      </div>
    </>
  );
}
