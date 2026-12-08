import { renderToStaticMarkup } from 'react-dom/server';
import { notFound, redirect } from 'next/navigation';
import { ApiError } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { loadDirectTradeRecordPageData } from './direct-trade-record-page-loader';
import Page from './page';

jest.mock('next/navigation', () => ({ notFound: jest.fn(() => { throw new Error('NOT_FOUND'); }), redirect: jest.fn(() => { throw new Error('REDIRECT'); }), useRouter: () => ({ push: jest.fn(), refresh: jest.fn() }) }));
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn(async () => 'synthetic-session') }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn(async () => ({ locale: 'en' })) }));
jest.mock('./direct-trade-record-page-loader', () => ({ loadDirectTradeRecordPageData: jest.fn() }));
jest.mock('@/components/entity-attachments', () => ({ EntityAttachments: ({ readOnly }: { readOnly: boolean }) => <div data-attachments-readonly={String(readOnly)}>{!readOnly && <><button>Upload synthetic attachment</button><button>Delete synthetic attachment</button></>}</div> }));
jest.mock('./direct-trade-details-form', () => ({ DirectTradeDetailsForm: () => <button>Edit synthetic record</button> }));
jest.mock('./direct-trade-financial-form', () => ({ DirectTradeFinancialForm: () => <button>Correct synthetic financial facts</button> }));
jest.mock('./direct-trade-correction-panel', () => ({ DirectTradeCorrectionPanel: ({ canVoid }: { canVoid: boolean }) => canVoid ? <button>Correct synthetic record</button> : null }));

type Data = Awaited<ReturnType<typeof loadDirectTradeRecordPageData>>;
const record: Data['record'] = {
  id: 'synthetic-trade', recordNo: 'TRD-SYNTHETIC', mode: 'historical_completed', status: 'recorded',
  supplierCompanyId: null, supplierCompanyName: 'Synthetic supplier', customerCompanyId: null, customerCompanyName: null,
  purchaseReference: null, purchaseDate: null, purchaseCurrencyCode: 'USD', purchaseGoodsAmount: '10', purchaseAdditionalCost: '0', purchaseTotalAmount: '10',
  saleReference: null, saleDate: null, saleCurrencyCode: null, saleTotalAmount: null, incoterm: null, carrierName: null, trackingRef: null,
  lines: [], notes: null, sourceThreadId: null, sourceMessageId: null, sourceActivityId: null,
  createdByUserId: 'synthetic-user', createdByName: 'Synthetic user', voidedAt: null, voidedByUserId: null, voidedByName: null, voidReason: null,
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
};
const render = async () => renderToStaticMarkup(await Page({ params: Promise.resolve({ recordId: record.id }), searchParams: Promise.resolve({ attachmentUpload: 'failed' }) }));

beforeEach(() => {
  jest.clearAllMocks();
  jest.mocked(getServerLocale).mockResolvedValue({ locale: 'en' } as Awaited<ReturnType<typeof getServerLocale>>);
});

it.each(['denied', 'unavailable'] as const)('preserves the record and blocks all edit surfaces when permissions are %s', async permissionState => {
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record, permissions: [], permissionState });
  const html = await render();
  expect(html).toContain('TRD-SYNTHETIC');
  expect(html).toContain(permissionState === 'denied' ? 'Permission lookup is restricted' : 'Could not check permissions');
  expect(html).toContain('data-attachments-readonly="true"');
  expect(html).not.toContain('Upload synthetic attachment');
  expect(html).not.toContain('Delete synthetic attachment');
  expect(html).not.toContain('Edit synthetic record');
  expect(html).not.toContain('Correct synthetic record');
  expect(html).toContain('href="/app/trade-records/synthetic-trade?attachmentUpload=failed"');
  expect(notFound).not.toHaveBeenCalled();
});

it('preserves successful attachment behavior with empty permissions', async () => {
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record, permissions: [], permissionState: 'loaded' });
  const html = await render();
  expect(html).toContain('data-attachments-readonly="false"');
  expect(html).not.toContain('Retry permission check');
  expect(html).not.toContain('Edit synthetic record');
});

it('restores existing writer controls after a successful lookup, preserving voided attachment protection', async () => {
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record, permissions: ['purchase_order.write'], permissionState: 'loaded' });
  expect(await render()).toContain('Edit synthetic record');
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record: { ...record, status: 'voided' }, permissions: ['purchase_order.write'], permissionState: 'loaded' });
  expect(await render()).toContain('data-attachments-readonly="true"');
});

it.each([
  { permissions: ['purchase_order.write'], financeVisible: false },
  { permissions: ['purchase_order.write', 'pricing.cost.read'], financeVisible: true },
])('preserves details editing while financial correction requires cost access ($financeVisible)', async ({ permissions, financeVisible }) => {
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record, permissions, permissionState: 'loaded' });
  const html = await render();
  expect(html).toContain('Edit synthetic record');
  expect(html.includes('Correct synthetic financial facts')).toBe(financeVisible);
});

it('redirects a secondary authentication failure instead of showing a missing record', async () => {
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record, permissions: [], permissionState: 'unauthenticated' });
  await expect(render()).rejects.toThrow('REDIRECT');
  expect(redirect).toHaveBeenCalledWith('/login');
  expect(notFound).not.toHaveBeenCalled();
});

it.each([404, 500])('keeps primary %s semantics', async status => {
  const error = new ApiError('primary failure', status);
  jest.mocked(loadDirectTradeRecordPageData).mockRejectedValue(error);
  if (status === 404) await expect(render()).rejects.toThrow('NOT_FOUND');
  else await expect(render()).rejects.toBe(error);
});

it.each(['ru', 'he'] as const)('localizes permission failure for %s', async locale => {
  jest.mocked(getServerLocale).mockResolvedValue({ locale } as Awaited<ReturnType<typeof getServerLocale>>);
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record, permissions: [], permissionState: 'unavailable' });
  expect(await render()).toContain(locale === 'he' ? 'בדיקת הרשאות חוזרת' : 'Повторить проверку прав');
});

it('shows each buyer name, reason, author and time in the staff correction history', async () => {
  const trade = { ...record, buyerNameHistory: [{ id: 'correction', createdAt: '2026-12-08T06:30:00.000Z', actorLogin: 'operator',
    actorUserId: 'staff-id', reason: 'Verified spelling', before: 'Original buyer', after: 'Confirmed buyer' }] };
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record: trade, permissions: ['purchase_order.read', 'purchase_order.write'], permissionState: 'loaded' });
  const html = await render();
  for (const visible of ['Buyer name history', 'Original buyer', 'Confirmed buyer', 'Verified spelling', 'operator', '2026-12-08T06:30:00.000Z']) expect(html).toContain(visible);
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({ record: trade, permissions: ['purchase_order.read'], permissionState: 'loaded' });
  expect(await render()).not.toContain('Verified spelling');
});

it('shows a zero-value sale with no buyer or date without using the purchase date', async () => {
  jest.mocked(loadDirectTradeRecordPageData).mockResolvedValue({
    record: { ...record, purchaseDate: '2026-02-01T00:00:00Z', saleCurrencyCode: 'ILS', saleTotalAmount: '0' },
    permissions: [], permissionState: 'loaded',
  });
  const html = await render();
  expect(html).toContain('Sale date not specified');
  expect(html).toContain('0 ILS');
});
