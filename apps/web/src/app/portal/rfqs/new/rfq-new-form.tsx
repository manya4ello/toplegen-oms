'use client';

import { AutocompleteSelect } from '@/components/autocomplete-select';
import { useRouter } from 'next/navigation';
import { useLocale } from '@/components/providers';
import { requestQuantityCopy } from '@/lib/request-quantity';
import { FormEvent, useEffect, useRef, useState } from 'react';

interface RfqLine {
  requestedText: string;
  quantity: string;
  uomCode: string;
}

const MAX_FILE_BYTES = 25 * 1024 * 1024; // mirror the API limit
const ACCEPT =
  '.xlsx,.xls,.csv,.pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.dwg,image/*';

function formatSize(bytes: number): string {
  if (bytes >= 1024 * 1024) return `${(bytes / 1024 / 1024).toFixed(1)} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

export function RfqNewForm({ draftScope, units }: { draftScope: string; units: string[] | null }) {
  const router = useRouter();
  const { locale } = useLocale();
  const unitCopy = {
    en: { label: 'Unit', empty: 'No units available', unavailable: 'Unit directory unavailable' },
    he: { label: 'יחידה', empty: 'אין יחידות זמינות', unavailable: 'מדריך היחידות אינו זמין' },
    ru: { label: 'Единица', empty: 'Нет доступных единиц', unavailable: 'Справочник единиц недоступен' },
  }[locale];
  const initialUnit = units?.includes('pcs') ? 'pcs' : units?.[0] ?? '';
  const quantityCopy = requestQuantityCopy[locale];
  const draftKey = `toplegen:portal-rfq-draft:v1:${draftScope}`;
  const fileInputRef = useRef<HTMLInputElement>(null);
  const submissionIdRef = useRef<string | null>(null);
  const [lines, setLines] = useState<RfqLine[]>([
    { requestedText: '', quantity: '', uomCode: initialUnit },
  ]);
  const [desiredDate, setDesiredDate] = useState('');
  const [notes, setNotes] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const [dragOver, setDragOver] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isPending, setIsPending] = useState(false);
  const [draftLoaded, setDraftLoaded] = useState(false);
  // Set once the RFQ has been created, so a partial attachment failure does not
  // tempt the user into re-submitting (which would create a duplicate RFQ).
  const [submittedId, setSubmittedId] = useState<string | null>(null);

  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(draftKey) ?? 'null') as {
        lines?: RfqLine[];
        desiredDate?: string;
        notes?: string;
        submissionId?: string;
      } | null;
      if (saved?.lines?.length) setLines(saved.lines);
      if (saved?.desiredDate) setDesiredDate(saved.desiredDate);
      if (saved?.notes) setNotes(saved.notes);
      if (saved?.submissionId) submissionIdRef.current = saved.submissionId;
    } catch {
      localStorage.removeItem(draftKey);
    } finally {
      setDraftLoaded(true);
    }
  }, [draftKey]);

  useEffect(() => {
    if (!draftLoaded) return;
    const submissionId =
      submissionIdRef.current ?? (submissionIdRef.current = crypto.randomUUID());
    localStorage.setItem(
      draftKey,
      JSON.stringify({ lines, desiredDate, notes, submissionId }),
    );
  }, [draftKey, draftLoaded, lines, desiredDate, notes]);

  function addLine() {
    setLines((prev) => [...prev, { requestedText: '', quantity: '', uomCode: initialUnit }]);
  }

  function removeLine(index: number) {
    setLines((prev) => prev.filter((_, i) => i !== index));
  }

  function updateLine(index: number, field: keyof RfqLine, value: string) {
    setLines((prev) =>
      prev.map((line, i) => (i === index ? { ...line, [field]: value } : line)),
    );
  }

  function addFiles(list: FileList | null) {
    if (!list || list.length === 0) return;
    const incoming = Array.from(list);
    const tooBig = incoming.filter((f) => f.size > MAX_FILE_BYTES);
    if (tooBig.length > 0) {
      setError(`These files exceed 25 MB and were skipped: ${tooBig.map((f) => f.name).join(', ')}`);
    } else {
      setError(null);
    }
    const ok = incoming.filter((f) => f.size > 0 && f.size <= MAX_FILE_BYTES);
    setFiles((prev) => [...prev, ...ok]);
  }

  function removeFile(index: number) {
    setFiles((prev) => prev.filter((_, i) => i !== index));
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (lines.some(line => !line.uomCode)) { setError(units ? unitCopy.empty : unitCopy.unavailable); return; }
    setIsPending(true);
    setError(null);

    const payload = {
      lines: lines.map((line) => ({
        requestedText: line.requestedText,
        // Keep absence distinct from an explicit zero/invalid value. The API
        // owns defaulting and validation; do not invent demand in the browser.
        quantity: line.quantity.trim() ? line.quantity : null,
        uomCode: line.uomCode,
      })),
      desiredDate: desiredDate || undefined,
      notes: notes || undefined,
    };
    submissionIdRef.current ??= crypto.randomUUID();

    try {
      const response = await fetch('/api/portal/rfqs', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': submissionIdRef.current,
        },
        body: JSON.stringify(payload),
      });

      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { message?: string } | null;
        setError(body?.message ?? 'Failed to submit request');
        return;
      }

      const created = (await response.json().catch(() => null)) as { id?: string } | null;
      const rfqId = created?.id;

    // Attach files after the RFQ exists. Best-effort + sequential: the request is
    // already submitted, so a failed upload must not roll it back or block the
    // customer — we surface which files failed and let them continue.
      const failed: string[] = [];
      if (rfqId && files.length > 0) {
        for (const file of files) {
          try {
            const fd = new FormData();
            fd.append('file', file);
            const up = await fetch(`/api/portal/rfqs/${rfqId}/attachments`, {
              method: 'POST',
              body: fd,
            });
            if (!up.ok) failed.push(file.name);
          } catch {
            failed.push(file.name);
          }
        }
      }

      localStorage.removeItem(draftKey);
      if (failed.length > 0) {
        setSubmittedId(rfqId ?? '');
        setError(
          `Your request was submitted, but these files couldn't be attached: ${failed.join(', ')}. Your supplier already has the request — you can continue.`,
        );
        return;
      }

      router.push('/portal/rfqs');
      router.refresh();
    } catch {
      setError(
        'The network result is uncertain. Your draft and submission key were kept; retry to safely recover the same request.',
      );
    } finally {
      setIsPending(false);
    }
  }

  return (
    <form className="space-y-6" onSubmit={handleSubmit}>
      <div className="space-y-3">
        <div className="flex items-center justify-between">
          <p className="text-sm font-medium text-slate-700">Items</p>
          <button
            type="button"
            onClick={addLine}
            className="text-sm text-blue-600 hover:underline"
          >
            + Add item
          </button>
        </div>

        {lines.map((line, index) => (
          <div
            key={index}
            className="rounded-lg border border-slate-200 bg-slate-50 p-4 space-y-3"
          >
            <div className="flex items-center justify-between">
              <p className="text-xs font-medium text-slate-500">Item {index + 1}</p>
              {lines.length > 1 && (
                <button
                  type="button"
                  onClick={() => removeLine(index)}
                  className="text-xs text-red-500 hover:underline"
                >
                  Remove
                </button>
              )}
            </div>
            <label className="grid gap-1 text-sm">
              <span className="text-xs text-slate-500">Description *</span>
              <input
                required
                value={line.requestedText}
                onChange={(e) => updateLine(index, 'requestedText', e.target.value)}
                placeholder="Product name or description"
                className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500"
              />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="grid gap-1 text-sm">
                <span className="text-xs text-slate-500">{quantityCopy.label}</span>
                <input
                  type="number"
                  min="0.0001"
                  max="1000000000"
                  step="0.0001"
                  placeholder={quantityCopy.optional}
                  value={line.quantity}
                  onChange={(e) => updateLine(index, 'quantity', e.target.value)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm outline-none focus:border-blue-500"
                />
              </label>
              <label className="grid gap-1 text-sm">
                <span className="text-xs text-slate-500">{unitCopy.label}</span>
                <AutocompleteSelect value={line.uomCode} textValue={line.uomCode} placeholder={unitCopy.label}
                  options={(units ?? []).map(value => ({ value, label: value }))} required
                  typeToSearchLabel={units ? unitCopy.empty : unitCopy.unavailable}
                  onChange={value => updateLine(index, 'uomCode', value)} />
              </label>
            </div>
          </div>
        ))}
      </div>

      <label className="grid gap-2 text-sm">
        <span className="font-medium text-slate-700">Desired delivery date</span>
        <input
          type="date"
          value={desiredDate}
          onChange={(e) => setDesiredDate(e.target.value)}
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm outline-none focus:border-blue-500"
        />
      </label>

      <label className="grid gap-2 text-sm">
        <span className="font-medium text-slate-700">Notes</span>
        <textarea
          value={notes}
          onChange={(e) => setNotes(e.target.value)}
          rows={3}
          placeholder="Additional information..."
          className="rounded-lg border border-slate-300 bg-white px-4 py-3 text-sm outline-none focus:border-blue-500"
        />
      </label>

      {/* Attachments */}
      <div className="grid gap-2 text-sm">
        <span className="font-medium text-slate-700">Attachments</span>
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragOver(true);
          }}
          onDragLeave={() => setDragOver(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragOver(false);
            addFiles(e.dataTransfer.files);
          }}
          onClick={() => fileInputRef.current?.click()}
          className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border-2 border-dashed px-4 py-6 text-center transition ${
            dragOver ? 'border-blue-500 bg-blue-50' : 'border-slate-300 bg-slate-50'
          }`}
        >
          <span className="text-sm font-medium text-slate-700">
            Drag &amp; drop files here, or click to choose
          </span>
          <span className="text-xs text-slate-500">
            Spec (xlsx/csv), drawing (pdf/dwg), photo (png/jpg) — up to 25 MB each
          </span>
        </div>
        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept={ACCEPT}
          className="hidden"
          onChange={(e) => {
            addFiles(e.target.files);
            e.target.value = '';
          }}
        />

        {files.length > 0 && (
          <ul className="grid gap-2">
            {files.map((file, index) => (
              <li
                key={`${file.name}-${index}`}
                className="flex items-center justify-between gap-3 rounded-lg border border-slate-200 bg-white px-3 py-2"
              >
                <span className="min-w-0 flex-1 truncate text-sm text-slate-700" title={file.name}>
                  {file.name}
                </span>
                <span className="shrink-0 text-xs text-slate-400">{formatSize(file.size)}</span>
                <button
                  type="button"
                  onClick={() => removeFile(index)}
                  className="shrink-0 text-xs text-red-500 hover:underline"
                >
                  Remove
                </button>
              </li>
            ))}
          </ul>
        )}
      </div>

      {error ? <p className="text-sm text-red-600">{error}</p> : null}

      {submittedId !== null ? (
        <button
          type="button"
          onClick={() => {
            router.push('/portal/rfqs');
            router.refresh();
          }}
          className="w-full rounded-lg bg-blue-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-blue-700"
        >
          Go to my requests
        </button>
      ) : (
        <button
          type="submit"
          disabled={isPending}
          className="w-full rounded-lg bg-blue-600 px-4 py-3 text-sm font-medium text-white transition hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-60"
        >
          {isPending ? 'Submitting...' : 'Submit request'}
        </button>
      )}
    </form>
  );
}
