import { InboxExtractionActionsService } from '../inbox/inbox-extraction-actions.service';
import { PublicInboxController } from './public-inbox.controller';
import type { ExecutionContext, INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { InboxService } from '../inbox/inbox.service';
import { InboxOutcomeService } from '../inbox/inbox-outcome.service';
import { InboxExtractionService } from '../inbox/inbox-extraction.service';
import { InboxExtractionReviewService } from '../inbox/inbox-extraction-review.service';
import { HttpException } from '@nestjs/common';
import type { PermissionCode } from '../auth/auth.types';

jest.mock('../inbox/inbox-extraction-actions.service', () => ({ InboxExtractionActionsService: class {} }));
jest.mock('../inbox/inbox.service', () => ({ InboxService: class {} }));
jest.mock('../inbox/inbox-outcome.service', () => ({ InboxOutcomeService: class {} }));
jest.mock('../inbox/inbox-extraction.service', () => ({ InboxExtractionService: class {} }));
jest.mock('../inbox/inbox-extraction-review.service', () => ({ InboxExtractionReviewService: class {} }));

describe('PublicInboxController', () => {
  it('exposes shared GET and POST extraction routes', () => {
    const prototype = PublicInboxController.prototype as unknown as Record<string, unknown>;
    expect(typeof prototype.getExtraction).toBe('function');
    expect(typeof prototype.extractMessage).toBe('function');
  });
  it('exposes shared GET and POST durable review routes', () => {
    const prototype = PublicInboxController.prototype as unknown as Record<string, unknown>;
    expect(typeof prototype.getReview).toBe('function');
    expect(typeof prototype.updateReview).toBe('function');
  });
  it('delegates list/detail to Inbox visibility and outcome to the canonical service', async () => {
    const actor = { id: 'user-1' } as never;
    const inbox = {
      listThreads: jest.fn(async () => [{ id: 'thread-1' }]),
      getThreadWorkspace: jest.fn(async () => ({ thread: { id: 'thread-1' } })),
    };
    const outcomes = { setOutcome: jest.fn(async () => ({ outcome: 'no_action_required' })) };
    const controller = new PublicInboxController(inbox as never, outcomes as never, {} as never, {} as never, {} as never);

    await controller.list(actor, undefined, 'new', undefined, '10', '0');
    await controller.get('thread-1', actor);
    await controller.setOutcome(
      'thread-1',
      { outcome: 'no_action_required', expectedVersion: '2026-08-15T00:00:00.000Z' },
      actor,
      'agent-request-1',
    );

    expect(inbox.listThreads).toHaveBeenCalledWith(actor, undefined, 'new', undefined);
    expect(inbox.getThreadWorkspace).toHaveBeenCalledWith('thread-1', actor);
    expect(outcomes.setOutcome).toHaveBeenCalledWith(
      'thread-1', expect.objectContaining({ outcome: 'no_action_required' }), actor, 'agent-request-1',
    );
  });
});

describe('Public Inbox extraction HTTP contract (authentication override)', () => {
  let app: INestApplication;
  let permissions: PermissionCode[];
  const actor = { id: 'synthetic', tenantId: 'tenant', roles: [], permissions: [] as PermissionCode[] };
  const extraction = {
    getExtraction: jest.fn().mockResolvedValue({ status: 'completed', generation: 1, items: [{ id: 'saved-item' }] }),
    extractMessage: jest.fn().mockResolvedValue({ status: 'completed', generation: 1, items: [{ id: 'saved-item' }] }),
  };
  const url = '/api/v1/inbox/thread/messages/message/extraction';
  const actions = { prepare: jest.fn(), confirm: jest.fn().mockResolvedValue({ status: 'applied' }), lookup: jest.fn().mockResolvedValue({ status: 'not_observed', acknowledgement: 'unknown' }) };

  const review = {
    getReview: jest.fn().mockResolvedValue({ status: 'saved', reviewId: 'saved-review', revision: 1, history: [] }),
    updateReview: jest.fn().mockResolvedValue({ status: 'saved', reviewId: 'saved-review', revision: 2, operation: { status: 'committed' } }),
  };
  const reviewCommand = { operationId: '11111111-1111-4111-8111-111111111111', expectedGeneration: 1,
    expectedSourceHash: 'a'.repeat(64), expectedRevision: 0, command: 'item',
    itemId: '00000000-0000-0000-0000-000000000001', expectedItemRevision: 0,
    action: 'accept', productChoice: { kind: 'unresolved' } };
  beforeAll(async () => {
    const module = await Test.createTestingModule({
      controllers: [PublicInboxController],
      providers: [PermissionsGuard,
        { provide: InboxService, useValue: {} },
        { provide: InboxOutcomeService, useValue: {} },
        { provide: InboxExtractionService, useValue: extraction },
        { provide: InboxExtractionReviewService, useValue: review },
        { provide: InboxExtractionActionsService, useValue: actions },
      ],
    }).overrideGuard(AuthGuard).useValue({ canActivate(context: ExecutionContext) {
      actor.permissions = permissions;
      context.switchToHttp().getRequest<{ user: unknown }>().user = actor;
      return true;
    } }).compile();
    app = module.createNestApplication();
    await app.init();
  });
  beforeEach(() => {
    jest.clearAllMocks();
    permissions = ['inbox.read', 'inbox.write', 'products.read', 'ai.use'];
  });
  afterAll(async () => { await app?.close(); });
  it('reads the shared extraction with the exact current actor', async () => {
    await request(app.getHttpServer()).get(url).expect(200).expect(({ body }) => {
      expect(body.items[0].id).toBe('saved-item');
    });
    expect(extraction.getExtraction).toHaveBeenCalledWith('thread', 'message', actor);
  });
  it.each([{}, { rerank: true }, { rerank: false }, {
    mode: 'refresh_sources', expectedGeneration: 0, expectedSourceHash: 'a'.repeat(64), rerank: false,
  }])('forwards only the shared parsed request %j', async (body) => {
    await request(app.getHttpServer()).post(url).send(body).expect(201);
    expect(extraction.extractMessage).toHaveBeenCalledWith('thread', 'message', actor,
      Object.keys(body).length ? body : undefined);
  });
  it.each([{ rerank: 'true' }, { mode: 'refresh_sources' }, { expectedGeneration: 1 }, {
    mode: 'refresh_sources', expectedGeneration: 1, expectedSourceHash: 'a'.repeat(64), extra: true,
  }])('rejects invalid request %j before dispatch', async (body) => {
    await request(app.getHttpServer()).post(url).send(body).expect(400);
    expect(extraction.extractMessage).not.toHaveBeenCalled();
  });
  it.each(['inbox.read', 'products.read'] as PermissionCode[])('denies GET without %s', async (missing) => {
    permissions = permissions.filter((p) => p !== missing);
    await request(app.getHttpServer()).get(url).expect(403);
    expect(extraction.getExtraction).not.toHaveBeenCalled();
  });
  it.each(['inbox.write', 'ai.use', 'products.read'] as PermissionCode[])('denies POST without %s', async (missing) => {
    permissions = permissions.filter((p) => p !== missing);
    await request(app.getHttpServer()).post(url).send({}).expect(403);
    expect(extraction.extractMessage).not.toHaveBeenCalled();
  });
  it('delegates review reads/selectors and exact Decimal commands without ai.use', async () => {
    permissions = permissions.filter((p) => p !== 'ai.use');
    await request(app.getHttpServer()).get(`${url}/review?generation=0&beforeRevision=3&beforeGeneration=2&limit=20&operationId=${reviewCommand.operationId}`).expect(200).expect(({ body }) => {
      expect(body.reviewId).toBe('saved-review');
    });
    expect(review.getReview).toHaveBeenCalledWith('thread', 'message', actor, { generation: '0', beforeRevision: '3', beforeGeneration: '2', limit: '20', operationId: reviewCommand.operationId });
    const body = { ...reviewCommand, facts: { quantity: null, unitPrice: '999999999999.123456' } };
    await request(app.getHttpServer()).post(`${url}/review`).send(body).expect(201);
    expect(review.updateReview).toHaveBeenCalledWith('thread', 'message', actor, body);
    expect(extraction.extractMessage).not.toHaveBeenCalled();
  });
  it.each(['inbox.read', 'products.read', 'inbox.write'] as PermissionCode[])('denies review POST without %s before dispatch', async (missing) => {
    permissions = permissions.filter((p) => p !== missing);
    await request(app.getHttpServer()).post(`${url}/review`).send(reviewCommand).expect(403);
    expect(review.updateReview).not.toHaveBeenCalled();
  });
  it.each(['inbox.read', 'products.read'] as PermissionCode[])('denies review GET without %s before dispatch', async (missing) => {
    permissions = permissions.filter((p) => p !== missing);
    await request(app.getHttpServer()).get(`${url}/review`).expect(403);
    expect(review.getReview).not.toHaveBeenCalled();
  });
  it.each([{ operationId: 'bad' }, { expectedSourceHash: 'A'.repeat(64) }, { expectedRevision: 2147483647 }, { expectedItemRevision: -1 }, { extra: true },
    { facts: { quantity: '1.00001' } }, { facts: { unitPrice: '1000000000000' } }, { facts: { quantity: 2 } },
    { facts: { currencyCode: 'usd' } }, { action: 'reject' }, { action: 'reopen', reason: ' ' },
    { productChoice: { kind: 'catalog', productId: '00000000-0000-0000-0000-000000000002' } },
  ])('rejects invalid review command before shared service %j', async (change) => {
    await request(app.getHttpServer()).post(`${url}/review`).send({ ...reviewCommand, ...change }).expect(400).expect(({ body }) => {
      expect(body.code).toBe('EMAIL_REVIEW_INVALID_COMMAND');
    });
    expect(review.updateReview).not.toHaveBeenCalled();
  });
  it.each(['limit=101', 'generation=-1', 'beforeRevision=01', 'beforeGeneration=2147483647', 'operationId=bad', 'unknown=1', 'limit=1&limit=2'])('rejects invalid review selectors %s', async (query) => {
    await request(app.getHttpServer()).get(`${url}/review?${query}`).expect(400);
    expect(review.getReview).not.toHaveBeenCalled();
  });
  it.each([403, 409, 503])('preserves shared review HTTP%s payload', async (status) => {
    const payload = { code: 'EMAIL_REVIEW_REFUSAL', operationId: reviewCommand.operationId, acknowledgement: 'unknown' };
    review.updateReview.mockRejectedValueOnce(new HttpException(payload, status));
    await request(app.getHttpServer()).post(`${url}/review`).send(reviewCommand).expect(status).expect(payload);
  });
  it('routes strict action lookup/confirm through the same actor without accepting forged fields', async () => {
    const operationId = '11111111-1111-4111-8111-111111111111';
    await request(app.getHttpServer()).get(`${url}/actions`).query({ operationId }).expect(200);
    expect(actions.lookup).toHaveBeenCalledWith('thread', 'message', actor, { operationId });
    const body = { operationId, actionId: operationId, preparedHash: 'a'.repeat(64), confirmed: true };
    await request(app.getHttpServer()).post(`${url}/actions/confirm`).send(body).expect(201);
    expect(actions.confirm).toHaveBeenCalledWith('thread', 'message', actor, body);
    actions.confirm.mockClear();
    await request(app.getHttpServer()).post(`${url}/actions/confirm`).send({ ...body, actorId: 'forged' }).expect(400);
    expect(actions.confirm).not.toHaveBeenCalled();
    permissions = permissions.filter(p => p !== 'inbox.write');
    await request(app.getHttpServer()).post(`${url}/actions/confirm`).send(body).expect(403);
    expect(actions.confirm).not.toHaveBeenCalled();
  });

});
