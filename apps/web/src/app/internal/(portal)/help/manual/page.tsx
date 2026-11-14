import fs from 'fs';
import path from 'path';
import Link from 'next/link';
import { Suspense } from 'react';
import type { Metadata } from 'next';
import { PrintButton } from './print-button';
import { LangSwitcher } from './lang-switcher';

export const metadata: Metadata = {
  title: 'Operations Manual | Toplegen Internal',
};

// ---------------------------------------------------------------------------
// Markdown → HTML (zero external deps — same algorithm as /app/help/manual)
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
  line = line.replace(
    /\[([^\]]+)\]\(([^)]+)\)/g,
    '<a href="$2" target="_blank" rel="noreferrer">$1</a>',
  );
  return line;
}

interface TocEntry {
  id: string;
  level: 2 | 3;
  text: string;
}

interface ParseResult {
  html: string;
  toc: TocEntry[];
}

function markdownToHtml(md: string): ParseResult {
  const rawLines = md.split('\n');
  const out: string[] = [];
  const toc: TocEntry[] = [];

  let inUl = false;
  let inBlockquote = false;
  let inTable = false;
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

  const closeTable = () => {
    if (inTable) { out.push('</tbody></table>'); inTable = false; }
  };

  for (const raw of rawLines) {
    const line = raw;

    // H3
    const h3Match = line.match(/^### (.+)/);
    if (h3Match) {
      flushParagraph(); closeUl(); closeBlockquote(); closeTable();
      h3Counter++;
      const id = `section-${h2Counter}-${h3Counter}`;
      const text = h3Match[1]!;
      toc.push({ id, level: 3, text });
      out.push(`<h3 id="${id}">${inlineMarkdown(escapeHtml(text))}</h3>`);
      continue;
    }

    // H2
    const h2Match = line.match(/^## (.+)/);
    if (h2Match) {
      flushParagraph(); closeUl(); closeBlockquote(); closeTable();
      h2Counter++;
      h3Counter = 0;
      const id = `section-${h2Counter}`;
      const text = h2Match[1]!;
      toc.push({ id, level: 2, text });
      out.push(`<h2 id="${id}">${inlineMarkdown(escapeHtml(text))}</h2>`);
      continue;
    }

    // H1 — title only, no TOC entry
    const h1Match = line.match(/^# (.+)/);
    if (h1Match) {
      flushParagraph(); closeUl(); closeBlockquote(); closeTable();
      out.push(`<h1>${inlineMarkdown(escapeHtml(h1Match[1]!))}</h1>`);
      continue;
    }

    // HR
    if (/^---+$/.test(line.trim())) {
      flushParagraph(); closeUl(); closeBlockquote(); closeTable();
      out.push('<hr/>');
      continue;
    }

    // Blockquote
    const bqMatch = line.match(/^> (.+)/);
    if (bqMatch) {
      flushParagraph(); closeUl(); closeTable();
      if (!inBlockquote) { out.push('<blockquote>'); inBlockquote = true; }
      out.push(`<p>${inlineMarkdown(escapeHtml(bqMatch[1]!))}</p>`);
      continue;
    }
    if (inBlockquote && !line.startsWith('>')) {
      closeBlockquote();
    }

    // Table row  |col|col|
    if (line.trim().startsWith('|')) {
      flushParagraph(); closeUl(); closeBlockquote();
      // Skip separator rows (|---|---|)
      if (/^\|[\s|:-]+\|$/.test(line.trim())) continue;
      const cells = line.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      if (!inTable) {
        out.push('<table><thead><tr>');
        cells.forEach((c) => out.push(`<th>${inlineMarkdown(escapeHtml(c))}</th>`));
        out.push('</tr></thead><tbody>');
        inTable = true;
      } else {
        out.push('<tr>');
        cells.forEach((c) => out.push(`<td>${inlineMarkdown(escapeHtml(c))}</td>`));
        out.push('</tr>');
      }
      continue;
    }
    if (inTable) closeTable();

    // List item
    const liMatch = line.match(/^[-*] (.+)/);
    if (liMatch) {
      flushParagraph(); closeBlockquote(); closeTable();
      if (!inUl) { out.push('<ul>'); inUl = true; }
      out.push(`<li>${inlineMarkdown(escapeHtml(liMatch[1]!))}</li>`);
      continue;
    }

    // Blank line
    if (line.trim() === '') {
      flushParagraph(); closeUl(); closeBlockquote(); closeTable();
      continue;
    }

    // Regular text — accumulate into paragraph
    if (inUl) closeUl();
    if (inTable) closeTable();
    pendingParagraphLines.push(escapeHtml(line));
  }

  flushParagraph();
  closeUl();
  closeBlockquote();
  closeTable();

  return { html: out.join('\n'), toc };
}

// ---------------------------------------------------------------------------
// Page
// ---------------------------------------------------------------------------

const SUPPORTED_LANGS = ['en', 'ru', 'he'] as const;
type Lang = (typeof SUPPORTED_LANGS)[number];

function resolveManualFile(docsDir: string, lang: Lang): string {
  // Try lang-specific file first, then fall back to English
  if (lang !== 'en') {
    const localised = path.join(docsDir, `MANUAL.internal.${lang}.md`);
    if (fs.existsSync(localised)) return localised;
  }
  return path.join(docsDir, 'MANUAL.internal.md');
}

export default async function InternalManualPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const rawLang = typeof params.lang === 'string' ? params.lang : 'en';
  const lang: Lang = SUPPORTED_LANGS.includes(rawLang as Lang) ? (rawLang as Lang) : 'en';

  const docsDir = process.env.DOCS_DIR ?? path.resolve(process.cwd(), '../../docs');
  const docsFile = resolveManualFile(docsDir, lang);

  let html = '';
  let toc: TocEntry[] = [];

  try {
    const md = fs.readFileSync(docsFile, 'utf-8');
    const result = markdownToHtml(md);
    html = result.html;
    toc = result.toc;
  } catch {
    html = `<p style="color:red">Could not load MANUAL.internal.md (looked at ${docsFile})</p>`;
  }

  return (
    <>
      <style>{`
        @media print {
          .no-print { display: none !important; }
          body { background: white !important; }
          .manual-content { max-width: 100% !important; padding: 0 !important; margin: 0 !important; }
        }
        .manual-content h1 { font-size: 2rem; font-weight: 700; margin: 1.5rem 0 0.75rem; }
        .manual-content h2 { font-size: 1.375rem; font-weight: 600; margin: 2rem 0 0.5rem; border-bottom: 1px solid #e2e8f0; padding-bottom: 0.25rem; }
        .manual-content h3 { font-size: 1.05rem; font-weight: 600; margin: 1.25rem 0 0.375rem; color: #475569; }
        .manual-content p  { margin: 0.5rem 0; line-height: 1.7; }
        .manual-content ul { padding-inline-start: 1.5rem; margin: 0.5rem 0; list-style-type: disc; }
        .manual-content li { margin: 0.25rem 0; line-height: 1.6; }
        .manual-content hr { border: none; border-top: 1px solid #e2e8f0; margin: 1.75rem 0; }
        .manual-content blockquote { border: 1px solid #cbd5e1; border-radius: 6px; padding: 0.75rem 1rem; margin-inline-start: 0; color: #64748b; }
        .manual-content code { background: #f1f5f9; padding: 0.1em 0.35em; border-radius: 4px; font-size: 0.875em; font-family: ui-monospace, monospace; }
        .manual-content a { color: var(--accent); text-decoration: underline; }
        .manual-content table { width: 100%; border-collapse: collapse; margin: 0.75rem 0; font-size: 0.875rem; }
        .manual-content th { background: #f8fafc; font-weight: 600; text-align: left; padding: 0.5rem 0.75rem; border: 1px solid #e2e8f0; }
        .manual-content td { padding: 0.45rem 0.75rem; border: 1px solid #e2e8f0; vertical-align: top; }
        .manual-content tr:nth-child(even) td { background: #f8fafc; }
        @media (prefers-color-scheme: dark) {
          .manual-content h3 { color: #94a3b8; }
          .manual-content th { background: #1e293b; border-color: #334155; }
          .manual-content td { border-color: #334155; }
          .manual-content tr:nth-child(even) td { background: #1e293b; }
          .manual-content hr { border-top-color: #334155; }
          .manual-content h2 { border-bottom-color: #334155; }
          .manual-content code { background: #1e293b; }
        }
      `}</style>

      <div className="flex min-h-screen bg-white dark:bg-slate-950">
        {/* ---------------------------------------------------------------- */}
        {/* Sidebar TOC — desktop only                                        */}
        {/* ---------------------------------------------------------------- */}
        <aside className="no-print sticky top-0 hidden h-screen w-64 shrink-0 flex-col overflow-y-auto border-r border-slate-200 bg-slate-50 px-4 py-6 dark:border-slate-800 dark:bg-slate-900 lg:flex">
          {/* Eyebrow + title */}
          <p className="mb-0.5 text-[10px] font-bold uppercase tracking-widest text-slate-400">
            Operations Guide
          </p>
          <p className="mb-5 text-sm font-semibold text-slate-900 dark:text-slate-100">
            Internal Manual
          </p>

          {/* Back link */}
          <Link
            href="/internal"
            className="mb-4 flex items-center gap-1 text-xs text-slate-400 transition hover:text-slate-700 dark:hover:text-slate-300"
          >
            <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
            </svg>
            Back to Internal
          </Link>

          {/* TOC entries */}
          <nav className="flex flex-col gap-0.5">
            {toc.map((entry) => (
              <a
                key={entry.id}
                href={`#${entry.id}`}
                className={[
                  'rounded px-2 py-1 text-xs leading-snug transition hover:bg-slate-200 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100',
                  entry.level === 2
                    ? 'font-medium text-slate-700 dark:text-slate-300'
                    : 'pl-5 text-slate-500 dark:text-slate-400',
                ].join(' ')}
              >
                {entry.text}
              </a>
            ))}
          </nav>
        </aside>

        {/* ---------------------------------------------------------------- */}
        {/* Main content                                                       */}
        {/* ---------------------------------------------------------------- */}
        <div className="flex-1 overflow-auto">
          {/* Top bar */}
          <div className="no-print sticky top-0 z-10 flex items-center gap-3 border-b border-slate-200 bg-white/90 px-6 py-3 backdrop-blur-sm dark:border-slate-800 dark:bg-slate-950/90">
            {/* Mobile back link */}
            <Link
              href="/internal"
              className="flex items-center gap-1 rounded-md px-2 py-1 text-sm text-slate-500 transition hover:bg-slate-100 hover:text-slate-900 dark:hover:bg-slate-800 dark:hover:text-slate-100 lg:hidden"
            >
              <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M10 19l-7-7m0 0l7-7m-7 7h18" />
              </svg>
            </Link>

            {/* Eyebrow / title */}
            <div className="flex flex-1 flex-col">
              <span className="text-[10px] font-bold uppercase tracking-widest text-amber-600 dark:text-amber-400">
                Operations Guide
              </span>
              <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">
                Internal Manual
              </span>
            </div>

            {/* Language switcher */}
            <Suspense>
              <LangSwitcher currentLang={lang} />
            </Suspense>

            {/* Print button */}
            <PrintButton />
          </div>

          {/* Document body */}
          <div className="mx-auto max-w-3xl px-6 py-10">
            <div
              className="manual-content text-slate-800 dark:text-slate-200"
              // eslint-disable-next-line react/no-danger
              dangerouslySetInnerHTML={{ __html: html }}
            />
          </div>
        </div>
      </div>
    </>
  );
}
