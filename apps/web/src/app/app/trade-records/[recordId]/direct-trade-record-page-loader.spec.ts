import {
  loadDirectTradeRecordPageData,
  type DirectTradeRecordPageFetcher,
} from "./direct-trade-record-page-loader";
import { ApiError } from '@/lib/api';

describe("direct trade record page loader", () => {
  it("starts record and permission reads concurrently", async () => {
    let resolveRecord!: (value: { id: string }) => void;
    let resolveUser!: (value: { user: { permissions: string[] } }) => void;
    const recordPromise = new Promise<{ id: string }>((resolve) => {
      resolveRecord = resolve;
    });
    const userPromise = new Promise<{ user: { permissions: string[] } }>(
      (resolve) => {
        resolveUser = resolve;
      },
    );
    const fetcher = jest.fn((path: string) =>
      path === "/auth/me" ? userPromise : recordPromise,
    ) as unknown as jest.MockedFunction<DirectTradeRecordPageFetcher>;

    const loading = loadDirectTradeRecordPageData("trade-1", "token", fetcher);

    expect(fetcher).toHaveBeenCalledTimes(2);
    resolveRecord({ id: "trade-1" });
    resolveUser({ user: { permissions: ["purchase_order.write"] } });
    await expect(loading).resolves.toMatchObject({
      record: { id: "trade-1" },
      permissions: ["purchase_order.write"],
      permissionState: 'loaded',
    });
  });

  it("fails permission lookup closed without hiding the record", async () => {
    const fetcher = jest.fn(async (path: string) => {
      if (path === "/auth/me") throw new Error("permissions unavailable");
      return { id: "trade-1" };
    }) as unknown as jest.MockedFunction<DirectTradeRecordPageFetcher>;

    await expect(
      loadDirectTradeRecordPageData("trade-1", "token", fetcher),
    ).resolves.toMatchObject({ record: { id: "trade-1" }, permissions: [], permissionState: 'unavailable' });
  });

  it.each([[401, 'unauthenticated'], [403, 'denied'], [404, 'unavailable'], [500, 'unavailable']] as const)('keeps secondary %s separate from primary existence', async (status, permissionState) => {
    const fetcher = jest.fn(async (path: string) => {
      if (path === '/auth/me') throw new ApiError('synthetic failure', status);
      return { id: 'trade-1' };
    }) as unknown as DirectTradeRecordPageFetcher;
    await expect(loadDirectTradeRecordPageData('trade-1', 'token', fetcher)).resolves.toMatchObject({ record: { id: 'trade-1' }, permissions: [], permissionState });
  });

  it('does not label a successful empty permission set as an outage', async () => {
    const fetcher = jest.fn(async (path: string) => path === '/auth/me' ? { user: { permissions: [] } } : { id: 'trade-1' }) as unknown as DirectTradeRecordPageFetcher;
    await expect(loadDirectTradeRecordPageData('trade-1', 'token', fetcher)).resolves.toMatchObject({ permissions: [], permissionState: 'loaded' });
  });

  it('does not swallow a primary record failure', async () => {
    const error = new ApiError('not found', 404);
    const fetcher = jest.fn(async (path: string) => {
      if (path === '/auth/me') return { user: { permissions: [] } };
      throw error;
    }) as unknown as DirectTradeRecordPageFetcher;
    await expect(loadDirectTradeRecordPageData('trade-1', 'token', fetcher)).rejects.toBe(error);
  });
});
