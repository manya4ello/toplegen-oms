'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';

const ACTIVITY_TYPES = [
  { value: 'call', label: 'Call' },
  { value: 'meeting', label: 'Meeting' },
  { value: 'email', label: 'Email' },
  { value: 'note', label: 'Note' },
  { value: 'agreement', label: 'Agreement' },
  { value: 'follow_up', label: 'Follow-up' },
];

const ACTIVITY_TYPE_LABEL: Record<string, string> = Object.fromEntries(
  ACTIVITY_TYPES.map(({ value, label }) => [value, label]),
);

interface Attachment {
  id: string;
  fileName: string;
  fileSize: number;
  mimeType: string;
}

interface Activity {
  id: string;
  date: string;
  type: string;
  title: string;
  body: string | null;
  createdBy: string;
  attachments?: Attachment[];
}

export function ActivityCard({
  activity,
  companyId,
  currentUserName,
}: {
  activity: Activity;
  companyId: string;
  currentUserName: string;
}) {
  const router = useRouter();
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState(false);
  const [form, setForm] = useState({
    date: activity.date.slice(0, 10),
    type: activity.type,
    title: activity.title,
    body: activity.body ?? '',
  });
  const [isPending, setIsPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isAuthor = activity.createdBy === currentUserName;
  const [uploading, setUploading] = useState(false);

  async function handleUpload(file: File) {
    setUploading(true);
    const formData = new FormData();
    formData.append('file', file);
    await fetch(`/api/companies/${companyId}/activities/${activity.id}/attachments`, {
      method: 'POST',
      body: formData,
    });
    setUploading(false);
    router.refresh();
  }

  async function handleSave() {
    if (!form.title.trim()) {
      setError('Title is required');
      return;
    }
    setIsPending(true);
    setError(null);
    const res = await fetch(`/api/companies/${companyId}/activities/${activity.id}`, {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ date: form.date, type: form.type, title: form.title.trim(), body: form.body.trim() || undefined }),
    });
    const data = (await res.json().catch(() => null)) as { message?: string } | null;
    setIsPending(false);
    if (!res.ok) {
      setError(data?.message ?? 'Failed to update');
      return;
    }
    setEditing(false);
    router.refresh();
  }

  async function handleDelete() {
    if (!confirm(`Delete activity "${activity.title}"?`)) return;
    setIsPending(true);
    const res = await fetch(`/api/companies/${companyId}/activities/${activity.id}`, { method: 'DELETE' });
    setIsPending(false);
    if (!res.ok) {
      const data = (await res.json().catch(() => null)) as { message?: string } | null;
      alert(data?.message ?? 'Failed to delete');
      return;
    }
    router.refresh();
  }

  if (editing) {
    return (
      <li className="min-w-0 max-w-full overflow-hidden rounded-lg border border-slate-200 bg-white px-4 py-4">
        <div className="grid gap-2 sm:grid-cols-[1fr_auto_2fr]">
          <input
            type="date"
            value={form.date}
            onChange={(e) => setForm((c) => ({ ...c, date: e.target.value }))}
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
          />
          <select
            value={form.type}
            onChange={(e) => setForm((c) => ({ ...c, type: e.target.value }))}
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
          >
            {ACTIVITY_TYPES.map((t) => (
              <option key={t.value} value={t.value}>{t.label}</option>
            ))}
          </select>
          <input
            value={form.title}
            onChange={(e) => setForm((c) => ({ ...c, title: e.target.value }))}
            placeholder="Title"
            className="rounded-lg border border-slate-200 px-3 py-2 text-sm"
          />
        </div>
        <textarea
          value={form.body}
          onChange={(e) => setForm((c) => ({ ...c, body: e.target.value }))}
          placeholder="Notes (optional)"
          rows={3}
          className="mt-2 w-full min-w-0 resize-none rounded-lg border border-slate-200 px-3 py-2 text-sm [overflow-wrap:anywhere]"
        />
        {error && <p className="mt-1 text-xs text-red-600">{error}</p>}
        <div className="mt-2 flex gap-2">
          <button
            onClick={handleSave}
            disabled={isPending}
            className="rounded-full bg-slate-950 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
          >
            {isPending ? 'Saving…' : 'Save'}
          </button>
          <button
            onClick={() => { setEditing(false); setError(null); }}
            className="rounded-full border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-600"
          >
            Cancel
          </button>
        </div>
      </li>
    );
  }

  return (
    <li className="min-w-0 max-w-full overflow-hidden rounded-lg border border-slate-100 bg-slate-50 px-4 py-3">
      <div className="flex min-w-0 items-start gap-4">
        <div className="mt-1 flex-none">
          <span className="block h-2 w-2 rounded-full bg-slate-400" />
        </div>
        <div className="min-w-0 flex-1">
          <div className="flex min-w-0 flex-wrap items-center gap-2">
            <span className="text-xs text-slate-500">
              {new Date(activity.date).toLocaleDateString('en-GB')}
            </span>
            <span className="rounded-full bg-slate-200 px-2 py-0.5 text-xs font-medium text-slate-700">
              {ACTIVITY_TYPE_LABEL[activity.type] ?? activity.type}
            </span>
            <button
              onClick={() => setExpanded((v) => !v)}
              className="min-w-0 max-w-full break-words text-start text-sm font-medium text-slate-950 hover:underline [overflow-wrap:anywhere]"
            >
              {activity.title}
            </button>
          </div>
          {(expanded || !activity.body) && activity.body ? (
            <p className="mt-1 max-w-full whitespace-pre-wrap break-words text-sm text-slate-600 [overflow-wrap:anywhere]">{activity.body}</p>
          ) : null}
          {!expanded && activity.body ? (
            <p className="mt-1 block max-w-full overflow-hidden text-ellipsis whitespace-nowrap text-sm text-slate-400">{activity.body}</p>
          ) : null}
          {activity.attachments && activity.attachments.length > 0 && (
            <div className="mt-2 flex flex-wrap gap-2">
              {activity.attachments.map((att) => (
                <a
                  key={att.id}
                  href={`/api/companies/${companyId}/activities/${activity.id}/attachments/${att.id}/download`}
                  className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2 py-1 text-xs text-slate-600 hover:border-slate-400 hover:text-slate-900"
                >
                  <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
                  <span className="truncate">{att.fileName}</span>
                  <span className="text-slate-400">({Math.round(att.fileSize / 1024)}KB)</span>
                </a>
              ))}
            </div>
          )}
          {isAuthor && (
            <label className="mt-1 inline-flex cursor-pointer items-center gap-1 text-xs text-slate-400 hover:text-slate-600">
              <svg className="h-3 w-3" fill="none" viewBox="0 0 24 24" stroke="currentColor" strokeWidth={2}><path strokeLinecap="round" strokeLinejoin="round" d="M15.172 7l-6.586 6.586a2 2 0 102.828 2.828l6.414-6.586a4 4 0 00-5.656-5.656l-6.415 6.585a6 6 0 108.486 8.486L20.5 13" /></svg>
              {uploading ? 'Uploading…' : 'Attach file'}
              <input type="file" className="hidden" onChange={(e) => { const f = e.target.files?.[0]; if (f) handleUpload(f); }} disabled={uploading} />
            </label>
          )}
          <div className="mt-1 flex items-center gap-3">
            <p className="text-xs text-slate-400">{activity.createdBy}</p>
            {isAuthor && (
              <>
                <button
                  onClick={() => setEditing(true)}
                  className="text-xs text-slate-400 underline hover:text-slate-700"
                >
                  Edit
                </button>
                <button
                  onClick={handleDelete}
                  disabled={isPending}
                  className="text-xs text-red-400 underline hover:text-red-700 disabled:opacity-50"
                >
                  Delete
                </button>
              </>
            )}
          </div>
        </div>
      </div>
    </li>
  );
}
