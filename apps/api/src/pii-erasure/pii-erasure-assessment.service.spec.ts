import { PiiErasureAssessmentService } from './pii-erasure-assessment.service';
import { PiiErasureService } from './pii-erasure.service';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AuditService } from '../users/audit.service';
import type { AuthUser } from '../auth/auth.types';

const jobId = '11111111-1111-4111-8111-111111111111';
function fixture() {
  const mutation = jest.fn(() => { throw new Error('Unexpected mutation'); });
  const delegates: Record<string, any> = {};
  for (const name of ['dataErasureJob', 'authUser', 'piiAnonymizationLog', 'salesRfq', 'salesQuotation', 'salesIntakeThread',
    'salesIntakeMessage', 'crmActivity', 'crmActivityAttachment', 'aiInteractionLog', 'authAuditEvent', 'legalAcceptance', 'attachment']) {
    delegates[name] = { findFirst: jest.fn().mockResolvedValue(null), findMany: jest.fn().mockResolvedValue([]), count: jest.fn().mockResolvedValue(0),
      create: mutation, createMany: mutation, update: mutation, updateMany: mutation, delete: mutation, deleteMany: mutation };
  }
  delegates.dataErasureJob.findFirst.mockResolvedValue({ id: jobId, targetUserId: 'user', targetEmail: 'secret@example.test' });
  delegates.authUser.findFirst.mockResolvedValue({ id: 'user', email: 'secret@example.test' });
  const context = new TenantContextService();
  const query = jest.fn().mockImplementation((sql: { text: string }) => Promise.resolve(sql.text.includes('count(*)') ? [{ count: 0n }] : []));
  const prisma = { ...delegates, $executeRaw: mutation, $queryRaw: query } as unknown as PrismaService;
  const service = new PiiErasureAssessmentService(prisma, context);
  return { delegates, mutation, query, prisma, run: () => context.run('tenant', () => service.assess('tenant', jobId)), service };
}

describe('BUG-158 residual assessment', () => {
  it('returns bounded metadata and explicit incomplete coverage without writes or PII', async () => {
    const f = fixture();
    f.query.mockImplementation((sql: { text: string }) => Promise.resolve(sql.text.includes('count(*)') ? [{ count: 51n }] : Array.from({ length: 50 }, (_, i) => ({ id: `candidate-${i}` }))));
    const result = await f.run();
    expect(result).toMatchObject({ executable: false, completeErasure: false, identity: 'current_user' });
    expect(result.families.find(row => row.family === 'sales_rfqs')).toMatchObject({ candidateCount: 51, truncated: true });
    expect(result.families.find(row => row.family === 'sales_quotations')?.coverage).toContain('All matching RFQs');
    expect(JSON.stringify(result)).not.toContain('secret@example.test');
    expect(f.mutation).not.toHaveBeenCalled();
    for (const name of ['aiInteractionLog', 'legalAcceptance', 'attachment']) {
      expect(f.delegates[name].findMany).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ tenantId: 'tenant' }), take: 50, select: { id: true }, orderBy: { id: 'asc' } }));
    }
    expect(result.sourceCoverage.every(row => !('candidateCount' in row))).toBe(true);
    expect(result.sourceCoverage.find(row => row.source === 'telegram_bindings')).toMatchObject({ status: 'requires_explicit_selection', reason: expect.stringContaining('staff email never selects a Telegram identity') });
    expect(result.families.every(row => row.decision !== ('ready_to_delete' as string))).toBe(true);
  });

  it('uses same-job email anonymization evidence for post-erasure identity', async () => {
    const f = fixture();
    f.delegates.authUser.findFirst.mockResolvedValue({ id: 'user', email: 'deleted-user@erased.invalid' });
    f.delegates.piiAnonymizationLog.findFirst.mockResolvedValue({ id: 'evidence' });
    expect((await f.run()).identity).toBe('erasure_log_verified');
    expect(f.delegates.piiAnonymizationLog.findFirst).toHaveBeenCalledWith({ where: {
      tenantId: 'tenant', erasureJobId: jobId, entityTable: 'auth_users', entityId: 'user', fieldsErased: { has: 'email' },
    }, select: { id: true } });
    expect(f.delegates.aiInteractionLog.findMany.mock.calls[0][0].where.userId).toEqual({ in: ['user'] });
  });

  it('reports supported explicit adapters without inventing zero counts or deleting evidence', async () => {
    const f = fixture();
    const result = await f.run();
    expect(result.supportedSelections).toEqual(expect.arrayContaining([
      expect.objectContaining({ kind: 'staff_contact/v1', family: 'auth_users', fields: ['position'], effects: ['field-redaction', 'identity-erasure'] }),
      expect.objectContaining({ kind: 'portal_subject/v1', family: 'portal_users/portal_user_tenants' }),
      expect.objectContaining({ kind: 'messenger_subject/v1', family: 'crm_company_channels', fields: ['label'] }),
      expect.objectContaining({ kind: 'current_text/v1', family: 'sales_quotations', fields: ['notes', 'customerMessage'] }),
      expect.objectContaining({ kind: 'current_text/v1', family: 'user_saved_views', fields: [], effects: ['private-view-deletion'] }),
      expect.objectContaining({ kind: 'local_files/v2', family: 'wiki_documents', effects: ['deleted', 'metadata_deleted', 'preserved', 'pending'] }),
    ]));
    for (const adapter of result.supportedSelections) {
      expect(adapter).toMatchObject({ discovery: 'explicit_id', execution: 'requires_preview_and_confirmation' });
      expect(adapter).not.toHaveProperty('candidateCount');
    }
    expect(result.sourceCoverage).toEqual(expect.arrayContaining([
      expect.objectContaining({ source: 'wiki_documents', status: 'requires_explicit_selection' }),
      expect.objectContaining({ source: 'doc_generated_documents', status: 'protected_evidence' }),
      expect.objectContaining({ source: 'external_stores_and_backups', status: 'external_store' }),
    ]));
    expect(result.completeErasure).toBe(false); expect(f.mutation).not.toHaveBeenCalled();
  });

  it('rejects a pseudonym or unexplained mismatch without its own erasure proof', async () => {
    const f = fixture();
    f.delegates.authUser.findFirst.mockResolvedValue({ id: 'user', email: 'deleted-user@erased.invalid' });
    await expect(f.run()).rejects.toThrow('identity requires verification');
    expect(f.delegates.aiInteractionLog.findMany).not.toHaveBeenCalled();
  });

  it('rejects foreign/missing explicit user and job, without fallback', async () => {
    const f = fixture();
    f.delegates.authUser.findFirst.mockResolvedValue(null);
    await expect(f.run()).rejects.toThrow('not a user in this tenant');
    expect(f.delegates.authUser.findFirst).toHaveBeenCalledTimes(1);
    f.delegates.dataErasureJob.findFirst.mockResolvedValue(null);
    await expect(f.run()).rejects.toThrow('job not found');
  });

  it('keeps contact-only/legacy missing identity unresolved and does not search free text', async () => {
    const f = fixture();
    f.delegates.dataErasureJob.findFirst.mockResolvedValue({ id: jobId, targetUserId: null, targetEmail: 'secret@example.test' });
    f.delegates.authUser.findFirst.mockResolvedValue(null);
    const result = await f.run();
    expect(result.identity).toBe('unresolved');
    expect(result.completeErasure).toBe(false);
    expect(f.delegates.aiInteractionLog.findMany.mock.calls[0][0].where.userId).toEqual({ in: [] });

    expect(result.families.find(row => row.family === 'crm_activities')?.linkage).toBe('contextual');
  });

  it('fails on database errors and wrong tenant context', async () => {
    const f = fixture();
    await expect(f.service.assess('tenant', jobId)).rejects.toThrow('context mismatch');
    f.delegates.attachment.count.mockRejectedValue(new Error('database unavailable'));
    await expect(f.run()).rejects.toThrow('database unavailable');
  });

  it('rejects unsupported erasure scopes before creating a job', async () => {
    const f = fixture();
    const service = new PiiErasureService(f.prisma, {} as AuditService);
    await expect(service.createJob('tenant', { targetEmail: 'x@example.test', erasureScope: ['residual' as never] }, {} as AuthUser)).rejects.toThrow('Unsupported erasure scope');
    expect(f.mutation).not.toHaveBeenCalled();
  });

  it('marks a legacy unknown-scope job failed without erasing any subject data', async () => {
    const f = fixture();
    const record = { id: jobId, tenantId: 'tenant', targetUserId: 'user', targetEmail: 'secret@example.test', erasureScope: ['residual'] };
    const update = jest.fn().mockResolvedValue(record);
    f.delegates.dataErasureJob.updateMany = jest.fn().mockResolvedValue({ count: 1 });
    f.delegates.dataErasureJob.update = update;
    f.delegates.dataErasureJob.findFirst.mockResolvedValue(record);
    const service = new PiiErasureService(f.prisma, { recordEvent: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService);
    await expect(service.executeJob('tenant', jobId, {} as AuthUser)).rejects.toThrow('Unsupported erasure scope');
    expect(f.delegates.dataErasureJob.updateMany).toHaveBeenLastCalledWith({
      where: { id: jobId, tenantId: 'tenant', status: { not: 'completed' } },
      data: { status: 'failed', errorJson: { message: expect.stringContaining('Unsupported erasure scope') } },
    });
    expect(update).not.toHaveBeenCalled();
    expect(f.mutation).not.toHaveBeenCalled();
  });
});
