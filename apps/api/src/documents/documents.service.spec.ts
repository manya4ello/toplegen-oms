import { ForbiddenException } from '@nestjs/common';
import type { AuthUser, PermissionCode } from '../auth/auth.types';
import { DocumentsService } from './documents.service';

const tenantContext = { getTenantId: () => 'tenant-1' };

function actor(permissions: PermissionCode[]): AuthUser {
  return {
    id: 'user-1',
    tenantId: 'tenant-1',
    login: 'user@example.test',
    displayName: 'User',
    roles: ['custom'],
    permissions,
  };
}

function setup(entityType: string) {
  const audit = { recordEvent: jest.fn().mockResolvedValue(undefined) };
  const document = {
    id: 'document-1',
    tenantId: 'tenant-1',
    entityType,
    entityId: 'entity-1',
    documentType: 'commercial',
    documentNo: 'DOC-0001',
    title: 'Document',
    status: 'draft',
    fileCount: 1,
    updatedAtText: '2026-07-14T08:00:00.000Z',
  };
  const prisma = {
    connectionEnabled: true,
    connectIfConfigured: jest.fn().mockResolvedValue(true),
    salesOrder: {
      findFirst: jest.fn(async ({ where }: { where: { id: string; tenantId: string } }) =>
        where.id === document.entityId && where.tenantId === document.tenantId
          ? { id: document.entityId, origin: 'direct', status: 'confirmed' }
          : null),
    },
    procPurchaseOrder: {
      findFirst: jest.fn(async ({ where }: { where: { id: string; tenantId: string } }) =>
        where.id === document.entityId && where.tenantId === document.tenantId
          ? { id: document.entityId, tenantId: document.tenantId, origin: 'sourced', status: 'confirmed_by_supplier' }
          : null),
    },
    logShipment: {
      findFirst: jest.fn(async ({ where }: { where: { id: string; tenantId: string } }) =>
        where.id === document.entityId && where.tenantId === document.tenantId
          ? { id: document.entityId, tenantId: document.tenantId, origin: 'sourced', status: 'planned', sourcePurchaseOrderId: null, linkedPurchaseOrderJson: null }
          : null),
    },
    docLinkedDocument: {
      findMany: jest.fn().mockResolvedValue([document]),
      updateMany: jest.fn().mockResolvedValue({ count: 1 }),
    },
  };
  const service = new DocumentsService(
    prisma as never,
    audit as never,
    tenantContext as never,
  );
  return { audit, document, prisma, service };
}

describe('DocumentsService entity mutation permissions', () => {
  it.each([
    ['rfq', 'rfq.write'],
    ['quotation', 'quotation.manage'],
    ['sales_order', 'sales_order.manage'],
    ['shipment', 'shipment.write'],
    ['balance_entry', 'balances.write'],
    ['purchase_order', 'purchase_order.write'],
  ] as const)(
    'allows %s status mutation with %s',
    async (entityType, permission) => {
      const { audit, prisma, service } = setup(entityType);

      await expect(
        service.updateDocumentStatus(
          'document-1',
          { status: 'issued' },
          actor(['dashboard.read', permission]),
        ),
      ).resolves.toMatchObject({ document: { status: 'issued' } });

      expect(prisma.docLinkedDocument.updateMany).toHaveBeenCalledTimes(1);
      expect(audit.recordEvent).toHaveBeenCalledTimes(1);
    },
  );

  it.each([
    ['viewer', ['dashboard.read', 'quotation.read']],
    ['approver', ['dashboard.read', 'quotation.read', 'quotation.approve']],
  ] as const)(
    'denies quotation mutation for %s before write or audit',
    async (_role, permissions) => {
      const { audit, document, prisma, service } = setup('quotation');

      await expect(
        service.updateDocumentStatus(
          'document-1',
          { status: 'issued' },
          actor([...permissions]),
        ),
      ).rejects.toThrow(ForbiddenException);

      expect(prisma.docLinkedDocument.updateMany).not.toHaveBeenCalled();
      expect(audit.recordEvent).not.toHaveBeenCalled();
      expect(document.status).toBe('draft');
    },
  );

  it('denies unknown entity types by default before write or audit', async () => {
    const { audit, document, prisma, service } = setup('unknown_entity');

    await expect(
      service.updateDocumentStatus(
        'document-1',
        { status: 'issued' },
        actor(['dashboard.read', 'admin.write']),
      ),
    ).rejects.toThrow(ForbiddenException);

    expect(prisma.docLinkedDocument.updateMany).not.toHaveBeenCalled();
    expect(audit.recordEvent).not.toHaveBeenCalled();
    expect(document.status).toBe('draft');
  });
});
