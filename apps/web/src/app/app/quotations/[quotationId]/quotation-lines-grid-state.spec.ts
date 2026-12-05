import { neutralizeSpreadsheetFormula } from './quotation-lines-grid';

describe('quotation grid stale reload', () => {
  it.each(['=1+1', '+cmd', '-2+3', '@SUM(A1:A2)', '  =1+1'])(
    'neutralizes spreadsheet formula input %s in exported TSV cells',
    (value) => {
      expect(neutralizeSpreadsheetFormula(value)).toBe(`'${value}`);
    },
  );

  it('does not alter ordinary exported text', () => {
    expect(neutralizeSpreadsheetFormula('-42.50')).toBe('-42.50');
    expect(neutralizeSpreadsheetFormula('Insert A')).toBe('Insert A');
  });
});
