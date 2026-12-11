import { type INestApplication, RequestMethod, UnauthorizedException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import http from 'supertest';
import { registeredRoutes } from '../../test/helpers/registered-routes';
import { ApiContractController } from '../auth/api-contract.controller';
import { AuthService } from '../auth/auth.service';
import { type AuthUser } from '../auth/auth.types';
import { RequestContextService } from '../common/request-context.service';
import { ReferencesService } from '../references/references.service';
import { PublicReferenceDataController } from './public-reference-data.controller';

const path = '/api/v1/reference-data/currencies';
const human: AuthUser = {
  id: 'operator', tenantId: 'test-workspace', login: 'operator@example.test', displayName: 'Test operator',
  roles: ['purchaser'], permissions: ['dashboard.read'], principalType: 'human',
};

describe('public currency directory', () => {
  const findMany = jest.fn();
  let app: INestApplication;

  beforeAll(async () => {
    // Only the reference table's read operation is available in this fixture.
    const db = { connectionEnabled: true, connectIfConfigured: async () => false, refCurrency: { findMany } };
    const references = new ReferencesService(db as never, {} as never, {} as never);
    const identities: Record<string, AuthUser> = {
      human, denied: { ...human, permissions: [] }, portal: { ...human, roles: ['portal'] },
      service: { ...human, principalType: 'service' }, ai: { ...human, principalType: 'ai' },
    };
    const module = await Test.createTestingModule({
      controllers: [PublicReferenceDataController],
      providers: [RequestContextService, { provide: ReferencesService, useValue: references }, {
        provide: AuthService, useValue: { authenticateBearerToken: (token: string) => {
          if (!identities[token]) throw new UnauthorizedException();
          return { user: identities[token], auth: { source: 'mcp_oauth', grantId: 'grant', clientId: 'client', tokenPrefix: 'test' } };
        } },
      }],
    }).compile();
    app = module.createNestApplication();
    await app.init();
  });

  afterAll(async () => { await app?.close(); });
  beforeEach(() => { findMany.mockReset(); });

  it('publishes the staff GET in the router and OpenAPI contract', () => {
    expect(registeredRoutes()).toEqual(expect.arrayContaining([expect.objectContaining({
      controller: PublicReferenceDataController, path, method: RequestMethod.GET,
    })]));
    expect(new ApiContractController().getOpenApiDocument().paths[path].get['x-required-permissions']).toEqual(['dashboard.read']);
  });

  it('reads every directory entry in code order, including unused currencies, and reads current values on each call', async () => {
    const unused = { code: 'ZAR', name: 'Rand', symbol: 'R' };
    const rows = [{ code: 'ILS', name: 'Israeli shekel', symbol: '₪' }, unused];
    findMany.mockResolvedValueOnce(rows).mockResolvedValueOnce([{ ...unused, name: 'South African rand' }]);
    const get = () => http(app.getHttpServer()).get(path).auth('human', { type: 'bearer' });
    await get().expect(200, { currencies: rows });
    await get().expect(200, { currencies: [{ ...unused, name: 'South African rand' }] });
    expect(findMany).toHaveBeenCalledTimes(2);
    expect(findMany).toHaveBeenCalledWith({ select: { code: true, name: true, symbol: true }, orderBy: { code: 'asc' } });
  });

  it('uses the current UI directory in the application mode without a database', async () => {
    const references = new ReferencesService({ connectionEnabled: false } as never, {} as never, {} as never);
    const current = (await references.getBootstrap()).currencies;
    const sorted = [...current].sort((a, b) => a.code.localeCompare(b.code));
    expect(await references.listCurrencies()).toEqual(sorted);
  });

  it('returns an empty array when the persisted directory is empty', async () => {
    findMany.mockResolvedValue([]);
    await http(app.getHttpServer()).get(path).auth('human', { type: 'bearer' }).expect(200, { currencies: [] });
    expect(findMany).toHaveBeenCalledTimes(1);
  });

  it.each([['', 401], ['invalid', 401], ['denied', 403], ['portal', 403], ['ai', 403], ['service', 403]] as const)(
    'refuses %s before reading any reference rows', async (token, status) => {
      const request = http(app.getHttpServer()).get(path);
      if (token) request.auth(token, { type: 'bearer' });
      await request.expect(status);
      expect(findMany).not.toHaveBeenCalled();
    },
  );
});
