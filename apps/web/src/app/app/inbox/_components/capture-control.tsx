'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';
import type {
  CaptureAvailability,
  CaptureBaselineDetail,
  CaptureListResponse,
  CaptureMetricItem,
  CaptureMetricsResponse,
  CaptureRecordDetail,
  CaptureRecordItem,
  CaptureSourceType,
} from '@/lib/domain';
import { unavailableReasonText } from '@/lib/capture-metric-copy';

type View = 'recent' | 'manual' | 'baseline';

const CAPTURE_PAGE_SIZE = 25;

interface AssigneeOption {
  id: string;
  label: string;
}

interface ManualCaptureForm {
  sourceType: Extract<CaptureSourceType, 'phone' | 'offline' | 'file'>;
  submissionId: string;
  sourceNote: string;
  fileReference: string;
  assigneeId: string;
  responsibleRoleCode: string;
  nextAction: string;
  dueAt: string;
  waitingPartyType: string;
  waitingPartyName: string;
  waitingReason: string;
}

const EMPTY_FORM: ManualCaptureForm = {
  sourceType: 'phone',
  submissionId: '',
  sourceNote: '',
  fileReference: '',
  assigneeId: '',
  responsibleRoleCode: '',
  nextAction: '',
  dueAt: '',
  waitingPartyType: '',
  waitingPartyName: '',
  waitingReason: '',
};

const ROLES = [
  'director',
  'commercial_director',
  'sales_manager',
  'purchaser',
  'logistician',
  'accountant',
  'technologist',
  'system_admin',
];

const WAITING_PARTIES = ['customer', 'supplier', 'internal', 'system', 'other'];

function dateInput(daysAgo: number): string {
  const value = new Date();
  value.setUTCDate(value.getUTCDate() - daysAgo);
  return value.toISOString().slice(0, 10);
}

function dateBoundary(value: string, end = false): string {
  return new Date(`${value}T${end ? '23:59:59.999' : '00:00:00.000'}Z`).toISOString();
}

async function fingerprint(value: unknown): Promise<string> {
  const bytes = new TextEncoder().encode(JSON.stringify(value));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

function ambiguityText(value: Record<string, unknown> | null): string | null {
  if (!value) return null;
  return Object.entries(value)
    .map(([key, item]) => `${key}: ${typeof item === 'string' ? item : JSON.stringify(item)}`)
    .join(' · ');
}

function internalEntityHref(item: CaptureRecordItem): string | null {
  if (!item.primaryEntityId || !item.primaryEntityType) return null;
  const paths: Record<string, string> = {
    rfq: 'rfqs',
    quotation: 'quotations',
    sales_order: 'sales-orders',
    purchase_order: 'purchase-orders',
    shipment: 'shipments',
    claim: 'claims',
    company: 'companies',
  };
  const path = paths[item.primaryEntityType];
  return path ? `/app/${path}/${encodeURIComponent(item.primaryEntityId)}` : null;
}

function availabilityClass(availability: CaptureAvailability): string {
  if (availability === 'available')
    return 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg';
  if (availability === 'partial')
    return 'border-tone-attention-bd bg-tone-attention-bg text-tone-attention-fg';
  return 'border-tone-neutral-bd bg-tone-neutral-bg text-tone-neutral-fg';
}

function statusClass(item: CaptureRecordItem): string {
  if (item.disposition === 'escaped' || item.disposition === 'failed_visible')
    return 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg';
  if (
    item.classificationStatus === 'needs_clarification' ||
    item.disposition === 'clarification_visible'
  )
    return 'border-tone-attention-bd bg-tone-attention-bg text-tone-attention-fg';
  if (item.controlledTaskId)
    return 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg';
  return 'border-tone-neutral-bd bg-tone-neutral-bg text-tone-neutral-fg';
}

function metricLabel(code: string, copy: Record<string, string>): string {
  const normalized = code.toLowerCase();
  if (normalized.includes('complete')) return copy.metricCompleteness ?? code;
  if (normalized.includes('coverage')) return copy.metricControlCoverage ?? code;
  if (normalized.includes('escape')) return copy.metricEscaped ?? code;
  if (normalized.includes('time') && normalized.includes('control')) return copy.metricTimeToControl ?? code;
  if (normalized.includes('intervention')) return copy.metricInterventions ?? code;
  if (normalized.includes('delay')) return copy.metricUncontrolledDelay ?? code;
  return code.replaceAll('_', ' ');
}

function metricDescription(code: string, copy: Record<string, string>): string | null {
  const normalized = code.toLowerCase();
  if (normalized.includes('complete')) return copy.metricCompletenessHelp ?? null;
  if (normalized.includes('coverage')) return copy.metricControlCoverageHelp ?? null;
  if (normalized.includes('escape')) return copy.metricEscapedHelp ?? null;
  if (normalized.includes('time') && normalized.includes('control'))
    return copy.metricTimeToControlHelp ?? null;
  if (normalized.includes('intervention')) return copy.metricInterventionsHelp ?? null;
  if (normalized.includes('delay')) return copy.metricUncontrolledDelayHelp ?? null;
  return null;
}

function formatMetric(metric: CaptureMetricItem, locale: string, unavailable: string): string {
  if (metric.availability === 'unavailable' || metric.value === null) return unavailable;
  if (metric.unit === 'ratio')
    return new Intl.NumberFormat(locale, { style: 'percent', maximumFractionDigits: 1 }).format(metric.value);
  if (metric.unit === 'milliseconds') {
    const minutes = metric.value / 60_000;
    if (minutes < 60) return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(minutes)} min`;
    return `${new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(minutes / 60)} h`;
  }
  return new Intl.NumberFormat(locale, { maximumFractionDigits: 1 }).format(metric.value);
}

function extractCapture(value: unknown): CaptureRecordItem {
  const envelope = value as { capture?: CaptureRecordItem };
  return envelope.capture ?? (value as CaptureRecordItem);
}

function CaptureLink({ item, copy }: { item: CaptureRecordItem; copy: Record<string, string> }) {
  const entityHref = internalEntityHref(item);
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-1 text-[11px]">
      <span className="text-text-3">
        {copy.sourceReference}: {item.externalRef ?? item.sourceChannel ?? copy.noLink}
      </span>
      {entityHref ? (
        <Link className="font-medium text-accent hover:underline" href={entityHref}>
          {item.primaryEntityLabel ?? `${item.primaryEntityType} ${item.primaryEntityId}`}
        </Link>
      ) : (
        <span className="text-text-3">{copy.operationalObject}: {copy.noLink}</span>
      )}
      {item.controlledTaskId ? (
        <Link
          className="font-medium text-accent hover:underline"
          href={`/app/my-tasks/${encodeURIComponent(item.controlledTaskId)}`}
        >
          {copy.controlledTask} · {item.controlledTaskId.slice(0, 8)}
        </Link>
      ) : (
        <span className="text-text-3">{copy.controlledTask}: {copy.noLink}</span>
      )}
    </div>
  );
}

export function CaptureControl({
  mode,
  initialCaptureId,
}: {
  mode: 'control' | 'manual';
  initialCaptureId?: string;
}) {
  const { locale, t } = useLocale();
  const copy = t.pages.inbox as typeof t.pages.inbox & Record<string, string>;
  const [view, setView] = useState<View>(mode === 'manual' ? 'manual' : 'recent');
  const [captures, setCaptures] = useState<CaptureListResponse | null>(null);
  const [captureLoading, setCaptureLoading] = useState(true);
  // The list claimed a five-figure total while showing 25 rows with no way
  // to reach the rest (BUG-192).
  const [captureOffset, setCaptureOffset] = useState(0);
  const [captureDenied, setCaptureDenied] = useState(false);
  const [captureError, setCaptureError] = useState<string | null>(null);
  const [metrics, setMetrics] = useState<CaptureMetricsResponse | null>(null);
  const [metricsLoading, setMetricsLoading] = useState(true);
  const [metricsDenied, setMetricsDenied] = useState(false);
  const [metricsError, setMetricsError] = useState<string | null>(null);
  const [baseline, setBaseline] = useState<CaptureBaselineDetail | null>(null);
  const [baselineLabel, setBaselineLabel] = useState<string>(copy.baselineDefaultLabel);
  const [baselineBusy, setBaselineBusy] = useState(false);
  const [baselineMessage, setBaselineMessage] = useState<string | null>(null);
  const [windowFrom, setWindowFrom] = useState(dateInput(7));
  const [windowTo, setWindowTo] = useState(dateInput(0));
  const [form, setForm] = useState<ManualCaptureForm>(EMPTY_FORM);
  const [assignees, setAssignees] = useState<AssigneeOption[]>([]);
  const [submitting, setSubmitting] = useState(false);
  const [submitMessage, setSubmitMessage] = useState<string | null>(null);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [evidence, setEvidence] = useState<CaptureRecordDetail | null>(null);
  const [evidenceLoading, setEvidenceLoading] = useState(false);

  const queryWindow = useMemo(
    () => ({ from: dateBoundary(windowFrom), to: dateBoundary(windowTo, true) }),
    [windowFrom, windowTo],
  );

  const loadCaptures = useCallback(async (signal?: AbortSignal) => {
    setCaptureLoading(true);
    setCaptureDenied(false);
    setCaptureError(null);
    try {
      const response = await fetch(
        `/api/proxy/captures?limit=${CAPTURE_PAGE_SIZE}&offset=${captureOffset}`,
        {
          credentials: 'include',
          cache: 'no-store',
          signal,
        },
      );
      if (response.status === 401 || response.status === 403) {
        setCaptureDenied(true);
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setCaptures((await response.json()) as CaptureListResponse);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setCaptureError(cause instanceof Error ? cause.message : copy.captureFailed);
    } finally {
      if (!signal?.aborted) setCaptureLoading(false);
    }
  }, [copy.captureFailed, captureOffset]);

  const loadMetrics = useCallback(async (signal?: AbortSignal) => {
    setMetricsLoading(true);
    setMetricsDenied(false);
    setMetricsError(null);
    const query = new URLSearchParams(queryWindow);
    try {
      const response = await fetch(`/api/proxy/captures/metrics?${query}`, {
        credentials: 'include',
        cache: 'no-store',
        signal,
      });
      if (response.status === 401 || response.status === 403) {
        setMetricsDenied(true);
        setMetrics(null);
        return;
      }
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setMetrics((await response.json()) as CaptureMetricsResponse);
    } catch (cause) {
      if (cause instanceof DOMException && cause.name === 'AbortError') return;
      setMetricsError(cause instanceof Error ? cause.message : copy.metricsFailed);
      setMetrics(null);
    } finally {
      if (!signal?.aborted) setMetricsLoading(false);
    }
  }, [copy.metricsFailed, queryWindow]);

  useEffect(() => {
    if (mode !== 'control') return;
    const controller = new AbortController();
    void loadCaptures(controller.signal);
    return () => controller.abort();
  }, [loadCaptures, mode]);

  useEffect(() => {
    if (mode !== 'control') return;
    const controller = new AbortController();
    void loadMetrics(controller.signal);
    return () => controller.abort();
  }, [loadMetrics, mode]);

  useEffect(() => {
    if (mode !== 'manual') return;
    const controller = new AbortController();
    void fetch('/api/proxy/tasks/assignees', {
      credentials: 'include',
      cache: 'no-store',
      signal: controller.signal,
    })
      .then((response) => (response.ok ? response.json() : null))
      .then((payload: { items?: Array<{ id: string; displayName: string }> } | null) => {
        setAssignees(payload?.items?.map((item) => ({ id: item.id, label: item.displayName })) ?? []);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [mode]);

  useEffect(() => {
    if (!initialCaptureId || mode !== 'control') return;
    setView('recent');
    void openEvidence(initialCaptureId);
  }, [initialCaptureId, mode]);

  async function submitCapture(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitMessage(null);
    setSubmitError(null);
    if (
      !form.submissionId.trim() ||
      !form.sourceNote.trim() ||
      !form.assigneeId ||
      !form.responsibleRoleCode ||
      !form.nextAction.trim()
    ) {
      setSubmitError(copy.captureRequired);
      return;
    }

    setSubmitting(true);
    try {
      const sourceContext = {
        sourceType: form.sourceType,
        sourceNote: form.sourceNote.trim(),
        fileReference: form.fileReference.trim() || null,
        assigneeId: form.assigneeId,
        responsibleRoleCode: form.responsibleRoleCode,
        nextAction: form.nextAction.trim(),
        dueAt: form.dueAt || null,
        waitingPartyType: form.waitingPartyType || null,
        waitingPartyName: form.waitingPartyName.trim() || null,
        waitingReason: form.waitingReason.trim() || null,
      };
      const now = new Date().toISOString();
      const reserveResponse = await fetch('/api/proxy/captures/reserve', {
        method: 'POST',
        credentials: 'include',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': form.submissionId.trim(),
        },
        body: JSON.stringify({
          sourceType: form.sourceType,
          sourceChannel: 'manual',
          deduplicationKey: form.submissionId.trim(),
          requestFingerprint: await fingerprint(sourceContext),
          externalRef: form.fileReference.trim() || form.submissionId.trim(),
          sourceOccurredAt: now,
          clockStartedAt: now,
          clockBasis: 'manual_entry',
        }),
      });
      if (!reserveResponse.ok) throw new Error(`Reserve HTTP ${reserveResponse.status}`);
      const reserved = (await reserveResponse.json()) as {
        capture: CaptureRecordItem;
        duplicate: boolean;
      };
      let capture = reserved.capture;

      if (!capture.controlledTaskId) {
        const detail = [
          form.sourceNote.trim(),
          form.fileReference.trim() ? `${copy.fileReference}: ${form.fileReference.trim()}` : null,
        ]
          .filter(Boolean)
          .join('\n');
        const controlResponse = await fetch(`/api/proxy/captures/${encodeURIComponent(capture.id)}/control`, {
          method: 'POST',
          credentials: 'include',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            title: (form.sourceNote.trim().split(/\r?\n/, 1)[0] ?? form.sourceNote.trim()).slice(0, 160),
            nextAction: form.nextAction.trim(),
            detail,
            responsibleRoleCode: form.responsibleRoleCode,
            assigneeId: form.assigneeId,
            processKey: 'sales',
            dueAt: form.dueAt ? dateBoundary(form.dueAt, true) : undefined,
            waitingPartyType: form.waitingPartyType || undefined,
            waitingPartyName: form.waitingPartyName.trim() || undefined,
            waitingReason: form.waitingReason.trim() || undefined,
            disposition: 'controlled_new',
          }),
        });
        if (!controlResponse.ok) throw new Error(`Control HTTP ${controlResponse.status}`);
        capture = extractCapture(await controlResponse.json());
      }

      setSubmitMessage(reserved.duplicate ? copy.captureDuplicate : copy.captureCreated);
      await loadCaptures();
    } catch (cause) {
      setSubmitError(`${copy.captureFailed}: ${cause instanceof Error ? cause.message : 'unknown error'}`);
    } finally {
      setSubmitting(false);
    }
  }

  async function freezeBaseline() {
    setBaselineBusy(true);
    setBaselineMessage(null);
    try {
      const response = await fetch('/api/proxy/captures/baselines', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ label: baselineLabel.trim(), ...queryWindow }),
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setBaseline((await response.json()) as CaptureBaselineDetail);
      setBaselineMessage(copy.baselineCreated);
    } catch (cause) {
      setBaselineMessage(`${copy.baselineFailed}: ${cause instanceof Error ? cause.message : 'unknown error'}`);
    } finally {
      setBaselineBusy(false);
    }
  }

  async function openEvidence(captureId: string) {
    setEvidenceLoading(true);
    setEvidence(null);
    try {
      const response = await fetch(`/api/proxy/captures/${encodeURIComponent(captureId)}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      setEvidence((await response.json()) as CaptureRecordDetail);
    } finally {
      setEvidenceLoading(false);
    }
  }

  const metricSource = baseline?.metrics ?? metrics?.metrics ?? [];
  const availability = baseline?.availability ?? metrics?.availability ?? 'unavailable';
  const dateLocale = locale === 'ru' ? 'ru-RU' : locale === 'he' ? 'he-IL' : 'en-US';

  return (
    <section className="border border-border-1 bg-surface" aria-labelledby="capture-control-title">
      <div className="flex min-h-11 flex-wrap items-center gap-3 px-3 py-2 sm:px-4">
        <div className="min-w-[220px] flex-1">
          <h2 id="capture-control-title" className="text-sm font-semibold text-text-1">
            {mode === 'manual' ? copy.manualCapture : copy.captureControl}
          </h2>
          <p className="text-[11px] text-text-3">
            {mode === 'manual' ? copy.manualCaptureHelp : copy.captureSubtitle}
          </p>
        </div>
        {mode === 'control' ? <div className="flex items-center gap-1" role="tablist" aria-label={copy.captureControl}>
          {([
            ['recent', copy.recentCaptures],
            ['baseline', copy.baseline],
          ] as const).map(([id, label]) => (
            <button
              key={id}
              type="button"
              role="tab"
              aria-selected={view === id}
              onClick={() => setView(id)}
              className={`h-7 rounded-input px-2.5 text-xs font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                view === id ? 'bg-selected text-accent' : 'text-text-2 hover:bg-hover'
              }`}
            >
              {label}
            </button>
          ))}
        </div> : null}
      </div>

        <div id="capture-control-panel" role="tabpanel" className="border-t border-border-1 bg-canvas px-3 py-3 sm:px-4">
          {view === 'recent' && (
            <div>
              <p className="mb-3 max-w-4xl rounded-input border border-border-1 bg-surface px-3 py-2 text-xs leading-5 text-text-2">
                {copy.recentCapturesHelp}
              </p>
              <div className="mb-2 flex items-center justify-between gap-3">
                <p className="text-xs text-text-2">{captures ? `${copy.recentCaptures} · ${copy.capturesShownOf.replace('{shown}', String(captures.items.length)).replace('{total}', String(captures.total))}` : copy.recentCaptures}</p>
                <Button size="sm" variant="ghost" onClick={() => void loadCaptures()} disabled={captureLoading}>
                  {copy.refresh}
                </Button>
              </div>
              {(evidenceLoading || evidence) && (
                <aside className="mb-3 rounded-card border border-accent-border bg-selected p-3" aria-label={copy.evidenceDetail}>
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-xs font-semibold text-text-1">{copy.evidenceDetail}</h3>
                    <Button size="sm" variant="ghost" onClick={() => setEvidence(null)}>{copy.closeEvidence}</Button>
                  </div>
                  {evidenceLoading ? <p className="mt-2 text-xs text-text-3">{copy.loading}</p> : evidence ? (
                    <div className="mt-2 grid gap-2 text-xs text-text-2 sm:grid-cols-2">
                      <p><span className="text-text-3">ID</span><br /><span className="break-all font-mono">{evidence.id}</span></p>
                      <p><span className="text-text-3">{copy.disposition}</span><br />{evidence.disposition ?? 'pending'}</p>
                      <div className="sm:col-span-2"><CaptureLink item={evidence} copy={copy} /></div>
                      {ambiguityText(evidence.ambiguity) && <p className="sm:col-span-2 whitespace-pre-wrap break-words text-tone-attention-fg">{ambiguityText(evidence.ambiguity)}</p>}
                    </div>
                  ) : null}
                </aside>
              )}
              {captureDenied ? (
                <p className="rounded-input border border-tone-attention-bd bg-tone-attention-bg px-3 py-2 text-xs text-tone-attention-fg">{copy.capturesDenied}</p>
              ) : captureError ? (
                <p className="rounded-input border border-tone-critical-bd bg-tone-critical-bg px-3 py-2 text-xs text-tone-critical-fg">{copy.captureFailed}: {captureError}</p>
              ) : captureLoading && !captures ? (
                <div className="h-24 animate-pulse rounded-card bg-active motion-reduce:animate-none" aria-label={copy.loading} />
              ) : captures?.items.length ? (
                <div className="overflow-x-auto rounded-card border border-border-1 bg-surface">
                  <table className="w-full min-w-[980px] border-collapse text-start text-xs">
                    <thead className="bg-surface-2 text-[11px] font-semibold text-text-2">
                      <tr>
                        <th className="border-b border-border-1 px-3 py-2 text-start">{copy.received}</th>
                        <th className="border-b border-border-1 px-3 py-2 text-start">{copy.sourceType}</th>
                        <th className="border-b border-border-1 px-3 py-2 text-start">{copy.classification}</th>
                        <th className="border-b border-border-1 px-3 py-2 text-start">{copy.disposition}</th>
                        <th className="border-b border-border-1 px-3 py-2 text-start">{copy.ambiguity} / {copy.failure}</th>
                        <th className="border-b border-border-1 px-3 py-2 text-start">{copy.links}</th>
                      </tr>
                    </thead>
                    <tbody>
                      {captures.items.map((item) => {
                        const ambiguity = ambiguityText(item.ambiguity);
                        return (
                          <tr key={item.id} id={`capture-${item.id}`} className="border-b border-border-1 align-top last:border-b-0 hover:bg-hover">
                            <td className="whitespace-nowrap px-3 py-2 font-mono text-[11px] text-text-2">
                              {new Date(item.observedAt).toLocaleString(dateLocale)}
                            </td>
                            <td className="px-3 py-2">
                              <p className="font-medium text-text-1">{item.sourceType}</p>
                              <p className="mt-0.5 break-all font-mono text-[10px] text-text-3">{item.externalRef ?? item.id}</p>
                            </td>
                            <td className="px-3 py-2 text-text-2">
                              {item.classificationStatus}
                              {item.intentCode && <p className="mt-0.5 text-[11px] text-text-3">{item.intentCode}</p>}
                            </td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusClass(item)}`}>
                                {item.disposition ?? 'pending'}
                              </span>
                            </td>
                            <td className="max-w-[320px] px-3 py-2">
                              {ambiguity ? <p className="whitespace-pre-wrap break-words text-tone-attention-fg">{ambiguity}</p> : null}
                              {item.dispositionReason ? <p className="whitespace-pre-wrap break-words text-tone-critical-fg">{item.dispositionReason}</p> : null}
                              {!ambiguity && !item.dispositionReason ? <span className="text-text-3">—</span> : null}
                            </td>
                            <td className="min-w-[300px] px-3 py-2"><CaptureLink item={item} copy={copy} /></td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p className="rounded-card border border-dashed border-border-2 bg-surface px-4 py-6 text-center text-sm text-text-2">{copy.noCaptures}</p>
              )}
              {captures && captures.total > CAPTURE_PAGE_SIZE && (
                <nav className="mt-2 flex items-center justify-end gap-2">
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={captureOffset <= 0 || captureLoading}
                    onClick={() =>
                      setCaptureOffset((value) =>
                        Math.max(0, value - CAPTURE_PAGE_SIZE),
                      )
                    }
                  >
                    {copy.capturesPrev}
                  </Button>
                  <span className="text-[11px] tabular-nums text-text-3">
                    {Math.floor(captureOffset / CAPTURE_PAGE_SIZE) + 1} /{' '}
                    {Math.max(1, Math.ceil(captures.total / CAPTURE_PAGE_SIZE))}
                  </span>
                  <Button
                    size="sm"
                    variant="ghost"
                    disabled={
                      captureOffset + CAPTURE_PAGE_SIZE >= captures.total ||
                      captureLoading
                    }
                    onClick={() =>
                      setCaptureOffset((value) => value + CAPTURE_PAGE_SIZE)
                    }
                  >
                    {copy.capturesNext}
                  </Button>
                </nav>
              )}
            </div>
          )}

          {view === 'manual' && (
            <div>
              <form onSubmit={submitCapture} className="grid gap-3 lg:grid-cols-[minmax(0,1.2fr)_minmax(0,1fr)]" aria-label={copy.manualCapture}>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-[11px] font-medium text-text-2">
                  {copy.sourceType}
                  <select value={form.sourceType} onChange={(event) => setForm((value) => ({ ...value, sourceType: event.target.value as ManualCaptureForm['sourceType'] }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1">
                    <option value="phone">{copy.sourcePhone}</option>
                    <option value="offline">{copy.sourceOffline}</option>
                    <option value="file">{copy.sourceFile}</option>
                  </select>
                </label>
                <label className="text-[11px] font-medium text-text-2">
                  {copy.submissionId}
                  <input required value={form.submissionId} onChange={(event) => setForm((value) => ({ ...value, submissionId: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 font-mono text-xs text-text-1 focus:ring-2 focus:ring-accent-border" aria-describedby="submission-id-hint" />
                  <span id="submission-id-hint" className="mt-0.5 block text-[10px] font-normal text-text-3">{copy.submissionIdHint}</span>
                </label>
                <label className="sm:col-span-2 text-[11px] font-medium text-text-2">
                  {copy.sourceNote}
                  <textarea required rows={3} value={form.sourceNote} onChange={(event) => setForm((value) => ({ ...value, sourceNote: event.target.value }))} placeholder={copy.sourceNotePlaceholder} className="mt-1 w-full resize-y rounded-input border border-border-1 bg-surface px-2 py-1.5 text-xs text-text-1 placeholder:text-text-3 focus:ring-2 focus:ring-accent-border" />
                </label>
                {form.sourceType === 'file' && (
                  <label className="sm:col-span-2 text-[11px] font-medium text-text-2">
                    {copy.fileReference}
                    <input value={form.fileReference} onChange={(event) => setForm((value) => ({ ...value, fileReference: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1 focus:ring-2 focus:ring-accent-border" />
                  </label>
                )}
              </div>
              <div className="grid gap-2 sm:grid-cols-2">
                <label className="text-[11px] font-medium text-text-2">
                  {copy.owner}
                  <select required value={form.assigneeId} onChange={(event) => setForm((value) => ({ ...value, assigneeId: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1">
                    <option value="">—</option>
                    {assignees.map((item) => <option key={item.id} value={item.id}>{item.label}</option>)}
                  </select>
                </label>
                <label className="text-[11px] font-medium text-text-2">
                  {copy.role}
                  <select required value={form.responsibleRoleCode} onChange={(event) => setForm((value) => ({ ...value, responsibleRoleCode: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1">
                    <option value="">—</option>
                    {ROLES.map((role) => <option key={role} value={role}>{role}</option>)}
                  </select>
                </label>
                <label className="sm:col-span-2 text-[11px] font-medium text-text-2">
                  {copy.nextAction}
                  <input required value={form.nextAction} onChange={(event) => setForm((value) => ({ ...value, nextAction: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1 focus:ring-2 focus:ring-accent-border" />
                </label>
                <label className="text-[11px] font-medium text-text-2">
                  {copy.dueDate}
                  <input type="date" value={form.dueAt} onChange={(event) => setForm((value) => ({ ...value, dueAt: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1" />
                </label>
                <label className="text-[11px] font-medium text-text-2">
                  {copy.waitingFor}
                  <select value={form.waitingPartyType} onChange={(event) => setForm((value) => ({ ...value, waitingPartyType: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1">
                    <option value="">—</option>
                    {WAITING_PARTIES.map((party) => <option key={party} value={party}>{party}</option>)}
                  </select>
                </label>
                <label className="text-[11px] font-medium text-text-2">
                  {copy.waitingFor}
                  <input value={form.waitingPartyName} onChange={(event) => setForm((value) => ({ ...value, waitingPartyName: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1" />
                </label>
                <label className="text-[11px] font-medium text-text-2">
                  {copy.waitingReason}
                  <input value={form.waitingReason} onChange={(event) => setForm((value) => ({ ...value, waitingReason: event.target.value }))} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1" />
                </label>
                <div className="sm:col-span-2 flex flex-wrap items-center gap-3 pt-1">
                  <Button type="submit" variant="primary" disabled={submitting}>{submitting ? copy.creatingCapture : copy.createControlledWork}</Button>
                  <span aria-live="polite" className={`text-xs ${submitError ? 'text-tone-critical-fg' : 'text-tone-success-fg'}`}>{submitError ?? submitMessage}</span>
                </div>
              </div>
              </form>
            </div>
          )}

          {view === 'baseline' && (
            <div>
              <p className="mb-3 max-w-4xl rounded-input border border-border-1 bg-surface px-3 py-2 text-xs leading-5 text-text-2">
                {copy.baselineHelp}
              </p>
              <div className="flex flex-wrap items-end gap-2 border-b border-border-1 pb-3">
                <label className="text-[11px] font-medium text-text-2">{copy.window}<input type="date" value={windowFrom} onChange={(event) => setWindowFrom(event.target.value)} className="ms-2 h-8 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1" /></label>
                <label className="text-[11px] font-medium text-text-2">→<input type="date" value={windowTo} onChange={(event) => setWindowTo(event.target.value)} className="ms-2 h-8 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1" /></label>
                <label className="min-w-[220px] flex-1 text-[11px] font-medium text-text-2">{copy.baselineLabel}<input value={baselineLabel} onChange={(event) => setBaselineLabel(event.target.value)} className="mt-1 h-8 w-full rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1" /></label>
                <Button size="sm" variant="ghost" onClick={() => void loadMetrics()} disabled={metricsLoading}>{copy.refresh}</Button>
                <Button size="sm" variant="primary" onClick={() => void freezeBaseline()} disabled={baselineBusy || metricsDenied || !baselineLabel.trim()}>{baselineBusy ? copy.creatingCapture : copy.freezeBaseline}</Button>
              </div>

              {metricsDenied ? (
                <p className="mt-3 rounded-input border border-tone-attention-bd bg-tone-attention-bg px-3 py-2 text-xs text-tone-attention-fg">{copy.metricsDenied}</p>
              ) : metricsError ? (
                <p className="mt-3 rounded-input border border-tone-critical-bd bg-tone-critical-bg px-3 py-2 text-xs text-tone-critical-fg">{copy.metricsFailed} · {metricsError}</p>
              ) : metricsLoading && !metrics ? (
                <div className="mt-3 h-24 animate-pulse rounded-card bg-active motion-reduce:animate-none" aria-label={copy.loading} />
              ) : (
                <>
                  <div className="mt-3 flex flex-wrap items-center gap-2 text-xs text-text-2">
                    <span className={`rounded-full border px-2 py-0.5 font-medium ${availabilityClass(availability)}`}>
                      {availability === 'available' ? copy.metricsAvailable : availability === 'partial' ? copy.metricsPartial : copy.metricsUnavailable}
                    </span>
                    <span>{copy.window}: {baseline ? `${baseline.windowFrom} → ${baseline.windowTo}` : `${metrics?.window.from ?? queryWindow.from} → ${metrics?.window.to ?? queryWindow.to}`}</span>
                    {unavailableReasonText(baseline?.unavailableReason ?? metrics?.unavailableReason, locale) && <span className="text-tone-attention-fg">{unavailableReasonText(baseline?.unavailableReason ?? metrics?.unavailableReason, locale)}</span>}
                  </div>
                  <div className="mt-3 grid overflow-hidden rounded-card border border-border-1 bg-surface sm:grid-cols-2 xl:grid-cols-5">
                    {metricSource.length ? metricSource.map((metric) => {
                      const evidenceIds = Array.from(new Set([...metric.numeratorCaptureIds, ...metric.denominatorCaptureIds]));
                      return (
                        <article key={metric.code} className="min-h-28 border-b border-border-1 p-3 last:border-b-0 sm:border-e xl:border-b-0">
                          <div className="flex items-start justify-between gap-2">
                            <h3 className="text-xs font-semibold text-text-1">{metricLabel(metric.code, copy)}</h3>
                            <span className={`rounded-full border px-1.5 py-0.5 text-[10px] ${availabilityClass(metric.availability)}`}>{metric.availability}</span>
                          </div>
                          {metricDescription(metric.code, copy) && (
                            <p className="mt-1 text-[10px] leading-4 text-text-3">
                              {metricDescription(metric.code, copy)}
                            </p>
                          )}
                          <p className="mt-2 font-mono text-lg font-semibold tabular-nums text-text-1">{formatMetric(metric, dateLocale, copy.metricsUnavailable)}</p>
                          <p className="mt-1 text-[10px] text-text-3">{copy.denominator}: {metric.denominator ?? '—'} · {copy.sampleSize}: {metric.sampleSize ?? '—'}</p>
                          {unavailableReasonText(metric.unavailableReason, locale) && <p className="mt-1 text-[10px] text-tone-attention-fg">{unavailableReasonText(metric.unavailableReason, locale)}</p>}
                          {evidenceIds.length > 0 && (
                            <button type="button" className="mt-2 text-[11px] font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent" onClick={() => evidenceIds[0] && void openEvidence(evidenceIds[0])}>
                              {copy.openEvidence} · {evidenceIds.length}
                            </button>
                          )}
                        </article>
                      );
                    }) : (
                      <p className="col-span-full px-4 py-6 text-center text-sm text-text-2">{copy.metricsFailed}</p>
                    )}
                  </div>
                </>
              )}
              {baselineMessage && <p className="mt-2 text-xs text-text-2" aria-live="polite">{baselineMessage}</p>}
              {(evidenceLoading || evidence) && (
                <aside className="mt-3 rounded-card border border-border-1 bg-surface p-3" aria-label={copy.evidenceDetail}>
                  <div className="flex items-center justify-between gap-3">
                    <h3 className="text-xs font-semibold text-text-1">{copy.evidenceDetail}</h3>
                    <Button size="sm" variant="ghost" onClick={() => setEvidence(null)}>{copy.closeEvidence}</Button>
                  </div>
                  {evidenceLoading ? <p className="mt-2 text-xs text-text-3">{copy.loading}</p> : evidence ? (
                    <div className="mt-2 grid gap-2 text-xs text-text-2 sm:grid-cols-2">
                      <p><span className="text-text-3">ID</span><br /><span className="break-all font-mono">{evidence.id}</span></p>
                      <p><span className="text-text-3">{copy.disposition}</span><br />{evidence.disposition ?? 'pending'}</p>
                      <div className="sm:col-span-2"><CaptureLink item={evidence} copy={copy} /></div>
                      {ambiguityText(evidence.ambiguity) && <p className="sm:col-span-2 whitespace-pre-wrap break-words text-tone-attention-fg">{ambiguityText(evidence.ambiguity)}</p>}
                    </div>
                  ) : null}
                </aside>
              )}
            </div>
          )}
        </div>
    </section>
  );
}
