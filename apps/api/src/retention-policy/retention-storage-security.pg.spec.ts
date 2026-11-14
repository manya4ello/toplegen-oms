import { randomUUID } from 'node:crypto';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { wrapPrismaServiceWithTenantGuard } from '../database/tenant-guard.proxy';
import { RetentionStorageSecurityService, StorageSecuritySource } from './retention-storage-security.service';
import { RETENTION_POLICY_VERSION } from './retention-category-policy';
const describePg = process.env.RETENTION_STORAGE_SECURITY_PG_TESTS === 'true' ? describe : describe.skip;
jest.setTimeout(30000);
describePg('U4 synthetic storage/security PostgreSQL contract', () => {
  const context = new TenantContextService(), tenant = randomUUID(), other = randomUUID(), actor = randomUUID();
  const now = new Date('2050-10-22T12:00:00Z');
  const previousUploads = process.env.UPLOADS_DIR;
  let db: PrismaService, service: RetentionStorageSecurityService, root: string;
  const audit = { invalidateCache: jest.fn() };
  const run = <T>(fn: () => T) => context.run(tenant, fn);
  const candidate = async (source: StorageSecuritySource, id: string) => {
    const c = (await run(() => service.preview(tenant, source, null, 100, now))).items.find(c => c.id === id);
    if (!c) throw new Error('Missing synthetic candidate'); return c;
  };
  beforeAll(async () => {
    if (!process.env.TEST_POSTGRES_URL || process.env.TEST_POSTGRES_URL !== process.env.DATABASE_URL || process.env.DATABASE_AUTO_CONNECT !== 'true' || process.env.TENANT_GUARD_GLOBAL !== 'true') throw new Error('Requires isolated PostgreSQL and enabled tenant guard');
    const base = new PrismaService(context); await base.connectIfConfigured(); db = wrapPrismaServiceWithTenantGuard(base);
    service = new RetentionStorageSecurityService(db, audit as never);
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'retention-u4-')); process.env.UPLOADS_DIR = root;
    await db.tenant.create({ data: { id: tenant, name: 'Synthetic U4', slug: `u4-${tenant}`, trialEndsAt: now, storageUsedBytes: 100 } });
    await db.retentionExecutionState.create({ data: { tenantId: tenant, policyVersion: RETENTION_POLICY_VERSION, revision: 1, mode: 'active', approvedRunId: randomUUID(), activatedBy: actor, activatedAt: new Date() } });
  });
  afterAll(async () => {
    if (db) {
      await db.$executeRaw`DELETE FROM auth_login_attempts WHERE "retentionTenantId" IN (${tenant}, ${other}) OR identifier = ${`legacy-${tenant}`}`;
      await db.authAuditEvent.deleteMany({ where: { tenantId: tenant } });
      await db.attachment.deleteMany({ where: { tenantId: tenant } });
      await db.retentionHold.deleteMany({ where: { tenantId: tenant } });
      await db.retentionExecutionState.deleteMany({ where: { tenantId: tenant } });
      await db.tenant.deleteMany({ where: { id: tenant } }); await db.$disconnect();
    }
    if (root) fs.rmSync(root, { recursive: true, force: true });
    if (previousUploads === undefined) delete process.env.UPLOADS_DIR; else process.env.UPLOADS_DIR = previousUploads;
  });
  it('isolates attribution, protects hold/stale revision, then deletes once', async () => {
    const old = new Date('2020-01-01');
    const row = await db.authLoginAttempt.create({ data: { identifier: 'synthetic', success: false, attemptedAt: old, retentionTenantId: tenant, retentionAttribution: 'single_company_installation' } });
    await db.authLoginAttempt.create({ data: { identifier: 'foreign-secret', success: false, attemptedAt: old, retentionTenantId: other, retentionAttribution: 'resolved_user' } });
    const unknown = await db.authLoginAttempt.create({ data: { identifier: `legacy-${tenant}`, success: false, attemptedAt: old } });
    const c = await candidate('login_attempt', row.id);
    expect(c.eligible).toBe(true);
    expect(JSON.stringify(await run(() => service.preview(tenant, 'login_attempt', null, 100, now)))).not.toMatch(/foreign-secret/);
    await expect(run(() => service.cleanup(tenant, c, 2, now))).rejects.toThrow('not activated');
    const hold = await db.retentionHold.create({ data: { tenantId: tenant, categoryId: 'security_events', ownerUserId: actor, reason: 'Synthetic investigation', assignedAt: old, reviewAt: new Date('2020-01-02') } });
    expect(await run(() => service.cleanup(tenant, c, 1, now))).toMatchObject({ status: 'hold' });
    await db.retentionHold.delete({ where: { id: hold.id } });
    expect(await run(() => service.cleanup(tenant, c, 1, now))).toMatchObject({ status: 'cleaned' });
    expect(await run(() => service.cleanup(tenant, c, 1, now))).toMatchObject({ status: 'missing' });
    expect(await db.authLoginAttempt.findUnique({ where: { id: unknown.id } })).not.toBeNull();
  });
  it('only removes explicit login audit, preserves legal/business evidence and invalidates cache', async () => {
    const create = (action: string) => db.authAuditEvent.create({ data: { tenantId: tenant, action, entityType: 'auth_user', createdAt: new Date('2020-01-01') } });
    const login = await create('auth.login'), consent = await create('privacy.consent'), role = await create('auth.user_roles_updated');
    const c = await candidate('security_audit', login.id);
    expect(await run(() => service.cleanup(tenant, c, 1, now))).toMatchObject({ status: 'cleaned' });
    expect(audit.invalidateCache).toHaveBeenCalled();
    expect(await db.authAuditEvent.count({ where: { id: { in: [consent.id, role.id] } } })).toBe(2);
  });
  it('removes only proven abandoned bytes, releases quota once and preserves ready/leased uploads', async () => {
    const make = async (uploadState: string, lease = false) => {
      const id = randomUUID(), file = path.join(root, id); fs.writeFileSync(file, 'abc');
      return db.attachment.create({ data: { id, tenantId: tenant, entityType: 'activity', entityId: randomUUID(), fileName: 'synthetic.txt', fileSize: 3, uploadedBy: 'Synthetic', uploadedByUserId: actor, storageKey: file, uploadState, uploadLeaseUntil: lease ? new Date('2060-01-01') : null } });
    };
    const abandoned = await make('pending'), ready = await make('ready'), leased = await make('pending', true);
    expect((await candidate('temporary_attachment', ready.id)).eligible).toBe(false);
    expect((await candidate('temporary_attachment', leased.id)).eligible).toBe(false);
    const c = await candidate('temporary_attachment', abandoned.id);
    expect(c.eligible).toBe(true);
    expect(await run(() => service.cleanup(tenant, c, 1, now))).toMatchObject({ status: 'cleaned' });
    expect(fs.existsSync(abandoned.storageKey!)).toBe(false);
    expect((await db.tenant.findUniqueOrThrow({ where: { id: tenant } })).storageUsedBytes).toBe(97n);
    expect(await run(() => service.cleanup(tenant, c, 1, now))).toMatchObject({ status: 'missing' });
    expect(fs.existsSync(ready.storageKey!)).toBe(true);
  });
  it('recovers after unlink/DB rollback using durable intent and blocks alias storage', async () => {
    const id = randomUUID(), file = path.join(root, id); fs.writeFileSync(file, 'abc');
    const data = { tenantId: tenant, entityType: 'activity', entityId: randomUUID(), fileName: 'synthetic.txt', fileSize: 3, uploadedBy: 'Synthetic', uploadedByUserId: actor, storageKey: file, uploadState: 'pending' };
    const row = await db.attachment.create({ data: { id, ...data } });
    const alias = await db.attachment.create({ data: { ...data, id: randomUUID() } });
    const c = await candidate('temporary_attachment', row.id);
    expect(await run(() => service.cleanup(tenant, c, 1, now))).toMatchObject({ status: 'shared' });
    expect(fs.existsSync(file)).toBe(true);
    await db.attachment.delete({ where: { id: alias.id } });
    const before = (await db.tenant.findUniqueOrThrow({ where: { id: tenant } })).storageUsedBytes;
    let failDelete = true;
    const failing = new RetentionStorageSecurityService({
      $transaction: (work: (tx: unknown) => Promise<unknown>) => db.$transaction(async tx => work(new Proxy(tx, {
        get(target, key) {
          if (key === '$executeRaw') return (...args: any[]) => {
            if (failDelete && String(args[0]).includes('DELETE FROM attachments')) { failDelete = false; throw new Error('synthetic after unlink'); }
            return Reflect.apply(target.$executeRaw, target, args);
          };
          const value = Reflect.get(target, key); return typeof value === 'function' ? value.bind(target) : value;
        },
      }))),
    } as never, audit as never);
    await expect(run(() => failing.cleanup(tenant, c, 1, now))).rejects.toThrow('synthetic after unlink');
    expect(fs.existsSync(file)).toBe(false);
    expect((await db.attachment.findUniqueOrThrow({ where: { id } })).uploadState).toBe('retention_pending');
    expect((await db.tenant.findUniqueOrThrow({ where: { id: tenant } })).storageUsedBytes).toBe(before);
    expect(await run(() => service.cleanup(tenant, c, 1, now))).toMatchObject({ status: 'cleaned' });
    expect((await db.tenant.findUniqueOrThrow({ where: { id: tenant } })).storageUsedBytes).toBe(before - 3n);
  });
});
