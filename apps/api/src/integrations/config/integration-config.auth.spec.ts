import { BadRequestException, Logger } from '@nestjs/common';
import { ICountClient } from '../icount/icount.client';
import { decryptCredentials, encryptCredentials } from './credentials.util';
import { IntegrationConfigService } from './integration-config.service';

describe('iCount verified configuration persistence (real client, mocked fetch)', () => {
  const oldFetch = global.fetch, oldSecret = process.env.INTEGRATION_SECRET;
  let fetchMock: jest.Mock;
  beforeEach(() => {
    process.env.INTEGRATION_SECRET = 'synthetic-config-auth-test-secret';
    fetchMock = jest.fn(); global.fetch = fetchMock;
    jest.spyOn(Logger.prototype, 'log').mockImplementation(() => undefined);
    jest.spyOn(Logger.prototype, 'debug').mockImplementation(() => undefined);
  });
  afterEach(() => {
    global.fetch = oldFetch; jest.restoreAllMocks();
    if (oldSecret === undefined) delete process.env.INTEGRATION_SECRET; else process.env.INTEGRATION_SECRET = oldSecret;
  });
  const reply = (body: unknown) => new Response(JSON.stringify(body));
  function setup(previous?: object) {
    let stored = previous ? { id: 'fixture-config', tenantId: 'tenant', provider: 'icount', credentialsJson: encryptCredentials(previous),
      isActive: true, lastTestedAt: null as Date | null, lastTestOk: null as boolean | null, lastSyncAt: null } : null;
    const integrationConfig = {
      upsert: jest.fn(async (args) => { stored = { id: 'fixture-config', lastSyncAt: null, ...(stored ? { ...stored, ...args.update } : args.create) }; return stored; }),
      findUnique: jest.fn(async () => stored),
      updateMany: jest.fn(async (args) => { if (stored) Object.assign(stored, args.data); return { count: stored ? 1 : 0 }; }),
    };
    return { service: new IntegrationConfigService({ integrationConfig } as never, new ICountClient()), integrationConfig, read: () => stored };
  }

  it('saves a token-only mode encrypted and strips stale CID/login/SID fields from verified persistence and the request', async () => {
    const { service, read } = setup(); fetchMock.mockResolvedValue(reply({ status: true }));
    const result = await service.upsert('tenant', { provider: 'icount', credentials: { cid: '', apiToken: 'synthetic-token', user: 'stale-user', pass: 'stale-password' } });
    expect(decryptCredentials(read()!.credentialsJson)).toEqual({ apiToken: 'synthetic-token' });
    expect(read()!.credentialsJson).not.toMatch(/synthetic-token|stale-password|stale-user/);
    expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({});
    expect(result).toMatchObject({ tenantId: 'tenant', lastTestOk: true });
    expect(result).not.toHaveProperty('credentialsJson');
  });

  it('preserves optional CID token configs and exact password characters for session configs', async () => {
    const token = setup(); fetchMock.mockResolvedValueOnce(reply({ status: true }));
    await token.service.upsert('tenant', { provider: 'icount', credentials: { cid: 'old-account', apiToken: 'synthetic-token' } });
    expect(decryptCredentials(token.read()!.credentialsJson)).toEqual({ cid: 'old-account', apiToken: 'synthetic-token' });
    const login = setup(); fetchMock.mockResolvedValueOnce(reply({ status: true, sid: 'synthetic-sid' }));
    const credentials = { cid: 'old-account', user: 'user', pass: ' password stays exact ' };
    await login.service.upsert('tenant', { provider: 'icount', credentials });
    expect(decryptCredentials(login.read()!.credentialsJson)).toEqual(credentials);
    expect(JSON.parse(fetchMock.mock.calls[1][1].body)).toEqual(credentials);
  });

  it.each([{}, { status: 'true' }, { status: false, reason: 'SYNTHETIC PRIVATE PROVIDER PAYLOAD' }])(
    'does not save or mark verified when the HTTP200 capability probe is not explicitly successful: %j', async (body) => {
      const { service, integrationConfig } = setup(); fetchMock.mockResolvedValue(reply(body));
      const failure = await service.upsert('tenant', { provider: 'icount', credentials: { apiToken: 'synthetic-token' } }).catch(error => error);
      expect(failure).toBeInstanceOf(BadRequestException);
      expect(failure.message).toBe('iCount credentials could not be verified. Nothing was saved.');
      expect(integrationConfig.upsert).not.toHaveBeenCalled(); expect(integrationConfig.updateMany).not.toHaveBeenCalled();
      expect(failure.message).not.toMatch(/PRIVATE|synthetic-token/);
    },
  );

  it('records a failed re-test without replacing existing encrypted credentials or disclosing provider errors', async () => {
    const old = { cid: 'existing-account', apiToken: 'existing-token' };
    const { service, read, integrationConfig } = setup(old), encrypted = read()!.credentialsJson;
    fetchMock.mockResolvedValue(reply({ status: false, reason: 'SYNTHETIC PROVIDER SECRET' }));
    const result = await service.testConnection('tenant', 'icount');
    expect(result).toMatchObject({ ok: false, message: 'iCount connection could not be verified. Check the saved authentication details.' });
    expect(result.message).not.toContain('SECRET'); expect(read()!.credentialsJson).toBe(encrypted);
    expect(decryptCredentials(read()!.credentialsJson)).toEqual(old);
    expect(integrationConfig.updateMany).toHaveBeenCalledWith(expect.objectContaining({ where: { tenantId: 'tenant', provider: 'icount' }, data: expect.objectContaining({ lastTestOk: false }) }));
  });
});
