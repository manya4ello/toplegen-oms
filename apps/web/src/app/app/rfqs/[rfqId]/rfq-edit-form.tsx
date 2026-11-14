'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useLocale } from '@/components/providers';
import { AutoGrowTextarea } from '@/components/auto-grow-textarea';
import { hasIncompleteRfqIncotermPair, INCOTERMS_2020_CODES } from '../rfq-incoterms';

/**
 * BUG-214: this form rendered English labels under a Russian table of lines,
 * on a page whose own date input shows a Russian placeholder. The strings were
 * simply never wired to the dictionary.
 */
const COPY = {
  ru: {
    edit: 'Изменить',
    heading: 'Правка запроса',
    cancel: 'Отмена',
    responsible: 'Ответственный',
    purchaser: 'Закупщик',
    notAssigned: 'Не назначен',
    targetResponse: 'Ожидаемый ответ',
    incotermCode: 'Условие Incoterms® 2020',
    incotermPlace: 'Указанное место / порт',
    incotermUnspecified: 'Не выбрано',
    incotermPairRequired: 'Выберите правило Incoterms® 2020 и укажите место или порт.',
    nextAction: 'Следующий шаг',
    notes: 'Заметки',
    save: 'Сохранить',
    saving: 'Сохранение…',
    failed: 'Не удалось сохранить',
  },
  en: {
    edit: 'Edit details',
    heading: 'Edit RFQ',
    cancel: 'Cancel',
    responsible: 'Responsible',
    purchaser: 'Assigned purchaser',
    notAssigned: 'Not assigned',
    targetResponse: 'Target response',
    incotermCode: 'Incoterms® 2020 rule',
    incotermPlace: 'Named place / port',
    incotermUnspecified: 'Not specified',
    incotermPairRequired: 'Select an Incoterms® 2020 rule and provide its named place or port.',
    nextAction: 'Next action',
    notes: 'Notes',
    save: 'Save',
    saving: 'Saving…',
    failed: 'Failed to update',
  },
  he: {
    edit: 'עריכת פרטים',
    heading: 'עריכת בקשה',
    cancel: 'ביטול',
    responsible: 'אחראי',
    purchaser: 'רכש אחראי',
    notAssigned: 'לא הוקצה',
    targetResponse: 'מועד מענה מבוקש',
    incotermCode: 'כלל Incoterms® 2020',
    incotermPlace: 'מקום / נמל מוגדר',
    incotermUnspecified: 'לא צוין',
    incotermPairRequired: 'יש לבחור כלל Incoterms® 2020 ולציין את המקום או הנמל המוגדר.',
    nextAction: 'הצעד הבא',
    notes: 'הערות',
    save: 'שמירה',
    saving: 'שומר…',
    failed: 'השמירה נכשלה',
  },
} as const;

interface Props {
  rfqId: string;
  responsibleUser: string;
  assignedPurchaser: string | null;
  targetResponseAt: string | null;
  incotermCode: string | null;
  incotermPlace: string | null;
  notes: string;
  nextAction: string;
}

export function RfqEditForm({ rfqId, responsibleUser, assignedPurchaser, targetResponseAt, incotermCode, incotermPlace, notes, nextAction }: Props) {
  const { locale } = useLocale();
  const c = COPY[locale];
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [form, setForm] = useState({
    responsibleUser,
    assignedPurchaser: assignedPurchaser ?? '',
    targetResponseAt: targetResponseAt?.slice(0, 10) ?? '',
    incotermCode: incotermCode ?? '',
    incotermPlace: incotermPlace ?? '',
    notes,
    nextAction,
  });
  const incompleteIncoterm = hasIncompleteRfqIncotermPair(
    form.incotermCode,
    form.incotermPlace,
  );

  async function handleSave() {
    if (incompleteIncoterm) {
      setError(c.incotermPairRequired);
      return;
    }
    setSaving(true);
    setError(null);
    try {
      const res = await fetch(`/api/proxy/rfqs/${rfqId}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        credentials: 'include',
        body: JSON.stringify({
          responsibleUser: form.responsibleUser.trim(),
          assignedPurchaser: form.assignedPurchaser.trim(),
          targetResponseAt: form.targetResponseAt || undefined,
          incotermCode: form.incotermCode,
          incotermPlace: form.incotermPlace,
          notes: form.notes,
          nextAction: form.nextAction,
        }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => ({})) as { message?: string };
        throw new Error(data.message ?? c.failed);
      }
      setOpen(false);
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Error');
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <button
        onClick={() => setOpen(true)}
        className="rounded-full border border-slate-300 px-4 py-1.5 text-xs font-medium text-slate-600 transition hover:border-slate-500 hover:text-slate-900"
      >
        {c.edit}
      </button>
    );
  }

  return (
    <div className="rounded-lg border border-slate-200 bg-slate-50 p-4">
      <div className="mb-3 flex items-center justify-between">
        <p className="font-mono text-[10px] uppercase tracking-[0.22em] text-slate-400">{c.heading}</p>
        <button onClick={() => setOpen(false)} className="text-xs text-slate-400 hover:text-slate-700">{c.cancel}</button>
      </div>
      <div className="grid gap-3">
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">{c.responsible}</label>
            <input value={form.responsibleUser} onChange={(e) => setForm((c) => ({ ...c, responsibleUser: e.target.value }))}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" />
          </div>
          <div>
            <label className="mb-1 block text-xs font-medium text-slate-500">{c.purchaser}</label>
            <input value={form.assignedPurchaser} onChange={(e) => setForm((c) => ({ ...c, assignedPurchaser: e.target.value }))}
              placeholder={c.notAssigned}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" />
          </div>
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">{c.targetResponse}</label>
          <input type="date" value={form.targetResponseAt} onChange={(e) => setForm((c) => ({ ...c, targetResponseAt: e.target.value }))}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm sm:w-48" />
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <div>
            <label htmlFor="rfq-incoterm-code" className="mb-1 block text-xs font-medium text-slate-500">{c.incotermCode}</label>
            <select id="rfq-incoterm-code" value={form.incotermCode}
              onChange={(e) => setForm((current) => ({ ...current, incotermCode: e.target.value }))}
              aria-invalid={incompleteIncoterm && !form.incotermCode}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border">
              <option value="">{c.incotermUnspecified}</option>
              {INCOTERMS_2020_CODES.map((code) => <option key={code} value={code}>{code}</option>)}
            </select>
          </div>
          <div>
            <label htmlFor="rfq-incoterm-place" className="mb-1 block text-xs font-medium text-slate-500">{c.incotermPlace}</label>
            <input id="rfq-incoterm-place" value={form.incotermPlace} maxLength={200}
              onChange={(e) => setForm((current) => ({ ...current, incotermPlace: e.target.value }))}
              aria-invalid={incompleteIncoterm && !form.incotermPlace.trim()}
              className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border" />
          </div>
        </div>
        {incompleteIncoterm && <p role="alert" className="text-xs text-red-600">{c.incotermPairRequired}</p>}
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">{c.nextAction}</label>
          <input value={form.nextAction} onChange={(e) => setForm((c) => ({ ...c, nextAction: e.target.value }))}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm" />
        </div>
        <div>
          <label className="mb-1 block text-xs font-medium text-slate-500">{c.notes}</label>
          <AutoGrowTextarea
            value={form.notes}
            onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
            className="w-full rounded-lg border border-slate-200 bg-white px-3 py-2 text-sm"
          />
        </div>
        {error && <p className="text-xs text-red-600">{error}</p>}
        <button onClick={handleSave} disabled={saving || incompleteIncoterm}
          className="w-fit rounded-full bg-slate-950 px-4 py-1.5 text-xs font-medium text-white disabled:opacity-50">
          {saving ? c.saving : c.save}
        </button>
      </div>
    </div>
  );
}
