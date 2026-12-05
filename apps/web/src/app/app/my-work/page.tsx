'use client';

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from '@/components/button';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { useLocale } from '@/components/providers';
import type {
  ControlledWorkItem,
  ControlledWorkResponse,
  ControlledWorkStatus,
} from '@/lib/domain';
import {
  presentTask,
  isRecordedAiDisabled,
  repeatedExceptionHeads,
  rowExceptionReason,
} from '@/lib/task-presentation';
import { TaskCreateModal } from '../my-tasks/task-create-modal';
import { WORK_COUNTER_COPY } from '@/lib/work-counter-copy';
import { isBulkCompletable } from './is-bulk-completable';
import { qualityCopy } from '@/lib/quality-action-copy';

const PAGE_SIZE = 25;

interface Option {
  id: string;
  label: string;
}

interface Filters {
  scope: 'mine' | 'all';
  status: 'active' | ControlledWorkStatus;
  process: string;
  responsibleRole: string;
  responsibleUser: string;
  company: string;
  waitingParty: string;
  exceptionOnly: boolean;
  staleOnly: boolean;
  dueFrom: string;
  dueTo: string;
}

const DEFAULT_FILTERS: Filters = {
  scope: 'mine',
  status: 'active',
  process: '',
  responsibleRole: '',
  responsibleUser: '',
  company: '',
  waitingParty: '',
  exceptionOnly: false,
  staleOnly: false,
  dueFrom: '',
  dueTo: '',
};

const PROCESS_OPTIONS = [
  'corrective_action',
  'general',
  'sales',
  'procurement',
  'logistics',
  'finance',
  'support',
];
const ROLE_OPTIONS = [
  'director',
  'commercial_director',
  'sales_manager',
  'purchaser',
  'logistician',
  'accountant',
  'technologist',
  'system_admin',
];
const WAITING_OPTIONS = ['customer', 'supplier', 'internal', 'system', 'other'];

function entityLabel(item: ControlledWorkItem): string | null {
  return (
    item.salesOrderNo ??
    item.rfqNo ??
    item.quotationNo ??
    item.purchaseOrderNo ??
    item.shipmentNo ??
    item.claimNo ??
    item.companyName
  );
}

function captureIdFor(item: ControlledWorkItem): string | null {
  if (item.captureId) return item.captureId;
  if (
    item.sourceId &&
    [
      'email',
      'messenger',
      'mcp',
      'portal',
      'file',
      'phone',
      'offline',
    ].includes(item.sourceType)
  ) {
    return item.sourceId;
  }
  return null;
}

function statusTone(status: ControlledWorkStatus): string {
  if (status === 'done')
    return 'border-tone-success-bd bg-tone-success-bg text-tone-success-fg';
  if (status === 'waiting')
    return 'border-tone-attention-bd bg-tone-attention-bg text-tone-attention-fg';
  if (status === 'canceled')
    return 'border-tone-neutral-bd bg-tone-neutral-bg text-tone-neutral-fg';
  if (status === 'in_progress')
    return 'border-tone-info-bd bg-tone-info-bg text-tone-info-fg';
  return 'border-border-2 bg-surface-2 text-text-2';
}

function Signal({
  children,
  tone = 'neutral',
}: {
  children: React.ReactNode;
  tone?: 'neutral' | 'critical' | 'attention' | 'purple';
}) {
  const cls =
    tone === 'critical'
      ? 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg'
      : tone === 'attention'
        ? 'border-tone-attention-bd bg-tone-attention-bg text-tone-attention-fg'
        : tone === 'purple'
          ? 'border-tone-purple-bd bg-tone-purple-bg text-tone-purple-fg'
          : 'border-tone-neutral-bd bg-tone-neutral-bg text-tone-neutral-fg';
  return (
    <span
      className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${cls}`}
    >
      {children}
    </span>
  );
}

function SkeletonRows() {
  return (
    <div className="divide-y divide-border-1" aria-hidden="true">
      {Array.from({ length: 7 }, (_, index) => (
        <div
          key={index}
          className="grid min-w-[1080px] grid-cols-[2fr_1.35fr_2fr_1.4fr_110px_150px] gap-4 px-4 py-3"
        >
          {Array.from({ length: 6 }, (_, cell) => (
            <div
              key={cell}
              className="h-4 animate-pulse rounded-input bg-active motion-reduce:animate-none"
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export default function MyWorkPage() {
  const { locale, t } = useLocale();
  const copy = t.pages.myWork;
  const counterCopy = WORK_COUNTER_COPY[locale];
  const [filters, setFilters] = useState<Filters>(DEFAULT_FILTERS);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const [data, setData] = useState<ControlledWorkResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [denied, setDenied] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [users, setUsers] = useState<Option[]>([]);
  const [companies, setCompanies] = useState<Option[]>([]);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkConfirmOpen, setBulkConfirmOpen] = useState(false);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [bulkFeedback, setBulkFeedback] = useState<string | null>(null);
  const selectPageRef = useRef<HTMLInputElement>(null);

  const setFilter = useCallback(
    <K extends keyof Filters>(key: K, value: Filters[K]) => {
      setFilters((current) => ({ ...current, [key]: value }));
      setOffset(0);
    },
    [],
  );

  const queryString = useMemo(() => {
    const query = new URLSearchParams({
      limit: String(PAGE_SIZE),
      offset: String(offset),
      scope: filters.scope,
    });
    if (filters.status !== 'active') query.set('status', filters.status);
    if (filters.process) query.set('process', filters.process);
    if (filters.responsibleRole)
      query.set('responsibleRole', filters.responsibleRole);
    if (filters.responsibleUser)
      query.set('responsibleUser', filters.responsibleUser);
    if (filters.company) query.set('company', filters.company);
    if (filters.waitingParty) query.set('waitingParty', filters.waitingParty);
    if (filters.exceptionOnly) query.set('exception', 'true');
    if (filters.staleOnly) query.set('stale', 'true');
    if (filters.dueFrom) query.set('dueFrom', filters.dueFrom);
    if (filters.dueTo) query.set('dueTo', filters.dueTo);
    if (debouncedSearch.trim()) query.set('search', debouncedSearch.trim());
    return query.toString();
  }, [debouncedSearch, filters, offset]);

  useEffect(() => {
    const timeout = window.setTimeout(() => setDebouncedSearch(search), 300);
    return () => window.clearTimeout(timeout);
  }, [search]);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      setLoading(true);
      setError(null);
      setDenied(false);
      try {
        const response = await fetch(`/api/proxy/work-items?${queryString}`, {
          credentials: 'include',
          cache: 'no-store',
          signal,
        });
        if (response.status === 401 || response.status === 403) {
          setDenied(true);
          return;
        }
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        setData((await response.json()) as ControlledWorkResponse);
      } catch (cause) {
        if (cause instanceof DOMException && cause.name === 'AbortError')
          return;
        setError(cause instanceof Error ? cause.message : copy.failedToLoad);
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [copy.failedToLoad, queryString],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    return () => controller.abort();
  }, [load]);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      fetch('/api/proxy/tasks/assignees', {
        credentials: 'include',
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : null))
        .then(
          (
            payload: {
              items?: Array<{ id: string; displayName: string }>;
            } | null,
          ) => {
            setUsers(
              payload?.items?.map((user) => ({
                id: user.id,
                label: user.displayName,
              })) ?? [],
            );
          },
        ),
      fetch('/api/proxy/companies?limit=200', {
        credentials: 'include',
        signal: controller.signal,
      })
        .then((response) => (response.ok ? response.json() : null))
        .then(
          (
            payload: {
              items?: Array<{
                id: string;
                displayName: string;
                legalName: string;
              }>;
            } | null,
          ) => {
            setCompanies(
              payload?.items?.map((company) => ({
                id: company.id,
                label: company.displayName || company.legalName,
              })) ?? [],
            );
          },
        ),
    ]).catch(() => undefined);
    return () => controller.abort();
  }, []);

  const dateLocale =
    locale === 'ru' ? 'ru-RU' : locale === 'he' ? 'he-IL' : 'en-US';
  const pageCount = Math.max(1, Math.ceil((data?.total ?? 0) / PAGE_SIZE));
  const currentPage = Math.floor(offset / PAGE_SIZE) + 1;
  const statusLabels: Record<ControlledWorkStatus, string> = {
    open: copy.statusOpen,
    in_progress: copy.statusInProgress,
    waiting: copy.statusWaiting,
    done: copy.statusDone,
    canceled: copy.statusCanceled,
  };
  const completableItems = useMemo(
    () => data?.items.filter(isBulkCompletable) ?? [],
    [data?.items],
  );
  const sharedExceptionHeads = useMemo(
    () => repeatedExceptionHeads(data?.items ?? []),
    [data?.items],
  );
  const selectedCount = selectedIds.size;
  const allPageSelected =
    completableItems.length > 0 &&
    completableItems.every((item) => selectedIds.has(item.id));
  const somePageSelected = completableItems.some((item) =>
    selectedIds.has(item.id),
  );

  useEffect(() => {
    const visibleCompletable = new Set(completableItems.map((item) => item.id));
    setSelectedIds((current) => {
      const next = new Set(
        [...current].filter((id) => visibleCompletable.has(id)),
      );
      if (
        next.size === current.size &&
        [...next].every((id) => current.has(id))
      )
        return current;
      return next;
    });
  }, [completableItems]);

  useEffect(() => {
    if (selectPageRef.current) {
      selectPageRef.current.indeterminate =
        somePageSelected && !allPageSelected;
    }
  }, [allPageSelected, somePageSelected]);

  function resetFilters() {
    setFilters(DEFAULT_FILTERS);
    setSearch('');
    setOffset(0);
  }

  function toggleSelected(id: string, checked: boolean) {
    setSelectedIds((current) => {
      const next = new Set(current);
      if (checked) next.add(id);
      else next.delete(id);
      return next;
    });
    setBulkFeedback(null);
  }

  function togglePage(checked: boolean) {
    setSelectedIds(
      checked ? new Set(completableItems.map((item) => item.id)) : new Set(),
    );
    setBulkFeedback(null);
  }

  async function completeSelected() {
    const ids = [...selectedIds];
    if (ids.length === 0) return;
    setBulkSubmitting(true);
    setBulkConfirmOpen(false);
    setBulkFeedback(null);

    const results = await Promise.all(
      ids.map(async (id) => {
        try {
          const response = await fetch(
            `/api/proxy/tasks/${encodeURIComponent(id)}`,
            {
              method: 'PATCH',
              headers: { 'Content-Type': 'application/json' },
              credentials: 'include',
              body: JSON.stringify({ status: 'done' }),
            },
          );
          return { id, ok: response.ok };
        } catch {
          return { id, ok: false };
        }
      }),
    );
    const failedIds = results
      .filter((result) => !result.ok)
      .map((result) => result.id);
    const completed = results.length - failedIds.length;
    setSelectedIds(new Set(failedIds));
    setBulkFeedback(
      failedIds.length === 0
        ? copy.bulkCompleteSuccess.replace('{count}', String(completed))
        : copy.bulkCompletePartial
            .replace('{completed}', String(completed))
            .replace('{failed}', String(failedIds.length)),
    );
    setBulkSubmitting(false);
    await load();
  }

  return (
    <main className="min-h-screen bg-canvas px-4 py-5 text-text-1 sm:px-6">
      <div className="mx-auto max-w-[1560px]">
        <header className="flex flex-col gap-4 border-b border-border-1 pb-4 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h1 className="text-xl font-semibold text-text-1">
              {copy.heading}
            </h1>
            <p className="mt-1 max-w-3xl text-sm text-text-2">
              {copy.subtitle}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div
              className="inline-flex rounded-input border border-border-1 bg-surface-2 p-0.5"
              role="group"
              aria-label={copy.filters}
            >
              {(['mine', 'all'] as const).map((scope) => (
                <button
                  key={scope}
                  type="button"
                  onClick={() => setFilter('scope', scope)}
                  className={`h-7 rounded-[4px] px-3 text-xs font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent ${
                    filters.scope === scope
                      ? 'bg-surface text-text-1 shadow-[var(--shadow-1)]'
                      : 'text-text-2 hover:bg-hover'
                  }`}
                  aria-pressed={filters.scope === scope}
                >
                  {scope === 'mine' ? copy.scopeMine : copy.scopeAll}
                </button>
              ))}
            </div>
            <Button variant="primary" onClick={() => setCreateOpen(true)}>
              {copy.newTask}
            </Button>
          </div>
        </header>

        {data && (
          <div
            className="flex flex-wrap gap-x-4 gap-y-1 border-b border-border-1 py-3 text-xs text-text-2"
            aria-live="polite"
          >
            <span>
              {/* The result count must match the list and its pager, which both
                  use the filtered total (BUG-190). */}
              {copy.results.replace('{total}', String(data.total))}
            </span>
            <span className="text-text-3">
              {filters.scope === 'mine'
                ? counterCopy.myWorkMine
                : counterCopy.myWorkAll}
            </span>
            <span>
              {copy.statusOpen}:{' '}
              <strong className="text-text-1">{data.summary.open}</strong>
            </span>
            <span>
              {copy.statusWaiting}:{' '}
              <strong className="text-text-1">{data.summary.waiting}</strong>
            </span>
            <span>
              {copy.overdue}:{' '}
              <strong className="text-tone-critical-fg">
                {data.summary.overdue}
              </strong>
            </span>
            <span>
              {copy.exception}:{' '}
              <strong className="text-tone-attention-fg">
                {data.summary.exceptions}
              </strong>
            </span>
            <span>
              {copy.uncontrolled}:{' '}
              <strong className="text-tone-purple-fg">
                {data.summary.uncontrolled}
              </strong>
            </span>
          </div>
        )}

        <section
          className="border-b border-border-1 py-3"
          aria-label={copy.filters}
        >
          {selectedCount > 0 ? (
            <div
              className="flex flex-wrap items-center justify-between gap-3 border-b border-accent-border bg-accent-tint px-4 py-2.5"
              aria-live="polite"
            >
              <div>
                <p className="text-xs font-medium text-text-1">
                  {copy.selectedCount.replace('{count}', String(selectedCount))}
                </p>
                {bulkFeedback ? (
                  <p className="mt-0.5 text-[11px] text-tone-critical-fg" role="status">
                    {bulkFeedback}
                  </p>
                ) : null}
              </div>
              <div className="flex items-center gap-2">
                <Button
                  size="sm"
                  variant="ghost"
                  onClick={() => setSelectedIds(new Set())}
                  disabled={bulkSubmitting}
                >
                  {copy.clearSelection}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  onClick={() => setBulkConfirmOpen(true)}
                  disabled={bulkSubmitting}
                >
                  {bulkSubmitting
                    ? copy.completingSelected
                    : copy.completeSelected}
                </Button>
              </div>
            </div>
          ) : bulkFeedback ? (
            <p
              className="border-b border-border-1 bg-surface-2 px-4 py-2.5 text-xs text-text-2"
              role="status"
            >
              {bulkFeedback}
            </p>
          ) : null}
          <div className="flex flex-wrap items-end gap-2">
            <label className="min-w-[220px] flex-1">
              <span className="sr-only">{copy.search}</span>
              <input
                type="search"
                value={search}
                onChange={(event) => {
                  setSearch(event.target.value);
                  setOffset(0);
                }}
                placeholder={copy.search}
                className="h-8 w-full rounded-input border border-border-1 bg-surface px-3 text-[13px] text-text-1 placeholder:text-text-3 focus:border-accent-border focus:outline-none focus:ring-2 focus:ring-accent-border"
              />
            </label>
            <select
              value={filters.status}
              onChange={(event) =>
                setFilter('status', event.target.value as Filters['status'])
              }
              aria-label={copy.colState}
              className="h-8 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1"
            >
              <option value="active">{copy.statusAll}</option>
              {(Object.keys(statusLabels) as ControlledWorkStatus[]).map(
                (status) => (
                  <option key={status} value={status}>
                    {statusLabels[status]}
                  </option>
                ),
              )}
            </select>
            <select
              value={filters.process}
              onChange={(event) => setFilter('process', event.target.value)}
              aria-label={copy.process}
              className="h-8 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1"
            >
              <option value="">
                {copy.process}: {copy.any}
              </option>
              {PROCESS_OPTIONS.map((value) => (
                <option key={value} value={value}>
                  {value === 'corrective_action' ? qualityCopy[locale].title : value}
                </option>
              ))}
            </select>
            <select
              value={filters.responsibleRole}
              onChange={(event) =>
                setFilter('responsibleRole', event.target.value)
              }
              aria-label={copy.role}
              className="h-8 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1"
            >
              <option value="">
                {copy.role}: {copy.any}
              </option>
              {ROLE_OPTIONS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <select
              value={filters.responsibleUser}
              onChange={(event) =>
                setFilter('responsibleUser', event.target.value)
              }
              aria-label={copy.person}
              className="h-8 max-w-[190px] rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1"
            >
              <option value="">
                {copy.person}: {copy.any}
              </option>
              {users.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              value={filters.company}
              onChange={(event) => setFilter('company', event.target.value)}
              aria-label={copy.company}
              className="h-8 max-w-[190px] rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1"
            >
              <option value="">
                {copy.company}: {copy.any}
              </option>
              {companies.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
            <select
              value={filters.waitingParty}
              onChange={(event) =>
                setFilter('waitingParty', event.target.value)
              }
              aria-label={copy.waitingParty}
              className="h-8 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1"
            >
              <option value="">
                {copy.waitingParty}: {copy.any}
              </option>
              {WAITING_OPTIONS.map((value) => (
                <option key={value} value={value}>
                  {value}
                </option>
              ))}
            </select>
            <label className="flex h-8 items-center gap-2 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-2">
              <input
                type="checkbox"
                checked={filters.exceptionOnly}
                onChange={(event) =>
                  setFilter('exceptionOnly', event.target.checked)
                }
              />
              {copy.exceptionOnly}
            </label>
            <label className="flex h-8 items-center gap-2 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-2">
              <input
                type="checkbox"
                checked={filters.staleOnly}
                onChange={(event) =>
                  setFilter('staleOnly', event.target.checked)
                }
              />
              {copy.staleOnly}
            </label>
            <label className="text-[11px] text-text-3">
              {copy.dueFrom}
              <input
                type="date"
                value={filters.dueFrom}
                onChange={(event) => setFilter('dueFrom', event.target.value)}
                className="ms-1 h-8 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1"
              />
            </label>
            <label className="text-[11px] text-text-3">
              {copy.dueTo}
              <input
                type="date"
                value={filters.dueTo}
                onChange={(event) => setFilter('dueTo', event.target.value)}
                className="ms-1 h-8 rounded-input border border-border-1 bg-surface px-2 text-xs text-text-1"
              />
            </label>
            <Button variant="ghost" size="sm" onClick={resetFilters}>
              {copy.clearFilters}
            </Button>
          </div>
        </section>

        <section
          className="mt-4 overflow-hidden rounded-card border border-border-1 bg-surface"
          aria-busy={loading}
        >
          {denied ? (
            <div className="px-6 py-12 text-center">
              <h2 className="text-base font-semibold">{copy.deniedTitle}</h2>
              <p className="mx-auto mt-2 max-w-xl text-sm text-text-2">
                {copy.deniedBody}
              </p>
              {filters.scope === 'all' && (
                <div className="mt-4">
                  <Button onClick={() => setFilter('scope', 'mine')}>
                    {copy.scopeMine}
                  </Button>
                </div>
              )}
            </div>
          ) : error ? (
            <div className="px-6 py-12 text-center">
              <h2 className="text-base font-semibold text-tone-critical-fg">
                {copy.failedToLoad}
              </h2>
              <p className="mt-2 text-sm text-text-2">{error}</p>
              <div className="mt-4">
                <Button onClick={() => void load()}>{copy.retry}</Button>
              </div>
            </div>
          ) : loading && !data ? (
            <>
              <p className="sr-only" aria-live="polite">
                {copy.loading}
              </p>
              <SkeletonRows />
            </>
          ) : data?.items.length === 0 ? (
            <div className="px-6 py-12 text-center">
              <h2 className="text-base font-semibold">{copy.noWorkTitle}</h2>
              <p className="mx-auto mt-2 max-w-xl text-sm text-text-2">
                {copy.noWorkBody}
              </p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              {sharedExceptionHeads.map((notice) => {
                const historical = isRecordedAiDisabled(notice);
                return (
                  <p
                    key={notice}
                    role={historical ? undefined : 'status'}
                    className={`mb-3 rounded-input border px-3 py-2 text-[12px] ${historical ? 'border-border-1 bg-surface-2 text-text-1' : 'border-tone-critical-bd bg-tone-critical-bg text-tone-critical-fg'}`}
                  >
                    {historical ? copy.inboxAiDisabledAtAttempts : notice}
                  </p>
                );
              })}
              <table className="w-full min-w-[1080px] border-collapse text-start text-[13px]">
                <thead className="bg-surface-2 text-[11px] font-semibold text-text-2">
                  <tr>
                    <th
                      scope="col"
                      className="w-10 border-b border-border-1 px-3 py-2 text-center"
                    >
                      <input
                        ref={selectPageRef}
                        type="checkbox"
                        checked={allPageSelected}
                        disabled={completableItems.length === 0}
                        onChange={(event) => togglePage(event.target.checked)}
                        aria-label={copy.selectPage}
                        className="h-4 w-4 rounded border-border-2 accent-accent"
                      />
                    </th>
                    {[
                      copy.colWork,
                      copy.colResponsibility,
                      copy.colNextAction,
                      copy.colWaitingSource,
                      copy.colDue,
                      copy.colState,
                    ].map((label) => (
                      <th
                        key={label}
                        scope="col"
                        className={`border-b border-border-1 px-4 py-2 text-start ${
                          // The State header pins with its column (BUG-194).
                          label === copy.colState
                            ? 'sticky end-0 z-10 bg-surface-2 shadow-[inset_1px_0_0_var(--border-1)]'
                            : ''
                        }`}
                      >
                        {label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody
                  className={
                    loading
                      ? 'opacity-60 transition-opacity motion-reduce:transition-none'
                      : ''
                  }
                >
                  {data?.items.map((item) => {
                    const presentation = presentTask(item, copy);
                    const rowReason = rowExceptionReason(
                      item.exceptionReason,
                      sharedExceptionHeads,
                    );
                    const historical = rowReason && isRecordedAiDisabled(rowReason);
                    return (
                      <tr
                        key={item.id}
                        className="group/row border-b border-border-1 align-top last:border-b-0 hover:bg-hover focus-within:bg-selected"
                      >
                      <td className="w-10 px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={selectedIds.has(item.id)}
                          disabled={!isBulkCompletable(item)}
                          onChange={(event) =>
                            toggleSelected(item.id, event.target.checked)
                          }
                          aria-label={`${copy.selectTask}: ${item.taskNo}`}
                          title={
                            !isBulkCompletable(item)
                              ? copy.notBulkCompletable
                              : undefined
                          }
                          className="h-4 w-4 rounded border-border-2 accent-accent disabled:cursor-not-allowed disabled:opacity-40"
                        />
                      </td>
                      <td className="max-w-[320px] px-4 py-3">
                        <div className="flex items-center gap-2">
                          <Link
                            href={`/app/my-tasks/${item.id}`}
                            className="font-mono text-[11px] text-accent hover:text-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          >
                            {item.taskNo}
                          </Link>
                          {entityLabel(item) && (
                            <span className="truncate text-[11px] text-text-3">
                              {entityLabel(item)}
                            </span>
                          )}
                        </div>
                        <p className="mt-1 font-medium text-text-1">
                          {presentation.title}
                        </p>
                        <p className="mt-1 text-[11px] text-text-3">
                          {item.correctiveAction ? qualityCopy[locale].title : item.processKey ?? 'general'} · {item.sourceType}
                          {item.sourceLabel ? ` — ${item.sourceLabel}` : ''}
                        </p>
                        {item.sourceThreadId ? (
                          <Link
                            href={`/app/inbox?thread=${encodeURIComponent(item.sourceThreadId)}`}
                            className="mt-1 inline-flex items-center gap-1 text-[10.5px] font-medium text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                          >
                            {copy.openSource}
                          </Link>
                        ) : captureIdFor(item) ? (
                          <Link
                            href={`/app/inbox?capture=${encodeURIComponent(captureIdFor(item)!)}`}
                            className="mt-1 inline-flex items-center gap-1 font-mono text-[10.5px] text-accent hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
                            aria-label={`${copy.openCapture}: ${captureIdFor(item)}`}
                          >
                            {copy.captureTrace} ·{' '}
                            {captureIdFor(item)!.slice(0, 8)}
                          </Link>
                        ) : null}
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-text-1">
                          {item.assigneeName ?? copy.noOwner}
                        </p>
                        <p className="mt-1 text-[11px] text-text-3">
                          {item.responsibleRoleCode ?? copy.noRole}
                        </p>
                        <p className="mt-1 text-[11px] text-text-2">
                          {item.executorType ?? '—'}
                          {item.executorName ? ` · ${item.executorName}` : ''}
                        </p>
                      </td>
                      <td className="max-w-[330px] px-4 py-3 text-text-1">
                        {presentation.nextAction ?? (
                          <span className="text-tone-attention-fg">
                            {copy.noNextAction}
                          </span>
                        )}
                        {rowReason && (
                          <p className={`mt-2 text-[11px] ${historical ? 'text-text-2' : 'text-tone-critical-fg'}`}>
                            {historical ? copy.inboxAiDisabledAtAttempt : rowReason}
                          </p>
                        )}
                      </td>
                      <td className="px-4 py-3">
                        {item.status === 'waiting' ? (
                          <>
                            <p className="font-medium text-tone-attention-fg">
                              {item.waitingPartyName ??
                                item.waitingPartyType ??
                                copy.waitingParty}
                            </p>
                            {item.waitingReason && (
                              <p className="mt-1 text-[11px] text-text-3">
                                {item.waitingReason}
                              </p>
                            )}
                          </>
                        ) : (
                          <span className="text-text-3">
                            {item.sourceLabel ?? item.sourceType}
                          </span>
                        )}
                      </td>
                      <td className="whitespace-nowrap px-4 py-3 font-mono text-[11px] text-text-2">
                        {item.dueDate
                          ? new Date(item.dueDate).toLocaleDateString(
                              dateLocale,
                            )
                          : '—'}
                      </td>
                      <td className="sticky end-0 z-10 w-[170px] bg-surface px-4 py-3 shadow-[inset_1px_0_0_var(--border-1)] group-hover/row:bg-hover">
                        <div className="flex flex-wrap gap-1">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${statusTone(item.status)}`}
                          >
                            {statusLabels[item.status]}
                          </span>
                          {!item.isControlled && (
                            <Signal tone="purple">{copy.uncontrolled}</Signal>
                          )}
                          {item.isException && (
                            <Signal tone="attention">{copy.exception}</Signal>
                          )}
                          {item.isOverdue && (
                            <Signal tone="critical">{copy.overdue}</Signal>
                          )}
                          {item.isStale && <Signal>{copy.stale}</Signal>}
                        </div>
                        <Link
                          href={`/app/my-tasks/${item.id}`}
                          className="mt-2 inline-flex text-xs font-medium text-accent hover:text-accent-hover hover:underline"
                        >
                          {copy.openDetails}
                        </Link>
                      </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <footer className="mt-3 flex flex-wrap items-center justify-between gap-3 text-xs text-text-2">
          <span>
            {copy.page
              .replace('{current}', String(currentPage))
              .replace('{total}', String(pageCount))}
          </span>
          <div className="flex gap-2">
            <Button
              size="sm"
              disabled={offset === 0 || loading}
              onClick={() =>
                setOffset((value) => Math.max(0, value - PAGE_SIZE))
              }
            >
              {copy.previous}
            </Button>
            <Button
              size="sm"
              disabled={offset + PAGE_SIZE >= (data?.total ?? 0) || loading}
              onClick={() => setOffset((value) => value + PAGE_SIZE)}
            >
              {copy.next}
            </Button>
          </div>
        </footer>
      </div>

      {createOpen && (
        <TaskCreateModal
          onClose={() => setCreateOpen(false)}
          onCreated={() => {
            setCreateOpen(false);
            void load();
          }}
        />
      )}
      <ConfirmDialog
        open={bulkConfirmOpen}
        title={copy.bulkCompleteTitle}
        body={copy.bulkCompleteBody.replace('{count}', String(selectedCount))}
        confirmLabel={copy.completeSelected}
        cancelLabel={copy.cancel}
        onConfirm={() => void completeSelected()}
        onCancel={() => setBulkConfirmOpen(false)}
      />
    </main>
  );
}
