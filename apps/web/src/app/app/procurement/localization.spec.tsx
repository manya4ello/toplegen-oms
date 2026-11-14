import { renderToStaticMarkup } from 'react-dom/server';
import { apiFetch } from '@/lib/api';
import { getServerLocale } from '@/lib/server-locale';
import { useLocale } from '@/components/providers';
import { dict, type Locale } from '@/lib/i18n';
import Page from './page';
import { OfferStatusActions } from './offer-status-actions';
import { PROCUREMENT_COPY, PROCUREMENT_DATE_LOCALE, procurementStatusLabel } from './procurement-copy';

jest.mock('next/navigation', () => ({ redirect: jest.fn(), notFound: jest.fn(), useRouter: () => ({ refresh: jest.fn() }) }));
jest.mock('@/lib/api', () => ({ ...jest.requireActual('@/lib/api'), apiFetch: jest.fn() }));
jest.mock('@/lib/session', () => ({ getSessionToken: jest.fn(async () => 'synthetic-token') }));
jest.mock('@/lib/server-locale', () => ({ getServerLocale: jest.fn() }));
jest.mock('@/components/providers', () => ({ useLocale: jest.fn() }));
jest.mock('@/components/empty-state', () => ({ EmptyState: ({ title, body }: { title: string; body?: string }) => <div>{title}{body}</div> }));

function localeContext(locale: Locale) {
  jest.mocked(getServerLocale).mockResolvedValue({ locale, t: dict[locale] });
  jest.mocked(useLocale).mockReturnValue({ locale, t: dict[locale] } as ReturnType<typeof useLocale>);
}

describe.each(['ru', 'en', 'he'] as const)('procurement %s', locale => {
  const copy = PROCUREMENT_COPY[locale];
  beforeEach(() => { jest.clearAllMocks(); localeContext(locale); });

  it('localizes populated comparison and card statuses without changing identifiers', async () => {
    jest.mocked(apiFetch).mockImplementation(async path => {
      if (path === '/auth/me') return { user: { permissions: [] } };
      if (path === '/procurement/demand-groups') return { items: [{ id: 'group-123', label: 'ספק Mixed Name', status: 'awarded', itemCount: 2, baseCurrency: 'USD', deadlineAt: '2026-01-20T12:00:00Z', createdAt: '2026-01-01T12:00:00Z' }] };
      return { unsourcedDemand: [], supplierInquiries: [{ id: 'inq-1', inquiryNo: 'INQ-001', status: 'partially_answered', supplierCompanyName: 'Supplier', linesCount: 2 }], offersAwaitingSelection: [{ id: 'offer-1', offerNo: 'OFFER-001', status: 'reviewed', supplierCompanyName: 'Supplier', leadTimeDays: 4, totalAmount: '40 USD' }], purchaseOrders: [{ id: 'po-1', poNo: 'PO-001', supplierCompanyName: 'Supplier', status: 'historical_executed', etaDate: null }] };
    });
    const html = renderToStaticMarkup(await Page());
    for (const label of [copy.comparisons, copy.comparison.awarded, copy.inquiry.partially_answered, copy.offer.reviewed, copy.purchase.historical_executed, copy.days]) expect(html).toContain(label);
    expect(html).toContain('<bdi>ספק Mixed Name</bdi>');
    expect(html).toContain('href="/app/procurement/comparison/group-123"');
    expect(html).toContain(new Date('2026-01-20T12:00:00Z').toLocaleDateString(PROCUREMENT_DATE_LOCALE[locale]));
    expect(html).toContain(`dir="${locale === 'he' ? 'rtl' : 'ltr'}"`);
    expect(html).not.toContain('historical_executed');
    expect(html).not.toContain('partially_answered');
  });

  it('localizes empty comparisons', async () => {
    jest.mocked(apiFetch).mockImplementation(async path => path === '/auth/me' ? { user: { permissions: [] } } : path === '/procurement/demand-groups' ? { items: [] } : { unsourcedDemand: [], supplierInquiries: [], offersAwaitingSelection: [], purchaseOrders: [] });
    expect(renderToStaticMarkup(await Page())).toContain(copy.emptyTitle);
  });

  it('labels each canonical state and uses neutral unknown fallback', () => {
    const keys = { comparison: ['open', 'awarded', 'closed'], inquiry: ['draft', 'sent', 'partially_answered', 'answered', 'closed', 'cancelled'], offer: ['received', 'under_review', 'reviewed', 'selected', 'rejected', 'expired', 'closed'], purchase: ['historical_executed', 'draft', 'sent', 'supplier_exception', 'confirmed_by_supplier', 'partial_ready', 'in_transit', 'partially_received', 'received', 'closed', 'cancelled'] };
    for (const family of ['comparison', 'inquiry', 'offer', 'purchase'] as const) {
      for (const key of keys[family]) expect(procurementStatusLabel(copy[family], key, copy.unknown)).not.toBe(copy.unknown);
      expect(procurementStatusLabel(copy[family], 'future_state', copy.unknown)).toBe(copy.unknown);
      expect(procurementStatusLabel(copy[family], 'constructor', copy.unknown)).toBe(copy.unknown);
    }
  });

  it('localizes action names while retaining available transitions', () => {
    expect(renderToStaticMarkup(<OfferStatusActions actorId="actor-synthetic" tenantId="tenant-synthetic" offerId="synthetic-offer" status="received" />)).toContain(copy.start);
    expect(renderToStaticMarkup(<OfferStatusActions actorId="actor-synthetic" tenantId="tenant-synthetic" offerId="synthetic-offer" status="under_review" />)).toContain(copy.approve);
    expect(renderToStaticMarkup(<OfferStatusActions actorId="actor-synthetic" tenantId="tenant-synthetic" offerId="synthetic-offer" status="reviewed" />)).toContain(copy.approved);
    expect(renderToStaticMarkup(<OfferStatusActions actorId="actor-synthetic" tenantId="tenant-synthetic" offerId="synthetic-offer" status="rejected" />)).not.toContain('<button');
  });
});
