import {
  buildCustomerPoImportPayload,
  resolveCustomerPoImportIdempotencyKey,
  type CustomerPoImportFormState,
} from './customer-po-import-model';

const form: CustomerPoImportFormState = {
  customerCompanyId: '11111111-1111-4111-8111-111111111111',
  sourceReference: ' PO-42 ',
  sourceIssuedAt: '2026-09-12',
  executionAssessment: 'not_executed',
  currencyCode: 'usd',
  paymentTerms: ' Net 30 ',
  incoterm: ' EXW ',
  lines: [
    {
      requestedText: ' Insert ABC ',
      quantity: '2',
      uom: ' pcs ',
      unitPrice: '125,50',
      productId: '',
    },
    {
      requestedText: '',
      quantity: '1',
      uom: 'pcs',
      unitPrice: '',
      productId: '',
    },
  ],
};

describe('customer PO import form model', () => {
  it.each([
    { field: 'quantity', source: '100000000000.000001' },
    { field: 'quantity', source: '9007199254740993' },
    { field: 'unitPrice', source: '125.500000000000001' },
  ] as const)(
    'refuses source $field "$source" that cannot survive the numeric payload boundary',
    ({ field, source }) => {
      expect(
        buildCustomerPoImportPayload({
          ...form,
          lines: [
            {
              ...form.lines[0]!,
              quantity: '2',
              unitPrice: '1',
              [field]: source,
            },
          ],
        }),
      ).toEqual({ ok: false, issue: 'lines' });
    },
  );

  it.each([
    { quantity: '2', unitPrice: '125,50', expectedQuantity: 2, expectedPrice: 125.5 },
    { quantity: '1.25', unitPrice: '2,00', expectedQuantity: 1.25, expectedPrice: 2 },
  ])(
    'preserves representable quantity "$quantity" and decimal-comma price "$unitPrice"',
    ({ quantity, unitPrice, expectedQuantity, expectedPrice }) => {
      const result = buildCustomerPoImportPayload({
        ...form,
        lines: [{ ...form.lines[0]!, quantity, unitPrice }],
      });

      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('Representable source values should be valid');
      expect(result.value.lines).toEqual([
        {
          requestedText: 'Insert ABC',
          quantity: expectedQuantity,
          uom: 'pcs',
          unitPrice: expectedPrice,
        },
      ]);
    },
  );

  it('keeps source-only lines unmatched and normalizes the manually transcribed payload', () => {
    expect(buildCustomerPoImportPayload(form)).toEqual({
      ok: true,
      value: {
        customerCompanyId: form.customerCompanyId,
        sourceReference: 'PO-42',
        sourceIssuedAt: '2026-09-12',
        executionAssessment: 'not_executed',
        currencyCode: 'USD',
        paymentTerms: 'Net 30',
        incoterm: 'EXW',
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

  it('requires an explicit execution assessment and a valid line before preview', () => {
    expect(
      buildCustomerPoImportPayload({ ...form, executionAssessment: '' }),
    ).toEqual({ ok: false, issue: 'executionAssessment' });
    expect(
      buildCustomerPoImportPayload({
        ...form,
        lines: [{ ...form.lines[0]!, unitPrice: '0' }],
      }),
    ).toEqual({ ok: false, issue: 'lines' });
    expect(
      buildCustomerPoImportPayload({
        ...form,
        lines: [{ ...form.lines[0]!, uom: '' }],
      }),
    ).toEqual({ ok: false, issue: 'lines' });
  });

  it('reuses retry keys only for identical payload and original file bytes', () => {
    const payloadResult = buildCustomerPoImportPayload(form);
    if (!payloadResult.ok) throw new Error('Test payload should be valid');
    const previous = resolveCustomerPoImportIdempotencyKey(
      payloadResult.value,
      {
        name: 'customer-po.pdf',
        size: 10,
        mimeType: 'application/pdf',
        hash: 'a'.repeat(64),
      },
      null,
      () => 'attempt-1',
    );
    expect(
      resolveCustomerPoImportIdempotencyKey(
        payloadResult.value,
        {
          name: 'customer-po.pdf',
          size: 10,
          mimeType: 'application/pdf',
          hash: 'a'.repeat(64),
        },
        previous,
        () => 'attempt-2',
      ),
    ).toBe(previous);
    expect(
      resolveCustomerPoImportIdempotencyKey(
        payloadResult.value,
        {
          name: 'customer-po.pdf',
          size: 10,
          mimeType: 'application/pdf',
          hash: 'b'.repeat(64),
        },
        previous,
        () => 'attempt-2',
      ).key,
    ).toBe('attempt-2');
    expect(
      resolveCustomerPoImportIdempotencyKey(
        payloadResult.value,
        {
          name: 'renamed-po.pdf',
          size: 10,
          mimeType: 'application/pdf',
          hash: 'a'.repeat(64),
        },
        previous,
        () => 'attempt-3',
      ).key,
    ).toBe('attempt-3');
  });
});
