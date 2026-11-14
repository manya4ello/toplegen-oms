import { legacyMutationPost } from './legacy-mutation-transport';

const originalFetch = global.fetch;
afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });
it.each([502, 503, 504])('makes one attempt on upstream %s', async status => {
  const fetcher = jest.fn().mockResolvedValue(new Response(JSON.stringify({ message: 'unavailable' }), { status }));
  global.fetch = fetcher;
  const result = await legacyMutationPost('/synthetic', 'synthetic-token', {});
  expect(result.status).toBe(status);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(fetcher.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', cache: 'no-store', signal: expect.any(AbortSignal) });
});
it('does not repeat a network failure or malformed successful body', async () => {
  const fetcher = jest.fn().mockRejectedValueOnce(new Error('response lost'));
  global.fetch = fetcher;
  await expect(legacyMutationPost('/synthetic', 'synthetic-token', {})).rejects.toThrow('response lost');
  expect(fetcher).toHaveBeenCalledTimes(1);
  fetcher.mockResolvedValueOnce(new Response('not json', { status: 200 }));
  await expect(legacyMutationPost('/synthetic', 'synthetic-token', {})).rejects.toThrow();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
it('keeps the deadline active while consuming a stalled response body', async () => {
  const controller = new AbortController();
  jest.spyOn(AbortSignal, 'timeout').mockReturnValue(controller.signal);
  const fetcher = jest.fn().mockImplementation(async (_url: unknown, init: RequestInit) => ({ ok: true, status: 200, json: () => new Promise((_resolve, reject) => { init.signal?.addEventListener('abort', () => reject(new Error('body timed out')), { once: true }); }) }));
  global.fetch = fetcher;
  const pending = legacyMutationPost('/synthetic', 'synthetic-token', {});
  const assertion = expect(pending).rejects.toThrow('body timed out');
  await Promise.resolve();
  controller.abort();
  await assertion;
  expect(fetcher).toHaveBeenCalledTimes(1);
});
