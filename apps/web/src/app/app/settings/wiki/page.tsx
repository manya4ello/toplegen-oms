'use client';

import { useCallback, useEffect, useRef, useState } from 'react';

interface WikiDocument {
  id: string;
  locale: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
  processingStatus: string;
  errorMessage: string | null;
  uploadedBy: string;
  uploadedAt: string;
}

interface WikiLocale {
  locale: string;
  documentCount: number;
  indexedCount: number;
  pendingCount: number;
  failedCount: number;
  lastUpdated: string | null;
}

const ALLOWED_EXTENSIONS = ['.pdf', '.docx', '.xlsx', '.txt', '.md', '.doc', '.csv'];
const MAX_FILE_SIZE_MB = 50;
const MAX_FILE_SIZE = MAX_FILE_SIZE_MB * 1024 * 1024;

const LOCALE_NAMES: Record<string, string> = {
  en: 'English',
  ru: 'Русский',
  he: 'עברית',
};

function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function getFileExtension(name: string): string {
  const idx = name.lastIndexOf('.');
  return idx >= 0 ? name.slice(idx).toLowerCase() : '';
}

function StatusBadge({ status, error }: { status: string; error: string | null }) {
  const styles: Record<string, string> = {
    indexed: 'bg-emerald-50 text-emerald-700 border-emerald-200',
    pending: 'bg-slate-50 text-slate-600 border-slate-200',
    processing: 'bg-blue-50 text-blue-700 border-blue-200',
    failed: 'bg-red-50 text-red-700 border-red-200',
    unsupported: 'bg-amber-50 text-amber-700 border-amber-200',
  };
  const labels: Record<string, string> = {
    indexed: 'Indexed',
    pending: 'Pending',
    processing: 'Processing',
    failed: 'Failed',
    unsupported: 'Stored (no text)',
  };
  const cls = styles[status] ?? styles.pending;
  return (
    <span
      className={`rounded-full border px-2 py-0.5 text-[10px] font-medium ${cls}`}
      title={error ?? undefined}
    >
      {labels[status] ?? status}
    </span>
  );
}

export default function WikiSettingsPage() {
  const [documents, setDocuments] = useState<WikiDocument[]>([]);
  const [locales, setLocales] = useState<WikiLocale[]>([]);
  const [selectedLocale, setSelectedLocale] = useState('en');
  const [uploading, setUploading] = useState(false);
  const [uploadProgress, setUploadProgress] = useState<{ current: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [wizardStep, setWizardStep] = useState<'intro' | 'language' | 'upload' | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const folderInputRef = useRef<HTMLInputElement>(null);

  const loadData = useCallback(async () => {
    try {
      const [locsRes, docsRes] = await Promise.all([
        fetch('/api/proxy/wiki/locales', { credentials: 'include' }),
        fetch('/api/proxy/wiki/documents', { credentials: 'include' }),
      ]);
      if (locsRes.ok) setLocales(await locsRes.json() as WikiLocale[]);
      if (docsRes.ok) setDocuments(await docsRes.json() as WikiDocument[]);
    } catch {
      setError('Failed to load wiki data');
    }
  }, []);

  useEffect(() => { loadData(); }, [loadData]);

  // If first-time (no locales, no documents), show wizard by default
  useEffect(() => {
    if (locales.length === 0 && documents.length === 0 && wizardStep === null) {
      setWizardStep('intro');
    }
  }, [locales.length, documents.length, wizardStep]);

  const validateFile = (file: File): string | null => {
    const ext = getFileExtension(file.name);
    if (!ALLOWED_EXTENSIONS.includes(ext)) {
      return `Unsupported format: ${ext || '(no extension)'}. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}`;
    }
    if (file.size > MAX_FILE_SIZE) {
      return `File too large: ${formatBytes(file.size)}. Maximum: ${MAX_FILE_SIZE_MB} MB`;
    }
    if (file.size === 0) {
      return 'File is empty';
    }
    return null;
  };

  const uploadFiles = async (files: FileList | File[]) => {
    setError(null);
    setSuccess(null);
    const fileArr = Array.from(files);
    if (fileArr.length === 0) return;

    for (const file of fileArr) {
      const err = validateFile(file);
      if (err) { setError(err); return; }
    }

    setUploading(true);
    setUploadProgress({ current: 0, total: fileArr.length });
    let uploaded = 0;

    for (let i = 0; i < fileArr.length; i++) {
      const file = fileArr[i]!;
      setUploadProgress({ current: i + 1, total: fileArr.length });
      try {
        const formData = new FormData();
        formData.append('file', file);
        formData.append('locale', selectedLocale);
        // Preserve folder structure if the file came from a dropped folder or
        // <input webkitdirectory>. relativePath falls back to plain file name.
        // Extra field (file as { relativePath?: string }) is set by handleDrop
        // when reading FileSystemEntry.
        const relPath =
          (file as { relativePath?: string }).relativePath ||
          file.webkitRelativePath ||
          file.name;
        formData.append('relativePath', relPath);

        const res = await fetch('/api/proxy/wiki/upload', {
          method: 'POST',
          credentials: 'include',
          body: formData,
        });
        if (!res.ok) {
          const data = await res.json().catch(() => null) as { message?: string } | null;
          setError(data?.message ?? `Failed to upload ${file.name}`);
          break;
        }
        uploaded++;
      } catch {
        setError(`Network error uploading ${file.name}`);
        break;
      }
    }

    if (uploaded > 0) {
      setSuccess(`${uploaded} document${uploaded > 1 ? 's' : ''} uploaded and processed`);
      setWizardStep(null);
      await loadData();
    }
    setUploading(false);
    setUploadProgress(null);
  };

  const handleDelete = async (id: string, fileName: string) => {
    if (!confirm(`Delete "${fileName}"?`)) return;
    setError(null);
    const res = await fetch(`/api/proxy/wiki/documents/${id}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (res.ok) {
      setDocuments((prev) => prev.filter((d) => d.id !== id));
      setSuccess('Document deleted');
      await loadData();
    } else {
      setError('Failed to delete document');
    }
  };

  const handleDeleteLocale = async (locale: string, count: number) => {
    if (!confirm(`Delete all ${count} document${count !== 1 ? 's' : ''} for ${LOCALE_NAMES[locale] ?? locale.toUpperCase()}? This cannot be undone.`)) return;
    setError(null);
    const res = await fetch(`/api/proxy/wiki/locales/${encodeURIComponent(locale)}`, {
      method: 'DELETE',
      credentials: 'include',
    });
    if (res.ok) {
      const data = await res.json() as { deletedCount?: number };
      setSuccess(`Deleted ${data.deletedCount ?? count} documents`);
      await loadData();
    } else {
      setError('Failed to delete language collection');
    }
  };

  const handleDrop = async (e: React.DragEvent) => {
    e.preventDefault();
    setDragOver(false);

    const items = e.dataTransfer.items;
    if (items?.length) {
      const allFiles: File[] = [];

      const readEntry = (entry: FileSystemEntry): Promise<File[]> => {
        return new Promise((resolve) => {
          if (entry.isFile) {
            (entry as FileSystemFileEntry).file(
              (f) => {
                // entry.fullPath is like "/folder/sub/file.md" — strip leading "/"
                const relPath = entry.fullPath.replace(/^\/+/, '');
                (f as unknown as { relativePath?: string }).relativePath = relPath || f.name;
                resolve([f]);
              },
              () => resolve([]),
            );
          } else if (entry.isDirectory) {
            const reader = (entry as FileSystemDirectoryEntry).createReader();
            const entries: FileSystemEntry[] = [];
            const readBatch = () => {
              reader.readEntries(
                (batch) => {
                  if (batch.length === 0) {
                    Promise.all(entries.map(readEntry)).then((results) =>
                      resolve(results.flat()),
                    );
                  } else {
                    entries.push(...batch);
                    readBatch();
                  }
                },
                () => resolve([]),
              );
            };
            readBatch();
          } else {
            resolve([]);
          }
        });
      };

      for (let i = 0; i < items.length; i++) {
        const entry = items[i]?.webkitGetAsEntry?.();
        if (entry) {
          allFiles.push(...(await readEntry(entry)));
        }
      }

      const validFiles = allFiles.filter((f) => {
        if (f.name.startsWith('.')) return false;
        const ext = getFileExtension(f.name);
        return ALLOWED_EXTENSIONS.includes(ext);
      });

      if (validFiles.length === 0 && allFiles.length > 0) {
        setError(`No supported files found. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}`);
        return;
      }

      if (validFiles.length > 0) {
        uploadFiles(validFiles);
        return;
      }
    }

    if (e.dataTransfer.files.length > 0) {
      uploadFiles(e.dataTransfer.files);
    }
  };

  const renderWizard = () => {
    if (wizardStep === 'intro') {
      return (
        <div className="rounded-lg border border-violet-200 bg-violet-50/60 p-8 shadow-sm dark:border-violet-900 dark:bg-violet-950/20">
          <div className="flex items-start gap-4">
            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-violet-100 dark:bg-violet-900/40">
              <svg className="h-5 w-5 text-violet-700 dark:text-violet-300" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}>
                <path strokeLinecap="round" strokeLinejoin="round" d="M9.663 17h4.673M12 3v1m6.364 1.636l-.707.707M21 12h-1M4 12H3m3.343-5.657l-.707-.707m2.828 9.9a5 5 0 117.072 0l-.548.547A3.374 3.374 0 0014 18.469V19a2 2 0 11-4 0v-.531c0-.895-.356-1.754-.988-2.386l-.548-.547z" />
              </svg>
            </div>
            <div className="flex-1">
              <h2 className="text-lg font-semibold">Set up your company wiki</h2>
              <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
                The wiki is your company&apos;s knowledge base for the AI agent. Upload product sheets,
                procedures, supplier catalogs — anything your team or customers ask about. The agent
                will search the wiki to answer questions.
              </p>
              <ol className="mt-4 grid gap-2 text-sm text-slate-700 dark:text-slate-300">
                <li className="flex gap-2"><span className="font-mono text-violet-700 dark:text-violet-400">1.</span> Choose the primary language of your documents</li>
                <li className="flex gap-2"><span className="font-mono text-violet-700 dark:text-violet-400">2.</span> Upload files (PDF, DOCX, TXT, MD, CSV) — text is extracted automatically</li>
                <li className="flex gap-2"><span className="font-mono text-violet-700 dark:text-violet-400">3.</span> Done — the AI agent can now find answers in your wiki</li>
              </ol>
              <div className="mt-6 flex gap-3">
                <button
                  type="button"
                  onClick={() => setWizardStep('language')}
                  className="rounded-full bg-violet-700 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-violet-800"
                >
                  Get started
                </button>
                <button
                  type="button"
                  onClick={() => setWizardStep(null)}
                  className="rounded-full px-4 py-2.5 text-sm text-slate-500 transition hover:text-slate-900 dark:hover:text-slate-100"
                >
                  Skip
                </button>
              </div>
            </div>
          </div>
        </div>
      );
    }

    if (wizardStep === 'language') {
      return (
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Step 1 of 2</p>
          <h2 className="mt-2 text-lg font-semibold">Choose the language of your first documents</h2>
          <p className="mt-1 text-sm text-text-3">
            Pick the language most of the documents you&apos;re about to upload are written in. You can
            add other languages later.
          </p>
          <div className="mt-4 flex flex-wrap gap-2">
            {(['en', 'ru', 'he'] as const).map((loc) => (
              <button
                key={loc}
                type="button"
                onClick={() => setSelectedLocale(loc)}
                className={`rounded-full border px-4 py-2 text-sm font-medium transition ${
                  selectedLocale === loc
                    ? 'border-violet-700 bg-violet-50 text-violet-800 dark:border-violet-400 dark:bg-violet-900/30 dark:text-violet-200'
                    : 'border-slate-300 text-slate-600 hover:border-slate-500 dark:border-slate-700 dark:text-slate-400'
                }`}
              >
                {LOCALE_NAMES[loc]}
              </button>
            ))}
          </div>
          <div className="mt-6 flex gap-3">
            <button
              type="button"
              onClick={() => setWizardStep('upload')}
              className="rounded-full bg-violet-700 px-5 py-2.5 text-sm font-medium text-white transition hover:bg-violet-800"
            >
              Next
            </button>
            <button
              type="button"
              onClick={() => setWizardStep('intro')}
              className="rounded-full px-4 py-2.5 text-sm text-slate-500 transition hover:text-slate-900 dark:hover:text-slate-100"
            >
              Back
            </button>
          </div>
        </div>
      );
    }

    if (wizardStep === 'upload') {
      return (
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Step 2 of 2</p>
          <h2 className="mt-2 text-lg font-semibold">
            Upload your {LOCALE_NAMES[selectedLocale] ?? selectedLocale} wiki
          </h2>
          <p className="mt-1 text-sm text-text-3">
            Use the upload area below — drop a folder, pick files, or click &quot;Select folder&quot;. Folder
            structure and internal links are preserved. Text is extracted automatically from PDF,
            DOCX, TXT, MD, CSV.
          </p>
          <div className="mt-6 flex gap-3">
            <button
              type="button"
              onClick={() => setWizardStep(null)}
              className="rounded-full border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              Finish setup
            </button>
            <button
              type="button"
              onClick={() => setWizardStep('language')}
              className="rounded-full px-4 py-2.5 text-sm text-slate-500 transition hover:text-slate-900 dark:hover:text-slate-100"
            >
              Back
            </button>
          </div>
        </div>
      );
    }

    return null;
  };

  return (
    <main className="page-bg min-h-screen px-6 py-8 text-slate-950 dark:text-slate-100">
      <section className="mx-auto grid max-w-3xl gap-6">
        {/* Header */}
        <header className="rounded-lg card-surface border p-6 dark:border-slate-800 dark:bg-slate-900/85">
          <div className="flex items-start justify-between gap-4">
            <div>
              <p className="font-mono text-xs uppercase tracking-[0.22em] text-text-3">Settings</p>
              <h1 className="mt-2 text-3xl font-semibold tracking-[-0.04em]">Wiki / Knowledge Base</h1>
              <p className="mt-1 text-sm text-text-3">
                Upload documents to build your company knowledge base for the AI agent.
              </p>
            </div>
            {locales.length > 0 && wizardStep === null && (
              <button
                type="button"
                onClick={() => setWizardStep('intro')}
                className="shrink-0 rounded-full border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-600 transition hover:bg-slate-50 dark:border-slate-700 dark:text-slate-400 dark:hover:bg-slate-800"
              >
                How does this work?
              </button>
            )}
          </div>
        </header>

        {renderWizard()}

        {/* Rules & Requirements — hidden during intro/language wizard steps */}
        {wizardStep !== 'intro' && wizardStep !== 'language' && (
          <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="text-sm font-semibold text-slate-900 dark:text-slate-100">How it works</h2>
            <ul className="mt-3 grid gap-2 text-sm text-slate-600 dark:text-slate-400">
              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                <span>Build your wiki locally as a folder of files (markdown, PDF, DOCX, TXT, MD, CSV). Keep links between files relative.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                <span>To replace the wiki entirely: <strong>Delete all</strong> for the language, then upload the new folder.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                <span>To fix a single file: re-upload it under the same path — it will overwrite the old version.</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                <span>Allowed: <strong>PDF, DOCX, DOC, XLSX, CSV, TXT, MD</strong> &middot; up to {MAX_FILE_SIZE_MB} MB per file</span>
              </li>
              <li className="flex items-start gap-2">
                <span className="mt-0.5 inline-block h-1.5 w-1.5 shrink-0 rounded-full bg-slate-400" />
                <span>Text is extracted for PDF, DOCX, TXT, MD, CSV (searchable by content). DOC and XLSX are stored but not indexed yet.</span>
              </li>
            </ul>
          </div>
        )}

        {/* Upload area — shown in normal mode and on wizard step 'upload' */}
        {(wizardStep === null || wizardStep === 'upload') && (
        <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="mb-4 flex items-center gap-4">
            <label htmlFor="wiki-locale" className="text-sm font-medium text-slate-700 dark:text-slate-300">
              Document language:
            </label>
            <select
              id="wiki-locale"
              value={selectedLocale}
              onChange={(e) => setSelectedLocale(e.target.value)}
              className="rounded-full border border-slate-300 bg-slate-50 px-4 py-1.5 text-sm outline-none focus:border-slate-950 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
            >
              <option value="en">English</option>
              <option value="ru">Русский</option>
              <option value="he">עברית</option>
            </select>
          </div>

          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={handleDrop}
            className={`flex flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed px-6 py-10 transition ${
              dragOver
                ? 'border-violet-400 bg-violet-50 dark:border-violet-500 dark:bg-violet-900/20'
                : 'border-slate-300 dark:border-slate-700'
            }`}
          >
            <svg className="h-8 w-8 text-text-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.5}>
              <path strokeLinecap="round" strokeLinejoin="round" d="M12 16.5V9.75m0 0l3 3m-3-3l-3 3M6.75 19.5a4.5 4.5 0 01-1.41-8.775 5.25 5.25 0 0110.233-2.33 3 3 0 013.758 3.848A3.752 3.752 0 0118 19.5H6.75z" />
            </svg>
            <p className="text-sm text-slate-600 dark:text-slate-400">
              {uploading && uploadProgress
                ? `Uploading ${uploadProgress.current} of ${uploadProgress.total}…`
                : uploading
                ? 'Uploading…'
                : 'Drop files or folders here'}
            </p>
            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => fileInputRef.current?.click()}
                disabled={uploading}
                className="rounded-full border border-slate-300 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                Select files
              </button>
              <button
                type="button"
                onClick={() => folderInputRef.current?.click()}
                disabled={uploading}
                className="rounded-full border border-slate-300 bg-white px-4 py-1.5 text-xs font-medium text-slate-700 transition hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                Select folder
              </button>
            </div>
            <p className="text-xs text-text-3">
              {ALLOWED_EXTENSIONS.join(', ')} — up to {MAX_FILE_SIZE_MB} MB per file. Folder structure is preserved.
            </p>
          </div>

          <input
            ref={fileInputRef}
            type="file"
            multiple
            accept={ALLOWED_EXTENSIONS.join(',')}
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                uploadFiles(e.target.files);
                e.target.value = '';
              }
            }}
          />
          <input
            ref={folderInputRef}
            type="file"
            // @ts-expect-error webkitdirectory is non-standard but widely supported
            webkitdirectory=""
            directory=""
            multiple
            className="hidden"
            onChange={(e) => {
              if (e.target.files && e.target.files.length > 0) {
                // Filter to allowed extensions (folder contains everything)
                const filtered = Array.from(e.target.files).filter((f) => {
                  if (f.name.startsWith('.')) return false;
                  const ext = getFileExtension(f.name);
                  return ALLOWED_EXTENSIONS.includes(ext);
                });
                if (filtered.length > 0) uploadFiles(filtered);
                else setError(`No supported files found in folder. Allowed: ${ALLOWED_EXTENSIONS.join(', ')}`);
                e.target.value = '';
              }
            }}
          />

          {error && (
            <div className="mt-4 rounded-lg border border-red-200 bg-red-50 px-4 py-2.5 text-sm text-red-700 dark:border-red-800 dark:bg-red-900/20 dark:text-red-400">
              {error}
            </div>
          )}
          {success && (
            <div className="mt-4 rounded-lg border border-emerald-200 bg-emerald-50 px-4 py-2.5 text-sm text-emerald-700 dark:border-emerald-800 dark:bg-emerald-900/20 dark:text-emerald-400">
              {success}
            </div>
          )}
        </div>
        )}

        {/* Language summary with delete-collection buttons — normal mode only */}
        {wizardStep === null && locales.length > 0 && (
          <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-3 text-sm font-semibold text-slate-900 dark:text-slate-100">Languages</h2>
            <div className="grid gap-2">
              {locales.map((l) => (
                <div
                  key={l.locale}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 px-4 py-2.5 dark:border-slate-800"
                >
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                      {LOCALE_NAMES[l.locale] ?? l.locale.toUpperCase()}
                    </p>
                    <p className="text-xs text-text-3">
                      {l.documentCount} document{l.documentCount !== 1 ? 's' : ''} &middot;{' '}
                      <span className="text-emerald-600 dark:text-emerald-400">{l.indexedCount} indexed</span>
                      {l.pendingCount > 0 && <> &middot; <span className="text-blue-600 dark:text-blue-400">{l.pendingCount} pending</span></>}
                      {l.failedCount > 0 && <> &middot; <span className="text-red-600 dark:text-red-400">{l.failedCount} failed</span></>}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => handleDeleteLocale(l.locale, l.documentCount)}
                    className="shrink-0 rounded-full border border-red-200 px-3 py-1 text-xs font-medium text-red-700 transition hover:bg-red-50 dark:border-red-800 dark:text-red-400 dark:hover:bg-red-900/20"
                    title={`Delete all documents for ${l.locale.toUpperCase()}`}
                  >
                    Delete all
                  </button>
                </div>
              ))}
            </div>
          </div>
        )}

        {/* Document list — normal mode only */}
        {wizardStep === null && documents.length > 0 && (
          <div className="rounded-lg border border-slate-200 bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <h2 className="mb-4 text-sm font-semibold text-slate-900 dark:text-slate-100">
              Uploaded documents ({documents.length})
            </h2>
            <div className="grid gap-2">
              {documents.map((doc) => (
                <div
                  key={doc.id}
                  className="flex items-center justify-between gap-3 rounded-lg border border-slate-100 px-4 py-2.5 dark:border-slate-800"
                >
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate text-sm font-medium text-slate-800 dark:text-slate-200">
                        {doc.fileName}
                      </p>
                      <StatusBadge status={doc.processingStatus} error={doc.errorMessage} />
                    </div>
                    <p className="mt-0.5 text-xs text-text-3">
                      {doc.locale.toUpperCase()} &middot; {formatBytes(doc.fileSize)} &middot;{' '}
                      {doc.uploadedBy} &middot;{' '}
                      {new Date(doc.uploadedAt).toLocaleDateString()}
                    </p>
                    {doc.processingStatus === 'failed' && doc.errorMessage && (
                      <p className="mt-1 text-xs text-red-600 dark:text-red-400">
                        {doc.errorMessage}
                      </p>
                    )}
                  </div>
                  <div className="flex shrink-0 items-center gap-1">
                    <a
                      href={`/api/proxy/wiki/documents/${doc.id}/download`}
                      className="rounded-full p-1.5 text-slate-400 transition hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800 dark:hover:text-slate-200"
                      title="Download"
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M12 4v12m0 0l-4-4m4 4l4-4M4 20h16" />
                      </svg>
                    </a>
                    <button
                      type="button"
                      onClick={() => handleDelete(doc.id, doc.fileName)}
                      className="rounded-full p-1.5 text-text-3 transition hover:bg-tone-critical-bg hover:text-tone-critical-fg"
                      title="Delete"
                    >
                      <svg className="h-4 w-4" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={1.8}>
                        <path strokeLinecap="round" strokeLinejoin="round" d="M14.74 9l-.346 9m-4.788 0L9.26 9m9.968-3.21c.342.052.682.107 1.022.166m-1.022-.165L18.16 19.673a2.25 2.25 0 01-2.244 2.077H8.084a2.25 2.25 0 01-2.244-2.077L4.772 5.79m14.456 0a48.108 48.108 0 00-3.478-.397m-12 .562c.34-.059.68-.114 1.022-.165m0 0a48.11 48.11 0 013.478-.397m7.5 0v-.916c0-1.18-.91-2.164-2.09-2.201a51.964 51.964 0 00-3.32 0c-1.18.037-2.09 1.022-2.09 2.201v.916m7.5 0a48.667 48.667 0 00-7.5 0" />
                      </svg>
                    </button>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {documents.length === 0 && wizardStep === null && (
          <div className="rounded-lg border border-slate-200 bg-white p-8 text-center shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <p className="text-sm text-text-3">No documents uploaded yet. Use the area above to add your first documents.</p>
          </div>
        )}
      </section>
    </main>
  );
}
