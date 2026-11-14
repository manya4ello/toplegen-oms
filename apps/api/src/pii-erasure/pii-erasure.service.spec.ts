/**
 * PII erasure targetUserId resolution + false-success guard (BUG-157).
 */

import { PiiErasureService } from './pii-erasure.service';
import type { PiiErasureJournalService } from './pii-erasure-journal.service';
import { PrismaService } from '../database/prisma.service';
import { AuditService } from '../users/audit.service';
import type { AuthUser } from '../auth/auth.types';

const actor = { id: 'a', login: 'admin', displayName: 'Admin', tenantId: 't1' } as unknown as AuthUser;
const audit = { invalidateCache: jest.fn(), recordEvent: jest.fn().mockResolvedValue(undefined) } as unknown as AuditService;

describe('PiiErasureService (BUG-157)', () => {
  beforeEach(() => jest.clearAllMocks());

  it('createJob resolves targetUserId from (tenantId, email) when omitted', async () => {
    const create = jest.fn().mockResolvedValue({
      id: 'job1', tenantId: 't1', dsarId: null, targetUserId: 'u1', targetEmail: 'x@e.com',
      status: 'pending', erasureScope: ['auth_user'], completedAt: null, errorJson: null,
      requestedBy: 'admin', createdAt: new Date(), updatedAt: new Date(),
    });
    const prisma = {
      authUser: { findFirst: jest.fn().mockResolvedValue({ id: 'u1' }) },
      dataErasureJob: { create },
    } as unknown as PrismaService;
    const service = new PiiErasureService(prisma, audit);

    await service.createJob('t1', { targetEmail: 'x@e.com' }, actor);

    expect(create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ targetUserId: 'u1' }) }),
    );
  });

  it('executeJob completes when the auth user is erased (no longer found by email)', async () => {
    const job = {
      id: 'job1', tenantId: 't1', dsarId: null, targetUserId: 'u1', targetEmail: 'x@e.com',
      status: 'pending', erasureScope: ['auth_user'], completedAt: null, errorJson: null,
      requestedBy: 'admin', createdAt: new Date(), updatedAt: new Date(),
    };
    const prisma = {
      $transaction: jest.fn(async (work: (tx: PrismaService) => Promise<unknown>) => work(prisma)),
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'u1' }]),
      passwordResetToken: { updateMany: jest.fn().mockResolvedValue({ count: 1 }) },
      authIdentityOperation: { findMany: jest.fn().mockResolvedValue([]), update: jest.fn() },
      dataErasureJob: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue(job),
        update: jest.fn().mockImplementation(({ data }) => ({ ...job, ...data })),
      },
      authUser: {
        update: jest.fn().mockResolvedValue({}),
        findFirst: jest.fn().mockResolvedValue(null), // post-verify: erased
      },
      piiAnonymizationLog: { create: jest.fn(), createMany: jest.fn() },
    } as unknown as PrismaService;
    const service = new PiiErasureService(prisma, audit);

    const result = await service.executeJob('t1', 'job1', actor);
    expect(result.status).toBe('completed');
    expect((prisma.authUser.update as jest.Mock)).toHaveBeenCalled();
  });

  it('executeJob redacts the email log for the subject (BUG-158 email_logs scope)', async () => {
    const job = {
      id: 'job1', tenantId: 't1', dsarId: null, targetUserId: null, targetEmail: 'x@e.com',
      status: 'pending', erasureScope: ['email_logs'], completedAt: null, errorJson: null,
      requestedBy: 'admin', createdAt: new Date(), updatedAt: new Date(),
    };
    const emailUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      $transaction: jest.fn(async (work: (tx: PrismaService) => Promise<unknown>) => work(prisma)),
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'm1' }, { id: 'm2' }]),
      dataErasureJob: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue(job),
        update: jest.fn().mockImplementation(({ data }) => ({ ...job, ...data })),
      },
      emailSentLog: {
        findMany: jest.fn().mockResolvedValue([
          { id: 'm1', toEmail: 'x@e.com', fromEmail: 'counterparty@example.test' },
          { id: 'm2', toEmail: 'counterparty@example.test', fromEmail: 'x@e.com' },
        ]),
        updateMany: emailUpdateMany,
      },
      piiAnonymizationLog: { create: jest.fn(), createMany: jest.fn() },
    } as unknown as PrismaService;
    const service = new PiiErasureService(prisma, audit);

    const result = await service.executeJob('t1', 'job1', actor);
    expect(result.status).toBe('completed');
    // Only locked matching IDs are changed; the counterparty address is retained.
    expect(emailUpdateMany).toHaveBeenCalledTimes(2);
    expect(emailUpdateMany).toHaveBeenNthCalledWith(1, {
      where: { tenantId: 't1', id: { in: ['m1'] } },
      data: { toEmail: '[erased]', bodyPreview: null },
    });
    expect(emailUpdateMany).toHaveBeenNthCalledWith(2, {
      where: { tenantId: 't1', id: { in: ['m2'] } },
      data: { fromEmail: '[erased]', bodyPreview: null, actorName: '[erased]' },
    });
  });

  it('executeJob redacts the subject email from audit entityLabel (BUG-160б)', async () => {
    const job = {
      id: 'job1', tenantId: 't1', dsarId: null, targetUserId: null, targetEmail: 'x@e.com',
      status: 'pending', erasureScope: ['audit_actor'], completedAt: null, errorJson: null,
      requestedBy: 'admin', createdAt: new Date(), updatedAt: new Date(),
    };
    const auditUpdateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      $transaction: jest.fn(async (work: (tx: PrismaService) => Promise<unknown>) => work(prisma)),
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'e1' }]),
      dataErasureJob: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue(job),
        update: jest.fn().mockImplementation(({ data }) => ({ ...job, ...data })),
      },
      // resolve at execution finds no auth user (subject is a contact, not a user)
      authUser: { findFirst: jest.fn().mockResolvedValue(null) },
      authAuditEvent: {
        findMany: jest.fn().mockResolvedValue([{ id: 'e1' }]),
        updateMany: auditUpdateMany,
      },
      piiAnonymizationLog: { create: jest.fn(), createMany: jest.fn() },
    } as unknown as PrismaService;
    const service = new PiiErasureService(prisma, audit);

    const result = await service.executeJob('t1', 'job1', actor);
    expect(result.status).toBe('completed');
    expect(auditUpdateMany).toHaveBeenCalledWith({
      where: { id: { in: ['e1'] }, tenantId: 't1' },
      data: { entityLabel: '[erased]' },
    });
    expect(audit.invalidateCache).toHaveBeenCalled();
    expect(audit.recordEvent).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'pii_erasure.job_executed', entityLabel: 'job1' }));
  });

  it('invalidates already-redacted audit data when a later log write fails', async () => {
    const job = { id: 'job1', tenantId: 't1', targetUserId: null, targetEmail: 'x@e.com', erasureScope: ['audit_actor'], status: 'pending', createdAt: new Date(), updatedAt: new Date() };
    const updateMany = jest.fn().mockResolvedValue({ count: 1 });
    const prisma = {
      $transaction: jest.fn(async (work: (tx: PrismaService) => Promise<unknown>) => work(prisma)),
      $queryRaw: jest.fn().mockResolvedValue([{ id: 'event' }]),
      dataErasureJob: { updateMany: jest.fn().mockResolvedValue({ count: 1 }), findFirst: jest.fn().mockResolvedValue(job), update: jest.fn().mockResolvedValue(job) },
      authUser: { findFirst: jest.fn().mockResolvedValue(null) },
      authAuditEvent: { findMany: jest.fn().mockResolvedValue([{ id: 'event' }]), updateMany },
      piiAnonymizationLog: { createMany: jest.fn().mockRejectedValue(new Error('Synthetic log write failed')) },
    } as unknown as PrismaService;
    await expect(new PiiErasureService(prisma, audit).executeJob('t1', 'job1', actor)).rejects.toThrow('Synthetic log write failed');
    expect(updateMany).toHaveBeenCalledTimes(1);
    expect(audit.invalidateCache).toHaveBeenCalledTimes(2);
    expect(audit.recordEvent).toHaveBeenLastCalledWith(expect.objectContaining({ action: 'pii_erasure.job_failed', entityLabel: 'job1' }));
  });

  it('preserves a committed completed job when external journal publication fails', async () => {
    const job = {
      id: 'job1', tenantId: 't1', dsarId: null, targetUserId: null, targetEmail: 'x@e.com',
      status: 'pending', erasureScope: ['email_logs'], completedAt: null as Date | null, errorJson: null,
      requestedBy: 'admin', createdAt: new Date(), updatedAt: new Date(),
    };
    const updateMany = jest.fn().mockImplementation(({ where, data }) => {
      const matches = typeof where.status === 'string'
        ? job.status === where.status : job.status !== where.status.not;
      if (matches) Object.assign(job, data);
      return Promise.resolve({ count: matches ? 1 : 0 });
    });
    const prisma = {
      $transaction: jest.fn(async (work: (tx: PrismaService) => Promise<unknown>) => work(prisma)),
      dataErasureJob: {
        updateMany,
        findFirst: jest.fn().mockResolvedValue(job),
        update: jest.fn().mockImplementation(({ data }) => Promise.resolve(Object.assign(job, data))),
      },
      emailSentLog: { findMany: jest.fn().mockResolvedValue([]) },
    } as unknown as PrismaService;
    const journal = {
      begin: jest.fn().mockResolvedValue('journal1'),
      committed: jest.fn().mockResolvedValue(undefined),
      publish: jest.fn().mockRejectedValue(new Error('External journal unavailable')),
    } as unknown as PiiErasureJournalService;

    await expect(new PiiErasureService(prisma, audit, undefined, journal)
      .executeJob('t1', 'job1', actor)).rejects.toThrow('External journal unavailable');

    expect(updateMany).toHaveBeenLastCalledWith({
      where: { id: 'job1', tenantId: 't1', status: { not: 'completed' } },
      data: { status: 'failed', errorJson: { message: 'External journal unavailable' } },
    });
    expect(job.status).toBe('completed');
    expect(job.completedAt).toEqual(expect.any(Date));
    expect(job.errorJson).toBeNull();
    expect(journal.committed).toHaveBeenCalledWith(prisma, 'journal1');
    expect(journal.publish).toHaveBeenCalledWith('t1', 'job1');
    expect(audit.recordEvent).toHaveBeenLastCalledWith(expect.objectContaining({
      action: 'pii_erasure.job_publication_pending', entityLabel: 'job1',
    }));
  });

  it('executeJob FAILS (not completed) when an auth user for the subject is still present', async () => {
    const job = {
      id: 'job1', tenantId: 't1', dsarId: null, targetUserId: null, targetEmail: 'x@e.com',
      status: 'pending', erasureScope: ['auth_user'], completedAt: null, errorJson: null,
      requestedBy: 'admin', createdAt: new Date(), updatedAt: new Date(),
    };
    const update = jest.fn().mockImplementation(({ data }) => ({ ...job, ...data }));
    const prisma = {
      dataErasureJob: {
        updateMany: jest.fn().mockResolvedValue({ count: 1 }),
        findFirst: jest.fn().mockResolvedValue(job),
        update,
      },
      authUser: {
        update: jest.fn().mockResolvedValue({}),
        // resolve at execution misses it (returns null), but post-verify finds it
        findFirst: jest.fn().mockResolvedValueOnce(null).mockResolvedValueOnce({ id: 'u1' }),
      },
      piiAnonymizationLog: { create: jest.fn(), createMany: jest.fn() },
    } as unknown as PrismaService;
    const service = new PiiErasureService(prisma, audit);

    await expect(service.executeJob('t1', 'job1', actor)).rejects.toThrow(/not erased/i);
    // the job must have been marked failed, never completed
    expect(prisma.dataErasureJob.updateMany).toHaveBeenLastCalledWith({
      where: { id: 'job1', tenantId: 't1', status: { not: 'completed' } },
      data: { status: 'failed', errorJson: { message: 'Erasure incomplete: auth user u1 was not erased' } },
    });
    expect(update).not.toHaveBeenCalled();
  });
});
