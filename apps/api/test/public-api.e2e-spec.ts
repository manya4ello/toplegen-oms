import { Test, TestingModule } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { App } from 'supertest/types';
import { AppModule } from './../src/app.module';
import { ApiExceptionFilter } from '../src/common/api-exception.filter';
import { AuthService } from '../src/auth/auth.service';

describe('Public API contract (e2e)', () => {
  let app: INestApplication<App>;
  let token: string;
  let accountantToken: string;

  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'false';
    process.env.AUTH_SESSION_SECRET = 'e2e-test-secret-at-least-32-chars!!!';
    process.env.INTERNAL_SESSION_SECRET = 'e2e-test-internal-secret-32chars!!';

    const moduleFixture: TestingModule = await Test.createTestingModule({
      imports: [AppModule],
    }).compile();

    app = moduleFixture.createNestApplication();
    app.useGlobalFilters(app.get(ApiExceptionFilter));
    await app.init();

    const loginRes = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        login: process.env.AUTH_BOOTSTRAP_LOGIN ?? 'admin',
        password: process.env.AUTH_BOOTSTRAP_PASSWORD ?? 'admin123',
      });
    token = (loginRes.body as { token: string }).token;

    const authService = app.get(AuthService);
    const admin = await authService.getCurrentUser(token);
    await authService.createUser(
      {
        login: 'mcp-accountant',
        password: 'McpAccountant-2026!',
        displayName: 'MCP Accountant',
        roles: ['accountant'],
      },
      admin,
    );
    const accountantLogin = await request(app.getHttpServer())
      .post('/auth/login')
      .send({
        login: 'mcp-accountant',
        password: 'McpAccountant-2026!',
      })
      .expect(201);
    accountantToken = (accountantLogin.body as { token: string }).token;
  }, 30_000);

  afterAll(async () => {
    await app.close();
  });

  it('rejects unauthenticated public reads with requestId', () =>
    request(app.getHttpServer())
      .get('/api/v1/companies')
      .expect(401)
      .expect((res) => {
        expect(res.body).toMatchObject({ message: 'Missing bearer token' });
        expect(res.body.requestId).toEqual(expect.any(String));
      }));

  it('round-trips staff notes through the public and native sales order routes with revision checks', async () => {
    const id = 'ffe00001-0000-0000-0000-000000000001';
    const url = `/api/v1/sales-orders/${id}`;
    const authenticated = `Bearer ${token}`;
    const api = request(app.getHttpServer());
    const { body: contract } = await api.get('/api/v1/openapi.json').expect(200);
    const patch = contract.paths['/api/v1/sales-orders/{id}/notes'].patch;
    expect(patch['x-required-permissions']).toEqual(['sales_order.manage']);
    expect(patch.parameters).toContainEqual(expect.objectContaining({ name: 'Idempotency-Key', required: true }));
    expect(patch.requestBody.content['application/json'].schema).toMatchObject({
      required: ['notes', 'expectedUpdatedAt'], properties: { notes: { maxLength: 30_000 } },
    });
    const read = await api.get(url).set('Authorization', authenticated).expect(200);
    const body = { notes: 'Synthetic internal sales order note', expectedUpdatedAt: read.body.order.notesUpdatedAt };
    await api.patch(`${url}/notes`).set('Authorization', authenticated).send(body).expect(400);
    await api.patch(`${url}/notes`).set('Authorization', `Bearer ${accountantToken}`)
      .set('Idempotency-Key', 'e2e-sale-note-forbidden').send(body).expect(403);
    const update = () => api.patch(`${url}/notes`).set('Authorization', authenticated)
      .set('Idempotency-Key', 'e2e-sale-note-update').send(body).expect(200);
    const { body: receipt } = await update();
    expect(receipt).toMatchObject({ notes: body.notes, updatedAt: expect.any(String) });
    expect((await update()).body).toEqual({ ...receipt, idempotentReplay: true });
    const native = `/sales-orders/${id}`;
    expect((await api.get(`${native}/workspace`).set('Authorization', authenticated).expect(200)).body.order)
      .toMatchObject({ notes: body.notes, notesUpdatedAt: receipt.updatedAt });
    await api.patch(`${native}/notes`).set('Authorization', authenticated)
      .send({ ...body, notes: 'Stale edit' }).expect(409);
    await api.patch(`${native}/notes`).set('Authorization', authenticated)
      .send({ notes: '', expectedUpdatedAt: receipt.updatedAt }).expect(200);
  });

  it('returns structured clarification for AI RFQ create when company is missing', () =>
    request(app.getHttpServer())
      .post('/api/v1/actions/rfqs/prepare')
      .set('Authorization', `Bearer ${token}`)
      .send({
        requesterCompanyName: 'Definitely Missing Company',
        lines: [{ requestedText: '10 pcs ABC', quantity: 10 }],
      })
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          status: 'needs_clarification',
          code: 'COMPANY_NOT_FOUND',
          confirmationRequired: false,
        });
        expect(res.body.suggestedActions).toContain('create_company');
      }));

  it('requires requesterCompanyId for direct REST RFQ create', () =>
    request(app.getHttpServer())
      .post('/api/v1/rfqs')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'public-api-company-required-e2e')
      .send({
        requesterCompanyName: 'Atlas Industrial',
        lines: [{ requestedText: '10 pcs ABC', quantity: 10 }],
      })
      .expect(400)
      .expect((res) => {
        expect(res.body).toMatchObject({
          code: 'COMPANY_ID_REQUIRED',
        });
        expect(res.body.suggestedActions).toContain('call_resolve_company');
      }));

  it('applies Idempotency-Key to direct REST RFQ create', async () => {
    const body = {
      requesterCompanyId: 'aa000001-0000-0000-0000-000000000001',
      lines: [{ requestedText: '10 pcs public API test item', quantity: 10 }],
      notes: 'E2E public API idempotency check',
    };

    const first = await request(app.getHttpServer())
      .post('/api/v1/rfqs')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'public-api-rfq-create-e2e')
      .send(body)
      .expect(200);

    const second = await request(app.getHttpServer())
      .post('/api/v1/rfqs')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'public-api-rfq-create-e2e')
      .send(body)
      .expect(200);

    expect(second.body).toMatchObject({
      idempotentReplay: true,
      rfq: { id: first.body.rfq.id },
    });

    await request(app.getHttpServer())
      .post('/api/v1/rfqs')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'public-api-rfq-create-e2e')
      .send({
        ...body,
        notes: 'Same key, different body should conflict',
      })
      .expect(409)
      .expect((res) => {
        expect(res.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REUSED' });
      });
  });

  it('creates and patch-updates a company without clearing omitted fields', async () => {
    const created = await request(app.getHttpServer())
      .post('/api/v1/companies')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'public-api-company-create-e2e')
      .send({
        displayName: 'MCP Company Contract',
        countryCode: 'IL',
        roles: ['supplier'],
        notes: 'Created through public API E2E',
      })
      .expect(200);

    const companyId = (created.body as { company: { id: string } }).company.id;
    expect(companyId).toEqual(expect.any(String));

    await request(app.getHttpServer())
      .patch(`/api/v1/companies/${companyId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'public-api-company-update-e2e')
      .send({ notes: 'Patched without replacing the card' })
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          company: {
            id: companyId,
            legalName: 'MCP Company Contract',
            displayName: 'MCP Company Contract',
            countryCode: 'IL',
            roles: ['supplier'],
            notes: 'Patched without replacing the card',
            isActive: true,
          },
        });
      });

    await request(app.getHttpServer())
      .patch(`/api/v1/companies/${companyId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'public-api-company-update-e2e')
      .send({ notes: 'Patched without replacing the card' })
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          idempotentReplay: true,
          company: { id: companyId, displayName: 'MCP Company Contract' },
        });
      });
  });

  it('exposes the selected routine operational reads through the public API', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/sales-orders?limit=5')
      .set('Authorization', `Bearer ${token}`)
      .expect(200)
      .expect((res) => {
        expect(res.body).toMatchObject({
          items: expect.any(Array),
          limit: 5,
          offset: 0,
        });
      });

    await request(app.getHttpServer())
      .get('/api/v1/shipments?direction=incoming&limit=5')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/management/dashboard')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
  });

  it('lets a minimal finance role read balances and denies quotation access structurally', async () => {
    await request(app.getHttpServer())
      .get('/api/v1/balances?limit=5')
      .set('Authorization', `Bearer ${accountantToken}`)
      .expect(200);

    await request(app.getHttpServer())
      .get('/api/v1/quotations')
      .set('Authorization', `Bearer ${accountantToken}`)
      .expect(403)
      .expect((res) => {
        expect(res.body).toMatchObject({
          code: 'MISSING_PERMISSION',
          missingPermissions: ['quotation.read'],
          requestId: expect.any(String),
        });
      });
  });

  it('refuses to invent pricing for an RFQ without a complete supplier award', async () => {
    const rfqs = await request(app.getHttpServer())
      .get('/api/v1/rfqs?limit=1')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const rfqId = (rfqs.body as { items: Array<{ id: string }> }).items[0]?.id;
    expect(rfqId).toEqual(expect.any(String));

    await request(app.getHttpServer())
      .post(`/api/v1/quotations/from-rfq/${rfqId}`)
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'mcp-quotation-from-rfq-e2e')
      .send({})
      .expect(422)
      .expect((res) => {
        expect(res.body).toMatchObject({
          code: 'QUOTATION_PRICING_BASIS_REQUIRED',
        });
      });
  });

  it('creates an explicitly priced quotation and replays the same submission', async () => {
    const body = {
      requesterCompanyName: 'Atlas Industrial',
      currencyCode: 'EUR',
      lines: [
        {
          requestedText: '10 pcs explicit-price E2E item',
          quantity: 10,
          unitPrice: 246,
        },
      ],
      notes: 'Customer price supplied explicitly; no server-side estimate.',
    };

    const first = await request(app.getHttpServer())
      .post('/api/v1/quotations')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'mcp-explicit-quotation-e2e')
      .send(body)
      .expect(201);

    await request(app.getHttpServer())
      .post('/api/v1/quotations')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'mcp-explicit-quotation-e2e')
      .send(body)
      .expect(201)
      .expect((res) => {
        expect(res.body).toMatchObject({
          idempotentReplay: true,
          quotation: { id: first.body.quotation.id },
        });
      });
  });

  it('requires idempotency and blocks AI identity fields before a task mutation', async () => {
    await request(app.getHttpServer())
      .patch('/api/v1/tasks/task-1')
      .set('Authorization', `Bearer ${token}`)
      .send({ status: 'waiting' })
      .expect(400)
      .expect((res) => {
        expect(res.body).toMatchObject({ code: 'IDEMPOTENCY_KEY_REQUIRED' });
      });

    await request(app.getHttpServer())
      .patch('/api/v1/tasks/task-1')
      .set('Authorization', `Bearer ${token}`)
      .set('Idempotency-Key', 'mcp-ai-impersonation-e2e')
      .send({ executorType: 'ai', executorId: 'ai-employee-1' })
      .expect(400)
      .expect((res) => {
        expect(res.body).toMatchObject({
          code: 'AI_IDENTITY_IMPERSONATION_FORBIDDEN',
        });
      });
  });
});
