'use client';

import { useState, useCallback, useMemo, useEffect } from 'react';
import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';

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

interface WikiDocumentContent {
  id: string;
  fileName: string;
  relativePath?: string | null;
  mimeType: string;
  locale: string;
  textContent: string | null;
  processingStatus: string;
  errorMessage: string | null;
  fileSize: number;
  hasFile: boolean;
}

const LOCALE_LABELS: Record<string, string> = {
  ru: 'Russian',
  en: 'English',
  he: 'Hebrew',
};

function formatFileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getExt(fileName: string): string {
  return fileName.split('.').pop()?.toLowerCase() ?? '';
}

function isExternalLink(href: string): boolean {
  return /^https?:\/\//i.test(href) || href.startsWith('mailto:') || href.startsWith('tel:');
}

function resolveRelativePath(linkHref: string, currentRelativePath: string | null | undefined): string {
  const withoutFragment = linkHref.split('#')[0] ?? '';
  if (!withoutFragment) return '';
  const linkSegments = withoutFragment.replace(/\\/g, '/').split('/');
  const isAbsoluteFromRoot = linkHref.startsWith('/');
  const baseSegments = isAbsoluteFromRoot
    ? []
    : (currentRelativePath ?? '').replace(/\\/g, '/').split('/').slice(0, -1);
  const stack: string[] = [...baseSegments];
  for (const seg of linkSegments) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (stack.length > 0) stack.pop();
      continue;
    }
    stack.push(seg);
  }
  return stack.join('/');
}

function findDocForLink(
  href: string,
  currentRelativePath: string | null | undefined,
  byRelativePath: Map<string, WikiDocument>,
  byFileName: Map<string, WikiDocument>,
): WikiDocument | undefined {
  const resolved = resolveRelativePath(href, currentRelativePath);
  if (!resolved) return undefined;
  const key = resolved.toLowerCase();
  const withMd = key.endsWith('.md') ? key : `${key}.md`;
  return (
    byRelativePath.get(key) ||
    byRelativePath.get(withMd) ||
    byFileName.get(resolved.split('/').pop()?.toLowerCase() ?? '') ||
    byFileName.get(withMd.split('/').pop() ?? '')
  );
}

// ── Tree data structure ────────────────────────────────────────────────
interface TreeNode {
  name: string;
  fullPath: string;
  children: TreeNode[];
  doc?: WikiDocument; // set when this node IS a file
}

function buildTree(docs: WikiDocument[]): TreeNode {
  const root: TreeNode = { name: '', fullPath: '', children: [] };
  // Sort docs for deterministic display (path alphabetical)
  const sorted = [...docs].sort((a, b) =>
    (a.relativePath ?? a.fileName).localeCompare(b.relativePath ?? b.fileName),
  );
  for (const doc of sorted) {
    const path = (doc.relativePath ?? doc.fileName).split('/').filter(Boolean);
    let node = root;
    for (let i = 0; i < path.length - 1; i++) {
      const seg = path[i]!;
      let child = node.children.find((c) => c.name === seg && !c.doc);
      if (!child) {
        child = {
          name: seg,
          fullPath: path.slice(0, i + 1).join('/'),
          children: [],
        };
        node.children.push(child);
      }
      node = child;
    }
    node.children.push({
      name: path[path.length - 1] ?? doc.fileName,
      fullPath: doc.relativePath ?? doc.fileName,
      children: [],
      doc,
    });
  }
  // Sort each level: folders first, then files (each group alphabetical)
  const sortChildren = (n: TreeNode) => {
    n.children.sort((a, b) => {
      const aIsFolder = !a.doc;
      const bIsFolder = !b.doc;
      if (aIsFolder !== bIsFolder) return aIsFolder ? -1 : 1;
      return a.name.localeCompare(b.name);
    });
    for (const c of n.children) sortChildren(c);
  };
  sortChildren(root);
  return root;
}

// ── Tree node component ────────────────────────────────────────────────
function TreeItem({
  node,
  level,
  activeId,
  expanded,
  onToggleFolder,
  onSelectDoc,
}: {
  node: TreeNode;
  level: number;
  activeId: string | null;
  expanded: Set<string>;
  onToggleFolder: (path: string) => void;
  onSelectDoc: (doc: WikiDocument) => void;
}) {
  const isFolder = !node.doc;
  const isOpen = expanded.has(node.fullPath);
  const isActive = node.doc?.id === activeId;

  if (isFolder) {
    return (
      <li>
        <button
          type="button"
          onClick={() => onToggleFolder(node.fullPath)}
          className="flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-start text-sm text-slate-700 transition hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
          style={{ paddingInlineStart: `${level * 12 + 8}px` }}
        >
          <svg
            className={`h-3 w-3 shrink-0 text-slate-400 transition-transform ${isOpen ? 'rotate-90' : ''}`}
            fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2.5}
          >
            <path strokeLinecap="round" strokeLinejoin="round" d="M9 5l7 7-7 7" />
          </svg>
          <svg className="h-4 w-4 shrink-0 text-slate-400" fill="currentColor" viewBox="0 0 20 20">
            <path d="M2 6a2 2 0 012-2h3.172a2 2 0 011.414.586l1.414 1.414h6A2 2 0 0116 8v8a2 2 0 01-2 2H4a2 2 0 01-2-2V6z" />
          </svg>
          <span className="truncate font-medium">{node.name}</span>
        </button>
        {isOpen && node.children.length > 0 && (
          <ul>
            {node.children.map((c) => (
              <TreeItem
                key={c.fullPath}
                node={c}
                level={level + 1}
                activeId={activeId}
                expanded={expanded}
                onToggleFolder={onToggleFolder}
                onSelectDoc={onSelectDoc}
              />
            ))}
          </ul>
        )}
      </li>
    );
  }

  return (
    <li>
      <button
        type="button"
        onClick={() => node.doc && onSelectDoc(node.doc)}
        className={`flex w-full items-center gap-1.5 rounded-md px-2 py-1 text-start text-sm transition ${
          isActive
            ? 'bg-slate-950 text-white dark:bg-slate-100 dark:text-slate-950'
            : 'text-slate-600 hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800'
        }`}
        style={{ paddingInlineStart: `${level * 12 + 24}px` }}
      >
        <svg className="h-3.5 w-3.5 shrink-0 opacity-60" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
          <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
        </svg>
        <span className="truncate">{node.name}</span>
      </button>
    </li>
  );
}

interface SearchResult extends WikiDocument {
  snippet: string;
  matchCount: number;
}

// ── Main component ─────────────────────────────────────────────────────
export function WikiDocumentList({
  documents,
  locale,
}: {
  documents: WikiDocument[];
  locale?: string;
}) {
  const [selected, setSelected] = useState<WikiDocumentContent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const [history, setHistory] = useState<string[]>([]); // IDs for back navigation
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [searching, setSearching] = useState(false);

  const tree = useMemo(() => buildTree(documents), [documents]);

  const byFileName = useMemo(() => {
    const map = new Map<string, WikiDocument>();
    for (const d of documents) map.set(d.fileName.toLowerCase(), d);
    return map;
  }, [documents]);

  const byRelativePath = useMemo(() => {
    const map = new Map<string, WikiDocument>();
    for (const d of documents) {
      if (d.relativePath) map.set(d.relativePath.toLowerCase(), d);
    }
    return map;
  }, [documents]);

  // Expand all first-level folders by default so the user sees structure immediately
  useEffect(() => {
    const initial = new Set<string>();
    for (const child of tree.children) {
      if (!child.doc) initial.add(child.fullPath);
    }
    setExpanded(initial);
  }, [tree]);

  const fetchContent = useCallback(async (docId: string) => {
    const res = await fetch(`/api/proxy/wiki/documents/${docId}/content`, {
      credentials: 'include',
    });
    if (!res.ok) throw new Error('Failed to load document');
    const data = (await res.json()) as WikiDocumentContent | { error: string };
    if ('error' in data) throw new Error(data.error);
    return data;
  }, []);

  const loadDoc = useCallback(
    async (docId: string, pushHistory: boolean) => {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchContent(docId);
        setSelected((prev) => {
          if (pushHistory && prev) {
            setHistory((h) => [...h, prev.id]);
          }
          return data;
        });
        // Expand the folder path so the active file is visible in the tree
        if (data.relativePath) {
          const parts = data.relativePath.split('/').filter(Boolean);
          setExpanded((prev) => {
            const next = new Set(prev);
            for (let i = 1; i < parts.length; i++) {
              next.add(parts.slice(0, i).join('/'));
            }
            return next;
          });
        }
      } catch (e) {
        setError(e instanceof Error ? e.message : 'Failed to load document');
      } finally {
        setLoading(false);
      }
    },
    [fetchContent],
  );

  const findEntryDoc = useCallback((): WikiDocument | null => {
    const candidates = ['index.md', 'readme.md', 'README.md', 'INDEX.md'];
    for (const name of candidates) {
      const doc =
        byRelativePath.get(name.toLowerCase()) ||
        byFileName.get(name.toLowerCase());
      if (doc) return doc;
    }
    const sorted = [...documents].sort((a, b) =>
      (a.relativePath ?? a.fileName).localeCompare(b.relativePath ?? b.fileName),
    );
    return sorted[0] ?? null;
  }, [byRelativePath, byFileName, documents]);

  const goHome = useCallback(() => {
    const entry = findEntryDoc();
    if (entry) {
      setHistory([]);
      setSearchQuery('');
      setSearchResults([]);
      void loadDoc(entry.id, false);
    }
  }, [findEntryDoc, loadDoc]);

  // Auto-open an entry doc: prefer root index.md or README.md
  useEffect(() => {
    if (selected || documents.length === 0) return;
    const entry = findEntryDoc();
    if (entry) void loadDoc(entry.id, false);
    // We intentionally only run this on mount / doc-set change
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [documents]);

  // Debounced full-text search against wiki content (not filenames)
  useEffect(() => {
    const q = searchQuery.trim();
    if (!q) {
      setSearchResults([]);
      setSearching(false);
      return;
    }
    setSearching(true);
    const controller = new AbortController();
    const timer = setTimeout(async () => {
      try {
        const params = new URLSearchParams({ q });
        if (locale) params.set('locale', locale);
        const res = await fetch(`/api/proxy/wiki/search?${params.toString()}`, {
          credentials: 'include',
          signal: controller.signal,
        });
        if (!res.ok) {
          setSearchResults([]);
          return;
        }
        const data = (await res.json()) as SearchResult[];
        setSearchResults(data);
      } catch {
        // aborted or network error — silent
      } finally {
        setSearching(false);
      }
    }, 300);
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, [searchQuery, locale]);

  const toggleFolder = useCallback((path: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(path)) next.delete(path);
      else next.add(path);
      return next;
    });
  }, []);

  const selectDoc = useCallback((doc: WikiDocument) => {
    void loadDoc(doc.id, true);
  }, [loadDoc]);

  const goBack = useCallback(() => {
    setHistory((h) => {
      if (h.length === 0) return h;
      const prevId = h[h.length - 1]!;
      void fetchContent(prevId).then((data) => setSelected(data)).catch(() => {});
      return h.slice(0, -1);
    });
  }, [fetchContent]);

  const handleInternalLink = useCallback(
    (href: string, currentRelativePath: string | null | undefined) => {
      const doc = findDocForLink(href, currentRelativePath, byRelativePath, byFileName);
      if (!doc) return false;
      void loadDoc(doc.id, true);
      return true;
    },
    [byFileName, byRelativePath, loadDoc],
  );

  if (documents.length === 0) return null;

  const isMarkdown = selected && getExt(selected.fileName) === 'md';

  return (
    <div className="rounded-lg border border-slate-200 bg-white shadow-[0_18px_60px_rgba(15,23,42,0.06)] dark:border-slate-800 dark:bg-slate-900">
      <div className="grid gap-0 md:grid-cols-[280px_1fr]">
        {/* Tree sidebar */}
        <aside className="max-h-[75vh] overflow-y-auto border-b border-slate-100 p-3 md:border-b-0 md:border-e dark:border-slate-800">
          <div className="flex items-center gap-2 px-1 pb-2">
            <button
              type="button"
              onClick={goHome}
              className="flex items-center gap-1 rounded-md px-2 py-1 text-xs font-medium text-slate-600 transition hover:bg-slate-100 dark:text-slate-400 dark:hover:bg-slate-800"
              title="Back to index"
            >
              <svg className="h-3.5 w-3.5" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M3 12l2-2m0 0l7-7 7 7M5 10v10a1 1 0 001 1h3m10-11l2 2m-2-2v10a1 1 0 01-1 1h-3m-6 0a1 1 0 001-1v-4a1 1 0 011-1h2a1 1 0 011 1v4a1 1 0 001 1m-6 0h6" />
              </svg>
              Home
            </button>
          </div>
          <div className="relative px-1 pb-3">
            <input
              type="search"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Search in documents…"
              className="w-full rounded-md border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs text-slate-700 outline-none transition focus:border-slate-400 focus:bg-white dark:border-slate-700 dark:bg-slate-800 dark:text-slate-300"
            />
            {searchQuery && (
              <button
                type="button"
                onClick={() => setSearchQuery('')}
                className="absolute end-2 top-1.5 text-xs text-slate-400 hover:text-slate-700"
                aria-label="Clear search"
              >
                ✕
              </button>
            )}
          </div>

          {searchQuery.trim() ? (
            <div className="px-1">
              <p className="px-2 pb-2 font-mono text-[10px] uppercase tracking-[0.22em] text-slate-500">
                {searching ? 'Searching…' : `${searchResults.length} result${searchResults.length === 1 ? '' : 's'}`}
              </p>
              <ul className="space-y-1">
                {searchResults.map((r) => (
                  <li key={r.id}>
                    <button
                      type="button"
                      onClick={() => selectDoc(r)}
                      className={`w-full rounded-md px-2 py-2 text-start transition ${
                        r.id === selected?.id
                          ? 'bg-slate-950 text-white dark:bg-slate-100 dark:text-slate-950'
                          : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                      }`}
                    >
                      <p className="truncate text-xs font-medium">
                        {r.relativePath ?? r.fileName}
                      </p>
                      <p className={`mt-0.5 line-clamp-2 text-[11px] ${
                        r.id === selected?.id ? 'text-slate-300 dark:text-slate-600' : 'text-slate-500 dark:text-slate-400'
                      }`}>
                        {r.snippet}
                      </p>
                      {r.matchCount > 1 && (
                        <p className={`mt-0.5 text-[10px] ${
                          r.id === selected?.id ? 'text-slate-400 dark:text-slate-600' : 'text-slate-400'
                        }`}>
                          {r.matchCount} matches
                        </p>
                      )}
                    </button>
                  </li>
                ))}
                {!searching && searchResults.length === 0 && (
                  <li className="px-2 py-4 text-center text-xs text-slate-400">
                    No matches
                  </li>
                )}
              </ul>
            </div>
          ) : (
            <>
              <p className="px-2 pb-2 font-mono text-[10px] uppercase tracking-[0.22em] text-slate-500">
                Contents
              </p>
              <ul className="space-y-0.5">
                {tree.children.map((child) => (
                  <TreeItem
                    key={child.fullPath}
                    node={child}
                    level={0}
                    activeId={selected?.id ?? null}
                    expanded={expanded}
                    onToggleFolder={toggleFolder}
                    onSelectDoc={selectDoc}
                  />
                ))}
              </ul>
            </>
          )}
        </aside>

        {/* Content */}
        <section className="max-h-[75vh] overflow-y-auto">
          {!selected && !loading && !error && (
            <div className="flex h-full items-center justify-center p-12">
              <p className="text-sm text-slate-500">Select a document from the tree</p>
            </div>
          )}

          {loading && !selected && (
            <div className="flex h-full items-center justify-center p-12">
              <p className="text-sm text-slate-500">Loading…</p>
            </div>
          )}

          {error && (
            <div className="p-6">
              <div className="rounded-lg border border-red-200 bg-red-50 px-4 py-3 text-sm text-red-700">
                {error}
              </div>
            </div>
          )}

          {selected && (
            <>
              <header className="sticky top-0 z-10 flex items-start justify-between gap-4 border-b border-slate-100 bg-white/95 px-6 py-3 backdrop-blur dark:border-slate-800 dark:bg-slate-900/95">
                <div className="min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    {history.length > 0 && (
                      <button
                        type="button"
                        onClick={goBack}
                        className="rounded-full p-1 text-slate-500 transition hover:bg-slate-100 dark:hover:bg-slate-800"
                        title="Back"
                        aria-label="Back"
                      >
                        <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                          <path strokeLinecap="round" strokeLinejoin="round" d="M15 19l-7-7 7-7" />
                        </svg>
                      </button>
                    )}
                    <p className="truncate font-mono text-xs text-slate-400">
                      {selected.relativePath ?? selected.fileName}
                    </p>
                  </div>
                </div>
                <div className="flex shrink-0 items-center gap-2">
                  <span className="text-xs text-slate-400">
                    {LOCALE_LABELS[selected.locale] ?? selected.locale.toUpperCase()} · {formatFileSize(selected.fileSize)}
                  </span>
                </div>
              </header>

              <div className="px-6 py-6">
                {loading && <p className="text-sm text-slate-400">Loading…</p>}

                {!loading && selected.processingStatus === 'failed' && (
                  <div className="mb-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700">
                    Extraction failed: {selected.errorMessage ?? 'unknown error'}
                  </div>
                )}
                {!loading && selected.processingStatus === 'unsupported' && (
                  <div className="mb-4 rounded-lg border border-amber-200 bg-amber-50 px-4 py-2.5 text-sm text-amber-700">
                    Content preview is not available for this file format. Ask an admin to download the original file from Settings → Wiki.
                  </div>
                )}

                {!loading && selected.textContent && isMarkdown && (
                  <article className="wiki-prose">
                    <ReactMarkdown
                      remarkPlugins={[remarkGfm]}
                      components={{
                        a: ({ href, children, ...props }) => {
                          const target = href ?? '';
                          if (isExternalLink(target)) {
                            return (
                              <a href={target} target="_blank" rel="noopener noreferrer" className="text-blue-600 underline hover:text-blue-800">
                                {children}
                              </a>
                            );
                          }
                          const doc = findDocForLink(
                            target,
                            selected.relativePath,
                            byRelativePath,
                            byFileName,
                          );
                          if (doc) {
                            return (
                              <a
                                href="#"
                                onClick={(e) => {
                                  e.preventDefault();
                                  handleInternalLink(target, selected.relativePath);
                                }}
                                className="text-blue-600 underline hover:text-blue-800"
                                {...props}
                              >
                                {children}
                              </a>
                            );
                          }
                          return (
                            <span className="text-slate-500 line-through" title={`Link target not found: ${target}`}>
                              {children}
                            </span>
                          );
                        },
                      }}
                    >
                      {selected.textContent}
                    </ReactMarkdown>
                  </article>
                )}

                {!loading && selected.textContent && !isMarkdown && (
                  <pre className="whitespace-pre-wrap break-words font-sans text-sm leading-6 text-slate-700 dark:text-slate-300">
                    {selected.textContent}
                  </pre>
                )}

                {!loading && !selected.textContent &&
                  selected.processingStatus !== 'failed' &&
                  selected.processingStatus !== 'unsupported' && (
                    <p className="text-sm text-slate-500">No text content extracted.</p>
                  )}
              </div>
            </>
          )}
        </section>
      </div>
    </div>
  );
}

