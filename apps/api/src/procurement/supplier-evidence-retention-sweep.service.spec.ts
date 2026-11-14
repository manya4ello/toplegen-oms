import { SupplierEvidenceRetentionSweepService } from './supplier-evidence-retention-sweep.service';

// Which attachments are eligible, the quota release, the audit row and the
// race against a running extraction are covered on real PostgreSQL in
// supplier-response-evidence.pg.spec.ts. These tests cover what the sweep does
// when the file store or the finalizing transaction fails.
const NOW = new Date('2026-07-13T12:00:00.000Z');
const TENANT_ID = '8cecc67d-83c3-4a32-9484-21cbfd60d748';

function candidate(index = 0) {
  return {
    id: `ddf0f982-7e77-4cfa-b6e3-2197732011${String(index).padStart(2, '0')}`,
    tenantId: TENANT_ID,
    storageKey: `supplier-evidence/quote-${index}.pdf`,
    fileSize: 321,
  };
}

function makeSweep(options?: {
  candidates?: Array<ReturnType<typeof candidate>>;
  removeError?: Error;
  redactedCount?: number;
  finalizedCount?: number;
}) {
  const candidates = options?.candidates ?? [candidate()];
  const tx = {
    procSupplierResponseEvidenceArtifact: {
      updateMany: jest
        .fn()
        .mockResolvedValue({ count: options?.redactedCount ?? 1 }),
    },
    attachment: {
      updateMany: jest
        .fn()
        .mockResolvedValue({ count: options?.finalizedCount ?? 1 }),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
  };
  const prisma = {
    attachment: {
      findMany: jest.fn().mockResolvedValue(candidates),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    $transaction: jest.fn(
      async (callback: (client: typeof tx) => Promise<unknown>) => callback(tx),
    ),
  };
  const tenantContext = {
    runUnscoped: jest.fn((callback: () => unknown) => callback()),
    run: jest.fn((_tenantId: string, callback: () => unknown) => callback()),
  };
  const attachments = {
    removeStoredBinaryForRetention: options?.removeError
      ? jest.fn().mockRejectedValue(options.removeError)
      : jest.fn().mockResolvedValue(undefined),
  };
  const auditEvent = { id: 'ae7d58a8-24b4-49fc-9f84-e8ecae6ebed7' };
  const audit = {
    recordEventDurably: jest.fn().mockResolvedValue(auditEvent),
    rememberEvent: jest.fn(),
  };
  const service = new SupplierEvidenceRetentionSweepService(
    prisma as never,
    tenantContext as never,
    attachments as never,
    audit as never,
  );
  return { service, prisma, attachments, audit, auditEvent };
}

describe('SupplierEvidenceRetentionSweepService', () => {
  it('purges an expired attachment and reports the durable audit event', async () => {
    const h = makeSweep();

    await expect(h.service.sweepExpired(NOW)).resolves.toEqual({
      examined: 1,
      purged: 1,
      deferred: 0,
    });

    expect(h.audit.recordEventDurably).toHaveBeenCalledWith(
      expect.objectContaining({
        action: 'supplier_evidence.raw_bytes_purged',
        entityId: candidate().id,
        detail: {
          attachmentId: candidate().id,
          artifactCount: 1,
          byteSize: 321,
        },
      }),
      expect.any(String),
      expect.anything(),
    );
    expect(h.audit.rememberEvent).toHaveBeenCalledWith(h.auditEvent);
  });

  it('keeps the evidence record untouched when the stored file cannot be removed', async () => {
    const h = makeSweep({ removeError: new Error('disk unavailable') });

    await expect(h.service.sweepExpired(NOW)).resolves.toEqual({
      examined: 1,
      purged: 0,
      deferred: 1,
    });

    expect(h.prisma.$transaction).not.toHaveBeenCalled();
    expect(h.audit.rememberEvent).not.toHaveBeenCalled();
  });

  it.each([
    ['no artifact is left to redact', { redactedCount: 0 }],
    ['the purge lease was lost', { finalizedCount: 0 }],
  ])(
    'defers the attachment and writes no audit when %s',
    async (_name, options) => {
      const h = makeSweep(options);

      await expect(h.service.sweepExpired(NOW)).resolves.toEqual({
        examined: 1,
        purged: 0,
        deferred: 1,
      });

      expect(h.audit.recordEventDurably).not.toHaveBeenCalled();
      expect(h.audit.rememberEvent).not.toHaveBeenCalled();
    },
  );

  it('leaves the file alone when another worker already claimed the attachment', async () => {
    const h = makeSweep();
    h.prisma.attachment.updateMany.mockResolvedValue({ count: 0 });

    await expect(h.service.sweepExpired(NOW)).resolves.toEqual({
      examined: 1,
      purged: 0,
      deferred: 0,
    });

    expect(h.attachments.removeStoredBinaryForRetention).not.toHaveBeenCalled();
  });

  it('defers the attachment and removes nothing when the claim is rejected by the database', async () => {
    const h = makeSweep();
    h.prisma.attachment.updateMany.mockRejectedValue(
      new Error('guard rejected claim'),
    );

    await expect(h.service.sweepExpired(NOW)).resolves.toEqual({
      examined: 1,
      purged: 0,
      deferred: 1,
    });

    expect(h.attachments.removeStoredBinaryForRetention).not.toHaveBeenCalled();
  });

  it('keeps sweeping after one attachment fails', async () => {
    const h = makeSweep({ candidates: [candidate(1), candidate(2)] });
    h.attachments.removeStoredBinaryForRetention
      .mockRejectedValueOnce(new Error('disk unavailable'))
      .mockResolvedValueOnce(undefined);

    await expect(h.service.sweepExpired(NOW)).resolves.toEqual({
      examined: 2,
      purged: 1,
      deferred: 1,
    });
  });

  describe('nightly run', () => {
    const fullBatch = Array.from({ length: 50 }, (_, index) =>
      candidate(index),
    );

    it('stops as soon as a batch comes back short', async () => {
      const h = makeSweep({ candidates: [candidate()] });

      await h.service.purgeExpiredCron();

      expect(h.prisma.attachment.findMany).toHaveBeenCalledTimes(1);
    });

    it('stops after 20 full batches so one run cannot starve the server', async () => {
      const h = makeSweep({ candidates: fullBatch });

      await h.service.purgeExpiredCron();

      expect(h.prisma.attachment.findMany).toHaveBeenCalledTimes(20);
    });

    it('keeps going while batches come back full', async () => {
      const h = makeSweep({ candidates: fullBatch });
      h.prisma.attachment.findMany
        .mockResolvedValueOnce(fullBatch)
        .mockResolvedValueOnce(fullBatch)
        .mockResolvedValueOnce([]);

      await h.service.purgeExpiredCron();

      expect(h.prisma.attachment.findMany).toHaveBeenCalledTimes(3);
    });
  });
});
