'use client';

import { useId, useRef, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { Button } from '@/components/button';
import type { ContractItem } from '@/lib/domain';
import { ContractDuplicateNotice } from './contract-duplicate-notice';
import {
  buildCreateContractRequest,
  buildUpdateContractRequest,
  contractToFormState,
  emptyContractFormState,
  isContractVoidedConflict,
  parseContractNumberDuplicate,
  resolveContractIdempotencyKey,
  type ContractFormState,
  type ContractNumberDuplicate,
  type ContractSubmission,
  type ContractValidationIssue,
} from './contract-form-model';
import type { ContractsCopy } from './contract-presentation';

const CONTROL_CLASS =
  'h-8 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 outline-none transition placeholder:text-text-3 focus-visible:ring-2 focus-visible:ring-accent-border disabled:cursor-not-allowed disabled:opacity-50';

interface ContractFormProps {
  mode: 'create' | 'edit';
  companyId: string;
  companyName: string;
  /** Required (and used to seed the form) when `mode === 'edit'`. */
  contract?: ContractItem;
  copy: ContractsCopy;
  /** Where Cancel — and a successful save — return to. */
  cancelHref: string;
}

/**
 * Create and edit share one form: the API accepts the same fields on
 * `POST /contracts` and `PATCH /contracts/:id` (U2), and the only field that
 * differs — the initial `status` (draft/active) — only create shows, since
 * status afterwards moves through the dedicated status/void endpoints, never
 * through this one (plan U5).
 */
export function ContractForm({
  mode,
  companyId,
  companyName,
  contract,
  copy,
  cancelHref,
}: ContractFormProps) {
  const router = useRouter();
  const formId = useId().replace(/:/g, '');
  const [form, setForm] = useState<ContractFormState>(() =>
    mode === 'edit' && contract ? contractToFormState(contract) : emptyContractFormState(),
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [issue, setIssue] = useState<ContractValidationIssue | null>(null);
  // D2: the existing contract found on a 409 duplicate refusal. Kept apart
  // from `error` because it is a named, actionable result — and per the
  // owner's decision it must never grow a "create anyway" control.
  const [duplicate, setDuplicate] = useState<ContractNumberDuplicate | null>(null);
  // Minted once per distinct request body and reused across retries so a
  // resend is a genuine idempotent replay, not a fresh attempt the server
  // has to disambiguate.
  const submissionRef = useRef<ContractSubmission | null>(null);

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setIssue(null);
    setDuplicate(null);

    try {
      const built =
        mode === 'create'
          ? buildCreateContractRequest(companyId, form)
          : buildUpdateContractRequest(form);

      if (!built.ok) {
        setIssue(built.issue);
        setError(copy.form.errors[built.issue]);
        return;
      }

      const submission = resolveContractIdempotencyKey(
        built.value,
        submissionRef.current,
        () => crypto.randomUUID(),
      );
      submissionRef.current = submission;

      const url =
        mode === 'create' ? '/api/proxy/contracts' : `/api/proxy/contracts/${contract!.id}`;
      const response = await fetch(url, {
        method: mode === 'create' ? 'POST' : 'PATCH',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': submission.key,
        },
        credentials: 'include',
        body: JSON.stringify(built.value),
      });

      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        if (mode === 'create') {
          const found = parseContractNumberDuplicate(response.status, body);
          if (found) {
            setDuplicate(found);
            return;
          }
        }
        if (mode === 'edit' && isContractVoidedConflict(response.status, body)) {
          setError(copy.form.errors.voided);
          return;
        }
        const record = (body ?? {}) as { message?: string | string[] };
        const message = Array.isArray(record.message) ? record.message.join(' ') : record.message;
        throw new Error(message || copy.form.errors.submit);
      }

      const saved = (await response.json()) as ContractItem;
      submissionRef.current = null;
      router.push(`/app/contracts/${saved.id}`);
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : copy.form.errors.submit);
    } finally {
      setSaving(false);
    }
  }

  return (
    <section
      aria-labelledby={`${formId}-title`}
      className="rounded-card border border-border-1 bg-surface p-4 md:p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={`${formId}-title`} className="text-base font-semibold text-text-1">
          {mode === 'create' ? copy.form.createTitle : copy.form.editTitle}
        </h2>
        <Link href={cancelHref} style={{ textDecoration: 'none' }}>
          <Button variant="ghost" disabled={saving}>
            {copy.actions.cancel}
          </Button>
        </Link>
      </div>

      <p className="mt-1 text-xs text-text-3">
        {copy.fields.company}: <span className="font-medium text-text-2">{companyName}</span>
      </p>

      <form onSubmit={handleSubmit} className="mt-4 space-y-4" noValidate>
        <fieldset className="grid gap-4 border-0 p-0 sm:grid-cols-2 lg:grid-cols-4">
          <legend className="sr-only">{copy.form.createTitle}</legend>
          <div>
            <label htmlFor={`${formId}-number`} className="mb-1.5 block text-xs font-medium text-text-2">
              {copy.fields.number} <span aria-hidden="true">*</span>
            </label>
            <input
              id={`${formId}-number`}
              value={form.number}
              onChange={(event) => setForm((current) => ({ ...current, number: event.target.value }))}
              placeholder={copy.form.numberPlaceholder}
              required
              maxLength={120}
              aria-invalid={issue === 'number' || undefined}
              disabled={saving}
              className={CONTROL_CLASS}
            />
          </div>
          <div>
            <label htmlFor={`${formId}-kind`} className="mb-1.5 block text-xs font-medium text-text-2">
              {copy.fields.kind} <span aria-hidden="true">*</span>
            </label>
            <select
              id={`${formId}-kind`}
              value={form.kind}
              onChange={(event) =>
                setForm((current) => ({
                  ...current,
                  kind: event.target.value as ContractFormState['kind'],
                }))
              }
              aria-invalid={issue === 'kind' || undefined}
              disabled={saving}
              className={CONTROL_CLASS}
            >
              <option value="sales">{copy.kind.sales}</option>
              <option value="purchase">{copy.kind.purchase}</option>
            </select>
          </div>
          {mode === 'create' && (
            <div>
              <label htmlFor={`${formId}-status`} className="mb-1.5 block text-xs font-medium text-text-2">
                {copy.fields.status} <span aria-hidden="true">*</span>
              </label>
              <select
                id={`${formId}-status`}
                value={form.status}
                onChange={(event) =>
                  setForm((current) => ({
                    ...current,
                    status: event.target.value as ContractFormState['status'],
                  }))
                }
                aria-invalid={issue === 'status' || undefined}
                disabled={saving}
                className={CONTROL_CLASS}
              >
                <option value="draft">{copy.status.draft}</option>
                <option value="active">{copy.status.active}</option>
              </select>
            </div>
          )}
          <div>
            <label htmlFor={`${formId}-signed-on`} className="mb-1.5 block text-xs font-medium text-text-2">
              {copy.fields.signedOn}
            </label>
            <input
              id={`${formId}-signed-on`}
              type="date"
              value={form.signedOn}
              onChange={(event) => setForm((current) => ({ ...current, signedOn: event.target.value }))}
              disabled={saving}
              className={CONTROL_CLASS}
            />
          </div>
        </fieldset>

        <fieldset className="grid gap-4 border-0 p-0 sm:grid-cols-2 lg:grid-cols-4">
          <legend className="sr-only">{copy.fields.validFrom}</legend>
          <div>
            <label htmlFor={`${formId}-valid-from`} className="mb-1.5 block text-xs font-medium text-text-2">
              {copy.fields.validFrom}
            </label>
            <input
              id={`${formId}-valid-from`}
              type="date"
              value={form.validFrom}
              onChange={(event) => setForm((current) => ({ ...current, validFrom: event.target.value }))}
              disabled={saving}
              className={CONTROL_CLASS}
            />
          </div>
          <div>
            <label htmlFor={`${formId}-valid-until`} className="mb-1.5 block text-xs font-medium text-text-2">
              {copy.fields.validUntil}
            </label>
            <input
              id={`${formId}-valid-until`}
              type="date"
              value={form.validUntil}
              onChange={(event) => setForm((current) => ({ ...current, validUntil: event.target.value }))}
              aria-invalid={issue === 'validityRange' || undefined}
              disabled={saving}
              className={CONTROL_CLASS}
            />
          </div>
          <div>
            <label htmlFor={`${formId}-ceiling`} className="mb-1.5 block text-xs font-medium text-text-2">
              {copy.fields.ceilingAmount}
            </label>
            <input
              id={`${formId}-ceiling`}
              inputMode="decimal"
              value={form.ceilingAmount}
              onChange={(event) =>
                setForm((current) => ({ ...current, ceilingAmount: event.target.value }))
              }
              placeholder="0.00"
              aria-invalid={issue === 'ceilingAmount' || undefined}
              disabled={saving}
              className={`${CONTROL_CLASS} tnum`}
            />
          </div>
          <div>
            <label htmlFor={`${formId}-currency`} className="mb-1.5 block text-xs font-medium text-text-2">
              {copy.fields.currencyCode}
            </label>
            <input
              id={`${formId}-currency`}
              value={form.currencyCode}
              onChange={(event) =>
                setForm((current) => ({ ...current, currencyCode: event.target.value.toUpperCase() }))
              }
              placeholder={copy.form.currencyPlaceholder}
              maxLength={3}
              aria-invalid={issue === 'currencyCode' || undefined}
              disabled={saving}
              className={`${CONTROL_CLASS} uppercase`}
            />
          </div>
        </fieldset>

        <div>
          <label htmlFor={`${formId}-notes`} className="mb-1.5 block text-xs font-medium text-text-2">
            {copy.fields.notes}
          </label>
          <textarea
            id={`${formId}-notes`}
            value={form.notes}
            onChange={(event) => setForm((current) => ({ ...current, notes: event.target.value }))}
            placeholder={copy.form.notesPlaceholder}
            maxLength={4000}
            aria-invalid={issue === 'notes' || undefined}
            disabled={saving}
            rows={3}
            className={`${CONTROL_CLASS} h-auto resize-y py-2`}
          />
        </div>

        {error && (
          <p
            role="alert"
            className="rounded-input border border-tone-critical-bd bg-tone-critical-bg px-3 py-2 text-sm text-tone-critical-fg"
          >
            {error}
          </p>
        )}

        {duplicate && (
          <ContractDuplicateNotice copy={copy.duplicate} number={form.number.trim()} duplicate={duplicate} />
        )}

        <div className="flex justify-end gap-2">
          <Button type="submit" variant="primary" disabled={saving}>
            {copy.actions.save}
          </Button>
        </div>
      </form>
    </section>
  );
}
