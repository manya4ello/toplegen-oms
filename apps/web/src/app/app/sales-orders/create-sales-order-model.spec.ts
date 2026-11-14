import {
  DIRECT_SALES_ORDER_SOURCE_TYPES,
  DEFAULT_DIRECT_SALES_ORDER_SOURCE_TYPE,
  buildDirectSalesOrderRequest,
  parseDirectSalesOrderReplay,
  parseSalesOrderSourceDuplicate,
  resolveDirectSalesOrderIdempotencyKey,
  shouldUploadDirectSalesOrderSourceDocument,
  type DirectSalesOrderFormState,
} from './create-sales-order-model';

const form: DirectSalesOrderFormState = {
  companyId: '11111111-1111-4111-8111-111111111111',
  companyName: ' Delta Customer ',
  responsibleUser: ' Sales Owner ',
  responsibleUserId: '22222222-2222-4222-8222-222222222222',
  currencyCode: 'usd',
  paymentTerms: ' Net 30 ',
  incoterm: ' EXW ',
  promisedDate: '2099-08-15',
  sourceType: 'manual_commitment',
  sourceReference: ' PO-42 ',
  approvalDecision: 'approved',
  approvalReason: ' Customer commitment verified ',
  notes: ' Prioritize stock allocation ',
};

describe('buildDirectSalesOrderRequest', () => {
  it('keeps already-issued customer POs out of generic order source options', () => {
    expect(DIRECT_SALES_ORDER_SOURCE_TYPES).not.toContain(
      'customer_purchase_order',
    );
    expect(DEFAULT_DIRECT_SALES_ORDER_SOURCE_TYPE).toBe('manual_commitment');
    expect(DIRECT_SALES_ORDER_SOURCE_TYPES).toContain(
      DEFAULT_DIRECT_SALES_ORDER_SOURCE_TYPE,
    );
  });

  it('builds the complete commitment payload without browser-supplied approver identity', () => {
    const result = buildDirectSalesOrderRequest(form, [
      {
        requestedText: ' Insert ABC ',
        quantity: 2,
        uom: ' pcs ',
        unitPrice: '125,50',
      },
      { requestedText: '', quantity: 1, uom: 'pcs', unitPrice: '' },
    ]);

    expect(result).toEqual({
      ok: true,
      value: {
        customerCompanyName: 'Delta Customer',
        customerCompanyId: form.companyId,
        responsibleUser: 'Sales Owner',
        responsibleUserId: form.responsibleUserId,
        currencyCode: 'USD',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
        promisedDate: '2099-08-15',
        sourceType: 'manual_commitment',
        sourceReference: 'PO-42',
        approvalContext: {
          decision: 'approved',
          reason: 'Customer commitment verified',
        },
        notes: 'Prioritize stock allocation',
        lines: [
          {
            requestedText: 'Insert ABC',
            quantity: 2,
            uom: 'pcs',
            unitPrice: 125.5,
          },
        ],
      },
    });
  });

  it.each([
    ['company', { companyId: '' }],
    ['owner', { responsibleUserId: '' }],
    ['sourceReference', { sourceReference: '' }],
    ['approvalReason', { approvalReason: '' }],
  ] as const)('reports missing %s evidence', (issue, patch) => {
    expect(
      buildDirectSalesOrderRequest(
        { ...form, ...patch },
        [{ requestedText: 'Line', quantity: 1, uom: 'pcs', unitPrice: '10' }],
      ),
    ).toEqual({ ok: false, issue });
  });

  it('rejects an empty or commercially invalid line set', () => {
    expect(
      buildDirectSalesOrderRequest(form, [
        { requestedText: 'Line', quantity: 0, uom: 'pcs', unitPrice: '-1' },
      ]),
    ).toEqual({ ok: false, issue: 'lines' });
  });

  it('rejects a direct order whose line price is zero', () => {
    expect(
      buildDirectSalesOrderRequest(form, [
        { requestedText: 'Line', quantity: 1, uom: 'pcs', unitPrice: '0' },
      ]),
    ).toEqual({ ok: false, issue: 'lines' });
  });
});

// BUG-205 (plan U6): the create form must send a durable Idempotency-Key and
// show a found duplicate instead of a raw error. Both are decided here as
// pure functions precisely so this file can pin the contract without
// rendering create-sales-order-button.tsx or hitting a live API.
describe('resolveDirectSalesOrderIdempotencyKey', () => {
  const lines = [
    { requestedText: 'Insert ABC', quantity: 2, uom: 'pcs', unitPrice: '125.50' },
  ];

  /** The same pure builder the button calls on every render via useMemo. */
  function builtRequest(formPatch: Partial<DirectSalesOrderFormState> = {}) {
    const result = buildDirectSalesOrderRequest({ ...form, ...formPatch }, lines);
    if (!result.ok) throw new Error('fixture must build a valid request');
    return result.value;
  }

  it('mints a key from the supplied generator, so the request carries an Idempotency-Key', () => {
    const createKey = jest.fn(() => 'key-1');
    const submission = resolveDirectSalesOrderIdempotencyKey(
      builtRequest(),
      null,
      createKey,
    );
    expect(submission.key).toBe('key-1');
    expect(createKey).toHaveBeenCalledTimes(1);
  });

  it('two submits without editing the form send the same key', () => {
    const first = resolveDirectSalesOrderIdempotencyKey(
      builtRequest(),
      null,
      () => 'key-1',
    );
    // Re-built from the same, unedited form: a fresh object, identical
    // content — exactly what the button's useMemo recomputes on a retry.
    const second = resolveDirectSalesOrderIdempotencyKey(
      builtRequest(),
      first,
      () => 'key-2',
    );
    expect(second.key).toBe('key-1');
  });

  it('editing any field changes the key on the next submit', () => {
    const first = resolveDirectSalesOrderIdempotencyKey(
      builtRequest(),
      null,
      () => 'key-1',
    );
    const editedReference = resolveDirectSalesOrderIdempotencyKey(
      builtRequest({ sourceReference: 'PO-43' }),
      first,
      () => 'key-2',
    );
    expect(editedReference.key).toBe('key-2');

    const editedNotes = resolveDirectSalesOrderIdempotencyKey(
      builtRequest({ notes: 'Different note' }),
      first,
      () => 'key-3',
    );
    expect(editedNotes.key).toBe('key-3');
  });

  it('a non-409 failure leaves the key intact, because the caller never clears it on failure', () => {
    const attempt1 = resolveDirectSalesOrderIdempotencyKey(
      builtRequest(),
      null,
      () => 'key-1',
    );
    // The component's catch block for a non-409 failure does not touch the
    // ref, so the next render passes the same `previous` back in here with
    // the same, unedited request — this call stands in for that retry.
    const retryAfterFailure = resolveDirectSalesOrderIdempotencyKey(
      builtRequest(),
      attempt1,
      () => 'key-2',
    );
    expect(retryAfterFailure.key).toBe('key-1');
  });
});

describe('parseSalesOrderSourceDuplicate', () => {
  const duplicateBody = {
    code: 'SALES_ORDER_SOURCE_DUPLICATE',
    message: 'This customer document is already recorded as SO-2026-0042',
    salesOrderId: '33333333-3333-4333-8333-333333333333',
    orderNo: 'SO-2026-0042',
  };

  it('yields the existing order number and id on a 409 duplicate refusal', () => {
    expect(parseSalesOrderSourceDuplicate(409, duplicateBody)).toEqual({
      salesOrderId: duplicateBody.salesOrderId,
      orderNo: duplicateBody.orderNo,
    });
  });

  it('yields the canonical order on a 409 source conflict', () => {
    expect(
      parseSalesOrderSourceDuplicate(409, {
        ...duplicateBody,
        code: 'SALES_ORDER_SOURCE_CONFLICT',
      }),
    ).toEqual({
      salesOrderId: duplicateBody.salesOrderId,
      orderNo: duplicateBody.orderNo,
    });
  });

  it('yields nothing for a 409 with any other code, so the generic error is used instead', () => {
    expect(
      parseSalesOrderSourceDuplicate(409, {
        code: 'IDEMPOTENCY_CONFLICT',
        message: 'Idempotency-Key was already used with a different request',
      }),
    ).toBeNull();
  });

  it('yields nothing for a non-409 status even when the body carries the duplicate code', () => {
    expect(parseSalesOrderSourceDuplicate(400, duplicateBody)).toBeNull();
    expect(parseSalesOrderSourceDuplicate(500, duplicateBody)).toBeNull();
  });

  it('yields nothing for a malformed or incomplete body', () => {
    expect(parseSalesOrderSourceDuplicate(409, null)).toBeNull();
    expect(parseSalesOrderSourceDuplicate(409, undefined)).toBeNull();
    expect(parseSalesOrderSourceDuplicate(409, 'plain text')).toBeNull();
    expect(
      parseSalesOrderSourceDuplicate(409, { code: 'SALES_ORDER_SOURCE_DUPLICATE' }),
    ).toBeNull();
  });
});

describe('parseDirectSalesOrderReplay', () => {
  it('extracts the canonical order from a successful replay response', () => {
    expect(
      parseDirectSalesOrderReplay({
        replayed: true,
        order: {
          id: '33333333-3333-4333-8333-333333333333',
          orderNo: 'SO-2026-0042',
        },
      }),
    ).toEqual({
      salesOrderId: '33333333-3333-4333-8333-333333333333',
      orderNo: 'SO-2026-0042',
    });
  });

  it('rejects ordinary creates and malformed replay responses', () => {
    expect(parseDirectSalesOrderReplay({ replayed: false, order: {} })).toBeNull();
    expect(parseDirectSalesOrderReplay({ replayed: true, order: {} })).toBeNull();
    expect(parseDirectSalesOrderReplay(null)).toBeNull();
  });
});

describe('shouldUploadDirectSalesOrderSourceDocument', () => {
  it('skips uploading source evidence when the server replayed an existing order', () => {
    expect(shouldUploadDirectSalesOrderSourceDocument(true)).toBe(false);
    expect(shouldUploadDirectSalesOrderSourceDocument(false)).toBe(true);
  });
});
