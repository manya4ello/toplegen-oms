import { ApiError } from '@/lib/api';
import {
  loadQuotationPageData,
  type QuotationPageFetcher,
} from './quotation-page-loader';

function fetcherMock(): jest.MockedFunction<QuotationPageFetcher> {
  return jest.fn() as jest.MockedFunction<QuotationPageFetcher>;
}

describe('quotation page loader error classification', () => {
  it('classifies only a workspace 404 as quotation not found', async () => {
    const fetcher = fetcherMock();
    fetcher.mockRejectedValueOnce(new ApiError('Quotation not found', 404));

    await expect(
      loadQuotationPageData('quotation-1', 'token', fetcher),
    ).resolves.toEqual({ kind: 'not_found' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it.each([403, 500])('propagates a workspace %s instead of masking it as 404', async (status) => {
    const fetcher = fetcherMock();
    const failure = new ApiError('Workspace failed', status);
    fetcher.mockRejectedValueOnce(failure);

    await expect(
      loadQuotationPageData('quotation-1', 'token', fetcher),
    ).rejects.toBe(failure);
  });

  it('propagates auxiliary 404 and network failures to the page error boundary', async () => {
    const auxiliary404 = new ApiError('Documents unavailable', 404);
    const fetcher404 = fetcherMock();
    fetcher404
      .mockResolvedValueOnce({ quotation: { id: 'quotation-1' } } as never)
      .mockRejectedValueOnce(auxiliary404)
      .mockResolvedValue({ items: [] } as never);

    await expect(
      loadQuotationPageData('quotation-1', 'token', fetcher404),
    ).rejects.toBe(auxiliary404);

    const networkFailure = new Error('connection reset');
    const fetcherNetwork = fetcherMock();
    fetcherNetwork
      .mockResolvedValueOnce({ quotation: { id: 'quotation-1' } } as never)
      .mockRejectedValueOnce(networkFailure)
      .mockResolvedValue({ items: [] } as never);

    await expect(
      loadQuotationPageData('quotation-1', 'token', fetcherNetwork),
    ).rejects.toBe(networkFailure);
  });

  it('loads delivery context as an authoritative required page dependency', async () => {
    const fetcher = fetcherMock();
    fetcher.mockImplementation(async (path) => {
      if (path.endsWith('/workspace')) return { quotation: { id: 'quotation-1' } } as never;
      if (path.endsWith('/delivery-context')) return { actions: { canSend: true }, blockers: [] } as never;
      if (path === '/users/me/workspace') return { user: { id: 'sales-1' } } as never;
      if (path.endsWith('/pricing-preview')) return { approvalRequired: false } as never;
      return { items: [] } as never;
    });

    const result = await loadQuotationPageData('quotation-1', 'token', fetcher);
    expect(result).toMatchObject({ kind: 'loaded', deliveryContext: { actions: { canSend: true } } });
    expect(fetcher).toHaveBeenCalledWith('/quotations/quotation-1/delivery-context', expect.anything());
  });

  it('propagates delivery-context errors instead of rendering stale send controls', async () => {
    const failure = new ApiError('Delivery context unavailable', 503);
    const fetcher = fetcherMock();
    fetcher.mockImplementation(async (path) => {
      if (path.endsWith('/workspace')) return { quotation: { id: 'quotation-1' } } as never;
      if (path.endsWith('/delivery-context')) throw failure;
      if (path === '/users/me/workspace') return { user: { id: 'sales-1' } } as never;
      return { items: [] } as never;
    });
    await expect(loadQuotationPageData('quotation-1', 'token', fetcher)).rejects.toBe(failure);
  });

  it('returns the exact server permission set used by page-level mutation gates', async () => {
    const permissions = ['quotation.read', 'quotation.approve'];
    const fetcher = fetcherMock();
    fetcher.mockImplementation(async (path) => {
      if (path === '/users/me/workspace') {
        return {
          user: {
            id: 'approver-1',
            roles: ['commercial_director'],
            permissions,
          },
        } as never;
      }
      if (path.endsWith('/workspace')) return { quotation: { id: 'quotation-1' } } as never;
      if (path.endsWith('/pricing-preview')) return { approvalRequired: true } as never;
      if (path.endsWith('/delivery-context')) return { actions: {}, blockers: [] } as never;
      return { items: [] } as never;
    });

    const result = await loadQuotationPageData('quotation-1', 'token', fetcher);

    expect(result).toMatchObject({
      kind: 'loaded',
      currentUser: { permissions },
    });
  });
});
