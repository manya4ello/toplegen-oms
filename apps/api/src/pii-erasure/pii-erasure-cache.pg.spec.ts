import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';
import { AuditService } from '../users/audit.service';
import { CompaniesService } from '../companies/companies.service';
import { PiiErasureService } from './pii-erasure.service';
import type { AuthUser } from '../auth/auth.types';
import type { ErasureScope } from './pii-erasure.types';
import * as contactLocks from '../companies/contact-erasure-lock';

const describePg = process.env.BUG160_PG_TESTS === 'true' ? describe : describe.skip;
describePg('erasure and warm caches: audit cache, contact writers and primary-contact locks on PostgreSQL', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID();
  const context = new TenantContextService();
  const actor: AuthUser = { id: randomUUID(), tenantId, login: 'operator@example.test', displayName: 'Synthetic', roles: [], permissions: ['compliance.manage', 'companies.write'] };
  let base: PrismaService, prisma: PrismaService, audit: AuditService, erasure: PiiErasureService, companies: CompaniesService;
  const run = <T>(fn: () => T) => context.run(tenantId, fn);
  beforeAll(async () => {
    if (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || process.env.DATABASE_AUTO_CONNECT !== 'true') throw new Error('Requires owned isolated PostgreSQL');
    base = new PrismaService(context); await base.connectIfConfigured(); prisma = wrapPrismaServiceWithTenantGuard(base);
    for (const id of [tenantId, otherTenant]) await base.tenant.create({ data: { id, slug: `bug160-${id}`, name: 'Synthetic', trialEndsAt: new Date('2030-01-01'), isTestTenant: true } });
    audit = new AuditService(prisma, context, new RequestContextService());
    erasure = new PiiErasureService(prisma, audit); companies = new CompaniesService(prisma, audit, context);
  });
  afterAll(async () => {
    if (!base) return;
    for (const id of [tenantId, otherTenant]) {
      await base.piiAnonymizationLog.deleteMany({ where: { tenantId: id } });
      await base.dataErasureJob.deleteMany({ where: { tenantId: id } });
      await base.authAuditEvent.deleteMany({ where: { tenantId: id } });
      await base.crmContact.deleteMany({ where: { company: { tenantId: id } } });
      await base.crmCompany.deleteMany({ where: { tenantId: id } });
      await base.emailSecurityState.deleteMany({ where: { tenantId: id } });
      await base.tenant.delete({ where: { id } });
    }
    await base.$disconnect();
  });
  async function job(email: string, scopes: ErasureScope[]) {
    return base.dataErasureJob.create({ data: { tenantId, targetEmail: email, erasureScope: scopes, requestedBy: 'synthetic' } });
  }
  it('removes warm audit PII and does not recreate the target label in terminal events', async () => {
    const email = `${randomUUID()}@example.test`;
    const subjectId = randomUUID();
    await run(() => audit.recordEvent({ action: 'synthetic.subject', entityType: 'subject', entityId: subjectId, entityLabel: email }));
    expect((await run(() => audit.listEvents())).some(event => event.entityLabel === email)).toBe(true);
    const task = await job(email, ['audit_actor']);
    await run(() => erasure.executeJob(tenantId, task.id, actor));
    const events = await run(() => audit.listEvents());
    expect(events.some(event => event.entityLabel === email)).toBe(false);
    expect(events.find(event => event.entityId === task.id)?.entityLabel).toBe(task.id);
    expect((await run(() => audit.listEntityEvents('subject', subjectId)))[0]?.entityLabel).toBe('[erased]');
  });

  it('unrelated stale edit cannot recreate erased contact; non-PII fields remain editable', async () => {
    const email = `${randomUUID()}@example.test`;
    const company = await base.crmCompany.create({ data: { tenantId, legalName: 'Synthetic', displayName: 'Synthetic' } });
    const a = await base.crmContact.create({ data: { companyId: company.id, fullName: 'Private A', email, phone: '123', mobile: '456', fullNameLatin: 'Private A Latin' } });
    const b = await base.crmContact.create({ data: { companyId: company.id, fullName: 'Contact B', email: 'b@example.test', mobile: '789', fullNameLatin: 'B Latin' } });
    const workspace = await run(() => companies.getCompanyWorkspace(company.id));
    const oldRead = jest.spyOn(companies, 'getCompanyWorkspace').mockResolvedValue(workspace);
    const task = await job(email, ['crm_contacts']);
    try {
      await run(() => erasure.executeJob(tenantId, task.id, actor));
      await run(() => companies.updateContact(company.id, b.id, { fullName: 'Contact B', email: 'b@example.test', phone: '', positionTitle: 'Updated role', isPrimary: true }, actor));
      expect(await base.crmContact.findUnique({ where: { id: a.id } })).toMatchObject({ fullName: '[Erased]', email: null, phone: null, mobile: null, fullNameLatin: null });
      expect(await base.crmContact.findUnique({ where: { id: b.id } })).toMatchObject({ mobile: '789', fullNameLatin: 'B Latin', positionTitle: 'Updated role' });
      await expect(run(() => companies.updateContact(company.id, a.id, { fullName: 'Private A', email, phone: '123', positionTitle: '', isPrimary: false }, actor))).rejects.toMatchObject({ status: 409 });
    } finally { oldRead.mockRestore(); }
    await run(() => companies.updateContact(company.id, a.id, { fullName: '[Erased]', email: '', phone: '', positionTitle: 'Allowed role', isPrimary: false }, actor));
    expect(await base.crmContact.findUnique({ where: { id: a.id } })).toMatchObject({ positionTitle: 'Allowed role', email: null });
    expect(await base.piiAnonymizationLog.count({ where: { erasureJobId: task.id, entityId: a.id } })).toBe(1);
  });

  it('serializes primary contacts and rejects cross-tenant company writes', async () => {
    const company = await base.crmCompany.create({ data: { tenantId, legalName: 'Primary test', displayName: 'Primary test' } });
    const input = { fullName: 'Primary', email: '', phone: '', positionTitle: '', isPrimary: true };
    await Promise.all([
      run(() => companies.createContact(company.id, { ...input, fullName: 'Primary A' }, actor)),
      run(() => companies.createContact(company.id, { ...input, fullName: 'Primary B' }, actor)),
    ]);
    expect(await base.crmContact.count({ where: { companyId: company.id } })).toBe(2);
    expect(await base.crmContact.count({ where: { companyId: company.id, isPrimary: true } })).toBe(1);
    await expect(context.run(otherTenant, () => companies.createContact(company.id, input, { ...actor, tenantId: otherTenant }))).rejects.toMatchObject({ status: 404 });
    expect(await base.crmContact.count({ where: { companyId: company.id } })).toBe(2);
  });

  function deferred() { let resolve!: () => void; const promise = new Promise<void>(r => resolve = r); return { promise, resolve }; }
  async function pendingAdvisory() {
    for (let i=0;i<100;i++) {
      const rows=await base.$queryRaw<Array<{ count: bigint }>>`SELECT count(*)::bigint AS count FROM pg_stat_activity WHERE datname=current_database() AND wait_event='advisory'`;
      if (Number(rows[0]?.count)>0) return;
      await new Promise(r=>setTimeout(r,20));
    }
    throw new Error('Expected a real PostgreSQL advisory-lock waiter');
  }
  async function contacts() {
    const email=`${randomUUID()}@example.test`;
    const company=await base.crmCompany.create({data:{tenantId,displayName:'Synthetic causal',legalName:'Synthetic causal'}});
    const a=await base.crmContact.create({data:{companyId:company.id,fullName:'Private A',email,phone:'123',mobile:'456',fullNameLatin:'PRIVATE'}});
    const b=await base.crmContact.create({data:{companyId:company.id,fullName:'Keep B',email:'b@example.test',mobile:'KEEP',fullNameLatin:'KEEP LATIN'}});
    return {email,company,a,b};
  }
  afterEach(()=>jest.restoreAllMocks());
  it('delayed committed audit publication cannot restore the erased row after a fresh read',async()=>{
    const email=`${randomUUID()}@example.test`,entityId=randomUUID();const committed=deferred(),release=deferred();
    const delegate=prisma.authAuditEvent;let first=true;
    const wrapped=new Proxy(prisma,{get(target,key){if(key==='authAuditEvent')return new Proxy(delegate,{get(d,m){if(m==='create')return async(args:any)=>{const result=await d.create(args);if(first){first=false;committed.resolve();await release.promise;}return result;};return d[m as keyof typeof d];}});return Reflect.get(target,key);}});
    const localAudit=new AuditService(wrapped,context,new RequestContextService());const localErasure=new PiiErasureService(prisma,localAudit);
    const publishing=run(()=>localAudit.recordEvent({action:'synthetic.delayed',entityType:'subject',entityId,entityLabel:email}));
    await committed.promise;const task=await job(email,['audit_actor']);
    try{await run(()=>localErasure.executeJob(tenantId,task.id,actor));
      expect((await run(()=>localAudit.listEntityEvents('subject',entityId)))[0]?.entityLabel).toBe('[erased]');
    }finally{release.resolve();}
    await publishing;
    expect((await run(()=>localAudit.listEntityEvents('subject',entityId)))[0]?.entityLabel).toBe('[erased]');
  });
  for(const first of ['erasure','writer'] as const) it(`real company lock serializes ${first} first without stale unrelated-contact resurrection`,async()=>{
    const {email,company,a,b}=await contacts();const task=await job(email,['crm_contacts']);
    const entered=deferred(),release=deferred();const lock=contactLocks.lockCompanyContacts;let initial=true;
    jest.spyOn(contactLocks,'lockCompanyContacts').mockImplementation(async(...args)=>{await lock(...args);if(initial){initial=false;entered.resolve();await release.promise;}});
    const write=()=>run(()=>companies.updateContact(company.id,b.id,{fullName:'Keep B',email:'b@example.test',phone:'',positionTitle:'Updated',isPrimary:true},actor));
    const erase=()=>run(()=>erasure.executeJob(tenantId,task.id,actor));
    const one=first==='erasure'?erase():write();await entered.promise;const two=first==='erasure'?write():erase();
    try{await pendingAdvisory();}finally{release.resolve();}
    await Promise.all([one,two]);
    expect(await base.crmContact.findUnique({where:{id:a.id}})).toMatchObject({fullName:'[Erased]',email:null,phone:null,mobile:null,fullNameLatin:null});
    expect(await base.crmContact.findUnique({where:{id:b.id}})).toMatchObject({positionTitle:'Updated',mobile:'KEEP',fullNameLatin:'KEEP LATIN'});
  });
  it('same-contact stale writer really waits for erasure and is denied after commit',async()=>{
    const {email,company,a}=await contacts(),task=await job(email,['crm_contacts']);const entered=deferred(),release=deferred();const lock=contactLocks.lockCompanyContacts;let initial=true;
    jest.spyOn(contactLocks,'lockCompanyContacts').mockImplementation(async(...args)=>{await lock(...args);if(initial){initial=false;entered.resolve();await release.promise;}});
    const erasing=run(()=>erasure.executeJob(tenantId,task.id,actor));await entered.promise;
    const writing=run(()=>companies.updateContact(company.id,a.id,{fullName:'Private A',email,phone:'123',positionTitle:'',isPrimary:false},actor));
    const outcome=writing.then(()=>null,e=>e);
    try{await pendingAdvisory();}finally{release.resolve();}
    await erasing;expect(await outcome).toMatchObject({status:409});expect((await base.crmContact.findUnique({where:{id:a.id}}))?.email).toBeNull();
  });
  it('contact erasure and stable-ID evidence roll back together when log insertion fails',async()=>{
    const {email,a}=await contacts(),task=await job(email,['crm_contacts']);const transaction=base.$transaction.bind(base);
    jest.spyOn(base,'$transaction').mockImplementation(((fn:any)=>transaction(async(tx:any)=>fn(new Proxy(tx,{get(target,key){if(key==='piiAnonymizationLog')return new Proxy(target.piiAnonymizationLog,{get(delegate,method){if(method==='createMany')return async()=>{throw new Error('synthetic log failure')};return delegate[method];}});return target[key];}})))) as any);
    await expect(run(()=>erasure.executeJob(tenantId,task.id,actor))).rejects.toThrow('synthetic log failure');
    expect(await base.crmContact.findUnique({where:{id:a.id}})).toMatchObject({fullName:'Private A',email,phone:'123',mobile:'456',fullNameLatin:'PRIVATE'});
    expect(await base.piiAnonymizationLog.count({where:{erasureJobId:task.id}})).toBe(0);
  });
});
