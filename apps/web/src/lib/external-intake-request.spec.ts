import { RequestError, requestIntake } from './external-intake-request';

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

describe('external intake request deadline', () => {
  const originalFetch = global.fetch;
  beforeEach(() => { jest.useFakeTimers(); global.fetch = jest.fn(); });
  afterEach(() => { global.fetch = originalFetch; jest.useRealTimers(); });

  it('settles an unresponsive read and aborts its transport even when fetch ignores abort', async () => {
    const held = deferred<Response>();
    (fetch as jest.Mock).mockReturnValue(held.promise);
    const result = requestIntake('sales-orders/customer-po-import/preview/test');
    const observed = result.catch(error => error);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await observed).toEqual(new Error('timeout'));
    expect((fetch as jest.Mock).mock.calls[0][1].signal.aborted).toBe(true);
    held.resolve(new Response('{}'));
    await Promise.resolve();
    await expect(result).rejects.toThrow('timeout');
    expect(jest.getTimerCount()).toBe(0);
  });

  it.each([200, 409])('includes a stalled HTTP %s response body in the read deadline', async status => {
    const body = deferred<unknown>();
    (fetch as jest.Mock).mockResolvedValue({ ok: status === 200, status, json: () => body.promise });
    const result = requestIntake('purchase-orders/external-document-import/preview/test');
    const observed = result.catch(error => error);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await observed).toEqual(new Error('timeout'));
    expect(await observed).not.toBeInstanceOf(RequestError);
    body.resolve({ code: 'INTAKE_PREVIEW_EXPIRED' });
    await Promise.resolve();
    await expect(result).rejects.toThrow('timeout');
    expect((fetch as jest.Mock).mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('gives a submit one 30-second budget without retrying it', async () => {
    (fetch as jest.Mock).mockReturnValue(new Promise(() => {}));
    const observed = requestIntake('shipments/external-document-import/apply', {
      method: 'POST', headers: { 'Idempotency-Key': 'original-key' }, body: 'original-body',
    }).catch(error => error);
    await jest.advanceTimersByTimeAsync(15_000);
    expect((fetch as jest.Mock).mock.calls[0][1].signal.aborted).toBe(false);
    await jest.advanceTimersByTimeAsync(15_000);
    expect(await observed).toEqual(new Error('timeout'));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect((fetch as jest.Mock).mock.calls[0][1]).toMatchObject({ body: 'original-body', headers: { 'Idempotency-Key': 'original-key' }, credentials: 'include', cache: 'no-store' });
  });

  it('returns successful JSON and removes the deadline', async () => {
    (fetch as jest.Mock).mockResolvedValue(new Response(JSON.stringify({ status: 'applied' })));
    await expect(requestIntake('preview/test')).resolves.toEqual({ status: 'applied' });
    expect(jest.getTimerCount()).toBe(0);
  });

  it('preserves a complete definitive refusal and its mapping details', async () => {
    (fetch as jest.Mock).mockResolvedValue(new Response(JSON.stringify({ code: 'INBOUND_PARENT_PRODUCT_UNMAPPED', purchaseOrderId: 'po', lineId: 'line' }), { status: 409 }));
    await expect(requestIntake('apply', { method: 'POST' })).rejects.toMatchObject({ message: 'unmappedParentProduct', status: 409, code: 'INBOUND_PARENT_PRODUCT_UNMAPPED', purchaseOrderId: 'po', lineId: 'line' });
    expect(jest.getTimerCount()).toBe(0);
  });
});
