import { renderToStaticMarkup } from 'react-dom/server';
import { AwardConversionPanel } from './comparison-matrix';

jest.mock('next/navigation', () => ({
  useRouter: () => ({ refresh: jest.fn() }),
}));

describe('award-backed purchase-order conversion UI', () => {
  it('explains the supplier and currency split before conversion', () => {
    const html = renderToStaticMarkup(
      <AwardConversionPanel
        converting={false}
        error={null}
        purchaseOrders={[]}
        onConvert={jest.fn()}
      />,
    );

    expect(html).toContain('Supplier awards are approved');
    expect(html).toContain('Separate suppliers, currencies');
    expect(html).toContain('Create purchase orders');
  });

  it('renders every created purchase order as a traceable destination', () => {
    const html = renderToStaticMarkup(
      <AwardConversionPanel
        converting={false}
        error={null}
        onConvert={jest.fn()}
        purchaseOrders={[
          {
            id: '11111111-1111-4111-8111-111111111111',
            poNo: 'PO-2026-0001',
            supplierCompanyId: 'supplier-a',
            supplierCompanyName: 'Supplier A',
            currencyCode: 'USD',
            lineCount: 2,
            totalAmount: 'USD 100.00',
          },
          {
            id: '22222222-2222-4222-8222-222222222222',
            poNo: 'PO-2026-0002',
            supplierCompanyId: 'supplier-b',
            supplierCompanyName: 'Supplier B',
            currencyCode: 'EUR',
            lineCount: 1,
            totalAmount: 'EUR 80.00',
          },
        ]}
      />,
    );

    expect(html).toContain('/app/purchase-orders/11111111-1111-4111-8111-111111111111');
    expect(html).toContain('/app/purchase-orders/22222222-2222-4222-8222-222222222222');
    expect(html).toContain('Supplier A · USD · 2 lines');
    expect(html).toContain('Supplier B · EUR · 1 line');
  });
});
