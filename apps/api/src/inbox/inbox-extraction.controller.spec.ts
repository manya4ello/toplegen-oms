import type { App } from 'supertest/types';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { InboxExtractionService } from './inbox-extraction.service';
import { InboxExtractionReviewService } from './inbox-extraction-review.service';
import type { PermissionCode } from '../auth/auth.types';
import { InboxExtractionController } from './inbox-extraction.controller';
import { parseExtractionRequest } from './extraction/inbox-extraction-evidence';

jest.mock('../auth/auth.guard', () => ({ AuthGuard: class {} }));
jest.mock('./inbox-extraction.service', () => ({
  InboxExtractionService: class {},
}));
jest.mock('./inbox-extraction-review.service', () => ({
  InboxExtractionReviewService: class {},
}));

describe('extraction request contract', () => {
  it.each([
    null,
    [],
    'refresh_sources',
    { mode: 'other' },
    {
      mode: 'refresh_sources',
      expectedGeneration: -1,
      expectedSourceHash: 'a'.repeat(64),
    },
    {
      mode: 'refresh_sources',
      expectedGeneration: 1.5,
      expectedSourceHash: 'a'.repeat(64),
    },
    {
      mode: 'refresh_sources',
      expectedGeneration: 0,
      expectedSourceHash: 'BAD',
    },
    {
      mode: 'other',
      expectedGeneration: 0,
      expectedSourceHash: 'a'.repeat(64),
    },
    { mode: 'refresh_sources', expectedGeneration: 0 },
    {
      mode: 'refresh_sources',
      expectedGeneration: 0,
      expectedSourceHash: 'a'.repeat(64),
      path: '/private',
    },
  ])('rejects the invalid extraction request %j', (body) => {
    expect(() => parseExtractionRequest(body)).toThrow();
  });

  it('accepts an empty body, a rerank flag or the exact source-refresh contract', () => {
    expect(parseExtractionRequest(undefined)).toBeUndefined();
    expect(parseExtractionRequest({})).toBeUndefined();
    const refresh = {
      mode: 'refresh_sources' as const,
      expectedGeneration: 0,
      expectedSourceHash: 'a'.repeat(64),
    };
    expect(parseExtractionRequest(refresh)).toEqual(refresh);
    expect(parseExtractionRequest({ rerank: true })).toEqual({ rerank: true });
    expect(parseExtractionRequest({ ...refresh, rerank: false })).toEqual({
      ...refresh,
      rerank: false,
    });
  });
});

describe('inbox extraction endpoints', () => {
  let app: INestApplication<App>;
  let permissions: PermissionCode[];
  const extraction = {
    getExtraction: jest
      .fn()
      .mockResolvedValue({ status: 'not_started', items: [] }),
    extractMessage: jest
      .fn()
      .mockResolvedValue({ status: 'completed', items: [] }),
  };
  const url = '/inbox/threads/thread/messages/message/extraction';
  const review = {
    getReview: jest.fn().mockResolvedValue({ schemaVersion: 1 }),
    updateReview: jest.fn().mockResolvedValue({ schemaVersion: 1 }),
  };

  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [InboxExtractionController],
      providers: [
        PermissionsGuard,
        { provide: InboxExtractionService, useValue: extraction },
        { provide: InboxExtractionReviewService, useValue: review },
      ],
    })
      .overrideGuard(AuthGuard)
      .useValue({
        canActivate(context: ExecutionContext) {
          const req = context.switchToHttp().getRequest<{ user: unknown }>();
          req.user = {
            id: 'synthetic-user',
            tenantId: 'synthetic-tenant',
            permissions,
            roles: [],
          };
          return true;
        },
      })
      .compile();
    app = module.createNestApplication<INestApplication<App>>();
    await app.init();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    permissions = ['inbox.read', 'inbox.write', 'products.read', 'ai.use'];
  });
  afterAll(async () => {
    await app?.close();
  });

  it('executes GET and POST with every required permission', async () => {
    await request(app.getHttpServer()).get(url).expect(200);
    await request(app.getHttpServer()).post(url).expect(201);
    expect(extraction.getExtraction).toHaveBeenCalledTimes(1);
    expect(extraction.extractMessage).toHaveBeenCalledTimes(1);
  });
  it('allows manual review with base permissions and without ai.use', async () => {
    permissions = ['inbox.read', 'products.read', 'inbox.write'];
    await request(app.getHttpServer())
      .get(`${url}/review?limit=20`)
      .expect(200);
    await request(app.getHttpServer())
      .post(`${url}/review`)
      .send({
        operationId: '11111111-1111-4111-8111-111111111111',
        expectedGeneration: 1,
        expectedSourceHash: 'a'.repeat(64),
        expectedRevision: 0,
        command: 'item',
        itemId: '11111111-1111-4111-8111-111111111111',
        expectedItemRevision: 0,
        action: 'reopen',
        reason: 'Recheck source',
      })
      .expect(201);
    expect(review.getReview).toHaveBeenCalledWith(
      'thread',
      'message',
      expect.objectContaining({ id: 'synthetic-user' }),
      expect.anything(),
    );
    expect(review.updateReview).toHaveBeenCalledWith(
      'thread',
      'message',
      expect.objectContaining({ id: 'synthetic-user' }),
      expect.objectContaining({ command: 'item', action: 'reopen' }),
    );
  });
  it('rejects malformed review commands and selectors before service execution', async () => {
    await request(app.getHttpServer())
      .get(`${url}/review?limit=101`)
      .expect(400);
    await request(app.getHttpServer())
      .post(`${url}/review`)
      .send({ state: {} })
      .expect(400);
    expect(review.getReview).not.toHaveBeenCalled();
    expect(review.updateReview).not.toHaveBeenCalled();
  });
  it.each(['inbox.read', 'products.read', 'inbox.write'] as PermissionCode[])(
    'denies manual review without %s',
    async (missing) => {
      permissions = permissions.filter((p) => p !== missing);
      await request(app.getHttpServer())
        .post(`${url}/review`)
        .send({})
        .expect(403);
      expect(review.updateReview).not.toHaveBeenCalled();
    },
  );
  it.each([true, false])(
    'forwards an explicit ordinary rerank=%s through the actual permission guard',
    async (rerank) => {
      await request(app.getHttpServer()).post(url).send({ rerank }).expect(201);
      expect(extraction.extractMessage).toHaveBeenCalledWith(
        expect.any(String),
        expect.any(String),
        expect.objectContaining({ permissions }),
        { rerank },
      );
    },
  );
  it.each(['true', 1, null, {}, []])(
    'rejects malformed rerank %j before service execution',
    async (rerank) => {
      await request(app.getHttpServer()).post(url).send({ rerank }).expect(400);
      expect(extraction.extractMessage).not.toHaveBeenCalled();
    },
  );

  it('passes a source refresh and the route ids to the service with the signed-in user', async () => {
    const refresh = {
      mode: 'refresh_sources',
      expectedGeneration: 0,
      expectedSourceHash: 'a'.repeat(64),
    };

    await request(app.getHttpServer()).post(url).send(refresh).expect(201);

    expect(extraction.extractMessage).toHaveBeenCalledWith(
      'thread',
      'message',
      expect.objectContaining({
        id: 'synthetic-user',
        tenantId: 'synthetic-tenant',
      }),
      refresh,
    );
  });

  it('reads the extraction of the message named in the route', async () => {
    await request(app.getHttpServer()).get(url).expect(200);

    expect(extraction.getExtraction).toHaveBeenCalledWith(
      'thread',
      'message',
      expect.objectContaining({ id: 'synthetic-user' }),
    );
  });

  it.each(['inbox.read', 'products.read'] as PermissionCode[])(
    'denies reading the review without %s',
    async (missing) => {
      permissions = permissions.filter((p) => p !== missing);
      await request(app.getHttpServer()).get(`${url}/review`).expect(403);
      expect(review.getReview).not.toHaveBeenCalled();
    },
  );

  it('rejects unknown refresh JSON before service execution', async () => {
    await request(app.getHttpServer())
      .post(url)
      .send({
        mode: 'refresh_sources',
        expectedGeneration: 0,
        expectedSourceHash: 'a'.repeat(64),
        path: '/private',
      })
      .expect(400);
    expect(extraction.extractMessage).not.toHaveBeenCalled();
  });

  it.each(['inbox.read', 'products.read'] as PermissionCode[])(
    'denies GET without %s before service execution',
    async (missing) => {
      permissions = permissions.filter((p) => p !== missing);
      const result = await request(app.getHttpServer()).get(url).expect(403);
      expect(result.body).toMatchObject({
        code: 'MISSING_PERMISSION',
        missingPermissions: [missing],
      });
      expect(extraction.getExtraction).not.toHaveBeenCalled();
      expect(extraction.extractMessage).not.toHaveBeenCalled();
    },
  );

  it.each(['inbox.write', 'ai.use', 'products.read'] as PermissionCode[])(
    'denies POST without %s before service execution',
    async (missing) => {
      permissions = permissions.filter((p) => p !== missing);
      const result = await request(app.getHttpServer()).post(url).expect(403);
      expect(result.body).toMatchObject({
        code: 'MISSING_PERMISSION',
        missingPermissions: [missing],
      });
      expect(extraction.getExtraction).not.toHaveBeenCalled();
      expect(extraction.extractMessage).not.toHaveBeenCalled();
    },
  );
});
