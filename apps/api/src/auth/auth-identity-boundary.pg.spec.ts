import { createHash, randomUUID } from 'node:crypto';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../database/prisma.service';
import { AuthService } from './auth.service';
import type { AuthUser } from './auth.types';
import { hashPassword } from './auth.seed';
import { authIdentifierOwner, findAuthUsersByConfirmedIdentifier, normalizeAuthIdentifier, withAuthIdentityLocks } from './auth-identity-boundary';
import { SingleCompanyBootstrapService } from '../tenants/single-company-bootstrap.service';
import { AiEmployeeService } from '../ai/agent/ai-employee.service';
import { CURATED_AI_ROLE_TEMPLATES } from '../ai/agent/ai-role-templates';
import { AuditService } from '../users/audit.service';

if (process.env.FEAT058_PG_TESTS === 'true' && (!process.env.DATABASE_URL || process.env.DATABASE_URL !== process.env.TEST_POSTGRES_URL || !['localhost','127.0.0.1'].includes(new URL(process.env.DATABASE_URL).hostname))) throw new Error('Explicit isolated PostgreSQL URLs required');
jest.setTimeout(30_000);
const pg = process.env.FEAT058_PG_TESTS === 'true' && process.env.DATABASE_URL ? describe : describe.skip;
pg('durable login and email identity boundary on PostgreSQL', () => {
  const tenantId = randomUUID(), otherTenant = randomUUID(), bootstrapTenant = randomUUID();
  let db: PrismaService;
  const oldAuto = process.env.DATABASE_AUTO_CONNECT;
  const oldSecret = process.env.AUTH_SESSION_SECRET;
  // PostgreSQL decides expiry using its own clock. These reservations have already expired.
  const expiredAt = new Date('2000-01-01T00:00:00Z');
  const pending = (email: string, expiresAt = new Date(Date.now() + 60_000)) => ({ pendingEmail: email,
    pendingEmailTokenHash: createHash('sha256').update(randomUUID()).digest('hex'), pendingEmailExpiresAt: expiresAt, pendingEmailRequestId: randomUUID() });
  async function user(login = randomUUID(), email: string | null = null, tenant = tenantId) {
    return db.authUser.create({ data: { tenantId: tenant, login, email, displayName: 'Synthetic identity', rolesJson: [], isActive: true } });
  }
  beforeAll(async () => {
    process.env.DATABASE_AUTO_CONNECT = 'true';
    process.env.AUTH_SESSION_SECRET = 'synthetic-feat058-identity-test-secret-only-12345';
    db = new PrismaService({ getTenantId: () => tenantId } as never); await db.connectIfConfigured();
    for (const id of [tenantId, otherTenant, bootstrapTenant]) await db.tenant.create({ data: { id, name: 'Disposable FEAT058', slug: id, trialEndsAt: new Date('2099-01-01') } });
  });
  afterAll(async () => {
    if (db) {
      const tenants = [tenantId, otherTenant, bootstrapTenant];
      await db.aiEmployee.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.authAuditEvent.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.authUser.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.emailSecurityState.deleteMany({ where: { tenantId: { in: tenants } } });
      await db.tenant.deleteMany({ where: { id: { in: tenants } } });
      await db.$disconnect();
    }
    if (oldAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = oldAuto;
    if (oldSecret === undefined) delete process.env.AUTH_SESSION_SECRET; else process.env.AUTH_SESSION_SECRET = oldSecret;
  });

  it('normalizes DB lookup and reservations identically without rewriting legacy values', async () => {
    const login = '\uFEFF\u00a0Legacy.СОТРУДНИК.İ.ΟΣ\u3000';
    const record = await user(login);
    const spellings = [login, login.trim(), login.trim().toLowerCase(), '\tLEGACY.СОТРУДНИК.İ.ΟΣ\n'];
    const expected = await normalizeAuthIdentifier(db, login);
    for (const value of spellings) {
      expect(await normalizeAuthIdentifier(db, value)).toBe(expected);
      expect(await authIdentifierOwner(db, tenantId, value)).toBe(record.id);
      expect((await findAuthUsersByConfirmedIdentifier(db, value, tenantId)).map((u) => u.id)).toEqual([record.id]);
    }
    expect((await db.authUser.findUniqueOrThrow({ where: { id: record.id } })).login).toBe(login);
  });

  it('coalesces own login/email, isolates tenants and blocks cross-column native SQL conflicts', async () => {
    const value = `${randomUUID()}@example.test`, own = await user(value, value);
    expect(await db.authUserIdentifier.count({ where: { tenantId, userId: own.id } })).toBe(1);
    await expect(user(randomUUID(), ` ${value.toUpperCase()} `)).rejects.toThrow();
    await expect(user(value, null, otherTenant)).resolves.toBeDefined();
    const another = await user();
    await expect(db.$executeRaw(Prisma.sql`UPDATE auth_users SET email = ${value} WHERE id = ${another.id}::uuid`)).rejects.toThrow();
    expect((await db.authUser.findUniqueOrThrow({ where: { id: another.id } })).email).toBeNull();
    await expect(db.authUserIdentifier.deleteMany({ where: { tenantId, userId: own.id } })).rejects.toThrow();
    expect(await authIdentifierOwner(db, tenantId, value)).toBe(own.id);
  });

  it('arbitrates concurrent cross-column inserts with exactly one owner', async () => {
    const value = `${randomUUID()}@example.test`;
    const results = await Promise.allSettled([user(value), user(randomUUID(), value)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((r) => r.status === 'rejected')).toHaveLength(1);
    const owner = await authIdentifierOwner(db, tenantId, value);
    expect(owner).not.toBeNull();
    expect(await db.authUserIdentifier.count({ where: { tenantId, normalizedIdentifier: value } })).toBe(1);
  });

  it('does not publish a native createUser whose database identity reservation is rejected', async () => {
    const value = `${randomUUID()}@example.test`, existing = await user(randomUUID(), value);
    const service = new AuthService(db, { recordEvent: jest.fn() } as never, {} as never,
      { getTenantId: () => tenantId } as never, {} as never, {} as never);
    const actor = { id: existing.id, tenantId, login: existing.login, roles: ['system_admin'], permissions: ['users.manage'] } as AuthUser;
    await expect(service.createUser({ login: value, displayName: 'Must not appear', password: 'Synthetic-strong-password-058!', roles: ['sales_manager'] }, actor)).rejects.toThrow();
    expect(service.listUsers(tenantId).some((u) => u.login === value)).toBe(false);
    expect(await db.authUser.count({ where: { tenantId, login: value } })).toBe(0);
    expect(await authIdentifierOwner(db, tenantId, value)).toBe(existing.id);
  });

  it('authenticates a legacy Unicode login through the actual service without cache or JS lookup rewriting', async () => {
    const login = `\u00a0${randomUUID()}.İ.ΟΣ\u3000`, password = 'Synthetic-legacy-password-058!';
    const record = await user(login);
    await db.authUser.update({ where: { id: record.id }, data: { passwordHash: hashPassword(password) } });
    const lockout = { check: jest.fn().mockResolvedValue({ locked: false }), record: jest.fn().mockResolvedValue(undefined) };
    const service = new AuthService(db, { recordEvent: jest.fn().mockResolvedValue(undefined) } as never,
      {} as never, { getTenantId: () => tenantId } as never, lockout as never, {} as never,
      undefined, { isSingleCompany: false } as never);
    const result = await service.login({ login: login.trim().toLowerCase(), password, tenantId });
    expect(result.user.id).toBe(record.id);
    expect(lockout.record).toHaveBeenCalledWith(expect.objectContaining({ identifier: await normalizeAuthIdentifier(db, login), success: true }));
    expect((await db.authUser.findUniqueOrThrow({ where: { id: record.id } })).login).toBe(login);
  });

  it('revalidates a renewed pending claim after waiting for its owner lock', async () => {
    const owner = await user(), target = await user(), value = `${randomUUID()}@example.test`;
    await db.authUser.update({ where: { id: owner.id }, data: pending(value, expiredAt) });
    let acquired!: () => void, release!: () => void;
    const locked = new Promise<void>((resolve) => { acquired = resolve; });
    const held = new Promise<void>((resolve) => { release = resolve; });
    const renew = db.$transaction(async (tx) => {
      await tx.$queryRaw(Prisma.sql`SELECT id FROM auth_users WHERE id = ${owner.id}::uuid FOR UPDATE`);
      acquired(); await held;
      await tx.authUser.update({ where: { id: owner.id }, data: pending(value) });
    });
    await locked;
    const reclaim = withAuthIdentityLocks(db, tenantId, target.id, target.id, value, async (tx) => {
      await tx.authUser.update({ where: { id: target.id }, data: pending(value) });
    });
    // The outcome assertion is causal even if the reclaimer reaches the lock after release:
    // it must re-read the renewed generation rather than trust discovery of the expired claim.
    release(); await renew;
    await expect(reclaim).rejects.toThrow('Identifier already assigned');
    expect(await authIdentifierOwner(db, tenantId, value)).toBe(owner.id);
  });

  it('versions identity changes only, reserves a pending alias and clears it on disable', async () => {
    const own = await user(), value = `${randomUUID()}@example.test`;
    const changed = await db.authUser.update({ where: { id: own.id }, data: pending(value) });
    expect(changed.identityVersion).toBe(1);
    expect((await db.authUser.update({ where: { id: own.id }, data: { displayName: 'Still synthetic' } })).identityVersion).toBe(1);
    await expect(user(value)).rejects.toThrow();
    // The boundary alone never lets a pending alias authenticate; the identity service owns that flow.
    expect(await findAuthUsersByConfirmedIdentifier(db, value, tenantId)).toEqual([]);
    const disabled = await db.authUser.update({ where: { id: own.id }, data: { isActive: false } });
    expect(disabled.identityVersion).toBe(2);
    expect(disabled.pendingEmail).toBeNull(); expect(disabled.pendingEmailTokenHash).toBeNull();
    expect(await authIdentifierOwner(db, tenantId, value)).toBeNull();
  });

  it('reclaims only expired pending-only claims atomically and deduplicates self actor locks', async () => {
    const old = await user(), target = await user(), value = `${randomUUID()}@example.test`;
    await db.authUser.update({ where: { id: old.id }, data: pending(value, expiredAt) });
    await withAuthIdentityLocks(db, tenantId, target.id, target.id, value, async (tx) => {
      await tx.authUser.update({ where: { id: target.id }, data: pending(value) });
    });
    expect(await authIdentifierOwner(db, tenantId, value)).toBe(target.id);
    expect((await db.authUser.findUniqueOrThrow({ where: { id: old.id } })).pendingEmail).toBeNull();
    await expect(withAuthIdentityLocks(db, tenantId, old.id, old.id, value, async () => undefined)).rejects.toThrow('Identifier already assigned');
    const permanent = await user(value + '.permanent');
    await db.authUser.update({ where: { id: permanent.id }, data: pending(permanent.login, expiredAt) });
    await expect(withAuthIdentityLocks(db, tenantId, old.id, old.id, permanent.login, async () => undefined)).rejects.toThrow('Identifier already assigned');
  });

  it('rolls back reclamation if its mutation fails, and cascades trigger-owned reservations', async () => {
    const old = await user(), target = await user(), value = `${randomUUID()}@example.test`;
    const initial = await db.authUser.update({ where: { id: old.id }, data: pending(value, expiredAt) });
    await expect(withAuthIdentityLocks(db, tenantId, target.id, target.id, value, async () => { throw new Error('synthetic rollback'); })).rejects.toThrow('synthetic rollback');
    expect(await authIdentifierOwner(db, tenantId, value)).toBe(old.id);
    expect((await db.authUser.findUniqueOrThrow({ where: { id: old.id } })).identityVersion).toBe(initial.identityVersion);
    await db.authUser.delete({ where: { id: old.id } });
    expect(await authIdentifierOwner(db, tenantId, value)).toBeNull();
  });

  const waitForDbLock = async () => { for(let i=0;i<100;i++){const rows=await db.$queryRawUnsafe<Array<{n:bigint}>>("SELECT count(*) n FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock'"); if(Number(rows[0]?.n)>0)return;await new Promise(r=>setTimeout(r,10))}throw Error('No real row lock wait observed') };
  for(const winner of ['renew','reclaim'] as const)it(`a pending claim is protected from the loser when ${winner} wins the lock`,async()=>{
    const owner=await user(),target=await user(),value=`${randomUUID()}@example.test`;await db.authUser.update({where:{id:owner.id},data:pending(value,expiredAt)});
    let entered!:()=>void,release!:()=>void;const enteredP=new Promise<void>(r=>entered=r),gate=new Promise<void>(r=>release=r);
    const first=winner==='renew'?db.$transaction(async tx=>{await tx.$queryRaw(Prisma.sql`SELECT id FROM auth_users WHERE id=${owner.id}::uuid FOR UPDATE`);await tx.authUser.update({where:{id:owner.id},data:pending(value)});entered();await gate}):withAuthIdentityLocks(db,tenantId,target.id,target.id,value,async tx=>{await tx.authUser.update({where:{id:target.id},data:pending(value)});entered();await gate});
    await enteredP;let settled=false;
    const second=withAuthIdentityLocks(db,tenantId,winner==='renew'?target.id:owner.id,winner==='renew'?target.id:owner.id,value,async()=>{throw Error('Loser must not enter mutation')}).then(()=>({ok:true}),error=>({ok:false,error})).finally(()=>{settled=true});
    try{await waitForDbLock();expect(settled).toBe(false);release();await first;const result=await second;expect(result.ok).toBe(false);expect('error'in result&&result.error.message).toBe('Identifier already assigned');expect(await authIdentifierOwner(db,tenantId,value)).toBe(winner==='renew'?owner.id:target.id)}finally{release();await Promise.allSettled([first,second])}
  });
  it('restarts discovery once when an owner appears mid-way, and locks it before reclaiming',async()=>{
    const owner=await user(),target=await user(),value=`${randomUUID()}@example.test`;const original=db.$queryRaw.bind(db);let discoveries=0;
    const spy=jest.spyOn(db,'$queryRaw').mockImplementation(async (...args: Parameters<typeof db.$queryRaw>)=>{const rows=await original(...args);if(String((args[0] as Prisma.Sql).sql).includes('SELECT "userId"')){discoveries++;if(discoveries===1)await db.authUser.update({where:{id:owner.id},data:pending(value,expiredAt)})}return rows});
    let callbacks=0;try{await withAuthIdentityLocks(db,tenantId,target.id,target.id,value,async tx=>{callbacks++;await tx.authUser.update({where:{id:target.id},data:pending(value)})});expect(discoveries).toBe(4);expect(callbacks).toBe(1)}finally{spy.mockRestore()}expect(await authIdentifierOwner(db,tenantId,value)).toBe(target.id);
  });
  it('bootstrap admin and AI principal creation reserve their identifiers in the database',async()=>{
    const values:Record<string,string>={AUTH_BOOTSTRAP_LOGIN:'Synthetic.Bootstrap',AUTH_BOOTSTRAP_EMAIL:'synthetic-bootstrap@example.test',AUTH_BOOTSTRAP_PASSWORD:'Synthetic-bootstrap-058-password!'};
    const bootstrap=new SingleCompanyBootstrapService(db,{isSingleCompany:true,selectedTenantId:bootstrapTenant,env:(key:string)=>values[key]} as never);expect(await bootstrap.ensureInitialAdministrator()).toBe(true);const admin=await db.authUser.findFirstOrThrow({where:{tenantId:bootstrapTenant}});expect(await authIdentifierOwner(db,bootstrapTenant,'SYNTHETIC.BOOTSTRAP')).toBe(admin.id);
    const actor=await user(),context={getTenantId:()=>tenantId},audit=new AuditService(db,context as never,{get:()=>undefined} as never);const service=new AiEmployeeService(db,context as never,{} as never,audit);
    await service.createEmployee({templateCode:CURATED_AI_ROLE_TEMPLATES[0]!.code},{id:actor.id,tenantId,login:actor.login,roles:['system_admin'],permissions:[]} as AuthUser);
    const principal=await db.authUser.findFirstOrThrow({where:{tenantId,principalType:'ai'}});expect(await authIdentifierOwner(db,tenantId,principal.login)).toBe(principal.id);await expect(user(randomUUID(),principal.login)).rejects.toThrow();expect(await findAuthUsersByConfirmedIdentifier(db,principal.login,tenantId)).toEqual([]);
  });
});
