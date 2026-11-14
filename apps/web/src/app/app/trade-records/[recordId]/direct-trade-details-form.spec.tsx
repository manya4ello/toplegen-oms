import { renderToStaticMarkup } from 'react-dom/server';
import type { DirectTradeRecordItem } from '@/lib/domain';
import { DirectTradeDetailsForm, sendDirectTradeDetailsCorrection } from './direct-trade-details-form';

let mockLocale: 'ru' | 'en' | 'he' = 'en';
jest.mock('next/navigation', () => ({ useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/components/providers', () => ({ useLocale: () => ({ locale: mockLocale }) }));

const record: DirectTradeRecordItem = {
  id: '33333333-3333-4333-8333-333333333333', recordNo: 'TRD-2026-0147',
  mode: 'historical_completed', status: 'recorded', supplierCompanyId: null, supplierCompanyName: 'Supplier',
  customerCompanyId: null, customerCompanyName: null, purchaseReference: 'INV-1', purchaseDate: null,
  purchaseCurrencyCode: 'EUR', purchaseGoodsAmount: null, purchaseAdditionalCost: null, purchaseTotalAmount: '123.45',
  saleReference: null, saleDate: null, saleCurrencyCode: null, saleTotalAmount: null, incoterm: null,
  carrierName: null, trackingRef: null, lines: [], notes: null, sourceThreadId: null, sourceMessageId: null,
  sourceActivityId: null, createdByUserId: '11111111-1111-4111-8111-111111111111', createdByName: 'Operator',
  voidedAt: null, voidedByUserId: null, voidedByName: null, voidReason: null,
  createdAt: '2026-08-27T02:04:30.000Z', updatedAt: '2026-08-27T02:04:30.000Z',
};

describe('empty historical sale completion', () => {
  afterEach(() => { mockLocale = 'en'; });

  it.each([
    ['en', 'An empty historical sale amount can be filled once.'],
    ['ru', 'Пустую сумму исторической продажи можно заполнить один раз.'],
    ['he', 'ניתן להשלים סכום מכירה ריק בעסקה היסטורית פעם אחת.'],
  ] as const)('explains the one-time correction in %s', (locale, text) => {
    mockLocale = locale;
    expect(renderToStaticMarkup(<DirectTradeDetailsForm record={record} />)).toContain(text);
  });

  it('does not offer sale completion for active or already filled records', () => {
    const active = { ...record, mode: 'direct_active' as const, status: 'needs_follow_up' as const };
    const filled = { ...record, saleTotalAmount: '1' };
    expect(renderToStaticMarkup(<DirectTradeDetailsForm record={active} />)).not.toContain('An empty historical sale amount');
    expect(renderToStaticMarkup(<DirectTradeDetailsForm record={filled} />)).not.toContain('An empty historical sale amount');
  });

  it('sends the completion through the existing details route with the supplied key and version', async () => {
    const fetcher = jest.fn().mockResolvedValue(new Response('{}', { status: 200 }));
    const body = { expectedUpdatedAt: record.updatedAt, reason: 'Complete omitted sale',
      details: { saleTotalAmount: '1.00', saleCurrencyCode: 'USD', saleDate: '2024-02-03' } };
    await sendDirectTradeDetailsCorrection(fetcher, record.id, 'same-operation', body);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(fetcher).toHaveBeenCalledWith(`/api/proxy/direct-trade-records/${record.id}/details`, {
      method: 'PATCH', headers: { 'Content-Type': 'application/json', 'Idempotency-Key': 'same-operation' },
      body: JSON.stringify(body),
    });
  });
});
