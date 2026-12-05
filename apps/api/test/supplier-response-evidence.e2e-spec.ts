/* eslint-disable @typescript-eslint/require-await, @typescript-eslint/no-unsafe-argument */
import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import type { App } from 'supertest/types';
import { AuthGuard } from '../src/auth/auth.guard';
import { AuthService } from '../src/auth/auth.service';
import { PermissionsGuard } from '../src/auth/permissions.guard';
import type { AuthUser } from '../src/auth/auth.types';
import { RequestContextService } from '../src/common/request-context.service';
import {
  InboxController,
  SupplierResponseController,
  SupplierOfferRevisionController,
} from '../src/inbox/inbox.controller';
import { InboxDraftService } from '../src/inbox/inbox-draft.service';
import { InboxEntityLinkService } from '../src/inbox/inbox-entity-link.service';
import { InboxWorkMatchService } from '../src/inbox/inbox-work-match.service';
import { InboxOutcomeService } from '../src/inbox/inbox-outcome.service';
import { InboxService } from '../src/inbox/inbox.service';
import { InboxSupplierOfferWorkflowService } from '../src/inbox/inbox-supplier-offer-workflow.service';

const tenantId = '11111111-1111-4111-8111-111111111111';
const actorId = '22222222-2222-4222-8222-222222222222';

function actor(permissions: AuthUser['permissions']): AuthUser {
  return {
    id: actorId,
    tenantId,
    login: 'operator@example.test',
    displayName: 'Operator',
    roles: ['procurement_manager'],
    permissions,
  };
}

describe('Supplier response evidence HTTP contract (e2e)', () => {
  let app: INestApplication<App>;
  const workflow = {
    createParse: jest.fn(async () => ({ id: 'parse-1' })),
    createManualResponse: jest.fn(async () => ({ id: 'manual-response-1' })),
    createUploadedResponse: jest.fn(async () => ({
      id: 'uploaded-response-1',
    })),
    correctRevision: jest.fn(async () => ({ id: 'revision-2' })),
    reviewRevision: jest.fn(async () => ({ id: 'revision-1' })),
  };
  const authService = {
    authenticateBearerToken: jest.fn(async (token: string) => {
      const user =
        token === 'missing-inbox-write'
          ? actor(['purchase_order.write', 'tasks.write'])
          : token === 'missing-purchase-order-write'
            ? actor(['inbox.write', 'tasks.write'])
            : token === 'missing-tasks-write'
              ? actor(['inbox.write', 'purchase_order.write'])
              : actor(['inbox.write', 'purchase_order.write', 'tasks.write']);
      return {
        user,
        auth: { source: 'session' as const },
      };
    }),
  };
  const expectNoWorkflowCalls = () => {
    expect(workflow.createParse).not.toHaveBeenCalled();
    expect(workflow.createManualResponse).not.toHaveBeenCalled();
    expect(workflow.createUploadedResponse).not.toHaveBeenCalled();
    expect(workflow.correctRevision).not.toHaveBeenCalled();
    expect(workflow.reviewRevision).not.toHaveBeenCalled();
  };

  beforeAll(async () => {
    const moduleFixture = await Test.createTestingModule({
      controllers: [
        InboxController,
        SupplierResponseController,
        SupplierOfferRevisionController,
      ],
      providers: [
        AuthGuard,
        PermissionsGuard,
        { provide: AuthService, useValue: authService },
        { provide: RequestContextService, useValue: { setAuth: jest.fn() } },
        { provide: InboxService, useValue: {} },
        { provide: InboxDraftService, useValue: {} },
        { provide: InboxEntityLinkService, useValue: {} },
        { provide: InboxOutcomeService, useValue: {} },
        { provide: InboxWorkMatchService, useValue: {} },
        {
          provide: InboxSupplierOfferWorkflowService,
          useValue: workflow,
        },
      ],
    }).compile();

    app = moduleFixture.createNestApplication();
    await app.init();
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(() => jest.clearAllMocks());

  const endpoints = [
    {
      label: 'parse',
      call: (authorization?: string) => {
        const pending = request(app.getHttpServer())
          .post('/inbox/threads/thread-1/supplier-offer-parses')
          .set('Idempotency-Key', 'parse-key')
          .send({ inquiryId: 'inquiry-1' });
        return authorization
          ? pending.set('Authorization', `Bearer ${authorization}`)
          : pending;
      },
      workflowMethod: workflow.createParse,
      expectedArgs: [
        'thread-1',
        { inquiryId: 'inquiry-1' },
        expect.objectContaining({ id: actorId, tenantId }),
        'parse-key',
      ],
    },
    {
      label: 'manual capture',
      call: (authorization?: string) => {
        const body = {
          sourceChannel: 'phone',
          sourceOccurredAt: '2026-07-12T10:00:00.000Z',
          senderSnapshot: 'Supplier sales desk',
          attestationNote: 'Recorded during the supplier call.',
          responseText: 'USD 12, seven days.',
          lines: [],
        };
        const pending = request(app.getHttpServer())
          .post('/supplier-inquiries/inquiry-1/manual-responses')
          .set('Idempotency-Key', 'manual-key')
          .send(body);
        return authorization
          ? pending.set('Authorization', `Bearer ${authorization}`)
          : pending;
      },
      workflowMethod: workflow.createManualResponse,
      expectedArgs: [
        'inquiry-1',
        expect.objectContaining({ sourceChannel: 'phone' }),
        expect.objectContaining({ id: actorId, tenantId }),
        'manual-key',
      ],
    },
    {
      label: 'file upload',
      call: (authorization?: string) => {
        let pending = request(app.getHttpServer())
          .post('/supplier-inquiries/inquiry-1/uploaded-responses')
          .set('Idempotency-Key', 'upload-key')
          .field('sourceChannel', 'file')
          .field('sourceOccurredAt', '2026-07-12T10:00:00.000Z')
          .field('senderSnapshot', 'Supplier upload desk')
          .field('attestationNote', 'Received and checked by purchasing.')
          .attach('files', Buffer.from('supplier offer'), {
            filename: 'offer.txt',
            contentType: 'text/plain',
          });
        if (authorization) {
          pending = pending.set('Authorization', `Bearer ${authorization}`);
        }
        return pending;
      },
      workflowMethod: workflow.createUploadedResponse,
      expectedArgs: [
        'inquiry-1',
        expect.objectContaining({ sourceChannel: 'file' }),
        expect.arrayContaining([
          expect.objectContaining({ originalname: 'offer.txt' }),
        ]),
        expect.objectContaining({ id: actorId, tenantId }),
        'upload-key',
      ],
    },
    {
      label: 'correct',
      call: (authorization?: string) => {
        const pending = request(app.getHttpServer())
          .patch('/supplier-offer-revisions/revision-1')
          .set('Idempotency-Key', 'correct-key')
          .send({ expectedVersion: 1, lines: [] });
        return authorization
          ? pending.set('Authorization', `Bearer ${authorization}`)
          : pending;
      },
      workflowMethod: workflow.correctRevision,
      expectedArgs: [
        'revision-1',
        { expectedVersion: 1, lines: [] },
        expect.objectContaining({ id: actorId, tenantId }),
        'correct-key',
      ],
    },
    {
      label: 'review',
      call: (authorization?: string) => {
        const pending = request(app.getHttpServer())
          .post('/supplier-offer-revisions/revision-1/review')
          .set('Idempotency-Key', 'review-key');
        return authorization
          ? pending.set('Authorization', `Bearer ${authorization}`)
          : pending;
      },
      workflowMethod: workflow.reviewRevision,
      expectedArgs: [
        'revision-1',
        expect.objectContaining({ id: actorId, tenantId }),
        'review-key',
      ],
    },
  ];

  for (const endpoint of endpoints) {
    describe(endpoint.label, () => {
      it('returns 401 without authentication and does not call the workflow', async () => {
        await endpoint.call().expect(401);
        expectNoWorkflowCalls();
      });

      it('returns 403 without inbox.write and does not call the workflow', async () => {
        await endpoint.call('missing-inbox-write').expect(403);
        expectNoWorkflowCalls();
      });

      it('returns 403 without purchase_order.write and does not call the workflow', async () => {
        await endpoint.call('missing-purchase-order-write').expect(403);
        expectNoWorkflowCalls();
      });

      it('passes the authorized request to the workflow', async () => {
        await endpoint
          .call('writer')
          .expect(endpoint.label === 'correct' ? 200 : 201);
        expect(endpoint.workflowMethod).toHaveBeenCalledTimes(1);
        expect(endpoint.workflowMethod).toHaveBeenCalledWith(
          ...endpoint.expectedArgs,
        );
      });

      if (['manual capture', 'file upload'].includes(endpoint.label)) {
        it('returns 403 without tasks.write and does not call the workflow', async () => {
          await endpoint.call('missing-tasks-write').expect(403);
          expectNoWorkflowCalls();
        });
      }

      if (endpoint.label === 'file upload') {
        it('rejects an extension/MIME mismatch before workflow work', async () => {
          await request(app.getHttpServer())
            .post('/supplier-inquiries/inquiry-1/uploaded-responses')
            .set('Authorization', 'Bearer writer')
            .set('Idempotency-Key', 'upload-mismatch-key')
            .field('sourceChannel', 'file')
            .field('sourceOccurredAt', '2026-07-12T10:00:00.000Z')
            .field('senderSnapshot', 'Supplier upload desk')
            .field('attestationNote', 'Received and checked by purchasing.')
            .attach('files', Buffer.from('not a png'), {
              filename: 'offer.png',
              contentType: 'text/plain',
            })
            .expect(400);
          expectNoWorkflowCalls();
        });
      }
    });
  }
});
