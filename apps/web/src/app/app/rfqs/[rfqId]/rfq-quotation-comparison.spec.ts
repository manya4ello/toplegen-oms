import { compareRfqQuotationLines } from './rfq-quotation-comparison';

const rfqLines = [{ id: 'rfq-1' }, { id: 'rfq-2' }, { id: 'rfq-3' }];

it('matches only explicit RFQ line IDs and identifies omitted lines when provenance is complete', () => {
  expect(compareRfqQuotationLines(rfqLines, [
    { id: 'quote-a', rfqLineId: 'rfq-1' },
    { id: 'quote-b', rfqLineId: 'rfq-1' },
    { id: 'quote-c', rfqLineId: 'rfq-3' },
  ])).toEqual([
    { rfqLineId: 'rfq-1', quotationLineIds: ['quote-a', 'quote-b'], coverage: 'quoted_in_revision' },
    { rfqLineId: 'rfq-2', quotationLineIds: [], coverage: 'not_in_revision' },
    { rfqLineId: 'rfq-3', quotationLineIds: ['quote-c'], coverage: 'quoted_in_revision' },
  ]);
});

it('does not infer coverage of an old unlinked revision from text or line order', () => {
  expect(compareRfqQuotationLines(rfqLines, [{ id: 'quote-a' }]).map((line) => line.coverage))
    .toEqual(['unknown', 'unknown', 'unknown']);
});

it('does not claim all RFQ lines were omitted from an empty sent snapshot', () => {
  expect(compareRfqQuotationLines(rfqLines, []).map((line) => line.coverage))
    .toEqual(['unknown', 'unknown', 'unknown']);
});

it('preserves known matches while marking other lines unknown with partial provenance', () => {
  expect(compareRfqQuotationLines(rfqLines, [
    { id: 'quote-a', rfqLineId: 'rfq-1' },
    { id: 'quote-b' },
  ]).map((line) => line.coverage)).toEqual([
    'quoted_in_revision', 'unknown', 'unknown',
  ]);
});

it('does not treat a quotation line pointing outside the RFQ as evidence of coverage', () => {
  expect(compareRfqQuotationLines(rfqLines, [
    { id: 'quote-a', rfqLineId: 'another-rfq-line' },
  ]).map((line) => line.coverage)).toEqual(['unknown', 'unknown', 'unknown']);
});
