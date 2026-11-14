import { AuditService } from './audit.service';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { RequestContextService } from '../common/request-context.service';

const row = (tenantId: string, label: string) => ({ id: `${tenantId}-event`, tenantId, actorUserId: null,
  actorLogin: label, action: 'synthetic', entityType: 'subject', entityId: 'subject', entityLabel: label,
  detailJson: null, createdAt: new Date(0) });
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}
describe('audit cache erasure consistency', () => {
  it('does not publish a pre-erasure snapshot delivered after a redacted cache read', async () => {
    const context = new TenantContextService();
    const committed = deferred<ReturnType<typeof row>>();
    let persisted = row('a', 'private@example.test');
    const findMany = jest.fn(async () => [{ ...persisted }]);
    const service = new AuditService({ connectionEnabled: true, authAuditEvent: {
      findMany, create: jest.fn(() => committed.promise),
    } } as unknown as PrismaService, context, new RequestContextService());
    // The insert has committed, but its caller has not resumed publication yet.
    const delayed = context.run('a', () => service.recordEvent({ action: 'synthetic', entityType: 'subject', entityId: 'subject', entityLabel: 'private@example.test' }));
    persisted = row('a', '[erased]');
    service.invalidateCache();
    expect((await context.run('a', () => service.listEvents()))[0]?.entityLabel).toBe('[erased]');
    committed.resolve(row('a', 'private@example.test'));
    const stale = await delayed;
    expect((await context.run('a', () => service.listEvents())).map(event => event.entityLabel)).toEqual(['[erased]']);
    // recordEventDurably callers use the same delayed publication entry point.
    service.rememberEvent(stale);
    expect((await context.run('a', () => service.listEntityEvents('subject', 'subject')))[0]?.entityLabel).toBe('[erased]');
  });

  it('discards a load begun before invalidation', async () => {
    const context = new TenantContextService();
    const oldLoad = deferred<ReturnType<typeof row>[]>();
    const findMany = jest.fn().mockReturnValueOnce(oldLoad.promise).mockResolvedValue([row('a', '[erased]')]);
    const service = new AuditService({ connectionEnabled: true, authAuditEvent: { findMany } } as unknown as PrismaService, context, new RequestContextService());
    const result = context.run('a', () => service.listEvents());
    service.invalidateCache();
    oldLoad.resolve([row('a', 'private@example.test')]);
    expect((await result)[0]?.entityLabel).toBe('[erased]');
    expect(findMany).toHaveBeenCalledTimes(2);
    expect((await context.run('a', () => service.listEntityEvents('subject', 'subject')))[0]?.actorLogin).toBe('[erased]');
  });

  it('returns each concurrent reader its own tenant snapshot', async () => {
    const context = new TenantContextService();
    const a = deferred<ReturnType<typeof row>[]>(), b = deferred<ReturnType<typeof row>[]>();
    const findMany = jest.fn(({ where }: { where: { tenantId: string } }) => where.tenantId === 'a' ? a.promise : b.promise);
    const service = new AuditService({ connectionEnabled: true, authAuditEvent: { findMany } } as unknown as PrismaService, context, new RequestContextService());
    const resultA = context.run('a', () => service.listEvents());
    const resultB = context.run('b', () => service.listEvents());
    a.resolve([row('a', 'A')]); b.resolve([row('b', 'B')]);
    expect((await resultA).map(event => event.tenantId)).toEqual(['a']);
    expect((await resultB).map(event => event.tenantId)).toEqual(['b']);
  });
});
