import { randomUUID } from 'node:crypto';
import { ConflictException, NotFoundException } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthService } from '../auth/auth.service';
import { signToken, verifyToken } from '../auth/auth.token';
import { RequestContextService } from '../common/request-context.service';
import { PrismaService } from '../database/prisma.service';
import type { AuthUser } from '../auth/auth.types';
import { AuditService } from '../users/audit.service';
import { SupplierQualificationController } from './supplier-qualification.controller';
import { checkPurchasingQualification, checkPurchaseOrder, previewQualifications } from './supplier-qualification';

jest.setTimeout(60000);
const describePostgres = process.env.SUPPLIER_QUALIFICATION_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
describePostgres('Supplier qualification on PostgreSQL', () => {
  const tenantId = 'qualification-' + randomUUID();
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'evaluator@example.test', displayName: 'Evaluator', roles: [], permissions: [] };
  let db: PrismaService, controller: SupplierQualificationController;
  const supplier = randomUUID(), otherSupplier = randomUUID(), product = randomUUID(), otherProduct = randomUUID();
  const subject = randomUUID(), context = { getTenantId: () => tenantId };
  const evaluation = { outcome: 'approved', criteria: 'Delivered quantities match the order',
    evidence: 'Receiving record Q-014', reason: 'Inspection passed', reviewDueAt: '2099-01-01T00:00:00Z' };
  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context as never);
    await db.connectIfConfigured();
    controller = new SupplierQualificationController(db, new AuditService(db, context as never, { get: () => null } as never));
    await db.crmCompany.create({ data: { id: supplier, tenantId, legalName: 'Test supplier', displayName: 'Test supplier',
      roles: { create: { roleType: 'supplier' } } } });
    await db.crmCompany.create({ data: { id: otherSupplier, tenantId: tenantId + '-other', legalName: 'Other', displayName: 'Other',
      roles: { create: { roleType: 'supplier' } } } });
    await db.catalogProduct.createMany({ data: [
      { id: product, tenantId, defaultName: 'Fastener', baseUomCode: 'pcs', categoryName: 'Fasteners' },
      { id: otherProduct, tenantId, defaultName: 'Case', baseUomCode: 'pcs', categoryName: 'Packaging' },
    ] });
  });
  afterAll(async () => {
    await db.procSupplierQualificationCheck.deleteMany({ where: { tenantId } });
    await db.procSupplierQualificationDecision.deleteMany({ where: { tenantId } });
    await db.procSupplierQualificationScope.deleteMany({ where: { tenantId } });
    await db.authAuditEvent.deleteMany({ where: { tenantId } });
    await db.catalogProduct.deleteMany({ where: { tenantId } });
    await db.crmCompany.deleteMany({ where: { id: { in: [supplier,otherSupplier] } } });
    await db.$disconnect();
  });
  const order = (sku: string, existing = false) => db.$transaction((tx) => checkPurchasingQualification(tx, actor,
    { supplierCompanyId: supplier, subjectId: subject, action: existing ? 'external_issue' : 'award', productIds: [sku], recordExistingFact: existing }));
  it('activates only the selected category, versions decisions and preserves evidence for later transactions', async () => {
    await order(product);
    expect(await db.procSupplierQualificationCheck.count({ where: { tenantId } })).toBe(0);
    const directory = await controller.workspace(supplier, { ...actor, permissions: ['settings.manage'] });
    expect(directory.categories).toEqual(['Fasteners', 'Packaging']);
    expect((await controller.workspace(supplier, actor)).categories).toEqual([]);
    const scope = await controller.setScope({ kind: 'category', value: directory.categories[0], enabled: true,
      expectedRevision: 0, reason: 'Require inspection for fasteners' }, actor);
    const decision = { ...evaluation, expectedRevision: 0, scopeId: scope.id };
    await expect(controller.recordDecision(otherSupplier, decision, actor)).rejects.toBeInstanceOf(NotFoundException);
    await expect(order(product)).rejects.toMatchObject({response: { reason: 'not_evaluated' }});
    await order(otherProduct);
    const preview = await previewQualifications(db, tenantId, [
      { id: 'gated', supplierCompanyId: supplier, productIds: [product] }, { id: 'outside', supplierCompanyId: supplier, productIds: [otherProduct] } ]);
    expect(preview.get('gated')).toEqual({ allowed: false, reason: 'not_evaluated' });
    expect(preview.has('outside')).toBe(false);
    const results = await Promise.allSettled([controller.recordDecision(supplier, decision, actor), controller.recordDecision(supplier, decision, actor)]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.find((result) => result.status === 'rejected')).toMatchObject({reason: expect.any(ConflictException)});
    await order(product);
    await controller.recordDecision(supplier, { ...decision, expectedRevision: 1, outcome: 'blocked', reason: 'Receiving claim Q-015' }, actor);
    await expect(order(product)).rejects.toMatchObject({response: {reason: 'blocked'}});
    await order(product, true);
    await expect(db.$transaction((tx) => checkPurchaseOrder(tx, { id: subject, supplierCompanyId: supplier, sourceOfferId: null,
      linesJson: [{id: 'old-line', productId: product}] }, actor, 'legacy_sent'))).rejects.toThrow(ConflictException);
    const historical = await controller.workspace(supplier, actor);
    expect(historical.checks.map((check) => check.evidenceJson)).toEqual(expect.arrayContaining([
      [expect.objectContaining({ result: 'approved', revision: 1 })], [expect.objectContaining({ result: 'blocked', revision: 2 })],
    ]));
    await expect(controller.recordDecision(supplier, { ...decision, outcome: 'exception', expectedRevision: 2 }, actor)).rejects.toThrow();
    await controller.recordDecision(supplier, { ...decision, outcome: 'exception', expectedRevision: 2, validUntil: '2099-01-01T00:00:00Z' }, actor);
    await order(product);
    await controller.recordDecision(supplier, { ...decision, outcome: 'exception', expectedRevision: 3,
      validFrom: '2020-01-01T00:00:00Z', validUntil: '2020-02-01T00:00:00Z' }, actor);
    await expect(order(product)).rejects.toMatchObject({ response: { reason: 'expired' } });
    await expect(controller.setScope({ kind: 'category', value: 'Fasteners', enabled: false,
      expectedRevision: 0, reason: 'stale' },actor)).rejects.toThrow(ConflictException);
    await controller.setScope({ kind: 'category', value: 'Fasteners', enabled: false, expectedRevision: 1, reason: 'Policy withdrawn' },actor);
    await order(product);
    expect((await controller.workspace(supplier, actor)).decisions).toHaveLength(4);
  });

  it('enforces read, scope management and evaluation permissions on the real HTTP routes', async () => {
    const secret = 'synthetic-qualification-http-session-secret';
    const audit = new AuditService(db,context as never,{get: () => null} as never);
    const module = await Test.createTestingModule({ controllers: [SupplierQualificationController], providers: [
      {provide: PrismaService,useValue:db}, {provide: AuditService,useValue:audit},
      {provide: RequestContextService,useValue:{setAuth: () => undefined}},
      {provide: AuthService,useValue:{ authenticateBearerToken: async (token: string) => ({
        user: verifyToken(token,secret), auth: {authType:'session'},
      }) }},
    ] }).compile();
    const app = module.createNestApplication();
    await app.init();
    const header = (permissions: AuthUser['permissions']) => 'Bearer ' + signToken({...actor,permissions},secret);
    const url = '/procurement/supplier-qualifications/';
    try {
      const http = request(app.getHttpServer());
      await http.get(url + supplier).expect(401);
      await http.get(url + supplier).set('Authorization',header(['sales_order.read'])).expect(403);
      await http.get(url + supplier).set('Authorization',header(['purchase_order.read'])).expect(200);
      const scope = { kind:'all', enabled:false, expectedRevision:0, reason:'Prepare evaluation' };
      for (const permissions of [['purchase_order.read','purchase_order.write'],['compliance.manage']] as AuthUser['permissions'][]) {
        await http.post(url + 'scopes').set('Authorization',header(permissions)).send(scope).expect(403);
      }
      const scopeResult = await http.post(url + 'scopes').set('Authorization',header(['settings.manage'])).send(scope).expect(201);
      const decision = {...evaluation,scopeId:scopeResult.body.id,expectedRevision:0};
      for (const permissions of [['purchase_order.read','purchase_order.write'],['settings.manage']] as AuthUser['permissions'][]) {
        await http.post(url + supplier + '/decisions').set('Authorization',header(permissions)).send(decision).expect(403);
      }
      await http.post(url + supplier + '/decisions').set('Authorization',header(['compliance.manage'])).send(decision).expect(201);
      const read = await http.get(url + supplier).set('Authorization',header(['purchase_order.read'])).expect(200);
      expect(read.body.decisions).toEqual(expect.arrayContaining([expect.objectContaining({scopeId:decision.scopeId,revision:1})]));
    } finally { await app.close(); }
  });
});
