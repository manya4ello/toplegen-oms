// pg-contract-database: feat131_u2_review_20261016 (owned; a per-run suffix is allowed)
import { DocumentGenerationService } from '../document-generation/document-generation.service';
import { DocumentPdfRenderer } from '../document-generation/document-pdf.renderer';
import { PortalService } from '../portal/portal.service';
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
    if (process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || !/\/feat131_u2_review_20261016(?:_[a-z0-9_]+)?$/.test(process.env.DATABASE_URL ?? '') || process.env.DATABASE_AUTO_CONNECT !== 'true') throw Error('owned synthetic DB required');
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
      await db.docGeneratedDocument.deleteMany({where:{tenantId}}); await db.salesOrder.deleteMany({ where: { tenantId } }); await db.salesQuotation.deleteMany({ where: { tenantId } }); await db.salesRfq.deleteMany({ where: { tenantId } });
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
    revs[0]!.status='sent'; revs[0]!.sentAt=new Date().toISOString();
    await db.salesQuotation.update({where:{id},data:{status:'sent',revisionsJson:revs as unknown as Prisma.InputJsonValue,documentStatusLegal:'sent'}});
    quotes.publishCommittedQuotation(); return revs[0]!;
  }
  const triple=(rev:QuotationRevision)=>({revisionId:rev.revisionId,revisionNo:rev.revisionNo,revisionSnapshotHash:quotationRevisionSnapshotHash(rev)});
  it('requires a new revision instead of reopening an already sent participant revision',async()=>{
    const {id,rev}=await fresh();await attach(id,rev);await sent(id);
    const before=await db.salesQuotation.findUniqueOrThrow({where:{id}});
    await expect(quotes.recalculatePricing(id,actor)).rejects.toMatchObject({status:409});
    expect((await db.salesQuotation.findUniqueOrThrow({where:{id}})).revisionsJson).toEqual(before.revisionsJson);
  });
  it('VAT rejects a previously sent revision even when legacy draft flags remain',async()=>{
    const {id,rev}=await fresh();rev.sentAt=new Date().toISOString();
    await db.salesQuotation.update({where:{id},data:{revisionsJson:[rev] as unknown as Prisma.InputJsonValue}});
    quotes.publishCommittedQuotation();
    const before=await db.salesQuotation.findUniqueOrThrow({where:{id}});
    await expect(quotes.updateVatRule(id,{revisionId:rev.revisionId,revisionNo:rev.revisionNo,baseSnapshotHash:quotationRevisionSnapshotHash(rev),vatRuleId:null},actor)).rejects.toMatchObject({response:{code:'QUOTATION_REVISION_NOT_EDITABLE'}});
    expect((await db.salesQuotation.findUniqueOrThrow({where:{id}})).revisionsJson).toEqual(before.revisionsJson);
  });
  it('legacy portal acceptance cannot mark a newer revision accepted after the original proof was captured',async()=>{
    const {id}=await fresh();const offered=await sent(id);
    (quotes as any).salesOrdersService=orders;
    const entered=latch(),release=latch(),original=db.$transaction.bind(db);let first=true;
    (orders as any).prismaService=new Proxy(db,{get(target,key){if(key==='$transaction')return async(cb:any,...args:any[])=>{if(first){first=false;entered.resolve();await release.promise;}return (original as any)(cb,...args)};return Reflect.get(target,key,target)}});
    const pending=quotes.createSalesOrderFromPortal(id,actor,{companyId:customer,...triple(offered)}).catch(e=>e);
    await entered.promise;await quotes.createRevision(id,actor);await sent(id);release.resolve();
    expect(await pending).toMatchObject({status:409});
    expect(await db.salesOrder.count({where:{tenantId,linkedQuotationId:id}})).toBe(0);
    expect((await db.salesQuotation.findUniqueOrThrow({where:{id}})).status).toBe('sent');
  });  it('persist JSON CAS rejects an edit held after its DB read when native send releases the revision',async()=>{
    const {id,rev}=await fresh();await attach(id,rev);
    const entered=latch(),release=latch(),delegate=db.salesQuotation;let first=true;
    (quotes as any).prismaService=new Proxy(db,{get(target,key){if(key==='salesQuotation')return new Proxy(delegate,{get(d,k){if(k==='updateMany')return async(args:any)=>{if(first){first=false;entered.resolve();await release.promise;}return delegate.updateMany(args)};return Reflect.get(d,k,d)}});return Reflect.get(target,key,target)}});
    const pending=quotes.recalculatePricing(id,actor).catch(e=>e);await entered.promise;await sent(id);release.resolve();
    expect(await pending).toMatchObject({status:409});
    const saved=(await db.salesQuotation.findUniqueOrThrow({where:{id}})).revisionsJson as any[];expect(saved[0].status).toBe('sent');expect(saved[0].sentAt).toBeTruthy();
    (quotes as any).prismaService=db;
  });
  it('native portal decline cannot affect a new recipient revision after proof capture',async()=>{
    const {id,rev}=await fresh();await attach(id,rev);const old=await sent(id);
    const entered=latch(),release=latch(),original=db.$transaction.bind(db);let first=true;
    (quotes as any).prismaService=new Proxy(db,{get(target,key){if(key==='$transaction')return async(cb:any,...args:any[])=>{if(first){first=false;entered.resolve();await release.promise;}return (original as any)(cb,...args)};return Reflect.get(target,key,target)}});
    const pending=quotes.mutatePortalQuotation(id,'decline','Synthetic no',actor.login,{companyId:customer,...triple(old)}).catch(e=>e);await entered.promise;
    await quotes.createRevision(id,actor);const row=await db.salesQuotation.findUniqueOrThrow({where:{id}}),next=(row.revisionsJson as unknown as QuotationRevision[])[0]!;
    await quotes.updateParticipants(id,{revisionId:next.revisionId,revisionNo:next.revisionNo,baseSnapshotHash:quotationRevisionSnapshotHash(next),participants:{...input,endCustomer:other,quoteRecipient:other}},actor);
    await sent(id);release.resolve();expect(await pending).toMatchObject({status:409});
    expect((await db.salesQuotation.findUniqueOrThrow({where:{id}})).status).toBe('sent');expect(await db.authAuditEvent.count({where:{tenantId,entityId:id,action:'quotation.portal_decline'}})).toBe(0);
    (quotes as any).prismaService=db;
  });
  it('native repricing consumes pricingParty and preserves explicit price override',async()=>{
    const {id,rev}=await fresh(),pricing=(quotes as any).pricingService;
    pricing.getPricingForLine.mockClear();pricing.getPricingForLine.mockResolvedValue({costPrice:20,sellingPrice:150,markupPct:650,marginPct:80,belowMinMargin:false,appliedRule:null});
    await attach(id,rev);expect(pricing.getPricingForLine).toHaveBeenLastCalledWith(20,undefined,undefined,dealer,10);
    const row=await db.salesQuotation.findUniqueOrThrow({where:{id}}),revs=row.revisionsJson as unknown as QuotationRevision[];revs[0]!.lines[0]!.overridePrice='USD 120.00';
    await db.salesQuotation.update({where:{id},data:{revisionsJson:revs as unknown as Prisma.InputJsonValue}});quotes.publishCommittedQuotation();
    pricing.getMarginForPrice=jest.fn().mockReturnValue({marginPct:80,belowMinMargin:false});pricing.getPricingForLine.mockClear();
    const current=revs[0]!;await quotes.updateParticipants(id,{revisionId:current.revisionId,revisionNo:current.revisionNo,baseSnapshotHash:quotationRevisionSnapshotHash(current),participants:{...input,pricingParty:other}},actor);
    const after=(await db.salesQuotation.findUniqueOrThrow({where:{id}})).revisionsJson as any[];expect(after[0].lines[0].unitPrice).toBe('USD 120.00');expect(pricing.getPricingForLine).not.toHaveBeenCalled();
  });
  it('real PDF renderer persists exact recipient roles, immutable bytes and revision ACL',async()=>{
    const {id,rev}=await fresh();await attach(id,rev);await sent(id);
    const settings={getCompanySettings:async()=>({name:'Synthetic supplier',address:'Synthetic',phone:'',email:'supplier@example.test',taxId:'',bankDetails:'',accentColor:'#0f172a',font:'inter',logoUrl:null})};
    const language={resolveDocumentLanguage:jest.fn().mockResolvedValue({language:'en',source:'user_selected'})};
    const documents=new DocumentGenerationService(db,quotes,orders,{} as never,audit,settings as never,context as never,language as never,new VatService(db,context as never),new DocumentPdfRenderer());
    const result=await documents.generateDocument('quotation',id,{documentType:'quotation',language:'en'},actor);
    const stored=await db.docGeneratedDocument.findUniqueOrThrow({where:{id:result.id}});expect(Buffer.from(stored.pdfContent!).subarray(0,5).toString()).toBe('%PDF-');expect(stored.pdfContent!.length).toBeGreaterThan(1000);
    expect((stored.renderSnapshotJson as any).counterpartyName).toBe('Synthetic customer');expect((stored.renderSnapshotJson as any).details.slice(0,6).map((x:any)=>x.value)).toEqual(['Synthetic customer','Synthetic dealer','Synthetic customer','Synthetic dealer','Synthetic customer','Synthetic dealer']);
    expect(language.resolveDocumentLanguage).toHaveBeenCalledWith(expect.objectContaining({counterpartyCompanyId:customer}));
    await db.docGeneratedDocument.update({where:{id:result.id},data:{sendStatus:'sent'}});
    const portal=new PortalService(db,{} as never,quotes,{} as never,context as never,{} as never);
    const principal={portalUserId:actor.id,activeTenantId:tenantId,allTenantIds:[tenantId],companyId:customer,companyName:'Synthetic customer',name:'Synthetic',email:actor.login,lang:'en' as const,canPlaceOrders:true};
    expect(await portal.getMyDocumentArtifact('generated_document',result.id,principal)).toEqual(Buffer.from(stored.pdfContent!));
    await expect(portal.getMyDocumentArtifact('generated_document',result.id,{...principal,companyId:dealer})).rejects.toMatchObject({status:404});
    await expect(db.docGeneratedDocument.update({where:{id:result.id},data:{pdfContent:Buffer.from('%PDF- replaced')}})).rejects.toThrow();
    expect((await db.docGeneratedDocument.findUniqueOrThrow({where:{id:result.id}})).artifactSha256).toBe(stored.artifactSha256);
  });});