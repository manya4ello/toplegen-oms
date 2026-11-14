import {
  applyRfqProductSelection,
  mapRfqProductSearchResponse,
} from './rfq-product-search';

describe('RFQ catalog product search', () => {
  it('keeps the canonical id when selecting a SKU found at the end of a large catalog', () => {
    const [option] = mapRfqProductSearchResponse({
      items: [
        {
          id: '20000000-0000-4000-8000-000000020000',
          internalCode: 'SKU-20000',
          defaultName: 'Deep catalog product',
          manufacturerPartNumber: 'MPN-20000',
          brand: 'Deep Brand',
        },
      ],
    });

    expect(option).toEqual({
      value: '20000000-0000-4000-8000-000000020000',
      label: 'Deep catalog product',
      secondary: 'SKU-20000 · MPN-20000 · Deep Brand',
    });
    expect(applyRfqProductSelection(option!)).toEqual({
      productId: '20000000-0000-4000-8000-000000020000',
      requestedText: 'Deep catalog product',
    });
  });
});
