import { TurnstileService, TURNSTILE_VERIFY_URL } from './turnstile.service';

/**
 * Unit tests for TurnstileService (FEAT-089).
 *
 * fetch is mocked globally per test so we never hit the real Cloudflare
 * endpoint. The service is fail-closed when the secret is set and
 * fail-open when it is unset.
 */
describe('TurnstileService', () => {
  const ORIGINAL_FETCH = global.fetch;
  const ORIGINAL_SECRET = process.env.TURNSTILE_SECRET_KEY;
  let service: TurnstileService;

  beforeEach(() => {
    service = new TurnstileService();
  });

  afterEach(() => {
    global.fetch = ORIGINAL_FETCH;
    if (ORIGINAL_SECRET === undefined) {
      delete process.env.TURNSTILE_SECRET_KEY;
    } else {
      process.env.TURNSTILE_SECRET_KEY = ORIGINAL_SECRET;
    }
  });

  describe('isEnabled', () => {
    it('returns false when the secret is unset', () => {
      delete process.env.TURNSTILE_SECRET_KEY;
      expect(service.isEnabled()).toBe(false);
    });

    it('returns true when the secret is set', () => {
      process.env.TURNSTILE_SECRET_KEY = 'sec';
      expect(service.isEnabled()).toBe(true);
    });
  });

  describe('verify (fail-open mode, secret unset)', () => {
    beforeEach(() => {
      delete process.env.TURNSTILE_SECRET_KEY;
    });

    it('returns true even with no token — service is a no-op', async () => {
      expect(await service.verify(null)).toBe(true);
      expect(await service.verify('')).toBe(true);
      expect(await service.verify('any-token')).toBe(true);
    });

    it('does not call fetch when disabled', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as never;
      await service.verify('any-token');
      expect(fetchMock).not.toHaveBeenCalled();
    });
  });

  describe('verify (enforcement mode, secret set)', () => {
    beforeEach(() => {
      process.env.TURNSTILE_SECRET_KEY = 'sec-key';
    });

    it('returns false when the token is missing', async () => {
      const fetchMock = jest.fn();
      global.fetch = fetchMock as never;
      expect(await service.verify(null)).toBe(false);
      expect(await service.verify('')).toBe(false);
      expect(fetchMock).not.toHaveBeenCalled();
    });

    it('POSTs the token + secret + remoteip to Cloudflare and returns success', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true }),
      });
      global.fetch = fetchMock as never;
      const ok = await service.verify('cf-token', '203.0.113.5');
      expect(ok).toBe(true);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0]!;
      expect(url).toBe(TURNSTILE_VERIFY_URL);
      expect((init as { method: string }).method).toBe('POST');
      const body = (init as { body: string }).body;
      expect(body).toContain('secret=sec-key');
      expect(body).toContain('response=cf-token');
      expect(body).toContain('remoteip=203.0.113.5');
    });

    it('returns false when Cloudflare reports success: false', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: false, 'error-codes': ['invalid-input-response'] }),
      }) as never;
      expect(await service.verify('bad-token')).toBe(false);
    });

    it('returns false when Cloudflare returns non-2xx HTTP', async () => {
      global.fetch = jest.fn().mockResolvedValue({
        ok: false,
        status: 502,
        json: async () => ({}),
      }) as never;
      expect(await service.verify('token')).toBe(false);
    });

    it('returns false on network errors (fail-closed)', async () => {
      global.fetch = jest.fn().mockRejectedValue(new Error('econnreset')) as never;
      expect(await service.verify('token')).toBe(false);
    });

    it('omits remoteip from the body when no IP is provided', async () => {
      const fetchMock = jest.fn().mockResolvedValue({
        ok: true,
        json: async () => ({ success: true }),
      });
      global.fetch = fetchMock as never;
      await service.verify('token');
      const body = fetchMock.mock.calls[0]![1].body as string;
      expect(body).not.toContain('remoteip');
    });
  });
});
