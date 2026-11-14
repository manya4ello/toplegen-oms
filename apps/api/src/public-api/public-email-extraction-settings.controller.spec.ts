import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { ConflictException, ServiceUnavailableException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { PermissionsGuard } from '../auth/permissions.guard';
import { EmailExtractionSettingsService } from '../settings/email-extraction-settings.service';
import { PublicEmailExtractionSettingsController } from './public-email-extraction-settings.controller';

describe('Public typed email policy (authentication override, real PermissionsGuard)', () => {
  let app: INestApplication;
  const actor: AuthUser = { id: 'synthetic', tenantId: 'tenant', login: 'synthetic', displayName: 'Synthetic', roles: [], permissions: [] };
  const policy = { schemaVersion: 1, revision: 0, confidenceThreshold: 0.8, falseSkuPatterns: [], policyHash: 'a'.repeat(64), patternsHash: 'b'.repeat(64) };
  const settings = { getPolicy: jest.fn(), updatePolicy: jest.fn() };
  const url = '/api/v1/settings/email-extraction';
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PublicEmailExtractionSettingsController],
      providers: [PermissionsGuard, { provide: EmailExtractionSettingsService, useValue: settings }],
    }).overrideGuard(AuthGuard).useValue({ canActivate(context: ExecutionContext) {
      context.switchToHttp().getRequest<{ user: AuthUser }>().user = actor;
      return true;
    } }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    settings.getPolicy.mockResolvedValue(policy);
    settings.updatePolicy.mockResolvedValue({ ...policy, revision: 1 });
    actor.permissions = ['settings.read', 'settings.manage'];
  });
  afterAll(async () => { await app?.close(); });
  it('returns the shared direct policy object with the exact actor', async () => {
    const response = await request(app.getHttpServer()).get(url).expect(200);
    expect(response.body).toEqual(policy);
    expect(settings.getPolicy).toHaveBeenCalledWith(actor);
  });
  it('passes the entire unmodified replacement to the shared audited CAS service', async () => {
    const body = { expectedPolicyHash: policy.policyHash, confidenceThreshold: 0.95, falseSkuPatterns: [' Literal '] };
    await request(app.getHttpServer()).patch(url).send(body).expect(200);
    expect(settings.updatePolicy).toHaveBeenCalledWith(body, actor);
  });
  it.each(['get', 'patch'] as const)('denies %s before service execution without current authority', async (method) => {
    actor.permissions = [];
    const response = await request(app.getHttpServer())[method](url).send({}).expect(403);
    expect(response.body).toMatchObject({ code: 'MISSING_PERMISSION', missingPermissions: [method === 'get' ? 'settings.read' : 'settings.manage'] });
    expect(settings.getPolicy).not.toHaveBeenCalled();
    expect(settings.updatePolicy).not.toHaveBeenCalled();
  });
  it.each([409, 503])('preserves shared HTTP %s and error payload', async (status) => {
    const payload = { code: status === 409 ? 'EMAIL_EXTRACTION_POLICY_CONFLICT' : 'EMAIL_EXTRACTION_POLICY_UNAVAILABLE', message: 'Synthetic refusal' };
    settings.updatePolicy.mockRejectedValueOnce(status === 409 ? new ConflictException(payload) : new ServiceUnavailableException(payload));
    const response = await request(app.getHttpServer()).patch(url).send({}).expect(status);
    expect(response.body).toMatchObject(payload);
    expect(settings.updatePolicy).toHaveBeenCalledTimes(1);
  });
});
