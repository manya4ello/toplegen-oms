// pg-contract-database: feat131_review_20261016 (owned; a per-run suffix is allowed)
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AuthService } from '../auth/auth.service';
import { AuthGuard } from '../auth/auth.guard';
import { PermissionsGuard } from '../auth/permissions.guard';
import { TenantContextService } from './tenant-context.service';
import { RequestContextService } from './request-context.service';
import { DeploymentProfileService } from './deployment-profile.service';
import { TenantInjectionMiddleware } from './tenant-injection.middleware';
import { IdempotencyService } from './idempotency.service';
import { RfqsController } from '../rfqs/rfqs.controller';
import { QuotationsController } from '../quotations/quotations.controller';
import { QuotationDeliveryService } from '../quotations/quotation-delivery.service';
import { SalesOrdersController } from '../sales-orders/sales-orders.controller';
import { randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { RfqsService } from '../rfqs/rfqs.service';
import { QuotationsService } from '../quotations/quotations.service';
import { SalesOrdersService } from '../sales-orders/sales-orders.service';
import { VatService } from '../vat/vat.service';
import type { AuthUser } from '../auth/auth.types';
import type { QuotationRevision } from '../quotations/quotations.types';
import { quotationRevisionSnapshotHash } from '../quotations/quotation-revision-snapshot';
import type { ParticipantsInput } from './transaction-participants';

jest.setTimeout(60_000);
const pg = process.env.FEAT131_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
pg('FEAT-131 participants durable lifecycle', () => {
  const tenantId = randomUUID(), actor = { id: randomUUID(), tenantId, login: 'roles@example.test', displayName: 'Roles test', roles: ['admin'], permissions: ['pricing.view_sensitive'] } as AuthUser;
  const context = new TenantContextService();
  let app:any,token:string,readerToken:string,foreignToken:string; const foreign=randomUUID(),requestContext=new RequestContextService(); const oldSecret=process.env.AUTH_SESSION_SECRET;
  const dealer = randomUUID(), customer = randomUUID(), other = randomUUID();
  const rfqId = randomUUID(), quotationId = randomUUID();
  const input: ParticipantsInput = { scheme: 'customer_quote_dealer_order', dealer, endCustomer: customer, quoteRecipient: customer, buyerPayer: dealer, shipTo: customer, pricingParty: dealer };
  const oldAuto = process.env.DATABASE_AUTO_CONNECT;
  let db: PrismaService, audit: AuditService, rfqs: RfqsService, quotes: QuotationsService, orders: SalesOrdersService;
  const revision: QuotationRevision = { revisionId: `${quotationId}-r1`, revisionNo: 1, status: 'draft', createdAt: new Date().toISOString(), sentAt: null, currencyCode: 'USD', exchangeRateAtQuote: '1', validUntil: '2099-12-31', incoterm: 'EXW', paymentTerms: 'Net 30', subtotal: 'USD 100.00', totalAmount: 'USD 100.00',
    vat: { basis: 'domestic', ruleId: null, label: 'VAT', ratePct: 0, resolvedAt: '2026-10-16' },
    lines: [{ id: randomUUID(), requestedText: 'Synthetic part', productName: null, quantity: 1, uom: 'pcs', costPrice: 'USD 20.00', unitPrice: 'USD 100.00', lineTotal: 'USD 100.00', marginBand: 'healthy' }] };
  beforeAll(async () => context.run(tenantId,async () => {
    if (process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || !/\/feat131_review_20261016(?:_[a-z0-9_]+)?$/.test(process.env.DATABASE_URL ?? '') || process.env.DATABASE_AUTO_CONNECT !== 'true') throw Error('owned synthetic DB required');
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context as never); await db.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(db);
    await db.tenant.create({ data: { id: tenantId, name: 'Disposable roles', slug: tenantId, trialEndsAt: new Date('2099-01-01') } });
    await db.authUser.create({ data: { id: actor.id, tenantId, login: `${actor.id}@example.test`, displayName: actor.displayName, rolesJson: [] } });
    for (const [id, displayName] of [[dealer, 'Synthetic dealer'], [customer, 'Synthetic customer'], [other, 'Other customer']] as const) await db.crmCompany.create({ data: { id, tenantId, displayName, legalName: displayName, isActive: true } });
    await db.salesRfq.create({ data: { id: rfqId, tenantId, rfqNo: 'ROLES-RFQ', requesterCompanyId: customer, requesterCompanyName: 'Synthetic customer', responsibleUserName: actor.displayName, status: 'new', receivedAt: new Date() } });
    await db.salesQuotation.create({ data: { id: quotationId, tenantId, quotationNo: 'ROLES-QUOTE', requesterCompanyId: customer, requesterCompanyName: 'Synthetic customer', responsibleUserName: actor.displayName, status: 'draft', currentRevisionNo: 1, currencyCode: 'USD', totalAmount: 'USD 100.00', validUntil: '2099-12-31', revisionsJson: [revision] as unknown as Prisma.InputJsonValue, timelineJson: [] } });
    audit = new AuditService(db, context as never, { get: () => undefined } as never);
    rfqs = new RfqsService({} as never, db, audit, {} as never, context as never, {} as never);
    quotes = new QuotationsService(rfqs, db, {} as never, audit,
      { getMinimumMarginPct: () => 10, getPricingForLine: jest.fn().mockResolvedValue({ costPrice: 20, sellingPrice: 100, markupPct: 400, marginPct: 80, belowMinMargin: false, appliedRule: null }) } as never,
      { createAlert: jest.fn(), resolveByEntity: jest.fn() } as never, context as never, { createHandoff: jest.fn() } as never,
      { getRateForDate: jest.fn().mockResolvedValue('1') } as never, new VatService(db, context as never));
    orders = new SalesOrdersService(db, quotes, audit, {} as never, {} as never, context as never, { notifyOrderStatusChange: jest.fn() } as never, { createHandoff: jest.fn() } as never);
    process.env.AUTH_SESSION_SECRET='feat131-synthetic-http-secret-not-for-production';
    await db.tenant.create({data:{id:foreign,slug:foreign,name:'Synthetic foreign',isTestTenant:true,trialEndsAt:new Date('2030-01-01')}});
    const profile=new DeploymentProfileService({NODE_ENV:'test',DEPLOYMENT_PROFILE:'legacy_saas'});
    const auth=new AuthService(db,audit,{} as never,context,{} as never,{} as never,undefined,profile);
    async function principal(tid:string,permissions:string[]){return context.run(tid,async()=>{
      const id=randomUUID(),role=`roles-${id}`,user={id,tenantId:tid,login:`${id}@example.test`,displayName:'Synthetic',roles:[role],permissions};
      await db.authRole.create({data:{tenantId:tid,code:role,displayName:'Synthetic',description:'Synthetic FEAT131',permissionsJson:permissions}});
      await db.authUser.create({data:{id,tenantId:tid,login:user.login,email:user.login,displayName:user.displayName,rolesJson:user.roles,permissionsJson:permissions}});
      await auth.reloadFromDb();return(await auth.createApiToken(user,{name:'Synthetic role test'}, undefined, { source: 'session', actorUserId: (user).id, sessionId: 'synthetic-fixture-session', authorizationEpoch: 0 })).token;
    })}
    const grants=['rfq.write','rfq.read','quotation.manage','quotation.read','sales_order.manage','companies.read'];
    token=await principal(tenantId,grants);readerToken=await principal(tenantId,['rfq.read']);foreignToken=await principal(foreign,grants);
    await context.runUnscoped(()=>auth.reloadFromDb());
    const module=await Test.createTestingModule({controllers:[RfqsController,QuotationsController,SalesOrdersController],providers:[AuthGuard,PermissionsGuard,
      {provide:AuthService,useValue:{authenticateBearerToken:auth.authenticateBearerToken.bind(auth)}},{provide:TenantContextService,useValue:context},{provide:RequestContextService,useValue:requestContext},
      {provide:RfqsService,useValue:{updateParticipants:rfqs.updateParticipants.bind(rfqs)}},{provide:QuotationsService,useValue:{updateParticipants:quotes.updateParticipants.bind(quotes)}},{provide:SalesOrdersService,useValue:{createFromQuotation:orders.createFromQuotation.bind(orders)}},{provide:QuotationDeliveryService,useValue:{}},
      {provide:IdempotencyService,useValue:new IdempotencyService(db)}]}).compile();
    app=module.createNestApplication();const middleware=new TenantInjectionMiddleware(auth,context,db,profile);
    app.use((req:any,res:any,next:any)=>requestContext.run({requestId:randomUUID()},()=>middleware.use(req,res,next)));await app.init();
  }));
  afterAll(async()=>{await app?.close();await db?.$disconnect();if(oldSecret===undefined)delete process.env.AUTH_SESSION_SECRET;else process.env.AUTH_SESSION_SECRET=oldSecret;if(oldAuto===undefined)delete process.env.DATABASE_AUTO_CONNECT;else process.env.DATABASE_AUTO_CONNECT=oldAuto});
  it('enforces real bearer/permissions/tenant and full-payload idempotency through native HTTP routes',async()=>{
    const api=request(app.getHttpServer()),rfqPath=`/rfqs/${rfqId}/participants`,qPath=`/quotations/${quotationId}/participants`,key=randomUUID();
    const body={expectedVersion:0,participants:input};
    await api.patch(rfqPath).send(body).expect(401);
    await api.patch(rfqPath).set('Authorization',`Bearer ${readerToken}`).set('Idempotency-Key',key).send(body).expect(403);
    await api.patch(rfqPath).set('Authorization',`Bearer ${foreignToken}`).set('Idempotency-Key',key).send(body).expect(res=>{if(res.status!==404)throw Error(JSON.stringify({status:res.status,body:res.body}))});
    await api.patch(rfqPath).set('Authorization',`Bearer ${token}`).send(body).expect(res=>{if(res.status!==400)throw Error(JSON.stringify({status:res.status,body:res.body}))});
    const first=await api.patch(rfqPath).set('Authorization',`Bearer ${token}`).set('Idempotency-Key',key).send(body).expect(200);
    const replay=await api.patch(rfqPath).set('Authorization',`Bearer ${token}`).set('Idempotency-Key',key).send(body).expect(200);expect(replay.body).toEqual(first.body);
    await api.patch(rfqPath).set('Authorization',`Bearer ${token}`).set('Idempotency-Key',key).send({...body,participants:{...input,shipTo:other}}).expect(409);
    await context.run(tenantId,async()=>{expect((await db.salesRfq.findUniqueOrThrow({where:{id:rfqId}})).participantsVersion).toBe(1);expect(await db.authAuditEvent.count({where:{tenantId,entityId:rfqId,action:'rfq.participants_updated'}})).toBe(1)});
    const command={revisionId:revision.revisionId,revisionNo:1,baseSnapshotHash:quotationRevisionSnapshotHash(revision),participants:input};
    await api.patch(qPath).set('Authorization',`Bearer ${readerToken}`).set('Idempotency-Key',randomUUID()).send(command).expect(403);
    await api.patch(qPath).set('Authorization',`Bearer ${foreignToken}`).set('Idempotency-Key',randomUUID()).send(command).expect(404);
    const qkey=randomUUID();await api.patch(qPath).set('Authorization',`Bearer ${token}`).set('Idempotency-Key',qkey).send(command).expect(200);
    await api.patch(qPath).set('Authorization',`Bearer ${token}`).set('Idempotency-Key',qkey).send(command).expect(200);
    await api.patch(qPath).set('Authorization',`Bearer ${token}`).set('Idempotency-Key',qkey).send({...command,participants:{...input,shipTo:other}}).expect(409);
  });
});

// Moved from transaction-participants.independent.pg.spec.ts.
const describeIndependentParticipantsPg = process.env.FEAT131_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
describeIndependentParticipantsPg('FEAT-131 participants durable lifecycle', () => {
  const tenantId = randomUUID(), actor = { id: randomUUID(), tenantId, login: 'roles@example.test', displayName: 'Roles test', roles: ['admin'], permissions: ['pricing.view_sensitive'] } as AuthUser;
  const context = { getTenantId: () => tenantId, getScopedTenantId: () => tenantId };
  const dealer = randomUUID(), customer = randomUUID(), other = randomUUID();
  const rfqId = randomUUID(), quotationId = randomUUID();
  const input: ParticipantsInput = { scheme: 'customer_quote_dealer_order', dealer, endCustomer: customer, quoteRecipient: customer, buyerPayer: dealer, shipTo: customer, pricingParty: dealer };
  const oldAuto = process.env.DATABASE_AUTO_CONNECT;
  let db: PrismaService, audit: AuditService, rfqs: RfqsService, quotes: QuotationsService, orders: SalesOrdersService;
  const revision: QuotationRevision = { revisionId: `${quotationId}-r1`, revisionNo: 1, status: 'draft', createdAt: new Date().toISOString(), sentAt: null, currencyCode: 'USD', exchangeRateAtQuote: '1', validUntil: '2099-12-31', incoterm: 'EXW', paymentTerms: 'Net 30', subtotal: 'USD 100.00', totalAmount: 'USD 100.00',
    vat: { basis: 'domestic', ruleId: null, label: 'VAT', ratePct: 0, resolvedAt: '2026-10-16' },
    lines: [{ id: randomUUID(), requestedText: 'Synthetic part', productName: null, quantity: 1, uom: 'pcs', costPrice: 'USD 20.00', unitPrice: 'USD 100.00', lineTotal: 'USD 100.00', marginBand: 'healthy' }] };
  beforeAll(async () => {
    if (process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || !/\/feat131_review_20261016(?:_[a-z0-9_]+)?$/.test(process.env.DATABASE_URL ?? '') || process.env.DATABASE_AUTO_CONNECT !== 'true') throw Error('owned synthetic DB required');
    process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context as never); await db.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(db);
    await db.tenant.create({ data: { id: tenantId, name: 'Disposable roles', slug: tenantId, trialEndsAt: new Date('2099-01-01') } });
    await db.authUser.create({ data: { id: actor.id, tenantId, login: `${actor.id}@example.test`, displayName: actor.displayName, rolesJson: [] } });
    for (const [id, displayName] of [[dealer, 'Synthetic dealer'], [customer, 'Synthetic customer'], [other, 'Other customer']] as const) await db.crmCompany.create({ data: { id, tenantId, displayName, legalName: displayName, isActive: true } });
    await db.salesRfq.create({ data: { id: rfqId, tenantId, rfqNo: 'ROLES-RFQ', requesterCompanyId: customer, requesterCompanyName: 'Synthetic customer', responsibleUserName: actor.displayName, status: 'new', receivedAt: new Date() } });
    await db.salesQuotation.create({ data: { id: quotationId, tenantId, quotationNo: 'ROLES-QUOTE', requesterCompanyId: customer, requesterCompanyName: 'Synthetic customer', responsibleUserName: actor.displayName, status: 'draft', currentRevisionNo: 1, currencyCode: 'USD', totalAmount: 'USD 100.00', validUntil: '2099-12-31', revisionsJson: [revision] as unknown as Prisma.InputJsonValue, timelineJson: [] } });
    audit = new AuditService(db, context as never, { get: () => undefined } as never);
    rfqs = new RfqsService({} as never, db, audit, {} as never, context as never, {} as never);
    quotes = new QuotationsService(rfqs, db, {} as never, audit,
      { getMinimumMarginPct: () => 10, getPricingForLine: jest.fn().mockResolvedValue({ costPrice: 20, sellingPrice: 100, markupPct: 400, marginPct: 80, belowMinMargin: false, appliedRule: null }) } as never,
      { createAlert: jest.fn(), resolveByEntity: jest.fn() } as never, context as never, { createHandoff: jest.fn() } as never,
      { getRateForDate: jest.fn().mockResolvedValue('1') } as never, new VatService(db, context as never));
    orders = new SalesOrdersService(db, quotes, audit, {} as never, {} as never, context as never, { notifyOrderStatusChange: jest.fn() } as never, { createHandoff: jest.fn() } as never);
  });
  afterAll(async () => {
    if (db) {
      await db.salesOrder.deleteMany({ where: { tenantId } }); await db.salesQuotation.deleteMany({ where: { tenantId } }); await db.salesRfq.deleteMany({ where: { tenantId } });
      await db.authAuditEvent.deleteMany({ where: { tenantId } }); await db.authUser.deleteMany({ where: { tenantId } }); await db.crmCompany.deleteMany({ where: { tenantId } }); await db.tenant.deleteMany({ where: { id: tenantId } }); await db.$disconnect();
    }
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
  });
  afterEach(() => jest.restoreAllMocks());
  const latch = () => { let resolve!: () => void; const promise = new Promise<void>(r => resolve = r); return {resolve,promise}; };
  async function fresh() {
    const id = randomUUID(), rev = structuredClone(revision); rev.revisionId = `${id}-r1`;
    await db.salesQuotation.create({ data: { id, tenantId, quotationNo: id, requesterCompanyId: customer, requesterCompanyName: 'Synthetic customer', responsibleUserName: actor.displayName, status: 'draft', currentRevisionNo: 1, currencyCode: 'USD', totalAmount: 'USD 100.00', validUntil: '2099-12-31', revisionsJson: [rev] as unknown as Prisma.InputJsonValue, timelineJson: [] } });
    quotes.publishCommittedQuotation(); return {id,rev};
  }
  async function attach(id:string, rev:QuotationRevision) {
    await quotes.updateParticipants(id,{revisionId:rev.revisionId,revisionNo:rev.revisionNo,baseSnapshotHash:quotationRevisionSnapshotHash(rev),participants:input},actor);
    return (await db.salesQuotation.findUniqueOrThrow({where:{id}})).revisionsJson as unknown as QuotationRevision[];
  }
  async function sent(id:string) {
    const row = await db.salesQuotation.findUniqueOrThrow({where:{id}}), revs = row.revisionsJson as unknown as QuotationRevision[];
    revs[0]!.status='sent';
    await db.salesQuotation.update({where:{id},data:{status:'sent',revisionsJson:revs as unknown as Prisma.InputJsonValue,documentStatusLegal:'sent'}});
    quotes.publishCommittedQuotation(); return revs[0]!;
  }
  const triple=(rev:QuotationRevision)=>({revisionId:rev.revisionId,revisionNo:rev.revisionNo,revisionSnapshotHash:quotationRevisionSnapshotHash(rev)});
  it('role edit wins against held native createRevision without losing the participant snapshot',async()=>{
    const {id,rev}=await fresh(); const entered=latch(),release=latch();
    const original=(quotes as any).writeQuotationWith.bind(quotes);
    jest.spyOn(quotes as any,'writeQuotationWith').mockImplementationOnce(async(...args:any[])=>{entered.resolve();await release.promise;return original(...args)});
    const pending=quotes.createRevision(id,actor).catch(e=>e); await entered.promise;
    await attach(id,rev); release.resolve(); expect((await pending).getStatus()).toBe(409);
    const row=await db.salesQuotation.findUniqueOrThrow({where:{id}});
    expect(row.currentRevisionNo).toBe(1); expect((row.revisionsJson as any)[0].participants.buyerPayer.companyId).toBe(dealer);
  });
  it('native new revision wins, and stale role command cannot change either revision',async()=>{
    const {id,rev}=await fresh(); await attach(id,rev);
    const before=await db.salesQuotation.findUniqueOrThrow({where:{id}}); const old=(before.revisionsJson as unknown as QuotationRevision[])[0]!;
    await quotes.createRevision(id,actor);
    await expect(quotes.updateParticipants(id,{revisionId:old.revisionId,revisionNo:old.revisionNo,baseSnapshotHash:quotationRevisionSnapshotHash(old),participants:{...input,shipTo:other}},actor)).rejects.toThrow('changed');
    const row=await db.salesQuotation.findUniqueOrThrow({where:{id}}); expect(row.currentRevisionNo).toBe(2);
    for(const r of row.revisionsJson as any[])expect(r.participants.shipTo.companyId).toBe(customer);
  });
  it('held acceptance loses to native new revision with no accepted receipt or acceptance audit',async()=>{
    const {id,rev}=await fresh(); await attach(id,rev); const offered=await sent(id);
    const entered=latch(),release=latch(),original=db.$transaction.bind(db);
    let firstCall=true; const transactional=new Proxy(db,{get(target,key){if(key==='$transaction')return async(cb:any,...args:any[])=>{if(firstCall){firstCall=false;entered.resolve();await release.promise;}return (original as any)(cb,...args)};return Reflect.get(target,key,target)}});
    (quotes as any).prismaService=transactional;
    const pending=quotes.updateDocumentLegalStatus(id,{documentStatusLegal:'accepted',...triple(offered)},actor).catch(e=>e); await entered.promise;
    await quotes.createRevision(id,actor); release.resolve(); expect((await pending).getStatus()).toBe(409);
    expect((await db.salesQuotation.findUniqueOrThrow({where:{id}})).acceptedRevisionJson).toBeNull();
    expect(await db.authAuditEvent.count({where:{tenantId,entityId:id,action:'quotation.document_status_updated'}})).toBe(0);
  });
  it('held conversion rejects a newly accepted revision instead of mixing old lines and new roles',async()=>{
    const {id,rev}=await fresh(); await attach(id,rev); const first=await sent(id);
    await quotes.updateDocumentLegalStatus(id,{documentStatusLegal:'accepted',...triple(first)},actor);
    const entered=latch(),release=latch(),original=db.$transaction.bind(db);
    let firstCall=true; const transactional=new Proxy(db,{get(target,key){if(key==='$transaction')return async(cb:any,...args:any[])=>{if(firstCall){firstCall=false;entered.resolve();await release.promise;}return (original as any)(cb,...args)};return Reflect.get(target,key,target)}});
    (orders as any).prismaService=transactional;
    const pending=orders.createFromQuotation(id,actor,undefined,triple(first)).catch(e=>e); await entered.promise;
    await quotes.createRevision(id,actor); const row=await db.salesQuotation.findUniqueOrThrow({where:{id}}),second=(row.revisionsJson as unknown as QuotationRevision[])[0]!;
    await quotes.updateParticipants(id,{revisionId:second.revisionId,revisionNo:second.revisionNo,baseSnapshotHash:quotationRevisionSnapshotHash(second),participants:{...input,shipTo:other}},actor);
    const offered=await sent(id); await quotes.updateDocumentLegalStatus(id,{documentStatusLegal:'accepted',...triple(offered)},actor);
    release.resolve();expect((await pending).getStatus()).toBe(409);
    expect(await db.salesOrder.count({where:{tenantId,linkedQuotationId:id}})).toBe(0);
    const converted=await orders.createFromQuotation(id,actor,undefined,triple(offered));
    expect(converted.order.participants?.shipTo.companyId).toBe(other);
    expect(converted.order.sourceQuotationRevisionNo).toBe(2);
  });
  it.each(['dealer_sale','direct_customer'] as const)('persists %s through native acceptance and order conversion',async scheme=>{
    const {id,rev}=await fresh(),roles={...input,scheme,quoteRecipient:scheme==='dealer_sale'?dealer:customer,buyerPayer:scheme==='dealer_sale'?dealer:customer};
    await quotes.updateParticipants(id,{revisionId:rev.revisionId,revisionNo:1,baseSnapshotHash:quotationRevisionSnapshotHash(rev),participants:roles},actor);
    const offered=await sent(id);await quotes.updateDocumentLegalStatus(id,{documentStatusLegal:'accepted',...triple(offered)},actor);
    const order=await orders.createFromQuotation(id,actor,undefined,triple(offered));
    expect(order.order.companyId).toBe(roles.buyerPayer);expect(order.order.participants?.scheme).toBe(scheme);expect(order.order.participants?.quoteRecipient.companyId).toBe(roles.quoteRecipient);
  });});
