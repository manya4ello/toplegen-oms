import { apiFetch, resolveBaseUrl } from './api';

describe('apiFetch client routing', () => {
  it('uses the same-origin authenticated proxy in a browser build', () => {
    expect(resolveBaseUrl(true)).toBe('/api/proxy');
  });
});

describe('trusted source throttle signal', () => {
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); });
  it.each([
    [429, '1', true], [429, null, false], [429, 'true', false], [401, '1', false],
  ])('status %s marker %s exposes only an exact source rejection', async (status, marker, expected) => {
    jest.spyOn(global, 'fetch').mockResolvedValue(new Response(JSON.stringify({ message: 'denied', sourceThrottled: true }), {
      status: status as number, headers: marker ? { 'X-Auth-Source-Throttled': marker as string } : {},
    }));
    await expect(apiFetch('/auth/login', { redirect: 'error' })).rejects.toMatchObject({ status, sourceThrottled: expected });
  });
  it('does not claim non-redemption after an uncertain earlier attempt', async () => {
    jest.useFakeTimers();
    jest.spyOn(global, 'fetch').mockRejectedValueOnce(new Error('network'))
      .mockResolvedValueOnce(new Response('{"message":"throttled"}', { status: 429, headers: { 'X-Auth-Source-Throttled': '1' } }));
    const result = expect(apiFetch('/auth/login', { redirect: 'error' })).rejects.toMatchObject({ sourceThrottled: false });
    await jest.runAllTimersAsync();
    await result;
  });
});
