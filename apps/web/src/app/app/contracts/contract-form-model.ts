import type { ContractItem, ContractKind, ContractStatus } from '@/lib/domain';

/**
 * Shared shape behind both the create and the edit form — the same fields
 * the API accepts on `POST /contracts` and `PATCH /contracts/:id` (U2), plus
 * `status`, which only the create form offers (status afterwards moves
 * through `PATCH /contracts/:id/status` and `/void`, never through this
 * request body).
 */
export interface ContractFormState {
  number: string;
  kind: ContractKind;
  status: ContractStatus;
  signedOn: string;
  validFrom: string;
  validUntil: string;
  ceilingAmount: string;
  currencyCode: string;
  notes: string;
}

export type ContractValidationIssue =
  | 'number'
  | 'kind'
  | 'status'
  | 'validityRange'
  | 'ceilingAmount'
  | 'currencyCode'
  | 'notes';

export interface ContractFieldsRequest {
  number: string;
  kind: ContractKind;
  signedOn?: string;
  validFrom?: string;
  validUntil?: string;
  ceilingAmount?: string;
  currencyCode?: string;
  notes?: string;
}

export interface CreateContractRequest extends ContractFieldsRequest {
  companyId: string;
  status: 'draft' | 'active';
}

export type UpdateContractRequest = ContractFieldsRequest;

export type BuildContractRequestResult<T> =
  | { ok: true; value: T }
  | { ok: false; issue: ContractValidationIssue };

const CEILING_AMOUNT_RE = /^\d+(\.\d{1,2})?$/;
const CURRENCY_CODE_RE = /^[A-Z]{3}$/;

/**
 * Validation mirrors U2's service rules exactly (`number` non-empty after
 * trimming, at most 120 characters; `kind` in the set; `validUntil` not
 * before `validFrom` when both are given; `ceilingAmount`/`currencyCode`
 * both present or both absent, amount a positive decimal with at most two
 * fraction digits, currency matching `^[A-Z]{3}$`; `notes` at most 4000
 * characters) so a bad submission is caught before the request leaves the
 * browser, with the server as the final authority either way.
 *
 * Unlike the API's `normalizeSourceReference`, this does not normalize
 * `number` for the duplicate check — that comparison happens server-side;
 * the form only trims it for storage the way the operator typed it.
 */
function buildContractFields(
  form: ContractFormState,
): BuildContractRequestResult<ContractFieldsRequest> {
  const number = form.number.trim();
  if (!number || number.length > 120) {
    return { ok: false, issue: 'number' };
  }
  if (form.kind !== 'sales' && form.kind !== 'purchase') {
    return { ok: false, issue: 'kind' };
  }

  const validFrom = form.validFrom.trim();
  const validUntil = form.validUntil.trim();
  if (validFrom && validUntil && validUntil < validFrom) {
    return { ok: false, issue: 'validityRange' };
  }

  const ceilingAmount = form.ceilingAmount.trim();
  const currencyCode = form.currencyCode.trim().toUpperCase();
  if (Boolean(ceilingAmount) !== Boolean(currencyCode)) {
    return { ok: false, issue: ceilingAmount ? 'currencyCode' : 'ceilingAmount' };
  }
  if (ceilingAmount) {
    if (!CEILING_AMOUNT_RE.test(ceilingAmount) || Number(ceilingAmount) <= 0) {
      return { ok: false, issue: 'ceilingAmount' };
    }
    if (!CURRENCY_CODE_RE.test(currencyCode)) {
      return { ok: false, issue: 'currencyCode' };
    }
  }

  const notes = form.notes.trim();
  if (notes.length > 4000) {
    return { ok: false, issue: 'notes' };
  }

  const signedOn = form.signedOn.trim();

  return {
    ok: true,
    value: {
      number,
      kind: form.kind,
      ...(signedOn ? { signedOn } : {}),
      ...(validFrom ? { validFrom } : {}),
      ...(validUntil ? { validUntil } : {}),
      ...(ceilingAmount ? { ceilingAmount } : {}),
      ...(currencyCode ? { currencyCode } : {}),
      ...(notes ? { notes } : {}),
    },
  };
}

export function buildCreateContractRequest(
  companyId: string,
  form: ContractFormState,
): BuildContractRequestResult<CreateContractRequest> {
  if (form.status !== 'draft' && form.status !== 'active') {
    return { ok: false, issue: 'status' };
  }
  const fields = buildContractFields(form);
  if (!fields.ok) return fields;
  return {
    ok: true,
    value: { ...fields.value, companyId, status: form.status },
  };
}

export function buildUpdateContractRequest(
  form: ContractFormState,
): BuildContractRequestResult<UpdateContractRequest> {
  return buildContractFields(form);
}

export function emptyContractFormState(defaultCurrency = ''): ContractFormState {
  return {
    number: '',
    kind: 'sales',
    status: 'active',
    signedOn: '',
    validFrom: '',
    validUntil: '',
    ceilingAmount: '',
    currencyCode: defaultCurrency,
    notes: '',
  };
}

/**
 * Seeds the edit form from the loaded contract. API date fields are
 * date-only in meaning but travel as full ISO timestamps on the wire (the
 * same shape `direct-trade-records` uses) — sliced to `YYYY-MM-DD` here so
 * they drop straight into an `<input type="date">`.
 */
export function contractToFormState(contract: ContractItem): ContractFormState {
  return {
    number: contract.number,
    kind: contract.kind,
    status: contract.status,
    signedOn: contract.signedOn ? contract.signedOn.slice(0, 10) : '',
    validFrom: contract.validFrom ? contract.validFrom.slice(0, 10) : '',
    validUntil: contract.validUntil ? contract.validUntil.slice(0, 10) : '',
    ceilingAmount: contract.ceilingAmount ?? '',
    currencyCode: contract.currencyCode ?? '',
    notes: contract.notes ?? '',
  };
}

export interface ContractSubmission {
  key: string;
  requestSignature: string;
}

/**
 * One Idempotency-Key per distinct request body, reused across retries of
 * the same attempt and regenerated only when the content actually changes —
 * mirrors `resolveDirectSalesOrderIdempotencyKey` (BUG-205, plan U6).
 */
export function resolveContractIdempotencyKey<T>(
  request: T,
  previous: ContractSubmission | null,
  createKey: () => string,
): ContractSubmission {
  const requestSignature = JSON.stringify(request);
  if (previous && previous.requestSignature === requestSignature) {
    return previous;
  }
  return { key: createKey(), requestSignature };
}

export interface ContractNumberDuplicate {
  existingContractId: string;
  existingContractNo: string;
}

/**
 * The server refuses a second contract with the same paper number for the
 * same company with `409 { code: 'CONTRACT_NUMBER_DUPLICATE',
 * existingContractId, existingContractNo }` (plan D2). Anything else — a
 * different status, a different code, or a body missing either field — is a
 * generic failure, not a named duplicate: the owner decision (D2) is to show
 * what was found and refuse the second contract, and an unrecognized
 * conflict must never be silently treated as one.
 */
export function parseContractNumberDuplicate(
  status: number,
  body: unknown,
): ContractNumberDuplicate | null {
  if (status !== 409) return null;
  if (!body || typeof body !== 'object') return null;
  const record = body as Record<string, unknown>;
  if (record.code !== 'CONTRACT_NUMBER_DUPLICATE') return null;
  if (typeof record.existingContractId !== 'string' || !record.existingContractId) {
    return null;
  }
  if (typeof record.existingContractNo !== 'string' || !record.existingContractNo) {
    return null;
  }
  return {
    existingContractId: record.existingContractId,
    existingContractNo: record.existingContractNo,
  };
}

/**
 * `PATCH /contracts/:id` answers `409 { code: 'CONTRACT_VOIDED' }` once a
 * contract is voided (D3: void is final). Recognized so the form can show
 * its own localized copy instead of whatever English message the API sent.
 */
export function isContractVoidedConflict(status: number, body: unknown): boolean {
  if (status !== 409) return false;
  if (!body || typeof body !== 'object') return false;
  return (body as Record<string, unknown>).code === 'CONTRACT_VOIDED';
}
