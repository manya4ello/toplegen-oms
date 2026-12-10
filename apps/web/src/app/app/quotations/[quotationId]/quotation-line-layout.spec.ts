import type { QuotationLayoutRow, QuotationLine } from '@/lib/domain';
import {
  buildQuotationEditorRows,
  createBlankQuotationRow,
  hasQuotationLayoutInvariantFailure,
  serializeQuotationRows,
  summarizeQuotationProductRows,
  validateQuotationEditorRows,
} from './quotation-line-layout';

const lineA: QuotationLine = {
  id: '10000000-0000-4000-8000-000000000001',
  productId: '40000000-0000-4000-8000-000000000001',
  requestedText: 'Insert A',
  productName: 'Product A',
  quantity: 2,
  uom: 'pcs',
  unitPrice: 'USD 10.00',
  lineTotal: 'USD 20.00',
  marginBand: 'healthy',
};

const lineB: QuotationLine = {
  ...lineA,
  id: '10000000-0000-4000-8000-000000000002',
  requestedText: 'Insert B',
  productName: 'Product B',
  quantity: 3,
  lineTotal: 'USD 30.00',
};

describe('quotation line layout model', () => {
  it('renders the exact mixed server layout and joins product rows by lineId', () => {
    const layout: QuotationLayoutRow[] = [
      { id: '20000000-0000-4000-8000-000000000001', type: 'section', text: 'Cutting' },
      { type: 'product', lineId: lineB.id },
      { id: '20000000-0000-4000-8000-000000000002', type: 'note', text: 'Lead time: 2 weeks' },
      { type: 'product', lineId: lineA.id },
    ];

    const rows = buildQuotationEditorRows([lineA, lineB], layout, true);

    expect(rows.map((row) => [row.type, row.data.requestedText])).toEqual([
      ['section', 'Cutting'],
      ['product', 'Insert B'],
      ['note', 'Lead time: 2 weeks'],
      ['product', 'Insert A'],
    ]);
    expect(rows[1]?.data.lineId).toBe(lineB.id);
    expect(rows[1]?.data.productId).toBe(lineB.productId);
    expect(rows.every((row) => row.readOnly === false)).toBe(true);
  });

  it('does not invent persisted IDs for new client rows and omits them on save', () => {
    const product = createBlankQuotationRow('product');
    const section = createBlankQuotationRow('section');

    expect(product.id).toMatch(/^client:/);
    expect(section.id).toMatch(/^client:/);
    expect(product.data.lineId).toBeUndefined();
    expect(section.data.structuralId).toBeUndefined();

    const payload = serializeQuotationRows([
      {
        ...product,
        data: {
          ...product.data,
          requestedText: 'New insert',
          productName: 'Matched insert',
          quantity: 4,
          uom: 'pcs',
        },
      },
      { ...section, data: { ...section.data, requestedText: 'New section' } },
    ]);

    expect(payload).toEqual([
      {
        type: 'product',
        requestedText: 'New insert',
        quantity: 4,
        uom: 'pcs',
      },
      { type: 'section', text: 'New section' },
    ]);
  });

  it('preserves persisted IDs and excludes structural rows from totals', () => {
    const rows = buildQuotationEditorRows(
      [lineA, lineB],
      [
        { type: 'product', lineId: lineA.id },
        { id: '20000000-0000-4000-8000-000000000001', type: 'note', text: 'Excluded' },
        { type: 'product', lineId: lineB.id },
      ],
      true,
    );

    expect(serializeQuotationRows(rows)).toEqual([
      expect.objectContaining({ type: 'product', lineId: lineA.id }),
      {
        type: 'note',
        id: '20000000-0000-4000-8000-000000000001',
        text: 'Excluded',
      },
      expect.objectContaining({ type: 'product', lineId: lineB.id }),
    ]);
    expect(summarizeQuotationProductRows(rows)).toEqual({
      currency: 'USD',
      amount: 50,
      count: 2,
    });
  });

  it('treats an explicit empty layout as authoritative instead of reviving legacy lines', () => {
    expect(buildQuotationEditorRows([lineA], [], true)).toEqual([]);
    expect(buildQuotationEditorRows([lineA], undefined, true)).toHaveLength(1);
  });

  it('keeps an unquantified persisted line editable and serializes null', () => {
    const [pending] = buildQuotationEditorRows([{ ...lineA, quantity: null, lineTotal: '' }], undefined, true);
    expect(validateQuotationEditorRows([pending!])).toBeNull();
    expect(serializeQuotationRows([pending!])[0]).toMatchObject({ lineId: lineA.id, quantity: null });
  });

  it('blocks host save for structural-only and invalid product rows', () => {
    const section = createBlankQuotationRow('section');
    const product = createBlankQuotationRow('product');

    expect(validateQuotationEditorRows([
      { ...section, data: { ...section.data, requestedText: 'Heading' } },
    ])).toBe('product_required');
    expect(validateQuotationEditorRows([product])).toBe('item_required');
    expect(validateQuotationEditorRows([
      {
        ...product,
        data: { ...product.data, requestedText: 'A', quantity: 0, uom: 'pcs' },
      },
    ])).toBe('quantity_invalid');
    expect(validateQuotationEditorRows([
      {
        ...product,
        data: { ...product.data, requestedText: 'A', quantity: 1, uom: '' },
      },
    ])).toBe('uom_required');
  });

  it('rejects partial, reordered, or duplicate authoritative layout projections', () => {
    const valid: QuotationLayoutRow[] = [
      { id: '20000000-0000-4000-8000-000000000001', type: 'section', text: 'Heading' },
      { type: 'product', lineId: lineA.id },
      { id: '20000000-0000-4000-8000-000000000002', type: 'note', text: 'Note' },
      { type: 'product', lineId: lineB.id },
    ];

    expect(hasQuotationLayoutInvariantFailure([lineA, lineB], valid)).toBe(false);
    expect(hasQuotationLayoutInvariantFailure([lineA, lineB], valid.slice(0, 3))).toBe(true);
    expect(hasQuotationLayoutInvariantFailure([lineA, lineB], [
      { type: 'product', lineId: lineB.id },
      { type: 'product', lineId: lineA.id },
    ])).toBe(true);
    expect(hasQuotationLayoutInvariantFailure([lineA, lineB], [
      { type: 'product', lineId: lineA.id },
      { type: 'product', lineId: lineA.id },
    ])).toBe(true);
    expect(hasQuotationLayoutInvariantFailure([lineA, lineB], [
      valid[0]!,
      { id: '20000000-0000-4000-8000-000000000001', type: 'note', text: 'Duplicate structural ID' },
      { type: 'product', lineId: lineA.id },
      { type: 'product', lineId: lineB.id },
    ])).toBe(true);
  });
});
