'use client';

import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import { AutocompleteSelect } from '@/components/autocomplete-select';
import { Button } from '@/components/button';
import { useLocale } from '@/components/providers';
import {
  DIRECT_SALES_ORDER_SOURCE_TYPES,
  DEFAULT_DIRECT_SALES_ORDER_SOURCE_TYPE,
  buildDirectSalesOrderRequest,
  parseDirectSalesOrderReplay,
  parseSalesOrderSourceDuplicate,
  resolveDirectSalesOrderIdempotencyKey,
  shouldUploadDirectSalesOrderSourceDocument,
  type DirectSalesOrderFormState,
  type DirectSalesOrderLineState,
  type DirectSalesOrderSourceType,
  type DirectSalesOrderSubmission,
  type DirectSalesOrderValidationIssue,
  type SalesOrderSourceDuplicate,
} from './create-sales-order-model';
import { SalesOrderDuplicateNotice } from './sales-order-duplicate-notice';

interface QuotationOption {
  id: string;
  quotationNo: string;
  requesterCompanyName: string;
  totalAmount: string;
}

interface CompanyOption {
  id: string;
  displayName: string;
}

interface UserOption {
  id: string;
  displayName: string;
  login: string;
}

interface ProductOption {
  id: string;
  internalCode: string;
  defaultName: string;
}

type Mode = 'from_quotation' | 'direct';

const SOURCE_TYPES: readonly DirectSalesOrderSourceType[] =
  DIRECT_SALES_ORDER_SOURCE_TYPES;

const CONTROL_CLASS =
  'h-8 w-full rounded-input border border-border-1 bg-surface px-3 text-sm text-text-1 outline-none transition placeholder:text-text-3 focus-visible:ring-2 focus-visible:ring-accent-border disabled:cursor-not-allowed disabled:opacity-50';
const MAX_SOURCE_DOCUMENT_SIZE = 25 * 1024 * 1024;

function emptyLine(): DirectSalesOrderLineState {
  return { requestedText: '', quantity: 1, uom: 'pcs', unitPrice: '' };
}

function initialForm(defaultCurrency: string): DirectSalesOrderFormState {
  return {
    companyId: '',
    companyName: '',
    responsibleUser: '',
    responsibleUserId: '',
    currencyCode: defaultCurrency,
    paymentTerms: 'Net 30',
    incoterm: 'EXW',
    promisedDate: '',
    sourceType: DEFAULT_DIRECT_SALES_ORDER_SOURCE_TYPE,
    sourceReference: '',
    approvalDecision: 'not_required',
    approvalReason: '',
    notes: '',
  };
}

function lineTotal(line: DirectSalesOrderLineState): number {
  const price = Number.parseFloat(line.unitPrice.replace(',', '.'));
  return Number.isFinite(price) ? price * line.quantity : 0;
}

export function CreateSalesOrderButton({
  defaultCurrency,
  activeCurrencies,
}: {
  defaultCurrency: string;
  activeCurrencies: string[];
}) {
  const router = useRouter();
  const formId = useId().replace(/:/g, '');
  const { locale, t } = useLocale();
  const copy = t.pages.salesOrders.createOrder;
  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('from_quotation');
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [validationIssue, setValidationIssue] =
    useState<DirectSalesOrderValidationIssue | null>(null);
  // BUG-205: the existing order found on a 409 duplicate refusal. Kept apart
  // from `error` because it is a named, actionable result, not a generic
  // failure — and it must never grow a "create anyway" control (KTD7, owner
  // decision: refuse the duplicate rather than offer to proceed).
  const [duplicate, setDuplicate] = useState<SalesOrderSourceDuplicate | null>(
    null,
  );
  const [quotations, setQuotations] = useState<QuotationOption[]>([]);
  const [selectedId, setSelectedId] = useState('');
  const [companies, setCompanies] = useState<CompanyOption[]>([]);
  const [users, setUsers] = useState<UserOption[]>([]);
  const [products, setProducts] = useState<ProductOption[]>([]);
  const [form, setForm] = useState<DirectSalesOrderFormState>(() =>
    initialForm(defaultCurrency),
  );
  const [lines, setLines] = useState<DirectSalesOrderLineState[]>([emptyLine()]);
  const [sourceDocument, setSourceDocument] = useState<File | null>(null);
  // Minted once per distinct request body and reused across retries so a
  // resend is a genuine idempotent replay, not a fresh attempt the server
  // has to disambiguate (BUG-205).
  const submissionKeyRef = useRef<DirectSalesOrderSubmission | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    const load = async (url: string) => {
      const response = await fetch(url, {
        credentials: 'include',
        signal: controller.signal,
      });
      if (!response.ok) throw new Error(`${response.status}`);
      return response.json() as Promise<{ items: unknown[] }>;
    };
    Promise.all([
      load('/api/proxy/quotations?status=accepted&limit=100'),
      load('/api/proxy/companies?roles=customer&limit=200'),
      load('/api/proxy/tasks/assignees'),
      load('/api/proxy/products?limit=500'),
    ])
      .then(([quotationResult, companyResult, userResult, productResult]) => {
        setQuotations((quotationResult.items as QuotationOption[]) ?? []);
        setCompanies((companyResult.items as CompanyOption[]) ?? []);
        setUsers((userResult.items as UserOption[]) ?? []);
        setProducts((productResult.items as ProductOption[]) ?? []);
      })
      .catch((loadError: unknown) => {
        if ((loadError as { name?: string }).name !== 'AbortError') {
          setError(copy.errors.load);
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [copy.errors.load, open]);

  const companyOptions = useMemo(
    () => companies.map((company) => ({ value: company.id, label: company.displayName })),
    [companies],
  );
  const userOptions = useMemo(
    () => users.map((user) => ({ value: user.id, label: user.displayName, secondary: user.login })),
    [users],
  );
  const currencyOptions = useMemo(
    () =>
      Array.from(
        new Set(
          [defaultCurrency, ...activeCurrencies]
            .map((currency) => currency.trim().toUpperCase())
            .filter(Boolean),
        ),
      ),
    [activeCurrencies, defaultCurrency],
  );
  const directOrderRequest = useMemo(
    () => (mode === 'direct' ? buildDirectSalesOrderRequest(form, lines) : null),
    [form, lines, mode],
  );
  const directOrderIsValid = directOrderRequest?.ok ?? false;
  const total = lines.reduce((sum, line) => sum + lineTotal(line), 0);
  const numberLocale = locale === 'he' ? 'he-IL' : locale === 'en' ? 'en-US' : 'ru-RU';
  const formattedTotal = new Intl.NumberFormat(numberLocale, {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(total);

  function closeForm() {
    setOpen(false);
    setError(null);
    setValidationIssue(null);
    setDuplicate(null);
    submissionKeyRef.current = null;
  }

  function updateLine(index: number, patch: Partial<DirectSalesOrderLineState>) {
    setLines((current) =>
      current.map((line, lineIndex) =>
        lineIndex === index ? { ...line, ...patch } : line,
      ),
    );
  }

  async function handleSubmit(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError(null);
    setValidationIssue(null);
    setDuplicate(null);

    try {
      let response: Response;
      if (mode === 'from_quotation') {
        if (!selectedId) {
          setError(copy.errors.quotation);
          return;
        }
        response = await fetch(
          `/api/proxy/sales-orders/from-quotation/${selectedId}`,
          { method: 'POST', credentials: 'include' },
        );
      } else {
        if (sourceDocument && sourceDocument.size > MAX_SOURCE_DOCUMENT_SIZE) {
          setError(copy.errors.sourceDocumentTooLarge);
          return;
        }
        const request = directOrderRequest;
        if (!request) {
          return;
        }
        if (!request.ok) {
          setValidationIssue(request.issue);
          setError(copy.errors[request.issue]);
          return;
        }
        const submission = resolveDirectSalesOrderIdempotencyKey(
          request.value,
          submissionKeyRef.current,
          () => crypto.randomUUID(),
        );
        submissionKeyRef.current = submission;
        response = await fetch('/api/proxy/sales-orders', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'Idempotency-Key': submission.key,
          },
          credentials: 'include',
          body: JSON.stringify(request.value),
        });
      }

      if (!response.ok) {
        const body: unknown = await response.json().catch(() => null);
        // BUG-205: a duplicate refusal is a result to show, not an error to
        // throw — it has to survive past the generic catch below with the
        // form untouched, so the operator can open the existing order or
        // correct the reference and resubmit. Any other code falls through
        // to the generic message so an unrecognized conflict is never
        // swallowed.
        if (mode === 'direct') {
          const found = parseSalesOrderSourceDuplicate(response.status, body);
          if (found) {
            setDuplicate(found);
            return;
          }
        }
        const record = (body ?? {}) as { message?: string | string[] };
        const message = Array.isArray(record.message)
          ? record.message.join(' ')
          : record.message;
        throw new Error(message || copy.errors.create);
      }

      const data = (await response.json()) as {
        replayed?: boolean;
        order?: { id: string; orderNo?: string };
      };
      if (mode === 'direct') {
        const replay = parseDirectSalesOrderReplay(data);
        if (replay) {
          setDuplicate(replay);
          return;
        }
      }
      let sourceUploadFailed = false;
      if (
        mode === 'direct' &&
        shouldUploadDirectSalesOrderSourceDocument(data.replayed === true) &&
        sourceDocument &&
        data.order?.id
      ) {
        try {
          const payload = new FormData();
          payload.append('file', sourceDocument);
          payload.append('entityType', 'sales_order');
          payload.append('entityId', data.order.id);
          if (data.order.orderNo) payload.append('entityLabel', data.order.orderNo);
          payload.append('category', 'signed_document');
          payload.append('notes', 'Original customer commitment document');
          const uploadResponse = await fetch('/api/proxy/attachments/upload', {
            method: 'POST',
            credentials: 'include',
            headers: { 'Idempotency-Key': crypto.randomUUID() },
            body: payload,
          });
          sourceUploadFailed = !uploadResponse.ok;
        } catch {
          sourceUploadFailed = true;
        }
      }
      setOpen(false);
      setForm(initialForm(defaultCurrency));
      setLines([emptyLine()]);
      setSourceDocument(null);
      setSelectedId('');
      submissionKeyRef.current = null;
      if (data.order?.id) {
        router.push(
          `/app/sales-orders/${data.order.id}${sourceUploadFailed ? '?sourceUpload=failed' : ''}`,
        );
      }
      else router.refresh();
    } catch (submitError) {
      setError(
        submitError instanceof Error ? submitError.message : copy.errors.create,
      );
    } finally {
      setSaving(false);
    }
  }

  if (!open) {
    return (
      <Button variant="primary" onClick={() => setOpen(true)}>
        {copy.button}
      </Button>
    );
  }

  return (
    <section
      aria-labelledby={`${formId}-title`}
      className="rounded-modal border border-border-1 bg-surface p-4 md:p-5"
    >
      <div className="flex items-center justify-between gap-3">
        <h2 id={`${formId}-title`} className="text-base font-semibold text-text-1">
          {copy.title}
        </h2>
        <Button variant="ghost" onClick={closeForm} disabled={saving}>
          {copy.cancel}
        </Button>
      </div>

      <div
        className="mt-4 inline-flex w-full rounded-input border border-border-1 bg-surface-2 p-0.5 sm:w-auto"
        aria-label={copy.title}
      >
        {(
          [
            ['from_quotation', copy.fromQuotation],
            ['direct', copy.direct],
          ] as const
        ).map(([value, label]) => (
          <button
            key={value}
            type="button"
            aria-pressed={mode === value}
            onClick={() => {
              setMode(value);
              setError(null);
              setValidationIssue(null);
            }}
            className={`h-7 flex-1 rounded-input px-3 text-xs font-medium transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border sm:flex-none ${
              mode === value
                ? 'bg-surface text-text-1 shadow-flat'
                : 'text-text-2 hover:bg-hover'
            }`}
          >
            {label}
          </button>
        ))}
      </div>

      <form onSubmit={handleSubmit} className="mt-4 space-y-5" noValidate>
        {mode === 'from_quotation' ? (
          <div className="max-w-3xl">
            <label
              htmlFor={`${formId}-quotation`}
              className="mb-1.5 block text-xs font-medium text-text-2"
            >
              {copy.acceptedQuotation} <span aria-hidden="true">*</span>
            </label>
            <select
              id={`${formId}-quotation`}
              value={selectedId}
              onChange={(event) => setSelectedId(event.target.value)}
              disabled={loading}
              required
              aria-invalid={Boolean(error && !selectedId) || undefined}
              className={CONTROL_CLASS}
            >
              <option value="">
                {loading
                  ? copy.loading
                  : quotations.length === 0
                    ? copy.noAcceptedQuotations
                    : copy.chooseQuotation}
              </option>
              {quotations.map((quotation) => (
                <option key={quotation.id} value={quotation.id}>
                  {quotation.quotationNo} · {quotation.requesterCompanyName} ·{' '}
                  {quotation.totalAmount}
                </option>
              ))}
            </select>
          </div>
        ) : (
          <>
            <fieldset className="grid gap-4 border-0 p-0 sm:grid-cols-2">
              <legend className="sr-only">{copy.customer}</legend>
              <div>
                <label
                  htmlFor={`${formId}-company`}
                  className="mb-1.5 block text-xs font-medium text-text-2"
                >
                  {copy.customer} <span aria-hidden="true">*</span>
                </label>
                <AutocompleteSelect
                  inputId={`${formId}-company`}
                  value={form.companyId}
                  options={companyOptions}
                  disabled={loading}
                  required
                  ariaInvalid={validationIssue === 'company'}
                  placeholder={copy.chooseCompany}
                  clearLabel={copy.clearSelection}
                  loadingLabel={copy.loading}
                  noResultsLabel={copy.noResults}
                  typeToSearchLabel={copy.typeToSearch}
                  moreResultsLabel={(count) =>
                    copy.moreResults.replace('{count}', String(count))
                  }
                  onChange={(companyId, companyName) =>
                    setForm((current) => ({
                      ...current,
                      companyId,
                      companyName,
                    }))
                  }
                />
              </div>
              <div>
                <label
                  htmlFor={`${formId}-owner`}
                  className="mb-1.5 block text-xs font-medium text-text-2"
                >
                  {copy.owner} <span aria-hidden="true">*</span>
                </label>
                <AutocompleteSelect
                  inputId={`${formId}-owner`}
                  value={form.responsibleUserId}
                  options={userOptions}
                  disabled={loading}
                  required
                  ariaInvalid={validationIssue === 'owner'}
                  placeholder={copy.chooseUser}
                  clearLabel={copy.clearSelection}
                  loadingLabel={copy.loading}
                  noResultsLabel={copy.noResults}
                  typeToSearchLabel={copy.typeToSearch}
                  moreResultsLabel={(count) =>
                    copy.moreResults.replace('{count}', String(count))
                  }
                  onChange={(responsibleUserId, responsibleUser) =>
                    setForm((current) => ({
                      ...current,
                      responsibleUserId,
                      responsibleUser,
                    }))
                  }
                />
              </div>
            </fieldset>

            <fieldset className="grid gap-4 border-0 p-0 sm:grid-cols-2 lg:grid-cols-4">
              <legend className="sr-only">{copy.paymentTerms}</legend>
              <div>
                <label htmlFor={`${formId}-currency`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.currency}
                </label>
                <select
                  id={`${formId}-currency`}
                  value={form.currencyCode}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, currencyCode: event.target.value }))
                  }
                  className={CONTROL_CLASS}
                >
                  {currencyOptions.map((currency) => (
                    <option key={currency} value={currency}>
                      {currency}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formId}-promised-date`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.promisedDate}
                </label>
                <input
                  id={`${formId}-promised-date`}
                  type="date"
                  value={form.promisedDate}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, promisedDate: event.target.value }))
                  }
                  className={CONTROL_CLASS}
                />
              </div>
              <div>
                <label htmlFor={`${formId}-payment-terms`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.paymentTerms} <span aria-hidden="true">*</span>
                </label>
                <input
                  id={`${formId}-payment-terms`}
                  value={form.paymentTerms}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, paymentTerms: event.target.value }))
                  }
                  required
                  className={CONTROL_CLASS}
                />
              </div>
              <div>
                <label htmlFor={`${formId}-incoterm`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.incoterm} <span aria-hidden="true">*</span>
                </label>
                <input
                  id={`${formId}-incoterm`}
                  value={form.incoterm}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, incoterm: event.target.value }))
                  }
                  required
                  className={CONTROL_CLASS}
                />
              </div>
            </fieldset>

            <fieldset className="grid gap-4 border-0 border-t border-border-1 p-0 pt-4 sm:grid-cols-2">
              <legend className="sr-only">{copy.sourceType}</legend>
              <div>
                <label htmlFor={`${formId}-source-type`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.sourceType} <span aria-hidden="true">*</span>
                </label>
                <select
                  id={`${formId}-source-type`}
                  value={form.sourceType}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      sourceType: event.target.value as DirectSalesOrderSourceType,
                    }))
                  }
                  className={CONTROL_CLASS}
                >
                  {SOURCE_TYPES.map((sourceType) => (
                    <option key={sourceType} value={sourceType}>
                      {copy.sourceTypes[sourceType]}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label htmlFor={`${formId}-source-reference`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.sourceReference} <span aria-hidden="true">*</span>
                </label>
                <input
                  id={`${formId}-source-reference`}
                  value={form.sourceReference}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, sourceReference: event.target.value }))
                  }
                  placeholder={copy.sourceReferencePlaceholder}
                  required
                  aria-invalid={validationIssue === 'sourceReference' || undefined}
                  className={CONTROL_CLASS}
                />
              </div>
              <div className="sm:col-span-2">
                <label htmlFor={`${formId}-source-document`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.sourceDocument}
                </label>
                <div className="flex flex-wrap items-center gap-3 rounded-input border border-border-1 bg-surface-2 px-3 py-3">
                  <input
                    id={`${formId}-source-document`}
                    type="file"
                    accept=".pdf,.png,.jpg,.jpeg,.webp,.doc,.docx,.xls,.xlsx,.csv,.txt"
                    className="sr-only"
                    onChange={(event) => {
                      const file = event.target.files?.[0] ?? null;
                      setSourceDocument(file);
                      setError(null);
                      event.target.value = '';
                    }}
                  />
                  <label
                    htmlFor={`${formId}-source-document`}
                    className="cursor-pointer rounded-input border border-border-2 bg-surface px-3 py-1.5 text-xs font-medium text-text-1 transition hover:border-accent-border hover:bg-hover focus-within:ring-2 focus-within:ring-accent-border"
                  >
                    {sourceDocument ? copy.replaceSourceDocument : copy.chooseSourceDocument}
                  </label>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-text-1">
                      {sourceDocument?.name ?? copy.noSourceDocument}
                    </p>
                    <p className="mt-0.5 text-xs leading-5 text-text-3">{copy.sourceDocumentHint}</p>
                  </div>
                  {sourceDocument ? (
                    <button
                      type="button"
                      onClick={() => setSourceDocument(null)}
                      className="rounded-input px-2 py-1 text-xs font-medium text-text-2 transition hover:bg-tone-critical-bg hover:text-tone-critical-fg"
                    >
                      {copy.removeSourceDocument}
                    </button>
                  ) : null}
                </div>
              </div>
              <div>
                <label htmlFor={`${formId}-approval-decision`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.approvalDecision} <span aria-hidden="true">*</span>
                </label>
                <select
                  id={`${formId}-approval-decision`}
                  value={form.approvalDecision}
                  onChange={(event) =>
                    setForm((current) => ({
                      ...current,
                      approvalDecision: event.target.value as DirectSalesOrderFormState['approvalDecision'],
                    }))
                  }
                  className={CONTROL_CLASS}
                >
                  <option value="not_required">{copy.approvalNotRequired}</option>
                  <option value="approved">{copy.approvalApproved}</option>
                </select>
              </div>
              <div>
                <label htmlFor={`${formId}-approval-reason`} className="mb-1.5 block text-xs font-medium text-text-2">
                  {copy.approvalReason} <span aria-hidden="true">*</span>
                </label>
                <input
                  id={`${formId}-approval-reason`}
                  value={form.approvalReason}
                  onChange={(event) =>
                    setForm((current) => ({ ...current, approvalReason: event.target.value }))
                  }
                  placeholder={copy.approvalReasonPlaceholder}
                  required
                  aria-invalid={validationIssue === 'approvalReason' || undefined}
                  className={CONTROL_CLASS}
                />
              </div>
              <p className="text-xs leading-5 text-text-3 sm:col-span-2">
                {copy.evidenceHint}
              </p>
            </fieldset>

            <div>
              <div className="mb-2 flex items-center justify-between gap-3">
                <span className="text-xs font-medium text-text-2">
                  {copy.lines} <span aria-hidden="true">*</span>
                </span>
                <Button
                  size="sm"
                  onClick={() => setLines((current) => [...current, emptyLine()])}
                >
                  {copy.addLine}
                </Button>
              </div>
              <div className="overflow-x-auto rounded-card border border-border-1">
                <table className="min-w-[720px] w-full text-sm">
                  <thead className="bg-surface-2 text-[11px] font-semibold uppercase tracking-[0.025em] text-text-2">
                    <tr className="border-b border-border-1">
                      <th className="px-3 py-2 text-start">{copy.description}</th>
                      <th className="w-24 px-3 py-2 text-end">{copy.quantity}</th>
                      <th className="w-24 px-3 py-2 text-start">{copy.uom}</th>
                      <th className="w-32 px-3 py-2 text-end">{copy.unitPrice}</th>
                      <th className="w-32 px-3 py-2 text-end">{copy.amount}</th>
                      <th className="w-10 px-2 py-2"><span className="sr-only">{copy.removeLine.replace('{number}', '')}</span></th>
                    </tr>
                  </thead>
                  <tbody>
                    {lines.map((line, index) => {
                      const amount = lineTotal(line);
                      return (
                        <tr key={index} className="border-b border-border-1 last:border-b-0">
                          <td className="p-1.5">
                            <select
                              value={line.productId ?? ''}
                              onChange={(event) => {
                                const product = products.find(
                                  (item) => item.id === event.target.value,
                                );
                                updateLine(index, {
                                  productId: product?.id,
                                  productName: product?.defaultName,
                                  requestedText:
                                    product?.defaultName || line.requestedText,
                                });
                              }}
                              aria-label={`${copy.productPlaceholder} ${index + 1}`}
                              className={`${CONTROL_CLASS} mb-1.5`}
                            >
                              <option value="">{copy.productPlaceholder}</option>
                              {products.map((product) => (
                                <option key={product.id} value={product.id}>
                                  {product.internalCode} · {product.defaultName}
                                </option>
                              ))}
                            </select>
                            <input
                              value={line.requestedText}
                              onChange={(event) => updateLine(index, { requestedText: event.target.value })}
                              placeholder={copy.productPlaceholder}
                              aria-label={`${copy.description} ${index + 1}`}
                              className={CONTROL_CLASS}
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              type="number"
                              min="0.000001"
                              step="any"
                              value={line.quantity}
                              onChange={(event) => updateLine(index, { quantity: Number(event.target.value) })}
                              aria-label={`${copy.quantity} ${index + 1}`}
                              className={`${CONTROL_CLASS} text-end tnum`}
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              value={line.uom}
                              onChange={(event) => updateLine(index, { uom: event.target.value })}
                              aria-label={`${copy.uom} ${index + 1}`}
                              className={CONTROL_CLASS}
                            />
                          </td>
                          <td className="p-1.5">
                            <input
                              inputMode="decimal"
                              value={line.unitPrice}
                              onChange={(event) => updateLine(index, { unitPrice: event.target.value })}
                              placeholder="0.00"
                              aria-label={`${copy.unitPrice} ${index + 1}`}
                              className={`${CONTROL_CLASS} text-end tnum`}
                            />
                          </td>
                          <td className="px-3 py-2 text-end font-medium text-text-1 tnum">
                            {amount > 0
                              ? `${form.currencyCode} ${new Intl.NumberFormat(numberLocale, {
                                  minimumFractionDigits: 2,
                                  maximumFractionDigits: 2,
                                }).format(amount)}`
                              : '—'}
                          </td>
                          <td className="px-1 py-1.5 text-center">
                            {lines.length > 1 && (
                              <button
                                type="button"
                                onClick={() =>
                                  setLines((current) => current.filter((_, lineIndex) => lineIndex !== index))
                                }
                                aria-label={copy.removeLine.replace('{number}', String(index + 1))}
                                className="h-7 w-7 rounded-input text-text-3 transition hover:bg-tone-critical-bg hover:text-tone-critical-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-border"
                              >
                                ×
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                  <tfoot className="border-t border-border-1 bg-surface-2">
                    <tr>
                      <td colSpan={4} className="px-3 py-2 text-end text-xs font-medium text-text-2">
                        {copy.total}
                      </td>
                      <td className="px-3 py-2 text-end font-semibold text-text-1 tnum">
                        {form.currencyCode} {formattedTotal}
                      </td>
                      <td />
                    </tr>
                  </tfoot>
                </table>
              </div>
            </div>

            <div>
              <label htmlFor={`${formId}-notes`} className="mb-1.5 block text-xs font-medium text-text-2">
                {copy.notes}
              </label>
              <input
                id={`${formId}-notes`}
                value={form.notes}
                onChange={(event) =>
                  setForm((current) => ({ ...current, notes: event.target.value }))
                }
                placeholder={copy.notesPlaceholder}
                className={CONTROL_CLASS}
              />
            </div>
          </>
        )}

        {error && (
          <p
            id={`${formId}-error`}
            role="alert"
            className="rounded-input border border-tone-critical-bd bg-tone-critical-bg px-3 py-2 text-sm text-tone-critical-fg"
          >
            {error}
          </p>
        )}

        {duplicate && (
          <SalesOrderDuplicateNotice
            copy={copy.duplicate}
            duplicate={duplicate}
            sourceFileName={sourceDocument?.name}
          />
        )}

        <Button
          type="submit"
          variant="primary"
          disabled={
            saving ||
            loading ||
            (mode === 'from_quotation' ? !selectedId : !directOrderIsValid)
          }
        >
          {saving ? copy.creating : copy.submit}
        </Button>
      </form>
    </section>
  );
}
