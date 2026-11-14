import { randomUUID } from 'node:crypto';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import { CommunicationService } from './communication.service';
import { CommunicationPolicyService } from './communication-policy.service';
import type { AuthUser } from '../auth/auth.types';

const url = process.env.TEST_POSTGRES_URL;
const pg = process.env.FEAT063_PG_TESTS === 'true' && url ? describe : describe.skip;
pg('AI draft-only persistence even under autonomous policy', () => {
  const tenantId = randomUUID(); const actor: AuthUser = { id: randomUUID(), tenantId, login: 'synthetic-drafter', displayName: 'Synthetic', roles: ['sales_manager'], permissions: ['communication.send'] };
  const context = { getTenantId: () => tenantId }; const send = jest.fn(); const prepare = jest.fn();
  const originalUrl = process.env.DATABASE_URL; const originalAuto = process.env.DATABASE_AUTO_CONNECT;
  let db: PrismaService; let service: CommunicationService;
  beforeAll(async () => {
    if (!url || !['localhost','127.0.0.1'].includes(new URL(url).hostname)) throw new Error('Isolated loopback PostgreSQL required');
    process.env.DATABASE_URL = url; process.env.DATABASE_AUTO_CONNECT = 'true';
    db = new PrismaService(context as never); await db.connectIfConfigured();
    await db.tenant.create({ data: { id: tenantId, name: 'FEAT063 synthetic', slug: `feat063-${tenantId}`, isTestTenant: true, trialEndsAt: new Date('2030-01-01') } });
    await db.authUser.create({ data: { id: actor.id, tenantId, login: actor.login, displayName: actor.displayName, rolesJson: actor.roles, permissionsJson: actor.permissions } });
    await db.communicationPolicy.create({ data: { tenantId, roleCode: 'sales_manager', channel: 'email', action: 'reply', riskLevel: 'normal', autonomyMode: 'autonomous', isActive: true } });
    const audit = new AuditService(db, context as never, { get: () => undefined } as never);
    service = new CommunicationService(db, context as never, new CommunicationPolicyService(db, context as never, audit), { send, prepare } as never, audit);
  });
  afterAll(async () => {
    if (db) {
      await db.salesIntakeMessage.deleteMany({ where: { thread: { tenantId } } });
      await db.salesIntakeThread.deleteMany({ where: { tenantId } });
      await db.authAuditEvent.deleteMany({ where: { tenantId } });
      await db.communicationPolicy.deleteMany({ where: { tenantId } });
      await db.authUser.deleteMany({ where: { tenantId } });
      await db.emailSecurityState.deleteMany({ where: { tenantId } });
      await db.tenant.deleteMany({ where: { id: tenantId } }); await db.$disconnect();
    }
    if (originalUrl === undefined) delete process.env.DATABASE_URL; else process.env.DATABASE_URL = originalUrl;
    if (originalAuto === undefined) delete process.env.DATABASE_AUTO_CONNECT; else process.env.DATABASE_AUTO_CONNECT = originalAuto;
  });
  const command = { recipient: 'synthetic@example.test', subject: 'Synthetic subject', text: 'Synthetic body', entityType: 'rfq', entityId: randomUUID(), entityRef: 'SYNTHETIC-063' };
  it('commits native draft/audit/thread but never prepares or sends transport', async () => {
    const result = await db.$transaction(tx => service.prepareAiEmailDraft(command, actor, tx));
    expect(result.state).toBe('draft'); expect(result.autonomyMode).toBe('autonomous');
    const row = await db.salesIntakeMessage.findUniqueOrThrow({ where: { id: result.id } });
    expect(row.direction).toBe('draft'); expect(row.preparerType).toBe('ai_assistant'); expect(row.sentAt).toBeNull();
    expect(await db.authAuditEvent.count({ where: { tenantId, action: 'communication.draft_prepared' } })).toBe(1);
    expect(send).not.toHaveBeenCalled(); expect(prepare).not.toHaveBeenCalled();
  });
  it('rolls back thread/draft/audit together with caller transaction', async () => {
    const count = await db.salesIntakeThread.count({ where: { tenantId } });
    await expect(db.$transaction(async tx => { await service.prepareAiEmailDraft(command, actor, tx); throw new Error('synthetic rollback'); })).rejects.toThrow('synthetic rollback');
    expect(await db.salesIntakeThread.count({ where: { tenantId } })).toBe(count);
    expect(await db.authAuditEvent.count({ where: { tenantId, action: 'communication.draft_prepared' } })).toBe(1);
    expect(send).not.toHaveBeenCalled();
  });
});
