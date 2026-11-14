import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import type { PermissionCode } from '../auth/auth.types';
import { IdempotencyService } from '../common/idempotency.service';
import { ContractsController } from './contracts.controller';
import { ContractsService } from './contracts.service';

jest.mock('../auth/auth.guard', () => ({ AuthGuard: class {} }));

const id = '11111111-1111-4111-8111-111111111111';
const companyId = '22222222-2222-4222-8222-222222222222';

// Real PermissionsGuard, real routing; only the session and the service are
// replaced. Every route must be refused before it reaches the service.
describe('contracts routes enforce companies.read / companies.write', () => {
  let app: INestApplication;
  let permissions: PermissionCode[];
  const contracts = {
    list: jest.fn().mockResolvedValue({ items: [] }),
    get: jest.fn().mockResolvedValue({ id }),
    create: jest.fn().mockResolvedValue({ id }),
    update: jest.fn().mockResolvedValue({ id }),
    changeStatus: jest.fn().mockResolvedValue({ id }),
    void: jest.fn().mockResolvedValue({ id }),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [ContractsController],
      providers: [
        PermissionsGuard,
        { provide: ContractsService, useValue: contracts },
        { provide: IdempotencyService, useValue: {} },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest<{ user: unknown }>();
          req.user = { id: 'synthetic-user', tenantId: 'synthetic-tenant', permissions, roles: [] };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => jest.clearAllMocks());
  afterAll(async () => {
    await app?.close();
  });

  const reads = [
    ['list', (http: ReturnType<typeof request>) => http.get(`/contracts?companyId=${companyId}`)],
    ['detail', (http: ReturnType<typeof request>) => http.get(`/contracts/${id}`)],
  ] as const;
  const writes = [
    ['create', (http: ReturnType<typeof request>) => http.post('/contracts').send({ companyId, number: 'A-1', kind: 'sales' })],
    ['edit', (http: ReturnType<typeof request>) => http.patch(`/contracts/${id}`).send({ number: 'A-1', kind: 'sales' })],
    ['status change', (http: ReturnType<typeof request>) => http.patch(`/contracts/${id}/status`).send({ status: 'active' })],
    ['void', (http: ReturnType<typeof request>) => http.patch(`/contracts/${id}/void`).send({ reason: 'Entered by mistake' })],
  ] as const;

  it.each(reads)('read-only role can %s a contract', async (_name, call) => {
    permissions = ['companies.read'];
    const response = await call(request(app.getHttpServer()));
    expect(response.status).toBe(200);
  });

  it.each(writes)('read-only role cannot %s a contract and nothing reaches the service', async (_name, call) => {
    permissions = ['companies.read'];
    const response = await call(request(app.getHttpServer()));
    expect(response.status).toBe(403);
    expect(response.body).toMatchObject({ code: 'MISSING_PERMISSION', missingPermissions: ['companies.write'] });
    for (const method of Object.values(contracts)) expect(method).not.toHaveBeenCalled();
  });

  it.each([...reads, ...writes])('a role without companies permissions cannot %s a contract', async (_name, call) => {
    permissions = ['dashboard.read'];
    const response = await call(request(app.getHttpServer()));
    expect(response.status).toBe(403);
    for (const method of Object.values(contracts)) expect(method).not.toHaveBeenCalled();
  });

  it.each(writes)('companies.write role can %s a contract', async (_name, call) => {
    permissions = ['companies.read', 'companies.write'];
    const response = await call(request(app.getHttpServer()));
    expect(response.status).toBeLessThan(300);
  });
});
