'use client';

import Link from 'next/link';
import { SupplierTierSummary } from '@/components/supplier-price-schedule';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/button';
import type {
  CreateDemandSourcingInquiriesRequest,
  CreateSourcingInquiriesResult,
  EligibleDemandSuppliersResult,
  EligibleSupplierCandidate,
  SourcingBlocker,
  SupplierEligibilityCriterion,
} from '@/lib/domain';
import type { Dict, Locale } from '@/lib/i18n';

type SourcingCopy = Dict['pages']['rfqDetail']['sourcing'];
export type DemandSourcingSelection = Record<string, string[]>;
type PanelState =
  | 'loading'
  | 'recovering'
  | 'ready'
  | 'load-error'
  | 'submit-error';

type Fetcher = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type DemandSourcingSubmission =
  | { kind: 'created'; result: CreateSourcingInquiriesResult }
  | { kind: 'active-cycle'; eligibility: EligibleDemandSuppliersResult };

function operationKey(): string {
  return typeof crypto !== 'undefined' && 'randomUUID' in crypto
    ? crypto.randomUUID()
    : `demand-sourcing-${Date.now()}-${Math.random().toString(36).slice(2)}`;
}

function number(locale: Locale, value: number): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 4 }).format(value);
}

function blockerLabel(blocker: SourcingBlocker, copy: SourcingCopy): string {
  return {
    PRODUCT_UNRESOLVED: copy.blockerProductUnresolved,
    INVALID_DEMAND: copy.blockerInvalidDemand,
    NO_ELIGIBLE_SUPPLIER: copy.blockerNoEligibleSupplier,
  }[blocker];
}

function criterionLabel(
  criterion: SupplierEligibilityCriterion,
  copy: SourcingCopy,
): string {
  return {
    SUPPLIER_PRODUCT_LINK: copy.criterionSupplierProductLink,
    PREFERRED_LINK: copy.criterionPreferredLink,
    CURRENT_PRICE: copy.criterionCurrentPrice,
    OPERATOR_ASSIGNED: copy.criterionOperatorAssigned,
  }[criterion];
}

export function demandSourcingErrorCode(payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Record<string, unknown>;
  if (typeof record.code === 'string') return record.code;
  if (record.message && typeof record.message === 'object') {
    const nested = record.message as Record<string, unknown>;
    return typeof nested.code === 'string' ? nested.code : null;
  }
  return null;
}

export function keepDemandSourcingOperationKey(
  current: string | null,
  create: () => string,
): string {
  return current ?? create();
}

export function demandCoverage(
  eligibility: EligibleDemandSuppliersResult,
  selection: DemandSourcingSelection,
) {
  const selectedIds = new Set(Object.values(selection).flat());
  const count = eligibility.lines.filter((line) =>
    selectedIds.has(line.demandItemId),
  ).length;
  return {
    count,
    total: eligibility.lines.length,
    complete:
      eligibility.readiness === 'ready' &&
      eligibility.lines.length > 0 &&
      count === eligibility.lines.length,
  };
}

export function buildDemandInquirySelections(
  selection: DemandSourcingSelection,
): CreateDemandSourcingInquiriesRequest['selections'] {
  return Object.entries(selection)
    .filter(([, demandItemIds]) => demandItemIds.length > 0)
    .sort(([supplierA], [supplierB]) => supplierA.localeCompare(supplierB))
    .map(([supplierCompanyId, demandItemIds]) => ({
      supplierCompanyId,
      demandItemIds: [...new Set(demandItemIds)].sort(),
    }));
}

export async function loadDemandSourcingEligibility(
  demandGroupId: string,
  request: Fetcher = fetch,
): Promise<EligibleDemandSuppliersResult> {
  const response = await request(
    `/api/proxy/procurement/demand-groups/${encodeURIComponent(demandGroupId)}/eligible-suppliers`,
    { credentials: 'include' },
  );
  if (!response.ok) {
    throw new Error(`Eligibility failed (${response.status})`);
  }
  return (await response.json()) as EligibleDemandSuppliersResult;
}

export async function submitDemandSourcingInquiries({
  demandGroupId,
  selection,
  idempotencyKey,
  request = fetch,
  onRecovering,
}: {
  demandGroupId: string;
  selection: DemandSourcingSelection;
  idempotencyKey: string;
  request?: Fetcher;
  onRecovering?: () => void;
}): Promise<DemandSourcingSubmission> {
  const response = await request(
    `/api/proxy/procurement/demand-groups/${encodeURIComponent(demandGroupId)}/inquiries`,
    {
      method: 'POST',
      credentials: 'include',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': idempotencyKey,
      },
      body: JSON.stringify({
        selections: buildDemandInquirySelections(selection),
      } satisfies CreateDemandSourcingInquiriesRequest),
    },
  );
  const body = (await response.json().catch(() => null)) as unknown;
  if (
    response.status === 409 &&
    demandSourcingErrorCode(body) === 'DEMAND_ALREADY_ROUTED'
  ) {
    onRecovering?.();
    const eligibility = await loadDemandSourcingEligibility(
      demandGroupId,
      request,
    );
    if (!eligibility.activeCycle) {
      throw new Error('Active sourcing cycle could not be recovered');
    }
    return { kind: 'active-cycle', eligibility };
  }
  if (!response.ok) {
    throw new Error(`Create inquiries failed (${response.status})`);
  }
  return {
    kind: 'created',
    result: body as CreateSourcingInquiriesResult,
  };
}

export function DemandGroupSourcingPanel({
  demandGroupId,
  copy,
  locale,
  canCreateDrafts,
}: {
  demandGroupId: string;
  copy: SourcingCopy;
  locale: Locale;
  canCreateDrafts: boolean;
}) {
  const [eligibility, setEligibility] =
    useState<EligibleDemandSuppliersResult | null>(null);
  const [created, setCreated] =
    useState<CreateSourcingInquiriesResult | null>(null);
  const [selection, setSelection] = useState<DemandSourcingSelection>({});
  const [state, setState] = useState<PanelState>('loading');
  const [submitting, setSubmitting] = useState(false);
  const idempotencyKey = useRef<string | null>(null);
  const messageRef = useRef<HTMLDivElement>(null);

  const load = useCallback(async () => {
    setState('loading');
    setEligibility(null);
    try {
      setEligibility(await loadDemandSourcingEligibility(demandGroupId));
      setSelection({});
      setCreated(null);
      idempotencyKey.current = null;
      setState('ready');
    } catch {
      setState('load-error');
    }
  }, [demandGroupId]);

  useEffect(() => {
    void load();
  }, [load]);

  useEffect(() => {
    if (state.endsWith('error') || eligibility?.activeCycle || created) {
      messageRef.current?.focus();
    }
  }, [created, eligibility?.activeCycle, state]);

  const suppliers = useMemo(() => {
    const groups = new Map<
      string,
      { name: string; lines: Array<{ demandItemId: string; requestedText: string; quantity: number; uom: string; candidate: EligibleSupplierCandidate }> }
    >();
    for (const line of eligibility?.lines ?? []) {
      for (const candidate of line.candidates) {
        const group = groups.get(candidate.supplierCompanyId) ?? {
          name: candidate.supplierCompanyName,
          lines: [],
        };
        group.lines.push({
          demandItemId: line.demandItemId,
          requestedText: line.requestedText,
          quantity: line.quantity,
          uom: line.uom,
          candidate,
        });
        groups.set(candidate.supplierCompanyId, group);
      }
    }
    return [...groups.entries()];
  }, [eligibility]);

  const covered = useMemo(() => {
    if (!eligibility) return { count: 0, complete: false };
    return demandCoverage(eligibility, selection);
  }, [eligibility, selection]);

  function toggle(supplierCompanyId: string, demandItemId: string): void {
    setSelection((current) => {
      const lines = current[supplierCompanyId] ?? [];
      return {
        ...current,
        [supplierCompanyId]: lines.includes(demandItemId)
          ? lines.filter((id) => id !== demandItemId)
          : [...lines, demandItemId],
      };
    });
    if (state === 'submit-error') setState('ready');
    idempotencyKey.current = null;
  }

  async function submit(): Promise<void> {
    if (!eligibility || !covered.complete || !canCreateDrafts || submitting) return;
    setSubmitting(true);
    setState('ready');
    idempotencyKey.current = keepDemandSourcingOperationKey(
      idempotencyKey.current,
      operationKey,
    );
    try {
      const outcome = await submitDemandSourcingInquiries({
        demandGroupId,
        selection,
        idempotencyKey: idempotencyKey.current,
        onRecovering: () => setState('recovering'),
      });
      if (outcome.kind === 'active-cycle') {
        setEligibility(outcome.eligibility);
        setCreated(null);
        setSelection({});
      } else {
        setCreated(outcome.result);
      }
      idempotencyKey.current = null;
      setState('ready');
    } catch {
      setState('submit-error');
    } finally {
      setSubmitting(false);
    }
  }

  const cycle = eligibility?.activeCycle ??
    (created
      ? {
          demandGroupId: created.demandGroupId,
          inquiries: created.inquiries.map((inquiry) => ({
            ...inquiry,
            supplierCompanyName: '',
          })),
        }
      : null);

  return (
    <section
      className="rounded-card border border-border-1 bg-surface p-4"
      aria-busy={state === 'loading' || state === 'recovering' || submitting}
      data-testid="demand-sourcing-panel"
    >
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div>
          <h2 className="text-lg font-semibold text-text-1">{copy.heading}</h2>
          <p className="mt-1 max-w-3xl text-sm text-text-2">{copy.description}</p>
        </div>
        <Button size="sm" onClick={() => void load()} disabled={state === 'loading' || submitting}>
          {copy.refresh}
        </Button>
      </div>

      {state === 'loading' || state === 'recovering' ? (
        <p className="mt-4 text-sm text-text-2" aria-live="polite">
          {state === 'recovering' ? copy.recoveringCycle : copy.loading}
        </p>
      ) : null}
      {state === 'load-error' || state === 'submit-error' ? (
        <div ref={messageRef} tabIndex={-1} role="alert" className="mt-4 flex flex-col gap-3 rounded-input border border-tone-critical-bd bg-tone-critical-bg p-3 text-sm text-tone-critical-fg outline-none focus-visible:ring-2 focus-visible:ring-accent-border sm:flex-row sm:items-center sm:justify-between">
          <span>{state === 'load-error' ? copy.loadError : copy.submitError}</span>
          <Button
            size="sm"
            onClick={() => void (state === 'load-error' ? load() : submit())}
            disabled={submitting}
            data-testid={state === 'submit-error' ? 'demand-sourcing-retry' : undefined}
          >
            {copy.retry}
          </Button>
        </div>
      ) : null}

      {state === 'ready' && cycle ? (
        <div ref={messageRef} tabIndex={-1} className="mt-4 rounded-card border border-tone-success-bd bg-tone-success-bg p-4 outline-none focus-visible:ring-2 focus-visible:ring-accent-border">
          <h3 className="font-semibold text-tone-success-fg">{created ? copy.createdHeading : copy.activeCycleHeading}</h3>
          <p className="mt-1 text-sm text-tone-success-fg">
            {created ? copy.createdDescription : copy.activeCycleDescription}
          </p>
          <ul className="mt-3 divide-y divide-border-1 rounded-input border border-border-1 bg-surface">
            {cycle.inquiries.map((inquiry) => (
              <li key={inquiry.inquiryId} className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
                <span className="font-medium text-text-1">{inquiry.inquiryNo}{inquiry.supplierCompanyName ? ` · ${inquiry.supplierCompanyName}` : ''}</span>
                <Link className="text-accent underline-offset-2 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border" href={`/app/procurement/inquiries/${encodeURIComponent(inquiry.inquiryId)}`}>
                  {copy.reviewSend}
                </Link>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {(state === 'ready' || state === 'submit-error') && eligibility && !cycle ? (
        <div className="mt-4 grid gap-4">
          <ul className="divide-y divide-border-1 rounded-card border border-border-1 bg-surface-2">
            {eligibility.lines.map((line) => (
              <li key={line.demandItemId} className="flex flex-col justify-between gap-2 p-3 sm:flex-row">
                <span className="font-medium text-text-1">{line.requestedText} · {number(locale, line.quantity)} {line.uom}</span>
                {line.blockers.length > 0 ? (
                  <span className="text-sm text-tone-critical-fg">{line.blockers.map((blocker) => blockerLabel(blocker, copy)).join(' · ')}</span>
                ) : <span className="text-sm text-tone-success-fg">{copy.lineReady}</span>}
              </li>
            ))}
          </ul>

          {suppliers.map(([supplierId, supplier]) => (
            <fieldset key={supplierId} className="rounded-card border border-border-1 p-3">
              <legend className="px-1 text-sm font-semibold text-text-1">{supplier.name}</legend>
              <div className="grid gap-2 sm:grid-cols-2">
                {supplier.lines.map((line) => {
                  const checked = selection[supplierId]?.includes(line.demandItemId) ?? false;
                  return (
                    <label key={line.demandItemId} className="grid cursor-pointer grid-cols-[auto_minmax(0,1fr)] gap-2 rounded-input border border-border-1 bg-surface-2 p-3 hover:border-border-strong">
                      <input
                        type="checkbox"
                        checked={checked}
                        onChange={() => toggle(supplierId, line.demandItemId)}
                        disabled={!canCreateDrafts || submitting}
                        className="mt-0.5 size-4 accent-[var(--accent)]"
                        data-testid={`demand-sourcing-option-${supplierId}-${line.demandItemId}`}
                      />
                      <span className="min-w-0 text-sm text-text-1">
                        <span className="font-medium">{line.requestedText}</span>
                        <span className="mt-1 flex flex-wrap gap-2 text-xs text-text-2">
                          {line.candidate.supplierProductCode ? <span>{line.candidate.supplierProductCode}</span> : null}
                          {line.candidate.moq !== null ? <span>{copy.moq}: {number(locale, line.candidate.moq)}</span> : null}
                          {line.candidate.leadTimeDays !== null ? <span>{copy.leadTime}: {line.candidate.leadTimeDays} {copy.days}</span> : null}
                        </span>
                        {line.candidate.tierPricingBasis && <SupplierTierSummary basis={line.candidate.tierPricingBasis} currency={line.candidate.currency ?? ''} />}
                        <span className="mt-1 flex flex-wrap gap-1">
                          {line.candidate.criteria.map((criterion) => <span key={criterion} className="rounded-tag border border-border-1 bg-surface px-1.5 py-0.5 text-[11px] text-text-3">{criterionLabel(criterion, copy)}</span>)}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
            </fieldset>
          ))}

          <div className="flex flex-col gap-3 border-t border-border-1 pt-3 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-sm text-text-2">{copy.coverage.replace('{covered}', String(covered.count)).replace('{total}', String(eligibility.lines.length))}</p>
            <Button
              variant="primary"
              disabled={!canCreateDrafts || !covered.complete || submitting}
              onClick={() => void submit()}
              data-testid="demand-sourcing-submit"
            >
              {submitting ? copy.creatingDrafts : copy.reviewCreateDrafts}
            </Button>
          </div>
        </div>
      ) : null}
    </section>
  );
}
