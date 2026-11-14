import { randomUUID, createHash } from 'node:crypto';
import type { AuthUser } from '../auth/auth.types';
import { PrismaService } from '../database/prisma.service';
import { TenantContextService } from '../common/tenant-context.service';
import { AttachmentsService } from '../attachments/attachments.service';
import { ExternalIntakeService } from './external-intake.service';
import type { CreateIntakePreview } from './external-intake.types';

describe('ExternalIntakeService reviewed evidence', () => {
  const actor: AuthUser = {
    id: randomUUID(),
    tenantId: 'u1-tenant',
    login: 'synthetic',
    displayName: 'Synthetic',
    roles: [],
    permissions: ['sales_order.read', 'sales_order.manage'],
  };
  const buffer = Buffer.from('unchanged source');
  const source = {
    fileId: 'source-1',
    fileName: 'source.txt',
    mimeType: 'text/plain',
    fileSize: buffer.length,
    contentHash: createHash('sha256').update(buffer).digest('hex'),
  };
  const request = (): CreateIntakePreview => ({
    input: { externalNumber: 'SYNTHETIC', assertions: { executed: 'unknown' } },
    reconciliation: {
      unmatchedLineIds: ['line-1'],
      blockingReasons: [],
      details: { sourceAssertions: 'kept' },
    },
    files: [{ ...source }],
  });
  let stored: Record<string, unknown> | null;
  let service: ExternalIntakeService;
  let create: jest.Mock;
  let revalidate: jest.Mock;
  let readUpstream: jest.Mock;
  let prisma: Record<string, any>;
  beforeEach(() => {
    stored = null;
    create = jest.fn().mockImplementation(
      async ({ data }: { data: Record<string, unknown> }) =>
        (stored = {
          status: 'previewed',
          canonicalJson: [],
          readyFilesJson: [],
          receiptJson: null,
          leaseGeneration: 0,
          ...data,
        }),
    );
    readUpstream = jest.fn();
    prisma = {
      connectionEnabled: true,
      externalIntakePreview: {
        create,
        findFirst: jest
          .fn()
          .mockImplementation(
            async ({ where }: { where: Record<string, unknown> }) =>
              stored &&
              Object.entries(where).every(
                ([key, value]) => stored?.[key] === value,
              )
                ? stored
                : null,
          ),
      },
      externalIntakeOperation: {
        findFirst: jest.fn().mockResolvedValue(null),
        create: jest.fn(),
      },
      salesOrder: { create: jest.fn() },
      procPurchaseOrder: { create: jest.fn() },
      logShipment: { create: jest.fn() },
      finBalanceEntry: { create: jest.fn() },
      $transaction: jest.fn(),
    };
    service = new ExternalIntakeService(
      prisma as PrismaService,
      { getTenantId: () => actor.tenantId } as TenantContextService,
      {
        readVerifiedInboundIntakeSource: readUpstream,
      } as unknown as AttachmentsService,
    );
    revalidate = jest.fn().mockResolvedValue(undefined);
  });

  it('creates only durable preview, keeps unknown assertions literal, and clones immutable JSON', async () => {
    const input = request();
    const preview = await service.createPreview('customer_po', actor, input);
    input.input.externalNumber = 'changed';
    input.reconciliation.unmatchedLineIds.push('other');
    input.files[0].fileName = 'changed.txt';
    preview.input.externalNumber = 'changed response';
    expect(stored?.inputJson).toEqual({
      externalNumber: 'SYNTHETIC',
      assertions: { executed: 'unknown' },
    });
    expect(stored?.reconciliationJson).toMatchObject({
      unmatchedLineIds: ['line-1'],
    });
    expect(stored?.filesJson).toEqual([
      { ...source, origin: { kind: 'manual_upload' } },
    ]);
    expect(create).toHaveBeenCalledTimes(1);
    for (const model of [
      prisma.salesOrder,
      prisma.procPurchaseOrder,
      prisma.logShipment,
      prisma.finBalanceEntry,
    ])
      expect(model.create).not.toHaveBeenCalled();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(
      new Date(preview.expiresAt).getTime() -
        new Date(preview.createdAt).getTime(),
    ).toBe(15 * 60_000);
  });

  it('allows read-only reviewed inspection but refuses apply before binding or domain validation', async () => {
    const reader = { ...actor, permissions: ['sales_order.read'] as AuthUser['permissions'] };
    const preview = await service.createPreview('customer_po', reader, request());
    expect(preview).toMatchObject({ actorUserId: reader.id, status: 'previewed',
      reconciliation: { unmatchedLineIds: ['line-1'] } });
    expect(stored?.inputJson).toEqual(request().input);
    await expect(service.beginApply('customer_po', reader, {
      previewId: preview.id, previewHash: preview.previewHash, operationKey: 'reader-apply',
      acknowledgedLineIds: ['line-1'],
    }, [], revalidate)).rejects.toMatchObject({ status: 403 });
    expect(prisma.externalIntakeOperation.create).not.toHaveBeenCalled();
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('fails closed without PostgreSQL rather than recording an in-memory preview', async () => {
    prisma.connectionEnabled = false;
    await expect(
      service.createPreview('customer_po', actor, request()),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'INTAKE_STORAGE_UNAVAILABLE' }),
    });
    expect(create).not.toHaveBeenCalled();
  });

  it.each(['tenant', 'actor', 'kind', 'hash', 'permissions'])(
    'denies wrong %s on reviewed snapshot',
    async (wrong) => {
      const preview = await service.createPreview(
        'customer_po',
        actor,
        request(),
      );
      const candidate = {
        ...actor,
        ...(wrong === 'tenant' ? { tenantId: 'other' } : {}),
        ...(wrong === 'actor' ? { id: randomUUID() } : {}),
        ...(wrong === 'permissions' ? { permissions: [] } : {}),
      };
      await expect(
        service.loadReviewedSnapshot(
          wrong === 'kind' ? 'supplier_po' : 'customer_po',
          candidate,
          preview.id,
          wrong === 'hash' ? 'f'.repeat(64) : preview.previewHash,
        ),
      ).rejects.toThrow();
    },
  );

  it('keeps expired preview available for lookup but refuses first apply', async () => {
    const preview = await service.createPreview(
      'customer_po',
      actor,
      request(),
    );
    const future = jest
      .spyOn(Date, 'now')
      .mockReturnValue(new Date(preview.expiresAt).getTime() + 1);
    expect(
      (await service.lookup('customer_po', actor, preview.id)).status,
    ).toBe('expired');
    await expect(
      service.loadReviewedSnapshot(
        'customer_po',
        actor,
        preview.id,
        preview.previewHash,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({ code: 'INTAKE_PREVIEW_EXPIRED' }),
    });
    future.mockRestore();
  });

  it.each(
    [[], ['line-1', 'extra'], ['line-1', 'line-1']].map(
      (acknowledgedLineIds) => ({ acknowledgedLineIds }),
    ),
  )(
    'requires the exact named unmatched acknowledgements %j',
    async ({ acknowledgedLineIds }) => {
      const preview = await service.createPreview(
        'customer_po',
        actor,
        request(),
      );
      await expect(
        service.beginApply(
          'customer_po',
          actor,
          {
            previewId: preview.id,
            previewHash: preview.previewHash,
            operationKey: 'key',
            acknowledgedLineIds,
          },
          [],
          revalidate,
        ),
      ).rejects.toThrow();
      expect(revalidate).not.toHaveBeenCalled();
      expect(prisma.externalIntakeOperation.create).not.toHaveBeenCalled();
    },
  );

  it('rejects a previously bound key before returning any foreign cached receipt', async () => {
    const preview = await service.createPreview(
      'customer_po',
      actor,
      request(),
    );
    prisma.externalIntakeOperation.findFirst.mockResolvedValue({
      actorUserId: randomUUID(),
      previewId: preview.id,
      requestHash: 'foreign',
    });
    await expect(
      service.beginApply(
        'customer_po',
        actor,
        {
          previewId: preview.id,
          previewHash: preview.previewHash,
          operationKey: 'key',
          acknowledgedLineIds: ['line-1'],
        },
        [],
        revalidate,
      ),
    ).rejects.toMatchObject({
      response: expect.objectContaining({
        code: 'INTAKE_OPERATION_KEY_REUSED',
      }),
    });
    expect(revalidate).not.toHaveBeenCalled();
  });

  it('refuses spoofed provenance fields and lossily serializable input before a durable write', async () => {
    const spoofed = request();
    (spoofed.files[0] as unknown as Record<string, unknown>).sourceMessageId =
      randomUUID();
    await expect(
      service.createPreview('customer_po', actor, spoofed),
    ).rejects.toThrow();
    const lossy = request();
    lossy.input.quantity = Number.NaN;
    await expect(
      service.createPreview('customer_po', actor, lossy),
    ).rejects.toThrow();
    expect(create).not.toHaveBeenCalled();
  });

  it('preserves server-verified upstream provenance and refuses corrupt upstream evidence', async () => {
    const input = request();
    input.files[0].upstreamAttachmentId = randomUUID();
    const provenance = {
      attachmentId: input.files[0].upstreamAttachmentId,
      manifestId: randomUUID(),
      threadId: randomUUID(),
      messageId: randomUUID(),
      provider: 'synthetic',
      connectorId: 'mailbox',
      providerMessageId: 'provider-1',
      providerAttachmentId: null,
      providerPartPath: '1',
      rfcMessageId: null,
    };
    readUpstream.mockResolvedValue({ provenance });
    const preview = await service.createPreview('customer_po', actor, input);
    expect(preview.files[0].origin).toEqual({
      kind: 'inbound_email',
      ...provenance,
    });
    readUpstream.mockRejectedValue(new Error('corrupt source'));
    await expect(
      service.createPreview('customer_po', actor, input),
    ).rejects.toThrow('corrupt source');
    expect(create).toHaveBeenCalledTimes(1);
  });
});
