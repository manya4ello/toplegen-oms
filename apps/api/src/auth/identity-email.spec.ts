import { IDENTITY_EMAIL_TIMEOUT_MS, submitIdentityEmail } from './identity-email';

describe('identity email one-attempt deadline', () => {
  const previous = process.env.RESEND_API_KEY;
  afterEach(() => { jest.restoreAllMocks(); jest.useRealTimers(); if (previous === undefined) delete process.env.RESEND_API_KEY; else process.env.RESEND_API_KEY = previous; });
  it('reports timeout as unknown and never retries', async () => {
    process.env.RESEND_API_KEY = 'synthetic-only'; jest.useFakeTimers();
    const send = jest.spyOn(globalThis, 'fetch').mockImplementation((_url, init) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('synthetic timeout')), { once: true });
    }));
    const result = submitIdentityEmail('synthetic@example.test', 'Synthetic', '<p>Test</p>');
    await jest.advanceTimersByTimeAsync(IDENTITY_EMAIL_TIMEOUT_MS);
    expect(await result).toBe('unknown'); expect(send).toHaveBeenCalledTimes(1);
  });
  it.each([[200, 'accepted'], [400, 'rejected'], [503, 'unknown']] as const)('distinguishes provider HTTP %s', async (status, outcome) => {
    process.env.RESEND_API_KEY = 'synthetic-only';
    const send = jest.spyOn(globalThis, 'fetch').mockResolvedValue(new Response('{}', { status }));
    expect(await submitIdentityEmail('synthetic@example.test', 'Synthetic', '<p>Test</p>')).toBe(outcome);
    expect(send).toHaveBeenCalledTimes(1);
  });
});
