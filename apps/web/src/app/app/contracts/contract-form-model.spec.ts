import type { ContractItem, ContractKind } from '@/lib/domain';
import {
  buildCreateContractRequest,
  buildUpdateContractRequest,
  contractToFormState,
  emptyContractFormState,
  isContractVoidedConflict,
  parseContractNumberDuplicate,
  resolveContractIdempotencyKey,
  type ContractFormState,
} from './contract-form-model';

const COMPANY_ID = '11111111-1111-4111-8111-111111111111';

function validForm(overrides: Partial<ContractFormState> = {}): ContractFormState {
  return {
    number: '220526-DEL',
    kind: 'sales',
    status: 'active',
    signedOn: '2026-05-22',
    validFrom: '2026-06-01',
    validUntil: '2027-05-31',
    ceilingAmount: '10000000',
    currencyCode: 'EUR',
    notes: 'Framework agreement',
    ...overrides,
  };
}

describe('buildCreateContractRequest', () => {
  it('builds the request with the company id and chosen initial status', () => {
    const result = buildCreateContractRequest(COMPANY_ID, validForm());

    expect(result).toEqual({
      ok: true,
      value: {
        number: '220526-DEL',
        kind: 'sales',
        signedOn: '2026-05-22',
        validFrom: '2026-06-01',
        validUntil: '2027-05-31',
        ceilingAmount: '10000000',
        currencyCode: 'EUR',
        notes: 'Framework agreement',
        companyId: COMPANY_ID,
        status: 'active',
      },
    });
  });

  it('trims the paper number and folds the currency code to upper case', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ number: '  220526-DEL  ', currencyCode: 'eur' }),
    );

    expect(result).toMatchObject({
      ok: true,
      value: { number: '220526-DEL', currencyCode: 'EUR' },
    });
  });

  it('omits every optional field left blank rather than sending empty strings', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({
        signedOn: '',
        validFrom: '',
        validUntil: '',
        ceilingAmount: '',
        currencyCode: '',
        notes: '',
      }),
    );

    expect(result).toEqual({
      ok: true,
      value: {
        number: '220526-DEL',
        kind: 'sales',
        companyId: COMPANY_ID,
        status: 'active',
      },
    });
  });

  it('refuses a blank number', () => {
    expect(buildCreateContractRequest(COMPANY_ID, validForm({ number: '   ' }))).toEqual({
      ok: false,
      issue: 'number',
    });
  });

  it('refuses a number over 120 characters', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ number: 'x'.repeat(121) }),
    );
    expect(result).toEqual({ ok: false, issue: 'number' });
  });

  it('accepts a number at exactly the 120-character limit', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ number: 'x'.repeat(120) }),
    );
    expect(result.ok).toBe(true);
  });

  it('refuses a kind outside the set', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ kind: 'lease' as ContractKind }),
    );
    expect(result).toEqual({ ok: false, issue: 'kind' });
  });

  it('refuses a status other than draft or active on create', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ status: 'closed' }),
    );
    expect(result).toEqual({ ok: false, issue: 'status' });
  });

  it('accepts draft as the initial status', () => {
    const result = buildCreateContractRequest(COMPANY_ID, validForm({ status: 'draft' }));
    expect(result).toMatchObject({ ok: true, value: { status: 'draft' } });
  });

  it('refuses validUntil before validFrom', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ validFrom: '2026-06-01', validUntil: '2026-05-31' }),
    );
    expect(result).toEqual({ ok: false, issue: 'validityRange' });
  });

  it('accepts validUntil equal to validFrom', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ validFrom: '2026-06-01', validUntil: '2026-06-01' }),
    );
    expect(result.ok).toBe(true);
  });

  it('accepts one side of the validity range alone', () => {
    expect(
      buildCreateContractRequest(COMPANY_ID, validForm({ validFrom: '2026-06-01', validUntil: '' })).ok,
    ).toBe(true);
    expect(
      buildCreateContractRequest(COMPANY_ID, validForm({ validFrom: '', validUntil: '2027-05-31' })).ok,
    ).toBe(true);
  });

  it('refuses a ceiling amount without a currency', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ ceilingAmount: '1000', currencyCode: '' }),
    );
    expect(result).toEqual({ ok: false, issue: 'currencyCode' });
  });

  it('refuses a currency without a ceiling amount', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ ceilingAmount: '', currencyCode: 'EUR' }),
    );
    expect(result).toEqual({ ok: false, issue: 'ceilingAmount' });
  });

  it('accepts neither ceiling amount nor currency', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ ceilingAmount: '', currencyCode: '' }),
    );
    expect(result.ok).toBe(true);
  });

  it.each(['0', '-500', '12.345', 'abc', '1e3'])(
    'refuses a malformed or non-positive ceiling amount: %s',
    (amount) => {
      const result = buildCreateContractRequest(
        COMPANY_ID,
        validForm({ ceilingAmount: amount, currencyCode: 'EUR' }),
      );
      expect(result).toEqual({ ok: false, issue: 'ceilingAmount' });
    },
  );

  it('accepts a ceiling amount with up to two fraction digits', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ ceilingAmount: '1234.5', currencyCode: 'EUR' }),
    );
    expect(result.ok).toBe(true);
  });

  it('refuses a currency code that is not three letters', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ ceilingAmount: '100', currencyCode: 'EU' }),
    );
    expect(result).toEqual({ ok: false, issue: 'currencyCode' });
  });

  it('refuses notes over 4000 characters', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ notes: 'x'.repeat(4001) }),
    );
    expect(result).toEqual({ ok: false, issue: 'notes' });
  });

  it('accepts notes at exactly the 4000-character limit', () => {
    const result = buildCreateContractRequest(
      COMPANY_ID,
      validForm({ notes: 'x'.repeat(4000) }),
    );
    expect(result.ok).toBe(true);
  });
});

describe('buildUpdateContractRequest', () => {
  it('builds the same fields as create but without companyId or status', () => {
    const result = buildUpdateContractRequest(validForm());

    expect(result).toEqual({
      ok: true,
      value: {
        number: '220526-DEL',
        kind: 'sales',
        signedOn: '2026-05-22',
        validFrom: '2026-06-01',
        validUntil: '2027-05-31',
        ceilingAmount: '10000000',
        currencyCode: 'EUR',
        notes: 'Framework agreement',
      },
    });
  });

  it('applies the same validation rules as create (e.g. the validity range)', () => {
    const result = buildUpdateContractRequest(
      validForm({ validFrom: '2026-06-01', validUntil: '2026-05-31' }),
    );
    expect(result).toEqual({ ok: false, issue: 'validityRange' });
  });

  it('does not require a status, unlike create', () => {
    // `status` is part of ContractFormState but ignored by the update
    // builder — an invalid value here must not surface as an issue.
    const result = buildUpdateContractRequest(validForm({ status: 'closed' }));
    expect(result.ok).toBe(true);
  });
});

describe('emptyContractFormState / contractToFormState', () => {
  it('starts a fresh form with sales/active and the given default currency', () => {
    expect(emptyContractFormState('EUR')).toEqual({
      number: '',
      kind: 'sales',
      status: 'active',
      signedOn: '',
      validFrom: '',
      validUntil: '',
      ceilingAmount: '',
      currencyCode: 'EUR',
      notes: '',
    });
  });

  it('seeds the edit form from a loaded contract, slicing full timestamps to plain dates', () => {
    const contract: ContractItem = {
      id: 'contract-1',
      companyId: 'company-1',
      companyName: 'Belmont LLC',
      contractNo: 'CTR-2026-0001',
      number: '220526-DEL',
      kind: 'sales',
      status: 'active',
      signedOn: '2026-05-22T00:00:00.000Z',
      validFrom: '2026-06-01T00:00:00.000Z',
      validUntil: '2027-05-31T00:00:00.000Z',
      ceilingAmount: '10000000',
      currencyCode: 'EUR',
      notes: 'Framework agreement',
      createdByUserId: 'u1',
      createdByName: 'Dana Cohen',
      createdAt: '2026-05-22T08:00:00.000Z',
      updatedAt: '2026-05-22T08:00:00.000Z',
      voidedAt: null,
      voidedByUserId: null,
      voidedByName: null,
      voidReason: null,
      isExpired: false,
    };

    expect(contractToFormState(contract)).toEqual({
      number: '220526-DEL',
      kind: 'sales',
      status: 'active',
      signedOn: '2026-05-22',
      validFrom: '2026-06-01',
      validUntil: '2027-05-31',
      ceilingAmount: '10000000',
      currencyCode: 'EUR',
      notes: 'Framework agreement',
    });
  });

  it('leaves optional fields blank instead of "null" when the contract has none set', () => {
    const contract: ContractItem = {
      id: 'contract-2',
      companyId: 'company-1',
      companyName: 'Belmont LLC',
      contractNo: 'CTR-2026-0002',
      number: '99',
      kind: 'purchase',
      status: 'draft',
      signedOn: null,
      validFrom: null,
      validUntil: null,
      ceilingAmount: null,
      currencyCode: null,
      notes: null,
      createdByUserId: 'u1',
      createdByName: 'Dana Cohen',
      createdAt: '2026-05-22T08:00:00.000Z',
      updatedAt: '2026-05-22T08:00:00.000Z',
      voidedAt: null,
      voidedByUserId: null,
      voidedByName: null,
      voidReason: null,
      isExpired: false,
    };

    expect(contractToFormState(contract)).toMatchObject({
      signedOn: '',
      validFrom: '',
      validUntil: '',
      ceilingAmount: '',
      currencyCode: '',
      notes: '',
    });
  });
});

describe('resolveContractIdempotencyKey', () => {
  it('mints a new key for a first attempt', () => {
    const submission = resolveContractIdempotencyKey({ a: 1 }, null, () => 'key-1');
    expect(submission).toEqual({ key: 'key-1', requestSignature: JSON.stringify({ a: 1 }) });
  });

  it('reuses the key when the request body is unchanged, so a retry replays instead of double-submitting', () => {
    const first = resolveContractIdempotencyKey({ a: 1 }, null, () => 'key-1');
    const second = resolveContractIdempotencyKey({ a: 1 }, first, () => 'key-2');
    expect(second).toBe(first);
  });

  it('mints a fresh key once the request body actually changes', () => {
    const first = resolveContractIdempotencyKey({ a: 1 }, null, () => 'key-1');
    const second = resolveContractIdempotencyKey({ a: 2 }, first, () => 'key-2');
    expect(second).toEqual({ key: 'key-2', requestSignature: JSON.stringify({ a: 2 }) });
  });
});

describe('parseContractNumberDuplicate (D2)', () => {
  it('recognizes the named duplicate conflict', () => {
    const result = parseContractNumberDuplicate(409, {
      code: 'CONTRACT_NUMBER_DUPLICATE',
      message: 'Contract 220526-DEL already exists',
      existingContractId: 'contract-9',
      existingContractNo: 'CTR-2026-0009',
    });

    expect(result).toEqual({
      existingContractId: 'contract-9',
      existingContractNo: 'CTR-2026-0009',
    });
  });

  it.each([
    [404, { code: 'CONTRACT_NUMBER_DUPLICATE', existingContractId: 'c', existingContractNo: 'CTR-1' }],
    [409, { code: 'SOME_OTHER_CODE', existingContractId: 'c', existingContractNo: 'CTR-1' }],
    [409, { code: 'CONTRACT_NUMBER_DUPLICATE', existingContractNo: 'CTR-1' }],
    [409, { code: 'CONTRACT_NUMBER_DUPLICATE', existingContractId: 'c' }],
    [409, null],
    [409, 'not an object'],
  ] as const)('treats an unrecognized shape as a generic failure, not a duplicate: %j / %j', (status, body) => {
    expect(parseContractNumberDuplicate(status, body)).toBeNull();
  });
});

describe('isContractVoidedConflict', () => {
  it('recognizes the voided-contract conflict', () => {
    expect(isContractVoidedConflict(409, { code: 'CONTRACT_VOIDED' })).toBe(true);
  });

  it.each([
    [404, { code: 'CONTRACT_VOIDED' }],
    [409, { code: 'CONTRACT_NUMBER_DUPLICATE' }],
    [409, null],
  ] as const)('does not misread other conflicts as the voided one: %j / %j', (status, body) => {
    expect(isContractVoidedConflict(status, body)).toBe(false);
  });
});
