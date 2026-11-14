import { Logger } from '@nestjs/common';
import { ICountClient, normalizeICountCredentials } from './icount.client';

describe('current documented iCount authentication and JSON transport (offline)', () => {
  const originalFetch = global.fetch;
  let fetchMock: jest.Mock;
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  beforeEach(() => {
    fetchMock = jest.fn(); global.fetch = fetchMock;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => { global.fetch = originalFetch; jest.restoreAllMocks(); });

  it('uses canonical auth/login JSON, preserves password characters and uses the returned SID for data', async () => {
    fetchMock.mockResolvedValueOnce(reply({ status: true, sid: 'synthetic-sid' })).mockResolvedValueOnce(reply({ status: true, clients: [] }));
    const client = new ICountClient();
    const session = await client.authenticate({ cid: ' account ', user: ' user@example.test ', pass: ' password with spaces ' });
    expect(session).toEqual({ cid: 'account', sid: 'synthetic-sid' });
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.icount.co.il/api/v3.php/auth/login');
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: 'POST', redirect: 'manual', headers: { 'Content-Type': 'application/json' } });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ cid: 'account', user: 'user@example.test', pass: ' password with spaces ' });
    await client.getClients(session);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual({ cid: 'account', sid: 'synthetic-sid' });
    expect(fetchMock.mock.calls[1][1].headers.Authorization).toBeUndefined();
    expect(fetchMock.mock.calls.every(([url]) => !url.includes('user/login'))).toBe(true);
    expect(JSON.stringify(jest.mocked(Logger.prototype.log).mock.calls)).not.toMatch(/account|password|synthetic-sid|user@example/);
  });

  it('authenticates a token without CID and strips unused login credentials, including a stale SID', async () => {
    fetchMock.mockImplementation(async () => reply({ status: true, clients: [] }));
    const client = new ICountClient();
    const session = await client.authenticate({ apiToken: ' synthetic-token ', cid: '', user: 'stale-user', pass: 'stale-password' });
    expect(session).toEqual({ apiToken: 'synthetic-token' });
    await client.getClients({ ...session, sid: 'stale-sid' });
    for (const [url, request] of fetchMock.mock.calls) {
      expect(url).toBe('https://api.icount.co.il/api/v3.php/client/get_list');
      expect(request.headers).toEqual({ 'Content-Type': 'application/json', Authorization: 'Bearer synthetic-token' });
      expect(JSON.parse(request.body)).toEqual({});
      expect(request.signal).toBeInstanceOf(AbortSignal);
    }
    expect(JSON.stringify(jest.mocked(Logger.prototype.log).mock.calls)).not.toMatch(/synthetic-token|stale-/);
  });

  it('retains an optional CID for existing token configurations', async () => {
    fetchMock.mockResolvedValue(reply({ status: true }));
    const session = await new ICountClient().authenticate({ cid: 'legacy-account', apiToken: 'synthetic-token' });
    expect(session).toEqual({ cid: 'legacy-account', apiToken: 'synthetic-token' });
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({ cid: 'legacy-account' });
  });

  it.each([null, {}, [], { status: false, reason: 'SYNTHETIC PRIVATE ERROR' }, { status: 'true' }, { status: 'false' }, { status: 1 }, { status: 0 }])(
    'does not treat an HTTP200 malformed/false token probe as verified: %j', async (body) => {
      fetchMock.mockResolvedValue(reply(body));
      const failure = await new ICountClient().authenticate({ apiToken: 'synthetic-token' }).catch(error => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure.message).toBe('ICOUNT_TOKEN_PROBE_FAILED');
      expect(failure.message).not.toContain('PRIVATE');
    },
  );

  it.each([{ status: 'true', sid: 'synthetic' }, { status: false, sid: 'synthetic' }, { status: true }, { status: true, sid: '' },
    { status: true, sid: '   ' }, { status: true, sid: 123 }, { status: true, sid: {} }, null])(
    'requires boolean success and a nonblank string SID: %j', async (body) => {
      fetchMock.mockResolvedValue(reply(body));
      await expect(new ICountClient().authenticate({ cid: 'account', user: 'user', pass: 'password' })).rejects.toThrow('ICOUNT_SESSION_LOGIN_FAILED');
    },
  );

  it.each([{}, null, [], { apiToken: '' }, { apiToken: 123 }, { cid: 123, apiToken: 'token' }, { user: 'user', pass: 'pass' },
    { cid: 'account', user: '', pass: 'pass' }, { cid: 'account', user: 'user', pass: ' ' }])(
    'rejects malformed credentials before issuing a request: %j', async (value) => {
      await expect(new ICountClient().authenticate(value as never)).rejects.toThrow('ICOUNT_');
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it.each([301, 302, 303, 307, 308])('refuses HTTP%s redirects without replaying credentials', async (status) => {
    fetchMock.mockResolvedValue(new Response(null, { status, headers: { Location: 'https://unexpected.invalid/redirect' } }));
    await expect(new ICountClient().authenticate({ apiToken: 'synthetic-token' })).rejects.toThrow('ICOUNT_UNEXPECTED_REDIRECT');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].redirect).toBe('manual');
  });

  it.each([401, 403, 500])('rejects HTTP%s with a sanitized error', async (status) => {
    fetchMock.mockResolvedValue(reply({ reason: 'SYNTHETIC SECRET PAYLOAD' }, status));
    const failure = await new ICountClient().authenticate({ apiToken: 'synthetic-token' }).catch(error => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure.message).toMatch(/^ICOUNT_HTTP_/);
    expect(failure.message).not.toMatch(/SECRET|PAYLOAD/);
  });

  it('sanitizes fetch/JSON failures and rejects an unexpectedly followed redirect', async () => {
    const client = new ICountClient();
    fetchMock.mockRejectedValueOnce(new Error('SYNTHETIC TOKEN/PASSWORD DETAIL'));
    await expect(client.authenticate({ apiToken: 'synthetic-token' })).rejects.toThrow('ICOUNT_REQUEST_FAILED');
    fetchMock.mockResolvedValueOnce(new Response('SYNTHETIC PRIVATE MALFORMED JSON'));
    await expect(client.authenticate({ apiToken: 'synthetic-token' })).rejects.toThrow('ICOUNT_RESPONSE_INVALID');
    const redirected = reply({ status: true }); Object.defineProperty(redirected, 'redirected', { value: true });
    fetchMock.mockResolvedValueOnce(redirected);
    await expect(client.authenticate({ apiToken: 'synthetic-token' })).rejects.toThrow('ICOUNT_UNEXPECTED_REDIRECT');
  });

  it('preserves document arrays/nested line objects and search array/boolean types in JSON without a provider write', async () => {
    const payload = { doc_type: 305 as const, client_id: '77', notes: 'Offline transport fixture', items: [
      { item_id: '1', description: 'Synthetic line A', quantity: 2, price: 15, currency: 'USD' },
      { description: 'Synthetic line B', quantity: 1, price: 5 },
    ] };
    fetchMock.mockResolvedValueOnce(reply({ status: true, doc_id: 'synthetic-only' })).mockResolvedValueOnce(reply({ status: true, results_count: 0, results_list: [] }));
    const client = new ICountClient();
    await client.createDocument({ apiToken: 'synthetic-token' }, payload);
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.icount.co.il/api/v3.php/doc/create');
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual(payload);
    await client.getDocuments({ apiToken: 'synthetic-token' }, [305, 400]);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toMatchObject({ doctype: ['invoice', 'receipt'], get_base_docs: true, detail_level: 9 });
    expect(JSON.stringify(fetchMock.mock.calls)).not.toContain('items[]');
  });

  it('normalizes selected credentials idempotently without changing password characters', () => {
    const login = { cid: 'account', user: 'user', pass: '\t password \t' };
    expect(normalizeICountCredentials(login)).toEqual(login);
    expect(normalizeICountCredentials({ cid: ' ', apiToken: 'token', user: 'stale', pass: 'stale', sid: 'stale' }))
      .toEqual({ apiToken: 'token' });
  });
});
