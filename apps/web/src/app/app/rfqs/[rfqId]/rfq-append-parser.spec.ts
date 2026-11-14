import { parseAppendLines } from './rfq-append-parser';

describe('RFQ clipboard additions', () => {
  it('parses Excel CRLF, quoted multiline text and decimal comma', () => {
    expect(parseAppendLines('"Drill\nA"\t2,5\tpcs\r\n"A ""quoted"" tool"\t3\tset\r\n')).toEqual([
      { requestedText: 'Drill\nA', quantity: 2.5, uom: 'pcs' }, { requestedText: 'A "quoted" tool', quantity: 3, uom: 'set' },
    ]);
  });
  it('supports typed descriptions with the established defaults', () => {
    expect(parseAppendLines('Drill\nInsert')).toEqual([
      { requestedText: 'Drill', quantity: 1, uom: 'pcs' }, { requestedText: 'Insert', quantity: 1, uom: 'pcs' },
    ]);
  });
  it.each(['', 'Tool\t0', 'Tool\t-1', 'Tool\tNaN', 'Tool\t1.00001', 'Tool\t1.00000001', '\t2\tpcs', '"Unclosed', 'A\t1\tpcs\textra'])('rejects malformed rows %s', text => {
    expect(() => parseAppendLines(text)).toThrow();
  });
});
