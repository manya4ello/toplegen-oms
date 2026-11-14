'use client';

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import type { QuotationWorkspace, VatRuleDto } from '@/lib/domain';
import type { Locale } from '@/lib/i18n';
import { formatQuotationNumber } from './quotation-page-localization';
import { selectableQuotationVatRules, vatRuleOptionLabel } from './quotation-vat-rule-model';

export interface QuotationVatRuleCopy {
  heading: string;
  explanation: string;
  automatic: string;
  apply: string;
  applying: string;
  saved: string;
  noRules: string;
  unavailable: string;
  noPermission: string;
  locked: string;
  stale: string;
  failed: string;
  outcomeUnknown: string;
  reload: string;
}

export function QuotationVatRuleForm({
  quotationId,
  revisionId,
  revisionNo,
  baseSnapshotHash,
  currentRuleId,
  rules,
  canEdit,
  isDraft,
  locale,
  copy,
}: {
  quotationId: string;
  revisionId: string;
  revisionNo: number;
  baseSnapshotHash: string;
  currentRuleId: string | null;
  rules: VatRuleDto[] | null;
  canEdit: boolean;
  isDraft: boolean;
  locale: Locale;
  copy: QuotationVatRuleCopy;
}) {
  const router = useRouter();
  const [selected, setSelected] = useState(currentRuleId ?? '');
  const [pending, setPending] = useState(false);
  const [locked, setLocked] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const available = rules === null ? null : selectableQuotationVatRules(rules);
  const selectedUnavailable = Boolean(currentRuleId && !available?.some((rule) => rule.id === currentRuleId));
  const editable = canEdit && isDraft;

  async function apply() {
    if (pending || locked || !editable || !available || selected === (currentRuleId ?? '')) return;
    if (selected && !available.some((rule) => rule.id === selected)) return;
    setPending(true);
    setMessage(null);
    try {
      const response = await fetch(`/api/proxy/quotations/${encodeURIComponent(quotationId)}/vat-rule`, {
        method: 'PATCH',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          revisionId,
          revisionNo,
          baseSnapshotHash,
          vatRuleId: selected || null,
        }),
      });
      const payload = (await response.json().catch(() => null)) as QuotationWorkspace | null;
      if (!response.ok) {
        if (response.status === 409 || response.status === 412) {
          setLocked(true);
          setMessage(copy.stale);
        } else if (response.status >= 500 || response.status === 408) {
          setLocked(true);
          setMessage(copy.outcomeUnknown);
        } else {
          setMessage(copy.failed);
        }
        return;
      }
      if (payload?.quotation?.id !== quotationId
        || payload?.currentRevision?.revisionId !== revisionId
        || payload?.quotation?.vatRuleId !== (selected || null)) {
        setLocked(true);
        setMessage(copy.outcomeUnknown);
        return;
      }
      setLocked(true);
      setMessage(copy.saved);
      router.refresh();
    } catch {
      setLocked(true);
      setMessage(copy.outcomeUnknown);
    } finally {
      setPending(false);
    }
  }

  return (
    <section aria-label={copy.heading} className="grid gap-3 p-4 text-[13px]">
      <p className="leading-5" style={{ color: 'var(--text-2)' }}>{copy.explanation}</p>
      {!canEdit ? (
        <p style={{ color: 'var(--text-2)' }}>{copy.noPermission}</p>
      ) : !isDraft ? (
        <p style={{ color: 'var(--text-2)' }}>{copy.locked}</p>
      ) : available === null ? (
        <p role="alert" style={{ color: 'var(--tone-attention-fg)' }}>{copy.unavailable}</p>
      ) : (
        <>
          {available.length === 0 && <p style={{ color: 'var(--text-2)' }}>{copy.noRules}</p>}
          {selectedUnavailable && (
            <p role="alert" style={{ color: 'var(--tone-attention-fg)' }}>{copy.unavailable}</p>
          )}
          <div className="flex flex-wrap items-end gap-2">
            <label className="grid min-w-52 flex-1 gap-1.5" htmlFor="quotation-vat-rule">
              <span className="font-medium" style={{ color: 'var(--text-1)' }}>{copy.heading}</span>
              <select
                id="quotation-vat-rule"
                className="min-h-9 w-full rounded-input border px-3 py-1.5"
                style={{ background: 'var(--bg-surface)', borderColor: 'var(--border-2)', color: 'var(--text-1)' }}
                value={selected}
                disabled={pending || locked}
                onChange={(event) => setSelected(event.target.value)}
              >
                <option value="">{copy.automatic}</option>
                {selectedUnavailable && <option value={currentRuleId ?? ''} disabled>{copy.unavailable}</option>}
                {available.map((rule) => (
                  <option key={rule.id} value={rule.id}>
                    {vatRuleOptionLabel(rule, formatQuotationNumber(rule.rate * 100, locale))}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              className="min-h-9 rounded-input px-3 font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:opacity-50"
              style={{ background: 'var(--accent)', color: 'var(--text-inverse)' }}
              disabled={pending || locked || selected === (currentRuleId ?? '')
                || Boolean(selected && !available.some((rule) => rule.id === selected))}
              onClick={() => { void apply(); }}
            >
              {pending ? copy.applying : copy.apply}
            </button>
          </div>
        </>
      )}
      {message && <p role="status" style={{ color: 'var(--tone-attention-fg)' }}>{message}</p>}
      {locked && message !== copy.saved && (
        <button type="button" className="w-fit text-accent underline" onClick={() => window.location.reload()}>
          {copy.reload}
        </button>
      )}
    </section>
  );
}
