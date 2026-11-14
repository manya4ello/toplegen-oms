import * as XLSX from 'xlsx';
import {
  MAX_QUOTATION_IMPORT_BYTES,
  parseQuotationImportMatrix,
  parseQuotationWorkbook,
} from './quotation-line-import';

describe('quotation line import', () => {
  it('detects a header after title rows and maps Hebrew aliases without reordering data', () => {
    const parsed = parseQuotationImportMatrix([
      ['הצעת מחיר'],
      ['פריט', 'מוצר', 'כמות', 'יחידת מידה'],
      ['A-1', 'Insert A', '2', 'יחידה'],
      ['B-2', 'Insert B', 'not-a-number', 'pcs'],
    ]);

    expect(parsed.headerRow).toBe(2);
    expect(parsed.rows.map((row) => row.requestedText)).toEqual(['A-1', 'B-2']);
    expect(parsed.rows[0]).toMatchObject({
      productName: 'Insert A',
      quantity: 2,
      uom: 'יחידה',
      valid: true,
    });
    expect(parsed.rows[1]).toMatchObject({ valid: false });
    expect(parsed.summary).toEqual({ valid: 1, invalid: 1, warnings: 0 });
  });

  it.each([
    [['Item', 'Product', 'Qty', 'UoM'], ['A', 'Alpha', '3', 'pcs']],
    [['Позиция', 'Товар', 'Количество', 'Ед. изм.'], ['Б', 'Бета', '4', 'шт']],
  ])('maps English and Russian header aliases', (header, data) => {
    const parsed = parseQuotationImportMatrix([header, data]);
    expect(parsed.rows[0]).toMatchObject({
      requestedText: data[0],
      productName: data[1],
      quantity: Number(data[2]),
      uom: data[3],
      valid: true,
    });
  });

  it('reads only the first worksheet and rejects oversized files before reading them', async () => {
    const workbook = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([['Item', 'Product', 'Qty', 'UoM'], ['FIRST', 'First', 1, 'pcs']]),
      'First',
    );
    XLSX.utils.book_append_sheet(
      workbook,
      XLSX.utils.aoa_to_sheet([['Item', 'Product', 'Qty', 'UoM'], ['SECOND', 'Second', 2, 'pcs']]),
      'Second',
    );
    const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const parsed = await parseQuotationWorkbook({
      name: 'lines.xlsx',
      size: bytes.byteLength,
      arrayBuffer: async () => bytes,
    });
    expect(parsed.rows).toHaveLength(1);
    expect(parsed.rows[0]?.requestedText).toBe('FIRST');

    const reader = jest.fn(async () => bytes);
    await expect(
      parseQuotationWorkbook({
        name: 'too-large.xlsx',
        size: MAX_QUOTATION_IMPORT_BYTES + 1,
        arrayBuffer: reader,
      }),
    ).rejects.toThrow(/size/i);
    expect(reader).not.toHaveBeenCalled();
  });

  it('rejects formulas and empty or wholly invalid imports', async () => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Item', 'Product', 'Qty', 'UoM'],
      ['A', 'Alpha', 2, 'pcs'],
    ]);
    sheet.C2 = { t: 'n', v: 2, f: '1+1' };
    XLSX.utils.book_append_sheet(workbook, sheet, 'First');
    const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    await expect(
      parseQuotationWorkbook({
        name: 'formula.xlsx',
        size: bytes.byteLength,
        arrayBuffer: async () => bytes,
      }),
    ).rejects.toThrow(/formula/i);
    expect(() => parseQuotationImportMatrix([])).toThrow(/no valid/i);
    expect(() =>
      parseQuotationImportMatrix([
        ['Item', 'Qty', 'UoM'],
        ['', 'bad', 'pcs'],
      ]),
    ).toThrow(/no valid/i);
  });

  it('warns when normalized item/product/quantity/unit rows are duplicated', () => {
    const parsed = parseQuotationImportMatrix([
      ['Item', 'Product', 'Qty', 'UoM'],
      [' Insert A ', ' Product A ', '2', 'PCS'],
      ['insert a', 'product a', '2.0', 'pcs'],
    ]);

    expect(parsed.summary).toEqual({ valid: 2, invalid: 0, warnings: 1 });
    expect(parsed.rows[1]?.issues).toEqual([
      expect.objectContaining({ tier: 'warning', message: expect.stringMatching(/duplicate/i) }),
    ]);
  });

  it('uses raw numeric workbook quantities instead of formatted display text', async () => {
    const workbook = XLSX.utils.book_new();
    const sheet = XLSX.utils.aoa_to_sheet([
      ['Item', 'Product', 'Qty', 'UoM'],
      [123, 'Product 1000', 1000, 'pcs'],
      ['DECIMAL', 'Product decimal', 1.25, 'kg'],
      ['AMBIGUOUS', 'Product ambiguous', '1,000', 'pcs'],
    ]);
    sheet.A2!.z = '000000';
    sheet.C2!.z = '#,##0';
    sheet.C3!.z = '0.00';
    XLSX.utils.book_append_sheet(workbook, sheet, 'First');
    const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    const parsed = await parseQuotationWorkbook({
      name: 'numeric-formatting.xlsx',
      size: bytes.byteLength,
      arrayBuffer: async () => bytes,
    });

    expect(parsed.rows[0]).toMatchObject({ requestedText: '000123', quantity: 1000, valid: true });
    expect(parsed.rows[1]).toMatchObject({ requestedText: 'DECIMAL', quantity: 1.25, valid: true });
    expect(parsed.rows[2]).toMatchObject({ requestedText: 'AMBIGUOUS', quantity: 0, valid: false });
    expect(parsed.rows[2]?.issues).toContainEqual(
      expect.objectContaining({ field: 'quantity', tier: 'error' }),
    );
  });

  it('rejects the original physical range when sheetRows truncates the loaded sheet', async () => {
    const workbook = XLSX.utils.book_new();
    const matrix = [
      ['Item', 'Product', 'Qty', 'UoM'],
      ...Array.from({ length: 1011 }, (_, index) => [`I-${index}`, '', 1, 'pcs']),
    ];
    XLSX.utils.book_append_sheet(workbook, XLSX.utils.aoa_to_sheet(matrix), 'First');
    const bytes = XLSX.write(workbook, { type: 'array', bookType: 'xlsx' }) as ArrayBuffer;

    await expect(
      parseQuotationWorkbook({
        name: 'physical-tail.xlsx',
        size: bytes.byteLength,
        arrayBuffer: async () => bytes,
      }),
    ).rejects.toThrow(/row limit/i);
  });
});
