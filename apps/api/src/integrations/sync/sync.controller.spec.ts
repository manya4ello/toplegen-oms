import { Test } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { SyncController } from './sync.controller';
import { SyncService } from './sync.service';
import { TenantContextService } from '../../common/tenant-context.service';
import { AuthGuard } from '../../auth/auth.guard';
import { PermissionsGuard } from '../../auth/permissions.guard';
import wire from '../../../../web/src/app/app/settings/migration/sync-wire.fixture.json';

describe('native sync HTTP wire contract consumed by migration/BFF tests', () => {
  let app: INestApplication;
  const service = { runSync: jest.fn(), getLogs: jest.fn() };
  beforeAll(async () => {
    const module = await Test.createTestingModule({ controllers: [SyncController], providers: [
      { provide: SyncService, useValue: service },
      { provide: TenantContextService, useValue: { getTenantId: () => 'synthetic-tenant' } },
    ] }).overrideGuard(AuthGuard).useValue({ canActivate: () => true })
      .overrideGuard(PermissionsGuard).useValue({ canActivate: () => true }).compile();
    app = module.createNestApplication(); await app.init();
  });
  afterAll(async () => { await app?.close(); });

  it('serializes run results as a bare array, including optional partial and unknown-progress fields', async () => {
    service.runSync.mockResolvedValue(wire.results);
    const response = await request(app.getHttpServer()).post('/integrations/sync/run').send({ entities: ['clients'] }).expect(201);
    expect(response.text).toBe(JSON.stringify(wire.results));
    expect(Array.isArray(response.body)).toBe(true);
    expect(service.runSync).toHaveBeenCalledWith('synthetic-tenant', ['clients'], undefined);
  });
  it('serializes native log dates and optional recordsFailed in a bare history array', async () => {
    service.getLogs.mockResolvedValue(wire.logs.map(log => ({ ...log, startedAt: new Date(log.startedAt),
      finishedAt: log.finishedAt ? new Date(log.finishedAt) : null })));
    const response = await request(app.getHttpServer()).get('/integrations/sync/logs?limit=10').expect(200);
    expect(response.text).toBe(JSON.stringify(wire.logs));
    expect(Array.isArray(response.body)).toBe(true);
    expect(response.body[1].recordsFailed).toBe(2);
    expect(response.body[0].createdAt).toBeUndefined();
    expect(service.getLogs).toHaveBeenCalledWith('synthetic-tenant', 10);
  });
});
