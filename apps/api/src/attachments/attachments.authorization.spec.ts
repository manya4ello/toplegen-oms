import {
  ConflictException,
  ForbiddenException,
  NotFoundException,
} from '@nestjs/common';
import { AttachmentsService } from './attachments.service';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import type { AttachmentRecord } from './attachments.types';

const RFQ_ID = '20000000-0000-0000-0000-000000000001';
const COMPANY_ID = '10000000-0000-0000-0000-000000000001';
const MISSING_RFQ_ID = '20000000-0000-0000-0000-000000000099';
const CONTRACT_ID = '40000000-0000-0000-0000-000000000001';

function actor(permissions: PermissionCode[]): AuthUser {
  return {
    id: 'user-1',
    tenantId: 'tenant-1',
    login: 'user@example.com',
    displayName: 'User',
    roles: [],
    permissions,
  };
}

function record(overrides: Partial<AttachmentRecord> = {}): AttachmentRecord {
  return {
    id: 'attachment-1',
    entityType: 'rfq',
    entityId: RFQ_ID,
    entityLabel: null,
    fileName: 'request.pdf',
    fileSize: 10,
    mimeType: 'application/pdf',
    category: 'other',
    notes: null,
    uploadedBy: 'User',
    uploadedByUserId: 'user-1',
    uploadedAt: '2026-07-11T00:00:00.000Z',
    storageKey: null,
    ...overrides,
  };
}

function makeService(
  options: {
    connected?: boolean;
    rfq?: { id: string } | null;
    company?: { id: string; managerUserId: string | null } | null;
    activity?: { id: string } | null;
    contract?: { id: string; status: string; companyId: string } | null;
    attachments?: AttachmentRecord[];
    supplierEvidenceMalwareStatus?: string | null;
  } = {},
) {
  const prisma: Record<string, any> = {
    connectionEnabled: options.connected ?? true,
    connectIfConfigured: jest.fn(),
    attachment: {
      findMany: jest.fn().mockResolvedValue(options.attachments ?? []),
      findFirst: jest.fn(async ({ where }) => {
        if (where.tenantId !== 'tenant-1') return null;
        const row = options.attachments?.find(item => item.id === where.id);
        return row ? { ...row, tenantId: 'tenant-1', piiErasureOperationId: null, uploadState: 'ready' } : null;
      }),
      create: jest.fn().mockResolvedValue(undefined),
      deleteMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
    salesRfq: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.rfq === undefined ? { id: RFQ_ID } : options.rfq,
        ),
    },
    salesQuotation: {
      findFirst: jest.fn().mockResolvedValue({ id: 'entity-1' }),
    },
    salesOrder: { findFirst: jest.fn().mockResolvedValue({ id: 'entity-1' }) },
    procPurchaseOrder: {
      findFirst: jest.fn().mockResolvedValue({ id: 'entity-1' }),
    },
    procDirectTradeRecord: {
      findFirst: jest.fn().mockResolvedValue({ id: 'entity-1' }),
    },
    logShipment: { findFirst: jest.fn().mockResolvedValue({ id: 'entity-1' }) },
    claim: { findFirst: jest.fn().mockResolvedValue({ id: 'entity-1' }) },
    returnRequest: {
      findFirst: jest.fn().mockResolvedValue({ id: 'entity-1' }),
    },
    crmCompany: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.company === undefined
            ? { id: COMPANY_ID, managerUserId: null }
            : options.company,
        ),
    },
    catalogProduct: {
      findFirst: jest.fn().mockResolvedValue({ id: 'entity-1' }),
    },
    crmActivity: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.activity === undefined
            ? { id: 'entity-1' }
            : options.activity,
        ),
    },
    crmContract: {
      findFirst: jest
        .fn()
        .mockResolvedValue(
          options.contract === undefined
            ? { id: CONTRACT_ID, status: 'active', companyId: COMPANY_ID }
            : options.contract,
        ),
    },
    procSupplierResponse: {
      findFirst: jest.fn().mockResolvedValue({ id: 'supplier-response-1' }),
    },
    procSupplierResponseEvidenceArtifact: {
      findFirst: jest
        .fn()
        .mockImplementation(({ where }) =>
          options.supplierEvidenceMalwareStatus === 'clean' &&
          where.malwareScanStatus === 'clean'
            ? { id: 'evidence-1', byteSize: 10, byteHash: 'verified-hash' }
            : null,
        ),
    },
    $executeRaw: jest.fn().mockResolvedValue(1),
    $queryRaw: jest.fn().mockResolvedValue([]),
  };
  prisma.$transaction = jest.fn(async (operation) => operation(prisma));
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const tenant = { getTenantId: jest.fn().mockReturnValue('tenant-1') };
  const service = new AttachmentsService(
    prisma as never,
    audit as never,
    tenant as never,
  );
  (service as unknown as { attachments: AttachmentRecord[] }).attachments =
    options.attachments ?? [];
  (service as unknown as { cachedTenantId: string }).cachedTenantId =
    'tenant-1';
  const verifiedRead = jest
    .spyOn(service, 'readVerifiedEvidenceBinary')
    .mockResolvedValue({
      attachmentId: 'attachment-1',
      tenantId: 'tenant-1',
      entityType: 'proc_supplier_response',
      entityId: '30000000-0000-4000-8000-000000000001',
      fileName: 'request.pdf',
      fileSize: 10,
      mimeType: 'application/pdf',
      contentHash: 'verified-hash',
      uploadedByUserId: 'user-1',
      buffer: Buffer.from('verified'),
    });
  return { service, prisma, verifiedRead };
}

describe('AttachmentsService entity authorization', () => {
  it.each([
    ['quotation', 'quotation.read', 'salesQuotation'],
    ['sales_order', 'sales_order.read', 'salesOrder'],
    ['purchase_order', 'purchase_order.read', 'procPurchaseOrder'],
    ['direct_trade_record', 'purchase_order.read', 'procDirectTradeRecord'],
    ['shipment', 'shipment.read', 'logShipment'],
    ['claim', 'claim.read', 'claim'],
    ['return', 'sales_order.read', 'returnRequest'],
    ['company', 'companies.read', 'crmCompany'],
    ['product', 'products.read', 'catalogProduct'],
    ['activity', 'companies.read', 'crmActivity'],
  ] as const)(
    'validates the %s parent in the active tenant before listing attachments',
    async (entityType, permission, delegate) => {
      const entityId = '10000000-0000-0000-0000-000000000001';
      const { service, prisma } = makeService();

      await expect(
        service.listByEntity(entityType, entityId, actor([permission])),
      ).resolves.toMatchObject({ totalCount: 0 });

      expect(prisma[delegate].findFirst).toHaveBeenCalledWith({
        where: { id: entityId, tenantId: 'tenant-1' },
        // A direct trade record also reads its status so writes can be
        // refused once it is voided (BUG-188).
        select:
          entityType === 'direct_trade_record'
            ? { id: true, status: true }
            : entityType === 'sales_order'
              ? { id: true, origin: true, status: true }
              : entityType === 'purchase_order'
                ? {
                    id: true,
                    origin: true,
                    status: true,
                    supplierCompany: { select: { managerUserId: true } },
                  }
                : { id: true },
      });
    },
  );

  it('keeps a voided direct trade record readable but refuses new evidence', async () => {
    const entityId = '10000000-0000-0000-0000-000000000001';
    const { service, prisma } = makeService();
    prisma.procDirectTradeRecord.findFirst.mockResolvedValue({
      id: entityId,
      status: 'voided',
    });

    // Reading the evidence set of a voided record stays allowed.
    await expect(
      service.listByEntity(
        'direct_trade_record',
        entityId,
        actor(['purchase_order.read']),
      ),
    ).resolves.toMatchObject({ totalCount: 0 });

    // BUG-188: uploading onto a voided record must be refused server-side,
    // not only hidden in the UI.
    await expect(
      service.uploadBinary(
        { entityType: 'direct_trade_record', entityId },
        {
          originalname: 'late-invoice.pdf',
          mimetype: 'application/pdf',
          size: 10,
          buffer: Buffer.from('late'),
        } as Express.Multer.File,
        actor(['purchase_order.read', 'purchase_order.write']),
      ),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('requires companies.read to read a contract and companies.write to write it', async () => {
    const { service } = makeService({
      contract: { id: CONTRACT_ID, status: 'active', companyId: COMPANY_ID },
    });
    const reader = actor(['companies.read']);
    const writer = actor(['companies.read', 'companies.write']);

    await expect(
      service.listByEntity('contract', CONTRACT_ID, reader),
    ).resolves.toMatchObject({ totalCount: 0 });
    await expect(
      service.registerAttachment(
        {
          entityType: 'contract',
          entityId: CONTRACT_ID,
          fileName: 'signed.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        reader,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.registerAttachment(
        {
          entityType: 'contract',
          entityId: CONTRACT_ID,
          fileName: 'signed.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        writer,
      ),
    ).resolves.toMatchObject({ entityType: 'contract', entityId: CONTRACT_ID });
  });

  it('keeps a voided contract readable but refuses new evidence and deletions (D4)', async () => {
    const contractAttachment = record({
      entityType: 'contract',
      entityId: CONTRACT_ID,
    });
    const { service } = makeService({
      contract: { id: CONTRACT_ID, status: 'voided', companyId: COMPANY_ID },
      attachments: [contractAttachment],
    });
    const writer = actor(['companies.read', 'companies.write']);

    // Reading the evidence set of a voided contract stays allowed.
    await expect(
      service.listByEntity('contract', CONTRACT_ID, actor(['companies.read'])),
    ).resolves.toMatchObject({ totalCount: 1 });

    // D4: uploading onto a voided contract must be refused server-side, not
    // only hidden in the UI.
    await expect(
      service.uploadBinary(
        { entityType: 'contract', entityId: CONTRACT_ID },
        {
          originalname: 'late-annex.pdf',
          mimetype: 'application/pdf',
          size: 10,
          buffer: Buffer.from('late'),
        } as Express.Multer.File,
        writer,
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    await expect(
      service.deleteAttachment(contractAttachment.id, writer),
    ).rejects.toBeInstanceOf(ConflictException);
  });

  it('answers a contract of an unassigned or missing company as a missing parent, for list, upload, register and delete', async () => {
    const contractAttachment = record({ entityType: 'contract', entityId: CONTRACT_ID });
    const restricted = {
      ...actor(['companies.read', 'companies.write']),
      roles: ['sales_manager'],
    };
    const upload = (service: AttachmentsService) =>
      service.uploadBinary(
        { entityType: 'contract', entityId: CONTRACT_ID },
        { originalname: 'annex.pdf', mimetype: 'application/pdf', size: 10, buffer: Buffer.from('annex') } as Express.Multer.File,
        restricted,
      );
    const register = (service: AttachmentsService) =>
      service.registerAttachment(
        { entityType: 'contract', entityId: CONTRACT_ID, fileName: 'annex.pdf', fileSize: 10, mimeType: 'application/pdf' },
        restricted,
      );

    const assigned = makeService({
      contract: { id: CONTRACT_ID, status: 'active', companyId: COMPANY_ID },
      company: { id: COMPANY_ID, managerUserId: restricted.id },
      attachments: [contractAttachment],
    });
    await expect(assigned.service.listByEntity('contract', CONTRACT_ID, restricted)).resolves.toMatchObject({ totalCount: 1 });
    await expect(register(assigned.service)).resolves.toMatchObject({ entityId: CONTRACT_ID });

    for (const hidden of [
      { company: { id: COMPANY_ID, managerUserId: 'someone-else' } },
      { company: { id: COMPANY_ID, managerUserId: null } },
      { company: null },
      { contract: null },
    ]) {
      const { service } = makeService({ contract: { id: CONTRACT_ID, status: 'active', companyId: COMPANY_ID }, attachments: [contractAttachment], ...hidden });
      await expect(service.listByEntity('contract', CONTRACT_ID, restricted)).rejects.toBeInstanceOf(NotFoundException);
      await expect(upload(service)).rejects.toBeInstanceOf(NotFoundException);
      await expect(register(service)).rejects.toBeInstanceOf(NotFoundException);
      await expect(service.deleteAttachment(contractAttachment.id, restricted)).rejects.toBeInstanceOf(NotFoundException);
    }
  });

  it('denies reads when the actor has no permission for the entity type', async () => {
    const companyAttachment = record({
      entityType: 'company',
      entityId: COMPANY_ID,
    });
    const { service } = makeService({ attachments: [companyAttachment] });

    await expect(
      service.listByEntity('company', COMPANY_ID, actor([])),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.getAttachment(companyAttachment.id, actor([])),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.getBinary(companyAttachment.id, actor([])),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('never downloads supplier evidence before a durable clean malware verdict', async () => {
    const supplierAttachment = record({
      entityType: 'proc_supplier_response',
      entityId: '30000000-0000-4000-8000-000000000001',
    });
    const blocked = makeService({
      attachments: [supplierAttachment],
      supplierEvidenceMalwareStatus: 'infected',
    });

    await expect(
      blocked.service.getBinary(
        supplierAttachment.id,
        actor(['purchase_order.read']),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);

    expect(blocked.verifiedRead).not.toHaveBeenCalled();
    const clean = makeService({
      attachments: [supplierAttachment],
      supplierEvidenceMalwareStatus: 'clean',
    });
    await expect(
      clean.service.getBinary(
        supplierAttachment.id,
        actor(['purchase_order.read']),
      ),
    ).resolves.toMatchObject({
      fileName: 'request.pdf',
      mimeType: 'application/pdf',
    });
  });

  it('requires write permission for upload and delete operations', async () => {
    const companyAttachment = record({
      entityType: 'company',
      entityId: COMPANY_ID,
    });
    const { service } = makeService({
      connected: false,
      attachments: [companyAttachment],
    });
    const reader = actor(['companies.read']);
    const file = {
      originalname: 'request.pdf',
      mimetype: 'application/pdf',
      size: 10,
      buffer: Buffer.from('request'),
    } as Express.Multer.File;

    await expect(
      service.uploadBinary(
        { entityType: 'company', entityId: COMPANY_ID },
        file,
        reader,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
    await expect(
      service.deleteAttachment(companyAttachment.id, reader),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('requires rfq.write before an RFQ upload can inspect its tenant-scoped parent', async () => {
    const { service, prisma } = makeService();
    const file = {
      originalname: 'customer-order.xlsx',
      mimetype:
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      size: 10,
      buffer: Buffer.from('xlsx'),
    } as Express.Multer.File;

    await expect(
      service.uploadBinary(
        { entityType: 'rfq', entityId: RFQ_ID },
        file,
        actor(['rfq.read']),
      ),
    ).rejects.toMatchObject({
      response: { message: 'Missing permission: rfq.write' },
    });
    expect(prisma.salesRfq.findFirst).not.toHaveBeenCalled();

    await expect(
      service.registerAttachment(
        {
          entityType: 'rfq',
          entityId: RFQ_ID,
          fileName: file.originalname,
          fileSize: file.size,
          mimeType: file.mimetype,
        },
        actor(['rfq.write']),
      ),
    ).resolves.toMatchObject({
      entityType: 'rfq',
      entityId: RFQ_ID,
      fileName: 'customer-order.xlsx',
    });
    expect(prisma.salesRfq.findFirst).toHaveBeenCalledWith({
      where: { id: RFQ_ID, tenantId: 'tenant-1' },
      select: { id: true },
    });
  });

  it('confines restricted users to attachments of their assigned companies', async () => {
    const companyAttachment = record({
      entityType: 'company',
      entityId: COMPANY_ID,
    });
    const restricted = {
      ...actor(['companies.read', 'companies.write']),
      roles: ['sales_manager'],
    };
    const assigned = makeService({
      company: { id: COMPANY_ID, managerUserId: restricted.id },
      attachments: [companyAttachment],
    });

    await expect(
      assigned.service.listByEntity('company', COMPANY_ID, restricted),
    ).resolves.toMatchObject({ totalCount: 1 });
    await expect(
      assigned.service.registerAttachment(
        {
          entityType: 'company',
          entityId: COMPANY_ID,
          fileName: 'assigned.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        restricted,
      ),
    ).resolves.toMatchObject({ entityId: COMPANY_ID });
    await expect(
      assigned.service.deleteAttachment(companyAttachment.id, restricted),
    ).resolves.toEqual({ ok: true });
    expect(assigned.prisma.crmCompany.findFirst).toHaveBeenCalledWith({
      where: {
        id: COMPANY_ID,
        tenantId: 'tenant-1',
        managerUserId: restricted.id,
      },
      select: { id: true },
    });

    const foreign = makeService({
      company: null,
      attachments: [companyAttachment],
    });
    await expect(
      foreign.service.listByEntity('company', COMPANY_ID, restricted),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      foreign.service.registerAttachment(
        {
          entityType: 'company',
          entityId: COMPANY_ID,
          fileName: 'foreign.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        restricted,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      foreign.service.deleteAttachment(companyAttachment.id, restricted),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('confines restricted users to activities whose company is assigned to them', async () => {
    const activityId = '30000000-0000-0000-0000-000000000001';
    const activityAttachment = record({
      entityType: 'activity',
      entityId: activityId,
    });
    const restricted = {
      ...actor(['companies.read', 'companies.write']),
      roles: ['technologist'],
    };
    const assigned = makeService({
      activity: { id: activityId },
      attachments: [activityAttachment],
    });

    await expect(
      assigned.service.listByEntity('activity', activityId, restricted),
    ).resolves.toMatchObject({ totalCount: 1 });
    await expect(
      assigned.service.registerAttachment(
        {
          entityType: 'activity',
          entityId: activityId,
          fileName: 'activity.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        restricted,
      ),
    ).resolves.toMatchObject({ entityId: activityId });
    await expect(
      assigned.service.deleteAttachment(activityAttachment.id, restricted),
    ).resolves.toEqual({ ok: true });
    expect(assigned.prisma.crmActivity.findFirst).toHaveBeenCalledWith({
      where: {
        id: activityId,
        tenantId: 'tenant-1',
        company: {
          tenantId: 'tenant-1',
          managerUserId: restricted.id,
        },
      },
      select: { id: true },
    });

    const foreign = makeService({
      activity: null,
      attachments: [activityAttachment],
    });
    await expect(
      foreign.service.listByEntity('activity', activityId, restricted),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      foreign.service.registerAttachment(
        {
          entityType: 'activity',
          entityId: activityId,
          fileName: 'foreign-activity.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        restricted,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      foreign.service.deleteAttachment(activityAttachment.id, restricted),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('treats a contract of a company the actor cannot see as a missing parent', async () => {
    const contractAttachment = record({
      entityType: 'contract',
      entityId: CONTRACT_ID,
    });
    const restricted = {
      ...actor(['companies.read', 'companies.write']),
      roles: ['sales_manager'],
    };
    // CompaniesService.isVisibleTo (D5): the contract's company is assigned
    // to a different manager, so it is not visible to this restricted actor
    // — same 404 as a contract that does not exist at all.
    const { service } = makeService({
      contract: { id: CONTRACT_ID, status: 'active', companyId: COMPANY_ID },
      company: { id: COMPANY_ID, managerUserId: 'someone-else' },
      attachments: [contractAttachment],
    });

    await expect(
      service.listByEntity('contract', CONTRACT_ID, restricted),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.registerAttachment(
        {
          entityType: 'contract',
          entityId: CONTRACT_ID,
          fileName: 'foreign.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        restricted,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.deleteAttachment(contractAttachment.id, restricted),
    ).rejects.toBeInstanceOf(NotFoundException);
  });

  it('allows read permission but requires write permission for registration', async () => {
    const { service } = makeService({
      attachments: [record({ entityType: 'company', entityId: COMPANY_ID })],
    });
    const reader = actor(['companies.read']);

    await expect(
      service.listByEntity('company', COMPANY_ID, reader),
    ).resolves.toMatchObject({ totalCount: 1 });
    await expect(
      service.registerAttachment(
        {
          entityType: 'company',
          entityId: COMPANY_ID,
          fileName: 'request.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        reader,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('validates that an RFQ parent exists in the active tenant', async () => {
    const knownAttachment = record({ entityId: MISSING_RFQ_ID });
    const { service, prisma } = makeService({
      rfq: null,
      attachments: [knownAttachment],
    });

    await expect(
      service.listByEntity('rfq', MISSING_RFQ_ID, actor(['rfq.read'])),
    ).rejects.toBeInstanceOf(NotFoundException);
    await expect(
      service.getAttachment(knownAttachment.id, actor(['rfq.read'])),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(prisma.salesRfq.findFirst).toHaveBeenCalledWith({
      where: { id: MISSING_RFQ_ID, tenantId: 'tenant-1' },
      select: { id: true },
    });
  });

  it('allows portal RFQ creation permission only for an existing RFQ in the active tenant', async () => {
    const allowed = makeService({ rfq: { id: RFQ_ID } });
    const portalActor = { ...actor(['portal.rfq_create']), portalCompanyId: COMPANY_ID };

    await expect(
      allowed.service.registerAttachment(
        {
          entityType: 'rfq',
          entityId: RFQ_ID,
          fileName: 'request.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        portalActor,
      ),
    ).resolves.toMatchObject({ entityType: 'rfq', entityId: RFQ_ID });
    expect(allowed.prisma.salesRfq.findFirst).toHaveBeenCalledWith({
      where: expect.objectContaining({ id: RFQ_ID, tenantId: 'tenant-1', requesterCompanyId: COMPANY_ID, portalRequesterBindingJson: expect.anything() }),
      select: { id: true },
    });
    expect(allowed.prisma.$queryRaw).toHaveBeenCalledTimes(1);

    const missing = makeService({ rfq: null });
    await expect(
      missing.service.registerAttachment(
        {
          entityType: 'rfq',
          entityId: MISSING_RFQ_ID,
          fileName: 'request.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        portalActor,
      ),
    ).rejects.toBeInstanceOf(NotFoundException);
    expect(missing.prisma.attachment.create).not.toHaveBeenCalled();

    await expect(
      allowed.service.registerAttachment(
        {
          entityType: 'company',
          entityId: COMPANY_ID,
          fileName: 'request.pdf',
          fileSize: 10,
          mimeType: 'application/pdf',
        },
        portalActor,
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });

  it('default-denies unsupported entity types', async () => {
    const { service } = makeService();

    await expect(
      service.listByEntity(
        'unknown' as never,
        'entity-1',
        actor(['admin.write']),
      ),
    ).rejects.toBeInstanceOf(ForbiddenException);
  });
});
