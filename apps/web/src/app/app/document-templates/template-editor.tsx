'use client';

import { useState } from 'react';
import type { DocumentTemplateDetail } from '@/lib/domain';
import { ConfirmDialog } from '@/components/confirm-dialog';

interface Props {
  template: DocumentTemplateDetail;
}

export function TemplateEditor({ template: initial }: Props) {
  const [htmlContent, setHtmlContent] = useState(initial.htmlContent);
  const [name, setName] = useState(initial.name);
  const [saving, setSaving] = useState(false);
  const [resetting, setResetting] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [showResetConfirm, setShowResetConfirm] = useState(false);

  async function save() {
    setSaving(true);
    setError(null);
    setSaved(false);
    try {
      const res = await fetch(
        `/api/document-generation/templates/${initial.documentType}/${initial.language}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ name, htmlContent }),
        },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.message ?? 'Save failed');
        return;
      }
      setSaved(true);
    } catch {
      setError('Network error');
    } finally {
      setSaving(false);
    }
  }

  async function reset() {
    setResetting(true);
    setError(null);
    try {
      const res = await fetch(
        `/api/document-generation/templates/${initial.documentType}/${initial.language}/reset`,
        { method: 'DELETE' },
      );
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        setError(body.message ?? 'Reset failed');
        return;
      }
      const { template } = await res.json();
      setHtmlContent(template.htmlContent);
      setName(template.name);
      setSaved(false);
    } catch {
      setError('Network error');
    } finally {
      setResetting(false);
    }
  }

  return (
    <div className="grid gap-4">
      <ConfirmDialog
        open={showResetConfirm}
        variant="danger"
        title="Reset to built-in default?"
        body="Your custom template will be permanently deleted. The built-in default will be used instead."
        confirmLabel="Reset"
        cancelLabel="Cancel"
        onConfirm={() => { setShowResetConfirm(false); void reset(); }}
        onCancel={() => setShowResetConfirm(false)}
      />
      <div className="flex items-center gap-3">
        <input
          type="text"
          value={name}
          onChange={(e) => setName(e.target.value)}
          className="flex-1 rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm text-slate-950 outline-none focus:border-indigo-400 focus:ring-2 focus:ring-indigo-100"
          placeholder="Template name"
        />
        <button
          type="button"
          onClick={save}
          disabled={saving || resetting}
          className="rounded-full bg-indigo-600 px-4 py-2 text-sm font-medium text-white transition hover:bg-indigo-700 disabled:opacity-50"
        >
          {saving ? 'Saving…' : 'Save'}
        </button>
        {!initial.isDefault && (
          <button
            type="button"
            onClick={() => setShowResetConfirm(true)}
            disabled={saving || resetting}
            className="rounded-full border border-slate-300 px-4 py-2 text-sm font-medium text-slate-700 transition hover:border-red-400 hover:text-red-600 disabled:opacity-50"
          >
            {resetting ? 'Resetting…' : 'Reset to default'}
          </button>
        )}
      </div>
      {saved && (
        <p className="rounded-lg bg-emerald-50 px-3 py-2 text-xs text-emerald-700">
          Template saved successfully.
        </p>
      )}
      {error && (
        <p className="rounded-lg bg-red-50 px-3 py-2 text-xs text-red-600">{error}</p>
      )}
      <div>
        <p className="mb-2 text-xs text-slate-500">
          HTML template with Handlebars syntax. Available variables:{' '}
          <code className="rounded bg-slate-100 px-1 text-slate-700">
            {'{{quotationNo}} {{revisionNo}} {{date}} {{validUntil}} {{incoterm}} {{paymentTerms}} {{currencyCode}} {{subtotal}} {{totalAmount}} {{rfqNo}} {{notes}} {{customer.name}} {{ourCompany.name}} {{ourCompany.address}} {{ourCompany.phone}} {{ourCompany.email}} {{#each lines}} {{lineNo}} {{description}} {{quantity}} {{uom}} {{unitPrice}} {{lineTotal}} {{/each}}'}
          </code>
        </p>
        <textarea
          value={htmlContent}
          onChange={(e) => setHtmlContent(e.target.value)}
          rows={32}
          spellCheck={false}
          className="w-full rounded-lg border border-slate-200 bg-slate-50 p-4 font-mono text-xs text-slate-800 outline-none focus:border-indigo-300 focus:ring-2 focus:ring-indigo-50"
          placeholder="Paste HTML template here…"
        />
      </div>
    </div>
  );
}
